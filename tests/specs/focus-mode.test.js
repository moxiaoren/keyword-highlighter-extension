/* tests/specs/focus-mode.test.js — 【2.0.23.32 需求⑦】专注模式
 * ----------------------------------------------------------------------------
 * 用户口径（原文）：「再补充一个需求，专注模式。开启之后，默认只在当前标签页进行高亮重要笔记悬窗等功能。
 * 其他标签页不执行（这个模式下，其他标签页，手动开启可以临时启用）」
 *
 * 这份 spec 钉住：
 *   ① 判定唯一口径 FocusMode.stateFor：模式关→全部放行；模式开→只有专注页 owner 与 tempOn 里的临时启用页放行，
 *      其余标签页 role='other'、allowed=false；
 *   ② 会话状态生命周期：开启以当前标签页为专注页并清空旧临时票；关闭整组清空；关闭标签页清掉它的票 / owner；
 *      缺省 owner 由活动页认领，已有 owner 不被抢；
 *   ③ 站点门禁 SiteRules.explain：专注外 → code 'focus-off'、on=false；临时启用 / 专注页 → 照常按站点规则判定；
 *      标签页级禁用仍最优先；徽标表有 'focus-off' 文案；
 *   ④ 接线契约：后台路由 FOCUS_QUERY / FOCUS_TOGGLE / FOCUS_TEMP_SET、广播 FOCUS_CHANGED；
 *      内容脚本收到 FOCUS_CHANGED 重查并重评上下线、STATE_QUERY 带回专注态；弹窗有开关与「临时启用本标签页」；
 *      focusMode 是本地偏好（LOCAL_ONLY，不进导出备份）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** 内存版 chrome.storage.session（get / set / remove 回 Promise） */
function fakeSession() {
  const mem = {};
  return {
    _mem: mem,
    async get(key) {
      const k = Array.isArray(key) ? key : [key];
      const out = {};
      for (const name of k) if (name in mem) out[name] = JSON.parse(JSON.stringify(mem[name]));
      return out;
    },
    async set(obj) {
      for (const k of Object.keys(obj)) mem[k] = JSON.parse(JSON.stringify(obj[k]));
    },
    async remove(key) {
      for (const k of (Array.isArray(key) ? key : [key])) delete mem[k];
    }
  };
}

/** 在独立命名空间里加载 focus-mode.js，返回 { FocusMode, session } */
function loadFocus(session) {
  session = session || fakeSession();
  const fakeSelf = {};
  const chrome = { storage: { get session() { return session; } } };
  const FM = new Function('self', 'chrome', readSrc('background/focus-mode.js') + '; return self.KH.FocusMode;')(fakeSelf, chrome);
  return { FM: FM, session: session };
}

/** 在独立命名空间里加载 site-rules.js（与 tab-disable.test.js 同一做法，不污染共享内核） */
function freshSiteRules() {
  const fakeWindow = {};
  new Function('window', readSrc('src/features/site-rules.js'))(fakeWindow);
  return fakeWindow.KH.SiteRules;
}

module.exports = async function run() {
  suite('2.0.23.32 需求⑦ · 专注模式（判定唯一口径 + 会话生命周期）');

  await test('★ 模式关闭：所有标签页放行，role=off', async () => {
    const { FM } = loadFocus();
    for (const cfg of [null, {}, { focusMode: false }, { focusMode: 'true' }]) {
      eq(JSON.stringify(FM.stateFor(cfg, { owner: 3, tempOn: {} }, 9)), JSON.stringify({ mode: false, allowed: true, role: 'off' }));
    }
  });

  await test('★ 模式开启：只有专注页 owner 放行，其他标签页默认不执行', async () => {
    const { FM } = loadFocus();
    const st = { owner: 7, tempOn: {} };
    eq(JSON.stringify(FM.stateFor({ focusMode: true }, st, 7)), JSON.stringify({ mode: true, allowed: true, role: 'owner' }));
    eq(JSON.stringify(FM.stateFor({ focusMode: true }, st, 8)), JSON.stringify({ mode: true, allowed: false, role: 'other' }));
    /* 标签页 id 用字符串比较（chrome 回调里可能出现字符串形态） */
    eq(FM.stateFor({ focusMode: true }, st, '7').role, 'owner');
    /* 还没有专注页（owner=null）：谁都不放行，等活动页认领 */
    eq(FM.stateFor({ focusMode: true }, { owner: null, tempOn: {} }, 7).allowed, false);
  });

  await test('★ 开启专注模式：当前标签页成为专注页，旧临时票清空', async () => {
    const { FM } = loadFocus();
    await FM.setTemp(9, true).catch(() => {});
    const st = await FM.enable(5);
    eq(st.owner, 5);
    const s = await FM.read();
    eq(s.owner, 5);
    eq(JSON.stringify(s.tempOn), '{}');
    eq(FM.stateFor({ focusMode: true }, s, 5).role, 'owner');
    eq(FM.stateFor({ focusMode: true }, s, 9).role, 'other');
  });

  await test('★ 其他标签页可临时启用 / 取消；专注页本身不需要临时票；关闭模式整组清空', async () => {
    const { FM, session } = loadFocus();
    await FM.enable(5);
    eq(await FM.setTemp(9, true), true);
    let s = await FM.read();
    eq(FM.stateFor({ focusMode: true }, s, 9).role, 'temp');
    eq(FM.stateFor({ focusMode: true }, s, 9).allowed, true);
    eq(FM.stateFor({ focusMode: true }, s, 10).role, 'other');
    eq(FM.stateFor({ focusMode: true }, s, 5).role, 'owner');
    /* 再次 setTemp(true) 幂等；setTemp 不碰 owner */
    eq(await FM.setTemp(9, true), true);
    eq((await FM.read()).owner, 5);
    eq(await FM.setTemp(9, false), false);
    eq(FM.stateFor({ focusMode: true }, await FM.read(), 9).role, 'other');
    /* 关闭：会话键整组移除 */
    await FM.setTemp(9, true);
    await FM.disable();
    eq(FM.KEY in session._mem, false);
    s = await FM.read();
    eq(s.owner, null);
    eq(JSON.stringify(s.tempOn), '{}');
    eq(FM.stateFor({ focusMode: true }, s, 5).allowed, false);
  });

  await test('★ 缺省专注页由活动页认领；已有专注页不被抢', async () => {
    const { FM } = loadFocus();
    eq((await FM.read()).owner, null);
    eq((await FM.claim(4)).owner, 4);
    eq((await FM.claim(6)).owner, 4, '已有 owner 时别的页不能抢走专注页');
    eq((await FM.read()).owner, 4);
  });

  await test('★ 关闭标签页：清掉它的临时票；若它是专注页则 owner 置空（由剩下活动页重新认领）', async () => {
    const { FM } = loadFocus();
    await FM.enable(5);
    await FM.setTemp(9, true);
    eq(await FM.clearTab(10), false, '无关标签页关闭不改状态');
    eq(await FM.clearTab(9), true);
    let s = await FM.read();
    eq(s.tempOn['9'], undefined);
    eq(s.owner, 5, '清临时票不动专注页');
    eq(await FM.clearTab(5), true);
    s = await FM.read();
    eq(s.owner, null, '专注页关闭后 owner 置空');
    eq((await FM.claim(11)).owner, 11, '新的活动页重新认领');
  });

  await test('★ 并发写入不互相覆盖：开启 / 临时票 / 关闭专注页按队列逐笔落盘', async () => {
    const session = fakeSession();
    const rawGet = session.get.bind(session);
    const rawSet = session.set.bind(session);
    session.get = async (key) => { await new Promise((r) => setTimeout(r, 5)); return rawGet(key); };
    session.set = async (obj) => { await new Promise((r) => setTimeout(r, 5)); return rawSet(obj); };
    const { FM } = loadFocus(session);
    await Promise.all([FM.enable(5), FM.setTemp(7, true), FM.setTemp(9, true), FM.claim(8)]);
    let s = await FM.read();
    eq(s.owner, 5, '已有专注页后并发 claim 不能抢走');
    eq(s.tempOn['7'], true, '先到的临时票不能被后写覆盖');
    eq(s.tempOn['9'], true, '后到的临时票也要保留');
    await Promise.all([FM.setTemp(7, false), FM.clearTab(5), FM.setTemp(11, true)]);
    s = await FM.read();
    eq(s.owner, null, '专注页关闭后 owner 置空');
    eq(s.tempOn['7'], undefined, '取消临时票不得被并发写入抹回');
    eq(s.tempOn['9'], true, '无关临时票保留');
    eq(s.tempOn['11'], true, '并发的另一张临时票保留');
  });

  suite('2.0.23.32 需求⑦ · 专注模式（站点门禁与徽标表）');

  await test('★ SiteRules：专注外的页面 explain 判 focus-off；临时启用 / 专注页照常按站点规则判定', async () => {
    const S = freshSiteRules();
    const cfg = { siteRules: [] };
    S.markFocus({ mode: true, allowed: false });
    let r = S.explain('a.com', 'https://a.com/x', cfg);
    eq(r.on, false);
    eq(r.code, 'focus-off');
    truthy(r.reason && /专注模式/.test(r.reason), '原因要说明是专注模式关的');
    eq(S.shouldHighlight('a.com', 'https://a.com/x', cfg), false, 'shouldHighlight 同源派生');
    /* 被临时启用 → allowed=true → 放行 */
    S.markFocus({ mode: true, allowed: true });
    r = S.explain('a.com', 'https://a.com/x', cfg);
    eq(r.code, 'default-on');
    eq(r.on, true);
    /* 模式关闭 → 放行，标记归零 */
    S.markFocus({ mode: false, allowed: true });
    eq(S.explain('a.com', 'https://a.com/x', cfg).code, 'default-on');
    eq(S.isFocusGated(), false);
  });

  await test('★ SiteRules：标签页级禁用仍最优先；专注放行后仍受黑名单 / 站点禁用约束', async () => {
    const S = freshSiteRules();
    S.markFocus({ mode: true, allowed: false });
    S.markTabDisabled(true);
    eq(S.explain('a.com', 'https://a.com/x', { siteRules: [] }).code, 'tab-disabled');
    S.markTabDisabled(false);
    S.markFocus({ mode: true, allowed: true });
    eq(S.explain('a.com', 'https://a.com/x', { siteRules: [{ scope: 'host', matchType: 'exact', pattern: 'a.com', type: 'blacklist' }] }).code, 'rule-host-block');
    eq(S.explain('a.com', 'https://a.com/x', { siteRules: [], siteDisabledMap: { 'a.com': true } }).code, 'site-disabled');
  });

  await test('★ 徽标表：focus-off 有「专」徽标与悬停说明（点插件图标可临时启用）', async () => {
    const S = freshSiteRules();
    const p = S.paintOf('focus-off');
    eq(p.badge, '专');
    truthy(p.color, '要有底色名（徽标底色属于浏览器 chrome UI，用 CSS 颜色名）');
    truthy(p.title && /专注模式/.test(p.title) && /临时启用/.test(p.title), '悬停要说明专注模式与临时启用入口');
  });

  suite('2.0.23.32 需求⑦ · 专注模式（接线契约）');

  await test('★ 协议常量：FOCUS_QUERY / FOCUS_TOGGLE / FOCUS_TEMP_SET / FOCUS_CHANGED 已登记且互不重复', async () => {
    const p = code(readSrc('src/core/protocol.js'));
    const vals = [];
    for (const k of ['FOCUS_QUERY', 'FOCUS_TOGGLE', 'FOCUS_TEMP_SET', 'FOCUS_CHANGED']) {
      const m = p.match(new RegExp('\\b' + k + ":\\s*'([^']+)'"));
      truthy(m, '协议缺少 ' + k);
      vals.push(m[1]);
    }
    eq(new Set(vals).size, 4, '四个消息类型字符串不得重复');
  });

  await test('★ 配置：focusMode 默认关闭、只认布尔、属本机偏好不进导出', async () => {
    const cfg = readSrc('src/core/config.js');
    truthy(/defaults:\s*\{[\s\S]*?focusMode:\s*false/.test(cfg), 'defaults 里要有 focusMode: false');
    const c = code(cfg);
    truthy(/typeof cfg\.focusMode !== 'boolean'/.test(c), 'normalize 必须把非布尔值收敛成 false');
    const st = code(readSrc('src/platform/storage.js'));
    truthy(/LOCAL_ONLY_KEYS:\s*\[[^\]]*'focusMode'/.test(st), 'focusMode 必须登记进 LOCAL_ONLY_KEYS（不随导出走）');
  });

  await test('★ 后台：importScripts 带 focus-mode.js；门禁与徽标同步都读会话专注态', async () => {
    const sw = code(readSrc('background/service-worker.js'));
    truthy(/importScripts\([^)]*'focus-mode\.js'/.test(sw), '后台要加载 focus-mode.js');
    truthy(/const FocusMode = self\.KH\.FocusMode/.test(sw));
    truthy(/function tabLookFrom\(cfg, offMap, tabId, url, focusState\)/.test(sw));
    truthy(/code: 'focus-off'/.test(sw));
    /* 徽标两处都要把 focusState 传进去 */
    truthy(/focusState = await FocusMode\.read\(\)/.test(sw));
    truthy(/tabLookFrom\(cfg, offMap, tabId, target, focusState\)/.test(sw));
    truthy(/tabLookFrom\(cfg, offMap, t\.id, t\.url \|\| '', focusState\)/.test(sw));
    /* 消息路由 */
    for (const m of ['FOCUS_QUERY', 'FOCUS_TOGGLE', 'FOCUS_TEMP_SET']) {
      truthy(new RegExp('\\[MSG\\.' + m + '\\]').test(sw), '后台缺少路由 ' + m);
    }
    truthy(/notifyFocusChanged\(\)/.test(sw) && /broadcast\(MSG\.FOCUS_CHANGED/.test(sw), '专注态变化要广播 FOCUS_CHANGED');
    truthy(/FocusMode\.clearTab\(tabId\)/.test(sw), '关标签页要清会话专注记录');
    truthy(/changes\.globalEnabled \|\| changes\.siteRules \|\| changes\.siteDisabledMap \|\| changes\.focusMode/.test(sw), 'focusMode 变更也要重画全部徽标');
    truthy(/TAB_DISABLED_QUERY\]:[\s\S]{0,400}focusInfoForTab\(/.test(sw), '内容脚本自检回执要带专注态');
    truthy(/function withFocusLock\(task\)/.test(sw), '后台专注状态变更必须有统一串行锁');
    truthy(/function isForegroundTab\(tab\)/.test(sw) && /getLastFocused/.test(sw),
      '认领专注页必须校验标签页活动且位于最后聚焦窗口，跨窗口后台页不能抢');
    truthy(/if \(cfg\.focusMode === true && st\.owner === null && tabId != null && mayClaim\)[\s\S]{0,220}isForegroundTab\(await liveTab\(tabId\)\)/.test(sw),
      '缺省 owner 只允许当前前台页认领');
    truthy(/if \(!opts \|\| opts\.requireForeground !== false\) foreground = await isForegroundTab/.test(sw),
      '认领默认必须走前台校验，不能被缺省参数绕过');
    for (const fn of ['setFocusMode', 'setFocusTemp']) {
      truthy(new RegExp('function ' + fn + '[\\s\\S]{0,180}withFocusLock').test(sw), fn + ' 必须在统一锁内');
    }
    truthy(/withFocusLock\(async \(\) => \{[\s\S]{0,280}FocusMode\.clearTab\(tabId\)/.test(sw),
      '关闭标签页清理也要与认领/开关串行');
    truthy(/windows\.onFocusChanged\.addListener/.test(sw) && /claimForegroundOwner/.test(sw),
      '窗口焦点变化后要重新认领活动页');
    truthy(/lastFocusedWindow/.test(sw) || /windowId: win\.id/.test(sw), '查询活动页必须绑定最后聚焦窗口');
  });

  await test('★ 内容脚本：同步专注标记、FOCUS_CHANGED 串行对齐角色，休眠不 boot、STATE_QUERY 带回专注态', async () => {
    const ct = code(readSrc('content/content.js'));
    truthy(/KH\.SiteRules\.markFocus\(focus\)/.test(ct), 'syncTabDisabled 要把专注态写进 SiteRules');
    truthy(/case MSG\.FOCUS_CHANGED:/.test(ct), '内容脚本要处理 FOCUS_CHANGED');
    truthy(/reconcileTabState\('focus'\)/.test(ct), 'FOCUS_CHANGED 后要走串行角色对齐');
    truthy(/reconcileChain\s*=\s*job\.then/.test(ct), '角色对齐必须串行，防止在途 boot 反超后到的休眠');
    truthy(/function enterFocusDormant/.test(ct) && /KH\.destroy\(\)[\s\S]{0,400}releaseTabResources\(\)/.test(ct),
      '专注外页面要真正下线并释放该标签的缓存/后台任务');
    truthy(/if \(f\.mode && f\.allowed === false\)\s*\{\s*enterFocusDormant\(\);/.test(ct), '专注外判定必须先于任何 boot');
    truthy(/if \(runtimeStarted && !focusDormant && kind !== 'tab-disabled' && kind !== 'site'\)/.test(ct),
      '允许页重复收到 FOCUS_CHANGED 时不得重新 boot；门禁变更仍要重评');
    truthy(/if \(area !== 'local' \|\| focusDormant \|\| !runtimeStarted\) return;/.test(ct), '休眠页忽略配置热更新');
    truthy(/if \(focusDormant \|\| backgroundSuspended \|\| isHiddenNow\(\)\)/.test(ct),
      '全局配置热更新不得把休眠页唤醒');
    truthy(/function enqueueReconcile\(task\)/.test(ct) && /reconcileTabState\('tab-disabled'\)/.test(ct)
      && /reconcileTabState\('site'\)/.test(ct), '标签禁用 / 站点门禁 / 专注态 must 同走一条串行链');
    truthy(/enqueueReconcile\(async \(\) => \{[\s\S]{0,320}KH\.applyConfig/.test(ct),
      '全局配置热更新也要串行，防止在途旧任务覆盖');
    truthy(/focusMode:\s*!!\(KH\.SiteRules && KH\.SiteRules\.focusInfo/.test(ct), 'STATE_QUERY 回执要带 focusMode');
    truthy(/focusAllowed:/.test(ct), 'STATE_QUERY 回执要带 focusAllowed');
  });
  await test('★ 弹窗：有专注模式开关与状态文字；专注外按钮改为「临时启用本标签页」，失败回滚 toast', async () => {
    const html = readSrc('popup/popup.html');
    truthy(/id="chk-focus"/.test(html) && /id="focus-state"/.test(html) && /id="lbl-focus"/.test(html));
    truthy(/id="btn-site-text">禁用本标签页/.test(html), '原有「禁用本标签页」文案保持不变');
    const p = code(readSrc('popup/popup.js'));
    for (const m of ['FOCUS_QUERY', 'FOCUS_TOGGLE', 'FOCUS_TEMP_SET', 'FOCUS_CHANGED']) {
      truthy(new RegExp('MSG\\.' + m).test(p), '弹窗缺少 ' + m + ' 的使用');
    }
    truthy(/临时启用本标签页/.test(p) && /取消临时启用/.test(p));
    truthy(/function renderFocus\(\)/.test(p));
    truthy(/chk-focus'\)\.addEventListener\('change'/.test(p));
    truthy(/保存失败：[\s\S]{0,200}本次改动未生效/.test(p), '失败时要如实 toast 并回滚');
    truthy(/let focusTogglePending = false/.test(p) && /let focusTempPending = false/.test(p),
      '弹窗开关/临时启用要有 pending 状态，保存期间不能被广播触发的渲染抹掉勾');
    truthy(/const shownMode = focusTogglePending \? !!focusToggleValue : !!curFocusMode/.test(p),
      'pending 期间只显示用户刚选中的目标值');
    truthy(/let renderSeq = 0/.test(p) && /if \(seq !== renderSeq\) return/.test(p),
      '旧 render 的任务不能在 await 回来后覆盖新的界面快照');
    truthy(/async function toggleFocusTemp\(\)[\s\S]{0,500}if \(focusTempPending \|\| focusTogglePending\) return/.test(p),
      '临时启用开关要有防重入');
    truthy(/chk-focus'\)\.addEventListener\('change', async \(e\) => \{[\s\S]{0,500}if \(focusTogglePending \|\| focusTempPending\)/.test(p),
      '专注开关要有防并发提交');
    const css = code(readSrc('popup/popup.css'));
    truthy(/\.kh-pop-focus\s*\{/.test(css), '专注模式区要有样式（与弹窗令牌一致）');
  });
};
