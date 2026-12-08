/* src/features/qr-scan.js · 图标二维码识别（2.0.20.3 · 用户 m16794 ④ / m16973 口径）
 * ----------------------------------------------------------------------------
 * 范围：**只认抓取字段「图标」取到的那张图**（用户 m16973 原话：只认抓取字段"图标"抓取到的图片结果）。
 *      不扫大图、不扫 OCR 截图、不认页面其它图片。
 * 展示（用户选 A）：图标格右上角一枚「二维码」徽标，点开就地浮层显示内容并可复制。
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
  const CACHE_MAX = 64;    // 认过的图按 src 记忆（'' = 认过、不是二维码），避免每次重建都重算

  const cache = new Map();
  let decoder = null;      // 单测注入：QrScan.setDecoder(fn)
  let reader = null;       // 单测注入：QrScan.setReader(fn)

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

  /** 图元素 → {data,w,h}；跨域未授权（canvas 被污染）返回 null，不抛错。 */
  function readPixels(img) {
    if (reader) { try { return reader(img) || null; } catch (e) { return null; } }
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

  /* ---------------- 记忆 ---------------- */

  function remember(src, text) {
    if (!src) return;
    if (cache.size >= CACHE_MAX) {
      const first = cache.keys().next();
      if (first && !first.done) cache.delete(first.value);
    }
    cache.set(src, String(text || ''));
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
    const text = String(cache.get(src) || '');
    const scanning = !!(cell.querySelector && cell.querySelector('.kh-qr-badge[data-scanning]'));
    /* 【2.0.20.9 · 用户 m18532】结果常显：不再「认出才挂徽标」，没扫出也照样能点开，写明「未扫到」。 */
    const pop = doc.createElement('div');
    pop.className = 'kh-qr-pop';
    const body = doc.createElement('div');
    body.className = 'kh-qr-text';
    body.textContent = text || (scanning ? label('qrScanning', '扫描中…') : label('qrNone', '未扫到'));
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

  /* 【2.0.21.4 · 用户 m02503】扫描状态要看得见：徽标常显，标题写「扫描中 / 已识别 / 未识别到」；
   * 浮层正开着时，扫完就地更新文字，避免用户看到「未扫到」却其实是还没扫。 */
  function applyBadgeState(badge, text, scanning) {
    if (!badge) return;
    if (scanning) badge.setAttribute('data-scanning', '1');
    else badge.removeAttribute('data-scanning');
    badge.title = scanning
      ? label('qrScanning', '二维码：扫描中…')
      : (text ? label('qrTipOk', '二维码：已识别，点开查看') : label('qrTipNone', '二维码：未识别到内容，点开查看'));
    const cell = badge.parentNode;
    const pop = (cell && cell.querySelector) ? cell.querySelector('.kh-qr-pop .kh-qr-text') : null;
    if (pop && !scanning) {
      pop.textContent = text || label('qrNone', '未扫到');
      if (!text && pop.classList) pop.classList.add('kh-qr-none');
    }
  }

  function decodeInto(img, src, badge) {
    const px = readPixels(img);
    if (!px) { applyBadgeState(badge, '', false); return; }  // 跨域读不到像素：徽标仍在，点开显示「未扫到」
    const text = decodePixels(px.data, px.w, px.h);
    remember(src, text);
    if (badge && badge.parentNode) { showBadge(badge); applyBadgeState(badge, text, false); }
  }

  function schedule(img, src, cell, badge) {
    const hit = cache.get(src);
    if (hit !== undefined) { showBadge(badge); return; }   // 认过（含「不是二维码」）也常显
    const idle = (typeof window.requestIdleCallback === 'function')
      ? (fn) => window.requestIdleCallback(fn)
      : (fn) => setTimeout(fn, 32);
    const run = () => {
      if (img && img.isConnected === false) return;    // 卡片已经重建，这枚徽标作废
      applyBadgeState(badge, '', true);
      try { decodeInto(img, src, badge); } catch (e) { applyBadgeState(badge, '', false); }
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
    readPixels: readPixels,
    isIconLabel: iconLabelOf,
    clearCache() { cache.clear(); },
    /* 单测注入点：不靠真 canvas/真图片也能锁住「解码 → 徽标 → 浮层 → 复制」这条链。 */
    setDecoder(fn) { decoder = (typeof fn === 'function') ? fn : null; },
    setReader(fn) { reader = (typeof fn === 'function') ? fn : null; }
  };
})();
