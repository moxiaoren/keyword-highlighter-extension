/* tests/specs/compare-row-marks.test.js — 图片侧比对结论：整行底色 + 悬停详情（2026-12-15 起不再画行内徽标）
 *
 * 口径（2026-11-18 · 用户 m05666）：「复用隐私政策的一套展示逻辑」。
 *   ① 结论色只落在**内容列**：内容格底色（KH.Compare.COLOR_OK / COLOR_BAD / COLOR_UNKNOWN）＋ 悬停详情；
 *      标题格（.kh-table-label）保持纸面/表头底色，2026-12-23 用户要求；
 *      行内不再画一致/不一致/无法判断的任何符号（用户 m04077 ③ + m04451）。
 *      上一版在标题格里塞 ✓◐✗ 小符号，行里图多时挤成两行（用户实测），已删。
 *   ② 一类多图：只要有一张图对上，这一项就算对上。
 *   ③ 有任一项没对上 ⇒ ⚠ 待确认；全对上 ⇒ ✔ 一致（与隐私政策一样是二值，不再有「部分」）。
 *   ④ 比对项被删掉后，签名/底色/徽标/悬停一起撤掉，不留旧结论。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

/** 一行一个「文档类别」：标题格挂着 kh-table-label，其余格并排放图。 */
function bodyWithRows(rows) {
  const body = H.el('div');
  const table = H.el('table');
  for (const srcs of rows) {
    const tr = H.el('tr');
    const td = H.el('td');
    td.className = 'kh-table-label';
    td.textContent = '证书';
    tr.appendChild(td);
    for (const raw of srcs) {
      const s = typeof raw === 'string' ? raw : raw.src;
      const cell = H.el('td');
      const im = H.el('img');
      /* 缩略图模式：src 是占位小图，原图身份只在 data-kh-full-src（2.0.23.29 起的真实 DOM 形状）。 */
      if (raw && raw.identity) {
        im.setAttribute('data-kh-full-src', raw.identity);
        im.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
      } else {
        im.setAttribute('src', s);
      }
      cell.appendChild(im);
      tr.appendChild(cell);
    }
    table.appendChild(tr);
    body.appendChild(table);
  }
  return body;
}

/** 一条图片条目（面板消费的字段：src / state / matched / cmp） */
function item(src, cmp, matched) {
  return { key: 'r|' + src, src, state: 'done', text: 't', matched: matched || [{ text: 'x' }], cmp };
}

const labelCell = (body) => body.querySelectorAll('td.kh-table-label')[0];
/* 【2026-12-23】结果底色只属于内容列；标题格永远保持原底色。 */
const valueCells = (body) => {
  const tr = labelCell(body).parentNode;
  const tds = tr.querySelectorAll('td');
  const out = [];
  for (let i = 0; i < tds.length; i++) if (!tds[i].classList.contains('kh-table-label')) out.push(tds[i]);
  return out;
};
const valueCell = (body) => valueCells(body)[0];
const tintsOf = (body) => {
  const vals = valueCells(body).map((td) => td.style.background);
  return labelCell(body).style.background + '|' + vals.join(',');
};
/* 【2.0.17.3】小标已从标题格搬进内容格（行的最后一格）⇒ 整行找，别再只看第 0 格。 */
const markOf = (body) => {
  const cell = labelCell(body);
  const tr = cell && cell.parentNode ? cell.parentNode : null;
  return tr ? tr.querySelector('.kh-verdict') : null;
};

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const shadowPanel = () => Object.create(KH.ImportantNote.panel);
  const C = KH.Compare;

  suite('compare-row-marks · 图片侧比对结论（隐私政策同一套：底色 + 悬停，无行内符号）');

  await test('★ 一类里两张图，只有一张对上 ⇒ ✔ 一致（绿底，悬停说名字）', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([['https://ex.com/a.png', 'https://ex.com/b.png']]);
    p.imgItems = [
      item('https://ex.com/a.png', { state: 'diff', items: [{ name: '广东天宸', ok: false, kind: 'need', values: 1 }] }),
      item('https://ex.com/b.png', { state: 'same', items: [{ name: '广东天宸', ok: true, kind: 'need', values: 1 }] })
    ];
    p.applyImgMarks();
    const mark = markOf(p.bodyEl);
    eq(mark, null, '★ 成功不再画可见 ✓（任一张对上 ⇒ 绿底就是结论）');
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'same', '同样判为一致，状态留在行上');
    eq(tintsOf(p.bodyEl), '|' + C.COLOR_OK + ',' + C.COLOR_OK, '标题列不涂；每个内容列都铺一致柔绿底');
    truthy(String(labelCell(p.bodyEl).title).indexOf('广东天宸') >= 0, '悬停说出对上的项');
  });

  await test('★ 有项没对上 ⇒ 不一致（橙红底），不画行内 !，悬停分别列出有哪项、缺哪项', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([['https://ex.com/a.png']]);
    p.imgItems = [item('https://ex.com/a.png', {
      state: 'diff',
      items: [{ name: '广东天宸', ok: true, kind: 'need', values: 1 }, { name: '维沃', ok: false, kind: 'need', values: 1 }]
    })];
    p.applyImgMarks();
    const mark = markOf(p.bodyEl);
    eq(mark, null, '缺一项也只靠底色，不画行内 !');
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'diff', '状态仍记在行上');
    eq(tintsOf(p.bodyEl), '|' + C.COLOR_BAD, '标题列不涂；内容列铺不一致橙红底');
    const tip = String(labelCell(p.bodyEl).title);
    truthy(tip.indexOf('广东天宸') >= 0 && tip.indexOf('维沃') >= 0, '悬停既说有、也说缺：' + tip);
    truthy(tip.indexOf(KH.OcrCopy.VIEW.imgCmpRuleTip) >= 0, '悬停末尾给口径');
  });

  await test('★ 一个都没对上 ⇒ 不一致（橙红底）不画符号，悬停点名缺哪个', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([['https://ex.com/a.png']]);
    p.imgItems = [item('https://ex.com/a.png', { state: 'diff', items: [{ name: '维沃', ok: false, kind: 'need', values: 1 }] })];
    p.applyImgMarks();
    const mark = markOf(p.bodyEl);
    eq(mark, null, '一个都没对上也不画行内 !');
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'diff');
    eq(tintsOf(p.bodyEl), '|' + C.COLOR_BAD, '标题列不涂；内容列铺不一致橙红底');
    truthy(String(labelCell(p.bodyEl).title).indexOf('维沃') >= 0, '悬停说出缺的项');
  });

  await test('★ 字段根本没取到值 ⇒ 悬停说「没取到值」，不说「图上没有」', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([['https://ex.com/a.png']]);
    p.imgItems = [item('https://ex.com/a.png', { state: 'diff', items: [{ name: '开发者', ok: false, kind: 'need', values: 0 }] })];
    p.applyImgMarks();
    const tip = String(labelCell(p.bodyEl).title);
    truthy(tip.indexOf('开发者') >= 0, '要点名：' + tip);
    truthy(tip.indexOf('没取到值') >= 0, '说成没取到值：' + tip);
    falsy(tip.indexOf(KH.OcrCopy.VIEW.imgCmpDiffTip.split('{')[0]) >= 0, '不该说「图上没有」：' + tip);
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'unknown', '没有比对基准值 = 无法判断，不再当成明确不一致');
    eq(tintsOf(p.bodyEl), '|' + C.COLOR_UNKNOWN, '标题列不涂；内容列无法判断用浅黄第三态底，不能借用一致绿/不一致橙红');
    eq(markOf(p.bodyEl), null, '第三态同样不画可见行内符号');
    truthy(C.COLOR_UNKNOWN !== C.COLOR_BAD && C.COLOR_UNKNOWN !== C.COLOR_OK, '与另外两态颜色不同');
  });

  await test('★ 既有明确缺项、又有没取到值的项 ⇒ 判不一致（橙红底），两类原因都在悬停里', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([['https://ex.com/a.png']]);
    p.imgItems = [item('https://ex.com/a.png', {
      state: 'diff',
      items: [
        { name: '广东天宸', ok: true, kind: 'need', values: 1 },
        { name: '开发者', ok: false, kind: 'need', values: 0 },
        { name: '维沃', ok: false, kind: 'need', values: 1 }
      ]
    })];
    p.applyImgMarks();
    const cell = labelCell(p.bodyEl);
    eq(cell.parentNode.getAttribute('data-kh-verdict'), 'diff', '有明确对不上的项就仍是确定的不一致');
    eq(cell.style.background + '|' + valueCell(p.bodyEl).style.background, '|' + C.COLOR_BAD, '标题列不涂；不能把明确不一致降成无法判断');
    const tip = String(cell.title);
    truthy(tip.indexOf('维沃') >= 0 && tip.indexOf('没取到值') >= 0 && tip.indexOf('开发者') >= 0, '确定缺项与无法比较的原因分别说明：' + tip);
  });

  await test('★ 缩略图占位 src 下仍按 data-kh-full-src 认图：行结论不闪丢、连续刷新不被撤销', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([[{ src: 'https://ex.com/a.png', identity: 'https://ex.com/a.png' }]]);
    p.imgItems = [item('https://ex.com/a.png', { state: 'same', items: [{ name: '著作权人', ok: true, kind: 'need', values: 1 }] })];
    p.applyImgMarks();
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'same', '占位图也能命中比对项');
    eq(valueCell(p.bodyEl).style.background, C.COLOR_OK, '内容格铺一致绿底');
    p.applyImgMarks();
    p.applyImgMarks();
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'same', '再次刷新后结论仍在');
    eq(tintsOf(p.bodyEl), '|' + C.COLOR_OK, '底色不被撤销循环清掉');
  });

  await test('★ 没配比对项的图不挂结论；把比对项删掉后底色与徽标一起撤掉', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithRows([['https://ex.com/a.png'], ['https://ex.com/b.png']]);
    p.imgItems = [
      item('https://ex.com/a.png', { state: 'same', items: [{ name: '广东天宸', ok: true, kind: 'need', values: 1 }] }),
      item('https://ex.com/b.png', null)
    ];
    p.applyImgMarks();
    eq(p.bodyEl.querySelectorAll('.kh-verdict').length, 0, '成功行不画可见徽标');
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), 'same', '成功行仍记着结论');
    truthy(!labelCell(p.bodyEl).style.background && valueCell(p.bodyEl).style.background === C.COLOR_OK, '标题列不涂；内容列铺一致柔绿底');
    eq(p.bodyEl.querySelectorAll('.kh-cmp-mark').length, 0, '旧的小符号不再出现');

    p.imgItems = [item('https://ex.com/a.png', null), item('https://ex.com/b.png', null)];
    p.applyImgMarks();
    eq(p.bodyEl.querySelectorAll('.kh-verdict').length, 0, '比对项删掉 ⇒ 旧徽标摘掉');
    eq(labelCell(p.bodyEl).parentNode.getAttribute('data-kh-verdict'), null, '成功状态也一并撤掉');
    eq(tintsOf(p.bodyEl), '|', '标题列与内容列底色都还原');
    eq(labelCell(p.bodyEl).getAttribute('data-kh-imgcmp-sig'), null, '签名一并清掉');
  });

  await test('没有 bodyEl（面板还没造壳）⇒ 不抛也不画', () => {
    const p = shadowPanel();
    p.imgItems = [item('https://ex.com/a.png', { state: 'same', items: [{ name: 'x', ok: true }] })];
    p.applyImgMarks();
    eq(1, 1);
  });
};
