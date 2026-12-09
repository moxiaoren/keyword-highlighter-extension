/* tests/specs/site-gate.test.js — 站点门禁真值表与唯一写通道（2.0.22 S3）
 * ---------------------------------------------------------------------------
 * 钉两件事：
 *   ① **判定只有一份真值表**（`KH.SiteRules.explain`）：标签页级禁用 → 站点级禁用 →
 *      网址规则 → 域名规则 → 有白名单则默认关；顺序与旧版逐条一致，改顺序即线上行为变化。
 *   ② **写只有一条通道**：`siteDisabledMap` 全扩展只在 service-worker.js 的
 *      `setSiteDisabled` 里落盘（旧版三端各写各的 —— 快捷键写 session、设置页写 local，
 *      于是同一件事两套存储两种生命周期，关掉的站会"自己又打开"）。
 * 为什么能在 Node 里跑：site-rules.js 是纯函数 + 一个内存标记，不碰 DOM 与 chrome API。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** 去掉注释再断言：契约只看代码（注释里解释"为什么只允许一处写"不算又写了一次） */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** 每例拿一份**全新的** SiteRules：tabDisabled 是模块级内存标记，跨例会串味 */
function freshSiteRules() {
  const fakeWindow = {};
  // eslint-disable-next-line no-new-func
  new Function('window', readSrc('src/features/site-rules.js'))(fakeWindow);
  return fakeWindow.KH.SiteRules;
}

const HOST = 'news.example.com';
const URL_OK = 'https://news.example.com/a/1';

/** 白名单一条（域名 exact） */
const WL_HOST = [{ type: 'whitelist', scope: 'host', matchType: 'exact', pattern: 'news.example.com' }];
/** 黑名单一条（域名 exact） */
const BL_HOST = [{ type: 'blacklist', scope: 'host', matchType: 'exact', pattern: 'news.example.com' }];

module.exports = async function run() {
  suite('站点门禁 · 真值表（三状态 × 白名单有无）');

  /* ---------------- ⓪ 标签页级 ---------------- */
  await test('★ 无任何规则 ⇒ 默认开启', () => {
    const R = freshSiteRules();
    const r = R.explain(HOST, URL_OK, {});
    eq(r.on, true); eq(r.code, 'default-on');
  });

  await test('★ 本标签页被临时禁用 ⇒ 关（且压过一切放行）', () => {
    const R = freshSiteRules();
    R.markTabDisabled(true);
    const r = R.explain(HOST, URL_OK, { siteRules: WL_HOST, siteDisabledMap: {} });
    eq(r.on, false); eq(r.code, 'tab-disabled');
    truthy(r.reason.length > 0, '必须给人话原因');
    R.markTabDisabled(false);
    eq(R.explain(HOST, URL_OK, { siteRules: WL_HOST }).on, true, '取消后立刻恢复放行');
  });

  /* ---------------- ① 站点级禁用（local 存量） ---------------- */
  await test('★ 站点级禁用命中 ⇒ 关，且压过网址规则放行', () => {
    const R = freshSiteRules();
    const cfg = { siteDisabledMap: { [HOST]: true }, siteRules: [{ type: 'whitelist', scope: 'url', matchType: 'prefix', pattern: URL_OK }] };
    const r = R.explain(HOST, URL_OK, cfg);
    eq(r.on, false); eq(r.code, 'site-disabled');
  });

  await test('★ 站点级禁用只命中自己那个域名（子域不连坐）', () => {
    const R = freshSiteRules();
    const cfg = { siteDisabledMap: { 'example.com': true } };
    eq(R.explain('news.example.com', URL_OK, cfg).on, true, '父域被禁不等于子域被禁');
  });

  /* ---------------- ② 网址级规则 ---------------- */
  await test('★ 网址规则放行 / 拦截各按 type 走', () => {
    const R = freshSiteRules();
    const allow = [{ type: 'whitelist', scope: 'url', matchType: 'prefix', pattern: 'https://news.example.com/a' }];
    const block = [{ type: 'blacklist', scope: 'url', matchType: 'prefix', pattern: 'https://news.example.com/a' }];
    eq(R.explain(HOST, URL_OK, { siteRules: allow }).code, 'rule-url-allow');
    eq(R.explain(HOST, URL_OK, { siteRules: block }).code, 'rule-url-block');
    eq(R.explain(HOST, 'https://news.example.com/b', { siteRules: allow }).on, false, '不命中网址规则 ⇒ 继续往下判');
  });

  await test('★ 网址级规则优先于域名级（先 url 后 host）', () => {
    const R = freshSiteRules();
    const cfg = { siteRules: [
      { type: 'whitelist', scope: 'url', matchType: 'prefix', pattern: 'https://news.example.com/a' },
      { type: 'blacklist', scope: 'host', matchType: 'exact', pattern: HOST }
    ] };
    eq(R.explain(HOST, URL_OK, cfg).code, 'rule-url-allow', '网址规则先判，命中即定论');
  });

  await test('★ 坏正则不抛错、也不误伤（当作不命中继续往下判）', () => {
    const R = freshSiteRules();
    const cfg = { siteRules: [{ type: 'blacklist', scope: 'url', matchType: 'regex', pattern: '([unclosed' }] };
    eq(R.explain(HOST, URL_OK, cfg).on, true);
  });

  /* ---------------- ③ 域名级规则 ---------------- */
  await test('★ 域名 exact / subdomain / prefix 三种匹配', () => {
    const R = freshSiteRules();
    eq(R.explain(HOST, URL_OK, { siteRules: [{ type: 'blacklist', scope: 'host', matchType: 'exact', pattern: HOST }] }).on, false);
    eq(R.explain(HOST, URL_OK, { siteRules: [{ type: 'whitelist', scope: 'host', matchType: 'subdomain', pattern: 'example.com' }] }).on, true);
    eq(R.explain(HOST, URL_OK, { siteRules: [{ type: 'blacklist', scope: 'host', matchType: 'prefix', pattern: 'news.' }] }).on, false);
    eq(R.explain('other.com', URL_OK, { siteRules: [{ type: 'whitelist', scope: 'host', matchType: 'subdomain', pattern: 'example.com' }] }).code, 'whitelist-miss');
  });

  /* ---------------- ④ 兜底 ---------------- */
  await test('★ 存在白名单但没命中 ⇒ 关（理由要说"白名单未包含"）', () => {
    const R = freshSiteRules();
    const r = R.explain(HOST, URL_OK, { siteRules: [{ type: 'whitelist', scope: 'host', matchType: 'exact', pattern: 'only.example.org' }] });
    eq(r.on, false); eq(r.code, 'whitelist-miss');
    truthy(/白名单/.test(r.reason));
  });

  await test('★ 只有黑名单且没命中 ⇒ 开（黑名单不改变默认值）', () => {
    const R = freshSiteRules();
    const r = R.explain(HOST, URL_OK, { siteRules: [{ type: 'blacklist', scope: 'host', matchType: 'exact', pattern: 'other.com' }] });
    eq(r.on, true); eq(r.code, 'default-on');
  });

  await test('★ 白名单 + 黑名单混用：白名单存在即"默认关"，黑名单只负责逐个拦', () => {
    const R = freshSiteRules();
    const cfg = { siteRules: [
      { type: 'whitelist', scope: 'host', matchType: 'exact', pattern: 'a.com' },
      { type: 'blacklist', scope: 'host', matchType: 'exact', pattern: 'b.com' }
    ] };
    eq(R.explain('a.com', 'https://a.com/', cfg).on, true);
    eq(R.explain('b.com', 'https://b.com/', cfg).code, 'rule-host-block');
    eq(R.explain('c.com', 'https://c.com/', cfg).code, 'whitelist-miss');
  });

  await test('★ shouldHighlight 与 explain 同一结论（不允许第二份判定）', () => {
    const R = freshSiteRules();
    const cases = [
      [{}, true],
      [{ siteDisabledMap: { [HOST]: true } }, false],
      [{ siteRules: BL_HOST }, false],
      [{ siteRules: WL_HOST }, true],
      [{ siteRules: [{ type: 'whitelist', scope: 'host', matchType: 'exact', pattern: 'x.com' }] }, false]
    ];
    for (const [cfg, want] of cases) {
      eq(R.shouldHighlight(HOST, URL_OK, cfg), want, 'shouldHighlight 必须等于 explain().on');
    }
  });

  suite('站点门禁 · 唯一写通道');

  await test('★ siteDisabledMap 全扩展只在一处落盘（service-worker 的 setSiteDisabled）', () => {
    const files = [];
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        const st = fs.statSync(p);
        if (st.isDirectory()) { if (!/node_modules|vendor|_locales|tests/.test(name)) walk(p); continue; }
        if (/\.js$/.test(name)) files.push(p);
      }
    };
    for (const d of ['src', 'background', 'content', 'options', 'popup']) walk(path.join(ROOT, d));
    const writers = [];
    for (const f of files) {
      const s = stripComments(fs.readFileSync(f, 'utf8'));
      /* 任何形式的写入：set({siteDisabledMap…}) 或 patch({siteDisabledMap…}) 或直接赋值 map[host] */
      if (/storage\.local\.set\(\s*\{[^}]*siteDisabledMap/.test(s)) writers.push(path.relative(ROOT, f));
      if (/Store\.patch\(\s*\{[^}]*siteDisabledMap/.test(s)) writers.push(path.relative(ROOT, f));
      if (/siteDisabledMap\s*\[[^\]]+\]\s*=/.test(s)) writers.push(path.relative(ROOT, f));
    }
    eq(writers.length, 1, 'siteDisabledMap 的写入点必须恰好 1 个，实际：' + JSON.stringify(writers));
    truthy(/service-worker\.js$/.test(writers[0]), '唯一写入点应在后台（实际 ' + writers[0] + '）');
  });

  await test('★ 旧消息 SITE_TOGGLE 已退场，SITE_STATE_SET 已登记', () => {
    const proto = readSrc('src/core/protocol.js');
    truthy(/SITE_STATE_SET/.test(proto), '协议里必须有 SITE_STATE_SET');
    falsy(/SITE_TOGGLE\s*:/.test(proto), 'SITE_TOGGLE 常量应已删除');
    ['background/service-worker.js', 'options/options.js', 'popup/popup.js', 'content/content.js'].forEach(rel => {
      const s = stripComments(readSrc(rel));
      falsy(/MSG\.SITE_TOGGLE[^_]/.test(s), rel + ' 不应再发/处理 SITE_TOGGLE');
    });
  });

  await test('★ 设置页徽标不再向"自己所在的标签页"要状态（只读 + 跳转）', () => {
    const s = stripComments(readSrc('options/options.js'));
    truthy(/SITE_STATE_GET/.test(s), '徽标应问后台要判定');
    falsy(/chrome\.tabs\.sendMessage\([^)]*STATE_QUERY/.test(s), '不得再向活动标签页（=设置页自己）发 STATE_QUERY');
    falsy(/btn\.disabled\s*=\s*\(siteOn === null\)/.test(s), '死按钮写法必须消失');
  });

  await test('★ 后台三入口都汇到唯一写通道（不再内联读写）', () => {
    const sw = stripComments(readSrc('background/service-worker.js'));
    truthy(/case 'toggle-highlight':[\s\S]{0,200}setGlobalEnabled\(undefined\)/.test(sw), '快捷键应转 setGlobalEnabled');
    truthy(/case 'toggle-site':[\s\S]{0,300}setTabDisabled\(/.test(sw), '快捷键应转 setTabDisabled');
    falsy(/chrome\.storage\.local\.set\(\s*\{\s*globalEnabled/.test(sw), '后台不得内联写 globalEnabled');
    truthy(/\[MSG\.SITE_STATE_SET\]/.test(sw), '后台必须有 SITE_STATE_SET 处理器');
  });

  await test('★ 内容脚本与弹窗都订阅 SITE_CHANGED（广播不再没有接收方）', () => {
    const content = stripComments(readSrc('content/content.js'));
    const popup = stripComments(readSrc('popup/popup.js'));
    truthy(/case MSG\.SITE_CHANGED/.test(content), '内容脚本应处理 SITE_CHANGED');
    truthy(/MSG\.SITE_CHANGED/.test(popup), '弹窗应订阅 SITE_CHANGED');
    truthy(/siteReason/.test(content) && /siteReason/.test(popup), '两处都应使用判定原因');
  });
};
