/* tests/specs/cmp-baseline-fallback.test.js — 【2.0.19.29】比对基准 · 抓取表兜底
 * ----------------------------------------------------------------------------
 * 用户现场：「APP电子版权证书授权书」卡片里登记号/著作权人**已经自动抓取进表**，
 * 但 `#比` 仍报「没取到值」——老路径只从锚点往上找那张卡，锚点为空/不在卡里就全丢。
 * 这版加兜底：同一 root 下所有 `table.kh-table-fetch` 里按字段名取值，**唯一值才采用**。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const O = KH.ImgOcr;
  const src = fs.readFileSync(path.join(__dirname, '../../src/features/img-ocr.js'), 'utf8');

  const mount = (html) => {
    const box = H.el('div', {}, []);
    box.innerHTML = html;
    document.body.appendChild(box);
    return box;
  };
  const drop = (el) => { if (el && el.parentNode) el.parentNode.removeChild(el); };
  const rule = { meta: { imgOcrNeed: '登记号#比、著作权人#比', imgOcrKeyword: '' } };
  const valsOf = (reqs, name) => {
    const one = (reqs || []).filter((r) => r && r.name === name)[0];
    return one ? (one.values || []) : [];
  };

  suite('比对基准 · 抓取表兜底（2.0.19.29）');

  test('★ 锚点为空时，从整页抓取表的唯一值当基准', () => {
    const box = mount('<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">登记号</td><td>浙作登字-2024-A-00012345</td></tr>' +
      '<tr><td class="kh-table-label">著作权人</td><td>某某科技有限公司</td></tr>' +
      '</tbody></table>');
    try {
      const reqs = O.cmpReqs(rule, '', null, '');
      eq(valsOf(reqs, '登记号')[0], '浙作登字-2024-A-00012345');
      eq(valsOf(reqs, '著作权人')[0], '某某科技有限公司');
    } finally { drop(box); }
  });

  test('★ 两处不同值时一个都不取（不猜）', () => {
    const a = mount('<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">登记号</td><td>浙作登字-2024-A-0001</td></tr>' +
      '</tbody></table>');
    const b = mount('<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">登记号</td><td>浙作登字-2024-A-0002</td></tr>' +
      '</tbody></table>');
    try {
      const reqs = O.cmpReqs({ meta: { imgOcrNeed: '登记号#比' } }, '', null, '');
      eq(valsOf(reqs, '登记号').length, 0);
    } finally { drop(a); drop(b); }
  });

  test('★ 2.0.22.11 优化⑤：无 data-khfull 时父字段基准不混入自动子项文字', () => {
    const box = mount('<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">截图</td><td><button id="cmp-anchor">查看</button></td></tr>' +
      '<tr><td class="kh-table-label">登记号</td>' +
      '<td>2025SA0239675<details class="kh-auto-kids" open><summary>自动识别 1 项</summary>' +
      '<div class="kh-auto-kv"><span class="kh-auto-k">子项编号</span><span class="kh-auto-v">9999SR0000001</span></div></details>' +
      '<span class="kh-verdict">✓ 一致</span></td></tr>' +
      '</tbody></table>');
    try {
      const anchor = box.querySelector('#cmp-anchor');
      const reqs = O.cmpReqs({ meta: { imgOcrNeed: '登记号#比' } }, '截图', anchor, '');
      eq(valsOf(reqs, '登记号')[0], '2025SA0239675', '父字段基准只能是父值本身');
    } finally { drop(box); }
  });

  test('★ ghost 候选行与锚点自己那一行都不算基准', () => {
    const box = mount('<table class="kh-table-fetch"><tbody>' +
      '<tr data-kh-ghost="1"><td class="kh-table-label">登记号</td><td>草稿值-0000</td></tr>' +
      '<tr><td class="kh-table-label">登记号</td><td>浙作登字-2024-A-00012345</td></tr>' +
      '</tbody></table>');
    try {
      const reqs = O.cmpReqs({ meta: { imgOcrNeed: '登记号#比' } }, '', null, '');
      eq(valsOf(reqs, '登记号')[0], '浙作登字-2024-A-00012345');
    } finally { drop(box); }
  });

  test('★ 契约：老路径保留、兜底只认唯一值', () => {
    truthy(src.indexOf('function cardFetchedValuesByAnchor(anchor, wantName)') > 0);
    truthy(src.indexOf('function cardFetchedValues(anchor, wantName)') > 0);
    truthy(src.indexOf('const pushRoot = (r0) => {') > 0, '锚点 root 与面板根一起当候选');
    truthy(src.indexOf('roots[ri].querySelectorAll(\'table.kh-table-fetch\')') > 0, '多 root 逐个收集表格');
    truthy(src.indexOf("tr.getAttribute('data-kh-ghost')") > 0);
    truthy(src.indexOf('if (all.length === 1) return all;') > 0);
  });

  /* 【2.0.22.14 · 用户补报 → 2.0.25 需求①】著作权人不再 OCR 提取进表，改为核验命中后由官方记录
   * 回写成顶层行；登记号仍是来源字段下的自动子项。这里用产品真实渲染器生成结构，锁住取数与落色。 */
  const F = KH.Fetch;
  const S = KH.Compare.Sources;
  const srcA = 'https://img.example.com/app-cert.png';
  const phA = '\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(srcA) + '\u0001ENDIMG\u0001';
  const certRows = [
    { label: '截图', rows: [[{ t: '见图' + phA }]], opt: null, ocr: false },
    { label: '著作权人', rows: [[{ t: '南京大耳狗科技有限公司' }]], opt: null, ocr: false,
      official: { num: '2026SA0129087', at: Date.now(), owners: ['南京大耳狗科技有限公司'], source: '版权监测站点综合查询' } },
    { label: '登记号', rows: [[{ t: '2026SA0129087' }]], opt: null, ocr: true, auto: true, sourceSrc: srcA }
  ];

  await test('★ 证书：官方著作权人行 + 登记号自动子项都能当基准，父字段「截图」仍只读父值', () => {
    const box = mount(F.rowsToTableHtml(certRows));
    try {
      const table = box.querySelector('table.kh-table-fetch');
      eq(S.autoRows(table).length, 1, '自动子项只剩登记号一条');
      eq(S.field(table, '著作权人').found, true);
      eq(S.field(table, '著作权人').value, '南京大耳狗科技有限公司', '官方回写的著作权人可读');
      eq(S.field(table, '登记号').value, '2026SA0129087');
      truthy(!S.field(table, '截图').value.includes('南京'), '父字段截图不把自己子项的值吞进去');
      const reqs = O.cmpReqs({ meta: { imgOcrNeed: '登记号#比、著作权人#比' } }, '', null, '');
      eq(valsOf(reqs, '著作权人')[0], '南京大耳狗科技有限公司', '证书侧比对基准能拿到官方核验回写值');
      eq(valsOf(reqs, '登记号')[0], '2026SA0129087');
    } finally { drop(box); }
  });

  await test('★ 授权书 ↑ 比证书：装饰器可给官方著作权人行/嵌套登记号子项落一致底色与悬停详情', () => {
    const rows = certRows.concat([{ label: '授权方', rows: [[{ t: '南京大耳狗科技有限公司' }]], opt: null }]);
    const box = mount(F.rowsToTableHtml(rows));
    try {
      const table = box.querySelector('table.kh-table-fetch');
      const p = Object.create(KH.ImportantNote.panel);
      KH.ImportantNote._decorateCopyFields(box);
      p.decorateChecks(box, { pairs: KH.Compare.Rules.pairsOfLabels('著作权人#比=授权方,登记号#比=授权方') });
      const autoKv = table.querySelectorAll('.kh-auto-kv');
      eq(autoKv.length, 1, '自动子项只剩登记号');
      const ownerTr = [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('.kh-table-label') && tr.querySelector('.kh-table-label').textContent === '著作权人');
      truthy(ownerTr, '官方著作权人作为顶层行渲染');
      eq(ownerTr.getAttribute('data-kh-verdict'), 'same', '官方著作权人参与比对并判一致');
      falsy(ownerTr.querySelectorAll('td')[1].style.background, '【2026-12-23】官方著作权人行的内容格不再铺内联结论色，统一走主题内容面');
      eq(ownerTr.querySelector('.kh-verdict'), null, '行内不再画符号');
      const ownerTip = String(ownerTr.querySelectorAll('td')[1].getAttribute('title') || '');
      truthy(ownerTip.indexOf('一致') >= 0 && ownerTip.indexOf('南京大耳狗科技有限公司') >= 0, '悬停给出结论与两边原值：' + ownerTip);
      const regTip = String(autoKv[0].querySelector('.kh-auto-v').getAttribute('title') || '');
      eq(autoKv[0].getAttribute('data-kh-verdict'), 'diff');
      truthy(regTip.indexOf('不一致') >= 0 && regTip.indexOf('点击复制') >= 0, '登记号悬停同时保留结论与复制底提示：' + regTip);
      const authRow = [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('.kh-table-label') && tr.querySelector('.kh-table-label').textContent === '授权方');
      truthy(authRow, '授权方仍留在顶层，没有被同值合并吞进证书子项');
      eq(authRow.getAttribute('data-kh-verdict'), 'same', '授权书侧的比对对象也判一致');
      falsy(authRow.querySelectorAll('td')[1].style.background, '【2026-12-23】授权书对应字段也不铺内联结论色，统一走主题内容面');
    } finally { drop(box); }
  });

  await test('★ 官方著作权人行/自动登记号子项：不一致也落独立底色，不显示行内符号，未配 #比 的不误判', () => {
    const rows = certRows.concat([{ label: '授权方', rows: [[{ t: '上海另一个科技有限公司' }]], opt: null }]);
    const box = mount(F.rowsToTableHtml(rows));
    try {
      const table = box.querySelector('table.kh-table-fetch');
      const p = Object.create(KH.ImportantNote.panel);
      KH.ImportantNote._decorateCopyFields(box);
      p.decorateChecks(box, { pairs: KH.Compare.Rules.pairsOfLabels('著作权人#比=授权方') });
      const kv = table.querySelectorAll('.kh-auto-kv')[0];
      truthy(kv, '自动登记号子项仍在');
      const ownerTr = [...table.querySelectorAll('tr')].find((tr) => tr.querySelector('.kh-table-label') && tr.querySelector('.kh-table-label').textContent === '著作权人');
      truthy(ownerTr, '官方著作权人顶层行在');
      eq(ownerTr.getAttribute('data-kh-verdict'), 'diff');
      falsy(ownerTr.querySelectorAll('td')[1].style.background, '【2026-12-23】不一致也不铺内联结论色，状态保留在行属性上');
      eq(ownerTr.querySelector('.kh-verdict'), null);
      eq(kv.getAttribute('data-kh-auto-sig'), null, '未配 #比 的登记号不被误判');
      eq(kv.getAttribute('data-kh-verdict'), null);
    } finally { drop(box); }
  });
};
