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
    await test('★ 统一配置弹窗：指向一个都不选＝默认全部指向（状态卡 + 可搜索复选清单）', () => {
      const fs = require('fs');
      const path = require('path');
      const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'ui', 'components', 'fields.js'), 'utf8');
      truthy(src.indexOf("text: '默认全部指向'") >= 0, '空选择要明确显示「默认全部指向」');
      truthy(src.indexOf('对所有含图片的抓取字段生效') >= 0, '说明文字要讲清语义：所有含图片的抓取字段生效');
      truthy(src.indexOf('pointPicked: new Set') >= 0, '指向仍是多选集合，不用旧的「全部字段」勾选框');
      truthy(src.indexOf("class: 'kh-cfg-pickrow'") >= 0 && src.indexOf("'data-point': name") >= 0, '指向候选接入可搜索复选清单');
      truthy(src.indexOf('if (caps.cmpTarget) return \'取值与比对\'') >= 0, '三类字段能力分型仍由真实字段类型决定');
    });
};
