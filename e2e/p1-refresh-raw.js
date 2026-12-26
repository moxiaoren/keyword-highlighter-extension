'use strict';
/*
 * P1 单页刷新边界真机压力验收（原始 CDP + 一次性 Edge profile）。
 * 用法: node e2e/p1-refresh-raw.js --config=<真实配置.json> [--out=...]
 * 只从真实配置派生一条规则并改写探针文本；报告只输出计数/耗时，不输出真实词值。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { findBrowser } = require('./harness');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const hit = argv.find((a) => a === '--' + name || a.startsWith('--' + name + '='));
  if (!hit) return dflt;
  if (hit === '--' + name) return true;
  return hit.slice(name.length + 3);
};
const cfgPath = arg('config', process.env.KH_SOAK_CONFIG || '');
if (!cfgPath) { console.error('用法: node e2e/p1-refresh-raw.js --config=<config.json> [--out=...]'); process.exit(2); }
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'p1-refresh.json'));
const rawCfg = JSON.parse(fs.readFileSync(path.resolve(cfgPath), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROBE = 'P1刷新压力探针';

function deriveRule(raw) {
  const source = (raw.keywords || []).find((k) => k && k.enabled !== false);
  if (!source) throw new Error('真实配置里没有启用中的规则');
  const rule = JSON.parse(JSON.stringify(source));
  rule.id = 'p1-refresh'; rule.text = PROBE; rule.title = ''; rule.enabled = true; rule.important = true;
  rule.fetchEnabled = false; rule.fetchLabels = ''; rule.imgOcr = false; rule.imgOcrKeyword = ''; rule.imgOcrNeed = '';
  rule.useRegex = false; rule.caseSensitive = false; rule.wholeWord = false; rule.source = 'all';
  rule.cellVerifyEnabled = false; rule.cellVerify = ''; delete rule.fieldTokens;
  return rule;
}
function derived(raw) {
  const out = JSON.parse(JSON.stringify(raw));
  out.globalEnabled = true; out.keywords = [deriveRule(raw)]; out.siteRules = []; out.siteDisabledMap = {}; out.siteDisabled = false; out.focusMode = false;
  return out;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
      }
    });
  }
  send(method, params, sessionId) {
    const id = ++this.id; const o = { id, method, params: params || {} }; if (sessionId) o.sessionId = sessionId;
    this.ws.send(JSON.stringify(o));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

async function main() {
  const title = 'P1刷新压力样本';
  const paras = Array.from({ length: 24 }, (_, i) => '<p>' + PROBE + ' 第' + (i + 1) + '段压力样本</p>').join('');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<!doctype html><meta charset="utf-8"><title>' + title + '</title><body>' + paras + '</body>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const profile = path.join(__dirname, '_profiles', 'p1-refresh-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const exe = findBrowser();
  const args = ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--window-size=1280,900', '--no-first-run', '--no-default-browser-check', '--disable-features=Translate,msEdgeSidebarV2', '--disable-blink-features=AutomationControlled'];
  const proc = spawn(exe, args, { stdio: 'ignore' });
  let cdp = null;
  const report = { config: path.basename(cfgPath), checks: [], samples: [] };
  try {
    let port = 0;
    for (let t = 0; t < 150 && !port; t++) {
      try { const line = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim(); if (line && Number(line)) port = Number(line); } catch (e) { /* wait */ }
      if (!port) await sleep(150);
    }
    if (!port) throw new Error('DevToolsActivePort 未出现');
    const ver = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    cdp = new CDP(ws);
    await cdp.send('Extensions.loadUnpacked', { path: ROOT });
    const evalS = async (session, expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
      if (r.exceptionDetails) throw new Error('Runtime.evaluate: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
      return r.result ? r.result.value : undefined;
    };
    let swTarget = null;
    for (let t = 0; t < 100 && !swTarget; t++) {
      const list = (await cdp.send('Target.getTargets')).targetInfos || [];
      swTarget = list.find((x) => x.type === 'service_worker' && /background\/service-worker\.js/.test(x.url || ''));
      if (!swTarget) await sleep(150);
    }
    if (!swTarget) throw new Error('扩展 service worker 未就绪');
    const extId = new URL(swTarget.url).host;
    const swSid = (await cdp.send('Target.attachToTarget', { targetId: swTarget.targetId, flatten: true })).sessionId;
    const sw = (expr) => evalS(swSid, expr);
    await sw('1');
    const optTabId = await sw('(async()=>{const t=await chrome.tabs.create({url:"chrome-extension://' + extId + '/options/options.html",active:false});return t.id})()');
    let optTarget = null;
    for (let t = 0; t < 80 && !optTarget; t++) {
      const list = (await cdp.send('Target.getTargets')).targetInfos || [];
      optTarget = list.find((x) => x.type === 'page' && /options\/options\.html/.test(x.url || ''));
      if (!optTarget) await sleep(100);
    }
    if (!optTarget) throw new Error('options 页未就绪');
    const optSid = (await cdp.send('Target.attachToTarget', { targetId: optTarget.targetId, flatten: true })).sessionId;
    const opt = (expr) => evalS(optSid, expr);
    for (let t = 0; t < 80; t++) { if (await opt('typeof KH!=="undefined" && !!(KH.Store)')) break; await sleep(100); }
    const imp = await opt('(async()=>{const cur=await KH.Store.load();await KH.Store.importJSON(' + JSON.stringify(JSON.stringify(derived(rawCfg))) + ',{include:{keywords:true,siteRules:true,siteDisabled:false,styles:true},mode:"overwrite"},cur);await KH.Store.patch({focusMode:false});const a=await KH.Store.load();const hit=(a.keywords||[]).find(k=>k&&k.id==="p1-refresh");return {stored:(a.keywords||[]).length,ruleOk:!!hit,focusMode:!!a.focusMode}})()');
    if (!imp.ruleOk || imp.stored !== 1 || imp.focusMode) throw new Error('派生配置导入异常 ' + JSON.stringify(imp));
    const tab = await sw('(async()=>{const ws=await chrome.windows.getAll({populate:true});const w=ws.find(x=>x.type==="normal")||ws[0];const a=await chrome.tabs.create({windowId:w.id,url:"' + origin + '/stress",active:true});return a.id})()');
    const tabRun = (fn, fnArgs) => sw('(async()=>{const r=await chrome.scripting.executeScript({target:{tabId:' + tab + '},func:' + fn.toString() + ',args:' + JSON.stringify(fnArgs || []) + '});return r[0]?r[0].result:null})()');
    const waitFor = async (fn, timeout, label) => {
      const t0 = Date.now(); let last = null;
      while (Date.now() - t0 < timeout) {
        try { last = await fn(); if (last) return { ok: true, ms: Date.now() - t0, value: last }; } catch (e) { last = String(e.message || e).slice(0, 160); }
        await sleep(80);
      }
      throw new Error(label + ' 超时（' + timeout + 'ms），最后=' + JSON.stringify(last).slice(0, 260));
    };
    const boot = await waitFor(async () => {
      const s = await tabRun(async () => {
        const on = document.documentElement.getAttribute('data-kh-state') === 'on';
        const kh = (typeof KH !== 'undefined' && KH && KH.ImportantNote && KH.ImportantNote.panel) ? KH.ImportantNote.panel : null;
        return { on, kh: !!kh, host: !!(kh && kh.host), cards: kh && kh.cardEls ? kh.cardEls.length : 0, marks: document.querySelectorAll('mark,.kh-hl,.kh-hit').length };
      });
      return s.on && s.kh && s.host ? s : null;
    }, 25000, '页面启动并挂载面板');
    await sleep(1400);
    const base = await tabRun(async () => {
      const p = KH.ImportantNote.panel;
      return { cards: p.cardEls ? p.cardEls.length : 0, items: p.items ? p.items.length : 0, host: !!p.host, marks: document.querySelectorAll('mark,.kh-hl,.kh-hit').length };
    });
    report.boot = { ms: boot.ms, base };
    report.checks.push({ id: 'boot-panel', pass: !!(base.host && base.cards > 0), base });

    const burst = await tabRun(async () => {
      const p = KH.ImportantNote.panel;
      const snap = () => KH.ImportantNote.perfSnapshot();
      await new Promise((r) => setTimeout(r, 120));
      const b = snap();
      for (let i = 0; i < 300; i++) p.requestRefresh('stress-burst');
      const q = snap();
      await new Promise((r) => setTimeout(r, 140));
      const a = snap();
      return { requests: q.refreshRequests - b.refreshRequests, queued: q.refreshQueued - b.refreshQueued, coalesced: q.refreshCoalesced - b.refreshCoalesced, flushes: a.refreshFlushes - q.refreshFlushes, calls: a.refreshCalls - b.refreshCalls, renders: a.renderCalls - b.renderCalls };
    });
    report.samples.push({ id: 'same-task-300', ...burst });
    report.checks.push({ id: 'same-task-300-coalesced', pass: burst.requests === 300 && burst.queued === 1 && burst.coalesced === 299 && burst.flushes === 1 && burst.calls <= 1, ...burst });

    const frames = await tabRun(async () => {
      const p = KH.ImportantNote.panel;
      const snap = () => KH.ImportantNote.perfSnapshot();
      await new Promise((r) => setTimeout(r, 120));
      const b = snap();
      for (let f = 0; f < 20; f++) {
        for (let i = 0; i < 30; i++) p.requestRefresh('stress-frame');
        await new Promise((r) => setTimeout(r, 24));
      }
      await new Promise((r) => setTimeout(r, 100));
      const a = snap();
      return { requests: a.refreshRequests - b.refreshRequests, queued: a.refreshQueued - b.refreshQueued, coalesced: a.refreshCoalesced - b.refreshCoalesced, flushes: a.refreshFlushes - b.refreshFlushes, calls: a.refreshCalls - b.refreshCalls, renders: a.renderCalls - b.renderCalls };
    });
    report.samples.push({ id: '20-frames-600', ...frames });
    report.checks.push({ id: '20-frames-coalesced', pass: frames.requests === 600 && frames.coalesced >= 580 && frames.queued <= 20 && frames.flushes <= 20 && frames.calls <= 20, ...frames });

    const direct = await tabRun(async () => {
      const p = KH.ImportantNote.panel;
      const snap = () => KH.ImportantNote.perfSnapshot();
      await new Promise((r) => setTimeout(r, 120));
      const b = snap();
      p.requestRefresh('stress-cancel');
      p.refresh('stress-direct-sync');
      const c = snap();
      await new Promise((r) => setTimeout(r, 120));
      const a = snap();
      return { superseded: c.refreshSuperseded - b.refreshSuperseded, directCalls: c.refreshCalls - b.refreshCalls, afterCalls: a.refreshCalls - c.refreshCalls, afterFlushes: a.refreshFlushes - c.refreshFlushes, afterRenders: a.renderCalls - c.renderCalls };
    });
    report.samples.push({ id: 'direct-refresh-cancels-queued', ...direct });
    report.checks.push({ id: 'direct-refresh-cancels-queued', pass: direct.superseded === 1 && direct.directCalls === 1 && direct.afterCalls === 0 && direct.afterFlushes === 0 && direct.afterRenders === 0, ...direct });

    const destroyed = await tabRun(async () => {
      const p = KH.ImportantNote.panel;
      const snap = () => KH.ImportantNote.perfSnapshot();
      await new Promise((r) => setTimeout(r, 120));
      const b = snap();
      for (let i = 0; i < 100; i++) p.requestRefresh('stress-before-destroy');
      p.destroy();
      const c = snap();
      const lateAccepted = p.requestRefresh('stress-after-destroy');
      await new Promise((r) => setTimeout(r, 160));
      const a = snap();
      return { hostAfter: !!p.host, cancelled: c.refreshCancelled - b.refreshCancelled, lateAccepted, dropped: a.refreshDropped - c.refreshDropped, afterCalls: a.refreshCalls - c.refreshCalls, afterFlushes: a.refreshFlushes - c.refreshFlushes, afterRenders: a.renderCalls - c.renderCalls, cardsAfter: p.cardEls ? p.cardEls.length : 0 };
    });
    report.samples.push({ id: 'destroy-cancels-and-drops-late', ...destroyed });
    report.checks.push({ id: 'destroy-cancels-and-drops-late', pass: destroyed.hostAfter === false && destroyed.cancelled === 1 && destroyed.lateAccepted === false && destroyed.dropped >= 1 && destroyed.afterCalls === 0 && destroyed.afterFlushes === 0 && destroyed.afterRenders === 0 && destroyed.cardsAfter === 0, ...destroyed });

    await tabRun(async () => { KH.rebuild({ source: 'p1-refresh-remount' }); return true; });
    const remount = await waitFor(async () => {
      const s = await tabRun(async () => {
        const p = KH.ImportantNote.panel;
        return { host: !!p.host, cards: p.cardEls ? p.cardEls.length : 0, epoch: p.epoch || 0, visible: !!(p.root && p.root.isConnected) };
      });
      return s.host && s.cards > 0 ? s : null;
    }, 12000, '销毁后重建面板');
    report.samples.push({ id: 'remount-after-destroy', ...remount, ...(remount.value || {}) });
    report.checks.push({ id: 'remount-after-destroy', pass: remount.ok && !!(remount.value && remount.value.cards > 0), ...remount, ...(remount.value || {}) });

    report.passed = report.checks.filter((c) => c.pass).length;
    report.failed = report.checks.filter((c) => !c.pass).length;
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: report.passed, failed: report.failed, out: OUT, checks: report.checks.map((c) => ({ id: c.id, pass: c.pass })) }, null, 2));
    process.exitCode = report.failed ? 1 : 0;
  } catch (e) {
    report.error = String(e.stack || e).slice(0, 1800);
    try { fs.writeFileSync(OUT, JSON.stringify(report, null, 2)); } catch (e2) { /* ignore */ }
    console.error(report.error);
    process.exitCode = 1;
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), sleep(2000)]); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { srv.close(); } catch (e) { /* ignore */ }
  }
}
main();
