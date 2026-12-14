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

  /* ---------------- 比对 ---------------- */
  /* 主体名归一：全角括号转半角、去掉所有空白、英文小写。 */
  function normOwner(s) {
    return String(s == null ? '' : s)
      .replace(/（/g, '(').replace(/）/g, ')')
      .replace(/\s+/g, '')
      .toLowerCase();
  }
  /* 多主体：官方与卡片都可能写「A、B」，按集合比，但缺的一方要能看出来。 */
  function ownerList(s) {
    return String(s == null ? '' : s)
      .split(/[、,，;；\/]/)
      .map(normOwner)
      .filter(Boolean);
  }
  function compareOwners(official, ours) {
    const o = ownerList(official);
    const u = ownerList(ours);
    const res = { state: 'unknown', official: o, ours: u, miss: [], extra: [] };
    if (!o.length) return res;                 // 官方没返回主体：比不了
    if (!u.length) { res.state = 'ours-empty'; return res; }  // 卡片里没有著作权人那一行
    res.miss = o.filter(function (x) { return u.indexOf(x) < 0; });
    res.extra = u.filter(function (x) { return o.indexOf(x) < 0; });
    res.state = (res.miss.length || res.extra.length) ? 'diff' : 'same';
    return res;
  }
  /* 一条缓存/回包 → 登记号徽标该显示什么。纯函数，测试直接跑它。
   * 2.0.22.11：不再拿官方著作权人和卡片 OCR 值比较——OCR 本来就可能错，
   * 命中后以官方登记信息为准覆盖卡片里的著作权人；这里只判断「登记号是否核验到」。 */
  function verdictOf(entry) {
    const st = (entry && entry.state) || '';
    if (st === 'miss') return { state: 'miss', cmp: null };
    if (st === 'nologin') return { state: 'nologin', cmp: null };
    if (st !== 'hit') return { state: 'unknown', cmp: null };
    return { state: 'ok', cmp: null };
  }

  /* 官方名单拆成可展示的原始文本，保留括号与空格，只按分隔符拆。 */
  function splitOwners(s) {
    return String(s == null ? '' : s)
      .split(/[、,，;；\n]+/)
      .map(function (x) { return x.replace(/\s+/g, ' ').trim(); })
      .filter(Boolean);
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
        if (cacheable(entry.state)) { store[n] = entry; saveCache(); }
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
    idle: '', wait: 'is-wait', ok: 'is-ok', warn: 'is-warn', miss: 'is-bad',
    nologin: 'is-unknown', unknown: 'is-unknown'
  };
  function badgeText(st) {
    if (st === 'wait') return V.regVerifyWait || '核验中…';
    if (st === 'ok') return V.regVerifyOk || '✓ 一致';
    if (st === 'warn') return V.regVerifyDiff || '! 不一致';
    if (st === 'miss') return V.regVerifyMiss || '✗ 查不到';
    if (st === 'nologin') return V.regVerifyUnknown || '? 未查明';
    if (st === 'unknown') return V.regVerifyUnknown || '? 未查明';
    return V.regVerify || '核验';
  }
  function tipFor(num, entry, st, cmp) {
    const L = [];
    L.push('编号：' + num);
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
      if (entry.owners) L.push(V.regVerifyReplaced || '著作权人已按官方登记信息覆盖');
    }
    if (entry && entry.at) L.push('核验于 ' + new Date(entry.at).toLocaleString());
    return L.join('\n');
  }

  function paint(badge, num, entry, card) {
    const vd = verdictOf(entry);
    const st = vd.state;
    badge.textContent = badgeText(st);
    badge.className = 'khin-reg-flag ' + (CLS[st] || '');
    badge.setAttribute('data-kh-reg-state', st);
    badge.title = tipFor(num, entry, st, vd.cmp);
    badge.setAttribute('data-kh-reg-num', num);
    if (entry && entry.state === 'hit' && entry.owners && card) {
      try { applyOfficialOwners(card, entry); } catch (e) { /* 覆盖失败不影响编号核验徽标 */ }
    }
    return st;
  }

  /* 2.0.22.11：官方著作权人覆盖卡片值。多个著作权人拆成「标题单元格相同、内容单元格不同」的多行。
   * 只读原始值（data-khfull / 去掉附加徽标后的文本），绝不把「✓ 一致」这类 UI 文案当 OCR 结果。 */
  function applyOfficialOwners(card, entry) {
    if (!card || !entry || entry.state !== 'hit') return false;
    const owners = splitOwners(entry.owners);
    if (!owners.length) return false;
    const table = card.querySelector('table.kh-table-fetch');
    if (!table) return false;
    const all = Array.prototype.slice.call(table.querySelectorAll('tr'));
    const ownerRows = all.filter(function (tr) {
      const tds = tr.querySelectorAll('td');
      if (tds.length < 2) return false;
      const label = String(tds[0].textContent || '').replace(/\s+/g, '');
      return /著作权人|版权人|权利人/.test(label) && !/登记号|认证号/.test(label);
    });
    /* 2.0.22.11 修复：优化⑤后著作权人可能是来源图片下的自动子项，不再是 tr。
     * 官方命中同样要覆盖它，否则卡片里仍是可能识别错的 OCR 值。 */
    const autoOwners = Array.prototype.slice.call(table.querySelectorAll('.kh-auto-kids .kh-auto-kv')).filter(function (kv) {
      const k = kv.querySelector('.kh-auto-k');
      const label = String((k && k.textContent) || '').replace(/\s+/g, '');
      return /著作权人|版权人|权利人/.test(label) && !/登记号|认证号/.test(label);
    });
    if (!ownerRows.length && !autoOwners.length) return false;
    /* 上一次覆盖出来的续行先删掉，避免重复刷新越拆越多。 */
    const oldOfficial = Array.prototype.slice.call(table.querySelectorAll('[data-kh-official-owner="1"]'));
    for (let i = 0; i < oldOfficial.length; i++) {
      if (oldOfficial[i].parentNode) oldOfficial[i].parentNode.removeChild(oldOfficial[i]);
    }
    let changed = false;
    if (ownerRows.length) {
      const live = ownerRows.filter(function (tr) { return tr.parentNode; });
      if (!live.length) return false;
      const template = live[0];
      const tbody = template.parentNode;
      let anchor = template;
      for (let i = 1; i < live.length; i++) {
        if (live[i].parentNode) live[i].parentNode.removeChild(live[i]);
      }
      for (let i = 0; i < owners.length; i++) {
        let row = template;
        if (i > 0) {
          row = template.cloneNode(true);
          row.setAttribute('data-kh-official-owner', '1');
          if (anchor.nextSibling) tbody.insertBefore(row, anchor.nextSibling);
          else tbody.appendChild(row);
        }
        const tds = row.querySelectorAll('td');
        writeCellValue(tds[1], owners[i]);
        /* 旧 OCR 比对留下的徽标 / 底色不再可信，先清掉；登记号核验徽标在另一个格子里，
         * 但若同一行也挂着就保留它（applyOfficialOwners 不碰登记号格）。 */
        cleanStaleMarks(tds[1]);
        anchor = row;
      }
      changed = true;
    }
    if (autoOwners.length) {
      const live = autoOwners.filter(function (kv) { return kv.parentNode; });
      const template = live[0];
      if (!template) return changed;
      const list = template.parentNode;
      let anchor = template;
      for (let i = 1; i < live.length; i++) {
        if (live[i].parentNode) live[i].parentNode.removeChild(live[i]);
      }
      for (let i = 0; i < owners.length; i++) {
        let row = template;
        if (i > 0) {
          row = template.cloneNode(true);
          row.setAttribute('data-kh-official-owner', '1');
          if (anchor.nextSibling) list.insertBefore(row, anchor.nextSibling);
          else list.appendChild(row);
        }
        const val = row.querySelector('.kh-auto-v');
        if (val) {
          val.textContent = owners[i];
          cleanStaleMarks(val);
        }
        anchor = row;
      }
      /* 自动识别 N 项的计数跟着当前真实子项走（多主体拆行后 +1）。 */
      let details = template.parentNode;
      while (details && !(details.classList && details.classList.contains('kh-auto-kids'))) details = details.parentNode;
      const count = details && details.querySelector('.kh-auto-count');
      if (count) count.textContent = String(details.querySelectorAll('.kh-auto-kv').length) + ' 项';
      changed = true;
    }
    return changed;
  }

  function writeCellValue(td, text) {
    if (!td) return;
    const box = td.querySelector('.kh-val-box');
    if (box) {
      box.textContent = text;
      box.setAttribute('data-khfull', text);
      box.setAttribute('title', text);
      box.removeAttribute('data-khtrunc');
      return;
    }
    /* 没有 .kh-val-box（老笔记 / 纯文本格）：只清掉附加 UI，再写入官方值。 */
    const kids = Array.prototype.slice.call(td.querySelectorAll('*'));
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (!k.parentNode) continue;
      if (k.classList && (k.classList.contains('khin-reg-flag') || k.classList.contains('kh-verdict') ||
        k.classList.contains('kh-policy-flag') || k.classList.contains('kh-evidence') ||
        k.classList.contains('kh-val-copy') || k.classList.contains('kh-table-more'))) k.parentNode.removeChild(k);
    }
    td.textContent = text;
  }

  function cleanStaleMarks(td) {
    if (!td) return;
    const stale = Array.prototype.slice.call(td.querySelectorAll('.kh-verdict, .kh-policy-flag, .kh-evidence, .kh-val-suspect'));
    for (let i = 0; i < stale.length; i++) {
      if (stale[i].parentNode) stale[i].parentNode.removeChild(stale[i]);
    }
    td.removeAttribute('data-kh-auto-sig');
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
      const run = function (force) {
        badge.textContent = badgeText('wait');
        badge.className = 'khin-reg-flag is-wait';
        badge.setAttribute('data-kh-reg-state', 'wait');
        badge.title = tipFor(item.num, null, 'wait', null);
        check(item.num, base, !!force).then(function (entry) {
            paint(badge, item.num, entry, card);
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
        if (isFresh(known, Date.now())) paint(badge, item.num, known, card);
        else run(false);
      } else if (isFresh(store[item.num], Date.now())) {
        paint(badge, item.num, store[item.num], card);
      }
      loadCache().then(function () {
        /* 缓存读完再补画一次（与深查 2.0.22.4 同一课：读完前不判定「没查过」）。 */
        if (badge.getAttribute('data-kh-reg-state') === 'wait') return;
        const e = store[item.num];
        if (isFresh(e, Date.now())) paint(badge, item.num, e, card);
      });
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
    compareOwners: compareOwners,
    verdictOf: verdictOf,
    splitOwners: splitOwners,
    applyOfficialOwners: applyOfficialOwners,
    cellText: cellText,
    check: check,
    decorate: decorate
  };
})();
