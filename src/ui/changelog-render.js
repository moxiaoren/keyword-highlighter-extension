/* src/ui/changelog-render.js — 版本说明的**唯一**渲染入口（台账 2026-11-14 第 10 条）
 * ----------------------------------------------------------------------------
 * 背景：welcome 与 options 各写一套「版本块 + 条目」的构造，条目的 Markdown 口径已经
 * 统一成 `KH.Markdown.toDocFragment`，但 DOM 结构、未读判据仍各写各的 —— 改一处漏一处。
 *
 * 这里只做三件事，两页都从这里取：
 *   ① `itemEl`  条目文本 → `<li>`（单源 Markdown 渲染，取不到渲染器就纯文本）；
 *   ② `entryEl` / `renderInto` 版本块 → DOM（类名、锚点由调用方给，结构只有一种）；
 *   ③ `pickEntries` 未读/已读切分（唯一判据：当前版本与 lastSeen 之后算未读）。
 * 欢迎页的「本版说明已读，点开回看」用的就是这里的 `SUMMARY`，不许在页面里另写一句。
 */
(function () {
  'use strict';
  const KH = (window.KH = window.KH || {});

  /** 版本号显示口径：一律 `v` + 号码。历史条目里既有 `2.0.21.8` 又有 `v1.6.2`，
   *  上屏前在这里归一，页面不各自拼前缀（2026-12-09 §6 术语与格式收敛）。 */
  function normVersion(v) {
    return String(v == null ? '' : v).replace(/^v/i, '').trim();
  }
  function labelVersion(v) {
    const n = normVersion(v);
    return n ? 'v' + n : '';
  }

  /** 语义化版本比较（与 scripts/lib/version.js 同一口径；本文件不依赖脚本目录） */
  function cmpVersion(a, b) {
    const pa = String(a == null ? '' : a).replace(/^v/i, '').split('.');
    const pb = String(b == null ? '' : b).replace(/^v/i, '').split('.');
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = parseInt(pa[i] || '0', 10), y = parseInt(pb[i] || '0', 10);
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  /** 条目 → `<li>`：走 Markdown 单源（认行内代码、不产出链接/图片）；拿不到就如实显示原文 */
  function itemEl(text, doc) {
    const d = doc || document;
    const md = KH.Markdown;
    const li = d.createElement('li');
    let frag = null;
    if (md && typeof md.toDocFragment === 'function') {
      try { frag = md.toDocFragment(String(text), d); } catch (err) {
        console.warn('[KH] 更新日志条目渲染失败，退回纯文本 ——', err && err.message);
      }
    }
    if (frag) li.appendChild(frag); else li.textContent = String(text);
    return li;
  }

  /** 一个版本块：标题 + 条目列表。类名与锚点由调用方给，DOM 结构只在这里定义 */
  function entryEl(entry, opts) {
    const o = opts || {};
    const d = o.doc || document;
    const e = entry || {};
    const verRaw = String(e.version || '');
    const ver = labelVersion(verRaw);
    const wrap = d.createElement('div');
    wrap.className = o.itemClass || 'kh-log-item';
    if (typeof o.anchorId === 'function') {
      const id = o.anchorId(verRaw);   // 锚点沿用调用方规则（历史锚点不能变），只有标题归一
      if (id) wrap.id = id;
    }
    const title = d.createElement('div');
    title.className = o.titleClass || 'kh-log-ver';
    title.textContent = ver;
    wrap.appendChild(title);
    const ul = d.createElement('ul');
    ul.className = o.listClass || 'kh-log-list';
    const items = Array.isArray(e.items) ? e.items : [String(e.items || '')];
    for (const it of items) ul.appendChild(itemEl(it, d));
    wrap.appendChild(ul);
    return wrap;
  }

  /** 把若干版本块画进容器（先清空） */
  function renderInto(box, entries, opts) {
    const o = opts || {};
    const d = o.doc || document;
    if (!box) return box;
    box.textContent = '';
    for (const e of entries || []) box.appendChild(entryEl(e, o));
    return box;
  }

  /** 未读/已读切分：欢迎页只画 `unread`，已读的连同样式一起不进版面 */
  function pickEntries(list, opts) {
    const o = opts || {};
    const version = String(o.version || '');
    const lastSeen = o.lastSeen || null;
    const cmp = typeof o.cmp === 'function' ? o.cmp : cmpVersion;
    const unread = [], read = [];
    for (const e of list || []) {
      const v = String((e && e.version) || '');
      const vsCurrent = cmp(v, version);
      if (vsCurrent > 0) continue;                       // 比当前版本新：旧版本残留数据，不上屏
      if (vsCurrent === 0) {
        if (lastSeen && cmp(lastSeen, version) >= 0) read.push(e); else unread.push(e);
        continue;
      }
      if (!lastSeen) continue;                           // 首装只看当前版本
      if (cmp(v, lastSeen) > 0) unread.push(e); else read.push(e);
    }
    return { unread, read };
  }

  /**
   * 折叠控件的**唯一**实现（P3 3.5）：两页原来各写一套「展开全部 / 收起」，文案与判据都各算一遍。
   * 两种形态共用一套文案生成器：
   *   · mode 'items'（欢迎页）：按屏幕上**真被 CSS 藏起来**的条目数决定按钮是否出现，点一下切换类；
   *   · mode 'versions'（设置页）：版本块按条数截断，按钮说「展开全部 N 个版本 / 只看最近 K 个」。
   * 事件一律用 onclick 覆盖（原来每次重画 addEventListener 一次，等于叠了 N 个监听）。
   * @returns {{hidden: boolean, count: number}}
   */
  function foldControl(box, btn, opts) {
    const o = opts || {};
    const mode = o.mode || 'items';
    if (!btn) return { hidden: true, count: 0 };
    if (mode === 'versions') {
      const total = Number(o.total || 0);
      const recent = Number(o.recent || 0);
      const expanded = !!o.expanded;
      btn.hidden = !(total > recent);
      btn.textContent = expanded ? ('只看最近 ' + recent + ' 个') : ('展开全部 ' + total + ' 个版本');
      btn.onclick = btn.hidden ? null : (typeof o.onToggle === 'function' ? o.onToggle : null);
      return { hidden: btn.hidden, count: Math.max(0, total - recent) };
    }
    const itemSel = o.itemSel || '.kh-rel-items li';
    const clipSel = o.clipSel || '.kh-clip';
    const openClass = o.openClass || 'is-open-log';
    const itemOpenClass = o.itemOpenClass || 'is-open';
    const d = o.doc || document;
    const gcs = typeof o.getComputedStyle === 'function' ? o.getComputedStyle
      : (typeof getComputedStyle === 'function' ? getComputedStyle : null);
    const hiddenCount = (box && gcs)
      ? [].slice.call(box.querySelectorAll(itemSel)).filter((li) => gcs(li).display === 'none').length
      : 0;
    if (hiddenCount <= 0 || !box) {
      btn.hidden = true;
      btn.textContent = '';
      btn.onclick = null;
      if (box) box.classList.remove(openClass);
      return { hidden: true, count: 0 };
    }
    const label = '展开全部（' + hiddenCount + ' 条）';
    btn.hidden = false;
    btn.textContent = label;
    btn.onclick = () => {
      /* 不用 toggle() 的返回值：垫片实现的 DOMTokenList 不保证按规范返回布尔，
       * 读回 contains() 才是唯一可靠判据（真机同值，单测也不再依赖垫片细节）。 */
      box.classList.toggle(openClass);
      const open = box.classList.contains(openClass);
      for (const el of box.querySelectorAll(clipSel)) el.classList.toggle(itemOpenClass, open);
      btn.textContent = open ? '收起' : label;
    };
    return { hidden: false, count: hiddenCount };
  }

  /* 已全部读过时欢迎页唯一的那一行 —— 两页共用，别处不许另写一句（单测会核对） */
  const SUMMARY = '本版说明已读，点开回看';

  KH.ChangelogRender = {
    cmpVersion: cmpVersion,
    normVersion: normVersion,
    labelVersion: labelVersion,
    itemEl: itemEl,
    entryEl: entryEl,
    renderInto: renderInto,
    pickEntries: pickEntries,
    foldControl: foldControl,
    SUMMARY: SUMMARY
  };
})();