'use strict';
/* 2.0.20 · 「依据」面板真机测量：不靠读 CSS，用真浏览器量出来。
 * 用法：node e2e/_measure-why.js（在 work/keyword-highlighter 下跑）
 * 产出：控制台 JSON + e2e/_measure/why-open.png（点开依据后）/ why-closed.png（点开前）。 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { launch } = require('./harness');
const { CONFIG } = require('./test-config');

const FIXDIR = path.join(__dirname, 'fixtures');
const OUTDIR = path.join(__dirname, '_measure');
const MIME = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.js': 'text/javascript', '.json': 'application/json' };

function serve() {
  return new Promise((res) => {
    const s = http.createServer((req, resp) => {
      const u = decodeURIComponent(String(req.url || '/').split('?')[0]);
      const rel = (u === '/' ? 'why-probe.html' : u.replace(/^\/+/, ''));
      const f = path.join(FIXDIR, rel);
      fs.readFile(f, (e, b) => {
        if (e) { resp.writeHead(404); resp.end('nf'); return; }
        resp.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
        resp.end(b);
      });
    });
    s.listen(0, '127.0.0.1', () => res(s));
  });
}

require(path.join(__dirname, '..', 'src', 'features', 'risk-audit.js'));
const R = globalThis.KH.RiskAudit;
const TITLE = '测试应用甲';
const DEV = '某某科技有限公司';

const PAYLOAD = {
  at: Date.now(),
  verdict: 'suspect',
  why: '包名与开发者对不上，且只在第三方下载站出现',
  detail: '主标题「测试应用甲」在 10 个市场里只搜到同名的另一款；图标与正版不一致；包名 com.test.app 反查不到开发者主体，也没有企业备案。开发者「某某科技有限公司」搜到两家同名公司，其中一家 2025 年新注册，无法确认与这款应用有关。',
  markets: '苹果? 华为? 小米? OPPO? 荣耀? vivo? ✗ 应用宝? 百度? 360? 魅族?',
  devRisk: 'watch',
  pkgRisk: 'suspect',
  srcs: ['https://example.com/app/detail', 'https://example.org/company'],
  text: ''
};

function riskMap(origin) {
  const icons = [origin + '/audit-assets/icon-64.png', 'audit-assets/icon-64.png'];
  const map = {};
  icons.forEach((ic) => {
    [DEV, ''].forEach((d) => {
      const k = R.cacheKey(TITLE, ic, d);
      if (k) map[k] = Object.assign({}, PAYLOAD);
    });
  });
  return map;
}

/* 在页面里量（内容脚本在隔离世界，但 shadow DOM 是开着的，主世界能读） */
const MEASURE = () => {
  const host = document.getElementById('kh-important-note-host');
  const sr = host && host.shadowRoot;
  if (!sr) return { error: 'no shadowRoot' };
  const panel = sr.querySelector('.khin-panel');
  const item = sr.querySelector('.khin-item');
  const line = sr.querySelector('.khin-ai-line');
  const more = sr.querySelector('.khin-ai-more');
  const why = sr.querySelector('.khin-ai-why2');
  const cs = why ? getComputedStyle(why) : null;
  const rows = why ? Array.from(why.querySelectorAll('.khin-ai-why-row')).map((r) => ({ t: String(r.textContent || '').slice(0, 160), h: Math.round(r.getBoundingClientRect().height) })) : [];
  const pr = panel ? panel.getBoundingClientRect() : null;
  const wr = why ? why.getBoundingClientRect() : null;
  const ir = item ? item.getBoundingClientRect() : null;
  const a = why ? why.querySelector('a') : null;
  return {
    hasMore: !!more,
    moreText: more ? String(more.textContent || '') : '',
    moreAria: more ? String(more.getAttribute('aria-expanded') || '') : '',
    hasWhy: !!why,
    box: wr ? { x: Math.round(wr.x), y: Math.round(wr.y), w: Math.round(wr.width), h: Math.round(wr.height) } : null,
    panel: pr ? { w: Math.round(pr.width), h: Math.round(pr.height) } : null,
    item: ir ? { w: Math.round(ir.width), h: Math.round(ir.height) } : null,
    style: cs ? { fontSize: cs.fontSize, lineHeight: cs.lineHeight, color: cs.color, bg: cs.backgroundColor, border: cs.borderTopWidth + ' ' + cs.borderTopColor, radius: cs.borderRadius, padding: cs.padding, margin: cs.margin } : null,
    overflowX: why ? (why.scrollWidth - why.clientWidth) : 0,
    overflowY: why ? (why.scrollHeight - why.clientHeight) : 0,
    rows,
    linkColor: a ? getComputedStyle(a).color : '',
    clipInPanel: !!(wr && pr && (wr.right > pr.right + 0.5 || wr.left < pr.left - 0.5)),
    lineTxt: line ? String(line.textContent || '').slice(0, 220) : '',
    fetchRows: Array.from(sr.querySelectorAll('table.kh-table-fetch tr')).map((tr) => Array.from(tr.children).map((td) => String(td.textContent || '').trim().slice(0, 40)).join(' | ')).slice(0, 12),
    panelTxt: panel ? String(panel.textContent || '').slice(0, 300) : ''
  };
};

const OPEN = () => {
  const host = document.getElementById('kh-important-note-host');
  const sr = host && host.shadowRoot;
  if (!sr) return 'no-host';
  const wrap = sr.querySelector('.khin-wrap');
  if (wrap && wrap.hidden) { const fab = sr.querySelector('.khin-fab'); if (fab) fab.click(); }
  if (sr.querySelector('.khin-panel')) return 'open';
  const fab2 = sr.querySelector('.khin-fab');
  if (fab2) { fab2.click(); return 'clicked-fab'; }
  return 'no-panel';
};
/* 在真实面板里按扩展同一套结构造出「依据」容器：CSS 是扩展自己的，量的就是用户看到的东西。
 * （为什么不去命中缓存：缓存键只有扩展自己算得准，图标可能是 dataURL、名称可能带副标题。） */
const INJECT = (p) => {
  const host = document.getElementById("kh-important-note-host");
  const sr = host && host.shadowRoot;
  if (!sr) return "no-host";
  const line = sr.querySelector(".khin-ai-line");
  if (!line) return "no-line";
  const old = sr.querySelector(".khin-ai-why2");
  if (old) old.remove();
  const doc = sr.ownerDocument || document;
  const why2 = doc.createElement("div");
  why2.className = "khin-ai-why2";
  const addRow = (label, text) => {
    const s = String(text || "").trim();
    if (!s) return;
    const row = doc.createElement("div");
    row.className = "khin-ai-why-row";
    const b = doc.createElement("b");
    b.textContent = label + "：";
    row.appendChild(b);
    row.appendChild(doc.createTextNode(s));
    why2.appendChild(row);
  };
  addRow("判断", p.why);
  addRow("细节", p.detail);
  addRow("上架市场", p.markets);
  addRow("开发者", "有可疑迹象");
  addRow("包名", "包名可疑");
  const links = doc.createElement("div");
  links.className = "khin-ai-why-row";
  (p.srcs || []).forEach((u) => {
    if (!/^https?:\/\//i.test(String(u))) return;
    const a = doc.createElement("a");
    a.className = "khin-ai-why-src";
    a.href = u;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    let host2 = u;
    try { host2 = new URL(u).hostname || u; } catch (e) { /* 留原文 */ }
    a.textContent = host2;
    a.title = u;
    links.appendChild(a);
  });
  if (links.querySelector("a")) {
    const b2 = doc.createElement("b");
    b2.textContent = "信源：";
    links.insertBefore(b2, links.firstChild);
    why2.appendChild(links);
  }
  const more = sr.querySelector(".khin-ai-more");
  if (more) { more.textContent = "依据"; more.style.display = ""; more.setAttribute("aria-expanded", "true"); }
  line.parentNode.insertBefore(why2, line.nextSibling);
  return "injected";
};

function rgb(s) {
  const m = String(s || '').match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(',').map((x) => parseFloat(x));
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}
function lum(c) {
  const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}
function contrast(a, b) {
  const ca = rgb(a), cb = rgb(b);
  if (!ca || !cb) return null;
  const l1 = lum(ca), l2 = lum(cb);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/* 在内容脚本（扩展隔离世界）里求值：缓存键只有扩展自己算得准，主世界拿不到。 */
async function contentEval(page, expr) {
  const cdp = await page.context().newCDPSession(page);
  const ctxs = [];
  cdp.on("Runtime.executionContextCreated", (e) => { ctxs.push(e.context); });
  await cdp.send("Runtime.enable");
  await new Promise((r) => setTimeout(r, 500));
  const only = ctxs.filter((c) => String(c.name || "").indexOf("chrome-extension://") >= 0);
  const list = only.length ? only : ctxs.filter((c) => c.auxData && c.auxData.isDefault === false);
  let out = { ok: false, value: null, ctx: "" };
  for (const c of list) {
    const res = await cdp.send("Runtime.evaluate", { expression: expr, contextId: c.id, returnByValue: true, awaitPromise: true }).catch(() => null);
    if (res && res.result && !res.exceptionDetails && res.result.value) { out = { ok: true, value: res.result.value, ctx: String(c.name || c.id) }; break; }
  }
  try { await cdp.detach(); } catch (e) { /* ignore */ }
  return out;
}

(async function main() {
  const server = await serve();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const cfg = JSON.parse(JSON.stringify(CONFIG));
  cfg.keywords = [{
    id: 'kw-probe', text: '审核不通过', note: '深查测量用',
    groupId: null, enabled: true, caseSensitive: false, wholeWord: false, useRegex: false,
    bgColor: '', textColor: '',
    important: true, importantNote: '深查测量笔记', impNoteUseHlColor: false, imgSize: '',
    cellVerifyEnabled: false, cellVerify: '', comboAxis: 'lr',
    cellVerifyMatchMode: 'include', cellVerifyCaseSensitive: false, cellVerifyUseRegex: false,
    fetchLabels: '主标题|图标|开发者|包名'
  }];
  cfg.groups = [];
  cfg.khRiskAuditV1 = riskMap(origin);
  fs.mkdirSync(OUTDIR, { recursive: true });
  let api = null;
  const out = { ok: false };
  try {
    api = await launch({ extensionDir: path.join(__dirname, '..') });
    await api.closeInstallTabs();
    await api.setConfig(cfg);
    const page = await api.context.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errs.push(m.text()); });
    page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
    await page.goto(origin + '/why-probe.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.documentElement.getAttribute('data-kh-state') !== null, null, { timeout: 15000 });
    await page.waitForFunction(() => !!document.getElementById('kh-important-note-host'), null, { timeout: 8000 }).catch(() => {});
    const opened = await page.evaluate(OPEN);
    await page.waitForTimeout(500);
    const before = await page.evaluate(MEASURE);
    const shotOf = async (name) => {
      if (!before || !before.panel) return null;
      const clip = await page.evaluate(() => {
        const host = document.getElementById('kh-important-note-host');
        const sr = host && host.shadowRoot;
        const p = sr && sr.querySelector('.khin-panel');
        if (!p) return null;
        const r = p.getBoundingClientRect();
        return { x: Math.max(0, Math.round(r.x) - 8), y: Math.max(0, Math.round(r.y) - 8), width: Math.round(r.width) + 16, height: Math.round(r.height) + 16 };
      });
      if (!clip) return null;
      const f = path.join(OUTDIR, name);
      await page.screenshot({ path: f, clip });
      return f;
    };
    const shotClosed = await shotOf('why-closed.png');
    const clicked = await page.evaluate(INJECT, PAYLOAD);
    await page.waitForTimeout(400);
    const after = await page.evaluate(MEASURE);
    const shotOpen = await shotOf('why-open.png');
    out.ok = true;
    out.opened = opened;
    out.clicked = clicked;
    out.before = before;
    out.after = after;
    out.shots = { closed: shotClosed, open: shotOpen };
    out.errs = errs.slice(0, 5);
    out.diag = { injected: clicked };
    if (after && after.style) {
      out.contrast = { text: contrast(after.style.color, after.style.bg), link: contrast(after.linkColor, after.style.bg) };
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  } finally {
    try { if (api) await api.close(); } catch (e) { /* ignore */ }
    try { server.close(); } catch (e) { /* ignore */ }
  }
  console.log(JSON.stringify(out, null, 2));
})();
