/* tests/specs/cmp-baseline-fallback.test.js — 【2.0.19.29】比对基准 · 抓取表兜底
 * ----------------------------------------------------------------------------
 * 用户现场：「APP电子版权证书授权书」卡片里登记号/著作权人**已经自动抓取进表**，
 * 但 `#比` 仍报「没取到值」——老路径只从锚点往上找那张卡，锚点为空/不在卡里就全丢。
 * 这版加兜底：同一 root 下所有 `table.kh-table-fetch` 里按字段名取值，**唯一值才采用**。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy } = H;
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
};
