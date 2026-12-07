/* tests/specs/req-2020204.test.js — 大图模式「关掉再开，滚轮就失效」（2.0.20.4 · 用户 m17300）
 * ----------------------------------------------------------------------------
 * 真机现象：大图模式下滚轮完全不生效，但"有时候"正常。
 * 根因：滚轮 / img.load / resize 三个监听是在 `if (!host)` 的**建宿主分支**里注册的，
 *   而宿主长期缓存、第二次打开起该分支整段跳过；2.0.20 体检又把它们记进 lbCleanup、
 *   由 close() 统一 removeEventListener ⇒ 从第二次打开起一个都不在。
 *   "有时候正常"就是「页面里首次打开那一次」。
 * 修法：监听在宿主生命周期内常驻（建宿主时挂一次），close 只作废在途的 wheel RAF。
 * 这里钉两条：真行为（关掉再开滚轮仍放大，且监听只有一份）+ 契约（不再有摘除表）。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

const LIGHTBOX_ID = 'kh-note-lightbox';

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  suite('灯箱 · 关掉再开滚轮仍生效（2.0.20.4）');

  const doc = global.document;
  const raf = global.requestAnimationFrame;
  const caf = global.cancelAnimationFrame;
  const realGet = doc.getElementById;
  let host = null;

  const grabHost = () => {
    const kids = (doc.body && doc.body.childNodes) || [];
    for (let i = kids.length - 1; i >= 0; i -= 1) if (kids[i] && kids[i].id === LIGHTBOX_ID) return kids[i];
    return null;
  };

  await test('第二次打开大图，滚轮仍能缩放', async () => {
    const item = { src: 'https://a.test/pic.png', alt: 'pic' };
    try {
      global.requestAnimationFrame = (cb) => { try { cb(0); } catch (e) { /* 帧回调里的异常不该吞掉断言 */ } return 1; };
      global.cancelAnimationFrame = () => {};
      doc.getElementById = (id) => (host && host.id === id ? host : null);

      eq(KH.ImportantNote.openLightbox(item.src, item.alt, [item], 0), true, '首次打开应成功');
      host = grabHost();
      truthy(host, '宿主已挂进 body');
      const box = host.shadowRoot && host.shadowRoot.querySelector('.kh-lb');
      truthy(box, '灯箱根节点存在');

      box.dispatchEvent({ type: 'wheel', deltaY: -120, deltaMode: 0 });
      truthy((host._scale || 1) > 1, '首次打开滚轮能放大（基线）');

      host._close();
      eq(host.shadowRoot.querySelector('.kh-lb').hidden, true, '关闭后隐藏');

      eq(KH.ImportantNote.openLightbox(item.src, item.alt, [item], 0), true, '第二次打开应成功（复用宿主）');
      eq(host._scale, 1, '每次打开把缩放复位成 1');
      eq((box._ev && box._ev.wheel ? box._ev.wheel.length : 0), 1, '滚轮监听只有一份（不许丢、也不许叠）');

      box.dispatchEvent({ type: 'wheel', deltaY: -120, deltaMode: 0 });
      truthy((host._scale || 1) > 1, '关掉再开后滚轮仍然生效');
    } finally {
      if (raf === undefined) delete global.requestAnimationFrame; else global.requestAnimationFrame = raf;
      if (caf === undefined) delete global.cancelAnimationFrame; else global.cancelAnimationFrame = caf;
      doc.getElementById = realGet;
    }
  });

  await test('契约：灯箱常驻监听不再有摘除表', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8');
    eq(src.indexOf('const lbCleanup'), -1, 'close 不许再维护摘除表');
    eq(src.indexOf('while (lbCleanup.length)'), -1, 'close 不许逐个摘灯箱监听');
    truthy(src.indexOf('const track = (el, type, fn, opt) => { el.addEventListener(type, fn, opt); };') >= 0,
      'track 只挂不摘（宿主生命周期内常驻）');
    truthy(src.indexOf("track(box, 'wheel'") >= 0, '滚轮仍挂在灯箱根节点上');
  });

  /* 【用户 m17402】① 值格收成一行时要能复制全文；② 标题格只在真挤时才封顶。 */
  await test('标题格：表格装得下就不封顶（宽度够时完整显示）', async () => {
    const mk = (width) => {
      const map = {};
      const style = {
        setProperty: (k, v) => { map[k] = String(v); },
        getPropertyValue: (k) => map[k] || '',
        removeProperty: (k) => { delete map[k]; },
      };
      return { style, map, parentElement: { clientWidth: 500 }, getBoundingClientRect: () => ({ width }) };
    };
    const fits = mk(120);
    KH.ImportantNote._fitLabelCaps({ querySelectorAll: () => [fits] });
    eq(fits.map['--kh-lbt-maxw'], 'none', '装得下：放开 8em 封顶，标题完整显示');

    const tight = mk(900);
    KH.ImportantNote._fitLabelCaps({ querySelectorAll: () => [tight] });
    truthy(tight.map['--kh-lbt-maxw'] !== 'none', '装不下：恢复封顶，宽度让给内容格');

    const blind = mk(120);
    blind.parentElement.clientWidth = 0;
    KH.ImportantNote._fitLabelCaps({ querySelectorAll: () => [blind] });
    truthy(blind.map['--kh-lbt-maxw'] === undefined, '量不出宽度时一个像素都不改');
  });

  await test('单行值格：复制按钮抄的是完整值，不是带省略号那行', async () => {
    const td = doc.createElement('td');
    const box = doc.createElement('div');
    box.className = 'kh-val-box kh-val-tight';
    box.setAttribute('data-khfull', '深圳市万象租科技有限公司');
    box.textContent = '深圳市万象…';
    td.appendChild(box);

    const realNav = global.navigator;
    let swapped = true;
    let copied = '';
    try {
      global.navigator = { clipboard: { writeText: (t) => { copied = String(t); return Promise.resolve(); } } };
    } catch (e) { swapped = false; }
    try {
      KH.ImportantNote._syncValCopy(box, true);
      const btn = td.querySelector('.kh-val-copy');
      truthy(btn, '收成一行时挂出复制按钮');
      eq(btn.hidden, false, '按钮可见');
      if (swapped) {
        btn.dispatchEvent({ type: 'click' });
        await new Promise((r) => setTimeout(r, 0));
        eq(copied, '深圳市万象租科技有限公司', '复制的是 data-khfull 的完整值');
        eq(btn.getAttribute('data-kh-done'), '1', '点完给一个已复制回执');
      }
      /* 【2.0.20.6 · m17994】勾了「只展示一行」就一律有按钮，不再看有没有被省略。 */
      KH.ImportantNote._syncValCopy(box, false);
      eq(btn.hidden, false, '值盒存在（勾了单行展示）就一直显示按钮');
    } finally {
      try { global.navigator = realNav; } catch (e) { /* 保留桩也不影响后续用例 */ }
    }
  });

  await test('契约：先放宽标题再量值格，复制按钮样式齐全', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8');
    truthy(src.indexOf('fitLabelCaps(clipRoot);') >= 0, '渲染后要调一次 fitLabelCaps');
    truthy(src.indexOf('fitLabelCaps(clipRoot);') < src.indexOf('clipValueBoxes(clipRoot);'),
      '顺序：先定标题宽度，再量值格要不要收行');
    truthy(src.indexOf('.kh-table .kh-val-copy {') >= 0, '复制按钮有样式');
    truthy(src.indexOf('td.kh-val-copy-host') >= 0, '值格要能绝对定位按钮');
    truthy(src.indexOf('syncValCopy(el, need);') >= 0, '量完就同步按钮可见性');
    truthy(src.indexOf("el.getAttribute('data-khfull')") >= 0, '复制取完整值，不取可见文本');
  });

  /* 【2.0.20.4 · 用户 m17486】「配了 1 和 3，只显示了第一张」：
   * 根因是「仅图片」分支在已经过滤过的文本上又数了一遍，第 3 张被重新编号成第 2 张而丢掉。
   * 这里必须走**真渲染**（rowsToTableHtml），只测 applyImgPolicy 抓不到这条 —— 二次过滤在它内部。 */
  const img = (i) => '\u0001KHIMG\u0001' + encodeURIComponent('图' + i) + '|' + encodeURIComponent('https://x/' + i + '.png') + '\u0001ENDIMG\u0001';
  const srcs = (html) => (String(html).match(/https:\/\/x\/\d+\.png/g) || []);

  await test('选张：仅图片 #图1,3 三个图同格时留第 1、3 张', async () => {
    const html = KH.Fetch.rowsToTableHtml(
      [{ label: '截图', rows: [[{ t: [img(1), img(2), img(3)].join('\n'), rs: 1, cs: 1 }]], opt: { imgPick: [1, 3], imgOnly: true } }], {});
    eq(srcs(html).join(','), 'https://x/1.png,https://x/3.png', '不能只剩第一张');
  });

  await test('选张：跨单元格累计，第 1、3 张分别在两格也都在', async () => {
    const html = KH.Fetch.rowsToTableHtml(
      [{ label: '截图', rows: [[{ t: img(1), rs: 1, cs: 1 }], [{ t: img(2), rs: 1, cs: 1 }], [{ t: img(3), rs: 1, cs: 1 }]], opt: { imgPick: [1, 3], imgOnly: true } }], {});
    eq(srcs(html).join(','), 'https://x/1.png,https://x/3.png', '序号跨格累计');
  });

  await test('选张：文字与图 #1,3 也不重复过滤', async () => {
    const html = KH.Fetch.rowsToTableHtml(
      [{ label: '截图', rows: [[{ t: '版本' + img(1) + '；旧版' + img(2) + '；首版' + img(3), rs: 1, cs: 1 }]], opt: { imgPick: [1, 3] } }], {});
    eq(srcs(html).join(','), 'https://x/1.png,https://x/3.png', '文字分支同样只留点名的两张');
  });

  await test('契约：仅图片分支不再二次编号', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'fetch.js'), 'utf8');
    truthy(src.indexOf('while ((hit = comb.exec(s))) merged.push(hit[0]);') >= 0, '这一趟只搬不筛');
    truthy(src.indexOf('const keepImg = pick ? (pick.indexOf(n) >= 0)') === -1, '不许再数第二遍');
  });
};
