/* tests/specs/pdf-retry.test.js — 2.0.19.26 · PDF「读不出文字（retry-later）」修复
 * ----------------------------------------------------------------------------
 * 用户 m13012：「pdf还是存在问题：这份 PDF读不出文字（retry-later）」。
 * 根因（两条都不是猜的）：
 *   ① `retry-later` 是「10 分钟内失败过、本轮不再重排」的标记，被当成了失败原因上屏；
 *      真实错误（403 / 超时 / pdf.js 没加载）在条目重建时丢了；
 *   ② pdf.js 逐页解析**全程不发进度**，后台「有进度后 60s 静默即判死」会杀掉正在正常解析的
 *      PDF；且「取 20s + 内置 30s + pdf.js 30s = 80s」> 外层 PDF_JOB_MS(75s)，三段之和超顶。
 * 本组用例守：原因留得住、能手动重试、解析有逐页心跳、各段时限自洽。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
module.exports = async function run() {
suite('PDF 失败原因与重试（2.0.19.26）');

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
  truthy(src.indexOf("if (it.state !== 'fail' && it.state !== 'blocked') continue;") >= 0, '只重置失败/取不到字节的条目');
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

await test('★ pdf.js 逐页心跳：解析期间后台看门狗必须看得到进度', () => {
  const src = read('offscreen/ocr.js');
  truthy(src.indexOf('async function pdfjsExtract(buf, onPage) {') >= 0, '解析函数要能回报页进度');
  truthy(src.indexOf("if (typeof onPage === 'function') onPage(i, upto);") >= 0, '每页回调一次');
  truthy(src.indexOf("withTimeout(pdfjsExtract(buf, beat), PDF_PARSE_MS, 'pdfjs-timeout')") >= 0, '调用处必须把心跳传进去');
  truthy(src.indexOf("phase: 'parse', engine: 'pdfjs', page: i, pages: total") >= 0, '心跳要带页码（能看出在推进）');
  truthy(src.indexOf('if (i !== total && now - lastBeat < 1000) return;') >= 0, '最多每秒一条，别把消息通道刷爆');
  truthy(src.indexOf('heartbeat: 1') >= 0, '内置抽取器同步跑的时候也要补心跳');
  truthy(src.indexOf('}, 5000);') >= 0, '心跳间隔 5s（后台 60s 才判死，留足余量）');
});

await test('★ 时限自洽：三段之和 < 外层兜底 < 内容脚本等待上限', () => {
  const src = read('offscreen/ocr.js');
  truthy(src.indexOf('const PDF_FETCH_MS = 30000;') >= 0, '取文件 30s');
  truthy(src.indexOf('const PDF_PARSE_MS = 60000;') >= 0, '单段解析 60s');
  truthy(src.indexOf('const PDF_JOB_MS = 180000;') >= 0, '外层兜底 180s');
  const m = read('src/features/img-ocr.js').match(/const PDF_STALE_MS = (\d+);/);
  eq(m && m[1], '210000', '内容脚本等待上限 210s');
  truthy(30000 + 60000 * 2 <= 180000, '取 + 内置 + pdf.js 三段之和必须装进外层兜底');
  truthy(180000 < 210000, '外层兜底必须先于内容脚本判死');
});
};
