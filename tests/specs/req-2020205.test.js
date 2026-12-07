/* tests/specs/req-2020205.test.js — 「只展示一行 + 最多 N 字」时没有复制按钮（2.0.20.5 · 用户 m17806）
 * ----------------------------------------------------------------------------
 * 现象：后缀配了「只显示一行」但不填字数时有复制按钮；再配「最多 N 字」（`~N`）按钮就没了。
 * 根因：`~N` 是在抓取侧（fetch.js 的 valInner）就把文字截成「前 N 字 + …」的，
 *   截完往往**不满一行** ⇒ 卡片侧 clipValueBoxes 量不出溢出、need=false ⇒ syncValCopy 不挂按钮。
 * 修法：真按字数裁过时在值盒上写 `data-khtrunc="1"`，卡片侧把「有截断标记」也算作需要按钮。
 * 这里钉：渲染真的写标记（且没超字数时不写）+ 标记能让按钮出现（且没有标记时不出现）+ 契约。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

const SRC = path.join(__dirname, '../../src');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const F = KH.Fetch;
  suite('值格 · 按字数裁过也要有复制按钮（2.0.20.5）');

  await test('配了 ~N 且真的裁了：写 data-khtrunc 与完整值', async () => {
    const html = F.rowsToTableHtml([{
      label: '著作权人',
      rows: [[{ t: '深圳市万象租科技有限公司' }]],
      opt: { clip: true, clipChars: 6 }
    }], {});
    truthy(html.indexOf('data-khtrunc="1"') >= 0, '真裁过就要有截断标记');
    truthy(html.indexOf('data-khfull="深圳市万象租科技有限公司"') >= 0, '完整值仍在 data-khfull 上');
    truthy(html.indexOf('深圳市万象租…') >= 0, '可见文本是前 6 字 + 省略号');
  });

  await test('配了 ~N 但值没超字数：不写截断标记', async () => {
    const html = F.rowsToTableHtml([{
      label: '登记号',
      rows: [[{ t: '2026SR1068812' }]],
      opt: { clip: true, clipChars: 40 }
    }], {});
    eq(html.indexOf('data-khtrunc'), -1, '没截就不该挂按钮：不许有这个标记');
    truthy(html.indexOf('data-khfull="2026SR1068812"') >= 0, '值仍完整');
  });

  await test('有截断标记 ⇒ 即使没溢出也挂复制按钮', async () => {
    const doc = global.document;
    const table = doc.createElement('table');
    table.className = 'kh-table';
    const tr = doc.createElement('tr');
    const td = doc.createElement('td');
    td.className = 'kh-val-clip';
    const box = doc.createElement('div');
    box.className = 'kh-val-box';
    box.setAttribute('data-khtrunc', '1');
    box.setAttribute('data-khfull', '深圳市万象租科技有限公司');
    box.textContent = '深圳市万象租…';
    td.appendChild(box);
    tr.appendChild(td);
    table.appendChild(tr);
    KH.ImportantNote._syncValCopy(box, false);
    const btn = td.querySelector('.kh-val-copy');
    truthy(btn, '应生成复制按钮');
    eq(btn.hidden, false, '截断过的值必须有按钮（不能隐藏）');
    const tip = String(btn.title || '');
    truthy(tip.length > 0, '按钮带悬停说明');
  });

  await test('没有截断标记且不溢出 ⇒ 按钮保持隐藏', async () => {
    const doc = global.document;
    const table = doc.createElement('table');
    table.className = 'kh-table';
    const tr = doc.createElement('tr');
    const td = doc.createElement('td');
    const box = doc.createElement('div');
    box.className = 'kh-val-box';
    box.textContent = '短值';
    td.appendChild(box);
    tr.appendChild(td);
    table.appendChild(tr);
    KH.ImportantNote._syncValCopy(box, false);
    const btn = td.querySelector('.kh-val-copy');
    if (btn) eq(btn.hidden, true, '没截断就不该露按钮');
    else truthy(true, '没有按钮也算对');
  });

  await test('契约：渲染侧写标记、卡片侧认标记', async () => {
    const fetchSrc = fs.readFileSync(path.join(SRC, 'features/fetch.js'), 'utf8');
    const noteSrc = fs.readFileSync(path.join(SRC, 'features/important-note.js'), 'utf8');
    truthy(fetchSrc.indexOf('let cut = false;') >= 0, 'fetch 侧要有裁切标记变量');
    truthy(fetchSrc.indexOf('cut ? \' data-khtrunc="1"\' : \'\'') >= 0, '截断标记要写进值盒');
    truthy(noteSrc.indexOf("el.getAttribute('data-khtrunc') === '1'") >= 0, 'syncValCopy 要认截断标记');
  });
};
