/* tests/specs/req-20261218-label-term.test.js — 2026-12-18 测试版需求
 * ① 期限提取进表的子项不再设可折叠抬头：只有期限（「至 yyyy-mm-dd」）的自动子项直接静态展示；
 * ② 标签格末尾带必填星号（如 `应用功能类型<span class="textred">*</span>`）时，标签仍能匹配，
 *    值为 el-cascader 下拉标签文本也能照常抓到；取值侧不改动。 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy, deepEq } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const F = KH.Fetch;
  const doc = global.document;
  const flat = (list) => (list || []).map((f) => f.label + '=' + (f.rows || []).map((r) => r.map((c) => c.t).join('/')).join('|'));
  const autoPh = (s) => '\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书')
    + '|' + encodeURIComponent(s) + '\u0001ENDIMG\u0001';
  const autoParent = (src) => ({ label: '截图', rows: [[{ t: '见图' + autoPh(src) }]], opt: null, ocr: false });
  const autoRow = (src, label, value) => ({
    label: label || '登记号', rows: [[{ t: value || '2025SA0239675' }]], opt: null, ocr: true,
    auto: true, sourceSrc: src
  });

  suite('2.0.23.11 · 期限子项无抬头静态直显 / 标签必填星号容错');

  /** 造一张真表格：标签格 = `<span>label</span><span class="textred">star</span>`，值格 = el-cascader 标签文本 */
  function cascaderTable(labelText, star, valueText) {
    const t = H.el('table');
    const tb = H.el('tbody'); t.appendChild(tb);
    const tr = H.el('tr'); tb.appendChild(tr);
    const tdL = H.el('td'); tr.appendChild(tdL);
    const s1 = H.el('span'); s1.appendChild(H.txt(labelText)); tdL.appendChild(s1);
    if (star) {
      const s2 = H.el('span', { class: 'textred' }); s2.appendChild(H.txt(star)); tdL.appendChild(s2);
    }
    const tdV = H.el('td'); tr.appendChild(tdV);
    const d1 = H.el('div'); tdV.appendChild(d1);
    const d2 = H.el('div'); d1.appendChild(d2);
    const cas = H.el('div', { class: 'el-cascader el-cascader--mini is-disabled' });
    cas.style.width = '100%';
    d2.appendChild(cas);
    cas.appendChild(H.el('div', { class: 'el-input el-input--mini is-disabled el-input--suffix' }));
    const tags = H.el('div', { class: 'el-cascader__tags' }); cas.appendChild(tags);
    const tag = H.el('span', { class: 'el-tag el-tag--info el-tag--mini el-tag--light' }); tags.appendChild(tag);
    const inner = H.el('span'); inner.appendChild(H.txt(valueText)); tag.appendChild(inner);
    t.rows = [tr]; tr.rowIndex = 0; tr.cells = tr.children; tr.cells.forEach((c, i) => { c.cellIndex = i; });
    doc.body.appendChild(t);
    return { table: t, labelHit: s1.childNodes[0], valueCell: tdV };
  }

  await test('★ 需求②：真表格「应用功能类型*」标签 + el-cascader 下拉标签值「交友类」⇒ 抓得到且值原样', () => {
    for (const star of ['*', '＊', ' * ']) {
      const f = cascaderTable('应用功能类型', star, '交友类');
      try {
        const got = F.extractFor(f.labelHit, '应用功能类型');
        deepEq(flat(got), ['应用功能类型=交友类'], '必填星号 ' + JSON.stringify(star) + ' 不得挡住标签匹配：' + JSON.stringify(got));
        eq(F.cellText(f.valueCell, false), '交友类', 'el-cascader__tags 内的枚举值仍是友好文本');
      } finally { doc.body.removeChild(f.table); }
    }
    const keep = cascaderTable('应用功能类型', '*', '交友类*');
    try {
      deepEq(flat(F.extractFor(keep.labelHit, '应用功能类型')), ['应用功能类型=交友类*'],
        '只容忍标签末尾星号，不改提取到的值本身（值里的 * 保留）');
    } finally { doc.body.removeChild(keep.table); }
    const other = cascaderTable('应用功能类型说明', '*', '交友类');
    try {
      deepEq(flat(F.extractFor(other.labelHit, '应用功能类型')), [],
        '只剥末尾必填星号，不做前缀/模糊匹配：标签名不一致仍不抓');
    } finally { doc.body.removeChild(other.table); }
  });

  await test('★ 需求②：假表格（div 行）标签格带必填星号装饰时同样能抓到右侧值', () => {
    const wrap = H.el('div');
    const row = H.el('div', { class: 'row' });
    const lab = H.el('div', { class: 'cell' });
    const span = H.el('span'); span.appendChild(H.txt('应用功能类型'));
    const req = H.el('span', { class: 'textred' }); req.appendChild(H.txt('*'));
    lab.appendChild(span); lab.appendChild(req);
    const val = H.el('div', { class: 'cell' });
    const valSpan = H.el('span'); valSpan.appendChild(H.txt('交友类')); val.appendChild(valSpan);
    row.appendChild(lab); row.appendChild(val); wrap.appendChild(row); doc.body.appendChild(wrap);
    try {
      const got = F.extractFromFakeTable(val, F.parseLabels('应用功能类型'));
      deepEq(flat(got), ['应用功能类型=交友类'], '假表格标签带星号也按同一容错口径抓到值：' + JSON.stringify(got));
    } finally { doc.body.removeChild(wrap); }
  });

  await test('★ 需求①：期限自动子项只有「至 yyyy-MM-dd」⇒ 无 details/summary/核验抬头，静态直接展示', () => {
    const src = 'https://img.example.com/auth.png';
    const html = F.rowsToTableHtml([autoParent(src), autoRow(src, '授权期限', '至 2026-12-31')]);
    truthy(html.indexOf('<div class="kh-auto-kids kh-auto-term" data-kh-auto-term="1">') >= 0, '期限子项是静态 .kh-auto-term 容器：' + html);
    falsy(html.indexOf('<details') >= 0, '期限子项不再有可折叠 details：' + html);
    falsy(html.indexOf('<summary') >= 0, '期限子项没有 summary 抬头（也就没有展开箭头）：' + html);
    falsy(html.indexOf('kh-auto-status') >= 0 || html.indexOf('kh-auto-title') >= 0, '单条期限不挂核验胶囊/自动识别抬头');
    truthy(html.indexOf('data-kh-kind="term" data-kh-label="授权期限"') >= 0, '语义仍是期限行，label 留在数据属性供下游读取');
    truthy(html.indexOf('<span class="kh-auto-v kh-auto-line" title="至 2026-12-31">至 2026-12-31</span>') >= 0,
      '值直接展示「至 2026-12-31」，无可见字段标题：' + html);
    truthy(html.indexOf('<span class="kh-auto-k"') < 0, '不出现可见字段名标题');
  });

  await test('★ 需求①：#期 挂在非「期限」命名字段（如授权书）时靠 term 标记仍走静态直显', () => {
    const src = 'https://img.example.com/auth2.png';
    const row = Object.assign(autoRow(src, '授权书', '至 2028-08-31'), { term: true });
    const html = F.rowsToTableHtml([autoParent(src), row]);
    falsy(html.indexOf('<details') >= 0 || html.indexOf('<summary') >= 0, 'label 叫「授权书」也按期限行静态直显：' + html);
    truthy(html.indexOf('data-kh-kind="term" data-kh-label="授权书"') >= 0, 'kind 归为 term，label 保留原字段名');
    truthy(html.indexOf('title="至 2028-08-31">至 2028-08-31</span>') >= 0, '值完整展示');
    const fsSrc = readSrc('src/features/fetch.js');
    truthy(/term: !!\(e && \(e\.termOf \|\| e\.term\)\)/.test(fsSrc), 'computeBlock 把 extra 的 termOf/term 带到渲染项');
    truthy(/term: !!m\.term/.test(fsSrc), 'rowsToTableHtml 的 items 保留 term 标记');
    truthy(/\.kh-auto-kids\.kh-auto-term \{ padding: 4px 6px 5px; \}/.test(readSrc('src/features/important-note.js')),
      '静态期限块保留与展开子项一致的卡片内边距');
  });

  await test('★ 需求①：混合子项（登记号 + 期限）⇒ 登记号仍可折叠带核验胶囊，期限静态直显不随收起隐藏', () => {
    const src = 'https://files.example.com/mixed.png';
    const termRow = Object.assign(autoRow(src, '授权书', '至 2028-08-31'), { term: true });
    const html = F.rowsToTableHtml([autoParent(src), autoRow(src, '登记号', '2026SA0129087'), termRow]);
    truthy(html.indexOf('<details class="kh-auto-kids"><summary><span class="kh-auto-status" data-kh-reg-state="idle">核验</span></summary>') >= 0,
      '非期限子项保持原折叠结构：' + html);
    truthy(html.indexOf('<div class="kh-auto-kids kh-auto-term" data-kh-auto-term="1">') >= 0, '期限另起静态直显块');
    const detClose = html.indexOf('</details>');
    const detOpen = html.indexOf('<details class="kh-auto-kids">');
    const termPos = html.indexOf('kh-auto-term');
    truthy(detOpen >= 0 && detClose > detOpen && termPos > detClose, '期限块在 details 之外、位于其后，不随收起被隐藏');
    falsy(html.slice(detOpen, detClose).indexOf('至 2028-08-31') >= 0, 'details 内不含期限值，收起时期限仍直接可见');
    truthy(html.indexOf('2026SA0129087') > detOpen && html.indexOf('2026SA0129087') < detClose, '登记号仍在可折叠块内');
    truthy(html.indexOf('至 2028-08-31') > termPos, '期限值位于静态块内');
    eq((html.match(/class="kh-auto-kv"/g) || []).length, 2, '两条子项各渲染一次（登记号 + 期限），不丢不重');
  });
};
