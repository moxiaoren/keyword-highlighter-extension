/* tests/specs/symbol-input-parse.test.js — 2.0.25 输入解析
 * 括号/量词/正则分组里的分隔符与后缀记号是正文，不是词条分隔符或字段后缀。
 * 锁住：保存、管理端显示、词条切分、实际匹配四层使用同一口径。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, deepEq, truthy, falsy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const S = KH.Scope;
  const F = KH.Fetch;
  const FM = KH.FieldMap;
  const O = KH.ImgOcr;
  const rx = '夜.*?(?:附近|本地|同城)';
  const label = '营业执照（如若涉及，经营范围需包含：金银珠宝销售）';

  suite('2.0.25 · 括号 / 正则元字符输入解析');

  await test('★ 顶层切分：中英文括号与转义保护分隔符，普通分隔符照常切开', () => {
    deepEq(S.splitTop('a,b（c，d），e', ',，'), ['a', 'b（c，d）', 'e']);
    deepEq(S.splitTop('a[(x,y)]b,{c,d},e[f,g]', ','), ['a[(x,y)]b', '{c,d}', 'e[f,g]']);
    deepEq(S.splitTop('夜.*?(?:附近|本地|同城)|(?:甲|乙)|[丙|丁]|a\\|b', '|'),
      [rx, '(?:甲|乙)', '[丙|丁]', 'a\\|b']);
    deepEq(S.splitTop('a\\,b,c（x\\,y）', ','), ['a\\,b', 'c（x\\,y）']);
  });

  await test('★ 抓取字段：括号内逗号/分号、字段名中的后缀记号不被拆散，保存后原样保留', () => {
    deepEq(F.splitLabelTokens(label + '|备注'), [label, '备注']);
    deepEq(F.splitLabelTokens('普通,另一个；再一个、末尾|最后'), ['普通', '另一个', '再一个', '末尾', '最后']);
    deepEq(F.splitLabelTokens('应用截图@1,3|名称#图1,3|说明'), ['应用截图@1,3', '名称#图1,3', '说明']);
    const tricky = '比例（50%）|邮箱（qq@163.com）|名称（带*号）|公式（a^b~c!d>e<f）';
    deepEq(F.parseLabels(tricky).map((x) => x.label), tricky.split('|'));
    /* 合法的顶层后缀仍在生效，括号字段名不会把解析器变钝。 */
    const anchor = F.parseLabelSpec('名称^[复制]');
    eq(anchor.label, '名称');
    eq(anchor.anchor, '[复制]');
    const img = F.parseLabelSpec('应用截图@1-3#图');
    eq(img.label, '应用截图');
    eq(img.offset, '1-3');
    eq(img.imgOnly, true);
    const saved = KH.Store.sanitizeKeyword({
      text: rx, useRegex: true, fetchLabels: label + '|备注', imgOcrKeyword: rx, imgOcrNeed: label + '|金额'
    }, { matchSettings: {} });
    eq(saved.text, rx);
    eq(saved.fetchLabels, label + '|备注');
    eq(saved.imgOcrKeyword, rx);
    eq(saved.imgOcrNeed, label + '|金额');
  });

  await test('★ 图片固定词：正则分组/量词/字符类里的 | 与 .*? 不当分隔符或字段后缀', () => {
    const raw = rx + '|一对一#表|联系[A-Z]@example.com';
    const ctrl = KH.ui.Fields.create(FM.byKey('imgOcrKeyword'), raw, { idPrefix: 'sym-rx-' });
    eq(ctrl.read(), raw);
    deepEq(ctrl.el.querySelectorAll('.kh-lbl-name').map((x) => x.textContent),
      [rx, '一对一', '联系[A-Z]@example.com']);
    const ctrl2 = KH.ui.Fields.create(FM.byKey('text'), rx, { idPrefix: 'sym-text-' });
    eq(ctrl2.read(), rx);
    deepEq(ctrl2.el.querySelectorAll('.kh-lbl-name').map((x) => x.textContent), [rx]);
  });

  await test('★ 图片动态词：已配字段名可含括号、逗号、@、% 等符号，显示只留字段名且读回原文', () => {
    const fields = '比例（50%）|邮箱（qq@163.com）|名称（带*号）|开发者';
    const f = KH.ui.Fields.create(FM.byKey('fetchLabels'), fields, { idPrefix: 'sym-dyn-' });
    deepEq(f.el.querySelectorAll('.kh-lbl-name').map((x) => x.textContent),
      ['比例（50%）', '邮箱（qq@163.com）', '名称（带*号）', '开发者']);
    const raw = '开发者^甲,乙@邮箱（qq@163.com）|比例（50%）^甲,乙|金额@开发者';
    const d = KH.ui.Fields.create(FM.byKey('imgOcrNeed'), raw, { idPrefix: 'sym-dyn-' });
    eq(d.read(), raw);
    deepEq(d.el.querySelectorAll('.kh-lbl-name').map((x) => x.textContent),
      ['开发者', '比例（50%）', '金额']);
    const plain = KH.ui.Fields.create(FM.byKey('imgOcrNeed'), label + '|金额', { idPrefix: 'sym-dyn2-' });
    eq(plain.read(), label + '|金额');
    deepEq(plain.el.querySelectorAll('.kh-lbl-name').map((x) => x.textContent), [label, '金额']);
  });

  await test('★ 动态词运行期：括号保护的指向/取值后缀仍整条生效，普通分隔符与旧后缀回归', () => {
    const hard = ['邮箱（qq@163.com）', '比例（50%）', '名称（带*号）', '公式（a^b~c!d>e<f）'];
    deepEq(S.splitNeedTokens('说明@' + hard[0] + '|开发者^甲,乙@' + hard[0] + '|' + hard[1], hard),
      ['说明@' + hard[0], '开发者^甲,乙@' + hard[0], hard[1]]);
    const chip = S.splitChip('说明（@' + hard[0] + '|其他）', hard);
    eq(chip.name, '说明（@' + hard[0] + '|其他）');
    deepEq(chip.scopes, []);
    const scoped = S.splitChip('开发者^甲,乙@' + hard[0], hard);
    eq(scoped.name, '开发者^甲,乙');
    deepEq(scoped.scopes, [hard[0]]);
    deepEq(S.splitNeedTokens('开发者^甲,乙@承诺函,金额%4@承诺函,说明', ['承诺函']),
      ['开发者^甲,乙@承诺函', '金额%4@承诺函', '说明']);
    const specs = O.needSpecs('开发者^甲,乙@' + hard[0] + ',' + hard[1] + '@' + hard[1] + '|说明', hard[0], hard, false);
    /* 2.0.20.1：专属词与未限定的「说明」取并集；本轮只保证括号保护的专属词不被拆坏。 */
    deepEq(specs.map((x) => x.raw), ['开发者^甲,乙', '说明']);
  });

  await test('★ 正则实际匹配：图片固定词与文本关键词都按整条表达式命中，未被拆分', () => {
    const pat = KH.Compiler.buildPattern(rx, { caseSensitive: true, wholeWord: false, useRegex: true });
    truthy(pat, '应能编译出正则');
    eq(pat.source, rx);
    const hit = (text) => { pat.lastIndex = 0; return pat.test(text); };
    truthy(hit('夜宵附近'));
    truthy(hit('夜色本地'));
    truthy(hit('夜同城'));
    falsy(hit('日间营业'));
    const known = ['比例（50%）', '邮箱（qq@163.com）', label, '开发者'];
    const rule = { meta: { fetchLabels: known.join('|'), imgOcrKeyword: rx, imgOcrNeed: label + '|金额' } };
    eq(O.scopedRaw(rx, label, known), rx);
    eq(O.stripKvMarks(O.scopedRaw(rx, label, known)), rx);
    eq(O.ocrPatternOf(rule, label).source, rx);
    truthy(O.matchedInText(rule, '营业执照经营范围 夜宵附近 有售', label).length > 0, '图片 OCR 应命中完整正则');
    eq(O.matchedInText(rule, '营业执照经营范围 日间营业', label).length, 0);
  });
};
