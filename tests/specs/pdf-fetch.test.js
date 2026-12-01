/* ============================================================================
 * tests/specs/pdf-fetch.test.js · 2.0.19.22 · PDF 取字节链路与诊断
 * ----------------------------------------------------------------------------
 * 用户报「大图里能选中复制，卡片却说没抽到文字」。根因不在解析器，而在取字节：
 * 展示链路（background/service-worker.js 的 pdfBytes）带 credentials: 'include'，
 * 抽取链路（offscreen/ocr.js 的 extractPdf）原来没带 —— 登录态站点会拿到登录页。
 * 这组用例守三件事：两条链路凭据一致、非 PDF 字节单独报错、失败原因能显示出来。
 * ========================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');

module.exports = async function run() {
  suite('PDF 取字节与诊断（2.0.19.22）');
  {
    await test('★ 抽取链路的 fetch 与展示链路一致：都带 credentials', () => {
      const src = read('offscreen/ocr.js');
      truthy(src.indexOf("opts.credentials = 'include';") >= 0,
        'extractPdf 必须能带 credentials: include（否则登录态站点拿到的是登录页）');
      truthy(src.indexOf('buf = await grab(false);') >= 0, '2.0.19.23：先匿名取，别再一上来就带凭据');
      truthy(src.indexOf("head.indexOf('%PDF')") >= 0,
        '取回来先认文件头：不是 PDF 要单独报错，别让解析器对着 HTML 硬解');
      truthy(src.indexOf("'pdf-not-pdf'") >= 0, '要有可读的错误码 pdf-not-pdf');
      truthy(src.indexOf('stats: out.stats') >= 0, '回执要带解析器给的 stats（诊断）');
    });

    await test('★ 面板对「没取到正文」单独说话，并展示解析器自己的警告', () => {
      const note = read('src/features/important-note.js');
      truthy(note.indexOf('lbPdfLogin') >= 0, '取不到正文要有专门文案，不能混成“文件过大或超时”');
      truthy(note.indexOf("String(one.errorCode || '') === 'pdf-not-pdf'") >= 0, '按错误码分流');
      truthy(note.indexOf('it.warnings[0]') >= 0, '悬停要把解析器第一条警告显示出来');
      truthy(note.indexOf('one.warnings[0]') >= 0, '占位牌文字栏同样要显示');
      const copy = read('src/ui/ocr-copy.js');
      truthy(copy.indexOf('lbPdfLogin:') >= 0, '文案键必须落在 ocr-copy.js（单一真源）');
    });

    await test('★ img-ocr 把 stats 挂到条目上，供诊断使用', () => {
      const src = read('src/features/img-ocr.js');
      truthy(src.indexOf('it.stats = msg.stats') >= 0, 'PDF 条目要存 stats');
    });

    await test('★ 2.0.19.23：先匿名取、失败才带凭据；解析有超时护栏；有阶段进度', () => {
      const src = read('offscreen/ocr.js');
      /* 顺序必须是「先匿名」：2.0.19.22 一上来就 include，个别站点因此取不到 */
      const iAnon = src.indexOf('buf = await grab(false);');
      const iCred = src.indexOf('buf = await grab(true);');
      truthy(iAnon >= 0 && iCred >= 0 && iAnon < iCred, '先匿名取，401/403 或非 PDF 才带凭据重试');
      truthy(src.indexOf('const hasPdfHead = (b) =>') >= 0, '文件头判定要收成一个函数（两处都用）');
      truthy(src.indexOf('const PDF_PARSE_MS = 60000;') >= 0, '解析要有护栏（2.0.19.26：30s→60s，内置与 pdf.js 各占一次）');
      truthy(src.indexOf("'pdf-parse-timeout'") >= 0, '超时要给可读错误码');
      truthy(src.indexOf("emitProgress({ job: 'pdf', requestId: msg.requestId, phase: 'fetch' })") >= 0, '取文件阶段要发进度');
      truthy(src.indexOf("emitProgress({ job: 'pdf', requestId: msg.requestId, phase: 'parse'") >= 0, '解析阶段要发进度');
      const bg = read('background/ocr.js');
      truthy(bg.indexOf("msg.job === 'pdf' && msg.requestId") >= 0, '后台要把 PDF 进度回投给发起那一帧');
      const front = read('src/features/img-ocr.js');
      truthy(front.indexOf('it.phase = String(msg.phase') >= 0, '内容脚本要把阶段记到条目上');
      const note = read('src/features/important-note.js');
      truthy(note.indexOf('V.lbPdfFetching') >= 0 && note.indexOf('V.lbPdfParsing') >= 0, '面板要按阶段换提示语');
      const copy = read('src/ui/ocr-copy.js');
      truthy(copy.indexOf('lbPdfFetching:') >= 0 && copy.indexOf('lbPdfParsing:') >= 0, '两条阶段文案要有键');
    });
  }
};
