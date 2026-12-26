'use strict';
/*
 * P0 定向只读台架：测量「没有可直读地址的 PDF 控件」从扫描/合成点击到页面同页查看器
 * 被后台 headIsPdf 核验、地址写回重要项面板的耗时与请求数。另测 window.open 路径作对照。
 *
 * 仅在临时 Edge profile + 本机回环服务运行；报告只写计数、耗时、方法/路径（均为本地夹具）与布尔值。
 * 用法: node e2e/probe-pdf-click.js [--out=../../.tmp/probe-pdf-click.json]
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { launch } = require('./harness');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(path.join(ROOT, '..', '..', '.tmp', 'probe-pdf-click.json'));
const pdfBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'w3c-dummy.pdf'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pageHtml(mode) {
  const handler = mode === 'inline'
    ? "var f=document.createElement('iframe');f.id='inline-pdf-viewer';f.src='/viewer/doc?mode=inline&n=1';f.style.width='600px';f.style.height='360px';document.getElementById('viewer-slot').appendChild(f);"
    : mode === 'open'
      ? "window.open('/viewer/doc?mode=open&n=1','_blank');"
      : "window.open('/viewer/notpdf?mode=open-html&n=1','_blank');";
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>P0 PDF click</title>' +
    '<style>body{font-family:"Microsoft YaHei",sans-serif;margin:8px;color:#222;font-size:12px}' +
    'table{border-collapse:collapse}td{border:1px solid #cbd5e1;padding:3px 8px}</style></head><body>' +
    '<div id="pdf-root"><table class="pdf-probe-table"><tbody>' +
    '<tr><td><b>P0点击PDF测试</b></td><td>命中</td></tr>' +
    '<tr><td>文档</td><td><span class="content-pdf" id="pdf-control" role="button">PDF</span></td></tr>' +
    '</tbody></table><div id="viewer-slot"></div></div>' +
    '<script>window.__pdfControlClicks=0;document.getElementById("pdf-control").addEventListener("click",function(ev){window.__pdfControlClicks++;' + handler + '});</script>' +
    '</body></html>';
}

const requestLog = [];
function sendPdf(req, res, statusRecord) {
  const range = String(req.headers.range || '');
  let status = 200;
  let body = pdfBuf;
  const headers = {
    'content-type': 'application/pdf',
    'content-disposition': 'inline; filename="fixture.pdf"',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store'
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m) {
    const start = m[1] === '' ? Math.max(0, pdfBuf.length - Number(m[2])) : Number(m[1]);
    const end = m[1] !== '' && m[2] !== '' ? Math.min(pdfBuf.length - 1, Number(m[2])) : pdfBuf.length - 1;
    if (start >= 0 && start <= end && start < pdfBuf.length) {
      status = 206;
      body = pdfBuf.subarray(start, end + 1);
      headers['content-range'] = 'bytes ' + start + '-' + end + '/' + pdfBuf.length;
    } else {
      status = 416;
      body = Buffer.alloc(0);
      headers['content-range'] = 'bytes */' + pdfBuf.length;
    }
  }
  headers['content-length'] = String(body.length);
  if (statusRecord) statusRecord.status = status;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function main() {
  let srv = null;
  let api = null;
  const report = {
    fixture: { pdfBytes: pdfBuf.length, pdfSha256: crypto.createHash('sha256').update(pdfBuf).digest('hex') },
    cases: {}, requests: [], summary: {}, error: null
  };
  const write = () => { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(report, null, 2)); };
  try {
    srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const rec = { t: Date.now(), method: req.method, path: u.pathname, mode: u.searchParams.get('mode') || '', range: String(req.headers.range || ''), status: 0 };
      if (u.pathname === '/case-inline') { rec.status = 200; report.requests.push(rec); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(pageHtml('inline')); return; }
      if (u.pathname === '/case-open') { rec.status = 200; report.requests.push(rec); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(pageHtml('open')); return; }
      if (u.pathname === '/case-open-html') { rec.status = 200; report.requests.push(rec); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(pageHtml('open-html')); return; }
      if (u.pathname === '/viewer/doc') { report.requests.push(rec); sendPdf(req, res, rec); return; }
      if (u.pathname === '/viewer/notpdf') {
        rec.status = 200; report.requests.push(rec);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end('<!doctype html><meta charset="utf-8"><h1>not a pdf fixture</h1>');
        return;
      }
      rec.status = 404; report.requests.push(rec); res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
    });
    await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
    const origin = 'http://127.0.0.1:' + srv.address().port;

    api = await launch({ extensionDir: ROOT });
    await api.closeInstallTabs();
    const op = await api.extensionPage('options/options.html');
    const cfg = {
      schemaVersion: 1,
      keywords: [{
        id: 'p0-pdf-click', text: 'P0点击PDF测试', title: '', enabled: true, important: true,
        fetchEnabled: true, fetchLabels: '文档', fetchScope: 'self', cellVerifyEnabled: false,
        cellVerify: '', cellVerifyMatchMode: 'exact', comboAxis: '', useRegex: false,
        matchCase: false, wholeWord: false, source: 'all', imgOcr: false
      }],
      groups: [], siteRules: [], siteDisabledMap: {}, siteDisabled: false, globalEnabled: true
    };
    const imp = await op.evaluate(async (t) => {
      const cur = await KH.Store.load();
      const stats = await KH.Store.importJSON(t, { include: { keywords: true, siteRules: true, siteDisabled: false, styles: true }, mode: 'overwrite' }, cur);
      const after = await KH.Store.load();
      return { added: stats.added || 0, stored: (after.keywords || []).length, globalEnabled: after.globalEnabled !== false };
    }, JSON.stringify(cfg));
    report.import = imp;
    await op.close();

    const panelState = async (page, token) => page.evaluate((tok) => {
      const host = document.getElementById('kh-important-note-host');
      const sr = host && host.shadowRoot;
      const html = sr ? sr.innerHTML : '';
      const nodes = [];
      if (sr) {
        const list = sr.querySelectorAll('[class*="pdf" i],[data-khpdf],[href*="viewer"]');
        for (let i = 0; i < list.length && i < 12; i++) {
          const el = list[i];
          nodes.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 80), hasToken: String(el.outerHTML || '').includes(tok) });
        }
      }
      return {
        host: !!host, shadow: !!sr, hasPending: html.includes('抓取中'),
        hasToken: html.includes(tok), hasPdfNode: nodes.some((n) => n.hasToken),
        innerSource: sr ? (sr.querySelector('div') ? sr.querySelector('div').innerHTML : '') : '',
        clicks: window.__pdfControlClicks || 0, nodes,
        viewerIframes: Array.from(document.querySelectorAll('iframe')).map((f) => ({ id: f.id, src: String(f.getAttribute('src') || ''), connected: f.isConnected }))
      };
    }, token).then((x) => { delete x.innerSource; return x; }).catch((e) => ({ evalError: String(e.message || e).slice(0, 200) }));

    const runCase = async (mode, casePath, token) => {
      const page = await api.context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String((e && e.message) || e).slice(0, 160)));
      const startReqIndex = report.requests.length;
      const t0 = Date.now();
      await page.goto(origin + casePath, { waitUntil: 'load' });
      const c = { mode, token, t0, loadMs: Date.now() - t0, pendingAtMs: null, viewerRequestAtMs: null, writebackAtMs: null, writebackAfterViewerMs: null, state: null, pageErrors: errors };
      let last = null;
      const deadline = Date.now() + 20000;
      let viewerReq = null;
      while (Date.now() < deadline) {
        last = await panelState(page, token);
        const reqs = report.requests.slice(startReqIndex);
        viewerReq = reqs.find((r) => (r.path === '/viewer/doc' || r.path === '/viewer/notpdf') && r.method === 'GET');
        if (c.pendingAtMs == null && last && last.hasPending) c.pendingAtMs = Date.now() - c.t0;
        if (c.viewerRequestAtMs == null && viewerReq) c.viewerRequestAtMs = viewerReq.t - c.t0;
        if (c.writebackAtMs == null && last && last.hasToken) {
          c.writebackAtMs = Date.now() - c.t0;
          if (viewerReq) c.writebackAfterViewerMs = Date.now() - viewerReq.t;
          break;
        }
        await sleep(20);
      }
      // 写回后再观察一小段，收集面板/PDF 后续请求，避免把后续取正文误算成取址耗时。
      await sleep(1200);
      c.state = last;
      c.finalState = await panelState(page, token);
      c.requests = report.requests.slice(startReqIndex).map((r) => ({ dtMs: r.t - c.t0, method: r.method, path: r.path, mode: r.mode, range: r.range, status: r.status }));
      c.requestCounts = { total: c.requests.length, head: c.requests.filter((r) => r.method === 'HEAD').length, get: c.requests.filter((r) => r.method === 'GET').length };
      c.pageErrors = errors;
      c.ok = !!(c.finalState && c.finalState.hasToken);
      await page.close();
      report.cases[mode] = c;
      write();
      return c;
    };

    const inline = await runCase('inline', '/case-inline', 'mode=inline');
    const open = await runCase('open', '/case-open', 'mode=open');
    const openHtml = await runCase('open-html', '/case-open-html', 'mode=open-html');

    const slim = (c) => ({
      ok: c.ok, pendingAtMs: c.pendingAtMs, viewerRequestAtMs: c.viewerRequestAtMs, writebackAtMs: c.writebackAtMs,
      writebackAfterViewerMs: c.writebackAfterViewerMs, requestCounts: c.requestCounts,
      syntheticClicks: c.finalState && c.finalState.clicks, viewerStillConnected: c.finalState && c.finalState.viewerIframes != null ? c.finalState.viewerIframes.some((f) => f.connected) : null,
      pageErrors: (c.pageErrors || []).length
    });
    report.summary = { inline: slim(inline), open: slim(open), 'open-html': slim(openHtml) };
    write();
    console.log('[probe-pdf-click] 结果: ' + JSON.stringify(report.summary));
    console.log('[probe-pdf-click] 报告: ' + OUT);
  } catch (e) {
    report.error = String((e && e.message) || e).slice(0, 1500);
    write();
    throw e;
  } finally {
    if (api) await api.close().catch(() => {});
    if (srv) { try { srv.close(); } catch (e) { /* ignore */ } }
  }
}
main().catch((e) => { console.error('[probe-pdf-click] 失败: ' + String((e && e.message) || e).slice(0, 1200)); process.exit(1); });
