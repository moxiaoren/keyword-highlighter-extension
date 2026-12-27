/* tests/specs/panel-refresh.test.js — 【P1 · 单页面板刷新边界】
 * 异步来源（OCR/实体/核验/读缓存）登记同一帧刷新；直接同步 refresh 会作废排队帧；
 * 面板销毁撤销排队帧/OCR 帧/实体定时器，旧异步回调不得重绘新面板。 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const panel = KH.ImportantNote.panel;
  suite('P1 · 单页刷新边界与旧异步结果隔离');

  await test('★ 同一轮多次 requestRefresh 合并为一次，且同步 refresh 作废旧排队帧', async () => {
    const savedRaf = global.requestAnimationFrame;
    const savedHost = panel.host;
    const savedRender = panel.render;
    const savedAll = KH.registry && KH.registry.all;
    const before = KH.ImportantNote.perfSnapshot();
    let renders = 0;
    global.requestAnimationFrame = undefined;
    try {
      panel.host = {};
      panel.render = function () { renders++; };
      if (KH.registry) KH.registry.all = () => [];
      eq(panel.requestRefresh('ocr'), true, '首次登记应排入一帧');
      eq(panel.requestRefresh('entity-ready'), false, '同帧后续通知应合并');
      eq(panel.requestRefresh('reg-verify'), false, '同帧后续通知应合并');
      eq(renders, 0, '排队期间不立即重绘');
      await sleep(20);
      eq(renders, 1, '一轮通知只真正刷新一次');
      const after = KH.ImportantNote.perfSnapshot();
      truthy(after.refreshQueued - before.refreshQueued >= 1, '记录入队次数');
      truthy(after.refreshCoalesced - before.refreshCoalesced >= 2, '记录被合并次数');
      truthy(after.refreshFlushes - before.refreshFlushes >= 1, '记录实际刷新帧');
      /* 排队未执行时，同步 refresh 直接作废它（最新的同步结果已在本次 render 落地）。 */
      renders = 0;
      eq(panel.requestRefresh('ocr'), true);
      panel.refresh('manual-sync');
      eq(renders, 1, '同步 refresh 立即重绘一次');
      await sleep(20);
      eq(renders, 1, '被作废的排队帧不能再补一次重绘');
      const end = KH.ImportantNote.perfSnapshot();
      truthy(end.refreshSuperseded - after.refreshSuperseded >= 1, '记录被同步刷新取代的排队帧');
    } finally {
      if (savedRaf === undefined) delete global.requestAnimationFrame;
      else global.requestAnimationFrame = savedRaf;
      panel.host = savedHost;
      panel.render = savedRender;
      if (KH.registry && savedAll) KH.registry.all = savedAll;
    }
  });

  await test('★ 无面板时异步刷新直接丢弃；销毁撤销排队帧与 OCR/实体定时器，旧回调有代数守卫', () => {
    const savedHost = panel.host;
    const before = KH.ImportantNote.perfSnapshot();
    try {
      panel.host = null;
      eq(panel.requestRefresh('late'), false, '无面板不登记刷新');
      eq(KH.ImportantNote.perfSnapshot().refreshDropped, before.refreshDropped + 1, '丢弃计数可观测');
    } finally {
      panel.host = savedHost;
    }
    const src = readSrc('src/features/important-note.js');
    truthy(/destroy\(\) \{[\s\S]{0,300}this\.epoch = \(this\.epoch \|\| 0\) \+ 1;[\s\S]{0,160}cancelPendingRefresh\(true\);[\s\S]{0,100}cancelPanelAsyncTimers\(\);/.test(src),
      'destroy 必须递增代数并撤销排队刷新、OCR 帧与实体定时器');
    truthy(/function cancelPanelAsyncTimers\(\) \{[\s\S]{0,700}clearTimeout\(ocrRaf\)[\s\S]{0,240}cancelAnimationFrame\(ocrRaf\)[\s\S]{0,300}clearTimeout\(entReadyTimer\)/.test(src),
      '撤销需同时覆盖 rAF / 兜底 timer 与实体 300ms 定时器');
    truthy(/const done = \(obj\) => \{[\s\S]{0,220}if \(epoch !== \(this\.epoch \|\| 0\)\) return;[\s\S]{0,1300}this\.requestRefresh\('risk-cache'\)/.test(src),
      '读缓存回调只刷新同一代面板');
    truthy(/const epoch = panel\.epoch \|\| 0;[\s\S]{0,260}panel\.host && \(panel\.epoch \|\| 0\) === epoch\) panel\.requestRefresh\('entity-ready'\)/.test(src),
      '实体定时器回调需核对面板代数');
    truthy(/panel\.host\) continue|perfCounters\.ocrStaleDrops\+\+; return;|if \(panelDetached && !panel\.host\) \{ perfCounters\.ocrFlushSkipped\+\+; perfCounters\.ocrStaleDrops\+\+; return; \}/.test(src),
      '已销毁面板的 OCR 晚到帧只记丢弃，不重绘');
    ['risk-cache', 'entity-ready', 'reg-verify', 'ocr'].forEach((reason) => {
      truthy(src.indexOf("requestRefresh('" + reason + "')") > 0, reason + ' 应走统一刷新入口');
    });
  });

  await test('★ 首次右键 OCR 仍允许 renderImg 创建面板（不能按无 host 一刀切丢弃）', () => {
    const src = readSrc('src/features/important-note.js');
    truthy(/panelDetached = false;/.test(src) && /if \(panelDetached && !panel\.host\)/.test(src),
      '只有销毁后的晚到帧才丢弃，首次无 host 的右键结果仍进入 renderImg');
    truthy(/perfCounters\.renderCalls\+\+;[\s\S]{0,220}panelDetached = false;/.test(src),
      '新渲染到达时恢复接收异步刷新');
  });
};
