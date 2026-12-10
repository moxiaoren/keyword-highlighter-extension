/* tests/specs/scope-union.test.js — 「全部字段（不限定）」的词必须对每个字段都生效
 * ----------------------------------------------------------------------------
 * 【2.0.20.1 · 用户 m16325】现场：「图片命中词/动态词配置了指向全部字段，为啥直接不生效；
 * 框是绿的、也没高亮；改成具体指向之后就生效」。
 * 根因：作用域是**覆盖式**——某字段只要有一条 `@该字段` 的词，未限定的词就不参与这个字段；
 * 而用户对「全部字段」的期望是**对每个字段都生效**（并集）。
 * 本文件锁并集口径：未限定词 + 该字段的限定词，两边都要参与。
 * ========================================================================= */
'use strict';

const H = require('../harness');
const { suite, test, eq, truthy, loadKernel } = H;

module.exports = async function run() {
  const KH = loadKernel();
  const O = KH.ImgOcr;
  truthy(O && typeof O.scopedRaw === 'function', 'KH.ImgOcr.scopedRaw 必须可用');

  const known = ['截图', '名称', '开发者'];
  const rule = (kw, need) => ({ meta: { imgOcr: true, imgOcrKeyword: kw || '', imgOcrNeed: need || '', fetchLabels: '截图|名称|开发者' } });

  suite('2.0.20.1 · 未限定词与限定词取并集（全部字段）');
    await test('★ 某字段已有专属词时，未限定词仍要参与该字段', () => {
      const k = O.scopeKnown(rule(''));
      const raw = '通用词|专用词@截图';
      eq(O.scopedRaw(raw, '截图', k), '通用词|专用词', '截图：两个都要');
      eq(O.scopedRaw(raw, '名称', k), '通用词', '名称：只有未限定词');
      eq(O.scopedHitRaw(raw, '截图', k), '通用词|专用词', '命中判定同口径');
      eq(O.matchedInText(rule(raw), '通用词 专用词', '截图').length, 2, '两句都在图上 ⇒ 两条命中');
    });

    await test('★ 动态词同口径：点名字段不能吞掉未限定的动态词', () => {
      const k = O.scopeKnown(rule(''));
      eq(O.needNames('姓名|著作权人@截图', '截图', k).join('|'), '姓名|著作权人', '截图：并集');
      eq(O.needNames('姓名|著作权人@截图', '名称', k).join('|'), '姓名', '名称：只有未限定');
    });

    await test('★ 顺序稳定、重复不叠加', () => {
      const k = O.scopeKnown(rule(''));
      eq(O.scopedRaw('甲|乙@截图|丙', '截图', k), '甲|乙|丙', '按原文顺序，各出现一次');
      eq(O.scopedRaw('甲@截图|甲', '截图', k), '甲|甲', '同一词写两遍＝两段原文，不合并（与旧行为一致）');
    });

  suite('2.0.20.1 · 设置页「全部字段」的显示语义');
    /* 【2.0.22.2 · 用户 m04343】语义变了：取消「全部字段」不再把各框勾满，而是**从空白开始挑**；
     * 取消到 0 个也不再弹回「全部字段」（用户原话「取消勾选全部字段会默认选中全部」）。
     * 「全部字段」态本身的显示（全勾 + 置灰）保持不变。 */
    await test('★ 全部字段勾上 ⇒ 字段框全部显示为已勾且置灰；取消 ⇒ 从空白开始挑', () => {
      const fs = require('fs');
      const path = require('path');
      const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'ui', 'components', 'fields.js'), 'utf8');
      truthy(src.indexOf("b.cb.checked = all ? true : (cur.indexOf(b.name) >= 0);") >= 0, '全部字段时每个字段都显示为已勾（新增字段同理）');
      truthy(src.indexOf("b.cb.disabled = all;") >= 0, '全部字段时置灰（不能单独取消）');
      truthy(src.indexOf("for (const b of scopeBoxes) { b.cb.disabled = false; b.cb.checked = false; }") >= 0, '取消全部字段后从空白开始挑（2.0.22.2 起不再全勾）');
      truthy(src.indexOf("const allPicked = scopeBoxes.length > 0 && picked === scopeBoxes.length;") >= 0, '全都勾上 ⇒ 「全部字段」自动打勾');
      truthy(src.indexOf("scopeAll.checked = allPicked;") >= 0, '全勾与不限定等价，靠勾「全部字段」表达，不回弹面板');
    });
};
