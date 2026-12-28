/* tests/specs/ocr-recovery.test.js — 旧页在途 OCR 的协作中止与后台强制回收
 * 用户现场：上一张/上一页的 OCR 还在跑，切到当前页后当前页 OCR 长期卡在识别中。
 * 这里用两条执行链锁住修复：
 *   1) 真实 offscreen 队列：取消会标中止在跑任务、摘掉旧页排队任务，旧页不再占住下一个请求；
 *   2) 后台 OcrHost：回执正常时等 cancelled 结果收口；回执卡死/结果不来时关闭并重建 offscreen，
 *      重派其它页面未取消的在途任务，并让恢复期间新到的任务等到重建完成后再发。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const fs = require('fs');
const path = require('path');
const { KH } = require('../bootstrap');
const MSG = KH.MSG;
const { loadOffscreen, MSG: OFF_MSG } = require('./ocr-long-image.test.js');

function read(rel) { return fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8'); }

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitUntil(fn, label, ms) {
  const end = Date.now() + (ms || 2500);
  while (Date.now() < end) {
    let v;
    try { v = fn(); } catch (e) { v = false; }
    if (v) return v;
    await sleep(8);
  }
  throw new Error('等待超时：' + label);
}

function loadHost(opts) {
  const o = opts || {};
  const events = [];
  let open = false;
  let creates = 0;
  let closes = 0;
  const chrome = {
    offscreen: {
      createDocument: async () => {
        if (open) throw new Error('Only a single offscreen document may be created.');
        open = true; creates += 1; events.push({ kind: 'create' });
      },
      closeDocument: async () => {
        if (!open) throw new Error('No current offscreen document.');
        open = false; closes += 1; events.push({ kind: 'close' });
      }
    },
    runtime: {
      lastError: null,
      sendMessage: (payload, cb) => {
        events.push({ kind: 'send', type: payload && payload.type, requestId: payload && payload.requestId, payload: payload });
        if (payload && payload.type === MSG.OCR_CANCEL) {
          if (o.cancelMode === 'active' && typeof cb === 'function') {
            setTimeout(() => cb({ cancelled: 1, activeRequestId: o.activeId }), 5);
          } else if (o.cancelMode === 'empty' && typeof cb === 'function') {
            setTimeout(() => cb({ cancelled: 1, activeRequestId: '' }), 5);
          }
          /* cancelMode=hang：模拟引擎主线程卡死，取消回执永远不来。 */
          return;
        }
        if (typeof cb === 'function') cb({ ok: true });
      }
    },
    tabs: { sendMessage: async () => {} },
    storage: { local: { get: (k, cb) => cb({}) } }
  };
  const selfStub = { KH: { MSG: MSG } };
  new Function('self', 'chrome', 'Date', read('background/ocr.js'))(selfStub, chrome, { now: () => Date.now() });
  return {
    host: selfStub.OcrHost,
    events: events,
    counts: () => ({ creates: creates, closes: closes })
  };
}

const sender = (tabId, frameId) => ({ tab: { id: tabId }, frameId: frameId || 0 });
const image = (pageId, name) => ({ pageId: pageId, src: 'https://a.test/' + name + '.png', keyword: '供应商' });

module.exports = async function run() {
  suite('旧页 OCR 在途隔离：协作中止 + 卡死强制回收（执行型）');

  await test('★ 取消旧页：在跑任务被标中止并回执 activeRequestId，旧页排队任务不执行，新页可正常识别', async () => {
    let releaseFirst = null;
    let holdOld = true;
    const first = new Promise((resolve) => { releaseFirst = resolve; });
    const lines = () => holdOld ? first : Promise.resolve({
      data: { confidence: 90, lines: [{ text: '供应商：新页公司', confidence: 94, bbox: { x0: 4, y0: 20, x1: 180, y1: 42 } }] }
    });
    const env = loadOffscreen({ lines: () => null }, { recognize: lines });
    env.job({ type: MSG.OCR_IMAGE, requestId: 'old-run', tabId: 7, pageId: 'old-page', keyword: '供应商', dataUrl: 'data:,W=320;H=120' });
    env.job({ type: MSG.OCR_IMAGE, requestId: 'old-queued', tabId: 7, pageId: 'old-page', keyword: '供应商', dataUrl: 'data:,W=320;H=120' });
    await waitUntil(() => {
      const d = env.self.__khOcrDebug();
      return d.currentJob && d.currentJob.requestId === 'old-run' && env.calls.recognize >= 1;
    }, '旧页任务进入引擎');
    truthy(env.calls.recognize >= 1, '旧页任务已调用引擎识别');

    const ack = await env.ask({ type: MSG.OCR_CANCEL, tabId: 7, pageId: 'old-page' });
    truthy(ack && ack.ok, '取消应直接回执');
    eq(ack.activeRequestId, 'old-run', '回执必须点名实际标中止的在跑任务，后台才能盯住它回收');
    eq(ack.cancelled, 2, '在跑的一条 + 排队的一条都要撤掉');

    /* 引擎调用此时才返回：runJob 必须立刻在检查点抛 cancelled，而不是继续下一步。 */
    holdOld = false;
    releaseFirst({ data: { confidence: 90, lines: [{ text: '供应商：旧页公司', confidence: 94, bbox: { x0: 4, y0: 20, x1: 180, y1: 42 } }] } });
    const oldRes = await waitUntil(() => env.posts.find((p) => p.type === OFF_MSG.OCR_RESULT && p.requestId === 'old-run' && p.ok === false), '旧页任务收口结果');
    eq(oldRes.code, 'cancelled', '旧页在跑任务应以 cancelled 收口');

    env.job({ type: MSG.OCR_IMAGE, requestId: 'new-page', tabId: 8, pageId: 'new-page', keyword: '供应商', dataUrl: 'data:,W=320;H=120' });
    const newRes = await waitUntil(() => env.posts.find((p) => p.type === OFF_MSG.OCR_RESULT && p.requestId === 'new-page' && p.ok === true), '新页任务识别完成');
    truthy(newRes, '新页任务应拿到正常结果');
    truthy(!env.posts.some((p) => p.type === OFF_MSG.OCR_RESULT && p.requestId === 'old-queued' && p.ok === true), '被摘掉的旧页排队任务不得产出成功结果');
  });

  await test('★ 后台回收：取消回执点名在跑任务 → 等它的 cancelled 结果收口，正常中止不重建 offscreen', async () => {
    const opts = { cancelMode: 'active', activeId: '' };
    const h = loadHost(opts);
    const a = await h.host.submitImage(image('A', 'a'), sender(7));
    const b = await h.host.submitImage(image('B', 'b'), sender(8));
    opts.activeId = a.requestId;

    const cancelAck = await h.host.cancelTab(7, 'A');
    truthy(cancelAck && cancelAck.ok, '后台取消应立即回应，不能等卡住的引擎回执');
    await waitUntil(() => {
      const d = h.host._debug();
      return d.recovery && d.recovery.phase === 'grace' && d.recovery.activeId === a.requestId;
    }, '进入宽限等待在跑任务收口');

    h.host.onOffscreenMessage({ to: 'background', type: MSG.OCR_RESULT, requestId: a.requestId, ok: false, code: 'cancelled' });
    await waitUntil(() => h.host._debug().recovery === null, '正常中止后回收结束');
    const c = h.counts();
    eq(c.closes, 0, '引擎已及时中止就不应关闭 offscreen');
    eq(c.creates, 1, '不应多建一份 offscreen');
    eq(h.host._debug().imageJobs, 1, '旧页任务已摘除，只保留其它页面的在途任务');

    h.host.onOffscreenMessage({ to: 'background', type: MSG.OCR_RESULT, requestId: b.requestId, ok: true });
    eq(h.host._debug().imageJobs, 0, '其它页任务仍能按原 requestId 收口');
  });

  await test('★ 后台强制回收：取消无回执（WASM 卡死）→ 关闭并重建 offscreen，重派其它页任务，恢复期间新提交等待不丢', async () => {
    const h = loadHost({ cancelMode: 'hang' });
    const a = await h.host.submitImage(image('A', 'a'), sender(7));
    const b = await h.host.submitImage(image('B', 'b'), sender(8));
    const t0 = Date.now();
    const ack = await h.host.cancelTab(7, 'A');
    truthy(ack && ack.ok, '取消调用应立刻返回，不跟着旧引擎一起挂住');
    truthy(Date.now() - t0 < 300, '取消回执不能被 500ms 等待拖住');

    /* 回收进行中到达的新页任务：必须先等重建完成，不能塞进即将关闭的旧文档。 */
    const pC = h.host.submitImage(image('C', 'c'), sender(9));
    await waitUntil(() => {
      const d = h.host._debug();
      return d.offscreenResets === 1 && d.recovery === null;
    }, '无回执触发强制重建', 3500);
    const c = await pC;
    truthy(c && c.ok, '恢复期间的新提交应在重建后正常派发');

    const counts = h.counts();
    eq(counts.closes, 1, '卡死时必须 closeDocument 回收旧引擎');
    eq(counts.creates, 2, '回收后必须重新建 offscreen');
    eq(h.host._debug().offscreenResets, 1, '诊断应记录一次强制重置');

    const closeAt = h.events.findIndex((e) => e.kind === 'close');
    truthy(closeAt >= 0, '应有 close 事件');
    const after = h.events.slice(closeAt + 1);
    eq(after.filter((e) => e.kind === 'create').length, 1, '关闭后先重建文档');
    truthy(after.some((e) => e.kind === 'send' && e.type === MSG.OCR_IMAGE && e.requestId === b.requestId), '其它页面未取消的在途任务应按原 requestId 重派');
    truthy(!after.some((e) => e.kind === 'send' && e.requestId === a.requestId), '已取消的旧页任务不得重派');
    eq(after.filter((e) => e.kind === 'send' && e.type === MSG.OCR_IMAGE && e.requestId === c.requestId).length, 1, '恢复期间的新提交重建后只派发一次');
    eq(h.host._debug().imageJobs, 2, '后台只保留其它页与新页任务，旧页任务已摘除');

    h.host.onOffscreenMessage({ to: 'background', type: MSG.OCR_RESULT, requestId: b.requestId, ok: true });
    h.host.onOffscreenMessage({ to: 'background', type: MSG.OCR_RESULT, requestId: c.requestId, ok: true });
    eq(h.host._debug().imageJobs, 0, '重派任务和新任务最终都能收口');
  });

  await test('★ 后台回收：取消回执说没有本次在跑任务 → 立即结束回收，不误重建', async () => {
    const h = loadHost({ cancelMode: 'empty' });
    const a = await h.host.submitImage(image('A', 'a'), sender(7));
    const ack = await h.host.cancelTab(7, 'A');
    truthy(ack && ack.ok);
    await waitUntil(() => h.host._debug().recovery === null, '回执无 activeRequestId 即结束回收');
    const c = h.counts();
    eq(c.closes, 0, '没有卡住的在跑任务时不该关闭 offscreen');
    eq(c.creates, 1, '不该重建 offscreen');
    eq(h.host._debug().imageJobs, 0, '旧页任务路由已清理');
    eq(h.events.filter((e) => e.kind === 'send' && e.requestId === a.requestId).length, 1, '只发过最初一次，不得重派已取消旧页任务');
  });
};
