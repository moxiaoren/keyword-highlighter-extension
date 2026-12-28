/* tests/specs/tab-lifecycle.test.js — 【P1 · 多标签生命周期】
 * 可见标签页独占运行态：隐藏先给很短的宽限，快速切回不重建；宽限结束完整下线，
 * 并通知后台释放本标签页的 PDF 字节/缩略图/OCR 队列；切回可见时重建。
 * 专注模式区分角色：普通页与临时启用页（temp）隐藏后仍回收；
 * 专注标签页本身（owner）隐藏保留同一运行态，切回不 boot/rebuild，失去身份则仍回收。 */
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
  let focus = { mode: false, allowed: true, role: 'off' };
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
      TAB_SWITCH: 't', TAB_SUSPEND: 'suspend', STATE_QUERY: 'state',
      TAB_HIGHLIGHT_ACTIVE: 'highlightActive', TAB_OTHER_HIGHLIGHTED: 'otherHighlighted'
    },
    state: { booted: false, siteEnabled: false },
    SiteRules: {
      markTabDisabled() {},
      markFocus(v) {
        focus = { mode: v.mode === true, allowed: v.allowed !== false, role: v.role || 'off' };
      },
      focusInfo() { return { mode: focus.mode, gated: focus.mode && focus.allowed === false, role: focus.role }; }
    },
    Scheduler: { cancelInactiveClear() { calls.push('cancel'); }, noteTabSwitch() {} },
    Fetch: { applyPdfStash() { calls.push('pdfStash'); }, clearLocalPdfCache() { calls.push('clearPdf'); } },
    markState(on) {
      attrs['data-kh-state'] = on ? 'on' : 'off';
      if (typeof KH.onHighlightState === 'function') KH.onHighlightState(!!on);
    },
    async boot() { calls.push('boot'); KH.state.booted = true; KH.state.siteEnabled = true; return true; },
    destroy() { calls.push('destroy'); KH.state.booted = false; KH.state.siteEnabled = false; }
  };
  const runtime = {
    sendMessage(msg) {
      sent.push(msg && msg.type);
      if (msg && msg.type === KH.MSG.TAB_DISABLED_QUERY) {
        return Promise.resolve({
          ok: true, disabled: false,
          focusMode: responses.focus.mode, focusAllowed: responses.focus.allowed,
          focusRole: responses.focus.role
        });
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
    fireMessage(msg) {
      if (onMessage) onMessage(msg, {}, () => {});
    },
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
const hideTimers = (m) => Array.from(m.timers.values()).filter((t) => t.ms === 800).length;

module.exports = async function run() {
  suite('P1 · 多标签页隐藏回收与前台恢复');
  await test('★ 后台标签不 boot；隐藏本身不销毁；只有另一页真实高亮才回收，切回重建', async () => {
    const m = mountContent(true);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 0, '初始就在后台的标签页不得启动');
    eq(m.attrs['data-kh-state'], 'off', '后台标签页保持轻量下线标记');
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 1, '切回可见后启动一次');
    eq(m.attrs['data-kh-state'], 'on');
    truthy(m.sent.includes('highlightActive'), '真正启动高亮后要上报前台高亮激活');
    m.fireVisibility(true);
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 0, '隐藏不销毁现场');
    eq(m.calls.filter((c) => c === 'boot').length, 1, '切回不重建');
    eq(hideTimers(m), 0, '隐藏不再安排旧版 800ms 自动销毁定时');
    m.fireVisibility(true);   /* 真实后台标签此时不可见；前面只是验证快速来回不重建 */
    m.fireMessage({ type: m.KH.MSG.TAB_OTHER_HIGHLIGHTED, tabId: 2 });
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 1, '另一个标签页真的高亮后才完整下线');
    truthy(m.calls.includes('clearPdf'), '释放内容侧 PDF 字节缓存');
    truthy(m.sent.includes('suspend'), '通知后台释放该标签页资源');
    eq(m.KH.state.booted, false);
    eq(m.attrs['data-kh-state'], 'off');
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 2, '被真实高亮页回收后切回按最新配置重建一次');
    eq(m.attrs['data-kh-state'], 'on');
  });
  await test('★ 专注 owner 切到非专注页保留同一运行态：不销毁、不排定时器、切回零 boot/rebuild', async () => {
    const m = mountContent(false);
    m.setFocus({ mode: true, allowed: true, role: 'owner' });
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 1, '专注 owner 前台正常启动一次');
    eq(hideTimers(m), 0, '启动完成后没有遗留的休眠定时器');
    m.fireVisibility(true);
    eq(hideTimers(m), 0, 'owner 隐藏不安排后台休眠定时器');
    m.fireMessage({ type: m.KH.MSG.TAB_SWITCH, url: 'https://non-focus.example.test/' });
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 0, '新页未产生真实高亮信号时不销毁旧页');
    eq(m.calls.filter((c) => c === 'boot').length, 1, 'owner 隐藏期间不重建');
    eq(m.attrs['data-kh-state'], 'on', 'owner 后台仍保持原运行态');
    truthy(!m.sent.includes('suspend'), 'owner 未被当作后台休眠页释放运行态');
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 1, '切回专注 owner 不重新 boot');
    eq(m.calls.filter((c) => c === 'destroy').length, 0, '切回专注 owner 不先销毁');
    eq(m.attrs['data-kh-state'], 'on');
  });
  await test('★ 临时启用页隐藏也保留运行态；只有另一页真实高亮才回收', async () => {
    const m = mountContent(false);
    m.setFocus({ mode: true, allowed: true, role: 'temp' });
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 1, '前台临时启用页正常启动');
    m.fireVisibility(true);
    await flush();
    eq(hideTimers(m), 0, '隐藏后不再安排自动销毁');
    eq(m.calls.filter((c) => c === 'destroy').length, 0, '仅隐藏不销毁');
    m.fireMessage({ type: m.KH.MSG.TAB_OTHER_HIGHLIGHTED, tabId: 3 });
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 1, '另一页真实高亮后完整下线');
    truthy(m.sent.includes('suspend'), '临时启用页隐藏释放后台占用与后台标签页缓存');
    eq(m.attrs['data-kh-state'], 'off');
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 2, '临时启用页切回可见重建一次');
  });
  await test('★ owner 隐藏期间专注关闭或失去角色：仍会被推送回收，不把后台页永久留在运行态', async () => {
    const m = mountContent(false);
    m.setFocus({ mode: true, allowed: true, role: 'owner' });
    await flush();
    m.fireVisibility(true);
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 0, 'owner 刚隐藏时仍在运行');
    m.setFocus({ mode: false, allowed: true, role: 'off' });
    m.fireMessage({ type: m.KH.MSG.FOCUS_CHANGED });
    await flush();
    eq(m.calls.filter((c) => c === 'destroy').length, 1, '隐藏 owner 失去专注身份后正常销毁');
    truthy(m.sent.includes('suspend'), '失去 owner 身份后释放该标签页资源');
    eq(m.attrs['data-kh-state'], 'off');
    m.setFocus({ mode: true, allowed: true, role: 'owner' });
    m.fireVisibility(false);
    await flush();
    eq(m.calls.filter((c) => c === 'boot').length, 2, '重新获得可见 owner 身份后只启动一次');
  });
  await test('★ 后台协议与接线：缩略图按标签取消、标签关闭清理、内容销毁发送取消', async () => {
    const proto = readSrc('src/core/protocol.js');
    const sw = readSrc('background/service-worker.js');
    const note = readSrc('src/features/important-note.js');
    const sched = readSrc('src/core/scheduler.js');
    truthy(/IMG_THUMB_CANCEL\s*:/.test(proto) && /TAB_SUSPEND\s*:/.test(proto), '协议要有取消缩略图与标签休眠消息');
    truthy(/TAB_HIGHLIGHT_ACTIVE\s*:/.test(proto) && /TAB_OTHER_HIGHLIGHTED\s*:/.test(proto), '协议要有真实高亮激活与其它页高亮广播消息');
    truthy(/\[MSG\.TAB_HIGHLIGHT_ACTIVE\]/.test(sw) && /TAB_OTHER_HIGHLIGHTED/.test(sw), '后台要核实前景并广播其它页高亮');
    truthy(/function imgThumbCancelTab\(/.test(sw) && /\[MSG\.IMG_THUMB_CANCEL\]/.test(sw), '后台要按标签取消缩略图');
    truthy(/\[MSG\.TAB_SUSPEND\]/.test(sw) && /imgThumbCancelTab\(tabId\)/.test(sw), '标签休眠与关闭都要回收缩略图队列');
    truthy(/KH\.MSG\.IMG_THUMB_CANCEL/.test(note) && /clearLocalPdfCache/.test(readSrc('src/features/fetch.js')), '销毁/休眠要撤销未完成的小图与本地 PDF 字节');
    truthy(/_externalLifecycle/.test(sched), '真实内容脚本交给统一生命周期调度');
  });
};
