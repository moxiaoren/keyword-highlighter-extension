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

  test('★ 抓取进表子模块与内容格共用同一张纸纹：浅色暖纸深字、暗色墨蓝内容白字/名称深字', () => {
    /* 【2026-12-23 第四轮】用户改口径：内容格与抓取子模块不再单独用白底/深蓝底，
     * 统一为悬窗自带的白天浅黄纸纹 / 夜晚墨蓝纸纹；墨色仍由独立 token 钉住。 */
    truthy(src.indexOf('--nw-content-bg: #fbf6ec;') >= 0, '浅色主题内容面应与卡片共用暖纸底色');
    truthy(src.indexOf('--nw-content-ink: #1f2c2b;') >= 0, '浅色主题必须定义深色内容墨');
    truthy(src.indexOf('--nw-content-bg: #111c23;') >= 0, '暗色主题内容面应与卡片共用墨蓝纸底色');
    truthy(src.indexOf('--nw-content-ink: #fbf8f0;') >= 0, '暗色主题内容墨应为浅色');
    truthy(src.indexOf('background-color: var(--nw-content-bg);') >= 0, '内容格主题面要读内容底色 token');
    truthy(src.indexOf('background-image: var(--nw-content-texture);') >= 0, '内容格与子模块共用同一层内容纸纹');
    truthy(src.indexOf('color: var(--nw-content-ink);') >= 0, '内容格主题文字要读内容墨 token');
    const themeKids = ruleOf('.kh-auto-kids', themeStart);
    truthy(themeKids.indexOf('background-color: var(--nw-content-bg)') >= 0 && themeKids.indexOf('background-image: var(--nw-content-texture)') >= 0, '主题子模块底色必须读内容面与内容纸纹：' + themeKids);
    truthy(themeKids.indexOf('color: var(--nw-content-ink)') >= 0, '主题子模块字色必须读内容墨');
    truthy(src.indexOf('.kh-auto-kids > summary { color: var(--nw-content-ink);') >= 0, '子模块摘要文字不能被卡片纸墨切色');
    truthy(src.indexOf('.khin-panel .kh-auto-kids .kh-auto-name,') >= 0 && src.indexOf('.kh-qr-value { color: var(--nw-content-ink); }') >= 0, '子模块值文字必须读内容墨');
    truthy(src.indexOf('.khin-panel .kh-auto-kids .kh-auto-short { color: var(--nw-content-ink); }') >= 0, '子模块名称与简称统一读内容墨（夜间内容面为白字，不再是小灰字）');
  });

  test('★ 自定义卡片底色只覆盖文字墨，内容面底色/纸纹仍统一继承主题', () => {
    const a = src.indexOf('const cardBgPalette');
    const b = src.indexOf('const applyCardBg');
    truthy(a > 0 && b > a, '必须能定位自定义底色的色板函数');
    const palette = src.slice(a, b);
    falsy(/--nw-content-/.test(palette), '自定义卡片底色不得覆盖内容面底色/墨色/纸纹，内容格与子模块始终统一跟主题');
    truthy(/['"]--nw-head-ink['"]:\s*'#14262f'/.test(palette) && /['"]--nw-label-ink['"]:\s*'#14262f'/.test(palette), '红底卡必须把抬头/标题/标签文字钉回深色墨');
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
    const kw = ruleOf('.khin-item-title .khin-item-kw, .khin-item-title .khin-item-adj', themeStart);
    truthy(kw.indexOf('font-size: 10px') >= 0 && kw.indexOf('line-height: 14px') >= 0, '标题字号/行高收到 10px/14px：' + kw);
    const title = ruleOf('.khin-item-title', themeStart);
    truthy(title.indexOf('height: 16px') >= 0 && title.indexOf('align-items: center') >= 0, '晨光书签标题自身保持 16px 高并垂直居中：' + title);
    const btns = ruleOf('.khin-item-fold, .khin-item-more, .khin-item-close', themeStart);
    truthy(btns.indexOf('width: 16px; height: 16px;') >= 0, '三个抬头按钮收到 16px 热区：' + btns);
    const vd = ruleOf('.khin-item.khin-folded .khin-vd', themeStart);
    truthy(vd.indexOf('font-size: 9px') >= 0 && vd.indexOf('line-height: 13px') >= 0, '收起态核验胶囊随抬头一起缩小：' + vd);
    const card = ruleOf('.khin-item', themeStart);
    truthy(card.indexOf('padding-top: 2px') >= 0 && card.indexOf('padding-bottom: 2px') >= 0, '收起/展开卡片共用 2px 上下留白：' + card);
  });

  test('★ 2026-12-24 晨光书签：组合词前后两段共用微软雅黑与标题签墨色，不留旧绿色胶囊', () => {
    const kw = ruleOf('.khin-item-title .khin-item-kw, .khin-item-title .khin-item-adj', themeStart);
    const adj = ruleOf('.khin-item-title .khin-item-adj', themeStart);
    truthy(kw.length > 0, '主题层必须显式样式化标题里的 .khin-item-kw 与 .khin-item-adj');
    truthy(adj.length > 0, '主题层必须显式样式化 .khin-item-adj（组合词核心词所在节点）');
    const title = ruleOf('.khin-item-title', themeStart);
    truthy(title.indexOf('font-family: "Microsoft YaHei", "微软雅黑"') >= 0, '卡片抬头标题字体必须换成微软雅黑：' + title);
    for (const decl of [
      'color: inherit !important',
      'background: transparent !important',
      'padding: 0 !important',
      'border: 0 !important',
      'border-radius: 0 !important',
      'font-family: inherit',
      'font-size: 10px',
      'font-weight: 700',
      'line-height: 14px'
    ]) {
      truthy(kw.indexOf(decl) >= 0, '组合词前后两段必须使用同一标题签字面：' + decl);
    }
    truthy(adj.indexOf('overflow: hidden') >= 0 && adj.indexOf('text-overflow: ellipsis') >= 0 && adj.indexOf('min-width: 0') >= 0,
      '组合词核心词段要能单行省略，不能挤出卡片：' + adj);
    const folded = src.slice(src.indexOf('.khin-item.khin-folded .khin-item-kw,', themeStart));
    truthy(folded.indexOf('.khin-item.khin-folded .khin-item-adj') >= 0 && folded.indexOf('flex-shrink: 1') >= 0,
      '收起态前后两段都要能收缩，避免组合词标题溢出');
  });

  test('★ 晨光书签 A：固定标题签底色与墨色，只有夜晚换深靛青底米白字，红底卡色板不覆盖标题变量', () => {
    const paper = src.slice(themeStart);
    const light = paper.slice(paper.indexOf('.khin-wrap {'), paper.indexOf(':host([data-kh-theme="dark"]) .khin-wrap {'));
    const dark = paper.slice(paper.indexOf(':host([data-kh-theme="dark"]) .khin-wrap {'));
    for (const decl of [
      '--nw-title-ink: #241b12;',
      '--nw-title-bg: linear-gradient(180deg, #fff9e9 0%, #f4e4c4 100%);',
      '--nw-title-border: #caaa74;',
      '--nw-title-spine: #b6884a;',
      '--nw-title-icon: #996a31;',
      '--nw-title-sup: #9a5d26;'
    ]) truthy(light.indexOf(decl) >= 0, '浅色（含红底白天）标题固定暖象牙签深墨字，缺：' + decl);
    for (const decl of [
      '--nw-title-ink: #fff4df;',
      '--nw-title-bg: linear-gradient(180deg, #2e4655 0%, #1e3442 100%);',
      '--nw-title-border: #8e7b58;',
      '--nw-title-spine: #d5b06b;',
      '--nw-title-icon: #e2bd78;',
      '--nw-title-sup: #e6c789;'
    ]) truthy(dark.indexOf(decl) >= 0, '夜晚标题换深靛青墨签米白字，缺：' + decl);
    const title = ruleOf('.khin-item-title', themeStart);
    truthy(title.indexOf('background: var(--nw-title-bg,') >= 0 && title.indexOf('color: var(--nw-title-ink,') >= 0, '标题读固定签色板，不读会被红底改写的 --nw-head-ink/--nw-brass');
    const palette = paper.slice(paper.indexOf('const cardBgPalette'), paper.indexOf('const applyCardBg'));
    falsy(/--nw-title-/.test(palette), '红底/自定义底色的卡片级色板不得覆盖标题签变量');
  });
};
