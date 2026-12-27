/* ============================================================================
 * src/platform/storage.js · 管理端（options / popup）唯一读写信封
 * ----------------------------------------------------------------------------
 * 为什么要有这个文件：旧版 options.js（2396 行）里到处直接 `chrome.storage.local
 * .get/set`，并且**又写了一份默认值**（lib/storage.js）—— 于是出现
 * "默认值有两份、改一处漏一处""导入导出走的字段和 UI 走的字段不是同一套"。
 * v2 收敛为唯一信封：
 *
 *   读：  `KH.Config.load()`         —— 默认值/兼容/校验全部复用内核唯一真源
 *   写：  `Store.patch(obj)`         —— 归一化 + 剔除废弃键，再落盘
 *   判重：`Store.keywordKey(kw)`          —— text + 标题词 + 组合方向（旧版 _sameKeyword）
 *   导入导出：JSON 4 块 / CSV 17 列   —— 字段映射只经过 `KH.FieldMap` 一份
 *
 * 导入导出契约（方案 §5 第 11 项；**块数 2.0.22 起由四块收敛为三块**）：
 *   · JSON：`keywords(+groups)` / `siteRules` / `styles` 三块 + `meta`；三块全选
 *     （完整备份）时附带 `globalEnabled` / `shadowDOMEnabled`，部分导出不带 ——
 *     避免把对方本机的开关一起带偏（旧版行为，不得回退）。
 *   · `siteDisabledMap` **不在任何导出里**（`LOCAL_ONLY_KEYS`：本机即时状态，换机器没有意义）；
 *     旧文件里带了它仍可导入（兼容），新导出结构上写不出去 —— 导出面板也不再给这个勾选项。
 *   · CSV：固定 17 列，UTF-8 BOM 开头（Excel 友好）；分组列写「组名」，
 *     导入时按组名回建分组 —— 否则关键词会脱离分组、分组配色丢失（旧版踩过）。
 *
 * 铁律：本文件**不定义任何默认值**（含字段默认值），一律取自 `KH.Config.defaults`
 *       或 `KH.FieldMap`（后者本身也从 Config 派生）。
 * ========================================================================= */

(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  /**
   * CSV 列定义 —— **唯一一份**（导出/导入共用，禁止各写一份）。
   *
   * 前 17 列与旧版 v1.52.0 逐字**同序同义**（存量 CSV 必须能直接导入，不得错位）；
   * 第 18 列 `组合方向` 是 v2 新增：
   *   · 旧版 17 列里**没有** comboAxis，于是「上下格(tb)」组合词导出再导入会**静默变成左右格(lr)**，
   *     并且"同核心词 + 同标题词、仅方向不同"的两条合法配置会在导入时被判重合并成一条
   *     （keyOf 把方向算进判重键，导入却没有列可还原）→ 属于**无损性缺陷**，必须补列。
   *   · 导入时列数允许 17（旧文件，方向按默认 lr）或 18（新文件）。
   *
   * 另外校正了 3 个**名实不符**的列名（值一直是标题词规则，旧名字写的是"核心"）：
   *   · 第 14 列：`核心匹配方式`   → `标题词匹配方式`（值 = cellVerifyMatchMode）
   *   · 第 15 列：`核心区分大小写` → `标题词区分大小写`（值 = cellVerifyCaseSensitive）
   *   · 第 16 列：`核心使用正则`   → `标题词使用正则`（值 = cellVerifyUseRegex）
   * 第 3 列 `核心词匹配`（caseSensitive/wholeWord/useRegex 三项）本就在第 5~7 列，
   * 旧表头里的"核心…"重复命名正是用户反馈"看不出哪列管哪个词"的直接原因。
   * 导入按**列序**取值（不按表头文本），因此改表头对存量文件无影响。
   */
  const CSV_HEADERS = [
    '关键词', '备注', '分组', '启用', '核心词区分大小写', '核心词全词匹配', '核心词正则',
    '背景色', '文字颜色', '重要', '重要笔记', '单元格组合', '标题关键词(左格)',
    '标题词匹配方式', '标题词区分大小写', '标题词使用正则', '抓取后续字段', '组合方向',
    '抓取后续字段后缀', '图片固定词', '图片固定词后缀', '图片动态词', '图片动态词后缀'
  ];

  /** 兼容历史两代：v1=17 列（无组合方向）；v2=18 列（旧导出，后缀混在内容里）。v3=23 列见 CSV_HEADERS。 */
  const CSV_HEADERS_V1 = 17;
  const CSV_HEADERS_V2 = 18;
  const C_TOKEN_FIELDS = ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed'];

  function cellTokenContents(list) {
    return (list || []).map(t => str(t && t.content)).join('\n');
  }
  function cellTokenSuffixes(list) {
    return (list || []).map(t => str(t && t.suffix)).join('\n');
  }
  /** 内容列 + 后缀列 → 结构化词条。一格里多词条用换行分隔（CSV 引号内换行 / Excel Alt+Enter 单元格内换行）；
   * 内容自身可含逗号、括号、正则竖线等，无需转义。后缀行按位置补齐，多出的空后缀忽略。 */
  function tokensFromCells(field, contentCell, suffixCell) {
    const FT = KH.FieldTokens;
    const contents = String(contentCell == null ? '' : contentCell).split(/\r?\n/);
    const suffixes = String(suffixCell == null ? '' : suffixCell).split(/\r?\n/);
    const out = [];
    for (let i = 0; i < contents.length; i++) {
      const content = contents[i].trim();
      if (!content) continue;
      const suffix = String(suffixes[i] == null ? '' : suffixes[i]).trim();
      out.push(FT ? FT.normalizeList([{ content: content, suffix: suffix }])[0] : { content: content, suffix: suffix });
    }
    return out.filter(Boolean);
  }

  const RARE_KEYWORD = 'hjz#';

  /* ------------------------------------------------------------------ 基础 */

  function storage() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return null;
    return chrome.storage.local;
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /** 归一化文本字段：去首尾空白，非字符串一律转字符串（导入时最常见的数据脏点） */
  function str(v) { return v == null ? '' : String(v); }

  /**
   * 归一化「抓取后续字段」标签串（附录A §7 的清洗要求）。
   * 分隔符允许 `|` `｜` `,` `，`（旧版抓取侧就是这么切的），
   * 统一落库为 `|` 分隔、去空白、去空项 —— 否则用户填 `a，b` 时：
   *   · 导出/展示看起来正常，但 `a，b` 与 `a|b` 会判成两个不同配置
   *   · 抓取侧要额外容错，等于同一件事两处实现（违反"单一实现"）
   *
   * 【`@表达式` 里的逗号不是分隔符】值格指向支持 `1,3` / `1-3,5`（与 cellOffset 同语法），
   * 所以按逗号切之后要把"属于 `@` 表达式的那一段"合回去：
   *   `应用截图@1,3|名称` → `应用截图@1,3|名称`（不是 `应用截图@1|3|名称`）
   *   `甲,乙`             → `甲|乙`（标签里没写 `@`，逗号照旧是分隔符）
   * 判据只看"`@` 之后的尾巴是否只由数字/连字符/空白组成、且下一段也是"——
   * 够保守：`应用截图@2,乙` 不会被误合（`乙` 不是表达式片段）。
   */
  function normalizeLabels(v) {
    const out = [];
    const splitTop = (raw, seps) => (KH.Scope && typeof KH.Scope.splitTop === 'function')
      ? KH.Scope.splitTop(raw, seps)
      : String(raw == null ? '' : raw).split(seps === '|｜' ? /[|｜]/ : /[,，]/).map((s) => s.trim()).filter(Boolean);
    for (const chunk of splitTop(str(v), '|｜')) {
      let cur = '';
      for (const p of splitTop(chunk, ',，')) {
        if (!p) continue;
        if (cur && /@\s*[0-9\s-]+(?:\s*[,，]\s*[0-9\s-]+)*(?:\s*[#＃].*)?$/.test(cur)
          && /^\s*[0-9\s-]+(?:\s*[#＃].*)?$/.test(p)) { cur += ',' + p; continue; }
        /* 【2.0.9.2】`#图1,3` / `#1,3` 的逗号属于「点名第几张图」后缀（与 fetch.js 的 splitLabelTokens 同口径）：
         * 不当分隔符，否则保存一次就变成 `截图#图1|3`，第三个序号静默丢失。 */
        if (cur && /#\s*(?:图|仅图)?\s*\d+$/.test(cur) && /^\d+$/.test(p)) { cur += ',' + p; continue; }
        if (cur) out.push(cur);
        cur = p;
      }
      if (cur) out.push(cur);
    }
    return out.join('|');
  }

  /* ------------------------------------------------------------------ 判重 */

  /**
   * 组合轴（B9 · **单一真源**）：`cellVerifyAxis`（v1.52 起的老键）与 `comboAxis`（v2 起）**都认**，
   * 任一为 `tb` 就是上下格，否则左右格。**`tb` 进去必须 `tb` 出来**（行为数值不许回退）。
   *
   * 为什么必须单源：判重键 / CSV 第 18 列 / 保存归一 / 组合词编译**四处**各按各的读，
   * 更老或手写数据里的 `cellVerifyAxis:'tb'` 就会被其中几处静默当成 `lr`（数据漂移：
   * 判重把它与 `lr` 那条算成同一个词、CSV 导成 `lr`、编译也不亮）。现在只留这一份，
   * `combo.js` 与展示层一律调它。
   */
  function axisOf(kw) {
    return (kw && (kw.cellVerifyAxis === 'tb' || kw.comboAxis === 'tb')) ? 'tb' : 'lr';
  }

  /**
   * 判重键 —— 与旧版 `_sameKeyword` 完全一致：
   *   `text + 标题词(cellVerify) + 组合方向(comboAxis)` 三者相同才算重复。
   * 方向必须参与：v1.50.0 起"同名核心词 + 不同组合方向"是**两条**合法配置。
   * 方向一律经 `axisOf`（B9）—— 否则 `cellVerifyAxis:'tb'` 的老数据会被当成 `lr` 判重。
   */
  function keywordKey(kw) {
    if (!kw) return '';
    return str(kw.text).trim() + '\u0000' + str(kw.cellVerify).trim() + '\u0000' + axisOf(kw);
  }

  function dupIndex(list) {
    const map = new Map();
    for (const k of list || []) {
      const key = keywordKey(k);
      if (key && !map.has(key)) map.set(key, k);
    }
    return map;
  }

  function findDup(list, kw) {
    const key = keywordKey(kw);
    if (!key) return null;
    for (const k of list || []) if (keywordKey(k) === key) return k;
    return null;
  }

  /** 提示文案统一在这里生成，避免三处（弹窗/批量/CSV）各写一套措辞 */
  function dupMessage(kw) {
    const text = str(kw.text).trim() || '(空)';
    const cell = str(kw.cellVerify).trim();
    if (!cell) return '关键词「' + text + '」已存在';
    const leftRight = (axisOf(kw) === 'tb') ? '上格 | 下格' : '左格 | 右格';
    return '关键词 (' + (axisOf(kw) === 'tb' ? (cell + ' | ' + text) : (cell + ' | ' + text)) + ') 已存在（' + leftRight + '）';
  }

  /* ------------------------------------------------------------------ 构造 */

  /**
   * 生成一条**结构完整**的关键词。
   * 默认值来源全部是「配置」而非本文件字面量：
   *   · 匹配三开关 ← `matchSettings.defaultCaseSensitive/WholeWord/UseRegex`
   *     （这正是 options「批量新增默认值」三个配置项的读取点）
   *   · 颜色留空 = 继承（旧版语义：空串才会回退到 分组色 > 全局默认色）
   */
  function newKeyword(form, cfg) {
    const c = cfg || {};
    const ms = c.matchSettings || {};
    const f = form || {};
    /* 结构化内容/后缀（2.0.25）：旧字符串字段继续保留为兼容镜像，界面与旧读取方照常使用；
     * 新路径优先读 fieldTokens，不再靠猜逗号/括号把一句字符串拆回去。 */
    const ft = KH.FieldTokens ? KH.FieldTokens.fromForm(f) : null;
    const suppliedTokens = (f.fieldTokens && typeof f.fieldTokens === 'object') ? f.fieldTokens : null;
    const hasTokenField = (field) => !!(suppliedTokens && Array.isArray(suppliedTokens[field]));
    /* 旧表单只提交字符串时，镜像按原输入保留（历史写法如 `@2#图`、`开发者#比` 不能被重新排版）；
     * fieldTokens 只作为新增的结构真源派生保存。带结构对象的导入/新表单才由结构统一生成镜像。 */
    const legacyFetch = (ft && hasTokenField('fetchLabels')) ? KH.FieldTokens.toLegacy('fetchLabels', ft.fetchLabels) : normalizeLabels(f.fetchLabels);
    const storedTokens = {};
    for (const field of ['fetchLabels', 'imgOcrKeyword', 'imgOcrNeed']) {
      if (hasTokenField(field) && ft) storedTokens[field] = ft[field];
    }
    const hasStoredTokens = Object.keys(storedTokens).length > 0;
    return {
      id: f.id || uid(),
      text: str(f.text).trim(),
      note: str(f.note),
      groupId: f.groupId || null,
      enabled: f.enabled !== false,

      caseSensitive: (f.caseSensitive === undefined) ? !!ms.defaultCaseSensitive : !!f.caseSensitive,
      wholeWord: (f.wholeWord === undefined) ? !!ms.defaultWholeWord : !!f.wholeWord,
      useRegex: (f.useRegex === undefined) ? !!ms.defaultUseRegex : !!f.useRegex,

      bgColor: str(f.bgColor),
      textColor: str(f.textColor),

      important: !!f.important,
      importantNote: str(f.importantNote),
      impNoteUseHlColor: !!f.impNoteUseHlColor,
      imgSize: f.imgSize || '',
      /* 2.0.2.2 需求 2：**词级正文字号**（留空＝继承设置页的全局正文字号）。与 imgSize 同理，
       * 必须列在这份**手写白名单**里 —— 漏加就是"保存后设置丢失"那个老缺陷的翻版；
       * 回归网里有一条"字段表里每个键都必须能过 sanitizeKeyword"的用例自动抓这种漏。 */
      noteFontSize: f.noteFontSize || '',
      /* 【2.0.22.15 · 用户纠正】每张卡片的默认展开/收起是**词级**设置（不是全局）：
       * 位于该词编辑器「重要笔记」区的笔记输入框上方。未勾选＝默认展开；必须列在这份
       * 手写白名单里，否则保存时会被清洗掉。 */
      noteDefaultCollapsed: !!f.noteDefaultCollapsed,

      cellVerifyEnabled: !!f.cellVerifyEnabled,
      cellVerify: str(f.cellVerify).trim(),
      /* B9：保存时把老键 `cellVerifyAxis` **归一成 `comboAxis`**（等价迁移）——
       * 判据只有一个 `axisOf`，`tb` 进来必须 `tb` 出去。 */
      comboAxis: axisOf(f),
      cellVerifyMatchMode: (f.cellVerifyMatchMode === 'exact') ? 'exact' : 'include',
      cellVerifyCaseSensitive: !!f.cellVerifyCaseSensitive,
      cellVerifyUseRegex: !!f.cellVerifyUseRegex,
      /* 取值格表达式（左右格专用，右起视觉列：`2` / `1-3` / `1,3,5`）。
       * 同样**必须列在这份手写白名单里**，否则保存时被清洗掉（见上面 imgOcr 的实测缺陷）。 */
      cellOffset: str(f.cellOffset).trim(),

      /* 图片文字识别（**「抓取后续字段」的一个分支**，不再只服务组合词）——
       * 两个字段**必须列在这份白名单里**，否则保存时会被清洗掉。
       * 实测缺陷（1.99.99.23 用户反馈）：勾选「识别图片文字」保存后再打开又变回未勾选 ——
       * 字段表（ui/fieldmap.js）加了、这里的手写白名单漏了。新增关键词字段时**两处都要加**，
       * 回归网里有一条"字段表里每个键都必须能过 sanitizeKeyword"的用例自动抓这种漏。
       * 注意：**取消勾选不清空 `imgOcrKeyword`**（用户口径：保留已填的关键词文本，不静默丢数据）；
       * "没配抓取字段/关键词为空 → imgOcr 置 false"由 `Config.normalize` 兜底，不在这里做。 */
      imgOcr: !!f.imgOcr,
      imgOcrKeyword: (ft && hasTokenField('imgOcrKeyword')) ? KH.FieldTokens.toLegacy('imgOcrKeyword', ft.imgOcrKeyword) : str(f.imgOcrKeyword).trim(),
      /* 【2.0.2.19 需求③】动态判据：填**抓取字段名**（逗号分隔）——这些字段抓到的值也要出现在图上
       * 才算命中。留空 = 只看 `imgOcrKeyword`（存量配置行为一字不变）。 */
      imgOcrNeed: (ft && hasTokenField('imgOcrNeed')) ? KH.FieldTokens.toLegacy('imgOcrNeed', ft.imgOcrNeed) : str(f.imgOcrNeed).trim(),
      imgOcrMax: f.imgOcrMax || '',

      fetchLabels: legacyFetch,
      fieldTokens: hasStoredTokens ? storedTokens : {},
      /* 「抓取后续字段」模块总开关（K71）——**写路径**（弹窗 / 批量 / CSV / JSON 导入）的归一。
       * 【同一个函数】读路径 `Config.normalize` 调的也是**它本身**
       * （`KH.Config.normalizeFetchEnabled`），不是第二份拷贝 —— R4 实测过"两处各写一条"
       * 会让 `null` / `0` / `''` 这类脏值在两路分叉（读路径当开、保存一次就当关）。
     * 【加载顺序】这里是**运行期查表**（函数体内求值，不是模块加载时取引用）；且各上下文
     * （content_scripts / options.html / popup.html）里 config.js 都排在
       * storage.js 之前 —— 详见 config.js 顶部该函数的注释。
       * 【内容保留】缺键只**反推**开关，绝不清空 `fetchLabels`（用户口径：关闭后内容保留）。 */
      fetchEnabled: KH.Config.normalizeFetchEnabled(f.fetchEnabled, legacyFetch),
      /* 「抓取范围」（K74 · 嵌套表格抓哪一层）——**写路径**的归一，与读路径
       * （`Config.normalize`）和消费侧（`fetch.js`）共用 `KH.Config.normalizeFetchRange`。
       * 缺键 / 非法值 → `'auto'`；显式 `self` 绝不翻回 `auto`（与 fetchEnabled 同一套写法）。
       * `csv: 0`：不进 CSV（仍是 18 列契约）。 */
      fetchScope: KH.Config.normalizeFetchRange(f.fetchScope),
      /* 【2.0.19.3 · m03229 ②③④】imgPlaceholder / valueChars / autoTerm / autoTermLabels
       * 四个关键词级键已删除：都改成字段级（#占 / ~N / #期），写路径不需要再归一。 */

      createdAt: f.createdAt || Date.now(),
      updatedAt: f.updatedAt || Date.now()
    };
  }

  /** 让任意来源（导入 JSON / CSV / 旧版存量）的关键词变成规范形状，且**不改语义** */
  function sanitizeKeyword(raw, cfg) {
    const k = newKeyword(raw, cfg);
    // 罕见字标记：只有 text 恰为占位符时才是罕见字（旧版 _normalizeKind 语义）
    if (k.text === RARE_KEYWORD) k.kind = 'rare';
    // 组合词必须同时有 cellVerifyEnabled 与标题词，否则视为普通词（旧版 isCombo 判定）
    if (!(k.cellVerifyEnabled && k.cellVerify)) {
      k.cellVerifyEnabled = false;
    }
    // 仅抓取 = 有标题词 + 无核心词 + 配了抓取字段（旧版 specialFetch）
    if (k.cellVerifyEnabled && !k.text.trim() && k.fetchLabels.trim()) k.fetchOnly = true;
    else delete k.fetchOnly;
    return k;
  }

  function newGroup(form) {
    const f = form || {};
    return {
      id: f.id || uid(),
      name: str(f.name).trim(),
      bgColor: str(f.bgColor),
      textColor: str(f.textColor),
      important: !!f.important,
      importantNote: str(f.importantNote),
      impNoteUseHlColor: !!f.impNoteUseHlColor,
      imgSize: f.imgSize || '',
      noteFontSize: f.noteFontSize || ''
    };
  }

  /* ------------------------------------------------------------------ 读写 */

  /** 写路径的配置来源：**磁盘为准**，调用方传进来的 `cfg` 只配当读盘失败时的兜底。
   *
   * 为什么不能信 `cfg`：两条真实来路都不可信 ——
     *   ① 旧页面内编辑器在「全局暂停 / 本站禁用 / 无规则」的文档里拿不到内核配置时曾送 `{}`，
     *      而 `{}` 是真值 ⇒ 旧写法
   *      `cfg || await this.load()` 的短路**不触发** ⇒ `(config.keywords||[])` 是空表
   *      ⇒ 整表被覆盖成用户刚加的那一个词（P0：词库看起来"全没了"）；
     *   ② 编辑器读到的旧快照，之后别处又加了词 ⇒ last-write-wins 把别人的改动吃掉。
   * 读盘失败且兜底快照也没有 keywords 时**宁可抛错**：编辑器会把它显示成「保存失败」、
   * 弹窗保持打开，用户重试即可 —— 绝不用空表去覆盖词库。 */
  async function configForWrite(cfg) {
    let disk = null;
    try { disk = await Store.load(); } catch (err) { disk = null; }
    if (disk && Array.isArray(disk.keywords)) return disk;
    if (cfg && Array.isArray(cfg.keywords)) return cfg;
    throw new Error('读取本地配置失败，无法安全保存（请重试，或刷新页面后再存）');
  }

  /* 锁包装后保留未包装的原始方法引用：已持锁的复合写入（importPicked → importJSON）
   * 必须调用原始版，不能再进同一个串行队列等自己。 */
  const _rawMutation = Object.create(null);

  const Store = {
    CSV_HEADERS,
    RARE_KEYWORD,

    uid, keywordKey, axisOf, dupIndex, findDup, dupMessage,
    newKeyword, sanitizeKeyword, newGroup,

    /** 读：一律走内核唯一真源（默认值/兼容/校验都在 config.js） */
    async load() {
      const r = await KH.Config.load();
      return r.config;
    },

    /** 写：统一剔除废弃键后落盘（订阅方由内容脚本的 storage.onChanged 自动热更新）
     *
     * 失败必须**抛出去**：配额顶满 / 存储被用户禁用时，chrome 不会让 `set()` 抛错，
     * 只把错误放进 `chrome.runtime.lastError`（回调照常被调用）。旧写法无条件 `resolve`
     * ⇒ 调用方拿到"成功"，于是设置页重渲染出一个根本没落盘的状态、popup 弹「已禁用本站高亮」，
     * 而磁盘零写入 —— 动作永久丢失且零提示（C7 F-1）。 */
    async patch(obj) {
      const s = storage();
      const safe = KH.Config.stripDeprecated(obj);
      if (!s) return safe;
      await new Promise((resolve, reject) => {
        s.set(safe, () => {
          const err = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) || null;
          if (err) reject(new Error('本地存储写入失败：' + (err.message || err)));
          else resolve();
        });
      });
      return safe;
    },

    /* ---------------- 关键词增删改（唯一入口，options / popup 共用） ---------------- */

    async upsertKeyword(kw, cfg) {
      const config = await configForWrite(cfg);
      const list = (config.keywords || []).slice();
      const item = sanitizeKeyword(kw, config);
      item.updatedAt = Date.now();
      const idx = list.findIndex(k => k && item.id && k.id === item.id);
      if (idx >= 0) list[idx] = item; else list.push(item);
      await this.patch({ keywords: list });
      return item;
    },

    async removeKeywords(ids) {
      const config = await this.load();
      const set = new Set(ids || []);
      const list = (config.keywords || []).filter(k => !(k && set.has(k.id)));
      await this.patch({ keywords: list });
      return list;
    },

    /** 批量改字段（批量栏用）：patchFn 返回要合并的对象 */
    async patchKeywords(ids, patchFn) {
      const config = await this.load();
      const set = new Set(ids || []);
      const list = (config.keywords || []).map(k => {
        if (!k || !set.has(k.id)) return k;
        return Object.assign({}, k, patchFn(k), { updatedAt: Date.now() });
      });
      await this.patch({ keywords: list });
      return list;
    },

    /** 批量改指向用的纯函数（2.0.16.8 · m21072）：把值规格里的 `@旧字段` 换成 `@新字段`。
     *  只认 `@` 后面紧跟的那个字段名，遇到 `#`（进表后缀）/ `|`（下一段）/ 空白/结尾就停，
     *  所以 `应用截图@2`（偏移量）和 `#图` 这类后缀都不会被误改。字段名不做前缀匹配：
     *  `@应用截图2` 不是 `@应用截图`，换不到 —— 宁可漏改，不可错改。 */
    remapScopeName(value, from, to) {
      const f = String(from == null ? '' : from).trim();
      const t = String(to == null ? '' : to).trim();
      const src = String(value == null ? '' : value);
      if (!f || !t || f === t) return src;
      const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp('@' + esc + '(?=[#|｜\\s]|$)', 'g');
      return src.replace(re, '@' + t);
    },

    async upsertGroup(group) {
      const config = await this.load();
      const list = (config.groups || []).slice();
      const item = newGroup(group);
      const idx = list.findIndex(g => g && item.id && g.id === item.id);
      if (idx >= 0) list[idx] = item; else list.push(item);
      await this.patch({ groups: list });
      return item;
    },

    async removeGroup(id) {
      const config = await this.load();
      const list = (config.groups || []).filter(g => !(g && g.id === id));
      // 组被删 → 组内关键词的 groupId 置空（否则成为悬空引用，配色静默失效）
      const keywords = (config.keywords || []).map(k => (k && k.groupId === id) ? Object.assign({}, k, { groupId: null }) : k);
      await this.patch({ groups: list, keywords });
    },

    /* ---------------- 分组名 ⇄ id ---------------- */

    groupNameMap(config) {
      const map = new Map();
      for (const g of (config && config.groups) || []) if (g && g.id) map.set(g.id, g.name || '');
      return map;
    },

    groupIdMap(config) {
      const map = new Map();
      for (const g of (config && config.groups) || []) if (g && g.name) map.set(g.name, g.id);
      return map;
    },

    /* ---------------- CSV ---------------- */

    csvEscape(v) {
      const s = str(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    },

    /** 逐字符解析一行 CSV（支持引号内的逗号与换行转义）—— 唯一实现 */
    parseCSVLine(line) {
      const out = [];
      let cur = '';
      let quoted = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
          if (ch === '"') {
            if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
          } else cur += ch;
        } else if (ch === '"') {
          quoted = true;
        } else if (ch === ',') {
          out.push(cur); cur = '';
        } else cur += ch;
      }
      out.push(cur);
      return out;
    },

    /** 一行关键词的**原始**列值（唯一来源：CSV 导出与 Excel 导出共用同一份列语义，避免两套漂移） */
    rowValues(k, names) {
      const FT = KH.FieldTokens;
      const ft = FT && typeof FT.fromForm === 'function' ? FT.fromForm(k) : null;
      const fetchList = ft ? ft.fetchLabels : [];
      const imgKw = ft ? ft.imgOcrKeyword : [];
      const imgNeed = ft ? ft.imgOcrNeed : [];
      return [
        str(k.text),
        str(k.note || ''),
        names.get(k.groupId) || '',
        k.enabled ? '是' : '否',
        k.caseSensitive ? '是' : '否',
        k.wholeWord ? '是' : '否',
        k.useRegex ? '是' : '否',
        k.bgColor || '',
        k.textColor || '',
        k.important ? '是' : '否',
        str(k.importantNote || ''),
        k.cellVerifyEnabled ? '是' : '否',
        str(k.cellVerify || ''),
        k.cellVerifyMatchMode || 'include',
        k.cellVerifyCaseSensitive ? '是' : '否',
        k.cellVerifyUseRegex ? '是' : '否',
        ft ? cellTokenContents(fetchList) : str(k.fetchLabels || ''),
        axisOf(k),   // B9：CSV 第 18 列与判重/保存/编译同一个判据（老键 cellVerifyAxis 也认）
        ft ? cellTokenSuffixes(fetchList) : '',
        ft ? cellTokenContents(imgKw) : '',
        ft ? cellTokenSuffixes(imgKw) : '',
        ft ? cellTokenContents(imgNeed) : '',
        ft ? cellTokenSuffixes(imgNeed) : ''
      ];
    },

    /**
     * 导出用的规范形状（B5）：走**唯一**的规范构造器 `sanitizeKeyword` / `newGroup`，
     * 于是"导出即全量新格式" —— 不再把 `impNoteBg` / `_flipped` / `cellVerifyAxis` 这类
     * 旧键 / 派生键写进文件（它们只会在导入侧被 `newKeyword` 丢掉，写出去只会让人以为有效）。
     *
     * ⚠️ **不得凭空生成时间戳**：`newKeyword` 会给缺失的 `createdAt`/`updatedAt` 补 `Date.now()`，
     * 导出时若照单全收，一条旧词会看起来"刚刚创建"。原对象没有这两个键 ⇒ 导出的那条也不写。
     * ⚠️ 只丢**未知键**：模块关着时已填的值（`cellVerify` / `cellOffset` / `fetchLabels` /
     * `imgOcr*` / `importantNote` / `imgSize` / `impNoteUseHlColor`）一律逐字保留 ——
     * `newKeyword` 的白名单本来就是全字段照抄，`sanitizeKeyword` 只额外把
     * `cellVerifyEnabled` 归零（`cellVerify` 为空时本来就无效，契约 §四.1 允许）。
     */
    normalizeForExport(kw, cfg) {
      const src = kw || {};
      const out = sanitizeKeyword(src, cfg);
      if (src.createdAt === undefined) delete out.createdAt;
      if (src.updatedAt === undefined) delete out.updatedAt;
      return out;
    },

    /**
     * CSV 导出。**"Excel 友好"是硬要求**（用户实测要求"表格形式"）：
     *   · UTF-8 BOM 开头 —— 否则 Excel 打开中文全是乱码；
     *   · **CRLF 行尾** —— 老版本 Excel 对纯 LF 的兼容不稳；
     *   · 多行备注由 csvEscape 用引号包住（既有行为），Excel 显示为单元格内换行。
     * B5：列值取自**同一份规范化列表**（与 `exportJSON` 同源），确保第 18 列等列值口径一致。
     */
    exportCSV(config) {
      const cfg = config || {};
      const names = this.groupNameMap(cfg);
      const rows = (cfg.keywords || []).map(k => this.normalizeForExport(k, cfg))
        .map(k => this.rowValues(k, names).map(v => this.csvEscape(v)).join(','));
      return '\uFEFF' + CSV_HEADERS.join(',') + '\r\n' + rows.join('\r\n');
    },

    /**
     * Excel 表格导出（`.xls` = 一份 HTML 单表，Excel 原生识别、**不需要任何依赖**）。
     * 为什么要单独做一个格式：CSV 在 Excel 里只是纯文本 —— 颜色列是 `#ff0000` 这种裸串、
     * 长备注挤成一团。HTML 表能让 Excel 直接渲染成**带边框的表格**，
     * 并把「底色 / 文字色」两列**按真实颜色上色**、冻结首行、
     * 单元格按文本格式（`mso-number-format:"\@"`，避免 `3-4` 被当成日期）。
     */
    exportExcelTable(config) {
      const cfg = config || {};
      const names = this.groupNameMap(cfg);
      const esc = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const I_BG = 7, I_FG = 8;   // 与 rowValues 的列序对应（底色 / 文字色）
      const body = (cfg.keywords || []).map(k => {
        const vals = this.rowValues(k, names);
        const cells = vals.map((v, i) => {
          let style = '';
          if (i === I_BG && /^#[0-9a-f]{6}$/i.test(String(v))) style = ' style="background:' + v + '"';
          if (i === I_FG && /^#[0-9a-f]{6}$/i.test(String(v))) style = ' style="color:' + v + ';font-weight:600"';
          return '<td' + style + '>' + esc(v).replace(/\r?\n/g, '<br>') + '</td>';
        }).join('');
        return '<tr>' + cells + '</tr>';
      }).join('');
      return '\uFEFF' +
        '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8">' +
        '<!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet>' +
        '<x:Name>关键词</x:Name><x:WorksheetOptions><x:FreezePanes/><x:FrozenNoSplit/>' +
        '<x:SplitHorizontal>1</x:SplitHorizontal><x:TopRowBottomPane>1</x:TopRowBottomPane>' +
        '</x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]-->' +
        '<style>table{border-collapse:collapse}td,th{border:1px solid #c8ced8;padding:3px 8px;' +
        'font-family:"Microsoft YaHei",sans-serif;font-size:11pt;vertical-align:top;' +
        'white-space:normal;mso-data-placement:same-cell}th{background:#eaf1fb;font-weight:600}</style>' +
        '</head><body><table><thead><tr>' +
        CSV_HEADERS.map(h => '<th>' + esc(h) + '</th>').join('') +
        '</tr></thead><tbody>' + body + '</tbody></table></body></html>';
    },

    /** 本扩展导出的 `.xls`（HTML 单表）→ CSV 文本，供同一套预览/导入校验复用。
     * 只解析 HTML 表格；真正压缩过的 `.xlsx` 是 zip 二进制，不在此伪装支持。 */
    excelTableToCSV(html) {
      const src = str(html);
      const table = (src.match(/<table\b[\s\S]*?<\/table>/i) || [])[0];
      if (!table) return '';
      const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
        const k = e.toLowerCase();
        if (k === 'amp') return '&';
        if (k === 'lt') return '<';
        if (k === 'gt') return '>';
        if (k === 'quot') return '"';
        if (k === 'apos') return "'";
        if (k === 'nbsp') return ' ';
        const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      });
      const trs = table.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
      return trs.map((tr) => {
        const cells = tr.match(/<t[dh]\b[^>]*>[\s\S]*?<\/t[dh]>/gi) || [];
        return cells.map((td) => {
          const inner = td.replace(/^<t[dh]\b[^>]*>/i, '').replace(/<\/t[dh]>$/i, '');
          const text = decode(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
            .replace(/\u00a0/g, ' ');
          return this.csvEscape(text);
        }).join(',');
      }).join('\r\n');
    },

    /**
     * 把整段 CSV 切成「记录」。
     * **必须尊重引号**：导出侧会把含换行的备注用引号包成一个字段
     * （`"多行备注\n第二行"`），若像旧版那样直接 `split('\n')`，
     * 一个字段会被切成两行 → **凭空多出一条关键词**（实测：2 条导出、3 条导入）。
     */
    parseCSV(text) {
      let s = str(text).replace(/^\uFEFF/, '');
      /* Excel / Google Sheets 另存 CSV 时常在首行插一行 `sep=,`（声明分隔符）——
       * 不剥掉就会被当成表头 → 列数校验直接失败（用户拿 Excel 存回来的文件导不进来）。 */
      s = s.replace(/^sep=,\r?\n/i, '');
      const records = [];
      let fields = [], cur = '', quoted = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quoted) {
          if (ch === '"') {
            if (s[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
          } else cur += ch;
        } else if (ch === '"') {
          quoted = true;
        } else if (ch === ',') {
          fields.push(cur); cur = '';
        } else if (ch === '\n') {
          fields.push(cur); records.push(fields); fields = []; cur = '';
        } else if (ch === '\r') {
          /* 与 \n 一起处理，单独出现时忽略 */
        } else cur += ch;
      }
      fields.push(cur);
      records.push(fields);
      // 丢掉首尾/中间的空行（尾随换行、纯空白行都不算数据行）
      return records.filter(r => !(r.length === 1 && r[0].trim() === ''));
    },

    /**
     * 【2.0.8.13 需求②】CSV → **计划**（纯计算，不写盘）。
     * 导入预览与真正的导入必须共用这一份判据 —— 否则"预览说新增 12 条、进去只有 9 条"这种漂移迟早出现。
     * 返回 { keywords, groups, rows, stats }：
     *   rows[i] = { line, kwText, group, action: 'add'|'dup'|'bad', reason }
     *   stats   = { added, skipped, bad, groupsCreated }
     * 调用方必须自己给已加载的 config（预览发生在写盘之前，这里不碰 storage）。
     */
    planCSV(text, config) {
      const cfg = config || {};
      const records = this.parseCSV(text);
      if (records.length < 2) throw new Error('CSV 格式无效：至少需要表头 + 1 行数据');

      const header = records[0].map(x => String(x).trim());
      // 兼容三代列宽：17 列（v1，无组合方向）/ 18 列（v2，后缀混在字符串里）/ 23 列（v3，内容与后缀分列）。
      const isV3 = header.length === CSV_HEADERS.length;
      if (!isV3 && header.length !== CSV_HEADERS_V2 && header.length !== CSV_HEADERS_V1) {
        throw new Error('CSV 列数不符：期望 ' + CSV_HEADERS_V1 + '（旧版）、' + CSV_HEADERS_V2 +
          '（v2）或 ' + CSV_HEADERS.length + '（v3 内容+后缀）列，实际 ' + header.length + ' 列');
      }

      const keywords = (cfg.keywords || []).slice();
      const groups = (cfg.groups || []).slice();
      const byName = new Map();
      for (const g of groups) if (g && g.name) byName.set(g.name, g);

      const keySet = new Set(keywords.map(keywordKey));
      const stats = { added: 0, skipped: 0, bad: 0, groupsCreated: 0 };
      const rows = [];

      for (let i = 1; i < records.length; i++) {
        const v = records[i];
        if (!v.length) continue;
        /* A1：首列为空**不等于空行** —— 「仅抓取」词（无核心词、只有标题词 + 抓取字段）
         * 导出时第 1 列本来就是空的。判据照契约 §四.2：「单元格组合」列（第 12 列，
         * 下标 11）＝`是` 且「标题关键词(左格)」（第 13 列，下标 12）非空，就不许跳过。 */
        const comboOnlyRow = (str(v[11]).trim() === '是') && !!str(v[12]).trim();
        if (!str(v[0]).trim() && !comboOnlyRow) {
          stats.bad++;
          rows.push({ line: i, kwText: '', group: str(v[2]).trim(), action: 'bad', reason: '关键词为空，这一行会被跳过' });
          continue;
        }

        const groupName = str(v[2]).trim();
        let groupId = null;
        if (groupName) {
          let g = byName.get(groupName);
          if (!g) {
            g = newGroup({ name: groupName });
            groups.push(g);
            byName.set(groupName, g);
            stats.groupsCreated++;
          }
          groupId = g.id;
        }

        const form = {
          text: v[0],
          note: v[1],
          groupId,
          enabled: v[3] !== '否',
          caseSensitive: v[4] === '是',
          wholeWord: v[5] === '是',
          useRegex: v[6] === '是',
          bgColor: v[7],
          textColor: v[8],
          important: v[9] === '是',
          importantNote: v[10],
          cellVerifyEnabled: v[11] === '是',
          cellVerify: v[12],
          cellVerifyMatchMode: (v[13] === 'exact') ? 'exact' : 'include',
          cellVerifyCaseSensitive: v[14] === '是',
          cellVerifyUseRegex: v[15] === '是',
          fetchLabels: v[16],
          comboAxis: (v[17] === 'tb') ? 'tb' : 'lr'
        };
        if (isV3 && KH.FieldTokens) {
          /* v3 的内容列严格当“内容”原文用，不回头按标点拆；后缀列按同一换行位置配对。 */
          const tokens = {
            fetchLabels: tokensFromCells('fetchLabels', v[16], v[18]),
            imgOcrKeyword: tokensFromCells('imgOcrKeyword', v[19], v[20]),
            imgOcrNeed: tokensFromCells('imgOcrNeed', v[21], v[22])
          };
          form.fieldTokens = tokens;
          form.fetchLabels = KH.FieldTokens.toLegacy('fetchLabels', tokens.fetchLabels);
          form.imgOcrKeyword = KH.FieldTokens.toLegacy('imgOcrKeyword', tokens.imgOcrKeyword);
          form.imgOcrNeed = KH.FieldTokens.toLegacy('imgOcrNeed', tokens.imgOcrNeed);
        }
        const kw = sanitizeKeyword(form, cfg);
        /* 新格式含图片两列时没有单独的总开关列；只要导入了图片词条，就按“启用图片 OCR”处理。 */
        if (isV3 && form.fieldTokens &&
          (form.fieldTokens.imgOcrKeyword.length || form.fieldTokens.imgOcrNeed.length)) {
          kw.imgOcr = true;
        }

        const key = keywordKey(kw);
        if (keySet.has(key)) {
          stats.skipped++;
          rows.push({ line: i, kwText: String(kw.text || ''), group: groupName, action: 'dup', reason: '与已有关键词重复（前格+后格同）' });
          continue;
        }
        keySet.add(key);
        keywords.push(kw);
        stats.added++;
        rows.push({ line: i, kwText: String(kw.text || ''), group: groupName, action: 'add', reason: '' });
      }

      return { keywords, groups, rows, stats };
    },

    /** 导入预览：只算不写。`rows` 原样给 UI（它自己截前 N 行展示）。 */
    previewCSV(text, config) {
      return this.planCSV(text, config);
    },

    /** CSV 导入：按组名回建分组（否则关键词脱离分组、分组配色丢失） */
    async importCSV(text, config) {
      const cfg = config || await this.load();
      const plan = this.planCSV(text, cfg);
      const stats = { added: plan.stats.added, skipped: plan.stats.skipped, groupsCreated: plan.stats.groupsCreated };
      await this.patch({ keywords: plan.keywords, groups: plan.groups });
      return stats;
    },

    /* ---------------- JSON ---------------- */

    /**
     * 可导出的「样式/配置」键 —— 新增配置项时只改这一处。
     * **不含** `globalEnabled` / `shadowDOMEnabled` / `suspendInactiveTab`：
     * 这三个是"本机开关"，只有**完整备份**（4 块全选）才随文件走，
     * 部分导出带上会把接收方的本机开关一起带偏（旧版 v1.52.0 就是这么做的，不得回退）。
     */
    STYLE_KEYS: [
      'highlightStyle', 'noteCardStyle', 'matchSettings', 'importantNote',
      /* 【2.0.22 · DUP-10】pageCleanClick 已从白名单移除：它没有任何 UI、读取点恒为默认 false
       * （病根已由 CSS.highlights 根治，见 config.js 注释）。放进导出只会让备份多一个永远为 false
       * 的键；键本身保留，旧文件里出现它也不报错（导入按 defaults 校验）。 */
      'pageResidualClean', 'pageRebuildOnChange',
      /* K78·① 折叠内容的扫描开关：也是"行为档位"（换机器/恢复备份后应当跟着走） */
      'scanCollapsedCustom',
      'pageRebuildSilentMs', 'pageRebuildGapMs', 'notePanelWidth',
      /* 【2.0.8.6 需求①】图文合并的标题表：用户配的"行为档位"，换机器/恢复备份要跟着走。 */
      'imgMerge',
      /* K58 变更处理方式：这是用户选的"行为档位"，换台机器/恢复备份后应该跟着走
       * （与 globalEnabled / shadowDOMEnabled 这类"本机开关"不同）。 */
      'changeHandling',
      /* 【2.0.8.13 需求④】界面主题：用户选的外观档位，换机器/恢复备份应当跟着走
       * （不是凭据、也不是本机专有状态，所以进 STYLE_KEYS 而不是"不导出"）。 */
      'uiTheme',
      /* 【2.0.22 · CONF-16】图片识别的**默认档位**（默认识别张数 + 引擎）：用户配置，
       * 换机器 / 恢复备份必须跟着走。`crossOriginSites` 是**逐站点的本机授权**
       * （等于替页面再发一次请求），由 EXCLUDE_FIELDS 在导出时剔掉 —— 接收方要就自己授权。
       * 此前这里漏了 imgOcr：分享码靠 sharePayload 补丁救回来、完整备份却丢了档位，
       * 同一个导出契约两套结果。 */
      'imgOcr'
    ],

    /** 导出时**必须剔掉**的字段（块 → 字段名数组）：块跟着走，但里面的本机授权不跟着走。
     *  唯一实现是 pickStyles()，导出文件与分享码都走它 —— 别再在别处各打一处补丁（CONF-16 / DUP-12）。 */
    EXCLUDE_FIELDS: {
      imgOcr: ['crossOriginSites']
    },

    /** **本机即时状态**：永远不进任何导出（导出文件 / 分享码都不带），旧文件仍可导入兼容。
     *  判据：换一台机器没有意义、带过去只会把接收方的本机状态带偏。 */
    /* focusMode（2.0.23.32 需求⑦ 专注模式）是本机使用习惯（哪个标签页是专注页随会话走），不随导出 / 备份迁移 */
    LOCAL_ONLY_KEYS: ['siteDisabledMap', 'focusMode'],

    /** 只有完整备份才携带的全局开关 */
    /* 【2.0.16.4】policy 是全局开关（读不到正文时自动开后台标签页），不属于某个站点/样式，
   * 必须跟着 JSON 导出与跨设备同步走；漏登记会让「导出再导入」把用户的选择弄丢。 */
  /* 【2.0.17.5 · m26374】风险词库随导出 / 备份走（用户自建词表，换机不该重敲一遍）。 */
  GLOBAL_KEYS: ['globalEnabled', 'shadowDOMEnabled', 'suspendInactiveTab', 'policy', 'riskLexicon'],

    /** 导出文件格式版本（A2，2026-11-01）。
     *  语义：**结构性**变化的递增号，不是插件版本号——插件可以从 2.0.8 跳到 2.1.0，
     *  只要 JSON 的 4 块结构没变，这里就还是 1。导入端遇到比它认识的更高值时应提示
     *  「这份备份来自更新版本」，而不是当成损坏文件静默丢弃。 */
    SCHEMA_VERSION: 1,

    /** 导入端结构版本校验（CONF-14）：比本扩展认识的更高 ⇒ 明确告诉用户升级，
     *  而不是当成损坏文件静默丢弃（此前 schemaVersion 只写不读）。 */
    checkSchema(data) {
      const meta = (data && data.meta) || {};
      const n = Number(meta.schemaVersion);
      if (Number.isFinite(n) && n > this.SCHEMA_VERSION) {
        throw new Error('这份备份来自更新版本（结构版本 ' + n + '，本扩展认识 ' + this.SCHEMA_VERSION + '）：请先升级扩展再导入');
      }
      return data;
    },

    /** 结构迁移链骨架：当前只有 v1，没有要搬的字段；将来 SCHEMA_VERSION 递增时在这里逐级转换。
     *  即使现在什么也不做也要被 importJSON 调用 —— 否则升级时没人会记得加这一步。 */
    migrate(data) {
      return data;
    },

    pick(obj, keys) {
      const out = {};
      for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
      return out;
    },

    /** 样式块导出：按 STYLE_KEYS 取，再按 EXCLUDE_FIELDS 剔掉本机授权字段。
     *  **导出文件与分享码共用这一个出口**（此前分享码在 sharePayload 里另补 imgOcr，
     *  导入端在 importJSON 里再补一次 —— 三处各说一遍，漏一处就静默丢数据）。 */
    pickStyles(cfg) {
      const out = this.pick(cfg || {}, this.STYLE_KEYS);
      for (const block of Object.keys(this.EXCLUDE_FIELDS)) {
        const v = out[block];
        if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
        const next = Object.assign({}, v);
        for (const f of this.EXCLUDE_FIELDS[block]) delete next[f];
        out[block] = next;
      }
      return out;
    },

    /** 导出 JSON（4 块 + meta）。scope 省略＝完整备份 */
    exportJSON(scope, config) {
      const cfg = config || {};
      const sc = scope || { keywords: true, siteRules: true, siteDisabled: true, styles: true };
      const out = {};
      /* B5：关键词与分组**都走规范构造器**（`normalizeForExport` → `sanitizeKeyword` / `newGroup`），
       * 于是导出文件里不再出现 `impNoteBg` / `_flipped` / `cellVerifyAxis` 这类旧键或派生键；
       * 时间戳与"模块关着时已填的值"按 §四.1 的两条 ⚠️ 处理（见 `normalizeForExport` 注释）。 */
      if (sc.keywords) {
        out.keywords = (cfg.keywords || []).map(k => this.normalizeForExport(k, cfg));
        out.groups = (cfg.groups || []).map(g => newGroup(g));
      }
      if (sc.siteRules) out.siteRules = cfg.siteRules || [];
      /* 【2.0.22 · SEC-02】`siteDisabledMap` 是**本机即时状态**（LOCAL_ONLY_KEYS）：任何导出都不带。
       * 旧版这里按 `sc.siteDisabled` 勾选写出，而设置页同屏写着「不随导出分享」—— 承诺和实现相反。
       * 改成结构上不可能写出去之后，导出面板也不再需要那个勾选项。 */
      if (sc.styles) out.styles = this.pickStyles(cfg);

      // 完整备份才带全局开关：部分导出带上会把对方本机开关带偏（旧版行为，不得回退）
      const full = sc.keywords && sc.siteRules && sc.styles;
      if (full) {
        for (const k of this.GLOBAL_KEYS) {
          if (cfg[k] !== undefined) out[k] = cfg[k];
        }
      }
      out.meta = {
        app: 'keyword-highlighter',
        schemaVersion: this.SCHEMA_VERSION,
        version: (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest)
          ? chrome.runtime.getManifest().version : '',
        /* siteDisabled 恒 false：本机即时状态永不随文件走（见 LOCAL_ONLY_KEYS / SEC-02）。
         * 保留这个字段是为了旧版导入端读 meta.scope 时不至于缺键。 */
        scope: { keywords: !!sc.keywords, siteRules: !!sc.siteRules, siteDisabled: false, styles: !!sc.styles },
        exportedAt: new Date().toISOString()
      };
      return JSON.stringify(out, null, 2);
    },

    /** 导入前预检：告诉 UI 文件里到底有什么（旧版 getImportPreview） */
    previewJSON(text) {
      const data = JSON.parse(str(text));
      return {
        data,
        has: {
          keywords: Array.isArray(data.keywords),
          siteRules: Array.isArray(data.siteRules),
          siteDisabled: !!(data.siteDisabledMap && typeof data.siteDisabledMap === 'object'),
          styles: !!(data.styles || data.highlightStyle || data.noteCardStyle || data.matchSettings)
        }
      };
    },

    /* ---------------- 分享码（2.0.16.8 · m21072） ----------------
     * 用户原话：「关键词多选导出分享……现在的关键词导出很陈旧了，很多东西配置导出不了，
     * 比如图片关键词，进表后缀等」，拍板「完整 JSON + 再要一个「分享码」文本」。
     * 口径：分享码 = 完整 JSON（关键词/分组/站点规则/样式，含 imgOcr* 与进表后缀）→ gzip →
     * base64url，前面加 `KH1:`。**不带**站点禁用状态（本机即时状态，换台机器没有意义）与任何
     * 账号/密码（`ai` 块本来就不在导出里）。零依赖：CompressionStream 是浏览器内建的。 */
    SHARE_PREFIX: 'KH1:',

    /** 分享码里装的那份 JSON —— 与导出文件**同源**：`exportJSON` 已按同一份口径剔掉
     *  LOCAL_ONLY_KEYS（站点禁用状态）与 EXCLUDE_FIELDS（imgOcr.crossOriginSites），
     *  这里不再补任何补丁（2.0.22 之前分享码另补 imgOcr、导入端再补一次 —— 三处各说一遍）。 */
    sharePayload(config, opts) {
      const full = { keywords: true, siteRules: true, styles: true };
      const data = JSON.parse(this.exportJSON(full, config));
      if (opts && opts.keyword) {
        /* 【2.0.21.7 · 用户 m03390】分享码要具体到某个词：只留这个词，站点规则/分组/样式
         * 都不带 —— 那些是整份配置的东西，混进单关键词分享会把别人已有的设置盖掉。 */
        const kw = opts.keyword;
        const id = String(kw.id || '');
        const text = String(kw.text || '');
        data.keywords = (data.keywords || []).filter((k) => {
          if (!k || typeof k !== 'object') return false;
          if (id && String(k.id || '') === id) return true;
          return !!text && String(k.text || '') === text;
        });
        delete data.siteRules;
        delete data.styles;
        delete data.groups;
        if (!data.keywords.length) throw new Error('这个关键词已经不在配置里了，刷新后再试');
      }
      if (data.meta) {
        delete data.meta.exportedAt;   // 时间戳每次不同，删掉后同一份配置的分享码逐字相同
        delete data.meta.version;      // 插件版本号与本机相关，别让接收方误以为要同版本
        data.meta.share = true;
        if (opts && opts.keyword) data.meta.scope = 'keyword';
      }
      return JSON.stringify(data);
    },

    _b64u(bytes) {
      const CH = 0x8000;
      let s = '';
      for (let i = 0; i < bytes.length; i += CH) {
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
      }
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },

    _unb64u(str) {
      const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
      const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
      const bin = atob(s + pad);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    },

    /* Streams 的坑：`w.write()` / `w.close()` 返回的 promise 在流报错时会 **reject**。
     * 只 await 读取端（Response）而不管写入端，坏输入就会变成 unhandled rejection，
     * 在 Node 里直接把进程打死、在页面上变成控制台红字（2.0.16.8 单测踩到：Z_DATA_ERROR）。
     * 所以两端都接住，统一成一句人话。 */
    async _gzip(text) {
      if (typeof CompressionStream !== 'function') throw new Error('这个浏览器不支持压缩（CompressionStream），生成不了分享码');
      const cs = new CompressionStream('gzip');
      const w = cs.writable.getWriter();
      let buf = null;
      let bad = null;
      const sink = new Response(cs.readable).arrayBuffer().then((b) => { buf = b; }, (e) => { bad = bad || e; });
      try {
        await w.write(new TextEncoder().encode(text));
        await w.close();
      } catch (e) {
        bad = bad || e;
      }
      await sink;
      if (bad) throw new Error('压缩失败：' + ((bad && bad.message) || bad));
      return new Uint8Array(buf);
    },

    async _gunzip(bytes) {
      if (typeof DecompressionStream !== 'function') throw new Error('这个浏览器不支持解压（DecompressionStream），导入不了分享码');
      const ds = new DecompressionStream('gzip');
      const w = ds.writable.getWriter();
      let text = '';
      let bad = null;
      const sink = new Response(ds.readable).text().then((t) => { text = t; }, (e) => { bad = bad || e; });
      try {
        await w.write(bytes);
        await w.close();
      } catch (e) {
        bad = bad || e;
      }
      await sink;
      if (bad) throw new Error('分享码内容坏了（解压失败）；确认整段都复制过来了，没有缺字符');
      return text;
    },

    /** 生成分享码（永远回执对象，UI 不用 try/catch） */
    /* 【2.0.20.2 · 用户 m16306】分享码太长（一长串发不出去、只能转文件）：在**不改格式**的前提下
     * 只装「跟默认值不同」的字段。导入端 `sanitizeKeyword` / `Config.normalize` 会把默认值补回来，
     * 所以收件方拿到的配置完全一样，老版本也能照常导入（多出来的默认值本来就是它要补的）。 */
    _sameJSON(a, b) {
      try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
    },

    /** 递归丢掉与默认值相同的键（数组整体比较，不拆） */
    _dropDefault(val, def) {
      if (val === null || typeof val !== 'object' || Array.isArray(val)) return val;
      const out = {};
      for (const k of Object.keys(val)) {
        const v = val[k];
        if (v === undefined) continue;
        const d = (def && typeof def === 'object' && !Array.isArray(def)) ? def[k] : undefined;
        if (d !== undefined && this._sameJSON(v, d)) continue;
        out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? this._dropDefault(v, d || {}) : v;
      }
      return out;
    },

    /** 分享码的精简载荷（与 sharePayload 同源，只是把默认值删掉） */
    sharePayloadCompact(config, opts) {
      const data = JSON.parse(this.sharePayload(config, opts));
      const D = (KH.Config && KH.Config.defaults) || {};
      if (data.styles && typeof data.styles === 'object' && !Array.isArray(data.styles)) {
        const st = {};
        for (const k of Object.keys(data.styles)) {
          const v = data.styles[k];
          /* 图片识别的两个档位只有 2 个短键，留着最省事（也让老版本能读到） */
          if (k === 'imgOcr') { st.imgOcr = v; continue; }
          const d = D[k];
          if (d !== undefined && this._sameJSON(v, d)) continue;
          st[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? this._dropDefault(v, (d && typeof d === 'object') ? d : {}) : v;
        }
        data.styles = st;
      }
      if (Array.isArray(data.keywords)) {
        const cfg = config || {};
        data.keywords = data.keywords.map((k) => {
          if (!k || typeof k !== 'object') return k;
          const base = sanitizeKeyword({ text: k.text, id: k.id }, cfg);
          const out = {};
          for (const kk of Object.keys(k)) {
            /* id / text 是身份，时间戳留给收件方按导入时刻重排 */
            if (kk === 'id' || kk === 'text' || kk === 'createdAt' || kk === 'updatedAt') { out[kk] = k[kk]; continue; }
            /* fieldTokens 若能从兼容镜像无损推导出来，就不必重复写进分享码（收件方读取时会重建）；
             * 只有镜像切分会丢结构时才显式携带结构。 */
            if (kk === 'fieldTokens' && KH.FieldTokens) {
              const derived = KH.FieldTokens.fromForm({ fetchLabels: k.fetchLabels, imgOcrKeyword: k.imgOcrKeyword, imgOcrNeed: k.imgOcrNeed });
              if (this._sameJSON(derived, k.fieldTokens)) continue;
            }
            const bv = base[kk];
            if (bv !== undefined && this._sameJSON(k[kk], bv)) continue;
            out[kk] = k[kk];
          }
          return out;
        });
      }
      if (data.meta) {
        const meta = { app: data.meta.app, schemaVersion: data.meta.schemaVersion, share: true };
        if (data.meta.scope) meta.scope = data.meta.scope;
        data.meta = meta;
      }
      return JSON.stringify(data);
    },

    async exportShare(config, opts) {
      try {
        const text = this.sharePayloadCompact(config, opts);
        const bytes = await this._gzip(text);
        return { ok: true, code: this.SHARE_PREFIX + this._b64u(bytes), bytes: bytes.length, jsonBytes: text.length };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    },

    /** 解分享码 → { text, data }；不是分享码/内容坏了都抛人话错误 */
    async decodeShare(code) {
      const s = String(code == null ? '' : code).trim().replace(/\s+/g, '');
      if (s.indexOf(this.SHARE_PREFIX) !== 0) throw new Error('这不是分享码（应以 ' + this.SHARE_PREFIX + ' 开头）');
      let text = '';
      try {
        text = await this._gunzip(this._unb64u(s.slice(this.SHARE_PREFIX.length)));
      } catch (e) {
        throw new Error('分享码内容坏了（解压失败）；确认整段都复制过来了，没有缺字符');
      }
      let data = null;
      try { data = JSON.parse(text); } catch (e) { throw new Error('分享码内容坏了：' + ((e && e.message) || e)); }
      if (!data || typeof data !== 'object' || !data.meta || data.meta.app !== 'keyword-highlighter') {
        throw new Error('这段文本不是本插件的分享码');
      }
      return { text: text, data: data };
    },

    /** 导入分享码（与 importJSON 同一条写盘路径，合并/覆盖口径完全一致） */
    async importShare(code, opts, config) {
      const dec = await this.decodeShare(code);
      return this.importJSON(dec.text, opts, config);
    },

    /* ---------------- 分享码逐条挑（2.0.18 · m24051） ----------------
     * 用户原话：「分享码导入时候是不是不能列出有哪些词，自主选择添加哪个、哪些」，
     * 拍板「关键词 + 分组 + 站点规则都能勾；重复项标出来、默认不勾，勾上就是覆盖本机那条」。
     * planShare 只读不写：把分享码里的条目摊平 + 与现有配置比对（同 id 或同内容算重复）；
     * importPicked 按勾选逐条落库，重复项按「覆盖」处理（不是跳过）。 */
    async planShare(code, config) {
      const dec = await this.decodeShare(code);
      const cfg = config || await this.load();
      const data = dec.data || {};
      const kwCur = cfg.keywords || [];
      const kwIds = new Set(kwCur.map(k => k && k.id));
      const kwKeys = new Set(kwCur.map(keywordKey));
      const keywords = (Array.isArray(data.keywords) ? data.keywords : [])
        .map(k => sanitizeKeyword(k, cfg))
        .filter(k => k.text || (k.cellVerifyEnabled && k.cellVerify))
        .map((k, i) => ({
          idx: i,
          item: k,
          label: k.text || ('（仅抓取）' + (k.fetchLabels || '只抓字段')),
          dup: kwIds.has(k.id) || kwKeys.has(keywordKey(k))
        }));
      const gCur = cfg.groups || [];
      const gIds = new Set(gCur.map(g => g && g.id));
      const gNames = new Set(gCur.map(g => g && g.name));
      const groups = (Array.isArray(data.groups) ? data.groups : [])
        .map(g => newGroup(g))
        .filter(g => g.name)
        .map((g, i) => ({ idx: i, item: g, label: g.name, dup: gIds.has(g.id) || gNames.has(g.name) }));
      const ruleKey = r => (r ? (r.type || '') + '|' + (r.pattern || '') + '|' + (r.matchType || '') : '');
      const rCur = new Set((cfg.siteRules || []).map(ruleKey));
      const siteRules = (Array.isArray(data.siteRules) ? data.siteRules : [])
        .filter(r => r && typeof r.pattern === 'string' && r.pattern)
        .map((r, i) => ({ idx: i, item: r, label: (r.type || '规则') + ' · ' + r.pattern, dup: rCur.has(ruleKey(r)) }));
      return { data: data, keywords: keywords, groups: groups, siteRules: siteRules, hasStyles: !!(data.styles || data.highlightStyle || data.noteCardStyle || data.matchSettings) };
    },

    /** 按勾选导入分享码。pick = { keywords:[idx], groups:[idx], siteRules:[idx], styles:true }
     * 【并发边界】本方法自身会被 Store 底部的写入锁包装；配置必须在锁内重新读取。
     * 调用方（选项页）手里那份 cfg 只是打开选择框时的快照：若拿它算 plan/patch，
     * 期间别的页面刚保存的关键词会被整表旧快照覆盖。第三个旧 config 参数不再使用，
     * 保留函数签名兼容旧调用。 */
    async importPicked(code, pick) {
      const cfg = await this.load();
      const plan = await this.planShare(code, cfg);
      const data = plan.data || {};
      const sel = pick || {};
      const setOf = (k) => new Set((Array.isArray(sel[k]) ? sel[k] : []).map(n => Number(n)));
      const wantKw = setOf('keywords');
      const wantG = setOf('groups');
      const wantS = setOf('siteRules');
      const stats = { keywords: 0, groups: 0, siteRules: 0, replaced: 0 };
      const setObj = {};

      if (wantKw.size) {
        const cur = (cfg.keywords || []).slice();
        for (const row of plan.keywords) {
          if (!wantKw.has(row.idx)) continue;
          const item = sanitizeKeyword(row.item, cfg);
          let at = cur.findIndex(k => k && k.id === item.id);
          if (at < 0) at = cur.findIndex(k => keywordKey(k) === keywordKey(item));
          if (at >= 0) { cur[at] = item; stats.replaced++; } else { cur.push(item); stats.keywords++; }
        }
        setObj.keywords = cur;
      }
      if (wantG.size) {
        const cur = (cfg.groups || []).slice();
        for (const row of plan.groups) {
          if (!wantG.has(row.idx)) continue;
          const g = newGroup(row.item);
          let at = cur.findIndex(x => x && x.id === g.id);
          if (at < 0) at = cur.findIndex(x => x && x.name === g.name);
          if (at >= 0) { cur[at] = g; stats.replaced++; } else { cur.push(g); stats.groups++; }
        }
        setObj.groups = cur;
      }
      if (wantS.size) {
        const keyOfRule = r => (r ? (r.type || '') + '|' + (r.pattern || '') + '|' + (r.matchType || '') : '');
        const cur = (cfg.siteRules || []).slice();
        for (const row of plan.siteRules) {
          if (!wantS.has(row.idx)) continue;
          const r = row.item;
          const at = cur.findIndex(x => keyOfRule(x) === keyOfRule(r));
          if (at >= 0) { cur[at] = r; stats.replaced++; } else { cur.push(r); stats.siteRules++; }
        }
        setObj.siteRules = cur;
      }
      if (Object.keys(setObj).length) await this.patch(setObj);

      /* 样式 / 图片识别档位不是逐条数据，勾了「连带样式」就整块按合并口径导入（复用 importJSON 的同一段逻辑） */
      if (sel.styles !== false && plan.hasStyles) {
        const only = { keywords: false, siteRules: false, siteDisabled: false, styles: true };
        await _rawMutation.importJSON.call(this, JSON.stringify({ styles: data.styles, meta: data.meta }), { include: only, mode: 'merge' }, cfg);
      }
      return stats;
    },

    /**
     * 兼容读取：v2 的 `styles` 块，以及**旧版**平铺的
     * `highlightStyle` / `noteCardStyle` / `matchSettings`（存量文件必须能直接导入）。
     * 注意：旧版的 `noteFormat` 在 v2 已废弃，读到即忽略（不再落盘），
     * 且**绝不执行任何"组合词左右翻转"迁移**（方案 §7.2 铁律）。
     */
    stylesFrom(data) {
      const out = {};
      const src = Object.assign({}, (data && data.styles) || {});
      // 样式/行为配置块
      for (const k of this.STYLE_KEYS) {
        if (src[k] !== undefined) out[k] = src[k];
        else if (data && data[k] !== undefined) out[k] = data[k];
      }
      /* 【2.0.22 · CONF-16】本机授权字段不许随文件进来：`imgOcr.crossOriginSites` 等于替页面
       * 再发一次请求，只由本机设置页逐站点授权。旧分享码里没有这个键，但导入别人手工改过的
       * JSON 时必须有这道闸（导出侧已经剔掉，导入侧同样剔）。 */
      for (const block of Object.keys(this.EXCLUDE_FIELDS)) {
        const v = out[block];
        if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
        const next = Object.assign({}, v);
        for (const f of this.EXCLUDE_FIELDS[block]) delete next[f];
        out[block] = next;
      }
      // 全局开关：旧版文件把它们平铺在根上，v2 起只在**完整备份**里带；
      // 这里一并读出来，由调用方按"覆盖模式"决定是否落盘（保持旧文件可整机迁移）。
      for (const k of this.GLOBAL_KEYS) {
        if (data && data[k] !== undefined) out[k] = data[k];
        else if (src[k] !== undefined) out[k] = src[k];
      }
      return out;
    },

    /** 导入 JSON。opts = { include:{...}, mode:'merge'|'overwrite' } */
    async importJSON(text, opts, config) {
      const cfg = config || await this.load();
      const o = opts || {};
      const include = o.include || { keywords: true, siteRules: true, siteDisabled: true, styles: true };
      const mode = o.mode === 'overwrite' ? 'overwrite' : 'merge';

      const { data, has } = this.previewJSON(text);
      /* 【2.0.22 · CONF-14】先迁移、再校验结构版本：更高版本的备份要明确拒绝，
       * 不能因为「没有认识的 4 块」就被当成损坏文件静默丢弃。 */
      this.migrate(data);
      this.checkSchema(data);
      if (!(has.keywords || has.siteRules || has.siteDisabled || has.styles)) {
        throw new Error('无效的数据格式：既无关键词，也无站点规则 / 样式配置');
      }

      const setObj = {};
      const stats = { keywords: 0, groups: 0, siteRules: 0 };

      /* 关键词 + 分组 */
      if (include.keywords && has.keywords) {
        /* A1（唯一会丢数据的路径）：`text` 为空的**「仅抓取」词**是合法数据 —— 旧版
         * （1.52.0 `lib/storage.js`）的导入路径就保留它，v2 重构时被
         * `.filter(k => k.text)` 丢掉了。判据照契约 §四.2：核心词为空时，看
         * 「单元格组合」+「标题关键词(左格)」是否都成立（`sanitizeKeyword` 会顺带补 `fetchOnly`）。 */
        const srcKw = (data.keywords || []).map(k => sanitizeKeyword(k, cfg))
          .filter(k => k.text || (k.cellVerifyEnabled && k.cellVerify));
        const srcG = (data.groups || []).map(g => newGroup(g)).filter(g => g.name);
        if (mode === 'overwrite') {
          setObj.keywords = srcKw;
          setObj.groups = srcG;
          stats.keywords = srcKw.length;
          stats.groups = srcG.length;
        } else {
          const cur = cfg.keywords || [];
          const ids = new Set(cur.map(k => k && k.id));
          const keys = new Set(cur.map(keywordKey));
          const merged = cur.slice();
          for (const k of srcKw) {
            if (ids.has(k.id) || keys.has(keywordKey(k))) continue;
            merged.push(k); ids.add(k.id); keys.add(keywordKey(k)); stats.keywords++;
          }
          setObj.keywords = merged;

          const curG = cfg.groups || [];
          const gids = new Set(curG.map(g => g && g.id));
          const gnames = new Set(curG.map(g => g && g.name));
          const g = curG.slice();
          for (const gr of srcG) {
            if (gids.has(gr.id) || gnames.has(gr.name)) continue;
            g.push(gr); gids.add(gr.id); gnames.add(gr.name); stats.groups++;
          }
          setObj.groups = g;
        }
      }

      /* 站点规则 */
      if (include.siteRules && has.siteRules) {
        const src = (data.siteRules || []).filter(r => r && typeof r.pattern === 'string' && r.pattern);
        if (mode === 'overwrite') {
          setObj.siteRules = src;
          stats.siteRules = src.length;
        } else {
          const cur = cfg.siteRules || [];
          const key = r => (r ? (r.type || '') + '|' + (r.pattern || '') + '|' + (r.matchType || '') : '');
          const seen = new Set(cur.map(key));
          const merged = cur.slice();
          for (const r of src) { const k = key(r); if (k && !seen.has(k)) { merged.push(r); seen.add(k); stats.siteRules++; } }
          setObj.siteRules = merged;
        }
      }

      /* 站点禁用状态 */
      if (include.siteDisabled && has.siteDisabled) {
        const src = data.siteDisabledMap || {};
        setObj.siteDisabledMap = (mode === 'merge')
          ? Object.assign({}, cfg.siteDisabledMap || {}, src)
          : src;
      }

      /* 样式 / 配置 */
      if (include.styles) {
        const styles = this.stylesFrom(data);
        for (const k of Object.keys(styles)) {
          const v = styles[k];
          if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            setObj[k] = Object.assign({}, cfg[k] || {}, v);   // 嵌套配置按块合并，避免半截配置覆盖掉兄弟键
          } else if (v !== undefined) {
            setObj[k] = v;
          }
        }
        /* 【2.0.22 · CONF-16】imgOcr 现在就在 STYLE_KEYS 里，档位由 stylesFrom 统一带出来；
         * 本机授权字段 crossOriginSites 被 EXCLUDE_FIELDS 在导出侧剔掉、导入侧也剔（stylesFrom 尾部），
         * 而上面 1204 的**按块浅合并**（Object.assign({}, cfg[k], v)）会让接收方本机的 crossOriginSites
         * 原样保留 —— 这正是「块跟着走、块内本机授权不跟着走」的对称实现，不需要任何特判。
         * 原来这里单独补一次 defaultMax / engine 的两个键已删：那是同一契约的第二份实现。 */
        // 全局开关：仅"覆盖"模式且文件确实带它时才恢复（旧版行为）
        if (mode === 'overwrite' && data.globalEnabled !== undefined) setObj.globalEnabled = data.globalEnabled !== false;
      }

      await this.patch(setObj);
      return stats;
    },

    /** 重置数据（按块）。scope 同 exportJSON */
    async reset(scope, config) {
      const cfg = config || await this.load();
      const sc = scope || { keywords: true, siteRules: true, siteDisabled: true, styles: true };
      const setObj = {};
      if (sc.keywords) { setObj.keywords = []; setObj.groups = []; }
      if (sc.siteRules) setObj.siteRules = [];
      if (sc.siteDisabled) setObj.siteDisabledMap = {};
      if (sc.styles) {
        /* 【2.0.22 · CONF-15】STYLE_KEYS 与 GLOBAL_KEYS 都是「配置块」：旧实现只重置
         * globalEnabled，policy / riskLexicon / shadowDOMEnabled / suspendInactiveTab 在
         * 「重置」之后仍留着旧值 —— 用户以为清干净了，其实没清。键清单只认这两个常量。 */
        for (const k of this.STYLE_KEYS) setObj[k] = KH.Config.defaults[k];
        for (const k of this.GLOBAL_KEYS) {
          if (KH.Config.defaults[k] !== undefined) setObj[k] = KH.Config.defaults[k];
        }
      }
      await this.patch(setObj);
      return setObj;
    },

    /** 导出下载（Blob + a[download]）—— 唯一实现 */
    download(filename, content, mime) {
      const blob = new Blob([content], { type: (mime || 'application/json') + ';charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  };

  /* 【P3 · 存储写串行化】读-改-写型方法（先 load 整表，再 patch 整表）并发执行会
   * last-write-wins 丢更新：例如两个页面同时保存关键词，后写者的旧快照会把先写者刚加的项覆盖掉。
   * storage.local.set 本身原子，但“读快照→改→写”不是；这里只给真正的读改写方法排队，
   * 纯 patch/load 不排队（不同键 patch 本身可安全并发）。队列尾永远吞错，单个失败不堵后续。 */
  let _mutationTail = Promise.resolve();
  function withMutationLock(fn) {
    const run = _mutationTail.then(fn, fn);
    _mutationTail = run.then(() => null, () => null);
    return run;
  }
  ['upsertKeyword', 'removeKeywords', 'patchKeywords', 'upsertGroup', 'removeGroup', 'importCSV', 'importJSON', 'importPicked', 'reset'].forEach((name) => {
    const raw = Store[name];
    if (typeof raw !== 'function') return;
    _rawMutation[name] = raw;
    Store[name] = function () {
      const self = this;
      const args = arguments;
      return withMutationLock(function () { return raw.apply(self, args); });
    };
  });

  KH.Store = Store;
})();
