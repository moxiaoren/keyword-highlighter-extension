/* ============================================================================
 * src/core/text-norm.js · 文本比较口径（**全工程唯一实现**）
 * ----------------------------------------------------------------------------
 * 为什么要有这个模块（2.0.8.18 需求①）：
 *   「图片命中词 / 图片动态词」这条线上，同一个问题在四个地方各判了一次，四处口径互不相同：
 *     · `ImgOcr.judgeInfo()`      原文剔空白 + 小写后 `indexOf`（子串存在性，无边界）
 *     · `ImportantNote` 的 `ocrFieldHit()`   动态值**全齐**才算命中（AND）
 *     · `ImportantNote` 的 `ocrExtraRows()`  有**任一**命中就进表（OR）
 *     · `ImportantNote` 的 `decorateMerge()` 按字段名 `textContent` **精确**回表取第二个值
 *   于是同一个「图上到底有没有这个值」的判定，在面板、进表、合并三处给出三种答案
 *   （最典型：OCR 把 `abc1234` 读成 `ａｂｃ１２３４` ⇒ 面板说不命中，进表却出了一行）。
 *
 * 本模块只做一件事：把「怎么算同一个值」写成纯函数，谁要判等谁调这里，不许再各写一份。
 * 三条纪律（改这里之前先读）：
 *   ① **归一化只用于比较，不覆盖展示原值**。RFC 8264 §12 明说文本变换"rarely reversible"，
 *      大小写折叠会丢信息（`StPeter` → `stpeter`）。所以本模块的返回值只进判据，不许回写配置/笔记。
 *   ② **只做"格式差异"**：空白、全半角、零宽字符、大小写，以及**中英文标点的 1:1 折叠**
 *      （2026-11-12 需求③：`a，b` 与 `a,b` 要算同一个词）。标点折叠只做**单字符→单字符**
 *      的查表（`，`→`,`、`「`→`"`），绝不合并/删除字符，所以区间映射照旧精确。
 *      **不做**去标点、不做 NFKC（NFKC 会改长度：`①`→`1`、`ﬁ`→`fi`，长度一变就无法把命中
 *      区间映射回原文，面板的词块与"复制整句"会整片错位；UAX #15 自己也警告 KC/KD
 *      "must not be blindly applied"）。
 *   ③ **逐级归并**：`verdict()` 必须说清是"第几级折出来的相等"（fold-ws / fold-width / …），
 *      面板才能把「因为全半角才凑上」如实告诉用户，而不是笼统地说"一致"。
 * ========================================================================= */
(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  /** 空白：`\s` 之外还要认全角空格 `\u3000`（中文排版里最常见的那一个） */
  const WHITE = /[\s\u3000]/;
  const WHITE_ALL = /[\s\u3000]+/g;
  /** 零宽字符：OCR 引擎/复制粘贴会在词中间塞这些，肉眼不可见却让 `indexOf` 失败 */
  const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/;
  /** 纯 ASCII 字母数字：只有这类值需要"边界"约束（中文没有词边界可言） */
  const ASCII_WORD = /^[a-z0-9]+$/;
  const WORD_CHAR = /[a-z0-9]/;

  /** 小于这个长度的纯 ASCII 值不参与**相等判定**（`12`、`abc` 当判据只会制造假冲突） */
  const MIN_ASCII_LEN = 4;
  /** 小于这个长度的值连"存在性"都不判（图上"1"/"是"到处都是） */
  const MIN_ANY_LEN = 2;

  /** 单个字符的全角→半角（1:1，长度不变，所以区间映射不会错位） */
  function foldWidthChar(c) {
    const code = c.charCodeAt(0);
    if (code === 0x3000) return ' ';
    if (code >= 0xFF01 && code <= 0xFF5E) return String.fromCharCode(code - 0xFEE0);
    return c;
  }

  /**
   * 中英文标点 1:1 折叠表（全角 ASCII 标点已经被 `foldWidthChar` 折过了，这里只补 CJK 专有标点）。
   * 纪律：**一个字符换一个字符**，不合并（`……` 不能换成 `...`）、不删除 —— 否则
   * `foldTo().spans` 就映射不回原文，命中块会画到别的字上。
   */
  const PUNCT_MAP = {
    '。': '.', '、': ',', '；': ';', '：': ':', '？': '?', '！': '!',
    '「': '"', '」': '"', '『': '"', '』': '"', '“': '"', '”': '"', '‘': "'", '’': "'",
    '【': '[', '】': ']', '《': '(', '》': ')', '〈': '(', '〉': ')', '〔': '[', '〕': ']',
    '<': '(', '>': ')',
    '—': '-', '–': '-', '·': '.'
  };

  /* 先折全半角再查标点表：折叠档是逐级独立的，若这里不先折宽度，`（南京）` 与
   * OCR 误识的 `《南京》` 会分别停在「（」和「(」上，被判成 conflict。 */
  function foldPunctChar(c) { const w = foldWidthChar(c); return PUNCT_MAP[w] || w; }

  /** 逐字符的最终折叠（全半角 → 中英标点），返回单个字符 */
  function foldChar(c) { return foldPunctChar(foldWidthChar(c)); }

  /**
   * 段落边界哨兵：**空行**（两个换行之间没有别的非空白字符）是真正的另起一段，
   * 比对时不许跨过去（2026-11-12 需求③：「原本就是另起一段的不需要忽略」）。
   * 单个换行只是 OCR 检测框切行留下的版面痕迹，照旧丢掉。
   * 用 `\u0001` 而不是 `\n`：它不会被 `WHITE` 吃掉，也不会和用户文本里的任何字符撞车。
   */
  const PARA_BREAK = '\u0001';

  function isNl(c) { return c === '\n' || c === '\r'; }

  function stripWs(s) { return String(s == null ? '' : s).replace(WHITE_ALL, ''); }

  function foldWidth(s) {
    const src = String(s == null ? '' : s);
    let out = '';
    for (let i = 0; i < src.length; i += 1) out += foldWidthChar(src.charAt(i));
    return out;
  }

  function foldPunct(s) {
    const src = String(s == null ? '' : s);
    let out = '';
    for (let i = 0; i < src.length; i += 1) out += foldPunctChar(src.charAt(i));
    return out;
  }

  function stripZero(s) { return String(s == null ? '' : s).replace(ZERO_WIDTH, ''); }

/**
 * 去掉括号补充说明：「某某公司（松江报社）」→「某某公司」。全角/半角括号都认。
 *
 * ⚠️ 匹配专用：它**会改变长度**，所以只能进判据，不许回写配置，也不许拿去映射命中区间
 * （`foldTo().spans` 是按逐字符记账的，删了字就映射不回去）。
 */
function coreOf(s) {
  return String(s == null ? '' : s).replace(/[（(][^）)]*[）)]/g, '');
}

/** 去掉行政区划单字（省/市/区/县）：同一家单位常一个写全称、一个写简称。同样只用于匹配。 */
function stripAdmin(s) {
  return String(s == null ? '' : s).replace(/[省市区县]/g, '');
}

/**
 * 正文形：`keyOf` 之后**去掉段落哨兵**，把折行拼成一串。
 * 为什么不能在 `keyOf` 上直接 `indexOf`：「在正文里找子串」的场景（隐私政策校验）要能跨行命中，
 * 而 `keyOf` 会在空行处插 `\u0001`，跨段子串就永远找不到。
 */
function flatOf(s) {
  return keyOf(s).replace(/\u0001/g, '');
}

/**
 * 在 `hay` 里找一个与 `needle` **等长、只差 1 个字符**的窗口；找不到返回 -1。
 * 用途：卡片上的值被 OCR/录入认错了一个字，正文里其实是另一个字。
 */
function nearAt(hay, needle) {
  const h = String(hay == null ? '' : hay);
  const n = String(needle == null ? '' : needle);
  if (!n || h.length < n.length) return -1;
  for (let i = 0; i + n.length <= h.length; i += 1) {
    let diff = 0;
    for (let j = 0; j < n.length; j += 1) {
      if (h.charCodeAt(i + j) !== n.charCodeAt(j)) {
        diff += 1;
        if (diff > 1) break;
      }
    }
    if (diff === 1) return i;
  }
  return -1;
}

/** `near` 只对「够长、夹着够多汉字、不是纯数字」的值开放：短词差一个字就是另一家了。 */
function nearOk(k) {
  if (k.length < 6 || k.length > 40) return false;
  if (/^[0-9]+$/.test(k)) return false;
  const han = k.match(/[\u4e00-\u9fa5]/g);
  return !!han && han.length >= 4;
}

  /**
   * 全量折叠 + **区间映射**：输出第 i 个字符来自原文的 `[starts[i], ends[i])`（Int32Array）。
   *
   * 为什么不直接 `String.replace()`：命中块要画在**原文**里（`OcrCopy.sentenceOf` 在原文上
   * `indexOf`），而折叠会删字符（空白/零宽）甚至加字符（`İ`.toLowerCase() 是两码）。
   * 逐字符记账是唯一不会错位的做法；这也正是本模块**不许**引入 NFKC 的原因（NFKC 的映射表
   * 不是逐字符可记账的）。
   *
   * 【性能】区间用两条 Int32Array 而不是「每字符一个小数组」：200k 字的 OCR 文本
   * 后者要分配 20 万个小数组（几 MB 垃圾 + GC 停顿），前者只占 1.6MB 且 GC 不扫描。
   * 快路径直接按字符码判 ASCII 可打印字符与常用 CJK：它们都不需要折叠，避免逐字符
   * 跑正则与函数调用（30×10MB 浸泡时折叠本身曾是主线程热点之一）。
   */
  function foldCompute(text) {
    const src = String(text == null ? '' : text);
    let out = '';
    const starts = [];
    const ends = [];
    for (let i = 0; i < src.length; i += 1) {
      const c = src.charAt(i);
      const code = src.charCodeAt(i);
      /* 快路径：ASCII 可打印字符（除会折成括号的 < >）与常用 CJK 汉字折叠后不变 */
      if (code > 0x20 && code < 0x7f && code !== 0x3c && code !== 0x3e) {
        out += (code >= 0x41 && code <= 0x5a) ? String.fromCharCode(code + 32) : c;
        starts.push(i);
        ends.push(i + 1);
        continue;
      }
      if (code >= 0x4e00 && code <= 0x9fff) {
        out += c;
        starts.push(i);
        ends.push(i + 1);
        continue;
      }
      /* 换行：单个换行 = 版面折行（丢掉）；空行 = 真段落边界（插哨兵，不许跨段命中） */
      if (isNl(c)) {
        let j = i + 1;
        if (c === '\r' && src.charAt(j) === '\n') j += 1;
        let k = j;
        while (k < src.length) {
          const d = src.charAt(k);
          if (isNl(d)) break;
          if (!WHITE.test(d) && !ZERO_WIDTH.test(d)) break;
          k += 1;
        }
        if (k < src.length && isNl(src.charAt(k))) {
          let end = k + 1;
          if (src.charAt(k) === '\r' && src.charAt(end) === '\n') end += 1;
          out += PARA_BREAK;
          starts.push(i);
          ends.push(end);
          i = end - 1;
        }
        continue;
      }
      if (WHITE.test(c)) continue;
      if (ZERO_WIDTH.test(c)) continue;
      const low = foldChar(c).toLowerCase();
      for (let k = 0; k < low.length; k += 1) {
        out += low.charAt(k);
        starts.push(i);
        ends.push(i + 1);
      }
    }
    return { text: out, starts: Int32Array.from(starts), ends: Int32Array.from(ends) };
  }

  /* 折叠结果的有界 LRU：`findInText/findAllInText` 会对同一段识别文本按「每个词、每个候选值」
   * 反复查找；旧实现每次调用都把 20 万字全文重折一遍（30 份 PDF 时主线程成片长任务）。
   * 预算按折叠后字符数计（1 字 ≈ 8B 区间 + 2B 文本）：60 万字 ≈ 6MB，超过按最旧淘汰；
   * 单条超预算时至少保留这一条（当前正在查的文本）。`keyOf` 不走缓存，避免短词把长文本挤掉。 */
  const FOLD_CACHE_MAX_CHARS = 600000;
  const FOLD_CACHE_MAX_ENTRIES = 8;
  const foldCache = new Map();
  function foldTo(text) {
    const raw = String(text == null ? '' : text);
    const hit = foldCache.get(raw);
    if (hit) {
      foldCache.delete(raw);
      foldCache.set(raw, hit);
      return hit;
    }
    const rec = foldCompute(raw);
    foldCache.set(raw, rec);
    let chars = 0;
    for (const r of foldCache.values()) chars += r.text.length;
    while (foldCache.size > 1 && (foldCache.size > FOLD_CACHE_MAX_ENTRIES || chars > FOLD_CACHE_MAX_CHARS)) {
      const k = foldCache.keys().next().value;
      const v = foldCache.get(k);
      foldCache.delete(k);
      chars -= v.text.length;
    }
    return rec;
  }

  /** 全量规范形（L1 去空白 + L2 全半角 + L3 中英标点 + L4 去零宽 + L5 小写）—— 只用于判等/去重 */
  function keyOf(s) {
    /* 首尾的空行不改变"这是同一个值"，只有夹在两个值中间的段边界才有语义 */
    return foldCompute(s).text.replace(/^\u0001+|\u0001+$/g, '');
  }

  /**
   * 「这个值太短，不足以当判据」。
   * 判据只区分两类：非 ASCII（中文/混排，2 个字就有意义）与纯 ASCII 字母数字（4 位起步）。
   * 用户现场 S3：抓取值 `12` 命中图上 `2024-12-31` —— 只有长度下限能挡住它，
   * 边界约束挡不住（`-12-` 两侧都不是字母数字，照样算"完整词"）。
   */
  function isWeak(s) {
    const k = keyOf(s);
    if (k.length < MIN_ANY_LEN) return true;
    if (ASCII_WORD.test(k) && k.length < MIN_ASCII_LEN) return true;
    return false;
  }

  /** 全半角/大小写等都不改语义的字符集里，前后必须是"非字母数字"才算一个完整词 */
  function hasBoundary(hay, at, len) {
    const before = at > 0 ? hay.charAt(at - 1) : '';
    const after = at + len < hay.length ? hay.charAt(at + len) : '';
    if (before && WORD_CHAR.test(before)) return false;
    if (after && WORD_CHAR.test(after)) return false;
    return true;
  }

  /**
   * 在 `text` 里找 `needle`（唯一查找实现）。
   *
   * @param {string} text 识别文本/抓取值
   * @param {string} needle 要找的值
   * @param {{boundary?:boolean, minLen?:number, allowWeak?:boolean}} [opts]
   *   `boundary` 默认 **true**：纯 ASCII 判据必须左右是词边界（`abc1234` 不许命中 `abc12345`）；
   *   `allowWeak` 默认 false：太短的值直接返回 null（调用方据此记为"判据不可用"，不是"没命中"）。
   * @returns {{start:number, end:number, text:string, key:string}|null} 区间是**原文**下标
   */
  function findInText(text, needle, opts) {
    const o = opts || {};
    const raw = String(text == null ? '' : text);
    const key = keyOf(needle);
    if (!key) return null;
    if (!o.allowWeak && isWeak(key)) return null;
    const minLen = (o.minLen == null) ? 0 : o.minLen;
    if (minLen && key.length < minLen) return null;
    const folded = foldTo(raw);
    const wantBoundary = o.boundary !== false && ASCII_WORD.test(key);
    let from = 0;
    for (;;) {
      const at = folded.text.indexOf(key, from);
      if (at < 0) return null;
      if (!wantBoundary || hasBoundary(folded.text, at, key.length)) {
        const s = folded.starts[at];
        const e = folded.ends[at + key.length - 1];
        /* 映射不到（理论上不会）就如实返回 null：宁可少画一个词块，也不许猜一个区间 */
        if (s === undefined || e === undefined) return null;
        return { start: s, end: e, text: raw.slice(s, e), key: key };
      }
      from = at + 1;
    }
  }

  function contains(text, needle, opts) { return !!findInText(text, needle, opts); }

  /**
   * 在 `text` 里找出 `needle` 的**全部**不重叠区间（与 `findInText` 同一套口径与区间映射）。
   *
   * 为什么单独有这个入口：高亮要给一段长 OCR 文本标出每个命中词，旧写法是反复
   * `findInText(full.slice(off), …)` —— 每找一个都要把剩余文本整段重折一遍，长文本 + 多词是
   * O(词数 × 文本长度²)。这里只折一次，之后在折叠串上向后推进，结果与逐个 `findInText` 等价。
   * 加上"跨单元格"的命中（表格布局把一行拆成多个 td）也靠它一次算清，不再逐格各找一遍。
   * @param {string} text
   * @param {string} needle
   * @param {{boundary?:boolean, minLen?:number, allowWeak?:boolean}} [opts] 同 findInText
   * @returns {Array<{start:number, end:number, text:string, key:string}>}
   */
  function findAllInText(text, needle, opts) {
    const o = opts || {};
    const raw = String(text == null ? '' : text);
    const key = keyOf(needle);
    if (!key) return [];
    if (!o.allowWeak && isWeak(key)) return [];
    const minLen = (o.minLen == null) ? 0 : o.minLen;
    if (minLen && key.length < minLen) return [];
    const folded = foldTo(raw);
    const wantBoundary = o.boundary !== false && ASCII_WORD.test(key);
    const out = [];
    let from = 0;
    for (;;) {
      const at = folded.text.indexOf(key, from);
      if (at < 0) break;
      if (!wantBoundary || hasBoundary(folded.text, at, key.length)) {
        const s = folded.starts[at];
        const e = folded.ends[at + key.length - 1];
        /* 映射不到就跳过这一处（同 findInText：宁可少画一个词块，也不许猜一个区间） */
        if (s !== undefined && e !== undefined && e > s) {
          out.push({ start: s, end: e, text: raw.slice(s, e), key: key });
          from = at + key.length;
          continue;
        }
      }
      from = at + 1;
    }
    return out;
  }

  /**
   * 两个值"像不像同一个东西"，并说清是**哪一级**折出来的相等。
   *
   * 返回（顺序 = 从强到弱，面板文案按这个顺序解释）：
   *   `same`       原样（去首尾空白）就一样
   *   `fold-ws`    只差空白（OCR 字距/换行造成的）
   *   `fold-width` 只差全半角（`ａｂｃ` vs `abc`）
   *   `fold-punct` 只差中英文标点（`a，b` vs `a,b`）
   *   `fold-zero`  只差零宽字符
   *   `fold-case`  只差大小写
   *   `weak`       有一侧太短，**不该**参与相等判定（不是"不一致"，别报冲突）
   *   `only-a` / `only-b`  有一侧是空的
   *   `conflict`   以上都不成立 = 真的不一样
   *
   * 可选开关（默认全关，老调用方的结论逐字不变）——用于「同一家单位写法不同」「认错一个字」这两类：
   *   `{core:true}`  → `fold-core`  只差括号补充说明（`某某（松江）公司` ↔ `某某公司`）
   *   `{admin:true}` → `fold-admin` 去掉省/市/区/县后相等，且剩余 ≥6 字
   *   `{near:true}`  → `near`       等长且只差 1 个字（长度 6–40、汉字 ≥4、非纯数字）
   * 之所以放在 `verdict` 里而不是各消费方自己写：这类差异属于「是不是同一个值」的下游判断，
   * 必须能说清是第几级折出来的，面板文案才解释得清。
   */
  function verdict(a, b, opts) {
    const o = opts || {};
    const A = String(a == null ? '' : a);
    const B = String(b == null ? '' : b);
    const ka = keyOf(A);
    const kb = keyOf(B);
    if (!ka && !kb) return 'none';
    if (!ka) return 'only-b';
    if (!kb) return 'only-a';
    if (A.trim() === B.trim()) return 'same';
    if (isWeak(ka) || isWeak(kb)) return 'weak';
    const steps = [
      ['fold-ws', (s) => stripWs(s)],
      ['fold-width', (s) => foldWidth(stripWs(s))],
      ['fold-punct', (s) => foldPunct(stripWs(s))],
      ['fold-zero', (s) => stripZero(foldWidth(stripWs(s)))],
      ['fold-case', (s) => stripZero(foldWidth(stripWs(s))).toLowerCase()]
    ];
    for (let i = 0; i < steps.length; i += 1) {
      if (steps[i][1](A) === steps[i][1](B)) return steps[i][0];
    }
    if (o.core) {
      const ca = keyOf(coreOf(A));
      const cb = keyOf(coreOf(B));
      if (ca && cb && ca === cb) return 'fold-core';
    }
    if (o.admin) {
      const aa = stripAdmin(ka);
      const ab = stripAdmin(kb);
      if (aa.length >= 6 && aa === ab) return 'fold-admin';
    }
    if (o.near && nearOk(ka) && nearOk(kb) && nearAt(ka, kb) >= 0) return 'near';
    return 'conflict';
  }

  /** 是不是"可以认为相等"（含折叠出来的相等；`weak` 不算 —— 判不了就不下结论） */
  function equal(a, b, opts) {
    const v = verdict(a, b, opts);
    return v === 'same' || v === 'fold-ws' || v === 'fold-width' || v === 'fold-punct'
      || v === 'fold-zero' || v === 'fold-case' || v === 'fold-core' || v === 'fold-admin' || v === 'near';
  }

  KH.TextNorm = {
    /** 常量（诊断/单测读，不要在别处再造一份） */
    MIN_ASCII_LEN: MIN_ASCII_LEN,
    MIN_ANY_LEN: MIN_ANY_LEN,
    PARA_BREAK: PARA_BREAK,
    keyOf: keyOf,
    foldTo: foldTo,
    foldWidth: foldWidth,
    foldWidthChar: foldWidthChar,
    foldPunct: foldPunct,
    foldPunctChar: foldPunctChar,
    stripWs: stripWs,
    stripZero: stripZero,
    coreOf: coreOf,
    stripAdmin: stripAdmin,
    flatOf: flatOf,
    nearAt: nearAt,
    nearOk: nearOk,
    isWeak: isWeak,
    hasBoundary: hasBoundary,
    findInText: findInText,
    findAllInText: findAllInText,
    contains: contains,
    verdict: verdict,
    equal: equal
  };
})();
