/* tests/specs/u2020-ui-a11y.test.js — 2.0.20 · UI 体检批次 A/B 的防回退门禁
 * ----------------------------------------------------------------------------
 * 来源：UI/UX 体检（_stage/ui-audit/UI体检与优化建议.md），用户 2026-11-29「分批做吧」。
 *
 * 批次 A（纯 CSS/令牌）：
 *   · 深色主题主按钮 = 蓝底白字 2.91:1 ⇒ 改用独立令牌 --btn-solid-*（深色蓝底深字 6.50）；
 *   · 键盘焦点环统一成 2px --brand（原来深色主题上是近黑环，等于看不见）；
 *   · 24px 触区下限（WCAG 2.2 AA 2.5.8）。
 * 批次 B（DOM 小改）：
 *   · 空库不再「还没有关键词」说两遍：表体不写占位行 + 分页条整条隐藏；
 *   · 页头三层说明收敛成一句；
 *   · 筛选控件补可访问名称（原本只有 placeholder / title）。
 *
 * 真机观感由 e2e/ui.test.js 覆盖；这里锁结构、令牌与文案，防止后续改动悄悄改回去。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const tokens = read('src/ui/tokens.css');
  const components = read('src/ui/components/components.css');
  const table = read('src/ui/components/data-table.js');
  const optionsHtml = read('options/options.html');
  const optionsJs = read('options/options.js');

  /* ================= 批次 A · 深色主按钮对比 ================= */

  suite('2.0.20 · 批次 A：深色主按钮用独立令牌');

  await test('浅色与深色各定义一套 --btn-solid-bg / -hover / -ink', () => {
    const light = tokens.slice(0, tokens.indexOf('data-kh-theme="dark"'));
    const dark = tokens.slice(tokens.indexOf('data-kh-theme="dark"'));
    for (const blk of [light, dark]) {
      truthy(/--btn-solid-bg:\s*#[0-9a-f]{6}/i.test(blk), '缺 --btn-solid-bg');
      truthy(/--btn-solid-bg-hover:\s*#[0-9a-f]{6}/i.test(blk), '缺 --btn-solid-bg-hover');
      truthy(/--btn-solid-ink:\s*#[0-9a-f]{6}/i.test(blk), '缺 --btn-solid-ink');
    }
    /* 深色必须换成深字，否则蓝底白字仍然只有 2.91:1 */
    truthy(/--btn-solid-ink:\s*#0d1117/i.test(dark), '深色主题的按钮字色应为深色（#0d1117）');
  });

  await test('主按钮与弹窗头部不再直接压 --brand', () => {
    truthy(/\.kh-btn-primary\s*\{[^}]*-solid-bg/.test(components) || /background:\s*var\(--btn-solid-bg\)/.test(components), '.kh-btn-primary 应使用 --btn-solid-bg');
    const popup = read('popup/popup.css');
    falsy(/\.kh-pop-head\s*\{[^}]*background:\s*var\(--brand\)/.test(popup), '.kh-pop-head 不该再用 --brand 直接铺底');
  });

  /* ================= 批次 A · 焦点环 ================= */

  await test('可聚焦控件有统一的 2px 焦点环，且输入类仍走边框高亮', () => {
    truthy(/focus-visible[\s,][^{]*\{[^}]*outline:\s*2px solid var\(--brand\)/.test(components), '缺统一焦点环规则');
    truthy(/\.kh-input:focus\s*\{[^}]*box-shadow/.test(components), '输入类应保留 border-color + box-shadow 的焦点表达');
  });

  /* ================= 批次 A · 触区下限 ================= */

  await test('24px 触区：小控件补到 24 起（侧栏版本链接 / 候选加号 / 列表比对选择）', () => {
    const css = read('options/options.css');
    truthy(/\.kh-sidebar-link\s*\{[^}]*padding:\s*5px 0/.test(css), '侧栏版本链接应补 5px 内边距');
    truthy(/\.kh-cand-add[^{]*\{[^}]*width:\s*24px/.test(components), '候选加号应 24×24');
    truthy(/height:\s*24px/.test(components.slice(components.indexOf('.kh-lrow-cmp-sel'), components.indexOf('.kh-lrow-cmp-sel') + 200)), '.kh-lrow-cmp-sel 高度应 24');
  });

  /* ================= 批次 B · 空态收敛 ================= */

  suite('2.0.20 · 批次 B：空态与可访问名称');

  await test('空库时表体不写占位行，分页条整条隐藏', () => {
    truthy(table.includes("if (o.emptyText === '') return;"), 'data-table 应支持 emptyText === \'\' 表示"表外自己给空态"');
    truthy(/pager\.hidden\s*=\s*rows\.length === 0/.test(table), '零行时分页条应隐藏');
    truthy(/\.kh-pager\[hidden\]\s*\{\s*display:\s*none/.test(components), '.kh-pager[hidden] 必须显式 display:none（flex 会压过默认的 [hidden]）');
    truthy(/emptyText:\s*total\s*\?\s*'没有符合筛选条件的关键词'\s*:\s*''/.test(optionsJs), '关键词页空库时不应再重复「还没有关键词」');
  });

  await test('关键词分区只剩一句说明（页头不再并排一条提示）', () => {
    const start = optionsHtml.indexOf('id="sec-keywords"');
    const seg = optionsHtml.slice(start, start + 1200);
    const lead = (seg.match(/class="kh-sec-lead"/g) || []).length;
    eq(lead, 1, '关键词分区里 .kh-sec-lead 应恰好 1 条，实际 ' + lead);
  });

  await test('筛选控件与表头复选框有可访问名称（不靠 placeholder / title）', () => {
    for (const [id, label] of [['kw-search', '搜索关键词'], ['kw-filter-group', '按分组筛选'], ['kw-filter-status', '按状态筛选'], ['kw-filter-axis', '按类型筛选'], ['kw-filter-sort', '排序方式']]) {
      const re = new RegExp('id="' + id + '"[^>]*aria-label="' + label + '"');
      truthy(re.test(optionsHtml), id + ' 应带 aria-label="' + label + '"');
    }
    truthy(table.includes("'aria-label': '全选本页'"), '表头全选复选框应带 aria-label');
  });
};
