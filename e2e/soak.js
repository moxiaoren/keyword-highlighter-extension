'use strict';
/*
 * P0 只读浸泡台架（不改产品缓存策略、不清用户数据、不把真实配置写进仓库）
 *
 * 用法（真实配置只从本机路径读取；夹具 HTML 只在内存里生成，不打印任何词值）：
 *   node e2e/soak.js --config=<path> --rounds=30 --rows=1 --settle=1500 \
 *     --out=../../.tmp/soak-baseline.json
 *
 * 做什么：
 *   1. 启动一次性真 Edge profile，用 options 页的 KH.Store.importJSON(overwrite) 导入整份配置；
 *   2. 按真实配置里启用的非正则普通词/组合词生成一张真实规则压力页（原始词值只进内存）；
 *   3. 每轮替换页面主体并滚动，相当于长会话里的连续重扫；按轮采集
 *      - 页面内 KH.performanceSnapshot() 的只读计数（扫描/重建、面板刷新、OCR 合并、缓存体积估算）
 *      - CDP Performance.getMetrics 的页面 / service worker（及存在时的 offscreen）JS 堆指标。
 *   4. 输出只有数字/类型/哈希的 JSON；不落盘夹具、词值、页面正文。
 *
 * 注意：报告中的 JSHeapUsedSize 是 V8 指标，不是操作系统工作集；缓存估算为 UTF-8 字节近似值。
 * 本脚本只测基线，不切换任何优化开关，也不属于发版流程。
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
  console.error('用法: node e2e/soak.js --config=<keyword-highlighter 导出的 JSON> [--rounds=30] [--rows=1] [--settle=1500] [--out=...]');
  process.exit(2);
}
const ROUNDS = Math.floor(num('rounds', 30));
const ROWS = Math.max(1, Math.floor(num('rows', 1)));
const SETTLE = num('settle', 1500);
const OUT = path.resolve(arg('out', '') || path.join(ROOT, '..', '..', '.tmp', 'soak-latest.json'));
const cfgBuf = fs.readFileSync(path.resolve(cfgPath));
const cfg = JSON.parse(cfgBuf.toString('utf8'));
const cfgHash = crypto.createHash('sha256').update(cfgBuf).digest('hex');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error((label || '等待') + '超时 ' + timeoutMs + 'ms' + (last ? '（' + String(last.message || last).slice(0, 120) + '）' : ''));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* 只取真实配置里“非正则、非空词、启用”的普通词和组合词；不改写用户词条。
 * 组合词按它自己的 cellVerify / comboAxis 生成一个最小可验证表格。 */
function buildWorkload(raw) {
  const active = (raw.keywords || []).filter((k) => k && k.enabled !== false && String(k.text || '').trim() && !k.useRegex);
  const plain = active.filter((k) => !k.cellVerifyEnabled);
  const combos = active.filter((k) => k.cellVerifyEnabled && String(k.cellVerify || '').trim());
  const lr = combos.filter((k) => (k.comboAxis || 'lr') !== 'tb');
  const tb = combos.filter((k) => (k.comboAxis || 'lr') === 'tb');
  const rowParts = [];
  for (const k of plain) rowParts.push('<p class="soak-plain">' + esc(k.text) + '</p>');
  for (const k of lr) rowParts.push('<table class="soak-lr"><tbody><tr><td>' + esc(k.cellVerify) + '</td><td>' + esc(k.text) + '</td></tr></tbody></table>');
  for (const k of tb) rowParts.push('<table class="soak-tb"><thead><tr><th>' + esc(k.cellVerify) + '</th></tr></thead><tbody><tr><td>' + esc(k.text) + '</td></tr></tbody></table>');
  const perCopy = rowParts.join('\n');
  return {
    html(round) {
      let body = '';
      for (let i = 0; i < ROWS; i++) body += perCopy + '\n';
      return '<div class="soak-noise">轮次 ' + Number(round) + ' 噪声序号 ' + 'x'.repeat(40) + '</div><div class="soak-copy">' + body + '</div>';
    },
    stats: {
      plain: plain.length, combos: combos.length, lr: lr.length, tb: tb.length,
      combosWithoutVerify: active.filter((k) => k.cellVerifyEnabled && !String(k.cellVerify || '').trim()).length
    }
  };
}

/* 轻量 raw CDP：用来同时读页面、MV3 service worker、offscreen 三个目标的 V8 性能指标。 */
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
    try { await this.send('Performance.enable', {}, sid); } catch (e) { /* 某些目标不支持，保留为 null */ }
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
    } catch (e) { /* service worker 等目标可能不支持 Performance 域 */ }
    if (!perfOk) {
      try {
        const h = await this.send('Runtime.getHeapUsage', {}, sessionId);
        return {
          ts: Date.now() / 1000, taskMs: null, scriptMs: null,
          heapUsed: h.usedSize != null ? h.usedSize : null,
          heapTotal: h.totalSize != null ? h.totalSize : null,
          docs: null, nodes: null, listeners: null, layouts: null
        };
      } catch (e) { return null; }
    }
    try {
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

function fmt(n, digits) {
  if (n == null) return '—';
  const v = Number(n);
  if (Math.abs(v) >= 1024 * 1024) return (v / 1048576).toFixed(digits == null ? 2 : digits) + 'MiB';
  if (Math.abs(v) >= 1024) return (v / 1024).toFixed(digits == null ? 1 : digits) + 'KiB';
  return String(Math.round(v * 100) / 100);
}

async function main() {
  const job = buildWorkload(cfg);
  const initialHtml = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>soak rules</title><style>body{font-family:"Microsoft YaHei",sans-serif;margin:16px;color:#222;font-size:13px}table{border-collapse:collapse;margin:4px 0}td,th{border:1px solid #cbd5e1;padding:4px 8px}.soak-plain{margin:4px 0}.soak-noise{color:#64748b;margin-bottom:8px}</style></head><body><div id="soak-root">' + job.html(0) + '</div></body></html>';
  const srv = http.createServer((req, res) => {
    const u = String(req.url || '').split('?')[0];
    if (u === '/soak-rules.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(initialHtml);
      return;
    }
    if (u === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + srv.address().port;
  /* 真实配置可能带域名白名单：只在本机临时浏览器里用 Playwright route 把测试页映射到一个
   * 已被真实规则放行的域名；不打印域名、不改用户原始配置、不解析真实网络。 */
  const wlRule = (cfg.siteRules || []).find((r) => r && r.type === 'whitelist' && r.scope !== 'url' && r.matchType === 'exact' && /^[a-z0-9.-]+$/i.test(String(r.pattern || '')));
  const fixtureUrl = wlRule ? 'http://' + wlRule.pattern + ':' + srv.address().port + '/soak-rules.html' : origin + '/soak-rules.html';
  let api = null, hub = null;
  try {
    api = await launch({ extensionDir: ROOT });
    await api.closeInstallTabs();
    const op = await api.extensionPage('options/options.html');
    const cfgText = cfgBuf.toString('utf8');
    const imp = await op.evaluate(async (t) => {
      const current = await KH.Store.load();
      const stats = await KH.Store.importJSON(t, { include: { keywords: true, siteRules: true, siteDisabled: false, styles: true }, mode: 'overwrite' }, current);
      const after = await KH.Store.load();
      return {
        added: stats.added || 0, updated: stats.updated || 0, skipped: stats.skipped || 0,
        stored: { keywords: (after.keywords || []).length, groups: (after.groups || []).length, siteRules: (after.siteRules || []).length },
        effective: {
          enabled: (after.keywords || []).filter((k) => k.enabled !== false).length,
          important: (after.keywords || []).filter((k) => k.important).length,
          fetch: (after.keywords || []).filter((k) => String(k.fetchLabels || '').trim()).length,
          imgOcr: (after.keywords || []).filter((k) => k.imgOcr).length
        },
        globalEnabled: after.globalEnabled !== false,
        shadowDOMEnabled: after.shadowDOMEnabled !== false,
        suspendInactiveTab: !!after.suspendInactiveTab,
        siteAllowed: KH.SiteRules && typeof KH.SiteRules.shouldHighlight === 'function' ? KH.SiteRules.shouldHighlight('127.0.0.1', 'http://127.0.0.1/soak-rules.html', after) : null
      };
    }, cfgText);
    await op.close();
    console.log('[soak] 导入: ' + JSON.stringify(imp));

    const portLine = fs.readFileSync(path.join(api.userDataDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim();
    const ver = await (await fetch('http://127.0.0.1:' + portLine + '/json/version')).json();
    hub = await new CdpHub(ver.webSocketDebuggerUrl).open();

    const page = await api.context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e).slice(0, 160)));
    if (wlRule) await page.route(fixtureUrl, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: initialHtml }));
    await page.goto(fixtureUrl, { waitUntil: 'load' });
    /* 内容脚本在隔离世界：主世界的 page.evaluate 看不到 window.KH，必须经 CDP contextId 读取。 */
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
    const convertMetrics = (m) => ({
      ts: m.Timestamp != null ? m.Timestamp : null,
      taskMs: m.TaskDuration != null ? m.TaskDuration * 1000 : null,
      scriptMs: m.ScriptDuration != null ? m.ScriptDuration * 1000 : null,
      heapUsed: m.JSHeapUsedSize != null ? m.JSHeapUsedSize : null,
      heapTotal: m.JSHeapTotalSize != null ? m.JSHeapTotalSize : null,
      docs: m.Documents != null ? m.Documents : null,
      nodes: m.Nodes != null ? m.Nodes : null,
      listeners: m.JSEventListeners != null ? m.JSEventListeners : null,
      layouts: m.LayoutObjects != null ? m.LayoutObjects : null
    });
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
      const diag = await page.evaluate(() => ({
        href: location.href,
        title: document.title,
        kh: typeof window.KH,
        htmlLen: document.documentElement ? document.documentElement.outerHTML.length : 0
      })).catch(() => null);
      let state = null;
      try { state = await evalKH('({booted: !!(KH.state && KH.state.booted), enabled: !!(KH.state && KH.state.enabled), siteEnabled: !!(KH.state && KH.state.siteEnabled), rules: (KH.state && KH.state.rules) ? KH.state.rules.length : -1})'); } catch (e2) { /* ignore */ }
      throw new Error('内容脚本未就绪: ' + JSON.stringify({ diag, state, extCtx }) + ' pageErrors=' + errors.length);
    }
    await pageCdp.send('Performance.enable').catch(() => {});
    try {
      await waitFor(async () => {
        const s = await evalKH('KH.performanceSnapshot()');
        return !!(s && s.rebuildCount >= 1 && s.hits > 0);
      }, 30000, '首次扫描命中');
    } catch (e) {
      const diag = await evalKH('(function(){var s=KH.performanceSnapshot();return {rules:s.rules,hits:s.hits,rebuild:s.rebuildCount,lastSource:s.lastRebuildSource,state:{booted:!!KH.state.booted,enabled:!!KH.state.enabled,siteEnabled:!!KH.state.siteEnabled},dom:{plain:document.querySelectorAll(".soak-plain").length,tables:document.querySelectorAll("table").length,marks:document.querySelectorAll("mark").length,khState:document.documentElement.getAttribute("data-kh-state")}}})()');
      throw new Error('首次扫描未命中: ' + JSON.stringify(diag));
    }
    let first = await evalKH('KH.performanceSnapshot()');
    if (!first.hits) throw new Error('真实规则夹具未命中（hits=' + first.hits + '）；请检查站点规则或测试页生成');
    /* 打开悬窗（如果处于收起态）并等待初次稳定 */
    await page.evaluate(() => {
      const host = document.getElementById('kh-important-note-host');
      const sr = host && host.shadowRoot;
      if (!sr) return;
      if (!sr.querySelector('.khin-panel')) {
        const fab = sr.querySelector('.khin-fab');
        if (fab) fab.click();
      }
    });
    await page.evaluate((html) => { document.getElementById('soak-root').innerHTML = html; window.scrollTo(0, 0); }, job.html(0));
    await waitFor(async () => (await evalKH('KH.performanceSnapshot()')).rebuildCount >= first.rebuildCount + 1, 30000, '首次替换后的重建');
    await sleep(Math.max(800, SETTLE));

    const pageInfo = () => hub.targetInfos().then((infos) => {
      const p = infos.find((i) => i.type === 'page' && i.url.startsWith(fixtureUrl));
      const sw = infos.find((i) => i.type === 'service_worker' && /background\/service-worker\.js/.test(i.url));
      const off = infos.find((i) => i.type !== 'page' && i.type !== 'service_worker' && i.url.startsWith('chrome-extension://' + api.extId + '/') && /offscreen/i.test(i.url));
      return { page: p || null, sw: sw || null, off: off || null };
    });

    const samples = [];
    const sample = async (round) => {
      const snap = await evalKH('KH.performanceSnapshot()');
      const tg = await pageInfo();
      let pmBefore = await pageMetrics();
      const st = tg.sw && await hub.attach('service_worker', (i) => i.targetId === tg.sw.targetId).catch(() => null);
      const ot = tg.off && await hub.attach(tg.off.type, (i) => i.targetId === tg.off.targetId).catch(() => null);
      const smBefore = st ? await hub.metrics(st.sessionId) : null;
      const omBefore = ot ? await hub.metrics(ot.sessionId) : null;
      /* 静置后再手动回收一次，区分“等待 GC 的浮动”与真正被持有的堆；GC 前的峰值也留在原始字段里。 */
      const gc = { page: false, sw: false, offscreen: false };
      try { await pageCdp.send('HeapProfiler.collectGarbage'); gc.page = true; } catch (e) { /* ignore */ }
      if (st) gc.sw = await hub.collectGarbage(st.sessionId);
      if (ot) gc.offscreen = await hub.collectGarbage(ot.sessionId);
      const mark = (before, after) => after ? Object.assign({}, after, {
        heapUsedBeforeGc: before ? before.heapUsed : null,
        taskMsBeforeGc: before ? before.taskMs : null,
        scriptMsBeforeGc: before ? before.scriptMs : null
      }) : null;
      const pm = mark(pmBefore, await pageMetrics());
      const sm = mark(smBefore, st ? await hub.metrics(st.sessionId) : null);
      const om = mark(omBefore, ot ? await hub.metrics(ot.sessionId) : null);
      const od = ot ? await hub.eval(ot.sessionId, '(function(){try{return self.__khOcrDebug?self.__khOcrDebug():null}catch(e){return null}})()') : null;
      const domCounters = await pageCdp.send('Memory.getDOMCounters').catch(() => null);
      const dom = await page.evaluate(() => ({
        elements: document.getElementsByTagName('*').length,
        marks: document.querySelectorAll('mark').length,
        highlightNodes: document.querySelectorAll('[data-kh-hl],.kh-hl,.kh-highlight').length
      })).catch(() => null);
      samples.push({ round, at: new Date().toISOString(), snapshot: snap, gc, domCounters, dom, cdp: { page: pm, sw: sm, offscreen: om }, offscreenDebug: od });
      return snap;
    };
    await sample(0);
    const total = ROUNDS + 1;
    let lastLine = Date.now();
    for (let r = 1; r <= ROUNDS; r++) {
      const before = await evalKH('({ rebuildCount: KH.performanceSnapshot().rebuildCount })');
      await page.evaluate(({ html, round }) => {
        document.getElementById('soak-root').innerHTML = html;
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, (round * 137) % max);
      }, { html: job.html(r), round: r });
      await waitFor(async () => (await evalKH('KH.performanceSnapshot()')).rebuildCount >= before.rebuildCount + 1, 30000, '第 ' + r + ' 轮重建');
      await sleep(SETTLE);
      const snap = await sample(r);
      if (Date.now() - lastLine > 15000 || r === ROUNDS) {
        const pm = samples[samples.length - 1].cdp.page;
        console.log('[soak] ' + (r + 1) + '/' + total + ' rebuild=' + snap.rebuildCount + ' hits=' + snap.hits + ' groups=' + snap.groups +
          ' pageHeap=' + fmt(pm && pm.heapUsed) + ' panelMs=' + Math.round((snap.panel && snap.panel.renderMs) || 0));
        lastLine = Date.now();
      }
    }
    const last = samples[samples.length - 1];
    const firstS = samples[0];
    const heap = (s, k) => (s.cdp && s.cdp[k] && s.cdp[k].heapUsed != null ? s.cdp[k].heapUsed : null);
    const growth = (k) => { const a = heap(firstS, k), b = heap(last, k); return a != null && b != null ? b - a : null; };
    const duration = last.cdp.page && firstS.cdp.page && last.cdp.page.ts != null && firstS.cdp.page.ts != null ? (last.cdp.page.ts - firstS.cdp.page.ts) * 1000 : null;
    const out = {
      kind: 'kh-soak-baseline', schemaVersion: 1,
      startedAt: new Date().toISOString(),
      extensionVersion: manifest.version,
      config: { sha256: cfgHash, bytes: cfgBuf.length, ...imp.stored, effective: imp.effective, globalEnabled: imp.globalEnabled, shadowDOMEnabled: imp.shadowDOMEnabled, suspendInactiveTab: imp.suspendInactiveTab, siteAllowed: imp.siteAllowed },
      workload: { kind: 'rules-scan-panel', rowsPerCopy: ROWS, ...job.stats, rounds: ROUNDS, settleMs: SETTLE, mutationsPerRound: 1 },
      initial: { hits: firstS.snapshot.hits, groups: firstS.snapshot.groups, rebuildCount: firstS.snapshot.rebuildCount },
      samples,
      summary: {
        durationMs: duration,
        heapGrowthBytes: { page: growth('page'), sw: growth('sw'), offscreen: growth('offscreen') },
        finalHeapBytes: { page: heap(last, 'page'), sw: heap(last, 'sw'), offscreen: heap(last, 'offscreen') },
        finalOffscreenDebug: last.offscreenDebug,
        finalPageImgOcr: last.snapshot.imgOcr,
        finalRender: { renderCalls: last.snapshot.panel && last.snapshot.panel.renderCalls, renderMs: last.snapshot.panel && last.snapshot.panel.renderMs, renderMaxMs: last.snapshot.panel && last.snapshot.panel.renderMaxMs },
        finalDomCounters: last.domCounters || null,
        finalDom: last.dom || null,
        pageErrors: errors.length
      }
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log('[soak] 结果已写入 ' + OUT);
    console.log('[soak] 完成: rounds=' + ROUNDS + ' hits=' + last.snapshot.hits + ' rebuilds=' + last.snapshot.rebuildCount +
      ' duration=' + (duration == null ? '—' : (duration / 1000).toFixed(1) + 's') +
      ' pageHeap=' + fmt(heap(last, 'page')) + '(Δ' + fmt(growth('page')) + ')' +
      ' swHeap=' + fmt(heap(last, 'sw')) + '(Δ' + fmt(growth('sw')) + ')' +
      ' offHeap=' + fmt(heap(last, 'offscreen')) + '(Δ' + fmt(growth('offscreen')) + ')' + ' pageErrors=' + errors.length);
  } finally {
    if (hub) hub.close();
    if (api) await api.close();
    try { srv.close(); } catch (e) { /* ignore */ }
  }
}

main().catch((e) => {
  console.error('[soak] 失败: ' + String((e && e.message) || e).slice(0, 500));
  process.exit(1);
});
