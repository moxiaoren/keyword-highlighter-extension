/* ============================================================================
 * offscreen/pdf-text.js · PDF 文本抽取（纯函数：不碰 DOM、不碰 chrome*、不联网）
 * ----------------------------------------------------------------------------
 * 为什么要有这个文件：
 *   网页里的 PDF 是 <embed>/<iframe> 里的插件画布，content script 只能拿到那个
 *   <embed> 标签，DOM 里一个字都没有 —— "这份 PDF 里有没有关键词"没法用
 *   textContent 判。仓库是零构建零依赖，引不进 pdf.js（几 MB + 构建链），
 *   所以这里自己把字节解开，只做"抽文本"这一件事：不排版、不渲染、不解密。
 *
 * 刻意不做的（都为省体积；哪天要了再补，别指望现在有）：
 *   · 解 FlateDecode / LZWDecode / ASCIIHexDecode / ASCII85Decode / RunLengthDecode；
 *     DCT / JPX（图片流）一律跳过并记 warning
 *   · 只认 ToUnicode；没有它的字体：CID 字体（Type0/Identity-H）整段跳过（硬解必乱码），
 *     简单字体按 latin1 只保留可读区间（2.0.19.21 · 用户 m11600）
 *   · 不处理加密 PDF（/Encrypt 只报 warning 后按明文硬解）
 *   · 版式信息全丢，坐标只用来判"这一行结束没有"
 * ========================================================================= */
(function () {
  'use strict';

  const ROOT = (typeof globalThis !== 'undefined') ? globalThis : self;
  const NS = ROOT.KHPdfText = (ROOT.KHPdfText || {});

  /* ---------------------------------------------------------------- 字节层 */

  /** PDF 的空白符（规范 7.2.2：0 9 10 12 13 32）。 */
  const WS = new Uint8Array(256);
  [0, 9, 10, 12, 13, 32].forEach(function (c) { WS[c] = 1; });
  function isWs(c) { return c < 256 && WS[c] === 1; }

  /* 整个文件读成 latin1 字符串：一个字符 == 一个字节，**字符串下标就是字节偏移**。
   * 后面所有字典解析都在这个串上做；流内容一律按偏移从原始 Uint8Array 切，
   * 绝不把 latin1 串再转回字节（那样中文 CMap 就毁了）。分块拼是因为
   * String.fromCharCode.apply 的参数个数有上限（长 PDF 会直接 RangeError）。 */
  function bytesToLatin1(u8) {
    let out = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < u8.length; i += CHUNK) {
      out += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    }
    return out;
  }

  /** 十六进制串 → latin1 串（保留字节值，长度减半）。 */
  function hexToLatin1(hex) {
    let s = '';
    for (let i = 0; i + 1 < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
    return s;
  }

  /* ---------------------------------------------------------------- 值解析 */
  /* 轻量递归下降：只认 PDF 里真会出现的那几种值形态。每个值都是 {t, v}：
   * dict / arr / name / num / ref / s(字符串) / bool / null / kw(裸关键字)。
   * 不追求完整语法 —— 遇到坏字节就抛，调用方吞掉并记 warning。 */

  function skipWs(s, i) {
    const n = s.length;
    for (;;) {
      if (i >= n) return i;
      const c = s.charCodeAt(i);
      if (isWs(c)) { i++; continue; }
      if (c === 37) {                                  /* % 注释到行尾 */
        while (i < n) { const d = s.charCodeAt(i); if (d === 10 || d === 13) break; i++; }
        continue;
      }
      return i;
    }
  }

  function isDelim(c) {
    return c === 47 || c === 40 || c === 41 || c === 60 || c === 62 ||
      c === 91 || c === 93 || c === 123 || c === 125 || c === 37;
  }

  function readName(s, i) {
    let out = '';
    i++;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (isWs(c) || isDelim(c)) break;
      if (c === 35 && i + 2 < s.length) {              /* #XX 名字转义 */
        const hex = s.substr(i + 1, 2);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 3; continue; }
      }
      out += s.charAt(i);
      i++;
    }
    return { v: out, i: i };
  }

  /** `\n \r \t \b \f` 这一族：名字符 → 转义后的字符。 */
  const ESC = { 110: '\n', 114: '\r', 116: '\t', 98: '\b', 102: '\f' };

  /** `( ... )` 字面串：支持 \( \) \\ 转义族、\(\) 嵌套、\ddd 八进制、续行。 */
  function readLiteral(s, i) {
    let out = '';
    let depth = 0;
    i++;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c === 92) {
        const d = s.charCodeAt(i + 1);
        if (ESC[d] !== undefined) { out += ESC[d]; i += 2; continue; }
        if (d === 40 || d === 41 || d === 92) { out += String.fromCharCode(d); i += 2; continue; }
        if (d === 10) { i += 2; continue; }            /* 续行：反斜杠+LF 一起吞 */
        if (d === 13) { i += (s.charCodeAt(i + 2) === 10 ? 3 : 2); continue; }
        if (d >= 48 && d <= 55) {
          let oct = '';
          let k = i + 1;
          while (k < s.length && oct.length < 3 && s.charCodeAt(k) >= 48 && s.charCodeAt(k) <= 55) { oct += s.charAt(k); k++; }
          out += String.fromCharCode(parseInt(oct, 8) & 255);
          i = k;
          continue;
        }
        i++;                                            /* 未知转义：丢反斜杠留字符 */
        continue;
      }
      if (c === 40) { depth++; out += '('; i++; continue; }
      if (c === 41) {
        if (depth === 0) { i++; break; }
        depth--;
        out += ')';
        i++;
        continue;
      }
      out += s.charAt(i);
      i++;
    }
    return { v: out, i: i };
  }

  function readHexStr(s, i) {
    let hex = '';
    i++;
    while (i < s.length) {
      const ch = s.charAt(i);
      if (ch === '>') { i++; break; }
      if (/[0-9a-fA-F]/.test(ch)) hex += ch;
      i++;
    }
    if (hex.length % 2) hex += '0';                     /* 规范：奇数位右补 0 */
    return { v: hexToLatin1(hex), i: i };
  }

  /* `12 0 R` 的尾随检测：必须**粘在当前位置**匹配（sticky）。
   * 用 g 会往后搜到文件末尾，把下一个对象里的 `/Root 1 0 R` 当成自己的孩子 —
   * 实机症状就是 `/Length 42` 被解析成"引用后面某个对象的 0 R"，流从此找不到。 */
  const REF_TAIL = /\s+([0-9]+)\s+R(?![A-Za-z0-9])/y;

  /* 【解析加固】坏文件可以写出嵌套上万层的数组/字典：递归解析会直接栈溢出，
   * 或让解析器在畸形输入上反复兜底。给嵌套深度一个上限，超了按坏对象处理（抛错由上层记 warning）。 */
  const MAX_NESTING = 24;

  function parseValue(s, i, depth) {
    depth = depth || 0;
    if (depth > MAX_NESTING) throw new Error('nesting too deep');
    i = skipWs(s, i);
    if (i >= s.length) throw new Error('unexpected eof');
    const c = s.charCodeAt(i);
    if (c === 60) {
      if (s.charCodeAt(i + 1) === 60) return parseDict(s, i, depth + 1);
      const r = readHexStr(s, i);
      return { v: { t: 's', v: r.v }, i: r.i };
    }
    if (c === 40) { const r = readLiteral(s, i); return { v: { t: 's', v: r.v }, i: r.i }; }
    if (c === 91) return parseArray(s, i, depth + 1);
    if (c === 47) { const r = readName(s, i); return { v: { t: 'name', v: r.v }, i: r.i }; }
    if (c === 93 || c === 62) throw new Error('unexpected closer');

    const start = i;
    while (i < s.length) {
      const d = s.charCodeAt(i);
      if (isWs(d) || isDelim(d)) break;
      i++;
    }
    const word = s.slice(start, i);
    if (!word) throw new Error('empty token');

    if (/^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/.test(word)) {
      const num = parseFloat(word);
      REF_TAIL.lastIndex = i;
      const r = REF_TAIL.exec(s);
      if (r) return { v: { t: 'ref', num: num, gen: parseInt(r[1], 10) }, i: i + r[0].length };
      return { v: { t: 'num', v: num }, i: i };
    }
    if (word === 'true') return { v: { t: 'bool', v: true }, i: i };
    if (word === 'false') return { v: { t: 'bool', v: false }, i: i };
    if (word === 'null') return { v: { t: 'null' }, i: i };
    return { v: { t: 'kw', v: word }, i: i };
  }

  function parseDict(s, i, depth) {
    const out = Object.create(null);
    i += 2;
    for (;;) {
      i = skipWs(s, i);
      if (i >= s.length) break;
      if (s.charCodeAt(i) === 62 && s.charCodeAt(i + 1) === 62) { i += 2; break; }
      if (s.charCodeAt(i) !== 47) {                     /* 坏字典：跳一个值保命，别原地打转 */
        const bad = parseValue(s, i, (depth || 0) + 1);
        i = bad.i;
        continue;
      }
      const k = readName(s, i);
      const v = parseValue(s, k.i, (depth || 0) + 1);
      out[k.v] = v.v;
      i = v.i;
    }
    return { v: { t: 'dict', v: out }, i: i };
  }

  function parseArray(s, i, depth) {
    const arr = [];
    i++;
    for (;;) {
      i = skipWs(s, i);
      if (i >= s.length) break;
      if (s.charCodeAt(i) === 93) { i++; break; }
      const r = parseValue(s, i, (depth || 0) + 1);
      arr.push(r.v);
      i = r.i;
    }
    return { v: { t: 'arr', v: arr }, i: i };
  }

  function dv(val, key) { return (val && val.t === 'dict') ? val.v[key] : undefined; }
  function isName(val, want) { return !!val && val.t === 'name' && val.v === want; }
  function numOf(val) { return (val && val.t === 'num') ? val.v : undefined; }

  /** 追一次引用链（防环：最多 16 跳）。 */
  function deref(objs, val) {
    let guard = 0;
    while (val && val.t === 'ref' && guard++ < 16) {
      const o = objs.get(val.num);
      val = o ? o.val : null;
    }
    return val || null;
  }

  /* ---------------------------------------------------------------- 解压 */

  async function inflateBytes(bytes) {
    const tryFmt = async function (fmt) {
      const ds = new DecompressionStream(fmt);
      const piped = new Blob([bytes]).stream().pipeThrough(ds);
      const buf = await new Response(piped).arrayBuffer();
      return new Uint8Array(buf);
    };
    try { return await tryFmt('deflate'); } catch (e) { /* 落到裸 deflate */ }
    /* 有些生成器把裸 deflate 当成 FlateDecode 写（少了 zlib 头）：规范说该是可选的，
     * 实机遇过不少，所以无条件再试一次 deflate-raw —— 不写自己的 inflate。 */
    return await tryFmt('deflate-raw');
  }

  /* ---------------------------------------------------------------- 对象扫描 */

  /* 找所有 `N G obj`，逐个解析它的值；遇到 stream 就**按 /Length 跳到 endstream**，
   * 把正则的下次搜索位置推过去 —— 否则压缩流里的随机字节会被当成 `5 0 obj`，
   * 整份文档的对象表就乱了。 */
  function scanObjects(src) {
    const objs = new Map();
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const num = parseInt(m[1], 10);
      let val, i;
      try { const r = parseValue(src, m.index + m[0].length); val = r.v; i = r.i; } catch (e) { continue; }
      let stream = null;
      let tight = false;
      const j = skipWs(src, i);
      if (src.substr(j, 6) === 'stream') {
        let k = j + 6;
        if (src.charCodeAt(k) === 13) k++;
        if (src.charCodeAt(k) === 10) k++;
        const start = k;
        const declared = numOf(dv(val, 'Length'));
        let len = -1;
        if (typeof declared === 'number' && declared >= 0 && start + declared <= src.length &&
            src.substr(skipWs(src, start + declared), 9) === 'endstream') len = declared;
        if (len < 0) {                                  /* /Length 是间接引用或写错：退回找关键字 */
          const e = src.indexOf('endstream', start);
          len = e < 0 ? Math.max(0, src.length - start) : Math.max(0, e - start);
          /* 只去掉**一个**换行序列。以前这里是 while 循环，会把数据末尾恰好是 0x0A
           * 的那个字节也当分隔符删掉 —— w3c 的 dummy.pdf 就是这样：129 字节少 1 字节，
           * zlib 报 "unexpected end of file"，整页一个字都抽不出来。 */
          if (len > 0) {
            const last = src.charCodeAt(start + len - 1);
            if (last === 10) { len--; if (len > 0 && src.charCodeAt(start + len - 1) === 13) len--; }
            else if (last === 13) len--;
          }
        } else {
          tight = true;
        }
        stream = { start: start, len: len };
        re.lastIndex = Math.max(re.lastIndex, start + len);
      }
      objs.set(num, { num: num, val: val, stream: stream, tight: tight });
    }

    /* 第二遍：/Length 写成 `3 0 R` 时，扫到这条流的那一刻还解析不出那个对象
     * （它通常就排在流后面），只能先按 endstream 关键字兜底估长度。现在对象表齐了，
     * 用**声明的精确长度**覆盖 —— 这是唯一可靠的长度来源，兜底估计会错几个字节。 */
    for (const entry of objs.values()) {
      if (!entry.stream || entry.tight) continue;
      const declared = numOf(deref(objs, dv(entry.val, 'Length')));
      if (typeof declared !== 'number' || declared < 0) continue;
      const start = entry.stream.start;
      if (start + declared > src.length) continue;
      const after = skipWs(src, start + declared);
      if (src.substr(after, 9) !== 'endstream') continue;   /* 声明值与实际对不上就别信它 */
      entry.stream.len = declared;
    }
    return objs;
  }

  /* 对象流（/Type /ObjStm）：把一批小对象压进一条流里。里面的对象**不能有流**，
   * 只可能是字典/数组 —— 字体字典最常见的藏身处。只在"没有同号间接对象"时登记，
   * 免得覆盖真正在文件里独立存在的那个（规范也要求间接对象优先）。 */
  async function expandObjectStreams(u8, objs, warn) {
    const added = [];
    for (const entry of Array.from(objs.values())) {
      if (!entry.stream) continue;
      const val = deref(objs, entry.val);
      if (!isName(dv(val, 'Type'), 'ObjStm')) continue;
      let data;
      try { data = await decodeStream(u8, objs, entry, warn); } catch (e) { data = null; }
      if (!data) continue;
      const text = bytesToLatin1(data);
      const n = numOf(dv(val, 'N'));
      const first = numOf(dv(val, 'First'));
      if (typeof n !== 'number' || typeof first !== 'number' || n <= 0 || first < 0) continue;
      const header = text.slice(0, first);
      const pairs = [];
      const hr = /(\d+)\s+(\d+)/g;
      let hm;
      while ((hm = hr.exec(header)) !== null && pairs.length < n) {
        pairs.push({ num: parseInt(hm[1], 10), off: parseInt(hm[2], 10) });
      }
      for (let q = 0; q < pairs.length; q++) {
        try {
          if (!objs.has(pairs[q].num)) added.push([pairs[q].num, { num: pairs[q].num, val: parseValue(text, first + pairs[q].off).v, stream: null }]);
        } catch (e) { /* 单个对象坏了不影响别的 */ }
      }
    }
    for (const kv of added) objs.set(kv[0], kv[1]);
    return added.length;
  }

  /* ---------------------------------------------------------------- 流解码 */

  function filterList(objs, val) {
    const f = dv(val, 'Filter');
    if (!f) return [];
    if (f.t === 'name') return [f.v];
    const arr = deref(objs, f);
    return (arr && arr.t === 'arr') ? arr.v.filter(function (x) { return x.t === 'name'; }).map(function (x) { return x.v; }) : [];
  }

  /* 【2.0.28】除 Flate 外常见的几种无损流过滤器（扫描仪/老排版器产出的 PDF 会用）：
   * 只做纯字节变换，不解图片专用编码（DCT/JPX/CCITT）。 */
  function asciiHexDecode(bytes) {
    const out = [];
    let hi = -1;
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c === 62) break;                              /* > 结束 */
      if (isWs(c)) continue;
      let v = -1;
      if (c >= 48 && c <= 57) v = c - 48;
      else if (c >= 65 && c <= 70) v = c - 55;
      else if (c >= 97 && c <= 102) v = c - 87;
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else { out.push((hi << 4) | v); hi = -1; }
    }
    if (hi >= 0) out.push(hi << 4);
    return Uint8Array.from(out);
  }

  function ascii85Decode(bytes) {
    const out = [];
    let group = [];
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (isWs(c)) continue;
      if (c === 126) break;                             /* ~> 结束 */
      if (c === 122 && group.length === 0) { out.push(0, 0, 0, 0); continue; }
      if (c < 33 || c > 117) continue;
      group.push(c - 33);
      if (group.length === 5) {
        let v = 0;
        for (let k = 0; k < 5; k++) v = v * 85 + group[k];
        out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
        group = [];
      }
    }
    if (group.length > 1) {
      const n = group.length;
      while (group.length < 5) group.push(84);
      let v = 0;
      for (let k = 0; k < 5; k++) v = v * 85 + group[k];
      const four = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
      for (let k = 0; k < n - 1; k++) out.push(four[k]);
    }
    return Uint8Array.from(out);
  }

  function runLengthDecode(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length;) {
      const len = bytes[i++];
      if (len === 128) break;
      if (len < 128) {
        const n = len + 1;
        for (let k = 0; k < n && i < bytes.length; k++) out.push(bytes[i++]);
      } else if (i < bytes.length) {
        const n = 257 - len;
        const b = bytes[i++];
        for (let k = 0; k < n; k++) out.push(b);
      }
    }
    return Uint8Array.from(out);
  }

  function lzwDecode(bytes, earlyChange) {
    const early = earlyChange === 0 ? 0 : 1;
    let bit = 0;
    const read = function (n) {
      let v = 0;
      for (let k = 0; k < n; k++) {
        const bi = bit >> 3;
        if (bi >= bytes.length) return -1;
        v = (v << 1) | ((bytes[bi] >> (7 - (bit & 7))) & 1);
        bit += 1;
      }
      return v;
    };
    const out = [];
    let dict = [];
    const reset = function () {
      dict = [];
      for (let i = 0; i < 256; i++) dict.push([i]);
      dict.push(null, null);
    };
    reset();
    let width = 9;
    let prev = null;
    for (;;) {
      const code = read(width);
      if (code < 0 || code === 257) break;
      if (code === 256) { reset(); width = 9; prev = null; continue; }
      let entry = null;
      if (code < dict.length) entry = dict[code];
      else if (code === dict.length && prev) entry = prev.concat(prev[0]);
      if (!entry) break;
      for (let k = 0; k < entry.length; k++) out.push(entry[k]);
      if (prev) {
        if (dict.length < 4096) dict.push(prev.concat(entry[0]));
        if (dict.length + early === (1 << width) && width < 12) width += 1;
      }
      prev = entry;
    }
    return Uint8Array.from(out);
  }

  async function decodeStream(u8, objs, entry, warn) {
    const bytes = u8.subarray(entry.stream.start, entry.stream.start + entry.stream.len);
    let data = bytes;
    const filters = filterList(objs, entry.val);
    for (let fi = 0; fi < filters.length; fi++) {
      const f = filters[fi];
      if (f === 'FlateDecode' || f === 'Fl') {
        try { data = await inflateBytes(data); }
        catch (e) {
          warn('有一段流解压失败（FlateDecode），该处内容可能缺失');
          return null;
        }
      } else if (f === 'ASCIIHexDecode' || f === 'AHx') {
        data = asciiHexDecode(data);
      } else if (f === 'ASCII85Decode' || f === 'A85') {
        data = ascii85Decode(data);
      } else if (f === 'RunLengthDecode' || f === 'RL') {
        data = runLengthDecode(data);
      } else if (f === 'LZWDecode' || f === 'LZW') {
        let early = 1;
        try {
          const parms = deref(objs, dv(entry.val, 'DecodeParms'));
          const one = (parms && parms.t === 'arr') ? deref(objs, parms.v[fi]) : (fi === 0 ? parms : null);
          const ec = numOf(dv(one, 'EarlyChange'));
          if (typeof ec === 'number') early = ec;
        } catch (e) { /* 按默认 EarlyChange=1 */ }
        data = lzwDecode(data, early);
      } else {
        warn('遇到不支持的流过滤器 /' + f + '，已跳过该流');
        return null;
      }
    }
    return data;
  }

  /* ---------------------------------------------------------------- ToUnicode CMap */

  function padHex(code, byteLen) {
    let h = code.toString(16).toUpperCase();
    const want = byteLen * 2;
    while (h.length < want) h = '0' + h;
    return h.length > want ? h.slice(h.length - want) : h;
  }

  /** hex 串 → JS 串（大端 UTF-16BE，每 4 位一个码元；末段 2 位按单字节补）。 */
  function hexToText(hex) {
    let s = '';
    for (let i = 0; i < hex.length; i += 4) {
      let part = hex.slice(i, i + 4);
      if (part.length === 2) part = '00' + part;
      s += String.fromCharCode(parseInt(part, 16));
    }
    return s;
  }

  /* 【解析加固】一条 bfrange 若声明了巨大的码位区间（坏文件/畸形映射），旧实现
   * `for (c = lo; c <= hi; c++)` 会一次性生成上亿个 Map 条目，把 worker 卡到 90s 超时被杀。
   * 正常 ToUnicode 全表不过几万条，给每份 CMap 一个总量上限，超出截断并告警。 */
  const CMAP_MAX_ITEMS = 65536;

  function parseCMap(text) {
    const map = new Map();
    let codeLen = 0;
    let truncated = false;
    const note = function (hex) {
      const n = Math.ceil(hex.length / 2);
      if (n > codeLen) codeLen = n;
    };

    const csRe = /begincodespacerange([\s\S]*?)endcodespacerange/g;
    let m;
    while ((m = csRe.exec(text)) !== null) {
      const pr = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
      let p;
      while ((p = pr.exec(m[1])) !== null) note(p[1]);
    }

    const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
    while ((m = bfcharRe.exec(text)) !== null) {
      const pr = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g;
      let p;
      while ((p = pr.exec(m[1])) !== null) {
        note(p[1]);
        if (map.size >= CMAP_MAX_ITEMS) { truncated = true; continue; }
        map.set(p[1].toUpperCase(), hexToText(p[2]));
      }
    }

    const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
    while ((m = bfrangeRe.exec(text)) !== null) {
      const pr = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([\s\S]*?)\])/g;
      let p;
      while ((p = pr.exec(m[1])) !== null) {
        const srcHex = p[1];
        const srcLen = Math.ceil(srcHex.length / 2);
        note(srcHex);
        const lo = parseInt(srcHex, 16);
        const hi = parseInt(p[2], 16);
        if (!(hi >= lo)) continue;
        if (p[3] != null) {
          /* 单个 dst：规范是"dst 作为大端整数逐个 +1"，不是只加最后一个字节 ——
           * <4E2D> 之后要是 <4EFF> 再 +1 必须进到 4F00，只加低字节就会错。 */
          const dstHex = p[3].toUpperCase();
          const width = dstHex.length;
          const base = BigInt('0x' + (dstHex || '0'));
          let end = hi;
          if (hi - lo + 1 > CMAP_MAX_ITEMS - map.size) {
            end = lo + (CMAP_MAX_ITEMS - map.size) - 1;
            truncated = true;
          }
          for (let c = lo; c <= end; c++) {
            let h = (base + BigInt(c - lo)).toString(16).toUpperCase();
            if (h.length > width) h = h.slice(h.length - width);
            while (h.length < width) h = '0' + h;
            map.set(padHex(c, srcLen), hexToText(h));
          }
        } else {
          const items = p[4].match(/<[0-9a-fA-F]*>/g) || [];
          const take = Math.min(items.length, Math.max(0, CMAP_MAX_ITEMS - map.size));
          for (let k = 0; k < take; k++) {
            map.set(padHex(lo + k, srcLen), hexToText(items[k].slice(1, -1)));
          }
          if (items.length > take) truncated = true;
        }
      }
    }

    if (!codeLen) codeLen = 2;                          /* 只有 bfchar 没 codespace：Identity-H 最常见 */
    if (codeLen > 3) codeLen = 3;
    return { map: map, codeLen: codeLen, truncated: truncated };
  }

  /* ---------------------------------------------------------------- 内容流 tokenizer */

  /* 不建词法表，直接出 token：{t:'op'|'num'|'s'|'name'|'arr'}。
   * 数组就地展开成 {t:'arr'}，这样 TJ 的遍历不用额外状态机。 */
  /* 【解析加固】数组嵌套同样要有上限：内容流里 `[[[[...` 能写出无限深的递归。
   * 单段内容流的 token 数也设一个上限，超大流不再全量进内存。 */
  const MAX_TOKENS = 250000;

  function tokenize(s, i0, inArray, depth) {
    const out = [];
    let i = i0 | 0;
    while (i < s.length) {
      if (out.length >= MAX_TOKENS) break;
      const c = s.charCodeAt(i);
      if (isWs(c)) { i++; continue; }
      if (c === 37) {
        while (i < s.length) { const d = s.charCodeAt(i); if (d === 10 || d === 13) break; i++; }
        continue;
      }
      if (c === 40) { const r = readLiteral(s, i); out.push({ t: 's', v: r.v }); i = r.i; continue; }
      if (c === 60 && s.charCodeAt(i + 1) === 60) { i += 2; continue; }   /* << 内联字典：内容流里用不到，略过 */
      if (c === 60) { const r = readHexStr(s, i); out.push({ t: 's', v: r.v }); i = r.i; continue; }
      if (c === 62) { i += (s.charCodeAt(i + 1) === 62 ? 2 : 1); continue; }
      if (c === 91) {
        if ((depth || 0) >= MAX_NESTING) { i++; continue; }
        const r = tokenize(s, i + 1, true, (depth || 0) + 1);
        out.push({ t: 'arr', v: r.v }); i = r.i; continue;
      }
      if (c === 93) { if (inArray) return { v: out, i: i + 1 }; i++; continue; }
      if (c === 123 || c === 125) { i++; continue; }
      if (c === 47) { const r = readName(s, i); out.push({ t: 'name', v: r.v }); i = r.i; continue; }

      const st = i;
      while (i < s.length) {
        const d = s.charCodeAt(i);
        if (isWs(d) || isDelim(d)) break;
        i++;
      }
      if (i === st) { i++; continue; }                /* 兜底：认不出就吞一个字节，绝不原地打转 */
      const w = s.slice(st, i);
      if (/^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/.test(w)) out.push({ t: 'num', v: parseFloat(w) });
      else out.push({ t: 'op', v: w });
    }
    return { v: out, i: i };
  }

  /* ---------------------------------------------------------------- 一页的文本 */

  /** 从一个 Resources 字典里取资源；没有就沿 /Parent 往上找 ——
   * 很多生成器只把 /Resources 写在 /Pages 节点上（页面自己不带），旧实现在这些 PDF 上整页丢字。 */
  function resourcesOf(objs, val) {
    let cur = deref(objs, val);
    let guard = 0;
    while (cur && cur.t === 'dict' && guard++ < 32) {
      if (dv(cur, 'Font') || dv(cur, 'XObject')) return cur;
      const parent = dv(cur, 'Parent');
      if (!parent) return cur;
      cur = deref(objs, parent);
    }
    return null;
  }

  /** 页面的 /Resources：自己也带就从自己取；没有就沿 /Parent 往上找（/Pages 节点常带）。 */
  function pageResourcesOf(objs, pageVal) {
    let cur = pageVal;
    let guard = 0;
    while (cur && cur.t === 'dict' && guard++ < 32) {
      const own = dv(cur, 'Resources');
      if (own) return own;
      const parent = dv(cur, 'Parent');
      if (!parent) return null;
      cur = deref(objs, parent);
    }
    return null;
  }

  /**
   * 一个 Resources 作用域：字体名 → 解码表，Form XObject 名 → 流对象。
   * 「文字画在 Form XObject 里」是很常见的写法（排版器/水印/表格），旧实现只跑页面
   * /Contents、不认 `Do` ⇒ 整页一个字都抽不出，症状与扫描件一模一样。
   */
  async function scopeOf(u8, objs, resVal, warn, cmapWarned, cache) {
    const scope = { decoders: new Map(), xobjects: new Map(), images: new Set() };
    const res = resourcesOf(objs, resVal);
    if (!res) return scope;
    const fontDict = deref(objs, dv(res, 'Font'));
    if (fontDict && fontDict.t === 'dict') {
      for (const fname of Object.keys(fontDict.v)) {
        const fref = fontDict.v[fname];
        const fval = deref(objs, fref);
        if (!fval || fval.t !== 'dict') continue;
        const fkey = (fref && fref.t === 'ref') ? fref.num : null;
        let cm = (fkey != null) ? cache.decoders.get(fkey) : undefined;
        if (cm === undefined) {
          try { cm = await decoderOf(u8, objs, fval, warn, cmapWarned); }
          catch (e) { cm = null; }
          if (fkey != null) cache.decoders.set(fkey, cm);
        }
        if (fkey == null || !cache.fontSeen.has(fkey)) {
          cache.fonts += 1;
          if (cm && cm.map.size) cache.mapped += 1;
          if (fkey != null) cache.fontSeen.add(fkey);
        }
        if (cm) scope.decoders.set(fname, cm);              /* CID 无映射也要进表：decodeString 靠 dec.cid 拒绝吐乱码 */
      }
    } else if (!fontDict) {
      warn('有页面的 /Resources 里没有 /Font，该页文字只能按降级处理');
    }
    const xoDict = deref(objs, dv(res, 'XObject'));
    if (xoDict && xoDict.t === 'dict') {
      for (const xname of Object.keys(xoDict.v)) {
        const xref = xoDict.v[xname];
        if (!xref || xref.t !== 'ref') continue;
        const entry = objs.get(xref.num);
        if (!entry || !entry.stream) continue;
        if (isName(dv(deref(objs, xref), 'Subtype'), 'Form')) {
          scope.xobjects.set(xname, { entry: entry, num: xref.num });
        } else {
          scope.images.add(xname);
        }
      }
    }
    return scope;
  }

  /**
   * 跑一段内容流（页面 /Contents，或递归进来的一层 Form XObject）。
   * 换行判据与旧实现一致，见 2.0.6.5 的说明；这里只多两件事：
   *   · `Do` 命中 Form XObject 就递归跑它的流（深度 ≤ 4、按对象号防环）；
   *   · 记 textOps / imageOps —— 「没抽到字」到底是扫描件、加密还是字体映射缺失，靠它们分辨。
   */
  async function runContent(u8, objs, text, scope, stats, depth, visited, warn, cmapWarned, cache) {
    const lines = [];
    const toks = tokenize(text, 0, false).v;
    let line = '';
    let curY = 0;
    let font = null;
    const stack = [];

    const flush = function () {
      const t = line.replace(/[\s\u0000]+$/, '').replace(/^[\s\u0000]+/, '');
      line = '';
      if (t) lines.push(t);
    };
    const space = function () {
      if (line && !/\s$/.test(line)) line += ' ';
    };
    const emit = function (tokens) {
      for (const tk of tokens) {
        if (tk.t === 's') {
          const dec = font ? scope.decoders.get(font) : null;
          line += decodeString(tk.v, dec, stats);
        }
      }
    };

    let opIdx = 0;
    for (const tk of toks) {
      /* 时间预算：每 2048 个 token 看一次表，超了就让本轮失败（上层保留已抽到的页） */
      opIdx += 1;
      if ((opIdx & 2047) === 0 && cache && cache.deadline && Date.now() > cache.deadline) {
        const e = new Error('parse-time-budget');
        e.code = 'budget';
        throw e;
      }
      if (tk.t !== 'op') { stack.push(tk); continue; }
      const op = tk.v;
      switch (op) {
        case 'BT': curY = 0; break;
        case 'Tf':
          for (const x of stack) if (x.t === 'name') { font = x.v; break; }
          break;
        case 'Tj': stats.textOps += 1; emit([stack[stack.length - 1]]); break;
        case "'": stats.textOps += 1; flush(); emit([stack[stack.length - 1]]); break;
        case '"': stats.textOps += 1; flush(); emit([stack[stack.length - 1]]); break;
        case 'TJ': {
          stats.textOps += 1;
          const arr = stack[stack.length - 1];
          if (arr && arr.t === 'arr') {
            for (const el of arr.v) {
              if (el.t === 's') emit([el]);
              else if (el.t === 'num' && el.v <= -100) space();
            }
          }
          break;
        }
        case 'T*': flush(); break;
        case 'Td':
        case 'TD': {
          const ty = (stack.length >= 2 && stack[1].t === 'num') ? stack[1].v : 0;
          curY += ty;
          if (Math.abs(ty) >= 2) flush();
          break;
        }
        case 'Tm': {
          const f = (stack.length >= 6 && stack[5].t === 'num') ? stack[5].v : curY;
          if (Math.abs(f - curY) >= 2) flush();
          curY = f;
          break;
        }
        case 'Do': {
          let nm = null;
          for (const x of stack) if (x.t === 'name') { nm = x.v; break; }
          if (!nm) break;
          if (scope.images.has(nm)) { stats.imageOps += 1; break; }
          const xo = scope.xobjects.get(nm);
          if (!xo) break;
          if (depth >= 4 || (xo.num != null && visited.has(xo.num))) break;
          if (xo.num != null) visited.add(xo.num);
          let data = null;
          try { data = await decodeStream(u8, objs, xo.entry, warn); } catch (e) { data = null; }
          if (data) {
            flush();                                  /* 表单里的文字从下一行开始，别和本行粘成一个词 */
            const childRes = dv(deref(objs, xo.entry.val), 'Resources');
            const childScope = childRes ? await scopeOf(u8, objs, childRes, warn, cmapWarned, cache) : scope;
            const sub = await runContent(u8, objs, bytesToLatin1(data), childScope, stats, depth + 1, visited, warn, cmapWarned, cache);
            for (const l of sub) lines.push(l);
          }
          break;
        }
        default: break;
      }
      stack.length = 0;
    }
    flush();
    return lines;
  }

  /** 一个字符串 token → 文本。有 ToUnicode 走映射；没有就看字体种类决定丢还是降级。 */
  function decodeString(raw, dec, stats) {
    if (!dec || !dec.map.size) {
      /* 【2.0.19.21 · 用户 m11600】没有 ToUnicode 时不再无脑 latin1 硬吐：
       *   · dec.cid（Type0 / Identity-H）：字符串里是字形编号，硬解出来全是乱码 ⇒ 整段跳过；
       *   · 简单字体：只留可读区间（\t \n \r、ASCII 32-126、Latin-1 补充区 160-255），
       *     其余高位字节丢弃并计数——宁可少几个怪字符，也不要把乱码给用户看。 */
      if (dec && dec.cid) { stats.unmapped += raw.length; return ''; }
      let out = '';
      for (let i = 0; i < raw.length; i++) {
        const c = raw.charCodeAt(i);
        if (c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126) || (c >= 160 && c <= 255)) out += raw.charAt(i);
        else { stats.mojibake += 1; stats.unmapped += 1; }
      }
      return out;
    }
    let out = '';
    const n = dec.codeLen;
    for (let i = 0; i + n <= raw.length; i += n) {
      let key = '';
      for (let k = 0; k < n; k++) key += ('0' + raw.charCodeAt(i + k).toString(16)).slice(-2);
      const hit = dec.map.get(key.toUpperCase());
      if (hit !== undefined) out += hit;
      else stats.unmapped++;
    }
    return out;
  }

  /* ---------------------------------------------------------------- 字体与页面 */

  /** 取一个字体对象的解码表：/ToUnicode → CMap 流 → 解压 → 解析。 */
  async function decoderOf(u8, objs, fontVal, warn, cmapWarned) {
    /* 【2.0.19.21 · 用户 m11600】没有 /ToUnicode 时先分清字体种类：
     *   · Type0 / Identity-H 等 CID 字体：字节是**字形编号**，按 latin1 转只会得到乱码
     *     （用户报的"识别结果是乱码"就出在这里）⇒ 返回带 cid 标记的空表，decodeString 整段跳过；
     *   · Type1/TrueType 等简单字体：字节值大致就是字符，保留 latin1 降级（英文文档还能读）。 */
    const subTok = deref(objs, dv(fontVal, 'Subtype'));
    const subName = (subTok && subTok.t === 'name') ? String(subTok.v) : '';
    const encTok = deref(objs, dv(fontVal, 'Encoding'));
    const encName = (encTok && encTok.t === 'name') ? String(encTok.v) : '';
    const cidFont = subName === 'Type0' || /^Identity-[HV]$/i.test(encName);
    const noMap = () => {
      if (!cidFont) return null;
      if (!cmapWarned['cid-no-unicode']) {
        cmapWarned['cid-no-unicode'] = 1;
        warn('有 CID 字体（Type0 / Identity-H）没有 /ToUnicode 映射：字形编号硬解只会是乱码，这段文字已跳过');
      }
      return { map: new Map(), codeLen: 2, cid: true };
    };
    const tu = dv(fontVal, 'ToUnicode');
    if (!tu) return noMap();
    const entry = (tu.t === 'ref') ? objs.get(tu.num) : null;
    if (!entry) {
      warn('字体声明了 /ToUnicode 但指向的对象不存在，该字体按降级处理');
      return noMap();
    }
    if (!entry.stream) {
      warn('字体的 /ToUnicode 不是流对象，已按降级处理');
      return noMap();
    }
    let data;
    try { data = await decodeStream(u8, objs, entry, warn); } catch (e) { data = null; }
    if (!data) return noMap();
    const cm = parseCMap(bytesToLatin1(data));
    if (cm.truncated && !cmapWarned['cmap-truncated']) {
      cmapWarned['cmap-truncated'] = 1;
      warn('有 ToUnicode CMap 的映射表过大，已截断（上限 ' + 65536 + ' 条）');
    }
    if (!cm.map.size) {
      const key = 'empty-cmap';
      if (!cmapWarned[key]) { cmapWarned[key] = 1; warn('有 ToUnicode CMap 解析不出任何映射，该字体按降级处理'); }
      return noMap();
    }
    return cm;
  }

  /* ---------------------------------------------------------------- 主入口 */

  /** 【2.0.28】按页树 /Catalog → /Pages → /Kids 的顺序给出页对象；坏文件把没走到的页按对象顺序补在后面。 */
  function orderedPages(objs) {
    const out = [];
    const seen = new Set();
    const walk = function (node, depth) {
      if (!node || depth > 64) return;
      if (node.t === 'ref') {
        const key = 'r' + node.num;
        if (seen.has(key)) return;
        seen.add(key);
      }
      const val = deref(objs, node);
      if (!val || val.t !== 'dict') return;
      const t = dv(val, 'Type');
      if (isName(t, 'Pages')) {
        const kids = deref(objs, dv(val, 'Kids'));
        if (kids && kids.t === 'arr') kids.v.forEach(function (k) { walk(k, depth + 1); });
        return;
      }
      if (isName(t, 'Page') && node.t === 'ref') {
        const e = objs.get(node.num);
        if (e && e.val && isName(dv(e.val, 'Type'), 'Page')) out.push(e);
      }
    };
    for (const o of objs.values()) {
      if (o.stream || !isName(dv(o.val, 'Type'), 'Catalog')) continue;
      const root = dv(o.val, 'Pages');
      if (root) { walk(root, 0); if (out.length) break; }
    }
    for (const o of objs.values()) {
      if (o.stream || out.indexOf(o) >= 0) continue;
      if (isName(dv(o.val, 'Type'), 'Page')) out.push(o);
    }
    return out;
  }

  /**
   * @param {ArrayBuffer|Uint8Array} input
   * @returns {Promise<{lines:string[], text:string, pages:number, fonts:number,
   *                    mapped:number, warnings:string[]}>}
   * **永不抛**：任何失败都只进 warnings，最坏返回空结果。
   */
  async function extractText(input) {
    const res = { lines: [], text: '', pages: 0, fonts: 0, mapped: 0, warnings: [], reason: '' };
    const warn = function (msg) { if (res.warnings.indexOf(msg) < 0) res.warnings.push(msg); };
    /* 【解析加固】一份 PDF 的总耗时/页数/文字量预算：worker 外层看门狗要 90s 才杀，
     * 这里 45s 先自己收手并保留已抽到的文字（页面不再「等到超时什么都没有」）。 */
    const PDF_TIME_BUDGET_MS = 45000;
    const PDF_MAX_PAGES = 2000;
    const PDF_MAX_TEXT = 1500000;

    try {
      let u8;
      if (input instanceof Uint8Array) u8 = input;
      else if (input instanceof ArrayBuffer) u8 = new Uint8Array(input);
      else if (input && input.buffer instanceof ArrayBuffer) u8 = new Uint8Array(input.buffer, input.byteOffset | 0, input.byteLength | 0);
      else { warn('输入既不是 ArrayBuffer 也不是 Uint8Array，未解析'); return res; }
      if (!u8.length) { warn('PDF 字节为空'); return res; }

      const src = bytesToLatin1(u8);
      if (src.slice(0, 1024).indexOf('%PDF') < 0) {
        warn('不是 PDF（文件头没有 %PDF），未解析');
        res.reason = 'not-pdf';
        return res;
      }
      const encrypted = /\/Encrypt\s+\d+\s+\d+\s+R/.test(src);
      if (encrypted) {
        warn('PDF 带 /Encrypt（已加密），文本抽取结果不可信');
      }

      const objs = scanObjects(src);
      const objstm = await expandObjectStreams(u8, objs, warn);
      if (objstm) warn('有 ' + objstm + ' 个对象藏在对象流（ObjStm）里，已展开');

      const pageEntries = orderedPages(objs);
      res.pages = pageEntries.length;
      if (!pageEntries.length) warn('没找到任何 /Type /Page 页面对象');

      const cmapWarned = Object.create(null);
      /* 字体解码表按对象号缓存（同一字体被 300 页引用只解一次）；fonts/mapped 计数也放这 */
      const startedAt = Date.now();
      const cache = { decoders: new Map(), fontSeen: new Set(), fonts: 0, mapped: 0, deadline: startedAt + PDF_TIME_BUDGET_MS };
      /* 降级计数（跨页累加，最后汇总成一条 warning）；textOps/imageOps 用来分辨「没抽到字」的原因 */
      const stats = { unmapped: 0, mojibake: 0, textOps: 0, imageOps: 0 };

      let donePages = 0;
      for (const page of pageEntries) {
        if (donePages >= PDF_MAX_PAGES) { warn('PDF 页数超过 ' + PDF_MAX_PAGES + '，后面的页已跳过'); break; }
        if (Date.now() > cache.deadline) { warn('PDF 解析超过 ' + (PDF_TIME_BUDGET_MS / 1000) + ' 秒，已保留前 ' + donePages + ' 页的文字'); break; }
        const resources = pageResourcesOf(objs, page.val);
        if (!resources) warn('有页面没有 /Resources（也不是从父节点继承来的），该页文字只能按降级处理');
        const scope = await scopeOf(u8, objs, resources, warn, cmapWarned, cache);

        /* /Contents 可能是单个引用、引用数组，或指向数组的间接引用（部分排版器这样写） */
        const refs = [];
        const collect = function (v, depth) {
          if (!v || depth > 8) return;
          if (v.t === 'arr') { v.v.forEach(function (x) { collect(x, depth + 1); }); return; }
          if (v.t === 'ref') {
            const target = deref(objs, v);
            if (target && target.t === 'arr') { target.v.forEach(function (x) { collect(x, depth + 1); }); return; }
            refs.push(v);
          }
        };
        collect(dv(page.val, 'Contents'), 0);
        let text = '';
        for (const r of refs) {
          const entry = objs.get(r.num);
          if (!entry || !entry.stream) continue;
          let data;
          try { data = await decodeStream(u8, objs, entry, warn); } catch (e) { data = null; }
          if (data) text += bytesToLatin1(data) + '\n';
        }
        const pageOut = text ? await runContent(u8, objs, text, scope, stats, 0, new Set(), warn, cmapWarned, cache) : [];
        for (const l of pageOut) res.lines.push(l);
        donePages += 1;
        /* 文字量预算：超过后停止继续抽页（仍算成功，保留已抽到的） */
        let chars = 0;
        for (const l of res.lines) chars += l.length + 1;
        if (chars >= PDF_MAX_TEXT) { warn('PDF 文字量超过 ' + PDF_MAX_TEXT + ' 字，后面的页已跳过'); break; }
      }

      res.fonts = cache.fonts;
      res.mapped = cache.mapped;

      /* 码点级降级按全书汇总成一条（按页发会刷屏：一份 300 页的 PDF 会变成 300 条同义警告） */
      if (stats.unmapped) warn('有 ' + stats.unmapped + ' 个字符码在 ToUnicode 里查不到映射，已丢弃');
      if (stats.mojibake) warn('有 ' + stats.mojibake + ' 个非 ASCII 字节没有对应的 ToUnicode 映射，已丢弃（不再把乱码上屏）');

      const noMap = res.fonts - res.mapped;
      if (noMap > 0) {
        warn('有 ' + noMap + ' 个字体没有 ToUnicode 映射：CID 字体的这段文字已跳过，简单字体只保留可读字符');
      }
      res.text = res.lines.join('\n');
      res.chars = res.text.length;
      res.stats = stats;
      /* 「没抽到字」要能说出原因，否则用户只能看到一句「可能是扫描件」 */
      if (!res.text) {
        if (encrypted) res.reason = 'encrypted';
        else if (!stats.textOps) res.reason = stats.imageOps ? 'image-only' : 'no-text';
        else if (stats.unmapped) res.reason = 'unmapped';
        else res.reason = 'no-text';
      } else if (stats.unmapped > res.text.length) {
        res.reason = 'partial';
      } else {
        res.reason = '';
      }
      return res;
    } catch (e) {
      /* 兜底：走到这都算解析失败，保留已经抽到的东西，只补一条说明 */
      if (e && e.code === 'budget') warn('PDF 解析超过 ' + (PDF_TIME_BUDGET_MS / 1000) + ' 秒，已保留前 ' + res.pages + ' 页的文字');
      else warn('PDF 解析中断：' + (e && e.message ? e.message : String(e)));
      res.text = res.lines.join('\n');
      return res;
    }
  }

  NS.extractText = extractText;
})();
