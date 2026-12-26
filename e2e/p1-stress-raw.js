'use strict';
/*
 * P1 收尾综合压力验收（原始 CDP + 一次性 Edge profile，不挂 Playwright 页面）。
 * 用法: node e2e/p1-stress-raw.js --config=<真实配置.json> [--out=...] [--rounds=8]
 *
 * 从真实配置只读派生三条图片 OCR 规则，真实模型 + 真机扩展运行：
 *  - 同页高频替换页面内容（A/B/C 规则切换、AB 双规则同屏）；
 *  - 中途关闭并重开面板（销毁旧面板 → 同页重建）；
 *  - 混合普通图 / #占 占位牌 / PDF / 自动 OCR，择机真实点击灯箱与内建 PDF 阅读器；
 *  - 每轮 GC 后采集页面堆、DOM 节点/监听器、后台 SW 堆与只读刷新计数。
 * 报告不输出真实配置值、真实站点或 OCR 文本，仅输出计数、耗时与合成探针标记。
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
const num = (name, dflt) => { const v = Number(arg(name, '')); return Number.isFinite(v) && v > 0 ? v : dflt; };
const cfgPath = arg('config', process.env.KH_SOAK_CONFIG || '');
if (!cfgPath) { console.error('用法: node e2e/p1-stress-raw.js --config=<config.json> [--out=...]'); process.exit(2); }
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'p1-stress.json'));
const ROUNDS = num('rounds', 10);
const FLIPS = num('flips', 16);
const FLIP_MS = num('flipMs', 45);
const SETTLE_MS = num('settleMs', 2350);
const rawCfg = JSON.parse(fs.readFileSync(path.resolve(cfgPath), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const imageBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-hit.png'));
const pdfBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'w3c-dummy.pdf'));
const IMG_MIME = 'image/png';
const MARK = { A: 'P1压测规则甲', B: 'P1压测规则乙', C: 'P1压测规则丙' };
const DOC_LABEL = { A: '压甲文档', B: '压乙文档', C: '压丙文档' };
const NORMAL_LABEL = { A: '压甲常图', B: '压乙常图', C: '压丙常图' };
const PH_LABEL = { A: '压甲占图', B: '压乙占图', C: '压丙占图' };

function ruleFor(raw, key) {
  const source = (raw.keywords || []).find((k) => k && k.enabled !== false && k.imgOcr === true &&
    (String(k.imgOcrKeyword || '').trim() || String(k.imgOcrNeed || '').trim()));
  if (!source) throw new Error('真实配置里没有启用中的图片 OCR 规则');
  const rule = JSON.parse(JSON.stringify(source));
  rule.id = 'p1-stress-' + key.toLowerCase();
  rule.text = MARK[key];
  rule.title = '';
  rule.enabled = true;
  rule.important = true;
  rule.fetchEnabled = true;
  rule.fetchLabels = [NORMAL_LABEL[key] + '#图', PH_LABEL[key] + '#图#占', DOC_LABEL[key]].join('|');
  rule.fetchScope = 'self';
  rule.caseSensitive = false;
  rule.wholeWord = false;
  rule.useRegex = false;
  rule.matchCase = false;
  rule.source = 'all';
  rule.cellVerifyEnabled = false;
  rule.cellVerify = '';
  rule.comboAxis = '';
  rule.cellVerifyMatchMode = 'exact';
  rule.cellVerifyCaseSensitive = false;
  rule.cellVerifyUseRegex = false;
  rule.imgOcr = true;
  delete rule.fieldTokens;
  return rule;
}
function derived(raw) {
  const out = JSON.parse(JSON.stringify(raw));
  out.globalEnabled = true;
  out.keywords = ['A', 'B', 'C'].map((k) => ruleFor(raw, k));
  out.siteRules = [];
  out.siteDisabledMap = {};
  out.siteDisabled = false;
  out.focusMode = false;
  return out;
}
function pageTemplates(origin, pdfOrigin) {
  const media = (sid, kind, key) => ({
    img: (name) => origin + '/m/' + sid + '/img/' + encodeURIComponent(key + '-' + name + '.png') + '?r=ROUND',
    pdf: (name) => pdfOrigin + '/m/' + sid + '/pdf/' + encodeURIComponent(key + '-' + name + '.pdf') + '?r=ROUND'
  });
  const row = (label, cell) => '<tr><td>' + label + '</td><td>' + cell + '</td></tr>';
  const section = (key) => {
    const m = media('p1stress', 'pdf', key);
    return '<table class="p1s-table" data-rule="' + key + '"><tbody>' +
      '<tr><td colspan="2"><b>' + MARK[key] + '</b> <span>ROUND</span></td></tr>' +
      row(NORMAL_LABEL[key], '<img class="p1s-img" alt="' + key + '-normal" src="' + m.img('normal') + '" width="44" height="44">') +
      row(PH_LABEL[key], '<img class="p1s-img" alt="' + key + '-ph" src="' + m.img('ph') + '" width="44" height="44">') +
      row(DOC_LABEL[key], '<a class="p1s-pdf" href="' + m.pdf('doc') + '">查看 PDF</a>') +
      '</tbody></table>';
  };
  const wrap = (body) => '<div class="p1s-page">' + body + '</div><div class="p1s-tail">ROUND</div>';
  return {
    A: wrap(section('A')),
    B: wrap(section('B')),
    C: wrap(section('C')),
    AB: wrap(section('A') + section('B'))
  };
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.onEvent = null; this.session = '';
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
      } else if (m.method && this.onEvent) this.onEvent(m);
    });
  }
  send(method, params, sessionId) {
    const id = ++this.id; const o = { id, method, params: params || {} }; if (sessionId) o.sessionId = sessionId;
    this.ws.send(JSON.stringify(o));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

async function main() {
  const srv = http.createServer((req, res) => {
    const u = String(req.url || '').split('?')[0];
    const m = u.match(/^\/m\/([^/]+)\/(img|pdf)\/([^/]+)$/);
    if (m) {
      const role = m[2];
      const body = role === 'pdf' ? pdfBuf : imageBuf;
      res.writeHead(200, { 'content-type': role === 'pdf' ? 'application/pdf' : IMG_MIME, 'content-length': body.length, 'cache-control': 'no-store' });
      if (role === 'pdf') setTimeout(() => { try { res.end(body); } catch (e) { /* aborted */ } }, 80);
      else res.end(body);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>P1 stress</title>' +
      '<style>body{font-family:"Microsoft YaHei",sans-serif;margin:12px;color:#222;font-size:13px}</style></head><body>' +
      '<div id="viewport"></div></body></html>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const pdfOrigin = 'http://kh-policy.test:' + srv.address().port;
  const templates = pageTemplates(origin, pdfOrigin);
  const profile = path.join(__dirname, '_profiles', 'p1-stress-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const exe = findBrowser();
  const args = ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--window-size=1280,900',
    '--no-first-run', '--no-default-browser-check', '--disable-features=Translate,msEdgeSidebarV2',
    '--disable-blink-features=AutomationControlled', '--host-resolver-rules=MAP kh-policy.test 127.0.0.1'];
  const proc = spawn(exe, args, { stdio: 'ignore' });
  let cdp = null;
  const heapChunks = { arr: null };
  const contexts = [];
  const report = { config: path.basename(cfgPath), rounds: ROUNDS, flipsPerRound: FLIPS, samples: [], checks: [], pageErrors: [], swErrors: [] };
  let pageSid = '', swSid = '';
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
    cdp.onEvent = (m) => {
      if (m.method === 'HeapProfiler.addHeapSnapshotChunk' && heapChunks.arr) { heapChunks.arr.push(m.params.chunk); return; }
      if (m.method === 'Runtime.executionContextCreated' && m.sessionId === pageSid && m.params && m.params.context) {
        const c = m.params.context;
        contexts.push({ id: c.id, name: c.name || '', origin: c.origin || '', type: (c.auxData && c.auxData.type) || '' });
        return;
      }
      if (m.method !== 'Runtime.exceptionThrown') return;
      const d = (m.params && m.params.exceptionDetails) || {};
      const text = String(d.exception && (d.exception.description || d.exception.value) || d.text || 'exception').slice(0, 220);
      if (pageSid && m.sessionId === pageSid) report.pageErrors.push(text);
      else if (swSid && m.sessionId === swSid) report.swErrors.push(text);
    };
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
    swSid = (await cdp.send('Target.attachToTarget', { targetId: swTarget.targetId, flatten: true })).sessionId;
    const sw = (expr) => evalS(swSid, expr);
    await cdp.send('Runtime.enable', {}, swSid);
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
    const modelRes = await opt('(async()=>{' +
      'const send=(m)=>new Promise((r)=>chrome.runtime.sendMessage(m,(x)=>{void chrome.runtime.lastError;r(x);}));' +
      'const slots=[["detection","PP-OCRv6_tiny_det.onnx"],["recognition","PP-OCRv6_tiny_rec.onnx"],["dictionary","ppocrv6_tiny_dict.txt"]];' +
      'const out=[];for(const pair of slots){const buf=await(await fetch(chrome.runtime.getURL("release/models/"+pair[1]))).arrayBuffer();' +
      'const u8=new Uint8Array(buf);let bin="";for(let i=0;i<u8.length;i+=0x8000)bin+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));' +
      'const r=await send({type:"kh:ocr:modelImport",slot:pair[0],base64:btoa(bin),name:pair[1]});out.push({slot:pair[0],ok:!!(r&&r.bytes)});}return out;})()');
    if (!Array.isArray(modelRes) || !modelRes.every((x) => x.ok)) throw new Error('OCR 模型预热失败 ' + JSON.stringify(modelRes));
    const imp = await opt('(async()=>{const cur=await KH.Store.load();await KH.Store.importJSON(' +
      JSON.stringify(JSON.stringify(derived(rawCfg))) +
      ',{include:{keywords:true,siteRules:true,siteDisabled:false,styles:true},mode:"overwrite"},cur);await KH.Store.patch({focusMode:false});' +
      'const a=await KH.Store.load();const ks=(a.keywords||[]).filter(k=>k&&String(k.id||"").startsWith("p1-stress-"));' +
      'return {stored:(a.keywords||[]).length,ok:ks.length===3,focusMode:!!a.focusMode,ocr:ks.every(k=>k.imgOcr===true&&k.important===true)};})()');
    if (!imp.ok || imp.stored !== 3 || imp.focusMode || !imp.ocr) throw new Error('派生配置导入异常 ' + JSON.stringify(imp));
    const tab = await sw('(async()=>{const ws=await chrome.windows.getAll({populate:true});const w=ws.find(x=>x.type==="normal")||ws[0];const a=await chrome.tabs.create({windowId:w.id,url:"' + origin + '/stress",active:true});return a.id})()');
    const tabRun = (fn, fnArgs) => sw('(async()=>{const r=await chrome.scripting.executeScript({target:{tabId:' + tab + '},func:' + fn.toString() + ',args:' + JSON.stringify(fnArgs || []) + '});return r[0]?r[0].result:null})()');
    const waitFor = async (fn, timeout, label) => {
      const t0 = Date.now(); let last = null;
      while (Date.now() - t0 < timeout) {
        try { last = await fn(); if (last) return { ok: true, ms: Date.now() - t0, value: last }; } catch (e) { last = String(e.message || e).slice(0, 180); }
        await sleep(80);
      }
      throw new Error(label + ' 超时（' + timeout + 'ms），最后=' + JSON.stringify(last).slice(0, 260));
    };
    const boot = await waitFor(async () => {
      const s = await tabRun(async () => ({
        on: document.documentElement.getAttribute('data-kh-state') === 'on',
        booted: !!(typeof KH !== 'undefined' && KH.state && KH.state.booted)
      }));
      return s.on && s.booted ? s : null;
    }, 25000, '页面启动');
    /* 首屏放规则甲，触发首次扫描与重要笔记面板。 */
    await tabRun(async (html) => { document.getElementById('viewport').innerHTML = html.replace(/ROUND/g, '0'); return true; }, [templates.A]);
    await waitFor(async () => {
      const s = await tabRun(async () => {
        const snap = KH.performanceSnapshot();
        return { hits: snap.hits, rebuildCount: snap.rebuildCount };
      });
      return s.hits > 0 && s.rebuildCount > 0 ? s : null;
    }, 15000, '首次扫描命中');
    /* 打开重要笔记面板（默认是最小化 FAB，面板需点开才有卡片/图片/PDF 可压）。 */
    await tabRun(async () => {
      const sr = document.getElementById('kh-important-note-host') && document.getElementById('kh-important-note-host').shadowRoot;
      if (!sr) return false;
      if (!sr.querySelector('.khin-panel')) { const fab = sr.querySelector('.khin-fab'); if (fab) fab.click(); }
      return true;
    });
    await waitFor(async () => {
      const s = await tabRun(async () => {
        const p = KH.ImportantNote.panel;
        return { host: !!p.host, items: p.items ? p.items.length : 0, ocrPending: (KH.ImgOcr && KH.ImgOcr._debug) ? KH.ImgOcr._debug().inflight : -1 };
      });
      return s.host && s.items > 0 ? s : null;
    }, 15000, '面板首次就绪');
    let pageTarget = null;
    for (let t = 0; t < 80 && !pageTarget; t++) {
      const list = (await cdp.send('Target.getTargets')).targetInfos || [];
      pageTarget = list.find((x) => x.type === 'page' && x.url === origin + '/stress');
      if (!pageTarget) await sleep(100);
    }
    if (!pageTarget) throw new Error('压力页 target 未出现');
    pageSid = (await cdp.send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true })).sessionId;
    await cdp.send('Runtime.enable', {}, pageSid);
    await cdp.send('HeapProfiler.enable', {}, pageSid);
    await cdp.send('HeapProfiler.enable', {}, swSid);
    const readState = () => tabRun(async () => {
      const snap = KH.performanceSnapshot();
      const p = KH.ImportantNote.panel;
      const d = (KH.ImgOcr && KH.ImgOcr._debug) ? KH.ImgOcr._debug() : null;
      let done = 0, pendingState = 0;
      const st = d && Array.isArray(d.states) ? d.states : [];
      for (let i = 0; i < st.length; i++) {
        const x = String(st[i]); const c = x.lastIndexOf(':'); const n = c >= 0 ? x.slice(c + 1) : x;
        if (n === 'done') done++;
        if (n === 'pending' || n === 'idle' || n === 'running' || n === 'queued') pendingState++;
      }
      const lb = document.getElementById('kh-note-lightbox') && document.getElementById('kh-note-lightbox').shadowRoot;
      const box = lb && lb.querySelector('.kh-lb');
      const text = (p && p.root && p.root.textContent) ? String(p.root.textContent) : '';
      const host = document.getElementById('kh-important-note-host');
      const mainNodes = document.querySelectorAll('*').length;
      const hostInnerNodes = (host && host.shadowRoot) ? host.shadowRoot.querySelectorAll('*').length : 0;
      const lbHost = document.getElementById('kh-note-lightbox');
      const lbInnerNodes = (lbHost && lbHost.shadowRoot) ? lbHost.shadowRoot.querySelectorAll('*').length : 0;
      return {
        rebuildCount: snap.rebuildCount || 0,
        mutationRebuildCount: snap.mutationRebuildCount || 0,
        observerFire: snap.observerFire || 0,
        drainCount: snap.drainCount || 0,
        deferCapped: snap.deferCapped || 0,
        ocrYield: snap.ocrYield || 0,
        panelCounters: KH.ImportantNote.perfSnapshot ? KH.ImportantNote.perfSnapshot() : {},
        panel: {
          host: !!(p && p.host), epoch: (p && p.epoch) || 0,
          cards: (p && p.cardEls) ? p.cardEls.length : 0,
          items: (p && p.items) ? p.items.length : 0
        },
        ocr: {
          items: d ? d.items : 0, done, pending: d ? d.pending : 0, inflight: d ? d.inflight : 0,
          held: d ? d.held : 0, pendingState
        },
        lightboxOpen: !!(box && !box.hidden),
        domDetail: {
          mainNodes, hostInnerNodes, lbInnerNodes,
          pageShadows: [...document.querySelectorAll('*')].filter((x) => x.shadowRoot).length,
          hosts: document.querySelectorAll('#kh-important-note-host,#kh-note-lightbox').length
        },
        markers: { A: text.indexOf('P1压测规则甲') >= 0, B: text.indexOf('P1压测规则乙') >= 0, C: text.indexOf('P1压测规则丙') >= 0 }
      };
    });
    const readCache = () => sw('(function(){var c=self.KH&&self.KH.PdfByteCache;if(!c||typeof c.stats!=="function")return null;return c.stats();})()');
    const metrics = async () => {
      let pageHeap = null, dom = null, swHeap = null;
      try {
        /* 只跑一次 full GC 时 Blink 可能还留着上一拍的 detached 节点；隔一拍再收一次再计数。 */
        await cdp.send('HeapProfiler.collectGarbage', {}, pageSid); await sleep(35);
        await cdp.send('HeapProfiler.collectGarbage', {}, pageSid); await sleep(35);
        pageHeap = await cdp.send('Runtime.getHeapUsage', {}, pageSid);
      } catch (e) { /* 仅观测 */ }
      try { dom = await cdp.send('Memory.getDOMCounters', {}, pageSid); } catch (e) { /* 仅观测 */ }
      try { await cdp.send('HeapProfiler.collectGarbage', {}, swSid); swHeap = await cdp.send('Runtime.getHeapUsage', {}, swSid); } catch (e) { /* 仅观测 */ }
      const state = await readState();
      return {
        at: Date.now(),
        pageHeapUsed: pageHeap ? pageHeap.usedSize : null,
        pageHeapTotal: pageHeap ? pageHeap.totalSize : null,
        swHeapUsed: swHeap ? swHeap.usedSize : null,
        domNodes: dom ? dom.nodes : null,
        jsListeners: dom ? dom.jsEventListeners : null,
        documents: dom ? dom.documents : null,
        cache: await readCache(),
        ...state
      };
    };
    const flipBurst = async (args) => {
      const tpl = args.templates;
      const vp = document.getElementById('viewport');
      let destroyed = false, remounted = false;
      for (let i = 0; i < args.kinds.length; i++) {
        const kind = args.kinds[i];
        vp.innerHTML = tpl[kind].replace(/ROUND/g, String(args.base + i));
        window.scrollTo(0, (i % 3) * 240);
        await new Promise((r) => setTimeout(r, args.gapMs));
        if (args.remountAt === i) {
          const p = KH.ImportantNote.panel;
          if (p.host) { p.destroy(); destroyed = true; }
          KH.rebuild({ source: 'p1-stress-remount' });
          remounted = true;
        }
      }
      return { flips: args.kinds.length, destroyed, remounted, finalKind: args.kinds[args.kinds.length - 1] };
    };
    const driveLightbox = async (mode) => {
      const sr = document.getElementById('kh-important-note-host') && document.getElementById('kh-important-note-host').shadowRoot;
      if (!sr) return { ok: false, why: 'missing-panel' };
      const target = mode === 'pdf' ? sr.querySelector('.khin-item .khin-pdf[data-khpdf]') : sr.querySelector('.khin-item span.khin-imgph[data-khimg]');
      if (!target) return { ok: false, why: 'missing-target' };
      const t0 = Date.now();
      target.click();
      let opened = false;
      for (let t = 0; t < 180; t++) {
        const lbr = (() => { const h = document.getElementById('kh-note-lightbox'); return h && h.shadowRoot; })();
        const box = lbr && lbr.querySelector('.kh-lb');
        if (box && !box.hidden) {
          if (mode === 'pdf') {
            const frame = lbr.querySelector('.kh-lb-pdfframe');
            if (frame && !frame.hidden && /^blob:/.test(frame.getAttribute('src') || '')) { opened = true; break; }
          } else {
            const img = lbr.querySelector('.kh-lb-img');
            if (img && !img.hidden && img.naturalWidth > 0) { opened = true; break; }
          }
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      let closed = false;
      const lbr = (() => { const h = document.getElementById('kh-note-lightbox'); return h && h.shadowRoot; })();
      const btn = lbr && lbr.querySelector('.kh-lb-close');
      if (btn) btn.click();
      for (let t = 0; t < 80; t++) {
        const box = lbr && lbr.querySelector('.kh-lb');
        if (!box || box.hidden) { closed = true; break; }
        await new Promise((r) => setTimeout(r, 25));
      }
      return { ok: opened && closed, opened, closed, ms: Date.now() - t0 };
    };
    const base = await metrics();
    report.baseline = base;
    report.checks.push({ id: 'boot-and-first-panel', pass: !!(boot.ok && base.panel.host && base.panel.items > 0), items: base.panel.items, epoch: base.panel.epoch });
    let totalFlips = 0, remountCount = 0, lightboxOk = 0, lightboxFail = 0, pdfOk = 0;
    const keys = ['A', 'B', 'C', 'AB'];
    for (let r = 0; r < ROUNDS; r++) {
      const finalKind = r === ROUNDS - 1 ? 'C' : keys[r % keys.length];
      const kinds = [];
      for (let i = 0; i < FLIPS; i++) kinds.push(keys[(r + i) % keys.length]);
      kinds[kinds.length - 1] = finalKind;
      const remountAt = (r % 3 === 0) ? Math.floor(FLIPS / 2) : -1;
      const driven = await tabRun(flipBurst, [{ templates, kinds, base: r * 1000 + 1, gapMs: FLIP_MS, remountAt }]);
      totalFlips += driven.flips; if (driven.remounted) remountCount++;
      await sleep(SETTLE_MS);
      let lb = null;
      if (r % 2 === 0) lb = await tabRun(driveLightbox, ['ph']);
      else if (r % 4 === 3) lb = await tabRun(driveLightbox, ['pdf']);
      if (lb) {
        if (lb.ok) lightboxOk++; else lightboxFail++;
        if (lb.ok && r % 4 === 3) pdfOk++;
      }
      if (r % 4 === 3) await sleep(260);
      const sample = await metrics();
      report.samples.push({ round: r + 1, finalKind, driven, lightbox: lb, ...sample });
      console.log('round ' + (r + 1) + '/' + ROUNDS + ' kind=' + finalKind + ' rebuild=' + sample.rebuildCount + ' mutRebuild=' + sample.mutationRebuildCount +
        ' panelItems=' + sample.panel.items + ' ocr=' + JSON.stringify(sample.ocr) + ' heap=' + Math.round((sample.pageHeapUsed || 0) / 1024) + 'KB nodes=' + sample.domNodes +
        ' listeners=' + sample.jsListeners + ' lb=' + (lb ? (lb.ok ? 'ok' : 'FAIL:' + lb.why) : 'skip'));
    }
    /* 收尾：等最后一次重建/OCR/PDF 全部落定，再采样最终态。 */
    const finalDrain = await waitFor(async () => {
      const s = await readState();
      if (!s.panel.host || s.panel.items !== 1) return null;
      if (s.ocr.inflight || s.ocr.pending || s.ocr.pendingState) return null;
      if (!s.markers.C || s.markers.A || s.markers.B || s.lightboxOpen) return null;
      return s;
    }, 20000, '最终页面排空').catch((e) => ({ ok: false, error: e.message }));
    const finalM = await metrics();
    report.final = { drain: finalDrain, metrics: finalM };
    if (arg('detachProbe', '')) {
      const probe = [];
      for (const ctx of contexts) {
        if (!ctx.id || ctx.type === 'worker') continue;
        const group = 'kh-detach-probe';
        try {
          const proto = await cdp.send('Runtime.evaluate', { expression: 'Element.prototype', contextId: ctx.id, objectGroup: group }, pageSid);
          if (!proto.result || !proto.result.objectId) {
            probe.push({ ctx: ctx.name || ctx.origin, type: ctx.type, error: 'no-proto', detail: JSON.stringify(proto).slice(0, 300) });
            continue;
          }
          const objs = await cdp.send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId, objectGroup: group }, pageSid);
          if (!objs.objects || !objs.objects.objectId) {
            probe.push({ ctx: ctx.name || ctx.origin, type: ctx.type, error: 'no-objects', detail: JSON.stringify(objs).slice(0, 300) });
            continue;
          }
          const fn = 'function(){var out={total:this.length,connected:0,detached:0,byTag:{},sample:[]};' +
            'for(var i=0;i<this.length;i++){try{var el=this[i];if(!el)continue;if(el.isConnected){out.connected++;continue;}out.detached++;' +
            'var k=String(el.tagName||"?");out.byTag[k]=(out.byTag[k]||0)+1;' +
            'if(out.sample.length<8){var cls=(typeof el.className==="string"?el.className:"").slice(0,50);' +
            'out.sample.push(k+"."+cls+" children="+((el.children&&el.children.length)||0)+" textLen="+((el.textContent||"").length));}}' +
            'catch(e){out.err=(out.err||0)+1;if(!out.errMsg)out.errMsg=String(e).slice(0,120);}}return out;}';
          const r = await cdp.send('Runtime.callFunctionOn', { objectId: objs.objects.objectId, functionDeclaration: fn, returnByValue: true, objectGroup: group }, pageSid);
          probe.push({ ctx: ctx.name || ctx.origin, type: ctx.type, data: r.result && r.result.value, detail: r.exceptionDetails ? JSON.stringify(r.exceptionDetails).slice(0, 300) : undefined });
        } catch (e) { probe.push({ ctx: ctx.name || ctx.origin, type: ctx.type, error: String(e.message || e).slice(0, 160) }); }
        try { await cdp.send('Runtime.releaseObjectGroup', { objectGroup: group }, pageSid); } catch (e) { /* ignore */ }
      }
      report.final.detachProbe = probe;
    }
    /* 区分“还在收尾的帧/加载回调”与“真正被引用留住的 detached DOM”：静止 4 秒再收两拍。 */
    await sleep(4000);
    report.final.idle = await metrics();
    const heapOut = arg('heapOut', '');
    if (heapOut) {
      heapChunks.arr = [];
      await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false }, pageSid);
      fs.writeFileSync(path.resolve(heapOut), heapChunks.arr.join(''));
      heapChunks.arr = null;
      report.final.postSnapshot = await metrics();
    }
    report.totals = { totalFlips, remountCount, lightboxOk, lightboxFail, pdfOk, pageErrors: report.pageErrors.length, swErrors: report.swErrors.length };

    const s0 = report.baseline, sLast = finalM;
    const growthKB = (a, b) => (a != null && b != null) ? Math.round((b - a) / 1024) : null;
    report.memory = {
      pageHeapGrowthKB: growthKB(s0.pageHeapUsed, sLast.pageHeapUsed),
      swHeapGrowthKB: growthKB(s0.swHeapUsed, sLast.swHeapUsed),
      domNodeDelta: (s0.domNodes != null && sLast.domNodes != null) ? sLast.domNodes - s0.domNodes : null,
      jsListenerDelta: (s0.jsListeners != null && sLast.jsListeners != null) ? sLast.jsListeners - s0.jsListeners : null
    };
    const c0 = s0.panelCounters || {}, c1 = sLast.panelCounters || {};
    const delta = (k) => (c1[k] || 0) - (c0[k] || 0);
    report.refreshDelta = {
      refreshRequests: delta('refreshRequests'), refreshQueued: delta('refreshQueued'), refreshCoalesced: delta('refreshCoalesced'),
      refreshFlushes: delta('refreshFlushes'), refreshCalls: delta('refreshCalls'), refreshSuperseded: delta('refreshSuperseded'),
      refreshCancelled: delta('refreshCancelled'), refreshDropped: delta('refreshDropped'), renderCalls: delta('renderCalls'), ocrRefreshes: delta('ocrRefreshes')
    };
    const ck = (id, pass, extra) => report.checks.push(Object.assign({ id, pass: !!pass }, extra || {}));
    ck('no-page-or-sw-errors', report.pageErrors.length === 0 && report.swErrors.length === 0, { pageErrors: report.pageErrors, swErrors: report.swErrors });
    ck('all-rounds-completed', totalFlips === ROUNDS * FLIPS && remountCount >= Math.ceil(ROUNDS / 3), { totalFlips, remountCount });
    ck('mixed-lightbox-and-pdf-real-clicks', lightboxOk >= Math.ceil(ROUNDS / 2) && pdfOk >= 1 && lightboxFail === 0, { lightboxOk, lightboxFail, pdfOk });
    ck('final-page-correct-and-no-stale-write', !!finalDrain.ok && sLast.panel.items === 1 && sLast.ocr.done >= 3 && !sLast.ocr.inflight && !sLast.ocr.pending && sLast.markers.C && !sLast.markers.A && !sLast.markers.B && !sLast.lightboxOpen,
      { drainOk: finalDrain.ok, finalKind: 'C', items: sLast.panel.items, ocr: sLast.ocr, markers: sLast.markers, lightboxOpen: sLast.lightboxOpen });
    ck('scheduler-coalesces-flips', sLast.mutationRebuildCount - s0.mutationRebuildCount <= ROUNDS + 2 && sLast.mutationRebuildCount - s0.mutationRebuildCount >= 1,
      { flips: totalFlips, mutationRebuildDelta: sLast.mutationRebuildCount - s0.mutationRebuildCount });
    ck('async-refreshes-bounded', (report.refreshDelta.refreshRequests || 0) > 0 && report.refreshDelta.refreshQueued === report.refreshDelta.refreshRequests &&
      (report.refreshDelta.refreshFlushes || 0) <= report.refreshDelta.refreshRequests && (report.refreshDelta.refreshCalls || 0) <= report.refreshDelta.refreshFlushes &&
      !report.refreshDelta.refreshSuperseded && !report.refreshDelta.refreshDropped, report.refreshDelta);
    ck('cache-bounded', !sLast.cache || sLast.cache.totalBytes <= 24 * 1024 * 1024, { cache: sLast.cache });
    report.passed = report.checks.filter((c) => c.pass).length;
    report.failed = report.checks.filter((c) => !c.pass).length;
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: report.passed, failed: report.failed, out: OUT, totals: report.totals, memory: report.memory, refreshDelta: report.refreshDelta, checks: report.checks.map((c) => ({ id: c.id, pass: c.pass })) }, null, 2));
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
