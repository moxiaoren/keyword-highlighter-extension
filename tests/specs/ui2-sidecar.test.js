/* tests/specs/ui2-sidecar.test.js — UI 体检第三批：证书来源格自适应侧栏（2.0.23.6） */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const { KH } = require('../bootstrap');
const F = KH.Fetch;

/** 与真实抓取入表相同的图片来源占位与自动行形状。 */
const ph = (s) => '\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书')
  + '|' + encodeURIComponent(s) + '\u0001ENDIMG\u0001';
const parent = (src) => ({ label: '截图', rows: [[{ t: '见图' + ph(src) }]], opt: null, ocr: false });
const row = (src, label, value) => ({
  label, rows: [[{ t: value }]], opt: null, ocr: true, auto: true, sourceSrc: src
});

suite('UI 体检第三批 · 证书摘要自适应侧栏（2.0.23.6）');

module.exports = async function run() {
await test('普通值格不套 kh-auto-sidecar；只有带自动识别子项的来源格才包一层', () => {
  const plain = F.rowsToTableHtml([{ label: '软件全名', rows: [[{ t: '临时工日结兼职' }]], opt: null, ocr: false }]);
  falsy(plain.indexOf('kh-auto-sidecar') >= 0, '普通文字格 DOM 不得改变：' + plain);
  truthy(plain.indexOf('<td colspan="2">临时工日结兼职</td>') >= 0, '普通值仍直接位于 td 内：' + plain);

  const src = 'https://img.example.com/app-cert.png';
  const auto = F.rowsToTableHtml([parent(src), row(src, '登记号', '2026SA0129087')]);
  truthy(auto.indexOf('<div class="kh-auto-sidecar">') >= 0, '来源证书格要有侧栏布局容器：' + auto);
  eq((auto.match(/class="kh-auto-sidecar"/g) || []).length, 1, '仅来源格包一层');
  const wrap = auto.indexOf('kh-auto-sidecar');
  const box = auto.indexOf('kh-auto-sidecar-main', wrap);
  const kids = auto.indexOf('kh-auto-kids', wrap);
  truthy(wrap >= 0 && box > wrap && kids > box, '缩略图主值区与自动识别容器必须在同一来源格，顺序为主值区在前：' + auto);
  truthy(auto.indexOf('</details></div></td>') >= 0, '收起容器与侧栏包装必须在 td 内正确闭合：' + auto);
});

test('PDF 证书的自动子项同样走侧栏容器；无匹配来源的顶层平铺行不误包', () => {
  const pdf = 'https://files.example.com/app-electronic-licence.pdf';
  const pdfPh = '\u0001KHPDF\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(pdf) + '\u0001ENDPDF\u0001';
  const html = F.rowsToTableHtml([
    { label: 'APP电子版权证书', rows: [[{ t: '证书' + pdfPh + '下载' }]], opt: null, ocr: false },
    row(pdf, '著作权人', '南京大耳狗科技有限公司')
  ]);
  truthy(html.indexOf('kh-auto-sidecar') >= 0 && html.indexOf('data-khpdf="' + pdf + '"') >= 0, 'PDF 来源也使用同一包装：' + html);
  const orphan = F.rowsToTableHtml([parent(pdf), row('https://other.example.com/cert.pdf', '登记号', '2026SA0129087')]);
  falsy(orphan.indexOf('kh-auto-sidecar') >= 0, '未归属而平铺成顶层行的自动值不能套来源格容器：' + orphan);
  truthy(orphan.indexOf('2026SA0129087') >= 0, '未归属识别值仍保留');
});

test('侧栏 CSS：只在面板内容宽 ≥318px（默认外宽 320）启用并排，窄宽保持上下排，不改字号或核验内容', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/features/important-note.js'), 'utf8');
  truthy(src.indexOf('.kh-auto-sidecar { min-width: 0; }') >= 0, '基础侧栏只提供可收缩约束，不改变布局');
  const at = src.indexOf('@container (min-width: 318px)');
  truthy(at >= 0, '并排阈值必须对齐默认 320px 外宽扣掉左右边框后的内容宽 318px');
  const block = src.slice(at, src.indexOf('\n    }', at) + 6);
  truthy(block.indexOf('.kh-auto-sidecar { display: flex') >= 0, '宽面板来源格横向排列缩略图与摘要');
  truthy(block.indexOf('.kh-auto-sidecar > .kh-auto-sidecar-main') >= 0, '缩略图主值区（图片/链接/裁切盒统一）可收缩');
  truthy(block.indexOf('.kh-auto-sidecar > .kh-auto-kids') >= 0 && block.indexOf('align-self: center') >= 0, '自动识别摘要右侧垂直居中，不靠再缩字号硬塞');
  falsy(/font-size\s*:|line-height\s*:/.test(block), '侧栏规则不得偷偷缩小字号或行高');
  const outside = src.indexOf('.kh-auto-sidecar { min-width: 0; }');
  truthy(outside >= 0 && outside < at, '并排规则只存在于 318px 内容容器查询中');
});
};
