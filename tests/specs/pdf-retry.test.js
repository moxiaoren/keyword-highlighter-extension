/* tests/specs/pdf-retry.test.js — 2.0.19.27 · PDF 读取链路回退 + 失败原因与重试
 * ----------------------------------------------------------------------------
 * 用户 m13230：「还是长时间读取，然后说超时。要不这个小模块先回退到方案a之前的版本。
 * 之前版本只是部分读不出。然后再排查原因。」
 * 回退口径（2.0.19.21 = 方案 A 之前）：匿名取文件、只跑内置抽取器、不校验 %PDF 头、
 * 不做分段与整份兜底、不发阶段进度、不加载 pdf.js。
 * 保留：2.0.19.26 的「失败原因单独成表 + 卡片/灯箱可重试」——它只显示结果，不改读取方式。
 * 2.0.32 起：空文本（扫描件/无文字层）重新引入本地 pdf.js 渲染 + 现有 OCR 引擎的回退；
 * 文本型 PDF 仍走内置抽取器，回退只在文字层为空时触发；空文本读完后也可在灯箱里手动「重试」。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
module.exports = async function run() {
suite('PDF 失败原因与重试（2.0.19.27）');

await test('★ 失败原因单独成表：noteFail 管时刻、noteFailWhy 管原因，且都有上限', () => {
  const src = read('src/features/img-ocr.js');
  truthy(src.indexOf('const failWhy = new Map();') >= 0, '要有失败原因表');
  truthy(src.indexOf('function noteFailWhy(src, code, error) {') >= 0, '原因要走独立写入函数');
  truthy(src.indexOf('function forgetFail(src) {') >= 0, '重试前要能整条清掉');
  truthy(src.indexOf("noteFailWhy(rec.src, 'timeout', '识别引擎长时间没有回应（已超时）')") >= 0, '超时收口也要记原因');
  truthy(src.indexOf('noteFailWhy(it.src, it.errorCode, it.error);') >= 0, '失败回执的原因要落表');
  truthy(/while \(failWhy\.size > FAIL_MAX\)/.test(src), '原因表也要有硬上限，别只进不出');
});

await test('★ failOf/retry 导出给面板用，且重试不会把自己卡在备忘里', () => {
  const src = read('src/features/img-ocr.js');
  truthy(src.indexOf('failOf(src) {') >= 0, '面板要能查到真实原因');
  truthy(src.indexOf('retry(src) {') >= 0, '面板要能触发重试');
  truthy(src.indexOf('retryLater: !!at && (Date.now() - at) < FAIL_MEMO_MS') >= 0, '要告诉面板是否仍在冷却期');
  truthy(src.indexOf('forgetFail(String(src));') >= 0, '重试要按原样 src 与规范化 src 各清一次');
  truthy(src.indexOf("if (it.state !== 'fail' && it.state !== 'blocked' && !emptyPdf) continue;") >= 0, '失败/取不到字节的照旧可重试，空文本扫描件 PDF 也允许手动重试');
  truthy(src.indexOf('if (it.kind === \'pdf\') it.forceOcr = true;') >= 0, '重试扫描件要强制走一次本地渲染 + OCR（不受自动 OCR 开关限制）');
  truthy(src.indexOf('if (n) { notify(); pump(); }') >= 0, '重置后要通知面板并重新排队');
});

await test('★ 卡片说真实原因、灯箱给「重试」按钮', () => {
  const note = read('src/features/important-note.js');
  truthy(note.indexOf('function failWhyOf(it) {') >= 0, '要有统一的「为什么失败」查询');
  truthy(note.indexOf("if (raw && raw !== 'retry-later') return raw;") >= 0, 'retry-later 不算原因，要回查 failOf');
  truthy(note.indexOf("typeof F.failOf === 'function'") >= 0, '走 ImgOcr.failOf');
  truthy(note.indexOf('const why = failWhyOf(it);') >= 0, '图片与 PDF 两个状态函数都要用它');
  truthy(note.indexOf('data-kh-lb-retry="1" hidden') >= 0, '侧栏要有默认隐藏的重试按钮');
  truthy(note.indexOf("if (F && typeof F.retry === 'function') F.retry(rs);") >= 0, '点重试要真的调用 ImgOcr.retry');
  truthy(note.indexOf('sideRetry.hidden = !(isPdf && !full && cur && cur.retrySrc);') >= 0, '只有这份 PDF 上次失败且没有正文时才出现');
  truthy(note.indexOf("retrySrc: pRetry ? ps : ''") >= 0, '失败态要带进灯箱条目');
  truthy(note.indexOf('.kh-lb-side-abtn[hidden] { display: none !important; }') >= 0, 'hidden 不能被 flex 覆盖');
});

await test('★ 文案键齐全（UI 里不许写死中文）', () => {
  const copy = read('src/ui/ocr-copy.js');
  truthy(copy.indexOf("retryTip: '10 分钟内不会自动重试") >= 0, '卡片要说出「能怎么办」');
  truthy(copy.indexOf("lbRetry: '重试',") >= 0);
  truthy(copy.indexOf('lbRetryTip:') >= 0);
  truthy(read('src/features/important-note.js').indexOf('KH.OcrCopy.VIEW.lbRetry') >= 0, '灯箱按钮文案必须取真源');
});

await test('★ 【2.0.32】空文本回退：内置 pdf.js 本地渲染 + 现有 OCR 引擎，文本型 PDF 不走这条', () => {
  const ocr = read('offscreen/ocr.js');
  truthy(ocr.indexOf('const PDF_FETCH_MS = 20000;') >= 0, '取文件回到 20s 一处超时');
  truthy(ocr.indexOf('self.pdfjsLib') >= 0, '空文本回退走本地 pdf.js 渲染');
  truthy(ocr.indexOf('async function pdfOcrPages(') >= 0, '要有渲染 + OCR 回退（用扩展现有的识别引擎）');
  truthy(ocr.indexOf('const PDF_PARSE_MS = 90000;') >= 0, '2.0.19.28：解析上限挪进 worker 那一层');
  eq(ocr.indexOf('withTimeout'), -1, 'withTimeout 已移除');
  eq(ocr.indexOf('%PDF'), -1, '%PDF 头校验已移除');
  eq(ocr.indexOf("credentials: 'include'"), -1, '取 PDF 不再一上来带凭据');
  truthy(read('offscreen/ocr.html').indexOf('pdf.min.js') >= 0, 'offscreen 加载内置 pdf.js（只在空文本时才会用到）');
  truthy(read('src/features/img-ocr.js').indexOf('const PDF_STALE_MS = 400000;') >= 0, '2.0.19.28：PDF 前端上限对齐排队+解析');
  truthy(read('scripts/package.js').indexOf('const SIZE_TOTAL_MAX = 26 * 1024 * 1024;') >= 0, '体积预算 26 MB（含内置 pdf.js，见 RELEASE.md）');
  truthy(fs.existsSync(path.join(root, 'vendor/pdfjs/pdf.min.js')), 'vendor/pdfjs 随 2.0.32 回退内置');
  truthy(fs.existsSync(path.join(root, 'vendor/pdfjs/pdf.worker.min.js')), '渲染 worker 也跟着打包');
  /* 回退只在空文本时触发：加密 / 非 PDF 不进入，文本型 PDF 仍走自研抽取器，口径与性能不变 */
  truthy(ocr.indexOf("const eligible = reason !== 'encrypted' && reason !== 'not-pdf';") >= 0, '加密 / 非 PDF 不进入 OCR 回退');
  truthy(/if \(!text\.trim\(\)\) \{[\s\S]*?pdfOcrPages\(buf, msg, entry\)/.test(ocr), '只有文字层为空才触发本地 OCR');
  truthy(read('src/core/config.js').indexOf('pdfAutoOcr: true') >= 0, '自动 OCR 默认开启（唯一真源在 config defaults）');
});
};
