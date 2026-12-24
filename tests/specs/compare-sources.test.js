/* tests/specs/compare-sources.test.js — 【R2】比对子系统 · 来源层
 * ----------------------------------------------------------------------------
 * 锁「这张卡里有什么」：字段别名、从单元格认出字段名、取字段值。
 * 重点回归两条历史病：
 *   ① 面板 append 的判定标记 / 政策徽标不能让字段名认不出来（只能从右端逆序剥）；
 *   ② 值格里的证据行不能被当成字段值（同一张卡二次渲染会判错）。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const S = KH.Compare.Sources;
  const card = (html) => { const d = H.el('div', {}, []); d.innerHTML = html; return d; };
  const tableOf = (d) => d.querySelectorAll('table')[0];

  suite('比对来源 · 字段识别与取值（R2）');
    test('fieldKey：五个基础字段 + 核准主体信息/旧名兼容 + APP备案主办单位别名', () => {
      eq(S.fieldKey('主标题'), 'title');
      eq(S.fieldKey('应用名称'), 'title');
      eq(S.fieldKey('开发者'), 'dev');
      eq(S.fieldKey('核准主体信息'), 'entity', '真实环境改版后的新行名必须认成 entity');
      eq(S.fieldKey('核准主体名称'), 'entity');
      eq(S.fieldKey('APP备案主办单位'), 'entity');
      eq(S.fieldKey('隐私政策链接'), 'link');
      eq(S.fieldKey('无关字段'), '');
    });

    test('labelText：判定标记 / 政策徽标 / 展开区都从右端剥掉', () => {
      const d = card('<table class="kh-table-fetch"><tbody><tr>' +
        '<td class="kh-table-label">隐私政策<span class="kh-policy-flag">名</span><span class="kh-verdict">✔ 一致</span></td>' +
        '<td>x</td></tr></tbody></table>');
      const td = tableOf(d).querySelectorAll('tr')[0].querySelectorAll('td')[0];
      eq(S.labelText(td), '隐私政策');
      eq(S.fieldKeysOf(td)[0], 'policy');
    });

    test('★ 2.0.19.8 值格被「只显示一行」裁过：取值必须回到 data-khfull 的全文', () => {
      /* 用户 m05608：卡片值限了字数后，隐私政策比对拿 textContent 当正文，只剩 11 字。 */
      const d = card('<table class="kh-table-fetch"><tbody>' +
        '<tr><td class="kh-table-label">隐私政策</td><td class="kh-val-clip">' +
        '<div class="kh-val-box" data-khfull="https://oanew.xdtzjt.cn:3102/public/privacy-policy" ' +
        'title="https://oanew.xdtzjt.cn:3102/public/privacy-policy">https://oa…</div></td></tr>' +
        '</tbody></table>');
      const t = tableOf(d);
      const td = t.querySelectorAll('tr')[0].querySelectorAll('td')[1];
      eq(S.cellValue(td), 'https://oanew.xdtzjt.cn:3102/public/privacy-policy');
      eq(S.readFields(t).policy, 'https://oanew.xdtzjt.cn:3102/public/privacy-policy');
    });

    test('合并行：一个值被多个字段名共用，任一侧都能取到', () => {
      const d = H.el('div', {}, []);
      d.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '开发者', rows: [[{ t: '北京甲科技有限公司' }]], opt: null },
        { label: '核准主体名称', rows: [[{ t: '北京甲科技有限公司' }]], opt: null }
      ]);
      const t = tableOf(d);
      const trs = t.querySelectorAll('tr');
      eq(trs.length, 1, '同值字段合并成一行');
      const labels = S.labelsOf(trs[0].querySelectorAll('td')[0]);
      truthy(labels.indexOf('开发者') >= 0 && labels.indexOf('核准主体名称') >= 0, labels.join('/'));
      eq(S.readFields(t).dev, '北京甲科技有限公司');
      eq(S.readFields(t).entity, '北京甲科技有限公司');
      eq(S.field(t, '开发者').value, '北京甲科技有限公司');
    });

    test('合并行：新行名「核准主体信息」与开发者同值时，两边都能取到', () => {
      const d = H.el('div', {}, []);
      d.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '开发者', rows: [[{ t: '北京甲科技有限公司' }]], opt: null },
        { label: '核准主体信息', rows: [[{ t: '北京甲科技有限公司' }]], opt: null }
      ]);
      const t = tableOf(d);
      const trs = t.querySelectorAll('tr');
      eq(trs.length, 1, '新行名也要参与同值合并');
      const labels = S.labelsOf(trs[0].querySelectorAll('td')[0]);
      truthy(labels.indexOf('开发者') >= 0 && labels.indexOf('核准主体信息') >= 0, labels.join('/'));
      eq(S.readFields(t).dev, '北京甲科技有限公司');
      eq(S.readFields(t).entity, '北京甲科技有限公司');
      eq(S.field(t, '核准主体信息').value, '北京甲科技有限公司');
    });

    test('★ 2.0.19.8 集成：真按 ~N 渲染过的政策格，readFields 仍拿到完整 URL', () => {
      const d = H.el('div', {}, []);
      d.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '隐私政策', rows: [[{ t: 'https://oanew.xdtzjt.cn:3102/public/privacy-policy' }]],
          opt: { clip: true, clipChars: 8 } }
      ]);
      const f = S.readFields(tableOf(d));
      eq(f.policy, 'https://oanew.xdtzjt.cn:3102/public/privacy-policy', '裁切只裁显示，取值必须是全文');
    });

    test('★ T-04 集成：PDF 链接的「PDF」占位牌不污染字段值，政策来源仍是可抓取 URL', () => {
      const url = 'https://a.example/policy/sample.pdf';
      const ph = '\u0001KHPDF\u0001' + '|' + encodeURIComponent(url) + '\u0001ENDPDF\u0001';
      const d = H.el('div', {}, []);
      /* 与 cellText 的真实输出同形：PDF 占位符 + 锚点自己的文字（这里就是 URL）。 */
      d.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '隐私政策', rows: [[{ t: ph + url }]], opt: null }
      ]);
      const t = tableOf(d);
      const td = t.querySelectorAll('tr')[0].querySelectorAll('td')[1];
      truthy(!!td.querySelector('.khin-pdf'), '值格里确实渲染出 PDF 占位牌');
      eq(S.readFields(t).policy, url, 'readFields 不得把牌面文字读成链接的一部分');
      eq(S.policySource(S.readFields(t)).from, 'policy', 'PDF 政策链接必须被识别为可抓取来源');
      /* 锚文本本来不是 URL（「下载政策」）时，只去掉牌面，原锚文本仍保留。 */
      d.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '隐私政策', rows: [[{ t: ph + '下载政策' }]], opt: null }
      ]);
      eq(S.readFields(tableOf(d)).policy, '下载政策');
    });

    test('★ 2.0.22.11 自动抓取子项挂在图片值格内：取父字段值时剥掉子项文本，不把登记号等读成父字段值', () => {
      const src = 'https://img.example.com/app-cert.png';
      const ph = '\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001';
      const d = H.el('div', {}, []);
      d.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '截图', rows: [[{ t: '见图' + ph }]], opt: null, ocr: false },
        { label: '登记号', rows: [[{ t: '2025SA0239675' }]], opt: null, ocr: true, auto: true, sourceSrc: src }
      ]);
      const t = tableOf(d);
      const trs = t.querySelectorAll('tr');
      const tds = trs[0].querySelectorAll('td');
      truthy(String(tds[1].textContent || '').indexOf('2025SA0239675') >= 0, '子项确实渲染在父值格内');
      eq(S.cellValue(tds[1]).indexOf('登记号'), -1, '父值里不许混入自动子项标签：' + S.cellValue(tds[1]));
      eq(S.cellValue(tds[1]).indexOf('2025SA0239675'), -1, '父值里不许混入自动子项值');
      eq(S.readFields(t).dev, '', '读取器仍可运行且不把登记号误认成开发者');
    });

    test('field：行在值空也算 found（区分「没这一行」与「这一行是空的」）', () => {
      const d = card('<table class="kh-table-fetch"><tbody>' +
        '<tr><td class="kh-table-label">开发者</td><td></td></tr>' +
        '</tbody></table>');
      const got = S.field(tableOf(d), '开发者');
      truthy(got.found, '行在');
      eq(got.value, '');
      eq(S.field(tableOf(d), '著作权人').found, false);
    });

    test('field：值格里的证据行不算字段值', () => {
      const d = card('<table class="kh-table-fetch"><tbody><tr>' +
        '<td class="kh-table-label">著作权人</td>' +
        '<td>北京甲科技有限公司<span class="kh-evidence">值：北京甲科技有限公司 源：本页抓取 原页 ↗</span></td>' +
        '</tr></tbody></table>');
      eq(S.field(tableOf(d), '著作权人').value, '北京甲科技有限公司');
    });

    test('policySource：抓取值本身是 URL，或另有链接字段', () => {
      eq(S.policySource({ policy: 'https://a.example/p' }).from, 'policy');
      eq(S.policySource({ policy: '正文内容', link: 'https://a.example/p' }).from, 'link');
      eq(S.policySource({ policy: '正文内容' }), null);
    });
};
