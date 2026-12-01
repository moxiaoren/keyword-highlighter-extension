/* ============================================================================
 * tests/specs/pdfjs.test.js · 2.0.19.24 · 方案 B：pdf.js 本地解析 PDF
 * ----------------------------------------------------------------------------
 * 用户 m12373：「还是一直卡在正在读取。按方案 b 开工吧。注意解析是本地，
 * 不要出现信息泄露问题。」m12414：「a 方案版本开始全都卡在读取中。」
 * 这组用例守四件事：
 *   ① 库与字库随扩展发布、不引任何 CDN，worker 与 cmaps 都走扩展内地址；
 *   ② 内置抽取器没字（或只出乱码）时才启用 pdf.js，并且有总时限，一定会回执；
 *   ③ pdf.js 读不出的 CID 字体必须清洗成空，不能把乱码当结果上屏；
 *   ④ 前端对 PDF 的等待上限比图片短得多，别让用户干等 5 分钟。
 * ========================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const sizeOf = (p) => fs.statSync(path.join(root, p)).size;

/* 从源码里抠出一个函数（按花括号配对），用于验证 shipped 逻辑本身，而不是复制一份。 */
function fnFrom(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return '';
  let depth = 0;
  for (let k = src.indexOf('{', i); k < src.length; k += 1) {
    if (src[k] === '{') depth += 1;
    else if (src[k] === '}') { depth -= 1; if (!depth) return src.slice(i, k + 1); }
  }
  return '';
}

module.exports = async function run() {
  suite('PDF 方案 B：pdf.js 本地解析（2.0.19.24）');
  {
    await test('★ pdf.js 与字库都在 vendor 里，随扩展发布', () => {
      truthy(fs.existsSync(path.join(root, 'vendor/pdfjs/pdf.min.js')), '主库要随包发出');
      truthy(fs.existsSync(path.join(root, 'vendor/pdfjs/pdf.worker.min.js')), 'worker 要随包发出');
      truthy(fs.existsSync(path.join(root, 'vendor/pdfjs/LICENSE')), '许可证要一起带上');
      truthy(sizeOf('vendor/pdfjs/pdf.min.js') > 250 * 1024, '主库体积不对（可能被截断）');
      truthy(sizeOf('vendor/pdfjs/pdf.worker.min.js') > 800 * 1024, 'worker 体积不对（可能被截断）');
      const cmaps = fs.readdirSync(path.join(root, 'vendor/pdfjs/cmaps')).filter((f) => /\.bcmap$/.test(f));
      truthy(cmaps.length > 100, 'CJK 字库不能少（否则中文 PDF 全废），实际 ' + cmaps.length + ' 个');
    });

    await test('★ 全部用扩展内地址：不引 CDN、不用远程 worker', () => {
      const src = read('offscreen/ocr.js');
      truthy(src.indexOf("chrome.runtime.getURL(PDFJS_DIR + 'pdf.worker.min.js')") >= 0, 'worker 必须走扩展内 URL');
      truthy(src.indexOf("chrome.runtime.getURL(PDFJS_DIR + 'cmaps/')") >= 0, 'cmaps 必须走扩展内 URL');
      truthy(src.indexOf("const PDFJS_DIR = 'vendor/pdfjs/';") >= 0, '目录常量要写成扩展内相对路径');
      /* 只看 pdf.js 这一段：文件别处的 tesseract 注释里本来就提到过 jsDelivr，不能误判 */
      const block = src.slice(src.indexOf("const PDFJS_DIR = 'vendor/pdfjs/';"), src.indexOf('function needPdfJs('));
      truthy(block.length > 400, '没找到 pdf.js 接入段（断言失效）');
      /* 只认真正的地址：注释里写「不引 CDN」这种话不算违规 */
      falsy(/https?:\/\/|\bjsdelivr|\bunpkg\.com|\bcdnjs\./i.test(block), 'pdf.js 接入段里不许出现任何外网地址');
      truthy(src.indexOf('isEvalSupported: false') >= 0, '关掉 eval 拼函数');
      falsy(/useWorkerFetch:\s*true/.test(src), '不许让 worker 自己去抓资源');
      const html = read('offscreen/ocr.html');
      const iLib = html.indexOf('../vendor/pdfjs/pdf.min.js');
      const iTxt = html.indexOf('src="pdf-text.js"');
      const iOcr = html.indexOf('src="ocr.js"');
      truthy(iLib >= 0, 'ocr.html 要加载本地 pdf.js');
      truthy(iLib < iTxt && iTxt < iOcr, '顺序必须是 pdf.js → pdf-text → ocr.js');
    });

    await test('★ 清洗：CID 无 ToUnicode 的码位不能当文字上屏', () => {
      const src = read('offscreen/ocr.js');
      const fns = new Function(fnFrom(src, 'cleanPdfjsLine') + fnFrom(src, 'hasReadableText') +
        ' return { cleanPdfjsLine: cleanPdfjsLine, hasReadableText: hasReadableText };')();
      const cid = '\u0000\u0001\u0000\u0002\u0000\u0003';
      eq(fns.cleanPdfjsLine(cid), '', '控制字符必须被清空，否则界面上是乱码方块');
      falsy(fns.hasReadableText(fns.cleanPdfjsLine(cid)), '清完没字就不能算读到了');
      eq(fns.cleanPdfjsLine('  合规声明 第 3 条  '), '合规声明 第 3 条', '正常中文要保留并去掉首尾空白');
      truthy(fns.hasReadableText('合规声明'), '汉字要算可读');
      truthy(fns.hasReadableText('Clause 3'), '拉丁字母要算可读');
      truthy(src.indexOf("parts.map(cleanPdfjsLine).filter((s) => s && hasReadableText(s))") >= 0,
        'pdf.js 抽出来的行必须过清洗');
    });

    await test('★ 只在没读出字时才启用 pdf.js，且回执字段跟着实际引擎走', () => {
      const src = read('offscreen/ocr.js');
      truthy(src.indexOf('function needPdfJs(text, reason)') >= 0, '要有触发条件函数');
      const fns = new Function(fnFrom(src, 'needPdfJs') + ' return needPdfJs;')();
      falsy(fns('合规声明', ''), '内置抽取器真读到了就别再跑一遍');
      truthy(fns('', ''), '一个字都没有 ⇒ 用 pdf.js');
      truthy(fns('乱码', 'unmapped'), 'unmapped ⇒ 用 pdf.js 再试');
      truthy(fns('部分', 'partial'), 'partial ⇒ 再试');
      truthy(fns('原文', 'encrypted'), 'encrypted ⇒ 再试（权限加密的 PDF 常见）');
      truthy(src.indexOf("viaOut = 'pdfjs';") >= 0, '回执要能标出这次是 pdf.js 读的');
      truthy(src.indexOf('via: viaOut, src, lines, text,') >= 0, 'via 不能写死成 pdf');
      truthy(src.indexOf('pages: pagesOut,') >= 0, '页数要跟着实际引擎走');
      truthy(src.indexOf('reason: reasonOut, chars: text.length,') >= 0, 'reason/chars 要按最终文本算');
      truthy(src.indexOf("reasonOut = 'image-only';") >= 0, 'pdf.js 也读不出、且没有 reason ⇒ 说明整页是图');
    });

    await test('★ 一定有回执：整份 PDF 兜死 180s，解析 60s，超时不挂在前端', () => {
      const src = read('offscreen/ocr.js');
      truthy(src.indexOf('const PDF_JOB_MS = 180000;') >= 0, '整份 PDF 要有总时限（2.0.19.26：75s 小于三段之和，已抬到 180s）');
      truthy(src.indexOf("withTimeout(pdfChain.then(() => extractPdf(msg)), PDF_JOB_MS, 'pdf-timeout')") >= 0,
        '取 + 解析必须被总时限包住（此前卡住就一直「正在读」）');
      truthy(src.indexOf("withTimeout(pdfjsExtract(buf, beat), PDF_PARSE_MS, 'pdfjs-timeout')") >= 0, 'pdf.js 单独也限时（2.0.19.26：同时传逐页心跳）');
      truthy(src.indexOf('.finally(() => { if (t) clearTimeout(t); })') >= 0, '成功路径要清掉定时器，别把文档钉住');
      const ocr = read('src/features/img-ocr.js');
      truthy(ocr.indexOf('const PDF_STALE_MS = 210000;') >= 0, '前端 PDF 等待上限要比图片短（2.0.19.26：90s→210s，给 pdf.js 兜底留余量）');
      truthy(ocr.indexOf("const staleMs = (rec.kind === 'pdf') ? PDF_STALE_MS : JOB_STALE_MS;") >= 0, '按条目类型选上限');
      truthy(ocr.indexOf("kind: isPdf ? 'pdf' : ''") >= 0, '在途记录要记住这是 PDF');
    });

    await test('★ 体积预算：内置 pdf.js 后解压约 23.9 MB，上限抬到 26 MB', () => {
      const src = read('scripts/package.js');
      truthy(src.indexOf('const SIZE_TOTAL_MAX = 26 * 1024 * 1024;') >= 0, '21 MB 装不下 pdf.js');
      truthy(src.indexOf('const SIZE_FILE_MAX = 15 * 1024 * 1024;') >= 0, '单文件上限不变');
    });
  }
};
