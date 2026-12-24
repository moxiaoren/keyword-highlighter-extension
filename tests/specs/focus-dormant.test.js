/* tests/specs/focus-dormant.test.js — 【2.0.23.35 需求】专注模式下的生命周期
 * ----------------------------------------------------------------------------
 * 用户口径：其他标签页不触发高亮等功能，切回也不应重建。
 * 这里锁四件事：
 *   ① 调度器在 focus 模式开启时，切走不排延迟清理、切回不请求重建、切页广播不处理；
 *   ② 内容脚本在专注外页面只同步标记，不 boot、不响应配置/门禁热更新；
 *   ③ 被允许的页面重复收到 FOCUS_CHANGED 不重建；临时启用才 boot；被移出后 destroy；
 *   ④ 启动失败可重试、bfcache 恢复可重新 boot（不能卡在 runtimeStarted）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  suite('2.0.23.35 · 专注模式（调度与内容脚本生命周期）');

  await test('★ 调度：专注开启后切走/切回都不清场、不请求重建，切页广播不处理', async () => {
    const { KH } = require('../bootstrap');
    const S = KH.Scheduler;
    const saved = {
      request: S.request, clearInactive: S.clearInactive,
      config: S._config, visHandler: S._visHandler, timer: S._visClearTimer
    };
    const oldClear = KH.Rebuilder.clear;
    const calls = [];
    try {
      KH.SiteRules.markFocus({ mode: true, allowed: true });
      S._config = { siteRules: [], suspendInactiveTab: true };
      S.request = (src) => calls.push('request:' + src);
      S.clearInactive = () => calls.push('clearInactive');
      KH.Rebuilder.clear = () => calls.push('clear');
      S.setupVisibilityWatcher(S._config);
      const oldHidden = document.hidden;
      try {
        document.hidden = true;
        S._visHandler();
        truthy(S._visClearTimer == null, '专注页切走不得排延迟清理');
        document.hidden = false;
        S._visHandler();
      } finally { document.hidden = oldHidden; }
      eq(calls.length, 0, '切走/切回都不清场也不请求重建');
      S._visClearTimer = setTimeout(() => {}, 5000);
      S.noteTabSwitch('https://other.example.com/x');
      eq(calls.length, 0, '专注模式下切页广播不得清理或重建');
    } finally {
      if (S._visHandler) document.removeEventListener('visibilitychange', S._visHandler);
      if (S._visClearTimer) clearTimeout(S._visClearTimer);
      S._visClearTimer = saved.timer || null;
      S._visHandler = saved.visHandler;
      S._config = saved.config;
      S.request = saved.request;
      S.clearInactive = saved.clearInactive;
      KH.Rebuilder.clear = oldClear;
      KH.SiteRules.markFocus({ mode: false, allowed: true });
    }
  });

  await test('★ 内容脚本实跑：专注外只同步标记；重复通知不重建；临时启用才 boot；移出才 destroy；失败可重试', async () => {
    const src = readSrc('content/content.js');
    const calls = [];
    let focus = { mode: false, allowed: true };
    let onMessage = null;
    let onStorage = null;
    const responses = { focus: { mode: true, allowed: false }, failBoot: false };
    const state = { booted: false, siteEnabled: false };
    const attrs = {};
    const KH = {
      MSG: {
        TAB_DISABLED_QUERY: 'kh:tab-disabled-query', POLICY_CACHE: 'kh:policy-cache',
        GLOBAL_CHANGED: 'kh:global-changed', TAB_DISABLED_CHANGED: 'kh:tab-disabled-changed',
        FOCUS_CHANGED: 'kh:focus-changed', SITE_CHANGED: 'kh:site-changed',
        TAB_SWITCH: 'kh:tab-switch', STATE_QUERY: 'kh:state-query'
      },
      state: state,
      SiteRules: {
        markTabDisabled() {},
        markFocus(v) { focus = { mode: v.mode === true, allowed: v.allowed !== false }; },
        focusInfo() { return { mode: focus.mode, gated: focus.mode && focus.allowed === false }; }
      },
      Scheduler: {
        cancelInactiveClear() { calls.push('cancel'); },
        noteTabSwitch() { calls.push('noteTabSwitch'); }
      },
      Fetch: { applyPdfStash() { calls.push('pdfStash'); } },
      markState(on) { attrs['data-kh-state'] = on ? 'on' : 'off'; calls.push('state:' + (on ? 'on' : 'off')); },
      async boot() {
        calls.push('boot');
        if (responses.failBoot) throw new Error('boot boom');
        state.booted = true;
        state.siteEnabled = true;
        return true;
      },
      destroy() { calls.push('destroy'); state.booted = false; state.siteEnabled = false; },
      async applyConfig() { calls.push('applyConfig'); return { siteEnabled: true }; }
    };
    const runtime = {
      sendMessage(msg) {
        if (msg && msg.type === KH.MSG.TAB_DISABLED_QUERY) {
          return Promise.resolve({ ok: true, disabled: false, focusMode: responses.focus.mode, focusAllowed: responses.focus.allowed });
        }
        return Promise.resolve({});
      },
      onMessage: { addListener(fn) { onMessage = fn; } },
      getManifest() { return { version: 'test' }; },
      lastError: null
    };
    const chrome = { runtime: runtime, storage: { onChanged: { addListener(fn) { onStorage = fn; } } } };
    const document = {
      readyState: 'loading', documentElement: { setAttribute(k, v) { attrs[k] = v; } },
      body: { innerText: '' }, addEventListener() {}, removeEventListener() {}
    };
    const window = {
      KH: KH, top: {},
      addEventListener(type, fn) {
        if (type === 'pageshow') this._pageshow = fn;
        if (type === 'pagehide') this._pagehide = fn;
      },
      removeEventListener() {}
    };
    const fakeSetTimeout = (fn, ms) => { calls.push('timer:' + ms); return 1; };
    const quietConsole = { debug() {}, log() {}, warn() {}, error() {} };
    new Function('window', 'document', 'chrome', 'location', 'console', 'setTimeout', 'clearTimeout', src)(
      window, document, chrome, { href: 'https://example.test/', hostname: 'example.test' }, quietConsole, fakeSetTimeout, () => {}
    );
    const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
    const bootCount = () => calls.filter((c) => c === 'boot').length;
    await flush();
    eq(bootCount(), 0, '专注外的非专注页启动时不得 boot');
    eq(focus.mode, true, '仍要同步专注标记');
    eq(attrs['data-kh-state'], 'off');
    truthy(onMessage && onStorage, '轻量消息入口仍保留');
    onStorage({ globalEnabled: { newValue: true } }, 'local');
    await flush();
    eq(calls.includes('applyConfig'), false, '休眠页不处理配置热更新');
    onMessage({ type: KH.MSG.FOCUS_CHANGED }, {}, () => {});
    await flush();
    eq(bootCount(), 0, '专注外收到 FOCUS_CHANGED 仍不得 boot');

    responses.focus = { mode: true, allowed: true };
    responses.failBoot = true;
    onMessage({ type: KH.MSG.FOCUS_CHANGED }, {}, () => {});
    await flush();
    eq(bootCount(), 1, '首次启动失败也要留下可重试的机会');
    eq(state.booted, false);
    responses.failBoot = false;
    onMessage({ type: KH.MSG.FOCUS_CHANGED }, {}, () => {});
    await flush();
    eq(bootCount(), 2, '临时启用 / 切回专注页才允许 boot 一次；上次失败可重试');
    eq(attrs['data-kh-state'], 'on');
    onMessage({ type: KH.MSG.FOCUS_CHANGED }, {}, () => {});
    await flush();
    eq(bootCount(), 2, '已运行且仍被允许时，重复 FOCUS_CHANGED 不得重建');

    responses.focus = { mode: true, allowed: false };
    onMessage({ type: KH.MSG.FOCUS_CHANGED }, {}, () => {});
    await flush();
    eq(calls.filter((c) => c === 'destroy').length, 1, '被移出专注白名单后真正 destroy 一次');
    eq(state.booted, false);
    eq(bootCount(), 2, '进入休眠不得触发新的 boot');
    onMessage({ type: KH.MSG.GLOBAL_CHANGED, value: true }, {}, () => {});
    onMessage({ type: KH.MSG.TAB_DISABLED_CHANGED, disabled: false }, {}, () => {});
    onMessage({ type: KH.MSG.SITE_CHANGED, host: 'example.test' }, {}, () => {});
    await flush();
    eq(bootCount(), 2, '休眠页收到全局 / 禁用态 / 站点门禁广播都不得 boot');

    responses.focus = { mode: false, allowed: true };
    onMessage({ type: KH.MSG.FOCUS_CHANGED }, {}, () => {});
    await flush();
    eq(bootCount(), 3, '关闭专注模式后允许恢复运行');

    window._pagehide({ persisted: false });
    eq(state.booted, false);
    window._pageshow({ persisted: true });
    await flush();
    eq(bootCount(), 4, 'bfcache 恢复后必须能重新 boot（不能被 runtimeStarted 挡成永久休眠）');
  });
};
