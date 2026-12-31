/* tests/specs/ocr-engine-gate.test.js — 2.0.32 · 扫描件 OCR 链路卡死修复
 * ----------------------------------------------------------------------------
 * 2026-12-31 用户反馈：电子版权证书 PDF 插队提取文字，导致整条链路卡住。
 * 三处根因与对应契约：
 *   ① 证书优先误伤 PDF：内容侧 priority 只给非 PDF；离屏 PDF 队列一律 FIFO；
 *   ② 图片 runJob 与 PDF 扫描件 OCR 共用一套引擎却无互斥：共享引擎闸门，PDF 按页拿、页间释放，
 *      图片任务全程持有，证书图片在等待闸门时可排到普通等待者前；
 *   ③ 60s 空闲销毁定时器可能销毁正在 recognize 的会话：只在引擎空闲时才 arm；
 *      识别超时（底层 recognize 不取消）后退役被污染的引擎，不让下一个任务撞上旧会话。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, truthy, falsy } = H;
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\n)\s*\/\/[^\n]*/g, '$1');

module.exports = async function run() {
  const off = strip(read('offscreen/ocr.js'));
  const img = strip(read('src/features/img-ocr.js'));

  suite('2.0.32 扫描件 PDF 链路不卡死');

      await test('★ 共享引擎闸门：图片任务全程持有，PDF 扫描件按页获取并在页间释放', () => {
        truthy(/let engineBusy = false;/.test(off), '必须有全局引擎占用标记');
        truthy(/const engineWaiters = \[\];/.test(off), '必须有等待队列');
        truthy(/async function acquireEngine\(priority\)/.test(off), '必须有可带优先级的获取函数');
        truthy(/function releaseEngine\(\)/.test(off), '必须有释放函数');
        truthy(/await acquireEngine\(!!job\.priority\);/.test(off),
          '图片 drain() 每条 runJob 前要拿闸门（证书图片可带 priority 插到等待者前面）');
        truthy(/await acquireEngine\(false\);/.test(off), 'PDF 扫描件页识别前要拿闸门（普通排队）');
        const pdf = off.slice(off.indexOf('async function pdfOcrPages'));
        const body = pdf.slice(0, pdf.indexOf('/* ---------------- 消息 ---------------- */'));
        truthy(/for \(let i = 1; i <= pages; i\+\+\)/.test(body), 'pdfOcrPages 仍逐页处理');
        truthy(/await acquireEngine\(false\);/.test(body), 'PDF 扫描件在页循环内按页拿闸门');
        truthy(/releaseEngine\(\);/.test(body), 'PDF 扫描件每页识别后要释放闸门，不能整份独占');
        falsy(/const plan = await chooseEngine\(msg && msg\.engine\);\s*\n\s*if \(!plan \|\| plan\.fail\)/.test(body.slice(0, body.indexOf('for (let i = 1'))),
          '引擎选择必须移进每页闸门内：等待期间引擎可能被图片任务重建，不能跨页缓存旧 svc');
      });

      await test('★ 空闲销毁只在引擎空闲时生效，不会在 PDF 长 OCR 中途销毁正在用的会话', () => {
        truthy(/if \(engineBusy\) return;\s*\n\s*engine\.timer = setTimeout\(\(\) => \{ if \(!engineBusy\) destroyEngine\(\); \}, IDLE_MS\);/.test(off),
          'tesseract 空闲定时器必须只在空闲时 arm 且回调再查一次占用');
        truthy(/if \(engineBusy\) return;\s*\n\s*ppocr\.timer = setTimeout\(\(\) => \{ if \(!engineBusy\) destroyPpocr\(\); \}, IDLE_MS\);/.test(off),
          'PP-OCR 空闲定时器必须只在空闲时 arm 且回调再查一次占用');
        truthy(/Date\.now\(\) - ppocrLastUseAt > IDLE_MS/.test(off),
          '用前判超龄的第二通道仍要在（移到 acquireEngine 里、独占闸门后执行）');
      });

      await test('★ 识别超时后退役被污染的引擎，避免底层残留 recognize 与下一个任务并发同一 wasm session', () => {
        truthy(/e\.code = 'timeout';/.test(off), 'timeout() 抛出的错误必须带 code=timeout');
        truthy(/if \(e && e\.code === 'timeout'\) engineTainted = true;/.test(off),
          '识别超时必须标记引擎被污染');
        truthy(/async function retireEngines\(\)/.test(off), '必须有退役重建函数');
        truthy(/await retireEngines\(\)/.test(off), '图片任务收口与 PDF 页收口都要退役被污染的引擎');
        truthy(/Promise\.race\(\[p, new Promise\(\(r\) => setTimeout\(r, 3000\)\)\]\)/.test(off),
          '退役销毁最多等 3s：旧会话即使还挂着也不能卡死队列');
      });

      await test('★ 证书优先只给图片：PDF 内容侧不带 priority、离屏 PDF 队列严格 FIFO、certRank 对 PDF 返回普通档', () => {
        truthy(/const priority = entry\.kind !== 'pdf' && certRank\(entry\) === 0;/.test(img),
          '内容侧提交：只有非 PDF 的证书条目才 priority');
        truthy(/if \(it && it\.kind === 'pdf'\) return 1;/.test(img),
          'certRank：PDF 不参与证书插队，保持建表顺序');
        truthy(/pdfQueue\.push\(entry\);/.test(off), '离屏 PDF 队列必须 FIFO push');
        falsy(/pdfQueue\.unshift\(entry\)/.test(off), '离屏 PDF 队列不许再 unshift 插队');
      });

      await test('★ 解析 Worker 必须收到真正的副本：transfer 不能把扫描件回退还要用的原始 buf 分离', () => {
        const body = off.slice(off.indexOf('function pdfParseInWorker'), off.indexOf('async function extractPdf'));
        truthy(/const view = new Uint8Array\(buf\);/.test(body), '先从原 buf 取视图');
        truthy(/const copy = new Uint8Array\(view\.length\);/.test(body), '必须另分配一份独立内存（new Uint8Array(buf) 只是视图）');
        truthy(/copy\.set\(view\);/.test(body), '把原字节拷进副本');
        truthy(/w\.postMessage\(\{ type: 'extract', id: id, buf: copy\.buffer \}, \[copy\.buffer\]\)/.test(body),
          'transfer 的必须是副本的 buffer');
        falsy(/const copy = new Uint8Array\(buf\);\s*\n\s*w\.postMessage\(/.test(body), '不许直接把原 buffer 的视图 postMessage 转移（会 detach 原 buf）');
      });

      await test('★ pdf.js 渲染不能依赖 rAF：离屏文档是隐藏页，rAF 不触发，必须用 intent:print 走微任务调度', () => {
        truthy(/page\.render\(\{ canvasContext: ctx, viewport: vp, intent: 'print' \}\)\.promise/.test(off),
          'page.render 必须传 intent:print（pdf.js 内部 PRINT 意图 useRequestAnimationFrame=false）');
      });
};
