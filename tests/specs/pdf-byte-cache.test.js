/**
 * P2 · PDF 字节短缓存：同标签/帧/文档同地址复用，跨页面不共享；TTL、LRU、总字节上限、清标签。
 * 只测纯缓存模块与后台接线；真实网络次数由 e2e/matrix-display-ocr.js 验证。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadCache() {
  const sandbox = { KH: {} };
  new Function('self', read('background/pdf-cache.js'))(sandbox);
  return sandbox.KH.PdfByteCache;
}
const sender = (tabId, frameId, documentId) => ({ tab: { id: tabId }, frameId, documentId });
const bytesOf = (...xs) => new Uint8Array(xs);

module.exports = async function run() {
  suite('P2 · PDF 字节短缓存（后台内存，不落盘）');

  await test('★ 同一标签/帧/文档/地址命中；不同标签、帧、文档、地址互不串', () => {
    const C = loadCache().create({ maxBytes: 100, maxEntries: 10, ttlMs: 1000 });
    const a = sender(1, 0, 'doc-A');
    const b = sender(2, 0, 'doc-A');
    const c = sender(1, 1, 'doc-A');
    const d = sender(1, 0, 'doc-B');
    const url = 'https://a.test/contract.pdf';
    eq(C.set(a, url, bytesOf(37, 80, 68, 70)), true);
    eq(Array.from(C.get(a, url)).join(','), '37,80,68,70', '同作用域同地址应返回原字节');
    eq(C.get(b, url), null, '不同标签不允许拿走别页带登录态取到的字节');
    eq(C.get(c, url), null, '同一标签的不同帧不共享');
    eq(C.get(d, url), null, '同标签同帧但文档实例变了（导航）不共享');
    eq(C.get(a, 'https://a.test/other.pdf'), null, '地址必须完全一致');
    eq(C.stats().entries, 1);
  });

  await test('★ 缺少 tab 或 documentId 不缓存（无作用域即退化现取）', () => {
    const C = loadCache().create();
    const url = 'https://a.test/a.pdf';
    const noDoc = { tab: { id: 1 }, frameId: 0 };
    const noTab = { documentId: 'doc-A', frameId: 0 };
    let threw = false;
    try {
      falsy(C.canScope(noDoc));
      falsy(C.canScope(noTab));
      eq(C.set(noDoc, url, bytesOf(1)), false);
      eq(C.set(noTab, url, bytesOf(1)), false);
      eq(C.get(noDoc, url), null);
    } catch (e) { threw = true; }
    falsy(threw, '无 sender / 无 tab 不应抛异常');
    falsy(C.canScope(null));
    eq(C.stats().entries, 0);
  });

  await test('★ LRU：命中会刷新位置；超过份数上限淘汰最久未用', () => {
    const C = loadCache().create({ maxBytes: 100, maxEntries: 2, ttlMs: 60000 });
    const s = sender(1, 0, 'doc');
    const u = (x) => 'https://a.test/' + x + '.pdf';
    C.set(s, u('A'), bytesOf(1));
    C.set(s, u('B'), bytesOf(2));
    truthy(C.get(s, u('A')), '先读 A → A 变最近使用');
    C.set(s, u('C'), bytesOf(3));
    eq(C.get(s, u('B')), null, 'B 是最久未用，应被淘汰');
    truthy(C.get(s, u('A')));
    truthy(C.get(s, u('C')));
    eq(C.stats().entries, 2);
  });

  await test('★ 总字节上限：新条目挤掉旧条目，单份超限直接不收', () => {
    const C = loadCache().create({ maxBytes: 10, maxEntries: 10, ttlMs: 60000 });
    const s = sender(1, 0, 'doc');
    const u = (x) => 'https://a.test/' + x + '.pdf';
    eq(C.set(s, u('A'), bytesOf(1, 2, 3, 4, 5, 6)), true);
    eq(C.set(s, u('B'), bytesOf(1, 2, 3, 4, 5)), true);
    eq(C.get(s, u('A')), null, '6+5 超过 10，旧的必须清掉');
    eq(C.stats().totalBytes, 5);
    eq(C.set(s, u('BIG'), bytesOf(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)), false, '单份超过总上限不收');
    eq(C.get(s, u('BIG')), null);
    eq(C.stats().totalBytes, 5);
    eq(C.set(s, u('B'), bytesOf(7)), true, '同 key 覆盖不双算字节');
    eq(C.stats().entries, 1);
    eq(C.stats().totalBytes, 1);
  });

  await test('★ TTL：到期即失效，缓存不会被长期常驻', () => {
    let t = 1000;
    const C = loadCache().create({ maxBytes: 100, maxEntries: 4, ttlMs: 100, now: () => t });
    const s = sender(1, 0, 'doc');
    const url = 'https://a.test/a.pdf';
    C.set(s, url, bytesOf(1, 2));
    t = 1099;
    truthy(C.get(s, url), 'TTL 内应命中');
    t = 1100;
    truthy(C.get(s, url), '恰好等于 TTL 仍有效（超过才失效）');
    t = 1101;
    eq(C.get(s, url), null, '超过 TTL 必须失效');
    eq(C.stats().entries, 0);
    eq(C.stats().totalBytes, 0);
  });

  await test('★ 清标签只清该标签全部帧；clear 清空并重置字节统计', () => {
    const C = loadCache().create({ maxBytes: 100, maxEntries: 10, ttlMs: 60000 });
    const a0 = sender(1, 0, 'd1');
    const a1 = sender(1, 3, 'd2');
    const b = sender(2, 0, 'd3');
    const u = 'https://a.test/a.pdf';
    C.set(a0, u, bytesOf(1, 2, 3));
    C.set(a1, u, bytesOf(4, 5));
    C.set(b, u, bytesOf(6));
    eq(C.clearTab(1), 2);
    eq(C.get(a0, u), null);
    eq(C.get(a1, u), null);
    truthy(C.get(b, u), '别的标签不受影响');
    eq(C.stats().totalBytes, 1);
    C.clear();
    eq(C.get(b, u), null);
    eq(C.stats().totalBytes, 0);
  });

  await test('★ 后台接线：PDF_BYTES 先查缓存再取网络、成功回填；OCR_PDF 公共 PDF 预取共享，失败/私网/本地回退', () => {
    const sw = read('background/service-worker.js');
    truthy(/importScripts\([^)]*'pdf-cache\.js'/.test(sw), '后台必须先加载 pdf-cache.js');
    const at = sw.indexOf('async function pdfBytes(');
    truthy(at >= 0);
    const fn = sw.slice(at, sw.indexOf('\n}\n', at));
    truthy(/pdfCache\.get\(sender, url\)/.test(fn) && /return \{ ok: true, b64: b64OfBytes\(cachedBytes\)/.test(fn), '命中缓存要直接返回 base64，不再 fetch');
    const getPos = fn.indexOf('pdfCache.get(sender, url)');
    const fetchPos = fn.indexOf('await fetch(url');
    truthy(getPos > 0 && fetchPos > getPos, '缓存查询必须在网络 fetch 之前');
    truthy(/pdfCache\.set\(sender, url, new Uint8Array\(buf\)\)/.test(fn), '网络取回后写入带作用域的缓存');
    truthy(/\[MSG\.OCR_PDF\]: \(msg, sender\) => ocrPdfWithSharedBytes\(msg, sender\)/.test(sw), 'OCR_PDF 路由要接共享预取');
    const helper = sw.slice(sw.indexOf('async function ocrPdfWithSharedBytes('), sw.indexOf('const QR_INLINE_MAX', sw.indexOf('async function ocrPdfWithSharedBytes(')));
    truthy(/cache\.canScope\(sender\)/.test(helper) && /\/\^https\?:\/i\.test\(src\)/.test(helper) && /msg\.pdfData/.test(helper), '只对可缓存作用域的公开 http(s) 且未带本地 pdfData 的任务预取');
    truthy(/pdfBytes\(\{ url: src \}, sender, \{ signal: token\.ctl \? token\.ctl\.signal : null \}\)/.test(helper) && /Object\.assign\(\{\}, msg, \{ pdfData: got\.b64 \}\)/.test(helper), '预取成功把 base64 交给离屏，避免第二次 fetch');
    truthy(/if \(token\.cancelled\) return \{ ok: false, code: 'cancelled' \}/.test(helper), '旧页预取被取消后不能继续派发 OCR，必须回 cancelled');
    truthy(/self\.OcrHost\.submitPdf\(next, sender\)/.test(helper) && /self\.OcrHost\.submitPdf\(msg, sender\)/.test(helper), '失败/不适用要回退旧路径');
    truthy(/PdfByteCache\.clearTab\(tabId\)/.test(sw), '标签换址/关闭要释放该标签的 PDF 字节');
    const clearAt = sw.indexOf('【P2 · PDF 字节复用】只在标签真实换了地址或关闭时清');
    truthy(clearAt >= 0, '要有单独的 PDF 缓存失效监听（不能混在徽标 sync 的 loading 判断里）');
    const listenerAt = sw.indexOf('chrome.tabs.onUpdated.addListener((tabId, info) => {', clearAt);
    const listener = sw.slice(listenerAt, sw.indexOf('});', listenerAt) + 3);
    truthy(listenerAt > clearAt && /info\.url !== undefined/.test(listener) && !/status/.test(listener),
      '真机教训：关闭 PDF 预览的 blob iframe 会发无 URL 的 loading/complete，不能按 status 清缓存');
  });
};
