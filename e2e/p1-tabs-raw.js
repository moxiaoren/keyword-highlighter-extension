'use strict';
/*
 * P1 多标签生命周期真机验收（原始 CDP，不挂 Playwright，避免焦点仿真把后台标签伪装成 visible）。
 * 用法: node e2e/p1-tabs-raw.js --config=<真实配置.json> [--out=...]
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
if (!cfgPath) { console.error('用法: node e2e/p1-tabs-raw.js --config=<config.json> [--out=...]'); process.exit(2); }
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'p1-tabs.json'));
const rawCfg = JSON.parse(fs.readFileSync(path.resolve(cfgPath), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROBE = 'P1生命周期探针';

function deriveRule(raw) {
  const source = (raw.keywords || []).find((k) => k && k.enabled !== false);
  if (!source) throw new Error('真实配置里没有启用中的规则');
  const rule = JSON.parse(JSON.stringify(source));
  rule.id = 'p1-tabs'; rule.text = PROBE; rule.title = ''; rule.enabled = true; rule.important = true;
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
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result); } }); }
  send(method, params, sessionId) { const id = ++this.id; const o = { id, method, params: params || {} }; if (sessionId) o.sessionId = sessionId; this.ws.send(JSON.stringify(o)); return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject })); }
}
async function main() {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<!doctype html><meta charset="utf-8"><title>P1</title><body><p>' + PROBE + ' 多标签生命周期探针</p></body>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const profile = path.join(__dirname, '_profiles', 'p1-tabs-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const exe = findBrowser();
  const args = ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--window-size=1280,900', '--no-first-run', '--no-default-browser-check', '--disable-features=Translate,msEdgeSidebarV2', '--disable-blink-features=AutomationControlled', '--host-resolver-rules=MAP kh-policy.test 127.0.0.1'];
  const proc = spawn(exe, args, { stdio: 'ignore' });
  let cdp = null;
  const report = { config: path.basename(cfgPath), checks: [], samples: [], timeoutMs: 0 };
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
    /* 刚加载未打包扩展时 target 可能先于 worker 执行环境就绪；等到 chrome.tabs 可用再发命令，
     * 否则偶发 “chrome is not defined”（台架启动竞态，不是产品问题）。 */
    let swReady = false;
    for (let t = 0; t < 100 && !swReady; t++) {
      try { swReady = !!(await sw('typeof chrome!=="undefined" && !!(chrome.tabs&&chrome.tabs.create)')); } catch (e) { swReady = false; }
      if (!swReady) await sleep(100);
    }
    if (!swReady) throw new Error('扩展 service worker 执行环境未就绪');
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
    const imp = await opt('(async()=>{const cur=await KH.Store.load();await KH.Store.importJSON(' + JSON.stringify(JSON.stringify(derived(rawCfg))) + ',{include:{keywords:true,siteRules:true,siteDisabled:false,styles:true},mode:"overwrite"},cur);await KH.Store.patch({focusMode:false});const a=await KH.Store.load();const hit=(a.keywords||[]).find(k=>k&&k.id==="p1-tabs");return {stored:(a.keywords||[]).length,ruleOk:!!hit,focusMode:!!a.focusMode}})()');
    if (!imp.ruleOk || imp.stored !== 1 || imp.focusMode) throw new Error('派生配置导入异常 ' + JSON.stringify(imp));
    const created = await sw('(async()=>{const ws=await chrome.windows.getAll({populate:true});const w=ws.find(x=>x.type==="normal")||ws[0];const a=await chrome.tabs.create({windowId:w.id,url:"' + origin + '/a",active:false});const b=await chrome.tabs.create({windowId:w.id,url:"' + origin + '/b",active:false});return {windowId:w.id,a:a.id,b:b.id}})()');
    const tabA = created.a, tabB = created.b;
    const switchTo = (id) => sw('(async()=>{await chrome.tabs.update(' + id + ',{active:true});try{await chrome.windows.update(' + created.windowId + ',{focused:true})}catch(e){}await new Promise(r=>setTimeout(r,120));return (await chrome.tabs.query({active:true,windowId:' + created.windowId + '}))[0].id})()');
    const state = (id) => sw('(async()=>{const r=await chrome.scripting.executeScript({target:{tabId:' + id + '},func:()=>({vis:document.visibilityState,kh:document.documentElement.getAttribute("data-kh-state"),marks:document.querySelectorAll("mark,.kh-hl,.kh-hit").length,hits:(window.KH&&KH.registry&&typeof KH.registry.size==="number")?KH.registry.size:0,rebuilds:(window.KH&&KH.performanceSnapshot)?KH.performanceSnapshot().rebuildCount:0})});return r[0]?r[0].result:null})()');
    const waitFor = async (fn, timeout, label) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < timeout) { try { last = await fn(); if (last) return { ok: true, ms: Date.now() - t0 }; } catch (e) { last = String(e.message || e).slice(0, 120); } await sleep(80); } throw new Error(label + ' 超时（' + timeout + 'ms），最后=' + JSON.stringify(last).slice(0, 240)); };
    await switchTo(tabA);
    await waitFor(async () => (await state(tabA)).kh === 'on', 20000, 'A 首次启动');
    report.checks.push({ id: 'A-boot-on', pass: true, state: await state(tabA) });
    await switchTo(tabB);
    await waitFor(async () => (await state(tabB)).kh === 'on', 20000, 'B 前台启动');
    const offA = await waitFor(async () => { const s = await state(tabA); return s.vis === 'hidden' && s.kh === 'off'; }, 5000, 'A 隐藏后释放');
    const hidA = await state(tabA);
    report.debug = { tabs: await sw('(async()=>(await chrome.tabs.query({})).map(t=>({id:t.id,url:t.url,active:t.active,win:t.windowId})))()'), a: await state(tabA), b: await state(tabB) };
    report.checks.push({ id: 'B-on-A-hidden-off', pass: (await state(tabB)).kh === 'on', offMs: offA.ms, a: await state(tabA), b: await state(tabB) });
    await switchTo(tabA);
    const onA = await waitFor(async () => { const s = await state(tabA); return s.vis === 'visible' && s.kh === 'on'; }, 5000, 'A 切回重建');
    const rebuiltA = await state(tabA);
    report.checks.push({ id: 'A-reboot-on-return', pass: rebuiltA.rebuilds > hidA.rebuilds && rebuiltA.hits > 0, ms: onA.ms, a: rebuiltA });
    await switchTo(tabB);
    await waitFor(async () => (await state(tabB)).kh === 'on', 10000, 'B 再切回前台启动');
    await sleep(250);
    await switchTo(tabA);
    await sleep(1200);
    const rapidA = await state(tabA);
    report.checks.push({ id: 'rapid-return-no-rebuild', pass: rapidA.vis === 'visible' && rapidA.kh === 'on' && rapidA.rebuilds === rebuiltA.rebuilds && rapidA.hits > 0, before: rebuiltA, a: rapidA });
    const focus = await opt('(async()=>{await KH.Store.patch({focusMode:true});await chrome.storage.session.set({focusModeState:{owner:' + tabA + ',tempOn:{["' + tabB + '"]:true}}});return await chrome.storage.session.get("focusModeState")})()');
    report.focus = focus;
    const ownerBefore = await state(tabA);
    await switchTo(tabB);
    const tempB = await waitFor(async () => (await state(tabB)).kh === 'on', 10000, '专注临时允许页 B 启动');
    await sleep(1200);
    const ownerHidden = await state(tabA);
    const tempBOn = await state(tabB);
    report.checks.push({ id: 'focus-owner-hidden-kept-and-temp-b-on', pass: ownerHidden.vis === 'hidden' && ownerHidden.kh === 'on' && ownerHidden.hits > 0 && ownerHidden.rebuilds === ownerBefore.rebuilds && tempBOn.vis === 'visible' && tempBOn.kh === 'on', tempBootMs: tempB.ms, before: ownerBefore, a: ownerHidden, b: tempBOn });
    await switchTo(tabA);
    await waitFor(async () => { const s = await state(tabA); return s.vis === 'visible' && s.kh === 'on'; }, 10000, '专注 owner A 回前台保持运行态');
    await sleep(1200);
    const ownerReturn = await state(tabA);
    report.checks.push({ id: 'focus-owner-return-no-rebuild', pass: ownerReturn.vis === 'visible' && ownerReturn.kh === 'on' && ownerReturn.hits > 0 && ownerReturn.rebuilds === ownerBefore.rebuilds, before: ownerBefore, a: ownerReturn });
    const tempOff = await waitFor(async () => (await state(tabB)).kh === 'off', 5000, '专注临时允许页 B 隐藏后释放');
    report.checks.push({ id: 'focus-temp-hidden-released', pass: true, offMs: tempOff.ms, a: await state(tabA), b: await state(tabB) });
    report.passed = report.checks.filter((c) => c.pass).length;
    report.failed = report.checks.filter((c) => !c.pass).length;
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: report.passed, failed: report.failed, out: OUT }, null, 2));
    process.exitCode = report.failed ? 1 : 0;
  } catch (e) {
    report.error = String(e.stack || e).slice(0, 1500);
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
