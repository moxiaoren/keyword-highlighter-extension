/* tests/specs/field-tokens.test.js — 2.0.25 结构化词条（内容 + 后缀）
 * 存储真源 fieldTokens；旧字符串兼容镜像；CSV/Excel 导入导出按列拆分。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, deepEq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const FT = KH.FieldTokens;
  const Store = KH.Store;
  suite('2.0.25 · 内容与后缀分列的结构化词条');

  await test('★ fromForm：结构化内容含逗号/括号/正则竖线不被拆散', async () => {
    const ft = {
      fetchLabels: [
        { content: '营业执照（如若涉及，经营范围需包含：金银珠宝销售）', suffix: '' },
        { content: '应用截图', suffix: '@1' }
      ],
      imgOcrKeyword: [
        { content: '一对一', suffix: '' },
        { content: '开发者^条件?', suffix: '@承诺函#表' },
        { content: '夜.*?(?:附近|本地|同城)', suffix: '' }
      ],
      imgOcrNeed: [
        { content: '营业执照（如若涉及，经营范围需包含：金银珠宝销售）', suffix: '' },
        { content: '开发者', suffix: '! ^高价@承诺函' },
        { content: '夜.*?(?:附近|本地|同城)', suffix: '' }
      ]
    };
    const got = FT.fromForm({ fieldTokens: ft });
    deepEq(got.fetchLabels.map(t => t.content), ft.fetchLabels.map(t => t.content), '抓取字段内容原文保留');
    deepEq(got.fetchLabels.map(t => t.suffix), ft.fetchLabels.map(t => t.suffix), '抓取字段后缀');
    deepEq(got.imgOcrKeyword.map(t => t.content), ft.imgOcrKeyword.map(t => t.content), '图片固定词内容原文保留');
    deepEq(got.imgOcrKeyword.map(t => t.suffix), ft.imgOcrKeyword.map(t => t.suffix), '图片固定词后缀');
    deepEq(got.imgOcrNeed.map(t => t.content), ft.imgOcrNeed.map(t => t.content), '图片动态词内容原文保留');
    deepEq(got.imgOcrNeed.map(t => t.suffix), ft.imgOcrNeed.map(t => t.suffix), '图片动态词后缀含锚点与取值指令');
  });

  await test('★ 旧字符串迁移：解析一次后固定到 fieldTokens，正则与后缀不丢', async () => {
    const old = {
      fetchLabels: '营业执照（如若涉及，经营范围需包含：金银珠宝销售）|应用截图@1|承诺函',
      imgOcrKeyword: '夜.*?(?:附近|本地|同城)|开发者@承诺函#表',
      imgOcrNeed: '开发者! ^高价@承诺函|金额%4'
    };
    const ft = FT.fromForm(old);
    deepEq(ft.fetchLabels.map(t => t.content), ['营业执照（如若涉及，经营范围需包含：金银珠宝销售）', '应用截图', '承诺函']);
    deepEq(ft.fetchLabels.map(t => t.suffix), ['', '@1', '']);
    deepEq(ft.imgOcrKeyword.map(t => t.content), ['夜.*?(?:附近|本地|同城)', '开发者']);
    truthy(ft.imgOcrKeyword[1].suffix.indexOf('@承诺函') >= 0 && ft.imgOcrKeyword[1].suffix.indexOf('#表') >= 0, '图片固定词后缀保留指向与标记');
    deepEq(ft.imgOcrNeed.map(t => t.content), ['开发者', '金额']);
    deepEq(ft.imgOcrNeed.map(t => t.suffix), ['! ^高价@承诺函', '%4']);
  });

  await test('★ 旧字符串保存不改写镜像，不伪造结构性真源；fromForm 派生仍可逆', async () => {
    const raw = {
      text: 'x',
      fetchLabels: '应用截图@1,3#图|名称@1|标题^不含',
      imgOcrKeyword: '夜.*?(?:附近|本地|同城)',
      imgOcrNeed: '开发者! ^高价@承诺函'
    };
    const kw = Store.newKeyword(raw, {});
    eq(kw.fetchLabels, raw.fetchLabels, '旧抓取字符串（含 @1,3#图）原样保留');
    eq(kw.imgOcrKeyword, raw.imgOcrKeyword, '旧图片固定词原样保留');
    eq(kw.imgOcrNeed, raw.imgOcrNeed, '旧图片动态词原样保留');
    truthy(kw.fieldTokens && typeof kw.fieldTokens === 'object', '规范形状保留 fieldTokens 键');
    eq(kw.fieldTokens.fetchLabels, undefined, '旧表单未被改写时不强行标成结构已编辑');
    const derived = FT.fromForm(raw);
    deepEq(derived.fetchLabels, [{ content: '应用截图', suffix: '@1,3#图' }, { content: '名称', suffix: '@1' }, { content: '标题', suffix: '^不含' }]);
    eq(FT.toLegacy('fetchLabels', derived.fetchLabels), raw.fetchLabels, '派生结构可逆，不丢序号与后缀');
  });

  await test('★ CSV 23 列：抓取字段/图片固定词/图片动态词各自“内容列 + 后缀列”并可无损导入', async () => {
    const cfg = {
      groups: [{ id: 'g1', name: '默认' }],
      keywords: [Store.newKeyword({
        text: '查询',
      fetchLabels: '应用截图@1|营业执照（如若涉及，经营范围需包含：金银珠宝销售）|承诺函',
        imgOcrKeyword: '一对一|开发者@承诺函#表|夜.*?(?:附近|本地|同城)',
        imgOcrNeed: '开发者! ^高价@承诺函|金额%4',
        imgOcr: true
      }, {})]
    };
    const csv = Store.exportCSV(cfg);
    const rec = Store.parseCSV(csv);
    eq(rec[0].length, 23, '导出 23 列');
    deepEq(rec[0].slice(18), ['抓取后续字段后缀', '图片固定词', '图片固定词后缀', '图片动态词', '图片动态词后缀']);
    eq(rec[1][16], '应用截图\n营业执照（如若涉及，经营范围需包含：金银珠宝销售）\n承诺函', '抓取后续字段列只有内容');
    eq(rec[1][18], '@1\n\n', '抓取后续字段后缀独立成列');
    eq(rec[1][19], '一对一\n开发者\n夜.*?(?:附近|本地|同城)', '图片固定词列只有内容');
    eq(rec[1][20], '\n@承诺函#表\n', '图片固定词后缀独立成列');
    eq(rec[1][21], '开发者\n金额', '图片动态词列只有内容');
    eq(rec[1][22], '! ^高价@承诺函\n%4', '图片动态词后缀独立成列');

    const plan = Store.planCSV(csv, { keywords: [], groups: [] });
    eq(plan.stats.added, 1, '新格式可导入');
    const kw = plan.keywords[0];
    truthy(!!kw.imgOcr && kw.imgOcrKeyword.length > 0, '导入后 imgOcr 保留');
    deepEq(kw.fieldTokens.fetchLabels, [
      { content: '应用截图', suffix: '@1' },
      { content: '营业执照（如若涉及，经营范围需包含：金银珠宝销售）', suffix: '' },
      { content: '承诺函', suffix: '' }
    ]);
    deepEq(kw.fieldTokens.imgOcrKeyword, [
      { content: '一对一', suffix: '' },
      { content: '开发者', suffix: '@承诺函#表' },
      { content: '夜.*?(?:附近|本地|同城)', suffix: '' }
    ]);
    deepEq(kw.fieldTokens.imgOcrNeed, [
      { content: '开发者', suffix: '! ^高价@承诺函' },
      { content: '金额', suffix: '%4' }
    ]);
  });

  await test('★ Excel(.xls HTML) 导入导出复用23列并往返解析', async () => {
    const cfg = {
      groups: [{ id: 'g1', name: '默认' }],
      keywords: [Store.newKeyword({
        text: '查询', fetchLabels: '应用截图@1|名称|承诺函',
        imgOcrKeyword: '夜.*?(?:附近|本地|同城)', imgOcrNeed: '开发者! ^高价@承诺函', imgOcr: true
      }, {})]
    };
    const xls = Store.exportExcelTable(cfg);
    truthy(xls.indexOf('抓取后续字段后缀') >= 0 && xls.indexOf('图片动态词后缀') >= 0, 'Excel 表头含双列');
    const csv = Store.excelTableToCSV(xls);
    const plan = Store.planCSV(csv, { keywords: [], groups: [] });
    eq(plan.stats.added, 1, '导出的 Excel 表可回导');
    const kw = plan.keywords[0];
    deepEq(kw.fieldTokens.fetchLabels, [{ content: '应用截图', suffix: '@1' }, { content: '名称', suffix: '' }, { content: '承诺函', suffix: '' }]);
    deepEq(kw.fieldTokens.imgOcrKeyword, [{ content: '夜.*?(?:附近|本地|同城)', suffix: '' }]);
    deepEq(kw.fieldTokens.imgOcrNeed, [{ content: '开发者', suffix: '! ^高价@承诺函' }]);
  });

  await test('★ 旧版 18 列 CSV 继续可导，不要求用户手工迁移', async () => {
    const oldHeader = ['关键词', '备注', '分组', '启用', '核心词区分大小写', '核心词全词匹配', '核心词正则',
      '背景色', '文字颜色', '重要', '重要笔记', '单元格组合', '标题关键词(左格)', '标题词匹配方式',
      '标题词区分大小写', '标题词使用正则', '抓取后续字段', '组合方向'];
    const oldRow = new Array(18).fill('');
    oldRow[0] = '旧词'; oldRow[3] = '是'; oldRow[16] = '应用截图@1|合计'; oldRow[17] = 'lr';
    const csv = '\uFEFF' + oldHeader.join(',') + '\r\n' + oldRow.join(',') + '\r\n';
    const plan = Store.planCSV(csv, { keywords: [], groups: [] });
    eq(plan.stats.added, 1, '旧 18 列仍可导');
    const kw = plan.keywords[0];
    eq(kw.fieldTokens.fetchLabels, undefined, '旧格式不强行迁移为结构；旧字符串可直接工作');
    eq(kw.fetchLabels, '应用截图@1|合计', '旧导入生成兼容镜像');
    const derived = FT.fromForm(kw);
    eq(FT.toLegacy('fetchLabels', derived.fetchLabels), '应用截图@1|合计', '按需派生也可逆还原旧格式');
  });

  await test('★ 编辑弹窗保存：未改字段保留结构化真源，改过的字段才重新解析', async () => {
    const source = Store.newKeyword({
      text: '查询',
      fetchLabels: '甲|乙@1|应用截图@2',
      imgOcrKeyword: '夜.*?(?:附近|本地|同城)',
      imgOcrNeed: '开发者! ^高价@承诺函',
      imgOcr: true,
      fieldTokens: {
        fetchLabels: [{ content: '甲|乙', suffix: '@1  #图' }, { content: '应用截图', suffix: '@2' }],
        imgOcrKeyword: [{ content: '夜.*?(?:附近|本地|同城)', suffix: '' }],
        imgOcrNeed: [{ content: '开发者', suffix: '! ^高价@承诺函' }]
      }
    }, {});
    const initial = { text: '查询', fetchLabels: '甲|乙@1  #图|应用截图@2', imgOcrKeyword: '夜.*?(?:附近|本地|同城)', imgOcrNeed: '开发者! ^高价@承诺函' };
    const raw = Object.assign({}, initial, { text: '只改核心词' });
    const merged = FT.mergeEditedTokens(source, initial, raw);
    deepEq(merged.fetchLabels, source.fieldTokens.fetchLabels, '未改抓取字段原样保留（含内含竖线的内容与后缀格式）');
    deepEq(merged.imgOcrKeyword, source.fieldTokens.imgOcrKeyword, '未改图片固定词原样保留');
    deepEq(merged.imgOcrNeed, source.fieldTokens.imgOcrNeed, '未改图片动态词原样保留');
    const edited = Store.sanitizeKeyword(Object.assign({}, initial, raw, { id: source.id, fieldTokens: merged }), {});
    deepEq(edited.fieldTokens.fetchLabels, source.fieldTokens.fetchLabels, '保存后结构化真源不丢');
    eq(edited.text, '只改核心词');

    const raw2 = Object.assign({}, initial, { fetchLabels: '新字段@3|标题', imgOcrKeyword: '一对一|开发者@标题#表' });
    const merged2 = FT.mergeEditedTokens(source, initial, raw2);
    deepEq(merged2.fetchLabels, [{ content: '新字段', suffix: '@3' }, { content: '标题', suffix: '' }], '改动字段从输入重新解析');
    deepEq(merged2.imgOcrKeyword, [{ content: '一对一', suffix: '' }, { content: '开发者', suffix: '@标题#表' }], '改动图片固定词按当前抓取字段解析');
    deepEq(merged2.imgOcrNeed, source.fieldTokens.imgOcrNeed, '未改图片动态词仍保留');

    const legacy = { id: 'legacy-1', text: '旧词', fetchLabels: '名称@1|标题', imgOcrKeyword: '夜.*?(?:附近|本地|同城)', imgOcrNeed: '' };
    const migrated = FT.mergeEditedTokens(legacy, legacy, Object.assign({}, legacy, { note: '备注' }));
    deepEq(migrated, {}, '只改备注：旧字段不生成/不重写结构');
    const editedFetch = Object.assign({}, legacy, { fetchLabels: '名称@1|标题|电话' });
    const changed = FT.mergeEditedTokens(legacy, legacy, editedFetch);
    deepEq(changed.fetchLabels, [{ content: '名称', suffix: '@1' }, { content: '标题', suffix: '' }, { content: '电话', suffix: '' }], '只给真正改过的字段生成结构');
    eq(changed.imgOcrKeyword, undefined, '未改的旧图片固定词不跟着重排');
  });

  await test('★ 用户实机旧写法：@1,3#图、比对/进表顺序、作用域后缀、未闭合括号均无损', async () => {
    const raw = {
      fetchLabels: '核准主体信息#0 ^(~|应用截图#图|应用截图#图#占|应用截图@1,3#图|营业执照（如若涉及，经营范围需包含：金银珠宝销售）|开发者#比=著作权人',
      imgOcrKeyword: '开发者@承诺函#表|承诺函#比#表|一对一|夜.*?(?:附近|本地|同城)',
      imgOcrNeed: '开发者! ^高价@承诺函|开发者@承诺函#比|开发者@承诺函#表|对比.*?^高价@承诺函'
    };
    const ft = FT.fromForm(raw);
    deepEq(ft.fetchLabels.map(t => t.content), ['核准主体信息', '应用截图', '应用截图', '应用截图', '营业执照（如若涉及，经营范围需包含：金银珠宝销售）', '开发者']);
    deepEq(ft.fetchLabels.map(t => t.suffix), ['#0 ^(~', '#图', '#图#占', '@1,3#图', '', '#比=著作权人']);
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      eq(FT.toLegacy(field, ft[field]), raw[field], field + ' 结构化拆分可逆');
    }
    deepEq(FT.fromLegacy('imgOcrKeyword', raw.imgOcrKeyword, ['开发者', '承诺函', '应用截图']).slice(0, 3).map(t => t.suffix),
      ['@承诺函#表', '#比#表', ''], '图片固定词的指向/进表/比对后缀原顺序留在 suffix');
    deepEq(FT.fromLegacy('imgOcrNeed', raw.imgOcrNeed, ['开发者', '承诺函']).slice(0, 3).map(t => t.suffix),
      ['! ^高价@承诺函', '@承诺函#比', '@承诺函#表'], '图片动态词的取值后缀、作用域、进表比对留在 suffix');
    const parsed = KH.Fetch.parseLabels('核准主体信息#0 ^(~|应用截图#图|应用截图#图#占');
    eq(parsed.length, 3, '未闭合 ^( 锚点不再吞掉后面的抓取字段');
    eq(parsed[1].label, '应用截图');
    eq(parsed[2].ph, true, '#占 标记仍解析在最后一个字段');
    eq(Store.newKeyword({ text: 'x', fetchLabels: '应用截图@1,3#图|名称' }, {}).fetchLabels, '应用截图@1,3#图|名称', '保存归一不拆 @1,3#图');
  });
};
