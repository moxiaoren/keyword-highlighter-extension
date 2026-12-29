/* 指向（`@字段名`）诊断：**只回答"这一条指向能不能生效"，不参与命中判定**
 *
 * 术语：本文件里的 scope 专指「@ 指向可不可用」这件事；站点规则里的 scope 是
 * 「适用范围（域名 / 网址）」，抓取范围是 fetchRange —— 三者不同名、不同义。
 *
 * 为什么单独成模块：这句话要在**两个世界**里都能跑 ——
 *   · 内容脚本（页内委派编辑器）：`KH.ImgOcr` 在，但走的是同一套解析；
 *   · 设置页 / 独立编辑窗口：**不加载** `src/features/img-ocr.js`（那是内容特性），
 *     于是从前把诊断写在 img-ocr 里，设置页里 `KH.ImgOcr` 是 undefined，提醒永远不出现 ——
 *     「指向写错静默不生效」正是在设置页编辑时最容易发生。
 * 所以解析规则（与 `img-ocr.js` 的 `splitScope` 严格同构）下沉到这里，两边共用一份。
 *
 * 硬约束：**诊断不改判定**。这里一个字都不写回配置，也不改变 `scopedRaw` 的取舍；
 * 老用户把 `@` 当普通字符的写法必须继续原样工作（所以"配不上就当普通词"是规则，不是缺陷）。
 */
(function (root) {
  const KH = (root.KH = root.KH || {});

  const WHITE_ALL = /\s+/g;
  const KV_MARK = /(?:#|＃)\s*(?:表|kv)\s*$/i;
  /* `#比` 是**比对标记**，不是字段名的一部分（用户 m07376 问题四：`@融资担保业务经营许可证#比`
   * 被报成「不是已配的抓取字段」纯属诊断误报 —— 运行时 `splitScope` 早把它剥掉了）。
   * 这里与 KV_MARK 一起循环剥，顺序不限：`致方#表#比` / `致方#比#表` 都要能剥干净。 */
  const CMP_MARK = /(?:#|＃)\s*(?:比|cmp)\s*$/i;
  /* 取值后缀（`^锚点` `!` `%`）绝不可能出现在**字段名**里：它属于「抓取后续字段」那一格 */
  const SUFFIX_RE = /[!^%]/;

  function norm(s) {
    return String(s == null ? '' : s).replace(WHITE_ALL, '').trim().toLowerCase();
  }

  function sameField(a, b) {
    return !!norm(a) && norm(a) === norm(b);
  }

  /* 归一化字段表按数组身份缓存：`matchScopeAt` 每次 `@` 都要遍历全部已配字段，
   * 旧实现在每笔 OCR 结果重算比对时重复 `norm()` 全部字段名（几十个字段 × 多词 × 多结果）。
   * 规则快照里的字段表由 img-ocr 的 `scopeKnown` 缓存同一份数组，命中率稳定。 */
  const knownNormCache = new WeakMap();
  function knownNorm(known) {
    if (!known || !known.length) return [];
    const hit = knownNormCache.get(known);
    if (hit) return hit;
    const out = [];
    /* 2.0.28：按归一化后的首字符建索引，`matchScopeAt` 不必对每个 @ 遍历全部已配字段。 */
    const byFirst = new Map();
    for (const k of known) {
      const target = norm(k);
      if (target) {
        const entry = { k: k, target: target };
        out.push(entry);
        const first = target.charAt(0);
        let bucket = byFirst.get(first);
        if (!bucket) { bucket = []; byFirst.set(first, bucket); }
        bucket.push(entry);
      }
    }
    out.byFirst = byFirst;
    knownNormCache.set(known, out);
    return out;
  }

  /* 括号 / 转义感知的顶层切分：正则分组、字符组、量词以及字段名括号里的
   * 逗号、顿号、分号、竖线都是正文，不是词条分隔符。设置页不加载 compiler.js，
   * 所以这个纯工具住在两边都加载的 scope.js。 */
  const BRACKET_PAIRS = { '(': ')', '（': '）', '[': ']', '【': '】', '{': '}' };
  const BRACKET_CLOSERS = { ')': '(', '）': '（', ']': '[', '】': '【', '}': '{' };
  /** 只有**找得到配对闭合符**的开括号才参与保护。旧配置里 `^(~` 这种未闭合锚点
   *  必须当普通字符，否则它后面的 `|应用截图#图` 会被整个吞进锚点，抓取字段与
   *  图片词的后续词条全部解析失败（用户 2026-12-25 的真实样例）。 */
  const OPENER_CACHE_MAX = 512;
  const openerCache = new Map();
  function matchedOpeners(s) {
    const cacheable = s.length <= 2048;
    if (cacheable) {
      const cached = openerCache.get(s);
      if (cached) { openerCache.delete(s); openerCache.set(s, cached); return cached; }
    }
    const paired = new Set();
    if (/[()（）\[\]【】{}]/.test(s)) {
      const stack = [];
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '\\') { i++; continue; }
        const closer = BRACKET_CLOSERS[ch];
        if (closer) {
          for (let j = stack.length - 1; j >= 0; j--) {
            if (stack[j].ch !== closer) continue;
            paired.add(stack[j].index);
            stack.length = j;
            break;
          }
          continue;
        }
        if (BRACKET_PAIRS[ch]) stack.push({ ch: ch, index: i });
      }
    }
    if (cacheable) {
      if (openerCache.size >= OPENER_CACHE_MAX) {
        const oldest = openerCache.keys().next().value;
        if (oldest !== undefined) openerCache.delete(oldest);
      }
      openerCache.set(s, paired);
    }
    return paired;
  }
  const SPLIT_TOP_CACHE_MAX = 512;
  const splitTopCache = new Map();
  /** 只在括号外、且未被 `\` 转义的分隔符处切开；各段 trim 并丢弃空段。 */
  function splitTop(raw, seps) {
    const s = String(raw == null ? '' : raw);
    const cut = String(seps == null ? '|' : seps);
    /* 2.0.27：同一批字段串在启动评估/重建里会被反复切分（真实配置 98 个抓取字段），
     * 按 (分隔符, 原文) 记忆化；返回浅拷贝，调用方改数组不会污染缓存。 */
    const ck = cut + '\u0000' + s;
    const cached = splitTopCache.get(ck);
    if (cached) {
      splitTopCache.delete(ck);
      splitTopCache.set(ck, cached);
      return cached.slice();
    }
    const out = [];
    const stack = [];
    const paired = matchedOpeners(s);
    let start = 0;
    const push = (end) => {
      const piece = s.slice(start, end).trim();
      if (piece) out.push(piece);
    };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { i++; continue; }
      const closer = BRACKET_CLOSERS[ch];
      if (closer) {
        const at = stack.lastIndexOf(closer);
        if (at >= 0) stack.length = at;
        continue;
      }
      const opener = BRACKET_PAIRS[ch];
      if (opener) { if (paired.has(i)) stack.push(ch); continue; }
      if (!stack.length && cut.indexOf(ch) >= 0) {
        push(i);
        start = i + 1;
      }
    }
    push(s.length);
    if (splitTopCache.size >= SPLIT_TOP_CACHE_MAX) {
      const oldest = splitTopCache.keys().next().value;
      if (oldest !== undefined) splitTopCache.delete(oldest);
    }
    splitTopCache.set(ck, out);
    return out.slice();
  }

  /** 在原文 `s` 的 `pos`（紧跟 @ 之后）按已配字段名做一次前缀匹配。
   *  字段名允许带空白或分隔符：比较前两边都去掉空白；匹配结束必须落在末尾、
   *  另一个 @ 或词条分隔符上，避免把 `@承诺函^高价` 误认成合法指向。 */
  function matchScopeAt(s, pos, known) {
    let best = null;
    const list = knownNorm(known);
    let entries = list;
    if (list.length && list.byFirst) {
      let p = pos;
      while (p < s.length && /\s/.test(s[p])) p += 1;
      const first = (s[p] || '').toLowerCase().charAt(0);
      entries = list.byFirst.get(first) || [];
    }
    for (const entry of entries) {
      const target = entry.target;
      const k = entry.k;
      let i = pos, ti = 0;
      while (ti < target.length && i < s.length) {
        const ch = s[i];
        if (/\s/.test(ch)) { i++; continue; }
        if (ch.toLowerCase() !== target[ti]) break;
        ti++; i++;
      }
      if (ti < target.length) continue;
      let j = i;
      while (j < s.length && /\s/.test(s[j])) j++;
      const next = s[j] || '';
      if (next && next !== '@' && !/[,，、;；|｜]/.test(next)) continue;
      if (!best || target.length > best.len) best = { end: i, len: target.length, hit: k };
    }
    return best;
  }

  /** 最后一个位于括号外的指定字符；`说明（@承诺函|其他）` 里的 @ 不是指向。 */
  const TOP_CHAR_CACHE_MAX = 512;
  const topCharCache = new Map();
  function lastTopLevelChar(s, target) {
    if (!s || s.indexOf(target) < 0) return -1;
    /* 无括号/转义时每个 target 都在顶层：直接取最后一个，不必逐字符扫 */
    if (!/[\\()（）\[\]【】{}]/.test(s)) return s.lastIndexOf(target);
    const cacheable = s.length <= 2048;
    const ck = cacheable ? (target + '\u0000' + s) : '';
    if (cacheable) {
      const cached = topCharCache.get(ck);
      if (cached !== undefined) { topCharCache.delete(ck); topCharCache.set(ck, cached); return cached; }
    }
    const stack = [];
    const paired = matchedOpeners(s);
    let found = -1;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { i++; continue; }
      const closer = BRACKET_CLOSERS[ch];
      if (closer) {
        const at = stack.lastIndexOf(closer);
        if (at >= 0) stack.length = at;
        continue;
      }
      const opener = BRACKET_PAIRS[ch];
      if (opener) { if (paired.has(i)) stack.push(ch); continue; }
      if (!stack.length && ch === target) found = i;
    }
    if (cacheable) {
      if (topCharCache.size >= TOP_CHAR_CACHE_MAX) {
        const oldest = topCharCache.keys().next().value;
        if (oldest !== undefined) topCharCache.delete(oldest);
      }
      topCharCache.set(ck, found);
    }
    return found;
  }

  /** 从尾部剥一层已配字段的 @指向；不是指向返回 null。 */
  function takeScopeAtEnd(s, known) {
    const at = lastTopLevelChar(s, '@');
    if (at < 0) return null;
    const m = matchScopeAt(s, at + 1, known);
    if (!m) return null;
    /* 指向后缀必须一直到末尾（或只剩空白），不能夹在普通内容中间 */
    if (s.slice(m.end).trim()) return null;
    return { at: at, hit: m.hit };
  }

  /** 图片动态词的词条切分：`|｜` 永远是分隔符；普通逗号/顿号/分号只在
   *  **后缀或 @指向内部** 才保留（`@` 位置列表、`^` 锚点、`#期=` 别名、`#比=` 目标等）。
   *  旧实现无条件先切这些分隔符，会把 `开发者^甲,乙@承诺函` 拆成两条失效的词。 */
  /* 解析结果缓存（按 known 数组身份 → 原文）：OCR 结果到达时会把同一条规则的词条
   * 反复切分（每个已完成条目一次），旧实现每次重扫整串并逐个 @ 匹配字段名。
   * 返回浅拷贝，调用方改数组不会污染缓存。 */
  const needTokensCache = new WeakMap();
  function splitNeedTokens(raw, known) {
    const list = known || [];
    if (!list.length) return splitNeedTokensUncached(raw, list);
    let per = needTokensCache.get(list);
    if (!per) { per = new Map(); needTokensCache.set(list, per); }
    const key = String(raw == null ? '' : raw);
    const hit = per.get(key);
    if (hit) return hit.slice();
    const res = splitNeedTokensUncached(raw, list);
    per.set(key, res);
    if (per.size > 1000) per.delete(per.keys().next().value);
    return res.slice();
  }
  function splitNeedTokensUncached(raw, known) {
    const list = known || [];
    const out = [];
    for (const chunk of splitTop(raw, '|｜')) {
      let start = 0;
      let i = 0;
      const stack = [];
      const paired = matchedOpeners(chunk);
      const pushTok = (end) => {
        const tok = chunk.slice(start, end).trim();
        if (tok) out.push(tok);
      };
      while (i < chunk.length) {
        const ch = chunk[i];
        const closer = BRACKET_CLOSERS[ch];
        if (closer) {
          const at = stack.lastIndexOf(closer);
          if (at >= 0) stack.length = at;
          i++;
          continue;
        }
        const opener = BRACKET_PAIRS[ch];
        if (opener) { if (paired.has(i)) stack.push(ch); i++; continue; }
        /* 括号内是抓取字段名等普通文本：`@`、`^`、`%`、`#` 等也不具有后缀语法，
         * 只保护逗号还不够（如「邮箱（含@）」「比例（50%）」会被后半段扫描截断）。 */
        if (stack.length) { i++; continue; }
        if (ch === '@') {
          const sc = matchScopeAt(chunk, i + 1, list);
          if (sc) { i = sc.end; continue; }
          const m = /^@\s*\d+(?:\s*[,，]\s*\d+)*/.exec(chunk.slice(i));
          i += m ? m[0].length : 1;
          continue;
        }
        if (ch === '^' || ch === '>') {
          i++;
          while (i < chunk.length && !/[!^%#＃~*@|｜]/.test(chunk[i])) i++;
          continue;
        }
        if (ch === '%') {
          i++;
          while (i < chunk.length && /[0-9\s-]/.test(chunk[i])) i++;
          continue;
        }
        if (ch === '~') {
          i++;
          let n = 0;
          while (i < chunk.length && n < 3 && /\d/.test(chunk[i])) { i++; n++; }
          continue;
        }
        if (ch === '!') { i++; continue; }
        if (ch === '*') { i = chunk.length; continue; }
        if (ch === '#' || ch === '＃') {
          const rest = chunk.slice(i);
          let m;
          m = /^[#＃]\s*(?:图|仅图)\s*\d+(?:\s*[,，]\s*\d+)+/.exec(rest);
          if (m) { i += m[0].length; continue; }
          m = /^[#＃]\s*(?:图|仅图)\s*/.exec(rest);
          if (m) { i += m[0].length; continue; }
          m = /^[#＃]\s*(?:比|cmp)\s*=\s*/.exec(rest);
          if (m) {
            i += m[0].length;
            while (i < chunk.length && !/[\s~@#＃!%^*<>|｜]/.test(chunk[i])) i++;
            continue;
          }
          m = /^[#＃]\s*(?:比|cmp)/.exec(rest);
          if (m) { i += m[0].length; continue; }
          m = /^[#＃]\s*占/.exec(rest);
          if (m) { i += m[0].length; continue; }
          m = /^[#＃]\s*期\s*/.exec(rest);
          if (m) {
            i += m[0].length;
            if (chunk[i] === '=') {
              i++;
              while (i < chunk.length && /\s/.test(chunk[i])) i++;
              while (i < chunk.length && !/[\s~@#＃!%^*<>|｜]/.test(chunk[i])) i++;
            }
            continue;
          }
          i++;
          continue;
        }
        if (!stack.length && /[,，、;；]/.test(ch)) {
          pushTok(i);
          start = i + 1;
          i++;
          continue;
        }
        i++;
      }
      pushTok(chunk.length);
    }
    return out;
  }

  /** 已配置的抓取字段裸名：优先用 `KH.Fetch.parseLabels`（唯一权威解析），没有就退回本地切分 */
  function knownOf(raw) {
    const out = [];
    const push = (name) => {
      const v = String(name == null ? '' : name).trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    };
    const F = KH.Fetch;
    if (F && typeof F.parseLabels === 'function') {
      try {
        for (const it of (F.parseLabels(raw) || [])) push(it && it.label);
        return out;
      } catch (e) { /* 落到本地切分 */ }
    }
    /* 本地切分与 `splitLabelTokens` 同口径：`|` `｜` 永远是分隔符；`,` `，` 只在不属于
     * `@1,3` 这种值格表达式时才算。这里只给设置页兜底（那边其实也加载了 fetch.js）。 */
    for (const chunk of splitTop(raw, '|｜')) {
      let cur = '';
      for (const p of splitTop(chunk, ',，')) {
        if (!p) continue;
        if (cur && /@[0-9\s-]+$/.test(cur) && /^[0-9\s-]+$/.test(p)) { cur += ',' + p; continue; }
        if (cur) push(cur);
        cur = p;
      }
      if (cur) push(cur);
    }
    return out;
  }

  /** 逐词标记（`#表` / `#比`）的**唯一解析实现**：img-ocr 的 `chipTags`、设置页诊断都走这里。
   *  两个标记相互独立、可以连写，顺序不限（`致方#表#比` / `致方#比#表` 都剥干净）。
   *  @returns {{body:string, mark:boolean, markText:string, cmp:boolean, cmpMark:string}}
   *    `body` 已剥掉全部标记；`markText` / `cmpMark` 是剥下来的原文（写回时用）。 */
  function parseChipTags(chip) {
    let s = String(chip == null ? '' : chip).trim();
    let mark = false;
    let markText = '';
    let cmp = false;
    let cmpMark = '';
    for (;;) {
      const cm = CMP_MARK.exec(s);
      if (cm) { cmp = true; cmpMark = cm[0] + cmpMark; s = s.slice(0, cm.index).trim(); continue; }
      const km = KV_MARK.exec(s);
      if (km) { mark = true; markText = km[0]; s = s.slice(0, km.index).trim(); continue; }
      break;
    }
    return { body: s, mark: mark, markText: markText, cmp: cmp, cmpMark: cmpMark };
  }

  /** 一个词 → `{name, scopes, mark, markText, cmp, text, rest}`。
   *  **唯一实现**：`KH.ImgOcr.splitScope` 只做转发（2.0.22 前是两份同构代码）。
   *  `text` 保留 `#表`（下游 `parseLabelSpec` 本来就会剥 `#`），`#比` 只作为标志带出、绝不进文本；
   *  `rest` 是"剩下的普通词"（诊断侧与旧调用方的兼容字段）。 */
  const splitChipCache = new WeakMap();
  function splitChip(chip, known) {
    const list = known || [];
    if (!list.length) return splitChipUncached(chip, list);
    let per = splitChipCache.get(list);
    if (!per) { per = new Map(); splitChipCache.set(list, per); }
    const key = String(chip == null ? '' : chip);
    let res = per.get(key);
    if (!res) {
      res = splitChipUncached(chip, list);
      per.set(key, res);
      if (per.size > 1000) per.delete(per.keys().next().value);
    }
    return Object.assign({}, res, { scopes: res.scopes.slice() });
  }
  function splitChipUncached(chip, known) {
    const tags = parseChipTags(chip);
    let s = tags.body;
    const list = known || [];
    const scopes = [];
    for (;;) {
      const m = takeScopeAtEnd(s, list);
      if (!m) break;
      if (scopes.indexOf(m.hit) < 0) scopes.unshift(m.hit);
      s = s.slice(0, m.at).trim();
    }
    return {
      name: s,
      scopes: scopes,
      mark: tags.markText,
      markText: tags.markText,
      cmp: tags.cmp,
      cmpMark: tags.cmpMark,
      text: s + (tags.mark ? tags.markText : ''),
      rest: s + tags.cmpMark + tags.markText
    };
  }

  /** 编辑距离（只用来给"是不是某个已配字段"的建议，不做模糊判定） */
  function dist(a, b) {
    const x = String(a || ''), y = String(b || '');
    const m = x.length, n = y.length;
    if (!m) return n;
    if (!n) return m;
    let prev = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  function suggestOf(name, known) {
    const n = String(name || '');
    if (!n) return '';
    for (const k of (known || [])) {
      if (k === n) return k;
      if (k.indexOf(n) === 0 || n.indexOf(k) === 0) return k;   // 前缀关系：少打/多打了尾巴
    }
    let best = '', bestD = 99;
    for (const k of (known || [])) {
      if (Math.abs(k.length - n.length) > 1) continue;          // 差太多就不猜，免得指错
      const d = dist(n, k);
      if (d < bestD) { bestD = d; best = k; }
    }
    return bestD <= 1 ? best : '';
  }

  /** 已配字段的**完整取值规格**（`fetchLabels` 解析结果，按 label 归一后索引）。
   *  用来回答"这个字段到底能不能给出文字值"——`knownOf` 只给名字，回答不了。 */
  function specsOf(raw) {
    const m = new Map();
    const F = KH.Fetch;
    if (!F || typeof F.parseLabels !== 'function') return m;
    try {
      for (const it of (F.parseLabels(raw) || [])) {
        if (!it || !it.label) continue;
        const k = norm(it.label);
        if (k && !m.has(k)) m.set(k, it);
      }
    } catch (e) { /* 解析失败就当没有规格：只少报一种提示，不影响判定 */ }
    return m;
  }

  /** 这个字段的规格能不能产出**文字**：`''` = 能；否则是原因码。
   *  · `image-only`：`#图` / `#仅图`，取到的是图片占位符，拿它去比 OCR 文字永远不中；
   *  · `offset-invalid`：位置表达式写坏（`@0` 之类），连格子都定位不到。 */
  function textLessReason(spec) {
    if (!spec) return '';
    if (spec.imgOnly) return 'image-only';
    if (spec.offsetInvalid) return 'offset-invalid';
    return '';
  }

  /** 一条词 → 第一个生效不了的指向，或该条目**自己**取不到文字的问题；没有就 `null`。
   *  与 splitScope 同构：只要有一个 `@字段` 配不上，它后面（更靠左）的那些 `@` 也不再生效，
   *  所以先只报**最靠右**的那个指向问题；全部指向都合法后，再看条目自身的取值方式。 */
  function issueOf(chip, known, opts) {
    const orig = String(chip == null ? '' : chip);
    let s = orig.trim();
    for (;;) {
      const cm = CMP_MARK.exec(s);
      if (cm) { s = s.slice(0, cm.index).trim(); continue; }
      const km = KV_MARK.exec(s);
      if (km) { s = s.slice(0, km.index).trim(); continue; }
      break;
    }
    const list = known || [];
    for (;;) {
      const at = lastTopLevelChar(s, '@');
      if (at < 0) break;
      const m = takeScopeAtEnd(s, list);
      if (m) {
        s = s.slice(0, m.at).trim();
        continue;
      }
      const name = s.slice(at + 1).trim();
      /* `@0` / `@2` 是「取哪一格」的位置后缀，不是指向 —— 交给 `parseLabelSpec` 去判坏没坏，
       * 别当字段名剥掉（否则 `开发者@0` 会被误报成「不是已配的字段」）。 */
      if (/^\d+$/.test(name)) break;
      return {
        chip: orig,
        name: name,
        kind: SUFFIX_RE.test(name) ? 'suffix' : 'unknown',
        suggest: suggestOf(name, list)
      };
    }
    /* 【2.0.10 需求① · 用户纠正（原话）】「图片动态词指向这个字段是看这个指向字段图片 ocr 结果
     * 里面有没有命中图片动态词，和指向的字段是不是图片不冲突。你要判断也应该判断配的图片动态词
     * 本身是不是纯图无文字，他才是需要抓取到文本内容的。」
     * 所以 `@指向` 只回答"去哪张图上找"，指向字段取图不取文字**不影响**这条判据；
     * 真正会"永远比不中"的是**条目自己**的取值方式（`开发者#图` / `@0`）—— 判它。
     * `specs` 形参已不再使用，保留只为兼容既有调用点（`scopeIssues` 不再转发）。 */
    if (!opts || !opts.needText || !s) return null;
    const F = KH.Fetch;
    let spec = null;
    try { spec = (F && typeof F.parseLabelSpec === 'function') ? F.parseLabelSpec(s) : null; } catch (e) { spec = null; }
    const why = textLessReason(spec);
    if (!why) return null;
    return {
      chip: orig,
      name: (spec && spec.label) || s,
      kind: 'noText',
      reason: why,
      suggest: ''
    };
  }

  /**
   * 诊断一批词（`|` 分隔或数组）。
   * @param {string|string[]} raw 词串
   * @param {string[]} known 已配的抓取字段裸名（调用方给；不给自己从 `KH.Fetch` 推）
   * @param {{needText?:boolean}} [opts] `needText` = 这些条目要被拿来比文字
   *        （此时按**条目自身**的后缀判 `#图` / `@0`，不看指向字段的规格 —— 见 `issueOf`）
   * @returns {Array<{chip:string,name:string,kind:'unknown'|'suffix'|'noText',reason?:string,suggest:string}>}
   */
  function scopeIssues(raw, known, opts) {
    const list = Array.isArray(raw) ? raw : splitTop(raw, '|｜\n');
    const out = [];
    for (const chip of list) {
      if (!String(chip == null ? '' : chip).trim()) continue;
      const bad = issueOf(chip, known, opts);
      if (bad) out.push(bad);
    }
    return out;
  }

  /** 一条关键词配置 → 两个指向字段的问题（`imgOcrKeyword` / `imgOcrNeed`），带 `field` 归属。
   *  只有 `imgOcrNeed`（拿字段值当判据）需要 `needText`：它检查的是条目自身是否 `#图`/`@0`；
   *  图片命中词那边作用域只按字段名生效，报这一条就是误报。 */
  function scopeIssuesOf(meta, known) {
    const m = meta || {};
    const kn = known || knownOf(m.fetchLabels);
    const out = [];
    for (const field of ['imgOcrKeyword', 'imgOcrNeed']) {
      const opts = { needText: field === 'imgOcrNeed' };
      for (const it of scopeIssues(m[field], kn, opts)) out.push(Object.assign({ field: field }, it));
    }
    return out;
  }

  KH.Scope = {
    scopeIssues: scopeIssues,
    scopeIssuesOf: scopeIssuesOf,
    splitChip: splitChip,
    splitNeedTokens: splitNeedTokens,
    chipTags: parseChipTags,
    sameField: sameField,
    knownOf: knownOf,
    specsOf: specsOf,
    splitTop: splitTop
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
