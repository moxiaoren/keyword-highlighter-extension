/* src/features/qr-scan.js · 图标二维码识别（2.0.20.3 · 用户 m16794 ④ / m16973 口径）
 * ----------------------------------------------------------------------------
 * 范围：**只认抓取字段「图标」取到的那张图**（用户 m16973 原话：只认抓取字段"图标"抓取到的图片结果）。
 *      不扫大图、不扫 OCR 截图、不认页面其它图片。
 * 展示（2026-12-17）：识别成功时不再是角标 + 浮层，而是在图标值格里展开为一个自动识别样式的子项
 *      （.kh-auto-sidecar + .kh-auto-kids[open]）：单行省略、悬停显示完整内容、点击值复制完整内容；
 *      未识别/扫描中仍保留右上角「二维码」徽标，点开看未扫到/读不到的原因。
 * 解码：vendor/jsqr.js（Apache-2.0，见 vendor/jsqr.LICENSE）—— 浏览器内置 BarcodeDetector 在
 *      Windows Chrome 上不可用，不能依赖。
 * 像素：跨域图未授权时 canvas 会抛 SecurityError ⇒ 静默不挂徽标（与图片 OCR 的跨域白名单
 *      `cfg.imgOcr.crossOriginSites` 是同一个现实：没有像素就没有结论，但不许报错打扰用户）。
 * 幂等：同一张值格只装饰一次（`data-kh-qr`），卡片重建后 DOM 是新的，会重新装饰。
 */
(function () {
  'use strict';
  const KH = (window.KH = window.KH || {});

  const MAX_EDGE = 1024;   // 解码前缩边上限：图标本就小，这条只为防超大图拖慢主线程
  const CACHE_MAX = 200;   // 与扩展内缓存统一：每类独立 14 天 / 200 条（'' = 认过、不是二维码）
  const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

  const cache = new Map();
  const notes = new Map();  // src → 读不到像素/解码失败时的具体说明（不缓存「跨域失败」，下轮可重试）
  let decoder = null;      // 单测注入：QrScan.setDecoder(fn)
  let reader = null;       // 单测注入：QrScan.setReader(fn)
  let fetcher = null;      // 单测注入：QrScan.setFetcher(fn)

  function view() { return (KH.OcrCopy && KH.OcrCopy.VIEW) || {}; }

  /** 文字单源在 src/ui/ocr-copy.js；这里只做兜底，不另写第二套口径。 */
  function label(key, fallback) {
    const v = view();
    return String(v[key] == null ? fallback : v[key]);
  }

  /* ---------------- 解码 ---------------- */

  function libDecode(data, w, h) {
    const j = (typeof jsQR !== 'undefined' && jsQR) || (typeof window !== 'undefined' && window.jsQR) || null;
    if (!j) return '';
    try {
      const r = j(data, w, h, { inversionAttempts: 'attemptBoth' });
      return r && r.data ? String(r.data) : '';
    } catch (e) { return ''; }
  }

  /* 【2.0.21.8 · 用户 m04080】jsQR 遇到中心大 logo 会整枚放弃；zxing-cpp 即使校验和失败也能
   * 把数据段文字解出来（实测这张蓝框图 = `www.barcode1.am.uk` + ChecksumError）。
   * wasm 按需加载（919 KB），只在 jsQR 失败后才付这份代价；模块与 wasm 都走扩展自身资源，
   * 不依赖 CDN。 */
  let zxingPromise = null;
  function loadZXing() {
    if (zxingPromise) return zxingPromise;
    try {
      zxingPromise = import(chrome.runtime.getURL('src/vendor/zxing/es/reader/index.js')).then((m) => {
        m.prepareZXingModule({
          overrides: { locateFile: () => chrome.runtime.getURL('src/vendor/zxing/zxing_reader.wasm') }
        });
        return m;
      }).catch(() => null);
    } catch (e) { zxingPromise = Promise.resolve(null); }
    return zxingPromise;
  }
  async function zxingDecode(px) {
    const m = await loadZXing();
    if (!m || typeof m.readBarcodes !== 'function') return '';
    try {
      const list = await m.readBarcodes({ data: px.data, width: px.w, height: px.h }, {
        formats: ['QRCode'],
        tryHarder: true,
        tryRotate: true,
        tryInvert: true,
        tryDenoise: true,
        returnErrors: true
      });
      for (let i = 0; i < list.length; i++) {
        const t = list[i] && list[i].text;
        if (t) return String(t);        // 校验和失败但有文字：按手机扫码的结果采信
      }
    } catch (e) { /* wasm 不可用就当没有第二解码器 */ }
    return '';
  }

  /**
   * 一帧 RGBA 像素 → 二维码里的文本（认不出返回 ''）。
   * @param {Uint8ClampedArray|Uint8Array} data RGBA，长度 = w*h*4
   */
  function decodePixels(data, w, h) {
    const W = Number(w) | 0;
    const H = Number(h) | 0;
    if (!data || W <= 0 || H <= 0) return '';
    try { return decoder ? String(decoder(data, W, H) || '') : libDecode(data, W, H); }
    catch (e) { return ''; }
  }

  /** 把已经同源/已加载的图元素画进 canvas；跨域污染返回 null，不抛错。 */
  function pixelsOfImage(img) {
    if (!img || !img.ownerDocument) return null;
    const nw = Number(img.naturalWidth) || Number(img.width) || 0;
    const nh = Number(img.naturalHeight) || Number(img.height) || 0;
    if (!nw || !nh) return null;                      // 还没加载出来
    const scale = Math.min(1, MAX_EDGE / Math.max(nw, nh));
    const w = Math.max(1, Math.round(nw * scale));
    const h = Math.max(1, Math.round(nh * scale));
    const doc = img.ownerDocument;
    if (typeof doc.createElement !== 'function') return null;
    const cv = doc.createElement('canvas');
    if (!cv || typeof cv.getContext !== 'function') return null;
    cv.width = w;
    cv.height = h;
    let g = null;
    try { g = cv.getContext('2d'); } catch (e) { g = null; }
    if (!g || typeof g.drawImage !== 'function') return null;
    try {
      g.drawImage(img, 0, 0, w, h);
      const px = g.getImageData(0, 0, w, h);
      return px && px.data ? { data: px.data, w: w, h: h } : null;
    } catch (e) { return null; }                      // SecurityError：跨域未授权
  }

  /** 图元素 → {data,w,h}；跨域未授权（canvas 被污染）返回 null，不抛错。 */
  function readPixels(img) {
    if (reader) { try { return reader(img) || null; } catch (e) { return null; } }
    return pixelsOfImage(img);
  }

  /**
   * 跨域兜底：让后台按 host_permissions 取字节，再用 data: URL 回到页面里画。
   * 返回 Promise<{data,w,h}|null>；读不到（网络/非图片/内网）一律 null，由调用方写「读不到」。
   */
  function fetchPixels(src) {
    if (fetcher) { try { return Promise.resolve(fetcher(src) || null); } catch (e) { return Promise.resolve(null); } }
    const MSG = KH.MSG || {};
    if (!MSG.QR_BYTES || typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v || null); } };
      try {
        chrome.runtime.sendMessage({ type: MSG.QR_BYTES, url: src }, (res) => {
          const err = chrome.runtime.lastError;
          if (err || !res || !res.ok || !res.b64) { finish(null); return; }
          const doc = (typeof document !== 'undefined') ? document : null;
          if (!doc) { finish(null); return; }
          const im = doc.createElement('img');
          im.onload = () => finish(pixelsOfImage(im));
          im.onerror = () => finish(null);
          im.src = 'data:' + String(res.mime || 'image/png') + ';base64,' + res.b64;
        });
      } catch (e) { finish(null); }
    });
  }

  /* ---------------- 记忆 ---------------- */

  function remember(src, text, note) {
    if (!src) return;
    const now = Date.now();
    for (const [k, v] of Array.from(cache)) {
      if (!v || !v.at || (now - v.at) > CACHE_TTL_MS) { cache.delete(k); notes.delete(k); }
    }
    cache.delete(src);
    while (cache.size >= CACHE_MAX) {
      const first = cache.keys().next();
      if (first && !first.done) { cache.delete(first.value); notes.delete(first.value); }
    }
    cache.set(src, { text: String(text || ''), at: now });
    if (note) notes.set(src, String(note)); else notes.delete(src);
  }
  function cacheGet(src) {
    const rec = cache.get(src);
    if (!rec) return undefined;
    if (!rec.at || (Date.now() - rec.at) > CACHE_TTL_MS) { cache.delete(src); notes.delete(src); return undefined; }
    cache.delete(src);
    cache.set(src, rec);
    return rec.text;
  }

  /* ---------------- 徽标与浮层 ---------------- */

  function iconLabelOf(label2) {
    /* 【2.0.21.4 · 用户 m02503】与 risk-audit.isIconLabel 同款归一：先剥括号补充与尾部标点。 */
    let t = String(label2 == null ? '' : label2).trim().toLowerCase();
    if (!t) return false;
    t = t.replace(/[（(][^）)]*[）)]/g, ' ').replace(/[\s:：\-—·]+$/, '').trim();
    if (!t) return false;
    const RA = KH.RiskAudit;
    if (RA && typeof RA.isIconLabel === 'function') return !!RA.isIconLabel(t);
    return /图标|icon|logo/.test(t) ||
      /(^|[\s/、,，])(图标|应用图标|app图标|icon|logo)($|[\s/、,，])/.test(t) ||
      /^(图标|应用图标|app图标|icon|logo)$/.test(t);
  }

  function copyText(text) {
    const v = String(text || '');
    return new Promise((resolve) => {
      const nav = (typeof navigator !== 'undefined') ? navigator : null;
      const cb = nav && nav.clipboard && nav.clipboard.writeText;
      if (cb) {
        try { Promise.resolve(cb.call(nav.clipboard, v)).then(() => resolve(true), () => resolve(false)); return; }
        catch (e) { /* 落到 execCommand */ }
      }
      try {
        const doc = (typeof document !== 'undefined') ? document : null;
        const ta = doc && doc.createElement('textarea');
        if (!ta) { resolve(false); return; }
        ta.value = v;
        (doc.body || doc.documentElement).appendChild(ta);
        ta.select();
        const ok = !!(doc.execCommand && doc.execCommand('copy'));
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        resolve(ok);
      } catch (e) { resolve(false); }
    });
  }

  function closePop(pop) {
    if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
  }

  function togglePop(cell, src) {
    const doc = cell.ownerDocument || document;
    const open = cell.querySelector && cell.querySelector('.kh-qr-pop');
    if (open) { closePop(open); return; }
    const text = String(cacheGet(src) || '');
    const note = String(notes.get(src) || '');
    const scanning = !!(cell.querySelector && cell.querySelector('.kh-qr-badge[data-scanning]'));
    /* 【2.0.20.9 · 用户 m18532】结果常显：不再「认出才挂徽标」，没扫出也照样能点开，写明「未扫到」。 */
    const pop = doc.createElement('div');
    pop.className = 'kh-qr-pop';
    const body = doc.createElement('div');
    body.className = 'kh-qr-text';
    body.textContent = text || note || (scanning ? label('qrScanning', '扫描中…') : label('qrNone', '未扫到'));
    if (!text && body.classList) body.classList.add('kh-qr-none');
    const row = doc.createElement('div');
    row.className = 'kh-qr-actions';
    const cp = doc.createElement('button');
    cp.type = 'button';
    cp.className = 'kh-qr-btn';
    cp.textContent = label('qrCopy', '复制');
    cp.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      copyText(text).then((ok) => { cp.textContent = ok ? label('qrCopied', '已复制') : label('qrCopy', '复制'); });
    });
    const cl = doc.createElement('button');
    cl.type = 'button';
    cl.className = 'kh-qr-btn kh-qr-close';
    cl.textContent = label('qrClose', '关闭');
    cl.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closePop(pop); });
    if (text) row.appendChild(cp);       // 没扫到就没有可复制的内容
    row.appendChild(cl);
    pop.appendChild(body);
    pop.appendChild(row);
    cell.appendChild(pop);
    /* 点浮层外面关掉：capture 一次性监听，浮层被移除时自己摘掉。 */
    const away = (ev) => {
      if (pop.contains && ev && pop.contains(ev.target)) return;
      closePop(pop);
      if (doc.removeEventListener) doc.removeEventListener('click', away, true);
    };
    setTimeout(() => { if (doc.addEventListener) doc.addEventListener('click', away, true); }, 0);
  }

  function showBadge(badge) {
    if (!badge) return;
    badge.style.display = '';
  }

  /* ---------------- 识别成功：展开为子项 ---------------- */

  /** 复制回执沿用自动子项值上的伪元素层（不占布局、不进 textContent）。 */
  function flashCopy(value, ok) {
    const vv = view();
    const good = ok !== false;
    if (value.__khQrCopyTimer) clearTimeout(value.__khQrCopyTimer);
    if (good) { value.setAttribute('data-kh-copied', '1'); value.removeAttribute('data-kh-copy-failed'); }
    else { value.setAttribute('data-kh-copy-failed', '1'); value.removeAttribute('data-kh-copied'); }
    const okText = vv.valCopied || vv.qrCopied || '已复制';
    const failText = vv.valCopyFail || '复制失败';
    value.setAttribute('data-kh-copy-text', (good ? '✓ ' : '! ') + (good ? okText : failText));
    value.__khQrCopyTimer = setTimeout(() => {
      value.removeAttribute('data-kh-copied');
      value.removeAttribute('data-kh-copy-failed');
      value.removeAttribute('data-kh-copy-text');
      delete value.__khQrCopyTimer;
    }, good ? 500 : 2200);
  }

  function bindValueCopy(value, text) {
    value.setAttribute('data-kh-clickcopy', '1');
    value.setAttribute('role', 'button');
    value.setAttribute('tabindex', '0');
    value.setAttribute('title', text + '\n\n' + '点击' + label('qrCopy', '复制'));
    value.setAttribute('aria-label', label('qrCopy', '复制') + '：' + text);
    const act = (ev) => {
      if (!ev) return;
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      if (ev.stopPropagation) ev.stopPropagation();
      copyText(text).then((ok) => flashCopy(value, ok));
    };
    value.addEventListener('click', act);
    value.addEventListener('keydown', (ev) => {
      if (!ev || (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar')) return;
      if (ev.target && ev.target !== value) return;
      if (ev.preventDefault) ev.preventDefault();
      act(ev);
    });
  }

  /** 当前值格里已有的侧栏容器（同格还有 OCR 自动子项时复用，避免嵌套两个 flex 容器）。 */
  function sidecarOf(cell) {
    const kids = cell && cell.children ? cell.children : [];
    for (let i = 0; i < kids.length; i += 1) {
      if (kids[i] && kids[i].classList && kids[i].classList.contains('kh-auto-sidecar')) return kids[i];
    }
    return null;
  }

  /** 识别成功：移除角标/浮层，把图标与展开的二维码子项放进自动子项同一套侧栏结构。 */
  function renderSuccess(cell, text) {
    const val = String(text == null ? '' : text);
    if (!cell || !val) return;
    /* 单测 DOM 垫片没有挂在元素上的 ownerDocument，退回全局 document；真浏览器里二者同一个文档。 */
    const doc = cell.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    const oldPop = cell.querySelector ? cell.querySelector('.kh-qr-pop') : null;
    if (oldPop) closePop(oldPop);
    const oldBadge = cell.querySelector ? cell.querySelector('.kh-qr-badge') : null;
    if (oldBadge && oldBadge.parentNode) oldBadge.parentNode.removeChild(oldBadge);
    const existing = cell.querySelector ? cell.querySelector('.kh-qr-kids') : null;
    if (existing) {
      const ev = existing.querySelector('.kh-qr-value');
      if (ev && ev.textContent !== val) { ev.textContent = val; ev.title = val + '\n\n' + '点击' + label('qrCopy', '复制'); }
      return;
    }
    let wrap = sidecarOf(cell);
    if (!wrap) {
      wrap = doc.createElement('div');
      wrap.className = 'kh-auto-sidecar';
      const main = doc.createElement('div');
      main.className = 'kh-auto-sidecar-main';
      const nodes = Array.prototype.slice.call(cell.childNodes || []);
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (node && node.nodeType === 1 && node.classList && (node.classList.contains('kh-qr-badge') || node.classList.contains('kh-qr-pop'))) continue;
        main.appendChild(node);
      }
      wrap.appendChild(main);
      cell.appendChild(wrap);
    }
    const det = doc.createElement('details');
    det.className = 'kh-auto-kids kh-qr-kids';
    det.open = true;
    det.setAttribute('open', '');
    const sum = doc.createElement('summary');
    sum.title = label('qrTipOk', '二维码：已识别');
    const title = doc.createElement('span');
    title.className = 'kh-qr-kids-title';
    title.textContent = label('qrBadge', '二维码');
    sum.appendChild(title);
    const list = doc.createElement('div');
    list.className = 'kh-auto-list';
    const kv = doc.createElement('div');
    kv.className = 'kh-qr-kv';
    kv.setAttribute('data-kh-kind', 'qr');
    kv.setAttribute('data-kh-label', label('qrBadge', '二维码'));
    const v = doc.createElement('span');
    v.className = 'kh-auto-v kh-auto-line kh-qr-value';
    v.textContent = val;
    bindValueCopy(v, val);
    kv.appendChild(v);
    list.appendChild(kv);
    det.appendChild(sum);
    det.appendChild(list);
    wrap.appendChild(det);
  }

  /* 【2.0.21.4 · 用户 m02503】扫描状态要看得见：徽标常显，标题写「扫描中 / 已识别 / 未识别到」；
   * 浮层正开着时，扫完就地更新文字，避免用户看到「未扫到」却其实是还没扫。 */
  function applyBadgeState(badge, text, scanning, note) {
    if (!badge) return;
    if (scanning) badge.setAttribute('data-scanning', '1');
    else badge.removeAttribute('data-scanning');
    badge.title = scanning
      ? label('qrScanning', '二维码：扫描中…')
      : (text ? label('qrTipOk', '二维码：已识别')
        : (note || label('qrTipNone', '二维码：未识别到内容，点开查看')));
    const cell = badge.parentNode;
    const pop = (cell && cell.querySelector) ? cell.querySelector('.kh-qr-pop .kh-qr-text') : null;
    if (pop && !scanning) {
      pop.textContent = text || note || label('qrNone', '未扫到');
      if (!text && pop.classList) pop.classList.add('kh-qr-none');
    }
  }

  /** 像素已拿到：jsQR → zxing 兜底；解码、记结果、更新徽标/浮层。 */
  async function finishDecode(px, src, badge) {
    if (badge && badge.isConnected === false) return;
    let text = decodePixels(px.data, px.w, px.h);
    /* 单测注入了解码器就只测那一条；生产里 jsQR 失败才加载 wasm。 */
    if (!text && !decoder && !reader) text = await zxingDecode(px);
    if (text) {
      remember(src, text, '');
      const cell = badge && badge.parentNode;
      if (cell && typeof cell.querySelector === 'function') { renderSuccess(cell, text); return; }
    } else remember(src, '', label('qrNone', '未扫到'));
    if (badge && badge.parentNode) { showBadge(badge); applyBadgeState(badge, text, false, text ? '' : label('qrNone', '未扫到')); }
  }

  function decodeInto(img, src, badge) {
    const px = readPixels(img);
    if (px) { return finishDecode(px, src, badge); }
    /* 【2.0.21.6 · 用户 m03376】canvas 读不到像素（跨域污染）不等于「不是二维码」：
     * 先让后台取字节再解码；仍取不到才写「图片读不到」，不再笼统说「未扫到」。 */
    applyBadgeState(badge, '', true, label('qrReading', '读取图片…'));
    return fetchPixels(src).then((px2) => {
      if (badge && badge.isConnected === false) return;
      if (!px2) { notes.set(src, label('qrNoAccess', '图片读不到（跨域）')); applyBadgeState(badge, '', false, label('qrNoAccess', '图片读不到（跨域）')); return; }
      return finishDecode(px2, src, badge);
    });
  }

  function schedule(img, src, cell, badge) {
    const hit = cacheGet(src);
    if (hit !== undefined) {
      /* 认过（含「不是二维码」）：成功就直接还原成展开子项，避免卡片重建后只留一个已识别角标。 */
      if (hit) { if (cell && typeof cell.querySelector === 'function') renderSuccess(cell, hit); return; }
      showBadge(badge);
      if (badge) applyBadgeState(badge, '', false, notes.get(src) || label('qrNone', '未扫到'));
      return;
    }
    const idle = (typeof window.requestIdleCallback === 'function')
      ? (fn) => window.requestIdleCallback(fn)
      : (fn) => setTimeout(fn, 32);
    const run = () => {
      if (img && img.isConnected === false) return;    // 卡片已经重建，这枚徽标作废
      notes.delete(src);
      applyBadgeState(badge, '', true);
      try { Promise.resolve(decodeInto(img, src, badge)).catch(() => applyBadgeState(badge, '', false)); }
      catch (e) { applyBadgeState(badge, '', false); }
    };
    if (img && img.complete === false && typeof img.addEventListener === 'function') {
      img.addEventListener('load', () => idle(run), { once: true });
      return;
    }
    idle(run);
  }

  /**
   * 给一张抓取表挂图标二维码徽标。
   * @param {Element} root 卡片元素（或 table.kh-table-fetch 本身）
   * @returns {number} 本轮挂了几个
   */
  function decorate(root) {
    if (!root || typeof root.querySelector !== 'function') return 0;
    let table = null;
    try {
      table = (root.matches && root.matches('table.kh-table-fetch')) ? root : root.querySelector('table.kh-table-fetch');
    } catch (e) { table = null; }
    if (!table || typeof table.querySelectorAll !== 'function') return 0;
    const trs = table.querySelectorAll('tr');
    let count = 0;
    for (let i = 0; i < trs.length; i++) {
      const tr = trs[i];
      if (!tr || typeof tr.querySelectorAll !== 'function') continue;
      if (String(tr.className || '').indexOf('kh-merge-row') >= 0) continue;
      if (tr.getAttribute && tr.getAttribute('data-kh-ghost')) continue;
      const tds = tr.querySelectorAll('td');
      if (!tds.length) continue;
      const labelCell = tds[0];
      const text = String((labelCell && labelCell.textContent) || '').trim();
      if (!iconLabelOf(text)) continue;
      const cell = tds.length > 1 ? tds[1] : tds[0];
      if (!cell || typeof cell.querySelector !== 'function') continue;
      const img = cell.querySelector('img');
      if (!img) continue;
      const src = String(img.currentSrc || (img.getAttribute && img.getAttribute('src')) || img.src || '').trim();
      if (!src) continue;
      if (cell.getAttribute && cell.getAttribute('data-kh-qr')) continue;
      if (cell.setAttribute) cell.setAttribute('data-kh-qr', '1');
      if (cell.classList) cell.classList.add('kh-qr-host');
      const doc = cell.ownerDocument || document;
      const badge = doc.createElement('button');
      badge.type = 'button';
      badge.className = 'kh-qr-badge';
      badge.textContent = label('qrBadge', '二维码');
      badge.title = label('qrScanning', '二维码：扫描中…');
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePop(cell, src);
      });
      cell.appendChild(badge);
      count += 1;
      schedule(img, src, cell, badge);
    }
    return count;
  }

  KH.QrScan = {
    decorate: decorate,
    decodePixels: decodePixels,
    zxingDecode: zxingDecode,
    loadZXing: loadZXing,
    readPixels: readPixels,
    isIconLabel: iconLabelOf,
    clearCache() { cache.clear(); notes.clear(); },
    /* 单测注入点：不靠真 canvas/真图片也能锁住「解码 → 徽标 → 浮层 → 复制」这条链。 */
    setDecoder(fn) { decoder = (typeof fn === 'function') ? fn : null; },
    setReader(fn) { reader = (typeof fn === 'function') ? fn : null; },
    setFetcher(fn) { fetcher = (typeof fn === 'function') ? fn : null; }
  };
})();
