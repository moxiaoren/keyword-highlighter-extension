/* tests/specs/pdf-queue.test.js — 2.0.19.28 · PDF 串行队列不该被排队时间判死
 * ----------------------------------------------------------------------------
 * 用户 m14106：「有的能抽到。有的不行。是不是 pdf 只能读一个文件？读完一个之后，后面的都是未抽取到。」
 * 根因：offscreen 的 pdfChain 串行 + 后台把「提交时刻」当计时起点 ⇒ 排队靠后的 PDF 还没轮到就被判超时。
 * 本用例钉住三件事：①解析进 worker（可 terminate）；②开始解析才计时；③单份超时不再连累后面。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
module.exports = async function run() {
  suite('PDF 串行队列与排队计时（2.0.19.28）');

  await test('★ 解析挪进 worker：可 terminate，单份卡死不再拖死队列', () => {
    const ocr = read('offscreen/ocr.js');
    truthy(ocr.indexOf("new Worker(chrome.runtime.getURL('offscreen/pdf.worker.js'))") >= 0, '要起专用解析线程');
    truthy(ocr.indexOf('const PDF_PARSE_MS = 90000;') >= 0, '单份解析要有硬上限');
    truthy(ocr.indexOf('dead.terminate();') >= 0, '到点要真的 terminate');
    truthy(ocr.indexOf("pdfErr('pdf-parse-timeout'") >= 0, '超时理由要能上屏');
    truthy(ocr.indexOf('let pdfChain = Promise.resolve();') >= 0, '串行链保留（一份一份解）');
    truthy(ocr.indexOf('if (!useWorker && (!P || typeof P.extractText') >= 0, '没有 Worker 时仍能退回主线程');
    truthy(fs.existsSync(path.join(root, 'offscreen/pdf.worker.js')), 'worker 文件要在包里');
    truthy(read('offscreen/pdf.worker.js').indexOf("importScripts('pdf-text.js')") >= 0, 'worker 复用同一份抽取器');
  });

  await test('★ 开始解析才计时：start + 心跳喂给后台', () => {
    const ocr = read('offscreen/ocr.js');
    truthy(ocr.indexOf("emitProgress({ job: 'pdf', requestId: rid, phase: 'start' })") >= 0, '轮到解析时先报 start');
    truthy(ocr.indexOf('const PDF_BEAT_MS = 5000;') >= 0, '解析期间要发心跳');
    truthy(ocr.indexOf("emitProgress({ job: 'pdf', requestId: rid, phase: 'parse', heartbeat: 1 })") >= 0, '心跳要带 requestId');
    const bg = read('background/ocr.js');
    truthy(bg.indexOf('const PDF_QUEUE_MS = 240000;') >= 0, '排队要单独给预算');
    truthy(bg.indexOf("if (job && job.kind === 'pdf') {") >= 0, 'PDF 走单独死线');
    truthy(bg.indexOf('if (!job.sawProgress) return Math.min(job.at + PDF_QUEUE_MS, job.at + JOB_ABS_MAX_MS);') >= 0, '没开始 ⇒ 只按排队预算');
    truthy(bg.indexOf('return (job.lastProgressAt || job.at) + NO_PROGRESS_MS;') >= 0, '开始后 ⇒ 按静默判死');
  });

  await test('★ 进度只给同 requestId 的 job 续命（别让别的 job 白蹭）', () => {
    const bg = read('background/ocr.js');
    truthy(bg.indexOf('const one = msg.requestId ? imageJobs.get(msg.requestId) : null;') >= 0, '带 requestId 的进度只认它自己');
    truthy(bg.indexOf('const touched = one ? [one] : Array.from(imageJobs.values());') >= 0, '不带 requestId 才是全局进度');
  });

  await test('★ 前端 PDF 等待上限与「排队+解析」对齐，且收口能区分 PDF', () => {
    const fe = read('src/features/img-ocr.js');
    truthy(fe.indexOf('const PDF_STALE_MS = 400000;') >= 0, '前端上限要覆盖 240s 排队 + 90s 解析');
    truthy(fe.indexOf("kind: isPdf ? 'pdf' : ''") >= 0, 'held 要记下这是 PDF');
    truthy(fe.indexOf("const staleMs = (rec.kind === 'pdf') ? PDF_STALE_MS : JOB_STALE_MS;") >= 0, 'PDF 与图片用不同阈值');
  });

  await test('★ 换页后旧页排队任务立即取消；当前在跑的任务直接中止，由后台回收避免挡住新页', () => {
    const ocr = read('offscreen/ocr.js');
    /* PDF：显式串行队列，旧页排队任务摘除即回 cancelled；在跑的那份中止 fetch / 解析 Worker，不再做完才丢。 */
    truthy(ocr.indexOf('const pdfQueue = [];') >= 0, 'PDF 要进可取消的显式队列');
    truthy(/function cancelPdfForTab\(tabId, pageId\) \{[\s\S]*?pdfQueue\.splice\(i, 1\);[\s\S]*?failPdfEntry\(e, pdfCancelledErr\(\)\);[\s\S]*?dropRunningPdf\(pdfCurrent\)/.test(ocr),
      'OCR_CANCEL 要按 pageId 摘掉旧页排队的 PDF 并立即回 cancelled，在跑的那份直接中止');
    truthy(/function dropRunningPdf\(entry\) \{[\s\S]*?entry\.abortFetch\(\)[\s\S]*?entry\.abortParse\(\)/.test(ocr),
      '在跑的 PDF 要中止 fetch 与解析 Worker，不能继续占串行队列');
    eq(ocr.indexOf('PDF_DROP'), -1, '不再保留“做完再丢弃”的旧队列标记');
    truthy(/enqueuePdf\(msg\);\s*return settle\(Promise\.resolve\(\{ queued:/.test(ocr), 'PDF 入队即回执，后台不把解析耗时当作提交响应');
    truthy(/if \(msg\.type === MSG\.OCR_CANCEL\) \{[\s\S]*?cancelled \+= cancelPdfForTab\(msg\.tabId, msg\.pageId\);/.test(ocr),
      'OCR_CANCEL 必须真正撤 PDF 队列（旧实现只撤图片队列）');
    /* 图片：换页取消摘掉排队中的，同时把正在跑的旧页图片标 ABORTED，让它在检查点收口。 */
    const tabFn = ocr.slice(ocr.indexOf('function cancelForTab(tabId, pageId) {'), ocr.indexOf('function cancelForRequest(requestId) {'));
    truthy(tabFn.indexOf('ABORTED.add(currentJob.requestId)') >= 0, '换页取消必须把正在处理的旧页图片标中止，不能让它继续跑完');
    truthy(tabFn.indexOf('queue.splice(i, 1)') >= 0, '换页取消仍要摘掉还没开跑的旧页图片');
    truthy(/const before = currentJob;[\s\S]*?activeRequestId:/.test(ocr), 'OCR_CANCEL 要回报在主线程收口前实际被中止的 activeRequestId');
    truthy(ocr.indexOf('let pdfChain = Promise.resolve();') >= 0, '保留 pdfChain 诊断/兼容锚点');
  });
};
