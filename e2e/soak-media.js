'use strict';
/*
 * P0 媒体场景只读台架（图片抓取/OCR 与 PDF 取址/解析写回；不改产品缓存与调度策略）。
 *
 * 用法：
 *   node e2e/soak-media.js --config=<导出 JSON> --rounds=10 --images=4 --pdfs=4 \
 *     --settle=500 --out=../../.tmp/soak-media-baseline.json
 *
 * 数据边界：
 *   - 原始配置只从本机路径读入内存；报告只记录大小、哈希、数量与类型。
 *   - 测试页只存在于一次性 Edge profile 的本机回环 server 中，不写用户浏览器。
 *   - 图片匹配模式取自真实配置中已启用的 imgOcr 规则，但生成两份只存在于临时 profile
 *     的派生测试规则：命中的关键词由台架生成，抓取字段使用受控的 P0图NN / P0文档NN。
 *     这样媒体请求数量可精确核对；源配置和用户 profile 不会被修改。
 *   - 报告只保存计数、时间、堆指标与配置哈希，不保存 OCR 文本、词值、域名白名单主机。
 *   - 每轮用不同的图片/PDF URL，防止结果缓存和浏览器缓存直接命中；DOM 整体替换模拟翻页。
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
  console.error('用法: node e2e/soak-media.js --config=<config.json> [--rounds=10] [--images=4] [--pdfs=4] [--settle=500] [--timeout=180000] [--out=...]');
  process.exit(2);
}
const ROUNDS = Math.max(0, Math.floor(num('rounds', 10)));
const IMAGES = Math.max(0, Math.floor(num('images', 4)));
const PDFS = Math.max(0, Math.floor(num('pdfs', 4)));
if (IMAGES + PDFS < 1) throw new Error('--images + --pdfs 至少为 1');
const MAX_MEDIA = 200;
if (IMAGES > MAX_MEDIA || PDFS > MAX_MEDIA) throw new Error('--images/--pdfs 上限 ' + MAX_MEDIA);
const SETTLE = num('settle', 500);
const TIMEOUT = Math.max(5000, num('timeout', 180000));
const BETWEEN_MS = num('betweenMs', 0);
const KEEP_OTHER_RULES = argv.includes('--keep-other-rules');
const DEBUG = argv.includes('--debug');
const IMAGE_NAME = String(arg('image', 'ocr-hit.png'));
const PDF_NAME = String(arg('pdf', 'w3c-dummy.pdf'));
if (!/^[A-Za-z0-9._-]+$/.test(IMAGE_NAME) || !/^[A-Za-z0-9._-]+$/.test(PDF_NAME)) throw new Error('媒体文件名只允许基础文件名');
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'soak-media-latest.json'));
const cfgBuf = fs.readFileSync(path.resolve(cfgPath));
const rawCfg = JSON.parse(cfgBuf.toString('utf8'));
const sourceHash = crypto.createHash('sha256').update(cfgBuf).digest('hex');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fixtureDir = path.join(__dirname, 'fixtures');
const imageFile = path.join(fixtureDir, IMAGE_NAME);
const pdfFile = path.join(fixtureDir, PDF_NAME);
if (!fs.existsSync(imageFile)) throw new Error('图片夹具不存在: ' + IMAGE_NAME);
if (!fs.existsSync(pdfFile)) throw new Error('PDF 夹具不存在: ' + PDF_NAME);
const imageBuf = fs.readFileSync(imageFile);
const pdfBuf = fs.readFileSync(pdfFile);
const mimeOf = (name) => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf' }[path.extname(name).toLowerCase()] || 'application/octet-stream');

function pad2(n) { return String(n).padStart(2, '0'); }

/* 从真实配置派生两份仅用于临时 profile 的媒体规则。真实 OCR 词集原样复制，不改原文件。 */
function buildConfig(raw) {
  const out = JSON.parse(JSON.stringify(raw));
  const source = (raw.keywords || []).find((k) => k && k.enabled !== false && k.imgOcr === true &&
    (String(k.imgOcrKeyword || '').trim() || String(k.imgOcrNeed || '').trim()));
  if (!source) throw new Error('真实配置里没有已启用的图片 OCR 规则，无法派生媒体场景');
  const labels = [];
  for (let i = 0; i < IMAGES; i++) labels.push('P0图' + pad2(i) + '#图');
  for (let i = 0; i < PDFS; i++) labels.push('P0文档' + pad2(i));
  const base = {
    enabled: true, important: true, fetchEnabled: true, fetchLabels: labels.join('|'), fetchScope: 'self',
    cellVerifyEnabled: false, cellVerify: '', comboAxis: '', cellVerifyMatchMode: 'exact',
    useRegex: false, matchCase: false, wholeWord: false, source: 'all'
  };
  /* 自动 OCR 与 PDF 条目由带 imgOcr 的命中规则统一收集：同一规则混合图片字段与 PDF 字段。 */
  const mediaRule = Object.assign({}, JSON.parse(JSON.stringify(source)), base, {
    id: 'p0-media', text: 'P0媒体浸泡', title: '',
    imgOcr: true,
    imgOcrKeyword: String(source.imgOcrKeyword || ''),
    imgOcrNeed: String(source.imgOcrNeed || ''),
    fieldTokens: undefined
  });
  delete mediaRule.fieldTokens;
  out.keywords = KEEP_OTHER_RULES ? (raw.keywords || []).concat([mediaRule]) : [mediaRule];
  /* 临时测量 profile：去掉真实业务域名白名单，直接在回环地址测；原文件不变。 */
  out.siteRules = [];
  out.siteDisabledMap = {};
  out.siteDisabled = false;
  return {
    out,
    meta: {
      sourceKeywords: (raw.keywords || []).length,
      storedKeywordsPlanned: out.keywords.length,
      derivedOnly: !KEEP_OTHER_RULES,
      imageRuleFromRealOcr: true,
      testProfileSiteRulesCleared: true,
      sourceImgOcrEnabled: (raw.keywords || []).filter((k) => k && k.enabled !== false && k.imgOcr).length,
      demoImgOcrKeywordChars: String(source.imgOcrKeyword || '').length,
      demoImgOcrNeedChars: String(source.imgOcrNeed || '').length,
      demoFetchEnabled: mediaRule.fetchEnabled === true,
      demoFetchScope: mediaRule.fetchScope,
      imageFields: IMAGES,
      pdfFields: PDFS
    }
  };
}

function buildHtml(round, origin) {
  let rows = '<tr><td><b>P0媒体浸泡</b></td><td>命中</td></tr>';
  for (let i = 0; i < IMAGES; i++) {
    rows += '<tr><td>P0图' + pad2(i) + '</td><td><img class="soak-media-img" src="' + origin + '/media/img/r' + round + '_' + i + '.png"></td></tr>';
  }
  for (let i = 0; i < PDFS; i++) {
    rows += '<tr><td>P0文档' + pad2(i) + '</td><td><a class="soak-media-pdf" href="' + origin + '/media/pdf/r' + round + '_' + i + '.pdf">下载 PDF</a></td></tr>';
  }
  return '<table class="soak-media-table"><tbody>' + rows + '</tbody></table>';
}

function buildHtmlForRound(round, origin) {
  return '<div class="soak-copy">' + buildHtml(round, origin) +
    '<p class="soak-noise">轮次 ' + round + ' 噪声序号 ' + 'x'.repeat(40) + '</p></div>';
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
    try { await this.send('Performance.enable', {}, sid); } catch (e) { /* 部分目标不支持 */ }
    return { targetId: t.targetId, sessionId: sid, type: t.type };
  }
  async metrics(sessionId) {
    if (!sessionId) return null;
    let perfOk = false;
    let m = null;
    try {
      const r = await this.send('Performance.getMetrics', {}, sessionId);
      m = {};
      for (const x of r.metrics || []) m[x.name] = x.value;
      perfOk = true;
    } catch (e) { /* fall through */ }
    if (!perfOk) {
      try {
        const h = await this.send('Runtime.getHeapUsage', {}, sessionId);
        return { ts: Date.now() / 1000, taskMs: null, scriptMs: null, heapUsed: h.usedSize != null ? h.usedSize : null, heapTotal: h.totalSize != null ? h.totalSize : null, docs: null, nodes: null, listeners: null, layouts: null };
      } catch (e) { return null; }
    }
    return {
      ts: m.Timestamp != null ? m.Timestamp : null,
      taskMs: m.TaskDuration != null ? m.TaskDuration * 1000 : null,
      scriptMs: m.ScriptDuration != null ? m.ScriptDuration * 1000 : null,
      heapUsed: m.JSHeapUsedSize != null ? m.JSHeapUsedSize : null,
      heapTotal: m.JSHeapTotalSize != null ? m.JSHeapTotalSize : null,
      docs: m.Documents != null ? m.Documents : null,
      nodes: m.Nodes != null ? m.Nodes : null,
      listeners: m.JSEventListeners != null ? m.JSEventListeners : null,
      layouts: m.LayoutObjects != null ? m.LayoutObjects : null
    };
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

const STATS_EXPR = `(function(){
  var s = KH.performanceSnapshot();
  var d = s.imgOcr || {};
  var st = Array.isArray(d.states) ? d.states : [];
  var byState = {};
  for (var i = 0; i < st.length; i++) {
    var x = String(st[i]);
    var cut = x.lastIndexOf(':');
    var name = cut >= 0 ? x.slice(cut + 1) : x;
    if (!/^[a-z][a-z0-9_-]*$/i.test(name)) name = 'other';
    byState[name] = (byState[name] || 0) + 1;
  }
  var blocked = {};
  if (d.blocked && typeof d.blocked === 'object') {
    Object.keys(d.blocked).forEach(function(k){
      if (typeof d.blocked[k] === 'number' && /^[a-z][a-z0-9_-]{0,30}$/i.test(k)) blocked[k] = d.blocked[k];
    });
  }
  return {
    at: Date.now(),
    hits: s.hits, groups: s.groups, rules: s.rules, mem: s.mem || null,
    rebuildCount: s.rebuildCount, consumeOnlyCount: s.consumeOnlyCount, observerFire: s.observerFire,
    drainCount: s.drainCount, deferCapped: s.deferCapped, ocrYield: s.ocrYield,
    animFallback: s.animFallback, growthFallback: s.growthFallback, imgLoadFallback: s.imgLoadFallback,
    panel: KH.ImportantNote && typeof KH.ImportantNote.perfSnapshot === 'function' ? KH.ImportantNote.perfSnapshot() : null,
    img: { items: d.items, cache: d.cache, cacheChars: d.cacheChars, cacheBytes: d.cacheBytes, pending: d.pending, inflight: d.inflight, blocked: blocked, byState: byState }
  };
})()`;

const DRAIN_EXPR = `(function(){
  var d = KH.ImgOcr && KH.ImgOcr._debug ? KH.ImgOcr._debug() : null;
  if (!d) return null;
  var st = Array.isArray(d.states) ? d.states : [];
  var pendingState = 0;
  var done = 0;
  for (var i = 0; i < st.length; i++) {
    var x = String(st[i]); var c = x.lastIndexOf(':'); var n = c >= 0 ? x.slice(c + 1) : x;
    if (n === 'pending' || n === 'idle' || n === 'running' || n === 'queued') pendingState++;
    if (n === 'done') done++;
  }
  return { items: d.items, done: done, pending: d.pending, inflight: d.inflight, held: d.held, awaitingId: d.awaitingId, pendingState: pendingState };
})()`;

/* 只输出分类型计数与耗时分布；条目里的 OCR 文本/匹配值/来源主机一律不带出页面世界。 */
const MEDIA_STATS_EXPR = `(function(){
  var list = (KH.ImgOcr && KH.ImgOcr.items ? KH.ImgOcr.items() : []).filter(Boolean);
  function q(sorted, p) { if (!sorted.length) return null; return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]; }
  function bucket(kind) {
    var rows = list.filter(function(it){ return (String(it.kind || 'img').toLowerCase() === 'pdf' ? 'pdf' : 'img') === kind; });
    var states = {}, ms = [], pages = 0, empty = 0;
    for (var i = 0; i < rows.length; i++) {
      var it = rows[i] || {};
      var st = String(it.state || 'unknown');
      states[st] = (states[st] || 0) + 1;
      if (typeof it.ocrMs === 'number' && isFinite(it.ocrMs) && it.ocrMs >= 0) ms.push(it.ocrMs);
      if (typeof it.pages === 'number' && isFinite(it.pages) && it.pages >= 0) pages += it.pages;
      if (it.emptyReason) empty++;
    }
    ms.sort(function(a, b){ return a - b; });
    var sum = 0;
    for (var j = 0; j < ms.length; j++) sum += ms[j];
    return {
      total: rows.length, states: states, pages: pages, emptyReasonCount: empty,
      ocrMs: { n: ms.length, sum: sum, min: q(ms, 0), median: q(ms, 0.5), p90: q(ms, 0.9), max: q(ms, 1) }
    };
  }
  return { total: list.length, img: bucket('img'), pdf: bucket('pdf') };
})()`;

async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error((label || '等待') + '超时 ' + timeoutMs + 'ms' + (last ? '（' + String(last.message || last).slice(0, 120) + '）' : ''));
}

function pickNumbers(src, keys) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of keys) if (typeof src[k] === 'number' && Number.isFinite(src[k])) out[k] = src[k];
  return out;
}
function sanitizeOffscreenDebug(d) {
  if (!d || typeof d !== 'object') return null;
  const out = pickNumbers(d, ['queue', 'queueMax', 'draining', 'resultCacheSize', 'resultCacheChars', 'resultCacheBytes', 'lastJobEndAt', 'decodesSinceWarm', 'decodes']);
  if (typeof d.draining === 'boolean') out.draining = d.draining;
  if (d.warm && typeof d.warm === 'object') out.warm = pickNumbers(d.warm, ['decodes', 'ms', 'jobs', 'rebuildDecodes', 'rebuildMs']);
  if (d.ppocr && typeof d.ppocr === 'object') out.ppocr = pickNumbers(d.ppocr, ['ready', 'decodes', 'chars', 'texts', 'entries', 'bytes']);
  return out;
}
function sanitizeSwDebug(d) {
  if (!d || typeof d !== 'object') return null;
  return pickNumbers(d, ['imageJobs', 'rpcPending']);
}
function convertMetrics(m) {
  if (!m) return null;
  return { ts: m.Timestamp != null ? m.Timestamp : null, taskMs: m.TaskDuration != null ? m.TaskDuration * 1000 : null, scriptMs: m.ScriptDuration != null ? m.ScriptDuration * 1000 : null, heapUsed: m.JSHeapUsedSize != null ? m.JSHeapUsedSize : null, heapTotal: m.JSHeapTotalSize != null ? m.JSHeapTotalSize : null, docs: m.Documents != null ? m.Documents : null, nodes: m.Nodes != null ? m.Nodes : null, listeners: m.JSEventListeners != null ? m.JSEventListeners : null, layouts: m.LayoutObjects != null ? m.LayoutObjects : null };
}

async function main() {
  const startedAt = new Date().toISOString();
  const derived = buildConfig(rawCfg);
  const cfgText = JSON.stringify(derived.out);
  const cfgHash = crypto.createHash('sha256').update(cfgText).digest('hex');
  const expected = IMAGES + PDFS;
  const initialBody = buildHtmlForRound(0, 'http://127.0.0.1:1');
  /* 媒体行压到 24px 内，确保 24 图/24 PDF 在大视口内全部可见；否则产品按设计跳过视口外图片，
   * 大数量场景会变成「不可见」而不是压力测试。可见性由本轮 0 个 blocked:invisible 断言。 */
  const initialHtmlFor = (origin) => '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>soak media</title><style>body{font-family:"Microsoft YaHei",sans-serif;margin:8px;color:#222;font-size:11px;width:1800px}table{border-collapse:collapse;margin:2px 0}td,th{border:1px solid #cbd5e1;padding:1px 6px;line-height:1}.soak-media-table .soak-media-img{width:40px;height:22px;object-fit:cover;display:inline-block;vertical-align:middle}.soak-noise{color:#64748b;margin:2px 0}</style></head><body><div id="soak-root"></div></body></html>';
  let assetBase = '';
  let origin = '';
  const srv = http.createServer((req, res) => {
    const u = String(req.url || '').split('?')[0];
    if (DEBUG) console.log('[soak-media] http ' + req.method + ' ' + u);
    if (u === '/soak-media.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(initialHtmlFor(origin).replace('<div id="soak-root"></div>', '<div id="soak-root">' + buildHtmlForRound(0, assetBase || origin) + '</div>'));
      return;
    }
    if (u.startsWith('/media/img/') && u.endsWith('.png')) {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': imageBuf.length, 'cache-control': 'no-store' });
      res.end(imageBuf);
      return;
    }
    if (u.startsWith('/media/pdf/') && u.endsWith('.pdf')) {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': pdfBuf.length, 'cache-control': 'no-store' });
      res.end(pdfBuf);
      return;
    }
    if (u === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + srv.address().port;
  const wlRule = (derived.out.siteRules || []).find((r) => r && r.type === 'whitelist' && r.scope !== 'url' && r.matchType === 'exact' && /^[a-z0-9.-]+$/i.test(String(r.pattern || '')));
  assetBase = wlRule ? 'http://' + wlRule.pattern + ':' + srv.address().port : origin;
  const fixtureUrl = assetBase + '/soak-media.html';
  let api = null, hub = null;
  let samples = [];
  const startedPerf = Date.now();
  const report = (error) => {
    const first = samples[0] || null;
    const last = samples[samples.length - 1] || null;
    const heap = (s, k) => (s && s.cdp && s.cdp[k] && s.cdp[k].heapUsed != null ? s.cdp[k].heapUsed : null);
    const growth = (k) => { const a = heap(first, k), b = heap(last, k); return a != null && b != null ? b - a : null; };
    const duration = last && first && last.cdp && first.cdp && last.cdp.page && first.cdp.page && last.cdp.page.ts != null && first.cdp.page.ts != null ? (last.cdp.page.ts - first.cdp.page.ts) * 1000 : null;
    const perRound = samples.map((x) => ({
      round: x.round, elapsedMs: x.elapsedMs, waitMs: x.waitMs == null ? null : x.waitMs,
      items: x.content && x.content.img ? x.content.img.items : null,
      pending: x.content && x.content.img ? x.content.img.pending : null,
      inflight: x.content && x.content.img ? x.content.img.inflight : null,
      byState: x.content && x.content.img ? x.content.img.byState : null,
      media: x.media || null,
      cache: x.content && x.content.img ? x.content.img.cache : null,
      cacheChars: x.content && x.content.img ? x.content.img.cacheChars : null,
      cacheBytes: x.content && x.content.img ? x.content.img.cacheBytes : null,
      pageHeapAfterGc: heap(x, 'page'), swHeapAfterGc: heap(x, 'sw'), offHeapAfterGc: heap(x, 'offscreen'),
      offscreenCache: x.offscreenDebug ? { size: x.offscreenDebug.resultCacheSize, chars: x.offscreenDebug.resultCacheChars, bytes: x.offscreenDebug.resultCacheBytes } : null,
      pageHeapBeforeGc: x.cdp && x.cdp.page ? x.cdp.page.heapUsedBeforeGc : null
    }));
    return {
      kind: 'kh-soak-media-baseline', schemaVersion: 1, startedAt,
      extensionVersion: manifest.version,
      config: {
        sourceSha256: sourceHash, sourceBytes: cfgBuf.length, derivedSha256: cfgHash, derivedBytes: Buffer.byteLength(cfgText),
        ...derived.meta
      },
      workload: {
        kind: 'media-ocr-pdf', rounds: ROUNDS, imagesPerRound: IMAGES, pdfsPerRound: PDFS, expectedPerRound: expected,
        imageAsset: IMAGE_NAME, imageAssetBytes: imageBuf.length, pdfAsset: PDF_NAME, pdfAssetBytes: pdfBuf.length,
        uniqueUrlPerRound: true, imageMatchPatternsFromRealOcr: true, keepOtherRules: KEEP_OTHER_RULES,
        settleMs: SETTLE, drainTimeoutMs: TIMEOUT, betweenMs: BETWEEN_MS
      },
      imported: derived.meta.__import || null,
      samples, summary: {
        durationMs: duration, wallMs: Date.now() - startedPerf, roundsCompleted: samples.length,
        totalExpectedItems: samples.length * expected,
        heapGrowthBytes: { page: growth('page'), sw: growth('sw'), offscreen: growth('offscreen') },
        finalHeapBytes: { page: heap(last, 'page'), sw: heap(last, 'sw'), offscreen: heap(last, 'offscreen') },
        perRound,
        lastMedia: last ? last.media : null,
        lastOffscreenDebug: last ? last.offscreenDebug : null,
        lastSwDebug: last ? last.swDebug : null,
        lastContent: last ? last.content : null,
        pageErrors: samples.reduce((n, x) => n + (x.pageErrors || 0), 0),
        error: error ? String(error.message || error).slice(0, 1500) : null
      }
    };
  };
  const writeReport = (error) => {
    const r = report(error);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(r, null, 2));
    return r;
  };
  try {
    api = await launch({ extensionDir: ROOT });
    await api.closeInstallTabs();

    /* 预热真实 OCR 模型（与既有真机回归同一通道；只用临时 profile） */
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
    derived.meta.modelSlots = modelRes.map((x) => ({ slot: x.slot, bytes: x.bytes }));

    const op = await api.extensionPage('options/options.html');
    const imp = await op.evaluate(async (t) => {
      const current = await KH.Store.load();
      const stats = await KH.Store.importJSON(t, { include: { keywords: true, siteRules: true, siteDisabled: false, styles: true }, mode: 'overwrite' }, current);
      const after = await KH.Store.load();
      const occ = (after.keywords || []).filter((k) => k && k.imgOcr === true);
      return {
        added: stats.added || 0, updated: stats.updated || 0, skipped: stats.skipped || 0,
        stored: { keywords: (after.keywords || []).length, groups: (after.groups || []).length, siteRules: (after.siteRules || []).length },
        effective: { enabled: (after.keywords || []).filter((k) => k.enabled !== false).length, important: (after.keywords || []).filter((k) => k.important).length, fetch: (after.keywords || []).filter((k) => String(k.fetchLabels || '').trim()).length, imgOcr: occ.length },
        demoOcrStored: occ.map((k) => ({ id: k.id, enabled: k.enabled !== false, fetchEnabled: k.fetchEnabled !== false, fetchLabelCount: String(k.fetchLabels || '').split('|').filter((s) => s.trim()).length, imgKeywordChars: String(k.imgOcrKeyword || '').length, imgNeedChars: String(k.imgOcrNeed || '').length })),
        globalEnabled: after.globalEnabled !== false,
        suspendInactiveTab: !!after.suspendInactiveTab
      };
    }, cfgText);
    await op.close();
    derived.meta.__import = imp;
    console.log('[soak-media] 导入: ' + JSON.stringify({ stored: imp.stored, effective: imp.effective, demoOcrStored: imp.demoOcrStored }));
    if (!imp.demoOcrStored || imp.demoOcrStored.length !== 1 || !imp.effective.imgOcr) throw new Error('派生媒体规则未成功写入临时 profile');

    const portLine = fs.readFileSync(path.join(api.userDataDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim();
    const ver = await (await fetch('http://127.0.0.1:' + portLine + '/json/version')).json();
    hub = await new CdpHub(ver.webSocketDebuggerUrl).open();
    const page = await api.context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e).slice(0, 160)));
    if (wlRule) {
      await page.route(fixtureUrl, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: initialHtmlFor(origin).replace('<div id="soak-root"></div>', '<div id="soak-root">' + buildHtmlForRound(0, assetBase) + '</div>') }));
      /* 白名单域名只由 Playwright 本地 fulfill：媒体与页面同源，避免测试页映射到公网域后请求回环地址被浏览器网络策略挡住。 */
      await page.route(assetBase + '/media/**', (route) => {
        const u = String(route.request().url() || '').split('?')[0];
        if (u.endsWith('.png')) return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'no-store' }, body: imageBuf });
        if (u.endsWith('.pdf')) return route.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'cache-control': 'no-store' }, body: pdfBuf });
        return route.fulfill({ status: 404, body: 'not found' });
      });
    }
    await page.goto(fixtureUrl, { waitUntil: 'load' });
    const pageCdp = await api.context.newCDPSession(page);
    let extCtx = 0;
    pageCdp.on('Runtime.executionContextCreated', (ev) => {
      const c = ev.context || {};
      if (c.origin && String(c.origin).indexOf('chrome-extension://') === 0) extCtx = c.id;
    });
    await pageCdp.send('Runtime.enable');
    await waitFor(() => extCtx > 0, 15000, '内容脚本隔离世界');
    const evalKH = async (expression) => {
      const r = await pageCdp.send('Runtime.evaluate', { expression, contextId: extCtx, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error('内容世界抛错: ' + String((r.exceptionDetails.text || '')).slice(0, 120));
      return r.result ? r.result.value : undefined;
    };
    const pageMetrics = async () => {
      try {
        const r = await pageCdp.send('Performance.getMetrics');
        const m = {};
        for (const x of r.metrics || []) m[x.name] = x.value;
        return convertMetrics(m);
      } catch (e) { return null; }
    };
    try {
      await waitFor(async () => !!(await evalKH('!!(window.KH && KH.state && KH.state.booted)')), 20000, 'KH.boot');
    } catch (e) {
      const state = await evalKH('({booted:!!(KH.state&&KH.state.booted), enabled:!!(KH.state&&KH.state.enabled), siteEnabled:!!(KH.state&&KH.state.siteEnabled), rules:KH.state&&KH.state.rules?KH.state.rules.length:-1})').catch(() => null);
      throw new Error('内容脚本未就绪: ' + JSON.stringify({ state, extCtx, pageErrors: errors.length }));
    }
    await pageCdp.send('Performance.enable').catch(() => {});
    try {
      await waitFor(async () => {
        const s = await evalKH('KH.performanceSnapshot()');
        return !!(s && s.rebuildCount >= 1 && s.hits > 0);
      }, 30000, '首次扫描命中');
    } catch (e) {
      const diag = await evalKH('(function(){var s=KH.performanceSnapshot();return {rules:s.rules,hits:s.hits,rebuild:s.rebuildCount,state:{enabled:!!KH.state.enabled,siteEnabled:!!KH.state.siteEnabled},dom:{tables:document.querySelectorAll("table").length,imgs:document.images.length,anchors:document.querySelectorAll("a").length}}})()');
      throw new Error('首次扫描未命中: ' + JSON.stringify(diag));
    }
    await page.evaluate(() => {
      const host = document.getElementById('kh-important-note-host');
      const sr = host && host.shadowRoot;
      if (!sr) return;
      if (!sr.querySelector('.khin-panel')) { const fab = sr.querySelector('.khin-fab'); if (fab) fab.click(); }
    });

    const waitDrain = async (expectedCount, timeoutMs, round) => {
      const end = Date.now() + timeoutMs;
      let last = null;
      while (Date.now() < end) {
        last = await evalKH(DRAIN_EXPR);
        if (last && last.items >= expectedCount && last.done >= expectedCount && last.pending === 0 && last.inflight === 0 && last.pendingState === 0) return last;
        await sleep(250);
      }
      let diag = null;
      try {
        diag = await evalKH(`(function(){
          var s = KH.performanceSnapshot();
          var rules = (KH.state.rules || []).map(function(r){
            var m = r.meta || {};
            return { ruleId: r.ruleId, imgOcr: !!m.imgOcr, important: !!m.important, fetchEnabled: !!m.fetchEnabled,
              fetchLabelsLen: String(m.fetchLabels || '').length, imgKeywordLen: String(m.imgOcrKeyword || '').length,
              imgNeedLen: String(m.imgOcrNeed || '').length, hasImgOcrMaxKey: Object.prototype.hasOwnProperty.call(m, 'imgOcrMax') };
          });
          var cells = [];
          if (KH.Fetch && KH.Fetch.cellsForHit) {
            var imgRule = (KH.state.rules || []).find(function(r){ return r.meta && r.meta.imgOcr; });
            var tables = document.querySelectorAll('table.soak-media-table');
            for (var i = 0; i < tables.length && i < 1; i++) {
              var td = tables[i].querySelector('td');
              var got = imgRule ? KH.Fetch.cellsForHit(td, imgRule.meta || {}) : [];
              cells.push({ fields: got.length, imgs: got.reduce(function(n,f){ return n + (f.imgs ? f.imgs.length : 0); }, 0),
                cellCounts: got.map(function(f){ return f.cells ? f.cells.length : 0; }), noImg: got.filter(function(f){ return f.noImg; }).length });
            }
          }
          var dbg = KH.ImgOcr && KH.ImgOcr._debug ? KH.ImgOcr._debug() : null;
          var byKind = {};
          ((dbg && dbg.states) || []).forEach(function(x){ var kind = String(x).indexOf('|pdf|') >= 0 ? 'pdf' : 'img'; byKind[kind] = (byKind[kind] || 0) + 1; });
          var itemInfo = (KH.ImgOcr && KH.ImgOcr.items ? KH.ImgOcr.items() : []).map(function(it){
            return { kind: it.kind || 'img', state: it.state, why: it.why || '', errorCode: it.errorCode || '',
              error: String(it.error || '').slice(0, 300), engine: it.engine || '', engineReason: it.engineReason || '',
              ocrMs: it.ocrMs || 0, pages: it.pages || 0, emptyReason: it.emptyReason || '' };
          });
          return { hits: s.hits, groups: s.groups, rules: rules, byKind: byKind, itemInfo: itemInfo, domImgs: document.images.length,
            loadedImgs: Array.prototype.filter.call(document.images, function(i){ return i.complete && i.naturalWidth > 0; }).length,
            anchors: document.querySelectorAll('a').length, cells: cells };
        })()`);
      } catch (e) { /* diagnostics only */ }
      throw new Error('第 ' + round + ' 轮 OCR/PDF 排空超时: ' + JSON.stringify({ last, diag, pageErrors: errors.length }));
    };
    if (DEBUG) {
      await sleep(1000);
      const dbg = await evalKH(`(function(){
        var s = KH.performanceSnapshot();
        return { hits: s.hits, groups: s.groups, rules: (KH.state.rules || []).map(function(r){ var m = r.meta || {}; return { ruleId: r.ruleId, imgOcr: !!m.imgOcr, important: !!m.important, fetchLabelsLen: String(m.fetchLabels || '').length, imgKeywordLen: String(m.imgOcrKeyword || '').length, imgNeedLen: String(m.imgOcrNeed || '').length }; }),
          domImgs: document.images.length, loadedImgs: Array.prototype.filter.call(document.images, function(i){ return i.complete && i.naturalWidth > 0; }).length, anchors: document.querySelectorAll('a').length };
      })()`);
      console.log('[soak-media] debug: ' + JSON.stringify(dbg));
    }
    const tFirst = Date.now();
    await waitDrain(expected, TIMEOUT, 0);
    if (SETTLE > 0) await sleep(SETTLE);
    const firstWaitMs = Date.now() - tFirst;

    const pageInfo = () => hub.targetInfos().then((infos) => {
      const p = infos.find((i) => i.type === 'page' && i.url.startsWith(fixtureUrl));
      const sw = infos.find((i) => i.type === 'service_worker' && /background\/service-worker\.js/.test(i.url));
      const off = infos.find((i) => i.type !== 'page' && i.type !== 'service_worker' && i.url.startsWith('chrome-extension://' + api.extId + '/') && /offscreen/i.test(i.url));
      return { page: p || null, sw: sw || null, off: off || null };
    });
    const sample = async (round, waitMs) => {
      const content = await evalKH(STATS_EXPR);
      const media = await evalKH(MEDIA_STATS_EXPR);
      const tg = await pageInfo();
      let pmBefore = await pageMetrics();
      const st = tg.sw && await hub.attach('service_worker', (i) => i.targetId === tg.sw.targetId).catch(() => null);
      const ot = tg.off && await hub.attach(tg.off.type, (i) => i.targetId === tg.off.targetId).catch(() => null);
      const smBefore = st ? await hub.metrics(st.sessionId) : null;
      const omBefore = ot ? await hub.metrics(ot.sessionId) : null;
      const gc = { page: false, sw: false, offscreen: false };
      try { await pageCdp.send('HeapProfiler.collectGarbage'); gc.page = true; } catch (e) { /* ignore */ }
      if (st) gc.sw = await hub.collectGarbage(st.sessionId);
      if (ot) gc.offscreen = await hub.collectGarbage(ot.sessionId);
      const mark = (before, after) => after ? Object.assign({}, after, { heapUsedBeforeGc: before ? before.heapUsed : null, taskMsBeforeGc: before ? before.taskMs : null, scriptMsBeforeGc: before ? before.scriptMs : null }) : null;
      const pm = mark(pmBefore, await pageMetrics());
      const sm = mark(smBefore, st ? await hub.metrics(st.sessionId) : null);
      const om = mark(omBefore, ot ? await hub.metrics(ot.sessionId) : null);
      const od = ot ? await hub.eval(ot.sessionId, '(function(){try{return self.__khOcrDebug?self.__khOcrDebug():null}catch(e){return null}})()') : null;
      const swd = st ? await hub.eval(st.sessionId, '(function(){try{return self.OcrHost&&self.OcrHost._debug?self.OcrHost._debug():null}catch(e){return null}})()') : null;
      const domCounters = await pageCdp.send('Memory.getDOMCounters').catch(() => null);
      const dom = await page.evaluate(() => ({ elements: document.getElementsByTagName('*').length, marks: document.querySelectorAll('mark').length, imgs: document.images.length, anchors: document.querySelectorAll('a').length })).catch(() => null);
      samples.push({
        round, at: new Date().toISOString(), elapsedMs: Date.now() - startedPerf, waitMs: waitMs == null ? null : waitMs,
        pageErrors: errors.length, content, media, gc, domCounters, dom,
        cdp: { page: pm, sw: sm, offscreen: om },
        offscreenDebug: sanitizeOffscreenDebug(od), swDebug: sanitizeSwDebug(swd)
      });
      writeReport(null);
    };
    await sample(0, firstWaitMs);
    console.log('[soak-media] round 0/' + ROUNDS + ' items=' + samples[0].content.img.items + ' states=' + JSON.stringify(samples[0].content.img.byState) + ' wait=' + (firstWaitMs / 1000).toFixed(2) + 's');
    for (let r = 1; r <= ROUNDS; r++) {
      if (BETWEEN_MS > 0) await sleep(BETWEEN_MS);
      const before = await evalKH('({ rebuildCount: KH.performanceSnapshot().rebuildCount })');
      const tRound = Date.now();
      await page.evaluate(({ html, round }) => {
        document.getElementById('soak-root').innerHTML = html;
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, (round * 137) % max);
      }, { html: buildHtmlForRound(r, assetBase), round: r });
      await waitFor(async () => (await evalKH('KH.performanceSnapshot()')).rebuildCount >= before.rebuildCount + 1, 30000, '第 ' + r + ' 轮重建');
      const drained = await waitDrain(expected, TIMEOUT, r);
      if (SETTLE > 0) await sleep(SETTLE);
      const waitMs = Date.now() - tRound;
      await sample(r, waitMs);
      const cur = samples[samples.length - 1];
      const img = cur.content.img;
      console.log('[soak-media] round ' + r + '/' + ROUNDS + ' items=' + drained.items + ' states=' + JSON.stringify(img.byState) +
        ' wait=' + (waitMs / 1000).toFixed(2) + 's' +
        ' cache=' + fmt(img.cacheBytes) + ' pageHeap=' + fmt(cur.cdp.page && cur.cdp.page.heapUsed) +
        ' offHeap=' + fmt(cur.cdp.offscreen && cur.cdp.offscreen.heapUsed) +
        ' offCache=' + (cur.offscreenDebug && cur.offscreenDebug.resultCacheSize != null ? cur.offscreenDebug.resultCacheSize : '—'));
    }
    const out = writeReport(null);
    const s = out.summary;
    console.log('[soak-media] 结果已写入 ' + OUT);
    console.log('[soak-media] 完成: rounds=' + ROUNDS + ' expectedTotal=' + s.totalExpectedItems +
      ' duration=' + (s.durationMs == null ? '—' : (s.durationMs / 1000).toFixed(1) + 's') +
      ' pageHeap=' + fmt(s.finalHeapBytes.page) + '(Δ' + fmt(s.heapGrowthBytes.page) + ')' +
      ' swHeap=' + fmt(s.finalHeapBytes.sw) + '(Δ' + fmt(s.heapGrowthBytes.sw) + ')' +
      ' offHeap=' + fmt(s.finalHeapBytes.offscreen) + '(Δ' + fmt(s.heapGrowthBytes.offscreen) + ')' +
      ' pageErrors=' + s.pageErrors);
  } catch (e) {
    writeReport(e);
    throw e;
  } finally {
    if (hub) hub.close();
    if (api) await api.close();
    try { srv.close(); } catch (e) { /* ignore */ }
  }
}

main().catch((e) => {
  console.error('[soak-media] 失败: ' + String((e && e.message) || e).slice(0, 1500));
  process.exit(1);
});
