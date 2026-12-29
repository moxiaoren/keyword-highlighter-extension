/**
 * 2.0.23.38 · 同页 PDF 查看器。
 *
 * 页面不再开新标签，而是把 PDF 塞进当前页的 iframe/embed/object；blob: 地址只有页面源能读。
 * 这里锁住四段：① 内容脚本本地取字节并核 %PDF-；② OCR 任务把本地字节带给离线解析器；
 * ③ 灯箱优先用本地字节渲染；④ 后台验证候选地址时的凭据边界与同源点击窗口。
 * 真浏览器里的 DOM 观察器/合成点击由 e2e 探针覆盖，本文件不模拟整套 DOM。
 */
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PDF = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n';
const bytesOf = (s) => new TextEncoder().encode(s);

function pdfRow(elems) {
  const valueCell = H.el('td');
  for (const e of elems) valueCell.appendChild(e);
  const labelCell = H.el('td');
  labelCell.appendChild(H.txt('报告'));
  const tr = H.el('tr');
  tr.appendChild(labelCell); tr.appendChild(valueCell);
  tr.cells = tr.children;
  tr.cells.forEach((td, i) => { td.cellIndex = i; });
  tr.rowIndex = 0;
  const tbody = H.el('tbody'); tbody.appendChild(tr);
  const table = H.el('table'); table.appendChild(tbody);
  table.rows = [tr];
  const rule = {
    ruleId: 'kPdfLocal', pattern: /关键词a/g, labelPattern: /报告/g, flags: {}, labelFlags: {},
    meta: {
      imgOcr: true, imgOcrMax: 4, display: '关键词a', label: '报告',
      fetchLabels: '报告', imgOcrKeyword: '登记号#表'
    }
  };
  return { rule, anchorCell: labelCell, hitCell: labelCell, valueCells: [valueCell], table };
}

function hitOf(a) {
  let tn = null;
  const walk = (n) => {
    for (const c of (n.childNodes || [])) {
      if (c.nodeType === 3 && String(c.nodeValue || '').trim()) { tn = c; return true; }
      if (c.nodeType === 1 && walk(c)) return true;
    }
    return false;
  };
  if (!walk(a.anchorCell)) { tn = H.txt('命中'); a.anchorCell.appendChild(tn); }
  return { ruleId: a.rule.ruleId, meta: a.rule.meta, textNode: tn };
}

/** 取出真实的 watchPdfViewers 与依赖的小函数，在最小的假 DOM 上跑行为（不只看源码正则）。 */
function makeViewerHarness(F) {
  const src = read('src/features/fetch.js');
  const start = src.indexOf('const VIEWER_SEL =');
  const end = src.indexOf('function pdfRefOf(', start);
  truthy(start > 0 && end > start, '要能定位到观察器与它的纯函数依赖');
  const code = src.slice(start, end);
  const observers = [];
  const qsaCalls = [];
  let tick = null;
  class FakeMO {
    constructor(cb) { this.cb = cb; this.off = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options || {}; }
    disconnect() { this.off = true; }
  }
  const elements = [];
  const VIEWER_SEL = 'iframe[src],frame[src],embed[src],object[data]';
  const isViewer = (el) => {
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'object') return Object.prototype.hasOwnProperty.call(el.attrs, 'data');
    return ['iframe', 'frame', 'embed'].indexOf(tag) >= 0 && Object.prototype.hasOwnProperty.call(el.attrs, 'src');
  };
  const makeEl = (tag, attrs, visible) => {
    const el = {
      nodeType: 1, tagName: tag.toUpperCase(), children: [], attrs: Object.assign({}, attrs || {}),
      visible: visible !== false, shadowRoot: null, nodeValue: '',
      matches(sel) { return sel === VIEWER_SEL && isViewer(el); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k] : null; },
      checkVisibility() { return el.visible; },
      get src() { return el.attrs.src || ''; },
      get data() { return el.attrs.data || ''; },
      get className() { return el.attrs.class || ''; },
      get id() { return el.attrs.id || ''; },
      get type() { return el.attrs.type || ''; },
      querySelectorAll() { return []; }
    };
    return el;
  };
  const document = {
    nodeType: 9, documentElement: null,
    querySelectorAll(sel) {
      qsaCalls.push(sel);
      if (sel === '*') return elements.slice();
      return elements.filter((el) => isViewer(el));
    }
  };
  const watch = new Function('MutationObserver', 'document', 'location', 'setInterval', 'clearInterval',
    'localPdfUrlOf', 'PDF_URL_RE', code + '\nreturn watchPdfViewers;')(
    FakeMO, document, { href: 'https://doc.example.test/form' },
    (fn) => { tick = fn; return 1; }, () => { tick = null; },
    F.localPdfUrlOf, /\.pdf(?:[?#&]|$)/i);
  return {
    makeEl,
    add(el) {
      elements.push(el);
      for (const o of observers) if (!o.off) o.cb([{ type: 'childList', addedNodes: [el] }]);
    },
    setAttr(el, name, value) {
      el.attrs[name] = value;
      for (const o of observers) if (!o.off) o.cb([{ type: 'attributes', attributeName: name, target: el }]);
    },
    poll() { if (tick) tick(); },
    observers,
    resetQueryStats() { qsaCalls.length = 0; },
    queryCount() { return qsaCalls.length; },
    start(report) { return watch(report); }
  };
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const F = KH.Fetch;
  const O = KH.ImgOcr;
  const sent = () => (global.__OCR_SENT__ || []);

  suite('2.0.23.38 同页 PDF · 本地字节与协议');

  await test('localPdfUrlOf：只认 blob: 与 data:application/pdf，普通与伪造协议不放行', () => {
    eq(F.localPdfUrlOf('blob:https://x.test/abc'), 'blob:https://x.test/abc');
    eq(F.localPdfUrlOf('  data:application/pdf;base64,JVBERi0='), 'data:application/pdf;base64,JVBERi0=');
    eq(F.localPdfUrlOf('data:application/x-pdf,abc'), 'data:application/x-pdf,abc');
    eq(F.localPdfUrlOf('https://x.test/a.pdf'), '', 'http(s) 走普通验证');
    eq(F.localPdfUrlOf('data:image/png;base64,AAAA'), '', 'data:image 不是 PDF');
    eq(F.localPdfUrlOf('javascript:alert(1)'), '');
    eq(F.localPdfUrlOf('blob:'), '', '空 blob 不接受');
  });

  await test('★ resolveLocalPdf：在内容脚本取 blob、核 %PDF-、缓存字节与 base64（只取一次）', async () => {
    const oldFetch = global.fetch;
    const calls = [];
    const raw = bytesOf(PDF);
    global.fetch = async (u, opt) => {
      calls.push({ u, opt });
      return { ok: true, headers: { get: () => null }, arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) };
    };
    try {
      const u = 'blob:https://x.test/local-pdf-1';
      eq(await F.resolveLocalPdf(u), true, '真 PDF 字节应通过');
      eq(calls.length, 1, '取一次');
      eq(calls[0].opt.credentials, 'omit', '本地 blob 不携带站点凭据');
      const hold = F.localPdfBytesOf(u);
      eq(hold.bytes.length, raw.length);
      eq(hold.b64, Buffer.from(PDF, 'utf8').toString('base64'), 'base64 给离线解析器');
      eq(await F.resolveLocalPdf(u), true, '缓存命中直接通过');
      eq(calls.length, 1, '缓存命中不再 fetch');
      eq(await F.resolveLocalPdf('https://x.test/a.pdf'), false, '非本地协议不走这个入口');
      eq(calls.length, 1, '非本地入口连 fetch 都不应调用');
    } finally { global.fetch = oldFetch; }
  });

  await test('2.0.23.41 本地 PDF 缓存：base64 按需生成，LRU 上限 4 份且命中不重复取', async () => {
    const oldFetch = global.fetch;
    const oldBtoa = global.btoa;
    const calls = [];
    const raw = bytesOf(PDF);
    let encoded = 0;
    global.btoa = (s) => { encoded++; return oldBtoa(s); };
    global.fetch = async (u) => {
      calls.push(u);
      return { ok: true, headers: { get: () => null }, arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) };
    };
    try {
      const u0 = 'blob:https://x.test/lru-pdf-0';
      eq(await F.resolveLocalPdf(u0), true);
      eq(encoded, 0, '核验与缓存原始字节时不应提前编码 base64');
      const hold = F.localPdfBytesOf(u0);
      eq(hold.b64, Buffer.from(PDF, 'utf8').toString('base64'), '需要时才生成 base64');
      truthy(encoded > 0, '读取 b64 才编码');
      eq(hold.bytes.length, raw.length, '原始字节仍可直接给灯箱复用');
      for (let i = 1; i <= 4; i++) eq(await F.resolveLocalPdf('blob:https://x.test/lru-pdf-' + i), true);
      eq(F.localPdfBytesOf(u0), null, '超过 4 份时最久未使用的条目被淘汰');
      eq(await F.resolveLocalPdf(u0), true);
      eq(calls.filter((u) => u === u0).length, 2, '被淘汰后再次需要才重新取，不保底无限缓存');
      const beforeHit = calls.length;
      eq(await F.resolveLocalPdf('blob:https://x.test/lru-pdf-4'), true);
      eq(calls.length, beforeHit, '命中缓存不再 fetch');
    } finally {
      global.fetch = oldFetch;
      global.btoa = oldBtoa;
    }
  });

  await test('★ resolveLocalPdf：假 PDF、超大声明、失败响应一律拒绝并留下负缓存', async () => {
    const oldFetch = global.fetch;
    const calls = [];
    const raw = bytesOf('<html>not a pdf</html>');
    global.fetch = async (u, opt) => {
      calls.push({ u, opt });
      if (u.indexOf('badbytes') >= 0) return { ok: true, headers: { get: () => null }, arrayBuffer: async () => raw.buffer };
      if (u.indexOf('huge') >= 0) return { ok: true, headers: { get: (k) => k.toLowerCase() === 'content-length' ? String(30 * 1024 * 1024) : null }, arrayBuffer: async () => { throw new Error('不该读取超大响应'); } };
      return { ok: false, status: 403, headers: { get: () => null }, arrayBuffer: async () => { throw new Error('不该读取'); } };
    };
    try {
      eq(await F.resolveLocalPdf('blob:https://x.test/badbytes'), false, '字节里没有 %PDF- 不能认');
      eq(await F.resolveLocalPdf('blob:https://x.test/badbytes'), false);
      eq(calls.filter((c) => c.u.indexOf('badbytes') >= 0).length, 1, '坏地址进负缓存，不反复打页面源');
      eq(await F.resolveLocalPdf('blob:https://x.test/huge'), false, '声明超过 24MB 不读正文直接拒');
      eq(await F.resolveLocalPdf('data:application/pdf;base64,AAAA'), false, '非 2xx 拒绝');
      eq(F.localPdfBytesOf('blob:https://x.test/badbytes'), null);
    } finally { global.fetch = oldFetch; }
  });

  await test('★ img-ocr：本地 blob PDF 随 OCR_PDF 任务带 pdfData 给离线解析器', async () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const oldFetch = global.fetch;
    const raw = bytesOf(PDF);
    global.fetch = async () => ({ ok: true, headers: { get: () => null }, arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) });
    try {
      const u = 'blob:https://x.test/page-viewer-pdf';
      eq(await F.resolveLocalPdf(u), true);
      const before = sent().length;
      const sp = H.el('span', { class: 'content-pdf' }, [H.txt('PDF')]);
      F.rememberAutoPdf(sp, u);
      const a = pdfRow([sp]);
      O.build({}, {}, [hitOf(a)]);
      const last = sent()[sent().length - 1];
      eq(sent().length, before + 1, '应真的发出一条 OCR_PDF');
      eq(last.type, 'kh:ocr:pdf');
      eq(last.pdfData, Buffer.from(PDF, 'utf8').toString('base64'), '★ 本地字节必须随任务带给 offscreen');
      eq(last.src, u);
      eq(last.url, undefined, '不应把页面私有 blob 当普通 URL 再发一份');
    } finally { global.fetch = oldFetch; }
  });

  suite('2.0.23.38 同页 PDF · 灯箱 / 观察器 / 后台验证接线');

  await test('★ 灯箱：命中本地字节时直接用 Blob URL，不向后台发 PDF_BYTES', () => {
    const src = read('src/features/important-note.js');
    const i = src.indexOf('const localPdf = (KH.Fetch && typeof KH.Fetch.localPdfBytesOf');
    truthy(i > 0, '灯箱必须先查本地缓存');
    const chunk = src.slice(i, i + 1400);
    truthy(/URL\.createObjectURL\(new Blob\(\[localPdf\.bytes\]/.test(chunk), '用本地字节造 Blob URL 渲染');
    truthy(/pdfCache\[src\] = \{ url: made \}/.test(chunk), '缓存本地 Blob URL，同份 PDF 不重复加载');
    const a = src.indexOf('if (localPdf && localPdf.bytes)');
    const b = src.indexOf('runtime.sendMessage', a);
    truthy(a > 0 && b > a, '本地分支必须在后台 PDF_BYTES 调用之前');
    truthy(src.slice(a, b).indexOf('sendMessage') < 0, '本地命中路径里不应先发后台 PDF_BYTES');
  });

  await test('★ 后台候选验证：只接受发起抓取的标签页 / 拒绝本地协议 / 合成点击窗口', () => {
    const sw = read('background/service-worker.js');
    truthy(/function pdfGrabCandidate\(msg, sender\)/.test(sw));
    truthy(/tabId !== st\.tabId/.test(sw), '别的标签页不能往本会话塞候选地址');
    truthy(/error: '本地地址由内容脚本验证'/.test(sw), 'blob:/data: 不由后台 fetch');
    truthy(/error: '不是可验证的地址'/.test(sw));
    truthy(/st\.pendingCandidates\.push\(\{ url: raw, at: Date\.now\(\) \}\)/.test(sw), '我方点击信号未到时先挂起，不能直接认领');
    truthy(/if \(\/\^\(blob\|data\):\/i\.test\(raw\)\) \{ st\.gotPdf = true; st\.finish\(raw\); return \{ ok: true \}; \}/.test(sw),
      '本地 blob/data 地址（内容脚本已在页面源核过 %PDF-）可经完成通道落定');
    truthy(/const direct = pdfUrlOf\(raw\);\s*\n\s*if \(direct\) \{ st\.gotPdf = true; st\.finish\(direct\); return \{ ok: true \}; \}/.test(sw),
      '钩子截到的非 .pdf 直链不得直接落定，只能交给 consider() 做 HEAD 校验');
    truthy(/if \(!st \|\| st\.done\) return \{ ok: false, error: '抓取窗口已结束' \}/.test(sw));
    const proto = read('src/core/protocol.js');
    truthy(/PDF_GRAB_CANDIDATE/.test(proto), '协议常量必须登记');
    const bg = read('background/service-worker.js');
    truthy(/\[MSG\.PDF_GRAB_CANDIDATE\]: \(msg, sender\) => pdfGrabCandidate\(msg, sender\)/.test(bg), '后台消息入口必须接上候选通道');
    truthy(/st\.consider = \(u\) => consider\(0, u, true, true\)/.test(bg), '查看器候选必须强制走 headIsPdf，不能凭 .pdf 后缀直接收工');
    truthy(/const st = \{ tabId: tabId, done: false/.test(bg), '抓取会话必须记住发起标签页，候选才能按同标签校验');
    const content = read('src/features/fetch.js');
    truthy(/if \(t\.closest\('\[data-pdf-arm\]'\)\) return;/.test(content), '合成点击不能触发用户点击监听另开会话');
  });

  await test('★ 内容侧：仅 PDF 抓取窗口内起观察器，结束/清理必须断开，不常驻监听页面', () => {
    const src = read('src/features/fetch.js');
    truthy(/function watchPdfViewers\(report, opts\)/.test(src));
    truthy(/const VIEWER_SEL = 'iframe\[src\],frame\[src\],embed\[src\],object\[data\]'/.test(src));
    truthy(/checkVisibility\(\{ checkOpacity: false, checkVisibilityCSS: true \}\)/.test(src), '隐藏的 SVG/图标 iframe 不算可见查看器');
    truthy(/function looksLikePdfViewer\(el, raw\)/.test(src));
    truthy(/if \(localPdfUrlOf\(s\)\) return true;/.test(src));
    const open = src.slice(src.indexOf('function openGrabWindow('), src.indexOf('function openPdfGrab('));
    truthy(/let stopViewer = null/.test(open), '抓取窗口自己持有观察器句柄');
    truthy(/stopViewer = watchPdfViewers\(/.test(open), '开窗时建立观察器');
    truthy(/startViewer\(\)/.test(open) && /stopViewer\(/.test(open), '开始与停止必须成对');
    truthy(/doClick \? \{\s*stealth: true,\s*dismissOnHit:/.test(open) && /: null\);/.test(open), '只有插件合成自动点击才启用静默压制，用户手动点击照旧');
    truthy(/resolveLocalPdf\(local\)\.then/.test(src), '本地候选必须先核真 PDF 字节');
  });

  await test('★ headIsPdf：同源时才带 include，跨源只用 omit；HEAD 不行改 Range GET 按 %PDF- 认', async () => {
    const sw = read('background/service-worker.js');
    const start = sw.indexOf('function pdfMagicIn(u8)');
    const end = sw.indexOf('/* 【2026-11-18 用户口径②】');
    truthy(start > 0 && end > start);
    const make = new Function('fetch', sw.slice(start, end) + '\nreturn headIsPdf;');

    const originalFetch = global.fetch;
    try {
      const calls = [];
      let responder = null;
      const fakeFetch = async (u, opt) => {
        calls.push({ u, method: opt.method, credentials: opt.credentials, range: opt.headers && opt.headers.Range });
        return responder(u, opt);
      };
      const head = make(fakeFetch);

      calls.length = 0;
      responder = async (u, opt) => {
        if (opt.credentials === 'omit') return { ok: false, status: 405, headers: { get: () => 'text/plain' } };
        return { ok: true, status: 200, headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/pdf' : null } };
      };
      eq(await head('https://doc.example.test/view?id=1', 'https://doc.example.test/page'), true, '同源：先 omit HEAD 再 include HEAD，响应头为 PDF 即通过');
      eq(calls.map((c) => c.credentials).join(','), 'omit,include', '同源才允许带站内登录态');
      eq(calls[1].method, 'HEAD');

      calls.length = 0;
      responder = async (u, opt) => {
        if (opt.method === 'HEAD') return { ok: false, status: 405, headers: { get: () => 'text/plain' } };
        const enc = new TextEncoder().encode(PDF);
        let done = false;
        return {
          ok: true, status: 206, headers: { get: () => 'application/octet-stream' },
          body: { getReader() { return { async read() { if (done) return { done: true }; done = true; return { done: false, value: enc }; }, async cancel() {} }; }, cancel() {} }
        };
      };
      eq(await head('https://cdn.example.test/open?id=2', 'https://doc.example.test/page'), true, '跨源：octet-stream 无 .pdf 后缀，用前 1KB 的 %PDF- 认');
      eq(calls.map((c) => c.method + ':' + c.credentials).join(','), 'HEAD:omit,GET:omit', '★ 跨源任何一步都不能带 include');
      eq(calls[1].range, 'bytes=0-1024', '只读前 1KB');
      eq(await head('blob:https://doc.example.test/x', 'https://doc.example.test/page'), false, '后台不 fetch blob');

      calls.length = 0;
      responder = async () => ({ ok: true, status: 200, headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null }, body: { cancel() {} } });
      eq(await head('https://doc.example.test/not-pdf', 'https://doc.example.test/page'), false, 'HTML 响应头立即拒绝');
    } finally { global.fetch = originalFetch; }
  });

  suite('2.0.23.38 同页 PDF · 多份 PDF 串行不与旧查看器错配');

  await test('★ 同一格三份 PDF 串行：上一份的查看器还开着，下一份开抓时绝不当自己的候选', () => {
    const dom = makeViewerHarness(F);
    const old = dom.makeEl('iframe', { src: 'https://doc.example.test/old.pdf' });
    dom.add(old);
    /* 第一份：启动时页面已有别的查看器（old）不报；点击后新增 a.pdf 才报。 */
    const got1 = [];
    const stop1 = dom.start((u) => got1.push(u));
    eq(got1.length, 0, '★ 启动前已经打开的 PDF 查看器只作基线，不算这次点击的产物');
    dom.poll();
    eq(got1.length, 0, '★ 轮询也不得把旧查看器补报出来');
    dom.add(dom.makeEl('iframe', { src: 'https://doc.example.test/a.pdf' }));
    eq(got1.join('|'), 'https://doc.example.test/a.pdf', '第一份只认新出现的 a.pdf');
    stop1();

    /* 第二份：a.pdf 与 old 都还在页面上，启动新观察器不应认领任何旧地址；只有 b.pdf 新出现才报。 */
    const got2 = [];
    const stop2 = dom.start((u) => got2.push(u));
    eq(got2.length, 0, '★ 第二份开抓时不能顺手把第一份 a.pdf 认成自己');
    dom.poll();
    eq(got2.length, 0, '★ 第二份的轮询同样只作基线，不补报旧查看器');
    dom.add(dom.makeEl('embed', { src: 'https://doc.example.test/b.pdf', type: 'application/pdf' }));
    eq(got2.join('|'), 'https://doc.example.test/b.pdf', '★ 第二份只拿到 b.pdf，前两份保持原归属');
    stop2();

    /* 第三份：即使页面只剩 a.pdf 可见，只要 c.pdf 是新增的就只报 c。 */
    const got3 = [];
    const stop3 = dom.start((u) => got3.push(u));
    eq(got3.length, 0);
    dom.add(dom.makeEl('object', { data: 'https://doc.example.test/c.pdf', type: 'application/pdf' }));
    eq(got3.join('|'), 'https://doc.example.test/c.pdf', '★ 第三份只认自己的 c.pdf');
    stop3();
  });

  await test('★ 查看器复用：同一 iframe 换 src 报新地址；先隐藏后显示补报；隐藏的不冒领', () => {
    const dom = makeViewerHarness(F);
    const reused = dom.makeEl('iframe', { src: 'https://doc.example.test/a.pdf' });
    const hidden = dom.makeEl('iframe', { src: 'https://doc.example.test/c.pdf' }, false);
    dom.add(reused); dom.add(hidden);
    const reports = [];
    const stop = dom.start((u) => reports.push(u));
    eq(reports.length, 0, '启动时旧查看器与隐藏查看器都不报');
    /* 同一格第二份复用 iframe，只改 src */
    dom.setAttr(reused, 'src', 'https://doc.example.test/b.pdf');
    eq(reports.join('|'), 'https://doc.example.test/b.pdf', '★ 复用 iframe 时只认新 src，不认旧地址');
    /* 隐藏的预加载 PDF 先被点出来之前不算；变可见才补报 */
    dom.poll();
    eq(reports.length, 1, '★ 仍隐藏的查看器不得被轮询当成候选');
    hidden.visible = true;
    dom.poll();
    eq(reports.join('|'), 'https://doc.example.test/b.pdf|https://doc.example.test/c.pdf', '★ 先隐藏后显示的那一份才在可见后补报');
    stop();
    const before = reports.length;
    dom.poll();
    eq(reports.length, before, '停止后不再观察/上报');
  });

  await test('★ 2.0.25 并发：观察器只订查看器源属性，普通样式变化不入场，轮询只查候选', () => {
    const dom = makeViewerHarness(F);
    const reused = dom.makeEl('iframe', { src: 'https://doc.example.test/a.pdf' });
    dom.add(reused);
    const reports = [];
    const stop = dom.start((u) => reports.push(u));
    const filters = dom.observers.filter((o) => o.options && o.options.attributeFilter).map((o) => o.options.attributeFilter);
    truthy(filters.length > 0, '观察器必须声明属性过滤');
    truthy(filters.every((f) => JSON.stringify(f) === JSON.stringify(['src', 'data', 'type'])),
      '★ 只订阅 src/data/type；class/style/hidden/open 不再唤醒观察器');
    /* 用户新插入一个普通节点：childList 仍会检查它一次（可能是新出现的查看器），
     * 之后它自己反复变 class/style 不应再进入扫描或测量。 */
    const plain = dom.makeEl('div', { class: 'user-input' });
    dom.add(plain);
    dom.resetQueryStats();
    const before = reports.length;
    dom.setAttr(plain, 'class', 'user-input active focused');
    dom.setAttr(plain, 'style', 'color:red;width:100%');
    dom.setAttr(plain, 'hidden', '');
    dom.setAttr(plain, 'aria-hidden', 'true');
    dom.setAttr(plain, 'open', '');
    eq(dom.queryCount(), 0, '★ 普通节点属性变化不触发 querySelectorAll 全树扫描');
    eq(reports.length, before, '普通节点变化不产生误报');
    dom.poll();
    eq(dom.queryCount(), 0, '★ 300ms 轮询只复查已登记候选，不调用 document/root 全树查询');
    /* 候选查看器自己的 src 变更仍然由观察器即时处理，不依赖轮询。 */
    dom.setAttr(reused, 'src', 'https://doc.example.test/new.pdf');
    eq(reports.join('|'), 'https://doc.example.test/new.pdf', '候选 src 变更仍即时上报');
    stop();
    dom.poll();
    eq(dom.queryCount(), 0, '停止后不再扫描页面');
  });
};
