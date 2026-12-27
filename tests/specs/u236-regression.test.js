/* tests/specs/u236-regression.test.js — 2.0.23.36：括号等价、锚点缺省不展示、手动重查代次、专注临时启用入口 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy, loadKernel } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pickFn = (src, sig) => {
  const start = src.indexOf(sig);
  truthy(start >= 0, '找不到函数：' + sig);
  const open = src.indexOf('{', start);
  let depth = 0, end = -1;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return src.slice(open, end);
};

module.exports = async function run() {
  const KH = loadKernel();
  const TN = KH.TextNorm;
  const O = KH.ImgOcr;

  suite('2.0.23.36 · 命中/比对文本口径与锚点、重查、专注入口');

  await test('★ 括号中英文/书名号 OCR 误识等价；真实空行仍是硬边界', () => {
    eq(TN.verdict('a（南京）公司', 'a(南京)公司'), 'fold-width', '全角括号与半角括号等价（宽度折叠）');
    eq(TN.verdict('a（南京）公司', 'a《南京》公司'), 'fold-punct', '全角括号与书名号归一为同一等价类');
    truthy(TN.findInText('a《南京》公司', 'a（南京）公司'), 'OCR 把（）读成《》仍可命中');
    truthy(TN.findInText('A 公司', 'a公司'), '大小写与空格不区分');
    falsy(TN.findInText('A\n\n公司', 'a公司'), '真实分段仍是硬边界');
    const rule = { meta: { imgOcrKeyword: 'a（南京）公司' } };
    eq(O.matchedInText(rule, 'a《南京》公司').length, 1, '图片命中词共用同一口径');
  });

  await test('★ 抓取锚点缺失不再回退全文；带 ! / % 组合也不展示', () => {
    const src = read('src/features/fetch.js');
    truthy(/if \(i < 0\) return '';/.test(src), '配置了锚点但原文没有 → 空，不走原样回退');
    truthy(/if \(j < 0\) return '';/.test(src), 'between 右锚缺失 → 空');
    truthy(/if \(anchor == null \|\| anchor === ''\) return t;/.test(src), '未配置锚点才原样返回');
    truthy(/if \(item\.anchor\) rows = rows\.filter/.test(src), '截空的整行要在取值出口被丢弃，动态词 via extractFor 同步不展示');
  });

  await test('★ 手动重查绕过旧占位、保留上次结论，旧代次晚到不算账', () => {
    const note = read('src/features/important-note.js');
    const enqueue = new Function('return function anon(key, title, icon, dev, pkg, front)' + pickFn(note, 'riskEnqueue(key, title, icon, dev, pkg, front) {'))();
    const fake = {
      _riskMap: { k: { at: 1, pending: true, prev: { at: 1, verdict: 'safe' } } },
      _riskQueue: [{ key: 'k', old: true }], _riskPending: { k: true },
      saveRiskCache() { this.saved = (this.saved || 0) + 1; },
      riskRun(job) { this.ran = job; },
      riskPump() { this.pumped = true; }
    };
    enqueue.call(fake, 'k', 'T', '', '', '', true, true);
    truthy(fake.ran && fake.ran.force === true && fake.ran.seq > 0, '手动重查立即另发一趟并带新代次');
    eq(fake._riskQueue.length, 0, '同卡旧排队项清掉');
    eq(fake._riskMap.k.pending, true, '立刻显示核验中');
    eq(fake._riskMap.k.prev.verdict, 'safe', '上次结论留住');
    eq(fake.saved, 1);

    const settle = new Function('return function anon(job, res, late)' + pickFn(note, 'riskSettle(job, res, late) {'))();
    const sf = {
      _riskJobs: { k: { seq: 2 } }, _riskMap: { k: { at: 1, pending: true, prev: { at: 1, verdict: 'safe' } } },
      _riskPending: { k: true },
      saveRiskCache() { this.saved = true; }, paintVerdictsAll() { this.painted = true; }
    };
    settle.call(sf, { key: 'k', seq: 1 }, { ok: false, error: '旧请求晚到失败' }, false);
    eq(sf._riskMap.k.pending, true, '旧代次失败不得把新占位改写成未查明');
    truthy(!sf.saved, '旧代次不落盘、不重画');
    settle.call(sf, { key: 'k', seq: 1 }, { ok: true, data: { verdict: 'risky' } }, true);
    eq(sf._riskMap.k.pending, true, '旧代次晚到成功也不得覆盖新请求');
    settle.call(sf, { key: 'k', seq: 2 }, { ok: true, data: { verdict: 'safe', iconRisk: 'none' }, text: 'ok' }, false);
    eq(sf._riskMap.k.pending, undefined, '当前代次成功正常落账');
    eq(sf._riskMap.k.verdict, 'safe');
    truthy(sf.saved && sf.painted);
  });

  await test('★ 后台强制重查开新代次；旧任务不再落盘；九问 EMPTY 自动重试一次', () => {
    const sw = read('background/service-worker.js');
    truthy(/const RISK_EPOCH = new Map\(\)/.test(sw));
    truthy(/if \(force && key\) \{[\s\S]{0,160}RISK_EPOCH\.set\(key, \(RISK_EPOCH\.get\(key\) \|\| 0\) \+ 1\);[\s\S]{0,80}RISK_INFLIGHT\.delete\(key\)/.test(sw), 'force 作废旧在飞');
    truthy(/__riskSeq: seq/.test(sw) && /RISK_EPOCH\.get\(key\) \|\| 0\) !== resultSeq\) return false;/.test(sw), '旧代次结果不得写回缓存');
    truthy(/force: !!job\.force/.test(read('src/features/important-note.js')), '请求把 force 传给后台');
    const ai = read('background/ai.js');
    truthy(/r && !r\.ok && r\.code === 'EMPTY'[\s\S]{0,180}r = await self\.KhJiuwen\.ask/.test(ai), '仅空流自动重试一次');
  });

  await test('★ 专注区有独立临时启用按钮，不依赖站点卡内容脚本回执', () => {
    const html = read('popup/popup.html');
    const js = read('popup/popup.js');
    truthy(/id="popup-focus"|id="pop-focus"/.test(html), '专注区存在');
    truthy(/id="btn-focus-temp"[^>]*>临时启用本标签页</.test(html), '专注区内有自己的临时启用按钮');
    truthy(/function paintFocusTempButton\(\)/.test(js) && /\$\('btn-focus-temp'\)\.addEventListener\('click'/.test(js));
    const paint = pickFn(js, 'paintFocusTempButton() {');
    truthy(/curFocusMode && \(curFocusRole === 'other' \|\| curFocusRole === 'temp'\)/.test(paint), '其他标签页/临时启用都显示对应动作');
    falsy(/eff/.test(paint), '按钮显隐不看内容脚本是否可达');
    truthy(/\.kh-pop-focus-temp\s*\{/.test(read('popup/popup.css')) && /\.kh-pop-focus-temp\[hidden\]/.test(read('popup/popup.css')));
  });
};
