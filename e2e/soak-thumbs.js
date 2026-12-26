'use strict';
/*
 * P0 缩略图峰值只读台架（不修改产品缓存、调度策略或源配置）。
 *
 * 用法：
 *   node e2e/soak-thumbs.js --config=<导出 JSON> --rounds=6 --images=32 \
 *     --holdMs=150 --out=../../.tmp/soak-thumbs-baseline.json
 *
 * 场景：
 *   - 读取真实配置但只在一次性 Edge profile 中导入一条派生测试规则：
 *     一个抓取字段 P0缩略#图，值格一次放 N 张本机环回大图（944×1338、约 1.45MB）。
 *   - 打开重要笔记面板，让 N 张图同时进入可见区，逐轮替换整张抓取表。
 *   - 本机 HTTP 服务在返回响应前按住 holdMs，测量同时未完成的缩略图请求峰值。
 *   - 每轮结束对 page 与 Service Worker 做 GC 后采样 JS 堆、DOM 节点、监听器、面板图片状态。
 *   - 报告只保存计数、时间、字节与哈希，不保存真实词值/域名/OCR 文本，不修改用户浏览器。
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
  console.error('用法: node e2e/soak-thumbs.js --config=<config.json> [--rounds=6] [--images=32] [--holdMs=150] [--out=...]');
  process.exit(2);
}
const ROUNDS = Math.max(0, Math.floor(num('rounds', 6)));
const IMAGES = Math.max(1, Math.floor(num('images', 32)));
if (IMAGES > 200) throw new Error('--images 上限 200');
const HOLD_MS = Math.max(0, Math.floor(num('holdMs', 150)));
const SETTLE = Math.max(0, Math.floor(num('settle', 150)));
const TIMEOUT = Math.max(5000, Math.floor(num('timeout', 90000)));
const IMG_PX = Math.min(1000, Math.max(10, Math.floor(num('imgPx', 24))));
const PANEL_W = Math.min(1200, Math.max(200, Math.floor(num('panelWidth', 1200))));
/* 只测插件自己的缩略图流量时：夹具页禁止 <img> 加载 http(s) 原图（只放行 data:）。
 * 这样夹具原表的 <img> 不会在页面上直连，服务器看到的 http 请求只能来自 SW 缩略图通道；
 * 面板如果仍把原图先写进 DOM，会被 CSP 拦下并反映在加载失败/回退计数里。 */
const CSP_DATA_ONLY = !!arg('cspDataOnly', false);
const CACHEABLE = argv.includes('--cacheable');
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'soak-thumbs-latest.json'));
const assetPath = path.resolve(arg('asset', path.join(__dirname, 'fixtures', 'ocr-cert-app-real.png')));
if (!fs.existsSync(assetPath)) throw new Error('图片夹具不存在: ' + path.basename(assetPath));
const imageBuf = fs.readFileSync(assetPath);
function pngSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  return { w: 0, h: 0 };
}
const assetSize = pngSize(imageBuf);
const cfgBuf = fs.readFileSync(path.resolve(cfgPath));
const rawCfg = JSON.parse(cfgBuf.toString('utf8'));
const sourceHash = crypto.createHash('sha256').update(cfgBuf).digest('hex');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildConfig(raw) {
  const out = JSON.parse(JSON.stringify(raw));
  out.globalEnabled = true;
  out.siteRules = [];
  out.siteDisabledMap = {};
  out.siteDisabled = false;
  out.notePanelWidth = PANEL_W;
  out.importantNote = Object.assign({}, out.importantNote || {}, { imgSize: IMG_PX });
  const rule = {
    id: 'p0-thumbs', text: 'P0缩略压力', title: '', note: '', groupId: null, enabled: true,
    caseSensitive: false, wholeWord: false, useRegex: false, source: 'all',
    bgColor: '', textColor: '', important: true, importantNote: '', impNoteUseHlColor: false,
    imgSize: String(IMG_PX), cellVerifyEnabled: false, cellVerify: '', comboAxis: '',
    cellVerifyMatchMode: 'exact', cellVerifyCaseSensitive: false, cellVerifyUseRegex: false,
    fetchEnabled: true, fetchLabels: 'P0缩略#图', fetchScope: 'self',
    imgOcr: false, imgOcrKeyword: '', imgOcrNeed: ''
  };
  out.keywords = [rule];
  return {
    out,
    meta: {
      sourceKeywords: Array.isArray(raw.keywords) ? raw.keywords.length : 0,
      sourceBytes: cfgBuf.length,
      derivedOnly: true,
      derivedKeywordCount: 1,
      derivedRuleShape: '一条重要笔记规则，抓取字段 P0缩略#图，值格含 ' + IMAGES + ' 张回环图片'
    }
  };
}

function buildTable(round, origin) {
  let imgs = '';
  for (let i = 0; i < IMAGES; i++) {
    imgs += '<img class="soak-thumb-img" alt="p0thumb-' + i + '" src="' + origin + '/thumb/r' + round + '_' + i + '.png" width="' + IMG_PX + '" height="' + IMG_PX + '">';
  }
  return '<table class="soak-thumb-table"><tbody>' +
    '<tr><td class="soak-thumb-label">标题</td><td><b>P0缩略压力</b></td></tr>' +
    '<tr><td class="soak-thumb-label">P0缩略</td><td class="thumb-cell">' + imgs + '</td></tr>' +
    '</tbody></table>';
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
    try {
      const r = await this.send('Performance.getMetrics', {}, sessionId);
      const m = {};
      for (const x of r.metrics || []) m[x.name] = x.value;
      return convertMetrics(m);
    } catch (e) {
      try {
        const h = await this.send('Runtime.getHeapUsage', {}, sessionId);
        return { ts: Date.now() / 1000, taskMs: null, scriptMs: null, heapUsed: h.usedSize != null ? h.usedSize : null, heapTotal: h.totalSize != null ? h.totalSize : null, docs: null, nodes: null, listeners: null, layouts: null };
      } catch (e2) { return null; }
    }
  }
  async collectGarbage(sessionId) {
    if (!sessionId) return false;
    try { await this.send('HeapProfiler.collectGarbage', {}, sessionId); return true; } catch (e) { return false; }
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}

function convertMetrics(m) {
  if (!m) return null;
  return {
    ts: m.Timestamp != null ? m.Timestamp : null,
    pageTs: Date.now() / 1000,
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
    await sleep(100);
  }
  throw new Error((label || '等待') + '超时 ' + timeoutMs + 'ms' + (last ? '（' + String(last.message || last).slice(0, 160) + '）' : ''));
}

async function main() {
  const startedAt = new Date().toISOString();
  const derived = buildConfig(rawCfg);
  const cfgText = JSON.stringify(derived.out);
  const cfgHash = crypto.createHash('sha256').update(cfgText).digest('hex');
  let origin = '';
  const freshSource = () => ({ started: 0, completed: 0, aborted: 0, active: 0, maxActive: 0, bytesServed: 0 });
  const freshSources = () => ({ sw: freshSource(), page: freshSource() });
  const roundStat = { started: 0, completed: 0, aborted: 0, active: 0, maxActive: 0, bytesServed: 0, sources: freshSources() };
  const allTime = { started: 0, completed: 0, aborted: 0, maxActive: 0, bytesServed: 0, sources: freshSources() };
  const resetRoundStats = () => { roundStat.started = 0; roundStat.completed = 0; roundStat.aborted = 0; roundStat.active = 0; roundStat.maxActive = 0; roundStat.bytesServed = 0; roundStat.sources = freshSources(); };
  const html = () => '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
    (CSP_DATA_ONLY ? '<meta http-equiv="Content-Security-Policy" content="img-src data:">' : '') +
    '<title>soak thumbs</title><style>' +
    'body{font-family:"Microsoft YaHei",sans-serif;margin:8px;color:#222;font-size:11px;width:1240px}' +
    'table.soak-thumb-table{border-collapse:collapse;margin:2px 0}td,th{border:1px solid #cbd5e1;padding:1px 6px;line-height:1}' +
    '.soak-thumb-img{display:inline-block;vertical-align:top;margin:0 1px}' +
    '.soak-noise{color:#64748b;margin:2px 0}' +
    '</style></head><body><div id="soak-root"></div></body></html>';
  const srv = http.createServer((req, res) => {
    const u = String(req.url || '').split('?')[0];
    if (u === '/soak-thumbs.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html().replace('<div id="soak-root"></div>', '<div id="soak-root">' + buildTable(0, origin) + '</div>'));
      return;
    }
    if (u.startsWith('/thumb/') && u.endsWith('.png')) {
      // 页面 <img> 直接加载会带 Sec-Fetch-Dest: image；Service Worker 的 fetch 是 empty/cors 请求。
      const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
      const sourceKind = dest === 'image' ? 'page' : 'sw';
      const bucket = roundStat.sources[sourceKind];
      const allBucket = allTime.sources[sourceKind];
      bucket.started++; allBucket.started++;
      bucket.active++; allBucket.active++;
      if (bucket.active > bucket.maxActive) bucket.maxActive = bucket.active;
      if (bucket.maxActive > allBucket.maxActive) allBucket.maxActive = bucket.maxActive;
      roundStat.started++;
      allTime.started++;
      roundStat.active++;
      allTime.active = allTime.active; // 仅统计本轮峰值，全局值按轮聚合
      if (roundStat.active > roundStat.maxActive) roundStat.maxActive = roundStat.active;
      if (roundStat.maxActive > allTime.maxActive) allTime.maxActive = roundStat.maxActive;
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        roundStat.active = Math.max(0, roundStat.active - 1);
        bucket.active = Math.max(0, bucket.active - 1);
        allBucket.active = Math.max(0, allBucket.active - 1);
        if (ok) { roundStat.completed++; allTime.completed++; bucket.completed++; allBucket.completed++; } else { roundStat.aborted++; allTime.aborted++; bucket.aborted++; allBucket.aborted++; }
      };
      res.on('finish', () => {
        if (!settled) {
          roundStat.bytesServed += imageBuf.length;
          allTime.bytesServed += imageBuf.length;
          bucket.bytesServed += imageBuf.length;
          allBucket.bytesServed += imageBuf.length;
        }
        done(true);
      });
      res.on('close', () => { if (!res.writableEnded) done(false); });
      const send = () => {
        if (settled) return;
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': imageBuf.length, 'cache-control': CACHEABLE ? 'public, max-age=300' : 'no-store' });
        res.end(imageBuf);
      };
      if (HOLD_MS > 0) setTimeout(send, HOLD_MS); else send();
      return;
    }
    if (u === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + srv.address().port;
  const fixtureUrl = origin + '/soak-thumbs.html';
  let api = null, hub = null;
  let samples = [];
  let pageErrors = [];
  const startedPerf = Date.now();
  const report = (error) => {
    const first = samples[0] || null, last = samples[samples.length - 1] || null;
    const hv = (s, k) => (s && s.cdp && s.cdp[k] && s.cdp[k].heapUsed != null ? s.cdp[k].heapUsed : null);
    const growth = (k) => { const a = hv(first, k), b = hv(last, k); return a != null && b != null ? b - a : null; };
    const perRound = samples.map((x) => ({
      round: x.round, elapsedMs: x.elapsedMs, waitMs: x.waitMs, rebuildMs: x.rebuildMs,
      server: x.server, panel: x.panel, gc: x.gc,
      pageHeapAfterGc: hv(x, 'page'), swHeapAfterGc: hv(x, 'sw'),
      pageHeapBeforeGc: x.cdp && x.cdp.page ? x.cdp.page.heapUsedBeforeGc : null,
      swHeapBeforeGc: x.cdp && x.cdp.sw ? x.cdp.sw.heapUsedBeforeGc : null
    }));
    return {
      kind: 'kh-soak-thumbs-baseline', schemaVersion: 1, startedAt,
      extensionVersion: manifest.version,
      config: { sourceSha256: sourceHash, ...derived.meta, derivedSha256: cfgHash, derivedBytes: Buffer.byteLength(cfgText) },
      workload: {
        kind: 'panel-thumbnails', rounds: ROUNDS, imagesPerRound: IMAGES, expectedPerRound: IMAGES,
        asset: { name: path.basename(assetPath), bytes: imageBuf.length, width: assetSize.w, height: assetSize.h, decodedRgbaBytesPerImage: assetSize.w && assetSize.h ? assetSize.w * assetSize.h * 4 : null },
        responseHoldMs: HOLD_MS, settleMs: SETTLE, imgPx: IMG_PX, panelWidth: PANEL_W,
        uniqueUrlPerRound: true, localLoopbackOnly: true, cacheableResponses: CACHEABLE,
        fixtureCsp: CSP_DATA_ONLY ? 'img-src data:' : null,
        httpCacheControl: CACHEABLE ? 'public, max-age=300' : 'no-store'
      },
      samples, summary: {
        durationMs: last && first ? last.elapsedMs - first.elapsedMs : null,
        wallMs: Date.now() - startedPerf,
        roundsCompleted: samples.length,
        totalExpectedThumbs: samples.length * IMAGES,
        totalLoadedThumbs: samples.reduce((n, x) => n + (x.panel && x.panel.loaded || 0), 0),
        totalFallbackThumbs: samples.reduce((n, x) => n + (x.panel && x.panel.fallback || 0), 0),
        totalCompletedRequests: allTime.completed,
        totalAbortedRequests: allTime.aborted,
        peakConcurrentFetch: samples.reduce((m, x) => Math.max(m, x.server && x.server.maxActive || 0), 0),
        requestsBySource: {
          sw: { started: allTime.sources.sw.started, completed: allTime.sources.sw.completed, aborted: allTime.sources.sw.aborted, bytesServed: allTime.sources.sw.bytesServed, peakConcurrent: samples.reduce((m, x) => Math.max(m, x.server && x.server.sources && x.server.sources.sw ? x.server.sources.sw.maxActive || 0 : 0), 0) },
          page: { started: allTime.sources.page.started, completed: allTime.sources.page.completed, aborted: allTime.sources.page.aborted, bytesServed: allTime.sources.page.bytesServed, peakConcurrent: samples.reduce((m, x) => Math.max(m, x.server && x.server.sources && x.server.sources.page ? x.server.sources.page.maxActive || 0 : 0), 0) }
        },
        totalBytesServed: allTime.bytesServed,
        heapGrowthBytes: { page: growth('page'), sw: growth('sw') },
        finalHeapBytes: { page: hv(last, 'page'), sw: hv(last, 'sw') },
        perRound, pageErrors: pageErrors.slice(), error: error ? String(error.message || error).slice(0, 1500) : null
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
    const op = await api.extensionPage('options/options.html');
    const imp = await op.evaluate(async (t) => {
      const current = await KH.Store.load();
      const stats = await KH.Store.importJSON(t, { include: { keywords: true, siteRules: true, siteDisabled: false, styles: true }, mode: 'overwrite' }, current);
      const after = await KH.Store.load();
      const hit = (after.keywords || []).find((k) => k && k.id === 'p0-thumbs');
      return {
        added: stats.added || 0, updated: stats.updated || 0, skipped: stats.skipped || 0,
        stored: { keywords: (after.keywords || []).length, siteRules: (after.siteRules || []).length },
        ruleOk: !!hit, enabled: !!(hit && hit.enabled !== false), important: !!(hit && hit.important), fetchEnabled: !!(hit && hit.fetchEnabled),
        hasImgSuffix: !!(hit && /#图\s*$/.test(String(hit.fetchLabels || ''))),
        globalEnabled: after.globalEnabled !== false
      };
    }, cfgText);
    await op.close();
    console.log('[soak-thumbs] 导入: ' + JSON.stringify(imp));
    if (!imp.ruleOk || !imp.enabled || !imp.important || !imp.fetchEnabled || !imp.hasImgSuffix) throw new Error('派生缩略图规则未成功写入临时 profile');
    const portLine = fs.readFileSync(path.join(api.userDataDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim();
    const ver = await (await fetch('http://127.0.0.1:' + portLine + '/json/version')).json();
    hub = await new CdpHub(ver.webSocketDebuggerUrl).open();
    const page = await api.context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e).slice(0, 160)));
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
      if (r.exceptionDetails) throw new Error('内容世界抛错: ' + String((r.exceptionDetails.text || '')).slice(0, 160));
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
    await pageCdp.send('Performance.enable').catch(() => {});
    await waitFor(async () => !!(await evalKH('!!(window.KH && KH.state && KH.state.booted)')), 20000, 'KH.boot');
    await waitFor(async () => {
      const s = await evalKH('KH.performanceSnapshot()');
      return !!(s && s.rebuildCount >= 1 && s.hits > 0);
    }, 30000, '首次扫描命中');
    await page.evaluate(() => {
      const host = document.getElementById('kh-important-note-host');
      const sr = host && host.shadowRoot;
      if (!sr) return;
      if (!sr.querySelector('.khin-panel')) { const fab = sr.querySelector('.khin-fab'); if (fab) fab.click(); }
    });

    const readPanel = () => page.evaluate(() => {
      const host = document.getElementById('kh-important-note-host');
      const sr = host && host.shadowRoot;
      if (!sr) return { host: false, panel: false, total: 0, loaded: 0, pending: 0, loading: 0, fallback: 0, other: 0, items: 0 };
      const panel = !!sr.querySelector('.khin-panel');
      const imgs = Array.from(sr.querySelectorAll('.khin-item img[data-kh-thumb]'));
      let pending = 0, loading = 0, loaded = 0, fallback = 0, other = 0;
      let dataSrc = 0, httpSrc = 0, placeholderSrc = 0;
      for (const im of imgs) {
        const s = im.getAttribute('data-kh-thumb') || '';
        if (s === 'pending') pending++;
        else if (s === 'loading') loading++;
        else if (s === 'fallback') fallback++;
        else if (s === '1') {
          const src = im.getAttribute('src') || '';
          if (src.indexOf('data:image/') === 0) loaded++; else other++;
        } else other++;
        const src = im.getAttribute('src') || '';
        if (src.indexOf('data:image/') === 0) dataSrc++;
        else if (/^https?:\/\//.test(src)) httpSrc++;
        else placeholderSrc++;
      }
      const panelEl = sr.querySelector('.khin-panel');
      return {
        host: true, panel, items: sr.querySelectorAll('.khin-item').length, total: imgs.length,
        loaded, pending, loading, fallback, other,
        srcKinds: { dataUrl: dataSrc, httpUrl: httpSrc, other: placeholderSrc },
        panelRect: panelEl ? (() => { const r = panelEl.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() : null
      };
    });
    const waitPanelReady = (timeoutMs, label) => waitFor(async () => {
      const p = await readPanel();
      if (!p.panel || p.total < IMAGES) return null;
      if (p.pending > 0 || p.loading > 0) return null;
      return p;
    }, timeoutMs, label);

    const sample = async (round, timing) => {
      let panel = await readPanel();
      const tg = await hub.targetInfos();
      const swInfo = tg.find((i) => i.type === 'service_worker' && /background\/service-worker\.js/.test(i.url));
      const st = swInfo ? await hub.attach('service_worker', (i) => i.targetId === swInfo.targetId).catch(() => null) : null;
      const pBefore = await pageMetrics();
      const sBefore = st ? await hub.metrics(st.sessionId) : null;
      const gc = { page: false, sw: false };
      try { await pageCdp.send('HeapProfiler.collectGarbage'); gc.page = true; } catch (e) { /* ignore */ }
      if (st) gc.sw = await hub.collectGarbage(st.sessionId);
      const pAfter = await pageMetrics();
      const sAfter = st ? await hub.metrics(st.sessionId) : null;
      const mark = (before, after) => after ? Object.assign({}, after, { heapUsedBeforeGc: before ? before.heapUsed : null, taskMsBeforeGc: before ? before.taskMs : null, scriptMsBeforeGc: before ? before.scriptMs : null }) : null;
      const domCounters = await pageCdp.send('Memory.getDOMCounters').catch(() => null);
      samples.push({
        round, at: new Date().toISOString(), elapsedMs: Date.now() - startedPerf,
        waitMs: timing.waitMs, rebuildMs: timing.rebuildMs,
        server: Object.assign({}, roundStat), panel, gc, domCounters,
        cdp: { page: mark(pBefore, pAfter), sw: mark(sBefore, sAfter) }
      });
      writeReport(null);
    };

    let t0 = Date.now();
    const firstPanel = await waitPanelReady(TIMEOUT, '第 0 轮面板缩略图');
    if (SETTLE > 0) await sleep(SETTLE);
    const firstWait = Date.now() - t0;
    if (firstPanel.loaded !== IMAGES || firstPanel.total !== IMAGES || firstPanel.fallback > 0) {
      throw new Error('第 0 轮缩略图状态异常: ' + JSON.stringify({ total: firstPanel.total, loaded: firstPanel.loaded, fallback: firstPanel.fallback, pending: firstPanel.pending, loading: firstPanel.loading, other: firstPanel.other }));
    }
    await sample(0, { waitMs: firstWait, rebuildMs: null });
    const s0 = samples[0];
    console.log('[soak-thumbs] round 0/' + ROUNDS + ' loaded=' + firstPanel.loaded + '/' + IMAGES + ' peakFetch=' + s0.server.maxActive + ' wait=' + (firstWait / 1000).toFixed(2) + 's pageHeap=' + fmt(s0.cdp.page && s0.cdp.page.heapUsed) + ' swHeap=' + fmt(s0.cdp.sw && s0.cdp.sw.heapUsed));
    for (let r = 1; r <= ROUNDS; r++) {
      resetRoundStats();
      const before = await evalKH('({ rebuildCount: KH.performanceSnapshot().rebuildCount })');
      t0 = Date.now();
      await page.evaluate(({ body, round }) => {
        document.getElementById('soak-root').innerHTML = body;
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, (round * 137) % max);
      }, { body: buildTable(r, origin), round: r });
      let rebuildMs = null;
      try {
        await waitFor(async () => (await evalKH('KH.performanceSnapshot()')).rebuildCount >= before.rebuildCount + 1, 30000, '第 ' + r + ' 轮重建');
        rebuildMs = Date.now() - t0;
      } catch (e) {
        const diag = await readPanel().catch(() => null);
        throw new Error('第 ' + r + ' 轮重建失败: ' + JSON.stringify({ diag, before, snap: await evalKH('KH.performanceSnapshot()').catch(() => null) }));
      }
      const p = await waitPanelReady(TIMEOUT, '第 ' + r + ' 轮缩略图');
      if (p.loaded !== IMAGES || p.total !== IMAGES || p.fallback > 0) {
        throw new Error('第 ' + r + ' 轮缩略图状态异常: ' + JSON.stringify({ total: p.total, loaded: p.loaded, fallback: p.fallback, pending: p.pending, loading: p.loading, other: p.other }));
      }
      if (SETTLE > 0) await sleep(SETTLE);
      const waitMs = Date.now() - t0;
      await sample(r, { waitMs, rebuildMs });
      const cur = samples[samples.length - 1];
      console.log('[soak-thumbs] round ' + r + '/' + ROUNDS + ' loaded=' + p.loaded + '/' + IMAGES + ' peakFetch=' + cur.server.maxActive + ' rebuild=' + rebuildMs + 'ms wait=' + (waitMs / 1000).toFixed(2) + 's pageHeap=' + fmt(cur.cdp.page && cur.cdp.page.heapUsed) + ' swHeap=' + fmt(cur.cdp.sw && cur.cdp.sw.heapUsed));
    }
    const out = writeReport(null);
    const s = out.summary;
    console.log('[soak-thumbs] 结果已写入 ' + OUT);
    console.log('[soak-thumbs] 完成: rounds=' + ROUNDS + ' thumbs=' + s.totalLoadedThumbs + '/' + s.totalExpectedThumbs + ' peakFetch=' + s.peakConcurrentFetch + ' fb=' + s.totalFallbackThumbs + ' pageErrors=' + s.pageErrors.length + ' pageHeap=' + fmt(s.finalHeapBytes.page) + ' swHeap=' + fmt(s.finalHeapBytes.sw));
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
  console.error('[soak-thumbs] 失败: ' + String((e && e.message) || e).slice(0, 1500));
  process.exit(1);
});
