/* ============================================================================
 * src/core/field-tokens.js · 词条的「内容 + 后缀」结构（唯一真源）
 * ----------------------------------------------------------------------------
 * 三个字段的结构化形态：
 *   keyword.fieldTokens = {
 *     fetchLabels:   [{ content: '应用截图', suffix: '@1,3#图' }],
 *     imgOcrKeyword: [{ content: '一对一',   suffix: '@资质类型#表' }],
 *     imgOcrNeed:    [{ content: '开发者',   suffix: '^高价@承诺函' }]
 *   }
 * content 只放词/字段名本身；suffix 只放它的取值后缀、作用域与标记。
 * 旧的字符串字段（fetchLabels / imgOcrKeyword / imgOcrNeed）保留为兼容镜像，
 * 供旧版读取、界面输入与第三方脚本使用；新读取方优先走这里。
 * ========================================================================= */
(function (root) {
  'use strict';
  const KH = (root.KH = root.KH || {});
  const FIELDS = ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed'];
  const SCOPE_CHARS = /[,，、;；|｜]/;

  function str(v) { return v == null ? '' : String(v); }
  function getScope() { return KH.Scope || {}; }

  function cleanToken(t) {
    return { content: str(t && t.content).trim(), suffix: str(t && t.suffix).trim() };
  }
  function normalizeList(list) {
    const out = [];
    for (const t of (Array.isArray(list) ? list : [])) {
      if (typeof t === 'string') { if (t.trim()) out.push({ content: t.trim(), suffix: '' }); continue; }
      if (!t || typeof t !== 'object') continue;
      const tok = cleanToken(t);
      if (tok.content || tok.suffix) out.push(tok);
    }
    return out;
  }

  function knownOf(fetchTokens) {
    return (fetchTokens || []).map((t) => t.content).filter(Boolean);
  }

  function splitOcrChips(raw) {
    const S = getScope();
    const out = [];
    const top = typeof S.splitTop === 'function' ? S.splitTop(str(raw), '|｜') : str(raw).split(/[|｜]/);
    for (const seg of top) {
      let rest = seg;
      for (;;) {
        const re = /(?:#|＃)\s*(?:表|kv|比|cmp)([\s,，、;；]+)/i;
        const m = re.exec(rest);
        if (!m) break;
        const at = m.index + m[0].length - m[1].length;
        if (m.index + m[0].length >= rest.length) break;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).replace(/^[\s,，、;；]+/, '');
        if (!rest) break;
      }
      if (rest.trim()) out.push(rest.trim());
    }
    return out;
  }

  /**
   * 从原始词条里按旧解析器认出的「内容」切片：content 之后的原文（包括后缀先后顺序、
   * 比对/进表/作用域、`@1,3#图` 这类写法）原样放进 suffix。**绝不根据解析结果重排后缀**。
   * 原文不是以识别出的 content 开头（例如无效写法）时整条保留在 content，保证可逆、不丢数据。
   */
  function sliceRawToken(rawToken, content) {
    const raw = str(rawToken).trim();
    const c = str(content).trim();
    if (!raw) return null;
    if (!c) return { content: raw, suffix: '' };
    if (raw.indexOf(c) === 0) return { content: c, suffix: raw.slice(c.length).trim() };
    return { content: raw, suffix: '' };
  }

  function fromLegacy(field, raw, known) {
    const F = KH.Fetch || {};
    const S = getScope();
    const kn = known || [];
    const text = str(raw).trim();
    if (!text) return [];
    if (field === 'fetchLabels') {
      const parts = typeof F.splitLabelTokens === 'function'
        ? F.splitLabelTokens(text)
        : text.split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
      return parts.map((piece) => {
        let label = '';
        try { label = str(F.parseLabelSpec ? F.parseLabelSpec(piece).label : piece); } catch (e) { label = ''; }
        return sliceRawToken(piece, label);
      }).filter(Boolean);
    }
    if (field === 'imgOcrKeyword') {
      return splitOcrChips(text).map((chip) => {
        const p = typeof S.splitChip === 'function' ? S.splitChip(chip, kn) : { name: chip, scopes: [] };
        return sliceRawToken(chip, p && p.name ? p.name : chip);
      }).filter(Boolean);
    }
    if (field === 'imgOcrNeed') {
      const rawParts = typeof S.splitNeedTokens === 'function' ? S.splitNeedTokens(text, kn) : text.split(/[|｜]/);
      return rawParts.map((w) => {
        const p = typeof S.splitChip === 'function' ? S.splitChip(w, kn) : { name: w, scopes: [] };
        const name = str(p && p.name ? p.name : '').trim();
        /* 旧动态词里会写正则（如 `夜.*?(?:附近|本地|同城)`），`parseLabelSpec` 会把其中的
         * `*…` 误当超链接后缀，所以只在「解析器确实把 `*` 及其后内容当后缀剥掉」时保留整段。
         * 但 `^(` / `^(复制)` 这类锚点后缀本身也带括号：必须先让 parseLabelSpec 正常拆出
         * `#0 ~ ^(`、`! ^高价` 等取值后缀，不能见到括号就一律当作正则而把后缀留在内容里。 */
        let content = name;
        if (name && typeof F.parseLabelSpec === 'function') {
          const parsed = F.parseLabelSpec(name);
          const parsedLabel = str(parsed && parsed.label).trim();
          /* 仅有 `*` 被当成 link 后缀、且原文含正则元字符：按正则整段留内容。
           * 解析出的其它后缀（锚点/截取/去空格/裁切/图片选项等）都是真后缀，采用 parsed.label。 */
          const starOnly = !!(parsed && parsed.link && parsedLabel && !parsed.anchor && !parsed.sliceSpec
            && !parsed.stripSpace && !parsed.clip && !parsed.noImg && !parsed.imgOnly && !parsed.imgLimit && !parsed.simple
            && !parsed.ph && !parsed.term && !parsed.cmpOn);
          if (parsedLabel && !(starOnly && /[.*+?()[\]{}\\]/.test(name))) content = parsedLabel;
        }
        return sliceRawToken(w, content || w);
      }).filter(Boolean);
    }
    return [];
  }

  /** 规范结构的旧字符串镜像（同时用于 `|` 连接的表格单元格）。 */
  function toLegacy(field, tokens) {
    if (typeof tokens === 'string') return tokens.trim();
    return normalizeList(tokens).map((t) => t.content + t.suffix).join('|');
  }

  /** 结构化读取：不把 content 再交给字符串切词器。
   *  suffix 里允许夹带取值后缀（仅 imgOcrNeed 的正常含义）与尾部 @字段/#表/#比。 */
  function splitToken(field, token, known) {
    const S = getScope();
    const F = KH.Fetch || {};
    const tok = cleanToken(token);
    /* 抓取字段与图片动态词的 suffix 里都带着取值后缀（偏移/锚点/~/#占 等），
     * 结构化读取必须把两列还回成完整规格再交给 parseLabelSpec；只取 content 会让
     * `核准主体信息#0 ^(~` 这类旧写法在结构化真源路径里丢掉锚点和单行语义。 */
    const whole = (tok.content + (field === 'fetchLabels' || field === 'imgOcrNeed' ? tok.suffix : '')).trim();
    const p = typeof S.splitChip === 'function' ? S.splitChip(whole, known || []) : { name: whole, scopes: [] };
    const valueSuffix = str(p.name || '').trim();
    if (field === 'imgOcrKeyword') {
      /* 固定词的正则元字符属于词本身；suffix 只看作作用域/标记。 */
      const fp = typeof S.splitChip === 'function' ? S.splitChip(tok.content + tok.suffix, known || []) : { name: tok.content, scopes: [] };
      return { name: str(fp.name || '').trim(), scopes: fp.scopes || [], markText: str(fp.markText),
        mark: !!fp.markText, cmp: !!fp.cmp, cmpMark: str(fp.cmpMark), valueSuffix: '' };
    }
    const parsed = typeof F.parseLabelSpec === 'function' ? F.parseLabelSpec(valueSuffix) : { label: valueSuffix };
    const label = str(parsed.label || '').trim();
    const hasCmp = !!(p.cmp || parsed.cmpOn);
    const cmpTarget = parsed.cmpTarget || '';
    const cmpMark = str(p.cmpMark) + (parsed.cmpOn ? '#比=' + cmpTarget : '');
    return Object.assign({}, parsed, { name: label, label: label, raw: valueSuffix, text: valueSuffix + (p.markText || ''),
      scopes: p.scopes || [], markText: str(p.markText), mark: !!p.markText, cmp: hasCmp, cmpMark: cmpMark });
  }

  /** 把表单/导入对象归一为规范 tokens；旧字段若被外部编辑过（与镜像不等），以旧字段为准重新解析。 */
  function fromForm(form) {
    const f = form || {};
    const src = (f.fieldTokens && typeof f.fieldTokens === 'object') ? f.fieldTokens : null;
    const out = { fetchLabels: [], imgOcrKeyword: [], imgOcrNeed: [] };
    const useCanon = (field) => {
      if (!src || !Array.isArray(src[field])) return null;
      /* 规范化对象随表单一起提交即视为已编辑好的结构真源；界面若只改旧字符串，
       * 由界面负责同步 fieldTokens（或干脆不传 fieldTokens），这里不靠二次猜测。 */
      return normalizeList(src[field]);
    };
    const canonFetch = useCanon('fetchLabels');
    out.fetchLabels = canonFetch || fromLegacy('fetchLabels', f.fetchLabels, []);
    const kn = knownOf(out.fetchLabels);
    for (const field of ['imgOcrKeyword', 'imgOcrNeed']) {
      const canon = useCanon(field);
      out[field] = canon || fromLegacy(field, f[field], kn);
    }
    return out;
  }

  /**
   * 编辑弹窗保存用：未改动的结构化字段原样保留，改动过的字段才从输入重新解析。
   * `source` 是原始关键词（旧配置可没有 fieldTokens），`initial/raw` 是弹窗打开时与提交时的表单字符串。
   * 图片两个字段解析依赖抓取字段名，因此使用本次合并后的抓取列表。
   */
  function mergeEditedTokens(source, initial, raw) {
    const src = source || {};
    const oldForm = initial || {};
    const nowForm = raw || {};
    const base = fromForm(src);
    const same = (field) => str(nowForm[field]) === str(oldForm[field]);
    const hasStored = !!(src.fieldTokens && typeof src.fieldTokens === 'object'
      && FIELDS.some((f) => Array.isArray(src.fieldTokens[f])));
    /* 新建（含复制预填）或已有结构配置：三类字段都可写结构。
     * 既有旧配置（无 fieldTokens）只给**本次真正改过的字段**生成结构；
     * 未改的旧字段不传 tokens，storage 才会保留它原来的字符串镜像，不借保存重排旧配置。 */
    if (!src.id && !hasStored) {
      const out = {};
      out.fetchLabels = fromLegacy('fetchLabels', nowForm.fetchLabels, []);
      const knNew = knownOf(out.fetchLabels);
      for (const field of ['imgOcrKeyword', 'imgOcrNeed']) out[field] = fromLegacy(field, nowForm[field], knNew);
      return out;
    }
    const out = {};
    if (!same('fetchLabels')) out.fetchLabels = fromLegacy('fetchLabels', nowForm.fetchLabels, []);
    else if (hasStored && Array.isArray(src.fieldTokens.fetchLabels)) out.fetchLabels = base.fetchLabels;
    const kn = knownOf(out.fetchLabels || fromLegacy('fetchLabels', nowForm.fetchLabels, []));
    for (const field of ['imgOcrKeyword', 'imgOcrNeed']) {
      if (!same(field)) out[field] = fromLegacy(field, nowForm[field], kn);
      else if (hasStored && Array.isArray(src.fieldTokens[field])) out[field] = base[field];
    }
    return out;
  }

  /** 对外暴露：运行时若 meta 是旧配置但有 fieldTokens 镜像，也能取出结构化列表。 */
  function resolve(field, raw) {
    if (Array.isArray(raw)) return normalizeList(raw);
    if (raw && typeof raw === 'object') {
      const ft = raw.fieldTokens;
      if (ft && typeof ft === 'object' && Array.isArray(ft[field])) return normalizeList(ft[field]);
    }
    return null;
  }

  KH.FieldTokens = {
    FIELDS: FIELDS,
    normalizeList: normalizeList,
    knownOf: knownOf,
    fromLegacy: fromLegacy,
    toLegacy: toLegacy,
    splitToken: splitToken,
    fromForm: fromForm,
    mergeEditedTokens: mergeEditedTokens,
    resolve: resolve
  };
})(typeof window !== 'undefined' ? window : globalThis);
