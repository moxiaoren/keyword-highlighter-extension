/* tests/specs/risk-v4.test.js — 深查 v4：包名判断违规网站、固定 10 市场、详细依据 detail（2.0.19.30 · m14593）
 * ----------------------------------------------------------------------------
 * 用户口径：「包名增加一个作用（判断是否涉及违规网站）」「主流市场检索改为固定操作，固定去
 *   苹果、华为、小米、OPPO、荣耀、vivo、应用宝、百度、360、魅族」「输出增加较为详细的依据，
 *   默认只展示简单描述，点依据展示判断细节和原因」。这一组锁四件事：
 *   ① 提示词文档 v4 真的写了 pkgRisk / detail / 10 个市场，且示例覆盖新旧情况；
 *   ② 太极通道的提示词同步了同一套口径；
 *   ③ parseRisk 收下 pkgRisk 与 detail（旧模型不给也不报错）；
 *   ④ 卡片正文只用 why，依据面板才展开 detail / pkgRisk / 市场 / 开发者。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { test, eq, truthy } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const MARKETS = '苹果? 华为? 小米? OPPO? 荣耀? vivo? 应用宝? 百度? 360? 魅族?';

function loadAi(aiSeed, reply) {
  const store = { ai: Object.assign({ enabled: true }, aiSeed) };
  const calls = { taiji: [], jiuwen: [] };
  const sandbox = {
    console: console, setTimeout: setTimeout, clearTimeout: clearTimeout,
    URL: URL, btoa: btoa, TextDecoder: TextDecoder, TextEncoder: TextEncoder,
    AbortController: AbortController, Blob: Blob, FormData: FormData,
    chrome: {
      storage: { local: { get: () => Promise.resolve(store), set: () => Promise.resolve() }, onChanged: { addListener() {} } },
      runtime: { getManifest: () => ({ version: '2.0.20' }) }
    },
    fetch: () => Promise.reject(new Error('这组用例不许联网'))
  };
  sandbox.self = sandbox;
  sandbox.self.KH = H.KH;
  sandbox.self.KhTaiji = { chat(m) { calls.taiji.push(m || {}); return Promise.resolve({ ok: true, text: reply }); } };
  sandbox.self.KhJiuwen = { ask(m) { calls.jiuwen.push(m || {}); return Promise.resolve({ ok: true, text: reply }); } };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('background/ai.js'), ctx, { filename: 'background/ai.js' });
  return { AI: sandbox.self.KhAi, calls: calls };
}

module.exports = async function run() {
  H.KH = require('../bootstrap').KH;

  await test('★ 提示词文档 v4：包名判断违规网站、固定 10 个市场、detail 与 600 字上限', () => {
    const doc = read('docs/九问应用-系统提示词.md');
    truthy(doc.indexOf('AI 深查 v4') >= 0, '文档标题要标 v4');
    truthy(doc.indexOf('包名有两个用途') >= 0, '包名要写明两个用途（区分换皮 / 判断违规网站）');
    truthy(doc.indexOf('pkgRisk') >= 0 && doc.indexOf('pkgRisk=none') >= 0, 'pkgRisk 字段与缺省口径都要写进提示词');
    truthy(doc.indexOf('detail') >= 0, 'detail 字段要写进提示词');
    truthy(doc.indexOf(MARKETS) >= 0, '10 个市场必须按固定顺序写进提示词');
    truthy(doc.indexOf('百度手机助手') >= 0 && doc.indexOf('360 手机助手') >= 0 && doc.indexOf('魅族应用商店') >= 0, '新增的三个市场要点名');
    truthy(doc.indexOf('600 字') >= 0, '平台配置的最大回复长度要抬到 600 字，否则 JSON 被截断');
    truthy(doc.indexOf('包名核验') >= 0, '判定顺序里要有包名核验这一步');
    const ex = doc.split('# 示例')[1] || '';
    eq((ex.match(/^输入：/gm) || []).length, 11, '示例要 11 条（历史 8 条 + 包名两例 + 正常一例）');
    truthy(ex.indexOf('星空体育') >= 0 && ex.indexOf('pkgRisk":"risky') >= 0, '要有「包名指向违规博彩站点」的例子');
    truthy(ex.indexOf('com.tencent.mm') >= 0 && ex.indexOf('不一致') >= 0, '要有「包名与名称不一致」的例子');
  });

  await test('★ 太极通道提示词同步：10 个市场、包名核验、pkgRisk/detail 骨架', async () => {
    const a = loadAi({ channel: 'taiji' }, '{"verdict":"safe","why":"桩"}');
    await a.AI.riskCheck({ title: '薄荷记账', dev: '杭州薄荷科技有限公司', pkg: 'com.mint.ledger' });
    const p = String(a.calls.taiji[0].messages[0].content || '');
    truthy(p.indexOf('固定动作，每次都要做') >= 0, '市场是固定动作');
    truthy(p.indexOf(MARKETS) >= 0, '10 个市场按固定顺序出现在提示词里');
    truthy(p.indexOf('③之二·核验包名') >= 0, '要有包名核验这一步');
    truthy(p.indexOf('"pkgRisk"') >= 0 && p.indexOf('"detail"') >= 0, 'JSON 骨架要带 pkgRisk 与 detail');
    truthy(p.indexOf('包名：com.mint.ledger') >= 0, '包名照旧送给模型');
  });

  await test('★ parseRisk 收下 pkgRisk 与 detail（旧模型缺字段不报错）', async () => {
    const reply = JSON.stringify({
      verdict: 'suspect', pkgRisk: 'risky', detail: '按包名搜到博彩站下载页', why: '包名指向违规站点',
      markets: MARKETS, cats: ['赌博'], devRisk: 'none', iconRisk: 'unknown', srcs: []
    });
    const a = loadAi({ channel: 'taiji' }, reply);
    const r = await a.AI.riskCheck({ title: '星空体育', pkg: 'com.xk.sports.bet' });
    truthy(r.ok, r.error || '');
    eq(r.data.pkgRisk, 'risky');
    eq(r.data.detail, '按包名搜到博彩站下载页');
    eq(r.data.markets, MARKETS, '10 个市场原样保留');
    const b = loadAi({ channel: 'taiji' }, '{"verdict":"safe","why":"只有一句话"}');
    const r2 = await b.AI.riskCheck({ title: '薄荷记账' });
    truthy(r2.ok, r2.error || '');
    eq(r2.data.pkgRisk, '', '旧模型没给 pkgRisk 就留空（卡片按缺省不显示）');
    eq(r2.data.detail, '', '旧模型没给 detail 就留空');
  });

  await test('★ 卡片：正文只放 why，依据面板才展开细节与包名', () => {
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('bodyTxt = aiWhy') >= 0, '正文仍用 why，不要把 detail 塞进正文');
    truthy(src.indexOf('addRow(String(V.riskWhyDetail') >= 0, '依据面板要有「细节」行');
    truthy(src.indexOf('addRow(String(V.riskWhyPkg') >= 0, '依据面板要有「包名」行');
    truthy(src.indexOf('pkgMap = { none: V.riskPkgNone') >= 0, '包名三档要翻成人话');
    const copy = read('src/ui/ocr-copy.js');
    ['riskWhyJudge', 'riskWhyDetail', 'riskWhyPkg', 'riskPkgNone', 'riskPkgSuspect', 'riskPkgRisky'].forEach((k) => {
      truthy(copy.indexOf(k + ':') >= 0, '缺文案键 ' + k);
    });
  });

  await test('★ 2.0.20 依据面板：有自己的容器、字号与对比度提一档、可收起带 aria', () => {
    const src = read('src/features/important-note.js');
    const i = src.indexOf('.khin-ai-why2 {');
    truthy(i >= 0, '依据面板要有独立容器规则');
    const block = src.slice(i, i + 460);
    truthy(block.indexOf('padding: 7px 9px 8px') >= 0, '容器要有内边距');
    truthy(block.indexOf('background: #fff') >= 0, '容器要有自己的底色');
    truthy(block.indexOf('border: 1px solid #e2e8f2') >= 0, '容器要有细边');
    truthy(block.indexOf('border-radius: 7px') >= 0, '容器要圆角');
    truthy(block.indexOf('font-size: 10.5px') >= 0, '字号不能还是 9.5px');
    truthy(block.indexOf('color: #43506a') >= 0, '正文颜色要看不清了');
    truthy(src.indexOf('.khin-ai-why-row:first-child { margin-top: 0; }') >= 0, '第一行不要多出上边距');
    truthy(src.indexOf('color: #2b3a52; margin-right: 1px;') >= 0, '标签要更深一档');
    truthy(src.indexOf("more.setAttribute('aria-expanded', 'false')") >= 0, '收起要回写 aria-expanded');
    truthy(src.indexOf("more.setAttribute('aria-expanded', 'true')") >= 0, '展开要回写 aria-expanded');
    const copy = read('src/ui/ocr-copy.js');
    truthy(copy.indexOf('riskWhyTip:') >= 0, '「依据」要有悬停提示');
  });
};
