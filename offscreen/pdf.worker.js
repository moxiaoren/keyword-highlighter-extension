/* offscreen/pdf.worker.js — 2.0.19.28 · PDF 抽取 worker
 * ----------------------------------------------------------------------------
 * 为什么要有这一层：`KHPdfText.extractText` 是**同步**的。一旦某个畸形 PDF 让它转不出来，
 * 卡住的是 offscreen 主线程 —— 连同 `pdfChain` 里后面排队的 PDF 一起卡死。用户看到的就是
 * 「第一份读到了，后面的全是未抽取到」（m14106 定位：串行队列 + 排队时间被算进 120s 硬顶）。
 * 放进 worker 之后：主线程可以按 PDF_PARSE_MS 到点 terminate()，队列继续处理下一份。
 */
'use strict';

importScripts('pdf-text.js');

self.onmessage = function (e) {
  const d = (e && e.data) || {};
  if (d.type !== 'extract') return;
  const P = self.KHPdfText;
  if (!P || typeof P.extractText !== 'function') {
    self.postMessage({ id: d.id, ok: false, code: 'pdf-engine-missing', error: 'PDF 解析模块没加载' });
    return;
  }
  Promise.resolve()
    .then(function () { return P.extractText(new Uint8Array(d.buf)); })
    .then(function (out) { self.postMessage({ id: d.id, ok: true, out: out || {} }); })
    .catch(function (err) {
      self.postMessage({
        id: d.id, ok: false,
        code: (err && err.code) || 'pdf-extract-failed',
        error: String((err && err.message) || err)
      });
    });
};
