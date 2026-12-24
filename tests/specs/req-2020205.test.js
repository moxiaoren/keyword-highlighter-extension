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

function stubClipboard() {
  const box = { copied: [] };
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: (t) => { box.copied.push(String(t)); return Promise.resolve(); } } },
    configurable: true,
  });
  return box;
}

function restoreNavigator() {
  Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const F = KH.Fetch;
  suite('值格 · 按字数裁过也要能直接点内容复制（2.0.20.5，2026-12-14 改无按钮）');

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

  await test('有截断标记 ⇒ 即使没溢出也可直接点值复制，不生成按钮', async () => {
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
    eq(td.querySelector('.kh-val-copy'), null, '不再生成覆盖值的按钮');
    eq(box.getAttribute('data-kh-clickcopy'), '1', '截断过的值盒本身可点击复制');
    const tip = String(box.title || '');
    truthy(tip.length > 0, '可复制区域带悬停说明');
  });

  await test('没有截断标记也可直接复制（勾了单行展示就有）', async () => {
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
    eq(td.querySelector('.kh-val-copy'), null, '值很短也不挂遮挡按钮');
    eq(box.getAttribute('data-kh-clickcopy'), '1', '值盒存在就可点内容复制');
    eq(box.getAttribute('role'), 'button', '短值同样键盘可达');
  });

  await test('全部单行字段：~ 与 ~N 真实入表后逐个点值盒都复制全文，不新增任何按钮', async () => {
    const doc = global.document;
    const N = KH.ImportantNote;
    const items = [
      { label: '开发者', rows: [[{ t: '广州酷宠物联科技有限公司' }]], opt: { clip: true } },
      { label: '一句话简介', rows: [[{ t: '这是一段很长很长的一句话简介用来验证按字数截断以后仍能复制全文' }]], opt: { clip: true, clipChars: 6 } },
      { label: '包名', rows: [[{ t: 'com.example.app' }]], opt: { clip: true, clipChars: 40 } },
      { label: '备注', rows: [[{ t: '多行值收成一行后仍须复制完整内容' }]], opt: { clip: true } },
    ];
    const wrap = doc.createElement('div');
    wrap.innerHTML = F.rowsToTableHtml(items, {});
    doc.body.appendChild(wrap);
    try {
      const boxes = wrap.querySelectorAll('.kh-val-box');
      eq(boxes.length, 4, '四种单行展示形态全部经过统一值盒渲染');
      N._clipValueBoxes(wrap);
      eq(wrap.querySelectorAll('.kh-val-copy, button').length, 0, '没有任何覆盖文字的复制按钮');
      const expected = [
        '广州酷宠物联科技有限公司',
        '这是一段很长很长的一句话简介用来验证按字数截断以后仍能复制全文',
        'com.example.app',
        '多行值收成一行后仍须复制完整内容',
      ];
      const c = stubClipboard();
      try {
        for (let i = 0; i < boxes.length; i += 1) {
          eq(boxes[i].getAttribute('data-kh-clickcopy'), '1', items[i].label + ' 必须可点内容复制');
          eq(boxes[i].getAttribute('role'), 'button', items[i].label + ' 必须键盘可达');
          boxes[i].dispatchEvent({ type: 'click', target: boxes[i], stopPropagation() {} });
          await new Promise((r) => setTimeout(r, 0));
          eq(c.copied[i], expected[i], items[i].label + ' 复制的是完整原值，不是截断后的可见文字');
        }
        eq(c.copied.length, boxes.length, '每个字段只触发一次复制');
      } finally { restoreNavigator(); }
    } finally { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }
  });

  await test('单行 + 链接（~*）：普通左键既复制全文也照常打开链接，Ctrl+点击 只交给浏览器', async () => {
    const doc = global.document;
    const N = KH.ImportantNote;
    const url = 'https://example.com/privacy?app=1#policy';
    const wrap = doc.createElement('div');
    wrap.innerHTML = F.rowsToTableHtml([{
      label: '隐私政策链接',
      rows: [[{ t: url }]],
      opt: { clip: true, link: true },
    }], {});
    doc.body.appendChild(wrap);
    try {
      N._clipValueBoxes(wrap);
      const box = wrap.querySelector('.kh-val-box');
      const a = box && box.querySelector('a.kh-val-link');
      truthy(a, '链接仍按原样渲染成可打开的 a');
      eq(box.getAttribute('data-kh-clickcopy'), '1', '~* 组合也属于单行字段，必须可复制');
      const c = stubClipboard();
      try {
        const plain = { type: 'click', target: a, ctrlKey: false, defaultPrevented: false, stopPropagation() {}, preventDefault() { this.defaultPrevented = true; } };
        box.dispatchEvent(plain);
        await new Promise((r) => setTimeout(r, 0));
        eq(c.copied.join('|'), url, '普通左键点超链接仍然复制完整链接');
        eq(plain.defaultPrevented, false, '复制逻辑不再阻止 a 的默认跳转：跳转并且复制');
        eq(a.getAttribute('href'), url, '链接地址原样保留，默认动作才能真的打开它');
        eq(a.getAttribute('target'), '_blank', '外部隐私政策链接仍在新标签打开');

        c.copied.length = 0;
        const mod = { type: 'click', target: a, ctrlKey: true, defaultPrevented: false, stopPropagation() {}, preventDefault() { this.defaultPrevented = true; } };
        box.dispatchEvent(mod);
        await new Promise((r) => setTimeout(r, 0));
        eq(c.copied.length, 0, 'Ctrl+点击 不触发复制，交给浏览器打开链接');
        eq(mod.defaultPrevented, false, 'Ctrl+点击 不拦截链接默认动作');
        eq(box.getAttribute('data-kh-copied'), '1', '回执只来自前一次普通左键复制');
      } finally { restoreNavigator(); }
    } finally { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }
  });

  await test('契约：渲染侧写标记、卡片侧认标记', async () => {
    const fetchSrc = fs.readFileSync(path.join(SRC, 'features/fetch.js'), 'utf8');
    const noteSrc = fs.readFileSync(path.join(SRC, 'features/important-note.js'), 'utf8');
    truthy(fetchSrc.indexOf('let cut = false;') >= 0, 'fetch 侧要有裁切标记变量');
    truthy(fetchSrc.indexOf('cut ? \' data-khtrunc="1"\' : \'\'') >= 0, '截断标记要写进值盒');
    truthy(noteSrc.indexOf('need = true;') >= 0, 'syncValCopy 一律可复制（不看有没有省略）');
    truthy(noteSrc.indexOf('function ensureDirectCopy(el, getText)') >= 0, '直接点内容复制的绑定器存在');
    eq(noteSrc.indexOf("btn.className = 'kh-val-copy'"), -1, '不再生成绝对定位复制按钮');
  });
};
