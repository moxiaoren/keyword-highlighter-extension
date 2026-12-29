/* ============================================================================
 * src/features/reg-verify.js · 登记号核验（2.0.22.7 · 用户 m06574 / m06795）
 * ----------------------------------------------------------------------------
 * 要解决的问题：重要笔记卡片里已经自动抓到「登记号 / 认证号」，但那是 OCR 读出来的字符，
 * 到底是不是真的存在、著作权人有没有提取错，只有去版权监测站点查公开登记信息才知道。
 *
 * 三个硬约束（都来自用户口径）：
 *   ① 只走「综合查询」一路（`GET /bqjc/certificate/searchTotalInfo`），**不要证书编号**、
 *      不用 verifySingle；每次查扣 1 次站点配额，所以默认只自动查每张卡的**第一条**，
 *      同卡其余编号给手动按钮，点了才查。
 *   ② 复用登录态，但 token **不落插件存储**：内容脚本只发编号，后台去站点页读 token 并发请求，
 *      token 只活在后台那一次调用里。
 *   ③ 失败不许误报：未登录 / 站点不可用 → 「? 未查明」，不写缓存；只有真查到/真查不到才缓存。
 *
 * 缓存形状（chrome.storage.local，键 = 编号本身）：
 *   { "2026SR0635345": { at: 1765…, state: "hit", owners: "…", softwareFullName: "…", … } }
 *   命中与查不到统一最多 14 天、每类缓存独立最多 200 条；nologin / error 一律不写。
 *   后台在返回前持久化结果，页面提交本地缓存条目；后台按键与时间串行合并落盘，页面监听 storage.onChanged 增量刷新。
 * ========================================================================= */
(function () {
  'use strict';
  const KH = window.KH = window.KH || {};
  const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
  /* 协议里取（缺键会 throw，正是要它炸：别用 `|| 'kh:…'` 兜底把自己写成第二份真源）。 */
  const MSG = KH.needMsg ? KH.needMsg('REG_VERIFY') : 'kh:reg:verify';
  const MSG_PUT = KH.needMsg ? KH.needMsg('REG_CACHE_PUT') : 'kh:reg:cachePut';

  const CACHE_KEY = 'khRegVerifyV1';
  const TTL_HIT_MS = 14 * 864e5;   // 查到公开信息：最多 14 天
  const TTL_MISS_MS = 14 * 864e5;  // 站点明确说查不到：同样最多 14 天
  /* 每类缓存独立上限：超过 14 天或 200 条任一条件即裁剪，避免本地存储无限膨胀。 */
  const STORE_MAX_ENTRIES = 200;
  /* 站点自己的编号校验（前端正则）：软著登记号 20xxSR…、APP 认证号 20xxSA…。
   * 形状不对的编号一律不发请求 —— 发了也是 400，白白消耗一次配额。 */
  const RE_SR = /^2\d{3}SR[A-Z0-9]{4,9}$/;
  const RE_SA = /^20(?:2[2-9]|[3-9]\d)SA\d{7}$/;
  /* 从一段文字里抠编号：前后都不许贴着字母数字（避免把 2026SR0635345 的尾巴切给别的串）。 */
  const RE_ANY = /(?:^|[^0-9A-Za-z])(20\d{2}SR[A-Z0-9]{4,9}|20(?:2[2-9]|[3-9]\d)SA\d{7})(?![0-9A-Za-z])/g;

  let store = {};        // 编号 → 缓存条目
  let loaded = false;    // 磁盘缓存是否已读完（读完前不判定「没查过」，与深查 2.0.22.4 同一课）
  let loadP = null;
  const inflight = {};   // 编号 → Promise（同一编号只发一次）
  const listeners = [];  // 官方登记信息变化 → 让笔记按规范输入重绘；DOM 只负责画

  function subscribe(fn) {
    if (typeof fn !== 'function' || listeners.indexOf(fn) >= 0) return function () {};
    listeners.push(fn);
    return function () {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }
  function notify() {
    for (let i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) { /* 一个订阅者失败不影响其余与核验结果 */ }
    }
  }

  function normNum(v) {
    return String(v == null ? '' : v).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  }
  function kindOf(v) {
    const s = normNum(v);
    if (RE_SR.test(s)) return 'sr';
    if (RE_SA.test(s)) return 'sa';
    return '';
  }
  /* 一段文字里所有合法编号（去重、最多 6 条）。 */
  function findNums(text) {
    const out = [];
    const s = String(text == null ? '' : text)
      .replace(/[（(]/g, ' ')
      .replace(/[）)]/g, ' ');
    RE_ANY.lastIndex = 0;
    let m;
    while ((m = RE_ANY.exec(s))) {
      const num = normNum(m[1]);
      if (out.indexOf(num) < 0) out.push(num);
      if (out.length >= 6) break;
    }
    return out;
  }

  /* ---------------- 缓存 ---------------- */
  /* 内存与磁盘合并：同键取 at 新的，返回新表不改入参（读盘期间刚写进去的 pending 不许被整表盖掉）。 */
  function mergeStore(mem, disk) {
    const out = Object.assign({}, (mem && typeof mem === 'object') ? mem : {});
    const src = (disk && typeof disk === 'object') ? disk : {};
    Object.keys(src).forEach(function (k) {
      const a = out[k];
      const b = src[k];
      if (!b) return;
      /* 【2026-12-17】旧版缓存里的 hit 只存了原始登记（R11）的旧名称/旧著作权人，没有合并 R41 变更；
       * 升级后第一次读到直接丢弃，让这张卡按需重查一次（不扣没必要的配额：只有真被看到的编号才重查）。 */
      if (b.state === 'hit' && !b.changeAware) return;
      if (!a || !a.at || (b.at && b.at > a.at)) out[k] = b;
    });
    return out;
  }
  function isFresh(entry, now) {
    if (!entry || !entry.at) return false;
    const t = (entry.state === 'miss') ? TTL_MISS_MS : TTL_HIT_MS;
    return (now - entry.at) <= t;
  }
  function cacheable(state) { return state === 'hit' || state === 'miss'; }
  function pruneStore(src, now) {
    const rows = [];
    const keys = Object.keys((src && typeof src === 'object') ? src : {});
    for (let i = 0; i < keys.length; i++) {
      const e = src[keys[i]];
      if (!e || !e.at || !cacheable(e.state) || (e.state === 'hit' && !e.changeAware) || !isFresh(e, now)) continue;
      rows.push({ k: keys[i], e: e, at: e.at });
    }
    rows.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    const out = {};
    for (let i = 0; i < rows.length && i < STORE_MAX_ENTRIES; i++) out[rows[i].k] = rows[i].e;
    return out;
  }

  function loadCache() {
    if (loaded) return Promise.resolve(store);
    if (loadP) return loadP;
    loadP = new Promise(function (resolve) {
      try {
        chrome.storage.local.get(CACHE_KEY, function (obj) {
          const merged = mergeStore(store, (obj && obj[CACHE_KEY]) || {});
          store = pruneStore(merged, Date.now());
          if (Object.keys(store).length !== Object.keys(merged).length) saveCache();
          loaded = true;
          loadP = null;
          resolve(store);
          notify();
        });
      } catch (e) {
        loaded = true;
        loadP = null;
        resolve(store);
      }
    });
    return loadP;
  }
  function saveCache() {
    try {
      store = pruneStore(store, Date.now());
      const entries = Object.assign({}, store);
      if (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        chrome.runtime.sendMessage({ type: MSG_PUT, entries: entries }, function () {
          void ((chrome.runtime && chrome.runtime.lastError) || null);
        });
      }
    } catch (e) { /* 存不下就只留内存：下次重查，不影响正确性 */ }
  }
  /* 其他标签页/后台落盘后只合并变化，不整页重绘；这里订阅一次，模块随扩展上下文释放。 */
  try {
    if (chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function') {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes || !changes[CACHE_KEY]) return;
        const disk = changes[CACHE_KEY].newValue || {};
        const merged = mergeStore(store, disk);
        store = pruneStore(merged, Date.now());
        loaded = true;
        notify();
      });
    }
  } catch (e) { /* 旧内核无事件 API 时仍按点击/渲染时读盘回退 */ }

  /* ---------------- 官方主体（不是比对） ---------------- */
  /* 主体名归一只用于「官方名单是否已经完整落到卡片」的事实状态判断，不参与评分或判定。 */
  function normOwner(s) {
    return String(s == null ? '' : s)
      .replace(/（/g, '(').replace(/）/g, ')')
      .replace(/\s+/g, '')
      .toLowerCase();
  }
  /* 官方一个字段里可能是多主体；拆开时也接受斜杠分隔。 */
  function ownerList(s) {
    return String(s == null ? '' : s)
      .split(/[、,，;；\/]/)
      .map(normOwner)
      .filter(Boolean);
  }
  /* 一条缓存/回包 → 登记号徽标该显示什么。只描述编号核验事实，不产出著作权人一致/不一致结论。 */
  function verdictOf(entry) {
    const st = (entry && entry.state) || '';
    if (st === 'miss') return { state: 'miss' };
    if (st === 'nologin') return { state: 'nologin' };
    if (st !== 'hit') return { state: 'unknown' };
    return { state: 'ok' };
  }

  /* 官方名单拆成可展示的原始文本，保留括号与空格，只按分隔符拆。 */
  function splitOwners(s) {
    return String(s == null ? '' : s)
      .split(/[、,，;；\n]+/)
      .map(function (x) { return x.replace(/\s+/g, ' ').trim(); })
      .filter(Boolean);
  }
  function uniqueOwners(s) {
    const seen = {};
    return splitOwners(s).filter(function (name) {
      const k = normOwner(name);
      if (!k || seen[k]) return false;
      seen[k] = 1;
      return true;
    });
  }

  /* 官方著作权人 vs 页面「开发者」：一致绿 / 不一致黄 / 无法核实蓝，颜色一律取 Compare 唯一真源。
   * 多个著作权人时，只要任一与开发者判为一致 ⇒ 整体一致（忽略多余的著作权人）；
   * 全都明确不一致才判不一致；只要有一项判不了（名称过短/缺值）就降为无法核实，不硬下结论。 */
  function ownerCompareState(dev, owners) {
    const C = (KH && KH.Compare) || null;
    const devS = String(dev == null ? '' : dev).trim();
    const list = (Array.isArray(owners) ? owners : uniqueOwners(owners))
      .map(function (x) { return String(x == null ? '' : x).trim(); })
      .filter(Boolean);
    const out = { state: 'unknown', color: (C && C.colorOf) ? C.colorOf('unknown') : '', matched: '' };
    if (!devS || !list.length || !C || typeof C.pairState !== 'function') return out;
    let allDiff = true;
    for (let i = 0; i < list.length; i += 1) {
      let st = 'unknown';
      try {
        /* 只做核心名归一，不开 near 近似：不同公司名相似时不能被误判成「一致」。 */
        const r = C.pairState(devS, list[i], { core: true });
        st = (r && r.state) || 'unknown';
      } catch (e) { st = 'unknown'; }
      if (st === 'same' || st === 'ok') {
        out.state = 'same';
        out.matched = list[i];
        out.color = C.colorOf ? C.colorOf('same') : '';
        return out;
      }
      if (st !== 'diff' && st !== 'warn' && st !== 'conflict') allDiff = false;
    }
    out.state = allDiff ? 'diff' : 'unknown';
    out.color = (C && C.colorOf) ? C.colorOf(out.state) : '';
    return out;
  }

  /* 【2026-12-24 · 需求⑤】多著作权人菜单：<details> 只当开关；展开时把 .kh-owner-menu 移到
   * 卡片所在 ShadowRoot / 文档的顶层成为 .kh-owner-portal 浮层，fixed 定位在摘要行正下方。
   * 旧实现把 fixed 菜单留在卡片 <details> 内部，会被卡片的 overflow/动画包含块裁成一个小点。
   * 宽度取摘要整行（不小于 140px），右/下越界夹回视口；关闭时把菜单放回 <details> 并隐藏。 */
  let activeOwnerPick = null;
  let activeOwnerDoc = null;
  const OWNER_MENU_SEL = ':scope > .kh-owner-menu';
  const OWNER_TOKEN_NAMES = ['--nw-line-2', '--nw-paper-2', '--nw-shadow', '--nw-ink', '--nw-ink-2', '--nw-inset', '--nw-brass-bg'];
  function ownerPortalRoot(det) {
    try {
      const rn = det && det.getRootNode ? det.getRootNode() : null;
      if (rn && typeof rn.appendChild === 'function') return rn;
    } catch (e) { /* 回退到文档 */ }
    return (det && det.ownerDocument) || document;
  }
  function ownerMenuOf(det) {
    if (!det) return null;
    let menu = det.__khOwnerMenu || null;
    if (!menu) {
      try { menu = det.querySelector(OWNER_MENU_SEL); } catch (e) { menu = null; }
      if (menu) det.__khOwnerMenu = menu;
    }
    return menu;
  }
  function placeOwnerFloat(det) {
    if (!det || !det.open) return;
    const sum = det.querySelector(':scope > summary');
    const menu = ownerMenuOf(det);
    if (!sum || !menu) return;
    const root = ownerPortalRoot(det);
    menu.__khOwnerDet = det;
    menu.hidden = false;
    menu.classList.add('kh-owner-portal');
    if (menu.parentNode !== root) root.appendChild(menu);
    /* 清掉上一张卡重绘后遗留的孤儿浮层 */
    const stale = root.querySelectorAll ? root.querySelectorAll('.kh-owner-portal') : [];
    for (let s = 0; s < stale.length; s += 1) {
      if (stale[s] !== menu && !(stale[s].__khOwnerDet && stale[s].__khOwnerDet.isConnected) && stale[s].parentNode) {
        stale[s].parentNode.removeChild(stale[s]);
      }
    }
    const r = sum.getBoundingClientRect();
    const win = det.ownerDocument && det.ownerDocument.defaultView ? det.ownerDocument.defaultView : window;
    const vw = win.document.documentElement.clientWidth || win.innerWidth;
    const vh = win.document.documentElement.clientHeight || win.innerHeight;
    const cs = win.getComputedStyle ? win.getComputedStyle(det) : null;
    if (cs) {
      for (let t = 0; t < OWNER_TOKEN_NAMES.length; t += 1) {
        const v = String(cs.getPropertyValue(OWNER_TOKEN_NAMES[t]) || '').trim();
        if (v) menu.style.setProperty(OWNER_TOKEN_NAMES[t], v);
      }
    }
    const margin = 8, gap = 4;
    const width = Math.max(Math.min(140, vw - margin * 2), Math.min(Math.round(r.width), vw - margin * 2));
    menu.style.position = 'fixed';
    menu.style.width = width + 'px';
    menu.style.left = Math.max(margin, Math.min(Math.round(r.left), vw - margin - width)) + 'px';
    menu.style.top = '0px';
    menu.style.maxHeight = Math.max(80, vh - margin * 2) + 'px';
    menu.style.right = 'auto';
    menu.style.bottom = 'auto';
    menu.style.zIndex = '2147483646';
    /* 浮层挂在 ShadowRoot 顶层，显式恢复指针与可见性，避免宿主/主题的继承样式把它变成不可点。 */
    menu.style.pointerEvents = 'auto';
    menu.style.visibility = 'visible';
    menu.style.opacity = '1';
    const h = Math.min(menu.getBoundingClientRect().height || (menu.children.length * 34 + 10), vh - margin * 2);
    let top = Math.round(r.bottom) + gap;
    if (top + h > vh - margin) {
      const above = Math.round(r.top) - gap - h;
      top = above >= margin ? above : Math.max(margin, vh - margin - h);
    }
    menu.style.top = top + 'px';
  }
  function onOwnerToggle(ev) {
    const det = ev.currentTarget;
    if (!det || !det.open) {
      if (det && activeOwnerPick === det) closeOwnerFloat();
      return;
    }
    if (activeOwnerPick && activeOwnerPick !== det) {
      const old = activeOwnerPick;
      closeOwnerFloat();
      old.open = false;
    }
    activeOwnerPick = det;
    activeOwnerDoc = det.ownerDocument || document;
    activeOwnerDoc.addEventListener('pointerdown', onOwnerDocDown, true);
    activeOwnerDoc.addEventListener('keydown', onOwnerDocKey, true);
    activeOwnerDoc.addEventListener('scroll', onOwnerViewport, true);
    window.addEventListener('resize', onOwnerViewport);
    placeOwnerFloat(det);
  }
  function closeOwnerFloat() {
    const det = activeOwnerPick, doc = activeOwnerDoc;
    activeOwnerPick = null;
    activeOwnerDoc = null;
    if (doc) {
      doc.removeEventListener('pointerdown', onOwnerDocDown, true);
      doc.removeEventListener('keydown', onOwnerDocKey, true);
      doc.removeEventListener('scroll', onOwnerViewport, true);
    }
    window.removeEventListener('resize', onOwnerViewport);
    if (det) {
      const menu = det.__khOwnerMenu || null;
      if (menu) {
        menu.hidden = true;
        if (menu.classList) menu.classList.remove('kh-owner-portal');
        ['position', 'width', 'left', 'top', 'right', 'bottom', 'maxHeight', 'zIndex', 'pointerEvents', 'visibility', 'opacity'].forEach(function (k) { menu.style[k] = ''; });
        if (menu.parentNode !== det && det.appendChild) det.appendChild(menu);
      }
      if (det.open) det.open = false;
    }
  }
  function onOwnerDocDown(ev) {
    if (!activeOwnerPick) return;
    const path = ev && ev.composedPath ? ev.composedPath() : [];
    const menu = activeOwnerPick.__khOwnerMenu || null;
    /* 菜单已 portal 到顶层：点在菜单（或其选项）上算「里面」，不能当成点外面关掉。 */
    if (path.indexOf(activeOwnerPick) < 0 && (!menu || path.indexOf(menu) < 0)) {
      const det = activeOwnerPick;
      closeOwnerFloat();
      det.open = false;
    }
  }
  function onOwnerDocKey(ev) {
    if (!activeOwnerPick || (ev.key !== 'Escape' && ev.key !== 'Esc')) return;
    const det = activeOwnerPick;
    closeOwnerFloat();
    det.open = false;
    const sum = det.querySelector(':scope > summary');
    if (sum && sum.focus) sum.focus();
  }
  function onOwnerViewport() {
    if (!activeOwnerPick) return;
    const menu = activeOwnerPick.__khOwnerMenu || null;
    if (!activeOwnerPick.isConnected || !activeOwnerPick.open || !menu || !menu.isConnected) { closeOwnerFloat(); return; }
    placeOwnerFloat(activeOwnerPick);
  }

  /* 只给自动子项的官方著作权人行着色（不改文字、不改复制值）；悬停说明写清比了谁、为何是这个结论。 */
  function applyOwnerCompare(card, entry) {
    if (!card || !card.querySelectorAll) return;
    if (activeOwnerPick && !activeOwnerPick.isConnected) closeOwnerFloat();
    const rows = card.querySelectorAll('.kh-auto-kids .kh-auto-kv[data-kh-kind="owner"]');
    if (!rows.length) return;
    let dev = '';
    try {
      const S = (KH.Compare && KH.Compare.Sources) || null;
      const table = card.querySelector('table.kh-table-fetch');
      if (S && table && typeof S.readFields === 'function') dev = String((S.readFields(table) || {}).dev || '').trim();
      if (!dev && S && table && typeof S.field === 'function') {
        const got = S.field(table, '开发者');
        if (got && got.found) dev = String(got.value || '').trim();
      }
      /* 合并行（如「开发者/核准主体名称/著作权人」）被 readFields/field 跳过；比对时仍要认它代表开发者。 */
      if (!dev && S && table && typeof S.labelsOf === 'function' && typeof S.cellValue === 'function') {
        const trs = table.querySelectorAll('tr');
        for (let i = 0; i < trs.length; i += 1) {
          const tr = trs[i];
          if (tr.getAttribute && tr.getAttribute('data-kh-ghost')) continue;
          const tds = tr.querySelectorAll('td');
          if (tds.length < 2) continue;
          const labels = S.labelsOf(tds[0]) || [];
          let hit = false;
          for (let j = 0; j < labels.length; j += 1) {
            if (String(labels[j] || '').trim() === '开发者') { hit = true; break; }
          }
          if (hit) { dev = String(S.cellValue(tds[1]) || '').trim(); break; }
        }
      }
    } catch (e) { dev = ''; }
    const owners = uniqueOwners(entry && entry.owners);
    const res = ownerCompareState(dev, owners);
    let tip = '';
    if (!dev) tip = '著作权人：无法核实\n这张卡没有可用的开发者';
    else if (!owners.length) tip = '著作权人：无法核实\n未取得官方著作权人';
    else if (res.state === 'same') tip = '著作权人：一致\n「' + res.matched + '」';
    else if (res.state === 'diff') tip = '著作权人：不一致\n开发者「' + dev + '」≠ 官方「' + owners.join('、') + '」';
    else tip = '著作权人：无法核实\n名称过短，无法判等';
    const CC = (KH.Compare && KH.Compare.colorOf) || (KH.Compare && KH.Compare.Core && KH.Compare.Core.colorOf) || null;
    const tone = res.color || (CC ? CC(res.state) : (res.state === 'same' ? '#c6e8cf' : (res.state === 'diff' ? '#f8c9b3' : '#fbf0bd')));
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      row.setAttribute('data-kh-owner-compare', res.state);
      /* 【2026-12-24 · 需求④】底色与悬停说明都只落在子模块里「著作权人」这一行（.kh-auto-v 值行）：
       * - 外层 .kh-auto-kv 容器、证书右侧父内容单元格一律不染色、不挂比对说明；
       * - 值行用内联 !important 着色并写入 title，悬停只能看到这一行的比对结论。 */
      row.style.background = '';
      row.removeAttribute('title');
      if (row.style) row.style.background = '';
      const line = row.querySelector('.kh-auto-line.is-owner') || row.querySelector('.kh-auto-v');
      if (line && line.style) {
        if (!res.state || res.state === 'unknown') {
          line.style.removeProperty('background-color');
          line.style.removeProperty('background');
          line.style.removeProperty('color');
        } else {
          line.style.setProperty('background-color', tone, 'important');
          line.style.setProperty('color', '#1f2c2b', 'important');
        }
        if (line.getAttribute('data-kh-base-title') === null) line.setAttribute('data-kh-base-title', line.getAttribute('title') || '');
        const base = line.getAttribute('data-kh-base-title') || '';
        line.title = tip ? (base && base !== tip ? base + '\n\n' + tip : tip) : base;
      }
      /* 【2026-12-17 需求②】多条官方著作权人收成一条后：默认展示与开发者一致的那个（都不一致就第一个）；
       * 用户手动切换后记住选择，直到卡片重绘。点当前内容展开完整名单（<details>），点某一项即切换并收起。 */
      if (!row.classList || !row.classList.contains('kh-auto-owner')) continue;
      const opts = Array.prototype.slice.call(row.querySelectorAll('.kh-owner-opt'));
      if (opts.length < 2) continue;
      const names = opts.map(function (o) { return String(o.textContent || '').trim(); });
      const num = row.getAttribute('data-kh-owner-num') || '';
      const picked = card._khOwnerPick || (card._khOwnerPick = {});
      let pick = (picked[num] != null) ? Number(picked[num]) : -1;
      if (!(pick >= 0 && pick < names.length)) {
        pick = 0;
        if (res.state === 'same' && res.matched) {
          const mi = names.findIndex(function (n) { return normOwner(n) === normOwner(res.matched); });
          if (mi >= 0) pick = mi;
        }
      }
      const curEl = row.querySelector('.kh-owner-cur');
      const sumEl = row.querySelector('.kh-owner-pick > summary');
      const pickEl = row.querySelector('details.kh-owner-pick');
      /* 用摘要行 click 显式开关，不依赖 <details> 异步派发的 toggle：
       * 真实页面的面板重排/卡片刷新可能抢在 toggle 前，旧实现会留下 open=true 但菜单没挂到浮层的空档。
       * 键盘 Enter/空格同样会触发 summary 的 click，保留原生可访问性。 */
      if (sumEl && pickEl && sumEl.addEventListener && !sumEl.__khOwnerClickBound) {
        sumEl.__khOwnerClickBound = true;
        sumEl.addEventListener('click', function (ev) {
          if (ev) { ev.preventDefault(); ev.stopPropagation(); }
          if (pickEl.open) {
            if (activeOwnerPick === pickEl) closeOwnerFloat();
            else pickEl.open = false;
            return;
          }
          if (activeOwnerPick && activeOwnerPick !== pickEl) {
            const old = activeOwnerPick;
            closeOwnerFloat();
            old.open = false;
          }
          pickEl.open = true;
          onOwnerToggle({ currentTarget: pickEl });
        });
      }
      const choose = function (idx) {
        const name = names[idx] || '';
        if (curEl) curEl.textContent = name;
        /* 摘要行同时承载「当前著作权人全名 + 比对结论」，切换选项时不能把比对说明冲掉。 */
        if (sumEl) sumEl.title = name + (tip ? '\n\n' + tip : '');
        row.setAttribute('data-kh-owner-selected', String(idx));
        for (let k = 0; k < opts.length; k += 1) {
          const on = k === idx;
          if (opts[k].classList) opts[k].classList.toggle('is-on', on);
          opts[k].setAttribute('aria-selected', on ? 'true' : 'false');
        }
      };
      choose(pick);
      for (let k = 0; k < opts.length; k += 1) {
        opts[k].onclick = function (ev) {
          if (ev) { ev.preventDefault(); ev.stopPropagation(); }
          choose(k);
          picked[num] = k;
          const d = row.querySelector('details.kh-owner-pick');
          if (d && activeOwnerPick === d) closeOwnerFloat();
          else if (d) d.open = false;
        };
      }
    }
  }

  /* ---------------- 官方应用名称 vs 同卡主标题（2026-12-28） ----------------
   * 应用名称子项里可能出现全名和简称两行：每一行各自和这张卡表格里的「主标题」比较。
   *   · 包含主标题：只给命中的字符包一层 mark，保留深色字、不改 textContent 的复制值；
   *   · 全名/简称都不包含：整条应用名称行铺浅橘红底 #ffb59e，文字仍用深色；
   *   · 主标题为空、还没核验命中或无官方名称：不猜、不染色，并还原上一次的标记和底色。 */
  function escapeNameRe(s) {
    return String(s == null ? '' : s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* 名称包含的“同形”归一：全半角/大小写归一，并忽略空白、零宽/隐形字符与 Markdown 装饰符。
   * 【2.0.24.16】官方库与抓取源的字体排版不同，同形不同码点的字符（破折号、间隔号、引号、变体选择符）
   * 会让“看起来完全一样”的两段文字比不中：这里映射到同一代表字符再比。
   * 只为比较与命中定位服务；绘制 mark 时仍回到官方原文的字符区间，复制值一个字都不改。 */
  function foldNameText(s) {
    const str = String(s == null ? '' : s);
    const starts = [];
    const ends = [];
    let text = '';
    for (let i = 0; i < str.length;) {
      const cp = str.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      const w = ch.length;
      /* 变体选择符（含补充平面的 VS17–VS256）只影响字形展示，不参与包含判断。 */
      if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) { i += w; continue; }
      let folded = ch;
      try { folded = typeof ch.normalize === 'function' ? ch.normalize('NFKC') : ch; } catch (e) { folded = ch; }
      try { folded = folded.toLowerCase(); } catch (e) { /* 保留原字符 */ }
      folded = folded.replace(/[\s\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0*_~`]+/g, '');
      folded = folded.replace(/[\u2010-\u2015\u2212\u2043\u2e3a\u2e3b\ufe58]/g, '-');
      folded = folded.replace(/[\u00b7\u2022\u2027\u2219\u22c5\u30fb\u318d\uff65]/g, '\u00b7');
      folded = folded.replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'");
      folded = folded.replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"');
      folded = folded.replace(/\u3010/g, '[').replace(/\u3011/g, ']');
      for (let j = 0; j < folded.length; j += 1) {
        text += folded.charAt(j);
        starts.push(i);
        ends.push(i + w);
      }
      i += w;
    }
    return { text: text, starts: starts, ends: ends };
  }

  /* 应用名称只和抓取字段里明确的「主标题」比：卡里可能同时抓到「应用名称 / 标题 / 软件名称」等
   * 别的同义字段，readFields 只取文档顺序里的第一条，可能拿到别的来源的行。
   * 优先级：明确的主标题行（第一条有值的）→「标题」行 → readFields 的别名字段兜底。 */
  function nameTitleOf(card, S) {
    const table = card.querySelector('table.kh-table-fetch');
    if (!table || !S || typeof table.querySelectorAll !== 'function') return '';
    const want = ['主标题', '标题'];
    const found = ['', ''];
    try {
      const trs = table.querySelectorAll('tr');
      for (let i = 0; i < trs.length; i += 1) {
        const tr = trs[i];
        if (String(tr.className || '').indexOf('kh-merge-row') >= 0) continue;
        if (tr.getAttribute && tr.getAttribute('data-kh-ghost')) continue;
        const tds = tr.querySelectorAll('td');
        if (tds.length < 2) continue;
        const labels = typeof S.labelsOf === 'function' ? S.labelsOf(tds[0]) : [];
        if (!labels.length) continue;
        const val = String(typeof S.cellValue === 'function' ? (S.cellValue(tds[1]) || '') : '').trim();
        if (!val) continue;
        for (let w = 0; w < want.length; w += 1) {
          if (found[w]) continue;
          for (let l = 0; l < labels.length; l += 1) {
            if (String(labels[l]).trim() === want[w]) { found[w] = val; break; }
          }
        }
      }
    } catch (e) { /* 解析失败走兜底 */ }
    if (found[0]) return found[0];
    if (found[1]) return found[1];
    try {
      if (typeof S.field === 'function') {
        const got = S.field(table, '主标题');
        if (got && got.found) {
          const v = String(got.value || '').trim();
          if (v) return v;
        }
      }
      if (typeof S.readFields === 'function') return String((S.readFields(table) || {}).title || '').trim();
    } catch (e) { /* 兜底失败视为没有主标题 */ }
    return '';
  }

  function resetNameLine(line) {
    if (!line) return '';
    let text = String(line.textContent || '');
    const marks = line.querySelectorAll ? line.querySelectorAll('mark') : [];
    if (marks.length) {
      while (line.childNodes && line.childNodes.length) line.removeChild(line.childNodes[0]);
      const doc = line.ownerDocument || (typeof document !== 'undefined' ? document : null);
      if (doc && typeof doc.createTextNode === 'function') line.appendChild(doc.createTextNode(text));
      else line.textContent = text;
    }
    if (line.style && line.style.removeProperty) line.style.removeProperty('color');
    return String(line.textContent || '');
  }

  function paintNameLine(line, text, title) {
    const doc = line.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function' || typeof doc.createTextNode !== 'function') return false;
    const needle = foldNameText(title).text;
    if (!needle) return false;
    const hay = foldNameText(text);
    const parts = [];
    let last = 0;
    let hit = false;
    let from = 0;
    while (from <= hay.text.length - needle.length) {
      const idx = hay.text.indexOf(needle, from);
      if (idx < 0) break;
      const s = hay.starts[idx];
      const e = hay.ends[idx + needle.length - 1];
      if (s > last) parts.push({ text: text.slice(last, s) });
      parts.push({ text: text.slice(s, e), hit: true });
      last = e;
      hit = true;
      from = idx + needle.length;
    }
    if (!hit) return false;
    if (last < text.length) parts.push({ text: text.slice(last) });
    while (line.childNodes && line.childNodes.length) line.removeChild(line.childNodes[0]);
    parts.forEach(function (p) {
      if (!p.hit) { line.appendChild(doc.createTextNode(p.text)); return; }
      const mark = doc.createElement('mark');
      mark.className = 'kh-name-hit';
      mark.textContent = p.text;
      line.appendChild(mark);
    });
    return true;
  }

  function setImportantStyle(el, prop, value) {
    if (!el || !el.style) return;
    if (el.style.setProperty) el.style.setProperty(prop, value, 'important');
    else if (prop === 'background-color') el.style.backgroundColor = value;
    else if (prop === 'color') el.style.color = value;
  }

  function clearImportantStyle(el, prop) {
    if (!el || !el.style) return;
    if (el.style.removeProperty) el.style.removeProperty(prop);
    else if (prop === 'background-color') el.style.backgroundColor = '';
    else if (prop === 'color') el.style.color = '';
  }

  function applyNameFocus(card, entry) {
    if (!card || !card.querySelectorAll) return;
    const rows = card.querySelectorAll('.kh-auto-kids .kh-auto-kv[data-kh-kind="name"]');
    if (!rows.length) return;
    /* 先无条件还原上一次画的 mark / 橘红底，避免核验状态改判或重绘后残留。 */
    const rowLines = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const lines = [];
      /* 【2026-12-29 修复】面板的 safeNoteTable 只放行 kh-* 前缀类，is-name 会被白名单剥掉；
       * 全名行必须认 kh-auto-full（is-name 仅兼容未经清洗的旧 DOM / 单测构造）。 */
      const fullLine = row.querySelector('.kh-auto-full, .is-name');
      const shortLine = row.querySelector('.kh-auto-short');
      if (fullLine) lines.push(fullLine);
      if (shortLine) lines.push(shortLine);
      for (let j = 0; j < lines.length; j += 1) resetNameLine(lines[j]);
      clearImportantStyle(row, 'background-color');
      clearImportantStyle(row, 'color');
      row.removeAttribute('data-kh-name-focus');
      rowLines.push({ row: row, lines: lines });
    }
    if (!entry || entry.state !== 'hit') return;
    const full = String(entry.softwareFullName || '').trim();
    const short = String(entry.softwareShortName || '').trim();
    if (!full && !short) return;
    let title = '';
    try {
      const S = (KH.Compare && KH.Compare.Sources) || null;
      if (S) title = nameTitleOf(card, S);
    } catch (e) { title = ''; }
    if (!title) return;
    const needle = foldNameText(title).text;
    if (!needle) return;
    for (let i = 0; i < rowLines.length; i += 1) {
      const row = rowLines[i].row;
      const lines = rowLines[i].lines;
      let any = false;
      for (let j = 0; j < lines.length; j += 1) {
        const line = lines[j];
        const text = String(line.textContent || '');
        if (!text || foldNameText(text).text.indexOf(needle) < 0) continue;
        if (paintNameLine(line, text, title)) any = true;
      }
      if (any) {
        row.setAttribute('data-kh-name-focus', 'hit');
      } else {
        row.setAttribute('data-kh-name-focus', 'miss');
        setImportantStyle(row, 'background-color', '#ffb59e');
        for (let k = 0; k < lines.length; k += 1) setImportantStyle(lines[k], 'color', '#1f2c2b');
      }
    }
  }

  /* ---------------- 与后台通信 ---------------- */
  function ask(num, base) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage({ type: MSG, num: num, base: base }, function (res) {
          if (chrome.runtime.lastError) { resolve({ ok: false, state: 'error' }); return; }
          resolve(res || { ok: false, state: 'error' });
        });
      } catch (e) {
        resolve({ ok: false, state: 'error' });
      }
    });
  }
  /* 查一个编号：命中未过期缓存直接返回；否则问后台（同一编号在飞只发一次）。 */
  function check(num, base, force) {
    const n = normNum(num);
    if (!kindOf(n)) return Promise.resolve({ ok: false, state: 'error', error: 'bad-number' });
    if (!force && isFresh(store[n], Date.now())) return Promise.resolve(store[n]);
    if (inflight[n]) return inflight[n];
    const p = loadCache().then(function () {
      if (!force && isFresh(store[n], Date.now())) return store[n];
      return ask(n, base).then(function (res) {
        const entry = Object.assign({ at: Date.now() }, res && res.data ? res.data : res);
        if (!entry.state) entry.state = 'error';
        /* at 用「结果回来」的时间；结果本身不许带 at（后台不写时间，缓存时间只由这里定）。 */
        entry.at = Date.now();
        if (cacheable(entry.state)) { store[n] = entry; saveCache(); notify(); }
        return entry;
      });
    }).then(function (entry) {
      delete inflight[n];
      return entry;
    }, function () {
      delete inflight[n];
      return { ok: false, state: 'error', at: Date.now() };
    });
    inflight[n] = p;
    return p;
  }

  /* ---------------- 徽标 ---------------- */
  const CLS = {
    idle: '', wait: 'is-wait', ok: 'is-ok', miss: 'is-bad',
    nologin: 'is-unknown', unknown: 'is-unknown'
  };
  function badgeText(st) {
    if (st === 'wait') return V.regVerifyWait || '核验中…';
    if (st === 'ok') return V.regVerifyOk || '✓ 已核验';
    if (st === 'miss') return V.regVerifyMiss || '✗ 查不到';
    if (st === 'nologin') return V.regVerifyUnknown || '? 未查明';
    if (st === 'unknown') return V.regVerifyUnknown || '? 未查明';
    return V.regVerify || '核验';
  }
  /* 收起态摘要与卡片题头胶囊只报三态：核验 / 核验中 / 核验完成；失败或未查明回到「核验」以便重试。 */
  function summaryText(st) {
    if (st === 'wait') return '核验中';
    if (st === 'ok') return '核验完成';
    return '核验';
  }
  function cleanLabel(s) {
    return String(s == null ? '' : s).replace(/\u0001/g, '/').replace(/\s+/g, '');
  }
  function isOwnerLabel(label) {
    const s = cleanLabel(label);
    return /著作权人|版权所有人|版权人|权利人/.test(s) && !/登记号|认证号|证书号/.test(s);
  }
  function isRegLabel(label) {
    const s = cleanLabel(label);
    return /登记号|认证号/.test(s) && !/证书号/.test(s);
  }
  function itemText(it) {
    return ((it && it.rows) || []).map(function (line) {
      return (line || []).map(function (cell) { return String((cell && cell.t) || ''); }).join('\n');
    }).join('\n');
  }
  function normSource(s) {
    let raw = String(s == null ? '' : s).trim();
    if (!raw) return '';
    try { raw = decodeURIComponent(raw); } catch (e) { /* 保留原串 */ }
    try {
      const base = (typeof location !== 'undefined' && location && location.href) || 'https://kh.invalid/';
      raw = new URL(raw, base).href;
    } catch (e) { /* 保留原串 */ }
    return raw.split('#')[0];
  }

  /* 核验命中后，官方主体是规范化的渲染输入：这里只复制/拆分 item，不改 OCR 原值、不碰 DOM。
   * rowsToTableHtml 在合并/渲染前调用；重开面板、重绘、复制、导出与下游比对读取到的都是这一份结果。 */
  function officialRows(items, now, storeOverride) {
    const list = Array.isArray(items) ? items : [];
    const hits = officialMap(now, storeOverride);
    if (!Object.keys(hits).length) return list.slice();
    const regs = [];
    list.forEach(function (it) {
      if (!it || (it.official && it.official.role) || !isRegLabel(it.label)) return;
      findNums(itemText(it)).forEach(function (num) {
        if (hits[num]) regs.push({ num: num, auto: !!it.auto, src: normSource(it.sourceSrc), rawSrc: it.sourceSrc });
      });
    });
    if (!regs.length) return list.slice();
    const autoBySrc = {};
    regs.forEach(function (r) {
      if (!r.auto || !r.src) return;
      if (!autoBySrc[r.src]) autoBySrc[r.src] = r;
    });
    const topReg = regs.filter(function (r) { return !r.auto; })[0] || null;
    const topHit = topReg ? hits[topReg.num] : null;
    const officialOf = function (ov, role) {
      return {
        role: role || '', num: ov.num, at: ov.at, owners: ov.owners.slice(),
        softwareFullName: String((ov.entry && ov.entry.softwareFullName) || ''),
        softwareShortName: String((ov.entry && ov.entry.softwareShortName) || ''),
        source: '版权监测站点综合查询'
      };
    };
    const officialOwnerRow = function (label, owner, ov, extra) {
      const row = Object.assign({}, extra || {});
      row.label = label;
      row.rows = [[{ t: owner }]];
      row.suspect = false;
      row.suspectTip = '';
      row.official = officialOf(ov, 'owner');
      return row;
    };
    const officialNameOf = function (ov) {
      const e = (ov && ov.entry) || {};
      const full = String(e.softwareFullName || '').trim();
      const short = String(e.softwareShortName || '').trim();
      /* 后端在缺全名时会用简称回填 softwareFullName；若两者相同，只展示一次。 */
      return { full: full || short, short: full && short && short !== full ? short : '' };
    };
    const out = [];
    const autoDone = {};
    let topOwnerWritten = false;
    list.forEach(function (it) {
      if (!it) { out.push(it); return; }
      /* 由这里生成的官方名称/著作权人行统一重建；已回写过的登记号行带 official.role='reg' 原样保留。 */
      if (it.official && it.official.role && it.official.role !== 'reg') return;
      if (it.official && it.official.role === 'reg') { out.push(it); return; }
      if (it.official && isOwnerLabel(it.label)) return;
      const src = normSource(it.sourceSrc);
      if (it.auto && isOwnerLabel(it.label) && autoBySrc[src]) return;
      /* 顶层旧行为：表里本来就有非自动的著作权人行时，用官方主体替换它（一主体一行）。 */
      if (!it.auto && isOwnerLabel(it.label) && topHit) {
        if (!topHit.owners.length) { out.push(it); return; }
        topOwnerWritten = true;
        topHit.owners.forEach(function (owner) {
          out.push(officialOwnerRow(it.label, owner, topHit));
        });
        return;
      }
      if (it.auto && isRegLabel(it.label)) {
        const ov = src && autoBySrc[src] && hits[autoBySrc[src].num];
        if (ov) {
          if (!autoDone[src]) {
            autoDone[src] = true;
            /* 自动子项固定顺序：应用名称（全名 + 简称同一条）→ 官方著作权人（一主体一行）→ 登记号/认证号。
             * 都挂在同一来源图片/PDF 下，保留 auto/sourceSrc，不进入顶层字段区。 */
            const nm = officialNameOf(ov);
            if (nm.full || nm.short) {
              out.push({
                label: '应用名称',
                rows: [[{ t: nm.full || nm.short }]],
                suspect: false,
                suspectTip: '',
                auto: true,
                sourceSrc: it.sourceSrc,
                official: officialOf(ov, 'name'),
                officialName: nm
              });
            }
            ov.owners.forEach(function (owner) {
              out.push(officialOwnerRow('著作权人', owner, ov, { auto: true, sourceSrc: it.sourceSrc }));
            });
          }
          out.push(Object.assign({}, it, { official: officialOf(ov, 'reg') }));
          return;
        }
      }
      if (!it.auto && isRegLabel(it.label)) {
        const nums = findNums(itemText(it));
        for (let k = 0; k < nums.length; k++) {
          if (hits[nums[k]]) {
            out.push(Object.assign({}, it, { official: officialOf(hits[nums[k]], 'reg') }));
            return;
          }
        }
      }
      out.push(it);
    });
    /* 只有非自动的顶层登记号才在这里补顶层著作权人行；自动子项已在上面的来源分组内生成。 */
    if (topHit && !topOwnerWritten && topHit.owners.length) {
      const seenReg = {};
      regs.forEach(function (r) {
        if (r.auto) return;
        if (seenReg[r.num]) return;
        seenReg[r.num] = true;
        const ov = hits[r.num];
        ov.owners.forEach(function (owner) {
          out.push(officialOwnerRow('著作权人', owner, ov));
        });
      });
    }
    return out;
  }

  function officialMap(now, storeOverride) {
    const t = (now == null) ? Date.now() : now;
    const src = (storeOverride && typeof storeOverride === 'object') ? storeOverride : store;
    const out = {};
    Object.keys(src || {}).forEach(function (key) {
      const e = src[key];
      if (!e || e.state !== 'hit' || !isFresh(e, t)) return;
      const owners = uniqueOwners(e.owners);
      const num = normNum(key);
      out[num] = { num: num, at: e.at, owners: owners, entry: e };
    });
    return out;
  }

  /* 徽标悬停里的覆盖事实：读取的是已经渲染出来的规范结果，仅用于如实告知，绝不再下「一致」判断。 */
  function ownerApplyState(card, entry) {
    const owners = uniqueOwners(entry && entry.owners);
    if (!owners.length) return 'none';
    const table = card && card.querySelector ? card.querySelector('table.kh-table-fetch') : null;
    if (!table) return 'missing';
    const got = [];
    const rows = table.querySelectorAll('tr');
    for (let i = 0; i < rows.length; i++) {
      const tds = rows[i].querySelectorAll('td');
      if (tds.length < 2 || !isOwnerLabel(tds[0].textContent)) continue;
      ownerList(cellText(tds[1])).forEach(function (x) { got.push(x); });
    }
    const autoKvs = table.querySelectorAll('.kh-auto-kids .kh-auto-kv');
    for (let i = 0; i < autoKvs.length; i++) {
      const v = autoKvs[i].querySelector('.kh-auto-v');
      const label = autoKvs[i].getAttribute('data-kh-label')
        || (autoKvs[i].querySelector('.kh-auto-k') || {}).textContent || '';
      if (!v || !isOwnerLabel(label)) continue;
      /* 多著作权人收成一条下拉后，完整名单在选项里（当前只显示一个）；覆盖核对要认全部选项。 */
      const opts = autoKvs[i].querySelectorAll ? autoKvs[i].querySelectorAll('.kh-owner-opt') : [];
      if (opts.length) {
        for (let k = 0; k < opts.length; k++) ownerList(opts[k].textContent).forEach(function (x) { got.push(x); });
        continue;
      }
      ownerList(cellText(v)).forEach(function (x) { got.push(x); });
    }
    if (!got.length) return 'missing';
    const uniq = got.filter(function (x, i) { return got.indexOf(x) === i; });
    const want = owners.map(normOwner);
    const applied = uniq.length === want.length && want.every(function (x) { return uniq.indexOf(x) >= 0; });
    return applied ? 'applied' : 'stale';
  }

  function tipFor(num, entry, st, applyState) {
    const L = [];
    L.push('编号：' + num);
    if (st === 'ok') L.push(V.regVerifySearched || '登记号核验：已查到公开登记信息');
    if (st === 'wait') L.push(V.regVerifyWait || '核验中…');
    else if (st === 'idle') L.push(V.regVerifyTip || '去版权监测站点查公开登记信息');
    else if (st === 'miss') L.push(V.regVerifyMiss || '✗ 查不到');
    else if (st === 'nologin') L.push(V.regVerifyNoLogin || '请先登录核验站点');
    else if (st === 'unknown') {
      L.push((entry && entry.error === 'quota') ? (V.regVerifyQuota || '综合查询次数已用完') : (V.regVerifyDown || '核验服务暂时不可用'));
    }
    if (entry && entry.state === 'hit') {
      if (entry.softwareFullName) L.push('软件全名：' + entry.softwareFullName);
      if (entry.owners) L.push((V.regVerifyOwners || '官方著作权人') + '：' + entry.owners);
      if (entry.registerDate) L.push('登记日期：' + entry.registerDate);
      if (entry.rightScope) L.push('权利范围：' + entry.rightScope);
      if (entry.version) L.push('版本：' + entry.version);
      if (applyState === 'applied') L.push(V.regVerifyReplaced || '著作权人：已采用官方登记信息');
      else if (applyState === 'stale') L.push(V.regVerifyOwnerStale || '著作权人：卡片中仍有未更新的值，请刷新或点核验重试');
      else if (applyState === 'missing') L.push(V.regVerifyNoOwner || '官方登记信息未返回著作权人，卡片值保持不变');
    }
    if (entry && entry.at) L.push('核验于 ' + new Date(entry.at).toLocaleString());
    return L.join('\n');
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function vcRootOf(card) {
    try { return card.getRootNode ? card.getRootNode() : document; } catch (e) { return document; }
  }
  function activeDetail(root) {
    return (root && root.querySelector) ? root.querySelector('.kh-verify-card') : null;
  }
  function closeDetail(root, badge) {
    const el = activeDetail(root);
    if (!el) return;
    if (badge && el._khBadge && el._khBadge !== badge) return;
    el._khBadge = null;
    if (el.parentNode) el.parentNode.removeChild(el);
  }
  function fmtTime(t) {
    try {
      const d = new Date(t);
      const p = function (n) { return ('0' + n).slice(-2); };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }
  function detailStateText(st) {
    if (st === 'ok') return '核验完成';
    return badgeText(st);
  }
  function renderDetail(el, badge) {
    const st = badge.getAttribute('data-kh-reg-state') || 'idle';
    const entry = badge._khEntry || null;
    const num = badge.getAttribute('data-kh-reg-num') || '';
    const owners = entry && entry.owners ? uniqueOwners(entry.owners) : [];
    let body = '';
    if (st === 'ok' && entry) {
      const full = String(entry.softwareFullName || '').trim();
      const short0 = String(entry.softwareShortName || '').trim();
      const short = (full && short0 && short0 !== full) ? short0 : '';
      const fullShow = full || short0;
      if (fullShow || short) {
        body += '<div class="kh-vc-app">'
          + '<div class="kh-vc-k">应用名称</div>'
          + (fullShow ? '<div class="kh-vc-full" title="' + esc(fullShow) + '">' + esc(fullShow) + '</div>' : '')
          + (short ? '<div class="kh-vc-short"><span class="kh-vc-short-tag">简称</span>' + esc(short) + '</div>' : '')
          + '</div>';
      }
      const rows = [];
      if (owners.length) rows.push('<dt>著作权人</dt><dd>' + owners.map(esc).join('<br>') + '</dd>');
      rows.push('<dt>登记号</dt><dd class="kh-vc-num">' + esc(String(entry.registerNumber || num)) + '</dd>');
      if (entry.registerDate) rows.push('<dt>登记日期</dt><dd>' + esc(entry.registerDate) + '</dd>');
      if (entry.rightScope) rows.push('<dt>权利范围</dt><dd>' + esc(entry.rightScope) + '</dd>');
      if (entry.version) rows.push('<dt>版本号</dt><dd>' + esc(entry.version) + '</dd>');
      if (entry.rightObtainMode) rows.push('<dt>取得方式</dt><dd>' + esc(entry.rightObtainMode) + '</dd>');
      body += '<dl class="kh-vc-grid">' + rows.join('') + '</dl>';
    } else if (st === 'wait') {
      body += '<div class="kh-vc-note">正在核验公开登记信息…</div>';
    } else {
      let note = '';
      if (st === 'miss') note = V.regVerifyMiss || '✗ 查不到';
      else if (st === 'nologin') note = V.regVerifyNoLogin || '请先在浏览器登录一次核验站点';
      else if (st === 'unknown') {
        note = entry && entry.error === 'quota'
          ? (V.regVerifyQuota || '综合查询次数已用完')
          : (V.regVerifyDown || '核验服务暂时不可用');
      } else if (st === 'idle') note = '尚未核验';
      else note = badgeText(st);
      body += '<div class="kh-vc-note">' + esc(note) + '</div>';
      if (num) body += '<dl class="kh-vc-grid"><dt>登记号</dt><dd class="kh-vc-num">' + esc(num) + '</dd></dl>';
    }
    const at = entry && entry.at ? '官方核验 · ' + fmtTime(entry.at) : '公开登记信息核验';
    el.innerHTML = '<div class="kh-vc-head">'
      + '<span class="kh-vc-grip" aria-hidden="true">⠿</span>'
      + '<span class="kh-vc-title">核验结果</span>'
      + '<span class="kh-vc-sub">· 中国版权保护中心</span>'
      + '<span class="kh-vc-state ' + esc(CLS[st] || '') + '">' + esc(detailStateText(st)) + '</span>'
      + '<button type="button" class="kh-vc-close" aria-label="关闭核验结果">✕</button>'
      + '</div>'
      + '<div class="kh-vc-body">' + body + '</div>'
      + '<div class="kh-vc-foot"><span class="kh-vc-when">' + esc(at) + '</span>'
      + '<button type="button" class="kh-vc-recheck"' + (st === 'wait' ? ' disabled' : '') + '>重新核验</button></div>';
    const close = el.querySelector('.kh-vc-close');
    if (close) close.onclick = function (ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      closeDetail(vcRootOf(badge._khCard || cardOfBadge(badge)), badge);
    };
    const re = el.querySelector('.kh-vc-recheck');
    if (re) re.onclick = function (ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      if (badge._khRecheck) badge._khRecheck();
    };
    bindDetailDrag(el);
    return el;
  }
  function cardOfBadge(badge) {
    let p = badge && badge.parentNode;
    while (p && p.classList && !p.classList.contains('khin-item')) p = p.parentNode;
    return p;
  }
  /* 计算核验卡片定位锚点：优先用当前子模块里可见的核验状态胶囊（徽标本体已隐藏，
   * 拿它的 zero-rect 会把卡片定位到屏幕左上角/面板背后）；徽标仅作兜底。 */
  function anchorOfBadge(badge) {
    if (!badge) return null;
    let g = badge.parentNode;
    while (g && g.classList && !g.classList.contains('kh-auto-kids')) g = g.parentNode;
    const st = g && g.querySelector ? g.querySelector('.kh-auto-status') : null;
    if (st) return st;
    return null;
  }
  function placeDetail(el, badge, anchor) {
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    const vw = win.innerWidth || 1024, vh = win.innerHeight || 768;
    const w = el.offsetWidth || 322, h = el.offsetHeight || 300;
    let rect = { left: 12, bottom: 40 };
    try {
      const target = anchor || anchorOfBadge(badge) || badge;
      const r = target && target.getBoundingClientRect ? target.getBoundingClientRect() : null;
      if (r && (r.width || r.height)) rect = r;
    } catch (e) { /* 用兜底坐标 */ }
    let left = (rect.left || 12);
    if (left + w > vw - 8) left = vw - w - 8;
    left = Math.max(8, left);
    let top = (rect.bottom || 40) + 8;
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }
  function bindDetailDrag(el) {
    const head = el.querySelector('.kh-vc-head');
    if (!head) return;
    let drag = null;
    head.addEventListener('pointerdown', function (ev) {
      if (!ev || (ev.button != null && ev.button !== 0)) return;
      const t = ev.target;
      if (t && t.closest && t.closest('button')) return;
      const rect = el.getBoundingClientRect();
      const left = el.style.left ? parseFloat(el.style.left) : rect.left;
      const top = el.style.top ? parseFloat(el.style.top) : rect.top;
      drag = { dx: (ev.clientX || 0) - left, dy: (ev.clientY || 0) - top };
      try { if (head.setPointerCapture) head.setPointerCapture(ev.pointerId); } catch (e) { /* 测试环境无指针捕获 */ }
      el.classList.add('is-dragging');
      if (ev.preventDefault) ev.preventDefault();
    });
    head.addEventListener('pointermove', function (ev) {
      if (!drag) return;
      const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      const vw = win.innerWidth || 1024, vh = win.innerHeight || 768;
      const w = el.offsetWidth || 322;
      let left = (ev.clientX || 0) - drag.dx;
      let top = (ev.clientY || 0) - drag.dy;
      left = Math.max(8, Math.min(left, vw - w - 8));
      top = Math.max(8, Math.min(top, vh - 40));
      el.style.left = left + 'px';
      el.style.top = top + 'px';
    });
    const end = function (ev) {
      if (!drag) return;
      drag = null;
      el.classList.remove('is-dragging');
      try { if (head.releasePointerCapture && ev && ev.pointerId != null) head.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  }
  function openDetail(card, badge) {
    const root = vcRootOf(card);
    const cur = activeDetail(root);
    if (cur && cur._khBadge === badge) { closeDetail(root, badge); return false; }
    if (cur) closeDetail(root, null);
    const el = (badge.ownerDocument || document).createElement('div');
    el.className = 'kh-verify-card';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '核验结果');
    el._khBadge = badge;
    el._khCard = card;
    /* 【2026-12-22】必须挂进 .khin-wrap：书衣/夜灯皮肤变量定义在它上面，旧位置直接挂 shadow root
     * 会令卡片的背景、边框与文字颜色变量全部失效（透明叠字）。浮卡仍由 activeDetail(root) 查找。 */
    const mount = root.querySelector ? root.querySelector('.khin-wrap') : null;
    (mount || root).appendChild(el);
    renderDetail(el, badge);
    placeDetail(el, badge, badge._khAnchor);
    return true;
  }
  function refreshDetail(card, badge) {
    const el = activeDetail(vcRootOf(card));
    if (el && el._khBadge === badge) renderDetail(el, badge);
  }

  /* 自动识别摘要只显示状态（核验 / 核验中 / 核验完成），卡片标题不再挂状态胶囊。
   * 点这个状态：未核验→开始核验；核验中→不打扰；其余→开关可拖动核验结果卡片。 */
  function syncSummary(card, badge, isPrimary) {
    if (!card || !badge) return;
    try {
      const olds = card.querySelectorAll('.khin-reg-summary');
      for (let i = 0; i < olds.length; i++) if (olds[i].parentNode) olds[i].parentNode.removeChild(olds[i]);
    } catch (e) { /* 兼容旧节点 */ }
    const st = badge.getAttribute('data-kh-reg-state') || 'idle';
    const text = summaryText(st);
    const tip = badge.title || tipFor(badge.getAttribute('data-kh-reg-num') || '', null, st, null);
    /* 自动识别摘要只更新徽标所属的那一组；同卡另一张证书不强挂这一枚状态。 */
    let group = badge.parentNode;
    while (group && !(group.classList && group.classList.contains('kh-auto-kids'))) group = group.parentNode;
    const el = group && group.querySelector ? group.querySelector('.kh-auto-status') : null;
    if (!el) return;
    el.hidden = false;
    el.className = 'kh-auto-status' + (CLS[st] ? ' ' + CLS[st] : '');
    el.textContent = text;
    el.title = tip;
    el.setAttribute('data-kh-reg-state', st);
    el.setAttribute('data-kh-reg-num', badge.getAttribute('data-kh-reg-num') || '');
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-haspopup', 'dialog');
    badge._khAnchor = el;
    el.onclick = function (ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      const cur = badge.getAttribute('data-kh-reg-state') || 'idle';
      if (cur === 'wait') return;
      if (cur === 'idle') {
        if (badge._khRecheck) badge._khRecheck();
        else if (badge.onclick) badge.onclick(ev);
        return;
      }
      openDetail(card, badge);
    };
    el.onkeydown = function (ev) {
      if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
        if (ev.preventDefault) ev.preventDefault();
        el.onclick(ev);
      }
    };
  }

  function paint(badge, num, entry, card, isPrimary) {
    const vd = verdictOf(entry);
    const st = vd.state;
    const prevSt = badge.getAttribute('data-kh-reg-state') || '';
    badge.textContent = badgeText(st);
    badge.className = 'khin-reg-flag ' + (CLS[st] || '');
    badge.setAttribute('data-kh-reg-state', st);
    badge.setAttribute('data-kh-reg-num', num);
    let applyState = 'none';
    if (st === 'ok') {
      try { applyState = ownerApplyState(card, entry); } catch (e) { applyState = 'missing'; }
      badge.setAttribute('data-kh-owner-status', applyState);
    } else {
      badge.removeAttribute('data-kh-owner-status');
    }
    badge._khEntry = entry || null;
    badge._khCard = card;
    badge.title = tipFor(num, entry, st, applyState);
    /* 【2026-12-17 用户要求】软著 / 电子版权证书核验成功：把这个核验对应的自动子项默认展开，
     * 让官方应用名称、著作权人、登记号一眼可见。只在状态进入 ok 时展开，不把用户之后手动收起
     * 的状态钉死。 */
    if (st === 'ok' && prevSt !== 'ok') {
      try {
        let g = badge.parentNode;
        while (g && !(g.classList && g.classList.contains('kh-auto-kids'))) g = g.parentNode;
        if (g) g.open = true;
      } catch (e) { /* 展开失败不影响核验状态 */ }
    }
    syncSummary(card, badge, isPrimary);
    try { applyOwnerCompare(card, st === 'ok' ? entry : null); } catch (e) { /* 着色失败不影响核验徽标 */ }
    try { applyNameFocus(card, st === 'ok' ? entry : null); } catch (e) { /* 名称着色失败不影响核验徽标 */ }
    try { refreshDetail(card, badge); } catch (e) { /* 详情刷新失败不影响徽标 */ }
    return st;
  }

  function ensureBadge(td, num) {
    let b = td.querySelector('.khin-reg-flag');
    if (b && b.getAttribute('data-kh-reg-num') === num) return b;
    b = document.createElement('button');
    b.type = 'button';
    b.className = 'khin-reg-flag';
    b.setAttribute('data-kh-reg-num', num);
    b.textContent = V.regVerify || '核验';
    td.appendChild(b);
    return b;
  }

  /* 取一格的值：与登记号行同一套「剥掉判定小标/复制按钮」的做法，避免把按钮文字拼进编号。 */
  function cellText(td) {
    if (!td) return '';
    /* 优先取原始完整值（data-khfull 在值格或内层 .kh-val-box 上），它不含后来追加的徽标/按钮。 */
    let full = td.getAttribute && td.getAttribute('data-khfull');
    if (full == null && td.querySelector) {
      const box = td.querySelector('.kh-val-box');
      if (box) full = box.getAttribute('data-khfull');
    }
    if (full == null) {
      const clone = td.cloneNode ? td.cloneNode(true) : null;
      if (clone && clone.querySelectorAll) {
        const ui = clone.querySelectorAll('.khin-reg-flag, .kh-verdict, .kh-policy-flag, .kh-evidence, .kh-val-copy, .kh-table-more, .kh-val-suspect, .kh-auto-kids');
        for (let i = 0; i < ui.length; i++) if (ui[i].parentNode) ui[i].parentNode.removeChild(ui[i]);
      }
      full = (clone || td).textContent || '';
    }
    return String(full).replace(/代复制|已复制|复制/g, ' ').trim();
  }

  function decorateCard(card, auto, base) {
    const table = card.querySelector('table.kh-table-fetch');
    if (!table) return 0;
    const rows = table.querySelectorAll('tr');
    const regRows = [];
    let ownerText = '';
    for (let i = 0; i < rows.length; i++) {
      const tds = rows[i].querySelectorAll('td');
      if (tds.length < 2) continue;
      const label = String(tds[0].textContent || '').replace(/\s+/g, '');
      if (!ownerText && /著作权人|版权人|权利人/.test(label)) ownerText = cellText(tds[1]);
      if (!/登记号|认证号/.test(label)) continue;
      if (/证书号/.test(label)) continue;         // 「证书号」不是登记号（2026-11-13 用户口径）
      const nums = findNums(cellText(tds[1]));
      if (!nums.length) continue;
      regRows.push({ td: tds[1], num: nums[0] });
    }
    /* 2.0.22.11 修复：登记号/认证号作为自动抓取子项时，继续绑同一套核验徽标。
     * 它们不是独立 tr，之前只扫 tr 会漏掉，表现为登记号只剩纯文字、点不了核验。 */
    const autoKvs = table.querySelectorAll('.kh-auto-kids .kh-auto-kv');
    for (let i = 0; i < autoKvs.length; i++) {
      const kv = autoKvs[i];
      const v = kv.querySelector('.kh-auto-v');
      if (!v) continue;
      const label = String(kv.getAttribute('data-kh-label')
        || (kv.querySelector('.kh-auto-k') || {}).textContent || '').replace(/\s+/g, '');
      if (!/登记号|认证号/.test(label) || /证书号/.test(label)) continue;
      const nums = findNums(cellText(v));
      if (!nums.length) continue;
      regRows.push({ td: v, num: nums[0] });
    }
    if (!regRows.length) return 0;
    for (let k = 0; k < regRows.length; k++) {
      const item = regRows[k];
      const badge = ensureBadge(item.td, item.num);
      const isFirst = (k === 0);
      /* 已经画过且不是「没在查」的就别重画（卡片复用会反复进这里）。 */
      const cur = badge.getAttribute('data-kh-reg-state');
      if (cur && cur !== 'idle') { if (cur === 'wait') continue; }
      if (!cur) {
        badge.textContent = badgeText('idle');
        badge.className = 'khin-reg-flag';
        badge.setAttribute('data-kh-reg-state', 'idle');
        badge.title = tipFor(item.num, null, 'idle', null);
      }
      const run = function (force) {
        badge.textContent = badgeText('wait');
        badge.className = 'khin-reg-flag is-wait';
        badge.setAttribute('data-kh-reg-state', 'wait');
        badge._khEntry = null;
        badge._khCard = card;
        badge.title = tipFor(item.num, null, 'wait', null);
        syncSummary(card, badge, isFirst);
        try { refreshDetail(card, badge); } catch (e) { /* 忽略 */ }
        check(item.num, base, !!force).then(function (entry) {
            paint(badge, item.num, entry, card, isFirst);
        });
      };
      badge._khRecheck = run;
      badge.onclick = function (ev) {
        if (ev) { ev.preventDefault(); ev.stopPropagation(); }
        run(true);                                  // 手动点 = 强制重查（跳过缓存）
      };
      if (badge.getAttribute('data-kh-reg-state') === 'wait') continue;
      /* 只自动查第一条；其余显示「核验」等用户点（点一下扣一次配额）。 */
      if (isFirst && auto) {
        const known = store[item.num];
        if (isFresh(known, Date.now())) paint(badge, item.num, known, card, isFirst);
        else run(false);
      } else if (isFresh(store[item.num], Date.now())) {
        paint(badge, item.num, store[item.num], card, isFirst);
      }
      loadCache().then(function () {
        /* 缓存读完再补画一次（与深查 2.0.22.4 同一课：读完前不判定「没查过」）。 */
        if (badge.getAttribute('data-kh-reg-state') === 'wait') return;
        const e = store[item.num];
        if (isFresh(e, Date.now())) paint(badge, item.num, e, card, isFirst);
      });
      if (isFirst) syncSummary(card, badge, true);
    }
    return regRows.length;
  }

  function decorate(root, opts) {
    opts = opts || {};
    if (!root) return 0;
    /* 页面切换/案例重绘可能把仍展开的浮层所属卡片摘走；在挂新卡前摘掉它登记的 document 监听。 */
    if (activeOwnerPick && !activeOwnerPick.isConnected) closeOwnerFloat();
    /* 只收「重要笔记」那一小块设置（面板侧从整份配置里取出子对象传进来）——
     * 本文件不碰整份配置对象：那种读点只能在「归一 / 消费 / 设置页」三处（config-noop 门禁）。 */
    const auto = opts.regVerifyAuto !== false;    // 默认开
    const base = String(opts.regVerifyBase || '').trim();
    let cards = [];
    try { cards = root.querySelectorAll('.khin-item'); } catch (e) { cards = []; }
    if (!cards.length && root.classList && root.classList.contains('khin-item')) cards = [root];
    let n = 0;
    for (let i = 0; i < cards.length; i++) {
      try { if (decorateCard(cards[i], auto, base)) n++; } catch (e) { /* 一张卡坏了不连坐 */ }
    }
    return n;
  }

  KH.RegVerify = {
    CACHE_KEY: CACHE_KEY,
    TTL_HIT_MS: TTL_HIT_MS,
    TTL_MISS_MS: TTL_MISS_MS,
    normNum: normNum,
    kindOf: kindOf,
    findNums: findNums,
    mergeStore: mergeStore,
    isFresh: isFresh,
    cacheable: cacheable,
    normOwner: normOwner,
    ownerList: ownerList,
    uniqueOwners: uniqueOwners,
    verdictOf: verdictOf,
    splitOwners: splitOwners,
    officialMap: officialMap,
    officialRows: officialRows,
    ownerApplyState: ownerApplyState,
    applyOwnerCompare: applyOwnerCompare,
    applyNameFocus: applyNameFocus,
    ownerCompareState: ownerCompareState,
    tipFor: tipFor,
    badgeText: badgeText,
    summaryText: summaryText,
    subscribe: subscribe,
    cellText: cellText,
    check: check,
    decorate: decorate
  };
})();
