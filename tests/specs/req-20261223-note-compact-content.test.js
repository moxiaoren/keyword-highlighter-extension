/* tests/specs/req-20261223-note-compact-content.test.js — 重要笔记悬窗第三轮视觉收紧
 * 用户口径（2026-12-23）：
 *   1) 核验胶囊文字仍没垂直居中；
 *   2) 抓取进表的子模块属于“内容”，底色要白底（不再跟卡片纸色），红底卡片里也必须看得清；
 *   3) 卡片抬头继续压矮，抬头里的字号和图标也缩小。
 * 静态断言钉住关键样式，防后续改主题/压缩时把它们顺手改回去；真实几何与对比度在 e2e/content.test.js。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'src', 'features', 'important-note.js'), 'utf8');
const themeStart = src.indexOf('const PAPER_STYLE');
const ruleOf = (sel, from) => {
  const i = src.indexOf(sel + ' {', from || 0);
  if (i < 0) return '';
  const j = src.indexOf('}', i);
  return src.slice(i, j + 1);
};

module.exports = async function run() {
  suite('2026-12-23 · 重要笔记悬窗：内容面色、核验胶囊居中、抬头再收紧');

  test('★ 抓取进表子模块改用独立内容面色：浅色白底深字、暗色深底浅字', () => {
    truthy(src.indexOf('--nw-content-bg: #ffffff;') >= 0, '浅色主题必须定义白色内容面');
    truthy(src.indexOf('--nw-content-ink: #1f2c2b;') >= 0, '浅色主题必须定义深色内容墨');
    truthy(src.indexOf('--nw-content-bg: #0d1b23;') >= 0, '暗色主题仍需要有内容面 token');
    truthy(src.indexOf('--nw-content-ink: #f1eadb;') >= 0, '暗色主题内容墨 token');
    const themeKids = ruleOf('.kh-auto-kids', themeStart);
    truthy(themeKids.indexOf('background: var(--nw-content-bg)') >= 0, '主题子模块底色必须读内容面：' + themeKids);
    truthy(themeKids.indexOf('color: var(--nw-content-ink)') >= 0, '主题子模块字色必须读内容墨');
    truthy(src.indexOf('.kh-auto-kids > summary { color: var(--nw-content-ink);') >= 0, '子模块摘要文字不能被卡片纸墨切色');
    truthy(src.indexOf('.kh-auto-name, .kh-auto-v, .kh-auto-line { color: var(--nw-content-ink); }') >= 0, '子模块值文字必须读内容墨');
    truthy(src.indexOf('.kh-auto-short { color: var(--nw-content-muted); }') >= 0, '子模块简称读内容弱墨');
  });

  test('★ 自定义卡片底色不得覆盖内容面 tokens（红底卡里白底深字才稳）', () => {
    const a = src.indexOf('const cardBgPalette');
    const b = src.indexOf('const applyCardBg');
    truthy(a > 0 && b > a, '必须能定位自定义底色的色板函数');
    const palette = src.slice(a, b);
    falsy(/--nw-content-/.test(palette), '卡片底色色板不得写 --nw-content-*，否则红底卡会把白底子模块漂回纸色/白字白底');
  });

  test('★ 核验胶囊用 flex 真正垂直居中，且不再靠 22px 高度吊着', () => {
    const base = ruleOf('.kh-auto-status');
    truthy(base.indexOf('display: inline-flex') >= 0, '按钮被 flex 子项块化时不能靠块级 + line-height 居中，必须显式 inline-flex');
    truthy(base.indexOf('align-items: center') >= 0 && base.indexOf('justify-content: center') >= 0, '胶囊内文字必须水平、垂直双居中');
    truthy(base.indexOf('box-sizing: border-box') >= 0, '胶囊高度计入边框/内边距');
    truthy(themeStart > 0, '必须能定位纸墨主题样式');
    const block = ruleOf('.kh-auto-status', themeStart);
    truthy(block.indexOf('height: 18px') >= 0 && block.indexOf('line-height: 1;') >= 0, '主题胶囊固定 18px、行高归一，文字垂直中心由 flex 对齐：' + block);
  });

  test('★ 抬头再压矮：标题 10/14、按钮 16px、收起核验胶囊 9/13、上下留白 2px', () => {
    const head = ruleOf('.khin-item-head', themeStart);
    truthy(head.indexOf('padding: 2px 5px 1px 8px;') >= 0, '抬头上下可用高度应为 2+1+1px 下边线 + 16px 按钮 = 20px：' + head);
    truthy(head.indexOf('padding-top: 3px') < 0, '抬头不应再留旧的 3px 上内边距');
    const kw = ruleOf('.khin-item-kw', themeStart);
    truthy(kw.indexOf('font-size: 10px') >= 0 && kw.indexOf('line-height: 14px') >= 0, '标题字号/行高收到 10px/14px：' + kw);
    const btns = ruleOf('.khin-item-fold, .khin-item-more, .khin-item-close', themeStart);
    truthy(btns.indexOf('width: 16px; height: 16px;') >= 0, '三个抬头按钮收到 16px 热区：' + btns);
    const vd = ruleOf('.khin-item.khin-folded .khin-vd', themeStart);
    truthy(vd.indexOf('font-size: 9px') >= 0 && vd.indexOf('line-height: 13px') >= 0, '收起态核验胶囊随抬头一起缩小：' + vd);
    const card = ruleOf('.khin-item', themeStart);
    truthy(card.indexOf('padding-top: 2px') >= 0 && card.indexOf('padding-bottom: 2px') >= 0, '收起/展开卡片共用 2px 上下留白：' + card);
  });
};
