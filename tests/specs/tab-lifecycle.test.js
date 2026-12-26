/* tests/specs/tab-lifecycle.test.js — 【P1 · 多标签生命周期】
 * 可见标签页独占运行态：隐藏先给很短的宽限，快速切回不重建；宽限结束完整下线，
 * 并通知后台释放本标签页的 PDF 字节/缩略图/OCR 队列；切回可见时重建。
 * 专注模式下被允许的 owner/temp 页也遵守同一条隐藏回收规则。 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function mountContent(initialHidden) {
  const src = readSrc('content/content.js');
  const calls = [];
  let focus = { mode: false, allowed: true };
  const responses = { focus: focus };
  let onMessage = null;
  let visHandler = null;
  let pagehide = null;
  let pageshow = null;
  const timers = new Map();
  let timerSeq = 0;
  const attrs = {};
  const sent = [];
  const doc = {
    readyState: 'loading', hidden: !!initialHidden,
    visibilityState: initialHidden ? 'hidden' : 'visible',
    documentElement: { setAttribute(k, v) { attrs[k] = v; } },
    body: { innerText: '' },
    addEventListener(type, fn) { if (type === 'visibilitychange') visHandler = fn; },
    removeEventListener() {}
  };
  const KH = {
    MSG: {
      TAB_DISABLED_QUERY: 'q', POLICY_CACHE: 'p', GLOBAL_CHANGED: 'g',
      TAB_DISABLED_CHANGED: 'd', FOCUS_CHANGED: 'f', SITE_CHANGED: 's',
      TAB_SWITCH: 't', TAB_SUSPEND: 'suspend', STATE_QUERY: 'state'
    },
    state: { booted: false, siteEnabled: false },
    SiteRules: {
      markTabDisabled() {},
      markFocus(v) { focus = { mode: v.mode === true, allowed: v.allowed !== false }; },
      focusInfo() { return { mode: focus.mode, gated: focus.mode && focus.allowed === false }; }
    },
    Scheduler: { cancelInactiveClear() { calls.push('cancel'); }, noteTabSwitch() {} },
    Fetch: { applyPdfStash() { calls.push('pdfStash'); }, clearLocalPdfCache() { calls.push('clearPdf'); } },
    markState(on) { attrs['data-kh-state'] = on ? 'on' : 'off'; },
    async boot() { calls.push('boot'); KH.state.booted = true; KH.state.siteEnabled = true; return true; },
    destroy() { calls.push('destroy'); KH.state.booted = false; KH.state.siteEnabled = false; }
  };
  const runtime = {
    sendMessage(msg) {
      sent.push(msg && msg.type);
      if (msg && msg.type === KH.MSG.TAB_DISABLED_QUERY) {
        return Promise.resolve({ ok: true, disabled: false, focusMode: responses.focus.mode, focusAllowed: responses.focus.allowed });
      }
      return Promise.resolve({ ok: true });
    },
    onMessage: { addListener(fn) { onMessage = fn; } },
    getManifest() { return { version: 'test' }; },
    lastError: null
  };
  const win = {
    KH, top: {},
    addEventListener(type, fn) { if (type === 'pagehide') pagehide = fn; if (type === 'pageshow') pageshow = fn; },
    removeEventListener() {}
  };
  const quiet = { debug() {}, log() {}, warn() {}, error() {} };
  new Function('window', 'document', 'chrome', 'location', 'console', 'setTimeout', 'clearTimeout', src)(
    win, doc, { runtime, storage: { onChanged: { addListener() {} } } },
    { href: 'https://example.test/', hostname: 'example.test' }, quiet,
    (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    (id) => { timers.delete(id); }
  );
  return {
    KH, calls, responses, attrs, sent, doc, timers,
    setFocus(v) { focus = v; responses.focus = v; },
    fireVisibility(hidden) {
      doc.hidden = !!hidden;
      doc.visibilityState = hidden ? 'hidden' : 'visible';
      if (visHandler) visHandler();
    },
    runTimers(ms) {
      for (const [id, t] of Array.from(timers.entries())) {
        if (t.ms !== ms) continue;
        timers.delete(id);
        t.fn();
      }
    }
  };
}
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

module.exports = async function run() {
  suite('P1 · 多标签页隐藏回收与前台恢复');
  await test('★ 后台标签页启动不 boot；快速切回不重建；隐藏宽限后释放并通知后台；可见再恢复', async () => {
    const m = mountContent(true);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 0, '初始就在后台的标签页不得启动');
    eq(m.attrs['data-kh-state'], 'off', '后台标签页保持轻量下线标记');
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 1, '切回可见后启动一次');
    eq(m.attrs['data-kh-state'], 'on');
    m.fireVisibility(true);
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 0, '宽限内切回不销毁现场');
    eq(m.calls.filter((c) => c === 'boot').length, 1, '宽限内切回不重建');
    m.fireVisibility(true);
    m.runTimers(800);
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 1, '隐藏宽限结束完整下线');
    truthy(m.calls.includes('clearPdf'), '释放内容侧 PDF 字节缓存');
    truthy(m.sent.includes('suspend'), '通知后台释放该标签页资源');
    eq(m.KH.state.booted, false);
    eq(m.attrs['data-kh-state'], 'off');
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 2, '切回可见按最新配置重建一次');
    eq(m.attrs['data-kh-state'], 'on');
  });
  await test('★ 专注模式允许的临时/owner 页切到后台也休眠，不在后台保留完整运行态', async () => {
    const m = mountContent(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 1, '前台允许页正常启动');
    m.setFocus({ mode: true, allowed: true });
    m.fireVisibility(true);
    m.runTimers(800);
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 1, '允许页隐藏宽限结束也完整下线');
    truthy(m.sent.includes('suspend'), '允许页隐藏也要释放后台占用');
    eq(m.attrs['data-kh-state'], 'off');
  });
  await test('★ 后台协议与接线：缩略图按标签取消、标签关闭清理、内容销毁发送取消', async () => {
    const proto = readSrc('src/core/protocol.js');
    const sw = readSrc('background/service-worker.js');
    const note = readSrc('src/features/important-note.js');
    const sched = readSrc('src/core/scheduler.js');
    truthy(/IMG_THUMB_CANCEL\s*:/.test(proto) && /TAB_SUSPEND\s*:/.test(proto), '协议要有取消缩略图与标签休眠消息');
    truthy(/function imgThumbCancelTab\(/.test(sw) && /\[MSG\.IMG_THUMB_CANCEL\]/.test(sw), '后台要按标签取消缩略图');
    truthy(/\[MSG\.TAB_SUSPEND\]/.test(sw) && /imgThumbCancelTab\(tabId\)/.test(sw), '标签休眠与关闭都要回收缩略图队列');
    truthy(/KH\.MSG\.IMG_THUMB_CANCEL/.test(note) && /clearLocalPdfCache/.test(readSrc('src/features/fetch.js')), '销毁/休眠要撤销未完成的小图与本地 PDF 字节');
    truthy(/_externalLifecycle/.test(sched), '真实内容脚本交给统一生命周期调度');
  });
};
