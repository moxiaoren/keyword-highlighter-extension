'use strict';
/* src/ui/ocr-copy.js —— **OCR 用户可见文案的唯一真源**（票 #17 决议 D-17.1）
 * ----------------------------------------------------------------------------
 * 2.0.2.15 清场：面板的「🖼 图片命中」分区整个删掉之后，原来那套**条目状态词表**
 * （COPY / CLASS / ICON / tag() / why() / stateClass() / costLabel() …）**再没有任何读者**，
 * 一并删除 —— 留着就是第二份会过期的说法。现在这个模块只负责两件事：
 *
 *   ① `VIEW`：面板、灯箱、欢迎页共用的**界面文案**（谁都不许在自己文件里写死中文）；
 *   ② `render()` 占位符替换 + `sentenceOf()` 句子定位（灯箱词块"复制它所在那一整句"）。
 *
 * 载入方式：content_scripts 与 options/popup 两侧共用（照 `src/ui/fieldmap.js` 的形状），
 * 注册点见 `manifest.json` 的 content_scripts.js、`options/options.html`、`popup/popup.html`。
 */
(function () {
  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  /**
   * 界面文案表。面板 / 灯箱 / 欢迎页一律从这里取字，谁都不许在自己文件里写死中文
   * （`tests/specs/ocr-copy.test.js` 与 `tests/specs/note-img-fold.test.js` 的源码契约会红）。
   * 占位符由 `render()` 替换：`{n}` 条数 / `{host}` 域名。
   */
  const VIEW = {
    /* F3.4（2.0.1.16，用户 2026-10-13 拍板「展开笔记 ▾ / 展开图片 ▾」）：分区题头按分区各自命名，
     * 逐字相同的两个按钮读屏分不清展开的是哪一块。2.0.2.15 起「🖼 图片」分区已删 ⇒ 只剩笔记区这一对，
     * 措辞不变（arrow 字符与措辞一样是文案，真源只在这里；面板不许自己写）。 */
    noteExpand: '展开笔记 ▾',
    noteCollapse: '收起笔记 ▴',
    /* ---- 2026-10-09 简约展示：命中词块 / 光箱全文栏 ----
     * 面板不许自己写这些字（源码契约会红），一律从这张表取。
     * 2.0.1.15 需求 7：面板那条「📋 复制全文」按钮按用户裁决删除，只服务它的两个文案键
     * 一并删掉（全仓已无读者，留着就是没人读的死字符串）；复制全文改走大图里
     * 的选中复制（见 .kh-lb-side 的 user-select: text）。 */
    textPane: '识别出的文字',
    copySentence: '复制这句话',
    /* ---- 灯箱右栏可隐藏（2.0.1.15 需求 5）----
     * 右侧全文栏在窄视口下会挤占图片空间，用户要能临时收起；按钮的两个标签同样只认这张表
     * （灯箱/面板不许自己写这两句 —— 源码契约会红）。 */
    /* 2.0.16.8（用户 m21072）：大图容器去掉暗色遮罩后，必须有一个看得见的关闭出口。 */
  lbClose: '关闭（Esc）',
  /* 2.0.16.8（用户 m21072）：PDF 当页打开时没有可渲染的页面，舞台只放占位牌；正文栏空着要说清原因。 */
  lbPdfNoText: '这份 PDF 还没识别出文字；原件可以点「在新标签页打开」',
  lbPdfReading: '正在读取这份 PDF 的文字…',
    lbPdfTextFail: '这份 PDF 没读下来（文件过大或超时）；原件可以点「在新标签页打开」',
    lbPdfScan: '这份 PDF 整页都是图片（多为扫描件），抽不到文字；原件可以点「在新标签页打开」',
    lbPdfUnmapped: '这份 PDF 的字体没有字符映射，抽不出文字；原件可以点「在新标签页打开」',
    lbPdfEncrypted: '这份 PDF 加密了，读不出文字；原件可以点「在新标签页打开」',
    /* 【2.0.19.26 · 用户 m13012】失败后不再只能干等 10 分钟，侧栏给一次立刻重读的机会 */
    lbRetry: '重试',
    lbRetryTip: '立刻重新读取这份 PDF（会重新解析一次）',
  /* 2.0.16.8（用户 m22343）：PDF 本体进容器 —— 取字节期间与取不到时各一句，别只给个空牌子。 */
  lbPdfLoading: '正在打开原件…',
  lbPdfFail: '原件打不开（可能是需要登录或地址过期）；可以先看右侧识别出的文字，或点「在新标签页打开」',
  paneHide: '隐藏全文',
    paneShow: '显示全文',
    /* ---- 大图里一键 OCR（2.0.2.15 需求①）----
     * 用户口径：按钮就放在「隐藏/显示全文」那个位置；还没识别的图它是「OCR 识别」，
     * 认完（或本来就有文本）才变回「隐藏/显示全文」。所以这四个键是这个位置的另一半语义，
     * 灯箱不许自己写中文（源码契约会红）。
     *   paneOcr      —— 未识别的按钮面
     *   paneOcrBusy  —— 点下去到结果回来之间（此时按钮置灰）
     *   paneOcrTip   —— 未识别时的悬停说明（说清"点了会发生什么"）
     *   paneOcrFail / paneOcrDenied —— 失败原因（挂 title，按钮回到可再点的「OCR 识别」）；
     *     Denied 专指"这个地址不允许扩展去读"（私网/本机地址被入口闸门拦下）。 */
    paneOcr: 'OCR 识别',
    paneOcrBusy: '识别中…',
    paneOcrTip: '识别这张图里的文字（识别后在这里显示全文）',
    paneOcrFail: '识别失败，点这里重试',
    paneOcrDenied: '这个地址不允许识别（仅限公网图片）',
    /* ---- 全文栏可拖动（2.0.2.1 需求 4）----
     * 默认停靠在大图右侧，但用户能把它拖到顺手的位置；这句话是标题栏的 title，
     * 也是「怎么把它弄回去」的唯一提示（双击标题栏复位），所以必须写在真源里。 */
    paneDrag: '拖动这里移动全文栏（双击回到默认位置）',
    /* 【2.0.16.9 · 用户 m22479】全文栏右下角抓手：宽高由用户自己拖。 */
    paneResize: '拖动这里调整宽高',
    /* ---- 2026-10-12 重要笔记卡的「多命中」面 ----
     * 一张卡命中多个时默认只展最短一条，右侧计数小标 + 点开的下拉（2.0.1.15 需求 1）。
     * 悬停说明 / 下拉头行同样不许在面板里写死。 */
    moreHits: '点开看全部 {n} 个命中',
    hitsTotal: '共 {n} 条',
    /* ---- 面板四处标题文案的归真源（2.0.1.15 的 UI 修复批）----
     * 这四句原来写死在 important-note.js 里，改文案的人根本找不到它们；面板自订契约要求
     * 措辞一律来这张表。{n} 是「重要笔记」小按钮上的条目数。可见短标签（🖼 图片）本身
     * 是缩写，完整语义挂同一元素的 title。 */
    fabLabel: '重要笔记（{n} 条）',
    /* 面板标题也归这张表（P3 3.4）：面板里一个中文都不许自己写。 */
    panelTitle: '重要笔记',
    /* ---- 形态只剩悬窗一种（【台账 #2】删掉 2026-11-03 的贴边条/摘要列）----
     * 用户原话：「重要笔记悬浮窗优化（还是之前说的内容过多，主次不分明，遮挡页面等问题）」。
     * 面板里一个中文都不许自己写：条数、收起、定位、复制、空态全在这里。 */
    /* 【台账 #2】只剩一种形态：收起 = 换回那颗圆形小按钮。 */
    collapseBtn: '收起',
    collapseTip: '收起成小圆钮（在页面任意位置单独按一下 Shift 也能收起或展开）',
    shortcutShiftTip: '单独按 Shift 收起或展开',
    locate: '定位',
    locateTip: '在页面里定位第一个命中词',
    copyAll: '复制这几条',
    copied: '已复制',
    ctxSub: '右键识别的图',
    rowCount: '{n} 处',
    /* 【2.0.8.4 需求③】浮窗单卡收起/展开：逐卡折叠，只留标签行。
     * 箭头是装饰，真实语义挂在这两句悬停说明上（读屏靠 title / aria-expanded）。 */
    cardCollapse: '收起这张卡片',
    cardExpand: '展开这张卡片',
    /* 【2.0.8.6 需求①】图文合并里「默认不展示」的那几行：卡片底部一个开关，{n} = 几条。 */
    mergeMore: '显示 {n} 条合并行',
    mergeLess: '收起合并行',
    /* 【2.0.8.18 需求②·P1】合并行的两路值不一致时，表里只放一个值，另一路摊在悬停里。
     * 文案只在这里写一次：面板的 title、`both` 策略的分隔符都取这几句。 */
    conflictTipOcr: '图片上的值：',
    conflictTipFetch: '页面抓取值：',
    conflictTipBoth: '（两个值都显示：左＝页面抓取值，右＝图片上的值）',
    conflictTipWeak: '这个值太短，没参与一致性判定（可能只是日期/编号的一部分）',
    conflictTipOnlyA: '图片上没识别到这个值，用的是页面抓取值',
    conflictTipOnlyB: '页面没抓到这个字段，用的是图片上的值',
    conflictBothSep: ' ｜ ',
    /* ----【2.0.8.4 需求④】AI 对话助手（面板里的第二个页签，贴边与浮窗共用）----
     * 口径：纯自由对话 —— 不把页面标题 / URL / 笔记内容发出去（用户 2026-11-03 拍板），
     * 占位符里把这句话写清楚，免得用户以为助手"能看见页面"。 */
    tabNote: '笔记',
    tabAi: 'AI 助手',
    aiSend: '发送',
    aiSendTip: '发送（Enter 发送，Shift+Enter 换行）',
    aiPlaceholder: '问点什么…（纯自由对话，不会带上页面内容）',
    aiThinking: '正在回复…',
    /* 【2.0.16.4 · 用户 m19483】只剩太极AI：这里不再是「API 没配好」，而是助手被关掉了 / 通道没起来。 */
    aiNeedKey: 'AI 助手现在不可用：去设置页「AI 助手」里打开「在面板里显示 AI 助手」，并确认已经登录太极AI。',
    aiOpenOptions: '去设置',
    aiClear: '清空',
    aiClearTip: '清空对话并开一个新会话（太极AI 那边也换一个对话窗；关掉本标签页同样换新）',
    aiEmpty: '还没有对话',
    /* ----【2.0.16.4 · m19483】只剩太极AI 一条通路（网页对话 / API 两条已整条删除） ---- */
    aiModeTaiji: '太极AI 网页通路',
    aiModeTaijiTip: '走太极AI 站点，后台直接请求，不开标签页；在设置页登录一次、可选模型',
    /* 【2.0.16.7 · m20763】同法人校验的每条通道都可以单独关；结果要写清是哪条给的。 */
    entSrcSogou: '搜狗企业卡',
    entSrcAiqicha: '爱企查',
    entSrcSo360: '360 搜索',
    entSrcAi: '太极AI 推断',
    entSrcCache: '本机缓存',
    aiNotReady: '未配置',
    aiAvMe: '我',
    aiCopy: '复制',
    /* 【2.0.18 · m24086/m24077/m24105】面板内换模型 / 联网搜索 / 发图 */
    aiModelTip: '换个模型（不用去设置页）',
    aiModelLoading: '模型…',
    aiModelNone: '没有模型（到设置页刷新）',
    aiModelLabel: '模型',
    aiEmptyHead: '问一句，或者发张图',
    aiEmptyHint: '联网默认已开；图片可直接粘贴或拖进来（查图标是否蹭知名应用）',
    aiWebSearch: '联网',
    aiWebSearchTip: '让站点先联网搜索再回答（网页版同款）',
    aiWebOn: '已联网',
    aiAddImage: '+ 图片',
    aiAddImageTip: '选图片或直接粘贴（最多 3 张，单张 ≤5MB）',
    aiDropImage: '移除这张图',
    aiImageAsk: '请看我发的这张图片：先描述它是什么；如果这是应用图标或 App 界面，判断它在模仿哪个知名应用或品牌，并指出是否有赌博、色情低俗、资金盘、诈骗、违规贷款等风险迹象。',
    aiModelNoImg: '当前模型不支持看图：换带「可看图」标记的模型再发图',
    /* 【2.0.18 · m24795】主标题/图标风险初筛：徽标 + 卡内一行 + 按需 AI 深查 */
    riskOk: '✓ 未发现',
    riskWarn: '? 待核',
    riskBad: '⚠ 风险',
    riskTipPrefix: '主标题/图标风险初筛（本地词库）：',
    riskTipIcon: '图标也抓到了，可点卡内「AI 深查」看是否仿冒知名应用',
    riskLocal: '本地词库',
    riskSens: '{tag}：「{w}」',
    riskBrand: '名称含品牌「{w}」',
    riskSame: '与「{w}」同名',
    /* 【2.0.19 · 用户 m27658】风险主因是「像某款违规应用」，文案要讲相似对象。 */
    riskAppHit: '与违规应用「{w}」同名或高度相似',
    riskLike: '与「{ref}」高度相似',
  /* 【2.0.18.2 · 用户 m27947】内网 / 非 https 的图标不取也不外发，卡片要说明为什么没看图。 */
  riskIconSkip: '图标未外发（内网或非 https 地址），本轮只按名称核验',
  /* 【2.0.19.17 · 用户 m09873】取到图但没能送到平台，要明说，不能让用户以为模型看过图。 */
  riskIconLost: '图标没能送到九问（上传端点不通，且不是公网地址），本轮只按名称核验',
    riskAsk: '请核验「{t}」：是否蹭知名品牌，或涉及资金盘、色情低俗、诈骗、赌博等风险；若附图，也判断图标是否模仿知名应用。',
    riskBusy: '上一个问题还没答完，稍等再点。',
    riskNoPort: '面板连不上后台，重开面板再试。',
    riskWorking: '正在核验…',
  /* 【2.0.17.5 · 用户 m26340】深查结论块改成「徽标 + 结论短语 + 依据」，这些是结论短语。 */
  riskHdScan: '正在核验',
  riskHdBad: '发现风险',
  riskHdWarn: '存疑',
  riskHdOk: '未发现风险',
  riskHdUnknown: '未查明',
  riskHdLocalHit: '本地初筛命中',
  riskHdLocal: '本地初筛',
  /* 【2.0.17.6 · 用户 m26871】开发者/主体参与判定：正版走「官方主体」，同名但不是官方主体走「冒充」。 */
  riskHdOfficial: '官方主体',
  riskOfficial: '开发者/主体「{d}」是「{w}」的官方主体，按官方处理',
  riskFake: '与「{w}」同名，但开发者不是官方主体',
    /* 【2.0.17.3 · 用户 m25410】体检条三格 + 行内纯符号 + 自动深查块的文案 */
    vdTitle: '标题',
    vdDev: '法人',
    vdPolicy: '隐私',
    stOk: '通过',
    stBad: '有问题',
    stWarn: '待确认',
    stUnknown: '未查明',
    riskTipCount: '共 {n} 处待处理',
    riskTipClean: '本卡没发现要处理的问题',
    riskBrandShort: '蹭「{w}」',
    riskScanning: '名称与图标是否仿冒知名应用，并查资金盘 / 博彩 / 诈骗等',
    riskUnknownHead: 'AI 未查明',
    riskAiHead: 'AI 深查',
    riskAiBad: '发现风险',
    riskAiWarn: '存疑',
    riskAiOk: '未发现风险',
    riskQueued: '未发现命中词，AI 核验排队中',
    /* 【2.0.22.2 · 用户 m04212】重开面板/刷新后仍有一条在飞占位时显示这句，不再重发。 */
    riskWaitBack: '已发出核验，等结果回来（不会重复发）',
    riskQueuePos: '排队第 {n} 位',
    riskAutoOff: '未发现命中词（自动深查已关）',
    riskWhy: '依据',
    /* 【2.0.19.19 · 用户 m10521】依据面板分四行：依据 / 上架市场 / 开发者风险 / 信源。 */
    riskWhyMk: '上架市场',
    riskWhyDev: '开发者',
    riskWhySrc: '信源',
  riskWhyJudge: '判断',
  /* 【2.0.20.3 · 用户 m16794 ①】深查四件套缺项提示（副标题不需要）。 */
  riskNeedTitle: '主标题',
  riskNeedPkg: '包名',
  riskNeedIcon: '图标',
  riskNeedDev: '开发者',
  riskNeedMore: '深查还需补：{names}',
  /* 【2.0.20.3 · 用户 m16794 ④】图标二维码：徽标文字 / 悬停说明 / 浮层按钮。 */
  qrBadge: '二维码',
  qrTip: '识别这个图标里的二维码',
  qrCopy: '复制',
  qrCopied: '已复制',
  qrNone: '未扫到',
  qrReading: '读取图片…',
  qrNoAccess: '图片读不到（跨域）',
  valCopy: '复制',
  valCopied: '已复制',
  valCopyFail: '复制失败，请手动选中复制',
  valCopyTip: '复制完整内容（当前只展示一行）',
  /* 【2.0.22.7 · 用户 m06574】登记号核验：徽标文字 / 悬停说明。符号只用 ✓ ! ✗ ?，颜色只做冗余编码。 */
  regVerify: '核验',
  regVerifyTip: '拿这个编号去版权监测站点查公开登记信息（会消耗一次查询配额）',
  regVerifyWait: '核验中…',
  regVerifyOk: '✓ 一致',
  regVerifyDiff: '! 不一致',
  regVerifyMiss: '✗ 查不到',
  regVerifyUnknown: '? 未查明',
  regVerifyNoLogin: '请先在浏览器登录一次核验站点',
  regVerifyExpired: '登录已过期，请重新登录后再试',
  regVerifyDown: '核验服务暂时不可用',
  regVerifyQuota: '综合查询次数已用完',
  regVerifyNoOwner: '卡片里没有著作权人，只能确认编号存在',
  regVerifyOwnerHit: '著作权人一致',
  regVerifyOwnerDiff: '著作权人不一致',
  regVerifyOwnerDiffTip: '卡片里写的著作权人与官方登记的不一致',
  regVerifyOwners: '官方著作权人',
  regVerifyReplaced: '著作权人已按官方登记信息覆盖',
  regVerifyOff: '自动核验已关（点徽标可手动查）',
  regVerifyRecheck: '重查',
  /* 【2.0.22.9 · P1-3】图片识别进度（面板顶部一行）：{done}/{total} 是"已识别/本页共几张"。 */
  ocrProgBusy: '图片识别 {done}/{total}',
  ocrProgFail: '有 {failed} 张识别失败（共 {total} 张）',
  ocrProgTip: '本页图片识别进度；全部识别完这一行自动消失',
  ocrProgStop: '全部取消',
  ocrProgStopTip: '放弃还没识别完的图（已经识别出来的保留）',
  qrClose: '关闭',
  riskWhyTip: '展开判断细节与信源',
  riskWhyDetail: '细节',
  riskWhyPkg: '包名',
  riskPkgNone: '未关联违规网站',
  riskPkgSuspect: '包名可疑',
  riskPkgRisky: '包名指向违规网站',
    /* 【2.0.19.20 · 用户 m11366】缓存命中默认不重跑，卡片上给一个显式的重查入口。 */
    riskRecheck: '重查',
    riskRecheckTip: '重新核验这一张（会重新消耗额度）',
    riskDevNone: '未发现异常',
    riskDevWatch: '有可疑迹象',
    riskDevRisky: '有风险迹象',
    aiGoLogin: '去登录',
    aiSeed1: '用一句话解释什么是 CSS Highlight',
    aiSeed2: '帮我把这段话改得更简洁',
    aiSeed3: '给我三个起名思路',
    /* 【2.0.2.7 用户 m00292】卡片里那张图被 OCR 命中了（红框 + 悬停说出命中的是哪个词）。 */
    imgHitTip: '这张图里出现了「{matched}」',
    /* 【2.0.11 · 比对】把「要比什么」收进添加关键词（每个词后面勾「比对」）：
     * 同一张图上勾了的项都到齐 ⇒ 一致；缺哪个就点名。不再罗列「值 / 源 / 读取时间」。 */
    imgCmpSameTip: '比对一致：「{names}」都在图上',
    imgCmpDiffTip: '比对不一致：图上没有「{missing}」',
  /* 【2026-11-18 用户口径③】字段**没取到值**与「图上有值但文字不同」是两回事：
   * 前者怪页面取值（字段名没对上 / 该字段为空），说成「图上没有开发者」会把人引到图上去找。 */
  imgCmpEmptyTip: '没取到值：「{names}」在页面上没有内容，没法比',
    /* 【2.0.16.10 · 用户 m22896】基准还没到时不许说成「页面上没有内容」——
     * 现场大量是证书图后识别完，重算就自动好了。 */
    imgCmpNoValue: '还没读到「{names}」的值（证书图识别完会自动重算）',
    imgCmpPartTip: '部分一致：有「{names}」；缺「{missing}」',
    /* 【2026-11-18 用户 m05666】比对结论改成和隐私政策同一套：整行底色 + 徽标 + 悬停三句。
     * 最后这句是「口径」——把规则本身说清（同一张图上打个 #比 的项都要出现），
     * 省得用户以为「图上出现了但没标红」是漏判。 */
    imgCmpRuleTip: '口径：同一张图上，勾了比对的项都要出现',
    /* ---- 【2.0.6.1 需求⑧】图片 OCR 边框三态（蓝=识别中 / 红=命中 / 绿=无命中）----
     * 用户原话：「识别中给蓝色边框，命中给红色边框（保持），没命中给绿色边框」。三态之外还有
     * 「识别失败」——它不能挂蓝框（像还在跑），也不该挂红框，所以归到「无命中」的绿框，
     * 悬停里说实话（失败原因）。文案真源在这里，面板不许自己写。 */
    imgBusyTip: '正在识别这张图…',
    imgMissTip: '已识别，未命中',
    imgMissValue: '图上没找到要的值',
    /* 【2.0.16.10 · 用户 m22896】动态判据缺值只报**值本身**，不挂「（某字段抓到的内容）」。 */
    imgMissField: '字段没取到值',
    imgMissEmpty: '没识别出文字',
    /* 【2.0.16.1 · 用户 m18157】「OCR 明明有字、却显示未命中」最常见的真相只有一个：
     * 图上认出了字，但没有**这一条规则的命中词**。旧实现这时候悬停只有「未命中」四个字，
     * 用户只能猜。这里把「在找哪个词」和「识别到多少字」一起说出来，现场自己就能分辨是词不对还是文本不对。 */
    imgMissNoWord: '图上没找到命中词「{words}」，识别到 {n} 字',
    imgFailTip: '识别失败',
    /* 【2.0.16.6 · 用户 m19162 问题② / m19938】值本身看着像 OCR 噪声（中文里夹孤立字母）：
     * 不丢、不改、不改判定（m19385 选 A），只在值后面标一枚「⚠」并说明为什么要人工看一眼。 */
    imgSuspect: '识别可能有误',
    imgSuspectTip: '这段值像被 OCR 抄花了（中文里夹着孤立的字母或空格），建议对着图人工核对一眼。表格里仍按识别到的原文展示。',
    /* ---- 【2.0.6.5 需求②】PDF 占位（用户口径：不展示源文件，只要占位；蓝框识别中 /
     * 绿框无命中 / 命中加红框；点击后展示全文与命中内容）。话术与图片三态一一对应，
     * 只是把"这张图"换成"这份 PDF"。与图片一样：面板里不许自己写中文。 ---- */
    pdfBusyTip: '正在读这份 PDF…',
    pdfMissTip: '已读完，未命中',
    pdfEmptyTip: '没抽到文字，可能是扫描件',
    pdfEmptyScan: '整份都是图片，没抽到文字（多为扫描件）',
    pdfEmptyEncrypted: '文件加密了，读不出文字',
    pdfEmptyUnmapped: '字体没有字符映射，读不出文字',
    pdfHitTip: '这份 PDF 里出现了「{matched}」',
    pdfFailTip: '这份 PDF 读不出文字',
  /* 【2.0.19.26 · 用户 m13012】失败原因已经能说出来之后，再补一句「能怎么办」 */
  retryTip: '10 分钟内不会自动重试；点开 PDF 可以在侧栏点「重试」立刻再读一次',
    /* 【2.0.2.13 · 用户 m03971】右键识别的图折进「重要笔记」主模块，作为一张表格卡片：
     * 左格（表头）固定叫「截图」，所有右键识别的图都塞进它右边那一格。
     * 这句是**表头内容**，不是按钮文案 —— 面板不许自己写死（源码契约会红）。 */
    ctxShotLabel: '截图',
    /* 右键识别那张卡的两种瞬时状态（2.0.2.15 需求②：受理即展示，所以"识别中"必须说得出来） */
    ctxBusy: '识别中…',
    ctxFail: '识别失败',
    /* ---- 【2.0.11 · T1】右键卡里的候选行（贴图即出候选，不需要先配字段） ----
     * 候选行不进抓取表格、不写配置；「固定为字段」在右键路径上只把字段串复制给用户。 */
    ghostTag: '来自这张图 · 待确认',
    ghostNone: '这张图没认出是哪种证（支持：软著证书、APP 备案、授权书、承诺函）',
    ghostFix: '固定为字段：{name}',
    ghostCopied: '已复制「{spec}」，粘到「抓取字段」即可',
    ghostCopyFail: '复制失败，请手动记下「{spec}」',
    removeTip: '本次页面不再显示',
    /* ---- T41（用户 2026-10-12 拍板方案 2）：灯箱全文栏自带的操作入口 ----
     * 复制成功/失败要就地反馈（失败必须说出来，不许静默）；「共 N 行」是次要信息。
     * 失败文案不写"点图放大"——这按钮本来就在大图里，那样等于让用户绕圈。 */
    paneCopy: '复制',
    paneCopied: '已复制',
    paneCopyFail: '复制失败，请手动选中文字',
    paneLines: '共 {n} 行',
    /* 灯箱工具条（P3 3.4）：原本整条 bar 的中文都写死在 important-note.js 里。 */
    lbPrev: '上一张（←）',
    lbNext: '下一张（→）',
    lbOut: '缩小（-）',
    lbIn: '放大（+）',
    lbRot: '旋转 90°（R）',
    lbReset: '复位',
    lbResetTip: '复位（也可双击图片）',
    lbOpen: '在新标签页打开',
    /* 数据去向的唯一一句话（P3 3.4）：设置页 / 欢迎页所有「只存本地」都取这一条，
     * 不许各写一份措辞（原来有 5 种说法）。 */
    localData: '所有数据只保存在本机浏览器（chrome.storage.local），不上传、不联网同步'
  };

  /** 值替换：`{k}` → `vars[k]`（缺失就留原样，便于发现占位符写错） */
  function render(tpl, vars) {
    const v = vars || {};
    return String(tpl == null ? '' : tpl).replace(/\{(\w+)\}/g, (m, k) => (v[k] == null ? m : String(v[k])));
  }

  /**
   * 句末标点 —— 句子切分只用这些（中英句号/叹问号/分号/换行）。
   * 逗号、空格**不算**边界：原文用 `,` 断句时，"一句话"宁可切大一点，
   * 也不要因为一个逗号就只复制半句（用户要的是"它所在的那句"）。
   */
  const SENT_END = /[。！？!?;；\n\r]/;

  /**
   * 取 `text` 里**包含** `needle` 第一次出现位置的那一整句（2026-10-09 用户口径：
   * 命中「9月」，原文是「9月份的量，给你了」⇒ 复制这一整句，不是那两个字）。
   *
   * 找不到 `needle`、或原文没有任何边界可切时返回 `''` —— 调用方据此回退到命中词
   * 本身（**不猜、不截一段**）。`needle` 可能跨句末标点出现（识别文本里词被换行切开），
   * 这时以第一次出现处为准。
   *
   * @param {string} text 识别出的原文
   * @param {string} needle 命中的词
   * @returns {string} 含 `needle` 的那一句（带句末标点，已 trim）；定位不到则 `''`
   */
  function sentenceOf(text, needle) {
    const s = String(text == null ? '' : text);
    const n = String(needle == null ? '' : needle);
    if (!n) return '';
    const at = s.indexOf(n);
    if (at < 0) return '';
    let start = 0;
    for (let i = at - 1; i >= 0; i -= 1) {
      if (SENT_END.test(s.charAt(i))) { start = i + 1; break; }
    }
    let end = s.length;
    for (let i = at + n.length; i < s.length; i += 1) {
      if (SENT_END.test(s.charAt(i))) { end = i + 1; break; }
    }
    return s.slice(start, end).trim();
  }

  /** 取一条文案：键不存在返回空串（漏写时上屏成空白，比 undefined 更容易被门禁抓到）。 */
  function copyOf(key) {
    return VIEW[key] == null ? '' : String(VIEW[key]);
  }

  /** 把 [data-kh-copy="键"] 的元素文字换成 VIEW 里那一句（页面不许再各写一份措辞）。 */
  function hydrate(root) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    if (!doc || !doc.querySelectorAll) return 0;
    const list = doc.querySelectorAll('[data-kh-copy]');
    let n = 0;
    for (let i = 0; i < list.length; i += 1) {
      const el = list[i];
      const t = copyOf(el.getAttribute('data-kh-copy'));
      if (t) { el.textContent = t; n += 1; }
    }
    return n;
  }

  KH.OcrCopy = {
    VIEW: VIEW,
    hydrate: hydrate,
    render: render,
    sentenceOf: sentenceOf,
    copyOf: copyOf
  };
})();
