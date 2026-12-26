/* ============================================================================
 * background/pdf-cache.js · PDF 原始字节的短生命周期复用（后台内存，不落盘）
 * ----------------------------------------------------------------------------
 * 为什么只在后台：自动 OCR 的 PDF 字节由后台预取后交给离屏；点击/重开 PDF 也由
 * 后台的 PDF_BYTES 通道取字节。放在同一处缓存，可让「自动识别 → 点击 → 重开」
 * 同一份 PDF 只走一次网络，而不是每次重新下载。
 *
 * 安全与内存边界：
 *   ① 作用域 = 标签页 + 帧 + 文档实例（sender.tab.id / frameId / documentId）：
 *      不同标签页、不同文档、跨页导航都不共享，避免把带登录态取到的字节交给别的页面。
 *   ② 必须有 documentId 才缓存；拿不到就不缓存，退化为原来的每次现取。
 *   ③ 总字节上限 24MB、最多 4 份、TTL 2 分钟；LRU 淘汰。PDF_INLINE_MAX 已是 24MB，
 *      总上限与单份上限一致，峰值不会超过一份最大 PDF 的常驻字节。
 *   ④ 只用内存，不写 chrome.storage；标签关闭/导航时由 service-worker 清对应 tab。
 * ========================================================================= */
'use strict';

(function () {
  const KH = (typeof self !== 'undefined' ? (self.KH = self.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;
  const DEFAULT_MAX_ENTRIES = 4;
  const DEFAULT_TTL_MS = 2 * 60 * 1000;

  function create(options) {
    const opts = options || {};
    const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_MAX_BYTES;
    const maxEntries = Number(opts.maxEntries) > 0 ? Number(opts.maxEntries) : DEFAULT_MAX_ENTRIES;
    const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_TTL_MS;
    const now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    const store = new Map();       // key -> { bytes, tabId, at }
    let totalBytes = 0;

    /** 作用域只认完整的三元组；缺 documentId 一律不缓存。 */
    function scopeOf(sender) {
      if (!sender || !sender.tab || sender.tab.id == null) return '';
      const doc = typeof sender.documentId === 'string' ? sender.documentId : '';
      if (!doc) return '';
      const frame = typeof sender.frameId === 'number' ? sender.frameId : 0;
      return String(sender.tab.id) + '|' + String(frame) + '|' + doc;
    }

    function canScope(sender) { return !!scopeOf(sender); }

    function keyOf(sender, url) {
      const scope = scopeOf(sender);
      if (!scope) return '';
      return scope + '\n' + String(url == null ? '' : url);
    }

    function drop(key) {
      const hit = store.get(key);
      if (!hit) return false;
      totalBytes -= hit.bytes.length;
      store.delete(key);
      return true;
    }

    function purge() {
      const t = now();
      for (const pair of Array.from(store.entries())) {
        if (t - pair[1].at > ttlMs) drop(pair[0]);
      }
    }

    function get(sender, url) {
      const key = keyOf(sender, url);
      if (!key) return null;
      purge();
      const hit = store.get(key);
      if (!hit) return null;
      /* LRU：命中后移到最新 */
      store.delete(key);
      store.set(key, hit);
      return hit.bytes;
    }

    /** 只接受已校验、未超限的字节；调用方不得再修改传入的 Uint8Array。 */
    function set(sender, url, bytes) {
      if (!bytes || !bytes.length || bytes.length > maxBytes) return false;
      const key = keyOf(sender, url);
      if (!key) return false;
      purge();
      drop(key);
      while (store.size && (store.size >= maxEntries || totalBytes + bytes.length > maxBytes)) {
        const oldest = store.keys().next();
        if (oldest.done) break;
        drop(oldest.value);
      }
      store.set(key, {
        bytes: bytes,
        tabId: sender.tab.id,
        at: now()
      });
      totalBytes += bytes.length;
      return true;
    }

    function clearTab(tabId) {
      if (tabId == null) return 0;
      let n = 0;
      for (const pair of Array.from(store.entries())) {
        if (pair[1].tabId === tabId) { if (drop(pair[0])) n += 1; }
      }
      return n;
    }

    function clear() {
      store.clear();
      totalBytes = 0;
    }

    function stats() {
      purge();
      return {
        entries: store.size,
        totalBytes: totalBytes,
        maxBytes: maxBytes,
        maxEntries: maxEntries,
        ttlMs: ttlMs
      };
    }

    return { canScope, scopeOf, get, set, clearTab, clear, stats };
  }

  KH.PdfByteCache = create();
  KH.PdfByteCache.create = create;
})();
