/* tests/specs/need-token-parse.test.js — 【2.0.23.35 需求①】
 * 图片动态词 / 比对项共用同一套词条切分：只有真正位于后缀、@指向之外的
 * 逗号/顿号/分号/空白才是词条分隔符。后缀里的锚点、字段名里的符号不能被切散。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, deepEq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const Scope = KH.Scope;
  const ImgOcr = KH.ImgOcr;

  suite('2.0.23.35 · 图片动态词 / 比对词条解析（特殊字符）');

  await test('★ 后缀 / 指向里的逗号、顿号、冒号、斜杠、空白不拆成多条', async () => {
    const known = ['承诺函', '开发者'];
    const cases = [
      '开发者^甲,乙@承诺函',
      '开发者^甲、乙@承诺函',
      '开发者^甲:乙/丙@承诺函',
      '开发者^甲 乙@承诺函',
      '开发者#期=甲,乙@承诺函',
      '开发者#期 = 甲,乙@承诺函',
      '开发者#图1,3@承诺函',
      '开发者%4@承诺函',
      '开发者@1,3@承诺函',
      '开发者*https://example.test/a?q=1,2'
    ];
    for (const raw of cases) deepEq(Scope.splitNeedTokens(raw, known), [raw], '整条保留：' + raw);
  });

  await test('★ 普通逗号、顿号、中文逗号、分号和竖线仍然是词条分隔符', async () => {
    deepEq(Scope.splitNeedTokens('开发者,金额%4, 姓名', []), ['开发者', '金额%4', '姓名']);
    deepEq(Scope.splitNeedTokens('开发者、承诺函，说明；金额|其他｜末尾', []), ['开发者', '承诺函', '说明', '金额', '其他', '末尾']);
    deepEq(Scope.splitNeedTokens('开发者@承诺函，金额@承诺函|说明', ['承诺函']), ['开发者@承诺函', '金额@承诺函', '说明']);
    deepEq(Scope.splitNeedTokens('', []), []);
  });

  await test('★ 指向字段含空白或标点时整名识别，不误拆成别的字段', async () => {
    const known = ['开发者、承诺函', '开发者（母公司）', '开 发 者'];
    for (const k of known) {
      deepEq(Scope.splitNeedTokens('开发者@' + k, known), ['开发者@' + k], '指向整名：' + k);
      const p = Scope.splitChip('开发者^甲,乙@' + k, known);
      eq(p.name, '开发者^甲,乙');
      deepEq(p.scopes, [k]);
    }
    const raw = '开发者^甲,乙@开发者、承诺函,金额%2@开发者（母公司）';
    deepEq(Scope.splitNeedTokens(raw, known), ['开发者^甲,乙@开发者、承诺函', '金额%2@开发者（母公司）']);
  });

  await test('★ needSpecs 保留带后缀的原词并只选指向当前字段的项', async () => {
    const known = ['承诺函', '其他', '开发者'];
    const raw = '开发者^甲,乙@承诺函,金额%4@承诺函,说明@其他,开发者^丙、丁@承诺函#比';
    const specs = ImgOcr.needSpecs(raw, '承诺函', known, false);
    deepEq(specs.map((s) => s.raw), ['开发者^甲,乙', '金额%4']);
    deepEq(specs.map((s) => s.label), ['开发者', '金额']);
    deepEq(ImgOcr.needSpecs(raw, '其他', known, false).map((s) => s.raw), ['说明']);
    deepEq(ImgOcr.needSpecs(raw, '承诺函', known, true).map((s) => s.raw), ['开发者^甲,乙', '金额%4', '开发者^丙、丁'], '开启比对也保留 #比 项');
    deepEq(ImgOcr.needSpecs(raw, '不存在的字段', known, false).map((s) => s.raw), [], '只指向别的字段的项不参与当前字段判定');
  });

  await test('★ cmpReqs 的动态比对项同样保住带逗号的后缀', async () => {
    const rule = {
      meta: {
        fetchLabels: '承诺函|其他|开发者',
        imgOcrKeyword: '',
        imgOcrNeed: '开发者^甲,乙@承诺函#比,金额%4@承诺函#比|说明@其他#比'
      }
    };
    const items = ImgOcr.cmpReqs(rule, '承诺函', null, '');
    deepEq(items.map((it) => it.kind + ':' + it.name), ['need:开发者', 'need:金额']);
  });

  await test('★ 带标点的完整动态值出现在图上文字里仍按命中处理', async () => {
    const res = ImgOcr.judgeInfo({ meta: {} }, '兹证明 开发者：星河（北京）科技有限公司', ['星河（北京）科技有限公司'], '承诺函');
    eq(res.hits.length, 1);
    eq(res.hits[0].how, 'found');
    eq(res.hits[0].text, '星河（北京）科技有限公司');
    deepEq(res.missingValues, []);
  });

  await test('★ 指向承诺函：带逗号后缀的两条动态词整条交给取值，再按图上文字判命中', async () => {
    const Fetch = KH.Fetch;
    const Note = KH.ImportantNote;
    const oldExtract = Fetch.extractFor;
    const oldExtra = Note && Note.ocrExtraRows;
    const calls = [];
    try {
      if (Note) Note.ocrExtraRows = () => [];
      Fetch.extractFor = (anchor, labelsArg) => {
        calls.push(labelsArg);
        return [
          { label: '开发者', rows: [[{ t: '星河（北京）科技有限公司' }]] },
          { label: '金额', rows: [[{ t: '甲,乙商贸有限公司' }]] }
        ];
      };
      const rule = {
        meta: {
          fetchLabels: '承诺函|开发者|金额',
          imgOcrKeyword: '',
          imgOcrNeed: '开发者^甲,乙@承诺函,金额%4@承诺函'
        }
      };
      const info = ImgOcr.needInfo({}, rule, '承诺函');
      deepEq(calls, ['开发者^甲,乙|金额%4'], '后缀作为一个整条交给取值，@承诺函 只决定作用域不进入取值式');
      deepEq(info.want, ['开发者', '金额']);
      deepEq(info.missing, []);
      deepEq(info.values, ['星河（北京）科技有限公司', '甲,乙商贸有限公司']);

      const both = ImgOcr.judgeInfo(rule, '兹证明：开发者星河（北京）科技有限公司，金额为甲、乙商贸有限公司的生产设备。', info.values, '承诺函');
      eq(both.hits.length, 2, '两条动态值都出现在图上文字里 → 都命中');
      deepEq(both.missingValues, []);

      const one = ImgOcr.judgeInfo(rule, '兹证明：开发者星河（北京）科技有限公司。', info.values, '承诺函');
      eq(one.hits.length, 1);
      eq(one.hits[0].text, '星河（北京）科技有限公司');
    } finally {
      Fetch.extractFor = oldExtract;
      if (Note) Note.ocrExtraRows = oldExtra;
    }
  });
};
