/**
 * src/features/compare/sources.js · 比对子系统 · 来源层（R2）
 * ----------------------------------------------------------------------------
 * 只回答「这张卡里有什么」：字段别名、从单元格里认出字段名、取字段值。
 * 不判等（core.js）、不决定比谁（rules.js）、不画界面（present.js）。
 *
 * 从 2.0.8.8 的 note-check.js 搬来，行为逐字保留，尤其是**从右端逆序剥徽标**：
 * 面板会往左列 append 判定标记、往值格 append 证据行；一旦用 textContent 直接读，
 * 下一轮就把「企业名称✔ 一致」当成字段名、把证据文字当成值。
 */
(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));
  const C = (KH.Compare = KH.Compare || {});
  const Sources = {};

  function TN() { return (typeof KH !== 'undefined' && KH.TextNorm) || null; }
  /** 字段名归一：去括号补充 + TextNorm 五级折叠。
   *  **判等规则只有一份**（`compare/core.js` 的 `C.keyOf`）：这里只转发。
   *  2.0.22 前这里是逐字复制过去的第二份，改一处忘另一处就会两套口径。 */
  function keyOf(s) {
    if (C && typeof C.keyOf === 'function') return C.keyOf(s);
    const t = TN();
    if (t) return t.keyOf(t.coreOf(s));
    return String(s == null ? '' : s).replace(/[\u00a0\u3000]/g, ' ').replace(/\s+/g, '').replace(/（）：:/g, '').toLowerCase();
  }
  const FIELDS = {
    title: ['主标题', '标题', '应用名称', '应用名', '软件名称'],
    /* 【2.0.18 · 用户 m27217】副标题也参与风险判定：与主标题用「-」连成一个名称。 */
    subtitle: ['副标题', '应用副标题', '子标题', '短标题', '一句话简介'],
    dev: ['开发者', '开发者名称', '开发商', '开发公司'],
    /* 【2026-12-24】真实环境的行名已改为「核准主体信息」；旧名「核准主体名称」继续保留，兼容旧页面/旧笔记。
     * APP备案主办单位 是 OcrAuto 给「备案核准」类文档登记的行名（record-app 映射）。 */
    entity: ['核准主体信息', '核准主体名称', '核准主体', '主体名称', '主办单位名称', '主办单位', 'APP备案主办单位', 'APP备案主办单位名称'],
    link: ['隐私政策链接', '隐私政策地址', '隐私权政策链接', '政策链接', '隐私链接'],
    policy: ['隐私政策', '隐私权政策', '隐私政策内容']
  };
  Sources.FIELDS = FIELDS;

  /** 某一行左列是不是我们要的字段；返回 key（title/dev/entity/link/policy）或空串。 */
  Sources.fieldKey = function (label) {
    const k = keyOf(label);
    if (!k) return '';
    const keys = Object.keys(FIELDS);
    for (let i = 0; i < keys.length; i += 1) {
      const list = FIELDS[keys[i]];
      for (let j = 0; j < list.length; j += 1) if (keyOf(list[j]) === k) return keys[i];
    }
    return '';
  };

  /**
   * 单元格里的纯字段名。
   * 只能从末尾按徽标逆序剥，不能全局删：字段名本身就可能含「名」（应用名称）。
   * 合并行（fetch.js 把同值字段并成一行）取 .kh-lbt 的最短名，展开区交给 labelsOf。
   */
  Sources.labelText = function (td) {
    if (!td) return '';
    const lbt = td.querySelector ? td.querySelector('.kh-lbt') : null;
    if (lbt) {
      /* 【2026-12-24 · 需求⑥】合并字段名是最短名 + 上标数量（内容²）：上标只是视觉计数，
       * 不是字段名的一部分（否则会读出「开发者2」）。从末尾剥掉 .kh-table-sup 的文本。 */
      let t = String(lbt.textContent || '');
      const sup = lbt.querySelector ? lbt.querySelector('.kh-table-sup') : null;
      const st = sup ? String(sup.textContent || '') : '';
      if (st && t.slice(-st.length) === st) t = t.slice(0, -st.length);
      return t.replace(/\u00a0/g, ' ').trim();
    }
    let s = String(td.textContent || '');
    /* 三类小标都是 append 进去的，按 DOM 顺序**从后往前**逐段剥：
     * 判定标记可能排在政策徽标之后（先画徽标、后画笔标），按类分组剥会漏（'隐私政策名'）。 */
    const nodes = td.querySelectorAll ? td.querySelectorAll('.kh-policy-flag, .kh-verdict, .kh-table-more') : [];
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const t = String(nodes[i].textContent || '');
      if (!t) continue;
      if (s.slice(-t.length) === t) s = s.slice(0, -t.length);
    }
    return s;
  };

  /** 一行左列里所有字段名（合并行多个）。优先 .kh-table-all 的 <br> 分段，其次 .kh-lbt[title]。 */
  Sources.labelsOf = function (td) {
    const out = [];
    const push = (s) => {
      const t = String(s == null ? '' : s).trim();
      if (t && out.indexOf(t) < 0) out.push(t);
    };
    if (!td) return out;
    const lbt = td.querySelector ? td.querySelector('.kh-lbt') : null;
    if (lbt) {
      const title = lbt.getAttribute ? String(lbt.getAttribute('title') || '') : '';
      if (title) title.split('/').forEach(push);
      /* 只取最短名字，不把上标计数当字段名（.kh-table-all 随后会给出全部字段名）。 */
      const sharp = lbt.querySelector ? lbt.querySelector('.kh-table-sup') : null;
      let bt = String(lbt.textContent || '');
      const sht = sharp ? String(sharp.textContent || '') : '';
      if (sht && bt.slice(-sht.length) === sht) bt = bt.slice(0, -sht.length);
      push(bt);
    }
    const all = td.querySelector ? td.querySelector('.kh-table-all') : null;
    if (all && all.childNodes) {
      let buf = '';
      for (let i = 0; i < all.childNodes.length; i += 1) {
        const n = all.childNodes[i];
        const tag = String((n && (n.tagName || n.nodeName)) || '').toUpperCase();
        if (n && n.nodeType === 1 && tag === 'BR') { push(buf); buf = ''; continue; }
        buf += String((n && n.textContent) || '');
      }
      push(buf);
    }
    if (!out.length) push(Sources.labelText(td));
    return out;
  };

  Sources.fieldKeysOf = function (td) {
    const out = [];
    const labels = Sources.labelsOf(td);
    for (let i = 0; i < labels.length; i += 1) {
      const k = Sources.fieldKey(labels[i]);
      if (k && out.indexOf(k) < 0) out.push(k);
    }
    return out;
  };

  /** 取单元格里的值：剥掉 append 进去的附属块（证据行 / 判定小标 / 政策徽标 / 更多链接），从右端逆序。
   * 【2.0.17.3】判定小标搬进内容格后必须在这里剥掉 —— 否则值里混进「!」「✓」，
   * 二次判定会把同一家公司读成不一致（自动化比对整片翻红）。 */
  Sources.cellValue = function (td) {
    if (!td) return '';
    /* 【2.0.19.8 · 用户 m05608】「只显示一行 / 限 N 字」只裁**显示**：
     * 值格若被裁过，DOM 里是「前 N 字 + …」，拿 textContent 当值会让政策正文只剩 11 字、
     * 隐私政策链接变成半截 URL（fetch 直接报 Failed to parse URL）。
     * 裁切时 Fetch 把完整值写进 data-khfull，这里优先取它。 */
    const fullEl = td.querySelector ? td.querySelector('[data-khfull]') : null;
    const fullV = fullEl ? String(fullEl.getAttribute('data-khfull') || '') : '';
    if (fullV) return fullV.trim();
    let v = String(td.textContent || '').trim();
    /* 【T-04】PDF 链接在值格里先渲染成一枚「PDF」占位牌，再跟上锚文本。牌面只是 UI，
     * 不能让 readFields 把隐私政策链接读成「PDF https://…」——policySource 只认 URL 开头，
     * 这会让真实 PDF 政策永远停在卡片摘要、后台一次也不抓。占位牌可能在任意位置，单独剥。 */
    const pdfMarks = td.querySelectorAll ? td.querySelectorAll('.khin-pdf') : [];
    for (let i = pdfMarks.length - 1; i >= 0; i -= 1) {
      const t = String(pdfMarks[i].textContent || '');
      if (!t) continue;
      const at = v.indexOf(t);
      if (at >= 0) v = (v.slice(0, at) + v.slice(at + t.length)).trim();
    }
    /* 【2.0.20.8 · 用户 m18954】复制按钮是 append 到值格里的，它的「复制 / 已复制」若不在剥离清单里，
     * 就会被当成值的一部分（用户粘贴出来是「2026SR1068812复制」）。 */
    const boxes = td.querySelectorAll
      ? td.querySelectorAll('.kh-evidence, .kh-verdict, .kh-policy-flag, .kh-table-more, .kh-val-copy, .kh-auto-kids')
      : [];
    for (let i = boxes.length - 1; i >= 0; i -= 1) {
      const t = String(boxes[i].textContent || '');
      if (t && v.slice(-t.length) === t) v = v.slice(0, -t.length).trim();
    }
    return v;
  };

  /** 来源图片下的自动子项（`.kh-auto-kv`）也是「字段名 + 值」的字段行（值可见、字段名在 data-kh-label），
   * 只是它们是 div，不再是独立的 <tr>（2.0.22.11 起收进父字段的 details 里）。
   * 比对取数必须认得这两层，否则证书自动识别出的著作权人 / 登记号看得见却读不到。 */
  Sources.autoValue = function (kv) {
    if (!kv || !kv.querySelector) return '';
    let v = kv;
    if (!(v.classList && v.classList.contains('kh-auto-v'))) v = kv.querySelector('.kh-auto-v');
    if (!v) return '';
    /* 克隆后剥掉登记号核验徽标、判定痕迹等附加 UI，只留下真正进表的值。 */
    let src = v;
    if (typeof v.cloneNode === 'function') {
      src = v.cloneNode(true);
      const ui = src.querySelectorAll
        ? src.querySelectorAll('button, .khin-reg-flag, .kh-val-copy, .kh-verdict, .kh-policy-flag, .kh-evidence, .kh-table-more, .kh-val-suspect, .kh-auto-kids')
        : [];
      for (let i = ui.length - 1; i >= 0; i -= 1) {
        if (ui[i].parentNode) ui[i].parentNode.removeChild(ui[i]);
      }
    }
    const clean = Sources.cellValue ? String(Sources.cellValue(src) || '').trim() : '';
    return clean || String((src && src.textContent) || '').trim();
  };

  /** 一张卡里全部自动识别子项行（按 DOM 顺序，跳过 ghost 草稿与合并行内的残留）。 */
  Sources.autoRows = function (tableEl) {
    const out = [];
    if (!tableEl || !tableEl.querySelectorAll) return out;
    const trs = tableEl.querySelectorAll('tr');
    for (let i = 0; i < trs.length; i += 1) {
      const tr = trs[i];
      if (String(tr.className || '').indexOf('kh-merge-row') >= 0) continue;
      if (tr.getAttribute && tr.getAttribute('data-kh-ghost')) continue;
      const kvs = tr.querySelectorAll('.kh-auto-kv');
      for (let j = 0; j < kvs.length; j += 1) {
        const kv = kvs[j];
        const k = kv.querySelector('.kh-auto-k') || kv;
        const v = kv.querySelector('.kh-auto-v');
        if (!k || !v) continue;
        /* 【2026-12-16】子项不再显示字段名抬头，归属从 data-kh-label 读；旧 DOM 的 .kh-auto-k 仍作回退。 */
        const label = String((kv.getAttribute && kv.getAttribute('data-kh-label')) || k.textContent || '').trim();
        if (!label) continue;
        out.push({ row: kv, labelTd: k, valueTd: v, labels: [label] });
      }
    }
    return out;
  };

  /** 这张卡里五个基础字段；合并行几个字段共用一个值。 */
  Sources.readFields = function (tableEl) {
    const out = { title: '', dev: '', entity: '', link: '', policy: '' };
    if (!tableEl || !tableEl.querySelectorAll) return out;
    const trs = tableEl.querySelectorAll('tr');
    for (let i = 0; i < trs.length; i += 1) {
      const tr = trs[i];
      if (String(tr.className || '').indexOf('kh-merge-row') >= 0) continue;
      /* 右键卡里的 ghost 候选行（2.0.11 · T1）只是「认出来的草稿」，不是抓取到的字段。 */
      if (tr.getAttribute && tr.getAttribute('data-kh-ghost')) continue;
      const tds = tr.querySelectorAll('td');
      if (!tds.length) continue;
      const keys = Sources.fieldKeysOf(tds[0]);
      if (!keys.length) continue;
      const val = tds.length > 1 ? Sources.cellValue(tds[1]) : '';
      for (let j = 0; j < keys.length; j += 1) if (!out[keys[j]]) out[keys[j]] = val;
    }
    return out;
  };

  /**
   * 按配置里的名字取任意一行：{found, value}。
   * found=true 且 value='' 表示「行在、值是空的」——调用方据此区分 ⚙ 待配置 与 ？ 未查明。
   * 合并行里任一名字命中即可取到共用值。
   */
  Sources.field = function (tableEl, label) {
    const want = keyOf(label);
    if (!tableEl || !tableEl.querySelectorAll || !want) return { found: false, value: '' };
    const trs = tableEl.querySelectorAll('tr');
    for (let i = 0; i < trs.length; i += 1) {
      const tr = trs[i];
      if (String(tr.className || '').indexOf('kh-merge-row') >= 0) continue;
      if (tr.getAttribute && tr.getAttribute('data-kh-ghost')) continue;
      const tds = tr.querySelectorAll('td');
      if (!tds.length) continue;
      const labels = Sources.labelsOf(tds[0]);
      let hit = false;
      for (let j = 0; j < labels.length; j += 1) if (keyOf(labels[j]) === want) { hit = true; break; }
      if (!hit) continue;
      return { found: true, value: tds.length > 1 ? Sources.cellValue(tds[1]) : '' };
    }
    /* 顶层字段没命中再看来源图下的自动识别子项；顶层同名优先，嵌套子项是第二层。 */
    const autos = Sources.autoRows(tableEl);
    for (let i = 0; i < autos.length; i += 1) {
      const labels = autos[i].labels;
      let hit = false;
      for (let j = 0; j < labels.length; j += 1) if (keyOf(labels[j]) === want) { hit = true; break; }
      if (!hit) continue;
      return { found: true, value: Sources.autoValue(autos[i].valueTd) };
    }
    return { found: false, value: '' };
  };

  Sources.looksLikeUrl = function (s) {
    return /^https?:\/\/\S+$/i.test(String(s == null ? '' : s).trim());
  };

  /** 这张卡从哪儿取「隐私政策链接」：抓取值本身是 URL，或另有链接字段。 */
  Sources.policySource = function (fields) {
    const f = fields || {};
    const p = String(f.policy || '').trim();
    if (Sources.looksLikeUrl(p)) return { url: p, from: 'policy' };
    const l = String(f.link || '').trim();
    if (Sources.looksLikeUrl(l)) return { url: l, from: 'link' };
    return null;
  };

  C.Sources = Sources;
})();
