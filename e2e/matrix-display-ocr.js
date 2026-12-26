'use strict';
/*
 * P2-E 展示形态 × 自动 OCR 真机矩阵（只读观测，不改产品代码、调度或用户数据）。
 *
 * 用法：
 *   node e2e/matrix-display-ocr.js --config=<导出 JSON> --out=../../.tmp/display-matrix.json
 *
 * 每个场景在一次性 Edge profile 内导入一条派生规则，起一个独立回环页面，
 * 分别记录 HTTP 请求、面板状态、自动 OCR 排空与点击灯箱/PDF 后的增量：
 *   - 普通缩略图、#占，各自 OCR 关/开；
 *   - PDF 小标 OCR 关/开（含点击后的占位牌与内建阅读器状态）；
 *   - 三种字段混在同一条规则、同一张表里，OCR 关/开。
 * 原始配置只读，OCR 关键词集仅从真实配置复制到临时 profile；
 * 报告只保留计数、耗时、状态与布尔判定，不输出 OCR 文本、词值、域名或截图。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { launch } = require('./harness');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const hit = argv.find((a) => a === '--' + name || a.startsWith('--' + name + '='));
  if (!hit) return dflt;
  if (hit === '--' + name) return true;
  return hit.slice(name.length + 3);
};
const num = (name, dflt) => {
  const v = Number(arg(name, dflt));
  if (!Number.isFinite(v) || v < 0) throw new Error('--' + name + ' 需要非负数字');
  return v;
};
const cfgPath = arg('config', process.env.KH_SOAK_CONFIG || '');
if (!cfgPath) {
  console.error('用法: node e2e/matrix-display-ocr.js --config=<config.json> [--timeout=180000] [--pdfHoldMs=450] [--out=...]');
  process.exit(2);
}
const TIMEOUT = Math.max(5000, num('timeout', 180000));
const PDF_HOLD_MS = Math.floor(num('pdfHoldMs', 450));
const SETTLE = num('settle', 250);
const ONLY = String(arg('only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'display-matrix.json'));
const cfgBuf = fs.readFileSync(path.resolve(cfgPath));
const rawCfg = JSON.parse(cfgBuf.toString('utf8'));
const sourceHash = crypto.createHash('sha256').update(cfgBuf).digest('hex');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const imageFile = path.join(__dirname, 'fixtures', 'ocr-hit.png');
const pdfFile = path.join(__dirname, 'fixtures', 'w3c-dummy.pdf');
if (!fs.existsSync(imageFile)) throw new Error('图片夹具不存在');
if (!fs.existsSync(pdfFile)) throw new Error('PDF 夹具不存在');
const imageBuf = fs.readFileSync(imageFile);
const pdfBuf = fs.readFileSync(pdfFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CASES = [
  { id: 'img-normal-off', normal: 2, ph: 0, pdf: 0, ocr: false },
  { id: 'img-normal-on', normal: 2, ph: 0, pdf: 0, ocr: true },
  { id: 'img-ph-off', normal: 0, ph: 2, pdf: 0, ocr: false },
  { id: 'img-ph-on', normal: 0, ph: 2, pdf: 0, ocr: true },
  { id: 'pdf-off', normal: 0, ph: 0, pdf: 1, ocr: false },
  { id: 'pdf-on', normal: 0, ph: 0, pdf: 1, ocr: true },
  { id: 'mixed-off', normal: 1, ph: 1, pdf: 1, ocr: false },
  { id: 'mixed-on', normal: 1, ph: 1, pdf: 1, ocr: true }
];
function pad2(n) { return String(n).padStart(2, '0'); }
function labelsFor(spec) {
  const out = [];
  for (let i = 0; i < spec.normal; i++) out.push('P2E常图' + pad2(i) + '#图');
  for (let i = 0; i < spec.ph; i++) out.push('P2E占图' + pad2(i) + '#图#占');
  for (let i = 0; i < spec.pdf; i++) out.push('P2E文档' + pad2(i));
  return out;
}
function ruleText(spec) { return '矩阵词' + spec.id; }
function baseRule(raw, spec) {
  const source = (raw.keywords || []).find((k) => k && k.enabled !== false && k.imgOcr === true &&
    (String(k.imgOcrKeyword || '').trim() || String(k.imgOcrNeed || '').trim()));
  if (!source) throw new Error('真实配置里没有已启用的图片 OCR 规则');
  const rule = JSON.parse(JSON.stringify(source));
  rule.id = 'p2e-matrix';
  rule.text = ruleText(spec);
  rule.title = '';
  rule.enabled = true;
  rule.important = true;
  rule.fetchEnabled = true;
  rule.fetchLabels = labelsFor(spec).join('|');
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
  rule.imgOcr = !!spec.ocr;
  rule.imgOcrKeyword = spec.ocr ? String(source.imgOcrKeyword || '') : '';
  rule.imgOcrNeed = spec.ocr ? String(source.imgOcrNeed || '') : '';
  delete rule.fieldTokens;
  return rule;
}
function deriveConfig(raw, spec) {
  const out = JSON.parse(JSON.stringify(raw));
  out.globalEnabled = true;
  out.keywords = [baseRule(raw, spec)];
  out.siteRules = [];
  out.siteDisabledMap = {};
  out.siteDisabled = false;
  return out;
}
function mediaUrl(origin, sid, kind, name) {
  return origin + '/m/' + encodeURIComponent(sid) + '/' + kind + '/' + encodeURIComponent(name);
}
function buildHtml(spec, origin, pdfOrigin, sid) {
  let rows = '<tr><td><b>' + ruleText(spec) + '</b></td><td>命中</td></tr>';
  for (let i = 0; i < spec.normal; i++) {
    rows += '<tr><td>P2E常图' + pad2(i) + '</td><td>' +
      '<img class="mx-img" alt="mx-normal-' + i + '" src="' + mediaUrl(origin, sid, 'img', 'normal' + i + '.png') + '" width="48" height="48"></td></tr>';
  }
  for (let i = 0; i < spec.ph; i++) {
    rows += '<tr><td>P2E占图' + pad2(i) + '</td><td>' +
      '<img class="mx-img" alt="mx-ph-' + i + '" src="' + mediaUrl(origin, sid, 'img', 'ph' + i + '.png') + '" width="48" height="48"></td></tr>';
  }
  for (let i = 0; i < spec.pdf; i++) {
    rows += '<tr><td>P2E文档' + pad2(i) + '</td><td>' +
      '<a class="mx-pdf" href="' + mediaUrl(pdfOrigin, sid, 'pdf', 'doc' + i + '.pdf') + '">下载 PDF</a></td></tr>';
  }
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>display matrix</title>' +
    '<style>body{font-family:"Microsoft YaHei",sans-serif;margin:12px;color:#222;font-size:13px}' +
    'table{border-collapse:collapse}td{border:1px solid #cbd5e1;padding:4px 10px}.mx-img{display:inline-block;margin-right:6px}</style>' +
    '</head><body><div id="mx-root"><table class="mx-table"><tbody>' + rows + '</tbody></table></div></body></html>';
}

class CdpHub {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.sessions = new Map(); }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
      this.ws.addEventListener('message', (ev) => {
        let msg;
        try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
        if (!msg.id) return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP 错误')); else p.resolve(msg.result || {});
      });
    });
    return this;
  }
  send(method, params, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const msg = { id, method, params: params || {} };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }
  async targetInfos() { return (await this.send('Target.getTargets')).targetInfos || []; }
  async attach(type, test) {
    const infos = await this.targetInfos();
    const t = infos.find((i) => i.type === type && (!test || test(i)));
    if (!t) return null;
    if (this.sessions.has(t.targetId)) return { targetId: t.targetId, sessionId: this.sessions.get(t.targetId), type: t.type };
    const r = await this.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    const sid = r.sessionId;
    this.sessions.set(t.targetId, sid);
    try { await this.send('Performance.enable', {}, sid); } catch (e) { /* ignore */ }
    return { targetId: t.targetId, sessionId: sid, type: t.type };
  }
  async metrics(sessionId) {
    if (!sessionId) return null;
    try {
      const r = await this.send('Performance.getMetrics', {}, sessionId);
      const m = {};
      for (const x of r.metrics || []) m[x.name] = x.value;
      return {
        taskMs: m.TaskDuration != null ? m.TaskDuration * 1000 : null,
        scriptMs: m.ScriptDuration != null ? m.ScriptDuration * 1000 : null,
        heapUsed: m.JSHeapUsedSize != null ? m.JSHeapUsedSize : null,
        heapTotal: m.JSHeapTotalSize != null ? m.JSHeapTotalSize : null,
        docs: m.Documents != null ? m.Documents : null,
        nodes: m.Nodes != null ? m.Nodes : null,
        listeners: m.JSEventListeners != null ? m.JSEventListeners : null
      };
    } catch (e) { return null; }
  }
  async eval(sessionId, expression) {
    if (!sessionId) return null;
    try {
      const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (r.exceptionDetails) return null;
      return r.result ? r.result.value : null;
    } catch (e) { return null; }
  }
  async collectGarbage(sessionId) {
    if (!sessionId) return false;
    try { await this.send('HeapProfiler.collectGarbage', {}, sessionId); return true; } catch (e) { return false; }
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}
function fmt(n) {
  if (n == null) return '—';
  const v = Number(n);
  if (Math.abs(v) >= 1024 * 1024) return (v / 1048576).toFixed(2) + 'MiB';
  if (Math.abs(v) >= 1024) return (v / 1024).toFixed(1) + 'KiB';
  return String(Math.round(v * 100) / 100);
}
async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(120);
  }
  throw new Error((label || '等待') + '超时 ' + timeoutMs + 'ms' + (last ? '（' + String(last.message || last).slice(0, 160) + '）' : ''));
}

const DRAIN_EXPR = `(function(){
  var d = KH.ImgOcr && KH.ImgOcr._debug ? KH.ImgOcr._debug() : null;
  if (!d) return null;
  var st = Array.isArray(d.states) ? d.states : [];
  var pendingState = 0, done = 0;
  for (var i = 0; i < st.length; i++) {
    var x = String(st[i]); var c = x.lastIndexOf(':'); var n = c >= 0 ? x.slice(c + 1) : x;
    if (n === 'pending' || n === 'idle' || n === 'running' || n === 'queued') pendingState++;
    if (n === 'done') done++;
  }
  return { items: d.items, done: done, pending: d.pending, inflight: d.inflight, held: d.held, awaitingId: d.awaitingId, pendingState: pendingState };
})()`;
const OCR_SUMMARY_EXPR = `(function(){
  var list = (KH.ImgOcr && KH.ImgOcr.items ? KH.ImgOcr.items() : []).filter(Boolean);
  var kinds = { img: { total: 0, done: 0 }, pdf: { total: 0, done: 0 } };
  var states = {}; var ms = { img: [], pdf: [] }; var pages = 0; var matched = 0;
  var matchedTotal = 0; var nonEmptyText = 0; var textChars = 0; var maxTextChars = 0; var confs = [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i] || {}; var k = String(it.kind || 'img').toLowerCase() === 'pdf' ? 'pdf' : 'img';
    kinds[k].total++; var s = String(it.state || 'unknown'); states[s] = (states[s] || 0) + 1;
    if (s === 'done') kinds[k].done++;
    if (typeof it.ocrMs === 'number' && isFinite(it.ocrMs)) ms[k].push(it.ocrMs);
    if (k === 'pdf' && typeof it.pages === 'number' && isFinite(it.pages)) pages += it.pages;
    var mt = Array.isArray(it.matched) ? it.matched.length : 0;
    if (mt) { matched++; matchedTotal += mt; }
    var txt = String(it.text || '');
    if (txt.trim()) { nonEmptyText++; textChars += txt.length; if (txt.length > maxTextChars) maxTextChars = txt.length; }
    if (typeof it.conf === 'number' && isFinite(it.conf)) confs.push(it.conf);
  }
  function median(a) { if (!a.length) return null; var b = a.slice().sort(function(x,y){return x-y;}); return b[Math.floor((b.length-1)/2)]; }
  return { total: list.length, kinds: kinds, states: states, nonEmptyText: nonEmptyText, textChars: textChars, maxTextChars: maxTextChars,
    matchedItems: matched, matchedTotal: matchedTotal, medianConf: median(confs), pdfPages: pages, medianOcrMs: { img: median(ms.img), pdf: median(ms.pdf) } };
})()`;

async function main() {
  const startedAt = new Date().toISOString();
  const startedPerf = Date.now();
  let origin = '';
  let pdfOrigin = '';
  let currentSid = '';
  const statsBySid = new Map();
  function blankBucket() { return { started: 0, completed: 0, aborted: 0, active: 0, maxActive: 0, bytesServed: 0 }; }
  function blankStats() { return { imgDisplay: blankBucket(), imgBackground: blankBucket(), pdfNetwork: blankBucket(), modes: {} }; }
  function ensureStats(sid) { if (!statsBySid.has(sid)) statsBySid.set(sid, blankStats()); return statsBySid.get(sid); }
  function snapshot(sid) { return JSON.parse(JSON.stringify(ensureStats(sid))); }
  function delta(a, b) {
    const out = {};
    for (const k of ['imgDisplay', 'imgBackground', 'pdfNetwork']) out[k] = b[k].started - a[k].started;
    return out;
  }
  const srv = http.createServer((req, res) => {
    const u = String(req.url || '').split('?')[0];
    const m = u.match(/^\/m\/([^/]+)\/(img|pdf)\/([^/]+)$/);
    if (!m) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    const sid = decodeURIComponent(m[1]);
    const role = m[2];
    const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
    const mode = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
    const st = ensureStats(sid);
    const key = role === 'pdf' ? 'pdfNetwork' : (dest === 'image' ? 'imgDisplay' : 'imgBackground');
    const bucket = st[key];
    const mk = role + ':' + (dest || 'none') + ':' + (mode || 'none');
    st.modes[mk] = (st.modes[mk] || 0) + 1;
    bucket.started++; bucket.active++;
    if (bucket.active > bucket.maxActive) bucket.maxActive = bucket.active;
    let settled = false;
    const finish = (ok, bytes) => {
      if (settled) return;
      settled = true;
      bucket.active = Math.max(0, bucket.active - 1);
      if (ok) { bucket.completed++; bucket.bytesServed += bytes; } else bucket.aborted++;
    };
    res.on('finish', () => finish(true, role === 'pdf' ? pdfBuf.length : imageBuf.length));
    res.on('close', () => { if (!res.writableEnded) finish(false, 0); });
    const send = () => {
      if (settled) return;
      if (role === 'pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': pdfBuf.length, 'cache-control': 'no-store' });
        res.end(pdfBuf);
      } else {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': imageBuf.length, 'cache-control': 'no-store' });
        res.end(imageBuf);
      }
    };
    const hold = role === 'pdf' ? PDF_HOLD_MS : 0;
    if (hold > 0) setTimeout(send, hold); else send();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  /* 页面与图片走回环，渲染进程能直接加载；PDF 链接用 harness 已映射到回环的公网样式
   * 测试域名 kh-policy.test —— PDF 取字节通道按安全口径拒绝本机/内网地址。 */
  origin = 'http://127.0.0.1:' + srv.address().port;
  pdfOrigin = 'http://kh-policy.test:' + srv.address().port;
  let api = null, hub = null;
  const results = [];
  const cases = ONLY.length ? CASES.filter((c) => ONLY.indexOf(c.id) >= 0) : CASES;
  const errors = [];
  try {
    api = await launch({ extensionDir: ROOT });
    await api.closeInstallTabs();

    /* 预热真实 OCR 模型（只用一次性 profile，与既有真机回归同一通道） */
    const modelPage = await api.extensionPage('options/options.html');
    const modelRes = await modelPage.evaluate(async () => {
      const send = (m) => new Promise((r) => chrome.runtime.sendMessage(m, (x) => { void chrome.runtime.lastError; r(x); }));
      const slots = [
        ['detection', 'PP-OCRv6_tiny_det.onnx'],
        ['recognition', 'PP-OCRv6_tiny_rec.onnx'],
        ['dictionary', 'ppocrv6_tiny_dict.txt']
      ];
      const out = [];
      for (const pair of slots) {
        const buf = await (await fetch(chrome.runtime.getURL('release/models/' + pair[1]))).arrayBuffer();
        const u8 = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        const r = await send({ type: 'kh:ocr:modelImport', slot: pair[0], base64: btoa(bin), name: pair[1] });
        out.push({ slot: pair[0], bytes: r && r.bytes, ok: !!(r && r.bytes) && r.official !== false });
      }
      return out;
    });
    await modelPage.close();
    if (!modelRes.every((x) => x.ok)) throw new Error('OCR 模型导入失败（临时 profile）');

    const portLine = fs.readFileSync(path.join(api.userDataDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim();
    const ver = await (await fetch('http://127.0.0.1:' + portLine + '/json/version')).json();
    hub = await new CdpHub(ver.webSocketDebuggerUrl).open();
    for (const spec of cases) {
      const sid = spec.id;
      currentSid = sid;
      ensureStats(sid);
      const cfgText = JSON.stringify(deriveConfig(rawCfg, spec));
      const op = await api.extensionPage('options/options.html');
      const imp = await op.evaluate(async (t) => {
        const current = await KH.Store.load();
        const stats = await KH.Store.importJSON(t, { include: { keywords: true, siteRules: true, siteDisabled: false, styles: true }, mode: 'overwrite' }, current);
        const after = await KH.Store.load();
        const hit = (after.keywords || []).find((k) => k && k.id === 'p2e-matrix');
        return {
          added: stats.added || 0, updated: stats.updated || 0,
          stored: { keywords: (after.keywords || []).length, siteRules: (after.siteRules || []).length },
          ruleOk: !!hit, enabled: !!(hit && hit.enabled !== false), important: !!(hit && hit.important),
          fetchEnabled: !!(hit && hit.fetchEnabled), imgOcr: !!(hit && hit.imgOcr),
          labelCount: String((hit && hit.fetchLabels) || '').split('|').filter(Boolean).length
        };
      }, cfgText);
      await op.close();
      const expectedLabels = labelsFor(spec).length;
      if (!imp.ruleOk || !imp.enabled || !imp.important || !imp.fetchEnabled || imp.labelCount !== expectedLabels) {
        throw new Error(sid + ' 派生规则导入异常: ' + JSON.stringify(imp));
      }
      const fixtureUrl = origin + '/matrix/' + sid + '.html';
      const pageErrors = [];
      const page = await api.context.newPage();
      page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e).slice(0, 160)));
      try {
        await page.route(fixtureUrl, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: buildHtml(spec, origin, pdfOrigin, sid) }));
        await page.goto(fixtureUrl, { waitUntil: 'load' });
        const pageCdp = await api.context.newCDPSession(page);
        let extCtx = 0;
        pageCdp.on('Runtime.executionContextCreated', (ev) => {
          const c = ev.context || {};
          if (c.origin && String(c.origin).indexOf('chrome-extension://') === 0) extCtx = c.id;
        });
        await pageCdp.send('Runtime.enable');
        await waitFor(() => extCtx > 0, 15000, sid + ' 内容脚本隔离世界');
        const evalKH = async (expression) => {
          const r = await pageCdp.send('Runtime.evaluate', { expression, contextId: extCtx, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(sid + ' 内容世界抛错: ' + String((r.exceptionDetails.text || '')).slice(0, 160));
          return r.result ? r.result.value : undefined;
        };
        await waitFor(async () => !!(await evalKH('!!(window.KH && KH.state && KH.state.booted)')), 20000, sid + ' KH.boot');
        await waitFor(async () => {
          const s = await evalKH('KH.performanceSnapshot()');
          return !!(s && s.rebuildCount >= 1 && s.hits > 0);
        }, 30000, sid + ' 首次扫描命中');
        const afterPageLoad = snapshot(sid);
        await page.evaluate(() => {
          const host = document.getElementById('kh-important-note-host');
          const sr = host && host.shadowRoot;
          if (!sr) return;
          if (!sr.querySelector('.khin-panel')) { const fab = sr.querySelector('.khin-fab'); if (fab) fab.click(); }
        });
        const readPanel = () => page.evaluate(() => {
          const host = document.getElementById('kh-important-note-host');
          const sr = host && host.shadowRoot;
          if (!sr) return { host: false, panel: false };
          const panelEl = sr.querySelector('.khin-panel');
          const imgs = Array.from(sr.querySelectorAll('.khin-item img[data-kh-thumb]'));
          let loaded = 0, pending = 0, loading = 0, fallback = 0, other = 0;
          for (const im of imgs) {
            const s = im.getAttribute('data-kh-thumb') || '';
            if (s === 'pending') pending++;
            else if (s === 'loading') loading++;
            else if (s === 'fallback') fallback++;
            else if (s === '1' && /^data:image\//.test(im.getAttribute('src') || '')) loaded++;
            else other++;
          }
          const phs = Array.from(sr.querySelectorAll('.khin-item span.khin-imgph[data-khimg]'));
          const pdfs = Array.from(sr.querySelectorAll('.khin-item .khin-pdf[data-khpdf]'));
          return {
            host: true, panel: !!panelEl, items: sr.querySelectorAll('.khin-item').length,
            thumbs: { total: imgs.length, loaded, pending, loading, fallback, other },
            placeholders: { total: phs.length, withHttps: phs.filter((x) => /^https?:\/\//.test(x.getAttribute('data-khimg') || '')).length },
            pdfs: { total: pdfs.length, busy: pdfs.filter((x) => x.classList.contains('khin-pdfbusy')).length, pending: pdfs.filter((x) => x.classList.contains('khin-pdfpending')).length },
            panelRect: panelEl ? (() => { const r = panelEl.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() : null
          };
        });
        const readLb = () => page.evaluate(() => {
          const host = document.getElementById('kh-note-lightbox');
          const sr = host && host.shadowRoot;
          if (!sr) return { host: false };
          const box = sr.querySelector('.kh-lb');
          const img = sr.querySelector('.kh-lb-img');
          const pdfBox = sr.querySelector('.kh-lb-pdfbox');
          const frame = sr.querySelector('.kh-lb-pdfframe');
          const side = sr.querySelector('.kh-lb-side');
          const textEl = sr.querySelector('.kh-lb-side-t');
          const frameSrc = (frame && frame.getAttribute('src')) || '';
          const imgSrc = (img && img.getAttribute('src')) || '';
          return {
            host: true, open: !!(box && !box.hidden),
            imgHidden: !!(img && img.hidden), imgSrcKind: /^https?:\/\//.test(imgSrc) ? 'http' : (imgSrc ? 'other' : ''),
            imgNaturalWidth: img ? img.naturalWidth : 0,
            pdfBoxVisible: !!(pdfBox && !pdfBox.hidden), pdfBoxText: pdfBox ? String(pdfBox.textContent || '').slice(0, 60) : '',
            pdfFrameVisible: !!(frame && !frame.hidden), pdfFrameSrcKind: /^blob:/.test(frameSrc) ? 'blob' : (frameSrc ? 'other' : ''),
            sideVisible: !!(side && !side.hidden), sideTextLen: textEl ? String(textEl.textContent || '').length : 0
          };
        });
        const centerOf = (selector) => page.evaluate((sel) => {
          const host = document.getElementById('kh-important-note-host');
          const sr = host && host.shadowRoot;
          const el = sr && sr.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
        }, selector);
        const clickInPanel = async (selector) => {
          const c = await centerOf(selector);
          if (!c || c.w <= 0 || c.h <= 0) throw new Error(sid + ' 点击目标不可见: ' + selector);
          await page.mouse.click(c.x, c.y);
        };
        const clickInLb = async (selector) => {
          const box = await page.evaluate((sel) => {
            const host = document.getElementById('kh-note-lightbox');
            const sr = host && host.shadowRoot;
            const el = sr && sr.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
          }, selector);
          if (!box || box.w <= 0 || box.h <= 0) throw new Error(sid + ' 灯箱点击目标不可见: ' + selector);
          await page.mouse.click(box.x, box.y);
        };
        const waitPanel = () => waitFor(async () => {
          const p = await readPanel();
          if (!p.panel) return null;
          if (p.thumbs.total !== spec.normal || p.thumbs.pending || p.thumbs.loading) return null;
          if (spec.normal > 0 && p.thumbs.loaded !== spec.normal) return null;
          if (spec.normal === 0 && p.thumbs.total !== 0) return null;
          if (p.placeholders.total !== spec.ph) return null;
          if (p.pdfs.total !== spec.pdf) return null;
          return p;
        }, TIMEOUT, sid + ' 面板展示就绪');
        await sleep(SETTLE);
        let panel = await waitPanel();
        let drain = null;
        if (spec.ocr) {
          const expected = spec.normal + spec.ph + spec.pdf;
          drain = await waitFor(async () => {
            const d = await evalKH(DRAIN_EXPR);
            if (!d || d.items < expected || d.done < expected) return null;
            if (d.pending || d.inflight || d.pendingState) return null;
            return d;
          }, TIMEOUT, sid + ' OCR/PDF 排空');
          /* 等面板把 OCR 状态框/文字挂上（最多 1.5s，不把超时算失败） */
          await sleep(SETTLE);
        }
        panel = await readPanel();
        const ocr = await evalKH(OCR_SUMMARY_EXPR);
        const afterAuto = snapshot(sid);
        const autoIncrement = delta(afterPageLoad, afterAuto);
        const initialIncrement = {
          imgDisplay: afterAuto.imgDisplay.started,
          imgBackground: afterAuto.imgBackground.started,
          pdfNetwork: afterAuto.pdfNetwork.started
        };
        const result = {
          id: sid, spec,
          imported: { added: imp.added, updated: imp.updated, stored: imp.stored }, modelReady: true,
          afterPageLoad, afterAuto, initialIncrement, autoIncrement,
          panel, ocr, drain, pageErrors: pageErrors.slice()
        };
        if (spec.normal > 0 || spec.ph > 0) {
          const selector = spec.normal > 0 ? '.khin-item img[data-kh-thumb="1"]' : '.khin-item span.khin-imgph[data-khimg]';
          await clickInPanel(selector);
          const opened = await waitFor(async () => {
            const l = await readLb();
            if (!l.open) return null;
            if (!l.imgHidden && l.imgSrcKind === 'http') return l;
            return null;
          }, 15000, sid + ' 点击开灯箱');
          const imgLoaded = await waitFor(async () => {
            const l = await readLb();
            return l.imgNaturalWidth > 0 ? l : null;
          }, 15000, sid + ' 灯箱原图解码').catch(() => null);
          await sleep(SETTLE);
          const afterOpen = snapshot(sid);
          const openState = imgLoaded || opened;
          const afterCloseBefore = snapshot(sid);
          await clickInLb('.kh-lb-close');
          const closed = await waitFor(async () => {
            const l = await readLb();
            return l.open ? null : l;
          }, 10000, sid + ' 关闭灯箱');
          await sleep(SETTLE);
          const afterClose = snapshot(sid);
          result.lightbox = {
            openedState: opened, decodedState: openState, closedState: closed,
            requestIncrement: delta(afterAuto, afterOpen),
            openWaitState: { imgNaturalWidth: openState.imgNaturalWidth, sideVisible: openState.sideVisible, sideTextLen: openState.sideTextLen },
            closeIncrement: delta(afterCloseBefore, afterClose),
            afterOpen, afterClose
          };
        }
        if (spec.pdf > 0) {
          const cacheStats = async () => {
            const w = api.context.serviceWorkers().find((x) => /background\/service-worker\.js/.test(x.url()));
            if (!w) return { missing: true };
            try {
              return await w.evaluate(() => (self.KH && self.KH.PdfByteCache ? self.KH.PdfByteCache.stats() : null));
            } catch (e) {
              return { error: String((e && e.message) || e).slice(0, 100) };
            }
          };
          const cacheBefore = await cacheStats();
          const beforePdf = snapshot(sid);
          await clickInPanel('.khin-item .khin-pdf[data-khpdf]');
          let sawPlaceholder = false;
          let placeholderState = null;
          const deadline = Date.now() + Math.min(5000, PDF_HOLD_MS + 1500);
          while (Date.now() < deadline) {
            const l = await readLb();
            if (l.open && l.pdfBoxVisible && !l.pdfFrameVisible) { sawPlaceholder = true; placeholderState = l; break; }
            if (l.open && l.pdfFrameVisible) break;
            await sleep(25);
          }
          const readerReady = await waitFor(async () => {
            const l = await readLb();
            if (!l.open) return null;
            if (!l.pdfFrameVisible || l.pdfFrameSrcKind !== 'blob') return null;
            return l;
          }, 15000, sid + ' PDF 内建阅读器').catch(async (e) => {
            const c = await centerOf('.khin-item .khin-pdf[data-khpdf]');
            const hit = await page.evaluate((p) => {
              const el = p ? document.elementFromPoint(p.x, p.y) : null;
              return el ? { tag: String(el.tagName || ''), cls: String(el.className || '').slice(0, 80) } : null;
            }, c);
            const state = await readLb();
            const dbg = await evalKH('KH.ImgOcr && KH.ImgOcr._debug ? KH.ImgOcr._debug() : null');
            throw new Error(e.message + ' state=' + JSON.stringify({ center: c, elementAtPoint: hit, lightbox: state, stats: snapshot(sid), ocr: dbg && { items: dbg.items, pending: dbg.pending, inflight: dbg.inflight, held: dbg.held, awaitingId: dbg.awaitingId } }).slice(0, 1800));
          });
          await sleep(SETTLE);
          const afterOpen = snapshot(sid);
          const cacheAfterOpen = await cacheStats();
          const beforeClose = snapshot(sid);
          await clickInLb('.kh-lb-close');
          const closed = await waitFor(async () => {
            const l = await readLb();
            return l.open ? null : l;
          }, 10000, sid + ' 关闭 PDF 阅读器');
          await sleep(SETTLE);
          const afterClose = snapshot(sid);
          const cacheAfterClose = await cacheStats();
          /* 再开一次：OCR 关 ⇒ 看是否重新取字节；OCR 开 ⇒ 看本地字节缓存是否命中 */
          await clickInPanel('.khin-item .khin-pdf[data-khpdf]');
          const reopened = await waitFor(async () => {
            const l = await readLb();
            if (!l.open) return null;
            if (!l.pdfFrameVisible || l.pdfFrameSrcKind !== 'blob') return null;
            return l;
          }, 15000, sid + ' 再次打开 PDF 阅读器');
          await sleep(SETTLE);
          const afterReopen = snapshot(sid);
          const cacheAfterReopen = await cacheStats();
          await clickInLb('.kh-lb-close');
          await waitFor(async () => { const l = await readLb(); return l.open ? null : l; }, 10000, sid + ' 关闭再次打开的 PDF');
          await sleep(SETTLE);
          const afterReclose = snapshot(sid);
          const pdfReuse = {
            auto: initialIncrement.pdfNetwork,
            firstOpen: afterOpen.pdfNetwork.started - beforePdf.pdfNetwork.started,
            reopen: afterReopen.pdfNetwork.started - afterClose.pdfNetwork.started,
            total: afterReclose.pdfNetwork.started
          };
          const reuseOk = spec.ocr
            ? (pdfReuse.auto === 1 && pdfReuse.firstOpen === 0 && pdfReuse.reopen === 0)
            : (pdfReuse.auto === 0 && pdfReuse.firstOpen === 1 && pdfReuse.reopen === 0);
          if (!reuseOk || pdfReuse.total !== 1) {
            throw new Error(sid + ' PDF 字节未在同文档内复用: ' + JSON.stringify(pdfReuse));
          }
          result.pdf = {
            sawPlaceholder, placeholderState, readerReady, closedState: closed, reopenedState: reopened,
            requestIncrement: delta(beforePdf, afterOpen),
            closeIncrement: delta(beforeClose, afterClose),
            reopenIncrement: delta(afterClose, afterReopen),
            reclaimIncrement: delta(afterReopen, afterReclose),
            pdfReuse,
            cache: { before: cacheBefore, afterOpen: cacheAfterOpen, afterClose: cacheAfterClose, afterReopen: cacheAfterReopen },
            afterOpen, afterClose, afterReopen, afterReclose
          };
        }
        /* 采样一次 GC 后堆，便于比较各形态是否残留大对象；样本量小，不作趋势结论 */
        await pageCdp.send('Performance.enable').catch(() => {});
        const tg = await hub.targetInfos();
        const swInfo = tg.find((i) => i.type === 'service_worker' && /background\/service-worker\.js/.test(i.url));
        const sw = swInfo ? await hub.attach('service_worker', (i) => i.targetId === swInfo.targetId).catch(() => null) : null;
        const pBefore = await pageCdp.send('Performance.getMetrics').then((r) => { const m = {}; (r.metrics || []).forEach((x) => { m[x.name] = x.value; }); return m; }).catch(() => null);
        await pageCdp.send('HeapProfiler.collectGarbage').catch(() => {});
        const pAfter = await pageCdp.send('Performance.getMetrics').then((r) => { const m = {}; (r.metrics || []).forEach((x) => { m[x.name] = x.value; }); return m; }).catch(() => null);
        const swGc = sw ? await hub.collectGarbage(sw.sessionId) : false;
        const swM = sw ? await hub.metrics(sw.sessionId) : null;
        result.gc = {
          pageHeapBefore: pBefore && pBefore.JSHeapUsedSize != null ? pBefore.JSHeapUsedSize : null,
          pageHeapAfter: pAfter && pAfter.JSHeapUsedSize != null ? pAfter.JSHeapUsedSize : null,
          pageNodes: pAfter && pAfter.Nodes != null ? pAfter.Nodes : null,
          pageListeners: pAfter && pAfter.JSEventListeners != null ? pAfter.JSEventListeners : null,
          swHeap: swM ? swM.heapUsed : null, swGc
        };
        result.finalStats = snapshot(sid);
        result.pageErrors = pageErrors.slice();
        results.push(result);
        console.log('[' + sid + '] 初始累计=' + JSON.stringify(initialIncrement) +
          ' 面板=' + JSON.stringify({ thumbs: panel.thumbs, ph: panel.placeholders, pdf: panel.pdfs }) +
          (drain ? ' OCR=' + JSON.stringify({ done: drain.done, inflight: drain.inflight }) : '') +
          (result.lightbox ? ' 灯箱+' + JSON.stringify(result.lightbox.requestIncrement) + ' 解码宽=' + result.lightbox.decodedState?.imgNaturalWidth : '') +
          (result.pdf ? ' PDF+' + JSON.stringify({ first: result.pdf.requestIncrement, reopen: result.pdf.reopenIncrement, placeholder: result.pdf.sawPlaceholder, frame: result.pdf.readerReady.pdfFrameSrcKind }) : '') +
          ' errors=' + pageErrors.length);
      } finally {
        await page.close().catch(() => {});
      }
    }
    const report = {
      kind: 'kh-display-ocr-matrix', schemaVersion: 1, startedAt,
      extensionVersion: manifest.version,
      config: { sourceSha256: sourceHash, sourceKeywords: (rawCfg.keywords || []).length, derivedOnly: true, sourceImgOcrChars: { keyword: 0, need: 0 } },
      workload: { cases: cases, pdfHoldMs: PDF_HOLD_MS, settleMs: SETTLE, cacheControl: 'no-store', loopbackOnly: true },
      summary: { casesCompleted: results.length, casesExpected: cases.length, totalPageErrors: results.reduce((n, x) => n + x.pageErrors.length, 0), wallMs: Date.now() - startedPerf },
      results
    };
    const source = (rawCfg.keywords || []).find((k) => k && k.enabled !== false && k.imgOcr === true &&
      (String(k.imgOcrKeyword || '').trim() || String(k.imgOcrNeed || '').trim()));
    report.config.sourceImgOcrChars = { keyword: String((source && source.imgOcrKeyword) || '').length, need: String((source && source.imgOcrNeed) || '').length };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log('[matrix] 写入 ' + OUT + '，完成 ' + results.length + '/' + cases.length + '，pageErrors=' + report.summary.totalPageErrors + '，用时 ' + (report.summary.wallMs / 1000).toFixed(1) + 's');
  } catch (e) {
    errors.push(String((e && e.message) || e).slice(0, 2000));
    const report = {
      kind: 'kh-display-ocr-matrix', schemaVersion: 1, startedAt, extensionVersion: manifest.version,
      config: { sourceSha256: sourceHash, derivedOnly: true },
      workload: { cases: CASES, pdfHoldMs: PDF_HOLD_MS, settleMs: SETTLE, cacheControl: 'no-store', loopbackOnly: true },
      completed: results, error: errors[0]
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    throw e;
  } finally {
    if (hub) hub.close();
    if (api) await api.close();
    try { srv.close(); } catch (e) { /* ignore */ }
  }
}
main().catch((e) => {
  console.error('[matrix] 失败: ' + String((e && e.message) || e).slice(0, 1800));
  process.exit(1);
});
