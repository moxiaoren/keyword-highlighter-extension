/* tests/specs/fetch.test.js — 抓取单源：标签解析 / 视觉行 / 合并块 / 多行表格 / 触发判据 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

/** 造一个真表格：tr 由 td 组成 */
function table(rows) {
  const t = H.el('table');
  const tbody = H.el('tbody');
  t.appendChild(tbody);
  for (const cells of rows) {
    const tr = H.el('tr');
    for (const c of cells) {
      const td = H.el('td');
      if (typeof c === 'string') td.appendChild(H.txt(c));
      else if (c && c.html) { for (const n of c.html) td.appendChild(n); }
      else if (c && c.text != null) td.appendChild(H.txt(c.text));
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  // 补上引擎用到的表格访问器（垫片不实现 HTMLTableElement）
  t.rows = tbody.children.map((tr, ri) => {
    tr.rowIndex = ri;                 // collectRightBlock 用它定位行
    tr.cells = tr.children;
    tr.cells.forEach((td, i) => { td.cellIndex = i; });
    return tr;
  });
  return t;
}

module.exports = async function run() {
  const { KH, H: Boot } = require('../bootstrap');
  const doc = global.document;
  const F = KH.Fetch;

  suite('fetch · parseLabels（分隔符与 #1 简单模式）');

  await test('四种分隔符都能切：| ｜ , ，', () => {
    const items = F.parseLabels('甲|乙｜丙,丁，戊');
    eq(items.map(i => i.label).join(','), '甲,乙,丙,丁,戊');
  });

  await test('★ 末尾 #1 = 简单模式（只取右邻一格），其余为整块模式', () => {
    const items = F.parseLabels('资质类型#1|驳回原因');
    eq(items[0].label, '资质类型');
    eq(items[0].simple, true);
    eq(items[1].label, '驳回原因');
    eq(items[1].simple, false);
  });

  await test('# 与 1 之间允许空格：`甲# 1`', () => {
    const items = F.parseLabels('甲# 1');
    eq(items[0].label, '甲');
    eq(items[0].simple, true);
  });

  await test('空白项被剔除', () => {
    eq(F.parseLabels(' | 甲 | | 乙 | ').length, 2);
    eq(F.parseLabels('').length, 0);
    eq(F.parseLabels(null).length, 0);
  });

  suite('fetch · cellVisualText（图文顺序 / 视觉行）');

  await test('★ 图文混排：图片必须留在**原位置**（不得被挪到行尾）', () => {
    /* 用户实测：`先看文字<div><img></div>再看结尾文字` 抓出来是「先看文字 / 再看结尾文字 / 图」。
     * 旧实现先扫完全部文本节点、再单独扫全部图片 → 图片永远落在最后。
     * 垫片没有真实几何（矩形全 0 → 走 fallback top），所以这里锁的是**文档顺序**；
     * "同一视觉行"（几何重叠）由 `_e2e` 组 4 的真浏览器用例锁。 */
    const td = H.el('td');
    td.appendChild(H.txt('先看文字'));
    const box = H.el('div');
    box.appendChild(H.el('img', { src: 'https://ex.com/a.png', alt: '图A' }));
    td.appendChild(box);
    td.appendChild(H.txt('再看结尾文字'));
    const lines = F.cellVisualText(td).split('\n');
    console.log('        cellVisualText = ' + JSON.stringify(lines));
    eq(lines.length, 3, '应是三行（文字 / 图 / 文字），实际 ' + JSON.stringify(lines));
    truthy(lines[0].indexOf('先看文字') >= 0, '第一行是文字，实际 ' + JSON.stringify(lines[0]));
    truthy(/KHIMG/.test(lines[1]), '第二行必须是**图片**（留在原位置），实际 ' + JSON.stringify(lines[1]));
    truthy(lines[2].indexOf('再看结尾文字') >= 0, '第三行是文字，实际 ' + JSON.stringify(lines[2]));
  });

  await test('★ 一格多图：按文档顺序逐张保留（顺序不得改变）', () => {
    const td = H.el('td');
    ['甲', '乙', '丙'].forEach((alt) => {
      const li = H.el('li');
      li.appendChild(H.el('img', { src: 'https://ex.com/' + alt + '.png', alt: alt }));
      td.appendChild(li);
    });
    const lines = F.cellVisualText(td).split('\n');
    console.log('        多图行数 = ' + lines.length);
    eq(lines.length, 3, '垫片无几何：每张图各自一行（真浏览器里同一视觉行会合成一行）');
    const at = (a) => lines.findIndex((l) => l.indexOf(encodeURIComponent(a)) >= 0);
    truthy(at('甲') < at('乙') && at('乙') < at('丙'), '三张图的顺序必须与文档一致，实际 ' + JSON.stringify(lines));
  });

  suite('fetch · 图片选项（仅图片 / 前 N 张 / 去重，v1.99.99.12）');

  const PH = (alt, src) => '\u0001KHIMG\u0001' + encodeURIComponent(alt) + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001';

  await test('parseLabels：`#图` 仅图片、`#3` 最多 3 张、`#图3` 组合；`#1` 仍是简单模式（不得被抢）', () => {
    const p = F.parseLabels('截图#图|图标#3|混合#图3|资质类型#1|名称');
    console.log('        ' + JSON.stringify(p));
    eq(p.length, 5);
    truthy(p[0].imgOnly && p[0].imgLimit === 0, '`#图` = 仅图片、不限张数');
    truthy(!p[1].imgOnly && p[1].imgLimit === 3, '`#3` = 最多 3 张（文字照旧）');
    truthy(p[2].imgOnly && p[2].imgLimit === 3, '`#图3` = 仅图片且最多 3 张');
    truthy(p[3].simple && !p[3].imgOnly && p[3].imgLimit === 0, '`#1` **仍是简单模式**（历史语义不能被图片选项抢走）');
    truthy(!p[4].imgOnly && !p[4].imgLimit && !p[4].simple, '无后缀 = 原样');
  });

  await test('★ applyImgPolicy：仅图片丢掉文字、保留图片', () => {
    const txt = '附件说明 ' + PH('图一', 'https://ex.com/a.png') + ' 以及 ' + PH('图二', 'https://ex.com/b.png');
    const out = F.applyImgPolicy(txt, { imgOnly: true, imgLimit: 0 }, { n: 0 });
    console.log('        仅图片 = ' + JSON.stringify(out));
    truthy(out.indexOf('附件说明') < 0 && out.indexOf('以及') < 0, '文字应被丢掉');
    eq(out.match(/KHIMG/g).length, 2, '两张图都要保留');
  });

  await test('★ 2026-11-18：`#图` 只留图片时，PDF 附件也要留下（不占图片名额、按文档顺序）', () => {
    const PDFPH = (name, src) => '\u0001KHPDF\u0001' + encodeURIComponent(name) + '|' + encodeURIComponent(src) + '\u0001ENDPDF\u0001';
    const txt = '说明 ' + PH('图一', 'https://ex.com/a.png') + ' 中间 ' + PDFPH('证书', 'https://cdn.ex.com/cert.pdf') + ' 尾巴 ' + PH('图二', 'https://ex.com/b.png');
    const out = F.applyImgPolicy(txt, { imgOnly: true, imgLimit: 1 }, { n: 0 });
    console.log('        仅图片 + PDF = ' + JSON.stringify(out));
    truthy(out.indexOf('说明') < 0 && out.indexOf('尾巴') < 0, '文字仍要丢掉');
    eq((out.match(/KHIMG/g) || []).length, 1, '图片仍受「前 N 张」限制（第 2 张被丢掉）');
    eq((out.match(/KHPDF/g) || []).length, 1, 'PDF 占位必须留下（用户口径：仅图片字段也要收 PDF 内容）');
    truthy(out.indexOf('KHPDF') > out.indexOf('KHIMG'), '顺序按文档来：图一 在 PDF 之前');
  });

  await test('★ 需求①：`#0` = 该字段的图既不识别、也不带进抓取内容（与 `#图` 意图相反）', () => {
    const p = F.parseLabels('包名#0|截图#图');
    console.log('        ' + JSON.stringify(p));
    eq(p[0].label, '包名', '`#0` 是后缀，不许被当成字段名的一部分');
    eq(p[0].noImg, true, '`#0` 必须解析成 noImg（多字段时"哪个字段要 OCR"的唯一开关）');
    eq(p[0].imgOnly, false, '`#0` 不是「仅图片」——文字照旧要抓');
    eq(p[0].imgLimit, 0, '`#0` 不设张数上限');
    eq(p[1].noImg, false, '别的字段不受影响');
    eq(F.parseLabels('图标#图#0')[0].noImg, true, '两个后缀意图相反时以 `#0` 为准（取更保守的那个）');

    const txt = '包名说明 ' + PH('logo', 'https://ex.com/logo.png') + ' 结束';
    const out = F.applyImgPolicy(txt, p[0], { n: 0 });
    console.log('        `#0` 正文 = ' + JSON.stringify(out));
    truthy(out.indexOf('KHIMG') < 0, '`#0` 字段正文里的图片占位符必须被摘掉（不带进抓取内容）');
    truthy(out.indexOf('包名说明') >= 0, '文字照旧留着（`#0` 只管图）');
    eq(F.suffixTextOf(p[0]), '#0', '徽标照旧显示，用户看得见自己配了什么');
  });

  await test('★ applyImgPolicy：前 N 张按**整字段**累计（跨单元格）', () => {
    const budget = { n: 0 };
    const a = F.applyImgPolicy(PH('1', 'https://ex.com/1.png') + ' ' + PH('2', 'https://ex.com/2.png'), { imgOnly: false, imgLimit: 3 }, budget);
    const b = F.applyImgPolicy(PH('3', 'https://ex.com/3.png') + ' ' + PH('4', 'https://ex.com/4.png'), { imgOnly: false, imgLimit: 3 }, budget);
    console.log('        第一格 = ' + JSON.stringify(a) + ' 第二格 = ' + JSON.stringify(b));
    eq(a.match(/KHIMG/g).length, 2, '第一格两张都留');
    eq(b.match(/KHIMG/g).length, 1, '第二格只留第 3 张（整字段前 3 张）');
    truthy(b.indexOf(encodeURIComponent('4')) < 0, '第 4 张应被丢掉');
  });

  await test('★ 2.0.9.2：`#图1,3` 点名第几张图（跨格累计；单序号仍是老语义）', () => {
    const p = F.parseLabels('截图#图1,3|图标#2,4|混合#图3|资质类型#1');
    console.log('        ' + JSON.stringify(p));
    eq(p[0].label, '截图', '逗号列表是后缀，不能留在字段名里');
    truthy(p[0].imgOnly, '`#图1,3` = 只要图片');
    eq(p[0].imgPick.join(','), '1,3', '解析成 [1,3]');
    truthy(!p[1].imgOnly && p[1].imgPick.join(',') === '2,4', '`#2,4` = 文字照留、图只留第 2、4 张');
    truthy(p[2].imgOnly && p[2].imgLimit === 3 && !p[2].imgPick.length, '`#图3` 仍是「最多 3 张」，没被解释成「第 3 张」');
    truthy(p[3].simple && !p[3].imgPick.length, '`#1` 仍是简单模式');
    eq(F.suffixTextOf(p[0]), '#图1,3', '展示串逐字回写');
    eq(F.suffixTextOf(p[1]), '#2,4', '不带图字时也回写序号');
    truthy(F.describeSuffix(p[0]).indexOf('第 1、3 张') >= 0, '人话描述要说清第几张');

    const budget = { n: 0 };
    const a = F.applyImgPolicy(PH('1', 'https://ex.com/1.png') + ' ' + PH('2', 'https://ex.com/2.png'), p[0], budget);
    const b = F.applyImgPolicy(PH('3', 'https://ex.com/3.png') + ' ' + PH('4', 'https://ex.com/4.png'), p[0], budget);
    console.log('        第一格 = ' + JSON.stringify(a) + ' 第二格 = ' + JSON.stringify(b));
    eq(a.match(/KHIMG/g).length, 1, '第一格只留第 1 张');
    truthy(a.indexOf('\u0001KHIMG\u00012|') < 0, '第 2 张应被丢掉');
    eq(b.match(/KHIMG/g).length, 1, '第二格只留第 3 张（序号跨格累计）');
    truthy(b.indexOf('\u0001KHIMG\u00014|') < 0, '第 4 张应被丢掉');
    truthy(!/[\u4e00-\u9fa5]/.test(a + b), '仅图片模式下文字不出现');
    truthy((a + b).indexOf('说法') < 0, '`#图1,3` 只留图、不留文字');
  });

  await test('★ 同一张图在两列各出现一次 → **两列都要保留**（刻意不去重）', () => {
    /* 用户给的结构里"最新版本/历史版本"两列放的是同一批图；按 src 去重会把一列吃空。 */
    const budget = { n: 0 };
    const one = PH('图一', 'https://ex.com/same.png');
    const out = F.applyImgPolicy(one + ' ', null, budget) + F.applyImgPolicy(one, null, budget);
    eq((out.match(/KHIMG/g) || []).length, 2, '同一 src 出现两次（两列）必须都保留');
  });

  await test('★ 仅图片的右格也算"有内容"（仅抓取模式要显示该条）', () => {
    const tbl = table([[{ html: [H.el('td')] }]]);   // 占位，下面手工拼更直观
    const tr = H.el('tr');
    const label = H.el('td'); label.appendChild(H.txt('应用截图'));
    const val = H.el('td');
    val.appendChild(H.el('img', { src: 'https://ex.com/a.png', alt: '图一' }));
    tr.appendChild(label); tr.appendChild(val);
    const tbody = H.el('tbody'); tbody.appendChild(tr);
    tbl.appendChild(tbody);
    truthy(F.triggerOk(label), '右格只有一张图、没有任何文字 → 仍应算"有内容"');
    const empty = H.el('td'); empty.appendChild(H.txt('-'));
    const tr2 = H.el('tr'); const l2 = H.el('td'); l2.appendChild(H.txt('备注'));
    tr2.appendChild(l2); tr2.appendChild(empty);
    const tb2 = H.el('tbody'); tb2.appendChild(tr2); tbl.appendChild(tb2);
    falsy(F.triggerOk(l2), '占位串 `-` 依旧不算内容（不得连坐）');
  });

  await test('★ 网页自己看图器浮层里的大图不抓（只跳图片，文字照旧）', () => {
    /* 用户实测：原网页"看大图"就是在单元格里再加一个 div 容器放大图 → 被我们抓成"又一张图"。
     * 判据：祖先里有 position:fixed|absolute 且覆盖视口 ≥60% 的容器 → 该图不算字段内容。 */
    const td = H.el('td');
    td.appendChild(H.txt('正常文字'));
    td.appendChild(H.el('img', { src: 'https://ex.com/thumb.png', alt: '缩略' }));
    global.getComputedStyle = (el) => ({ position: el.getAttribute && el.getAttribute('data-pos') || 'static' });
    const plain = (w, h) => ({ width: w, height: h });
    const origInnerW = global.window.innerWidth, origInnerH = global.window.innerHeight;
    global.window.innerWidth = 1000; global.window.innerHeight = 800;

    /* ① 普通父级（static）→ 照抓 */
    truthy(F.imgPlaceholder(td.querySelectorAll('img')[0]), '普通位置上的图应照旧抓');

    /* ② 浮层容器（absolute + 覆盖整屏）→ 不抓 */
    const overlay = H.el('div', { 'data-pos': 'absolute' });
    const big = H.el('img', { src: 'https://ex.com/big.png', alt: '大图' });
    overlay.appendChild(big);
    td.appendChild(overlay);
    overlay.getBoundingClientRect = () => plain(1000, 800);        // 覆盖视口
    falsy(F.imgPlaceholder(big), '浮层里的大图不该被当成字段内容');
    /* ③ 浮层里的文字也**不算字段内容**（用户实测：点开大图后残留 `1/5` 计数文字）。
     * 注意这**只影响抓取** —— 命中/高亮走的是扫描路径，不经过 cellText。 */
    overlay.appendChild(H.txt('1/5'));
    const got = F.cellText(td, false);
    console.log('        cellText = ' + JSON.stringify(got));
    truthy(got.indexOf('1/5') < 0, '浮层里的计数文字不该进抓取值');
    truthy(got.indexOf('正常文字') >= 0, '浮层外的正常文字照旧抓');
    /* 可视行路径同理 */
    truthy(F.cellVisualText(td).indexOf('1/5') < 0, 'cellVisualText 也不该带出浮层文字');

    /* ④ 覆盖面积不够的容器（小图/局部容器）→ 仍然抓 */
    const small = H.el('div', { 'data-pos': 'absolute' });
    const img2 = H.el('img', { src: 'https://ex.com/small.png', alt: '小图' });
    small.appendChild(img2);
    small.getBoundingClientRect = () => plain(120, 80);
    td.appendChild(small);
    truthy(F.imgPlaceholder(img2), '小型绝对定位容器里的图（如普通画廊）应照旧抓');

    global.window.innerWidth = origInnerW; global.window.innerHeight = origInnerH;
    delete global.getComputedStyle;
  });

  suite('fetch · cellText（换行保留 / 控件剔除）');

  await test('★ 整块模式保留换行（多行驳回原因不得被折叠）', () => {
    const td = H.el('td');
    td.appendChild(H.txt('第一行'));
    td.appendChild(H.el('br'));
    td.appendChild(H.txt('第二行'));
    eq(F.cellText(td, false), '第一行\n第二行');
  });

  await test('简单模式把换行压成单空格', () => {
    const td = H.el('td');
    td.appendChild(H.txt('甲'));
    td.appendChild(H.el('br'));
    td.appendChild(H.txt('乙'));
    eq(F.cellText(td, true), '甲 乙');
  });

  await test('★ 块级元素之间产生换行（<div>a</div><div>b</div> → a\\nb）', () => {
    const td = H.el('td');
    const d1 = H.el('div'); d1.appendChild(H.txt('a'));
    const d2 = H.el('div'); d2.appendChild(H.txt('b'));
    td.appendChild(d1); td.appendChild(d2);
    eq(F.cellText(td, false), 'a\nb');
  });

  await test('★ 按钮/交互控件文本被剔除（"编辑"等不抓）', () => {
    const td = H.el('td');
    td.appendChild(H.txt('真实内容'));
    const btn = H.el('button'); btn.appendChild(H.txt('编辑'));
    td.appendChild(btn);
    eq(F.cellText(td, false), '真实内容');
  });

  await test('纯文字 <a> 放行（组合词核心常在链接里）', () => {
    const td = H.el('td');
    const a = H.el('a'); a.appendChild(H.txt('南京公司'));
    td.appendChild(a);
    eq(F.cellText(td, false), '南京公司');
  });

  await test('带 onclick 的 <a> 视为控件跳过', () => {
    const td = H.el('td');
    td.appendChild(H.txt('真'));
    const a = H.el('a', { onclick: 'x()' }); a.appendChild(H.txt('查看更多'));
    td.appendChild(a);
    eq(F.cellText(td, false), '真');
  });

  suite('fetch · 图片协议白名单');

  await test('非 http(s) 协议一律丢弃（javascript: / data: 占位图）', () => {
    const mk = (src) => { const i = H.el('img', { src }); return i; };
    eq(F.imgPlaceholder(mk('javascript:alert(1)')), null);
    eq(F.imgPlaceholder(mk('data:image/png;base64,AAA')), null, 'data: 占位图丢弃');
    eq(F.imgPlaceholder(mk('')), null);
    truthy(F.imgPlaceholder(mk('https://a.com/x.png')), 'https 应保留');
  });

  await test('相对路径转绝对后保留', () => {
    const p = F.imgPlaceholder(H.el('img', { src: '/img/a.png' }));
    truthy(p, '相对路径应转绝对并保留');
    // 占位符里 url 是 encodeURIComponent 过的（不依赖内部包裹符常量）
    truthy(p.indexOf(encodeURIComponent('https://example.com/img/a.png')) >= 0, p);
  });

  await test('restoreImgs 只还原 http(s)，其它丢弃', () => {
    const ok = F.restoreImgs(F.imgPlaceholder(H.el('img', { src: 'https://a.com/x.png', alt: '说明' })));
    truthy(ok.indexOf('<img src="https://a.com/x.png"') >= 0, ok);
    truthy(ok.indexOf('alt="说明"') >= 0);
    // 伪造一个非法协议的占位符（结构固定：\u0001KHIMG\u0001alt|src\u0001ENDIMG\u0001）
    const evil = '\u0001KHIMG\u0001a|' + encodeURIComponent('javascript:alert(1)') + '\u0001ENDIMG\u0001';
    eq(F.restoreImgs(evil), '', '非法协议必须还原为空');
  });

  suite('fetch · rowsToTableHtml（多行表格 / 两级分组）');

  await test('单块多行文本 → 一个表格，label 列 rowspan = 行数', () => {
    const html = F.rowsToTableHtml([{ label: '驳回原因', rows: [[{ t: '第一行\n第二行', rs: 1, cs: 1 }]] }]);
    truthy(html.indexOf('<table class="kh-table kh-table-fetch">') === 0);
    truthy(html.indexOf('rowspan="2"') >= 0, '两行内容应让 label 跨两行：' + html);
    truthy(html.indexOf('第一行') >= 0 && html.indexOf('第二行') >= 0);
  });

  await test('★ 2.0.19.2 展示字数：超了就前 N 字 + 省略号，悬停 title 仍是全文（m02412 ①）', () => {
    const long = '上海能诚商务咨询有限公司（变更前主体名称，很长很长很长）';
    const rows = [[{ t: long, rs: 1, cs: 1 }]];
    const clipped = F.rowsToTableHtml([{ label: '著作权人', rows }], { valueChars: 8 });
    truthy(clipped.indexOf('>上海能诚商务咨询…<') >= 0, '值格应只留前 8 个字 + 省略号：' + clipped);
    truthy(clipped.indexOf('kh-val-clip') >= 0, '按字数裁时也要单行（复用 ~ 的裁切样式）');
    truthy(clipped.indexOf('kh-val-box') >= 0, '单行裁切靠 kh-val-box 包一层（td 上 clamp 不生效）');
    truthy(clipped.indexOf('title="' + long + '"') >= 0, '悬停 title 必须是全文，一个字都不能少');
    // 0 / 缺键 / 坏值 = 不裁（存量行为）
    for (const opts of [undefined, {}, { valueChars: 0 }, { valueChars: 'abc' }, { valueChars: -3 }]) {
      const keep = F.rowsToTableHtml([{ label: '著作权人', rows }], opts);
      truthy(keep.indexOf('>' + long + '<') >= 0, '不配展示字数时值必须原样：' + JSON.stringify(opts));
    }
    // 上限 200：填 999 只按 200 裁（不会因为一个手滑的数字把整段吞掉）
    const big = '啊'.repeat(300);
    const capped = F.rowsToTableHtml([{ label: '备注', rows: [[{ t: big, rs: 1, cs: 1 }]] }], { valueChars: 999 });
    truthy(capped.indexOf('啊'.repeat(200) + '…') >= 0, '999 应被夹到 200');
  });

  await test('★ 真实多列格保留 rowspan/colspan', () => {
    const rows = [
      [{ t: 'A', rs: 1, cs: 1 }, { t: 'B', rs: 2, cs: 1 }],
      [{ t: 'C', rs: 1, cs: 1 }]
    ];
    const html = F.rowsToTableHtml([{ label: '字段', rows }]);
    truthy(html.indexOf('rowspan="2"') >= 0, 'B 的 rowspan 应保留：' + html);
  });

  await test('多块合并进同一张表（不拆成多个小表）', () => {
    const html = F.rowsToTableHtml([
      { label: '字段一', rows: [[{ t: 'v1', rs: 1, cs: 1 }]] },
      { label: '字段二', rows: [[{ t: 'v2', rs: 1, cs: 1 }]] }
    ]);
    eq((html.match(/<table/g) || []).length, 1, '只应有一个 table');
    truthy(html.indexOf('字段一') >= 0 && html.indexOf('字段二') >= 0);
  });

  await test('★ 含 tab 的行被识别为「标题 + 内容」两级结构', () => {
    const html = F.rowsToTableHtml([{ label: '信息', rows: [[{ t: '基本信息\t内容A\n内容B', rs: 1, cs: 1 }]] }]);
    truthy(html.indexOf('基本信息') >= 0);
    truthy(html.indexOf('内容A') >= 0);
  });

  await test('固定标题词（基本信息/测试信息/资质信息/运营备注）单独成行', () => {
    const html = F.rowsToTableHtml([{ label: '信息', rows: [[{ t: '运营备注', rs: 1, cs: 1 }, { t: '值', rs: 1, cs: 1 }]] }]);
    truthy(html.indexOf('运营备注') >= 0);
    truthy(html.indexOf('值') >= 0);
  });

  suite('fetch · 内容格「不完整展示」（2.0.8.8 需求④ · 字段后缀 ~）');

  await test('后缀 ~ 被解析成 clip：`%20~` 这类并写也认，展示串带 ~', () => {
    const one = F.parseLabelSpec('隐私政策~');
    eq(one.label, '隐私政策');
    eq(one.clip, true);
    eq(F.suffixTextOf(one), '~');
    const both = F.parseLabelSpec('隐私政策%20~');
    eq(both.label, '隐私政策');
    eq(both.sliceSpec, '20');
    eq(both.clip, true, '% 与 ~ 可以并写');
    truthy(F.suffixTextOf(both).indexOf('~') >= 0);
    const plain = F.parseLabelSpec('开发者');
    eq(plain.clip, false, '没写 ~ 就是完整展示');
  });

  await test('勾了「不完整展示」→ 值格多一层 .kh-val-box，悬停 title 带全文', () => {
    const opt = F.parseLabelSpec('隐私政策~');
    const html = F.rowsToTableHtml([{ label: '隐私政策', rows: [[{ t: '这是一段很长的隐私政策正文，里面写满了各种条款', rs: 1, cs: 1 }]], opt }]);
    truthy(html.indexOf('class="kh-val-clip"') >= 0, html);
    truthy(html.indexOf('class="kh-val-box"') >= 0, html);
    truthy(html.indexOf('title="这是一段很长的隐私政策正文，里面写满了各种条款"') >= 0, 'title 应给全文：' + html);
  });

  await test('没勾（默认）→ 输出与老版本逐字节同构，不包任何裁切盒', () => {
    const html = F.rowsToTableHtml([{ label: '隐私政策', rows: [[{ t: '正文', rs: 1, cs: 1 }]], opt: F.parseLabelSpec('隐私政策') }]);
    eq(html.indexOf('kh-val-box'), -1);
    eq(html.indexOf('kh-val-clip'), -1);
  });

  suite('fetch · 内容格做成超链接（2.0.8.12 需求① · 字段后缀 *）');

  await test('后缀 * 被解析成 link：模板可选，展示串带 *', () => {
    const plain = F.parseLabelSpec('应用包名*');
    eq(plain.label, '应用包名');
    eq(plain.link, true);
    eq(plain.linkTpl, '');
    eq(F.suffixTextOf(plain), '*');
    const tpl = F.parseLabelSpec('应用包名*https://x.test/?q={v}');
    eq(tpl.label, '应用包名');
    eq(tpl.linkTpl, 'https://x.test/?q={v}');
    truthy(F.suffixTextOf(tpl).indexOf('*https://x.test/?q={v}') >= 0);
    const both = F.parseLabelSpec('应用包名~*https://x.test/?q={v}');
    eq(both.clip, true, '~ 与 * 可以并写');
    eq(both.linkTpl, 'https://x.test/?q={v}');
    eq(F.parseLabelSpec('开发者').link, false, '没写 * 就不做链接');
  });

  const oneCell = (spec, value) => F.rowsToTableHtml([
    { label: spec.label, rows: [[{ t: value, rs: 1, cs: 1 }]], opt: spec }
  ]);

  await test('值是网址 → 直接当 href；值不是网址又没模板 → 只显示文字', () => {
    const url = oneCell(F.parseLabelSpec('隐私政策*'), 'https://example.com/privacy');
    truthy(url.indexOf('class="kh-val-link"') >= 0, url);
    truthy(url.indexOf('href="https://example.com/privacy"') >= 0, url);
    const bare = oneCell(F.parseLabelSpec('应用包名*'), 'com.foo.real');
    eq(bare.indexOf('kh-val-link'), -1, '不是网址就不该有链接：' + bare);
    truthy(bare.indexOf('com.foo.real') >= 0, '值本身照旧显示');
  });

  await test('写了模板 → {v} 换成 URL 编码后的值', () => {
    const html = oneCell(F.parseLabelSpec('应用包名*https://x.test/?q={v}'), 'com.foo real');
    truthy(html.indexOf('href="https://x.test/?q=com.foo%20real"') >= 0, html);
    truthy(html.indexOf('>com.foo real<') >= 0, '显示的是原值不带编码：' + html);
  });

  await test('★ 只放行 http/https：javascript: / data: 模板一律不生成链接', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x.test/a']) {
      const html = oneCell(F.parseLabelSpec('字段*' + bad), 'v');
      eq(html.indexOf('kh-val-link'), -1, bad + ' 不该生成链接：' + html);
    }
  });

  await test('内容格里有图片占位符 → 不做链接（避免把 <img> 包进 <a> 里变形）', () => {
    const html = oneCell(F.parseLabelSpec('截图*'), '\u0001KHIMG\u0001');
    eq(html.indexOf('kh-val-link'), -1, html);
  });

  suite('fetch · 后缀任意顺序混写（2.0.8.14 需求① · @ 不许吞掉 ~ ! *）');

  await test('★ `名称@2~!*`：@2 仍然是指向表达式，`!`/`~`/`*` 各自生效（旧代码整串失效）', () => {
    const p = F.parseLabelSpec('名称@2~!*');
    eq(p.label, '名称');
    eq(p.offset, '2', '★ @ 后面的字符类不许吃掉 ~ ! *');
    eq(p.offsetInvalid, false, '★ 2~! 不能再被当成非法表达式');
    eq(p.stripSpace, true);
    eq(p.clip, true);
    eq(p.link, true);
  });

  await test('★ `名称*~@2`：`*` 先出现也不许把 `~@2` 吞进链接模板', () => {
    const p = F.parseLabelSpec('名称*~@2');
    eq(p.label, '名称');
    eq(p.link, true);
    eq(p.linkTpl, '', '★ 模板不能是 ~@2');
    eq(p.clip, true);
    eq(p.offset, '2');
  });

  await test('`%` / `^` 与 `~` / `*` 并写：各自的字符类互不吃', () => {
    const a = F.parseLabelSpec('名称%3~');
    eq(a.sliceSpec, '3');
    eq(a.clip, true);
    const b = F.parseLabelSpec('名称^[复制]*');
    eq(b.anchor, '[复制]');
    eq(b.link, true);
    const c = F.parseLabelSpec('名称@2*https://x.test/?v={v}');
    eq(c.offset, '2');
    eq(c.linkTpl, 'https://x.test/?v={v}', '真模板照旧整串收下');
  });

  await test('展示串 `suffixTextOf` 与解析对得上（~ 与 * 都在）', () => {
    const p = F.parseLabelSpec('名称@2~*');
    const txt = F.suffixTextOf(p);
    truthy(txt.indexOf('@2') >= 0 && txt.indexOf('~') >= 0 && txt.indexOf('*') >= 0, txt);
  });

  suite('fetch · 用户真实样例：审测一体审核结果描述（多行合并）');

  /** 把生成的 HTML 拆成"每行有多少格"，用于断言列对齐 */
  const rowsOf = (html) => html.split('<tr>').slice(1).map(s => {
    const row = s.split('</tr>')[0];
    return Array.from(row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)).map(m => ({
      attrs: m[1], t: m[2].replace(/<[^>]*>/g, '')
    }));
  });
  const cellWith = (rows, txt) => {
    for (const r of rows) for (const c of r) if (c.t.trim() === txt) return c;
    return null;
  };

  /**
   * 按 HTML 的 rowspan/colspan **展开成真正的网格**，返回 `grid[行][列] = cell|null`。
   * `null` = 该格被上方某个 rowspan 占住（浏览器里就是"没有这个 td"）。
   *
   * 【为什么必须这样断言】`<td rowspan>` 的行本来就不该有自己的一格，
   * 所以"每行 td 个数一致"是个错误判据；真正要守的是**展开后列数一致 + 目标文字落在第几列**。
   */
  const gridOf = (rows) => {
    const occ = [];        // occ[列] = 还压着几行
    const out = [];
    for (const r of rows) {
      for (let k = 0; k < occ.length; k++) if (occ[k] > 0) occ[k]--;
      const line = [];
      let col = 0;
      for (const c of r) {
        while (occ[col] > 0) col++;
        const cs = parseInt((/colspan="(\d+)"/.exec(c.attrs) || [0, '1'])[1], 10);
        const rs = parseInt((/rowspan="(\d+)"/.exec(c.attrs) || [0, '1'])[1], 10);
        for (let k = 0; k < cs; k++) occ[col + k] = rs;
        line[col] = c;
        col += cs;
      }
      // 补齐本行宽度：既算自己写下的格，也算被上方 rowspan 占住、本行没有 td 的列
      const width = Math.max(col, occ.length);
      for (let k = 0; k < width; k++) if (!(k in line)) line[k] = null;
      out.push(line);
    }
    return out;
  };

  // 版本 A：简洁版（2026-08-28）
  const VER_A = [
    '审测一体审核结果描述\t', '基本信息\t', '驳回字段：主标题', '1、 请修改；',
    '驳回字段：图标', '1、 请修改；', '', '测试信息\t', '1、 重新提交；', '', '运营备注\t', '请修改。'
  ].join('\n');

  // 版本 B：含 32位/64位 包分组（2026-08-31）
  const VER_B = [
    '审测一体审核结果描述\t', '32位包:', '运营备注\t',
    '请修改后重新提交，谢谢合作！如有疑问，请联系在线客服咨询。', '64位包:', '基本信息\t',
    '驳回字段：应用截图', '1、 需汉语翻译；', '驳回字段：软件介绍', '1、 应用内容或功能', '',
    '测试信息\t', '1、 功能问题', '', '资质信息\t', '1、 行业资质处提交：', '', '运营备注\t',
    '请修改后重新提交，谢谢合作！如有疑问，请联系在线客服咨询。'
  ].join('\n');

  await test('版本 A：组标题按子项行数跨行合并（基本信息 rowspan=4）', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_A, rs: 1, cs: 1 }]] }]));
    const base = cellWith(rows, '基本信息');
    truthy(base, '应有「基本信息」组标题');
    eq(base.attrs.replace(/\s/g, ''), 'rowspan="4"', '「基本信息」应跨 4 行（驳回字段：主标题 + 理由 + 驳回字段：图标 + 理由）');
    truthy(cellWith(rows, '测试信息'), '应有「测试信息」');
    truthy(cellWith(rows, '运营备注'), '应有「运营备注」');
    truthy(cellWith(rows, '驳回字段：主标题'), '应有「驳回字段：主标题」');
    truthy(cellWith(rows, '请修改。'), '应有运营备注内容「请修改。」');
  });

  await test('★ 抓取表格带 kh-table-fetch 标记，且只有字段 label 格带 kh-table-label', () => {
    const html = F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_B, rs: 1, cs: 1 }]] }]);
    truthy(html.indexOf('<table class="kh-table kh-table-fetch">') === 0,
      '表格必须带 kh-table-fetch 标记（否则会被"首行当表头"的着色规则刷底色）：' + html.slice(0, 60));
    const rows = rowsOf(html);
    const marked = rows.flat().filter(c => /kh-table-label/.test(c.attrs));
    eq(marked.length, 1, '只有字段 label 格该带 kh-table-label，实际 ' + marked.length + ' 个');
    eq(marked[0].t.trim(), '审测一体审核结果描述');
    // 分组标题 / 二级标题 / 内容都不是"行标题"，一律不许上色
    for (const t of ['32位包:', '64位包:', '基本信息', '驳回字段：应用截图', '测试信息', '资质信息', '运营备注']) {
      const c = cellWith(rows, t);
      truthy(c, '应有「' + t + '」');
      truthy(c.attrs.indexOf('kh-table-label') < 0,
        '「' + t + '」对整张表来说是 label 的内容、不是行标题，不该带 kh-table-label');
    }
  });

  await test('★ 版本 A：label 只用一格 rowspan=6 覆盖全表，不逐行补空格', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_A, rs: 1, cs: 1 }]] }]));
    const all = rows.flat();
    const labels = all.filter(c => c.t.trim() === '审测一体审核结果描述');
    eq(labels.length, 1, 'label 只应出现一次（旧版 1.52.0 口径），实际 ' + labels.length + ' 次');
    truthy(/rowspan="6"/.test(labels[0].attrs), 'label 应跨全表 6 行，实际 ' + JSON.stringify(labels[0].attrs));
  });

  await test('★ 版本 A：展开网格每行 3 列，理由与「驳回字段」严格同列', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_A, rs: 1, cs: 1 }]] }]));
    const grid = gridOf(rows);
    eq(grid.length, 6, '版本 A 应有 6 行，实际 ' + grid.length);
    grid.forEach((line, i) => eq(line.length, 3,
      '第 ' + (i + 1) + ' 行展开后应为 3 列，实际 ' + line.length + ' :: ' + JSON.stringify(line.map(c => c && c.t.trim()))));

    // 第 0 列：label（rowspan 占住其余行）
    eq(grid[0][0].t.trim(), '审测一体审核结果描述');
    for (let i = 1; i < 6; i++) eq(grid[i][0], null, '第 ' + (i + 1) + ' 行第 0 列应被 label 的 rowspan 占住');

    // 第 1 列：组标题「基本信息」跨 4 行
    eq(grid[0][1].t.trim(), '基本信息');
    eq(grid[0][1].attrs.replace(/\s/g, ''), 'rowspan="4"');
    for (const i of [1, 2, 3]) eq(grid[i][1], null, '第 ' + (i + 1) + ' 行第 1 列应被「基本信息」的 rowspan 占住');

    // 第 2 列（内容列）：4 行标题/理由全部落在同一列 —— 这是用户截图指出的错列问题的回归护栏
    eq(grid[1][2].t.trim(), '1、 请修改；', '理由必须与「驳回字段：主标题」同列（第 2 列）');
    eq(grid[2][2].t.trim(), '驳回字段：图标');
    eq(grid[3][2].t.trim(), '1、 请修改；');
    eq(grid[2][2].attrs.indexOf('rowspan'), -1, '「驳回字段：图标」只占 1 行，不应带 rowspan');

    eq(grid[4][1].t.trim(), '测试信息');
    eq(grid[4][2].t.trim(), '1、 重新提交；');
    eq(grid[5][1].t.trim(), '运营备注');
    eq(grid[5][2].t.trim(), '请修改。');
  });

  await test('★ 版本 B：32位包 / 64位包 跨列覆盖下方子项', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_B, rs: 1, cs: 1 }]] }]));
    const g32 = cellWith(rows, '32位包:');
    const g64 = cellWith(rows, '64位包:');
    truthy(g32, '应有「32位包:」');
    truthy(g64, '应有「64位包:」');
    truthy(/colspan="\d+"/.test(g32.attrs), '「32位包:」必须跨列（colspan），实际 ' + JSON.stringify(g32.attrs));
    truthy(/colspan="\d+"/.test(g64.attrs), '「64位包:」必须跨列（colspan），实际 ' + JSON.stringify(g64.attrs));
    // 覆盖宽度应大于等于"二级标题+内容"两列才能盖住下方子项
    const cs32 = parseInt(/colspan="(\d+)"/.exec(g32.attrs)[1], 10);
    truthy(cs32 >= 2, '「32位包:」的 colspan 应 ≥2 才能覆盖子项，实际 ' + cs32);
    // 包分组下的子项都在
    for (const t of ['运营备注', '基本信息', '测试信息', '资质信息', '驳回字段：应用截图', '1、 功能问题']) {
      truthy(cellWith(rows, t), '应有「' + t + '」');
    }
  });

  await test('★ 版本 B：组标题跨行合并（基本信息 rowspan=4）', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_B, rs: 1, cs: 1 }]] }]));
    const base = cellWith(rows, '基本信息');
    truthy(base, '应有「基本信息」');
    eq(base.attrs.replace(/\s/g, ''), 'rowspan="4"', '「基本信息」应跨 4 行');
  });

  await test('★ 版本 B：展开网格每行 3 列，且没有任何一行多补空格子', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_B, rs: 1, cs: 1 }]] }]));
    const grid = gridOf(rows);
    eq(grid.length, 10, '版本 B 应有 10 行（2 个包分组标题 + 8 个子项行），实际 ' + grid.length);
    grid.forEach((line, i) => {
      eq(line.length, 3, '第 ' + (i + 1) + ' 行展开后应为 3 列，实际 ' + line.length +
        ' :: ' + JSON.stringify(line.map(c => c && c.t.trim())));
      // 不允许出现"空 label 补位格"——它会把后面所有格子整体右移一列
      truthy(!(line[0] && line[0].t.trim() === ''),
        '第 ' + (i + 1) + ' 行出现空 label 补位格（会导致列错位）');
    });

    // 两个包分组标题跨「二级标题 + 内容」两列
    for (const i of [0, 2]) {
      eq(grid[i][1].t.trim(), i === 0 ? '32位包:' : '64位包:');
      eq(grid[i][2], null, '分组标题行第 2 列应被 colspan 覆盖');
    }
    // 32位包 下的运营备注
    eq(grid[1][1].t.trim(), '运营备注');
    eq(grid[1][2].t.trim().slice(0, 6), '请修改后重新');
    // 64位包 下：基本信息 rowspan=4，其 4 行标题/理由全部落在第 2 列
    eq(grid[3][1].t.trim(), '基本信息');
    eq(grid[3][1].attrs.replace(/\s/g, ''), 'rowspan="4"');
    eq(grid[3][2].t.trim(), '驳回字段：应用截图');
    eq(grid[4][2].t.trim(), '1、 需汉语翻译；', '理由必须与「驳回字段：应用截图」同列（第 2 列）');
    eq(grid[5][2].t.trim(), '驳回字段：软件介绍');
    eq(grid[6][2].t.trim(), '1、 应用内容或功能');
    for (const i of [4, 5, 6]) eq(grid[i][1], null, '第 ' + (i + 1) + ' 行第 1 列应被「基本信息」的 rowspan 占住');
    // 其余三个分组
    eq(grid[7][1].t.trim(), '测试信息'); eq(grid[7][2].t.trim(), '1、 功能问题');
    eq(grid[8][1].t.trim(), '资质信息'); eq(grid[8][2].t.trim(), '1、 行业资质处提交：');
    eq(grid[9][1].t.trim(), '运营备注'); eq(grid[9][2].t.trim().slice(0, 6), '请修改后重新');
    // label 仍只出现一次、跨全表
    const labels = rows.flat().filter(c => c.t.trim() === '审测一体审核结果描述');
    eq(labels.length, 1, 'label 只应出现一次，实际 ' + labels.length + ' 次');
    truthy(/rowspan="10"/.test(labels[0].attrs), 'label 应跨全表 10 行，实际 ' + JSON.stringify(labels[0].attrs));
  });

  await test('★ 版本 B：分组标题 colspan 覆盖「二级标题 + 内容」两列（真浏览器几何已验）', () => {
    const rows = rowsOf(F.rowsToTableHtml([{ label: '审测一体审核结果描述', rows: [[{ t: VER_B, rs: 1, cs: 1 }]] }]));
    const g32 = cellWith(rows, '32位包:');
    const cs32 = parseInt(/colspan="(\d+)"/.exec(g32.attrs)[1], 10);
    // 表格共 3 列：label 占第 0 列，分组标题跨剩下的第 1、2 列
    eq(cs32, 2, '「32位包:」colspan 应为 2（label 之外的整行），实际 ' + cs32);
    eq(g32.attrs.replace(/\s/g, ''), 'colspan="2"');
    // 二级标题行：[label(已被 rowspan 占)] + [二级标题] + [内容] = 2 个 td
    const dataRow = rows.find(r => r.some(c => c.t.trim() === '驳回字段：应用截图'));
    truthy(dataRow, '应有含二级标题的数据行');
    eq(dataRow.length, 2, '二级标题行应为 2 格（二级标题 + 内容；label 由 rowspan 占位），实际 ' + dataRow.length);
  });

  await test('内容被 HTML 转义（防注入）', () => {
    const html = F.rowsToTableHtml([{ label: 'x', rows: [[{ t: '<script>alert(1)</script>', rs: 1, cs: 1 }]] }]);
    falsy(html.indexOf('<script>') >= 0, '标签必须被转义：' + html);
    truthy(html.indexOf('&lt;script&gt;') >= 0);
  });

  /* ------------------------------------------------------------------
   * v2.0.1.15 需求 2：抓取字段值 `trim` 后为空 ⇒ **整块不渲染**（值不显示、字段名也不显示）
   *   判定落点 = 生成侧 `rowsToTableHtml`（唯一汇聚点：面板 + content 状态上报 + blockFor 缓存）。
   *   两种空卡片形态都必须断言「整块不出现」：
   *     ① 非 grid 的**空壳表串**（原先无条件开表 + 逐项 continue 后仍拼 `</table>`）
   *     ② grid 的「**有 label 表头 + 空 `<td>`**」（原先根本没有字段级判空）
   *   ⚠️ 装置禁令：这些用例一律是「标签/字段在位 + 值渲染后为空」，**不**靠"内外层同名标签"造。
   * ------------------------------------------------------------------ */

  await test('★ 需求 2 · 形态①：非 grid 值渲染后为空 ⇒ 返回空串（不再有空壳表）', () => {
    // 「标签找得到 + 值渲染后为空」：字段 label 在位，值格只有空白
    const html = F.rowsToTableHtml([{ label: '备注', rows: [[{ t: '   ', rs: 1, cs: 1 }]] }]);
    console.log('        形态①（值只有空白）= ' + JSON.stringify(html));
    eq(html, '', '值全空必须返回空串（不是空壳表），实际 ' + JSON.stringify(html));
    falsy(html.indexOf('<table') >= 0, '不许留下任何表格外壳');
    falsy(html.indexOf('备注') >= 0, '字段名也不许出现');
  });

  await test('★ 需求 2 · 形态①b：只有标题没有值（二级标题 / 分组标题）⇒ 空串', () => {
    // 二级标题行 `基本信息\t`（tab 后的值部分为空）
    eq(F.rowsToTableHtml([{ label: '信息', rows: [[{ t: '基本信息\t', rs: 1, cs: 1 }]] }]), '',
      '只有二级标题没有值 = 空字段');
    // 整串只有标题词（无 tab、无内容）
    eq(F.rowsToTableHtml([{ label: '信息', rows: [[{ t: '运营备注', rs: 1, cs: 1 }]] }]), '',
      '只有分组标题没有值 = 空字段');
  });

  await test('★ 需求 2 · 形态②：grid 值格全空 ⇒ 连 label 表头一起不渲染', () => {
    // 「有 label 表头 + 空 <td>」只出现在 grid 分支（表头在 <td class="kh-table-label">）
    const one = F.rowsToTableHtml([{ label: '驳回原因', rows: [[{ t: '', rs: 1, cs: 1 }]] }]);
    console.log('        形态②（单列空值格）= ' + JSON.stringify(one));
    eq(one, '', 'grid 全空必须返回空串，实际 ' + JSON.stringify(one));
    falsy(one.indexOf('驳回原因') >= 0, '字段名（label 表头）也不许出现');
    // 多列全空（值格多于一个、全都为空）
    eq(F.rowsToTableHtml([{ label: '截图', rows: [[{ t: '', rs: 1, cs: 1 }, { t: '   ', rs: 1, cs: 1 }]] }]), '',
      'grid 多列全空也必须空串');
    // 反向守卫：同一字段**有值**时，空值格照旧保留（列对齐不许被"判空"改坏）
    const keep = F.rowsToTableHtml([{ label: '截图', rows: [[{ t: '图', rs: 1, cs: 1 }, { t: '', rs: 1, cs: 1 }]] }]);
    truthy(keep.indexOf('kh-table-label') >= 0, '有值时 label 表头照旧在：' + keep);
    eq((keep.match(/<td/g) || []).length, 3, 'label + 有值格 + 空值格（留空不删格，列才对得齐）：' + keep);
  });

  await test('★ 需求 2 · 混合字段：空字段整块消失、有值字段照旧，仍是一张表', () => {
    const html = F.rowsToTableHtml([
      { label: '空备注', rows: [[{ t: '', rs: 1, cs: 1 }]] },
      { label: '驳回原因', rows: [[{ t: '有值', rs: 1, cs: 1 }]] }
    ]);
    console.log('        混合 = ' + html.slice(0, 90));
    truthy(html.indexOf('<table class="kh-table kh-table-fetch">') === 0,
      '非空时必须仍以固定外壳开头（既有断言依赖这个前缀）：' + html.slice(0, 60));
    truthy(html.indexOf('有值') >= 0, '有值字段照旧渲染');
    falsy(html.indexOf('空备注') >= 0, '空字段的字段名不许出现');
    eq((html.match(/<table/g) || []).length, 1, '仍是一张表');
    eq(F.rowsToTableHtml([]), '', '空数组 ⇒ 空串');
    eq(F.rowsToTableHtml(null), '', 'null 入参 ⇒ 空串（不抛）');
  });

  await test('★ 需求 2 · 值被 applyImgPolicy 剥空 ⇒ 整块不渲染；判空不得二次消费图片预算', () => {
    // 「仅图片」字段里只写了文字 ⇒ 渲染后为空 ⇒ 空串（非 grid）
    eq(F.rowsToTableHtml([{ label: '截图', rows: [[{ t: '只有文字', rs: 1, cs: 1 }]], opt: { imgOnly: true } }]), '',
      '仅图片 + 只有文字 ⇒ 空串');
    // 同上走 grid 分支
    eq(F.rowsToTableHtml([{ label: '截图', opt: { imgOnly: true },
      rows: [[{ t: '只有文字', rs: 1, cs: 1 }, { t: '', rs: 1, cs: 1 }]] }]), '',
      'grid + 仅图片 + 只有文字 ⇒ 空串');
    /* 「前 N 张」是**整字段跨格累计**的有状态预算：判空若再跑一遍 applyImgPolicy，预算会被吃两倍，
     * 正确实现下第 1 格的第 1 张必须留住（跑两遍 ⇒ 渲染那一遍预算已耗尽 ⇒ 一张都不剩）。 */
    const html = F.rowsToTableHtml([{ label: '截图', opt: { imgOnly: false, imgLimit: 1 },
      rows: [[{ t: PH('a1', 'https://ex.com/a1.png') + ' ' + PH('a2', 'https://ex.com/a2.png'), rs: 1, cs: 1 },
              { t: PH('b1', 'https://ex.com/b1.png'), rs: 1, cs: 1 }]] }]);
    console.log('        前 1 张 = ' + html);
    eq((html.match(/<img /g) || []).length, 1, '整字段只许留第 1 张（预算只许被**一次**遍历消费）：' + html);
    truthy(html.indexOf('https://ex.com/a1.png') >= 0, '留下的必须是第 1 张 a1');
    falsy(html.indexOf('https://ex.com/a2.png') >= 0, '第 2 张应被丢掉');
    falsy(html.indexOf('https://ex.com/b1.png') >= 0, '第 2 格的图应被丢掉（预算已用完）');
  });

  await test('★ 需求 2 · 消费侧路径：值格为空（带 rowspan）⇒ blockFor 返回空串', () => {
    /* 真 DOM 路径（标签**找得到** + 值渲染后为空）：空值格带 rowspan>1 时不会被字段级判空过滤掉
     * ⇒ 仍进 rows ⇒ 走到 rowsToTableHtml —— 这正是空卡片产物的产生路径。 */
    const t = table([['关键词', 'x'], ['备注', ''], ['其它', 'y']]);
    t.rows[1].children[1].rowSpan = 2;
    const tn = t.rows[0].children[0].childNodes[0];
    const html = F.blockFor(tn, '备注', new WeakMap(), 'self');
    console.log('        消费侧（备注值为空）= ' + JSON.stringify(html));
    eq(html, '', '值全空必须冒泡成空串（不是空壳表）：' + JSON.stringify(html));
    falsy(html.indexOf('备注') >= 0, '字段名也不许出现');
    // `''` 是**合法结果**，缓存/再取一次都必须照旧（不许被当成"没算过"）
    eq(F.blockFor(tn, '备注', new WeakMap(), 'self'), '', '再取一次仍是空串');
  });

  suite('fetch · collectRightBlock（rowspan 合并块）');

  await test('★ 标签格 rowspan=2 → 右侧两行内容都抓到（策划案 §7.3 坑 8）', () => {
    // 真实浏览器里 rowspan=2 的第一格占掉下一行的第一列，所以第二行 DOM 里只有 1 个 td，
    // 但它对应**第 2 列**；collectRightBlock 自己按 colSpan/rowSpan 算逻辑列，必须能对齐。
    const t = table([['标签', '行1'], ['行2']]);
    const r0 = t.rows[0];
    r0.children[0].rowSpan = 2;
    t.rows[1].children[0].cellIndex = 1;      // 真实 DOM 的 cellIndex 就是 1
    const rows = F.collectRightBlock(r0.children[0], t);
    const flat = rows.map(line => line.map(c => c.t).join('|')).join(' / ');
    truthy(flat.indexOf('行1') >= 0, flat);
    truthy(flat.indexOf('行2') >= 0, '合并范围外的下一行也必须抓到：' + flat);
  });

  suite('fetch · triggerOk（触发判据）');

  await test('★ 直接右邻格有内容 → 触发', () => {
    const t = table([['应用名称', 'com.foo.bar']]);
    truthy(F.triggerOk(t.rows[0].children[0]));
  });

  await test('★ 直接右邻格为空 → 不触发（不得跳过空格子找更右的）', () => {
    const t = table([['应用名称', '', '有内容但在更右']]);
    falsy(F.triggerOk(t.rows[0].children[0]), '右邻为空即不触发（不跳格）');
  });

  await test('右邻只有符号/破折号 → 不触发', () => {
    const t = table([['应用名称', '-']]);
    falsy(F.triggerOk(t.rows[0].children[0]));
  });

  await test('纯按钮右格 → 不触发（按钮文本被剔除后为空）', () => {
    const t = H.el('table');
    const tbody = H.el('tbody'); t.appendChild(tbody);
    const tr = H.el('tr'); tbody.appendChild(tr);
    const td1 = H.el('td'); td1.appendChild(H.txt('应用名称'));
    const td2 = H.el('td'); const b = H.el('button'); b.appendChild(H.txt('编辑')); td2.appendChild(b);
    tr.appendChild(td1); tr.appendChild(td2);
    tr.cells = tr.children; tr.cells.forEach((td, i) => { td.cellIndex = i; });
    t.rows = [tr];
    falsy(F.triggerOk(td1));
  });

  /* ============ 触发判据的"控件不算内容"契约（用户明确要求：右格只有按钮 → 不当有内容） ============ */

  /** 造一行 [标题格][右格 nodes...]，返回标题格 */
  const labelCellWith = (labelText, nodes) => {
    const t = H.el('table');
    const tbody = H.el('tbody'); t.appendChild(tbody);
    const tr = H.el('tr'); tbody.appendChild(tr);
    const td1 = H.el('td'); td1.appendChild(H.txt(labelText));
    const td2 = H.el('td');
    for (const n of nodes) td2.appendChild(n);
    tr.appendChild(td1); tr.appendChild(td2);
    tr.cells = tr.children; tr.cells.forEach((td, i) => { td.cellIndex = i; });
    tr.rowIndex = 0; t.rows = [tr];
    return { label: td1, right: td2 };
  };
  const spanOf = (cls, text, attrs) => {
    const s = H.el('span', Object.assign({ class: cls }, attrs || {}));
    if (text) s.appendChild(H.txt(text));
    return s;
  };
  const divOf = (cls, text) => {
    const d = H.el('div', { class: cls });
    if (text) d.appendChild(H.txt(text));
    return d;
  };
  const withText = (tag, attrs, text) => {
    const e = H.el(tag, attrs || {});
    if (text) e.appendChild(H.txt(text));
    return e;
  };

  // 真实后台里"右格只有控件"的常见形态 —— 全部不许触发
  const CONTROL_ONLY = [
    ['<button>编辑</button>', [withText('button', {}, '编辑')]],
    ['<span class="el-button el-button--text">操作</span>', [spanOf('el-button el-button--text', '操作')]],
    ['<span class="ant-btn">编辑</span>', [spanOf('ant-btn', '编辑')]],
    ['<span class="layui-btn">编辑</span>', [spanOf('layui-btn', '编辑')]],
    ['<el-button>编辑</el-button>', [withText('el-button', { class: 'el-button' }, '编辑')]],
    ['<a class="el-link">删除</a>', [withText('a', { class: 'el-link' }, '删除')]],
    ['<a class="el-link" href="javascript:;">删除</a>', [withText('a', { class: 'el-link', href: 'javascript:;' }, '删除')]],
    ['<a href="javascript:void(0)">编辑</a>', [withText('a', { href: 'javascript:void(0)' }, '编辑')]],
    ['<div class="operation"><span>编辑</span><span>删除</span></div>',
      [(() => { const d = divOf('operation'); d.appendChild(spanOf('', '编辑')); d.appendChild(spanOf('', '删除')); return d; })()]],
    ['<div class="opt-col"><span>编辑</span></div>',
      [(() => { const d = divOf('opt-col'); d.appendChild(spanOf('', '编辑')); return d; })()]],
    ['<div class="cell-ops"><span>编辑</span></div>',
      [(() => { const d = divOf('cell-ops'); d.appendChild(spanOf('', '编辑')); return d; })()]],
    ['<span class="operate">编辑</span>', [spanOf('operate', '编辑')]],
    ['<span class="caozuo">编辑</span>', [spanOf('caozuo', '编辑')]],
    ['<a class="edit">编辑</a>', [withText('a', { class: 'edit' }, '编辑')]],
    ['<div role="button">编辑</div>', [withText('div', { role: 'button' }, '编辑')]],
    ['<span onclick="edit()">编辑</span>', [spanOf('', '编辑', { onclick: 'edit()' })]],
    ['<span style="cursor:pointer">编辑</span>', [spanOf('', '编辑', { style: 'cursor:pointer' })]],
    ['<span class="iconfont icon-edit">&#xe600;</span>', [spanOf('iconfont icon-edit', '\ue600')]]
  ];

  for (const [desc, nodes] of CONTROL_ONLY) {
    await test('★ 右格只有控件 → 不触发：' + desc, () => {
      const { label } = labelCellWith('应用名称', nodes);
      falsy(F.triggerOk(label), '右格只有控件时不得算作"有内容"');
    });
  }

  // 类名带操作词、但装的确实是正文 —— 绝不许误删（本项目取向：宁可多抓、不可丢内容）
  const MUST_KEEP = [
    ['<div class="edit-area">南京市江宁区某某科技有限公司</div>', [divOf('edit-area', '南京市江宁区某某科技有限公司')], '南京市江宁区某某科技有限公司'],
    ['<div class="opt-desc">这条是真实的备注内容，不能被吞</div>', [divOf('opt-desc', '这条是真实的备注内容，不能被吞')], '这条是真实的备注内容，不能被吞'],
    ['<div class="edit-area"><div>南京市</div></div>',
      [(() => { const d = divOf('edit-area'); d.appendChild(divOf('', '南京市')); return d; })()], '南京市'],
    ['<a href="/detail/123">南京公司</a>', [withText('a', { href: '/detail/123' }, '南京公司')], '南京公司'],
    ['<a href="#">南京公司</a>（# 占位链接：宁可漏判也不丢内容）', [withText('a', { href: '#' }, '南京公司')], '南京公司']
  ];

  for (const [desc, nodes, expect] of MUST_KEEP) {
    await test('★ 类名像操作列但装的是正文 → 仍算内容：' + desc, () => {
      const { label, right } = labelCellWith('应用名称', nodes);
      truthy(F.triggerOk(label), '不得把真内容误判成空');
      const text = F.cellText(right, false);
      truthy(text.indexOf(expect) >= 0, '正文应保留 ' + JSON.stringify(expect) + '，实际 ' + JSON.stringify(text));
    });
  }

  await test('★ 右格"正文 + 按钮" → 触发，且正文里不许混进按钮文字', () => {
    const { label, right } = labelCellWith('应用名称', [
      H.txt('com.foo.real'),
      (() => { const d = divOf('operation'); d.appendChild(spanOf('', '编辑')); d.appendChild(spanOf('', '删除')); return d; })()
    ]);
    truthy(F.triggerOk(label));
    eq(F.cellText(right, false), 'com.foo.real');
  });

  await test('★ 右邻格**本身**是控件（<td class="el-button">）→ 不触发', () => {
    const t = H.el('table');
    const tbody = H.el('tbody'); t.appendChild(tbody);
    const tr = H.el('tr'); tbody.appendChild(tr);
    const td1 = H.el('td'); td1.appendChild(H.txt('应用名称'));
    const td2 = H.el('td', { class: 'el-button' }); td2.appendChild(H.txt('编辑'));
    tr.appendChild(td1); tr.appendChild(td2);
    tr.cells = tr.children; tr.cells.forEach((td, i) => { td.cellIndex = i; });
    tr.rowIndex = 0; t.rows = [tr];
    falsy(F.triggerOk(td1), '右邻格自身是控件时不算有内容');
  });

  await test('★ 只有图片的右格仍算内容（图片是抓取值的一种，清单要求缩略图展示）', () => {
    const { label } = labelCellWith('应用名称', [H.el('img', { src: 'https://a.com/icon.png' })]);
    truthy(F.triggerOk(label), '图片属于内容：抓取支持 <img> 缩略图，不应判空');
  });

  /* ============ 占位串 = 空（用户实测问到：`-` 后面还挂了个按钮时算不算空） ============ */

  await test('占位串口径：符号占位 + 文字占位都算空，真值不算空', () => {
    const empty = ['', '   ', '-', '--', '——', '~', '～', '/', '\\', '.', '、', '- -',
      '无', '暂无', '没有', '无数据', '暂无数据', '未填写', '未设置', '未配置', 'N/A', 'n/a', 'null', 'None', 'undefined'];
    for (const s of empty) truthy(F.isPlaceholderText(s), JSON.stringify(s) + ' 应判为空');
    const notEmpty = ['无理由退货', 'N/A 待补', '0', '否', '待定', '未知', '空运', 'null值', 'com.foo'];
    for (const s of notEmpty) falsy(F.isPlaceholderText(s), JSON.stringify(s) + ' 不该判为空（全串锚定）');
  });

  // 「占位串 ± 控件」—— 剔除控件后仍必须判空
  const PLACEHOLDER_WITH_CONTROL = [
    ['`-` 单独', [H.txt('-')]],
    ['`-` + <button>编辑</button>', [H.txt('-'), withText('button', {}, '编辑')]],
    ['`-` + 操作列',
      [H.txt('-'), (() => { const d = divOf('opt-col'); d.appendChild(spanOf('', '编辑')); d.appendChild(spanOf('', '删除')); return d; })()]],
    ['`-` + <a href="javascript:;">删除</a>', [H.txt('-'), withText('a', { class: 'el-link', href: 'javascript:;' }, '删除')]],
    ['`-` + <br> + <button>编辑</button>', [H.txt('-'), H.el('br'), withText('button', {}, '编辑')]],
    ['`——` + <button>编辑</button>', [H.txt('——'), withText('button', {}, '编辑')]],
    ['`~` + <button>编辑</button>', [H.txt('~'), withText('button', {}, '编辑')]],
    ['`/` + <button>编辑</button>', [H.txt('/'), withText('button', {}, '编辑')]],
    ['`无` + <button>编辑</button>', [H.txt('无'), withText('button', {}, '编辑')]],
    ['`暂无` + <button>编辑</button>', [H.txt('暂无'), withText('button', {}, '编辑')]],
    ['`N/A` + <button>编辑</button>', [H.txt('N/A'), withText('button', {}, '编辑')]]
  ];
  for (const [desc, nodes] of PLACEHOLDER_WITH_CONTROL) {
    await test('★ 右格「占位串 + 控件」→ 仍算空，不显示该条：' + desc, () => {
      const { label, right } = labelCellWith('应用名称', nodes);
      const text = F.cellText(right, false);
      falsy(F.triggerOk(label), 'cellText=' + JSON.stringify(text) + ' 应判空');
    });
  }

  await test('★ 占位串后面跟真内容 → 仍算内容（占位符只管"整串就是占位"）', () => {
    const { label } = labelCellWith('应用名称', [H.txt('-'), H.txt(' 备注：需补材料')]);
    truthy(F.triggerOk(label), '"- 备注：需补材料" 含真内容，不能判空');
  });

  suite('fetch · extractFor 端到端');

  await test('按标签在**同表**里找「文本==标签」的格子，取其右侧内容', () => {
    // 表里有三个标签行；命中在「应用名称」行，抓取按 fetchLabels 找「包名」这一行
    const t = table([
      ['应用名称', 'com.foo', ''],
      ['包名', 'com.bar.pkg'],
      ['运营备注', '备注内容']
    ]);
    const tn = t.rows[0].children[0].childNodes[0];
    const got = F.extractFor(tn, '包名');
    eq(got.length, 1);
    eq(got[0].label, '包名');
    truthy(JSON.stringify(got[0].rows).indexOf('com.bar.pkg') >= 0, JSON.stringify(got[0].rows));
  });

  await test('★ fetchLabels 为空 → 不抓（不是"抓全部右列"）', () => {
    const t = table([['关键词', '值一', '值二']]);
    eq(F.extractFor(t.rows[0].children[0].childNodes[0], '').length, 0);
  });

  await test('★ 目标标签为空 → 不抓，也不回退抓标题右格', () => {
    const t = table([['关键词', '标题右格的值', ''], ['其它', 'x']]);
    const tn = t.rows[0].children[0].childNodes[0];
    eq(F.extractFor(tn, '不存在的标签').length, 0, '找不到标签必须返回空，绝不回退');
  });

  await test('#1 简单模式只取右侧相邻一个单元格', () => {
    const t = table([['关键词', 'x'], ['资质类型', '甲类', '乙类']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const got = F.extractFor(tn, '资质类型#1');
    eq(got.length, 1);
    const flat = JSON.stringify(got[0].rows);
    truthy(flat.indexOf('甲类') >= 0, flat);
    falsy(flat.indexOf('乙类') >= 0, '简单模式不应把更右的也抓进来');
  });

  /* 【2.0.19.2 需求②】锚点方向在 `rowsForItem` → `transformRows` 里生效，所以这里走真表格端到端。 */
  await test('★ 2.0.19.2/2.0.23.36 锚点三方向取值：之前 / 之后 / 两者之间（锚点缺失不展示）', () => {
    const t = table([
      ['关键词', 'x'],
      ['著作权人', '标签：值甲值乙值丙']
    ]);
    const tn = t.rows[0].children[0].childNodes[0];
    const flat = (sfx) => JSON.stringify(F.extractFor(tn, '著作权人' + sfx));
    truthy(flat('^：').indexOf('标签') >= 0, '^：= 取冒号之前：' + flat('^：'));
    eq(flat('^：').indexOf('值甲'), -1, '之前的部分里不该有冒号后面的内容');
    truthy(flat('>：').indexOf('值甲值乙值丙') >= 0, '>：= 取冒号之后：' + flat('>：'));
    eq(flat('>：').indexOf('标签：'), -1, '之后的部分里不该有标签');
    truthy(flat('^：>值乙').indexOf('值甲') >= 0, '^甲>乙 = 取两者之间：' + flat('^：>值乙'));
    eq(flat('^：>值乙').indexOf('值乙'), -1, '之间不含右锚点本身');
    eq(flat('>不存在的锚点'), '[]', '锚点找不到 ⇒ 没取到内容，不展示整段原文');
    eq(flat('^甲>不存在的乙'), '[]', '右锚点找不到 ⇒ 没取到内容，不展示整段原文');
  });

  await test('blockFor：抓到内容返回表格 HTML，抓不到返回 null', () => {
    const t = table([['关键词', 'x'], ['备注', '多行\n内容']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const html = F.blockFor(tn, '备注');
    truthy(html && html.indexOf('<table') === 0, String(html));
    eq(F.blockFor(tn, '不存在'), null);
  });

  /* 【2.0.2.17 需求⑥】OCR 命中行要能并进同一张抓取表 —— 合并（需求②）/裁切/悬停全部自动一致 */
  await test('★ 需求⑥：blockFor 的 extras（OCR「键：值」行）并进同一张表，且不吃缓存', () => {
    const t = table([['关键词', 'x'], ['资质类型', '贷款超市类']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const extras = [{ label: '登记号', value: '2018SR458983' }];
    const html = String(F.blockFor(tn, '资质类型', new WeakMap(), 'self', extras));
    truthy(html.indexOf('贷款超市类') >= 0, '抓取字段照旧在里面：' + html);
    truthy(html.indexOf('>登记号<') >= 0 && html.indexOf('2018SR458983') >= 0, 'OCR 行要在同一张表里：' + html);
    /* 两条 OCR 行内容一致 ⇒ 需求② 的合并照常生效（同一套渲染，不另开分支） */
    const same = String(F.blockFor(tn, '资质类型', new WeakMap(), 'self',
      [{ label: '登记号', value: '2018SR458983' }, { label: '证书编号', value: '2018SR458983' }]));
    truthy(same.indexOf('data-kh-merge-more="1">登记号<sup class="kh-table-sup">2</sup></span><span class="kh-table-all">登记号<br>证书编号</span>') >= 0,
      '内容一致的两条 OCR 行也要合并成「最短名² + 全部字段名」：' + same);
    /* 没有 extras 时结果与旧口径逐字相同 */
    eq(F.blockFor(tn, '资质类型'), F.blockFor(tn, '资质类型', new WeakMap(), 'self', []), '空附加行不影响结果');
  });

  /* 【2.0.2.19 需求②】用户原例：抓取「员工名字|张三」+ 图里表格「姓名|张三」⇒ 合成「姓名/员工名字|张三」。
   * 顺序不能反：图上原件里的字段名是这条信息的本名，抓取别名是页面自己的叫法。 */
  await test('★ 需求②：OCR 行与抓取字段同值 ⇒ 合并成一行，且**图里的字段名在前**', () => {
    const t = table([['关键词', 'x'], ['员工名字', '张三']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const html = String(F.blockFor(tn, '员工名字', new WeakMap(), 'self', [{ label: '姓名', value: '张三' }]));
    truthy(html.indexOf('data-kh-merge-more="1">姓名<sup class="kh-table-sup">2</sup></span><span class="kh-table-all">姓名<br>员工名字</span>') >= 0,
      '同值合成一格、全部字段名里图里字段名在前：' + html);
    eq((html.match(/张三/g) || []).length, 1, '值只许写一遍（两行就是两条信息的错觉）：' + html);
    /* 值不同 ⇒ 各占一行，绝不合并 */
    const diff = String(F.blockFor(tn, '员工名字', new WeakMap(), 'self', [{ label: '姓名', value: '李四' }]));
    truthy(diff.indexOf('kh-merge-title') < 0, '值不同不许合并：' + diff);
    truthy(diff.indexOf('李四') >= 0 && diff.indexOf('张三') >= 0, '两条都要在：' + diff);
  });

  /* 【2.0.19.3 · m03229 ②③】占位与展示字数都是**字段级**（跟着字段串的 `#占` / `~N` 走）。
   * 用户原话：「这个应该是针对某一个抓取字段修改的配置」。 */
  suite('fetch · 字段级显示选项（#占 占位 / ~N 限字数）');

  await test('★ 字段写了 #占：只有这个字段出 khin-imgph（带原图地址），别的字段照旧出 <img>', () => {
    const img = H.el('img');
    img.setAttribute('src', 'https://cdn.test/shot.png');
    img.setAttribute('alt', '应用截图.png');
    const img2 = H.el('img');
    img2.setAttribute('src', 'https://cdn.test/icon.png');
    img2.setAttribute('alt', 'icon.png');
    const t = table([['应用截图', { html: [img] }], ['图标', { html: [img2] }]]);
    const tn = t.rows[0].children[0].childNodes[0];
    const plain = String(F.blockFor(tn, '应用截图'));
    truthy(plain.indexOf('<img') >= 0, '没写 #占 时照旧出缩略图：' + plain.slice(0, 200));
    const ph = String(F.blockFor(tn, '应用截图#占|图标', new WeakMap(), 'self'));
    truthy(ph.indexOf('khin-imgph') >= 0, '★ 写了 #占 要出占位元素：' + ph.slice(0, 300));
    truthy(ph.indexOf('data-khimg="https://cdn.test/shot.png"') >= 0, '占位要带原图地址（点开看大图）');
    /* 【2.0.19.9 · 用户 m05814】牌面上不许有文件名之类的真实文本：
     * 读表格文字的环节（比对基准、进表取值）会把它当成字段值，导致「勾了占位后 OCR 命中/比对失效」。
     * 文件名只能待在 title 与 data-khimg-name 上（悬停、灯箱照旧看得到）。 */
    truthy(ph.indexOf('data-khimg-name="应用截图.png"') >= 0, '文件名要留在 data 上，灯箱标题才拿得到');
    truthy(ph.indexOf('title="应用截图.png"') >= 0, '文件名要留在 title 上（悬停可看）');
    falsy(/>应用截图\.png</.test(ph), '★ 占位牌面不许把文件名写成正文（会被当成字段值）：' + ph.slice(0, 400));
    truthy(/khin-imgph"[^>]*><\/span>/.test(ph), '★ 占位元素必须是空标签：图标由 CSS ::before 画，textContent 留空才不污染取值');
    truthy(ph.indexOf('src="https://cdn.test/icon.png"') >= 0, '★ 同一条规则里别的字段不许被连带占位：' + ph.slice(0, 400));
  });

  await test('★ 同一张表两条规则：一条 #占 一条缩略图不许串味', () => {
    const img = H.el('img');
    img.setAttribute('src', 'https://cdn.test/b.png');
    img.setAttribute('alt', 'b.png');
    const t = table([['关键词', 'x'], ['应用截图', { html: [img] }]]);
    const tn = t.rows[0].children[0].childNodes[0];
    const cache = new WeakMap();
    const a = String(F.blockFor(tn, '应用截图#占', cache, 'self'));
    const b = String(F.blockFor(tn, '应用截图', cache, 'self'));
    truthy(a.indexOf('khin-imgph') >= 0, '先按占位取：' + a.slice(0, 160));
    truthy(b.indexOf('<img') >= 0, '★ 再按缩略图取必须拿到 <img>，不能命中占位那份缓存：' + b.slice(0, 200));
  });

  await test('★ 字段写了 ~N：只显示前 N 字 + 省略号、单行；不写就照旧全文', () => {
    const t = table([['关键词', 'x'], ['备注', '这是一段很长很长的备注文字用于测试']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const short = String(F.blockFor(tn, '备注~6', new WeakMap(), 'self'));
    truthy(short.indexOf('kh-val-clip') >= 0, '★ 限字数必须同时单行（复用 ~ 的裁切样式）：' + short.slice(0, 200));
    const bodyText = short.replace(/\s(title|data-[a-z-]+)="[^"]*"/g, '');
    truthy(bodyText.indexOf('…') >= 0 && bodyText.indexOf('用于测试') < 0, '★ 正文超出部分要省略：' + bodyText.slice(0, 300));
    truthy(short.indexOf('title="这是一段很长很长的备注文字用于测试"') >= 0, '悬停要给全文：' + short.slice(0, 300));
    /* 【2.0.19.8 · 用户 m05608】裁切只影响看、不影响用：完整值必须留在 data-khfull 上，
     * 否则隐私政策正文只剩 11 字、链接变成半截 URL（fetch 报 Failed to parse URL）。 */
    truthy(short.indexOf('data-khfull="这是一段很长很长的备注文字用于测试"') >= 0, '★ 完整值要写进 data-khfull：' + short.slice(0, 300));
    const full = String(F.blockFor(tn, '备注', new WeakMap(), 'self'));
    truthy(full.indexOf('用于测试') >= 0, '不写字数就照旧全文');
  });

  suite('fetch · 假表格（无 <table>）');

  await test('★ div/flex 假表格：按标签找元素取右邻兄弟', () => {
    // 真实页面结构：每行一个 div，标签与值各自一个 span；
    // 标签文本在更内层元素里（真实页面常见：<span class="lbl"><b>包名</b></span>），
    // 否则 scope 会停在标签自身的元素上（与原版一致的行为）。
    const wrap = H.el('div');
    wrap.innerHTML = '<div class="r"><span class="lbl"><b>包名</b></span><span>com.foo</span></div>';
    doc.body.appendChild(wrap);
    const label = wrap.querySelectorAll('span')[0];
    const got = F.extractFromFakeTable(label, [{ label: '包名', simple: false }]);
    eq(got.length, 1);
    truthy(JSON.stringify(got[0].rows).indexOf('com.foo') >= 0, JSON.stringify(got[0].rows));
    doc.body.removeChild(wrap);
  });

  await test('标签元素右侧无内容 → 返回空', () => {
    const wrap = H.el('div');
    wrap.innerHTML = '<div class="r"><span class="lbl"><b>包名</b></span></div>';
    doc.body.appendChild(wrap);
    const label = wrap.querySelectorAll('span')[0];
    eq(F.extractFromFakeTable(label, [{ label: '包名', simple: false }]).length, 0);
    doc.body.removeChild(wrap);
  });

  /* ------------------------------------------------------------------
   * K75：假表格**不再越界**（用户 ①）
   *   旧实现从命中元素一路向上找"文本含全部标签的祖先"，最坏接受 `body`
   *   ⇒ 命中词出现在**正文标题/段落**里时，会抓到页面上任意一张表的标签、
   *     让面板多出一张内容不相关的卡。
   *   现在：作用域 = **命中所属的那个（假）行容器**，且标签必须与命中**同一行容器**；
   *   命中不在任何行容器里 ⇒ 直接返回空。
   * ------------------------------------------------------------------ */

  await test('★ 命中在 `<h1>` 标题里（不在任何行容器）→ 假表格路径必须返回空（不许抓别处那张表）', () => {
    const wrap = H.el('div');
    wrap.innerHTML = '<h1>命中词在标题里</h1>'
      + '<table><tbody><tr><td>驳回原因</td><td>资质材料不清晰</td></tr></tbody></table>';
    doc.body.appendChild(wrap);
    try {
      const h1 = wrap.querySelectorAll('h1')[0];
      const got = F.extractFromFakeTable(h1, [{ label: '驳回原因', simple: false }]);
      console.log('        h1 命中 → 假表格抓取 = ' + JSON.stringify(got));
      eq(got.length, 0, '★ 标题里的命中不在行容器里 ⇒ 返回空（旧实现会拿包裹层/body 当容器，抓到那张真表格的值）');
    } finally {
      /* 【必须 finally】断言失败时不清理会把 '驳回原因' 留在共享的 document.body 里，
       * 污染后面所有 spec（实测：反向验证时 diag-selfcheck 因此假红）。 */
      doc.body.removeChild(wrap);
    }
  });

  await test('★ 命中与标签**同一行容器** → 照旧抓到（假表格能力不许回退）', () => {
    const wrap = H.el('div');
    wrap.innerHTML = '<div class="row">'
      + '<span class="cell">命中词</span><span class="cell">驳回原因</span><span class="cell">资质材料不清晰</span>'
      + '</div>';
    doc.body.appendChild(wrap);
    try {
      const hitEl = wrap.querySelectorAll('.cell')[0];
      const got = F.extractFromFakeTable(hitEl, [{ label: '驳回原因', simple: false }]);
      eq(got.length, 1, '同一行容器里应能抓到：' + JSON.stringify(got));
      truthy(JSON.stringify(got[0].rows).indexOf('资质材料不清晰') >= 0, JSON.stringify(got[0].rows));
    } finally {
      doc.body.removeChild(wrap);
    }
  });

  await test('★ 命中在 `body` 直下（无行容器）→ 返回空', () => {
    const p = H.el('p');
    p.appendChild(H.txt('裸文本里的命中词'));
    doc.body.appendChild(p);
    try {
      const got = F.extractFromFakeTable(p, [{ label: '驳回原因', simple: false }]);
      eq(got.length, 0, 'body 直下的裸文本没有"行容器" ⇒ 不许抓');
    } finally {
      doc.body.removeChild(p);
    }
  });

  /* ------------------------------------------------------------------
   * K75 返工（R4 红牌回归锁）：命中落在**值格内的行内元素**里
   *   站点常给命中词套一层行内元素（`<span>` / `<em>` / `<b>`），真实链路的入口是
   *   `extractFromFakeTable(textNode.parentElement, …)` ⇒ 入口就是**那一层行内元素**，不是值格。
   *   上一版在拿不到"行"时回退"入口自己的父级"，于是命中侧停在**值格**、标签侧停在**行**，
   *   两侧不同层 ⇒ 标签被判掉 ⇒ **静默不抓**（R4 实测：浏览器抓取表 [0]、「纯乙值」消失）。
   *   下面三种行容器形状 × 三种行内落点**都必须照旧抓到**；值格有 ≥2 个元素子节点时同样。
   * ------------------------------------------------------------------ */

  const INLINE_SHAPES = [
    {
      name: '扁平 div 行（.label + .value > span）',
      html: '<div class="row"><div class="label">驳回原因</div>'
        + '<div class="value">资质材料<span class="note">命中词</span></div></div>',
      hitSel: '.note'
    },
    {
      name: '列表假表格（li > span.lbl + span.val > em）',
      html: '<ul><li><span class="lbl">驳回原因</span>'
        + '<span class="val">资质材料<em>命中词</em></span></li></ul>',
      hitSel: 'em'
    },
    {
      name: 'grid 假表格（.k + .v > b）',
      html: '<div class="grid"><div class="k">驳回原因</div>'
        + '<div class="v">资质材料<b>命中词</b></div></div>',
      hitSel: 'b'
    }
  ];

  await test('★ 命中落在值格内的**行内元素**里（span/em/b × 3 种行容器形状）⇒ 必须照旧抓到', () => {
    const seen = [];
    for (const s of INLINE_SHAPES) {
      const wrap = H.el('div');
      wrap.innerHTML = s.html;
      doc.body.appendChild(wrap);
      try {
        /* 入口与生产完全一致：`textNode.parentElement`（命中文本节点 → 行内元素那一层） */
        const hit = wrap.querySelectorAll(s.hitSel)[0].childNodes[0];
        const got = F.extractFromFakeTable(hit.parentElement, [{ label: '驳回原因', simple: false }]);
        seen.push(s.name + '=' + JSON.stringify(got.map((g) => g.rows)));
        eq(got.length, 1, s.name + '：命中在值格内的行内元素里也必须抓到（R4 红牌形态）');
        truthy(JSON.stringify(got[0].rows).indexOf('资质材料命中词') >= 0,
          s.name + '：' + JSON.stringify(got[0].rows));
      } finally {
        doc.body.removeChild(wrap);
      }
    }
    console.log('        行内落点 × 3 形状: ' + seen.join(' | '));
  });

  await test('★ 值格有 **≥2 个元素子节点**、命中在内层那个子节点里 ⇒ 抓取与取图都要对', () => {
    const wrap = H.el('div');
    wrap.innerHTML = '<div class="row">'
      + '<div class="label">驳回原因</div>'
      + '<div class="value"><span class="a">资质材料</span>'
      + '<span class="b">命中词<img src="https://ex.com/v.png"></span></div>'
      + '</div>';
    doc.body.appendChild(wrap);
    try {
      const hit = wrap.querySelectorAll('.b')[0].childNodes[0];       // 「命中词」文本节点
      const img = wrap.querySelectorAll('img')[0];
      /* ① 抓取路径：从行内元素向上走 ⇒ 行容器 = .row，标签 = .label，值 = 右邻 .value */
      const got = F.extractFromFakeTable(hit.parentElement, [{ label: '驳回原因', simple: false }]);
      console.log('        多子格内层落点: ' + JSON.stringify(got.map((g) => g.rows)));
      eq(got.length, 1, '值格多子节点、命中在内层 ⇒ 照旧抓到：' + JSON.stringify(got));
      truthy(JSON.stringify(got[0].rows).indexOf('资质材料命中词') >= 0, JSON.stringify(got[0].rows));
      /* ② OCR 读口（`findLabelElInScope` 同一口径）：定位格是内层 .b，也要找到 .row 里的标签 */
      const cells = F.cellsForHit(hit, { fetchLabels: '驳回原因' });
      eq(cells.length, 1, 'OCR 读口在"多子格内层落点"下也要认出标签：' + cells.map((c) => c.label).join(','));
      truthy(cells[0].cells.length === 1 && cells[0].cells[0] === wrap.querySelectorAll('.value')[0],
        '值格 = 标签的右邻（整格）');
      eq(cells[0].imgs.length, 1, '值格里的图仍要取得到（节点可能整个吞在命中文字旁边）');
      truthy(cells[0].imgs[0] === img, '取到的就是值格里的那张图');
    } finally {
      doc.body.removeChild(wrap);
    }
  });

  await test('★ 同一页两行**都有同一个标签**：只认命中那一行，绝不跨行取到别的值', () => {
    const wrap = H.el('div');
    wrap.innerHTML = '<div class="row"><span class="lbl">驳回原因</span>'
      + '<span class="val">资质材料<span class="note">命中词</span></span></div>'
      + '<div class="row"><span class="lbl">驳回原因</span><span class="val">另一行的值</span></div>';
    doc.body.appendChild(wrap);
    try {
      const hit = wrap.querySelectorAll('.note')[0].childNodes[0];
      const got = F.extractFromFakeTable(hit.parentElement, [{ label: '驳回原因', simple: false }]);
      const flat = JSON.stringify(got);
      eq(got.length, 1, flat);
      truthy(flat.indexOf('资质材料命中词') >= 0, '命中那一行的值必须抓到：' + flat);
      falsy(flat.indexOf('另一行的值') >= 0, '另一行同标签的值**不许**越界进来：' + flat);
    } finally {
      doc.body.removeChild(wrap);
    }
  });

  /* ==================================================================
   * 抓取字段「值格指向」：`@表达式`（与关键词 cellOffset 同语法，向后兼容）
   *   · 语法：`2` / `1-3` / `1,3` / `1-3,5`；`#图` `#N` 与它**顺序无关**，可混写；
   *   · 非法 / 越界 → **回退右邻格**（不报错、不变空值）；
   *   · 文本多格 → 按视觉列序用 `\n` 拼非空；图片多格 → 按序全取。
   * ================================================================== */

  suite('fetch · fetchLabels 的 @值格指向（解析）');

  await test('★ `@2` / `@1-3` 解析成 offset（label 与修饰分离）', () => {
    const p = F.parseLabels('应用截图@2|名称@1-3');
    eq(p.length, 2);
    eq(p[0].label, '应用截图'); eq(p[0].offset, '2');
    eq(p[1].label, '名称'); eq(p[1].offset, '1-3');
    truthy(!p[0].offsetInvalid && !p[1].offsetInvalid);
  });

  await test('★ `@1,3` / `@1-3,5`：表达式里的逗号**不是字段分隔符**', () => {
    const a = F.parseLabels('应用截图@1,3');
    eq(a.length, 1, '`@1,3` 必须是一个字段（逗号在表达式里）：' + JSON.stringify(a));
    eq(a[0].label, '应用截图'); eq(a[0].offset, '1,3');
    const b = F.parseLabels('截图@1-3,5|名称');
    eq(b.length, 2);
    eq(b[0].offset, '1-3,5');
    eq(b[1].label, '名称');
    /* 没写 `@` 时逗号**照旧**是分隔符（不得连带改掉旧行为） */
    eq(F.parseLabels('甲,乙，丙').map(i => i.label).join('|'), '甲|乙|丙');
  });

  await test('★ `#图@2` 与 `@2#图` 完全等价（修饰与偏移顺序无关）', () => {
    const a = F.parseLabels('应用截图#图@2')[0];
    const b = F.parseLabels('应用截图@2#图')[0];
    eq(a.label, '应用截图'); eq(b.label, '应用截图');
    eq(a.offset, '2'); eq(b.offset, '2');
    eq(a.imgOnly, true); eq(b.imgOnly, true);
    /* `#N` 与 `@` 混写同理 */
    const c = F.parseLabels('截图@2#图3')[0];
    eq(c.label, '截图'); eq(c.offset, '2'); eq(c.imgOnly, true); eq(c.imgLimit, 3);
    /* `#1` 的"简单模式"历史语义不许被 `@` 抢走 */
    const d = F.parseLabels('资质类型@2#1')[0];
    eq(d.simple, true); eq(d.offset, '2');
  });

  await test('★ 非法表达式：照旧解析出 label，并标出 offsetInvalid（消费侧据此回退右邻格）', () => {
    const p = F.parseLabels('应用截图@abc')[0];
    eq(p.label, '应用截图', '不得把 `@abc` 留在标签里（否则整条字段静默失效）');
    eq(p.offset, 'abc');
    eq(p.offsetInvalid, true);
    eq(F.parseLabels('应用截图@0')[0].offsetInvalid, true, '`0` 不是合法偏移（k≥1）');
  });

  suite('fetch · 值格指向的消费（多格文本 / 多格图片 / 回退）');

  await test('★ 文本字段给了多格 → 按视觉列顺序把**非空**文本用 \\n 拼接', () => {
    const t = table([['应用截图', '甲', '乙', '', '丙']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const got = F.extractFor(tn, '应用截图@1-3');
    eq(got.length, 1);
    eq(got[0].rows[0][0].t, '甲\n乙', '空值格不参与拼接（第 3 格为空）');
  });

  await test('★ 表达式越界 / 非法 → 回退"右邻格"（不报错、不变空值）', () => {
    const t = table([['应用截图', '甲', '乙']]);
    const tn = t.rows[0].children[0].childNodes[0];
    for (const bad of ['9', 'abc', '0']) {
      const got = F.extractFor(tn, '应用截图@' + bad);
      eq(got.length, 1, '`@' + bad + '` 应回退而不是消失');
      eq(got[0].rows[0][0].t, '甲', '`@' + bad + '` 应回退成右邻格（甲）');
    }
  });

  await test('★ cellsForHit：只读访问口给出「值格 + 其中的图片」，且不改抓取内容', () => {
    const imgA = H.el('img', { src: 'https://ex.com/a.png' });
    const imgB = H.el('img', { src: 'https://ex.com/b.png' });
    const t = table([
      ['应用截图', { html: [imgA] }, { html: [imgB] }],
      ['名称', '甲', '乙']
    ]);
    const label = t.rows[0].children[0];
    const got = F.cellsForHit(label, '应用截图@1-2|名称');
    eq(got.length, 2);
    eq(got[0].label, '应用截图');
    eq(got[0].byOffset, true);
    eq(got[0].cells.length, 2);
    eq(got[0].imgs.length, 2, '多格图片按序全取');
    truthy(got[0].imgs[0] === imgA && got[0].imgs[1] === imgB, '图片顺序 = 视觉列顺序');
    /* 只读：不得改动抓取内容语义（这里只读一次内容，确认两条字段都在） */
    const content = F.extractFor(t.rows[1].children[0].childNodes[0], '应用截图@1-2|名称');
    eq(content.length, 2);
  });

  await test('★ cellsForHit：非法 / 越界表达式 → 回退右邻格并标 invalid', () => {
    const img = H.el('img', { src: 'https://ex.com/a.png' });
    const t = table([['应用截图', { html: [img] }, '丙']]);
    const label = t.rows[0].children[0];
    const okRight = F.cellsForHit(label, '应用截图');
    eq(okRight[0].cells.length, 1);
    truthy(okRight[0].cells[0] === t.rows[0].children[1], '留空 = 右邻格');
    eq(okRight[0].invalid, false);
    for (const bad of ['abc', '0', '9']) {
      const got = F.cellsForHit(label, '应用截图@' + bad);
      eq(got.length, 1);
      truthy(got[0].cells[0] === t.rows[0].children[1], '`@' + bad + '` 必须回退右邻格');
    }
    const inv = F.cellsForHit(label, '应用截图@abc')[0];
    eq(inv.invalid, true, '非法表达式要标出来（可选口径：供诊断看）');
  });

  await test('★ 带 `#图` / `#N` 的字段：cellsForHit 照样给出值格里的图（不受图片修饰影响）', () => {
    const img = H.el('img', { src: 'https://ex.com/a.png' });
    const t = table([['应用截图', { html: [img] }, '丙']]);
    const label = t.rows[0].children[0];
    const a = F.cellsForHit(label, '应用截图#图')[0];
    const b = F.cellsForHit(label, '应用截图#图1')[0];
    const c = F.cellsForHit(label, '应用截图#3')[0];
    for (const g of [a, b, c]) {
      eq(g.imgs.length, 1, '取图范围以字段为准，与有没有图片修饰无关');
      truthy(g.imgs[0] === img);
    }
  });

  suite('fetch · 命中记录也能当锚点（img-ocr 走 hits 那条路）');

  await test('★ cellsForHit 接受命中文本节点 / 命中记录（textNode）', () => {
    const img = H.el('img', { src: 'https://ex.com/a.png' });
    const t = table([['应用类型', '交友'], ['应用截图', { html: [img] }]]);
    const tn = t.rows[0].children[1].childNodes[0];
    const byNode = F.cellsForHit(tn, { fetchLabels: '应用截图' });
    eq(byNode.length, 1);
    truthy(byNode[0].imgs[0] === img);
    const byHit = F.cellsForHit({ textNode: tn }, '应用截图');
    eq(byHit.length, 1);
    truthy(byHit[0].imgs[0] === img);
  });

  suite('fetch · 字段后缀 `!` 去空白 / `%` 字符截取');

  await test('`!` = 去内部空白标记，标签本身被剥干净', () => {
    const it = F.parseLabels('包名!')[0];
    eq(it.label, '包名');
    eq(it.stripSpace, true);
    eq(it.sliceSpec, '');
  });

  await test('`%N` 与 `%a-b` = 字符截取标记', () => {
    const a = F.parseLabels('简介%4')[0];
    eq(a.label, '简介'); eq(a.sliceSpec, '4');
    const b = F.parseLabels('简介%2-3')[0];
    eq(b.label, '简介'); eq(b.sliceSpec, '2-3');
    eq(a.stripSpace, false);
  });

  await test('`!` 与 `%` 可与 `#`/`@` 任意顺序混写', () => {
    const a = F.parseLabels('包名!%6')[0];
    eq(a.stripSpace, true); eq(a.sliceSpec, '6');
    const b = F.parseLabels('包名!@2')[0];
    eq(b.stripSpace, true); eq(b.offset, '2');
    const c = F.parseLabels('资质类型#1')[0];
    eq(c.simple, true); eq(c.stripSpace, false);   // 旧语法不破坏
  });

  await test('★ `包名!` 去掉 span 间排版空格（整块 + 简单两条路径）', () => {
    const sp = H.el('span'); sp.appendChild(H.txt('com.example.app'));
    const st = H.el('span'); st.appendChild(H.txt('lite'));
    const mk = () => table([['关键词', 'x'], ['包名', { html: [sp, H.txt(' '), st] }]]);
    // 整块路径
    let tn = mk().rows[0].children[0].childNodes[0];
    let got = F.extractFor(tn, '包名!');
    eq(got[0].rows[0][0].t, 'com.example.applite');
    // 简单模式路径（#1）
    tn = mk().rows[0].children[0].childNodes[0];
    got = F.extractFor(tn, '包名!#1');
    eq(got[0].rows[0][0].t, 'com.example.applite');
    // 对照组：不处理时不吞原有词界空格
    const t2 = table([['关键词', 'x'], ['备注', '网易 严选']]);
    const n2 = t2.rows[0].children[0].childNodes[0];
    truthy(JSON.stringify(F.extractFor(n2, '备注')).indexOf('网易 严选') >= 0, '未加!的普通字段词间空格必须保留');
  });

  await test('★ `%N` 取前 N 字符 / `%a-b` 取第 a~b 字符（按码点切，越界·非法回退全文）', () => {
    const t = table([['关键词', 'x'], ['简介', 'abcdef']]);
    const tn = t.rows[0].children[0].childNodes[0];
    eq(F.extractFor(tn, '简介%4')[0].rows[0][0].t, 'abcd');
    eq(F.extractFor(tn, '简介%2-3')[0].rows[0][0].t, 'bc');
    eq(F.extractFor(tn, '简介#1%4')[0].rows[0][0].t, 'abcd');
    eq(F.extractFor(tn, '简介%99')[0].rows[0][0].t, 'abcdef', '越界应保留全文');
    eq(F.extractFor(tn, '简介%a')[0].rows[0][0].t, 'abcdef', '非法表达式应保留全文');
  });

  await test('★ `!%` 组合：先去空格再截取；中文按字切不拆半', () => {
    const t = table([['关键词', 'x'], ['简介', '关键词 高亮']]);
    const tn = t.rows[0].children[0].childNodes[0];
    eq(F.extractFor(tn, '简介!#1%4')[0].rows[0][0].t, '关键词高亮'.slice(0, 4));   // 去空格后前4字
    eq(F.extractFor(tn, '简介%2-3')[0].rows[0][0].t, '键词');
  });

  /* ---------- 2.0.2.4 需求①：`^锚文本` = 取锚点**之前**的文本 ----------
   * 场景：抓取格常被塞上「复制」「高价值」这类控件/角标文字，前缀才是要的值，
   * 而前缀**长度不固定**（`%N` 定长切不动它）⇒ 用「锚点之前」代替「前 N 字」。 */
  await test('★ `^锚文本`：取锚点之前的文本（长度不定）并 trim', () => {
    const t = table([['关键词', 'x'], ['名称', 'abc [复制]高价值 [图标]']]);
    const tn = t.rows[0].children[0].childNodes[0];
    eq(F.extractFor(tn, '名称^[复制]')[0].rows[0][0].t, 'abc');
    // 锚点紧贴开头 ⇒ 前面是空串，整格没取到内容，不展示
    const t2 = table([['关键词', 'x'], ['名称', '[复制]高价值']]);
    const n2 = t2.rows[0].children[0].childNodes[0];
    eq(F.extractFor(n2, '名称^[复制]').length, 0);
  });

  await test('★ `^锚文本`：锚点不存在 ⇒ 没取到内容，不展示原文', () => {
    const t = table([['关键词', 'x'], ['名称', 'abc [复制]高价值']]);
    const tn = t.rows[0].children[0].childNodes[0];
    eq(F.extractFor(tn, '名称^[不存在]').length, 0);
  });

  await test('`^` 从标签末尾剥掉、`anchor` 可读；末尾没有锚文本的 `^` 是标签自己的字符', () => {
    const a = F.parseLabels('应用名称^[复制]')[0];
    eq(a.label, '应用名称'); eq(a.anchor, '[复制]');
    const b = F.parseLabels('应用名称')[0];
    eq(b.label, '应用名称'); eq(b.anchor, '');
    eq(F.parseLabels('备注^')[0].label, '备注^', '光秃秃的 ^ 不许吃标签');
  });

  await test('★ 组合执行顺序固定 `!` → `^` → `%`（与书写顺序无关）', () => {
    const t = table([['关键词', 'x'], ['名称', 'ab cd [复制]x']]);
    const tn = t.rows[0].children[0].childNodes[0];
    // 先去空白 → 再按锚点切 → 最后按码点截取
    eq(F.extractFor(tn, '名称!^[复制]%3')[0].rows[0][0].t, 'abc');
    eq(F.extractFor(tn, '名称%3^[复制]!')[0].rows[0][0].t, 'abc', '书写顺序不影响执行顺序');
    eq(F.extractFor(tn, '名称^[复制]%9')[0].rows[0][0].t, 'ab cd', '切完只剩 5 字，%9 越界保留');
  });

  await test('★ `^` 可与 `#`/`@` 混写；锚点未命中时即使带 `%` 也不展示全文', () => {
    const t = table([['关键词', 'x'], ['名称', 'abc [复制]高价值'], ['截图', { html: [] }]]);
    const tn = t.rows[0].children[0].childNodes[0];
    eq(F.extractFor(tn, '名称^[复制]#1')[0].rows[0][0].t, 'abc');
    eq(F.extractFor(tn, '名称^[无]%3').length, 0, '锚点没中 ⇒ 没抓到内容，不再拿全文去截');
    // `@`偏移与锚点顺序无关：值格 = 右边第 2 格
    const t3 = table([['关键词', 'x'], ['名称', '忽略我', 'abc [复制]高价值']]);
    const n3 = t3.rows[0].children[0].childNodes[0];
    eq(F.extractFor(n3, '名称@2^[复制]')[0].rows[0][0].t, 'abc');
    eq(F.extractFor(n3, '名称^[复制]@2')[0].rows[0][0].t, 'abc');
  });

  /* ---------- 2.0.2.4 需求④：后缀的**展示串**与字段名格徽标 ----------
   * 后缀（`#图` / `@2` / `!` / `^X` / `%4`）以前只活在解析器里：写进「抓取字段」的那串在笔记表格里
   * 看不见，用户没法从「这个值为什么长这样」反查到「我给它写了什么后缀」。
   * `suffixTextOf` 是展示串的**唯一出口**（编辑器胶囊与笔记表格共用），`rowsToTableHtml` 负责渲染。 */
  await test('★ `suffixTextOf`：与 parseLabelSpec 一一对应（没写后缀 ⇒ 空串，历史 HTML 才不会被改）', () => {
    const sfx = (tok) => F.suffixTextOf(F.parseLabelSpec(tok));
    eq(sfx('名称'), '');
    eq(sfx('名称#图'), '#图');
    eq(sfx('名称#图3'), '#图3');
    eq(sfx('名称#3'), '#3');
    eq(sfx('名称#1'), '#1');
    eq(sfx('名称@2'), '@2');
    eq(sfx('名称^[复制]'), '^[复制]');
    eq(sfx('名称%4'), '%4');
    eq(sfx('名称%2-3'), '%2-3');
    eq(sfx('名称!'), '!');
    eq(sfx('名称!^[复制]%2-3'), '! ^[复制] %2-3', '多后缀连写 ⇒ 固定顺序拼开，一眼看全');
    /* 非法 @：解析器会**静默回退右邻格**（有 offsetInvalid 标记），展示串必须如实说出来，别装作没事 */
    eq(sfx('名称@abc'), '@abc（无效）');
  });

  await test('★ `rowsToTableHtml`：字段名格**不带**后缀；输出与历史逐字一致（2.0.2.17 需求①）', () => {
    /* 后缀是抓取口径（`#图3` / `#0` / `!` / `^高价` / `%4`），只在设置页的胶囊预览里看；
     * 笔记里塞进去既占宽度又要用户去猜（用户原话："无需展示抓取字段的后缀"）。 */
    const withSfx = F.rowsToTableHtml([{ label: '截图', suffix: '#图3', rows: [[{ t: 'abc' }]] }]);
    eq(withSfx.indexOf('kh-table-suffix'), -1, '★ 即使上游还带着 suffix，字段名格也不许渲染它：' + withSfx);
    truthy(withSfx.indexOf('<td class="kh-table-label">截图</td>') >= 0, '字段名格只有名字：' + withSfx);
    const plain = F.rowsToTableHtml([{ label: '截图', rows: [[{ t: 'abc' }]] }]);
    eq(plain, withSfx, '带不带 suffix ⇒ 输出完全一致（老笔记 HTML 快照不受影响）');
    /* 名字是用户输入 ⇒ 必须转义（它进的是 HTML 正文，不是属性） */
    const esc = F.rowsToTableHtml([{ label: '<b>名称', rows: [[{ t: 'abc' }]] }]);
    truthy(esc.indexOf('&lt;b&gt;名称') >= 0 && esc.indexOf('<b>') < 0, '字段名里的尖括号必须转义：' + esc);
  });

  await test('★ 同一卡片内内容完全一致的两个字段合并成一列（2.0.2.17 需求②）', () => {
    /* 用户样例：应用功能类型=贷款超市类、资质类型=贷款超市类 ⇒ 标签「应用功能类型/资质类型」，值只写一遍 */
    const same = F.rowsToTableHtml([
      { label: '应用功能类型', rows: [[{ t: '贷款超市类' }]] },
      { label: '资质类型', rows: [[{ t: '贷款超市类' }]] }
    ]);
    truthy(same.indexOf('data-kh-merge-more="1">资质类型<sup class="kh-table-sup">2</sup></span><span class="kh-table-all">应用功能类型<br>资质类型</span>') >= 0,
      '合并后只写最短名 + 上标数量，全部字段名保留在数据源里：' + same);
    eq((same.match(/贷款超市类/g) || []).length, 1, '值只出现一次（合并成一列）');
    eq((same.match(/kh-table-label/g) || []).length, 1, '只剩一个字段名格');
    /* 反例一：值不同 ⇒ 绝不合并（合并只认同值，不做模糊归一） */
    const diff = F.rowsToTableHtml([
      { label: '应用功能类型', rows: [[{ t: '贷款超市类' }]] },
      { label: '资质类型', rows: [[{ t: '小贷公司' }]] }
    ]);
    eq((diff.match(/kh-table-label/g) || []).length, 2, '值不同 ⇒ 两个字段名格');
    /* 反例二：值相同但图片策略不同（`#图` vs 普通） ⇒ 也不合并，否则会把「仅图片」的语义吞掉 */
    const optDiff = F.rowsToTableHtml([
      { label: '截图', opt: { imgOnly: true }, rows: [[{ t: '\u0001KHIMG\u0001a|https://ex.com/a.png\u0001ENDIMG\u0001' }]] },
      { label: '截图2', opt: null, rows: [[{ t: '\u0001KHIMG\u0001a|https://ex.com/a.png\u0001ENDIMG\u0001' }]] }
    ]);
    eq((optDiff.match(/kh-table-label/g) || []).length, 2, '图片选项不同 ⇒ 不合并');
    /* 反例三：三个同值 ⇒ 三个名字都挂上（不是只剩最后一个） */
    const three = F.rowsToTableHtml([
      { label: 'A', rows: [[{ t: 'x' }]] },
      { label: 'B', rows: [[{ t: 'x' }]] },
      { label: 'C', rows: [[{ t: 'x' }]] }
    ]);
    truthy(three.indexOf('data-kh-merge-more="1">A<sup class="kh-table-sup">3</sup></span><span class="kh-table-all">A<br>B<br>C</span>') >= 0,
      '三个同值字段都要保留名字（最短名 A ² + 全部）：' + three);
  });

  await test('★ 需求②回归：真机形状（opt 带 label、cells 带 rs/cs）同样必须合并（2.0.2.18）', () => {
    /* 上一版判据是 `JSON.stringify([rows, opt])`，而真机 `computeBlock` 传的是
     * `opt: optOf[label]` —— 每个字段一个**独立对象**、且对象里带 `label`（必然不同），
     * 于是签名永不相等、合并一条都不触发。单测当时喂 `opt:null` 才漏掉的。 */
    const realSame = F.rowsToTableHtml([
      { label: '应用功能类型', opt: { label: '应用功能类型', suffix: '', noImg: true }, rows: [[{ t: '贷款超市类', rs: 1, cs: 1 }]] },
      { label: '资质类型', opt: { label: '资质类型', suffix: '', noImg: true }, rows: [[{ t: '贷款超市类', rs: 1, cs: 1 }]] }
    ]);
    truthy(realSame.indexOf('data-kh-merge-more="1">资质类型<sup class="kh-table-sup">2</sup></span><span class="kh-table-all">应用功能类型<br>资质类型</span>') >= 0,
      '真机形状也要合并：' + realSame);
    eq((realSame.match(/贷款超市类/g) || []).length, 1, '值只写一遍');
    /* 反向：真机形状下图片策略不同（仅图片 vs 普通）仍不许合并 */
    const IMG = '\u0001KHIMG\u0001a|https://ex.com/a.png\u0001ENDIMG\u0001';
    const realOptDiff = F.rowsToTableHtml([
      { label: '截图', opt: { label: '截图', imgOnly: true }, rows: [[{ t: IMG }]] },
      { label: '截图2', opt: { label: '截图2' }, rows: [[{ t: IMG }]] }
    ]);
    eq((realOptDiff.match(/kh-table-label/g) || []).length, 2, '图片策略不同 ⇒ 不合并');
  });

  /* 【2.0.6.1 需求⑥】用户原话：「抬头只展示最短的，后面跟聚合数量，点数量下拉看有哪些」。
   * 合并后的 `开发者/核准主体名称/著作权人` 太长，把半个格都吃掉 ⇒ 抬头只写最短那个 + `3`，
   * 点 `3` 列出全部（原生 `<details>`，笔记 HTML 存下来也照样能展开）。 */
  await test('★ 合并后的抬头只写最短名字 + 数量，点开列全部（2.0.6.1 需求⑥）', () => {
    const html = F.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '厦门房在线科技有限公司' }]] },
      { label: '核准主体名称', rows: [[{ t: '厦门房在线科技有限公司' }]] },
      { label: '著作权人', rows: [[{ t: '厦门房在线科技有限公司' }]] }
    ]);
    eq((html.match(/厦门房在线科技有限公司/g) || []).length, 1, '三个同值字段仍只写一次值');
    /* 【2026-12-24 · 需求⑥】旧「数字胶囊 + details」改成「最短名 + 上标数量（内容²）」，
     * 标题本身就是触发器（data-kh-merge-more），全部字段名在 .kh-table-all 数据源里。 */
    eq((html.match(/kh-table-more|kh-table-count|details/g) || []).length, 0, '不再有数字胶囊 / details 旧结构');
    eq((html.match(/data-kh-merge-more="1"/g) || []).length, 1, '只出一个标题触发器（不是每个名字都摆出来）');
    truthy(html.indexOf('<span class="kh-lbt kh-merge-title" data-kh-merge-more="1">开发者<sup class="kh-table-sup">3</sup></span>') >= 0,
      '★ 抬头只写最短名「开发者」并跟上标 ³：' + html);
    truthy(/<span class="kh-table-all">开发者<br>核准主体名称<br>著作权人<\/span>/.test(html),
      '点开要能看到全部字段名（顺序与配置一致）：' + html);
    /* 反例：单个字段名 ⇒ 一个字都不许变（老笔记、未合并的卡都走这条路） */
    const one = F.rowsToTableHtml([{ label: '开发者', rows: [[{ t: '甲' }]] }]);
    eq((one.match(/kh-table-more/g) || []).length, 0, '没合并就不许出小标');
    truthy(one.indexOf('>开发者</td>') >= 0, '单个名字原样输出');
  });

  /* 【2.0.6.2 需求③】用户原话：「关于「词：值」和表格形式的词|值，展示到重要笔记悬窗表格，内容一致
   * 合并的功能似乎还是没有实现（这个合并包括原有的抓取字段表格。比如，抓取自动抓取到的开发者-a公司，
   * 图片ocr抓取并展示的著作权人-a公司，合并成开发者/著作权人-a公司）」。真因有两层：
   * ① 签名按**原样**比，而抓取值与 OCR 值拼空白的口径不同（`A公司` vs `A 公司`）；
   * ② OCR 行没有图片策略（`opt:null`），严格签名永远对不上抓取字段。 */
  await test('★ OCR 行与抓取行同值（只差空格）必须合并成一列（2.0.6.2 需求③）', () => {
    const merged = F.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '厦门房在线科技有限公司' }]] },
      { label: '著作权人', ocr: true, rows: [[{ t: '厦门房 在线科技有限公司' }]] }
    ]);
    eq((merged.match(/kh-table-label/g) || []).length, 1, '★ 必须只剩一个字段名格：' + merged);
    eq((merged.match(/厦门房/g) || []).length, 1, '值只写一遍');
    /* 2.0.2.19 需求②：图上原件里的字段名排前面 */
    /* 2.0.2.19 需求②：图上原件里的字段名排前面；2.0.6.1 需求⑥：抬头只写最短的那个，
     * 全串在 `title` 里、点数量展开看全部 ⇒ 这里按"最短名在抬头、OCR 名在首位"验。 */
    truthy(merged.indexOf('<span class="kh-lbt kh-merge-title" data-kh-merge-more="1">开发者<sup class="kh-table-sup">2</sup></span>') >= 0,
      '★ 抬头写最短名（开发者）+ 上标 ²：' + merged);
    truthy(/kh-table-all">著作权人<br>开发者</.test(merged), '★ OCR 行的字段名在全部字段名里排前面');
    /* 反例：内容不同 ⇒ 绝不合并（OCR 行也一样） */
    const diff = F.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '厦门房在线科技有限公司' }]] },
      { label: '著作权人', ocr: true, rows: [[{ t: '厦门房在线信息技术有限公司' }]] }
    ]);
    eq((diff.match(/kh-table-label/g) || []).length, 2, '值不同 ⇒ 两个字段名格');
    /* 反例：两个抓取字段策略不同仍不合并（OCR 才放宽） */
    const IMG = '\u0001KHIMG\u0001a|https://ex.com/a.png\u0001ENDIMG\u0001';
    const optDiff = F.rowsToTableHtml([
      { label: '截图', opt: { imgOnly: true }, rows: [[{ t: IMG }]] },
      { label: '截图2', opt: null, rows: [[{ t: IMG }]] }
    ]);
    eq((optDiff.match(/kh-table-label/g) || []).length, 2, '两条抓取字段图片策略不同 ⇒ 照旧不合并');
  });

  await test('★ 字段名自带 `/` 不许被当成「合并出来的两个字段」（2.0.6.2 需求⑦）', () => {
    const html = F.rowsToTableHtml([{ label: '运营/商务', rows: [[{ t: '张三' }]] }]);
    eq((html.match(/kh-table-more/g) || []).length, 0, '不是合并 ⇒ 不许出聚合数量小标');
    truthy(html.indexOf('>运营/商务</td>') >= 0, '★ 名字原样保留：' + html);
  });


  /* 【2.0.6.3 需求⑥】用户原话：「被授权方|沈阳喜焱网络科技有限公司杭州分公司，实际多出 授权方」。
   * 一行多字段的表（授权方 | 合肥… | 被授权方 | 沈阳…）里，取「被授权方」的值时右侧若还有
   * 别的字段名，就把它连同它的值一起吞进来。判据：右邻格**整格等于本卡另一个字段名** ⇒ 收尾。 */
  await test('★ 右侧撞到另一个字段名就收尾，不许把下一个字段的值吞进来（2.0.6.3 需求⑥）', () => {
    const t = table([
      ['授权方', '合肥某某科技有限公司', '被授权方', '沈阳喜焱网络科技有限公司杭州分公司'],
      ['应用名称', 'x']
    ]);
    const tn = t.rows[0].children[0].childNodes[0];
    const got = F.extractFor(tn, '被授权方|授权方');
    const of = (n) => {
      const e = got.filter((it) => it.label === n)[0];
      return e ? JSON.stringify(e.rows) : '';
    };
    const bei = of('被授权方');
    truthy(bei.indexOf('沈阳喜焱') >= 0, '自己的值必须抓到：' + bei);
    falsy(bei.indexOf('授权方') >= 0, '★ 不许把下一个字段名并进值：' + bei);
    const shou = of('授权方');
    truthy(shou.indexOf('合肥某某') >= 0, '上一个字段照旧能抓：' + shou);
    falsy(shou.indexOf('被授权方') >= 0, '★ 也不许越界抓下一个字段名：' + shou);
  });

  /* 反例：值是普通文字时不做任何截断（只认整格等于字段名） */
  await test('★ 值里恰好提到别的字段名（不是整格）⇒ 不做截断（2.0.6.3 需求⑥）', () => {
    const t = table([['授权方', '被授权方为沈阳喜焱的分公司', '备注', '无']]);
    const tn = t.rows[0].children[0].childNodes[0];
    const got = F.extractFor(tn, '授权方|备注');
    const shou = JSON.stringify((got.filter((it) => it.label === '授权方')[0] || { rows: [] }).rows);
    truthy(shou.indexOf('被授权方为沈阳喜焱') >= 0, '整句仍是值：' + shou);
  });

  /* 【2.0.22.11 · 用户优化五】自动抓取进表的值跟随来源图片，作为该图片父项下的可展开/收纳子项。 */
  suite('fetch · 自动抓取进表的子项跟随来源图片（2.0.22.11）');

  const autoPh = (s) => '\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书')
    + '|' + encodeURIComponent(s) + '\u0001ENDIMG\u0001';
  const autoParent = (src) => ({ label: '截图', rows: [[{ t: '见图' + autoPh(src) }]], opt: null, ocr: false });
  const autoRow = (src, label, value) => ({
    label: label || '登记号', rows: [[{ t: value || '2025SA0239675' }]], opt: null, ocr: true,
    auto: true, sourceSrc: src
  });

  await test('★ 来源图片匹配：自动行挂在图片父项的详情容器里，不再平铺成顶层字段', () => {
    const src = 'https://img.example.com/app-cert.png';
    const html = F.rowsToTableHtml([autoParent(src), autoRow(src)]);
    truthy(html.indexOf('<details class="kh-auto-kids"><summary>') >= 0, '要有默认收起的可折叠子项容器：' + html);
    truthy(html.indexOf('<summary><span class="kh-auto-status" data-kh-reg-state="idle">核验</span></summary>') >= 0, '收起状态只显示「核验」三态胶囊，不再有自动识别抬高字眼：' + html);
    falsy(html.indexOf('kh-auto-title') >= 0 || html.indexOf('kh-auto-count') >= 0 || html.indexOf(' 项') >= 0, '容器不再显示自动识别抬头与数量');
    truthy(html.indexOf('<div class="kh-auto-kv" data-kh-kind="reg" data-kh-label="登记号"><span class="kh-auto-v kh-auto-line is-reg" title="2025SA0239675">2025SA0239675</span></div>') >= 0, '子项直接展示值，不再有「登记号」标题：' + html);
    falsy(/class="kh-auto-k"/.test(html), '子项不渲染可见的字段名标题');
    eq((html.match(/class="kh-table-label"/g) || []).length, 1, '登记号不再占一个顶层字段行');
    const p = html.indexOf('见图'), d = html.indexOf('kh-auto-kids'), v = html.indexOf('2025SA0239675');
    truthy(p >= 0 && d > p && v > d, '子项排在图片父项之后、同一值格内：' + html);
  });

  await test('★ 来源地址带锚点/相对写法仍能匹配到父项', () => {
    const src = 'https://img.example.com/app-cert.png';
    const html = F.rowsToTableHtml([autoParent(src), autoRow(src + '#zoom')]);
    truthy(html.indexOf('kh-auto-kids') >= 0, '去掉 # 后同源：' + html);
    eq((html.match(/class="kh-table-label"/g) || []).length, 1, '不重复平铺');
  });

  await test('找不到来源图（无 src / 不匹配 / 图片被 #0 隐藏）⇒ 保持原来的平铺行，识别结果不许丢', () => {
    const src = 'https://img.example.com/app-cert.png';
    const orphanSrc = F.rowsToTableHtml([autoParent(src), autoRow('https://img.example.com/other.png')]);
    eq((orphanSrc.match(/class="kh-table-label"/g) || []).length, 2, '不匹配时仍为两行');
    eq(orphanSrc.indexOf('kh-auto-kids'), -1, '不匹配时不挂子项');
    truthy(orphanSrc.indexOf('2025SA0239675') >= 0, '值仍在');
    const noSrc = F.rowsToTableHtml([autoParent(src), autoRow('')]);
    eq((noSrc.match(/class="kh-table-label"/g) || []).length, 2, '无 src 时平铺');
    truthy(noSrc.indexOf('2025SA0239675') >= 0, '无 src 也不丢值');
    const hiddenParent = { label: '截图', rows: [[{ t: '见图' + autoPh(src) }]], opt: { noImg: true }, ocr: false };
    const hidden = F.rowsToTableHtml([hiddenParent, autoRow(src)]);
    truthy(hidden.indexOf('2025SA0239675') >= 0, '图片被隐藏时值仍保留');
    eq(hidden.indexOf('kh-auto-kids'), -1, '图片被隐藏后没有父项可挂，退回平铺');
  });

  await test('多条自动行按来源图片各自归属；值做 HTML 转义', () => {
    const src1 = 'https://img.example.com/a.png';
    const src2 = 'https://img.example.com/b.png';
    const html = F.rowsToTableHtml([
      { label: '截图', rows: [[{ t: autoPh(src1) + autoPh(src2) }]], opt: null, ocr: false },
      autoRow(src1, '登记号', '2025SA0239675'),
      autoRow(src2, '备注', '<河北广播电视台>')
    ]);
    truthy(html.indexOf('kh-auto-kids') >= 0, '有子项容器');
    eq((html.match(/class="kh-auto-kv"/g) || []).length, 2, '两行都挂在同一父项下：' + html);
    eq((html.match(/class="kh-auto-v(?=[" ])/g) || []).length, 2, '两个值直接展示');
    truthy(html.indexOf('data-kh-label="登记号"') >= 0 && html.indexOf('data-kh-label="备注"') >= 0, '字段名只留在数据属性里作复制依据');
    truthy(html.indexOf('<span class="kh-auto-v kh-auto-line" title="&lt;河北广播电视台&gt;">&lt;河北广播电视台&gt;</span>') >= 0, '自动值按 HTML 转义');
    falsy(html.indexOf('<河北广播电视台>') >= 0, '不允许原样塞标签');
    eq((html.match(/class="kh-table-label"/g) || []).length, 1, '两条自动行都不再顶层平铺');
  });

  const autoPdfPh = (src) => '\u0001KHPDF\u0001' + encodeURIComponent('APP电子版权证书')
    + '|' + encodeURIComponent(src) + '\u0001ENDPDF\u0001';
  const autoPdfParent = (src, opt) => ({ label: 'APP电子版权证书', rows: [[{ t: '证书' + autoPdfPh(src) + '下载' }]], opt: opt || null, ocr: false });

  await test('★ PDF 来源：APP电子版权证书的登记号挂在 PDF 所在字段下，不平铺', () => {
    const src = 'https://files.example.com/app-electronic-licence.pdf';
    const html = F.rowsToTableHtml([
      autoPdfParent(src),
      autoRow(src, '登记号', '2026SA0129087')
    ]);
    eq((html.match(/class="kh-table-label"/g) || []).length, 1, '只保留 APP电子版权证书 一个顶层字段');
    eq((html.match(/kh-auto-kids/g) || []).length, 1, '两条值同挂一个可折叠容器');
    truthy(html.indexOf('<details class="kh-auto-kids"><summary><span class="kh-auto-status" data-kh-reg-state="idle">核验</span></summary>') >= 0, '默认收起子项容器，只露核验胶囊：' + html);
    truthy(html.indexOf('<div class="kh-auto-kv" data-kh-kind="reg" data-kh-label="登记号"><span class="kh-auto-v kh-auto-line is-reg" title="2026SA0129087">2026SA0129087</span></div>') >= 0, '登记号值直接展示，无标题：' + html);
    falsy(html.indexOf('kh-auto-title') >= 0 || html.indexOf('kh-auto-count') >= 0, '不再显示自动识别抬头');
    eq((html.match(/class="kh-auto-kv"/g) || []).length, 1, '只挂登记号一条自动值');
    eq(html.indexOf('南京大耳狗科技有限公司'), -1, '著作权人不再由 OCR 自动提取进表');
    truthy(html.indexOf('data-khpdf="' + src + '"') >= 0, '原 PDF 三态占位仍保留');
    const pdf = html.indexOf('data-khpdf="' + src + '"');
    const det = html.indexOf('kh-auto-kids');
    const reg = html.indexOf('2026SA0129087');
    truthy(pdf >= 0 && det > pdf && reg > det, '子项必须跟在 PDF 占位所在的值格后面');
  });

  await test('PDF 来源与图片来源各自归属，地址锚点可归一，待抓取临时牌不吃掉真地址子项', () => {
    const pdfSrc = 'https://files.example.com/cert.pdf';
    const imgSrc = 'https://img.example.com/cert.png';
    const html = F.rowsToTableHtml([
      autoPdfParent(pdfSrc + '#page=1'),
      { label: '截图', rows: [[{ t: '见图' + autoPh(imgSrc) }]], opt: null, ocr: false },
      autoRow(pdfSrc, '登记号', '2026SA0129087'),
      autoRow(imgSrc, '软件全称', '南京大耳狗科技有限公司')
    ]);
    eq((html.match(/class="kh-table-label"/g) || []).length, 2, '两条父字段 + 不产生自动顶层行');
    eq((html.match(/class="kh-auto-kids"/g) || []).length, 2, 'PDF 与图片各挂自己的子项');
    truthy(html.indexOf('2026SA0129087') > html.indexOf('data-khpdf="' + pdfSrc + '#page=1"'), 'PDF 登记号在 PDF 父项下');
    truthy(html.indexOf('南京大耳狗科技有限公司') > html.indexOf('<img src="' + imgSrc + '"'), '图片自动子项在图片父项下');

    const pendingSrc = '#pend:abc123';
    const pendingHtml = F.rowsToTableHtml([
      autoPdfParent(pendingSrc),
      autoRow(pdfSrc, '登记号', '2026SA0129087')
    ]);
    eq((pendingHtml.match(/class="kh-table-label"/g) || []).length, 2, '临时牌不是真地址：未归属的自动值仍平铺，不能丢');
    truthy(pendingHtml.indexOf('2026SA0129087') >= 0, '临时牌期间值仍然可见');
  });

  await test('PDF 来源支持 #图 仅图片字段；#0 只隐藏位图，PDF 父项与其自动子项仍保留', () => {
    const src = 'https://files.example.com/cert.pdf';
    const only = F.rowsToTableHtml([autoPdfParent(src, { imgOnly: true }), autoRow(src, '登记号', '2026SA0129087')]);
    eq((only.match(/class="kh-table-label"/g) || []).length, 1, '#图 字段保留 PDF 占位和它的子项');
    truthy(only.indexOf('kh-auto-kids') >= 0, '子项仍能挂到保留的 PDF 下');
    const hidden = F.rowsToTableHtml([autoPdfParent(src, { noImg: true }), autoRow(src, '登记号', '2026SA0129087')]);
    truthy(hidden.indexOf('2026SA0129087') >= 0, '识别结果始终在');
    truthy(hidden.indexOf('data-khpdf="' + src + '"') >= 0, '#0 只去掉位图，不误删 PDF 附件');
    truthy(hidden.indexOf('kh-auto-kids') >= 0, 'PDF 父项仍展示时，自动值继续归到它下面而不是散成顶层行');
  });

  /* ============ 2026-12-31 用户实测：隐藏角标/隐藏说明不进值 + el-link 正文链接不再被误杀 ============ */

  suite('fetch · 隐藏节点过滤（hidden / aria-hidden / 内联与计算样式）');

  await test('★ 隐藏角标（el-badge sup display:none）不进值：主标题 / 副标题 / 包名', () => {
    const mkVal = (value) => {
      const td = H.el('td');
      if (value) td.appendChild(H.txt(value));
      const wrap = H.el('div', { class: 'el-badge ml-10' });
      const btn = H.el('button'); btn.appendChild(H.txt('选择条例')); wrap.appendChild(btn);
      const sup = H.el('sup', { class: 'el-badge__content', style: 'display: none;' });
      sup.appendChild(H.txt('0')); wrap.appendChild(sup);
      td.appendChild(wrap);
      return td;
    };
    const title = mkVal('印可');
    eq(F.cellText(title, false), '印可', '主标题不得带隐藏的 0');
    eq(F.cellVisualText(title), '印可', '视觉行路径同样不得带 0');
    const sub = mkVal('');
    eq(F.cellText(sub, false), '', '副标题只有隐藏 0 → 空');
    eq(F.cellVisualText(sub), '', '副标题视觉行 → 空（不显示 0）');
    eq(F.cellText(mkVal('cn.yinjikeji.yinke'), false), 'cn.yinjikeji.yinke', '包名不得被 0 拼接');
    eq(F.cellVisualText(mkVal('cn.yinjikeji.yinke')), 'cn.yinjikeji.yinke');

    /* 触发判据：右格只剩隐藏 0 + 按钮 → 不算有内容（副标题整行不出现） */
    const t = table([
      ['关键词', 'x'],
      ['副标题', { html: (() => {
        const wrap = H.el('div', { class: 'el-badge ml-10' });
        const btn = H.el('button'); btn.appendChild(H.txt('选择条例')); wrap.appendChild(btn);
        const sup = H.el('sup', { class: 'el-badge__content', style: 'display: none;' });
        sup.appendChild(H.txt('0')); wrap.appendChild(sup);
        return [wrap];
      })() }]
    ]);
    falsy(F.triggerOk(t.rows[1].children[0]), '右格只剩隐藏角标 + 按钮 → 不应触发');
  });

  await test('★ 隐藏判据：hidden 属性 / aria-hidden / 内联 display:none、visibility:hidden', () => {
    const td = H.el('td');
    td.appendChild(H.txt('可见'));
    const hiddenAttr = H.el('span', { hidden: '' }); hiddenAttr.appendChild(H.txt('H1')); td.appendChild(hiddenAttr);
    const hiddenProp = H.el('span'); hiddenProp.hidden = true; hiddenProp.appendChild(H.txt('H2')); td.appendChild(hiddenProp);
    const aria = H.el('span', { 'aria-hidden': 'true' }); aria.appendChild(H.txt('A1')); td.appendChild(aria);
    const inlineD = H.el('span', { style: 'display: none' }); inlineD.appendChild(H.txt('D1')); td.appendChild(inlineD);
    const inlineV = H.el('span', { style: 'display:block;visibility: hidden !important' }); inlineV.appendChild(H.txt('V1')); td.appendChild(inlineV);
    const propD = H.el('span'); propD.style.display = 'none'; propD.appendChild(H.txt('D2')); td.appendChild(propD);
    const propV = H.el('span'); propV.style.visibility = 'hidden'; propV.appendChild(H.txt('V2')); td.appendChild(propV);
    eq(F.cellText(td, false), '可见');
    eq(F.cellVisualText(td), '可见');
  });

  await test('★ 隐藏判据：类名隐藏靠 getComputedStyle 兜住（display:none / visibility:hidden），可见内容不动', () => {
    const prevCS = global.getComputedStyle;
    global.getComputedStyle = (el) => ({
      display: (el.getAttribute && el.getAttribute('data-cs-d')) || 'block',
      visibility: (el.getAttribute && el.getAttribute('data-cs-v')) || 'visible'
    });
    try {
      const td = H.el('td');
      td.appendChild(H.txt('正文'));
      const d = H.el('span', { class: 'el-popover', 'data-cs-d': 'none' }); d.appendChild(H.txt('隐藏说明')); td.appendChild(d);
      const vWrap = H.el('div', { 'data-cs-v': 'hidden' });
      const inner = H.el('span'); inner.appendChild(H.txt('隐身说明')); vWrap.appendChild(inner);
      td.appendChild(vWrap);
      const ok = H.el('span', { class: 'el-popover' }); ok.appendChild(H.txt('可见说明')); td.appendChild(ok);
      eq(F.cellText(td, false), '正文可见说明', '隐藏说明/继承隐藏的说明不得进值，可见说明照旧');
      const vt = F.cellVisualText(td);
      truthy(vt.indexOf('正文') >= 0 && vt.indexOf('可见说明') >= 0, '视觉行应保留可见内容：' + JSON.stringify(vt));
      truthy(vt.indexOf('隐藏说明') < 0 && vt.indexOf('隐身说明') < 0, '视觉行不得带隐藏说明：' + JSON.stringify(vt));
    } finally {
      if (prevCS === undefined) delete global.getComputedStyle; else global.getComputedStyle = prevCS;
    }
  });

  await test('隐藏判定按元素缓存：cellText / cellVisualText 各建一份 WeakMap（大表格性能不回退）', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'fetch.js'), 'utf8');
    const textStart = src.indexOf('function cellText(');
    const visualStart = src.indexOf('function cellVisualText(');
    const anchorStart = src.indexOf('function applyAnchor(');
    truthy(textStart >= 0 && visualStart > textStart && anchorStart > visualStart, '函数定位：cellText → cellVisualText → applyAnchor');
    const textBlock = src.slice(textStart, visualStart);
    const visualBlock = src.slice(visualStart, anchorStart);
    truthy(textBlock.indexOf('const hiddenCache = new WeakMap()') >= 0, 'cellText 内应有隐藏判定缓存');
    truthy(visualBlock.indexOf('const hiddenCache = new WeakMap()') >= 0, 'cellVisualText 内应有隐藏判定缓存');
    truthy(textBlock.indexOf('isHiddenNode(node, el, hiddenCache)') >= 0, 'cellText 传给 isHiddenNode 的必须是这份缓存');
    truthy(visualBlock.indexOf('isHiddenNode(n, cell, hiddenCache)') >= 0, 'cellVisualText 传给 isHiddenNode 的必须是这份缓存');
    const hiddenStart = src.indexOf('function isHiddenNode(');
    truthy(hiddenStart >= 0 && src.indexOf('if (cache && cache.has(el)) { hit = cache.get(el); break; }', hiddenStart) >= 0,
      'isHiddenNode 必须读缓存，命中即停（不再逐层问样式）');
    truthy(src.indexOf('if (cache) for (const e of chain) cache.set(e, hit);', hiddenStart) >= 0,
      'isHiddenNode 必须把本轮走过的元素写回缓存');
  });

  suite('fetch · <a> 正文链接不再误判为控件（el-link / text-link）');

  await test('★ el-link 正文链接（开发者公司名）不再被当控件：抓到并能按 ^高 截出公司名', () => {
    const t = table([
      ['关键词', 'x'],
      ['开发者', { html: (() => {
        const a = H.el('a', { class: 'el-link el-link--primary text-add' });
        a.appendChild(H.txt('某公司名称'));
        const icon = H.el('i', { class: 'el-icon-copy-document' });
        const s1 = H.el('span');
        s1.appendChild(H.txt('高价值开发者等级：'));
        const s1v = H.el('span'); s1v.appendChild(H.txt('无结果')); s1.appendChild(s1v);
        const s2 = H.el('span');
        s2.appendChild(H.txt('高嫌疑开发者等级：'));
        const s2v = H.el('span'); s2v.appendChild(H.txt('无结果')); s2.appendChild(s2v);
        return [a, icon, s1, s2];
      })() }]
    ]);
    const labelCell = t.rows[1].children[0];
    const valCell = t.rows[1].children[1];
    truthy(F.triggerOk(labelCell), '开发者右格有公司名 → 触发');
    truthy(F.cellText(valCell, false).indexOf('某公司名称') >= 0, 'cellText 应含公司名');
    truthy(F.cellVisualText(valCell).indexOf('某公司名称') >= 0, 'cellVisualText 应含公司名');
    falsy(F.isInteractive(valCell.querySelector('a')), 'el-link 正文链接不是控件');
    const tn = t.rows[0].children[0].childNodes[0];
    const got = F.extractFor(tn, '开发者^高');
    eq(got.length, 1, '开发者行应抓到');
    eq(got[0].rows[0][0].t, '某公司名称', '锚点 ^高 截出公司名');
  });

  await test('★ text-link / 任意正文 <a> 都能抓到；操作链接仍剔除', () => {
    for (const cls of ['el-link', 'el-link el-link--primary', 'text-link', 'link']) {
      const td = H.el('td');
      const a = H.el('a', { class: cls, href: '/detail/1' });
      a.appendChild(H.txt('南京公司'));
      td.appendChild(a);
      eq(F.cellText(td, false), '南京公司', cls + ' 正文链接应保留');
      eq(F.cellVisualText(td), '南京公司', cls + ' 视觉行也应保留');
    }
    const controls = [
      ['el-link', '删除', null],
      ['el-link', '删除', 'javascript:;'],
      ['more-link', '查看更多', null],
      ['link', '操作', null],
      ['edit', '编辑', null],
      ['', '编辑', 'javascript:void(0)']
    ];
    for (const [cls, text, href] of controls) {
      const td = H.el('td');
      const attrs = {}; if (cls) attrs.class = cls; if (href) attrs.href = href;
      const a = H.el('a', attrs); a.appendChild(H.txt(text)); td.appendChild(a);
      eq(F.cellText(td, false), '', cls + ' / ' + text + ' 操作链接不应进值');
      eq(F.cellVisualText(td), '', cls + ' / ' + text + ' 视觉行也不应进值');
      truthy(F.isInteractive(a), cls + ' / ' + text + ' 应判控件');
    }
  });

};
