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
 *   命中缓存 30 天、查不到 7 天；nologin / error 一律不写（否则一次掉线会把「查不到」钉住 7 天）。
 * ========================================================================= */
(function () {
  'use strict';
  const KH = window.KH = window.KH || {};
  const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
  /* 协议里取（缺键会 throw，正是要它炸：别用 `|| 'kh:…'` 兜底把自己写成第二份真源）。 */
  const MSG = KH.needMsg ? KH.needMsg('REG_VERIFY') : 'kh:reg:verify';

  const CACHE_KEY = 'khRegVerifyV1';
  const TTL_HIT_MS = 30 * 864e5;   // 查到公开信息：30 天
  const TTL_MISS_MS = 7 * 864e5;   // 站点明确说查不到：7 天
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

  function loadCache() {
    if (loaded) return Promise.resolve(store);
    if (loadP) return loadP;
    loadP = new Promise(function (resolve) {
      try {
        chrome.storage.local.get(CACHE_KEY, function (obj) {
          store = mergeStore(store, (obj && obj[CACHE_KEY]) || {});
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
      const o = {};
      o[CACHE_KEY] = store;
      chrome.storage.local.set(o);
    } catch (e) { /* 存不下就只留内存：下次重查，不影响正确性 */ }
  }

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
      if (!it || !isRegLabel(it.label)) return;
      findNums(itemText(it)).forEach(function (num) {
        if (hits[num]) regs.push({ num: num, auto: !!it.auto, src: normSource(it.sourceSrc) });
      });
    });
    if (!regs.length) return list.slice();
    const picked = {};
    const autoBySrc = {};
    regs.forEach(function (r) {
      if (!r.auto || !r.src) return;
      if (!autoBySrc[r.src]) autoBySrc[r.src] = r;
    });
    list.forEach(function (it, idx) {
      if (!it || it.official || !isOwnerLabel(it.label)) return;
      /* 自动子项按来源图片/PDF 配对；没有来源的顶层字段按卡片内第一个已核验编号取官方记录。 */
      const hit = it.auto ? autoBySrc[normSource(it.sourceSrc)] : regs[0];
      if (hit) picked[idx] = hits[hit.num];
    });
    if (!Object.keys(picked).length) return list.slice();
    const out = [];
    list.forEach(function (it, idx) {
      const ov = picked[idx];
      if (!ov) { out.push(it); return; }
      /* 一个软件多个著作权人：标题沿用原字段名，每个官方主体各占一行内容，绝不拼成一个单元格。 */
      ov.owners.forEach(function (owner) {
        const row = Object.assign({}, it);
        row.rows = [[{ t: owner }]];
        row.suspect = false;
        row.suspectTip = '';
        row.official = {
          num: ov.num, at: ov.at, owners: ov.owners.slice(), source: '版权监测站点综合查询'
        };
        out.push(row);
      });
    });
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
      if (!owners.length) return;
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
      const k = autoKvs[i].querySelector('.kh-auto-k');
      const v = autoKvs[i].querySelector('.kh-auto-v');
      if (!k || !v || !isOwnerLabel(k.textContent)) continue;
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

  /* 状态不只住在登记号后面：标题行常驻一枚胶囊，自动识别区的单行摘要也带同一枚。
   * 两处都只读 badge 已算好的状态/文案/详情，不另做一套判定；详情全文走 title 悬停。 */
  function syncSummary(card, badge, isPrimary) {
    if (!card || !badge) return;
    const st = badge.getAttribute('data-kh-reg-state') || 'idle';
    /* 待核验在摘要里说清楚状态；其余直接复用徽标的同一份文案，绝不二次判定。 */
    const text = st === 'idle' ? '待核验' : (String(badge.textContent || '').trim() || badgeText(st));
    const cls = 'khin-reg-summary' + (CLS[st] ? ' ' + CLS[st] : '');
    const tip = badge.title || tipFor(badge.getAttribute('data-kh-reg-num') || '', null, st, null);
    if (isPrimary) {
      let sum = card.querySelector('.khin-reg-summary');
      if (!sum) {
        const tags = card.querySelector('.khin-item-tags');
        if (tags) {
          /* 面板住在 Shadow DOM，节点由卡片所属文档创建；不触碰宿主页面的高亮 DOM。 */
          sum = (badge.ownerDocument || document).createElement('span');
          sum.className = 'khin-reg-summary';
          sum.setAttribute('role', 'status');
          sum.setAttribute('tabindex', '0');
          tags.appendChild(sum);
        }
      }
      if (sum) {
        sum.className = cls;
        sum.textContent = text;
        sum.title = tip;
        sum.setAttribute('aria-label', text + '。' + tip);
        sum.setAttribute('data-kh-reg-state', st);
        sum.setAttribute('data-kh-reg-num', badge.getAttribute('data-kh-reg-num') || '');
      }
    }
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
  }

  function paint(badge, num, entry, card, isPrimary) {
    const vd = verdictOf(entry);
    const st = vd.state;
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
    badge.title = tipFor(num, entry, st, applyState);
    syncSummary(card, badge, isPrimary);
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
      const k = kv.querySelector('.kh-auto-k');
      const v = kv.querySelector('.kh-auto-v');
      if (!k || !v) continue;
      const label = String(k.textContent || '').replace(/\s+/g, '');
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
        badge.title = tipFor(item.num, null, 'wait', null);
        if (isFirst) syncSummary(card, badge, true);
        check(item.num, base, !!force).then(function (entry) {
            paint(badge, item.num, entry, card, isFirst);
        });
      };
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
    tipFor: tipFor,
    badgeText: badgeText,
    subscribe: subscribe,
    cellText: cellText,
    check: check,
    decorate: decorate
  };
})();
