/* tests/specs/share-short.test.js — 2.0.20.2 · 用户 m16306：分享码太长（长到发不出去） */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy, deepEq } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const S = KH.Store;

  suite('share · 分享码只装非默认字段（2.0.20.2）');

  await test('★ 同一份配置：精简后的分享码明显更短，但解出来还是同一份东西', async () => {
    const rich = (i) => ({
      id: 'k' + i, text: '关键词' + i, note: '', groupId: '', enabled: true,
      caseSensitive: false, wholeWord: false, useRegex: false, bgColor: '', textColor: '',
      important: false, importantNote: '', cellVerifyEnabled: false, cellVerify: '',
      cellVerifyMatchMode: 'include', cellVerifyCaseSensitive: false, cellVerifyUseRegex: false,
      fetchLabels: '应用截图@2#图|开发者#比', fetchEnabled: true, fetchScope: 'auto',
      createdAt: 1700000000000 + i, updatedAt: 1700000000000 + i
    });
    const cfg = { keywords: Array.from({ length: 60 }, (_, i) => rich(i)), groups: [], siteRules: [], siteDisabledMap: {} };
    const res = await S.exportShare(cfg);
    truthy(res.ok, res.error);
    const oldBytes = await S._gzip(S.sharePayload(cfg));
    const oldLen = S.SHARE_PREFIX.length + S._b64u(oldBytes).length;
    truthy(res.code.length < oldLen * 0.7, '60 个词的配置，精简后应至少短三成：新 ' + res.code.length + ' vs 旧 ' + oldLen);
    const dec = await S.decodeShare(res.code);
    eq((dec.data.keywords || []).length, 60, '一个词都不能少');
    const k0 = dec.data.keywords[0];
    eq(k0.text, '关键词0');
    eq(k0.fetchLabels, '应用截图@2#图|开发者#比', '非默认字段必须原样带走');
  });

  await test('★ 默认值在导入端补回来：少了 enabled/caseSensitive 不等于改了行为', async () => {
    const res = await S.exportShare({ keywords: [{ id: 'k1', text: '交友', enabled: true, caseSensitive: false }], groups: [], siteRules: [], siteDisabledMap: {} });
    truthy(res.ok, res.error);
    const dec = await S.decodeShare(res.code);
    const raw = dec.data.keywords[0];
    falsy('enabled' in raw && raw.enabled === true, '与默认值相同的键不必写进分享码');
    let patched = null;
    const cfg = { keywords: [], groups: [], siteRules: [], siteDisabledMap: {} };
    const S2 = Object.assign({}, S, { patch: async (o) => { patched = o; } });
    await S2.importShare(res.code, { mode: 'merge' }, cfg);
    const k = (patched && patched.keywords && patched.keywords[0]) || {};
    eq(k.text, '交友');
    eq(k.enabled, true, '默认启用要补回来');
    eq(k.caseSensitive, false, '默认不区分大小写要补回来');
  });

  await test('★ 单关键词分享：只带这个词，不带整份配置（2.0.21.7 · m03390）', async () => {
    const cfg = {
      keywords: [
        { id: 'k1', text: '交友', fetchLabels: '应用截图@2#图', bgColor: '#ff0' },
        { id: 'k2', text: '贷款', fetchLabels: '截图' }
      ],
      groups: [{ id: 'g1', name: '金融' }],
      siteRules: [{ id: 's1', pattern: 'a.com' }],
      siteDisabledMap: { 'b.com': true },
      imgOcr: { defaultMax: 6, engine: 'tesseract' }
    };
    const res = await S.exportShare(cfg, { keyword: cfg.keywords[0] });
    truthy(res.ok, res.error);
    const dec = await S.decodeShare(res.code);
    eq((dec.data.keywords || []).length, 1, '只应带一个词');
    eq(dec.data.keywords[0].text, '交友');
    eq(dec.data.keywords[0].fetchLabels, '应用截图@2#图', '这个词自己的细配置要完整带走');
    eq(dec.data.siteRules, undefined, '站点规则是整份配置的东西，不跟单关键词走');
    eq(dec.data.groups, undefined, '分组不跟单关键词走');
    eq(dec.data.styles, undefined, '样式不跟单关键词走');
    eq((dec.data.meta || {}).scope, 'keyword');
  });

  await test('单关键词已不存在：返回人话错误，不生成空码', async () => {
    const cfg = { keywords: [{ id: 'k1', text: '交友' }] };
    const res = await S.exportShare(cfg, { keyword: { id: 'gone', text: '已删除' } });
    falsy(res.ok, '找不到就不该生成分享码');
    truthy(/不在配置/.test(res.error), '错误要说人话：' + res.error);
  });

  await test('★ 图片识别的两个档位仍随分享码走（不能因为精简被丢掉）', async () => {
    const res = await S.exportShare({ keywords: [], groups: [], siteRules: [], siteDisabledMap: {}, imgOcr: { defaultMax: 6, engine: 'tesseract' } });
    truthy(res.ok, res.error);
    const dec = await S.decodeShare(res.code);
    const ic = (dec.data.styles || {}).imgOcr || {};
    eq(ic.defaultMax, 6);
    eq(ic.engine, 'tesseract');
  });
};