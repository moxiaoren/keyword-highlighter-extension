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

  await test('★ 图标行认出二维码：徽标显示、点开浮层出文本', async () => {
    Q.clearCache();
    Q.setReader(() => ({ data: new Uint8ClampedArray(4), w: 1, h: 1 }));
    Q.setDecoder(() => 'https://example.com/kh-qr');
    const box = mountIcon('图标');
    try {
      eq(Q.decorate(box), 1, '图标行应该挂一枚徽标');
      const badge = box.querySelector('.kh-qr-badge');
      truthy(badge, '徽标要挂在值格里');
      await tick();
      eq(badge.style.display, '', '认出二维码后徽标必须显示出来');
      badge.dispatchEvent({ type: 'click' });
      const pop = box.querySelector('.kh-qr-pop');
      truthy(pop, '点击徽标要就地弹出浮层');
      eq(pop.querySelector('.kh-qr-text').textContent, 'https://example.com/kh-qr');
      badge.dispatchEvent({ type: 'click' });
      falsy(box.querySelector('.kh-qr-pop'), '再点一次收起');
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
      const badge = box.querySelector('.kh-qr-badge');
      truthy(badge.title.indexOf('已识别') >= 0, '后台取到像素后应显示已识别，实际：' + badge.title);
      badge.dispatchEvent({ type: 'click' });
      eq(box.querySelector('.kh-qr-text').textContent, 'https://example.com/cross-origin');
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
