/* tests/specs/req-2020203-qr.test.js — 【2.0.20.3 · 用户 m16794 ④ / m16973 口径】图标二维码
 * ----------------------------------------------------------------------------
 * 用户口径两条：①展示方案 A（图标格右上角徽标，点开就地浮层看内容并可复制）；
 * ②**只认抓取字段「图标」抓取到的图片结果** —— 不扫大图、不扫 OCR 截图。
 * 这条用例锁三件事：真解码（jsQR 吃真像素）、徽标只挂在图标行、浮层能出文本。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const Q = KH.QrScan;
  truthy(Q && typeof Q.decorate === 'function', 'KH.QrScan 必须注册（manifest 装载顺序）');

  const tick = (ms) => new Promise((r) => setTimeout(r, ms || 80));

  /** 矩阵 → RGBA：quiet=4 模块静区，scale 像素/模块，白底黑块（二维码的常规形态） */
  const raster = (rows, scale, quiet) => {
    const n = rows.length;
    const s = scale || 6;
    const q = (quiet == null ? 4 : quiet);
    const px = n * s + q * 2 * s;
    const w = px;
    const h = px;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255; }
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (rows[r].charAt(c) !== '1') continue;
        const x0 = (c + q) * s;
        const y0 = (r + q) * s;
        for (let y = y0; y < y0 + s; y++) {
          for (let x = x0; x < x0 + s; x++) {
            const i = (y * w + x) * 4;
            data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = 255;
          }
        }
      }
    }
    return { data: data, w: w, h: h };
  };

  const mountIcon = (labelText, setSrc) => {
    const box = H.el('div', {}, []);
    const table = document.createElement('table');
    table.className = 'kh-table kh-table-fetch';
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.className = 'kh-table-label';
    th.textContent = labelText;
    const td = document.createElement('td');
    const img = document.createElement('img');
    img.setAttribute('src', setSrc || 'https://cdn.example.com/icon.png');
    td.appendChild(img);
    tr.appendChild(th);
    tr.appendChild(td);
    table.appendChild(tr);
    box.appendChild(table);
    document.body.appendChild(box);
    return box;
  };
  const drop = (el) => { if (el && el.parentNode) el.parentNode.removeChild(el); };

  const restore = () => { Q.setReader(null); Q.setDecoder(null); Q.setFetcher(null); Q.clearCache(); };

  suite('图标二维码 · 识别与展示（2.0.20.3 · m16794 ④）');

  test('★ 真解码：矩阵稿补静区后喂 jsQR，能解出原文', () => {
    const lib = require('../../vendor/jsqr.js');
    truthy(typeof lib === 'function', 'vendor/jsqr.js 必须是可调用的解码器');
    global.jsQR = lib;
    try {
      const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/qr-matrix.json'), 'utf8'));
      const px = raster(fx.rows, 6, 4);
      eq(Q.decodePixels(px.data, px.w, px.h), fx.text);
    } finally { global.jsQR = undefined; }
  });

  /* 2026-12-17 新口径：识别成功不再留角标/浮层，而是把图标值格改成「图标 + 展开的二维码子项」。
   * 这里临时给 navigator.clipboard 一个可控实现，验证点击值能复制纯文本并出复制回执。 */
  const withClipboard = async (impl, fn) => {
    const desc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: impl }, configurable: true });
    try { return await fn(); }
    finally {
      if (desc) Object.defineProperty(globalThis.navigator, 'clipboard', desc);
      else delete globalThis.navigator.clipboard;
    }
  };

  await test('★ 图标行认出二维码：展开为子项、角标与浮层移除、点击值复制并回执', async () => {
    Q.clearCache();
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => 'https://example.com/kh-qr');
    const box = mountIcon('图标');
    try {
      eq(Q.decorate(box), 1, '图标行应该挂一枚徽标');
      await tick();
      const side = box.querySelector('.kh-auto-sidecar');
      truthy(side, '成功态要复用自动子项的侧栏结构');
      truthy(side.querySelector('.kh-auto-sidecar-main img'), '图标留在侧栏主区');
      const det = box.querySelector('.kh-qr-kids');
      truthy(det, '成功态要出现二维码子项');
      truthy(det.open, '识别成功时子项默认展开');
      truthy(det.classList.contains('kh-auto-kids'), '复用自动子项的样式类');
      falsy(box.querySelector('.kh-qr-badge'), '成功后不再留角标');
      falsy(box.querySelector('.kh-qr-pop'), '成功后不再留浮层');
      const v = box.querySelector('.kh-qr-value');
      eq(v.textContent, 'https://example.com/kh-qr', '子项直接展示二维码原文');
      eq(det.querySelector('summary').textContent, '二维码', '子项标题是二维码');
      eq(v.getAttribute('title'), 'https://example.com/kh-qr\n\n点击复制', '悬停标题给完整原文与复制提示');
      eq(v.getAttribute('data-kh-clickcopy'), '1', '值要接入点击复制标记');
      eq(v.getAttribute('role'), 'button', '值可键盘触发复制');
      truthy(box.querySelectorAll('.kh-auto-kv').length === 0, '二维码子项不冒充 OCR 自动抓取项');
      let copied = '';
      await withClipboard(async (t) => { copied = t; }, async () => {
        v.dispatchEvent({ type: 'click' });
        await tick(10);
      });
      eq(copied, 'https://example.com/kh-qr', '点击值复制完整原文');
      truthy(v.hasAttribute('data-kh-copied'), '复制成功要有回执标记');
      truthy(v.hasAttribute('data-kh-copy-text'), '复制成功要有回执文案');
      /* 再次点标题区域（details 自身）只做展开收起，不复制 */
      det.dispatchEvent({ type: 'click' });
      eq(copied, 'https://example.com/kh-qr', '点标题不会触发复制');
    } finally { drop(box); restore(); }
  });

  await test('复制失败：值上给出失败回执，不冒充已复制', async () => {
    Q.clearCache();
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => 'https://example.com/fail');
    const box = mountIcon('图标');
    try {
      eq(Q.decorate(box), 1);
      await tick();
      const v = box.querySelector('.kh-qr-value');
      await withClipboard(async () => { throw new Error('denied'); }, async () => {
        v.dispatchEvent({ type: 'click' });
        await tick(10);
      });
      truthy(v.hasAttribute('data-kh-copy-failed'), '复制失败要有失败标记');
      falsy(v.hasAttribute('data-kh-copied'), '失败不能记成成功');
      truthy(String(v.getAttribute('data-kh-copy-text')).indexOf('失败') >= 0, '失败回执要说明失败');
    } finally { drop(box); restore(); }
  });

  test('非图标行不挂徽标（用户口径：只认「图标」字段那张图）', () => {
    Q.clearCache();
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => 'should-not-be-used');
    const box = mountIcon('开发者');
    try {
      eq(Q.decorate(box), 0);
      falsy(box.querySelector('.kh-qr-badge'));
    } finally { drop(box); restore(); }
  });

  await test('不是二维码：徽标照常显示，点开写「未扫到」且没有复制键（用户 m18532）', async () => {
    Q.clearCache();
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => '');
    const box = mountIcon('应用图标');
    try {
      eq(Q.decorate(box), 1);
      await tick();
      const badge = box.querySelector('.kh-qr-badge');
      truthy(badge, '识别结果常显：认不出也要挂徽标');
      eq(badge.style.display, '', '徽标不许再藏起来');
      badge.dispatchEvent({ type: 'click' });
      const pop = box.querySelector('.kh-qr-pop');
      truthy(pop, '点开要有浮层');
      eq(pop.querySelector('.kh-qr-text').textContent, '未扫到', '没扫出就返回「未扫到」');
      eq(pop.querySelectorAll('.kh-qr-btn').length, 1, '没扫到只剩「关闭」，不给复制键');
    } finally { drop(box); restore(); }
  });

  await test('★ 跨域读不到像素：走后台取字节仍能解出结果（用户 m03376）', async () => {
    Q.clearCache();
    Q.setReader(() => null);
    Q.setFetcher(() => Promise.resolve({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => 'https://example.com/cross-origin');
    const box = mountIcon('应用图标');
    try {
      eq(Q.decorate(box), 1);
      await tick(160);
      truthy(box.querySelector('.kh-qr-kids'), '后台取像素成功后也应展开子项');
      eq(box.querySelector('.kh-qr-value').textContent, 'https://example.com/cross-origin');
      falsy(box.querySelector('.kh-qr-badge'), '成功后角标移除');
    } finally { drop(box); restore(); }
  });

  await test('缓存命中重建：已识别图片直接还原展开子项，不等异步解码', async () => {
    Q.clearCache();
    let calls = 0;
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => { calls += 1; return 'https://example.com/cached'; });
    const box = mountIcon('图标');
    try {
      eq(Q.decorate(box), 1);
      await tick();
      eq(calls, 1);
      const b2 = mountIcon('图标');
      try {
        eq(Q.decorate(b2), 1);
        truthy(b2.querySelector('.kh-qr-kids[open], .kh-qr-kids'), '缓存命中重建要直接出子项');
        eq(b2.querySelector('.kh-qr-value').textContent, 'https://example.com/cached');
        eq(calls, 1, '缓存命中不再重新解码');
      } finally { drop(b2); }
    } finally { drop(box); restore(); }
  });

  await test('★ 后台也取不到：写明「图片读不到（跨域）」，不冒充「未扫到」', async () => {
    Q.clearCache();
    Q.setReader(() => null);
    Q.setFetcher(() => Promise.resolve(null));
    Q.setDecoder(() => '');
    const box = mountIcon('图标');
    try {
      eq(Q.decorate(box), 1);
      await tick(160);
      const badge = box.querySelector('.kh-qr-badge');
      truthy(badge.title.indexOf('读不到') >= 0, '取不到像素要说清原因，实际：' + badge.title);
      badge.dispatchEvent({ type: 'click' });
      eq(box.querySelector('.kh-qr-text').textContent, '图片读不到（跨域）');
      eq(box.querySelectorAll('.kh-qr-btn').length, 1, '读不到时没有可复制内容');
    } finally { drop(box); restore(); }
  });

  test('同一张值格只装饰一次（卡片重建/DOM 复用时幂等）', () => {
    Q.clearCache();
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => 'x');
    const box = mountIcon('icon');
    try {
      eq(Q.decorate(box), 1);
      eq(Q.decorate(box), 0, '第二次不许重复挂');
      eq(box.querySelectorAll('.kh-qr-badge').length, 1);
    } finally { drop(box); restore(); }
  });

  test('★ 字段名带括号/尾部冒号仍挂徽标（用户 m02503：图标格完全没有小标）', () => {
    const RA = KH.RiskAudit;
    ['应用图标（96×96）', '图标：', 'APP 图标', 'logo（32px）', '应用图标（选填）', '图标链接'].forEach((t) => {
      truthy(RA.isIconLabel(t), '字段名应判为图标：' + t);
    });
    ['应用图标（96×96）', '图标：', 'logo（32px）'].forEach((t) => {
      const box = mountIcon(t);
      try {
        eq(Q.decorate(box), 1, '应挂徽标：' + t);
        truthy(box.querySelector('.kh-qr-badge'), '徽标必须在：' + t);
      } finally { drop(box); }
    });
    restore();
  });

  test('文案单源：徽标与按钮文字来自 KH.OcrCopy.VIEW', () => {
    const V = KH.OcrCopy && KH.OcrCopy.VIEW;
    truthy(V && V.qrBadge === '二维码', 'qrBadge 文案要在 ocr-copy 里');
    truthy(V.qrCopy && V.qrClose && V.qrTip, '复制/关闭/说明文案都要在 ocr-copy 里');
    truthy(V.qrNone === '未扫到', '没扫出的文案（qrNone）要在 ocr-copy 里');
  });

  test('装载契约：qr-scan 在卡片之前，jsQR 只在顶层帧单独注入（2.0.20.8）', () => {
    const man = JSON.parse(fs.readFileSync(path.join(__dirname, '../../manifest.json'), 'utf8'));
    const entries = man.content_scripts || [];
    const js = (entries[0] || {}).js || [];
    const iQr = js.indexOf('src/features/qr-scan.js');
    const iNote = js.indexOf('src/features/important-note.js');
    truthy(iQr >= 0 && iNote >= 0, '识别模块与卡片都要进主 content_scripts');
    truthy(iQr < iNote, '顺序：识别模块 → 卡片');
    truthy(js.indexOf('vendor/jsqr.js') < 0, '256 KB 解码器不许再进每个 frame 的主列表');
    const libEntry = entries.filter((e) => ((e.js || []).indexOf('vendor/jsqr.js') >= 0))[0] || null;
    truthy(libEntry, '解码器要有自己的 content_scripts 条目');
    truthy(libEntry.all_frames !== true, '解码器只在顶层帧注入（每 frame 各解析一份是纯浪费）');
    const noteSrc = fs.readFileSync(path.join(__dirname, '../../src/features/important-note.js'), 'utf8');
    truthy(noteSrc.indexOf('this.decorateQr(el);') >= 0, 'buildCardEl 里要接上 decorateQr');
    const qrSrc = fs.readFileSync(path.join(__dirname, '../../src/features/qr-scan.js'), 'utf8');
    truthy(qrSrc.indexOf('kh-table-fetch') >= 0, '只从抓取表里找图标');
    falsy(/img-full|lightbox/i.test(qrSrc), '不许扫大图/灯箱');
    falsy(qrSrc.indexOf("badge.style.display = 'none'") >= 0, '徽标必须常显，不许再默认藏起来');
    truthy(qrSrc.indexOf("text || note || (scanning ? label('qrScanning', '扫描中…') : label('qrNone', '未扫到'))") >= 0, '空结果要回落到「未扫到」，扫描中要写「扫描中…」');
    truthy(qrSrc.indexOf('data-scanning') >= 0, '扫描状态要挂在徽标上，浮层才能区分「还没扫」与「没结果」');
  });

  test('装载契约：跨域兜底走 QR_BYTES 专用通道（用户 m03376）', () => {
    truthy(KH.MSG && KH.MSG.QR_BYTES === 'kh:qr:bytes', '协议里要有 QR_BYTES');
    const sw = fs.readFileSync(path.join(__dirname, '../../background/service-worker.js'), 'utf8');
    truthy(sw.indexOf('[MSG.QR_BYTES]') >= 0, '后台要注册 QR_BYTES 处理器');
    truthy(sw.indexOf('async function qrBytes') >= 0, '后台要有 qrBytes 取图实现');
    const qr = fs.readFileSync(path.join(__dirname, '../../src/features/qr-scan.js'), 'utf8');
    truthy(qr.indexOf('fetchPixels(src)') >= 0, '读不到像素时要走 fetchPixels 兜底');
    truthy(qr.indexOf('qrNoAccess') >= 0, '取不到要写「读不到」而不是「未扫到」');
  });

  test('装载契约：zxing-wasm 兜底资源可被内容脚本取到（2.0.21.8）', () => {
    const man = JSON.parse(fs.readFileSync(path.join(__dirname, '../../manifest.json'), 'utf8'));
    const war = (man.web_accessible_resources || []).reduce((a, x) => a.concat(x.resources || []), []);
    ['src/vendor/zxing/es/reader/index.js', 'src/vendor/zxing/es/share.js', 'src/vendor/zxing/zxing_reader.wasm'].forEach((f) => {
      truthy(war.indexOf(f) >= 0, 'WAR 必须暴露 ' + f);
      truthy(fs.existsSync(path.join(__dirname, '../../' + f)), '文件必须存在：' + f);
    });
    truthy(/wasm-unsafe-eval/.test(((man.content_security_policy || {}).extension_pages || '')), 'CSP 必须允许 wasm');
    const qr = fs.readFileSync(path.join(__dirname, '../../src/features/qr-scan.js'), 'utf8');
    truthy(qr.indexOf('readBarcodes') >= 0, 'qr-scan 要调用 zxing readBarcodes');
    truthy(qr.indexOf('returnErrors: true') >= 0, '要接收校验和失败但仍有文字的结果');
  });
};
