/* ============================================================================
 * src/core/protocol.js · 全工程唯一消息协议
 * ----------------------------------------------------------------------------
 * 为什么要有这个文件：旧版消息类型散落三套写法 ——
 *   background: { action: 'toggleGlobal' } / { action: 'refresh' }
 *   popup:      { action: 'checkUpdate' } / { action: 'updatePopup' }
 *   content:    无统一约定
 * 结果是"同一件事有多套名字、加了新消息不知道要不要兼容旧名"。v2 收敛为唯一协议：
 *
 *   { type: 'kh:<域>:<动作>', ...payload }
 *
 * 域固定几类：state（读状态）、global（全局开关）、site（站点开关）、
 * rebuild / debug / editor / ocr。
 * 【2026-10-05 变更】原先的 update 域（kh:update:check / kh:update:info）随"插件入口取消线上更新"
 * 一并删除 —— 插件不再检查更新、不再弹更新提示条；更新通道只是本机设置（src/core/channel.js）。
 * 新增消息 = 在 MSG 里登记一个常量，**禁止在业务代码里硬编码字符串**。
 * ========================================================================= */

(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  /** 消息类型唯一清单 */
  const MSG = {
    /* ---- state ---- */
    STATE_QUERY: 'kh:state:query',          // 查询当前标签页状态（站内是否高亮/命中数/规则数）

    /* ---- global ---- */
    GLOBAL_TOGGLE: 'kh:global:toggle',      // 切换全局开关；payload: { value?: boolean }
    GLOBAL_CHANGED: 'kh:global:changed',    // background 广播给所有标签页

    /* ---- site ----
     * 【2.0.22 收敛】站点门禁只有**一条写通道**：SITE_STATE_SET。
     *   payload: { scope: 'global' | 'site' | 'tab', value?: boolean, hostname?: string, tabId?: number }
     *   · global → globalEnabled（local）
     *   · site   → siteDisabledMap[hostname]（local，持久；scope 缺省时后台取 sender.tab.url 的域名）
     *   · tab    → 标签页级临时禁用（session；tabId 缺省取 sender.tab.id）
     * 三条都落同一个后台 handler，UI 三个入口（工具栏快捷键 / 弹窗 / 设置页）只发这一条消息。
     * 旧 SITE_TOGGLE 已删除：它一边用 session、一边用 local，写两个键，是"关了又自己打开"的根因。 */
    SITE_STATE_SET: 'kh:site:stateSet',
    SITE_CHANGED: 'kh:site:changed',        // 广播：该站点域内任一状态变化（scope:'site'|'tab'）

    /* ---- tab ---- */
    /* 【2.0.6.2 需求⑤】切页广播：background 在 `tabs.onActivated` 时把"新页是谁"发给所有标签页，
     * 由**内容脚本自己**用本地配置判定新页可不可高亮（判定只有一份实现：`SiteRules.shouldHighlight`）。
     * payload: { url, tabId } */
    TAB_SWITCH: 'kh:tab:switch',
    /* 【标签生命周期收紧】内容脚本在**真正启动高亮后**上报，后台核实它仍是
     * 最后聚焦窗口的活动页，再广播给其它标签页；只有收到这条真实激活信号的隐藏页才销毁。
     * 不再按「切走 / 新页 URL 是否可高亮」预测销毁。 */
    TAB_HIGHLIGHT_ACTIVE: 'kh:tab:highlightActive',
    TAB_OTHER_HIGHLIGHTED: 'kh:tab:otherHighlighted',

    /* 【2.0.7.2 需求⑤】标签页级临时禁用的三条（新增，不动上面的 site 域：SITE_TOGGLE 与
     * SITE_CHANGED 仍归"历史站点级禁用"（siteDisabledMap 存量）那条老路径）。
     * 为什么非得经 background 判：`chrome.storage.session` 只有扩展自己的页面/后台能读，内容脚本读不到；
     * 而 tabId 也只有 background 从 `sender.tab` 拿得到（内容脚本不知道自己属于哪个标签页）。
     * 于是：问 `TAB_DISABLED_QUERY`（payload { tabId? }）→ 回 { disabled }；
     *       设 `TAB_DISABLED_SET`（payload { tabId?, disabled? }，省略 disabled = 翻转）；
     *       改完 background 用 `TAB_DISABLED_CHANGED`（payload { disabled }）推给该标签页热生效。 */
    TAB_DISABLED_QUERY: 'kh:tab:disabledQuery',
    TAB_DISABLED_SET: 'kh:tab:disabledSet',
    TAB_DISABLED_CHANGED: 'kh:tab:disabledChanged',

    /* ---- 【2.0.23.32 需求⑦】专注模式 ----
     * 开启后默认只在「专注页」（当前标签页）执行高亮 / 重要笔记悬窗等功能，其他标签页不执行；
     * 专注外的标签页可在弹窗里手动临时启用自己（会话级，随标签页 / 模式关闭而失效）。
     *   FOCUS_QUERY    payload { tabId? } → { ok, focusMode, focusAllowed, focusRole: 'off'|'owner'|'temp'|'other', owner }
     *   FOCUS_TOGGLE   payload { value?: boolean, tabId? } → 写 focusMode（local）并重置会话状态
     *   FOCUS_TEMP_SET payload { tabId?, on?: boolean } → 临时启用 / 取消本标签页
     *   FOCUS_CHANGED  background 广播：payload { focusMode, owner }（内容脚本据此重查门禁） */
    FOCUS_QUERY: 'kh:focus:query',
    FOCUS_TOGGLE: 'kh:focus:toggle',
    FOCUS_TEMP_SET: 'kh:focus:tempSet',
    FOCUS_CHANGED: 'kh:focus:changed',

    /* ---- debug（只读诊断；联调 / 真浏览器回归用） ---- */
    DEBUG_DIAG: 'kh:debug:diag',            // 只读诊断：重建计数 / 最近触发来源 / 仅消费次数 / 相关性判定

    /* ---- ai（【2.0.8.4 需求④】重要笔记面板的 AI 对话助手）----
     * 为什么必须经 background 转发：内容脚本里的 fetch 按**页面来源**走 CORS，
     * 各家 API 不会给任意网站放行；service worker 是扩展来源 + `host_permissions: <all_urls>`，
     * 才发得出去。设置页的「测试连接」也走这一条（只有一份实现，测的就是真正跑的那条路）。
     * payload: { messages:[{role,content}], override?:{baseUrl,apiKey,model,maxTokens,system,provider} }
     * 回执:   { ok:true, text } | { ok:false, error }
     * AI_OPEN_OPTIONS：面板没配置时的一键入口（内容脚本自己不能稳定地开设置页）。 */
    AI_CHAT: 'kh:ai:chat',
    AI_OPEN_OPTIONS: 'kh:ai:openOptions',
    /* ---- entity（【2.0.8.8 需求③】查「开发者 / 核准主体」的法定代表人）----
     * payload: { name } → { ok:true, rep, source } | { ok:false, error }
     * 为什么必须经 background：内容脚本里的 fetch 按页面来源走 CORS，企业信息站不会给任意
     * 商店页放行；service worker 有 `host_permissions:<all_urls>`，且查询结果能落
     * `chrome.storage.local` 缓存（同一家公司在很多卡片里重复出现）。
     * 通道（2026-12-28 起）：搜狗移动版企业卡 + 水滴信用公开企业信息（仅两条本地公开信息）；
     * 都失败就标「未查明」（面板不改底色），绝不猜一个法人。
     * 股权关联的 AI 推断已整体下线：不保留查询消息、配置开关、结果缓存或界面入口。 */
    ENTITY_LOOKUP: 'kh:entity:lookup',
  /* 【用户 m07376 问题二】法人查询**晚到**的结果：面板 20 秒等不到就先按「超时」收口，
   * 但后台那条查询还在跑（联网通道可能要十几秒）。查到了不能只落缓存 ——
   * 得回推给发起查询的那个标签页，让面板就地补上结论，用户不必重新打开卡片。 */
  ENTITY_READY: 'kh:entity:ready',
    /* 【2.0.8.15 需求①】把「隐私政策链接」的正文抓回来（内容脚本 CORS 发不出去，只能走后台）。
     * payload: { url } → { ok:true, text, len, cached?, url } | { ok:false, reason, url }
     * 只读：抓不到就如实失败，面板退回卡片抓取值并在悬停里写明原因。 */
    POLICY_TEXT: 'kh:policy:text',
    /* 【2.0.14.6 · A 档】机会式缓存：用户自己打开过的政策/协议页，内容脚本把正文抄一份送回后台
     * （payload {url, text}）存进读正文用的同一份缓存。下次面板判定这条链接直接命中缓存 ——
     * 既不开新标签页，也不必再发网络请求，读到的就是用户刚才看到的那份正文。只读、只写缓存。 */
    POLICY_CACHE: 'kh:policy:cache',
  /* 【2.0.15】设置页「重置数据 → 读正文缓存」：清空本机的政策正文缓存 */
  POLICY_CACHE_CLEAR: 'kh:policy:cacheClear',
    /* 【2026-11-18 用户口径】没有地址的 PDF 控件（`<span class="content-pdf">PDF</span>` 这类）：
     * 内容脚本先开一个 9 秒窗口 → 点一下页面控件 → 后台盯住新标签把 `.pdf` 地址抓回来 →
     * 用 PDF_GRAB_RESULT 把地址回推给原标签页。只认 .pdf，抓到即关掉新标签。 */
    PDF_GRAB: 'kh:pdf:grab',
    PDF_GRAB_RESULT: 'kh:pdf:grabResult',
    /* 【2026-11-18 用户口径②】主世界钩子抓到地址后，内容脚本用它回一句「收工」：
     * payload { requestId, url } —— 后台据此撤钩子、清定时器，不再盯新标签。 */
    PDF_GRAB_DONE: 'kh:pdf:grabDone',
    /* 【2.0.22.6 · 用户 m05859】主世界钩子在自己**合成的**点击落到 PDF 控件上时先回这一句：
     * payload { requestId } —— 后台只把「这次点击之后 1.2 秒内出现的标签」当自己的产物。
     * 用户真点的（isTrusted）钩子一律不上报，于是他那一下开出来的标签永远不会被关、被切。 */
    PDF_GRAB_SYNTH: 'kh:pdf:synth',
    PDF_GRAB_USER: 'kh:pdf:user',
    PDF_GRAB_USEROPEN: 'kh:pdf:useropen',
    /* 【2.0.23.38 · 同页查看器】点击后页面没有新标签，而是在当前页插入 / 显示
     * iframe/embed/object/frame。内容脚本把查看器里的地址报给后台验证：
     * payload { requestId, url }；只认发起抓取的那个标签页、且只活在抓取窗口里。 */
    PDF_GRAB_CANDIDATE: 'kh:pdf:candidate',
    /* 【2026-12-29】抓取会话中止：用户自己动手 / 页面切走 / 内容脚本放弃这次自动点击。
     * payload { requestId }；后台立刻撤掉主世界钩子并结束会话，不再认领任何新标签或候选地址。 */
    PDF_GRAB_ABORT: 'kh:pdf:abort',
    /* 【2.0.23.39 · 方案一】不点击、不弹查看器：内容脚本从控件属性直接读到的候选地址，
     * 交给后台用 headIsPdf（HEAD / 同源 Range GET 看 %PDF-）只读核验；payload { urls } → { url }。 */
    PDF_DIRECT_PROBE: 'kh:pdf:directProbe',
    /** 【2.0.14.7 · B 档】同标签页跳转拿到的地址要跨过一次页面重载：内容脚本重新注入后按控件令牌认领。 */
    PDF_STASH_QUERY: 'kh:pdf:stashQuery',
    /* 【2026-11-18 用户口径①】点 PDF 小标要打开**正文**：内容脚本开新标签不稳（站点可能拦），
     * 统一走后台 chrome.tabs.create（payload { url }）。 */
    PDF_OPEN: 'kh:pdf:open',
    /* 【2.0.16.8 · 用户 m22343】PDF 本体也在当页容器里看：内容脚本要不到跨域字节（页面 CORS），
     * 由后台带 cookie 取回后以 base64 回传（payload { url } → { ok, b64, bytes }）。
     * 只读、不落盘；调用方用它建 blob: 交给浏览器内建 PDF 阅读器。 */
    PDF_BYTES: 'kh:pdf:bytes',
    /* 【2.0.21.6 · 用户 m03376】图标二维码跨域读不到像素时，让后台按 host_permissions 取回字节：
     * 内容脚本 canvas 被污染 → 后台 fetch（同源带凭据、跨源 omit）→ base64 回传。 */
    QR_BYTES: 'kh:qr:bytes',
    /* 【第四轮 · 图片内存】笔记悬窗里的小图不常驻原图：内容脚本只把原图地址交给后台，
     * 后台按需取一次、缩成小尺寸 webp data URL 回传；原图解码用的位图与画布在 finally 里释放。 */
    IMG_THUMB: 'kh:img:thumb',
    /* 【P1 · 多标签回收】面板销毁/标签页隐藏休眠时，通知后台取消该标签页还没开始的缩略图，
     * 并中止正在 fetch 的缩略图；名额立即让给前台标签页。 */
    IMG_THUMB_CANCEL: 'kh:img:thumbCancel',
    /* 【P1 · 多标签回收】标签页进入后台休眠：释放该标签页在后台占用的 PDF 字节/OCR 队列。 */
    TAB_SUSPEND: 'kh:tab:suspend',
    /* 【2.0.16.4 · 用户 m19483】只留太极AI：网页对话那三条（AI_WEB_OPEN/PROBE/NEW）已删除。
     * 这三条只服务设置页（登录 / 模型清单 / 退出），对话本身走 AI_CHAT，一律不开标签页。 */
    AI_TAIJI_LOGIN: 'kh:ai:taijiLogin',
    AI_TAIJI_MODELS: 'kh:ai:taijiModels',
    AI_TAIJI_LOGOUT: 'kh:ai:taijiLogout',
    /* 流式回包走长连接：面板 `chrome.runtime.connect({name:'kh:ai'})`，后台按 requestId 推 chunk/done。 */
    AI_PORT: 'kh:ai',
    /* 【2.0.17.3 · 用户 m25410】自动深查：面板一次问一张卡（{title, icon} → {ok, data}），
     * 由后台带 cookie 取图标字节、走太极AI 联网核验并回结构化结论；不用长连接，面板可随时关。 */
    RISK_SCAN: 'kh:ai:riskScan',
    /* 【2.0.24.9 · AI深查】页面把深查缓存的增量按 key 交给后台串行合并落盘：
     * 多个帧 + 后台回写共用同一条写队列，避免各自 get→set 时互相覆盖。 */
    RISK_CACHE_PUT: 'kh:ai:riskCachePut',
    /* 【2.0.22.7 · 用户 m06574/m06795】登记号核验：卡片里的「登记号 / 认证号」去版权监测站点查公开登记信息。
     * 复用站点登录态（token 只在后台那一次调用里活着，不落插件存储）。一次一问：{num, base} → {ok, state, ...}。 */
    REG_VERIFY: 'kh:reg:verify',
    /* 登记核验结果由后台在返回前持久化；页面提交本地缓存条目，由后台按键与时间合并、裁剪后落盘。 */
    REG_CACHE_PUT: 'kh:reg:cachePut',
  /* 【2.0.20】九问（内网 Dify 兼容 API）通道：设置页测试连接 / 端点探测 / 导出诊断。
   * 【2.0.20.1 · 用户 m09112】自定义网页 AI 已下架，WEB_AI_* 三个常量随之删除。 */
  JIUWEN_PROBE: 'kh:ai:jiuwenProbe',
  JIUWEN_DIAG: 'kh:ai:jiuwenDiag',
    /* 【2.0.16.4】网页对话内容脚本（content/web-chat.js）已随通路一起删除，WEB_* 常量不再存在。 */

    /* ---- ocr（图片文字识别；内容脚本 ↔ background ↔ offscreen 文档三段中转） ----
     * 【为什么必须有 offscreen 这一层】MV3 的内容脚本不能建扩展本地 worker（要跨源 + 页面 CSP
     * 会拦 wasm），后台 service worker 又不能建 worker（且 30s 空闲即被杀）——
     * 真浏览器实测（`_e2e/probe-ocr*.js`）：只有在**扩展自己的页面**（offscreen 文档）里
     * `new Worker(chrome.runtime.getURL(...))` + 本地 wasm 才稳。
     * 消息一律经 background 中转（内容脚本不直接与 offscreen 通信），并带 `to` 标记防回环。 */
    OCR_IMAGE: 'kh:ocr:image',              // 识别一张图：{src|dataUrl, keyword, via?} → {requestId}
    OCR_QUEUED: 'kh:ocr:queued',            // background **受理即回执**（只发给发起的那一帧）：{requestId, src, via}
    OCR_CANCEL: 'kh:ocr:cancel',            // 丢弃某标签页待处理的识别任务（重建/离页时）
    OCR_RESULT: 'kh:ocr:result',            // offscreen → background（再按 requestId 送回发起方）
    OCR_LANG_STATE: 'kh:ocr:langState',     // 语言包状态：每个语言是否已就绪 + 占用字节
    OCR_LANG_DOWNLOAD: 'kh:ocr:langDownload', // 运行时下载（sha256 校验后落本地缓存）
    OCR_LANG_IMPORT: 'kh:ocr:langImport',   // 手动导入（离线；base64 传字节）
    OCR_LANG_CLEAR: 'kh:ocr:langClear',     // 清除本地语言包缓存
    /* ---- 主引擎（PP-OCR）的模型资产（S2-c）----
     * 与语言包那四条一一对应，但**语义是"三件成套"**：det（找框）/ rec（认字）/ dict（字符集），
     * 少一件都识别不出东西 ⇒ state/download/clear 都以整组为单位（只有导入按件，便于断点续传）。 */
    OCR_MODEL_STATE: 'kh:ocr:modelState',       // 模型状态：三件各自是否已就绪 + 占用字节
    OCR_MODEL_DOWNLOAD: 'kh:ocr:modelDownload', // 运行时下载（逐件卡 sha256 + 字节数后落缓存）
    OCR_MODEL_IMPORT: 'kh:ocr:modelImport',     // 手动导入单件（离线；base64 传字节）
    OCR_MODEL_CLEAR: 'kh:ocr:modelClear',       // 清除模型缓存（清掉后主引擎需重新下载/导入）
    OCR_PROGRESS: 'kh:ocr:progress',        // 进度（语言包/模型下载各阶段 / 排队情况）
    /* 【2.0.22.9 · 可观测】只读诊断：引擎在不在 / 队列长度 / 累计用量（warm）。
     * 真机核对"第 N 次解码之后是否真的重建引擎"用；不碰引擎、不产生副作用。 */
    OCR_DEBUG: 'kh:ocr:debug',
  /* 【2.0.22.9 · P1-2】面板预热：只把引擎建起来，不识别任何图（省掉首张图 6–10 秒的建引擎等待）。
   * offscreen 收到先查模型缓存，三件没齐就跳过 —— 预热绝不顺手下载 6.27MB。 */
  OCR_WARM: 'kh:ocr:warm',
    /* ---- pdf（PDF 文本抽取）----
     * 为什么复用 OCR 这条三段中转：`fetch` + 解压 + 解析都要在**扩展自己的页面**里跑
     * （内容脚本受页面 CSP 约束，service worker 30s 会被杀），offscreen 文档已经是那个地方。
     * 但它**不进 OCR 队列**（不需要引擎、不占额度），回执仍走 `OCR_RESULT`（background 按
     * requestId 认领，天然复用）。用户口径（2.0.6.5 需求②）：不需要展示 PDF 源文件，只要占位。 */
    OCR_PDF: 'kh:ocr:pdf'                   // 抽一份 PDF 的文字：{src, keyword} → 结果仍是 OCR_RESULT
  };

  KH.MSG = MSG;

  /**
   * 取一条协议常量；缺键直接 throw。
   * 为什么要有它：业务代码写成 `(KH.MSG && KH.MSG.X) || 'kh:...'` 时，协议里删了/改了名也不会报错，
   * 只会静默用一个和协议不同步的硬编码字符串继续跑 —— 这正是 2.0.23 体检里 DUP-03 的根因。
   * 约定：**业务代码只许 `KH.needMsg('X')` 或直接 `MSG.X`，不许再写 `|| 'kh:...'` 兜底**（meta-check 有门禁）。
   */
  function needMsg(name) {
    const v = MSG[name];
    if (!v) throw new Error('协议缺键：MSG.' + String(name) + ' 未在 src/core/protocol.js 登记');
    return v;
  }
  KH.needMsg = needMsg;

  if (typeof module !== 'undefined' && module.exports) module.exports = { MSG, needMsg };
})();
