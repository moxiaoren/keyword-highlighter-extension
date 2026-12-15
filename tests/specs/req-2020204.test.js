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

  /* 【2026-12-14 · 用户 m03135】宽度够时标题完整；不富裕时优先内容格。
   * 这里用真实量纲 mock（自然标题宽 + 边框内边距开销）走「先量、再按预算分配」的新算法。 */
  const mkLayoutTable = (avail, natural, stacked) => {
    const map = {};
    const style = {
      setProperty: (k, v) => { map[k] = String(v); },
      getPropertyValue: (k) => map[k] || '',
      removeProperty: (k) => { delete map[k]; },
    };
    const td = {
      __cs: { paddingLeft: '8px', paddingRight: '8px', borderLeftWidth: '1px', borderRightWidth: '1px' },
    };
    const tr = { __cs: { display: stacked ? 'grid' : 'table-row' } };
    const label = { getBoundingClientRect: () => ({ width: natural }) };
    const tb = {
      style, map,
      parentElement: { clientWidth: avail },
      ownerDocument: { defaultView: { getComputedStyle: (el) => el.__cs } },
      querySelector: (sel) => (sel === 'tr' ? tr : (sel === '.kh-table-label' ? td : null)),
      querySelectorAll: (sel) => (sel === '.kh-table-label .kh-lbt' ? [label] : []),
      getBoundingClientRect: () => ({ width: avail }),
    };
    return tb;
  };

  await test('标题列：宽度够时按标题实际需要给足，不够时保留内容六成', async () => {
    const wide = mkLayoutTable(444, 104, false);
    KH.ImportantNote._fitLabelCaps({ querySelectorAll: () => [wide] });
    eq(wide.map['--kh-lbt-maxw'], 'none', '九字标题在 444px 可用宽度下不受 8em 旧上限约束');
    eq(wide.map['--kh-lbt-ws'], 'nowrap', '完整展示时标题不换行');
    eq(wide.map['--kh-lbt-cellw'], '122px', '列宽 = 标题自然宽 104 + 边框内边距 18');

    const tight = mkLayoutTable(284, 104, false);
    KH.ImportantNote._fitLabelCaps({ querySelectorAll: () => [tight] });
    eq(tight.map['--kh-lbt-cellw'], '113px', '284px 的可用宽度下标题列最多拿 40%（向下取整）');
    eq(tight.map['--kh-lbt-maxw'], '95px', '标题文字可用宽 = 列预算 113 - 单元格开销 18');
    eq(tight.map['--kh-lbt-ws'], 'normal', '预算不够时允许换行后被单行限高裁切，不撑破表格');
    truthy((284 - 113) / 284 >= 0.6, '内容列保底 60%');

    const stacked = mkLayoutTable(224, 196, true);
    KH.ImportantNote._fitLabelCaps({ querySelectorAll: () => [stacked] });
    eq(stacked.map['--kh-lbt-cellw'], 'auto', '上下两行时标题独占整行，不固定列宽');
    eq(stacked.map['--kh-lbt-maxw'], 'none', '窄面板上下两行时 17 字标题也能完整显示');
  });

  await test('标题列：面板拖宽拖窄每次重算，不把上次的 none 当原值', async () => {
    const tb = mkLayoutTable(444, 104, false);
    const root = { querySelectorAll: () => [tb] };
    KH.ImportantNote._fitLabelCaps(root);
    eq(tb.map['--kh-lbt-maxw'], 'none', '先处于宽面板的完整显示态');
    tb.parentElement.clientWidth = 284;
    KH.ImportantNote._fitLabelCaps(root);
    eq(tb.map['--kh-lbt-maxw'], '95px', '拖窄后必须真正收回封顶');
    eq(tb.map['--kh-lbt-cellw'], '113px', '拖窄后标题列重新按 40% 预算分配');
    tb.parentElement.clientWidth = 444;
    KH.ImportantNote._fitLabelCaps(root);
    eq(tb.map['--kh-lbt-maxw'], 'none', '再次拖宽又能完整显示');
    eq(tb.map['--kh-lbt-cellw'], '122px', '再次拖宽列宽重新跟随标题');
  });

  await test('契约：ResizeObserver 宽度变化后重跑标题预算与内容裁切', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8');
    const at = src.indexOf('this.resizeObs = new ResizeObserver');
    truthy(at >= 0, '面板保留了 ResizeObserver');
    const block = src.slice(at, at + 1300);
    truthy(block.includes('scheduleFit(this.root);'), '拖动面板后要重算标题列宽');
    truthy(block.includes('scheduleClip(this.root);'), '拖动面板后要重算值格裁切');
  });

  await test('单行值格：点内容直接复制完整值，不生成遮挡按钮', async () => {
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
      eq(td.querySelector('.kh-val-copy'), null, '不再生成绝对定位的复制按钮');
      truthy(box.getAttribute('data-kh-clickcopy'), '值盒本身成为可点击复制区域');
      eq(box.getAttribute('role'), 'button', '键盘/读屏可识别为按钮语义');
      if (swapped) {
        box.dispatchEvent({ type: 'click', target: box, stopPropagation() {} });
        await new Promise((r) => setTimeout(r, 0));
        eq(copied, '深圳市万象租科技有限公司', '复制的是 data-khfull 的完整值');
        eq(box.getAttribute('data-kh-copied'), '1', '点完给一个已复制回执');
        const toast = doc.querySelector('.khin-copy-toast');
        truthy(toast, '★ 左键复制成功要有看得见的反馈');
        truthy(String(toast.textContent).indexOf('已复制') >= 0, '★ 反馈直接说明已复制：' + toast.textContent);
        truthy(toast.classList.contains('is-show'), '★ 反馈处于显示态');
        eq(toast.getAttribute('role'), 'status', '读屏也能获知复制结果');
        eq(toast.getAttribute('aria-live'), 'polite');
      }
      /* 【2.0.20.6 · m17994】勾了「只展示一行」就一律可复制，不再看有没有被省略。 */
      KH.ImportantNote._syncValCopy(box, false);
      truthy(box.getAttribute('data-kh-clickcopy'), '值盒存在（勾了单行展示）就一直可点复制');
    } finally {
      try { global.navigator = realNav; } catch (e) { /* 保留桩也不影响后续用例 */ }
    }
  });

  await test('★ 左键复制反馈：成功复用轻提示，失败给红字说明且都不遮挡内容', async () => {
    const td = doc.createElement('td');
    const box = doc.createElement('div');
    box.className = 'kh-val-box kh-val-tight';
    box.setAttribute('data-khfull', '2026SA0129087');
    box.textContent = '2026SA…';
    td.appendChild(box);
    doc.body.appendChild(td);
    try {
      KH.ImportantNote._flashCopyDone(box, true);
      const okToast = doc.querySelector('.khin-copy-toast');
      truthy(okToast, '成功提示节点已创建');
      eq(okToast.textContent, '✓ 已复制', '成功：图标 + 一句人话');
      truthy(okToast.classList.contains('is-show') && !okToast.classList.contains('is-fail'));
      eq(box.getAttribute('data-kh-copied'), '1', '成功同时保留值区域闪绿');
      KH.ImportantNote._flashCopyDone(box, false);
      const failToast = doc.querySelector('.khin-copy-toast');
      truthy(failToast === okToast, '连续操作复用同一个实时区，不叠出一串提示');
      eq(failToast.textContent, '! 复制失败，请手动选中复制', '失败不报成功，告诉用户下一步');
      truthy(failToast.classList.contains('is-show') && failToast.classList.contains('is-fail'));
      eq(box.getAttribute('data-kh-copied'), null, '失败必须撤掉绿色成功框');
      const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8');
      truthy(/\.khin-copy-toast \{[^}]*pointer-events: none;/.test(src), '轻提示不拦截鼠标、不挡内容');
      truthy(/\.khin-copy-toast \{[^}]*position: fixed;/.test(src), '挂在面板实时区而不是挤进值格');
      truthy(/\.khin-copy-toast \{[^}]*visibility: hidden;/.test(src), '无操作时不显示空提示');
    } finally {
      if (td.parentNode) td.parentNode.removeChild(td);
      const toast = doc.querySelector('.khin-copy-toast');
      if (toast) {
        if (toast.__khCopyToastTimer) clearTimeout(toast.__khCopyToastTimer);
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }
      if (box.__khCopyTimer) { clearTimeout(box.__khCopyTimer); delete box.__khCopyTimer; }
      delete box.__khCopyBound;
    }
  });

  await test('契约：先放宽标题再量值格，复制改用无遮挡的点击内容', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8');
    truthy(src.indexOf('fitLabelCaps(clipRoot);') >= 0, '渲染后要调一次 fitLabelCaps');
    truthy(src.indexOf('fitLabelCaps(clipRoot);') < src.indexOf('clipValueBoxes(clipRoot);'),
      '顺序：先定标题宽度，再量值格要不要收行');
    truthy(src.indexOf('function ensureDirectCopy(el, getText)') >= 0, '要有直接点内容复制的绑定器');
    truthy(src.indexOf('td.kh-val-copy-host') >= 0, '登记号值格要标可复制光标');
    truthy(src.indexOf('data-kh-clickcopy') >= 0, '可复制区域带语义标记');
    truthy(src.indexOf('syncValCopy(el, need);') >= 0, '量完就同步可复制状态');
    eq(src.indexOf("btn.className = 'kh-val-copy'"), -1, '不再创建覆盖在值上的复制按钮');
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
