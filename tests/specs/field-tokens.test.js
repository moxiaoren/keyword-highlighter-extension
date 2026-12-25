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
    eq(parsed[0].label, '核准主体信息');
    eq(parsed[0].anchor, '(', '旧写法 ^(~ 的锚点应是 (，不能把 ~ 吃进锚点');
    eq(parsed[0].anchorMode, 'before');
    eq(parsed[0].clip, true, '旧写法末尾 ~ 必须识别为只显示一行');
    eq(parsed[0].clipChars, 0);
    eq(parsed[0].noImg, true, '#0 仍表示该字段不要图片');
    deepEq(ft.fetchLabels[0], { content: '核准主体信息', suffix: '#0 ^(~' }, '旧写法原样留在后缀里，不重排');
    const structured = FT.splitToken('fetchLabels', ft.fetchLabels[0], []);
    eq(structured.label, '核准主体信息');
    eq(structured.anchor, '(');
    eq(structured.clip, true, '结构化运行时同样得到单行语义');
    eq(structured.noImg, true);
    eq(parsed[1].label, '应用截图');
    eq(parsed[2].ph, true, '#占 标记仍解析在最后一个字段');
    eq(Store.newKeyword({ text: 'x', fetchLabels: '应用截图@1,3#图|名称' }, {}).fetchLabels, '应用截图@1,3#图|名称', '保存归一不拆 @1,3#图');
  });

  await test('★ 稳定版旧库整库迁移：长旧写法逐字可逆，未改字段不生成 fieldTokens', async () => {
    const raw = {
      text: '旧库迁移矩阵',
      fetchLabels: '核准主体信息#0 ^(~|应用截图#图|应用截图#图#占|应用截图@1,3#图|营业执照（如若涉及，经营范围需包含：金银珠宝销售）|开发者#比=著作权人|名称^[复制]*|比例（50%）^甲|承诺函',
      imgOcrKeyword: '开发者@承诺函#表|承诺函#比#表|一对一|夜.*?(?:附近|本地|同城)|名称（含括号，逗号）',
      imgOcrNeed: '开发者! ^高价@承诺函|开发者@承诺函#比|开发者@承诺函#表|对比.*?^高价@承诺函|核准主体信息#0 ^(~|核准主体信息#0 ~ ^(|注册资本%2-3!~^(复制)@承诺函|夜.*?(?:附近|本地|同城)'
    };
    const kw = Store.newKeyword(Object.assign({ imgOcr: true }, raw), {});
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      eq(kw[field], raw[field], '旧库 ' + field + ' 保存后逐字保留');
      eq(kw.fieldTokens[field], undefined, '未改动的旧库 ' + field + ' 不伪造结构化真源');
    }
    const ft = FT.fromForm(kw);
    deepEq(ft.fetchLabels.map(t => [t.content, t.suffix]), [
      ['核准主体信息', '#0 ^(~'],
      ['应用截图', '#图'],
      ['应用截图', '#图#占'],
      ['应用截图', '@1,3#图'],
      ['营业执照（如若涉及，经营范围需包含：金银珠宝销售）', ''],
      ['开发者', '#比=著作权人'],
      ['名称', '^[复制]*'],
      ['比例（50%）', '^甲'],
      ['承诺函', '']
    ], '抓取字段按原始词条无损切片，内容中的逗号/括号/全角符号不拆');
    deepEq(ft.imgOcrKeyword.map(t => [t.content, t.suffix]), [
      ['开发者', '@承诺函#表'], ['承诺函', '#比#表'], ['一对一', ''],
      ['夜.*?(?:附近|本地|同城)', ''], ['名称（含括号，逗号）', '']
    ], '图片固定词：内容与指向/比对/进表后缀分离，正则竖线保留');
    deepEq(ft.imgOcrNeed.map(t => [t.content, t.suffix]), [
      ['开发者', '! ^高价@承诺函'], ['开发者', '@承诺函#比'], ['开发者', '@承诺函#表'],
      ['对比.*?^高价', '@承诺函'], ['核准主体信息', '#0 ^(~'], ['核准主体信息', '#0 ~ ^('],
      ['注册资本', '%2-3!~^(复制)@承诺函'], ['夜.*?(?:附近|本地|同城)', '']
    ], '图片动态词：取值/比对/进表后缀原顺序留在 suffix，~ 与括号各归其位');
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      eq(FT.toLegacy(field, ft[field]), raw[field], field + ' 拆分后仍可逐字还原');
    }
  });

  await test('★ 稳定版旧库改备注/只改一个字段：未改旧字段逐字保留，不整体重排', async () => {
    const initial = {
      id: 'legacy-long', text: '旧库迁移矩阵',
      fetchLabels: '核准主体信息#0 ^(~|应用截图@1,3#图|营业执照（如若涉及，经营范围需包含：金银珠宝销售）|开发者#比=著作权人|名称^[复制]*|承诺函',
      imgOcrKeyword: '开发者@承诺函#表|承诺函#比#表|一对一|夜.*?(?:附近|本地|同城)',
      imgOcrNeed: '开发者! ^高价@承诺函|开发者@承诺函#比|核准主体信息#0 ^(~|注册资本%2-3!~^(复制)@承诺函|夜.*?(?:附近|本地|同城)',
      imgOcr: true
    };
    const raw = Object.assign({}, initial, { note: '只补备注' });
    const justNote = FT.mergeEditedTokens(initial, initial, raw);
    deepEq(justNote, {}, '只改备注：旧库三类字段均不生成结构');
    const saved = Store.sanitizeKeyword(Object.assign({}, initial, raw, { fieldTokens: justNote }), {});
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      eq(saved[field], initial[field], '只改备注后 ' + field + ' 原样保留');
      eq(saved.fieldTokens[field], undefined, '只改备注后 ' + field + ' 不被重写');
    }
    const reloaded = KH.Config.normalize({ keywords: [saved] }).config.keywords[0];
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      eq(reloaded[field], initial[field], '重新读配置后 ' + field + ' 原样保留');
      eq(reloaded.fieldTokens[field], undefined, '重新读配置后 ' + field + ' 仍无结构真源');
    }
    const rawEdit = Object.assign({}, initial, { fetchLabels: initial.fetchLabels + '|新增字段@2,3#图' });
    const partial = FT.mergeEditedTokens(initial, initial, rawEdit);
    eq(partial.imgOcrKeyword, undefined, '只改抓取字段：未改图片固定词不生成结构');
    eq(partial.imgOcrNeed, undefined, '只改抓取字段：未改图片动态词不生成结构');
    const edited = Store.sanitizeKeyword(Object.assign({}, initial, rawEdit, { id: initial.id, fieldTokens: partial }), {});
    eq(edited.imgOcrKeyword, initial.imgOcrKeyword, '未改图片固定词逐字保留');
    eq(edited.imgOcrNeed, initial.imgOcrNeed, '未改图片动态词逐字保留');
    eq(edited.fieldTokens.imgOcrKeyword, undefined, '未改图片固定词不写入 fieldTokens');
    eq(edited.fieldTokens.imgOcrNeed, undefined, '未改图片动态词不写入 fieldTokens');
    truthy(edited.fieldTokens.fetchLabels.some(t => t.content === '新增字段' && t.suffix === '@2,3#图'), '只给真正改动的抓取字段生成结构');
  });

  await test('★ 运行时等价：旧字符串与按需结构化的抓取/固定词/动态词行为一致（含 Excel 往返）', async () => {
    const raw = {
      text: '旧库运行时等价',
      fetchLabels: '核准主体信息#0 ^(~|应用截图#图|营业执照（如若涉及，经营范围需包含：金银珠宝销售）|开发者#比=著作权人|名称^[复制]*|比例（50%）^甲|承诺函',
      imgOcrKeyword: '开发者@承诺函#表|承诺函#比#表|一对一|夜.*?(?:附近|本地|同城)|名称（含括号，逗号）',
      imgOcrNeed: '开发者! ^高价@承诺函|开发者@承诺函#比|开发者@承诺函#表|对比.*?^高价@承诺函|核准主体信息#0 ^(~|注册资本%2-3!~^(复制)@承诺函|夜.*?(?:附近|本地|同城)'
    };
    const legacy = Store.newKeyword(Object.assign({ imgOcr: true }, raw), {});
    const ft = FT.fromForm(legacy);
    const structured = Object.assign({}, legacy, { fieldTokens: ft });
    const names = ft.fetchLabels.map(t => t.content);
    const Fetch = KH.Fetch, ImgOcr = KH.ImgOcr;
    const parsed = Fetch.parseLabels(raw.fetchLabels);
    const structuredFetch = ft.fetchLabels.map(t => FT.splitToken('fetchLabels', t, names));
    const projection = p => ({ label: p.label, anchor: p.anchor, anchorMode: p.anchorMode, clip: p.clip, noImg: p.noImg, ph: p.ph, stripSpace: p.stripSpace });
    deepEq(structuredFetch.map(projection), parsed.map(projection), '抓取字段结构 token 解析出的标签/锚点/裁切/占位语义与旧 parseLabels 一致');
    for (const withCmp of [false, true]) {
      for (const field of [undefined, ...names]) {
        deepEq(ImgOcr.needSpecs(structured.imgOcrNeed, field, names, withCmp, FT.resolve('imgOcrNeed', structured)),
          ImgOcr.needSpecs(legacy.imgOcrNeed, field, names, withCmp), '图片动态词结构化 needSpecs 与旧解析一致（' + field + ', cmp=' + withCmp + '）');
      }
    }
    for (const fn of ['kvWords', 'kvCmpWords']) {
      deepEq(ImgOcr[fn](structured.imgOcrKeyword, names), ImgOcr[fn](legacy.imgOcrKeyword, names), '图片固定词 ' + fn + ' 一致');
    }
    eq(ImgOcr.stripKvMarks(structured.imgOcrKeyword, names), ImgOcr.stripKvMarks(legacy.imgOcrKeyword, names), '图片固定词剥标记结果一致');
    const lr = { meta: legacy }, sr = { meta: structured };
    for (const text of ['一对一 合作', '夜里有活动 本地附近同城', '名称（含括号，逗号）出现了', '不相关文本']) {
      deepEq(ImgOcr.judgeInfo(sr, text, [], '承诺函').hits, ImgOcr.judgeInfo(lr, text, [], '承诺函').hits, '固定词判决一致：' + text);
    }
    for (const text of ['核准主体信息: 某某科技有限公司（集团） 统一社会信用代码 91310000123456789X', '开发者：武汉某某科技有限公司（高价值客户）']) {
      const vals = ['某某科技有限公司（集团）', '武汉某某科技有限公司'];
      deepEq(ImgOcr.judgeInfo(sr, text, vals, '承诺函').hits, ImgOcr.judgeInfo(lr, text, vals, '承诺函').hits, '动态词判决一致：' + text.slice(0, 12));
    }
    const xls = Store.exportExcelTable({ groups: [], keywords: [legacy] });
    const plan = Store.planCSV(Store.excelTableToCSV(xls), { groups: [], keywords: [] });
    eq(plan.stats.added, 1, '旧库导出的 Excel 双列可回导');
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      eq(plan.keywords[0][field], raw[field], 'Excel 往返后 ' + field + ' 仍可逐字还原');
    }
  });

  await test('★ 用户反馈 ^(~：~ 是独立只显示一行后缀，与 ~ ^( 写法同义', async () => {
    for (const suffix of ['#0 ^(~', '#0 ~ ^(']) {
      const token = { content: '核准主体信息', suffix };
      eq(FT.toLegacy('fetchLabels', [token]), '核准主体信息' + suffix);
      deepEq(FT.fromLegacy('fetchLabels', '核准主体信息' + suffix), [token], suffix + ' 可逆');
      const p = FT.splitToken('fetchLabels', token, ['核准主体信息']);
      eq(p.label, '核准主体信息');
      eq(p.anchor, '(', suffix + ' 的锚点只能是 (');
      eq(p.anchorMode, 'before');
      eq(p.clip, true, suffix + ' 的 ~ 仍识别为只显示一行');
      eq(p.clipChars, 0);
      eq(p.noImg, true);
      const q = FT.splitToken('imgOcrNeed', token, ['核准主体信息']);
      eq(q.label, '核准主体信息');
      eq(q.anchor, '(');
      eq(q.clip, true);
      eq(q.noImg, true);
    }
    const p1 = FT.splitToken('fetchLabels', { content: '核准主体信息', suffix: '#0 ^(~' }, ['核准主体信息']);
    const p2 = FT.splitToken('fetchLabels', { content: '核准主体信息', suffix: '#0 ~ ^(' }, ['核准主体信息']);
    const sem = p => ({ label: p.label, anchor: p.anchor, anchorMode: p.anchorMode, clip: p.clip, clipChars: p.clipChars, noImg: p.noImg, stripSpace: p.stripSpace, scopes: p.scopes, mark: p.mark, cmp: p.cmp });
    deepEq(sem(p1), sem(p2), '旧写法与优化写法只差原文顺序，运行时语义完全一致');
  });
};
