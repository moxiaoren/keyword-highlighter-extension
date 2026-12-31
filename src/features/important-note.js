/* ============================================================================
 * src/features/important-note.js · 重要笔记面板（⑦Consume 消费者）
 * ----------------------------------------------------------------------------
 * 数据来源（只读注册表，不监听 DOM —— 功能一律通过 ⑦Consume 取数）：
 *   `registry.all()` 里 `meta.important === true` 的命中。
 *
 * 本文件承载四条**用户打磨过很久**的既有语义，重构时必须逐条复现：
 *
 * ① 聚合分卡铁律（附录A §5.7 / 策划案 §3.4）：
 *      先按**内容(note)一致**分卡 —— 内容不一致**绝不**进同一卡；
 *      卡内标签再按「标题 / 关键词」形态聚合：
 *        同标题多值   → `🔖 标题 → a|b`
 *        多标题同值   → `🔖 标题1|标题2 → a`
 *        无标题多词   → `🔖 a|b`
 *        值、标题都不同 → **平铺不交叉**
 *    （旧版 content/important-note.js 收集 + `buildTagHtml` 的分支。
 *      v2 重构时丢掉了这套语义，退化成"一条命中一张卡 + 标签写死 `标题：x`"。）
 *
 * ② 抓取内容的多行格式（附录A §8）：
 *      · 提取层用**视觉行**（flex 同行合并、真实换行保留、控件剔除）
 *      · 渲染层用**多行表格**（保留 rowspan/colspan、两级分组标题）
 *      · 展示容器一律 `white-space: pre-line`（**不得**用 normal，否则 `\n` 折叠成空格）
 *      算法单源在 `src/features/fetch.js`，本文件只负责插进 DOM。
 *
 * ③ 面板形态（策划案 §5.2.3 / §3.4）：
 *      **左上角**置顶（v1.52.0 口径，K26 用户确认；策划案那三处"右上角"已作废，meta-check 有红线钉住）、
 *      可拖动（按头部/FAB）、标题栏 **双击收起为圆形 FAB、再双击展开**、
 *      Shadow DOM 隔离、聚合多条命中、**单条可关闭（本次页面会话）**。
 *
 * ④ 图片：抓取字段里的 `<img>` 以缩略图展示（点击看原图），
 *      尺寸由每词 `imgSize`（分组可统一）覆盖，宽高统一**等比**（不裁剪）。
 *
 * 与旧版的差：旧版靠给命中处**插 span + `data-kh-important*` 属性**把数据带出来
 * （keyword-engine.js），既是数据载体又是 DOM 改造，双违规。
 * v2 数据全在注册表里 —— 页面 DOM 里**零插件节点**（UN-01/02）。
 * ========================================================================= */

(function () {
  'use strict';
  /* 扩展内所有缓存统一：每类缓存独立 14 天 / 200 条，任何一条越线即裁剪。
   * 页面内存缓存与后台持久缓存同口径；用户配置、关键词、笔记正文不属于缓存，永不在这里清理。 */
  const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
  const CACHE_MAX_ENTRIES = 200;

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));
  /** 面板里的图标一律走统一 SVG 层（2.0.21.3）；Shadow DOM 不继承页面样式，尺寸内联。 */
  const ico = (name, size) => (KH.Icons ? KH.Icons.svg(name, { size: size || 14 }) : '');

  const HOST_ID = 'kh-important-note-host';

  /* 后台可能先走直连再渲染慢站，隐私正文不能跟后台的渲染上限共用 20 秒。 */
  const POLICY_TEXT_WAIT_MS = 120000;

  /** 摘要列那一行里的正文预览：去掉 Markdown/HTML 记号，压成一行，超长截断。 */

  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    /* 键盘焦点环自己给（F4.7，用户 2026-10-13 拍板「做吧」）。原来全靠 Chromium 默认环：
     * 默认环的配色由浏览器定、与面板的蓝紫主题无关，深色主题下不够显眼。只认 :focus-visible
     * —— 鼠标点击不留环；色走 tokens 的 --brand-deep（本项目面板模板是门禁的扫描盲区，
     * 这里按同文件既有写法给字面兜底）。 */
    :focus-visible { outline: 2px solid var(--brand-deep, #2f6fb5); outline-offset: 1px; }
    .khin-wrap {
      /* 面板默认宽度的**唯一真源**（T26 / 用户 2026-10-12：200 → 250）。
       * 设置页选了别的值 ⇒ panel.render() 把同一个变量写成这一元素上的**内联**样式（内联压过本行）
       * ⇒ 面板宽度与命中词块的上限一起跟着走；没设过（或 JS 还没跑到）就走这个默认。
       * 变量定义处全文件只有这一处：测试会拿它跟 config 的默认值对表，防两处漂移。 */
      --khin-panel-w: 320px;
      position: fixed; z-index: 2147483646;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif;
      user-select: none;
    }
    /* ---------- 收起态：圆形 FAB ---------- */
    /* 收起态 FAB 现在是真按钮（T29 / F4.1：原来是个 div，只绑了 dblclick ⇒ 键鼠都只有
     * 「双击」这一条隐性通路，能收不能开）。做成 <button> 后要自己清掉 UA 的按钮皮：
     * 边框，以及表单控件不继承字体 —— 二者都得显式盖掉，否则圆里多一圈框、字号变默认。 */
    .khin-fab {
      width: 48px; height: 48px; border-radius: 50%;
      background: linear-gradient(135deg, #2f6fb5, #5fb0ee); color: #fff;
      display: flex; align-items: center; justify-content: center;
      font-size: 22px; cursor: move; position: relative;
      border: 0; font-family: inherit;
      box-shadow: 0 4px 14px rgba(74, 144, 217, .4);
      transition: transform .15s ease, box-shadow .15s ease;
    }
    .khin-fab:hover { transform: scale(1.06); }
    .khin-fab-badge {
      position: absolute; top: -4px; right: -4px; min-width: 18px; height: 18px;
      padding: 0 4px; border-radius: 9px; background: #e53935; color: #fff;
      font-size: 12px; font-weight: 600; line-height: 18px; text-align: center;
      border: 2px solid #fff;
    }
    /* ---------- 展开态：面板 ----------
     * 默认宽 320px（2026-11-29：250 → 320，值列截断；用户 2026-10-12 曾定 250；
     * 2026-10-11 那轮的 360 → 300 → 200 已是更早口径），
     * **可经设置页调整**（变量 --khin-panel-w，定义处在 .khin-wrap）。
     * min-width 必须跟着抬到 200px（用户 2026-10-13 拍板：160 → 200）—— CSS 里 min-width 压过 width，只改 width 等于白改。
     * 宽度不再写死在这里：唯一真源是 .khin-wrap 上的 --khin-panel-w；applyPosition() 的水平钳位
     * 读面板**实测**宽度，也不再抄一个字面量。 */
    /* =====================【2.0.8.4 需求④ / 2.0.8.5 重做】页签 + AI 对话面 =====================
     * 两种形态共用：khin-tabs（笔记 / AI 助手）+ khin-pane-note（原先的笔记区）+
     * khin-ai（对话面），三者由 syncTab() 切显隐。尺寸按面板现有的紧凑档走
     * （11px 正文、24px 级按钮），不新开一套尺码。
     *
     * 2.0.8.5 重做要点（用户：「ai助手分页设计的好看一点」）：
     *   · 顶部一条状态带：模式（网页对话 / API）+ 清空；不再是两个灰按钮平铺
     *   · 气泡分左右、带小圆头像，助手侧可流式出字（光标闪动），出错用琥珀色而不是刺眼的红
     *   · 输入区贴底、自动长高（最多 5 行）、发送键带图标，空态给三条常用开场
     *   · 全部沿用面板的浅色 token，不引入新字体/新色系 */
    .khin-tabs { display: flex; gap: 4px; padding: 0 8px 6px; flex: 0 0 auto; }
    .khin-tab {
      flex: 1 1 0; min-width: 0; padding: 3px 6px; border: 1px solid #e3e8f0; background: #fff;
      color: #64748b; font: inherit; font-size: 12px; line-height: 16px; border-radius: 7px;
      cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .khin-tab.is-on { background: #eef4ff; border-color: #b9cff0; color: #1d4ed8; font-weight: 600; }
    .khin-pane { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
    .khin-pane[hidden], .khin-ai[hidden] { display: none !important; }
    .khin-ai { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; background: #fcfdff; }

    .khin-chat { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; padding: 8px 10px 10px; gap: 8px; }
    .khin-chat-head {
      display: flex; align-items: center; gap: 6px; flex: 0 0 auto;
      padding: 0 0 5px; border-bottom: 1px solid #eef1f6;
    }
    .khin-chat-dot { width: 6px; height: 6px; border-radius: 50%; background: #22c55e; flex: 0 0 auto; }
    .khin-chat-dot.is-busy { background: #f59e0b; animation: khin-pulse 1s ease-in-out infinite; }
    .khin-chat-dot.is-off { background: #cbd5e1; }
    .khin-chat-mode {
      flex: 1 1 auto; min-width: 0; font-size: 10px; color: #64748b;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .khin-chat-list {
      flex: 1 1 auto; min-height: 90px; overflow-y: auto;
      display: flex; flex-direction: column; gap: 8px; padding: 2px 0;
    }
    .khin-chat-empty {
      display: flex; flex-direction: column; gap: 6px; padding: 10px 2px;
      color: #94a3b8; font-size: 12px; line-height: 1.5;
    }
    .khin-chat-empty b { color: #64748b; font-weight: 600; }
    .khin-chat-empty-h { color: #475569; font-size: 12px; font-weight: 600; }
    .khin-chat-quick { display: flex; flex-wrap: wrap; gap: 4px; }
    .khin-chat-quick button {
      border: 1px dashed #dbe2ec; background: #fbfcfe; color: #64748b; font: inherit; font-size: 10px;
      line-height: 15px; padding: 2px 7px; border-radius: 999px; cursor: pointer;
    }
    .khin-chat-quick button:hover { border-color: #b9cff0; color: #1d4ed8; background: #f5f9ff; }
    .khin-chat-row { display: flex; align-items: flex-start; gap: 5px; max-width: 100%; }
    .khin-chat-row.is-me { flex-direction: row-reverse; }
    .khin-chat-av {
      width: 16px; height: 16px; border-radius: 50%; flex: 0 0 auto; margin-top: 1px;
      display: flex; align-items: center; justify-content: center;
      font-size: 9px; line-height: 1; color: #fff; background: #94a3b8; user-select: none;
    }
    .khin-chat-row.is-me .khin-chat-av { background: #2f6fb5; }
    .khin-chat-bubble {
      font-size: 12px; line-height: 1.55; padding: 6px 9px; border-radius: 10px;
      white-space: pre-wrap; word-break: break-word; max-width: calc(100% - 26px);
      background: #f6f7f9; color: #1f2937; border: 1px solid #eef1f6;
    }
    .khin-chat-row.is-me .khin-chat-bubble {
      background: #eef4ff; border-color: #dbe7fb; border-bottom-right-radius: 3px;
    }
    .khin-chat-row.is-bot .khin-chat-bubble { border-bottom-left-radius: 3px; }
    .khin-chat-row.is-err .khin-chat-bubble { background: #fffbeb; border-color: #fde68a; color: #92400e; }
    .khin-chat-row.is-err .khin-chat-av { background: #f59e0b; }
    /* 【2.0.20.2 · 用户 m16306】对话窗内联图片：用户发的图与回包里的图片地址都直接显示出来 */
    .khin-chat-imgs { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 5px; }
    .khin-chat-img {
      width: 92px; height: 92px; object-fit: cover; border-radius: 6px;
      border: 1px solid #e2e8f2; background: #fff; display: block;
    }
    .khin-chat-row.is-me .khin-chat-img { border-color: #cddff8; }
    .khin-chat-caret {
      display: inline-block; width: 2px; height: 11px; margin-left: 1px; vertical-align: -1px;
      background: #2f6fb5; animation: khin-caret 1s steps(1) infinite;
    }
    .khin-chat-tools { display: flex; gap: 4px; margin-top: 3px; }
    .khin-chat-link {
      border: 0; background: transparent; color: #1d4ed8; font: inherit; font-size: 10px;
      padding: 0; cursor: pointer; text-decoration: underline;
    }
    /* 【2.0.18】输入区改成上下两段：上面附件/联网条，下面输入框 + 发送 */
    .khin-chat-form {
      display: flex; flex-direction: column; align-items: stretch; gap: 4px; flex: 0 0 auto;
      padding-top: 6px; border-top: 1px solid #eef1f6;
    }
    .khin-chat-line { display: flex; align-items: flex-end; gap: 5px; }
    .khin-chat-att { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; min-height: 18px; }
    .khin-chat-file { display: none; }
    .khin-chat-web.is-on {
      background: #1d4ed8; border-color: #1d4ed8; color: #fff;
    }
    .khin-chat-chips { display: flex; flex-wrap: wrap; gap: 4px; }
    .khin-chat-chip {
      display: inline-flex; align-items: center; gap: 3px; max-width: 42%;
      padding: 0 2px 0 6px; border-radius: 999px;
      background: #eef4ff; border: 1px solid #dbe7fb; color: #1d4ed8; font-size: 10px; line-height: 16px;
    }
    .khin-chat-chip-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .khin-chat-chip-x {
      border: 0; background: transparent; color: #1d4ed8; font: inherit; font-size: 12px;
      line-height: 1; padding: 0 3px; cursor: pointer; border-radius: 50%;
    }
    .khin-chat-chip-x:hover { background: #dbe7fb; }
    /* 【2.0.18 · m24795】模型下拉独占一行：名字常带「· 可看图」，挤在 head 里只剩省略号；
     * head 只留状态灯 + 状态 + 清空，层级更清楚。 */
    .khin-chat-bar { display: flex; align-items: center; gap: 5px; flex: 0 0 auto; }
    .khin-chat-barlbl { flex: 0 0 auto; font-size: 10px; color: #94a3b8; }
    .khin-chat-model {
      flex: 1 1 auto; min-width: 0;
      height: 22px; padding: 0 3px; border: 1px solid #dbe2ec; border-radius: 5px;
      background: #fff; color: #475569; font: inherit; font-size: 10px; line-height: 1;
    }
    .khin-chat-model:focus-visible { outline: none; border-color: #9dbcf0; }
    .khin-chat-in {
      flex: 1 1 auto; min-width: 0; box-sizing: border-box; resize: none;
      min-height: 34px; max-height: 96px; padding: 6px 8px;
      border: 1px solid #dbe2ec; border-radius: 9px; font: inherit;
      font-size: 12px; line-height: 1.5; color: #1f2937; background: #fff;
      overflow-y: auto;
    }
    .khin-chat-in:focus-visible { outline: none; border-color: #9dbcf0; box-shadow: 0 0 0 2px rgba(99,140,220,.18); }
    .khin-chat-send {
      flex: 0 0 auto; width: 30px; height: 30px; border-radius: 9px; border: 1px solid #2f6fb5;
      background: #2f6fb5; color: #fff; font: inherit; font-size: 13px; line-height: 1;
      cursor: pointer; display: flex; align-items: center; justify-content: center;
    }
    .khin-chat-send[disabled] { background: #e2e8f0; border-color: #e2e8f0; color: #94a3b8; cursor: default; }
    /* 【2.0.21.1】生成中同一颗按钮变「停止」：用琥珀色把它和「发送」区分开，不新增控件。 */
    .khin-chat-send.is-stop { background: #b45309; border-color: #b45309; }
    .khin-chat-btn.is-armed { color: #b91c1c; border-color: #fca5a5; background: #fef2f2; }
    .khin-chat-btn {
      border: 1px solid #dbe2ec; background: #fff; color: #475569; font: inherit; font-size: 10px;
      line-height: 15px; padding: 2px 7px; border-radius: 6px; cursor: pointer;
    }
    .khin-chat-btn:hover { border-color: #b9cff0; }
    @keyframes khin-pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
    @keyframes khin-caret { 0%,49% { opacity: 1 } 50%,100% { opacity: 0 } }
    /* 面板活在 Shadow DOM 里，文档层的 prefers-reduced-motion 管不到这里；
     * 全局规则已在 components.css 的 prefers-reduced-motion 块，这一份是它进不来的那一半。 */
    @media (prefers-reduced-motion: reduce) {
      .khin-panel.khin-enter { animation: none; }
      .khin-chat-dot.is-busy { animation: none; }
      .khin-chat-caret { animation: none; }
    }
    .khin-chat-btn:hover { border-color: #b9cff0; }
    .khin-panel {
      width: var(--khin-panel-w); min-width: 200px; max-width: calc(100vw - 32px);
      max-height: calc(100vh - 24px); background: #fff;
      border: 1px solid #e3e8f0; border-radius: 12px;
      box-shadow: 0 8px 28px rgba(0,0,0,.18);
      overflow: hidden; display: flex; flex-direction: column;
      resize: both;
      /* 【2.0.21.1】面板自己当容器：下面按"实际宽度"而不是配置里的初始宽度做窄屏重排。
         用户把面板拖窄后 --khin-panel-w 还是旧值，单靠变量判断会一直以为它够宽。 */
      container-type: inline-size;
    }
    /* 【2.0.8.14 需求②】入场动画**只在造壳那一下**播（见 playEnter）：
     * 旧写法把 animation: khin-in 挂在 .khin-panel 本身上，元素只要经历一次
     * display:none → 显示（空结果 hide 再 show、贴边开合、浮窗↔贴边换形态）就重播
     * 一遍「opacity 0 + 下移 6px」，用户看到的就是无端闪一下。 */
    .khin-panel.khin-enter { animation: khin-in .16s ease-out; }
    /* 【2.0.21.1 · 320px 体检】面板窄到 360 以下时：
       · 关键词/改向标签的 max-width 还按旧变量算会顶出卡片 → 改成占满自身行；
       · 抓取表左右两列在 320 面板里只剩 ~36px 给字段名，「驳回原因」被挤成竖排 →
         整行改成上下两行：字段名一行、值一行。表格语义不动，只改布局。 */
    @container (max-width: 280px) {
      .khin-item-kw, .khin-item-adj { max-width: 100%; }
      .khin-item-tags { gap: 3px; }
      .kh-table tr { display: grid; grid-template-columns: minmax(0, 1fr); }
      .kh-table td { border-top: 0; }
      .kh-table td.kh-table-label { border-top: 1px solid #d3dae3; }
    }
    :host([data-kh-theme="dark"]) .kh-table td.kh-table-label { border-top-color: #2a333f; }

    /* ======================= 2.0.8.13 需求④ · 深色主题 =======================
     * 只覆盖"主要面"（面板底、标题栏、卡、行、表格、次要字、链接）。
     * **不覆盖**用户自己的高亮配色与页面内容 —— 那是内容层，插件无权替用户改。
     * 靠 :host([data-kh-theme="dark"]) 的属性选择器提高权重，因此不必关心本块位置。
     * ======================================================================= */
    :host([data-kh-theme="dark"]) {
      color-scheme: dark;
      /* ---------- 面板深色调色板（深色值的唯一落值处） ----------
       * 为什么不能像扩展页那样直接 var(--card) / var(--text)：
       *   面板住在**被访问页面的 ShadowRoot** 里，页面侧只有浅色令牌
       *   （tokens.css 的 :root[data-kh-theme="dark"] 只作用于扩展页），深色值继承不到。
       * 所以深色值只能在面板里落一份；但**只落在这个块**，下面所有规则一律 var(--khin-*)，
       * 不许再写色值 —— 同一个色写八遍正是这次体检出来的病（CONF-07）。
       * 与 tokens.css 同名的项值必须一致（改一处要两处同改，meta-check 比对）。 */
      /* 与 tokens.css 深色块同名同值 */
      --khin-bg: #10151c;
      --khin-bg-2: #161c25;
      --khin-card: #1a212b;
      --khin-card-2: #1f2734;
      --khin-border: #2a333f;
      --khin-border-2: #364150;
      --khin-text: #e6ebf2;
      --khin-text-2: #c2cbd7;
      --khin-text-3: #9aa7b6;
      --khin-text-4: #8592a2;
      --khin-text-5: #6b7889;
      --khin-brand: #5b9be0;
      --khin-brand-2: #7db4ec;
      --khin-brand-deep: #8ec2f2;
      --khin-brand-soft: #1d2c40;
      --khin-brand-on-soft: #9ecdf6;
      --khin-ink-on-solid: #0d1117;
      --khin-warn-ink: #ffd9a8;
      --khin-danger-ink: #ffb4b4;
      --khin-danger-soft: #3a1d1f;
      /* 面板专属（tokens.css 无同名项） */
      --khin-note: #dbe3ec;
      --khin-table-label-bg: #24303f;
      --khin-tab-on-border: #3b82f6;
      --khin-avatar: #4b5563;
      --khin-bubble-me-border: #2a4a6e;
      --khin-chip-x-hover: #24405e;
      --khin-err-bg: #3a2a14;
      --khin-err-border: #6b4a12;
      --khin-stop-bg: #c27718;
      --khin-danger-border: #7f3b3b;
      --khin-mask: rgba(0, 0, 0, .55);
      --khin-hover-on-dark: rgba(255, 255, 255, .08);
      /* 兼容层：基础规则的 var(--kh-text, 浅色兜底) 在深色下要换掉兜底，否则深字压深底 */
      --kh-text: var(--khin-text);
      --kh-brand-soft: var(--khin-brand-soft);
    }
    :host([data-kh-theme="dark"]) .khin-panel {
      background: var(--khin-card); border-color: var(--khin-border);
      box-shadow: 0 8px 28px var(--khin-mask);
    }
    :host([data-kh-theme="dark"]) .khin-header {
      background: linear-gradient(180deg, var(--khin-card-2), var(--khin-bg-2));
      border-bottom-color: var(--khin-border);
    }
    :host([data-kh-theme="dark"]) .khin-header-title,
    :host([data-kh-theme="dark"]) .khin-header-count { color: var(--khin-brand-on-soft); }
    :host([data-kh-theme="dark"]) .khin-header-count { background: var(--khin-brand-soft); }
  :host([data-kh-theme="dark"]) .khin-ocrprog { background: rgba(47,111,181,.22); color: var(--khin-brand-on-soft); }
  :host([data-kh-theme="dark"]) .khin-ocrprog-stop { color: var(--khin-brand-on-soft); }
    :host([data-kh-theme="dark"]) .khin-header-btn { color: var(--khin-text-4); }
    :host([data-kh-theme="dark"]) .khin-header-btn:hover { color: var(--khin-text); background: var(--khin-hover-on-dark); }
    :host([data-kh-theme="dark"]) .khin-item { background: var(--khin-card-2); border-color: var(--khin-border); }
    :host([data-kh-theme="dark"]) .khin-item-note { color: var(--khin-note); }
    :host([data-kh-theme="dark"]) .khin-item-note a { color: var(--khin-brand-deep); }
    :host([data-kh-theme="dark"]) .kh-table td {
      border-color: var(--khin-border); color: var(--khin-note);
      /* 基础规则把单元格写成白底（浅色世界的假设），深色下要跟着卡片走，否则整张表是一块白板 */
      background: var(--khin-card-2);
    }
    :host([data-kh-theme="dark"]) .kh-table .kh-table-label { background: var(--khin-table-label-bg); color: var(--khin-text-2); }
    :host([data-kh-theme="dark"]) .kh-table .kh-val-box { color: var(--khin-text); }
    :host([data-kh-theme="dark"]) .kh-table .kh-val-link { color: var(--khin-brand-deep); }
    /* ---- AI 分页：原来只覆盖了笔记区，切到「AI 助手」是一整块近白 ----
     * 这里按"面/字/边/状态"四层落值；不改浅色规则，避免两套漂移。 */
    :host([data-kh-theme="dark"]) .khin-ai { background: var(--khin-bg-2); }
    :host([data-kh-theme="dark"]) .khin-tab {
      background: var(--khin-card-2); border-color: var(--khin-border); color: var(--khin-text-3);
    }
    :host([data-kh-theme="dark"]) .khin-tab.is-on {
      background: var(--khin-brand-soft); border-color: var(--khin-tab-on-border); color: var(--khin-brand-on-soft);
    }
    :host([data-kh-theme="dark"]) .khin-chat-head,
    :host([data-kh-theme="dark"]) .khin-chat-form { border-color: var(--khin-border); }
    :host([data-kh-theme="dark"]) .khin-chat-mode,
    :host([data-kh-theme="dark"]) .khin-chat-barlbl,
    :host([data-kh-theme="dark"]) .khin-chat-empty { color: var(--khin-text-4); }
    :host([data-kh-theme="dark"]) .khin-chat-empty b,
    :host([data-kh-theme="dark"]) .khin-chat-empty-h { color: var(--khin-text-2); }
    :host([data-kh-theme="dark"]) .khin-chat-quick button {
      background: var(--khin-card-2); border-color: var(--khin-border-2); color: var(--khin-text-2);
    }
    :host([data-kh-theme="dark"]) .khin-chat-quick button:hover {
      background: var(--khin-brand-soft); border-color: var(--khin-brand); color: var(--khin-brand-on-soft);
    }
    :host([data-kh-theme="dark"]) .khin-chat-av { background: var(--khin-avatar); color: var(--khin-text); }
    :host([data-kh-theme="dark"]) .khin-chat-row.is-me .khin-chat-av {
      background: var(--khin-brand); color: var(--khin-ink-on-solid);
    }
    :host([data-kh-theme="dark"]) .khin-chat-bubble {
      background: var(--khin-card-2); border-color: var(--khin-border); color: var(--khin-text);
    }
    :host([data-kh-theme="dark"]) .khin-chat-row.is-me .khin-chat-bubble {
      background: var(--khin-brand-soft); border-color: var(--khin-bubble-me-border);
    }
    :host([data-kh-theme="dark"]) .khin-chat-row.is-err .khin-chat-bubble {
      background: var(--khin-err-bg); border-color: var(--khin-err-border); color: var(--khin-warn-ink);
    }
    :host([data-kh-theme="dark"]) .khin-chat-img {
      background: var(--khin-card); border-color: var(--khin-border);
    }
    :host([data-kh-theme="dark"]) .khin-chat-row.is-me .khin-chat-img { border-color: var(--khin-bubble-me-border); }
    :host([data-kh-theme="dark"]) .khin-chat-caret { background: var(--khin-brand-2); }
    :host([data-kh-theme="dark"]) .khin-chat-link,
    :host([data-kh-theme="dark"]) .khin-chat-chip-x { color: var(--khin-brand-deep); }
    :host([data-kh-theme="dark"]) .khin-chat-chip {
      background: var(--khin-brand-soft); border-color: var(--khin-bubble-me-border); color: var(--khin-brand-on-soft);
    }
    :host([data-kh-theme="dark"]) .khin-chat-chip-x:hover { background: var(--khin-chip-x-hover); }
    :host([data-kh-theme="dark"]) .khin-chat-model,
    :host([data-kh-theme="dark"]) .khin-chat-in,
    :host([data-kh-theme="dark"]) .khin-chat-btn {
      background: var(--khin-bg); border-color: var(--khin-border-2); color: var(--khin-text-2);
    }
    :host([data-kh-theme="dark"]) .khin-chat-in { color: var(--khin-text); }
    :host([data-kh-theme="dark"]) .khin-chat-in::placeholder { color: var(--khin-text-5); }
    :host([data-kh-theme="dark"]) .khin-chat-model:focus-visible,
    :host([data-kh-theme="dark"]) .khin-chat-in:focus-visible { border-color: var(--khin-brand); }
    :host([data-kh-theme="dark"]) .khin-chat-send {
      background: var(--khin-brand); border-color: var(--khin-brand); color: var(--khin-ink-on-solid);
    }
    :host([data-kh-theme="dark"]) .khin-chat-send[disabled] {
      background: var(--khin-border); border-color: var(--khin-border); color: var(--khin-text-5);
    }
    :host([data-kh-theme="dark"]) .khin-chat-send.is-stop { background: var(--khin-stop-bg); border-color: var(--khin-stop-bg); color: var(--khin-ink-on-solid); }
    :host([data-kh-theme="dark"]) .khin-chat-btn.is-armed { color: var(--khin-danger-ink); border-color: var(--khin-danger-border); background: var(--khin-danger-soft); }
    :host([data-kh-theme="dark"]) .khin-chat-btn:hover { border-color: var(--khin-brand); }
    .khin-wrap[hidden] { display: none !important; }
    @keyframes khin-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
    .khin-header {
      display: flex; align-items: center; gap: 8px; padding: 10px 12px;
      background: linear-gradient(180deg, #fff, #eaf1fb);
      border-bottom: 1px solid #eef1f6; cursor: move; flex-shrink: 0;
    }
    .khin-header-icon { font-size: 16px; }
    .khin-header-title { font-size: 14px; font-weight: 600; color: #2f6fb5; flex: 1; }
    .khin-header-count { font-size: 12px; color: #2f6fb5; background: #eaf1fb; border-radius: 10px; padding: 1px 8px; }
    .khin-header-btn {
      background: none; border: none; cursor: pointer; font-size: 15px;
      color: #8a8a8a; padding: 2px 4px; border-radius: 4px; line-height: 1;
    }
    .khin-header-btn:hover { color: #333; background: rgba(0,0,0,.05); }
    /* 笔记区不再有第二个「收起笔记」入口：整块面板只保留题头按钮收成 FAB。 */
    /* 【2.0.22.9 · P1-3】图片识别进度：一行小字 + 「全部取消」。只在还有图在排队/失败时出现，
   * 全部识别完自动消失 —— 常驻一句"已完成 8/8"是纯噪声。 */
  .khin-ocrprog {
    display: flex; align-items: center; gap: 6px;
    margin: 0 10px 2px; padding: 3px 8px;
    font-size: 11px; line-height: 1.5; color: #2f6fb5;
    background: #eef4fc; border-radius: 6px;
  }
  .khin-ocrprog[hidden] { display: none; }
  .khin-ocrprog-text { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .khin-ocrprog-stop {
    flex: 0 0 auto; border: 0; background: transparent; cursor: pointer; padding: 0 2px;
    font-size: 11px; color: #2f6fb5; text-decoration: underline;
  }
  .khin-ocrprog-stop:hover { color: #1b4f8a; }
  .khin-body { flex: 1 1 auto; min-height: 60px; overflow-y: auto; padding: 6px 0; }
    /* 【2.0.14 需求二】重要笔记分页（默认关；开着才有这些节点）。
     * 分页条放在 .khin-body 外面 —— 放里面会被卡片一起滚走。
     * 页容器不许有水平 padding：.khin-item 的 10px 内边距与 .khin-item-kw 的 -62px
     * 派生宽度是同一套契约，多一层横向留白会让关键词标签溢出。 */
    .khin-ptabs { display: flex; gap: 4px; padding: 4px 10px 2px; overflow-x: auto; flex: 0 0 auto; touch-action: pan-x; }
    .khin-ptabs[hidden] { display: none; }
    /* 2.0.23.5：长分类仍单行省略（完整名称在 title / aria-label），但滚动条可横向滚动；
     * 两端用渐隐提示“还有页签”，避免用户误以为就这么几个。 */
    .khin-ptabs.can-scroll-right { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent); }
    .khin-ptabs.can-scroll-left { -webkit-mask-image: linear-gradient(to right, transparent, #000 18px); mask-image: linear-gradient(to right, transparent, #000 18px); }
    .khin-ptabs.can-scroll-left.can-scroll-right { -webkit-mask-image: linear-gradient(to right, transparent, #000 18px, #000 calc(100% - 18px), transparent); mask-image: linear-gradient(to right, transparent, #000 18px, #000 calc(100% - 18px), transparent); }
    .khin-ptab {
      flex: 0 0 auto; max-width: 11em; display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 9px; border: 1px solid #e2e8f0; border-radius: 999px; background: #fff;
      color: #334155; font-size: 12px; line-height: 1.4; cursor: pointer; font-family: inherit;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .khin-ptab .khin-ptab-name { overflow: hidden; text-overflow: ellipsis; }
    .khin-ptab .khin-ptab-n { color: #64748b; font-variant-numeric: tabular-nums; }
    .khin-ptab.is-on { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }
    .khin-ptab.is-on .khin-ptab-n { color: #1d4ed8; }
    .khin-ptab:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
    :host([data-kh-theme="dark"]) .khin-ptab { background: #1b2431; border-color: #334155; color: #cbd5e1; }
    :host([data-kh-theme="dark"]) .khin-ptab.is-on { background: #1e3a5f; border-color: #3b82f6; color: #dbeafe; }

    /* 整页只有图片命中时这份列表是空的，但它仍占着 min-height:60px 的 flex 槽位
     * ⇒ 面板顶部白出一条 60px 的带子（T29 / F6.1）。它必须和别的分区一样有自己的
     * [hidden] 兜底：display:none 才不参与 flex 布局（visibility/opacity 都不行）。 */
    .khin-body[hidden] { display: none; }
    .khin-body::-webkit-scrollbar { width: 5px; }
    .khin-body::-webkit-scrollbar-thumb { background: #d8d8d8; border-radius: 3px; }
    .khin-body::-webkit-scrollbar-track { background: transparent; }
    /* 紧凑档（用户 2026-10-07：条目一多就"占地方"）—— 字号与行距各降一档、内边距收紧，
     * 一条正文的竖向占用约 34px → 24px；层级与可读性不变，只是不再松松垮垮。 */
    /* 条目 = **一张圆角卡片**（需求 3，2026-10-13）：旧样式是平铺列表 + 一条 1px 分隔线，
     * 条目一多就糊成一片、看不出"一条到哪儿结束"。现在卡片自己带浅底 + 细边 + 8px 圆角，
     * 间隔由 margin 提供（分隔线退场），面板白底上一眼能数清几条。
     * 内边距是**派生宽度的另一半契约**：这里改数值，.khin-item-kw/.khin-item-adj 的减数必须同步改。 */
    .khin-item {
      /* 【2.0.8.13 需求③】首屏想多露出一张卡：只收**垂直**留白（6→5 / 7→5），
       * 水平内边距 10 与 .khin-item-kw 的 -62px 派生宽度是同一个契约，**不许动**。 */
      margin: 0 6px 5px; padding: 5px 10px;
      background: #f8fafc; border: 1px solid #eef1f6; border-radius: 8px;
    }
    .khin-item:last-child { margin-bottom: 0; }
    .khin-item-head {
      display: flex; align-items: center; justify-content: space-between; gap: 3px;
      margin: -2px -4px 2px; padding: 2px 3px; border-radius: 6px; cursor: pointer;
      user-select: none; -webkit-user-select: none; transition: background .12s ease;
    }
    .khin-item-head:hover { background: #eef5fd; }
    .khin-item-tags { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; flex: 1; min-width: 0; }
      /* 命中词块的上限是**派生的**：一个词块不许超过面板里那一行的可用宽度
     * （- 107px = 卡片外边距 12 + 边框 2 + 内边距 20 + 三个卡头按钮 20/22/22 + 三处间隙 3*3），
     * 面板宽度一改它自己跟着走，不留会过期的字面量；卡头按钮/内边距一改也必须回来改这个减数。 */
    .khin-item-kw {
      font-size: 11px; line-height: 17px; font-weight: 600; color: #2f6fb5; background: #eaf1fb;
      border-radius: 4px; padding: 0 5px; max-width: calc(var(--khin-panel-w) - 107px);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 0;
    }
    .khin-item-adj {
      font-size: 11px; line-height: 17px; font-weight: 600; color: #2e7d32; background: #e8f5e9;
      border-radius: 4px; padding: 0 5px; max-width: calc(var(--khin-panel-w) - 107px);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 0;
    }
    .khin-item-close {
      background: none; border: none; cursor: pointer; color: #bbb;
      width: 22px; height: 22px; padding: 0; border-radius: 5px; line-height: 1; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center; font-family: inherit; font-size: 11px;
    }
    .khin-item-close:hover { color: #e53935; background: #ffe9e9; }
    /* 【2026-12-16】默认展开/收起收进卡头⋯二级菜单，避免误触；菜单 fixed 定位，不被滚动容器裁掉。 */
    .khin-item-more {
      background: none; border: none; cursor: pointer; color: #7c8fa7;
      width: 22px; height: 22px; padding: 0; border-radius: 5px; line-height: 1; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center; font-family: inherit;
      font-size: 13px; letter-spacing: 1px;
    }
    .khin-item-more:hover, .khin-item-more[aria-expanded="true"] { color: #2f6fb5; background: #dceaf9; }
    /* 【2026-12-24 · 用户需求③】核验胶囊常驻抬头：展开态与收起态同为一行紧凑展示，不换行、不占正文高度。 */
    .khin-item-head .khin-verdicts {
      flex: 0 0 auto; flex-wrap: nowrap; align-items: center; gap: 2px; min-width: 0;
      margin: 0 0 0 1px; overflow: hidden;
    }
    .khin-item-head .khin-vd { font-size: 9px; line-height: 13px; padding: 0 4px; gap: 2px; }
    .khin-item-head .khin-vd b { font-size: 9px; }
    .khin-default-menu {
      position: fixed; z-index: 60; width: 174px; box-sizing: border-box; padding: 5px;
      background: #fff; border: 1px solid #dce6f2; border-radius: 10px;
      box-shadow: 0 14px 34px rgba(15, 23, 42, .2), 0 2px 6px rgba(15, 23, 42, .08);
      text-align: left; cursor: default;
    }
    .khin-default-menu[hidden] { display: none; }
    .khin-dm-head { font-size: 10px; line-height: 15px; color: #7b8da3; padding: 2px 6px 4px; }
    .khin-dm-item {
      width: 100%; display: flex; align-items: flex-start; gap: 6px; padding: 6px 7px;
      border: 0; border-radius: 6px; background: none; cursor: pointer; text-align: left; font-family: inherit;
    }
    .khin-dm-item:hover { background: #eff5fd; }
    .khin-dm-radio {
      flex: 0 0 auto; width: 13px; height: 13px; margin-top: 1px; box-sizing: border-box;
      border: 1.5px solid #c2cfdf; border-radius: 50%; background: #fff; display: inline-flex;
      align-items: center; justify-content: center;
    }
    .khin-dm-item.is-on .khin-dm-radio { border-color: #2f6fb5; }
    .khin-dm-item.is-on .khin-dm-radio::after {
      content: ''; width: 5px; height: 5px; border-radius: 50%; background: #2f6fb5;
    }
    .khin-dm-text { min-width: 0; display: flex; flex-direction: column; }
    .khin-dm-title { font-size: 12px; line-height: 17px; font-weight: 600; color: #334155; }
    .khin-dm-item.is-on .khin-dm-title { color: #1f5f9e; }
    .khin-dm-desc { font-size: 9.5px; line-height: 13px; color: #8796a9; margin-top: 1px; }
    .khin-dm-foot { margin: 4px 6px 1px; padding-top: 5px; border-top: 1px solid #edf2f8; font-size: 9px; line-height: 13px; color: #94a3b8; }
    /* 【2.0.18 · 用户 m24795】抬头风险徽标 + 卡尾一行详情：本地词库先筛，
     * 结论只写「哪一类、哪个词」；图标是像不像知名应用这种像素级判断本地做不了，
     * 留给卡内「AI 深查」（名称与图标一起交给太极AI 联网核验）。 */
    /* ===== 卡片结论分层（2.0.17.3 · 用户 m25243 / m25305 / m25344 / m25410）=====
     * 一条自上而下的阅读路径：身份行（这是哪张卡）→ 体检条（一类一格）→ 表格行（哪一项）→
     * 深查块（AI 的结论）。结论符号只用 ✓ ! ? — ⏱ ⚙，颜色只做冗余编码。 */
    /* 抬头只留一个聚合徽标：数字 = 全卡要处理的处数（比对不一致每行算一处）。 */
    .khin-risk-flag {
      flex: 0 0 auto; font-size: 10px; font-weight: 700; line-height: 15px;
      padding: 0 5px; border-radius: 8px; cursor: default; white-space: nowrap;
    }
    .khin-risk-flag.is-ok { color: #2e7d32; background: #e8f5e9; }
    .khin-risk-flag.is-warn { color: #b45309; background: #fef5e7; }
    .khin-risk-flag.is-bad { color: #c62828; background: #ffe9e9; }
    /* 【2.0.22.7 · 用户 m06574】登记号核验徽标：与风险徽标同尺寸，符号仍是主编码，颜色只做冗余。
     * 五种状态：灰=未查 / 蓝=核验中 / 绿=一致 / 黄=不一致 / 红=查不到 / 褐=未查明（未登录或服务不可用）。 */
    .khin-reg-flag {
      flex: 0 0 auto; font-size: 10px; font-weight: 700; line-height: 15px;
      margin-left: 4px; padding: 0 5px; border: 0; border-radius: 8px;
      cursor: pointer; white-space: nowrap; font-family: inherit;
      color: #5a6572; background: #eef1f4;
    }
    .khin-reg-flag.is-ok { color: #2e7d32; background: #e8f5e9; }
    .khin-reg-flag.is-warn { color: #b45309; background: #fef5e7; }
    .khin-reg-flag.is-bad { color: #c62828; background: #ffe9e9; }
    .khin-reg-flag.is-unknown { color: #8a6d3b; background: #f7f2e7; }
    .khin-reg-flag.is-wait { color: #1d4ed8; background: #e8efff; }
    /* 标题行里的常驻核验胶囊：卡片折叠 / 自动识别区收起时仍可见，悬停复用完整核验详情。 */
    .khin-reg-summary {
      flex: 0 0 auto; max-width: 100%; font-size: 10px; font-weight: 700; line-height: 15px;
      padding: 0 5px; border-radius: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      color: #5a6572; background: #eef1f4; cursor: help;
    }
    .khin-reg-summary.is-ok { color: #2e7d32; background: #e8f5e9; }
    .khin-reg-summary.is-bad { color: #c62828; background: #ffe9e9; }
    .khin-reg-summary.is-unknown { color: #8a6d3b; background: #f7f2e7; }
    .khin-reg-summary.is-wait { color: #1d4ed8; background: #e8efff; }
    .khin-reg-summary:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
    /* 2.0.22.11：置顶卡片拖动排序手柄（仅置顶页/置顶卡出现）。 */
    .khin-pin-grip {
      flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center;
      width: 28px; height: 28px; margin: -5px 0 -5px 2px; padding: 0; border: 0; border-radius: 6px; background: none;
      color: #8a94a6; font: inherit; font-size: 13px; line-height: 1; cursor: grab;
      user-select: none; -webkit-user-select: none; touch-action: none;
    }
    .khin-pin-grip:hover { color: #2563eb; background: #e8efff; }
    .khin-pin-grip.is-dragging { cursor: grabbing; color: #2563eb; background: #dbeafe; }
    .khin-pin-grip:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
    .khin-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    .khin-item.is-pin-drop { box-shadow: inset 0 2px 0 #2563eb; }
    /* 体检条：标题 / 法人 / 隐私 三格固定顺序；通过的静音，出问题才上色，绝不被截断词。 */
    .khin-verdicts { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 3px; }
    .khin-vd {
      display: inline-flex; align-items: center; gap: 3px; font-size: 10px; line-height: 15px;
      padding: 0 5px; border-radius: 8px; border: 1px solid transparent;
      background: #f1f5f9; color: #64748b; white-space: nowrap; cursor: pointer;
    }
    .khin-vd b { font-weight: 700; font-size: 10px; }
    .khin-vd.is-ok { background: #eef7f1; color: #3f7a56; }
    .khin-vd.is-warn { background: #fef5e7; color: #b45309; }
    .khin-vd.is-bad { background: #ffe9e9; color: #c62828; }
    .khin-vd.is-unknown { background: #fff; border-color: #e3e8f0; border-style: dashed; color: #94a3b8; }
    /* 深查块（2.0.17.5 · 用户 m26340）：徽标 + 结论 + 依据三层；状态用「形状 + 颜色 + 文案」三重冗余。 */
    .khin-ai-line {
      display: flex; align-items: flex-start; gap: 6px; margin: 5px 0 0; padding: 6px 7px;
      border-radius: 7px; background: #f6f8fb; border: 1px solid #e6ebf3; border-left: 3px solid #94a3b8;
    }
    .khin-ai-line.is-ok { background: #f2f9f4; border-color: #dbeee1; border-left-color: #3f8f5f; }
    .khin-ai-line.is-warn { background: #fdf8ee; border-color: #f3e4c8; border-left-color: #c07d16; }
    .khin-ai-line.is-bad { background: #fdf1f1; border-color: #f5d8d8; border-left-color: #c0392b; }
    .khin-ai-line.is-scan { background: #f3f7fd; border-color: #dfe8f5; border-left-color: #2f6fb5; }
    .khin-ai-badge {
      flex: 0 0 auto; width: 15px; height: 15px; margin-top: 1px; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-size: 9.5px; font-weight: 700; line-height: 1; color: #fff; background: #94a3b8;
    }
    .khin-ai-line.is-ok .khin-ai-badge { background: #3f8f5f; }
    .khin-ai-line.is-warn .khin-ai-badge { background: #c07d16; }
    .khin-ai-line.is-bad .khin-ai-badge { background: #c0392b; }
    .khin-ai-line.is-scan .khin-ai-badge { background: #2f6fb5; }
    .khin-ai-main { flex: 1 1 auto; min-width: 0; }
    .khin-ai-hd { display: flex; align-items: center; gap: 5px; min-width: 0; }
    .khin-ai-hdt { font-size: 12px; font-weight: 600; color: #334155; white-space: nowrap; }
    .khin-ai-tag {
      flex: 0 0 auto; font-size: 9px; line-height: 13px; color: #64748b;
      border: 1px solid #dde5f0; border-radius: 7px; padding: 0 5px; background: #fff;
    }
    .khin-ai-txt { margin: 2px 0 0; font-size: 10.5px; line-height: 15px; color: #52607a; word-break: break-word; }
    /* 【2.0.19.20 · 用户 m11366】「重查」紧挨「依据」：缓存命中默认不重跑，点它才重发一次。 */
    .khin-ai-recheck {
      flex: 0 0 auto; border: 0; background: none; color: #94a3b8; font: inherit; font-size: 10px;
      cursor: pointer; padding: 1px 2px; margin-top: 1px;
    }
    .khin-ai-recheck:hover { color: #2f6fb5; }
    .khin-ai-more {
      flex: 0 0 auto; border: 0; background: none; color: #2f6fb5; font: inherit; font-size: 10px;
      cursor: pointer; padding: 1px 2px; margin-top: 1px;
    }
    /* 【2.0.20 · 用户 m14835】依据面板要有自己的容器：白底、细边、圆角、内边距，
     * 字号与颜色提一档（9.5px/#8b97ab → 10.5px/#43506a），长句折行不糊成一片。 */
    .khin-ai-why2 {
      margin: 5px 0 0 21px; padding: 7px 9px 8px; background: #fff;
      border: 1px solid #e2e8f2; border-radius: 7px; box-shadow: 0 1px 2px rgba(15, 23, 42, .04);
      font-size: 10.5px; line-height: 15.5px; color: #43506a; word-break: break-word;
      /* 【2.0.20 · 实机测量 m15140】细节最长可到 400 字，整块会撑满屏；限高 + 内部滚动，内容不丢。 */
      max-height: 46vh; overflow-y: auto; overscroll-behavior: contain;
    }
    /* 【2.0.19.19 · 用户 m10521】依据面板一行一条；信源是链接，按域名展示、点开新标签。 */
    .khin-ai-why-row { margin-top: 4px; }
    .khin-ai-why-row:first-child { margin-top: 0; }
    .khin-ai-why-row b { font-weight: 600; color: #2b3a52; margin-right: 1px; }
    /* 【2.0.20 · 实机测量 m15140】6px 间距在 10.5px 字号下两条域名会黏成一片，放到 10px 并放宽截断宽度。 */
    .khin-ai-why-src { display: inline-block; max-width: 168px; margin-right: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; color: #1f5f9e; text-decoration: underline; }
    .khin-item.khin-folded .khin-ai-line { display: none; }
    /* 点体检格的定位闪光：滚到对应行后闪一下，帮眼睛落点。 */
    @keyframes kh-flash { 0%, 100% { background: transparent; } 30% { background: rgba(47,111,181,.16); } }
    .kh-flash { animation: kh-flash 1.1s ease-out 1; }
    /* 【2.0.8.4 需求③】浮窗单卡收起/展开（非贴边模式逐卡折叠，只留标签行）。
     * 按钮比 ✕ 弱一档：灰色、更小；收起后正文整块不占位（不是 max-height:0 的动画，
     * 免得面板高度跟着动一下）。 */
    .khin-item-fold {
      background: none; border: none; cursor: pointer; color: #6b8fc2;
      width: 20px; height: 20px; padding: 0; border-radius: 4px; line-height: 1; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center; font-family: inherit; font-size: 9px;
    }
    .khin-item-fold:hover { color: #2f6fb5; background: #eaf1fb; }
    .khin-item-fold:focus-visible, .khin-item-more:focus-visible, .khin-item-close:focus-visible, .khin-dm-item:focus-visible {
      outline: 2px solid #2563eb; outline-offset: 1px;
    }
    .khin-item.khin-folded .khin-item-note { display: none; }
    /* [2.0.8.7 口径 A1] 合并行并进「进表」那张表：靠一条虚线分隔，不再另起一张表 */
    .kh-table-fetch tr.kh-merge-first > td { border-top: 1px dashed #dbe2ec; }
    /* 【2.0.22.11 · 用户优化五】自动抓取的值跟随来源图片，作为父字段下的可折叠子项。 */
    .kh-auto-kids {
      margin: 5px 0 1px; padding: 4px 6px 5px; border: 1px solid #dbe6f3; border-radius: 5px;
      /* 内容子模块用内容面色：浅色为白底深字，不随卡片/标题的纸墨色走。 */
      background: var(--nw-content-bg, #fff); color: var(--nw-content-ink, #1f2c2b);
      font-size: 10px; line-height: 15px; text-align: left;
    }
    .kh-auto-kids > summary {
      display: flex; align-items: center; gap: 4px; cursor: pointer; list-style: none;
      color: var(--nw-content-ink, #2f6fb5); font-size: 10px; line-height: 16px; user-select: none;
    }
    .kh-auto-kids > summary::-webkit-details-marker { display: none; }
    .kh-auto-kids > summary::before {
      content: '▸'; flex: 0 0 auto; color: #6b8fc2; font-size: 9px; transition: transform .12s ease;
    }
    .kh-auto-kids[open] > summary::before { transform: rotate(90deg); }
    .kh-auto-kids:not([open]) { padding: 2px 6px 3px; }
    /* 【2026-12-18 需求①】期限子项静态直显（无 summary/details）：不用收起态的紧凑内边距，保持与展开子项一致的卡片内边距。 */
    .kh-auto-kids.kh-auto-term { padding: 4px 6px 5px; }
    /* 【2026-12-16 · 收起在右；内容少仍留右侧，内容多才换行】宽面板里收起态放缩略图右侧一行（只有箭头 + 核验三态）；
     * 2026-12-16 实机测量（320/480/280，真实 OCR + 7 条长内容压测）：无条件换行会让只有 1~2 项的常见展开态
     * 白白多出缩略图那一行（320 单登记号卡高 199.5 vs 并排 143.5）；480 宽面板右栏够宽（约 298px）时并排还更矮。
     * 因此只在中等偏窄容器（318~429px）且展开后子项 ≥3 个时换到下一行占满字段格宽；1~2 项与 ≥430px 宽面板留在右侧。
     * 容器窄于 318px（含 280px 上下字段布局）始终上下排列，由基础布局决定。 */
    .kh-auto-sidecar { min-width: 0; }
    /* 【2026-12-17 需求①】自动子项里很长的应用名称 / 著作权人不得把自动布局的表格列撑宽：
     * 与二维码侧栏同一招——侧栏自身不贡献最小内容宽度（width:0 + min-width:100%），
     * 内部值一律单行省略、悬停看全文，不再横向积压超出重要笔记悬窗。 */
    .kh-auto-sidecar:has(> .kh-auto-kids) { width: 0; min-width: 100%; max-width: 100%; }
    .kh-auto-kids,
    .kh-auto-kids .kh-auto-list,
    .kh-auto-kids .kh-auto-v { min-width: 0; max-width: 100%; overflow: hidden; box-sizing: border-box; }
    .kh-auto-kids .kh-auto-list > .kh-auto-kv { max-width: 100%; box-sizing: border-box; }
    /* 【2026-12-17 需求②】多著作权人收成一条：平时只显示当前主体（单行省略），点开下拉看完整名单并切换。 */
    .kh-auto-owner { min-width: 0; max-width: 100%; }
    .kh-owner-pick { margin: 0; min-width: 0; max-width: 100%; }
    .kh-owner-pick > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; }
    .kh-owner-pick > summary::-webkit-details-marker { display: none; }
    .kh-owner-pick > summary::after {
      content: '▾'; flex: 0 0 auto; font-size: 9px; line-height: 13px; color: #6b8fc2; transition: transform .12s ease;
    }
    .kh-owner-pick[open] > summary::after { transform: rotate(180deg); }
    .kh-owner-cur { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .kh-owner-menu {
      display: flex; flex-direction: column; gap: 2px; margin-top: 4px; padding: 3px; max-width: 100%; box-sizing: border-box;
      border: 1px solid #d5e2f1; border-radius: 6px; background: #fff; box-shadow: 0 4px 12px rgba(15,23,42,.08);
    }
    .kh-owner-opt {
      display: block; width: 100%; box-sizing: border-box; text-align: left; border: 0; background: transparent; padding: 3px 6px;
      border-radius: 4px; font-family: inherit; font-size: 10.5px; line-height: 15px; color: #29384c;
      white-space: normal; word-break: break-all; cursor: pointer;
    }
    .kh-owner-opt:hover { background: #f1f6fd; }
    .kh-owner-opt.is-on { background: #e8f1fd; color: #17395f; font-weight: 600; }
    .kh-owner-opt.is-on::before { content: '✓ '; color: #2f6fb5; }
    @container (min-width: 318px) {
      .kh-auto-sidecar { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 4px 8px; min-width: 0; }
      .kh-auto-sidecar > .kh-auto-sidecar-main { flex: 0 1 auto; min-width: 0; max-width: 100%; }
      .kh-auto-sidecar > .kh-auto-kids { flex: 1 1 0%; min-width: 0; margin: 0; align-self: center; }
    }
    @container (min-width: 318px) and (max-width: 429px) {
      .kh-auto-sidecar > .kh-auto-kids[open]:has(.kh-auto-kv:nth-child(3)) { flex: 1 1 100%; align-self: stretch; }
    }
    /* 【2026-12-17】二维码成功子项里的 URL 常常是一长串无空格文本：表格自动布局下必须锁住最小内容宽度，
     * 否则长串会把整张表撑出面板（实机 320 面板曾被撑到 686px）。超长单行省略、悬停看全文、点击复制。 */
    /* flex 容器放在自动布局的 td 里时，长串 URL 会参与列宽的最小内容宽度计算；width:0 + min-width:100%
     * 让侧栏不贡献最小宽度、宽度又等于值格可用宽（2.0.23.6 的 OCR 侧栏没有长 URL 所以没暴露）。 */
    .kh-auto-sidecar:has(> .kh-qr-kids) { width: 0; min-width: 100%; max-width: 100%; }
    .kh-auto-sidecar > .kh-qr-kids { flex: 1 1 100%; align-self: stretch; max-width: 100%; overflow: hidden; }
    @container (min-width: 430px) {
      .kh-auto-sidecar > .kh-qr-kids[open] { flex: 1 1 0%; align-self: center; }
    }
    .kh-qr-kids .kh-auto-list,
    .kh-qr-kids .kh-qr-kv,
    .kh-qr-kids .kh-qr-value { min-width: 0; max-width: 100%; overflow: hidden; box-sizing: border-box; }
    .kh-qr-kids .kh-qr-value { width: 100%; }
    .kh-auto-status {
      margin-left: auto; flex: 0 0 auto; min-width: 0; font-size: 8.5px; font-weight: 700; line-height: 14px;
      /* 按钮作为 flex 子项会被块化成 block：文字若只靠 line-height 会贴在 22px 高胶囊顶部。
         用显式 flex 居中，保证三态文字在胶囊里真正垂直居中。 */
      display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box;
      padding: 0 4px; border: 0; border-radius: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      color: #5a6572; background: #e9edf2; cursor: pointer; font-family: inherit;
    }
    .kh-auto-status:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
    .kh-auto-status[hidden] { display: none; }
    .kh-auto-status.is-ok { color: #2e7d32; background: #e8f5e9; }
    .kh-auto-status.is-bad { color: #c62828; background: #ffe9e9; }
    .kh-auto-status.is-unknown { color: #8a6d3b; background: #f7f2e7; }
    .kh-auto-status.is-wait { color: #1d4ed8; background: #e8efff; }
    /* 【2026-12-16】核验结果点击展示为可拖动卡片；再次点同一状态或右上角 ✕ 关闭。 */
    .kh-verify-card {
      position: fixed; z-index: 2147483647; width: 322px; max-width: calc(100vw - 16px); background: #fff;
      border-radius: 13px; border: 1px solid #d5e1ef; box-sizing: border-box;
      box-shadow: 0 24px 64px rgba(15,23,42,.26), 0 3px 10px rgba(15,23,42,.10); overflow: hidden;
      font-size: 12px; color: #1f2937; text-align: left; line-height: normal; font-family: inherit;
      user-select: text; -webkit-user-select: text;
    }
    .kh-verify-card.is-dragging { box-shadow: 0 30px 72px rgba(15,23,42,.34); }
    .kh-vc-head {
      display: flex; align-items: center; gap: 7px; padding: 9px 9px 9px 11px; cursor: grab; user-select: none;
      background: linear-gradient(180deg,#f8fbff 0%,#eef5fe 100%); border-bottom: 1px solid #dbe7f5;
    }
    .kh-verify-card.is-dragging .kh-vc-head { cursor: grabbing; }
    .kh-vc-grip { flex: 0 0 auto; color: #93a9c4; font-size: 12px; line-height: 14px; letter-spacing: -1px; }
    .kh-vc-title { font-size: 12.5px; font-weight: 700; color: #17395f; letter-spacing: .2px; white-space: nowrap; }
    .kh-vc-sub { font-size: 9.5px; color: #7c8fa7; margin-left: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .kh-vc-state {
      margin-left: auto; flex: 0 0 auto; font-size: 9.5px; font-weight: 700; color: #5a6572; background: #e9edf2;
      padding: 1px 7px; border-radius: 9px; line-height: 15px; white-space: nowrap;
    }
    .kh-vc-state.is-ok { color: #24703b; background: #e3f3e8; }
    .kh-vc-state.is-bad { color: #c62828; background: #ffe9e9; }
    .kh-vc-state.is-unknown { color: #8a6d3b; background: #f7f2e7; }
    .kh-vc-state.is-wait { color: #1d4ed8; background: #e8efff; }
    .kh-vc-close {
      flex: 0 0 auto; width: 22px; height: 22px; border: 0; border-radius: 6px; background: transparent;
      color: #8da0b8; font-size: 14px; line-height: 1; cursor: pointer; display: inline-flex; align-items: center;
      justify-content: center; font-family: inherit; padding: 0;
    }
    .kh-vc-close:hover { color: #e53935; background: #ffe9e9; }
    .kh-vc-body { padding: 12px 13px 11px; }
    .kh-vc-app { padding-bottom: 10px; border-bottom: 1px solid #edf2f8; margin-bottom: 9px; }
    .kh-vc-k { font-size: 9.5px; color: #7b8ba1; line-height: 14px; letter-spacing: .2px; }
    .kh-vc-full { font-size: 15.5px; font-weight: 700; color: #0f233b; line-height: 22px; margin-top: 1px; word-break: break-word; }
    .kh-vc-short {
      display: inline-flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 11px; font-weight: 600;
      color: #2f6fb5; background: #eaf3ff; border-radius: 5px; padding: 1px 6px; line-height: 17px;
    }
    .kh-vc-short-tag { font-size: 9px; font-weight: 500; color: #6d8db3; }
    .kh-vc-grid { display: grid; grid-template-columns: 54px 1fr; row-gap: 7px; column-gap: 6px; align-items: start; margin: 0; }
    .kh-vc-grid dt { color: #7b8ba1; font-size: 10.5px; line-height: 17px; margin: 0; font-weight: 400; }
    .kh-vc-grid dd { margin: 0; color: #1f2937; font-size: 11.5px; line-height: 17px; font-weight: 500; word-break: break-word; }
    .kh-vc-grid dd.kh-vc-num { font-variant-numeric: tabular-nums; letter-spacing: .25px; font-weight: 600; }
    .kh-vc-note { font-size: 11.5px; line-height: 18px; color: #42526b; margin-bottom: 8px; }
    .kh-vc-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; padding: 8px 13px 9px; border-top: 1px solid #edf2f8; }
    .kh-vc-when { font-size: 9.5px; color: #8b9aae; line-height: 15px; }
    .kh-vc-recheck {
      border: 0; background: transparent; font-family: inherit; font-size: 10.5px; font-weight: 600; color: #2f6fb5;
      cursor: pointer; padding: 2px 4px; border-radius: 5px; white-space: nowrap;
    }
    .kh-vc-recheck:hover { background: #eaf3ff; }
    .kh-vc-recheck[disabled] { opacity: .45; cursor: default; }
    .kh-auto-list {
      margin-top: 3px; padding-top: 5px; border-top: 1px dashed #d5e2f1;
      display: flex; flex-direction: column; gap: 2px;
    }
    /* 【2026-12-16】子项不再显示字段名抬头（归属在 data-kh-label），展开后直接是一行行值；
     * 值独占整行宽度，窄面板里自然换行，不再有「标题在上、值挤在下面」的两层。 */
    .kh-auto-kv,
    .kh-qr-kv {
      display: block; min-width: 0; padding-left: 7px; border-left: 2px solid #d7e4f4;
    }
    .kh-auto-v {
      display: block; width: 100%; min-width: 0; color: #1f2937; font-size: 11px; font-weight: 500;
      line-height: 16px; user-select: text;
    }
    /* 【2026-12-16】子模块展开后每行不换行：超长省略，悬停 title 给完整内容；名称行 = 全名 + 小字简称两行，仍是一条。 */
    .kh-auto-line {
      display: block; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      font-size: 11px; line-height: 16px; font-weight: 500; color: #1f2937;
    }
    .kh-auto-line.is-owner { color: #29384c; }
    .kh-auto-line.is-name, .kh-auto-line.kh-auto-full { color: #14263d; font-weight: 600; }
    .kh-auto-name { padding-bottom: 1px; }
    .kh-auto-name .kh-auto-v { line-height: normal; }
    /* 【2026-12-28】核验命中的官方应用名称行：包含主标题时只染命中字符；否则整行浅橘红提示“主标题未出现在应用名称里”。 */
    .kh-auto-name[data-kh-name-focus="miss"] { background-color: #ffb59e !important; }
    .kh-auto-name .kh-name-hit,
    .khin-panel .kh-auto-kids .kh-name-hit {
      background-color: #c6e8cf !important;
      color: #14263d !important;
      font-weight: inherit;
      border-radius: 2px;
    }
    .kh-auto-short {
      display: block; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      color: #64748b; font-size: 9.5px; line-height: 13px; font-weight: 500;
    }
    /* 【2026-12-16】登记号后面不再挂核验徽标（徽标只作为状态与点击锚点留在 DOM）；收起处的摘要独一份展示状态。 */
    .kh-auto-v .khin-reg-flag { display: none; }
    /* 【2.0.8.18 需求②·P1】两路值不一致的行：左侧 3px 警示条 + 淡底 + 值尾一个圆点感叹号。
     * 只用 CSS 伪元素做记号（不进 textContent ⇒ 复制/导出拿到的还是干净的值）。
     * 颜色沿用设置页警告色（#b45309 / #fef5e7），与现有卡片底色同明度，不抢命中词的蓝。 */
    .kh-table-fetch tr.kh-merge-conflict > td { background: #fef5e7; }
    .kh-table-fetch tr.kh-merge-conflict > td.kh-table-label {
      box-shadow: inset 3px 0 0 #b45309; color: #9a3412;
    }
    .kh-table-fetch tr.kh-merge-conflict > td:last-child { position: relative; padding-right: 16px; }
    .kh-table-fetch tr.kh-merge-conflict > td:last-child::after {
      content: '!'; position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
      width: 11px; height: 11px; border-radius: 50%; background: #b45309; color: #fff;
      font-size: 8px; font-weight: 700; line-height: 11px; text-align: center;
    }
    .kh-table-fetch tr.kh-merge-row.kh-merge-hidden { display: none; }
    .khin-item.is-merge-open .kh-table-fetch tr.kh-merge-hidden { display: table-row; }
    /* 【2.0.20.3 · 用户 m16794 ④】「图标」格里的二维码徽标与就地浮层（用户选 A）。
     * 徽标绝对定位在值格右上角：不占正文版面，也不进 textContent（复制/导出拿到的还是干净的值）。 */
    .kh-table-fetch td.kh-qr-host { position: relative; }
    .kh-qr-badge {
      position: absolute; right: 2px; top: 2px; z-index: 2;
      padding: 1px 4px; border: 1px solid #bfdbfe; border-radius: 4px;
      background: #eff6ff; color: #1d4ed8; font: inherit; font-size: 9px; line-height: 13px;
      cursor: pointer; opacity: .92;
    }
    .kh-qr-badge:hover { background: #dbeafe; opacity: 1; }
    .kh-qr-pop {
      position: absolute; right: 0; top: 100%; z-index: 9; margin-top: 2px;
      min-width: 120px; max-width: 240px; padding: 6px 8px;
      background: #fff; border: 1px solid #cbd5e1; border-radius: 6px;
      box-shadow: 0 6px 18px rgba(15, 23, 42, .16); text-align: left;
    }
    .kh-qr-text {
      font-size: 12px; line-height: 15px; color: #1f2937;
      word-break: break-all; max-height: 96px; overflow: auto; user-select: text;
    }
    .kh-qr-actions { display: flex; gap: 6px; margin-top: 4px; }
    .kh-qr-btn {
      padding: 1px 6px; border: 1px solid #dbe2ec; border-radius: 4px; background: #f8fafc;
      color: #334155; font: inherit; font-size: 10px; line-height: 15px; cursor: pointer;
    }
    .kh-qr-btn:hover { background: #eef2f7; }
    .kh-qr-close { color: #64748b; }
    .kh-merge-more {
      margin: 2px 0 0; padding: 0 2px; border: 0; background: none; cursor: pointer;
      font: inherit; font-size: 10px; line-height: 16px; color: #2f6fb5;
    }
    .kh-merge-more:hover { text-decoration: underline; }
    /* 【2026-12-24 · 需求⑥】合并命中不再另挂数字胶囊：标题末尾跟上标计数（内容²），
       标题整块就是下拉触发器。上标只做视觉说明，点击目标仍是标题本身。 */
    .khin-item-title { display: inline-flex; align-items: baseline; min-width: 0; max-width: 100%; }
    .khin-item-title.is-multi { cursor: pointer; }
    .khin-item-title.is-multi:hover .khin-item-kw, .khin-item-title.is-multi:hover .khin-item-adj { text-decoration: underline; text-decoration-color: var(--nw-brass-line, #c9b48a); text-underline-offset: 2px; }
    .khin-tag-sup, .kh-table-sup {
      font-size: 9px; font-weight: 700; line-height: 1; margin-left: 1px;
      vertical-align: super; color: var(--nw-brass-ink, var(--kh-brand, #8a6a2f));
      letter-spacing: 0; text-shadow: none; pointer-events: none;
    }
    /* 下拉：**浮在卡片之上的独立小面板**，点开不许把整行/整张卡撑高。
       2026-12-24 起挂到 ShadowRoot 顶层的 portal（fixed 定位 + 最高层），卡片收起（overflow:hidden）
       也不会被裁掉。最多 20 条、超出在列表体内滚动。 */
    .khin-tag-list {
      position: fixed; z-index: 2147483646; box-sizing: border-box;
      left: 0; top: 0; max-width: none;
      background: var(--nw-paper-2, #fbf6ec); border: 1px solid var(--nw-line-2, #e9dfce); border-radius: 10px;
      box-shadow: var(--nw-shadow, 0 8px 28px rgba(0,0,0,.18)); padding: 6px 8px;
      color: var(--nw-ink, #14262f); text-align: left; font-family: inherit;
      overflow-x: hidden; overflow-y: auto;
    }
    .khin-tag-list-h { font-size: 10px; color: #64748b; margin-bottom: 2px; }
    .khin-tag-list-b { max-height: 132px; overflow-y: auto; }
    .khin-tag-item {
      font-size: 12px; color: #334155; padding: 1px 4px; border-radius: 3px; cursor: pointer;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .khin-tag-item:hover { background: #f1f5f9; }
    .khin-tag-item.khin-tag-on { background: #eaf1fb; color: #2f6fb5; font-weight: 600; }
    /* 内容 / 标签可选中复制；外壳保持 user-select:none 仅避免误选 */
    /* 【2.0.19.9 · 用户 m05814】AI 深查结论也要能选、能复制：结论块（.khin-ai-*）此前
     * 全继承外壳的 user-select:none，用户框选不到文字。这里与笔记正文同一口径放开文本选择；
     * 只有徽标（.khin-ai-badge）与折叠按钮保持不可选，免得拖选时点到它们。 */
    .khin-item-note, .khin-item-tags, .khin-item-kw, .khin-item-adj, .kh-table,
    .kh-auto-kids, .kh-auto-kids .kh-auto-list, .kh-auto-kids .kh-auto-line, .kh-auto-kids .kh-auto-v,
    .kh-verify-card, .kh-verify-card .kh-vc-body,
    .khin-tag-list-h, .khin-tag-item,
    .khin-ai, .khin-ai-main, .khin-ai-hd, .khin-ai-hdt, .khin-ai-txt, .khin-ai-why2,
    .khin-ai-tag, .khin-ai-line {
      user-select: text; -webkit-user-select: text;
    }
    .khin-ai-badge, .khin-ai-more { user-select: none; -webkit-user-select: none; }
    .kh-verify-card button, .kh-verify-card .kh-vc-head, .kh-vc-head * { user-select: none; -webkit-user-select: none; }
    /* 卡片抬头只负责展开/收起：命中词块、标签、空白处一律不可选中文字，
     * 快速连点（双击/三击）也不会触发浏览器扩选到卡片正文。 */
    .khin-item-head, .khin-item-head * { user-select: none; -webkit-user-select: none; }
    .khin-item-note ::selection, .kh-table ::selection, .khin-ai ::selection { background: #a6d3ff; color: inherit; }
    .kh-verify-card ::selection { background: #a6d3ff; color: inherit; }
    /* 重要笔记正文：**必须保留换行**（旧版 v1.8.3 教训；Markdown 渲染会在行间产生 \\n 文本节点）
     * 字号走 CSS 变量（2026-10-09 用户裁决：默认比上一版再小一号，并在设置页可配）。
     * 变量由 panel.render() 从 config.importantNote.fontSize 写到 host 上（同 --kh-img-size 手法）。 */
    .khin-item-note {
      font-size: var(--kh-note-fs, 11px); line-height: 1.45; color: #333;
      white-space: pre-line; word-break: break-word; overflow-wrap: anywhere;
    }
    .khin-item-note a { color: #1a73e8; text-decoration: none; }
    .khin-item-note a:hover { text-decoration: underline; }
    .khin-item-note b, .khin-item-note strong { font-weight: 600; color: #1f2937; }
    /* 图片样式只服务 .khin-item-note：旧的 .khin-item-body / .khin-empty 等正文与空态
     * 规则都已无引用并被清理，面板里不要再引入另一套正文容器。 */
    .khin-item-note img {
      max-width: var(--kh-img-size, 70px); max-height: var(--kh-img-size, 70px);
      width: auto; height: auto;          /* 等比缩放，**不裁剪** */
      border-radius: 4px; margin: 4px 8px 4px 0;
      display: inline-block; vertical-align: middle; cursor: pointer;
    }
    .khin-item-note img:hover { opacity: .92; }
    /* 右键识别的图都挤在**同一个单元格**里（用户 m03971）：横向排、图多了自动折行仍不换格。
     * 图本身的尺寸/圆角沿用上面 .khin-item-note img，这里只负责排布。 */
    .khin-ctx-cell { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 2px 0; }
    /* 解码前 img 是 0×0，flex 行里会被挤成一条细缝（真机截图抓到过：缩略图只剩 10px 宽）。
     * 宽度先按 --kh-img-size 占位，高度等图解码后自己长 —— 仍然等比、不裁剪。 */
    .khin-ctx-cell img { width: var(--kh-img-size, 70px); height: auto; min-height: 20px; }
    /* 【2.0.2.7 用户 m00292】卡片里被 OCR 命中的图铺一层红框（用户原话："命中的话给命中的图片
     * 加一层红色边框"）—— 这是"这张图里有你要的词"的唯一视觉提示（2.0.2.15 起也是**唯一**的图片
     * 命中显示面：底部那个「🖼 图片」分区已随右键识别折进主模块一并删除）。
     * 用 outline 而不是 border：outline 不参与布局，图不会被挤动一格（点开大图还能看原文里标出来的词）。 */
    /* 【2.0.19.10 · 用户 m06263】三态框的落点不止 img：勾了「#占」时图是
     * span.khin-imgph[data-khimg]，同一个落点必须一样有框（选择器不再限定 img）。 */
    .khin-item-note .khin-imghit { outline: 2px solid #ef4444; outline-offset: 1px; }
    /* 【2.0.23.33 · 用户口径】未配置比对且未命中的「中性灰实线」：没有风险信号，但不能判为安全；
       与识别失败的灰虚线（读不出字、无法判定）区分。 */
    .khin-item-note .khin-imgneutral { outline: 2px solid #94a3b8; outline-offset: 1px; }
    /* 【2.0.6.1 需求⑧】图片 OCR 边框三态（用户原话：识别中蓝、命中红、没命中绿）。
     * 仍是 outline（不参与布局、不挤动图）：蓝=排队/识别中，绿=已识别但没命中（含识别失败，
     * 失败原因走 title，不另占一态）。 */
    .khin-item-note .khin-imgbusy { outline: 2px solid #3b82f6; outline-offset: 1px; }
    .khin-item-note .khin-imgmiss { outline: 2px solid #22c55e; outline-offset: 1px; }
    /* 【2.0.16.2 · 用户 m18606】识别**失败**不能借用绿框（用户原话：「ocr检测失败，不应该标绿框。
     * 会造成理解错误」）。绿框=「读完了、词不在图上」，失败=「根本没读出字」——两者混在一起会让人
     * 以为词确实不存在。失败单列一态：灰色虚线，既不像红框那样暗示命中，也不像绿框那样暗示查过了。 */
    .khin-item-note .khin-imgfail { outline: 2px dashed #9ca3af; outline-offset: 1px; }
    /* 【2.0.6.5 需求②】PDF 占位：不展示源文件，只留一枚可点开的痕迹。
     * 三态与图片一致（蓝=正在读 / 红=命中 / 绿=读完没命中），配色也沿用同一组
     * （用户口径：「识别时蓝色框，无命中绿色框，命中时增加红框」）。 */
    .khin-pdf {
      /* 【2.0.19.1 · m01400 第 2 条 A】占位牌收窄：原来 1px 7px + 字距 .4px 在表格里仍显宽，
       * 用户要"PDF 占位符缩小宽度"。改成贴着字，三态边框还在（状态判读不受影响）。 */
      /* 【2.0.19.9 · 用户 m05814】再收窄一档：两边内边距减半、字号降 1px、字距归零，
         牌面仍写 PDF（三态边框与命中判读靠它，不能缩成图标）。 */
      display: inline-block; vertical-align: middle; margin: 2px 3px 2px 0;
      padding: 0 3px; border-radius: 3px; cursor: pointer; user-select: none;
      font-size: 9px; font-weight: 700; letter-spacing: 0; line-height: 13px;
      color: #475569; background: #eef2f7; box-shadow: inset 0 0 0 2px #cbd5e1;
      white-space: nowrap;
    }
    .khin-pdf:hover { background: #e3e9f2; }
    /* 【2.0.19.1 · m01400 第 3 条】「图片按占位展示」的小牌：比缩略图省地方得多，
     * 但保留可点（点开仍是完整大图 + 全文栏），文件名放不下时省略号收尾。 */
    .khin-imgph {
      /* 【2.0.19.9 · 用户 m05814】只留一个图标，牌面宽度按 1 个字算：文件名不再写在牌上
         （改放 title 与 data-khimg-name，悬停/灯箱照样能看到），图多时卡片也不再被撑宽。 */
      display: inline-block; vertical-align: middle; margin: 2px 3px 2px 0;
      padding: 0 2px; border-radius: 3px; cursor: pointer; user-select: none;
      font-size: 10px; line-height: 16px; color: #475569;
      background: #f1f5f9; box-shadow: inset 0 0 0 1px #cbd5e1;
    }
    /* 图标画在伪元素上：元素自身的 textContent 必须为空（见 fetch.js imgToPlaceholder 的说明），
       否则图标会被读值/比对链当成字段值。2.0.21.3 起用 SVG mask，不再用 emoji。 */
    .khin-imgph::before {
      content: ''; display: inline-block; width: 12px; height: 12px;
      vertical-align: -2px; background: #475569;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='16' rx='2'/%3E%3Ccircle cx='9' cy='10' r='1.5'/%3E%3Cpath d='m4 18 5-5 4 4 3-3 4 4'/%3E%3C/svg%3E") center / contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='16' rx='2'/%3E%3Ccircle cx='9' cy='10' r='1.5'/%3E%3Cpath d='m4 18 5-5 4 4 3-3 4 4'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    .khin-imgph:hover { background: #e3e9f2; }
    /* 【2.0.14.6 · m13311】先占位、后认领：地址还没抓回来时是这张灰牌（不参与红/绿判定） */
    .khin-pdf.khin-pdf-pending { box-shadow: inset 0 0 0 2px #94a3b8; color: #64748b; }
    .khin-pdf.khin-pdfbusy { box-shadow: inset 0 0 0 2px #3b82f6; color: #1d4ed8; }
    .khin-pdf.khin-pdfmiss { box-shadow: inset 0 0 0 2px #22c55e; color: #15803d; }
    .khin-pdf.khin-pdfneutral { box-shadow: inset 0 0 0 2px #94a3b8; color: #475569; }
    .khin-pdf.khin-pdfhit { box-shadow: inset 0 0 0 2px #ef4444; color: #b91c1c; }
    /* 【2.0.16.2 · 用户 m18606】PDF 的「读失败」同样不许借用绿框，单列灰虚线一态。 */
    .khin-pdf.khin-pdffail { box-shadow: inset 0 0 0 2px #9ca3af; color: #4b5563; border: 1px dashed #9ca3af; }
    /* 抓取后续字段渲染的多行表格：**所有**单元格保留换行（v1.8.3）
     * 宽度（2026-12-14 用户新口径，取代 v1.99.99.11 的按内容收缩）：
     *   卡片里的表格自动填满卡片可用宽度，不再留下右侧大片空白。
     *   width:100% + max-width:100% = 短表也铺满，长内容在格内换行、不溢出。
     *   标题格是否封顶由 fitLabelCaps 按「真实标题在整表里有没有被裁」逐表决定。 */
    .kh-table { border-collapse: collapse; margin-top: 4px; width: 100%; max-width: 100%; }
    .kh-table td {
      border: 1px solid #d3dae3; padding: 3px 8px; font-size: var(--kh-note-fs, 11px); line-height: 1.5;
      /* 【2026-12-23 · 用户口径】内容格固定白底黑字，不随自定义卡片底色改变；
         自定义底色会把卡片墨色切成白字，若值格继续继承 --nw-ink-2 就会白字压白底。 */
      background: #fff; color: #1f2c2b; text-align: left; vertical-align: middle;
      white-space: pre-line; word-break: break-word;
    }
    /* 抓取表格没有表头行：**只有**字段 label 格上色（它是左列列标题，右侧全是它的内容）。
       绝不能按"首行当表头"着色 —— 那会把「基本信息 / 驳回字段：X / 32位包:」也标成行标题。 */
    .kh-table .kh-table-label {
      background: var(--kh-brand-soft, #eaf1fb); font-weight: 600; color: var(--kh-text, #1f2937);
      /* 【2.0.21.1】320px 默认宽下，自动布局会把 4 字字段名压成每行 1 字；
         字段名按整词不折行（keep-all，不是 nowrap —— 单元格仍须允许换行），
         把压缩让给右侧值列（值列本来就可换行）。 */
      word-break: keep-all; width: var(--kh-lbt-cellw, 6.5em);
    }
    /* 【2.0.8.8 需求②】隐私政策行的小徽标：「名」=主标题、「开」=开发者，看它们在不在这段
     * 隐私政策正文里（用户原话：「在标题单元格插入“名”，“开”的小图标」）。
     * 行底色（全中=浅绿、有缺=浅黄）由 JS 用 KH.Compare.COLOR_OK / COLOR_BAD **内联**写入，
     * 色值只留一份；这里只负责徽标形状与命中/未命中的深浅。
     * 【2.0.10 需求④】必须是**绝对定位**：以前是 inline-block，插进标题格就把那格的
     * 最小内容宽度撑大 → 表格自动布局重算 → 内容格宽度变 → 裁一行的判定反复翻转，
     * 悬窗/贴边模式看着就是在闪、像要展开（用户点名的正是这两个小标）。绝对定位不参与排版。 */
    /* 【2.0.10.2 用户】小标改成**横排、浮在标题文字上面**：整组塞进一个绝对定位的容器，
     * 从右往左依次排开；容器不占父格排版宽度，所以既不会把标题格撑宽（→ 裁切判据来回翻），
     * 也不会把标题文字挤到换行 —— 需要时它就直接压在文字尾部。 */
    .kh-table .kh-table-label { position: relative; }
    .kh-table .kh-policy-flags {
      position: absolute; right: 3px; top: 50%; transform: translateY(-50%);
      display: inline-flex; align-items: center; gap: 2px; z-index: 2;
    }
    .kh-policy-flag {
      position: static; padding: 0 3px; border-radius: 3px;
      font-size: 10px; line-height: 14px; font-weight: 600;
      background: #e2e8f0; color: #475569;
    }
    .kh-policy-flag.is-hit { background: #2e7d32; color: #fff; }
    .kh-policy-flag.is-miss { background: #b45309; color: #fff; }
    /* 【2026-12-15 · 用户 m04077 ③ + m04451】行内判定标识全部取消（一致/不一致/待确认/未查明/超时/待配置）：
     * 结论仍在 tr[data-kh-verdict] 与单元格底色里，中文详情统一走悬停 title（setCheckTip）。
     * 新渲染不创建 .kh-verdict，也不加 .kh-verdict-host 右侧留白；旧节点由 setVerdictMark 就地摘除，
     * 不再保留任何给旧徽标用的样式。 */
    /* 字段标题格里的文本（= 设置「抓取字段」里填的那个名字）**不必整段展示**，省下的宽度留给内容。
     * 用户 2026-10-11 原话："抓取字段的标题内容可以不完整展示…实际抓取到的内容展示还是需要完整展示的，节省宽度"。
     * 做法：标题文本包一层 .kh-lbt（见下方 noteFragment 的补包裹），**宽度上限 + 单行裁切**，
     * 内容格（值）**一律不截断** —— 让位的是标题，不是抓取到的内容；全文仍挂在 title 上，悬停即读回。
     * 上限写成一个变量，现场觉得太窄/太宽只改这一处。
     * 三条被真机实测淘汰的写法（改回去会红，别试）：
     * ① 「white-space:nowrap」+「text-overflow:ellipsis」（观感最好）：nowrap 把这一列的**最小内容宽度**抬到标题
     *    全文，auto 布局的表格再也压不下去 —— 真机实测表宽 185px > 容器 178px，既有用例「表格宽度按内容
     *    收缩」当场变红；「overflow:hidden」不改固有尺寸，救不回来。
     * ② 「-webkit-line-clamp:1」（含 -webkit-inline-box / -webkit-box）：Chromium 把计算 display 归一到
     *    inline-block / flow-root，**line-clamp 在表格里不生效**（真机 5 个行盒、内容照旧换行堆叠）；而且
     *    被省略的部分仍计进 scrollHeight，拿 scrollHeight 判「裁在一行」也会误判。
     * ③ 块级「display:block」：块盒会让 innerText 在格末多一个换行，「字段名与它第一个值在同一行」的既有口径
     *    （真机值行数 5 那条用例）被算成 6 行 —— 视觉没变、文本口径变了。
     * 结论：inline 档盒子（不抬最小宽度、不加换行）+ max-width 设上限 + max-height 裁到一行。 */
    .kh-table .kh-table-label .kh-lbt {
      display: inline-block; max-width: var(--kh-lbt-maxw, 8em); max-height: 1.5em;
      white-space: var(--kh-lbt-ws, normal);
      overflow: hidden; vertical-align: bottom;
    }
    /* 【2.0.8.8 需求④】内容格「不完整展示」（抓取字段后缀写一个波浪号）：折成 3 行，悬停 title 读全文。
     * 必须多包一层块级 div —— 真机实测直接对 td 用 -webkit-line-clamp 会被 Chromium 归一到
     * table-cell，clamp 不生效（同上一条注释里被淘汰的写法②）。值本身一个字不改，只裁显示。 */
    .kh-table td.kh-val-clip { vertical-align: top; }
    /* 【2.0.8.12 需求②】截断口径从「折 3 行」改成「**只显示一行**」：用户实测原口径下，
     *  两三行的值本来就整段显示出来了，看着像"省略没生效"。现在固定一行 + 末尾省略号，
     *  悬停 title 读全文（值本身一个字不改，抄走/进表都还是全文）。 */
    .kh-table .kh-val-box {
      display: block;
      white-space: pre-line; word-break: break-word; cursor: help;
    }
    /* 【2.0.8.13 需求①】省略口径改成**自适应**：一行的放不下才收。
     *  2.0.8.12 固定 clamp 1，短值也被切掉尾巴（用户反馈"够短的也省略了"）。
     *  现在默认整段显示，只有脚本量出「超出一行」才加 .kh-val-tight 收成一行 + 省略号。
     *  量高度前必须先移除 .kh-val-tight，否则 scrollHeight 是被裁过的，永远判成"放得下"。 */
    .kh-table .kh-val-box.kh-val-tight {
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1;
      overflow: hidden; text-overflow: ellipsis;
    }
    /* 【2026-12-14 用户口径】复制不再叠按钮（按钮会盖住窄格里的值）：
     * 直接点值本身复制完整值（data-khfull 优先），不用先悬停找复制入口。
     * 键盘可用 Enter / 空格触发；可点区域带 data-kh-clickcopy，反馈只用单元格底色闪一下，不新增任何遮挡层。 */
    .kh-table td.kh-val-copy-host,
    .kh-table .kh-val-box[data-kh-clickcopy="1"],
    .kh-table .kh-auto-v[data-kh-clickcopy="1"] { cursor: copy; }
    .kh-table .kh-val-box[data-kh-clickcopy="1"],
    .kh-table .kh-auto-v[data-kh-clickcopy="1"] { border-radius: 3px; transition: background-color .12s ease, box-shadow .12s ease; }
    .kh-table td.kh-val-copy-host:hover,
    .kh-table .kh-val-box[data-kh-clickcopy="1"]:hover,
    .kh-table .kh-auto-v[data-kh-clickcopy="1"]:hover { background-color: var(--kh-brand-soft, #eaf1fb); }
    .kh-table td[data-kh-copied="1"],
    .kh-table .kh-val-box[data-kh-copied="1"],
    .kh-table .kh-auto-v[data-kh-copied="1"] {
      background-color: #eefbf1; box-shadow: inset 0 0 0 1px #cfe8d3;
    }
    /* 【2026-12-15 · 用户 m05383 需求⑤】复制回执回到被点的值本身，不再挂在页面底部。
     * 值区域短暂变成同位置的柔和回执层（不占新布局、不挡别的内容、不改变复制值本身）：
     * ✓ 已复制用浅绿，失败用浅红 + ! 原因；文字由 JS 从 OcrCopy.VIEW 真源写进 data 属性。
     * 绝对定位的伪元素不进 textContent，读屏/再次复制拿到的仍是原始值。 */
    .kh-table td[data-kh-copied="1"], .kh-table td[data-kh-copy-failed="1"],
    .kh-table .kh-val-box[data-kh-copied="1"], .kh-table .kh-val-box[data-kh-copy-failed="1"],
    .kh-table .kh-auto-v[data-kh-copied="1"], .kh-table .kh-auto-v[data-kh-copy-failed="1"] {
      position: relative;
    }
    .kh-table td[data-kh-copied="1"],
    .kh-table .kh-val-box[data-kh-copied="1"],
    .kh-table .kh-auto-v[data-kh-copied="1"] {
      background-color: #eefbf1; box-shadow: inset 0 0 0 1px #cfe8d3;
    }
    .kh-table td[data-kh-copy-failed="1"],
    .kh-table .kh-val-box[data-kh-copy-failed="1"],
    .kh-table .kh-auto-v[data-kh-copy-failed="1"] {
      background-color: #fff3f1; box-shadow: inset 0 0 0 1px #f3c4be;
    }
    .kh-table td[data-kh-copied="1"]::after, .kh-table td[data-kh-copy-failed="1"]::after,
    .kh-table .kh-val-box[data-kh-copied="1"]::after, .kh-table .kh-val-box[data-kh-copy-failed="1"]::after,
    .kh-table .kh-auto-v[data-kh-copied="1"]::after, .kh-table .kh-auto-v[data-kh-copy-failed="1"]::after {
      content: attr(data-kh-copy-text); position: absolute; inset: 0; z-index: 1;
      display: flex; align-items: center; justify-content: center;
      padding: 0 3px; border-radius: 3px; pointer-events: none;
      font-size: 11px; font-weight: 600; line-height: 16px; letter-spacing: .02em; white-space: nowrap;
      color: #16794a; background: rgba(238, 251, 241, .965);
      animation: kh-copy-in .14s ease-out both;
    }
    .kh-table td[data-kh-copy-failed="1"]::after,
    .kh-table .kh-val-box[data-kh-copy-failed="1"]::after,
    .kh-table .kh-auto-v[data-kh-copy-failed="1"]::after {
      color: #b42318; background: rgba(255, 243, 241, .97);
    }
    @keyframes kh-copy-in { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) {
      .kh-table [data-kh-copied="1"]::after, .kh-table [data-kh-copy-failed="1"]::after { animation: none; }
    }
    /* 【2.0.8.12 需求①】抓取字段做成链接时的样式：跟正文同字号，只加下划线暗示可点。 */
    .kh-table .kh-val-link { color: #1a73e8; text-decoration: underline; text-underline-offset: 2px; }
    .kh-table .kh-val-link:hover { color: #0b57d0; }
    /* 【2.0.16.6】可疑值徽标（⚠）：跟着值一起排在格子里，不改原文、不改判定；
     * 悬停 title 说明为什么值得人工看一眼（文案来自 ocr-copy.js 的 imgSuspectTip）。 */
    .kh-table .kh-val-suspect {
      display: inline-block; margin-left: 4px; padding: 0 3px; border-radius: 3px;
      font-size: 10px; line-height: 14px; font-weight: 600; vertical-align: 1px;
      background: #fef3c7; color: #92400e; cursor: help;
    }
    :host([data-kh-theme="dark"]) .kh-table .kh-val-suspect { background: #4a3a12; color: #f2d28a; }
    /* 【2.0.6.1 需求⑥】同值字段合并后的抬头：只写最短那个名字，后面跟一个「共 N 个」的小标，
     * 点开（原生 details 元素，无需 JS）列出全部字段名。老笔记里没有它，就照旧只显示 .kh-lbt。 */
    /* 2026-12-16：合并行标题整格就是 <summary>（最短名 + 数量胶囊）。点标题任意位置展开/收起；
     * 胶囊 flex:none + nowrap 永远不换行，长标题由 .kh-lbt 自己省略，不再挤压数量。 */
    /* 【2026-12-24 · 需求⑥】合并字段名改成「最短名 + 上标数量」，点击标题单元格里的标题本身
       由 JS 在 ShadowRoot 顶层 portal 展开全部字段名；.kh-table-all 只作数据源保留（隐藏）。 */
    .kh-table .kh-lbt.kh-merge-title { cursor: pointer; }
    .kh-table .kh-lbt.kh-merge-title:hover { text-decoration: underline; text-decoration-color: var(--kh-brand-soft, #c9b48a); text-underline-offset: 2px; }
    .kh-table .kh-table-label .kh-table-all { display: none !important; }
    /* 表格合并字段名下拉（挂在 ShadowRoot 顶层的 portal）：纸墨主题、最高层、不裁切。 */
    .kh-table-menu {
      position: fixed; z-index: 2147483646; box-sizing: border-box; left: 0; top: 0;
      display: flex; flex-direction: column; gap: 1px; margin: 0; padding: 5px 6px;
      overflow-x: hidden; overflow-y: auto; text-align: left;
      border: 1px solid var(--nw-line-2, #e9dfce); border-radius: 10px;
      background: var(--nw-paper-2, #fff); box-shadow: var(--nw-shadow, 0 8px 28px rgba(0,0,0,.18));
      color: var(--nw-ink-2, #1f353d); font-family: inherit; font-size: 11px; line-height: 1.5; font-weight: 400;
    }
    .kh-table-menu-item {
      padding: 3px 6px; border-radius: 6px; white-space: normal; word-break: break-word;
      overflow-wrap: anywhere; user-select: text; -webkit-user-select: text;
    }
    .kh-table-menu-item:hover { background: var(--nw-inset, #eef2f6); }
    /* 【2.0.2.17 需求①】字段名格不再带后缀（#图3 / @2 / ! / ^锚文本 / %4 都留在设置页）⇒
       原来给徽标用的那层样式只剩右键「截图」卡的状态小字（识别中…／识别失败）还在用，
       所以把它改名成它真正的用途，免得以后有人以为字段名还带徽标。 */
    .kh-table .khin-ctxstate {
      margin-left: 4px; font-weight: 400; font-size: 9px; line-height: 1.5;
      color: var(--kh-text-3, #94a3b8); white-space: nowrap;
    }
    /* 【2.0.11 · T1】右键卡里的候选行：虚线左边、浅底小标，一眼看出「这是认出来的，还没固定」。 */
    .kh-table .khin-ghost-row > td { border-top: 1px dashed #c7d2fe; background: #f5f7ff; }
    .kh-table .khin-ghost-row > td.kh-table-label { box-shadow: inset 3px 0 0 #818cf8; }
    .khin-ghost-val { font-weight: 600; }
    .khin-ghost-tag { display: block; margin-top: 2px; font-size: 10px; line-height: 1.5; color: #4338ca; }
    .khin-ghost-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .khin-ghost-fix {
      font: inherit; font-size: 12px; line-height: 18px; padding: 0 8px; cursor: pointer;
      border: 1px dashed #818cf8; border-radius: 4px; background: #eef2ff; color: #3730a3;
    }
    .khin-ghost-fix:hover { background: #e0e7ff; }
    .khin-ghost-fix:disabled { cursor: default; opacity: .8; }
    .khin-ghost-none { margin-top: 6px; font-size: 12px; line-height: 1.5; color: #64748b; }
  `;

  /* 2.0.24.1 · 「甲·书衣案头」重要笔记悬窗只读皮肤。
   * 覆盖顺序固定在业务样式之后：只换纸墨、圆角、描边、阴影与状态配色；
   * 320px 面板宽、左上定位、拖拽、折叠、分页与 AI/核验的数据流一律沿用原实现。 */
  const PAPER_STYLE = `
    .khin-wrap {
      --nw-paper: #fbf6ec;
      /* 【2026-12-23】卡片纸面与面板/标题格同一张纸：标题格透明，只露出卡片自己的纸纹。 */
      --nw-paper-2: #fbf6ec;
      --nw-inset: #f2e9d8;
      --nw-ink: #101820;
      --nw-ink-2: #18242b;
      --nw-muted: #36454a;
      /* 【2026-12-23】抬头文字/按钮独立墨色：自定义红底等中间亮度底色会把卡片正文墨色切白，
       * 但标题和抬头必须保持深色字（用户口径：字体黑色，不随底色变白）。 */
      --nw-head-ink: var(--nw-ink);
      --nw-head-icon: var(--nw-brass);
      --nw-head-btn: var(--nw-muted);
      --nw-head-btn-hover: var(--nw-ink);
      /* 【2026-12-24 · 晨光书签 A】只给卡片抬头标题这一枚小书签用的固定色板：
       * 白天与红底自定义卡都是暖象牙底+深墨黑字；夜晚在下面的暗色块里换成靛青墨底+米白字。
       * 这些变量不被 applyCardBg 的卡片色板覆盖，抬头其它区域与卡片内文仍走原来的 --nw-*。 */
      --nw-title-ink: #241b12;
      --nw-title-bg: linear-gradient(180deg, #fff9e9 0%, #f4e4c4 100%);
      --nw-title-bg-hover: linear-gradient(180deg, #fffdf4 0%, #f7eacb 100%);
      --nw-title-border: #caaa74;
      --nw-title-spine: #b6884a;
      --nw-title-border-hover: #b48544;
      --nw-title-spine-hover: #9f6d31;
      --nw-title-shadow: inset 0 1px 0 rgba(255, 255, 255, .78), 0 1px 2px rgba(84, 56, 21, .18);
      --nw-title-shadow-hover: inset 0 1px 0 #fff, 0 2px 5px rgba(107, 70, 25, .24);
      --nw-title-icon: #996a31;
      --nw-title-sup: #9a5d26;
      --nw-title-underline: #b48544;
      --nw-line: #d9cdb6;
      --nw-line-2: #e9dfce;
      --nw-indigo: #234b59;
      --nw-indigo-2: #193b47;
      --nw-on-accent: #fbf5e8;
      --nw-brass: #b38a4e;
      --nw-brass-bg: #f4e4c4;
      --nw-brass-ink: #694914;
      --nw-brass-line: #d6b77e;
      --nw-ok: #1b6349;
      --nw-ok-bg: #c6e8cf;
      --nw-ok-line: #86c79c;
      --nw-warn: #835114;
      --nw-warn-bg: #fbe8bb;
      --nw-warn-line: #d7b36b;
      --nw-bad: #8a351c;
      --nw-bad-bg: #f8c9b3;
      --nw-bad-line: #e6a086;
      --nw-unknown: #6b4f0f;
      --nw-unknown-bg: #fbf0bd;
      --nw-unknown-line: #d9c06d;
      --nw-wait: #365c92;
      --nw-wait-bg: #e7eef8;
      --nw-wait-line: #b4c8e2;
      --nw-idle: #62594e;
      --nw-idle-bg: #eee7da;
      --nw-idle-line: #d8cdbb;
      --nw-mark-bg: #f6dda2;
      --nw-shadow: 0 18px 42px rgba(69, 48, 20, .18), 0 2px 7px rgba(69, 48, 20, .10);
      --nw-card-shadow: 0 1px 0 rgba(255,255,255,.8) inset, 0 1px 2px rgba(73,52,23,.05);
      --nw-active-bg: var(--nw-indigo);
      --nw-active-ink: var(--nw-on-accent);
      /* 内容子模块（抓取进表的自动识别/二维码等）的独立内容面色：
         浅色恒为白底深字，不跟卡片自定义底色或纸面内嵌色走。 */
      --nw-content-bg: #fbf6ec;
      --nw-content-ink: #1f2c2b;
      --nw-content-accent: #946a30;
      --nw-content-line: #d7e4f4;
      --nw-label-ink: var(--nw-ink);
      /* 一张纸两种用途：白天卡片/内容都用浅黄纸纹；夜晚卡片留暖纸黑字，只有内容面切成深色纸纹。 */
      --nw-grain: rgba(123, 92, 48, .052);
      --nw-paper-grain: var(--nw-grain);
      --nw-content-grain: var(--nw-grain);
      --nw-paper-texture:
        repeating-linear-gradient(0deg, transparent 0 2px, var(--nw-paper-grain) 2px 3px),
        linear-gradient(155deg, rgba(255,255,255,.15), transparent 40%);
      --nw-content-texture:
        repeating-linear-gradient(0deg, transparent 0 2px, var(--nw-content-grain) 2px 3px),
        linear-gradient(155deg, rgba(255,255,255,.15), transparent 40%);
      --nw-content-hover: rgba(16,24,32,.055);
      --nw-content-link: #1a73e8;
      /* 【2026-12-23 · 书衣案头】悬窗外壳与页签沿用设置页/弹窗的「靛青书布 + 灯金 + 暖米纸」设计语言：
         外壳只负责装帧与导航，卡片仍保留用户确认的暖纸底与三态结论色。 */
      --nw-shell-top: #f8f4eb;
      --nw-shell-base: #eee9df;
      --nw-shell-bottom: #e6e5de;
      --nw-shell-glow: rgba(177, 209, 211, .34);
      --nw-shell-grain: rgba(44, 91, 112, .032);
      --nw-shell-line: rgba(53, 88, 105, .26);
      --nw-shell-shadow:
        0 22px 46px rgba(44, 60, 68, .18), 0 4px 12px rgba(44, 60, 68, .08),
        inset 0 1px 0 rgba(255, 255, 255, .85);
      --nw-head-top: #2d4f61;
      --nw-head-mid: #1e3647;
      --nw-head-bottom: #162b39;
      --nw-head-glow: rgba(229, 194, 132, .25);
      --nw-head-grain: rgba(255, 255, 255, .035);
      --nw-head-ink-on: #fbf4e4;
      --nw-head-sub-on: #d4c3a4;
      --nw-head-line: rgba(225, 189, 125, .46);
      --nw-head-watermark: rgba(251, 244, 228, .06);
      --nw-gold-tile-top: #f4dfb1;
      --nw-gold-tile-bottom: #d4ac68;
      --nw-gold-tile-ink: #203a4a;
      --nw-gold-tile-shadow:
        inset 0 1px 0 rgba(255, 255, 255, .58), 0 4px 10px rgba(8, 25, 36, .30);
      --nw-spine: #d3b075;
      --nw-pill-bg: linear-gradient(135deg, #356579 0%, #20475a 100%);
      --nw-pill-line: #1c3d4e;
      --nw-pill-shadow:
        0 3px 7px rgba(31, 64, 83, .24), inset 0 1px 0 rgba(255, 255, 255, .18);
    }
    :host([data-kh-theme="dark"]) .khin-wrap {
      /* 【2026-12-23 · 用户口径】夜晚默认卡＝灯下暖纸黑字；内容格/抓取子模块＝深色纸纹白字。 */
      --nw-paper: #eadfc8;
      --nw-paper-2: #eadfc8;
      --nw-inset: #dbcdb2;
      --nw-ink: #0c1114;
      --nw-ink-2: #121a1e;
      --nw-muted: #343c3e;
      --nw-head-ink: #090d10;
      --nw-head-icon: #6c5122;
      --nw-head-btn: #30393c;
      --nw-head-btn-hover: #090d10;
      /* 【2026-12-24 · 晨光书签 A】夜晚才换成靛青墨底+米白字；红底卡在白天主题下仍用浅色签底深墨字。 */
      --nw-title-ink: #fff4df;
      --nw-title-bg: linear-gradient(180deg, #2e4655 0%, #1e3442 100%);
      --nw-title-bg-hover: linear-gradient(180deg, #365160 0%, #243e4d 100%);
      --nw-title-border: #8e7b58;
      --nw-title-spine: #d5b06b;
      --nw-title-border-hover: #c2a573;
      --nw-title-spine-hover: #e1c17f;
      --nw-title-shadow: inset 0 1px 0 rgba(255, 255, 255, .11), 0 1px 3px rgba(17, 12, 7, .34);
      --nw-title-shadow-hover: inset 0 1px 0 rgba(255, 255, 255, .14), 0 2px 5px rgba(17, 12, 7, .4);
      --nw-title-icon: #e2bd78;
      --nw-title-sup: #e6c789;
      --nw-title-underline: #e1c17f;
      --nw-line: #b9a98b;
      --nw-line-2: #cfc0a5;
      --nw-indigo: #1a4350;
      --nw-indigo-2: #12333e;
      --nw-on-accent: #fbf5e8;
      --nw-brass: #7b5a25;
      --nw-brass-bg: #dcc79d;
      --nw-brass-ink: #3f2a0d;
      --nw-brass-line: #a98a53;
      --nw-ok: #1b6349;
      --nw-ok-bg: #c6e8cf;
      --nw-ok-line: #86c79c;
      --nw-warn: #835114;
      --nw-warn-bg: #fbe8bb;
      --nw-warn-line: #d7b36b;
      --nw-bad: #8a351c;
      --nw-bad-bg: #f8c9b3;
      --nw-bad-line: #e6a086;
      --nw-unknown: #6b4f0f;
      --nw-unknown-bg: #fbf0bd;
      --nw-unknown-line: #d9c06d;
      --nw-wait: #365c92;
      --nw-wait-bg: #e7eef8;
      --nw-wait-line: #b4c8e2;
      --nw-idle: #5b5143;
      --nw-idle-bg: #ded2bc;
      --nw-idle-line: #c4b699;
      --nw-mark-bg: #f0d58e;
      --nw-shadow: 0 22px 50px rgba(0, 0, 0, .42), 0 2px 7px rgba(0, 0, 0, .24);
      --nw-card-shadow: 0 1px 0 rgba(255,255,255,.34) inset, 0 1px 2px rgba(30,20,5,.12);
      --nw-active-bg: #1a4350;
      --nw-active-ink: #fbf5e8;
      --nw-content-bg: #111c23;
      --nw-content-ink: #fbf8f0;
      --nw-content-accent: #e3bf7c;
      --nw-content-line: #35474f;
      --nw-content-hover: rgba(255,255,255,.085);
      --nw-content-link: #9bd6ef;
      /* 夜晚：暖纸内容卡置于更深一档的暖米色书衣外壳上，靛青抬头与灯金徽章不变。 */
      --nw-shell-top: #d9cab0;
      --nw-shell-base: #cfbea4;
      --nw-shell-bottom: #c7b596;
      --nw-shell-glow: rgba(246, 225, 183, .28);
      --nw-shell-grain: rgba(73, 54, 30, .048);
      --nw-shell-line: rgba(74, 58, 36, .36);
      --nw-shell-shadow:
        0 24px 52px rgba(0, 0, 0, .46), 0 3px 9px rgba(0, 0, 0, .22),
        inset 0 1px 0 rgba(255, 246, 224, .44);
      --nw-head-top: #294a5c;
      --nw-head-mid: #1a3344;
      --nw-head-bottom: #122634;
      --nw-head-glow: rgba(229, 194, 132, .22);
      --nw-head-ink-on: #fbf4e4;
      --nw-head-sub-on: #d4c3a4;
      --nw-head-line: rgba(225, 189, 125, .42);
      --nw-head-watermark: rgba(251, 244, 228, .055);
      --nw-spine: #d5ad68;
      --nw-pill-bg: linear-gradient(135deg, #356579 0%, #20475a 100%);
      --nw-pill-line: #1c3d4e;
      --nw-pill-shadow:
        0 3px 7px rgba(31, 64, 83, .24), inset 0 1px 0 rgba(255, 255, 255, .18);
      --nw-label-ink: #0c1114;
      --nw-grain: rgba(92, 72, 38, .075);
      --nw-paper-grain: rgba(92, 72, 38, .075);
      --nw-content-grain: rgba(255, 236, 191, .038);
      --nw-paper-texture:
        repeating-linear-gradient(0deg, transparent 0 2px, var(--nw-paper-grain) 2px 3px),
        linear-gradient(155deg, rgba(255,255,255,.20), transparent 42%);
      --nw-content-texture:
        repeating-linear-gradient(0deg, transparent 0 2px, var(--nw-content-grain) 2px 3px),
        linear-gradient(155deg, rgba(255,255,255,.045), transparent 42%);
      /* 旧暗色规则读 --khin-*；在夜晚皮肤里把这套旧名改映射到暖纸黑字，避免旧规则把面板/列表又刷回深蓝。 */
      --khin-bg: #eadfc8;
      --khin-bg-2: #eadfc8;
      --khin-card: #eadfc8;
      --khin-card-2: #eadfc8;
      --khin-border: #b9a98b;
      --khin-border-2: #cfc0a5;
      --khin-text: #0c1114;
      --khin-text-2: #121a1e;
      --khin-text-3: #343c3e;
      --khin-text-4: #343c3e;
      --khin-text-5: #52514b;
      --khin-brand: #1a4350;
      --khin-brand-2: #12333e;
      --khin-brand-deep: #1a4350;
      --khin-brand-soft: #dbcdb2;
      --khin-brand-on-soft: #0c1114;
      --khin-ink-on-solid: #fbf5e8;
      --khin-warn-ink: #7a4a12;
      --khin-danger-ink: #8a351c;
      --khin-danger-soft: #f3d3c3;
      --khin-note: #121a1e;
      --khin-table-label-bg: #dbcdb2;
      --khin-tab-on-border: #1a4350;
      --khin-avatar: #d8cbb2;
      --khin-bubble-me-border: #b59a68;
      --khin-chip-x-hover: #c9ba9f;
      --khin-err-bg: #f3d3c3;
      --khin-err-border: #c78972;
      --khin-stop-bg: #8a351c;
      --khin-danger-border: #c78972;
      --khin-mask: rgba(0, 0, 0, .35);
      --khin-hover-on-dark: rgba(16, 24, 32, .07);
      --kh-text: var(--khin-text);
      --kh-brand-soft: var(--khin-brand-soft);
    }
    .khin-wrap :focus-visible { outline-color: var(--nw-indigo); }
    .khin-panel {
      position: fixed;
      color: var(--nw-ink);
      background-color: var(--nw-shell-base);
      background-image:
        repeating-linear-gradient(112deg, transparent 0 9px, var(--nw-shell-grain) 10px, transparent 11px 20px),
        radial-gradient(125% 86% at 100% 0%, var(--nw-shell-glow), transparent 56%),
        linear-gradient(165deg, var(--nw-shell-top) 0%, var(--nw-shell-base) 54%, var(--nw-shell-bottom) 100%);
      border: 1px solid var(--nw-shell-line);
      border-radius: 18px;
      box-shadow: var(--nw-shell-shadow);
      overflow: hidden;
    }
    .khin-panel::before {
      content: ''; position: absolute; left: 0; right: 0; top: 0; height: 3px; z-index: 3;
      pointer-events: none;
      background: linear-gradient(90deg, #244b60 0 42%, #a9874f 42% 54%, #e6c98e 54% 100%);
    }
    /* 抬头 = 靛青书布封面：斜织纹 + 灯金暖光 + 淡水印，标题/徽章沿用弹窗的金属与奶油字。 */
    .khin-header {
      position: relative; overflow: hidden;
      background-color: var(--nw-head-mid);
      background-image:
        radial-gradient(120% 160% at 96% -20%, var(--nw-head-glow), transparent 46%),
        repeating-linear-gradient(118deg, transparent 0 7px, var(--nw-head-grain) 8px, transparent 9px 16px),
        linear-gradient(135deg, var(--nw-head-top) 0%, var(--nw-head-mid) 52%, var(--nw-head-bottom) 100%);
      border-bottom: 1px solid var(--nw-head-line);
      padding: 11px 12px 8px 13px; gap: 8px;
    }
    .khin-header::before {
      content: '記'; position: absolute; right: 44px; top: -8px; z-index: 0;
      color: var(--nw-head-watermark); pointer-events: none;
      font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif;
      font-size: 60px; font-weight: 700; line-height: 1; letter-spacing: 0;
    }
    .khin-header > * { position: relative; z-index: 1; }
    .khin-header-icon {
      width: 28px; height: 28px; flex: 0 0 28px; display: inline-grid; place-items: center;
      border: 1px solid rgba(255, 244, 220, .42); border-radius: 9px;
      color: var(--nw-gold-tile-ink);
      background: linear-gradient(145deg, var(--nw-gold-tile-top) 0%, var(--nw-gold-tile-bottom) 100%);
      box-shadow: var(--nw-gold-tile-shadow); font-size: 15px;
      transform: rotate(-2deg);
    }
    .khin-header-title {
      color: var(--nw-head-ink-on); font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif;
      font-size: 18px; font-weight: 700; letter-spacing: .09em;
      text-shadow: 0 1px 1px rgba(7, 21, 31, .35);
    }
    .khin-header-count {
      color: var(--nw-head-ink-on); background: rgba(244, 223, 177, .13); border: 1px solid var(--nw-head-line);
      border-radius: 999px; padding: 1px 8px; font-size: 11px; font-weight: 600; line-height: 17px;
      letter-spacing: .02em; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .10);
    }
    .khin-header-btn {
      color: var(--nw-head-sub-on); background: rgba(255, 255, 255, .055);
      border: 1px solid rgba(244, 223, 177, .22); border-radius: 999px; font-size: 11px;
      min-height: 23px; padding: 2px 8px; line-height: 17px;
      transition: background-color .16s ease, color .16s ease, border-color .16s ease;
    }
    .khin-header-btn:hover {
      color: #fff4dc; background: rgba(244, 223, 177, .16); border-color: rgba(244, 223, 177, .42);
    }
    .khin-tabs {
      padding: 9px 12px 5px; gap: 6px; border-bottom: 0; align-items: center;
      background: transparent;
    }
    .khin-tab {
      flex: 0 0 auto; min-height: 26px; padding: 3px 12px; border: 1px solid transparent !important; border-radius: 999px;
      background: transparent !important; box-shadow: none !important;
      color: var(--nw-ink-2); font-size: 12px; font-weight: 600; line-height: 18px; letter-spacing: .02em; position: relative;
      transition: background-color .16s ease, color .16s ease, box-shadow .16s ease;
    }
    .khin-tab:hover { color: var(--nw-ink); background: rgba(255, 255, 255, .52) !important; }
    .khin-tab.is-on, .khin-tab[aria-selected="true"] {
      color: #fbf6e9 !important; font-weight: 700;
      background: var(--nw-pill-bg) !important;
      border-color: var(--nw-pill-line) !important;
      box-shadow: var(--nw-pill-shadow) !important;
    }
    .khin-body { background: transparent; }
    .khin-pane { color: var(--nw-ink); }
    .khin-ptabs { padding: 8px 12px 4px; gap: 6px; margin: 0; background: transparent; }
    .khin-ptab {
      min-height: 24px; padding: 2px 10px; border-radius: 999px;
      color: #3c4a4f; background: rgba(255, 255, 255, .52); border: 1px solid rgba(53, 88, 105, .18); font-size: 12px;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, .6);
      transition: background-color .16s ease, color .16s ease, border-color .16s ease, box-shadow .16s ease;
    }
    .khin-ptab:hover { background: rgba(255, 255, 255, .82); border-color: rgba(53, 88, 105, .3); }
    .khin-ptab.is-on {
      color: #fbf6e9; background: var(--nw-pill-bg); border-color: var(--nw-pill-line); font-weight: 600;
      box-shadow: var(--nw-pill-shadow);
    }
    .khin-ptab-n { color: inherit; opacity: .78; }
    .khin-ocrprog { background: var(--nw-inset); color: var(--nw-ink-2); border-top: 1px solid var(--nw-line-2); }
    .khin-ocrprog::before { background: var(--nw-indigo) !important; }
    .khin-ocrprog-stop { color: var(--nw-warn); }

    /* 卡片：纸面轻浮起；首张（置顶在前）用黄铜细边提示位置，不再用蓝底英雄卡。 */
    .khin-item {
      background-color: var(--nw-paper-2);
      background-image: var(--nw-paper-texture);
      border: 1px solid var(--nw-line-2);
      border-radius: 13px;
      /* 左侧一线书脊（灯金；首张用靛青）+ 原有纸面轻浮起，既像纸页又和外壳书布成一套。 */
      box-shadow:
        inset 3px 0 0 var(--nw-spine),
        0 4px 11px rgba(44, 60, 68, .075), 0 1px 2px rgba(44, 60, 68, .06),
        inset 0 1px 0 rgba(255, 255, 255, .72);
      overflow: hidden;
      /* 【2026-12-23】展开与收起共用同一份卡片上下留白，避免展开态抬头凭空变高。 */
      padding-top: 2px;
      padding-bottom: 2px;
    }
    .khin-item:first-of-type {
      border-color: var(--nw-brass-line);
      --nw-spine: var(--nw-indigo);
      box-shadow:
        inset 3px 0 0 var(--nw-spine),
        0 5px 13px rgba(44, 60, 68, .09), 0 1px 2px rgba(44, 60, 68, .06),
        inset 0 1px 0 rgba(255, 255, 255, .76);
    }
    .khin-item-head {
      background: transparent;
      border-bottom: 1px solid var(--nw-line-2);
      /* 展开/收起共用同一套高度：按钮 16px + 上 2px + 下 1px + 1px 下边线 = 20px。
         上内边距比下多 1px，用来抵消下边线，让文字/按钮的中心与整条抬头的中心重合。 */
      padding: 2px 5px 1px 8px;
      margin: 0 -4px 0;
      gap: 1px;
      border-radius: 11px 11px 0 0;
      transition: background-color .16s ease;
    }
    .khin-item-tags { gap: 2px; align-items: center; min-width: 0; }
    .khin-item-head:hover { background: linear-gradient(90deg, rgba(221, 201, 160, .28), rgba(255, 252, 243, .2)); }
    /* 【2026-12-24 · 用户选 A｜晨光书签】只有标题这一块固定底色：白天/红底卡是暖象牙签+深墨字，
     * 夜晚才是靛青墨签+米白字；字体换成微软雅黑。抬头其它区域和卡片内文仍用原配色，不改。 */
    .khin-item-title {
      align-items: center; box-sizing: border-box; height: 16px;
      padding: 0 7px 0 5px;
      color: var(--nw-title-ink, #241b12);
      background: var(--nw-title-bg, linear-gradient(180deg, #fff9e9 0%, #f4e4c4 100%));
      border: 1px solid var(--nw-title-border, #caaa74);
      border-left: 2px solid var(--nw-title-spine, #b6884a);
      border-radius: 4px 6px 6px 4px;
      box-shadow: var(--nw-title-shadow, inset 0 1px 0 rgba(255, 255, 255, .78), 0 1px 2px rgba(84, 56, 21, .18));
      font-family: "Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans SC", sans-serif;
      transition: border-color .16s ease, box-shadow .16s ease;
    }
    .khin-item-title:hover {
      background: var(--nw-title-bg-hover, linear-gradient(180deg, #fffdf4 0%, #f7eacb 100%));
      border-color: var(--nw-title-border-hover, #b48544);
      border-left-color: var(--nw-title-spine-hover, #9f6d31);
      box-shadow: var(--nw-title-shadow-hover, inset 0 1px 0 #fff, 0 2px 5px rgba(107, 70, 25, .24));
    }
    /* 组合词前后两段都吃标题签自己的墨色；外层固定底色不随红底等卡片自定义色板变化。 */
    .khin-item-title .khin-item-adj { max-width: 100%; min-width: 0; flex-shrink: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .khin-item-title .khin-item-kw, .khin-item-title .khin-item-adj {
      color: inherit !important; background: transparent !important;
      padding: 0 !important; border: 0 !important; border-radius: 0 !important;
      font-family: inherit; font-size: 10px; font-weight: 700; line-height: 14px; gap: 3px;
      letter-spacing: .025em; text-shadow: none;
    }
    /* 标题多了左右内边距、描边与上标（合计约 21px）：长标题的单段上限相应收窄，留给按钮与省略号。 */
    .khin-item-title > .khin-item-kw { min-width: 0; max-width: calc(var(--khin-panel-w) - 128px); }
    .khin-item-title .khin-item-kw .kh-ico, .khin-item-title .khin-item-kw svg { color: var(--nw-title-icon, #996a31); opacity: .98; width: 11px; height: 11px; vertical-align: -1.5px; }
    /* 纸面/夜灯皮肤下，命中上标跟随黄铜强调色（颜色规则见 .khin-tag-sup）。 */
    .khin-tag-sup, .kh-table-sup { color: var(--nw-brass-ink, var(--nw-brass, #8a6a2f)); }
    /* 弹窗/表格里仍用黄铜强调色；只有卡片抬头这一枚上标跟标题签配色。 */
    .khin-item-title .khin-tag-sup {
      color: var(--nw-title-sup, #9a5d26); align-self: flex-start; position: relative; top: 1px;
      margin-left: 1px; font-size: 9px; line-height: 1; vertical-align: initial;
    }
    .khin-item-title.is-multi:hover .khin-item-kw,
    .khin-item-title.is-multi:hover .khin-item-adj { text-decoration-color: var(--nw-title-underline, #b48544); }
    .khin-item-fold, .khin-item-more, .khin-item-close {
      color: var(--nw-head-btn, var(--nw-muted)); background: transparent; border: 0; border-radius: 6px;
      width: 16px; height: 16px; padding: 0; display: inline-grid; place-items: center; border-radius: 5px;
    }
    .khin-item-fold { font-size: 8px; }
    .khin-item-more { font-size: 11px; letter-spacing: .5px; }
    .khin-item-close { font-size: 10px; }
    .khin-item-fold:hover, .khin-item-more:hover { color: var(--nw-head-btn-hover, var(--nw-ink)); background: rgba(181, 138, 74, .16); }
    .khin-item-close:hover { color: var(--nw-bad); background: var(--nw-bad-bg); }
    .khin-pin-grip { color: var(--nw-head-btn, #8a94a6); width: 16px; height: 16px; margin: 0 0 0 2px; border-radius: 4px; font-size: 10px; }
    .khin-risk-flag, .khin-reg-flag, .khin-reg-summary { font-size: 9px; line-height: 13px; padding: 0 4px; border-radius: 7px; }
    .khin-reg-flag { margin-left: 3px; }
    /* 【2026-12-23】核验三态与新结果底色同源：一致柔绿 / 不一致橙红 / 无法判断浅黄。 */
    .khin-risk-flag.is-ok, .khin-reg-flag.is-ok, .khin-reg-summary.is-ok, .khin-vd.is-ok, .kh-vc-state.is-ok {
      color: var(--nw-ok); background: var(--nw-ok-bg); border-color: var(--nw-ok-line);
    }
    .khin-risk-flag.is-warn, .khin-reg-flag.is-warn, .khin-vd.is-warn {
      color: var(--nw-warn); background: var(--nw-warn-bg); border-color: var(--nw-warn-line);
    }
    .khin-risk-flag.is-bad, .khin-reg-flag.is-bad, .khin-reg-summary.is-bad, .khin-vd.is-bad, .kh-vc-state.is-bad {
      color: var(--nw-bad); background: var(--nw-bad-bg); border-color: var(--nw-bad-line);
    }
    .khin-reg-flag.is-unknown, .khin-reg-summary.is-unknown, .khin-vd.is-unknown, .kh-vc-state.is-unknown {
      color: var(--nw-unknown); background: var(--nw-unknown-bg); border-color: var(--nw-unknown-line);
    }
    .khin-vd.is-unknown { border-style: solid; }
    .khin-item-note { color: var(--nw-ink-2); font-size: var(--kh-note-fs, 11px); line-height: 1.7; }
    .khin-item-note b, .khin-item-note strong { color: var(--nw-ink); }
    .khin-item-note a, .khin-panel a { color: var(--nw-indigo); }
    .khin-item-note mark, .khin-panel mark { background: var(--nw-mark-bg); color: inherit; border-radius: 3px; padding: 0 2px; }
    /* 收起态：标题抬头与核验结果同一行垂直居中；抬头高度与展开态完全一致。 */
    .khin-item.khin-folded { margin-bottom: 4px; }
    .khin-item.khin-folded:last-child { margin-bottom: 0; }
    .khin-item.khin-folded .khin-item-head { border-bottom-color: transparent; }
    .khin-item.khin-folded .khin-verdicts {
      flex: 0 1 auto; flex-wrap: nowrap; align-items: center; gap: 2px; min-width: 0;
      margin: 0 0 0 1px; overflow: hidden;
    }
    /* 抬头内的核验胶囊跟着抬头一起收小：15px 高，中心与 16px 按钮/14px 标题对齐。 */
    .khin-item.khin-folded .khin-vd { font-size: 9px; line-height: 13px; padding: 0 4px; gap: 2px; }
    .khin-item.khin-folded .khin-vd b { font-size: 9px; }
    .khin-item.khin-folded .khin-item-tags { flex-wrap: nowrap; overflow: hidden; }
    .khin-item.khin-folded .khin-item-kw,
    .khin-item.khin-folded .khin-item-adj { max-width: 100%; min-width: 0; flex-shrink: 1; }
    .khin-default-menu {
      background: var(--nw-paper-2); border-color: var(--nw-line); color: var(--nw-ink);
      box-shadow: var(--nw-shadow); border-radius: 10px;
    }
    .khin-dm-title { color: var(--nw-ink); }
    .khin-dm-desc, .khin-dm-foot { color: var(--nw-muted); }
    .khin-dm-item:hover { background: var(--nw-inset); }
    .khin-dm-item.is-on { background: var(--nw-brass-bg); }
    .khin-dm-radio { accent-color: var(--nw-indigo); }

    /* 表格与自动提取：去掉冷蓝硬边，标签列改成浅纸墨印。 */
    .khin-panel .kh-table { border-color: var(--nw-line); background: transparent; color: var(--nw-ink-2); }
    .khin-panel .kh-table td, .khin-panel .kh-table th { border-color: var(--nw-line-2); }
    .khin-panel .kh-table .kh-table-label, .khin-panel .kh-table td.kh-table-label {
      background: transparent; color: var(--nw-label-ink, var(--nw-ink-2)); border-color: var(--nw-line-2);
    }
    /* 普通内容格与抓取子模块共用同一张内容面：白天浅黄纸纹，夜晚深色纸纹；标题格只透明露出卡片纸面。 */
    .khin-panel .kh-table td {
      color: var(--nw-content-ink);
      background-color: var(--nw-content-bg);
      background-image: var(--nw-content-texture);
      border-color: var(--nw-line-2);
    }
    .khin-panel .kh-table td.kh-table-label {
      color: var(--nw-label-ink, var(--nw-ink-2));
      background: transparent;
      background-image: none;
    }
    .khin-panel .kh-table td .kh-val-box { color: var(--nw-content-ink); }
    .khin-panel .kh-table td .kh-val-link { color: var(--nw-content-link); }
    .khin-panel .kh-table tr.kh-merge-first > td { border-top-color: var(--nw-line); }
    .khin-panel .kh-table-fetch { border-color: var(--nw-line); border-radius: 8px; overflow: hidden; }
    .kh-auto-kids {
      background-color: var(--nw-content-bg); background-image: var(--nw-content-texture);
      border-color: var(--nw-content-line); border-radius: 7px; color: var(--nw-content-ink);
    }
    .khin-panel .kh-auto-kids > summary { color: var(--nw-content-ink); font-weight: 600; }
    .khin-panel .kh-auto-kids > summary::before { color: var(--nw-content-accent); }
    .khin-panel .kh-auto-kids .kh-auto-name,
    .khin-panel .kh-auto-kids .kh-auto-v,
    .khin-panel .kh-auto-kids .kh-auto-line,
    .khin-panel .kh-auto-kids .kh-auto-line.is-owner,
    .khin-panel .kh-auto-kids .kh-auto-line.is-name,
    .khin-panel .kh-auto-kids .kh-auto-line.kh-auto-full,
    .khin-panel .kh-auto-kids .kh-qr-kv,
    .khin-panel .kh-auto-kids .kh-qr-value { color: var(--nw-content-ink); }
    .khin-panel .kh-auto-kids .kh-auto-short { color: var(--nw-content-ink); }
    .khin-panel .kh-auto-kids .kh-auto-list { border-top-color: var(--nw-content-line); }
    .khin-panel .kh-auto-kids .kh-auto-kv,
    .khin-panel .kh-auto-kids .kh-qr-kv { border-left-color: var(--nw-content-line); }
    .kh-auto-status {
      color: var(--nw-idle); background: var(--nw-idle-bg); border-color: var(--nw-idle-line);
      min-height: 18px; height: 18px; line-height: 1; padding: 0 6px; border-radius: 999px; font-weight: 600;
    }
    .kh-auto-status.is-ok { color: var(--nw-ok); background: var(--nw-ok-bg); border-color: var(--nw-ok-line); }
    .kh-auto-status.is-bad, .kh-auto-status.is-miss { color: var(--nw-bad); background: var(--nw-bad-bg); border-color: var(--nw-bad-line); }
    .kh-auto-status.is-unknown { color: var(--nw-unknown); background: var(--nw-unknown-bg); border-color: var(--nw-unknown-line); }
    .kh-auto-status.is-wait { color: var(--nw-wait); background: var(--nw-wait-bg); border-color: var(--nw-wait-line); }
    /* 多著作权人：摘要占满整行；菜单脱离文档流，与摘要整行同宽，不推高卡片。 */
    .khin-panel .kh-auto-owner { width: 100%; max-width: 100%; }
    .khin-panel .kh-owner-pick { display: block; width: 100%; max-width: 100%; margin: 0; }
    .khin-panel .kh-owner-pick > summary {
      width: 100%; min-height: 24px; box-sizing: border-box; justify-content: space-between;
      padding: 1px 5px; border-radius: 6px; transition: background .14s ease;
    }
    .kh-owner-pick > summary:hover, .kh-owner-pick[open] > summary { background: var(--nw-inset); }
    .khin-panel .kh-owner-cur { flex: 1 1 auto; min-width: 0; color: var(--nw-content-ink); }
    .khin-panel .kh-auto-kids .kh-owner-pick > summary:hover,
    .khin-panel .kh-auto-kids .kh-owner-pick[open] > summary { background: var(--nw-content-hover); }
    .khin-panel .kh-auto-kids .kh-owner-pick > summary::after { flex: 0 0 auto; color: var(--nw-content-accent); }
    .khin-panel .kh-owner-menu {
      position: fixed; z-index: 2147483000; display: flex; flex-direction: column; gap: 1px;
      margin: 0; padding: 4px; max-width: none; box-sizing: border-box; overflow: hidden;
      border: 1px solid var(--nw-line-2); border-radius: 10px; background: var(--nw-paper-2);
      box-shadow: var(--nw-shadow); color: var(--nw-ink);
    }
    .kh-owner-pick:not([open]) > .kh-owner-menu { display: none; }
    .khin-panel .kh-owner-opt {
      display: block; width: 100%; min-width: 0; min-height: 34px; box-sizing: border-box;
      padding: 6px 9px; border: 0; border-radius: 7px; background: transparent; color: var(--nw-ink-2);
      font-family: inherit; font-size: 12px; font-weight: 400; line-height: 1.45; text-align: left;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; word-break: normal; cursor: pointer;
    }
    .kh-owner-opt::before { content: none !important; display: none !important; }
    .kh-owner-opt:hover { background: var(--nw-inset); color: var(--nw-ink); }
    .kh-owner-opt.is-on { color: var(--nw-ink); background: var(--nw-brass-bg); font-weight: 600; }
    /* 【2026-12-24 · 需求⑤】多著作权人菜单展开时移到卡片所在 ShadowRoot 顶层（.kh-owner-portal），
       不再被卡片/表格的 overflow 或面板动画的包含块裁成一个小点；主题变量由 JS 从摘要行拷贝过来。 */
    .kh-owner-portal {
      position: fixed; z-index: 2147483646; display: flex; flex-direction: column; gap: 1px;
      pointer-events: auto !important; visibility: visible !important; opacity: 1 !important;
      margin: 0; padding: 4px; max-width: none; box-sizing: border-box;
      overflow-x: hidden; overflow-y: auto;
      border: 1px solid var(--nw-line-2, #e9dfce); border-radius: 10px;
      background: var(--nw-paper-2, #fbf6ec); box-shadow: var(--nw-shadow, 0 18px 42px rgba(69, 48, 20, .18));
      color: var(--nw-ink, #14262f); text-align: left; font-family: inherit; font-size: 12px; line-height: normal;
    }
    .kh-owner-portal[hidden] { display: none !important; }
    .kh-owner-portal .kh-owner-opt {
      display: block; width: 100%; min-width: 0; min-height: 34px; box-sizing: border-box;
      padding: 6px 9px; border: 0; border-radius: 7px; background: transparent; color: var(--nw-ink-2, #1f353d);
      font-family: inherit; font-size: 12px; font-weight: 400; line-height: 1.45; text-align: left;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; word-break: normal; cursor: pointer;
    }
    .kh-owner-portal .kh-owner-opt::before { content: none !important; display: none !important; }
    .kh-owner-portal .kh-owner-opt:hover { background: var(--nw-inset, #eef2f6); color: var(--nw-ink, #14262f); }
    .kh-owner-portal .kh-owner-opt.is-on { color: var(--nw-ink, #14262f); background: var(--nw-brass-bg, #f4e4c4); font-weight: 600; }

    .khin-panel .khin-ai, .khin-panel .khin-ai-main { --khin-bg: var(--nw-paper); }
    .khin-panel .khin-ai { border-color: var(--nw-line); background: var(--nw-paper); color: var(--nw-ink); }
    .khin-panel .khin-ai-hd { color: var(--nw-ink); border-bottom-color: var(--nw-line-2); }
    .khin-panel .khin-ai-txt { color: var(--nw-ink-2); }
    .khin-panel input, .khin-panel textarea, .khin-panel select {
      accent-color: var(--nw-indigo);
    }
    /* 夜晚暖纸皮肤要压过的旧深色规则：它们的选择器带 :host([dark])，比基础纸墨规则权重高。 */
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel {
      color: var(--nw-ink); background-color: var(--nw-shell-base);
      background-image:
        repeating-linear-gradient(112deg, transparent 0 9px, var(--nw-shell-grain) 10px, transparent 11px 20px),
        radial-gradient(125% 86% at 100% 0%, var(--nw-shell-glow), transparent 56%),
        linear-gradient(165deg, var(--nw-shell-top) 0%, var(--nw-shell-base) 54%, var(--nw-shell-bottom) 100%);
      border-color: var(--nw-shell-line); box-shadow: var(--nw-shell-shadow);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-header {
      background-color: var(--nw-head-mid);
      background-image:
        radial-gradient(120% 160% at 96% -20%, var(--nw-head-glow), transparent 46%),
        repeating-linear-gradient(118deg, transparent 0 7px, var(--nw-head-grain) 8px, transparent 9px 16px),
        linear-gradient(135deg, var(--nw-head-top) 0%, var(--nw-head-mid) 52%, var(--nw-head-bottom) 100%);
      border-bottom-color: var(--nw-head-line);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-header-icon {
      color: var(--nw-gold-tile-ink);
      background: linear-gradient(145deg, var(--nw-gold-tile-top) 0%, var(--nw-gold-tile-bottom) 100%);
      border-color: rgba(255, 244, 220, .42); box-shadow: var(--nw-gold-tile-shadow);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-header-title { color: var(--nw-head-ink-on); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-header-count {
      color: var(--nw-head-ink-on); background: rgba(244, 223, 177, .13); border-color: var(--nw-head-line);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-header-btn {
      color: var(--nw-head-sub-on); background: rgba(255, 255, 255, .055); border-color: rgba(244, 223, 177, .22);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-header-btn:hover {
      color: #fff4dc; background: rgba(244, 223, 177, .16); border-color: rgba(244, 223, 177, .42);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-tabs {
      border-bottom-color: transparent; background: transparent;
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-tab {
      background: transparent !important; border-color: transparent !important; color: #3a3329;
      box-shadow: none !important;
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-tab:hover {
      color: #211d17; background: rgba(255, 247, 230, .42) !important;
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-tab.is-on,
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-tab[aria-selected="true"] {
      color: #fbf6e9 !important; background: var(--nw-pill-bg) !important;
      border-color: var(--nw-pill-line) !important; box-shadow: var(--nw-pill-shadow) !important;
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-item {
      background-color: var(--nw-paper-2); background-image: var(--nw-paper-texture);
      border-color: var(--nw-line-2);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-item:first-of-type { border-color: var(--nw-brass-line); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-item-note { color: var(--nw-ink-2); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-item-note a { color: var(--nw-indigo); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .kh-table td {
      color: var(--nw-content-ink); background-color: var(--nw-content-bg); background-image: var(--nw-content-texture);
      border-color: var(--nw-line-2);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .kh-table td.kh-table-label {
      color: var(--nw-label-ink, var(--nw-ink-2)); background: transparent; background-image: none;
      border-color: var(--nw-line-2);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .kh-table td .kh-val-box { color: var(--nw-content-ink); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .kh-table td .kh-val-link { color: var(--nw-content-link); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-ptab {
      background: rgba(255, 255, 255, .46); border-color: rgba(53, 88, 105, .16); color: #3c4a4f;
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-ptab.is-on {
      background: var(--nw-pill-bg); border-color: var(--nw-pill-line); color: #fbf6e9; font-weight: 600;
      box-shadow: var(--nw-pill-shadow);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-ocrprog {
      background: var(--nw-inset); color: var(--nw-ink-2); border-top-color: var(--nw-line-2);
    }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-ocrprog-stop { color: var(--nw-bad); }
    :host([data-kh-theme="dark"]) .khin-wrap .khin-panel .khin-ai {
      background: var(--nw-paper); color: var(--nw-ink); border-color: var(--nw-line);
    }

    .kh-verify-card {
      background: var(--nw-paper); color: var(--nw-ink); border: 1px solid var(--nw-line);
      border-radius: 14px; box-shadow: var(--nw-shadow); overflow: hidden;
    }
    .kh-verify-card.is-dragging { box-shadow: 0 28px 60px rgba(25,19,10,.32); }
    .kh-vc-head {
      background: var(--nw-paper-2); border-bottom: 1px solid var(--nw-line-2); color: var(--nw-ink);
      font-family: inherit;
    }
    .kh-vc-grip { color: var(--nw-brass); }
    .kh-vc-title { color: var(--nw-ink); font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif; font-size: 14px; }
    .kh-vc-sub { color: var(--nw-muted); }
    .kh-vc-close { color: var(--nw-muted); }
    .kh-vc-close:hover { color: var(--nw-bad); background: var(--nw-bad-bg); }
    .kh-vc-state { color: var(--nw-idle); background: var(--nw-idle-bg); border: 1px solid var(--nw-idle-line); }
    .kh-vc-state.is-ok { color: var(--nw-ok); background: var(--nw-ok-bg); border-color: var(--nw-ok-line); }
    .kh-vc-state.is-bad { color: var(--nw-bad); background: var(--nw-bad-bg); border-color: var(--nw-bad-line); }
    .kh-vc-state.is-unknown { color: var(--nw-unknown); background: var(--nw-unknown-bg); border-color: var(--nw-unknown-line); }
    .kh-vc-state.is-wait { color: var(--nw-wait); background: var(--nw-wait-bg); border-color: var(--nw-wait-line); }
    .kh-vc-body { color: var(--nw-ink-2); }
    .kh-vc-title, .kh-vc-num, .kh-vc-full, .kh-vc-app { color: var(--nw-ink); }
    .kh-vc-k, .kh-vc-short, .kh-vc-when, .kh-vc-foot { color: var(--nw-muted); }
    .kh-vc-app { border-bottom-color: var(--nw-line-2); }
    .kh-vc-foot { border-top-color: var(--nw-line-2); }
    .kh-vc-grid dt, .kh-vc-k, .kh-vc-when { color: var(--nw-muted); }
    .kh-vc-grid dd { color: var(--nw-ink-2); }
    .kh-vc-grid dd.kh-vc-num { color: var(--nw-ink); }
    .kh-vc-note { color: var(--nw-ink-2); }
    .kh-vc-short { color: var(--nw-indigo-2); background: var(--nw-inset); }
    .kh-vc-short-tag { color: var(--nw-muted); }
    .kh-vc-body table, .kh-vc-body .kh-table { border-color: var(--nw-line-2); color: var(--nw-ink-2); }
    .kh-vc-body td, .kh-vc-body th { border-color: var(--nw-line-2); }
    .kh-vc-body tr:nth-child(odd) td { background: var(--nw-inset); }
    .kh-vc-recheck { color: var(--nw-indigo); border-color: var(--nw-line); background: var(--nw-paper-2); }
    .kh-vc-recheck:hover { background: var(--nw-inset); }

    /* 收起圆钮：靛青布面 + 黄铜边光；只换皮，点击/拖拽逻辑不动。 */
    .khin-fab {
      color: var(--nw-on-accent);
      background: radial-gradient(circle at 34% 28%, #2f6170, #142d38 72%);
      border: 1px solid var(--nw-brass); box-shadow: 0 7px 20px rgba(12,25,32,.38), 0 1px 0 rgba(255,255,255,.16) inset;
    }
    :host([data-kh-theme="dark"]) .khin-fab {
      color: #12212a; background: radial-gradient(circle at 34% 28%, #e8c787, #b78c4a 75%);
    }
    .khin-fab-badge { background: var(--nw-brass); color: #17252d; border-color: var(--nw-paper); font-weight: 700; }

    /* 滚动条也收进纸墨色系。 */
    .khin-panel ::-webkit-scrollbar { width: 7px; height: 7px; }
    .khin-panel ::-webkit-scrollbar-thumb { background: var(--nw-line); border-radius: 99px; }
    .khin-panel ::-webkit-scrollbar-track { background: transparent; }
  `;

  /** 图片协议白名单（与内容脚本 sanitize 同口径：仅 http(s)） */
  const IMG_PROTOCOL_OK = /^https?:\/\//i;

  /* 【2.0.11 · T1】右键卡候选行 → 「固定为字段」时要复制的字段名。
   * 只映射 `OcrAuto.rowsFor` 能认出的六类证件；认不出就不给按钮（不猜）。 */
  const GHOST_DOC_FIELD = {
    cert: '证书',
    'record-app': '备案',
    auth: '授权书',
    agreement: '授权书',
    license: '执照',
    promise: '承诺函'
  };

  /** 灯箱允许的图片来源：http(s) 之外还允许 `data:image/*`
   *  —— v1.52 起"抓取到的图片"就可能是内嵌的 data URI（旧版注释写着"data: 内嵌图无需跳转"），
   *  它本身就是原图数据，在灯箱里显示是安全的（`<img src>` 不执行脚本）。 */
  const LIGHTBOX_SRC_OK = /^(https?:\/\/|data:image\/)/i;

  /**
   * 【2.0.23.34 · 用户 m01719】图片未命中的悬停只说「未命中」，不再罗列缺的字段 / 图上没找到的动态值 /
   * 没命中的词（图片固定词与图片动态词常常很多，逐个摊开又长又无助于判断）。
   * 唯一保留的补充只有「没识别出文字」：这不是词表罗列，而是说明为什么无从判断。
   * @param {object} it OCR 条目（`ImgOcr.items()` 的一项）
   * @returns {string} 空串 = 有文字但未命中，无需解释；否则为「没识别出文字」
   */
  function missNote(it) {
    const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
    if (String((it && it.text) || '').trim()) return '';
    return V.imgMissEmpty || '';
  }

  /**
   * 【2.0.23.34】未命中的短来源：用「来源字段 → 图片所属字段」说明这张图核对过什么，
   * 例如 `已核对：开发者 → 承诺函`。只在动态值确实参与过判定（it.need 非空）时显示；
   * 纯图片固定词没有来源，不占位；不列任何未命中的词、字段列表或值。
   */
  function missSourceNote(it) {
    if (!it || !Array.isArray(it.need) || !it.need.length) return '';
    const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
    if (!V.imgMissChecked) return '';
    const srcs = [];
    for (const raw of (Array.isArray(it.needWant) ? it.needWant : [])) {
      const nm = String(raw || '').trim();
      if (nm && srcs.indexOf(nm) < 0) srcs.push(nm);
    }
    if (!srcs.length) return '';
    const target = String(it.label || '').trim();
    const MAX = 3;
    let from = srcs.slice(0, MAX).join('、');
    if (srcs.length > MAX) from += ' 等' + srcs.length + '个字段';
    if (target && !(srcs.length === 1 && srcs[0] === target)) from += ' → ' + target;
    return KH.OcrCopy.render(V.imgMissChecked, { from: from });
  }

  /* 【2.0.6.1 需求⑧】图片 OCR 边框三态（蓝=识别中 / 红=命中 / 绿=无命中）。
   * 【2.0.6.5 需求②】PDF 占位沿用同一套判据：两者只有**类名**和**文案**不同，
   * 所以写入器只有一份（`markOneImg`），差异全在下面两张表里 ——
   * 分开写两套的话，改一处忘另一处就是"图和 PDF 表现不一致"。 */
  /** 同一张图多条条目时的取舍顺序：命中 > done > fail > pending/idle */
  function rankOf(it) {
    const st = String((it && it.state) || '');
    const hit = hitWords(it).length ? 100 : 0;
    /* 【2.0.23.31】比对不一致与命中词一样是「必须标红」的结论，且优先级更高：
     * 同一张图在多个规则/字段下各有一条记录时，不能让一条 done 无结论的记录把红框顶掉。 */
    const diff = (st === 'done' && it && it.cmp && it.cmp.state === 'diff') ? 1000 : 0;
    return diff + hit + (st === 'done' ? 10 : st === 'fail' ? 5 : st === 'pending' ? 2 : 1);
  }

  /** 【2.0.11 · 比对】这张图的比对结论：只有配了「比对」项才有话说，没配返回空串（不占位）。
   * 一致 = 勾了的项在图上都到齐；不一致 = 点名缺哪一项。判定在 `ImgOcr.cmpJudge`。 */
  function cmpTipOf(it) {
    const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
    const cmp = it && it.cmp;
    if (!cmp || String(it.state || '') !== 'done') return '';
    /* 【2.0.32】没读到文字（扫描件没识别出 / 抽取失败）⇒ 无法判定，不许说「图上没有」。 */
    if (cmp.state === 'unknown') {
      return String(V.imgCmpUnknownTip || '无法判定：没有读到可用于比对的文字（不代表图上没有）');
    }
    const names = (cmp.items || []).map((x) => (x && x.name) || '').filter(Boolean);
    if (cmp.state === 'diff') {
      const miss = (cmp.missing || []).filter(Boolean);
      /* 【2026-11-18 用户口径③】「没取到值」与「图上有值但文字不同」是两回事，分开说：
       * 前者该去查字段名/页面取值，后者才该去查图。混成一句「图上没有开发者」会把人引错方向。 */
      const empty = (cmp.items || [])
        .filter((x) => x && x.kind === 'need' && !x.ok && !(x.values > 0))
        .map((x) => (x && x.name) || '').filter(Boolean);
      const gone = miss.filter((n) => empty.indexOf(n) < 0);
      /* 【2.0.16.10 · 用户 m22896】「有值但图上没有」直接给**试过的值**，不再挂字段名与来源说明；
       * 一个值都还没读到的那几项单独说「还没读到值（等证书图识别完会自动重算）」——
       * 旧文案「在页面上没有内容」会让用户以为字段没抓到，实际是比对时基准还没到。 */
      const vals = [];
      const goneNames = [];
      for (const x of (cmp.items || [])) {
        if (!x || x.kind !== 'need' || x.ok) continue;
        const nm = String(x.name || '');
        if (!nm || empty.indexOf(nm) >= 0) continue;
        const ts = (x.tried || []).filter(Boolean);
        if (!ts.length) { goneNames.push(nm); continue; }
        for (const v of ts.slice(0, 2)) if (vals.indexOf(v) < 0) vals.push(v);
      }
      const lines = [];
      if (vals.length) lines.push(KH.OcrCopy.render(V.imgCmpDiffTip, { missing: vals.join('、') }));
      if (goneNames.length) lines.push(KH.OcrCopy.render(V.imgCmpDiffTip, { missing: goneNames.join('、') }));
      if (!vals.length && !goneNames.length && gone.length) lines.push(KH.OcrCopy.render(V.imgCmpDiffTip, { missing: gone.join('、') }));
      if (empty.length) lines.push(KH.OcrCopy.render(V.imgCmpNoValue, { names: empty.join('、') }));
      if (lines.length) return lines.join('\n');
      return KH.OcrCopy.render(V.imgCmpDiffTip, { missing: (miss.length ? miss : names).join('、') });
    }
    /* 【2.0.16.10 · 用户 m22896】「一致」也要显示**内容本身**：能取到值时用值，
     * 取不到才退回字段名（否则用户只看到「著作权人、登记号」以为在比字段名）。 */
    const okVals = [];
    for (const x of (cmp.items || [])) {
      if (!x || !x.ok) continue;
      if (x.kind === 'word') { if (x.name) okVals.push(String(x.name)); continue; }
      /* 【2.0.24.18】优先用**真正命中的原文切片** `matched`（保留图上大小写），
       * 没有时才退回 tried[0]（旧数据/旧测试夹具）与字段名。 */
      const ms = (x.matched || []).filter(Boolean);
      if (ms.length) okVals.push(String(ms[0]));
      else {
        const ts = (x.tried || []).filter(Boolean);
        if (ts.length) okVals.push(String(ts[0]));
        else if (x.name) okVals.push(String(x.name));
      }
    }
    return KH.OcrCopy.render(V.imgCmpSameTip, { names: (okVals.length ? okVals : names).join('、') });
  }

  /** 图片：三态该挂哪一个 / 悬停说什么（`it` 为空 ⇒ null = 只清状态） */
  /**
   * 【2.0.19.26 · 用户 m13012】一条失败条目到底为什么失败。
   * 条目进入 `retry-later`（10 分钟内失败过、本轮不再重排）时**没有** `error`，只有这个标记；
   * 真实原因（HTTP 403 / 超时 / pdf.js 没加载）留在 `ImgOcr.failOf(src)` 里。
   * 不查这一下，用户看到的就是「读不出文字（retry-later）」这种没法行动的提示。
   */
  function failWhyOf(it) {
    const raw = String((it && (it.error || it.why)) || '').trim();
    if (raw && raw !== 'retry-later') return raw;
    const F = KH.ImgOcr;
    const fo = (F && typeof F.failOf === 'function' && it && it.src) ? F.failOf(it.src) : null;
    return (fo && fo.error) ? String(fo.error) : raw;
  }

  /* 【2.0.23.33 · 用户口径】图片与 PDF 共用一份判决，杜绝「图对了、PDF 忘了」：
   *   · 两个独立维度：命中判定（命中词/动态词，不含 #比 比对项）与比对判定（仅配了比对项才有）。
   *   · 框色只由两维合成：
   *       比对成功 + 未命中            ⇒ 绿框（唯一可以判「安全」的组合）
   *       比对失败 + 未命中            ⇒ 红框
   *       比对成功 + 命中              ⇒ 红框（命中是风险信号，优先于比对一致）
   *       比对失败 + 命中              ⇒ 红框（两项都指向风险）
   *       未配置比对 + 未命中          ⇒ 中性灰实线（无风险信号，但不判安全）
   *       未配置比对 + 命中            ⇒ 红框
   *   · 识别中=蓝框；识别失败/blocked=灰虚线（读不出字，无法判定）；与中性灰实线区分。
   *   · 悬停说明（title）在识别完成后同时给出两项判定：比对结论在前，命中结论在后；
   *     任何一维都不再被另一维吞掉（旧版 diff/命中时只显示其中一句，PDF 比对一致时甚至只说未命中）。 */
  function frameVerdictOf(it, V, kind) {
    if (!it) return null;
    const isPdf = kind === 'pdf';
    const st = String(it.state || '');
    const K = isPdf
      ? { hit: 'khin-pdfhit', miss: 'khin-pdfmiss', neutral: 'khin-pdfneutral', fail: 'khin-pdffail', busy: 'khin-pdfbusy' }
      : { hit: 'khin-imghit', miss: 'khin-imgmiss', neutral: 'khin-imgneutral', fail: 'khin-imgfail', busy: 'khin-imgbusy' };
    const rt = (String(it.why || '') === 'retry-later' && V.retryTip) ? '\n' + String(V.retryTip) : '';
    /* 读失败（PDF 多认一个 blocked：取不到文件时连字节都没拿到）：灰虚线，不许借用任何结论色。 */
    if (st === 'fail' || (isPdf && st === 'blocked')) {
      const why = failWhyOf(it);
      const warn = (isPdf && it.warnings && it.warnings.length) ? '\n' + String(it.warnings[0]) : '';
      return { cls: K.fail, tip: (isPdf ? (V.pdfFailTip || '') : (V.imgFailTip || '')) + (why ? '（' + why + '）' : '') + warn + rt };
    }
    if (st !== 'done') return { cls: K.busy, tip: isPdf ? (V.pdfBusyTip || '') : (V.imgBusyTip || '') };
    const words = hitWords(it);
    const cmp = it.cmp;
    const cmpSame = !!(cmp && cmp.state === 'same');
    const cmpDiff = !!(cmp && cmp.state === 'diff');
    const cmpLine = cmpTipOf(it);
    let hitLine = '';
    if (words.length) {
      /* 走 `VIEW.xxx` 字面引用，避免在面板里写死中文。 */
      hitLine = KH.OcrCopy.render(isPdf ? KH.OcrCopy.VIEW.pdfHitTip : KH.OcrCopy.VIEW.imgHitTip, { matched: words.join('、') });
    } else if (isPdf) {
      const bare = !String(it.text || '').trim();
      const reason = String(it.emptyReason || '');
      const ocrSt = String(it.ocrState || '');
      const ocrErr = String(it.ocrError || '');
      let why = '';
      if (bare) {
        /* 【2.0.32】扫描件回退的几种结果分开说：没开自动 OCR / 本地 OCR 试了没认出 / OCR 失败。 */
        if (reason === 'ocr-empty' || ocrSt === 'empty') why = V.pdfOcrEmpty || V.pdfEmptyScan || V.pdfEmptyTip || '';
        else if (ocrSt === 'failed') {
          const tpl = String(V.pdfOcrFail || '');
          why = (tpl && KH.OcrCopy && typeof KH.OcrCopy.render === 'function')
            ? KH.OcrCopy.render(tpl, { error: ocrErr || V.imgFailTip || '' })
            : (tpl || V.pdfEmptyScan || V.pdfEmptyTip || '');
        } else if (ocrSt === 'off') why = V.pdfOcrOff || V.pdfEmptyScan || V.pdfEmptyTip || '';
        else if (reason === 'image-only') why = V.pdfEmptyScan || V.pdfEmptyTip || '';
        else if (reason === 'encrypted') why = V.pdfEmptyEncrypted || V.pdfEmptyTip || '';
        else if (reason === 'unmapped' || reason === 'partial') why = V.pdfEmptyUnmapped || V.pdfEmptyTip || '';
        else if (reason === 'not-pdf') why = V.pdfEmptyNotPdf || V.pdfEmptyTip || '';
        else why = V.pdfEmptyTip || '';
      }
      const empty = why ? '（' + why + '）' : '';
      const srcHint = bare ? '' : missSourceNote(it);
      const checked = srcHint ? '（' + srcHint + '）' : '';
      hitLine = (V.pdfMissTip || '') + empty + checked + ((bare && it.warnings && it.warnings.length) ? '\n' + String(it.warnings[0]) : '');
    } else {
      /* 【2.0.23.34 · 用户 m01719】未命中不列举词/字段/值，只保留「没识别出文字」这一非词表诊断。 */
      const why = missNote(it);
      const srcHint = why ? '' : missSourceNote(it);
      hitLine = (V.imgMissTip || '') + (why ? '（' + why + '）' : srcHint ? '（' + srcHint + '）' : '');
    }
    const lines = [];
    if (cmpLine) lines.push(cmpLine);
    if (hitLine) lines.push(hitLine);
    let cls = K.neutral;
    if (cmpDiff || words.length) cls = K.hit;
    else if (cmpSame) cls = K.miss;
    return { cls: cls, tip: lines.join('\n') };
  }

  /** 图片：框色 + 悬停说明（与 PDF 同一份判决） */
  function stateOfImg(it, V) { return frameVerdictOf(it, V, 'img'); }

  /** PDF 占位：框色 + 悬停说明（与图片同一份判决） */
  function stateOfPdf(it, V) { return frameVerdictOf(it, V, 'pdf'); }

  /* 落点 → 三态类名表。加新落点（比如将来的音频/表格截图）只需要在这里补一行 + 一个 `stateOf`。 */
  const MARK_KINDS = {
    img: { cls: ['khin-imghit', 'khin-imgbusy', 'khin-imgmiss', 'khin-imgfail', 'khin-imgneutral'], of: stateOfImg },
    pdf: { cls: ['khin-pdfhit', 'khin-pdfbusy', 'khin-pdfmiss', 'khin-pdffail', 'khin-pdfneutral'], of: stateOfPdf }
  };

  /**
   * 给一个 OCR 落点挂状态框（三态 + 悬停说明）；`it` 为空就只清状态。
   * @param {Element} im 卡片里的 `<img>`（`kind==='img'`）或 PDF 占位 `<span data-khpdf>`（`kind==='pdf'`）
   * @param {object|null} it `ImgOcr.items()` 的一项
   * @param {string} [kind] `'img'`（默认）/ `'pdf'`
   */
  function markOneImg(im, it, kind) {
    const k = MARK_KINDS[kind === 'pdf' ? 'pdf' : 'img'];
    if (!im || !im.classList) return;
    const got = k.of(it, (KH.OcrCopy && KH.OcrCopy.VIEW) || {});
    const want = got ? got.cls : '';
    /* 【2.0.23.33】悬停说明由 `frameVerdictOf` 一次拼好（比对在前、命中在后），
     * 这里不再二次拼接，避免同一句话出现两次。 */
    const tip = got ? got.tip : null;
    /* 【2.0.6.2 需求④】只写**真正变了的**属性：旧写法每次都 `remove` 三态再 `add` 一遍，
     * 即使状态没变也会让 `class` 属性连跳两次；而调度器的 MutationObserver 恰好盯着 `class`
     * （`attributeFilter:['class']`）⇒ 自己触发自己，页面越静它越扫，用户看到的就是"没操作也在闪/在重建"。 */
    for (const cls of k.cls) {
      if (cls !== want && im.classList.contains(cls)) im.classList.remove(cls);
    }
    if (want && !im.classList.contains(want)) im.classList.add(want);
    const have = im.getAttribute ? im.getAttribute('title') : null;
    if (tip == null) {
      if (have != null && im.removeAttribute) im.removeAttribute('title');
    } else if (have !== tip) {
      im.title = tip;
    }
  }

  /** 给一枚 PDF 占位挂状态框（三态 + 悬停说明）；`it` 为空就只清状态 */
  function markOnePdf(el, it) { markOneImg(el, it, 'pdf'); }

  /**
   * 【2.0.6.1 需求④】卡片重建时把旧卡里已经解码好的 `<img>` 搬过来（按 `src` 配对）。
   * 见 `renderItems` 的调用点：正文一变就要重建那张卡，但图常常一字未变，换新就会重新解码 ——
   * 用户看到的「闪一下」多半来自这里。
   */
  function carryImgs(from, to) {
    if (!from || !from.querySelectorAll || !to.querySelectorAll) return;
    const olds = new Map();
    const srcs = from.querySelectorAll('img');
    for (let k = 0; k < srcs.length; k++) {
      const s0 = imgIdentity(srcs[k]);
      if (s0 && !olds.has(s0)) olds.set(s0, srcs[k]);
    }
    if (!olds.size) return;
    const news = Array.prototype.slice.call(to.querySelectorAll('img'));
    for (const im of news) {
      const s0 = imgIdentity(im);
      const old = s0 && olds.get(s0);
      if (!old) continue;
      olds.delete(s0);                       // 同一张旧图只搬一次（一个格子里同图可能出现两次）
      if (im.parentNode) im.parentNode.replaceChild(old, im);
    }
  }

  /* 【第四轮 · 图片内存】卡片缩略图生命周期。
   * 旧写法把原图 URL 直接写进卡片 <img>：虽然只显示 70px，浏览器却为每张图保留完整解码位图；
   * 笔记一多就是几十张原图常驻。现在 <img> 只挂「原图 URL 字符串 + 占位/小图 data URL」：
   *   · prepareImgThumb：进 DOM 前先把 src 换成 1×1 占位，原图地址留在 data-kh-full-src；
   *   · watchThumbs：只有真的滚进可见区域才向后台要最长边 200px 的 webp 小图；
   *   · 原图只有灯箱（点击看大图）或 OCR 自己按需取图时才完整存在，关灯箱即 removeAttribute('src')。
   * 单测/jsdom 没有后台通道或后台失败时，回退到原图 src，行为与旧版一致。 */
  const IMG_THUMB_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const IMG_THUMB_CACHE_MAX = CACHE_MAX_ENTRIES;
  const imgThumbs = new Map();

  /** 图片的身份：优先原图地址（小图模式下 src 是占位/小图，不能拿来配对）。 */
  function imgIdentity(im) {
    if (!im || typeof im.getAttribute !== 'function') return '';
    return im.getAttribute('data-kh-full-src') || im.getAttribute('src') || '';
  }

  /** 向后台要一张小图：同 src 只发一次（存 Promise，成功结果有限复用；失败立即清掉可重试）。 */
  function imgThumbRequest(src) {
    if (!src) return Promise.resolve(null);
    const now = Date.now();
    for (const [k, v] of Array.from(imgThumbs)) {
      if (!v || !v.at || (now - v.at) > CACHE_TTL_MS) imgThumbs.delete(k);
    }
    const have = imgThumbs.get(src);
    if (have && have.p && (Date.now() - (have.at || 0)) <= CACHE_TTL_MS) {
      /* 命中即移到队尾（真 LRU）：正在看的图不会被刚扫过的旧图挤掉。 */
      imgThumbs.delete(src);
      imgThumbs.set(src, have);
      return have.p;
    }
    if (have) imgThumbs.delete(src);
    const type = KH.MSG && KH.MSG.IMG_THUMB;
    const p = new Promise((resolve) => {
      if (!type || typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        resolve(null);
        return;
      }
      /* 扩展重载时 sendMessage 的回调可能永远不来；给个上限，别让 img 卡在 loading、
       * Promise 与监听闭包永久挂着。超时按失败处理（回退原图）。 */
      let done = false;
      let timer = null;
      const finish = (v) => {
        if (done) return;
        done = true;
        if (timer) { clearTimeout(timer); timer = null; }
        resolve(v);
      };
      timer = setTimeout(() => finish(null), 15000);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        chrome.runtime.sendMessage({ type: type, src: src }, (res) => {
          try { void chrome.runtime.lastError; } catch (e) { /* ignore */ }
          finish((res && res.ok && typeof res.dataUrl === 'string'
            && res.dataUrl.indexOf('data:image/') === 0) ? res.dataUrl : null);
        });
      } catch (e) { finish(null); }
    }).then((data) => {
      /* 只清理自己这一项：destroy/重开后的新请求可能已缓存了新 Promise，旧失败不许误删。 */
      if (!data) { if (imgThumbs.get(src) && imgThumbs.get(src).p === p) imgThumbs.delete(src); return null; }
      const cur = imgThumbs.get(src);
      if (cur && cur.p === p) { imgThumbs.delete(src); imgThumbs.set(src, { p: p, at: Date.now() }); }
      while (imgThumbs.size > IMG_THUMB_CACHE_MAX) {
        const oldest = imgThumbs.keys().next().value;
        if (oldest === undefined) break;
        imgThumbs.delete(oldest);
      }
      return data;
    });
    while (imgThumbs.size >= IMG_THUMB_CACHE_MAX) {
      const oldest = imgThumbs.keys().next().value;
      if (oldest === undefined || oldest === src) break;
      imgThumbs.delete(oldest);
    }
    imgThumbs.set(src, { p: p, at: Date.now() });
    return p;
  }

  /**
   * 进 DOM 前：http(s) 原图先换成占位，原图只留地址字符串；data:/blob: 等保持原样。
   * rawSrc 可选：调用方从已解析的表单属性里拿到地址时，直接传进来，别先把原图 src 写进
   * 在线文档——浏览器在 setAttribute('src', 原图) 的当下就会发起下载，等不到后面再缩略图。
   */
  function prepareImgThumb(im, rawSrc) {
    if (!im || typeof im.getAttribute !== 'function' || im.getAttribute('data-kh-full-src')) return;
    const raw = rawSrc == null ? (im.getAttribute('src') || '') : String(rawSrc);
    const full = absSrc(raw);
    if (!/^https?:\/\//i.test(full)) {
      if (rawSrc != null && raw) im.setAttribute('src', raw);
      return;
    }
    im.setAttribute('data-kh-full-src', full);
    im.setAttribute('data-kh-thumb', 'pending');
    im.setAttribute('src', IMG_THUMB_PX);
  }

  /** 某个 <img> 进入可见区：取小图贴上；离开 DOM 就不回写，失败则回退原图。 */
  function imgThumbLoad(im) {
    if (!im || im.getAttribute('data-kh-thumb') !== 'pending') return;
    const full = im.getAttribute('data-kh-full-src') || '';
    if (!full) return;
    im.setAttribute('data-kh-thumb', 'loading');
    imgThumbRequest(full).then((data) => {
      if (im.getAttribute('data-kh-full-src') !== full) return;
      if (!im.isConnected) { im.setAttribute('data-kh-thumb', 'pending'); return; }
      if (data) {
        im.setAttribute('src', data);
        im.setAttribute('data-kh-thumb', '1');
      } else {
        im.setAttribute('data-kh-thumb', 'fallback');
        im.setAttribute('src', full);
      }
    });
  }

  /* 【2.0.6.5 需求②】PDF 占位的三态写在上面那张 `MARK_KINDS` 表里（`markOnePdf` 见上，
   * 与图片共用同一个写入器）。 */

  /**
   * 把 OCR 状态标到卡片里那些图上（抽成函数：面板重建与识别结果回来都要走同一份判据）。
   * @param {Element} bodyEl 卡片的正文容器
   * @param {Array} imgItems `ImgOcr.items()`
   */
  function applyImgMarksTo(bodyEl, imgItems) {
    if (!bodyEl || typeof bodyEl.querySelectorAll !== 'function') return;
    const at = new Map();
    const atPdf = new Map();
    /* 同一地址可能有多条 OCR 记录（同图出现在多个规则/锚点/字段）：按键聚合，不能只留第一条。
     * rankOf 已把「比对不一致」排在「命中」之前，二者都高于普通 done。 */
    const put = (box, key, it) => {
      const list = box.get(key);
      if (list) list.push(it); else box.set(key, [it]);
    };
    const pick = (list) => {
      let best = null;
      for (const it of (list || [])) if (!best || rankOf(it) > rankOf(best)) best = it;
      return best;
    };
    for (const it of (imgItems || [])) {
      const s = absSrc(it && it.src);
      if (!s) continue;
      /* PDF 条目与图片条目同居一张表（`ImgOcr.items()`），但落点不同：图挂 `<img>`、
       * PDF 挂占位 `<span data-khpdf>` —— 分开建索引，免得同址时互相顶掉。 */
      const box = (String(it.kind) === 'pdf') ? atPdf : at;
      put(box, s, it);
    }
    for (const im of bodyEl.querySelectorAll('img')) {
      const s = absSrc(imgIdentity(im) || im.currentSrc || im.src);
      markOneImg(im, s ? pick(at.get(s)) : null);
    }
    /* 【2.0.19.10 · 用户 m06263】勾了 `#占` 的字段里图是 `<span class="khin-imgph" data-khimg>`，
     * 原来这里只扫 `<img>` ⇒ 占位图既没有红/绿框、也没有悬停结论，看起来就是「命中/比对不生效」。
     * 占位与缩略图是同一个落点，只有取地址的方式不同（一个 src、一个 data-khimg）。 */
    for (const ph of bodyEl.querySelectorAll('span.khin-imgph[data-khimg]')) {
      const s = absSrc(ph.getAttribute('data-khimg'));
      markOneImg(ph, s ? pick(at.get(s)) : null);
    }
    if (atPdf.size) {
      for (const el of bodyEl.querySelectorAll('[data-khpdf]')) {
        const s = absSrc(el.getAttribute('data-khpdf'));
        /* 【2.0.14.6 · 用户 m13311】还在等地址的牌（`data-khpdf=""`）不动它：
         * 它自己带着「正在抓取」的说明，地址回来后整张卡片重画就换成真牌了。 */
        if (!s) continue;
        markOnePdf(el, pick(atPdf.get(s)));
      }
    }
    syncCmpRowMarks(bodyEl, imgItems);
  }

  /**
   * 【用户口径 m05666】比对结论改成**和隐私政策同一套**呈现：
   *   整行底色（`KH.Compare.COLOR_OK / COLOR_BAD`）+ 标题格右侧一枚非颜色徽标（✔ 一致 / ⚠ 待确认）
   *   + 悬停说明（结论 / 缺哪项 / 口径）。
   * 上一版是在标题格里塞 ✓◐✗ 三个小符号：行里图多、比对项多时挤成两行（用户实测），
   * 而且「命中后单元格底色没改」—— 结论与底色必须一起表达，不能只留符号。
   * 判定仍与逐图同源（条目上的 cmp 来自 `ImgOcr.cmpJudge`），这里只做「一行多图 + 多个比对项」的汇总：
   * 同一行里任一张图对上，这一项就算对上。
   * @param {Element} bodyEl 卡片正文容器
   * @param {Array} imgItems ImgOcr.items()
   */
  function syncCmpRowMarks(bodyEl, imgItems) {
    if (!bodyEl || typeof bodyEl.querySelectorAll !== 'function') return;
    const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
    const R = (tpl, vars) => (tpl ? KH.OcrCopy.render(tpl, vars || {}) : '');
    const C = (typeof KH !== 'undefined' && KH && KH.Compare) || null;
    const colorOf = (C && typeof C.colorOf === 'function') ? C.colorOf : () => '';
    const sigOf = (tr) => String((tr && tr.getAttribute && tr.getAttribute('data-kh-imgcmp-sig')) || '');
    /* 同一地址在多个规则/锚点下可能有多条条目：rankOf 已让「diff / 命中」压过普通 done，
     * 同一张图只取结论最强的一条，避免先到的无结论记录把不一致结论遮住。 */
    const best = new Map();
    const put = (src, it) => {
      const s = absSrc(src);
      if (!s || !it) return;
      const prev = best.get(s);
      if (!prev || rankOf(it) > rankOf(prev)) best.set(s, it);
    };
    for (const it of (imgItems || [])) put(it && it.src, it);

    /* 一行一个类别：把该行所有图 / PDF 的比对项按名字并起来，任一张对上就算这一项对上。 */
    const rows = new Map();
    const collect = (el, src) => {
      const it = best.get(absSrc(src));
      if (!it || !it.cmp || !Array.isArray(it.cmp.items) || !it.cmp.items.length) return;
      const tr = el.closest ? el.closest('tr') : null;
      if (!tr) return;
      let box = rows.get(tr);
      if (!box) { box = { items: new Map() }; rows.set(tr, box); }
      /* 【2.0.32】这一条记录是「空文本 ⇒ 无法判定」时，它缺的比对项不能算 diff。 */
      const unknown = String((it.cmp && it.cmp.state) || '') === 'unknown';
      for (const one of it.cmp.items) {
        const name = String((one && one.name) || '');
        if (!name) continue;
        const prev = box.items.get(name);
        const ok = !!(one && one.ok);
        if (!prev) box.items.set(name, { ok: ok, kind: String((one && one.kind) || ''), values: Number((one && one.values) || 0), unknown: unknown });
        else {
          if (ok) prev.ok = true;
          if (!unknown) prev.unknown = false;
          prev.values = Math.max(prev.values, Number((one && one.values) || 0));
        }
      }
    };
    /* 2.0.23.30：缩略图模式下 src/currentSrc 是 1×1 占位，原图身份在 data-kh-full-src。
     * 必须与 applyImgMarksTo 同源读 imgIdentity，否则 best 永远对不上，行结论会被撤销循环擦掉。 */
    for (const im of bodyEl.querySelectorAll('img')) collect(im, imgIdentity(im) || im.currentSrc || im.src);
    /* 【2.0.19.10 · 用户 m06263】占位图也是这一行里的落点：不扫它，勾了 `#占` 就没有行底色、
     * 没有 ✔ 一致 / ⚠ 待确认，用户看到的就是「比对结论不显示」。 */
    for (const ph of bodyEl.querySelectorAll('span.khin-imgph[data-khimg]')) collect(ph, ph.getAttribute('data-khimg'));
    for (const el of bodyEl.querySelectorAll('[data-khpdf]')) collect(el, el.getAttribute('data-khpdf'));

    /* 撤销上一轮画过、这一轮不再成立的行（换关键词 / 删掉比对项后不许留旧结论）。
     * 单测垫片不支持属性选择器 ⇒ 直接遍历 tr 看签名。 */
    for (const tr of bodyEl.querySelectorAll('tr')) {
      if (rows.has(tr) || !sigOf(tr)) continue;
      tr.removeAttribute('data-kh-imgcmp-sig');
      tintRow(tr, '');
      setCheckTip(tr, '');
      setVerdictMark(tr, '', '');
    }
    /* 旧版是标题格里的 ✓◐✗ 小符号：一律清掉（同一件事只许留一套呈现）。 */
    for (const mark of bodyEl.querySelectorAll('.kh-cmp-mark')) {
      if (mark.parentNode) mark.parentNode.removeChild(mark);
    }

    for (const entry of rows) {
      const tr = entry[0];
      const box = entry[1];
      const hit = [];
      const miss = [];
      const empty = [];
      const unknownNames = [];
      for (const pair of box.items) {
        const name = pair[0];
        const one = pair[1];
        if (one.ok) { hit.push(name); continue; }
        /* 【2.0.32】空文本（无法判定）的项不进「缺项」、不参与不一致。 */
        if (one.unknown) { unknownNames.push(name); continue; }
        miss.push(name);
        /* 「页面这个字段就没取到值」与「图上有值但文字不同」要分开说：前者去查字段名，后者才去查图。 */
        if (one.kind === 'need' && !(one.values > 0)) empty.push(name);
      }
      /* 缺项还要分两类：有基准值却没在图上找到 = 明确不一致；根本没取到基准值 = 无法判断。
       * 后者以前也涂成「不一致」的浅黄，用户分不出「对不上」和「没法比」。 */
      const gone = miss.filter((n) => empty.indexOf(n) < 0);
      const state = (!miss.length && !unknownNames.length) ? 'same' : (gone.length ? 'diff' : 'unknown');
      const lines = [];
      if (!miss.length && !unknownNames.length) {
        lines.push(R(V.imgCmpSameTip, { names: hit.join('、') }));
      } else {
        /* 有对上的项时把「有哪项、缺哪项」一起说（旧行为是用 ◐ 表达部分一致，
         * 现在没有 ◐ 了，信息只能落在悬停里）。 */
        if (gone.length && hit.length) lines.push(R(V.imgCmpPartTip, { names: hit.join('、'), missing: gone.join('、') }));
        else if (gone.length) lines.push(R(V.imgCmpDiffTip, { missing: gone.join('、') }));
        if (empty.length) lines.push(R(V.imgCmpEmptyTip, { names: empty.join('、') }));
        if (unknownNames.length) lines.push(R(V.imgCmpUnknownTip, { names: unknownNames.join('、') }));
        if (!lines.length) lines.push(R(V.imgCmpDiffTip, { missing: miss.join('、') }));
      }
      if (V.imgCmpRuleTip) lines.push(V.imgCmpRuleTip);
      const tip = lines.filter(Boolean).join('\n');
      const sig = state + '|' + hit.join('、') + '|' + miss.join('、') + (unknownNames.length ? '|' + unknownNames.join('、') : '');
      if (sigOf(tr) === sig) continue;
      tr.setAttribute('data-kh-imgcmp-sig', sig);
      tintRow(tr, colorOf(state));
      setCheckTip(tr, tip);
      setVerdictMark(tr, state, tip);
    }
  }

  /**
   * 命中词去重列表：一段识别文本里同一个词命中多次只留一块
   * （同一句，复制出来一样 —— 多块只是噪声）。
   * @param {{matched?:Array}} it OCR 条目
   * @returns {string[]}
   */
  function hitWords(it) {
    const out = [];
    const seen = Object.create(null);
    const list = (it && it.matched) || [];
    for (let i = 0; i < list.length; i++) {
      const w = list[i] && list[i].text ? String(list[i].text) : '';
      if (!w || seen[w]) continue;
      seen[w] = 1;
      out.push(w);
    }
    return out;
  }

  /**
   * 【2.0.14.5 · 用户 m13119】识别原文里该标出来的词 = 命中词 + 比对项里**对上的值**。
   * 旧实现只画命中词：比对配了 `#比` 时这些词被排除在命中之外（`cmp` 词不参与匹配），
   * 于是「比对一致」只剩一个绿框、原文里一个标记都没有，用户以为压根没命中。
   * 值取自条目上的 `cmpReqs`（`{name, kind, values}`），只取这一项 `ok` 且原文里真的出现的，
   * 长度限 2–40：既不会把整段说明当词标，也不会把「没取到值」的空数组画上去。
   */
  function ocrHits(it) {
    const out = hitWords(it);
    const seen = Object.create(null);
    const keyOf = (x) => {
      try {
        if (KH.TextNorm && typeof KH.TextNorm.keyOf === 'function') return KH.TextNorm.keyOf(x);
      } catch (e) { /* 退回小写去空白 */ }
      return String(x == null ? '' : x).replace(/\s+/g, '').toLowerCase();
    };
    for (const w of out) seen[keyOf(w)] = 1;
    const rawText = String((it && it.text) || '');
    /* 【2.0.24.18】与 judgeInfo / cmpJudge **共用同一个比较函数** `KH.ImgOcr.valueInText`
     * （全工程唯一的"值在图上"比较点）：不再自带 boundary:false + allowWeak:true 的另一套参数。
     * 判定用词边界、高亮不用的结果就是「高亮了却提示不一致」；判定不认的 short/weak 值
     * 这里也不标 —— 提示、高亮只认同一份结论。TextNorm 缺位时退回同口径的 findInText。 */
    const TN = KH.TextNorm;
    const valueHit = (w) => {
      const F = KH.ImgOcr;
      if (F && typeof F.valueInText === 'function') return !!F.valueInText(rawText, w);
      if (TN && typeof TN.findInText === 'function') return !!TN.findInText(rawText, w, { boundary: false });
      return rawText.toLowerCase().indexOf(String(w).toLowerCase()) >= 0;
    };
    const need = (w) => {
      const s = String(w == null ? '' : w).trim();
      if (s.length < 2 || s.length > 40 || seen[keyOf(s)]) return;
      let ok = false;
      try { ok = valueHit(s); } catch (e) { ok = false; }
      if (!ok) return;
      seen[keyOf(s)] = 1;
      out.push(s);
    };
    /* 【2.0.19.10 · 用户 m06263】比对项**名字**不是被比的内容。用户原话：
     * 「高亮的是著作权人和登记号，而不是抓取到的内容」。只有静态词比对（`kind === 'word'`，
     * 词本身就是要比的那段字）才标名字；字段型比对（`kind === 'need'`）只标**值**：
     * 先用判定时试过的 `tried`，下面的 `cmpReqs` 与「本图结构化行」两支会把值补齐。 */
    for (const one of ((it && it.cmp && it.cmp.items) || [])) {
      if (!one) continue;
      if (one.kind === 'word') { if (one.name) need(one.name); continue; }
      for (const v of (one.tried || [])) need(v);
    }
    /* 【2.0.14.6 · 用户 m13328】对比只在**一致**时不让图片变红框；识别原文的高亮两种情况都要有。
     * 所以这里不再按 `cmp.items[].ok` 过滤：值来自 ①这张图/PDF 自己抽出的结构化行（不一致时也写着值）
     * ②取到的候选值里确实出现在本文的那些。 */
    const rows = (function () {
      try { return (KH.OcrAuto.rowsFor(it) || []); } catch (e) { return []; }
    })();
    for (const req of ((it && it.cmpReqs) || [])) {
      if (!req || req.kind !== 'need') continue;
      const name = String(req.name || '');
      for (const row of rows) {
        const lb = String((row && row.label) || '');
        if (!lb || !name) continue;
        if (lb.indexOf(name) < 0 && name.indexOf(lb) < 0) continue;
        need(row.value != null ? row.value : row.val);
      }
      for (const v of (req.values || [])) need(v);
    }
    return out;
  }

  /**
   * 图片地址绝对化（只为了**比较**）：卡片里的 `<img src>` 由 `KH.Fetch.imgPlaceholder()` 归一成
   * 绝对地址，而 OCR 条目的 `src` 是引擎侧给的（可能是相对值）—— 两边放进同一个坐标系才能认出
   * "这张图卡片里已经有了"。没有 `location`（单测垫片）或解析失败时原样返回，绝不抛。
   */
  function absSrc(src) {
    const s = String(src == null ? '' : src);
    if (!s) return '';
    const base = (typeof location !== 'undefined' && location && location.href) ? location.href : '';
    if (!base) return s;
    try { return new URL(s, base).href; } catch (e) { return s; }
  }

  /**
   * 把识别原文里的命中词标出来（灯箱右侧「识别原文」栏）—— **只建文本节点**，不拼 HTML：
   * OCR 原文来自被识别的页面，`innerHTML` 拼进去等于把页面文本当代码。
   * 同一位置命中多个词时取最长的（`一对一` 不该被短词 `一` 切碎）；非命中段落整段复制，
   * 所以代理对（emoji）不会被从中间切开。
   * @param {Element} el 目标容器（先清空）
   * @param {string} text 识别原文
   * @param {string[]} words 命中词
   */
  function paintHits(el, text, words) {
    if (!el) return;
    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    /* 清空走 textContent = ''（垫片与真 DOM 同形）；下面一律用 appendChild 建**节点**，
     * 全程不碰 innerHTML —— OCR 原文是这个页面里的文本，不是可以当代码拼的东西。 */
    el.textContent = '';
    const full = String(text == null ? '' : text);
    if (!full) return;
    const list = (words || []).map((w) => String(w == null ? '' : w)).filter((w) => w)
      .sort((a, b) => b.length - a.length);
    if (!list.length) { el.appendChild(doc.createTextNode(full)); return; }
    /* 高亮区间与判定共用 TextNorm：大小写、全半角、OCR 字距/换行、零宽字符都能落到原文上。
     * 旧实现用不区分大小写的正则，遇到全角/插空白的同一词能判命中却画不出来。 */
    const TN = KH.TextNorm;
    const ranges = [];
    if (TN && typeof TN.findAllInText === 'function') {
      /* 折叠一次、向后推进找完全部命中：旧写法每找一个都把剩余文本重折一遍（长文本多词是平方级）。 */
      for (const w of list) {
        let hs = [];
        try { hs = TN.findAllInText(full, w, { boundary: false, allowWeak: true }); } catch (e) { hs = []; }
        for (const h of hs) if (h && h.end > h.start) ranges.push({ start: h.start, end: h.end });
      }
    } else if (TN && typeof TN.findInText === 'function') {
      for (const w of list) {
        let off = 0;
        for (;;) {
          let h = null;
          try { h = TN.findInText(full.slice(off), w, { boundary: false, allowWeak: true }); } catch (e) { h = null; }
          if (!h || h.end <= h.start) break;
          ranges.push({ start: off + h.start, end: off + h.end });
          off += h.end;
          if (off >= full.length) break;
        }
      }
    } else {
      /* 单元测试垫片若未挂 TextNorm，退回旧正则（生产环境 core 必先于本模块加载）。 */
      const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let re = null;
      try { re = new RegExp(list.map(escRe).join('|'), 'gi'); } catch (e) { re = null; }
      if (re) {
        let m;
        while ((m = re.exec(full))) {
          if (!m[0].length) { re.lastIndex++; continue; }
          ranges.push({ start: m.index, end: m.index + m[0].length });
        }
      }
    }
    if (!ranges.length) { el.appendChild(doc.createTextNode(full)); return; }
    const picked = pickHitRanges(ranges);
    paintHitRanges(el, full, picked);
  }

  /** 不重叠地挑出命中区间（同一位置取最长的那个：`一对一` 不该被短词 `一` 切碎）。 */
  function pickHitRanges(ranges) {
    const sorted = (ranges || []).slice().sort((a, b) => a.start - b.start || b.end - a.end);
    const picked = [];
    let lastEnd = 0;
    for (const r of sorted) {
      if (r.start < lastEnd) continue;
      picked.push(r);
      lastEnd = r.end;
    }
    return picked;
  }

  /** 把已算好的命中区间画进容器：只建文本节点与 `<mark>`（不拼 HTML），区间映射回原文。 */
  function paintHitRanges(el, full, picked) {
    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    el.textContent = '';
    let at = 0;
    for (const r of picked) {
      if (r.start > at) el.appendChild(doc.createTextNode(full.slice(at, r.start)));
      const mk = doc.createElement('mark');
      mk.className = 'kh-lb-hit';
      mk.textContent = full.slice(r.start, r.end);
      mk.title = KH.OcrCopy.VIEW.copySentence;
      el.appendChild(mk);
      at = r.end;
    }
    if (at < full.length) el.appendChild(doc.createTextNode(full.slice(at)));
  }

  /**
   * 【2.0.2.19 需求②⑤】这张图的 OCR 行有没有"列结构"（表格 / 横排两栏）。
   * 有 ⇒ 返回列带模型，`null` ⇒ 按纯文本渲染（旧行为）。
   * 分析在 `KH.ImgOcr.layout`（纯函数，吃 `linesOf` 的坐标），这里只做容错与"值不值得排表"的把关。
   * @param {string} src 图片地址（与 `textOf` 同键）
   */
  function ocrLayoutOf(src) {
    if (!src || !KH.ImgOcr || typeof KH.ImgOcr.linesOf !== 'function') return null;
    try {
      const lay = KH.ImgOcr.layout(KH.ImgOcr.linesOf(src));
      return (lay && lay.cols >= 2 && lay.rows && lay.rows.length) ? lay : null;
    } catch (e) { return null; }
  }

  /**
   * 把列带模型画进容器，命中词照样标红（复用 `paintHits` 的**建节点**写法，不用 innerHTML 拼原文）。
   * 表格 HTML 本身来自 `KH.ImgOcr.layoutHtml`（逐格转义过），所以这里可以安全 `innerHTML`。
   * @returns {boolean} true = 画成了表格；false = 调用方该走纯文本
   */
  function paintOcrTable(el, lay, words) {
    if (!el || !lay || !KH.ImgOcr || typeof KH.ImgOcr.layoutHtml !== 'function') return false;
    const html = KH.ImgOcr.layoutHtml(lay);
    if (!html) return false;
    el.innerHTML = html;
    const tds = el.querySelectorAll('td');
    const list = (words || []).map((w) => String(w == null ? '' : w)).filter((w) => w)
      .sort((a, b) => b.length - a.length);
    const TN = KH.TextNorm;
    if (!tds.length || !list.length || !TN || typeof TN.findAllInText !== 'function') {
      for (let i = 0; i < tds.length; i++) paintHits(tds[i], tds[i].textContent, words);
      return true;
    }
    /* 【2.0.24.18】把各格原文按渲染顺序拼起来查一次：值跨单元格（表格列带把一行拆成多格、
     * 或 OCR 把一个登记号切成两行）时，逐格各自找永远找不到 ⇒ 「比对一致却没有高亮」。
     * 格与格之间用**单个空格**隔开（TextNorm 的 foldTo 会把空白折掉、不会变成空行段落哨兵
     * ——空槽 td 会让 '\n' 拼接出现连续两个换行，那就把跨格的值截成两段了）。
     * 定位走同一套 findAllInText，再按格边界把命中的原文字符分回各自的 <td> 画 <mark>。 */
    const texts = [];
    let joined = '';
    for (let i = 0; i < tds.length; i++) {
      const t = String(tds[i].textContent || '');
      texts.push(t);
      joined += t;
      if (i < tds.length - 1) joined += ' ';
    }
    const ranges = [];
    for (const w of list) {
      let hs = [];
      try { hs = TN.findAllInText(joined, w, { boundary: false, allowWeak: true }); } catch (e) { hs = []; }
      for (const h of hs) if (h && h.end > h.start) ranges.push({ start: h.start, end: h.end });
    }
    const picked = pickHitRanges(ranges);
    if (!picked.length) return true;
    let base = 0;
    for (let i = 0; i < tds.length; i++) {
      const len = texts[i].length;
      const end = base + len;
      const local = [];
      for (const r of picked) {
        const s = Math.max(r.start, base);
        const e = Math.min(r.end, end);
        if (e > s) local.push({ start: s - base, end: e - base });
      }
      if (local.length) paintHitRanges(tds[i], texts[i], local);
      base = end + 1; /* +1 = 拼接时插入的空格 */
    }
    return true;
  }

  /**
   * 复制到剪贴板，返回 `Promise<boolean>`（false = 两条路都不通）。
   *
   * `navigator.clipboard` 在没有焦点/无权限时会 **reject**（不是抛异常），所以两条路都要接。
   * 兜底用临时 `<textarea>` + `execCommand('copy')`（老浏览器/无 clipboard API 时唯一能用的办法）。
   *
   * @param {string} text 要复制的文本
   * @param {Node} [hostEl] 临时节点的落点（优先面板 ShadowRoot：页面 observer 看不到影子树里的变动，
   *   不会因为"复制一下"就触发一次页面重建）。缺省挂 body。
   */
  function copyToClipboard(text, hostEl) {
    const txt = String(text == null ? '' : text);
    if (!txt) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(txt).then(() => true, () => legacyCopy(txt, hostEl));
    }
    return Promise.resolve(legacyCopy(txt, hostEl));
  }

  function legacyCopy(txt, hostEl) {
    try {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.setAttribute('data-kh-ext-ui', '1');       // 自身 UI 标记：不参与扫描/悬停
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
      const at = (hostEl && hostEl.isConnected) ? hostEl : document.body;
      at.appendChild(ta);
      ta.select();
      const ok = !!(document.execCommand && document.execCommand('copy'));
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  /* =================== 看大图（灯箱） ===================
   * 旧行为是 `window.open(src, '_blank')`（新标签页）——用户实测反馈："查看大图的效果是跳出新的标签页，
   * 或者下载。可以做成当前标签页展示大图么"。现改为**当前页内的灯箱**：
   *   · 单独一个 `[data-kh-ext-ui]` 宿主挂在 body 上（不放在面板的 ShadowRoot 里 ——
   *     否则会被面板的定位/尺寸裁剪，做不到"盖住整个视口"）；
   *   · 图片等比适配视口（max 92vw/86vh），不放大到失真以上；
   *   · 保留一个「在新标签页打开」的兜底入口（需要另存/发给别人时用）。
   *
   * v1.99.99.8 按用户要求补上**缩放 / 旋转 / 上一张 下一张**（相册只按同一个表格单元格归组）。
   *
   * v1.99.99.11 按用户实测再改三处交互：
   *   · **点图片不再退出**（用户原话："放大图点击图片就退出大图模式，这不符合预期"）——
   *     现在点图片是**拖动平移**（pointer 捕获；双击复位），只有**点图片以外的遮罩区域**才退出；
   *   · 「上一张 / 下一张」从下方工具条挪到**图片两侧**（48×48 大按钮，原来 30×26 太小按不准）；
   *     单张时**隐藏**（不是置灰 —— 绝对定位后隐藏不会再导致布局跳动）；
   *   · 张数指示留在下方工具条（`1 / 2`，tooltip 里写全"第 1 张 / 共 2 张"）。
   *
   * v1.99.99.12 又按用户实测微调三处：
   *   · **容器收紧 + 容器内点击一律不退出**：整块内容（[上一张][图][下一张] + 下方工具条）是一个
   *     **图片本体 / 控件栏 / 全文栏**之内点不关；点在图片周围的空白（或 Esc、关闭键）才关。
   *     【2.0.19.1 · m01400 第 1 条】容器外观已去掉（只剩图片 + 底部控件栏），旧口径「容器内不关」随之作废。
   *     （原来"点遮罩即关"的判定范围是整屏，紧贴图片的空白也会误关。）
   *   · 左右按钮**贴着图片**（容器内 flex 排布、间距 12px），不再钉在视口两端；
   *   · **放大后图片不再压住按钮**：图片 z-index 低于按钮与工具条（`transform` 不改布局盒，
   *     但会视觉溢出压到按钮上 → 按钮点不到；现在按钮/工具条都在图片之上）。
   * 平移有**边界**（最多把图挪到还能看见一角），缩放变化后会重新夹紧 —— 不会把图拖丢。
   */
  const LIGHTBOX_ID = 'kh-note-lightbox';
  const LIGHTBOX_ZOOM_MIN = 0.25;
  const LIGHTBOX_ZOOM_MAX = 8;
  const LIGHTBOX_ZOOM_STEP = 1.25;
  /** 平移边界：图可以摆到**整屏任意位置**，但至少要有这么多像素还留在视口内（不至于被拖丢）。
   * 旧口径是「图边贴视口边 + 60 余量」，图比视口小时被 Math.max(0, …) 压成 0 ⇒ 大图常态
   * （84vw < 视口宽）只剩 60px 可挪，用户反馈「拖动范围有点小」（T43 放开）。
   * 回程出口只有复位按钮与双击复位两处，都早已存在 —— 不需要新增恢复入口。 */
  const LIGHTBOX_PAN_KEEP = 120;
  const LIGHTBOX_STYLE = `
    /* 2.0.16.8（用户 m21072）：打开大图不再压暗整页 —— 用户要一边看大图一边对面板里的重要笔记。
     * 遮罩仍铺满视口（点空白关闭的判定靠它），但改成透明；层级必须降到面板（2147483646）之下，
     * 否则透明遮罩照样吃掉面板的点击。2.0.19.1 起不再有容器外观（无底色/描边/外环）。 */
    .kh-lb { position: fixed; inset: 0; z-index: 2147483400; background: transparent;
      display: flex; align-items: center; justify-content: center; cursor: default;
      /* 【2.0.19.5 · 用户 m04179】遮罩层**不拦截指针**：大图开着时页面其它内容照常可操作
       * （拖动滚动条、移动悬浮播放器/面板）。只有下面几块自家控件自己收事件。 */
      pointer-events: none; }
    .kh-lb[hidden] { display: none !important; }
    /* 容器：有界的一块（图片 + 左右按钮 + 下方工具条）。**容器内点击一律不关** —— 关闭只认容器外的遮罩。
     * v1.99.99.18 用户反馈："明确大图容器范围，目前没有做区分" → 容器给**实心底色 + 边框 + 圆角阴影**，
     * 与暗色遮罩明显区分；按钮也改成**不透明底色 + 描边 + 白字**，避免"按钮和图片颜色接近时看不清"。 */
    /* 【2.0.19.1 · m01400 第 1 条】大图模式不再有容器：舞台只负责排版（图片 + 下方控件栏），
     * 没有底色、描边、阴影、内边距 —— 用户原话"去掉容器，只保留图片"。关闭仍是「点图片外」。 */
    .kh-lb-stage {
      display: flex; flex-direction: column; align-items: center; gap: 8px;
      max-width: 96vw; max-height: 96vh;
      position: relative;
      padding: 0; border: 0; background: transparent; box-shadow: none;
      cursor: default; pointer-events: none;   /* 空白处让给页面（见 .kh-lb 注释） */
    }
    .kh-lb-row { position: relative; display: flex; align-items: center; gap: 12px; }
    /* 图片（2.0.1.15 需求 5 案④）：**大图尺寸完全不变** —— 全文栏移出这一行之后，行里只剩
     * 图片 + 左右按钮，84vw 的上限在任何视口都放得下（1920：行 1733 < 容器 1843；1280：行 1195 < 1228）。
     * 所以这里既不需要包裹层、也不需要 overflow 剪裁：「有全文 / 无全文」图宽完全相同。 */
    .kh-lb img { max-width: 84vw; max-height: 78vh; width: auto; height: auto;
      position: relative; z-index: 1;                 /* 图片在下层：放大溢出时不许压住按钮 */
      border-radius: 6px; box-shadow: 0 12px 40px rgba(0,0,0,.45); background: #fff;
      transform-origin: center center; transition: transform .12s ease-out;
      cursor: grab; touch-action: none; -webkit-user-drag: none; user-select: none;
      pointer-events: auto; }
    .kh-lb img.kh-lb-dragging { cursor: grabbing; transition: none; }
    /* 左右翻页：紧贴图片两侧（容器内 flex），大点击区（48×48）；层级高于图片。
     * 底色**不透明**（rgba(0,0,0,.42) 那种会被浅色图片透上来）→ 用实心底 + 亮描边 + 白字。 */
    /* 【2.0.19.21 · 用户 m11600】删掉图片两侧的翻页热区：翻页只走底栏 ‹ / › 与键盘 ← / →；
     * 图片上的左键单击改成「下一张」，「上一张」不再从图片点击走。 */
    .kh-lb-nav {
      position: relative; z-index: 2;
      flex: 0 0 auto;
      width: 34px; height: 26px; padding: 0;
      display: flex; align-items: center; justify-content: center;
      border: 1px solid rgba(255,255,255,.45); border-radius: 999px;
      background: #39404e; color: #fff;
      text-shadow: 0 1px 2px rgba(0,0,0,.6);
      font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }
    .kh-lb-nav:hover { background: #4b5464; border-color: rgba(255,255,255,.75); }
    .kh-lb-nav[hidden] { display: none !important; }
    /* 控件栏：居中一行，允许换行（窄视口下不溢出屏幕）。
     * 【2.0.19.3 · 用户 m03485】图片不要容器，但控件条自己要有底子 —— 否则浅色页面上
     * 白字按钮等于裸奔。所以底色只给 bar，舞台（.kh-lb-stage）保持透明。 */
    /* 【2.0.19.4 · 用户 m03704】控件栏**脱离舞台、固定在视口底部居中**：
     * 舞台会为了不压住重要笔记面板整体让开（左右留白），若栏跟着舞台走就会偏到一侧 ——
     * 用户要的是「菜单始终居中」，与图片、与全文栏的显隐都无关。 */
    .kh-lb-bar { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%);
      z-index: 2; display: flex; align-items: center; justify-content: center;
      flex-wrap: nowrap; gap: 8px; max-width: min(96vw, 900px);
      padding: 6px 10px; border: 1px solid rgba(255,255,255,.22); border-radius: 12px;
      background: rgba(18,22,30,.82); box-shadow: 0 6px 20px rgba(0,0,0,.35);
      -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
      font-size: 12px; color: #e8eef7; cursor: default; pointer-events: auto; }
    /* 工具条按钮：同样改成实心底色（原来是透明底 + 半透明边框，压在图上会糊成一片） */
    .kh-lb-btn, .kh-lb-open { height: 26px; padding: 0 10px; border: 1px solid rgba(255,255,255,.45);
      border-radius: 999px; background: #39404e; color: #fff;
      text-shadow: 0 1px 2px rgba(0,0,0,.6);
      font: inherit; font-size: 12px; cursor: pointer; }
    .kh-lb-btn { min-width: 30px; padding: 0 8px; }
    .kh-lb-btn:hover, .kh-lb-open:hover { background: #4b5464; border-color: rgba(255,255,255,.75); }
    .kh-lb-idx { min-width: 40px; text-align: center; opacity: .9; font-variant-numeric: tabular-nums; }
    .kh-lb-sep { opacity: .35; }
    /* 全文栏（2.0.1.15 需求 5 → T41 视觉重做 → T46 锚点修正 → 2.0.2.1 需求 4）：**独立的可拖动悬浮容器**。
     *   · position: fixed ⇒ 坐标按**视口**算（不再借 .kh-lb-row 当定位祖先）：拖到哪儿就停在哪儿，
     *     行变宽/变窄也不跟着飘。左/上/高由 JS 写（dockSide() 默认停靠、拖动时实时改写）。
     *   · 默认停靠 = **大图右侧并排**（dockSide 的首选位）；视口右侧放不下时退回**行内右侧**
     *     —— 那一档与 T46 定稿位逐像素一致（右缘让开 48px 导航键 + 12px 间隙），所以
     *     「结构上压不到 ‹/›」这条没有回退：T46 的病根是"浮层锚容器、导航锚行"两套基准错位，
     *     现在浮层两个位次都以**图的实际矩形**为基准算，且都不越进导航所在的那条带。
     *   · **默认可见**（用户 2.0.2.1 口径："默认在大图容器右侧并排展示"）——
     *     旧版"默认隐藏、点眼睛才弹出"已作废；眼睛按钮与浮层自带的 × 仍是**同一个状态**。
     *   · 仍然**不参与行宽分配**（脱流）⇒「有全文 / 无全文」图一样宽（T41 验收项，不许回退）；
     *     层级也仍高于图与导航（图 z-index:1、导航 z-index:2、本层 z-index:3）⇒ 放大溢出盖不住它。
     *   · 外壳只管分栏与圆角：标题栏（也是**拖动抓手**）与两个按钮固定，**滚动只在正文区**（.kh-lb-side-t）。 */
    .kh-lb-side {
      position: fixed; left: 0; top: 0; z-index: 3; pointer-events: auto;
      /* 【2.0.19 · 体检】宽度必须含边框：dockSide 写的是 style.width，若盒模型是 content-box，
       * 设 340 会渲染成 342（左右各 1px 边框）—— 于是「读回 offsetWidth 再写回去」每跑一次长 2px。 */
      box-sizing: border-box;
      width: 340px; max-width: calc(100vw - 16px); min-width: 220px; min-height: 140px;
      display: flex; flex-direction: column; overflow: hidden;
      border-radius: 12px; background: rgba(22,26,34,.97);
      border: 1px solid rgba(255,255,255,.22);
      box-shadow: 0 16px 48px rgba(0,0,0,.6);
      color: #e8eef7; font-size: 12px; line-height: 1.5;
    }
    .kh-lb-side[hidden] { display: none !important; }
  /* 2.0.19.26：侧栏「重试」按钮靠 hidden 属性显隐（.kh-lb-side-abtn 是 flex 布局，会把 hidden 覆盖掉） */
  .kh-lb-side-abtn[hidden] { display: none !important; }
    /* 【2.0.16.9 · 用户 m22479】右下角抓手：宽高都由用户自己拖，默认位固定不再跟着图走。 */
    .kh-lb-side-rs { position: absolute; right: 0; bottom: 0; z-index: 4; width: 16px; height: 16px;
      cursor: nwse-resize; touch-action: none; }
    .kh-lb-side-rs::after { content: ''; position: absolute; right: 4px; bottom: 4px;
      width: 7px; height: 7px; border-right: 2px solid rgba(255,255,255,.5);
      border-bottom: 2px solid rgba(255,255,255,.5); }
    .kh-lb-side-hd {
      display: flex; align-items: center; gap: 8px;
      padding: 7px 8px 7px 10px; border-bottom: 1px solid rgba(255,255,255,.13);
      user-select: none; -webkit-user-select: none;
      /* 标题栏 = 拖动抓手（需求 4）：抓手光标 + 不参与触屏滚动手势，pointermove 才收得到 */
      cursor: move; touch-action: none;
    }
    /* 抓手纹样：拖动这条通路没有天然的可发现性（不像按钮有边框），给一个淡纹当提示 */
    .kh-lb-side-hd::before { content: '⠿'; opacity: .5; font-size: 13px; line-height: 1; }
    .kh-lb-side-h { font-weight: 600; font-size: 12px; }
    /* 「共 N 行」是次要信息：靠 margin-right:auto 吃掉空档，把两个按钮顶到右侧 */
    .kh-lb-side-n { font-weight: 400; font-size: 11.5px; opacity: .55; margin-right: auto; }
    /* 容器自带的两个操作入口（复制 / 关闭）：同一个胶囊形态；复制成功转绿、失败转红并换文案 */
    .kh-lb-side-abtn {
      height: 24px; padding: 0 9px; border: 1px solid rgba(255,255,255,.35);
      border-radius: 999px; background: #39404e; color: #fff;
      font: inherit; font-size: 11.5px; line-height: 1; cursor: pointer;
    }
    .kh-lb-side-abtn:hover { background: #4b5464; }
    .kh-lb-side-abtn.ok { background: var(--success-strong, #15803d); color: #fff; }
    .kh-lb-side-abtn.bad { background: #fee2e2; color: #991b1b; }
    .kh-lb-side-x { min-width: 24px; padding: 0 6px; }
    /* 正文区：滚动与选中复制都在它身上（标签栏与按钮因此永远可见） */
    .kh-lb-side-t {
      flex: 1 1 auto; overflow: auto; padding: 10px 12px 12px;
      white-space: pre-wrap; word-break: break-word;
      user-select: text; -webkit-user-select: text; cursor: text;
      font-size: 12px; line-height: 1.7;
      scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.28) transparent;
    }
    .kh-lb-side-t::-webkit-scrollbar { width: 9px; }
    .kh-lb-side-t::-webkit-scrollbar-thumb { background: rgba(255,255,255,.26); border-radius: 999px; }
    .kh-lb-side-t::-webkit-scrollbar-track { background: transparent; }
    /* 【2.0.2.7 用户 m00292】识别原文里命中词的高亮（用户原话："点击大图显示 ocr 原文时，
     * 标红或高亮命中的词在哪里"）—— 底色高亮 + 深红字，两种都能看见；paintHits 只建
     * mark.kh-lb-hit，这里负责它长什么样。 */
    .kh-lb-hit {
      background: #fde047; color: #991b1b; font-weight: 600;
      border-radius: 3px; padding: 0 2px; cursor: pointer;
    }
    /* 点一下就复制整句（反馈与面板词块同一套视觉语言：绿=复制上了，红=两条路都不通）。
     * 【为什么高亮词可点】原来"点词复制整句"的入口长在面板那一行的词块上，图折进卡片之后那一行
     * 不再重复画 ⇒ 能力搬到这里，不丢：命中词在原文里，点它复制的就是它所在的那句话。 */
    .kh-lb-hit.copied { background: #bbf7d0; }
    .kh-lb-hit.failed { background: #fecaca; color: #7f1d1d; }
    /* 【2.0.2.19 需求②⑤】OCR 全文排成表格时（图里是表格 / 横排两栏）。
     * 容器是 white-space: pre-wrap 的，表格必须自己把空白规则收回去 —— 否则单元格里的
     * 缩进会被原样放大，列宽全被空格吃掉。 */
    .kh-ocr-table {
      border-collapse: collapse; white-space: normal; width: 100%;
      font-size: 12px; line-height: 1.6;
    }
    .kh-ocr-table td {
      padding: 1px 8px 1px 0; vertical-align: top; border-bottom: 1px solid rgba(255,255,255,.10);
    }
    .kh-ocr-table tr:last-child td { border-bottom: 0; }
    .kh-ocr-table td.kh-ocr-wide { padding-right: 0; color: rgba(255,255,255,.92); }
    /* 【2.0.6.5 需求②】灯箱里的 PDF 占位牌：不加载任何源文件，只告诉用户"这份是 PDF"，
     * 全文与命中在右侧那一栏。 */
    /* 【2.0.19.1 · m01400 第 2 条 A】占位牌明显做小：原来 420×300 在无容器的舞台上像一块大白板，
     * 用户要"PDF 占位符缩小宽度"。改成一块窄牌（180 宽、按内容高），正文仍去右侧全文栏看。 */
    .kh-lb-pdfbox {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 6px; width: min(200px, 60vw); min-height: 96px; padding: 14px 12px; border-radius: 8px;
      background: rgba(22,26,34,.9); box-shadow: inset 0 0 0 1px rgba(255,255,255,.2);
      color: rgba(255,255,255,.9); user-select: none; pointer-events: auto;
    }
    .kh-lb-pdfbox[hidden] { display: none; }
    .kh-lb-pdfmark { font-size: 18px; font-weight: 800; letter-spacing: 1px; color: #f87171; }
    .kh-lb-pdfname {
      font-size: 12px; color: rgba(255,255,255,.72); max-width: 100%; text-align: center;
      word-break: break-all;
    }
    /* 【2.0.16.8 · 用户 m22343】PDF 本体进容器：字节由后台取回（带 cookie），这里用 blob: 交给
     * 浏览器内建 PDF 阅读器渲染 —— 不引 pdf.js、零新增体积；取不到时退回上面的占位牌并写原因。 */
    /* 【2.0.19.7 · 用户 m05263】遮罩层给页面让出了指针（.kh-lb / .kh-lb-stage 都是 pointer-events:none），
     * 子元素必须各自把指针要回来 —— 之前只写了 img / bar / side / pdfbox，漏了这块 iframe，
     * 于是 PDF 内建阅读器整块惰性：滚不动、点不了、缩放失效。 */
    .kh-lb-pdfframe {
      width: min(84vw, 900px); height: min(78vh, 860px);
      border: 0; border-radius: 6px; background: #fff;
      box-shadow: 0 12px 40px rgba(0,0,0,.45);
      position: relative; z-index: 1; pointer-events: auto;
    }
    .kh-lb-pdfframe[hidden] { display: none; }
    .kh-lb-pdfstate {
      font-size: 12px; line-height: 1.5; color: rgba(255,255,255,.72); max-width: 100%;
      text-align: center; word-break: break-all;
    }
    /* 【已删】原来这里有一条 has-side 后代选择器（"全文栏出现就把图片收窄"）：
     *   · 它本来就是**死规则** —— 类挂在 .kh-lb 自身、不在它的祖先链上，选择器要求的后代关系
     *     永远不成立（真机实测匹配数为 0），真实生效的一直只有上面 .kh-lb img 的 84vw；
     *   · 它表达的口径（图给全文栏让位）也已被用户否决：全文栏是浮层，大图尺寸不变。
     * 所以是**删除**，不是改选择器。注释里不留旧规则的数值，免得看着像还有这条规则。 */
  `;

  /** 【2.0.8.14 需求②】入场动画只播一次（造壳那一刻），此后无论显示多少次都直接呈现。
   *  用户反复报「悬窗无端闪烁」，其中一条独立成因就是这里：`.khin-panel`
   *  把 `animation: khin-in` 挂在自己身上，而 `hidden` 一翻转（空结果 hide→show）
   *  `display:none → block` 就会让动画从头重播：
   *  opacity 0 → 1 再叠一个 translateY(-6px) → 0，肉眼就是"整个窗闪一下"。
   *  改成按类名播一次、`animationend`（或兜底 400ms）立刻摘类 —— 动画与"显示"解耦。 */
  function playEnter(el) {
    if (!el || !el.classList || typeof el.addEventListener !== 'function') return;
    el.classList.add('khin-enter');
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      try { el.classList.remove('khin-enter'); } catch (e) { /* 节点已卸载 */ }
    };
    el.addEventListener('animationend', stop, { once: true });
    /* 兜底：动画播放途中被隐藏时浏览器取消动画、不派 `animationend`；
     * 垫片环境也没有动画事件。到点一律摘掉，保证下一次显示绝不重播。 */
    setTimeout(stop, 400);
  }

  /** 【2.0.8.13 需求①】把「超出一行」的内容格收成一行（自适应省略）。
   *  【2026-11-11 需求③】修「超链接 + 只显示一行」反复跳动：
   *  旧写法每一轮都先把 `.kh-val-tight` 摘掉、量 scrollHeight、再决定加不加回去 ——
   *  摘掉的那一帧就是「完全展开」，而 `-webkit-line-clamp`（display:-webkit-box）本身会改变
   *  盒子的排版上下文，clientWidth 也跟着变 ⇒ 缓存键永远对不上 ⇒ 每轮都摘/加一次，
   *  用户看到的就是「反复跳动、像要展开」。
   *  现在：① 宽度改用**单元格内容宽**（与 clamp 无关），② 量高度用**离屏克隆**（不碰可见元素），
   *  ③ 同一个「文字+宽度」只量一次，结果记在 `__khClipNeed`，之后只做幂等的 class 校准。 */
  function clipContentWidth(el) {
    const td = (el.closest && el.closest('td')) || el.parentElement;
    if (!td) return el.getBoundingClientRect().width;
    try {
      const cs = window.getComputedStyle(td);
      const pl = parseFloat(cs.paddingLeft) || 0;
      const pr = parseFloat(cs.paddingRight) || 0;
      return Math.max(0, td.clientWidth - pl - pr);
    } catch (e) {
      return el.getBoundingClientRect().width;
    }
  }

  /** 离屏克隆量高度：可见元素一个 class 都不动，所以不会有「展开一帧」。 */
  function clipOverflow(el, width) {
    let cs;
    try { cs = window.getComputedStyle(el); } catch (e) { return false; }
    const fs = parseFloat(cs.fontSize) || 12;
    const lh = parseFloat(cs.lineHeight) || fs * 1.6;
    const probe = el.cloneNode(true);
    probe.removeAttribute('id');
    probe.classList.remove('kh-val-tight');
    probe.style.position = 'absolute';
    probe.style.left = '-99999px';
    probe.style.top = '0';
    probe.style.width = Math.max(1, width) + 'px';
    probe.style.visibility = 'hidden';
    probe.style.pointerEvents = 'none';
    probe.style.display = 'block';
    probe.style.webkitLineClamp = 'unset';
    probe.style.overflow = 'visible';
    (el.parentNode || el).appendChild(probe);
    const h = probe.scrollHeight || probe.offsetHeight || 0;
    if (probe.parentNode) probe.parentNode.removeChild(probe);
    return h > lh * 1.35;
  }

  /** 【2.0.20.4 · 用户 m17402 ①】复制按钮取的是**完整值**：优先 data-khfull（抓取时写进去的全文），
   *  没有才退回可见文字。绝不能直接读 textContent —— 那只是被裁到一行的那半句。 */
  function valFullTextOf(el) {
    const full = el && el.getAttribute ? el.getAttribute('data-khfull') : '';
    if (full != null && full !== '') return String(full);
    return String((el && el.textContent) || '');
  }

  /* 【2026-12-15 · 用户 m05383 需求⑤】复制回执直接在原位置呈现：
   * 成功时被点的值变为浅绿「✓ 已复制」，失败时变为浅红并说明手动复制；
   * 不再往影子根底部塞 fixed 胶囊。只写 data 属性，值自身文本不变。 */
  const COPY_TOAST_OK_MS = 500;
  const COPY_TOAST_FAIL_MS = 2200;

  function flashCopyDone(el, ok) {
    const good = ok !== false;
    if (el && typeof el.setAttribute === 'function') {
      if (el.__khCopyTimer) clearTimeout(el.__khCopyTimer);
      const vv = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
      if (good) { el.setAttribute('data-kh-copied', '1'); el.removeAttribute('data-kh-copy-failed'); }
      else { el.setAttribute('data-kh-copy-failed', '1'); el.removeAttribute('data-kh-copied'); }
      el.setAttribute('data-kh-copy-text', (good ? '✓ ' : '! ') + (good ? (vv.valCopied || '已复制') : (vv.valCopyFail || '复制失败')));
      el.__khCopyTimer = setTimeout(() => {
        el.removeAttribute('data-kh-copied');
        el.removeAttribute('data-kh-copy-failed');
        el.removeAttribute('data-kh-copy-text');
        delete el.__khCopyTimer;
      }, good ? COPY_TOAST_OK_MS : COPY_TOAST_FAIL_MS);
    }
  }

  /** 点内容直接复制（2026-12-14 用户口径，取代绝对定位的 .kh-val-copy 按钮以免遮挡）。
   *  - 只认真正的值区域：按钮（含登记号核验徽标）、折叠 summary、表单控件都放行原行为；
   *  - 配了单行展示（~）又配了链接（*）的字段：普通左键点链接时「既复制全文，也照常跳转」，
   *    不再用 preventDefault 把 <a> 的默认导航吞掉；Ctrl/⌘ + 点击只交给浏览器打开，中键同理；
   *  - 键盘 Tab 到值上按 Enter / 空格也能复制；右键与带修饰键的点击不抢；
   *  - 用户已经拖选了文字时不自动复制，保留手动选中复制的习惯。 */
  function ensureDirectCopy(el, getText) {
    if (!el || typeof el.addEventListener !== 'function' || el.__khDirectCopy) return el;
    el.__khDirectCopy = true;
    const vv = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
    if (typeof el.setAttribute === 'function') {
      el.setAttribute('data-kh-clickcopy', '1');
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
      if (el.tagName !== 'TD' && !el.hasAttribute('role')) el.setAttribute('role', 'button');
      const copyTitle = vv.valClickCopy || '点击复制';
      if (!el.hasAttribute('title')) el.setAttribute('title', copyTitle);
      /* 比对详情可能先写进 title（setCheckTip 会保存底文案）。这里补记复制提示为底文案，
       * 结论撤回后仍然保留「点击复制」，不会把先到的结论说明当成永久底值。 */
      if (!el.hasAttribute('data-kh-base-title') || el.getAttribute('data-kh-base-title') === '') {
        el.setAttribute('data-kh-base-title', copyTitle);
      }
      if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', vv.valClickCopy || '点击复制');
    }
    const interactive = 'a,button,input,textarea,select,details,summary,label,[role="button"],.khin-reg-flag,.kh-verdict,.kh-val-copy';
    const act = (ev) => {
      if (!ev) return;
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      const target = ev.target && ev.target.nodeType === 1 ? ev.target : null;
      if (target && target !== el) {
        for (let x = target; x && x !== el; x = x.parentElement || x.host) {
          if (x.nodeType === 1 && typeof x.matches === 'function' && x.matches(interactive)) {
            /* ~* 同时配置：链接是唯一例外——普通左键继续冒泡到复制逻辑，但不阻止导航；
             * 带修饰键的点击在上面已放行。其他交互控件仍只走它们自己的行为。 */
            if (x.tagName === 'A') break;
            return;
          }
        }
      }
      if (ev.type === 'click') {
        const sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
        if (sel && sel.rangeCount && !sel.isCollapsed && String(sel.toString() || '').trim()) return;
      }
      const txt = String(getText() == null ? '' : getText()).trim();
      if (!txt) return;
      if (ev.stopPropagation) ev.stopPropagation();
      copyToClipboard(txt, el).then((ok) => { flashCopyDone(el, ok); });
    };
    el.addEventListener('click', act);
    el.addEventListener('keydown', (ev) => {
      if (!ev || (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar')) return;
      if (ev.target && ev.target !== el) return;
      if (ev.preventDefault) ev.preventDefault();
      act(ev);
    });
    return el;
  }

  function syncValCopy(el, need) {
    /* 值盒存在就支持点值复制（不论有没有被收成一行、有没有省略）。
     * 旧名字保留给既有调用方/导出；不再生成按钮，need 只为兼容旧签名。 */
    need = true;
    ensureDirectCopy(el, () => valFullTextOf(el));
  }

  /* 【2.0.20.7 · 用户 m18169 ①】自动抓取进表的「登记号」默认带复制按钮（其他字段不加）：
   * 与「只展示一行」的复制按钮共用样式与文案，但判定只看行名 —— 没勾单行展示也要有。
   * 复制内容取 Sources.cellValue：它会剥掉判定小标/证据行，并优先 data-khfull 的全文。 */
  const FIELD_COPY_LABELS = ['登记号'];

  function fieldCopyText(td) {
    /* 值格里可能挂着核验徽标等自有 UI：先克隆并剥掉，避免把徽标文字拼进登记号；
     * cellValue 仍优先取 data-khfull，兼容「只显示一行 / 最多 N 字」的完整值。 */
    let src = td;
    if (td && typeof td.cloneNode === 'function') {
      src = td.cloneNode(true);
      if (src.querySelectorAll) {
        const ui = src.querySelectorAll('button, .khin-reg-flag, .kh-val-copy, .kh-verdict, .kh-policy-flag, .kh-evidence, .kh-table-more, .kh-val-suspect, .kh-auto-kids');
        for (let i = ui.length - 1; i >= 0; i -= 1) if (ui[i].parentNode) ui[i].parentNode.removeChild(ui[i]);
      }
    }
    const S = (typeof KH !== 'undefined' && KH && KH.Compare && KH.Compare.Sources) || null;
    if (S && typeof S.cellValue === 'function') {
      try {
        const v = String(S.cellValue(src) || '').trim();
        if (v) return v;
      } catch (e) { /* 取不到就退回可见文字 */ }
    }
    return String((src && src.textContent) || '').trim();
  }

  function decorateCopyFields(root) {
    if (!root || !root.querySelectorAll) return;
    const S = (typeof KH !== 'undefined' && KH && KH.Compare && KH.Compare.Sources) || null;
    const tables = root.querySelectorAll('table.kh-table-fetch');
    for (let i = 0; i < tables.length; i += 1) {
      const rows = tables[i].querySelectorAll ? tables[i].querySelectorAll('tr') : [];
      for (let j = 0; j < rows.length; j += 1) {
        const tds = rows[j].querySelectorAll ? rows[j].querySelectorAll('td') : [];
        if (!tds || tds.length < 2) continue;
        let label = '';
        if (S && typeof S.labelText === 'function') {
          try { label = String(S.labelText(tds[0]) || '').trim(); } catch (e) { label = ''; }
        }
        if (!label) label = String((tds[0] && tds[0].textContent) || '').trim();
        if (FIELD_COPY_LABELS.indexOf(label) < 0) continue;
        const td = tds[1];
        const box = td.querySelector ? td.querySelector('.kh-val-box') : null;
        if (box) ensureDirectCopy(box, () => fieldCopyText(td));
        else {
          if (td.classList) td.classList.add('kh-val-copy-host');
          ensureDirectCopy(td, () => fieldCopyText(td));
        }
      }
    }
    /* 自动抓取进表的登记号是父字段 td 里的 .kh-auto-kv 子项，不是独立 tr：
     * 点这一项的值（.kh-auto-v）直接复制纯登记号；截图、其他字段、折叠摘要、核验徽标各管各的。 */
    const kvs = root.querySelectorAll('.kh-auto-kv');
    for (let i = 0; i < kvs.length; i += 1) {
      const k = kvs[i].querySelector ? kvs[i].querySelector('.kh-auto-k') : null;
      const v = kvs[i].querySelector ? kvs[i].querySelector('.kh-auto-v') : null;
      /* 【2026-12-16】子项值不再带可见字段名，归属优先读 data-kh-label；旧 DOM 仍回退 .kh-auto-k。 */
      const label = String((kvs[i].getAttribute && kvs[i].getAttribute('data-kh-label'))
        || (k && k.textContent) || '').replace(/\s+/g, '');
      if (!v || FIELD_COPY_LABELS.indexOf(label) < 0) continue;
      ensureDirectCopy(v, () => fieldCopyText(v));
    }
  }

  function clipValueBoxes(root) {
    if (!root || !root.querySelectorAll) return;
    const boxes = root.querySelectorAll('.kh-table .kh-val-box');
    for (let i = 0; i < boxes.length; i++) {
      const el = boxes[i];
      /* 未挂载时量不出真实高度，此时连类名都别动。 */
      if (!el.isConnected) continue;
      const txt = String(el.textContent || '');
      const measured = Math.round(clipContentWidth(el) * 10) / 10;
      const tight = el.classList.contains('kh-val-tight');
      /* 【2.0.10 需求④】宽度只增不减：`.kh-val-tight` 换成 `display:-webkit-box` 后，
       * 表格自动布局会跟着变（内容格变窄 → 表格重算 → 用更窄的宽度重判 → 判成「放得下」
       * → 摘掉 clamp → 又变宽…）。用户看到的就是「反复试图展开 + 闪烁」。
       * 同一段文字只认历史最大宽度；文字变了才重新取基准。 */
      const w = (typeof el.__khClipBase === 'number' && el.__khClipTxt === txt)
        ? Math.max(measured, el.__khClipBase)
        : measured;
      el.__khClipBase = w;
      /* 同一段文字 + 同一个宽度 ⇒ 结果不会变：只做幂等校准，一次量都不做。 */
      if (el.__khClipTxt === txt && el.__khClipW === w && typeof el.__khClipNeed === 'boolean') {
        if (el.__khClipNeed !== tight) el.classList.toggle('kh-val-tight', el.__khClipNeed);
        syncValCopy(el, el.__khClipNeed);
        continue;
      }
      const need = clipOverflow(el, w);
      el.__khClipTxt = txt;
      el.__khClipW = w;
      el.__khClipNeed = need;
      if (need !== tight) el.classList.toggle('kh-val-tight', need);
      syncValCopy(el, need);
    }
  }
  /** 下一帧再量（卡片刚插进 DOM，样式与换行还没落定；双 rAF 是稳妥写法）。 */
  /** 标题列按「内容优先」分配宽度（2026-12-14 用户口径）：
   *  表格始终 width:100% 填满卡片；宽度够时标题单行完整显示，不够时收窄标题列，把至少 60% 留给内容格。
   *  旧实现只松 .kh-lbt 的 max-width，父格 width:6.5em 仍把标题挤成两行；而且把上一次写下的 none
   *  当成「原值」，面板拖窄重算时再也收不回来。现在每次都从自然态重新量，不保存/恢复推测的旧值。
   *  ① 探测态：标题不换行、不限宽、列宽 auto，量出每个标题的真实单行宽度与边框/内边距开销。
   *  ② 决策：标题列预算 = 40% 可用宽度（内容保底 60%）；自然宽度放得进预算就整列给足，否则收到预算并单行裁切。
   *  ③ 窄面板容器查询会把行改成上下两行（display:grid），此时标题独占一行，按整行宽度判断，不套 40% 预算。
   *  整张表共用列宽；统一先写探测态、再统一读、最后统一写回，避免逐表读写造成布局抖动。 */
  function fitLabelCaps(root) {
    if (!root || !root.querySelectorAll) return;
    const tables = root.querySelectorAll('table.kh-table');
    const jobs = [];
    for (let i = 0; i < tables.length; i += 1) {
      const tb = tables[i];
      if (!tb || !tb.style || typeof tb.style.setProperty !== 'function') continue;
      const box = tb.parentElement;
      const avail = box && typeof box.clientWidth === 'number' ? box.clientWidth : 0;
      if (!avail) continue;                        // 未挂载/量不出宽度：一个像素都不改
      const win = (tb.ownerDocument && tb.ownerDocument.defaultView)
        || (typeof window !== 'undefined' ? window : null);
      const gcs = win && win.getComputedStyle ? (el) => win.getComputedStyle(el) : null;
      const tr = typeof tb.querySelector === 'function' ? tb.querySelector('tr') : null;
      const stacked = !!(gcs && tr && gcs(tr).display === 'grid');
      jobs.push({ tb: tb, avail: avail, gcs: gcs, stacked: stacked });
    }
    if (!jobs.length) return;
    for (let i = 0; i < jobs.length; i += 1) {
      const st = jobs[i].tb.style;
      st.setProperty('--kh-lbt-maxw', 'none');
      st.setProperty('--kh-lbt-ws', 'nowrap');
      st.setProperty('--kh-lbt-cellw', 'auto');
    }
    for (let i = 0; i < jobs.length; i += 1) {
      const j = jobs[i];
      j.natural = 0;
      j.overhead = 0;
      j.clipped = false;
      try {
        const labels = typeof j.tb.querySelectorAll === 'function'
          ? j.tb.querySelectorAll('.kh-table-label .kh-lbt') : [];
        for (let k = 0; k < labels.length; k += 1) {
          const r = labels[k].getBoundingClientRect ? labels[k].getBoundingClientRect() : null;
          if (r && r.width > j.natural) j.natural = r.width;
        }
        const firstTd = typeof j.tb.querySelector === 'function' ? j.tb.querySelector('.kh-table-label') : null;
        const cs = j.gcs && firstTd ? j.gcs(firstTd) : null;
        if (cs) {
          const px = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
          /* 边框折叠时两格共用一条线，按左右各一条计会多 1px；宁可多留 1px 给分隔线，也不抠内容列。 */
          j.overhead = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth);
        }
        /* 没有标题的表格或纯 mock：保留旧的整表溢出判据，避免把未知当成「装得下」。 */
        if (!labels.length || !j.gcs) {
          const tw = j.tb.getBoundingClientRect ? j.tb.getBoundingClientRect().width : 0;
          j.clipped = tw > j.avail + 0.5;
        }
      } catch (e) { j.clipped = true; }
    }
    for (let i = 0; i < jobs.length; i += 1) {
      const j = jobs[i];
      const st = j.tb.style;
      if (!j.gcs) {
        /* 单测里的极简 mock 没有真实布局：只要表格没溢出就保持放宽，溢出则给一个确定的上限。 */
        if (j.clipped) {
          st.setProperty('--kh-lbt-cellw', 'auto');
          st.setProperty('--kh-lbt-ws', 'normal');
          st.setProperty('--kh-lbt-maxw', '8em');
        }
        continue;
      }
      const need = Math.ceil(j.natural + j.overhead);
      /* 上下两行时标题不占内容列宽度，整行可用；并排两列时为内容保底 60%。 */
      const budget = j.stacked ? j.avail : Math.floor(j.avail * 0.4);
      const full = need <= budget;
      if (j.stacked) {
        st.setProperty('--kh-lbt-cellw', 'auto');
        st.setProperty('--kh-lbt-ws', full ? 'nowrap' : 'normal');
        st.setProperty('--kh-lbt-maxw', full ? 'none' : Math.max(0, budget - j.overhead) + 'px');
      } else {
        const width = full ? need : Math.max(1, budget);
        st.setProperty('--kh-lbt-cellw', width + 'px');
        st.setProperty('--kh-lbt-ws', full ? 'nowrap' : 'normal');
        st.setProperty('--kh-lbt-maxw', full ? 'none' : Math.max(0, width - j.overhead) + 'px');
      }
      j.decided = true;
    }
  }

  function scheduleFit(root) {
    if (!root) return;
    const run = () => fitLabelCaps(root);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function scheduleClip(root) {
    if (!root) return;
    const run = () => clipValueBoxes(root);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run));
    else setTimeout(run, 16);
  }

  /** 打开灯箱。`gallery`/`index` 为同一单元格内的相册（省略即单张）。返回是否打开成功 */
  function openLightbox(src, alt, gallery, index) {
    if (!src || !LIGHTBOX_SRC_OK.test(src)) return false;   // javascript: 等不处理
    let host = document.getElementById(LIGHTBOX_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = LIGHTBOX_ID;
      host.setAttribute('data-kh-ext-ui', '1');             // 自身 UI 标记：不参与扫描/悬停命中
      const sr = host.attachShadow({ mode: 'open' });
      sr.innerHTML = '<style>' + LIGHTBOX_STYLE + '</style>' +
        '<div class="kh-lb" hidden>' +
        '<div class="kh-lb-stage">' +
        '<div class="kh-lb-row">' +
        /* 【2.0.19.1 · m01400 第 1 条】上一张/下一张已合并到下方控件栏（不再贴着图两侧），
         * 这里只留图片本身 —— 大图模式不再有"容器"外观。 */
        /* 【2.0.6.5 需求②】PDF 条目在灯箱里不渲染源文件（用户口径：无需展示 pdf 源文件），
         * 只摆一块占位牌，右侧全文栏照常给抽出来的全文与命中词。 */
        '<div class="kh-lb-pdfbox" hidden><span class="kh-lb-pdfmark">PDF</span><span class="kh-lb-pdfname"></span><span class="kh-lb-pdfstate"></span></div>' +
        '<iframe class="kh-lb-pdfframe" hidden title="PDF"></iframe>' +
        '<img class="kh-lb-img" alt="">' +
        /* 【2.0.19.21 · 用户 m11600】图片上的翻页 UI 已删：不再有两侧热区，翻页靠底栏与键盘。 */
        /* 全文栏（T46）：DOM 顺序 = 图 → 导航（‹/›）→ 浮层。浮层排在行内最后，与两个导航键共用
         * 同一个定位祖先（.kh-lb-row 的 position:relative），右缘只可能落在导航外侧的间隙里 ——
         * 上一版把它挂成容器的直接子元素（行与工具条之后）时，真机实测它压住 › 按钮达 48px
         * （= 整个按钮宽）并挡住点击；根因与修法见 .kh-lb-side 的几何注释。 */
        '<div class="kh-lb-side" hidden>' +
        '<div class="kh-lb-side-hd">' +
        '<span class="kh-lb-side-h"></span>' +
        '<span class="kh-lb-side-n"></span>' +
        '<button class="kh-lb-side-abtn kh-lb-copy" type="button"></button>' +
        '<button class="kh-lb-side-abtn" type="button" data-kh-lb-retry="1" hidden></button>' +
        '<button class="kh-lb-side-abtn kh-lb-side-x kh-lb-sidehide" type="button">×</button>' +
        '</div>' +
        '<div class="kh-lb-side-t" data-kh-lb-text="1"></div>' +
        '<span class="kh-lb-side-rs"></span>' +
        '</div>' +
        '</div>' +
        /* 控件栏：图片下方**居中**一行 —— 翻页 ‹ › 与缩放/旋转/全文栏/关闭并入同一条。
         * 原来 ‹ › 贴在图两侧、工具条在下面，改成一条后看图区只剩图片本身。 */
        /* 【2.0.19.4 · 用户 m03704】控件栏顺序改成「翻页一组 | 缩放一组 … | 打开」，
         * 且整条栏固定在**视口居中**（CSS position:fixed），不受舞台让开面板的位移影响。 */
        '<div class="kh-lb-bar">' +
        '<button class="kh-lb-nav kh-lb-prev" type="button" title="' + KH.OcrCopy.VIEW.lbPrev + '" aria-label="' + KH.OcrCopy.VIEW.lbPrev + '">‹</button>' +
        '<span class="kh-lb-idx"></span>' +
        '<button class="kh-lb-nav kh-lb-next" type="button" title="' + KH.OcrCopy.VIEW.lbNext + '" aria-label="' + KH.OcrCopy.VIEW.lbNext + '">›</button>' +
        '<span class="kh-lb-sep">|</span>' +
        '<button class="kh-lb-btn kh-lb-out" type="button" title="' + KH.OcrCopy.VIEW.lbOut + '">－</button>' +
        '<button class="kh-lb-btn kh-lb-in" type="button" title="' + KH.OcrCopy.VIEW.lbIn + '">＋</button>' +
        '<button class="kh-lb-btn kh-lb-rot" type="button" title="' + KH.OcrCopy.VIEW.lbRot + '">⟳</button>' +
        '<button class="kh-lb-btn kh-lb-reset" type="button" title="' + KH.OcrCopy.VIEW.lbResetTip + '">' + KH.OcrCopy.VIEW.lbReset + '</button>' +
        '<button class="kh-lb-btn kh-lb-sidebtn" type="button" hidden></button>' +
        /* 2.0.16.8（用户 m21072）：显式关闭。以前只有 Esc 与点容器外两条隐性通路，
         * 去掉暗色遮罩后「点外面」不再一眼看得出来，必须有一个看得见的出口。 */
        '<button class="kh-lb-btn kh-lb-close" type="button"></button>' +
        '<span class="kh-lb-sep">|</span>' +
        '<button class="kh-lb-open" type="button">' + KH.OcrCopy.VIEW.lbOpen + '</button>' +
        /* 【2.0.19.1 · m01400 第 1 条】操作提示整句删掉（用户点名要删）：
         * 滚轮/拖动/双击复位都是手势，写在界面上只占地方。 */
        '</div>';
      const box = sr.querySelector('.kh-lb');
      const img = sr.querySelector('.kh-lb-img');
      const pdfBox = sr.querySelector('.kh-lb-pdfbox');
      const pdfName = sr.querySelector('.kh-lb-pdfname');
      const pdfFrame = sr.querySelector('.kh-lb-pdfframe');
      const pdfState = sr.querySelector('.kh-lb-pdfstate');
      const MSG = (KH && KH.MSG) || {};
      /* 【2.0.16.8 · m22343】每份 PDF 的字节缓存（src → { loading } / { url } / { error }）：
       * 同一份反复开关不必重复下载；blob: 地址只在这次打开期间有效，close() 统一回收。 */
      const pdfCache = (host._pdfCache = host._pdfCache || {});
      const prev = sr.querySelector('.kh-lb-prev');
      const next = sr.querySelector('.kh-lb-next');
      /* 【2.0.19.21 · 用户 m11600】图片两侧的翻页热区整套已删除（DOM / CSS / 摆位函数 / resize 监听）。 */
      const idxEl = sr.querySelector('.kh-lb-idx');
      /* 右侧全文栏（用户 m00631 口径：全文不再占据面板，点图放大后看这里）——
       * 标题文案也来自唯一真源 KH.OcrCopy，面板不许自己写中文。 */
      const side = sr.querySelector('.kh-lb-side');
      const sideText = sr.querySelector('.kh-lb-side-t');
      const sideLines = sr.querySelector('.kh-lb-side-n');
      const sideCopy = sr.querySelector('.kh-lb-copy');
      const sideClose = sr.querySelector('.kh-lb-sidehide');
      /* 【2.0.19.26 · 用户 m13012】PDF 上次失败时，侧栏给一个「重试」——不必等 10 分钟自动放行 */
      const sideRetry = sr.querySelector('[data-kh-lb-retry]');
      if (sideRetry) {
        sideRetry.addEventListener('click', (e) => {
          e.stopPropagation();
          const rs = String((cur && cur.retrySrc) || '');
          if (!rs) return;
          const F = KH.ImgOcr;
          if (F && typeof F.retry === 'function') F.retry(rs);
          close();
        });
      }
      const sideGrip = sr.querySelector('.kh-lb-side-rs');
      const sideBtn = sr.querySelector('.kh-lb-sidebtn');
      sr.querySelector('.kh-lb-side-h').textContent = KH.OcrCopy.VIEW.textPane;
      /* 「×」与工具条上的眼睛按钮是**同一个状态**（sideHidden），只是入口不同：
       * 悬停说明也取自同一对 VIEW 键，不另写一套中文。 */
      sideClose.title = KH.OcrCopy.VIEW.paneHide;
      sideClose.setAttribute('aria-label', KH.OcrCopy.VIEW.paneHide);
      sideGrip.title = KH.OcrCopy.VIEW.paneResize;
      sideGrip.setAttribute('aria-label', KH.OcrCopy.VIEW.paneResize);
      sideCopy.textContent = KH.OcrCopy.VIEW.paneCopy;
      sideCopy.title = KH.OcrCopy.VIEW.paneCopy;
      /* 当前这张图的 **OCR 原文**（条目上的 text，即服务端识别结果）—— 一键复制只认它。
       * 刻意不读 sideText.textContent：那是屏幕上的字，会被折行、被滚出视口，也可能被 UI 拼进来。 */
      let curText = '';
      /* 全文栏的显示态（2.0.2.1 需求 4）：**会话级**、**默认可见**（用户口径："默认在大图容器右侧并排展示"）。
       * 只在这次开灯箱期间有效：close() 复位成可见，于是每次打开都从"并排展示"这一档开始。
       * 刻意做成闭包变量：挂 host 上会跨次开灯箱存活（host 是缓存的 DOM 宿主），
       * 存进扩展的持久化存储更会跨会话 —— 那都不是"临时收起全文"该有的生命周期。 */
      let sideHidden = false;
      /* 【2.0.20.4 · 用户 m17300】监听只在 `if (!host)` 建宿主分支注册一次，close 不摘：
       * 旧版在 close 里摘掉后，第二次打开大图滚轮 / load 重摆 / resize 全都不再挂上。
       * wheel 另加一层合帧（一轮滚动里多个事件只算一次缩放），close 只作废在途的 wheel RAF。
       * 【2.0.23.30】但面板 destroy 时必须一次性摘净（含 document/window 上的捕获监听），
       * 否则换页/换案例后残留的闭包会扣住旧面板与旧图片。 */
      const lbTeardown = [];
      const lbTimers = new Set();
      const track = (el, type, fn, opt) => {
        el.addEventListener(type, fn, opt);
        lbTeardown.push(() => { try { el.removeEventListener(type, fn, opt); } catch (e) { /* ignore */ } });
      };
      let wheelRAF = 0;
      let wheelQueued = 0;
      const close = () => {
        /* 【2.0.16.17 · 体检】作废还在路上的 PDF 取字节回调：关灯箱后它若照常建 blob、写缓存、
         * 给隐藏的 iframe 设 src，那份 PDF 就白白常驻到下次「同相册打开再关闭」。 */
        host._lbSeq = (host._lbSeq || 0) + 1;
        box.hidden = true;
        img.removeAttribute('src');
        img.removeAttribute('alt');
        if (pdfFrame) { pdfFrame.hidden = true; pdfFrame.removeAttribute('src'); }
        /* 【2.0.16.8 · m22343】PDF 的 blob: 地址是这次打开才建的，关掉就地回收，别攒在内存里。 */
        const cache = host._pdfCache || {};
        for (const k in cache) {
          const it = cache[k];
          if (it && it.url) { try { URL.revokeObjectURL(it.url); } catch (e) { /* ignore */ } }
          delete cache[k];
        }
        if (wheelRAF) { cancelAnimationFrame(wheelRAF); wheelRAF = 0; }
        wheelQueued = 0;
        sideHidden = false;
        /* 【2026-12-15 · 用户需求②】关掉大图即重置拖动位置；同一次打开里翻页/刷新保留。 */
        host._tx = 0; host._ty = 0;
        /* 【第四轮 · 图片内存】关灯箱即放掉相册与原图回调引用；原图位图只活到 removeAttribute('src') 为止。 */
        host._gallery = [];
        host._idx = 0;
        if (copyFxTimer) { clearTimeout(copyFxTimer); copyFxTimer = 0; }
        for (const t of lbTimers) clearTimeout(t);
        lbTimers.clear();
        if (drag && drag.timer) { clearTimeout(drag.timer); drag.timer = 0; }
        drag = null;
        img.classList.remove('kh-lb-dragging');
      };
      /** 平移夹紧：图可以摆到**整屏任意位置**，只保证「至少 LIGHTBOX_PAN_KEEP 像素仍在视口内」，
       * 所以怎么拖都不会把图丢掉（缩放变化后也要重夹，继续走它）。
       * 推导：图中心在原点、宽 w，平移 tx 后跨度是 [tx − w/2, tx + w/2]；要求至少 KEEP 像素仍落在
       * 视口 [−W/2, W/2] 内 ⇒ tx ≥ −(W+w)/2 + KEEP 且 tx ≤ (W+w)/2 − KEEP
       * ⇒ 对称上界就是 (W+w)/2 − KEEP（Y 同构）。
       * 旧式「图边贴视口边」在图比视口小时会被 Math.max(0, …) 压成 0（T43 换掉）。
       * r 是含 transform 的实测盒 ⇒ 缩放/旋转后自动跟着变，不用另写分支。 */
      const clampPan = (tx, ty) => {
        const r = img.getBoundingClientRect();
        const limX = Math.max(0, (window.innerWidth + r.width) / 2 - LIGHTBOX_PAN_KEEP);
        const limY = Math.max(0, (window.innerHeight + r.height) / 2 - LIGHTBOX_PAN_KEEP);
        return {
          x: Math.min(limX, Math.max(-limX, tx)),
          y: Math.min(limY, Math.max(-limY, ty))
        };
      };
      /* 2.0.22.11：只更新图片的平移/缩放变换。拖动图片、滚轮缩放、旋转时不再跑整段 apply()，
       * 避免每次 pointermove 都重画右侧 OCR 正文与重设全文栏尺寸 —— 那会把 OCR 容器的滚动位置
       * 顶回顶部（用户现场：拖动图片偶发引起 OCR 结果容器滚动）。 */
      const paintTransform = () => {
        const tx0 = host._tx || 0, ty0 = host._ty || 0;
        const s = host._scale || 1, rot = host._rot || 0;
        img.style.transform = 'translate(' + tx0 + 'px, ' + ty0 + 'px) scale(' + s + ') rotate(' + rot + 'deg)';
        const p = clampPan(tx0, ty0);
        host._tx = p.x;
        host._ty = p.y;
        if (p.x !== tx0 || p.y !== ty0) {
          img.style.transform = 'translate(' + p.x + 'px, ' + p.y + 'px) scale(' + s + ') rotate(' + rot + 'deg)';
        }
      };
      /* 【2.0.16.8 · m21072】打开大图时**让开面板**：用户要一边看大图、一边对面板里的重要笔记，
       * 容器盖在面板上就等于把参照物挡掉了。做法：量面板实测矩形，把舞台挪到面板另一侧的空档里
       * （宽屏才并排；窄屏直接居中覆盖 —— 硬挤会把图压成一条）。面板可能在左也可能在右（可拖），
       * 所以两侧都要算，选空间大的一侧。量不到面板（收起成 FAB/宽度为 0）就不动，保持居中。 */
      /* 【2.0.19.5 · 用户 m04179】图片与控件菜单必须**同一条中轴**：两者都按视口居中。
       * 旧版为了让开重要笔记面板，把舞台整体推到面板另一侧（paddingLeft/Right + 固定宽），
       * 而控件栏固定按视口居中 ⇒ 图与栏各居各的，看起来"偏移、没对齐"。
       * 用户明确「这个不是常驻模块，不应该影响大图和大图菜单的位置」，所以让位逻辑整段删掉：
       * 面板仍浮在上层（z-index 更高），要看面板时它盖在图上，但**不改变**图与栏的位置。 */
      const avoidPanel = () => {
        const stageEl = box.querySelector('.kh-lb-stage');
        box.style.paddingLeft = '';
        box.style.paddingRight = '';
        box.style.justifyContent = '';
        if (stageEl) { stageEl.style.maxWidth = ''; stageEl.style.width = ''; }
      };
      /* 【2.0.16.8 · 用户 m22343】PDF 本体：后台带 cookie 取字节 → 页面侧建 blob: → 内建阅读器渲染。
       * 取不到不抛（跨域/登录/过期都很常见）：把原因写进缓存，占位牌显示出来，右侧识别文字照常可读。 */
      const loadPdf = (cur) => {
        const src = String((cur && cur.src) || '');
        if (!src || pdfCache[src]) return;
        pdfCache[src] = { loading: true };
        const runtime = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome.runtime : null;
        if (!runtime || typeof runtime.sendMessage !== 'function') {
          pdfCache[src] = { error: KH.OcrCopy.VIEW.lbPdfFail };
          return;
        }
        /* 【2.0.16.17 · 体检】记下这次打开的身份，close() 会 +1：回调回来时对不上就是过期请求
         * （用户在「正在打开原件…」期间就关了灯箱），此时既不建缓存也不重画。 */
        const seq = host._lbSeq || 0;
        /* 【2.0.23.38 · 同页查看器】页面内 blob:/data: PDF 的字节已经由内容脚本校验并缓存：
         * 直接用同一份字节建本地 Blob URL 给内建阅读器，不走后台（后台访问不了页面的 blob）。 */
        const localPdf = (KH.Fetch && typeof KH.Fetch.localPdfBytesOf === 'function')
          ? KH.Fetch.localPdfBytesOf(src) : null;
        if (localPdf && localPdf.bytes) {
          try {
            const made = URL.createObjectURL(new Blob([localPdf.bytes], { type: 'application/pdf' }));
            pdfCache[src] = { url: made };
            if (host._apply) host._apply();
          } catch (e) {
            pdfCache[src] = { error: KH.OcrCopy.VIEW.lbPdfFail };
            if (host._apply) host._apply();
          }
          return;
        }
        runtime.sendMessage({ type: MSG.PDF_BYTES, url: src }, (res) => {
          const stale = (host._lbSeq || 0) !== seq;
          let made = '';
          let next = null;
          if (runtime.lastError || !res || !res.ok || !res.b64) {
            next = { error: (res && res.error) || KH.OcrCopy.VIEW.lbPdfFail };
          } else {
            try {
              const bin = atob(res.b64);
              const u8 = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
              made = URL.createObjectURL(new Blob([u8], { type: 'application/pdf' }));
              next = { url: made };
            } catch (e) {
              next = { error: KH.OcrCopy.VIEW.lbPdfFail };
            }
          }
          if (stale) {
            /* 过期：刚建的 blob 就地回收；缓存那份已在 close() 里清掉，不要补回来。 */
            if (made) { try { URL.revokeObjectURL(made); } catch (e) { /* ignore */ } }
            return;
          }
          pdfCache[src] = next;
          /* 回到当前帧重画：用户可能已经翻页、关掉再开，状态以缓存为准。 */
          if (host._apply) host._apply();
        });
      };
      /* 状态 → 视图：图片地址/alt、张数、左右按钮显隐、缩放/旋转/平移 */
      const apply = () => {
        avoidPanel();
        const g = host._gallery || [];
        const i = host._idx || 0;
        const cur = g[i];
        /* 同一张图内刷新（OCR 回填等）保留 OCR 正文的滚动位置；翻到另一张图才回到顶部。 */
        const sideKey = String((cur && cur.src) || '');
        const keepSideScroll = (host._sideKey === sideKey) ? (sideText.scrollTop || 0) : 0;
        host._sideKey = sideKey;
        /* 【2.0.6.5 需求②】PDF 条目没有可显示的页面（用户口径：无需展示 pdf 源文件），
         * 舞台换成占位牌，全文与命中仍然走右侧那一栏 —— 与图片共用同一套灯箱。 */
        const isPdf = !!(cur && cur.pdf);
        const pdfSt = (isPdf && cur && pdfCache[cur.src]) ? pdfCache[cur.src] : null;
        const pdfReady = !!(pdfSt && pdfSt.url);
        /* 【2.0.16.8 · m22343】有本体就摆本体（内建阅读器），没有才退回占位牌 + 状态句。 */
        pdfBox.hidden = !isPdf || pdfReady;
        pdfFrame.hidden = !pdfReady;
        img.hidden = isPdf;
        if (isPdf) {
          pdfName.textContent = String((cur && (cur.alt || cur.src)) || '');
          pdfState.textContent = pdfSt
            ? (pdfSt.url ? '' : (pdfSt.error || KH.OcrCopy.VIEW.lbPdfLoading))
            : KH.OcrCopy.VIEW.lbPdfLoading;
          if (pdfReady) {
            if (pdfFrame.getAttribute('src') !== pdfSt.url) pdfFrame.setAttribute('src', pdfSt.url);
          } else {
            pdfFrame.removeAttribute('src');
            loadPdf(cur);
          }
          img.removeAttribute('src');
          img.removeAttribute('alt');
        } else if (pdfFrame && !pdfFrame.hidden) {
          pdfFrame.hidden = true;
          pdfFrame.removeAttribute('src');
        }
        if (!isPdf) {
          /* 非 PDF：把上一份 PDF 的 blob 也放掉，别让内存跟着相册翻页越攒越多。 */
          const c0 = host._pdfCache || {};
          for (const k0 in c0) {
            const i0 = c0[k0];
            if (i0 && i0.url) { try { URL.revokeObjectURL(i0.url); } catch (e) { /* ignore */ } }
            delete c0[k0];
          }
        }
        if (!isPdf && cur) {
          img.setAttribute('src', cur.src);
          if (cur.alt) img.setAttribute('alt', cur.alt); else img.removeAttribute('alt');
        }
        const multi = g.length > 1;
        prev.hidden = !multi;                               // 单张：隐藏（不是置灰）
        next.hidden = !multi;
        /* 全文栏：有识别文本才谈得上显示（没识别出文字的图不摆空栏），且**默认可见** —— 用户口径
         * "默认在大图容器右侧并排展示"（收起入口 = 工具条眼睛按钮 / 浮层自带的 ×）。
         * 本栏是浮层，它的显隐**不影响图片宽度**（T41 验收项，不许回退）。 */
        /* 全文优先取**实时**那份（`KH.ImgOcr.textOf` 会读缓存/条目），相册条目自带的 `cur.text`
         * 只是打开灯箱那一刻的快照 —— 右键识别的那张图，结果常常是灯箱已经开着才回来。 */
        const cachedText = (KH.ImgOcr && typeof KH.ImgOcr.textOf === 'function')
          ? KH.ImgOcr.textOf(cur && cur.src) : '';
        const full = String(cachedText || (cur && cur.text) || '');
        curText = full;                     /* 一键复制的唯一数据源（服务端 OCR 原文，不读屏幕文字） */
        /* PDF 还没抽到字时栏也要开：否则点开占位牌是一片空白，用户不知道卡在哪一步
         * （文案来自条目自己算好的 `hint`，见 img-ocr 的 pdf 分支）。 */
        const pdfTip = (isPdf && !full) ? String((cur && cur.hint) || '') : '';
        side.hidden = (!full && !pdfTip) || sideHidden;
        /* 侧栏「重试」只在「这份 PDF 上次失败」时出现（有全文或已成功时不摆它） */
        if (sideRetry) {
          sideRetry.hidden = !(isPdf && !full && cur && cur.retrySrc);
          sideRetry.textContent = KH.OcrCopy.VIEW.lbRetry;
          sideRetry.title = KH.OcrCopy.VIEW.lbRetryTip;
        }
        /* 默认停靠（需求 4）只对"还没被拖过"的这一档生效：拖动过之后位置由 host._sidePos 说了算。
         * apply() 也会被翻页/缩放/换图回调触发，不能每次都把用户摆好的位置推回默认位。 */
        if (!side.hidden && !host._sideMoved) dockSide();
        /* 【2.0.2.7 用户 m00292】原文里把命中词标出来（`paintHits` 只建文本节点，原文一字不动，
         * 命中的那几段套上 `<mark class="kh-lb-hit">`）—— 命中词在 OCR 条目上（`hitWords`），
         * 由开灯箱那一处随相册条目一起带进来。 */
        /* 【2.0.2.19 需求②⑤】图里本身是表格（同一物理行多个格子）或横排两栏时，排成表格比一整段
         * 纯文本更好读（用户口径：软著横排 ⇒ 左右两个单元格；图里表格 ⇒ 表格形式）。排不出来
         * （专栏 < 2）就退回老样子 —— 一字不变，零回归。`curText` 仍是纯文本，复制不受影响。 */
        if (!paintOcrTable(sideText, ocrLayoutOf(cur && cur.src), (cur && cur.hits) || [])) {
          paintHits(sideText, full, (cur && cur.hits) || []);
        }
        if (pdfTip) sideText.textContent = pdfTip;
        if (keepSideScroll) sideText.scrollTop = keepSideScroll;
        sideLines.textContent = full ? KH.OcrCopy.render(KH.OcrCopy.VIEW.paneLines, { n: full.split(/\r?\n/).length }) : '';
        sideCopy.hidden = !full;            /* 没有 OCR 文本 ⇒ 按钮不出现（不是置灰） */
        box.classList.toggle('kh-lb-has-side', !!full || !!pdfTip);
        /* 【2.0.2.15 需求①】这枚按钮**常驻**（位置就是原来「隐藏/显示全文」那一个）：
         *   · 有识别文本 ⇒ 「隐藏全文 / 显示全文」（老行为，一字不变）；
         *   · 还没识别 ⇒ 「OCR 识别」，点了就地认这张图；认完 apply() 自然把它换成「隐藏全文」，
         *     右侧全文栏随之出现 —— 不用另开一条 UI 通路。
         * 识别中置灰并显示"识别中…"；失败退回「OCR 识别」可再点，错误原因挂 title。
         * 文案一律取自真源 KH.OcrCopy.VIEW（灯箱不许自己写中文）。 */
        sideBtn.hidden = false;
        sideBtn.disabled = !!(cur && cur.busy);
        sideBtn.textContent = full
          ? (sideHidden ? KH.OcrCopy.VIEW.paneShow : KH.OcrCopy.VIEW.paneHide)
          : ((cur && cur.busy) ? KH.OcrCopy.VIEW.paneOcrBusy : KH.OcrCopy.VIEW.paneOcr);
        sideBtn.title = full
          ? (sideHidden ? KH.OcrCopy.VIEW.paneShow : KH.OcrCopy.VIEW.paneHide)
          : ((cur && cur.ocrError) || KH.OcrCopy.VIEW.paneOcrTip);
        idxEl.textContent = multi ? ((i + 1) + ' / ' + g.length) : '';
        idxEl.setAttribute('title', multi ? ('第 ' + (i + 1) + ' 张 / 共 ' + g.length + ' 张') : '');
        /* 平移：**先把本次缩放/旋转写进 transform，再夹紧**（T43 追加）。clampPan 读的是活的
         * getBoundingClientRect，顺序反了它拿到的就是上一次留下的尺寸 —— 从 4× 缩回 1× 时会按
         * 旧的大盒算出很大的边界，平移量原样留下，用户看到的就是"缩回来后图飞出去"（要等下一次
         * apply() 才收回）。夹紧若真的改了值才写第二次；没夹紧就不多写一次 style。 */
        paintTransform();
      };
      const step = (d) => {
        const g = host._gallery || [];
        if (g.length < 2) return;                           // 单张：不循环到自己
        host._idx = (host._idx + d + g.length) % g.length;  // 首尾循环
        /* 【2026-12-15 · 用户需求②】上一张/下一张沿用当前拖动偏移，不跳回默认位置。
         * 偏移只在 close() 和下一次 openLightbox() 时归零。 */
        apply();
      };
      const zoom = (f) => {
        const s = Math.min(LIGHTBOX_ZOOM_MAX, Math.max(LIGHTBOX_ZOOM_MIN, (host._scale || 1) * f));
        host._scale = Math.round(s * 1000) / 1000;
        paintTransform();
      };
      const rotate = () => { host._rot = ((host._rot || 0) + 90) % 360; paintTransform(); };
      const resetView = () => { host._scale = 1; host._rot = 0; host._tx = 0; host._ty = 0; paintTransform(); };

      /* 默认停靠（2.0.2.1 需求 4）：**大图右侧并排展示**。
       *   · 首选位 = 图右缘 + 12 间隙 + 48 导航 + 12 间隙 ⇒ 落在导航**外侧**那条空档里，
       *     结构上不可能压到 ‹/›（T46 那条缺陷的判据，不许回退）；
       *   · 视口右侧放不下（大图/窄屏的常态）⇒ 退回**行内右侧**：右缘齐图右缘
       *     （让开 12 + 48 那条导航带），左缘随宽度往左长 —— 与 T46 定稿的 right: 60px 逐像素等价。
       *     注意别写成 r.right + 12：那正是导航带的起点，会压住 › 头 12px（T47-A 判据是重叠 = 0）；
       *   · 纵向与图上下齐平、高度取图高（浮层自己滚，不撑破视口）；
       *   · 图还没解码完（rect 全 0，正是开灯箱那一刻的常态）⇒ 先按一个中庸高度摆上，
       *     解码后由 img 的 load 回调重摆一次（否则会拿 0 高摆出一条 120px 的窄条）。 */
      /* 【2.0.16.9 · 用户 m22479】全文栏不再依托图片矩形：默认位固定在**视口右侧**，
       * 宽/高/位置都由用户自己拖（右下角抓手 resize、标题栏拖动、双击标题栏回默认位）。
       * 旧实现按 `.kh-lb-img` 矩形算，PDF 没有 <img> 时矩形全 0 ⇒ 栏被摆到 (72,12)，即 m22343 的「漂移」。 */
      const dockSide = () => {
        const vw = window.innerWidth, vh = window.innerHeight;
        const custom = host._sideSize || null;
        /* 【2.0.19 · 体检 / 用户 m00292】基准宽度只能是**自己记下的值**，绝不许读 side.offsetWidth。
         * 那是"上一次写完之后的渲染结果"：只要它与写进去的 px 差 1–2px（边框、取整），
         * 每次 apply() 就会把这个差值再叠一遍 —— 而滚轮缩放、拖动图片都会连续触发 apply()，
         * 于是浮层一路变宽、左缘一路往左挪，看起来就像"浮层跟着图片缩放和拖动跑"。
         * 基准默认 340（唯一真源见 .kh-lb-side 的 width），用户拖过右下抓手则用 _sideSize。 */
        /* 【2.0.19 体检】基准只能是常量 340：把它写成「上次夹紧后的值」会让窄视口下的 276 永久留存，
         * 窗口再放宽也回不到 340（双击复位同样失效）。w 是视口的纯函数，本来就不会漂。 */
        const w = Math.min(Math.max(220, custom ? custom.w : 340), Math.max(220, vw - 24));
        const h = Math.min(Math.max(140, custom ? custom.h : Math.min(560, vh - 128)), Math.max(140, vh - 24));
        const wOut = Math.round(w), hOut = Math.round(h);
        side.style.width = wOut + 'px';
        side.style.left = Math.round(Math.max(12, vw - w - 24)) + 'px';
        side.style.top = '88px';
        side.style.height = hOut + 'px';
      };

      /* 拖动全文栏（需求 4）：抓手 = 标题栏。坐标走**视口**（.kh-lb-side 是 position:fixed）。
       * 夹紧只保证标题栏还留在视野里（最坏也留 80px 宽、40px 高）—— 拖动是这条通路唯一的位移出口，
       * 拖出去找不回来等于把识别全文弄丢；双击标题栏可复位回默认停靠位（回程出口）。 */
      let paneDrag = null;
      const paneHd = sr.querySelector('.kh-lb-side-hd');
      paneHd.title = KH.OcrCopy.VIEW.paneDrag;
      paneHd.addEventListener('pointerdown', (e) => {
        if (e.button != null && e.button !== 0) return;
        if (e.target && e.target.closest && e.target.closest('button')) return;   // 复制 / × 交给按钮
        const pr = side.getBoundingClientRect();
        paneDrag = { x: e.clientX, y: e.clientY, left: pr.left, top: pr.top };
        e.preventDefault();
        try { paneHd.setPointerCapture(e.pointerId); } catch (err) { /* 拿不到捕获也还能靠 move */ }
      });
      paneHd.addEventListener('pointermove', (e) => {
        if (!paneDrag) return;
        e.preventDefault();
        const w = side.offsetWidth || 340;
        const x = Math.min(window.innerWidth - 80, Math.max(80 - w, paneDrag.left + (e.clientX - paneDrag.x)));
        const y = Math.min(window.innerHeight - 40, Math.max(0, paneDrag.top + (e.clientY - paneDrag.y)));
        host._sideMoved = true;                     /* 拖过之后 apply() 不许再把位置推回默认位 */
        side.style.left = Math.round(x) + 'px';
        side.style.top = Math.round(y) + 'px';
      });
      const endPaneDrag = () => { paneDrag = null; };
      paneHd.addEventListener('pointerup', endPaneDrag);
      paneHd.addEventListener('pointercancel', endPaneDrag);
      paneHd.addEventListener('lostpointercapture', endPaneDrag);
      paneHd.addEventListener('dblclick', (e) => {
        e.preventDefault();
        host._sideMoved = false;
        host._sideSize = null;                  /* 双击也把尺寸一起回默认（用户 m22479） */
        dockSide();
      });

      /* 【2.0.16.9 · 用户 m22479】右下角抓手：只改宽高，结果记进 `host._sideSize`，
       * 之后翻页/apply() 不会把用户调好的尺寸推回默认。 */
      let paneSize = null;
      sideGrip.addEventListener('pointerdown', (e) => {
        if (e.button != null && e.button !== 0) return;
        const pr = side.getBoundingClientRect();
        paneSize = { x: e.clientX, y: e.clientY, w: pr.width, h: pr.height };
        e.preventDefault(); e.stopPropagation();
        try { sideGrip.setPointerCapture(e.pointerId); } catch (err) { /* 拿不到捕获也不影响 move */ }
      });
      sideGrip.addEventListener('pointermove', (e) => {
        if (!paneSize) return;
        e.preventDefault(); e.stopPropagation();
        const vw = window.innerWidth, vh = window.innerHeight;
        const rl = side.getBoundingClientRect();
        const w = Math.min(Math.max(220, paneSize.w + (e.clientX - paneSize.x)), Math.max(220, vw - rl.left - 8));
        const h = Math.min(Math.max(140, paneSize.h + (e.clientY - paneSize.y)), Math.max(140, vh - rl.top - 8));
        side.style.width = Math.round(w) + 'px';
        side.style.height = Math.round(h) + 'px';
        host._sideSize = { w: Math.round(w), h: Math.round(h) };
      });
      const endPaneSize = () => { paneSize = null; };
      sideGrip.addEventListener('pointerup', endPaneSize);
      sideGrip.addEventListener('pointercancel', endPaneSize);
      sideGrip.addEventListener('lostpointercapture', endPaneSize);
      /* 图解码完才拿得到真实矩形 ⇒ 默认停靠要在 load 后再摆一次（首次打开那一刻 rect 还是 0）。 */
      track(img, 'load', () => {
        if (!box.hidden && !side.hidden && !host._sideMoved) dockSide();
      });
      /* 2.0.22.11：禁止浏览器原生图片拖拽（原生拖动会触发拖影并让指针下的滚动容器自动滚动）。 */
      img.setAttribute('draggable', 'false');
      track(img, 'dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
      /* 开灯箱期间改窗口大小也要跟手（2.0.2.2 需求 1；原「下版本修复预录」那一条）——不然浮层停在
       * 旧视口坐标上，窗口一变小整条可能偏出视野。两条限制缺一不可：
       *   · 浮层藏着（眼睛收起）时不摆，免得再展开时跳一下；
       *   · **只对没被手动拖过的那一档跟手** —— 用户拖到的位置就是他的意图，resize 不许抢走。
       *     双击标题栏复位会把 `_sideMoved` 归 false ⇒ 之后重新跟手（回程出口没被削掉）。 */
      track(window, 'resize', () => {
        if (!box.hidden && !side.hidden && !host._sideMoved) dockSide();
      });

      /* 滚轮缩放（需求 5）：作用域 = 整块遮罩，但**正文区里滚 = 读文本**，不抢它的滚动。
       * 每 100px 滚动 ≈ 一档（LIGHTBOX_ZOOM_STEP）并夹在 ±2 档内 —— 滚轮与触控板的 deltaY
       * 量纲差得远（行模式一滚就是 3），不夹的话一次能跳四倍。 */
      track(box, 'wheel', (e) => {
        if (side.contains(e.target)) return;
        e.preventDefault();
        /* 【2.0.20.3 · 用户 m16794 ③】旧实现直接 deltaY / 100：行模式滚一格只有 1~3
         * （高精度触控板更小），折成 0.01~0.03 档 ⇒ Math.pow(1.25, -0.02) 约等于 1，
         * 视觉上「滚了没反应」；只有一次给到大 deltaY 的设备才正常 —— 正是「极少数情况正常」。
         * 现在按 deltaMode 归一，不足一档的按一档走，单帧仍夹在 ±2 档。 */
        let dy = Number(e.deltaY) || 0;
        if (e.deltaMode === 1) dy *= 16;
        else if (e.deltaMode === 2) dy *= 100;
        let d = dy / 100;
        if (d > 0 && d < 1) d = 1;
        else if (d < 0 && d > -1) d = -1;
        wheelQueued += Math.max(-2, Math.min(2, d));
        if (wheelRAF) return;
        wheelRAF = requestAnimationFrame(() => {
          wheelRAF = 0;
          const k = wheelQueued;
          wheelQueued = 0;
          if (k) zoom(Math.pow(LIGHTBOX_ZOOM_STEP, -k));
        });
      }, { passive: false });

      const on = (el, fn) => el.addEventListener('click', (e) => {
        e.preventDefault();                                 // 别把按钮点击当成页面交互
        e.stopPropagation();
        fn();
      });
      on(prev, () => step(-1));
      on(next, () => step(1));
      on(sr.querySelector('.kh-lb-in'), () => zoom(LIGHTBOX_ZOOM_STEP));
      on(sr.querySelector('.kh-lb-out'), () => zoom(1 / LIGHTBOX_ZOOM_STEP));
      on(sr.querySelector('.kh-lb-rot'), rotate);
      on(sr.querySelector('.kh-lb-reset'), resetView);
      /* 同一枚按钮两种活（2.0.2.15 需求①）：有文本 ⇒ 隐藏/显示全文；没文本 ⇒ 就地 OCR 这张图。
       * 用 on() 包装 —— 它做 preventDefault + stopPropagation，否则这次点击会继续冒泡给 box 的关闭判定。 */
      on(sideBtn, () => {
        const g = host._gallery || [];
        const cur = g[host._idx || 0];
        /* 判据用 `curText`（apply() 刚算出来的**实时**全文），不是 `cur.text`：
         * 右键识别的那张图，文本是灯箱开着时由缓存补进来的，条目自带的 `cur.text` 还是空快照 ——
         * 拿 `cur.text` 判会把它当成"还没识别"，于是点眼睛按钮又去识别一遍，收起/展开就失灵了。 */
        if (curText) { sideHidden = !sideHidden; apply(); return; }
        if (!cur || cur.busy) return;
        if (!KH.ImgOcr || typeof KH.ImgOcr.ocrOne !== 'function') return;
        cur.busy = true;
        cur.ocrError = '';
        sideHidden = false;                  // 认出来就直接看全文（用户点这枚按钮要的就是这个结果）
        apply();
        KH.ImgOcr.ocrOne(cur.src).then((text) => {
          cur.busy = false;
          cur.text = String(text || '');
          apply();
        }, (err) => {
          cur.busy = false;
          cur.ocrError = String((err && err.message) || KH.OcrCopy.VIEW.paneOcrFail);
          apply();
        });
      });
      /* 一键复制（T41 / 用户本次新增要求）：复制的是 curText —— 服务端 OCR 原文，不是屏幕文字，
       * 也不是面板里的词。无文本时按钮已被 apply() 隐藏，所以这里不必判空（空串会被 copyToClipboard 拒掉）。
       * 失败不静默：按钮就地转红并换成失败文案，1.2s 后复原（与面板词块的失败反馈同一套视觉语言）。 */
      let copyFxTimer = 0;
      on(sideCopy, () => {
        copyToClipboard(curText, sr).then((ok) => {
          sideCopy.textContent = ok ? KH.OcrCopy.VIEW.paneCopied : KH.OcrCopy.VIEW.paneCopyFail;
          sideCopy.classList.toggle('ok', ok);
          sideCopy.classList.toggle('bad', !ok);
          clearTimeout(copyFxTimer);
          copyFxTimer = setTimeout(() => {
            sideCopy.textContent = KH.OcrCopy.VIEW.paneCopy;
            sideCopy.classList.remove('ok');
            sideCopy.classList.remove('bad');
          }, 1200);
        });
      });
      /* 「×」= 隐藏全文栏：与眼睛按钮共用同一个状态变量、共用一次 apply()，文案也取自同一对 VIEW 键，
       * 所以两者永远不会不同步。它在浮层内 ⇒ 浮层隐藏时它一起隐藏（用户口径）。 */
      on(sideClose, () => { sideHidden = true; apply(); });
      /* 点原文里的高亮词 = 复制它所在的一整句：原来这个入口长在面板那一行的词块（.khin-imgchip）上，
       * 图折进卡片之后那一行不再重复画 ⇒ 能力搬到这里，不丢（命中词就在原文里，点它有话可说）。
       * 反馈与词块同一套视觉语言：绿=复制上了，红=两条路都不通；1.2s 后各自复原。
       * 【为什么不用上面那个 on()】它只转发无参回调，这里要 e.target 才知道点的是哪个词。
       * 【为什么每个 mark 各自 setTimeout】共享一个 timer 时，1.2s 内连点两处会把先点的那处永久留绿。 */
      sideText.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        /* 命中词是叶子节点（mark 里只有文字）⇒ 点的就是它，不必反查祖先：全仓红线禁止
         * closest('.kh-*') 反查（那条红线是给"页面命中"定的：命中只存在于注册表、必须走坐标定位）。
         * 这里认的是本文件自己画出来的 mark，不是页面命中，所以按标签 + 类名直接认。 */
        const t = e && e.target;
        const mk = (t && t.tagName === 'MARK' && t.classList &&
          t.classList.contains('kh-lb-hit')) ? t : null;
        if (!mk) return;
        const w = String(mk.textContent || '');
        copyToClipboard(KH.OcrCopy.sentenceOf(curText, w) || w, sr).then((ok) => {
          mk.classList.toggle('copied', !!ok);
          mk.classList.toggle('failed', !ok);
          const mkTimer = setTimeout(() => {
            lbTimers.delete(mkTimer);
            mk.classList.remove('copied');
            mk.classList.remove('failed');
          }, 1200);
          lbTimers.add(mkTimer);
        });
      });
      /* 图片手势（2.0.19.28 · 用户 m14124 定稿）：
       *   · 左键单击图片**不再翻页**（原先要等 220ms 判双击，用户要求取消这个等待）；
       *   · 右键单击 = 浏览器默认菜单（2.0.19.19 · 用户 m10650）；
       *   · 左键长按或拖动超过 6px = 平移；拖过就不算单击；
       *   · 翻页只走：底栏 ‹ ›、键盘 ←/→、**空格 = 下一张**。 */
      const PRESS_LONG_MS = 350;
      const PRESS_SLOP = 6;
      let drag = null;
      img.addEventListener('pointerdown', (e) => {
        /* 右键不在这里处理：交给浏览器默认菜单（2.0.19.19）。 */
        if (e.button != null && e.button !== 0) return;
        e.preventDefault();
        drag = { x: e.clientX, y: e.clientY, tx: host._tx || 0, ty: host._ty || 0, moved: false, long: false, timer: 0 };
        drag.timer = setTimeout(() => {
          if (!drag) return;
          drag.long = true;
          img.classList.add('kh-lb-dragging');
        }, PRESS_LONG_MS);
        try { img.setPointerCapture(e.pointerId); } catch (err) { /* 拿不到捕获也还能靠 move */ }
      });
      img.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) < PRESS_SLOP) return;
        drag.moved = true;
        e.preventDefault();
        host._tx = drag.tx + dx;
        host._ty = drag.ty + dy;
        paintTransform();
      });
      const endDrag = () => {
        if (!drag) return;
        clearTimeout(drag.timer);
        drag = null;
        img.classList.remove('kh-lb-dragging');
        /* 【2.0.19.28 · 用户 m14124】单击不再翻页：翻页交给底栏、方向键与空格。 */
      };
      img.addEventListener('pointerup', () => {
        /* 【2.0.20 · 用户 m15234】单击 = 立刻翻下一张（去掉的只是 220ms 判双击与双击复位）。
         * 拖过或长按过的都不算单击；单张时 step 自己兜住。 */
        const clicked = !!(drag && !drag.moved && !drag.long);
        endDrag();
        if (clicked && !box.hidden) step(1);
      });
      img.addEventListener('pointercancel', () => {
        if (drag) { clearTimeout(drag.timer); drag = null; }

        img.classList.remove('kh-lb-dragging');
      });
      img.addEventListener('lostpointercapture', endDrag);
      /* 2.0.19.19 · 用户 m10650：右键交给浏览器默认菜单，不再拦、不再翻页。 */
      /* 【2.0.19.28 · 用户 m14124】左键双击复位已删除：要复位用底栏 ⟳。 */

      /* 关闭口径见下一条注释（2.0.19.5 起只认 document 上的左键双击）。 */
      /* 【2.0.19.5 · 用户 m04179】退出只认「左键双击空白区」，单击一律不关：
       *   · 遮罩层已 pointer-events:none（页面滚动条、悬浮播放器照常可操作），所以空白处的
       *     点击根本到不了这里 —— 双击监听只能挂在 document 上；
       *   · 用 composedPath 判落点：路径里出现自家宿主（图片/控件栏/全文栏/PDF 牌）就不关，
       *     其余（页面任意空白、页面元素）双击即关。单击不做任何事。 */
      const onDocDbl = (e) => {
        if (box.hidden) return;
        if (e.button != null && e.button !== 0) return;
        const path = (e.composedPath && e.composedPath()) || [];
        for (const n of path) { if (n === host) return; }
        close();
      };
      track(document, 'dblclick', onDocDbl, true);
      const lbClose = sr.querySelector('.kh-lb-close');
      lbClose.textContent = KH.OcrCopy.VIEW.lbClose;
      lbClose.title = KH.OcrCopy.VIEW.lbClose;
      lbClose.setAttribute('aria-label', KH.OcrCopy.VIEW.lbClose);
      lbClose.addEventListener('click', (e) => { e.stopPropagation(); close(); });
      sr.querySelector('.kh-lb-open').addEventListener('click', (e) => {
        e.stopPropagation();                                // 别顺带把灯箱关了
        /* 【2.0.16.8 · m22343】PDF 没有 img.src，逃生口必须按相册条目取地址，否则点了没反应。 */
        const cur0 = (host._gallery || [])[host._idx || 0];
        const s = (cur0 && cur0.pdf) ? String(cur0.src || '') : img.getAttribute('src');
        if (s) window.open(s, '_blank', 'noopener');
      });
      /* 键盘：只在灯箱真的开着时拦，避免影响页面自身行为 */
      track(document, 'keydown', (e) => {
        if (box.hidden) return;
        if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
        if (e.key === 'ArrowLeft') { e.stopPropagation(); step(-1); return; }
        if (e.key === 'ArrowRight') { e.stopPropagation(); step(1); return; }
        /* 【2.0.19.28 · 用户 m14124】空格 = 下一张（替代已删掉的左键单击翻页）。
         * 焦点在底栏按钮上时不抢：按钮本来就用空格/回车激活。 */
        if (e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space') {
          const tag = (e.target && e.target.tagName) ? String(e.target.tagName).toLowerCase() : '';
          if (tag === 'button' || tag === 'input' || tag === 'textarea' || tag === 'select') return;
          e.preventDefault();
          e.stopPropagation();
          step(1);
          return;
        }
        if (e.key === '+' || e.key === '=') { e.stopPropagation(); zoom(LIGHTBOX_ZOOM_STEP); return; }
        if (e.key === '-' || e.key === '_') { e.stopPropagation(); zoom(1 / LIGHTBOX_ZOOM_STEP); return; }
        if (e.key === 'r' || e.key === 'R') { e.stopPropagation(); rotate(); return; }
      }, true);
      host._apply = apply;
      host._close = close;
      host._destroy = () => {
        try { close(); } catch (e) { /* ignore */ }
        for (const off of lbTeardown) { try { off(); } catch (e) { /* ignore */ } }
        lbTeardown.length = 0;
        if (host.parentNode) host.parentNode.removeChild(host);
      };
      document.body.appendChild(host);
    }
    const list = (gallery && gallery.length) ? gallery : [{ src: src, alt: alt || '' }];
    let idx = (typeof index === 'number' && index >= 0 && index < list.length) ? index : -1;
    if (idx < 0) {
      for (let i = 0; i < list.length; i++) if (list[i].src === src) { idx = i; break; }
    }
    if (idx < 0) idx = 0;
    host._gallery = list;
    host._idx = idx;
    host._scale = 1;                                        // 每次打开复位；翻页时保留当前缩放
    host._rot = 0;
    host._tx = 0;
    host._ty = 0;
    host._sideMoved = false;                                // 全文栏每次打开都回到默认停靠位（需求 4）
    host._sideSize = null;                                  // 用户调过的宽高也是本次打开期间的临时态（m22479）
    host._apply();
    host.shadowRoot.querySelector('.kh-lb').hidden = false;
    return true;
  }

  /* =================== 取数与聚合 =================== */

  /* 【2.0.20.2 · 用户 m16306】AI 回包里的图片地址：Markdown 图片 / 裸图片 URL / data:image。
   * 只认明显是图片的地址，最多 4 张 —— 模型偶尔会贴一堆链接，全渲染会把对话撑爆。 */
  function imgUrlsOf(text) {
    const s = String(text == null ? '' : text);
    const out = [];
    const push = (u) => { if (u && out.indexOf(u) < 0 && out.length < 4) out.push(u); };
    let m;
    const md = /!\[[^\]]*\]\(([^)\s]+)\)/g;
    while ((m = md.exec(s))) push(m[1]);
    const data = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
    while ((m = data.exec(s))) push(m[0]);
    const bare = /https?:\/\/[^\s"'<>()]+\.(?:png|jpe?g|gif|webp|bmp)(?:\?[^\s"'<>()]*)?/gi;
    while ((m = bare.exec(s))) push(m[0]);
    return out;
  }

  function escText(s) {
    const d = document.createElement('div');
    d.textContent = (s == null ? '' : String(s));
    return d.innerHTML;
  }

  /* 下拉最多渲染多少条（超出只显示总数，条目不再增多） */
  const TAG_LIST_MAX = 20;

  /* FAB 长按否决阈值（T40 / T37 真机取证）：收起态那颗 📌 既是"展开"按钮、又是"拖动"把手，
   * 按住约 1 秒不动再松手 ⇒ 浏览器眼里就是一次普通 click ⇒ 面板自己弹开（鼠标与触屏都复现）。
   * 判据：按住 ≥ 该阈值且期间无位移 ⇒ 不当作点击；快击照旧展开，拖完仍由 dragMoved 否决。
   * 不用定时器：按下记时间戳、click 里比时长即可（键盘 Enter/空格不派发 pointerdown，
   * 时间戳缺席 ⇒ heldMs 为 0 ⇒ 放行，键盘可达性不受影响）。 */
  const FAB_LONG_PRESS_MS = 600;

  /* 命中文本的规范形：去首尾空白。**比较与显示都用它** ——
     口径是"去首尾空白后按码点数比"，所以先归一再比。 */
  const tagText = (s) => String(s == null ? '' : s).trim();

  /* ---- 【2.0.8.6 需求①】图文合并：命中的图字段 → 一条「自定义标题 ｜ 值」行 ----
   * 用户口径：抓取字段的图片 + 它的 OCR 动态词命中 ⇒ 出一行「自定义标题 = 该字段抓到的值」。
   * 「动态词」就是这条规则的 `imgOcrNeed`（字段名表），所以标题配置表按**字段名**配：
   * `cfg.imgMerge.rows = [{field, title, hidden}]`（唯一归一见 `KH.Config.normalizeImgMerge`）。
   * 返回「配置里配了、这条规则也确实拿这个字段当动态判据」的那些行（顺序 = 配置顺序）。
   * 没有配置 ⇒ 空数组 ⇒ 卡片与旧版逐字节一致。
   *
   * 【2.0.8.7 需求①·修口径】2.0.8.6 只判「配置行 ∈ imgOcrNeed」，**没看这次图片有没有真的命中**
   * ⇒ 图没识别到 / 动态值一个都没在图上，照样出一行空壳。用户原话是「**如果命中**，则出现一个
   * 自定义标题」——所以这里加一道闸：`hit` 由 `ocrFieldHit()` 现算，没命中就不出这一行。 */
  function mergeRowsFor(meta, cfg) {
    const mg = (cfg && cfg.imgMerge) || null;
    if (!mg || mg.on === false || !mg.rows || !mg.rows.length) return [];
    const TN = KH.TextNorm;
    const keyOf = (s) => (TN ? TN.keyOf(s) : String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase());
    const need = String((meta && meta.imgOcrNeed) || '');
    /* 动态词与判定侧用同一套切分：指向字段/取值后缀里的逗号、顿号、空白不是词条分隔符。
     * 旧实现按分隔符硬切，带后缀的字段（如 `开发者#期=别名` 或指向含空白的字段）会从
     * `have` 里漏掉，合并行落到静态进表路径。 */
    let have;
    const Scope = KH.Scope;
    if (Scope && typeof Scope.splitNeedTokens === 'function' && typeof Scope.splitChip === 'function') {
      const known = [];
      try {
        const F = KH.Fetch;
        if (F && typeof F.parseLabels === 'function') {
          for (const it of (F.parseLabels(String((meta && meta.fetchLabels) || '')) || [])) {
            const name = String((it && it.label) || '').trim();
            if (name && known.indexOf(name) < 0) known.push(name);
          }
        }
      } catch (e) { /* 无抓取字段表时只按无指向词取 */ }
      have = [];
      for (const tok of Scope.splitNeedTokens(need, known)) {
        const p = Scope.splitChip(tok, known);
        if (!p || p.cmp) continue;
        let name = tagText(p.name);
        try {
          const q = (KH.Fetch && typeof KH.Fetch.parseLabelSpec === 'function') ? KH.Fetch.parseLabelSpec(name) : null;
          if (q && q.label) name = tagText(q.label);
        } catch (e) { /* 保持 splitChip 给出的裸名 */ }
        const k = keyOf(name);
        if (k && have.indexOf(k) < 0) have.push(k);
      }
    } else {
      have = need.split(/[,，、;；\s]+/).map(tagText).filter(Boolean).map(keyOf);
    }
    /* 【2.0.8.7 口径 B2】不在动态词表里的字段也能触发，但**必须真的进表出了值**：
     * 用户场景②是「图里命中『登记号』→ 进表（标题登记号，内容 abc1234）→ 合并」，
     * 这里的「登记号」是静态命中词，通常不会写进 `imgOcrNeed`。只按「图有命中」就出行会误报
     * （图里认出一个无关词也算），所以判据落在「`ocrExtraRows()` 为这个字段产出了值」上。
     * 懒算：配置里只要还有动态字段走，就不去碰 OCR 条目表。 */
    let staticMap = null;
    const staticValues = () => {
      if (staticMap) return staticMap;
      staticMap = new Map();
      let rows = [];
      try { rows = ocrExtraRows(meta) || []; } catch (e) { rows = []; }
      for (let i = 0; i < rows.length; i++) {
        const k = keyOf(rows[i] && rows[i].label);
        const v = String((rows[i] && rows[i].value) || '').trim();
        if (k && v && !staticMap.has(k)) staticMap.set(k, v);
      }
      return staticMap;
    };
    const out = [];
    for (let i = 0; i < mg.rows.length; i++) {
      const r = mg.rows[i] || {};
      const f = tagText(r.field);
      if (!f) continue;
      const title = tagText(r.title) || f;
      const hidden = r.hidden === true;
      const onConflict = r.onConflict || 'mark';
      /* 【2.0.8.18 需求①】两条触发路径都要把**另一路的值**一起带出去，合并层才能判冲突：
       *   · 动态词路径：值来自 DOM 抓取（`decorateMerge` 现取），OCR 进表值可能另有其一；
       *   · 静态进表路径：值就是 OCR 进表值，DOM 抓取值此时还不知道（同样在合并层取）。
       * 旧实现只出一条路、另一条静默丢弃 —— 用户说的「不一致」正是这样被吞掉的。 */
      if (have.indexOf(keyOf(f)) >= 0) {
        const hit = ocrFieldHit(meta, f);
        const ocrValue = staticValues().get(keyOf(f)) || '';
        out.push({ field: f, title: title, hidden: hidden, hit: hit, ocrValue: ocrValue, from: 'need', onConflict: onConflict });
        continue;
      }
      const v = staticValues().get(keyOf(f)) || '';
      if (v) out.push({ field: f, title: title, hidden: hidden, hit: true, value: v, ocrValue: v, from: 'table', onConflict: onConflict });
    }
    return out;
  }

  /**
   * 【2.0.8.7 需求①】「该字段的图片这次真的命中了吗」——唯一判决点。
   *
   * 命中 = 存在一条**属于这条规则、标签就是这个字段**的 OCR 条目，且
   *   · `state === 'done'` 且读到了文字；
   *   · 配了动态判据（`imgOcrNeed`）时：那些字段值**全部**在图上（`needMissingValues` 空）；
   *   · 没配动态判据时：静态「图片固定词」至少中一个（`matched` 非空）。
   *
   * 之所以不在 `decorateMerge` 里另判一次：判决与 `judgeInfo` 同源（同一份 `need`/`matched`），
   * 这里是"按字段聚合"的读法，改判决口径只需要改 `img-ocr.js` 那一处。
   */
  function ocrFieldHit(meta, field) {
    const I = KH.ImgOcr;
    if (!I || typeof I.items !== 'function') return false;
    const TN = KH.TextNorm;
    const want = TN ? TN.keyOf(field) : String(field == null ? '' : field).replace(/\s+/g, '').toLowerCase();
    if (!want) return false;
    const ruleId = String((meta && meta.pinId) || '');
    let list = [];
    try { list = I.items() || []; } catch (e) { return false; }
    for (let i = 0; i < list.length; i++) {
      const it = list[i] || {};
      if (ruleId && String(it.ruleId || '') !== ruleId) continue;
      const labelKey = TN ? TN.keyOf(it.label) : String(it.label == null ? '' : it.label).replace(/\s+/g, '').toLowerCase();
      if (labelKey !== want) continue;
      if (it.state !== 'done' || !it.text) continue;
      /* 命中口径只有一份：judgeInfo 已把静态词与动态值（任一出现）统一写进 `it.matched`。
       * 旧实现在这里另做 AND（要求动态值全齐），与 judgeInfo 的任一命中相反：
       * OCR 原文里明明已有词并高亮，合并表却提示「未命中」。 */
      if ((it.matched || []).length) return true;
    }
    return false;
  }

  const head = {
    /**
     * 命中集 → 有效条目（顺序 = 入参顺序 = 文档序，全程**不排序**）。
     * 一条 = 有 kw（去首尾空白后非空）；空文本命中不参与比较、也不计入命中数。
     * @returns {Array<{kw: string, adj: string}>}
     */
    tagEntries(entries) {
      const out = [];
      for (const e of entries || []) {
        if (!e) continue;
        const kw = tagText(e.kw);
        if (!kw) continue;
        out.push({ kw, adj: tagText(e.adj) });
      }
      return out;
    },

    /**
     * 命中 → 卡片标签 HTML（单条形态：`🔖 标题 → 关键词` / `🔖 关键词`）。
     * **一张卡命中多个时默认只展示最短的那一个**；命中数 > 1 时后面追加一个计数小标，
     * 点小标由 panel.renderTags 就地铺开下拉（本函数只出串，不碰 DOM）。
     * 「最短」= 去首尾空白后按**码点数**（[...s].length，不是 String.length，避免代理对误算）；
     * 并列最短取**文档序第一个** —— 只做挑选，不排序、不随机（同一输入必得同一输出）。
     * @param {Array<{kw: string, adj: string}>} entries
     * @param {number} [pickIdx] 用户从下拉里选过的条目序号（见 panel.pickedTags）；非法则回到最短
     */
    tagHtml(entries, pickIdx) {
      const list = this.tagEntries(entries);
      if (!list.length) return '';
      let best = 0;
      if (typeof pickIdx === 'number' && pickIdx >= 0 && pickIdx < list.length) {
        best = pickIdx;
      } else {
        for (let i = 1; i < list.length; i++) {
          if ([...list[i].kw].length < [...list[best].kw].length) best = i;
        }
      }
      const e = list[best];
      /* 【2026-12-24 · 需求⑥】不再在标题后面另挂一个数字胶囊：合并展示改成「内容²」——
       * 命中数 > 1 时在标题本身末尾跟上标数字，并且**标题整块**就是下拉的触发器
       * （data-kh-tag-title / role=button），不再有点击数字小标那套交互。
       * 命中 1 个：只出标题，不可展开、不加 role。悬停说明与 aria 状态仍在 renderTags 的 DOM 层挂。 */
      const multi = list.length > 1;
      let inner = e.adj
        ? '<span class="khin-item-kw">' + ico('tag', 12) + ' ' + escText(e.adj) + '</span>' +
          '<span class="khin-item-adj">→ ' + escText(e.kw) + '</span>'
        : '<span class="khin-item-kw">' + ico('tag', 12) + ' ' + escText(e.kw) + '</span>';
      if (multi) inner += '<sup class="khin-tag-sup">' + list.length + '</sup>';
      return '<span class="khin-item-title' + (multi ? ' is-multi' : '') + '"' +
        (multi ? ' data-kh-tag-title="1" role="button" tabindex="0" aria-haspopup="listbox"' : '') +
        '>' + inner + '</span>';
    },

    /**
     * 下拉内容 HTML（纯函数：数组进、字符串出；测试走 `KH.ImportantNote.head.*`，
     * 没有面板 DOM 通路，所以**可断言的那一层就是这条串**）。
     * 头行给总数、体里最多 TAG_LIST_MAX 条（超出只少渲染条目，不截断文本）。
     * 安全：每条命中**各自**过 escText；且**绝不把命中文本拼进任何 HTML 属性** ——
     * escText 只转义 & < >，双引号/单引号原样放行，拼进属性就是注入面。
     * 列表项的完整文本因此走 DOM 层 `el.title = kw`（见 panel.renderTags）。
     * @param {Array<{kw: string, adj: string}>} entries
     * @param {number} [max] 覆盖上限（默认 TAG_LIST_MAX）
     */
    tagListHtml(entries, max) {
      const list = this.tagEntries(entries);
      if (!list.length) return '';
      const cap = (typeof max === 'number' && isFinite(max) && max > 0)
        ? Math.floor(max) : TAG_LIST_MAX;
      let body = '';
      for (let i = 0; i < list.length && i < cap; i++) {
        /* 下拉条目要能键盘选中（T29 / F4.3：原来只能点，键盘打开了也选不了）。
         * role + tabindex 让它进 Tab 序列、被读屏当按钮念；Enter/空格的绑定在
         * panel.renderTags 的 DOM 层（元素每次重画都是新的，直接绑、不用委托）。
         * 命中文本仍只做文本内容、绝不进任何属性（escText 不转义引号）。 */
        body += '<div class="khin-tag-item" data-kh-tag-idx="' + i + '" role="button" tabindex="0">' +
                escText(list[i].kw) + '</div>';
      }
      return '<div class="khin-tag-list" role="listbox">' +
               '<div class="khin-tag-list-h">' +
                 escText(KH.OcrCopy.render(KH.OcrCopy.VIEW.hitsTotal, { n: list.length })) +
               '</div>' +
               '<div class="khin-tag-list-b">' + body + '</div>' +
             '</div>';
    },

    /**
     * 命中集 → 卡片列表。
     * 两级聚合：先按**内容(note)** 分卡（内容不一致绝不进同一卡），
     * 卡内 entries 去重后交给 tagHtml 做形态聚合。
     * 每条卡片还带 `pinIds`（来源规则的 `ruleId` 集合），只服务「置顶排序」的匹配（见 sortByPins）。
     * @param {object[]} hits  registry 命中
     * @param {Set<string>} ignored 本次会话被用户关掉的笔记内容
     */
    build(hits, ignored, cfg) {
      const rawMap = new Map();     // note\0kw\0adj -> { note, kw, adj, pinIds, imgSize, bg }
      /* 【2026-11-16 用户拍板·方案 A】关键词自己写的比对对子（`开发者#比=著作权人`）。
       * 一张卡上所有命中的规则并起来：同一对只留一条（按字段键排序后的签名去重）。 */
      const pairMap = new Map();
      const addPairs = (rawLabels) => {
        if (!rawLabels) return;
        const RULES = KH.Compare && KH.Compare.Rules;
        if (!RULES || typeof RULES.pairsOfLabels !== 'function') return;
        const ps = RULES.pairsOfLabels(rawLabels) || [];
        for (let pi = 0; pi < ps.length; pi++) {
          const p = ps[pi];
          const sig = [p.kl, p.kr].sort().join('\u0001');
          if (!sig || pairMap.has(sig)) continue;
          pairMap.set(sig, p);
        }
      };
      for (const h of hits || []) {
        if (!h || !h.meta) continue;
        let note = String(h.meta.importantNote || '').trim();
        const fieldsHtml = h.meta.fetchHtml || '';
        // 重要笔记正文 = 用户重要笔记（Markdown）+ 抓取字段的多行表格
        if (fieldsHtml) note = note ? (note + '\n' + fieldsHtml) : fieldsHtml;
        if (!note) continue;                                   // 空内容忽略
        if (ignored && ignored.has(note)) continue;
        addPairs(h.meta.fetchLabels);
        const kw = String(h.meta.text || h.meta.display || '').trim();
        if (!kw) continue;
        /* `→ 后半截` 只在**和前半截不是同一个词**时才显示（2.0.2.17 需求④）。
         * 典型就是「仅抓取」：没有核心词，`combo.js` 的 `display` 只能退回标签词
         * （`core.trim() || label`），于是标签渲染成「🔖 标题 → 标题」—— 同一句话写两遍，
         * 白占一行宽度。判据用"两段相等"而不是 `meta.fetchOnly`：任何模式只要前后重复就不显示。 */
        /* 【2.0.23.32 · 需求①】组合词正则 `新版说明|软件介绍` 时，抬头前半截用**实际命中**的标题文字
         * （如「新版说明」），不再把整串正则原文摆出来；没有实际命中文字时回退配置原文。 */
        let adj = String(h.meta.labelHit || h.meta.label || '').trim();
        if (adj === kw) adj = '';
        /* 置顶排序的匹配键（2.0.2.6）：规则身份 `ruleId`（命中登记时由 core/index.js 写进 `meta.pinId`）。
         * **它只并入集合、不参与去重键** —— 普通词「价格」与组合词「价格×单价」的卡片文本都是「价格」，
         * 两张卡本来就该合成一条记录（去重键是 note\0kw\0adj），拆开会让同一张卡上的词显示两遍。 */
        const pinId = String(h.meta.pinId || '').trim().toLowerCase();
        const merge = mergeRowsFor(h.meta, cfg);
        const key = note + '\u0000' + kw + '\u0000' + adj;
        const prev = rawMap.get(key);
        if (prev) {
          if (pinId) prev.pinIds.add(pinId);
          /* 多条规则合成同一张卡时，只要有一条明确要求默认收起，就按收起；
           * 卡片只有一份，不能让先后顺序决定成败。 */
          if (h.meta.cardCollapsed === true) prev.cardCollapsed = true;
          merge.forEach((m) => {
            const p = prev.mergeMap.get(m.field);
            if (!p || (!p.hit && m.hit)) prev.mergeMap.set(m.field, m);
          });
          continue;   // 去重（但把 pinId / 合并行收进来）
        }
        rawMap.set(key, {
          note, kw, adj,
          pinIds: new Set(pinId ? [pinId] : []),
          imgSize: h.meta.imgSize || '',
          cardCollapsed: h.meta.cardCollapsed === true,
          mergeMap: new Map(merge.map((m) => [m.field, m])),
          noteFontSize: h.meta.noteFontSize || '',
          bg: h.meta.impNoteBg || ''
        });
      }

      const noteMap = new Map();    // note -> { note, imgSize, noteFontSize, bg, entrySet, pinIds }
      rawMap.forEach((r) => {
        let g = noteMap.get(r.note);
        if (!g) { g = { note: r.note, imgSize: r.imgSize, noteFontSize: r.noteFontSize, cardCollapsed: r.cardCollapsed, bg: r.bg, entrySet: new Set(), pinIds: new Set(), mergeMap: new Map() }; noteMap.set(r.note, g); }
        (r.mergeMap ? Array.from(r.mergeMap.values()) : []).forEach((m) => {
          /* 同一字段在多张卡上都有配置行 ⇒ 合成一行；这一轮真命中的那条优先
           * （否则可能被同字段的「没命中」覆盖掉，合并行就永远出不来）。 */
          const prev = g.mergeMap.get(m.field);
          if (!prev || (!prev.hit && m.hit)) g.mergeMap.set(m.field, m);
        });
        if (!g.imgSize && r.imgSize) g.imgSize = r.imgSize;
        if (!g.noteFontSize && r.noteFontSize) g.noteFontSize = r.noteFontSize;
        if (r.cardCollapsed) g.cardCollapsed = true;
        if (!g.bg && r.bg) g.bg = r.bg;
        g.entrySet.add(r.kw + '\u0000' + (r.adj || ''));
        r.pinIds.forEach((p) => g.pinIds.add(p));
      });

      const items = [];
      noteMap.forEach((g) => {
        const entries = [];
        g.entrySet.forEach((k) => {
          const i = k.indexOf('\u0000');
          entries.push({ kw: k.slice(0, i), adj: k.slice(i + 1) });
        });
        items.push({ note: g.note, entries, pinIds: Array.from(g.pinIds), imgSize: g.imgSize || '', noteFontSize: g.noteFontSize || '', cardCollapsed: g.cardCollapsed === true, bg: g.bg || '', mergeRows: Array.from(g.mergeMap.values()), pairs: Array.from(pairMap.values()) });
      });
      return items;
    },

    /**
     * 内容脏检查：命中集合未变 → 不重建 DOM（避免无关变化导致闪烁/重播入场动画）。
     *
     * 【key 必须含 imgSize / noteFontSize】单卡的尺寸与字号都是靠 `renderItems` 给该卡写**内联**
     * `--kh-img-size` / `--kh-note-fs`（`el.style.setProperty(…)`）生效的，
     * 而它们是**渲染期**写的：key 不含这两个键时，"只改某词/分组的图片尺寸或字号、内容一字未变"
     * 会判成不脏 → 跳过 renderContent → 卡片尺寸/字号不刷新（把词级值删掉时更糟：
     * 旧的内联值会一直残留）。所以尺寸与字号变化必须算脏。
     */
    changed(oldItems, newItems) {
      if ((oldItems || []).length !== (newItems || []).length) return true;
      const key = (it) => (it.note || '') + '\u0001' + (it.bg || '') + '\u0001' + (it.imgSize || '') + '\u0001' +
        (it.noteFontSize || '') + '\u0001' + (it.cardCollapsed ? '1' : '0') + '\u0001' +
        (it.entries || []).map(e => (e.kw || '') + '\u0003' + (e.adj || '')).sort().join('\u0002') +
        /* 【2.0.8.7 需求①】图文合并行的「这次命没命中」也算内容：OCR 结果一回来，
         * 该出现的合并行要出现、不该出现的要消失 —— 不把它放进指纹，面板会一直停在旧样子。 */
        '\u0004' + (it.mergeRows || []).map(r => (r.field || '') + ':' + (r.hit ? '1' : '0') + ':' +
          (r.hidden ? '1' : '0') + ':' + (r.title || '') + ':' + (r.value || '')).join('\u0005') +
        /* 【2.0.8.19 · P4】比对结论也算内容：OCR 值一变，结论行必须跟着变（否则停在旧结论上，
         * 这比不显示更糟 —— 用户会拿一行过期结论去判断"要不要授权书"）。 */
        '\u0006' + (it.compare ? (it.compare.rows || []).map(r => (r.left || '') + ':' + (r.right || '') +
          ':' + (r.rv || []).join('/') + ':' + (r.lvOcr || []).join('/')).join('\u0005') +
          ':' + (it.compare.hasDoc ? '1' : '0') : '');
      const oldKeys = new Set((oldItems || []).map(key));
      for (const it of newItems) if (!oldKeys.has(key(it))) return true;
      return false;
    },

    /**
     * 置顶排序表（2.0.2.5 需求④）：`cfg.importantNote.pinOrder` → 关键词数组，最多 `KH.Config.NOTE_PIN_MAX` 个。
     * 解析口径（分隔符 / trim / 丢空 / 去重 / 截断）的**唯一真源**是 `KH.Config.pinOrderKeys`
     * —— 设置页保存前调的是同一个函数，别在这里抄第二份。
     * 【2.0.2.6】表里的值现在是**关键词 id**（设置页下拉框给的），不再是手写的卡片文本；
     * 旧的文本值照旧生效（见 `sortByPins` 的两路匹配）。
     */
    parsePins(cfg) {
      const raw = cfg && cfg.importantNote ? cfg.importantNote.pinOrder : '';
      return KH.Config.pinOrderKeys(raw);
    },

    /** 2.0.22.11：拖动排序纯函数。把 from 位置的一项移到 to 位置，返回新数组（越界原样拷贝）。 */
    reorderPins(pins, from, to) {
      const next = (pins || []).slice();
      if (from < 0 || to < 0 || from >= next.length || to >= next.length || from === to) return next;
      const moved = next.splice(from, 1)[0];
      next.splice(to, 0, moved);
      return next;
    },

    /**
     * 按置顶表**稳定**排序：命中的卡片按 `pins` 里的先后排到最前；未命中的卡片保持原有相对顺序
     * （`Array.prototype.sort` 自 ES2019 起稳定 ⇒ rank 相同的一律不动）。
     * 一张卡命中多个置顶项时取**最靠前**的那个下标（卡上挂了两个词时，用户写在前面的那个说了算）。
     *
     * 匹配两路，都 trim 后不区分大小写**精确相等**（不做包含匹配）：
     *   · 卡片关键词 `entries[].kw`（= `meta.text`）—— 2.0.2.5 的手写文本口径，保留兼容；
     *   · 卡片来源规则的 id `pinIds`（= `meta.pinId` = `ruleId`）—— 2.0.2.6 起设置页下拉框的口径。
     * 第二路是必需的：正则词的卡片文本是**运行时命中的页面文本**、罕见字的卡片文本是那个生僻字，
     * 两者都无法从配置侧枚举出来；而且它还能区分「普通词『价格』」与「组合词『价格×单价』」
     * （两张卡的 `kw` 都是「价格」，只有 ruleId 不同）。
     * 空表 ⇒ 原样返回（调用方据此跳过排序，旧行为一字不变）；始终返回新数组，不动入参。
     */
    sortByPins(items, pins) {
      const list = (items || []).slice();
      const order = KH.Config.pinOrderKeys(pins);
      if (!order.length) return list;
      /* A-04：匹配口径只有 KH.Config.pinRankOf 一份；这里只负责按位次稳定排序。 */
      const rankOf = (it) => { const r = KH.Config.pinRankOf(it, order); return r < 0 ? order.length : r; };
      return list.sort((a, b) => rankOf(a) - rankOf(b));
    }
  };

  /* =================== 面板 =================== */

  /* ==========================================================================
   * 【2.0.8.7 需求③ → 2.0.8.8 需求①】摘要列「收纳态」也要看得出类别
   * --------------------------------------------------------------------------
   * 2.0.8.7 的原话是「收纳状态不太好判断这个卡片属于什么类别」，当时的做法是整行铺一层
   * **极浅的卡片底色 + 左边 3px 色条 + 行头类别 chip**。
   * 2.0.8.8 用户把这层底色的口径改了：「底色不要自己搞，直接复用卡片颜色就行。你现在搞的
   * 颜色太淡了，还会和其他淡色卡片混淆从而误判重要程度。」
   * ⇒ 底色下面只剩一个函数（`rowBgOf`），返回的就是卡片原色；色条与方点已随同色而退休。
   * 类别 chip（`entries[].adj`）保持不变。
   * ======================================================================== */
  /**
   * 【2.0.8.8 需求①】收纳态整行铺的底色 = **卡片本身的颜色**。
   * 旧实现把卡片色降到 10% 透明度，用户口径是「颜色太淡，和别的淡色卡片混淆、误判重要程度」，
   * 所以这里不再换算，只做规范化（`#abc` → `#aabbcc`、8 位带 alpha 的取前 6 位）。
   * 颜色唯一来源仍是 `item.bg`（卡片 `.khin-item` 的 `background`），别处不要再调浓淡。
   */
  function rowBgOf(hex) {
    const h = String(hex || '').replace('#', '');
    if (!/^[0-9a-fA-F]{3,8}$/.test(h)) return '';
    if (h.length === 3 || h.length === 4) {
      return ('#' + h[0] + h[0] + h[1] + h[1] + h[2] + h[2]).toLowerCase();
    }
    if (h.length === 6 || h.length === 8) return ('#' + h.slice(0, 6)).toLowerCase();
    return '';
  }

  /**
   * 【2.0.8.8 需求②③】抓取表里按字段 key（`title` / `dev` / `entity` / `link` / `policy`）找那一行。
   * 跳过合并行（它们的左列是自定义标题，可能和字段同名）。
   */
  function rowOfField(table, key) {
    const S = (KH && KH.Compare && KH.Compare.Sources) || null;
    if (!S || !table || !table.querySelectorAll) return null;
    const trs = table.querySelectorAll('tr');
    for (let i = 0; i < trs.length; i++) {
      const tr = trs[i];
      if (String(tr.className || '').indexOf('kh-merge-row') >= 0) continue;
      const tds = tr.querySelectorAll('td');
      if (!tds.length) continue;
      /* 合并行里一行可能是「开发者 / 核准主体名称」两个字段，`fieldKey(单名)` 只认得出一个，
       * 所以这里问「这一行有没有这个 key」而不是「这一行叫什么」。 */
      const keys = S.fieldKeysOf(tds[0]);
      if (keys.indexOf(key) >= 0) return tr;
    }
    return null;
  }

  /**
   * 【2.0.13 · A2】按字段名从抓取表里取「本页」那一格的值（渲染时取数）。
   * 与旧 `decorateMerge` 里的局部 `valueOf` 只差一处：字段名走 `NC.labelsOf`——
   * 它已从右端逆序剥掉 `.kh-verdict` / `.kh-policy-flag` / `.kh-table-more`。
   * 旧写法读 `tds[0].textContent`，浮窗复用旧卡时左列还挂着上一轮的「✔ 一致」
   * ⇒ 归一后的名字对不上 ⇒ 取不到值 ⇒ 结论行误报「缺字段」（§9.2 隐患）。
   * @returns {string} 值；没有这一行就是空串
   */
  function fetchField(table, field) {
    /* 【2.0.13 · R2】取字段只有一份实现：compare/sources.js。
     * 它已经处理「合并行多个名字」「从右端逆序剥 .kh-verdict / .kh-evidence」，
     * 以及「行在、值空也算 found」（调用方据此区分 ⚙ 待配置 与 ？ 未查明）。 */
    const S = (typeof KH !== 'undefined' && KH && KH.Compare && KH.Compare.Sources) || null;
    if (S && typeof S.field === 'function') return S.field(table, field);
    return { found: false, value: '' };
  }

  /** `fetchField` 的取值版：只关心值的地方（结论行）用它，不关心「这一行在不在」。 */
  function fetchValueOf(table, field) {
    return fetchField(table, field).value;
  }

  /**
   * 把一段校验说明挂到整行上。
   * 光设 `td.title` 不够：标签格里 `.kh-lbt`（合并行的「全部字段名」）和值格里
   * `.kh-val-box`（被截断时给的全文）各自带 title，悬停时子元素的 title 会盖住 td 的，
   * 用户根本看不到校验说明 —— 所以这两个自带 title 的元素改成「底文案 + 校验说明」。
   * 底文案只存一次（`data-kh-base-title`），重复画不会越叠越长。
   */
  function setCheckTip(row, tip) {
    if (!row || !row.querySelectorAll) return;
    const tds = row.querySelectorAll('td');
    /* 自动子项是 .kh-auto-kv（div，不是 tr）：说明挂到整项与值段（可见内容只有值），
     * 让鼠标停在值上就能看到结论。值上的「点击复制」底提示仍由 data-kh-base-title 保留。 */
    if (!tds.length && row.classList && row.classList.contains('kh-auto-kv')) {
      row.title = tip || '';
      const kids = row.querySelectorAll('.kh-auto-v');
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (!k.getAttribute || !k.setAttribute) continue;
        if (k.getAttribute('data-kh-base-title') === null) {
          k.setAttribute('data-kh-base-title', k.getAttribute('title') || '');
        }
        const base = k.getAttribute('data-kh-base-title') || '';
        k.title = !tip ? base : (base ? base + '\n\n' + tip : tip);
      }
      return;
    }
    for (let i = 0; i < tds.length; i++) {
      const td = tds[i];
      td.title = tip;
      const kids = td.querySelectorAll ? td.querySelectorAll('.kh-lbt, .kh-val-box') : [];
      for (let j = 0; j < kids.length; j++) {
        const k = kids[j];
        if (!k.getAttribute || !k.setAttribute) continue;
        if (k.getAttribute('data-kh-base-title') === null) {
          k.setAttribute('data-kh-base-title', k.getAttribute('title') || '');
        }
        const base = k.getAttribute('data-kh-base-title') || '';
        /* tip 传空串 = 还原（结论撤销时不能把上一轮的说明留在悬停里）。 */
        k.title = !tip ? base : (base ? base + '\n\n' + tip : tip);
      }
    }
  }

  /** 结果底色只涂内容列：标题列保持纸面/表头底色；传空串就还原成日夜常态内容面。 */
  function tintRow(row, color) {
    if (!row || !row.querySelectorAll) return;
    const tds = row.querySelectorAll('td');
    if (!tds.length) {
      /* 【2.0.23.31】嵌套自动子项不是 tr：底色只落在值行（著作权人取 is-owner 那一行），
       * 不再铺满整个 .kh-auto-kv 容器。撤销时同时清掉容器与值行的旧内联样式。 */
      if (row.style) { row.style.background = ''; row.style.color = ''; }
      const lines = row.querySelectorAll('.kh-auto-line, .kh-auto-v');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].style) { lines[i].style.background = ''; lines[i].style.color = ''; }
      }
      if (color) {
        const line = row.querySelector('.kh-auto-line.is-owner') || row.querySelector('.kh-auto-line') || row.querySelector('.kh-auto-v');
        if (line && line.style) {
          line.style.background = color;
          line.style.color = '#1f2c2b';
        }
      }
      return;
    }
    for (let i = 0; i < tds.length; i++) {
      const td = tds[i];
      /* 【2026-12-23】结论色只属于内容列；标题单元格无论一致/不一致/未查明都保持原底色。 */
      if (td.classList && td.classList.contains('kh-table-label')) {
        td.style.background = '';
        td.style.color = '';
        continue;
      }
      td.style.background = color || '';
      td.style.color = color ? '#1f2c2b' : '';
      if (color) td.title = td.title || '';
    }
  }

  /**
   * 【2026-12-24 · 用户需求③】核验结果胶囊（标题 / 法人 / 隐私）**固定**放在卡片抬头行内，
   * 不论展开还是收起都紧挨在折叠按钮之前 —— 不再在抬头与表格之间独占一行浪费高度。
   */
  function placeVerdicts(el, head, box) {
    if (!el || !head || !box || !box.parentNode) return;
    const btn = head.querySelector ? head.querySelector('.khin-item-fold') : null;
    if (btn) {
      if (box.parentNode !== head || box.nextSibling !== btn) head.insertBefore(box, btn);
    } else if (box.parentNode !== head) {
      head.appendChild(box);
    }
  }

  /**
   * 【2026-12-15 · 用户 m04077 ③ + m04451】把比对结论写到判定行上，不再渲染任何行内小标。
   * 底色（能涂的行）+ 悬停详情（setCheckTip）承接全部状态；`tr[data-kh-verdict]` 供卡片抬头汇总读取。
   * 旧版本留下的 .kh-verdict 节点在这里摘掉，右侧 18px 的让位 class 也一起撤掉，把宽度还给内容。
   * @param {Element} tr 判定行
   * @param {string} state same|ok / diff|warn / unknown
   * @param {string} tip 悬停说明；未查明时必须非空
   * @returns {null} 行内不再有可见标记
   */
  function setVerdictMark(tr, state, tip) {
    const C = (typeof KH !== 'undefined' && KH && KH.Compare) || null;
    const m = (C && typeof C.markOf === 'function') ? C.markOf(state) : null;
    if (!tr || !tr.querySelectorAll) return null;
    /* 状态记到 `tr[data-kh-verdict]`：卡片的体检条 / 抬头徽标靠它汇总，不用把判定再算一遍。 */
    let mark = tr.querySelector('.kh-verdict');
    /* 判定撤销（比如值被清空）时旧标记也要跟着撤，否则会留下上一轮的结论。 */
    if (mark && mark.parentNode) mark.parentNode.removeChild(mark);
    const hosts = tr.querySelectorAll('.kh-verdict-host');
    for (let hi = 0; hi < hosts.length; hi++) hosts[hi].classList.remove('kh-verdict-host');
    if (tr.removeAttribute) {
      if (m && tr.setAttribute) tr.setAttribute('data-kh-verdict', String(state));
      else tr.removeAttribute('data-kh-verdict');
    }
    return null;
  }


  /** 类别名：取第一条命中词所属规则的备注（`adj`）；没备注就空着，不硬编「未分类」。 */
  function catOf(item) {
    const entries = (item && item.entries) || [];
    for (let i = 0; i < entries.length; i++) {
      const adj = tagText(entries[i] && entries[i].adj);
      if (adj) return adj.length > 8 ? adj.slice(0, 8) + '…' : adj;
    }
    return '';
  }

  /** 类别名全称（不截断）：页的身份要用它，显示才用 catOf 的截断名。
   * 否则「项目管理规范」与「项目管理流程」会被截成同一个「项目管理规范…」而合成一页。 */
  function catFullOf(item) {
    const entries = (item && item.entries) || [];
    for (let i = 0; i < entries.length; i++) {
      const adj = tagText(entries[i] && entries[i].adj);
      if (adj) return adj;
    }
    return '';
  }

  /** 一张卡在分页视图里被置顶到第几位（-1 = 没置顶）。
   * A-04：直接复用单一匹配口径 KH.Config.pinRankOf；本文件不再维护第三份 rank 实现。 */
  function pinRankOf(item, pins) {
    return KH.Config.pinRankOf(item, pins);
  }

  /* 【2026-12-16 · 分页按关键词管理分组】旧分页只读命中项 meta.label（组合词的备注），
   * 普通关键词的 groupId 完全没参与，结果不同分组的词全挤进唯一一页「未分组」。
   * 现在页的唯一依据是：置顶（置顶排序命中）→ 关键词管理分组（cfg.groups 顺序）→ 未分组。
   * 页 key 用分组 id（改名不换页）；组被删掉/组名为空/关键词不再属于有效组时归未分组；
   * 空组不出页。一张卡由多个关键词合并而成且它们分属多组时，只归**配置顺序最靠前**的那一组，
   * 不重复出现在多页；右键截图卡不属于任何分组，仍归未分组。 */
  function cardGroupOf(item, cfg) {
    const groups = (cfg && Array.isArray(cfg.groups)) ? cfg.groups : [];
    if (!groups.length) return null;
    const ids = new Set(((item && item.pinIds) || []).map((x) => String(x).toLowerCase()));
    if (!ids.size) return null;
    const kws = (cfg && Array.isArray(cfg.keywords)) ? cfg.keywords : [];
    const byId = new Map();
    for (const k of kws) {
      if (k && k.id != null) byId.set(String(k.id).toLowerCase(), k);
    }
    for (const g of groups) {
      if (!g || g.id == null) continue;
      const name = String(g.name == null ? '' : g.name).trim();
      if (!name) continue;
      const gid = String(g.id);
      for (const id of ids) {
        const k = byId.get(id);
        if (k && k.groupId != null && String(k.groupId) === gid) return { id: gid, name: name };
      }
    }
    return null;
  }

  /** 这张卡由哪些关键词（规则）合成：只认配置里真实存在的关键词 id（统一小写）。 */
  function cardKeywordIds(item) {
    const raw = (item && item.pinIds) || [];
    const out = [];
    for (const id of raw) {
      const s = String(id == null ? '' : id).trim().toLowerCase();
      if (s && out.indexOf(s) < 0) out.push(s);
    }
    return out;
  }

  /** 单张卡在分页视图里的唯一归属：'pin' / 'gid:<分组id>' / 'other'。 */
  function pageKeyOf(item, pins, cfg) {
    if (pinRankOf(item, pins) >= 0) return 'pin';
    const g = cardGroupOf(item, cfg);
    return g ? 'gid:' + g.id : 'other';
  }

  /** 页表：置顶页（有置顶卡才出）→ 各配置分组页（按分组管理顺序，只出有卡的组）→ 未分组（恒最后）。
   * 置顶卡只出现在置顶页，不重复；hasCtx 为真时未分组页也要在——右键截图卡归它。 */
  function buildPages(items, pins, hasCtx, cfg) {
    const list = items || [];
    const groupCounts = new Map();
    let pinCount = 0;
    let otherCount = 0;
    for (const it of list) {
      if (pinRankOf(it, pins) >= 0) { pinCount += 1; continue; }
      const g = cardGroupOf(it, cfg);
      if (g) groupCounts.set(g.id, (groupCounts.get(g.id) || 0) + 1);
      else otherCount += 1;
    }
    const pages = [];
    if (pinCount) pages.push({ key: 'pin', label: '置顶', kind: 'pin', count: pinCount });
    const emitted = new Set();
    const groups = (cfg && Array.isArray(cfg.groups)) ? cfg.groups : [];
    for (const g of groups) {
      if (!g || g.id == null) continue;
      const name = String(g.name == null ? '' : g.name).trim();
      const gid = String(g.id);
      if (!name || emitted.has(gid)) continue;
      const n = groupCounts.get(gid) || 0;
      if (!n) continue;
      emitted.add(gid);
      pages.push({ key: 'gid:' + gid, label: name, kind: 'group', count: n });
    }
    if (otherCount || hasCtx) pages.push({ key: 'other', label: '未分组', kind: 'other', count: otherCount });
    return pages;
  }

  /* ===================== 笔记表格 HTML 白名单净化 =====================
   * 抓取表格是存进笔记的 HTML 字符串。旧 noteFragment 直接 `tmp.innerHTML = m[0]`，
   * 页面抓到的值若被拼成 `<img onerror=…>` 等结构，就会在扩展的 shadow DOM 里执行
   * （甚至继承 chrome.runtime 权限）。这里统一走 DOMParser（惰性文档，不执行脚本/不加载资源）
   * 再按**标签 + 属性 + URL 协议**白名单逐节点重建：只保留本插件自产的表格结构与样式类，
   * 事件属性/内联样式/脚本/外链对象一律丢弃。 */
  const NOTE_ALLOWED_TAGS = new Set([
    'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'COLGROUP', 'COL',
    'SPAN', 'DIV', 'DETAILS', 'SUMMARY', 'BUTTON', 'IMG', 'A', 'BR', 'B', 'STRONG', 'EM', 'I', 'U', 'S',
    'CODE', 'PRE', 'P', 'UL', 'OL', 'LI', 'SUP', 'SUB', 'SMALL'
  ]);
  const NOTE_DROP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT',
    'LINK', 'META', 'BASE', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION', 'VIDEO',
    'AUDIO', 'SOURCE', 'CANVAS', 'FORM'
  ]);
  function noteSafeClass(v) {
    const out = [];
    for (const tok of String(v == null ? '' : v).split(/\s+/)) {
      if (!tok || out.indexOf(tok) >= 0) continue;
      if (/^(?:kh-[a-z0-9-]+|khin-(?:imgph|pdf|pdf-pending))$/.test(tok)) out.push(tok);
    }
    return out.join(' ');
  }
  function noteSafeUrl(raw, forSrc) {
    const v = String(raw == null ? '' : raw).trim();
    if (!v) return null;
    /* 浏览器解析 URL 时会忽略 ASCII 控制字符与空白 ⇒ 比对协议前先去掉它们，防 `java\tscript:` 绕过。 */
    const compact = v.replace(/[\u0000-\u0020]+/g, '');
    if (forSrc) {
      if (/^(https?:|blob:)/i.test(compact)) return v;
      if (/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(compact)) return v;
      if (/^(?:\/(?!\/)|\.\.?\/|[A-Za-z0-9_-]+\/)/.test(compact)) return v;
      return null;
    }
    if (/^(https?:|mailto:)/i.test(compact)) return v;
    if (/^(?:#|\/(?!\/)|\.\/|\.\.\/)/.test(compact)) return v;
    return null;
  }
  function noteSafeAttr(name, value, tag) {
    const n = String(name == null ? '' : name).toLowerCase();
    const v = String(value == null ? '' : value);
    if (!/^[a-z][a-z0-9:-]*$/.test(n)) return null;
    if (n.indexOf('data-') === 0) return /^data-kh[a-z0-9-]*$/.test(n) ? v : null;
    if (n === 'class') return noteSafeClass(v);
    if (n === 'title' || n === 'alt') return v;
    if (n === 'colspan' || n === 'rowspan' || n === 'width' || n === 'height') {
      return /^\d{1,4}$/.test(v.trim()) ? v.trim() : null;
    }
    if (n === 'open') return '';
    if (n === 'href') { const u = noteSafeUrl(v, false); return u == null ? null : u; }
    if (n === 'src') { const u = noteSafeUrl(v, true); return u == null ? null : u; }
    if (n === 'target') return (v === '_blank' || v === '_self') ? v : null;
    if (n === 'loading') return v === 'lazy' ? 'lazy' : null;
    return null;
  }
  function noteCopySafeNode(node, doc, parent) {
    if (node.nodeType === 3) { parent.appendChild(doc.createTextNode(node.nodeValue || '')); return; }
    if (node.nodeType !== 1) return;
    const tag = String(node.tagName || '').toUpperCase();
    if (NOTE_DROP_TAGS.has(tag)) return;
    if (!NOTE_ALLOWED_TAGS.has(tag)) {
      for (const ch of Array.from(node.childNodes || [])) noteCopySafeNode(ch, doc, parent);
      return;
    }
    let el;
    let deferredImgSrc = null;
    try { el = doc.createElement(tag.toLowerCase()); } catch (e) { return; }
    for (const a of Array.from(node.attributes || [])) {
      const an = String(a.name || '').toLowerCase();
      if (tag === 'A' && (an === 'target' || an === 'rel')) continue;
      const v = noteSafeAttr(an, a.value, tag);
      if (v === null) continue;
      /* IMG 的 src 延后到缩略图占位写好之后再决定写不写：先写原图会让浏览器在解析阶段
       * 就直连再拉一遍原图，后台缩略图又拉一遍，变成每个缩略图两份流量/两次解码。 */
      if (tag === 'IMG' && an === 'src') { deferredImgSrc = v; continue; }
      try { el.setAttribute(an, v); } catch (e) { /* 非法属性名直接丢弃 */ }
    }
    if (tag === 'IMG') {
      if (!deferredImgSrc) return;
      if (!el.getAttribute('alt')) el.setAttribute('alt', '');
      el.setAttribute('loading', 'lazy');
      prepareImgThumb(el, deferredImgSrc);
    }
    if (tag === 'A') {
      if (el.getAttribute('href')) {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      } else {
        el.removeAttribute('target');
      }
    }
    parent.appendChild(el);
    for (const ch of Array.from(node.childNodes || [])) noteCopySafeNode(ch, doc, el);
  }
  /** 把一段已匹配到的表格 HTML 解析并净化成新节点；解析失败/不是本插件表格返回 null。 */
  function safeNoteTable(doc, html) {
    if (typeof DOMParser === 'undefined') return null;
    let parsed = null;
    try { parsed = new DOMParser().parseFromString(String(html), 'text/html'); } catch (e) { return null; }
    const first = parsed && parsed.body ? parsed.body.firstElementChild : null;
    if (!first || String(first.tagName || '').toUpperCase() !== 'TABLE') return null;
    const cls = String(first.getAttribute('class') || '').split(/\s+/);
    if (cls.indexOf('kh-table') < 0 || cls.some((c) => c && c !== 'kh-table' && c !== 'kh-table-fetch' && c !== 'kh-table-check')) return null;
    const out = doc.createElement('table');
    for (const a of Array.from(first.attributes || [])) {
      const v = noteSafeAttr(a.name, a.value, 'TABLE');
      if (v !== null) out.setAttribute(String(a.name).toLowerCase(), v);
    }
    for (const ch of Array.from(first.childNodes || [])) noteCopySafeNode(ch, doc, out);
    return out;
  }

  const cardBgRgb = (raw) => {
    const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(raw || '').trim());
    if (!m) return null;
    let h = m[1];
    if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  };
  /* 自定义卡片底色：整张卡（含内层表格、链接、标签）一起切换纸墨语义，而不是只刷一层背景。
   * 选墨/选纸按 WCAG 相对亮度取对比更高的一端；中间亮度改用近黑/纯白，避免“浅奶油字压浅黄底”。 */
  const cardBgPalette = (raw) => {
    const rgb = cardBgRgb(raw);
    if (!rgb) return null;
    const lin = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); };
    const L = .2126 * lin(rgb[0]) + .7152 * lin(rgb[1]) + .0722 * lin(rgb[2]);
    const mix = (to, a) => 'rgb(' + rgb.map((v, i) => Math.round(v * (1 - a) + to[i] * a)).join(', ') + ')';
    const paper = 'rgb(' + rgb.join(', ') + ')';
    const lightTokens = {
      '--nw-paper-2': paper, '--nw-inset': mix([23, 42, 51], .07),
      '--nw-ink': '#14262f', '--nw-ink-2': '#1f353d', '--nw-muted': '#2c4148', '--nw-label-ink': '#1f353d',
      '--nw-line': mix([23, 42, 51], .24), '--nw-line-2': mix([23, 42, 51], .13),
      '--nw-indigo': '#17333e', '--nw-indigo-2': '#102a34', '--nw-on-accent': '#fbf5e8',
      '--nw-brass': '#946a30', '--nw-brass-bg': '#f4e4c4', '--nw-brass-ink': '#694914', '--nw-brass-line': '#b9965b',
      '--nw-ok': '#1b6349', '--nw-ok-bg': '#c6e8cf', '--nw-ok-line': '#86c79c',
      '--nw-warn': '#835114', '--nw-warn-bg': '#fbe8bb', '--nw-warn-line': '#d7b36b',
      '--nw-bad': '#8a351c', '--nw-bad-bg': '#f8c9b3', '--nw-bad-line': '#e6a086',
      '--nw-unknown': '#6b4f0f', '--nw-unknown-bg': '#fbf0bd', '--nw-unknown-line': '#d9c06d',
      '--nw-wait': '#365c92', '--nw-wait-bg': '#e7eef8', '--nw-wait-line': '#b4c8e2',
      '--nw-idle': '#62594e', '--nw-idle-bg': '#eee7da', '--nw-idle-line': '#d8cdbb',
      '--nw-mark-bg': '#f6dda2', '--nw-card-shadow': '0 1px 0 rgba(255,255,255,.5) inset, 0 1px 2px rgba(73,52,23,.08)',
      '--nw-active-bg': '#234b59', '--nw-active-ink': '#fbf5e8',
    };
    const darkTokens = {
      '--nw-paper-2': paper, '--nw-inset': mix([255, 255, 255], .07),
      '--nw-ink': '#fbf6ec', '--nw-ink-2': '#e2e9e7', '--nw-muted': '#cdd9d9', '--nw-label-ink': '#e2e9e7',
      '--nw-line': mix([255, 255, 255], .22), '--nw-line-2': mix([255, 255, 255], .12),
      '--nw-indigo': '#8fd5df', '--nw-indigo-2': '#a7e0e8', '--nw-on-accent': '#11212a',
      '--nw-brass': '#d7b16d', '--nw-brass-bg': '#40321c', '--nw-brass-ink': '#f1cc82', '--nw-brass-line': '#82683a',
      '--nw-ok': '#8ad6b8', '--nw-ok-bg': '#1c4a3d', '--nw-ok-line': '#2f6b59',
      '--nw-warn': '#f0c277', '--nw-warn-bg': '#403016', '--nw-warn-line': '#745727',
      '--nw-bad': '#f5b29a', '--nw-bad-bg': '#4a2a20', '--nw-bad-line': '#7a4434',
      '--nw-unknown': '#f0d27f', '--nw-unknown-bg': '#4a3c18', '--nw-unknown-line': '#79602a',
      '--nw-wait': '#a8c5f4', '--nw-wait-bg': '#1c304b', '--nw-wait-line': '#36527a',
      '--nw-idle': '#beb6a6', '--nw-idle-bg': '#28323a', '--nw-idle-line': '#3b4750',
      '--nw-mark-bg': '#655026', '--nw-card-shadow': '0 1px 0 rgba(255,255,255,.06) inset, 0 2px 8px rgba(0,0,0,.16)',
      '--nw-active-bg': '#d7b16d', '--nw-active-ink': '#172028',
    };
    let t;
    if (L >= .36) t = lightTokens;
    else if (L >= .179) {
      t = Object.assign({}, lightTokens, { '--nw-ink': '#000000', '--nw-ink-2': '#000000', '--nw-muted': '#000000', '--nw-indigo': '#000000', '--nw-indigo-2': '#000000', '--nw-brass': '#000000' });
    } else if (L > .10) {
      t = Object.assign({}, darkTokens, {
        '--nw-ink': '#ffffff', '--nw-ink-2': '#ffffff', '--nw-muted': '#ffffff', '--nw-indigo': '#ffffff', '--nw-indigo-2': '#ffffff', '--nw-brass': '#ffffff',
        /* 红底这类中间亮度底色仍用白墨保证正文/标签可读，但标题和抬头固定深墨不切白。 */
        '--nw-head-ink': '#14262f', '--nw-head-icon': '#1f353d', '--nw-head-btn': '#2c4148', '--nw-head-btn-hover': '#14262f',
        '--nw-label-ink': '#14262f',
      });
    } else t = darkTokens;
    /* 旧暗色规则（如 `:host([data-kh-theme="dark"]) .kh-table td`）读的是 --khin-*。
     * 仅设置 --nw-* 会让自定义浅底卡里的嵌套表格/核验子块继续沿用宿主的深色变量。
     * 把这些旧名映射到同一套卡片级自适应色板；它们只写在当前卡片上，不影响其他卡或面板。 */
    Object.assign(t, {
      '--khin-card': t['--nw-paper-2'], '--khin-card-2': t['--nw-paper-2'],
      '--khin-bg': t['--nw-paper-2'], '--khin-bg-2': t['--nw-paper-2'],
      '--khin-border': t['--nw-line'], '--khin-border-2': t['--nw-line-2'],
      '--khin-note': t['--nw-ink-2'], '--khin-text': t['--nw-ink'],
      '--khin-text-2': t['--nw-ink'], '--khin-text-3': t['--nw-muted'],
      '--khin-text-4': t['--nw-muted'], '--khin-text-5': t['--nw-muted'],
      '--khin-table-label-bg': t['--nw-inset'],
      '--khin-brand': t['--nw-indigo'], '--khin-brand-2': t['--nw-indigo-2'],
      '--khin-brand-deep': t['--nw-indigo'], '--khin-brand-soft': t['--nw-inset'],
      '--khin-brand-on-soft': t['--nw-ink'], '--khin-ink-on-solid': t['--nw-on-accent'],
      '--khin-hover-on-dark': t['--nw-inset'], '--khin-avatar': t['--nw-inset'],
      '--khin-tab-on-border': t['--nw-line'], '--khin-warn-ink': t['--nw-warn'],
      '--khin-danger-ink': t['--nw-bad'], '--khin-danger-border': t['--nw-bad-line'],
      '--khin-danger-soft': t['--nw-bad-bg'], '--khin-err-bg': t['--nw-bad-bg'],
      '--khin-err-border': t['--nw-bad-line'], '--khin-stop-bg': t['--nw-warn'],
      '--khin-chip-x-hover': t['--nw-line'],
    });
    return t;
  };
  const applyCardBg = (el, raw) => {
    if (el._khBgPalette) Object.keys(el._khBgPalette).forEach((k) => el.style.removeProperty(k));
    el._khBgPalette = null;
    el.style.background = cardBgRgb(raw) ? raw : '';
    const p = cardBgPalette(raw);
    if (!p) return;
    Object.keys(p).forEach((k) => el.style.setProperty(k, p[k]));
    el._khBgPalette = p;
  };
  /* 【P0 只读计数】面板刷新/重建/OCR 合并的次数与耗时。
   * 仅累加，不采样、不保留调用栈、不参与任何渲染或缓存分支；给浸泡台架读
   * `KH.ImportantNote.perfSnapshot()`。耗时用 performance.now()（单测回退 Date.now）。 */
  const perfCounters = {
    renderCalls: 0, renderEmpty: 0, renderBuild: 0, renderPatch: 0,
    renderShellMissing: 0, renderMinimized: 0, renderPinChanged: 0, renderPagedChanged: 0, renderHeadChanged: 0,
    renderMs: 0, renderMaxMs: 0,
    refreshCalls: 0, refreshSkipped: 0, refreshMs: 0, refreshMaxMs: 0,
    refreshRequests: 0, refreshQueued: 0, refreshCoalesced: 0, refreshFlushes: 0,
    refreshSuperseded: 0, refreshCancelled: 0, refreshDropped: 0,
    collectCalls: 0, collectMs: 0, collectMaxMs: 0,
    renderContentCalls: 0, renderContentMs: 0, renderContentMaxMs: 0,
    renderImgCalls: 0,
    ocrScheduleCalls: 0, ocrCoalesced: 0, ocrFlushCalls: 0, ocrFlushSkipped: 0,
    ocrStaleDrops: 0,
    ocrSigChanged: 0, ocrRefreshes: 0, ocrSigMs: 0, ocrSigMaxMs: 0
  };
  const perfNow = () => {
    try { return (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  };
  const perfAddMs = (key, maxKey, t0) => {
    const ms = Math.max(0, perfNow() - t0);
    perfCounters[key] += ms;
    if (ms > perfCounters[maxKey]) perfCounters[maxKey] = ms;
  };
  const perfSnapshot = () => Object.assign({}, perfCounters);

  /* 【P1 · 单页刷新边界】异步来源只登记一次"需要刷新"，下一帧最多真正刷新一次。
   * refresh() 仍保持同步语义供 Consume 入口使用；直接 refresh 会取消已排队的同帧刷新。
   * 面板销毁时同时撤掉排队帧与 reason，旧异步结果不能在重新挂载的新面板上补一次重绘。 */
  const refreshQueue = { pending: false, handle: 0, kind: '', reason: '' };
  function cancelPendingRefresh(countAsCancel) {
    if (!refreshQueue.pending) return false;
    if (refreshQueue.kind === 'raf' && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(refreshQueue.handle); } catch (e) { /* 已触发 */ }
    } else if (refreshQueue.kind === 'timer') {
      clearTimeout(refreshQueue.handle);
    }
    refreshQueue.pending = false;
    refreshQueue.handle = 0;
    refreshQueue.kind = '';
    refreshQueue.reason = '';
    if (countAsCancel) perfCounters.refreshCancelled++;
    return true;
  }
  function flushScheduledRefresh() {
    if (!refreshQueue.pending) return;
    const reason = refreshQueue.reason || 'scheduled';
    refreshQueue.pending = false;
    refreshQueue.handle = 0;
    refreshQueue.kind = '';
    refreshQueue.reason = '';
    perfCounters.refreshFlushes++;
    if (!panel.host) { perfCounters.refreshDropped++; return; }
    panel.refresh(reason);
  }
  function requestPanelRefresh(reason) {
    perfCounters.refreshRequests++;
    if (!panel.host) { perfCounters.refreshDropped++; return false; }
    refreshQueue.reason = String(reason || 'refresh');
    if (refreshQueue.pending) { perfCounters.refreshCoalesced++; return false; }
    refreshQueue.pending = true;
    perfCounters.refreshQueued++;
    if (typeof requestAnimationFrame === 'function') {
      refreshQueue.kind = 'raf';
      refreshQueue.handle = requestAnimationFrame(flushScheduledRefresh);
      if (refreshQueue.handle && refreshQueue.pending) return true;
      /* 无 rAF 的环境（部分单测/老内核）退回微任务，仍把同一轮的多次通知并成一次。 */
      refreshQueue.kind = '';
      refreshQueue.handle = 0;
    }
    if (typeof queueMicrotask === 'function') {
      refreshQueue.kind = 'micro';
      queueMicrotask(flushScheduledRefresh);
      return true;
    }
    refreshQueue.kind = 'timer';
    refreshQueue.handle = setTimeout(flushScheduledRefresh, 16);
    return true;
  }

  const panel = {
    host: null,
    root: null,          // shadow 内的 .khin-wrap
    panelEl: null,
    bodyEl: null,
    countEl: null,
    minimized: false,
    /* 【台账 #2 · 2.0.10.6】交互只剩一条路径：**悬窗**。
     * 贴边条（rail）与摘要列（list）连同它们的钉住/自动收起/手风琴一起删了 ——
     * 「同一件事两种外壳」才是遮挡与主次不分的老根，不是某个形态本身不好。
     * 收起只有一种：`minimized`（整块换成 48px 圆形 FAB，点一下回来）。 */
    items: [],
    /* 上一轮用过的置顶表签名（见 `render`）：卡间顺序不进 `head.changed`，靠它认
     * "用户改了置顶排序"。空串 = 没配/没排序过（与 `pins.join()` 的空表结果一致 ⇒ 首轮不误判脏）。 */
    pinSig: '',
    /* 【2.0.14 需求二】分页状态：当前页 key（空串 = 还没定）、页表、各页滚动位置。
     * 只做会话内记忆（全仓没有 localStorage 用法，与 this.tab 一致），刷新回第一页。 */
    notePage: '',
    pages: [],
    pageScroll: {},
    pagedSig: '',
    /* 【2.0.4 需求④】卡片复用缓存（见 `renderItems`）：上一轮每张卡对应的**正文串**。
     * 正文没变的卡留用原元素（连里面的 `<img>` 一起），只重画标签区；
     * 旧版每次 `textContent=''` 整块重建 ⇒ 图重新解码、滚动位置归零 = 用户看到的"闪"。 */
    cardNotes: [],
    cardEls: [],
    /* 【2.0.8.5 无感重建】按 key 复用：note 文本 → 卡片元素。
     * 有了它，内容变但结构没变时只改文字，不重造 DOM（不闪、不丢图片解码与滚动位置）。 */
    cardMap: new Map(),
    /* 右键「截图」卡的内容签名（见 `renderCtxCard`）：OCR 状态每变一次都会调它，
     * 签名没变就不拆不建，省掉一次 `<img>` 重载。 */
    ctxSigCache: null,
    ignored: new Set(),  // 本次页面会话内已被用户关闭的笔记（按 note 文本）
    /* 【2.0.8.4 需求③】浮窗（非贴边）里被用户单独收起的卡片，同样按 note 文本挂面板侧。
     * 语义是"这张卡先只看标题"：正文整块藏起来、标签行留着，便于一眼认出是哪张卡；
     * 用户收起就保持收起，不因为下一次结果刷新自动弹开。 */
    collapsedNotes: new Set(),
    /* 【2026-12-15 · 用户需求①】与默认值相反的“单卡显式选择”。
     * 默认展开时 collapsedNotes 记被点收起的卡；默认收起时 expandedNotes 记被点展开的卡。
     * 两套都按 note 文本挂面板侧，同一次页面会话里不因结果刷新被重置。 */
    expandedNotes: new Set(),
    /* ----【2.0.8.4 需求④】AI 对话助手（贴边与浮窗共用同一份会话）----
     * `tab`：面板当前看的是「笔记」还是「AI」；`aiMsgs` 是本次页面会话的对话（不发页面内容，
     * 用户口径：纯自由对话）；`aiBusy` 挡重复发送；`aiEl/aiListEl` 是当前形态里那块容器，
     * 切形态时会重建（对话本身在 `aiMsgs` 里，不会丢）。 */
    tab: 'note',
    aiMsgs: [],
    aiBusy: false,
    aiEl: null,
    aiListEl: null,
    aiPort: null,
    /* 【2.0.18.3 · m28516】会话标识由后台按标签页派生：面板/悬窗重建都不会开新对话窗，这里不再存 chatId。 */
    /* 【2.0.18】面板内换模型 / 联网搜索开关 / 待发图片（m24086 / m24077 / m24105） */
    aiModel: '',
    aiModels: [],
    /* 【2.0.17.2 · m24684】联网搜索默认开（用户原话「联网可以默认开么」）。 */
    aiWeb: true,
    aiFiles: [],
    /* 标签下拉的展开态 / 选中的命中序号（均按 note 文本挂**面板侧**）。
     * 不许挂 head：标签区每次重建（head.changed() 判脏 → renderContent() → renderItems()），
     * 挂在 head 上会被重置，展开中的下拉会自己合上。 */
    expandedTags: new Set(),
    pickedTags: new Map(),
    /* ---- 图片识别结果（KH.ImgOcr）----
     * 2.0.2.15 起只服务两件事：右键识别的图进主模块那张「截图」卡；命中的图在卡片上加红框。
     * 底部那个「🖼 图片」分区（折叠/显示全部/命中词块/复制反馈）已整体删除 —— 用户口径：
     * 右键结果已经立刻出现在主模块里，图片分区就是同一个东西的第二份展示面。 */
    imgItems: [],
    pos: { left: 20, top: 20 },
    dragState: null,
    /* FAB 本次按下的时间戳（T40）：pointerdown 记；**pointerup 结算**成 fabHeldMs（T41）。
     * 默认 0/未记录 = 放行 —— 键盘 Enter/空格激活不派发指针事件，靠的就是这个语义。 */
    fabPressAt: 0,
    /* FAB 这次按住的毫秒数（T41）：由 startDrag 的 pointerup / pointercancel 结算，
     * click 只读。默认 0 = 放行（键盘激活、或根本没有手势那一次 click）。 */
    fabHeldMs: 0,

    ensure(doc) {
      if (this.host && this.host.isConnected) return this.host;
      const host = doc.createElement('div');
      host.id = HOST_ID;
      // 插件自身 UI 的唯一标记：内容脚本遍历 / 清理 / observer 据此整体跳过
      host.setAttribute('data-kh-ext-ui', '1');
      const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + STYLE + PAPER_STYLE + '</style><div class="khin-wrap" hidden></div>';
      this.root = shadow.querySelector('.khin-wrap');
      doc.body.appendChild(host);
      this.host = host;
      this.setDefaultPosition();
      this.applyPosition();

      /* 点击缩略图 → **当前页灯箱看大图**（用户实测要求；旧行为是新标签页）。
       * data: 内嵌图同样支持（本身就是原图数据），只有非 http(s) 协议才不处理。
       * 相册范围 = **同一个表格单元格内的图片**（用户口径："针对同单元格内，两个单元格各一张
       * 不需要识别到下一张上一张"）→ 取不到单元格时退化到最近的 table，再没有就只当单张。 */
      this.root.addEventListener('click', (e) => {
        const t = e.target;
        /* 点 PDF 小标 → 新标签打开**正文**（2.0.6.5 起曾经走图片灯箱，用户实测说「走的是大图展示，
         * 不是 pdf 正文」）。命中/失败状态仍由小标的 tip 表达。
         * 判定只看元素自身与父亲（不用 `closest('*kh-*')` —— meta-check 对带 kh- 的 closest 直接红灯）。 */
        const pdfEl = (t && t.classList && t.classList.contains('khin-pdf')) ? t
          : ((t && t.parentNode && t.parentNode.classList && t.parentNode.classList.contains('khin-pdf')) ? t.parentNode : null);
        /* 【2026-11-18 用户口径①】点 PDF 小标要看**正文**：不再套图片灯箱（灯箱舞台只有一块占位牌，
         * 正文得去右边文字栏里找，用户原话「点击之后是走的大图展示，不是pdf正文」）。
         * 开标签交给后台 `MSG.PDF_OPEN`：内容脚本的 window.open 会被站点拦、也会被本插件的抓取钩子截走。 */
        if (pdfEl) {
          e.preventDefault();
          const ps = absSrc(pdfEl.getAttribute('data-khpdf'));
          if (!ps) return;
          /* 【2.0.16.8 · m21072】用户口径改成「先当页看」：新标签页里没有面板，一开就没了比对参照物。
           * 原件仍可从灯箱工具条「在新标签页打开」这一出口去看（工具条已按 cur.pdf 取地址）。
           * 识别全文/命中词走灯箱右侧那一栏 —— 与图片共用同一套容器，不新增阅读器。 */
          const pText = (KH.ImgOcr && typeof KH.ImgOcr.textOf === 'function')
            ? String(KH.ImgOcr.textOf(ps) || '') : '';
          const pAlt = String(pdfEl.textContent || '').trim() || 'PDF';
          /* 【2.0.16.10 · 用户 m22896】PDF 的文字栏也要标出图片固定词/图片动态词命中：
           * 旧实现只把 text 交给灯箱、hits 留空 ⇒ 图片能标色、PDF 一片纯文本。
           * 命中词与图片共用 `ocrHits`（静态命中 + 比对到上的值），按 src 匹配同一条条目。 */
          const pHits = [];
          const V = KH.OcrCopy.VIEW;
          /* 【2.0.19.21 · 用户 m11600】占位牌按条目的真实状态说话，不再一律「还没识别出文字」：
           * 正在读 / 读失败 / 扫描件 / 字体缺映射 / 加密，五种情况用户该看到的下一步完全不同。 */
          let pHint = V.lbPdfNoText;
          let pRetry = false;   // 上次是失败态 ⇒ 侧栏给「重试」
          try {
            const all = (KH.ImgOcr && typeof KH.ImgOcr.items === 'function') ? KH.ImgOcr.items() : [];
            for (const one of all) {
              if (!one || absSrc(one.src) !== ps) continue;
              const st = String(one.state || '');
              const why = String(one.emptyReason || '');
              const ocrSt = String(one.ocrState || '');
              const ocrErr = String(one.ocrError || '');
              /* 【2.0.32】扫描件读完还是空文本（自动 OCR 关了 / 没认出 / 失败）⇒ 也允许在灯箱里手动「重试」一次。 */
              const canRetryEmpty = st === 'done' && !String(one.text || '').trim() && why !== 'encrypted' && why !== 'not-pdf';
              if (st === 'fail' || st === 'blocked' || canRetryEmpty) pRetry = true;
              if (st === 'fail' || st === 'blocked') pHint = V.lbPdfTextFail;
              else if (st && st !== 'done') pHint = V.lbPdfReading;
              else if (ocrSt === 'off') pHint = V.lbPdfOcrOff || V.lbPdfScan;
              else if (why === 'ocr-empty' || ocrSt === 'empty') pHint = V.lbPdfOcrEmpty || V.lbPdfScan;
              else if (ocrSt === 'failed') pHint = (V.pdfOcrFail && KH.OcrCopy && typeof KH.OcrCopy.render === 'function')
                ? KH.OcrCopy.render(V.pdfOcrFail, { error: ocrErr || '' }) : (V.lbPdfTextFail || V.lbPdfScan);
              else if (why === 'image-only') pHint = V.lbPdfScan;
              else if (why === 'encrypted') pHint = V.lbPdfEncrypted;
              else if (why === 'unmapped' || why === 'partial') pHint = V.lbPdfUnmapped;
              else if (why === 'not-pdf') pHint = V.lbPdfNotPdf;
              /* 有解析器自己的说明（字体无映射、对象流已展开等）就一并展示，别只留一句笼统话 */
              if (!pText && st === 'done' && one.warnings && one.warnings.length) pHint = pHint + '（' + String(one.warnings[0]) + '）';
              for (const w of ocrHits(one)) if (pHits.indexOf(w) < 0) pHits.push(w);
            }
          } catch (e) { /* 取不到命中就只显示原文 */ }
          const entry = {
            pdf: true, src: ps, alt: pAlt, text: pText, hits: pHits, retrySrc: pRetry ? ps : '',
            hint: pText ? '' : pHint
          };
          openLightbox(ps, pAlt, [entry], 0);
          return;
        }
        /* 【2.0.19.1 · m01400 第 3 条】「图片按占位展示」的小牌同样点得开：它带
         * `data-khimg` 地址与 `data-khimg-name` 文件名，走同一条灯箱（相册里连占位图一起翻）。
         * 只查自身与父亲（与上面 PDF 小标同一个写法：meta-check 对带 kh- 的 closest 直接红灯）。 */
        const phEl = (t && t.classList && t.classList.contains('khin-imgph')) ? t
          : ((t && t.parentNode && t.parentNode.classList && t.parentNode.classList.contains('khin-imgph')) ? t.parentNode : null);
        if (!phEl && (!t || t.tagName !== 'IMG' || !t.src)) return;
        e.preventDefault();
        const openEl = phEl || t;
        const scope = (openEl.closest && (openEl.closest('td, th') || openEl.closest('table'))) || null;
        const all = scope ? Array.prototype.slice.call(scope.querySelectorAll('img, span.khin-imgph[data-khimg]')) : [openEl];
        /* OCR 结果按 `src` 建索引：相册条目带上识别全文，灯箱右侧才能显示（用户 m00631 口径）。
         * `imgItems` 就是本面板当前的 OCR 条目；两边都过 `absSrc` 归一，防"相对 vs 绝对"对不上。
         * 【2.0.2.7 用户 m00292】命中词另建一份同键索引：灯箱「识别原文」栏要把它们标出来
         * （`paintHits`）。同一张图多条条目（不同关键词命中）时取**并集**，别丢词。 */
        const textBySrc = new Map();
        const hitsBySrc = new Map();
        for (const it of (this.imgItems || [])) {
          const k = absSrc(it && it.src);
          if (!k) continue;
          if (it.text) textBySrc.set(k, String(it.text));
          const ws = ocrHits(it);
          if (ws.length) hitsBySrc.set(k, (hitsBySrc.get(k) || []).concat(ws));
        }
        const list = [];
        let index = 0;
        for (let i = 0; i < all.length; i++) {
          const im = all[i];
          /* 缩略图取解析后的 src；占位小牌取 data-khimg（同一条归一化路径，防"相对 vs 绝对"对不上） */
          const isPh = !!(im.classList && im.classList.contains('khin-imgph'));
          const rawSrc = isPh ? (im.getAttribute('data-khimg') || '') : (imgIdentity(im) || im.src || '');
          const s = isPh ? absSrc(rawSrc) : rawSrc;
          if (!s || !LIGHTBOX_SRC_OK.test(s)) continue;       // 占位/非法协议不进相册
          if (im === openEl) index = list.length;
          const k = absSrc(s);
          /* 条目没有文本时再问一次缓存（2.0.2.15 需求①：在大图里认过的图，下次打开还得看得见全文） */
          const cachedText = (KH.ImgOcr && typeof KH.ImgOcr.textOf === 'function') ? KH.ImgOcr.textOf(s) : '';
          list.push({ src: s, alt: (isPh ? (im.getAttribute('data-khimg-name') || '')
            : (im.getAttribute('alt') || '')),
            text: textBySrc.get(k) || cachedText || '', hits: hitsBySrc.get(k) || [] });
        }
        if (!list.length) return;
        openLightbox(list[index].src, list[index].alt, list, index);
      });
      return host;
    },

    /**
     * 默认**左上角**。
     *   · v1.52.0 就是左上角 —— 原实现里写着 `// 默认左上角` + `{ left: gap, top: gap }`；
     *   · v2 重构时按`策划案`三处"页面右上角"（§3.4 概述 / §5 行为 / §9.3 组件说明）改成了右上角，
     *     用户实测后确认**预期是左上角**，已恢复（规格那三处属于过时口径，见 tests/E2E-REPORT.md K26）。
     *   左上角更合理的原因：它是"聚合置顶"的常驻件，左上角在阅读流起点；
     *   右上角既容易和页面自带的右侧栏打架，也容易被浏览器滚动条压住。
     *   ⚠️ 改这里之前先看 meta-check 的"重要笔记面板默认位置"红线 —— 那条是为了防止
     *     "照规格再改回去"而钉的，要改必须先有决定。
     */
    setDefaultPosition() {
      const gap = 20;
      this.pos = { left: gap, top: gap };
    },

    /* 【2.0.4 需求④】`metrics` 可选：拖动时由 `startDrag` 把**按下那一刻**量到的尺寸传进来，
     * 每帧不再 `getBoundingClientRect()` —— 那是"写样式→读布局"的强制同步刷新，
     * pointermove 每次都做一遍就是用户说的"拖着不跟手"（帧率被布局卡住，指针位置追不上手指）。
     * 拖动期间面板尺寸不会变（内容没动），沿用按下时那一次量值完全等价。 */
    applyPosition(metrics) {
      if (!this.root) return;
      this.root.style.right = 'auto';
      this.root.style.transform = '';
      /* 一次 rect 读，横纵共用（省一次强制布局）。
       * 水平钳位用**面板实测宽度**：原来写死 360，与 `.khin-panel { width }` 成了两处真源 ——
       * 改 CSS 后钳位不跟着动；用户自己 `resize: both` 拉宽后更会算出错的 maxLeft（拖到右侧越界）。
       * 量不到时（hidden ⇒ display:none ⇒ width 0）钳位自然失效，此时面板不可见，无需钳位。 */
      const rect = metrics || this.root.getBoundingClientRect();
      const width = this.minimized ? 56 : rect.width;
      const maxLeft = Math.max(8, window.innerWidth - width - 8);
      /* 纵向钳位按**面板自己的实际高度**算（用户 2026-10-07：光有滚动条不够，还得滚得到）。
       * 原来按固定 48px 留白，面板一高就能被拖到视口外，下半截连同滚动条一起看不见；
       * 面板本身有 max-height: calc(100vh - 24px)，所以这里能让它整块留在视口内。 */
      const h = this.minimized ? 48 : (rect.height || 0);
      const maxTop = Math.max(8, window.innerHeight - Math.min(h, window.innerHeight - 16) - 8);
      this.pos.left = Math.max(8, Math.min(this.pos.left, maxLeft));
      this.pos.top = Math.max(8, Math.min(this.pos.top, maxTop));
      this.root.style.left = this.pos.left + 'px';
      this.root.style.top = this.pos.top + 'px';
    },

    startDrag(e) {
      if (e.button === 2) return;                              // 忽略右键
      const hitFab = (el) => !!(el && el.classList && el.classList.contains('khin-fab'));
      const t = e.target;
      /* 按钮上不拖 —— 但收起态 FAB 例外（T29 / F4.1：它现在同时是"展开"按钮，
       * 一起拦掉就把拖动把手废了）。FAB 里的 📌 / 徽标是两个 span，也算在把手内。
       * 判定只看命中的元素自身与其父亲（不用 closest 反查 —— meta-check 对带 kh- 的
       * closest 直接红灯，那条红线的教训已经踩过一次）。 */
      const inFab = hitFab(t) || !!(t && t.tagName === 'SPAN' && hitFab(t.parentNode));
      if (t && t.tagName === 'BUTTON' && !inFab) return;
      e.preventDefault();
      const rect = this.root.getBoundingClientRect();
      const state = { startX: e.clientX, startY: e.clientY, startLeft: rect.left, startTop: rect.top, moved: false };
      /* 【2.0.4 需求④】尺寸在按下时量一次，拖动全程复用（见 applyPosition 的说明）。 */
      const metrics = { width: rect.width, height: rect.height };
      this.dragState = state;
      /* 【2.0.6.1 需求④】指针事件比屏幕刷新快（一次 pointermove 一批，一帧能来好几个），
       * 每个都写一遍 left/top 等于让浏览器同帧反复重排面板 —— 手感上就是"拖着发涩"。
       * 这里只记最后一次坐标，真正落盘交给一帧一次（rAF）；抬手时同步 flush 一帧，
       * 保证松手那一刻停在指针位置。没有 rAF 的环境（单测垫片）退化成同步写。 */
      let rafId = 0;
      let pending = null;
      const flush = () => {
        rafId = 0;
        if (!pending || !this.dragState) return;
        const p = pending;
        pending = null;
        this.pos.left = state.startLeft + (p.x - state.startX);
        this.pos.top = state.startTop + (p.y - state.startY);
        this.applyPosition(metrics);
      };
      const move = (ev) => {
        if (!this.dragState) return;
        /* 挪过 3px 才算"拖"：FAB 同时是按钮，拖着挪位置时末尾也会补一个 click ——
         * 不区分就会"拖完面板自己弹开"（原来只绑 dblclick，正是为了躲这个）。 */
        if (Math.abs(ev.clientX - state.startX) + Math.abs(ev.clientY - state.startY) > 3) state.moved = true;
        pending = { x: ev.clientX, y: ev.clientY };
        if (rafId) return;
        if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(flush) || 0;
        if (!rafId) flush();
      };
      const up = () => {
        /* 抬手先把最后一帧落下去，再拆监听：否则松手瞬间的位置会被丢掉（停在上一帧）。 */
        if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        flush();
        this.dragMoved = !!state.moved;      // 留给 FAB 的 click 判定：这一次是拖还是点
        /* T41：按住时长在指针抬起时**结算**（不是在 click 里现算）。计时源必须是指针事件 ——
         * click 的派发延迟是浏览器行为（触屏抬起后还要等一次双击/缩放手势判定），
         * 拿它当计时源会把一次快速轻点误判成长按。缺省 0 ⇒ 没有指针手势的激活（键盘）一律放行。 */
        if (this.fabPressAt) { this.fabHeldMs = Date.now() - this.fabPressAt; this.fabPressAt = 0; }
        this.dragState = null;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      /* 触屏被系统接管（滚动/多指手势）时不会有 pointerup：同样结算并清干净，
       * 否则残留的时间戳会把下一次真实点击当成长按否决掉。 */
      window.addEventListener('pointercancel', up);
    },

    /** 渲染（幂等；内容未变则不重建 DOM） */
    render(items, cfg) {
      const perfT0 = perfNow();
      perfCounters.renderCalls++;
      /* 新面板/重建已到达：恢复接收异步刷新，右键首次建面板也因此照常工作。 */
      panelDetached = false;
      const doc = document;
      /* 记住本次配置：`refresh()` / `renderImg()` 是面板自触发的重绘，没有外部 cfg 可传，
       * 旧写法传的是 `KH.config` —— 全仓从未给它赋过值（恒 undefined），于是这两条重绘一律
       * 回落到默认值（面板宽度 / 字号 / 软著核对开关都跟着丢）。这里留一份，重绘走 `this.cfg`。 */
      if (cfg) this.cfg = cfg;
      cfg = cfg || this.cfg || {};
      this.ensure(doc);
      /* 图片尺寸与正文字号都走 `KH.Config` 的**唯一归一函数**（2.0.2.6 需求③ 收口）：
       * 边界常量与设置页数字输入的 min/max 是同一对，越界夹紧、坏值回默认 —— 手改 storage /
       * 导入旧备份塞进 0 / 负数 / 9999 时，面板不许变成一行一个字或一张图占满整屏（配置是信任边界）。 */
      const imgSize = KH.Config.normalizeImgSize(cfg && cfg.importantNote && cfg.importantNote.imgSize);
      this.host.style.setProperty('--kh-img-size', imgSize + 'px');
      const noteFs = KH.Config.normalizeNoteFontSize(cfg && cfg.importantNote && cfg.importantNote.fontSize);
      this.host.style.setProperty('--kh-note-fs', noteFs + 'px');

      /* 界面主题（2.0.8.13 需求④）：面板跑在**别人的页面**里，绝不能改宿主文档的属性 ——
       * 主题只落在自己的 shadow host 上，深色样式写在注入样式的 `:host([data-kh-theme="dark"])`。
       * 面板不加载 `src/ui/theme.js`（那是设置页/弹窗/欢迎页用的），这里按同一口径就地解析：
       * `dark` 恒深、`light` 恒浅、`auto` 跟系统（matchMedia 取不到就按浅色，绝不给用户黑屏）。 */
      const themeMode = String((cfg && cfg.uiTheme) || 'auto');
      const themeDark = themeMode === 'dark' || (themeMode === 'auto' &&
        !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches));
      if (themeDark) this.host.setAttribute('data-kh-theme', 'dark');
      else this.host.removeAttribute('data-kh-theme');

      /* 面板默认宽度（T26 / 用户 2026-10-12：200 → 250，且设置页可调）：同 imgSize 手法写成 CSS
       * 变量。写在 this.root（= .khin-wrap，变量定义处也在那条规则里 ⇒ 内联压过规则里的默认值），
       * 面板宽度与命中词块的上限共用这一个变量。
       * 归一只有 config 的 normalizePanelWidth 一处（读路径 normalize 调的是同一个函数）：手改
       * storage / 导入旧备份塞进 0 / 负值 / 非数字时回默认 250，越界夹到 200–1200 ——
       * 面板宽度是布局承重值，坏值绝不许把它变成 0 宽。 */
      this.root.style.setProperty('--khin-panel-w',
        KH.Config.normalizePanelWidth(cfg && cfg.notePanelWidth) + 'px');

      /* 右键识别的图与重要笔记**共用这块面板**（用户 m03971：右键结果作为一张「截图」卡放进主模块）；
       * 但两者独立：一个笔记都没有、只有右键识别的图时，面板照样要出现。 */
      this.imgItems = (KH.ImgOcr && typeof KH.ImgOcr.items === 'function') ? KH.ImgOcr.items() : [];

      /* 置顶排序（2.0.2.5 需求④）：配置 → 关键词表 → 命中的卡片稳定地抽到最前。
       * 必须排在**脏判据之前**算：`head.changed` 比的是"每张卡的内容"（note/底色/字号/词条集合），
       * 卡间顺序变了它照样返回 false ⇒ 顺序变没变得靠 `pinSig` 自己认，
       * 否则用户改了「置顶排序」，`render` 会走 else 只刷卡片上的红框与「截图」卡，屏上不重排。
       * 空表时 `sorted` 就是原数组、`pinSig` 为空串 ⇒ 与旧版逐字节一致（不多一次拷贝、不多一次重建）。 */
      const pins = head.parsePins(cfg);
      const pinSig = pins.join('\u0001');
      const pinChanged = this.pinSig !== pinSig;
      this.pinSig = pinSig;
      /* 【2.0.14 需求二】分页开关一变必须整块重画（页签与「只挂当前页」的落位都变了）。
       * 与 pinSig 同理：卡片内容没变时 head.changed 返回 false，光靠它屏上不会换成页签视图。 */
      const pagedOn = !!(cfg && cfg.importantNote && cfg.importantNote.pagedTabs);
      const sorted = pins.length ? head.sortByPins(items, pins) : items;
      /* 分页签名不只看开关：分组改名/换组/调整分组顺序/删组都会改变页签或卡片归属，
       * 而卡片内容本身没变（head.changed 为 false）⇒ 必须靠完整页表签名触发重画。 */
      const previewPages = pagedOn ? buildPages(sorted, pins, !!this.ctxEl, cfg) : [];
      const pagedSig = previewPages.map((p) => p.key + '\u0001' + p.label + '\u0001' + p.count).join('\u0002');
      const pagedChanged = this.pagedSig !== pagedSig;
      this.pagedSig = pagedSig;

      if (!sorted.length && !this.ctxItems().length) {
        this.items = sorted;
        this.hide();
        perfCounters.renderEmpty++;
        perfAddMs('renderMs', 'renderMaxMs', perfT0);
        return;
      }
      /* 外壳还没建过也必须走 renderContent：`head.changed([], [])` 是 false，
       * 光看内容新旧会漏掉"整页只有右键识别的图、面板还没建"这种情况（实测踩过：
       * 面板宿主建出来了、里面却没有那张「截图」卡）。
       * 收起态（FAB）与外壳缺失都必须重建一次：前者要换壳、后者要建壳。 */
      const shellMissing = !this.panelEl;
      const dirty = shellMissing || this.minimized || pinChanged || pagedChanged || head.changed(this.items, sorted);
      this.items = sorted;
      if (dirty) {
        perfCounters.renderBuild++;
        if (shellMissing) perfCounters.renderShellMissing++;
        if (this.minimized) perfCounters.renderMinimized++;
        if (pinChanged) perfCounters.renderPinChanged++;
        if (pagedChanged) perfCounters.renderPagedChanged++;
        if (!shellMissing && !this.minimized && !pinChanged && !pagedChanged) perfCounters.renderHeadChanged++;
        this.renderContent();
      }
      else {
        perfCounters.renderPatch++;
        /* 卡片没变 ⇒ 只补两块会变的东西：图上的命中红框、右键那张「截图」卡 */
        this.applyImgMarks();
        this.renderCtxCard();
      }
      this.show();
      perfAddMs('renderMs', 'renderMaxMs', perfT0);
    },

    /**
     * 图片识别状态变了（异步结果回来 / 右键受理 / 识别失败）时的**局部**刷新：只重画图上的命中标记
     * 与那张「截图」卡，不重建笔记卡片（整块重跑会把用户正在看的标签与滚动位置一起丢掉）。
     */
    renderImg() {
      perfCounters.renderImgCalls++;
      this.imgItems = (KH.ImgOcr && typeof KH.ImgOcr.items === 'function') ? KH.ImgOcr.items() : [];
      /* 【2.0.1.17 右键任意图 OCR】整页既没有笔记、也没有右键识别的图时，外壳从未被造过
       * （见本文件底部 `consume` 的早退），而右键识别是用户**主动**要的一次动作 —— 结果必须能显示。
       * 但**不能无条件**走完整渲染：`render()` 一进来就 `ensure()` 造壳 ⇒ 整页明明没东西也会
       * 多出一个空宿主（K71 的「两者都关 ⇒ 面板不存在」就是这么红的）。所以只在真有右键条目时补渲染。 */
      if (!this.root && !this.ctxItems().length) return;
      /* 判据是"宿主/外壳建了没"（都没有才走整轮），别再拿某一形态的壳当"渲染过"的凭证。 */
      if (!this.root || !this.panelEl) {
        this.render(this.items, this.cfg);
        return;
      }
      this.applyImgMarks();
      this.renderCtxCard();
      /* 【2.0.22.9 · P1-2】面板一打开就预热引擎（只建引擎、不识别）—— 首张图的等待里少掉 6–10 秒建引擎。
       * 每个面板实例只发一次；模型没就位时 offscreen 会直接跳过（绝不顺手下载 6.27MB）。 */
      if (!this._ocrWarmSent && !(this.cfg && this.cfg.importantNote && this.cfg.importantNote.ocrWarm === false)) {
        this._ocrWarmSent = true;
        try { chrome.runtime.sendMessage({ type: MSG.OCR_WARM }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 预热失败不影响识别 */ }
      }
      /* 图上每变一次状态（排队→识别中→完成/失败）都把顶部进度同步一次 */
      this.syncOcrProgress();
      /* OCR 状态变化走这条（没有新增定时器）：识别结果一回来就重落核对结论 */
      if (!this.items.length && !this.ctxItems().length) this.hide();
      else this.show();
    },



    /**
     * 【2.0.22.9 · P1-3】面板顶部那行「图片识别 n/N」。
     * 数据只从 `KH.ImgOcr.progress()` 拿（分类只写那一处，面板与回归读同一份）。三种显示：
     *  · 还有图在跑 → 「图片识别 3/8」+「全部取消」；
     *  · 跑完了但有失败 → 「有 2 张识别失败（共 8 张）」；
     *  · 全部成功 → 整行隐藏（常驻一句"已完成 8/8"是纯噪声）。
     * 不新建任何定时器：只在 render / renderImg（识别状态变化）时同步一次。
     */
    syncOcrProgress() {
      const el = this.ocrProgEl;
      if (!el) return;
      let p = null;
      try {
        p = (KH.ImgOcr && typeof KH.ImgOcr.progress === 'function') ? KH.ImgOcr.progress() : null;
      } catch (e) { p = null; }
      if (!p || !p.total) { el.hidden = true; return; }
      const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
      const running = p.pending > 0;
      if (!running && !p.failed) { el.hidden = true; return; }
      el.hidden = false;
      const busy = String(V.ocrProgBusy || '图片识别 {done}/{total}');
      const failTxt = String(V.ocrProgFail || '有 {failed} 张识别失败（共 {total} 张）');
      const label = (running ? busy : failTxt)
        .replace('{done}', String(p.done))
        .replace('{failed}', String(p.failed))
        .replace('{total}', String(p.total));
      el.title = String(V.ocrProgTip || '');
      /* 复用已有节点：识别每变一次都会走这里，重建 DOM 会让按钮闪一下、还会丢焦点 */
      const prev = el.firstElementChild;
      if (prev && prev.className === 'khin-ocrprog-text') {
        prev.textContent = label;
        const old = el.querySelector('.khin-ocrprog-stop');
        if (old) old.hidden = !running;
        return;
      }
      el.textContent = '';
      /* 用 div 而不是 span：仓库红线禁止在高亮路径里造 span（`document.createElement('span')` 是拆包文本的标志），
       * 这条规则是全局正则，不细分会话 —— 改结构省得给高亮实现留假红灯。 */
      const labelEl = document.createElement('div');
      labelEl.className = 'khin-ocrprog-text';
      labelEl.textContent = label;
      el.appendChild(labelEl);
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'khin-ocrprog-stop';
      stop.textContent = String(V.ocrProgStop || '全部取消');
      stop.title = String(V.ocrProgStopTip || '');
      stop.hidden = !running;
      stop.addEventListener('click', (e) => {
        e.stopPropagation();
        try { if (KH.ImgOcr && typeof KH.ImgOcr.cancelAll === 'function') KH.ImgOcr.cancelAll(); } catch (err) { /* 面板已关：忽略 */ }
      });
      el.appendChild(stop);
    },

    /** 一张卡「画出来是什么样」的签名：正文没变的卡就原地留用（见 `renderItems`）。 */
    cardSig(spec) {
      if (spec.ctx) {
        const c = this.ctxItems();
        const bits = [];
        for (let i = 0; i < c.length; i++) {
          bits.push(String(c[i].src || '') + ':' + String(c[i].state || '') + ':' + String((c[i].text || '').length));
        }
        return 'ctx' + bits.join('|');
      }
      const it = spec.item || {};
      const entries = it.entries || [];
      const kw = [];
      for (let i = 0; i < entries.length; i++) {
        kw.push(String((entries[i] && entries[i].kw) || '') + '\u0001' + String((entries[i] && entries[i].adj) || ''));
      }
      let merge = '';
      try { merge = JSON.stringify(it.mergeRows || []); } catch (e) { merge = ''; }
      return String(it.note || '') + '\u0002' + String(it.bg || '') + '\u0002' + String(it.imgSize || '') +
        '\u0002' + String(it.noteFontSize || '') + '\u0002' + kw.join('\u0003') + '\u0002' + merge;
    },

    /** 单张笔记卡（`renderItems` 新建卡时走它）：标题行 + 标签 + 正文，构造时不碰页面。 */
    buildCardEl(item) {
      const doc = document;
      const el = doc.createElement('div');
      el.className = 'khin-item';
      const headEl = doc.createElement('div');
      headEl.className = 'khin-item-head';
      headEl.__khinCardItem = item;
      headEl.__khinPanel = this;
      const tagsEl = doc.createElement('div');
      tagsEl.className = 'khin-item-tags';
      this.renderTags(tagsEl, item);
      const closeBtn = doc.createElement('button');
      closeBtn.className = 'khin-item-close';
      closeBtn.title = KH.OcrCopy.VIEW.removeTip;
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.ignored.add(item.note);
        this.refresh();
      });
      headEl.appendChild(tagsEl);
      /* 【2026-12-16】抬头顺序与示范一致：关键词 → ▾ → ⋯ → ✕。 */
      this.addFoldBtn(headEl, item);
      this.addDefaultBtn(headEl, item);
      headEl.appendChild(closeBtn);
      el.appendChild(headEl);
      this.bindCardHead(el, headEl, item);
      const noteEl = doc.createElement('div');
      noteEl.className = 'khin-item-note';
      noteEl.appendChild(this.noteFragment(doc, item.note));
      el.appendChild(noteEl);
      if (item.imgSize) el.style.setProperty('--kh-img-size', item.imgSize + 'px');
      if (item.noteFontSize) el.style.setProperty('--kh-note-fs', item.noteFontSize + 'px');
      el.style.background = /^#[0-9a-fA-F]{3,8}$/.test(item.bg || '') ? item.bg : '';
      this.decorateMerge(el, item);
      this.decorateChecks(el, item);
      decorateCopyFields(el);
      /* 【2.0.22.7 · 用户 m06574】登记号核验：卡里出现的编号挂徽标（第一条自动、其余手动）。
       * 徽标坏了不许连坐整张卡，单卡 try 收口。 */
      try { if (KH.RegVerify) KH.RegVerify.decorate(el, this.cfg && this.cfg.importantNote); } catch (e) { /* 徽标不影响卡片 */ }
      this.decorateRisk(el);
      this.decorateQr(el);
      this.applyCardCollapsed(el, item);
      return el;
    },

    /**
     * 【2.0.8.8 需求②③】卡片里的两处合规小校验（判定口径全在 `src/features/note-check.js`）：
     *   ① 隐私政策行：主标题 / 开发者 / 隐私政策链接抓到的内容**都在**正文里 ⇒ 浅绿，
     *      缺任意一项 ⇒ 浅黄；标题单元格补「名」「开」两枚徽标（用户口径）。
     *   ② 开发者 与 核准主体名称 同法人 ⇒ 两行浅绿，不同 ⇒ 浅黄；查不到 ⇒ 原样不动
     *      （用户口径：「都失败标未查明，不改底色」）。
     * 两处都按字段值做签名，同样的内容不重画（否则每次刷新都会闪一下）。
     */
    /**
     * 【2.0.20.3 · 用户 m16794 ④ / m16973 口径】图标二维码：只认抓取字段「图标」这一行抓到的图，
     * 认出是二维码就在值格右上角挂徽标，点开就地浮层看内容并可复制（用户选 A）。
     * 识别、缓存与浮层全在 src/features/qr-scan.js；这里只负责卡片建好后调一次 ——
     * 跨域拿不到像素 / 不是二维码一律静默，绝不打扰卡片本身。
     */
    decorateQr(el) {
      const Q = (typeof KH !== 'undefined' && KH && KH.QrScan) || null;
      if (!Q || !el || typeof Q.decorate !== 'function') return;
      try { Q.decorate(el); } catch (e) { /* 附加能力，失败不影响卡片 */ }
    },

    decorateChecks(el, item) {
      const C = (typeof KH !== 'undefined' && KH && KH.Compare) || null;
      const S = C && C.Sources;
      if (!C || !S || !el || !el.querySelector) return;
      const table = el.querySelector('table.kh-table-fetch');
      if (!table) return;
      let fields;
      try { fields = S.readFields(table); } catch (e) { return; }
      this.paintPolicy(table, fields);
      this.paintEntity(el, table, fields);
      /* 【2026-11-16】比对对子只来自这个关键词里的 `#比=对象`，由 build() 汇总成 item.pairs 传下去。 */
      this.paintAuto(table, fields, item);
    },

    /**
     * 【2.0.18 · 用户 m24795】主标题 / 图标的风险初筛（词库与判定都在 src/features/risk-audit.js）。
     * 抬头一枚徽标：✓ 未发现 / ? 待核 / ⚠ 风险；不安全的再在卡尾补一行「命中哪一类、哪个词」与
     * 「AI 深查」按钮。按结论 + 命中词做签名，内容没变不重画（与 decorateChecks 同一手法）。
     */
    decorateRisk(el, item) {
      const RA = (typeof KH !== 'undefined' && KH && KH.RiskAudit) || null;
      if (!RA || !el || !el.querySelector) return;
      const V = KH.OcrCopy.VIEW;
      const doc = el.ownerDocument || document;
      const head = el.querySelector('.khin-item-head');
      if (!head) return;
      const table = el.querySelector('table.kh-table-fetch');
      let res = null;
      /* 【2.0.17.5 · m26374】带上配置：本地初筛要能吃到用户自定义词库与逐词停用。 */
      if (table) { try { res = RA.auditCard(table, this.cfg); } catch (e) { res = null; } }
      /* 【2.0.18 · 用户 m27217】名称 = 主标题-副标题：缓存键、显示与 AI 核验都用它。 */
      const cardName = (res && (res.name || res.title)) || '';
      const key = (res && res.ok) ? RA.cacheKey(cardName, res.icon, res.dev) : '';
      if (!this._riskMap && key) this.loadRiskCache();
      const cached = (key && this._riskMap && this._riskMap[key]) || null;
      const aiSt = RA.aiState(cached);
      /* 有效结论优先于历史错误标记：旧版本可能把 {verdict,error} 一起存下/合并，不能让残留 error 把真实结论显示成「未查明」。 */
      const cachedVerdict = !!(cached && ['safe', 'suspect', 'risky'].indexOf(String(cached.verdict || '')) >= 0);
      const hardError = !!(cached && !cachedVerdict && cached.error);
      const checking = !!(key && this._riskPending && this._riskPending[key]);
      /* 【2.0.22.2 · 用户 m04212】缓存里那条「在飞占位」还在有效期内：说明是这张卡先前的请求
       * （面板重开 / 页面刷新），这里只显示「核验中」，绝不重发。 */
      const inflight = !!aiSt.pending;
      /* 已入队但还没轮到它跑：显示排队位置。 */
      const queuePos = (checking && this._riskNow !== key) ? this.riskQueuePos(key) : 0;
      const auto = !(this.cfg && this.cfg.importantNote && this.cfg.importantNote.riskAuto === false);
      /* 缓存过期 / 失败（1 小时后重试）都要重新排队；排队中不重复排。 */
      const retry = !cached || aiSt.stale || (hardError && (Date.now() - (cached.at || 0) > 3600 * 1000));
      /* 【2.0.20.3 · 用户 m16794 ①】深查必须拿到「主标题 / 包名 / 图标 / 开发者」四件套再发：
       * 缺一样模型只能猜，同名不同主体还会共用或漂移缓存键 —— 用户看到的就是「反复发送」。
       * 副标题不算必需（它只拼进名称）。缺项既阻止入队，也让徽标停在「待补」而不是「…」。 */
      const missNeed = [];
      if (!String(cardName || '').trim()) missNeed.push(String(V.riskNeedTitle || '主标题'));
      if (!String((res && res.pkg) || '').trim()) missNeed.push(String(V.riskNeedPkg || '包名'));
      if (!String((res && res.icon) || '').trim()) missNeed.push(String(V.riskNeedIcon || '图标'));
      if (!String((res && res.dev) || '').trim()) missNeed.push(String(V.riskNeedDev || '开发者'));
      const ready = !missNeed.length;
      /* 【2.0.20.7 · 用户 m18169 ③】缓存是异步读的：还没读回来时 _riskMap 是空的，
       * 这时算出来的 retry 恒为真 ⇒ 明明查过也会再发一次。等读完（loadRiskCache 的 done
       * 会 refresh 重画）再决定入队，命中缓存就一个请求都不发。 */
      const waiting = !!(auto && key && retry && ready && !this._riskLoading);
      const scanning = !!(checking || inflight || waiting);

      /* 行状态：paintPolicy / paintEntity / paintAuto 已把结论记在 tr[data-kh-verdict]。 */
      const vOf = (tr) => ((tr && tr.getAttribute && tr.getAttribute('data-kh-verdict')) || '');
      const MAP = { same: 'ok', ok: 'ok', diff: 'bad', warn: 'warn', unknown: 'unknown', timeout: 'unknown', unset: 'unknown' };
      const stOf = (tr) => MAP[vOf(tr)] || '';
      const devRow = table ? rowOfField(table, 'dev') : null;
      const entRow = table ? rowOfField(table, 'entity') : null;
      const policyRow = table ? rowOfField(table, 'policy') : null;
      const devState = stOf(devRow) || stOf(entRow);
      const policyState = policyRow
        ? (stOf(policyRow) || ((policyRow.querySelector && policyRow.querySelector('.kh-policy-flag')) ? 'bad' : 'unknown'))
        : '';
      const localState = (res && res.level >= 2) ? 'bad' : ((res && res.level === 1) ? 'warn' : '');
      const titleState = localState || aiSt.title;
      const iconState = (res && res.icon) ? aiSt.icon : '';
      let cmpBad = 0;
      if (table && table.querySelectorAll) {
        /* 自动识别子项（.kh-auto-kv）也可能带 data-kh-auto-sig；别让收进子项的比对结论在抬头漏计。 */
        const rows = table.querySelectorAll('tr, .kh-auto-kv');
        for (let i = 0; i < rows.length; i++) {
          const tr = rows[i];
          if (!tr.getAttribute || !tr.hasAttribute('data-kh-auto-sig')) continue;
          const st = vOf(tr);
          if (st === 'diff' || st === 'warn') cmpBad += 1;
        }
      }
      const badCount = ((titleState === 'bad' || titleState === 'warn') ? 1 : 0) + cmpBad
        + ((devState === 'bad' || devState === 'warn') ? 1 : 0)
        + ((policyState === 'bad' || policyState === 'warn') ? 1 : 0);
      const sig = [res && res.ok ? 1 : 0, cardName, res && res.icon ? 1 : 0, titleState, iconState,
        devState, policyState, cmpBad, badCount, cached && cached.at, cached && cached.verdict,
        cached && cached.error, checking ? 1 : 0, inflight ? 1 : 0, queuePos,
        /* 【2.0.22.4 · 用户 m05024】缓存还没读完时要进签名：loadRiskCache 的 done 会 refresh 重画，
         * 若签名不变就会被下面的「没变化就返回」提前掐掉 —— 等读完也不会有第二次判定了。 */
        this._riskLoading ? 1 : 0].join('|');
      if (el.getAttribute('data-kh-verdicts-sig') === sig) return;
      el.setAttribute('data-kh-verdicts-sig', sig);
      const dropAll = () => {
        const f0 = head.querySelector('.khin-risk-flag'); if (f0) f0.remove();
        const s0 = el.querySelector('.khin-verdicts'); if (s0) s0.remove();
        const a0 = el.querySelector('.khin-ai-line'); if (a0) a0.remove();
      };
      if (!res || !res.ok) { dropAll(); return; }

      /* ① 抬头聚合徽标：数字 = 全卡要处理的处数（比对不一致每行算一处）。 */
      let flag = head.querySelector('.khin-risk-flag');
      if (!flag) {
        flag = doc.createElement('span');
        flag.className = 'khin-risk-flag';
        head.insertBefore(flag, head.lastElementChild);
      }
      const flagCls = badCount > 0 ? 'is-bad' : (scanning ? 'is-warn' : (titleState === 'ok' ? 'is-ok' : 'is-warn'));
      const flagTxt = badCount > 0 ? ('⚠' + badCount) : (scanning ? '…' : (titleState === 'ok' ? '✓' : '?'));
      if (flag.className !== 'khin-risk-flag ' + flagCls) flag.className = 'khin-risk-flag ' + flagCls;
      if (String(flag.textContent || '') !== flagTxt) flag.textContent = flagTxt;
      const flagTip = [String(V.riskTipPrefix || '风险初筛 · 本地词库'),
        '「' + cardName + '」' + (badCount > 0 ? String(V.riskTipCount || '').replace('{n}', String(badCount)) : String(V.riskTipClean || ''))];
      if (!ready) flagTip.push(String(V.riskNeedMore || '深查还需补：{names}').replace('{names}', missNeed.join('、')));
      flag.title = flagTip.join('\n');

      /* ② 体检条：标题 / 法人 / 隐私，一类一格，顺序固定；缺类不占位。 */
      const SYM = { ok: '✓', warn: '?', bad: '!', unknown: '—' };
      /* 【2.0.17.6 · 用户 m26871】开发者/主体是官方时，本地不再把正版写成「蹭品牌」。 */
      const officialWhy = (res && res.official)
        ? String(V.riskOfficial || '开发者/主体「{d}」是「{w}」的官方主体，按官方处理')
          .replace('{d}', String(res.dev || '')).replace('{w}', res.official)
        : '';
      /* 自定义词带的备注跟命中一起显示：用户能马上想起为什么加这个词。 */
      const withNote = (s, h) => (h && h.note ? s + '（' + h.note + '）' : s);
      const localWhy = (res.hits || []).slice(0, 3).map((h) => {
        /* 【2.0.19 · 用户 m27658】违规应用命中优先讲「像哪款应用」，而不是只报一个词。 */
        if (h.kind === 'app') return withNote(String(V.riskAppHit || '与违规应用「{w}」同名或高度相似').replace('{w}', h.word), h);
        if (h.kind !== 'brand') return withNote(String(V.riskSens || '{tag}：「{w}」').replace('{tag}', h.tag).replace('{w}', h.word), h);
        if (h.official) return officialWhy;
        if (h.tag === '冒充') return withNote(String(V.riskFake || '与「{w}」同名，但开发者不是官方主体').replace('{w}', h.word), h);
        if (h.tag === '同名') return withNote(String(V.riskSame || '').replace('{w}', h.word), h);
        return withNote(String(V.riskBrand || '').replace('{w}', h.word), h);
      }).join('；');
      const aiWhy = cachedVerdict
        ? [String(cached.why || ''), cached.ref ? String(V.riskLike || '与「{ref}」高度相似').replace('{ref}', cached.ref) : '',
          cached.brand ? String(V.riskBrandShort || '蹭「{w}」').replace('{w}', cached.brand) : '',
          cached.iconSkip ? String(V.riskIconSkip || '') : '',
          (cached.iconFetch && cached.iconSent === false) ? String(V.riskIconLost || '') : '',
          (cached.cats || []).join('、')].filter(Boolean).join('；')
        : '';
      const chips = [];
      chips.push({ name: V.vdTitle || '标题', state: titleState, row: table ? rowOfField(table, 'title') : null,
        tip: [cardName, officialWhy, localWhy, aiWhy].filter(Boolean).join('\n') });
      if (devState) chips.push({ name: V.vdDev || '法人', state: devState, row: devRow || entRow, tip: '' });
      if (policyState) chips.push({ name: V.vdPolicy || '隐私', state: policyState, row: policyRow, tip: '' });
      let box = el.querySelector('.khin-verdicts');
      if (!box) {
        box = doc.createElement('div');
        box.className = 'khin-verdicts';
        head.parentNode.insertBefore(box, head.nextSibling);
      }
      box.innerHTML = '';
      for (let i = 0; i < chips.length; i++) {
        const c = chips[i];
        const chip = doc.createElement('span');
        chip.className = 'khin-vd is-' + (c.state || 'unknown');
        chip.innerHTML = '<span></span><b>' + SYM[c.state || 'unknown'] + '</b>';
        chip.firstChild.textContent = c.name;
        chip.title = c.name + '：' + (c.state === 'ok' ? (V.stOk || '通过')
          : c.state === 'bad' ? (V.stBad || '有问题')
            : c.state === 'warn' ? (V.stWarn || '待确认') : (V.stUnknown || '未查明'))
          + (c.tip ? '\n' + c.tip : '');
        chip.addEventListener('click', (e) => {
          /* 收起态胶囊在抬头内：无论有没有可跳转的行，都不能让点击冒泡去折叠卡片。 */
          e.stopPropagation();
          if (!c.row || !c.row.scrollIntoView) return;
          try { c.row.scrollIntoView({ block: 'nearest' }); } catch (err) { /* 老内核没有参数 */ }
          c.row.classList.add('kh-flash');
          setTimeout(() => { c.row.classList.remove('kh-flash'); }, 1200);
        });
        box.appendChild(chip);
      }
      placeVerdicts(el, head, box);

      /* ③ 深查块：徽标 + 结论 + 依据（2.0.17.5 · 用户 m26340「看不清、要美观易读」）。
       * 三层固定结构：状态徽标（形状也能区分，不只靠颜色）→ 结论短语（11px 粗）→ 依据（10.5px 灰）。
       * 深查与本地初筛共用这一块，右上角小标签说明结论来自哪一路。 */
      let line = el.querySelector('.khin-ai-line');
      if (!line) {
        line = doc.createElement('div');
        line.className = 'khin-ai-line';
        line.innerHTML = '<span class="khin-ai-badge"></span>'
          + '<div class="khin-ai-main"><div class="khin-ai-hd"><span class="khin-ai-hdt"></span><span class="khin-ai-tag"></span></div>'
          + '<div class="khin-ai-txt"></div></div>'
          + '<button type="button" class="khin-ai-recheck"></button>'
          + '<button type="button" class="khin-ai-more"></button>';
        el.appendChild(line);
      }
      const lineCls = cachedVerdict
        ? (cached.verdict === 'risky' ? 'is-bad' : (cached.verdict === 'safe' ? 'is-ok' : 'is-warn'))
        : (scanning ? 'is-scan' : 'is-unknown');
      if (line.className !== 'khin-ai-line ' + lineCls) line.className = 'khin-ai-line ' + lineCls;
      const badge = line.querySelector('.khin-ai-badge');
      const hdt = line.querySelector('.khin-ai-hdt');
      const tagEl = line.querySelector('.khin-ai-tag');
      const txt = line.querySelector('.khin-ai-txt');
      const more = line.querySelector('.khin-ai-more');
      const recheck = line.querySelector('.khin-ai-recheck');
      const SYM2 = { 'is-ok': '✓', 'is-bad': '!', 'is-warn': '?', 'is-scan': '…', 'is-unknown': '—' };
      let headTxt = '';
      let bodyTxt = '';
      let tagTxt = V.riskAiHead || 'AI 深查';
      if (scanning) {
        headTxt = V.riskHdScan || '正在核验';
        bodyTxt = V.riskScanning || '名称与图标是否仿冒知名应用，并查资金盘 / 博彩 / 诈骗等';
        if (inflight && !checking) {
          bodyTxt = String(V.riskWaitBack || '已发出核验，等结果回来（不会重复发）');
        } else if (queuePos > 0) {
          bodyTxt = String(V.riskQueuePos || '排队第 {n} 位').replace('{n}', String(queuePos));
        }
      } else if (hardError) {
        headTxt = V.riskHdUnknown || '未查明';
        bodyTxt = String(cached.error || '');
      } else if (cachedVerdict) {
        headTxt = cached.verdict === 'risky' ? (V.riskHdBad || '发现风险')
          : cached.verdict === 'suspect' ? (V.riskHdWarn || '存疑') : (V.riskHdOk || '未发现风险');
        bodyTxt = aiWhy || '';
      } else if (officialWhy) {
        headTxt = V.riskHdOfficial || '官方主体';
        bodyTxt = officialWhy;
        tagTxt = V.riskLocal || '本地词库';
      } else if (localWhy) {
        headTxt = V.riskHdLocalHit || '本地初筛命中';
        bodyTxt = localWhy;
        tagTxt = V.riskLocal || '本地词库';
      } else {
        headTxt = V.riskHdLocal || '本地初筛';
        bodyTxt = auto ? (V.riskQueued || '未发现命中词，AI 核验排队中') : (V.riskAutoOff || '未发现命中词（自动深查已关）');
        tagTxt = V.riskLocal || '本地词库';
      }
      if (badge) badge.textContent = SYM2[lineCls] || '';
      if (hdt) hdt.textContent = headTxt;
      if (tagEl) tagEl.textContent = tagTxt;
      if (txt) {
        txt.textContent = bodyTxt;
        txt.style.display = bodyTxt ? '' : 'none';
      }
      /* 「依据」= 结论 + 上架市场 + 开发者风险 + 信源（2.0.19.19 · 用户 m10521）。 */
      const rawWhy = String((cached && cached.text) || '').trim();
      if (more) {
        if (cached && cached.verdict) {
          more.textContent = V.riskWhy || '依据';
          more.setAttribute('aria-expanded', 'false');
          more.title = V.riskWhyTip || '展开判断细节与信源';
          more.style.display = '';
          more.onclick = (e) => {
            e.stopPropagation();
            /* 【2.0.19.20 · 用户 m11392】面板是 line 的**兄弟**（插在 line.nextSibling），
             * 旧代码却只在 line 内部找 ⇒ 永远找不到、每点一次叠一层。改成在整张卡里找。 */
            let why2 = el.querySelector('.khin-ai-why2');
            if (why2) { why2.remove(); more.setAttribute('aria-expanded', 'false'); return; }
            why2 = doc.createElement('div');
            why2.className = 'khin-ai-why2';
            /* 【2.0.19.19 · 用户 m10521】一行一条：依据 / 上架市场 / 开发者风险 / 信源。
             * 信源只渲染 http(s)，点开新标签，不在扩展里主动请求。 */
            const addRow = (label, text) => {
              const s = String(text || '').trim();
              if (!s) return;
              const row = doc.createElement('div');
              row.className = 'khin-ai-why-row';
              const b = doc.createElement('b');
              b.textContent = label + '：';
              row.appendChild(b);
              row.appendChild(doc.createTextNode(s));
              why2.appendChild(row);
            };
            /* 【2.0.19.30 · 用户 m14593】正文只放一句话（why）；点开「依据」再展开细节（detail）、
             * 包名是否指向违规网站（pkgRisk）、上架市场、开发者与信源。 */
            addRow(String(V.riskWhyJudge || '判断'), cached.why || rawWhy.slice(0, 400));
            addRow(String(V.riskWhyDetail || '细节'), cached.detail);
            addRow(String(V.riskWhyMk || '上架市场'), cached.markets);
            const devMap = { none: V.riskDevNone, watch: V.riskDevWatch, risky: V.riskDevRisky };
            addRow(String(V.riskWhyDev || '开发者'), devMap[String(cached.devRisk || '')] || '');
            const pkgMap = { none: V.riskPkgNone, suspect: V.riskPkgSuspect, risky: V.riskPkgRisky };
            addRow(String(V.riskWhyPkg || '包名'), pkgMap[String(cached.pkgRisk || '')] || '');
            const srcs = (cached.srcs instanceof Array) ? cached.srcs : [];
            const links = doc.createElement('div');
            links.className = 'khin-ai-why-row';
            for (let i = 0; i < srcs.length && i < 5; i++) {
              const u = String(srcs[i] || '');
              if (!/^https?:\/\//i.test(u)) continue;
              let host = u;
              try { host = new URL(u).hostname || u; } catch (err) { /* 留原文 */ }
              const a = doc.createElement('a');
              a.className = 'khin-ai-why-src';
              a.href = u;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              a.textContent = host;
              a.title = u;
              links.appendChild(a);
            }
            if (links.querySelector('a')) {
              const b2 = doc.createElement('b');
              b2.textContent = String(V.riskWhySrc || '信源') + '：';
              links.insertBefore(b2, links.firstChild);
              why2.appendChild(links);
            }
            if (line.parentNode) line.parentNode.insertBefore(why2, line.nextSibling);
            more.setAttribute('aria-expanded', 'true');
          };
        } else {
          more.style.display = 'none';
          more.onclick = null;
        }
      }
      /* 【2.0.19.20 · 用户 m11366】重查：同一张卡缓存没过期时默认不再发请求（省额度），
       * 但结论可能来自旧版提示词 —— 点这里强制重跑一次。旧结论先留着（下面的 pending 分支
       * 会先把它盖成「正在核验」），新结论回来再覆盖；请求失败时用户至少还能看到上一次的判断。 */
      if (recheck) {
        if (cached && (cachedVerdict || hardError)) {
          recheck.textContent = V.riskRecheck || '重查';
          recheck.title = V.riskRecheckTip || '重新核验这一张（会重新消耗额度）';
          recheck.style.display = '';
          recheck.onclick = (e) => {
            e.stopPropagation();
            if (!key) return;
            this.riskRecheck(key, cardName, res.icon, res.dev, res.pkg);
          };
        } else {
          recheck.style.display = 'none';
          recheck.onclick = null;
        }
      }
      /* ④ 自动深查排队：本地结论已渲染，AI 结果后到再补 —— 不阻塞看清卡片。 */
      /* 【2.0.22.4 · 用户 m05024】判定收进 riskShouldAutoSend：原来这里只判 retry，而缓存是异步
       * 读的，读回来之前 cached 为空 ⇒ retry 恒真 ⇒ 刷新 / 另开标签页就把查过的案例再发一次。
       * 现在 loading 时一律不发，读完 refresh 会带着真正的缓存再判一遍。 */
      if (this.riskShouldAutoSend({ auto: auto, key: key, ready: ready, checking: checking, loading: this._riskLoading, retry: retry })) {
        this.riskEnqueue(key, cardName, res.icon, res.dev, res.pkg);
      }
    },

    /* ---------- 自动深查：缓存 / 串行队列 / 回填（2.0.17.3 · 用户 m25410） ---------- */

    /**
     * 【2.0.22.4 · 用户 m05024】自动深查该不该为这张卡入队（纯判定，单测可直接真跑）。
     * 关键一条：缓存异步读回来之前（loading=true）一律不发 —— 否则 cached 为空、retry 恒真，
     * 明明查过的案例在刷新 / 另开标签页时又发一次。读完 loadRiskCache 的 done 会补跑一遍
     * 卡片判定（decorateRiskAll；没覆盖到卡才退回 refresh），那时再判一次：命中缓存就一个请求都不发。
     */
    riskShouldAutoSend(o) {
      o = o || {};
      if (!o.auto || !o.key || !o.ready) return false;
      if (o.checking) return false;
      if (o.loading) return false;
      return !!o.retry;
    },

    /** 把磁盘读到的表并进内存表：同 key 取 at 新的，返回新表（不改入参）。读盘与落盘共用这一份。 */
    mergeRiskMap(mem, disk) {
      const out = Object.assign({}, (mem && typeof mem === 'object') ? mem : {});
      const src = (disk && typeof disk === 'object') ? disk : {};
      Object.keys(src).forEach((k) => {
        const s = src[k];
        if (!s || typeof s !== 'object') return;
        const has = out[k];
        const sBad = !!(s.error && !s.verdict && !s.pending);
        const hBad = !!(has && has.error && !has.verdict && !has.pending);
        if (sBad) return;
        const hValid = !!(has && !has.pending && !hBad && ['safe', 'suspect', 'risky'].indexOf(String(has.verdict || '')) >= 0);
        if (hValid && s.pending) return;
        if (!has || hBad || (Number(s.at) || 0) > (Number(has.at) || 0)) {
          const clean = Object.assign({}, s);
          if (clean.verdict) delete clean.error;
          out[k] = clean;
        }
      });
      return out;
    },

    /** 只挑允许持久化的深查条目：临时 error 仅在本页显示，成功结论不携带残留 error。 */
    riskOutgoing(map) {
      const out = {};
      const src = (map && typeof map === 'object') ? map : {};
      Object.keys(src).forEach((k) => {
        const s = src[k];
        if (!s || typeof s !== 'object' || Array.isArray(s)) return;
        if (s.error && !s.verdict && !s.pending) return;
        const clean = Object.assign({}, s);
        if (clean.verdict) delete clean.error;
        if (!clean.pending && ['safe', 'suspect', 'risky'].indexOf(String(clean.verdict || '')) < 0) return;
        out[k] = clean;
      });
      return out;
    },

    /**
     * 【2.0.22.4 · 用户 m05024】把页面上已有的卡重跑一遍深查判定。
     * refresh() 走到「内容没变」时不会重建卡，decorateRisk 也就不会再被调用 ——
     * 缓存读完那一刻要补的那次判定会被整段跳过，表现为「查过了还重发 / 该查的不查」。
     */
    decorateRiskAll() {
      const root = this.root;
      const cards = [];
      const seen = typeof Set === 'function' ? new Set() : null;
      const add = (el) => {
        if (!el) return;
        if (seen) { if (seen.has(el)) return; seen.add(el); }
        cards.push(el);
      };
      /* 分页时未挂载页的卡片仍在 `cardEls`，不在 root DOM 里；一起重绘，
       * 否则新结论已到、切回那一页之前卡片 DOM 一直是旧的「未查明」。 */
      if (Array.isArray(this.cardEls)) for (let i = 0; i < this.cardEls.length; i++) add(this.cardEls[i]);
      if (root && root.querySelectorAll) {
        const domCards = root.querySelectorAll('.khin-item');
        for (let i = 0; i < domCards.length; i++) add(domCards[i]);
      }
      if (!cards.length) return; // 没 root 且没有已渲染卡片时保持旧返回 undefined
      let painted = 0;
      for (let i = 0; i < cards.length; i++) {
        try { this.decorateRisk(cards[i]); painted++; } catch (e) { /* 单卡失败不影响其它卡 */ }
      }
      return painted;
    },

    /**
     * 后台把深查结论写回 khRiskAuditV1 后，其它帧/当前帧的面板都能收到 storage 变更：
     * 按 key 取 at 更新的并进内存表，只有真的变了才重刷卡内深查徽标，不整页重绘、不重新入队。
     * 自己的写入回声因 at 相同不会替换原对象，因此不会自触发刷新循环。
     */
    applyRiskDisk(next) {
      if (!next || typeof next !== 'object') return false;
      if (!this._riskMap) {
        if (!this._riskLoading) return false;
        this._riskMap = {};
      }
      const RA = (typeof KH !== 'undefined' && KH && KH.RiskAudit) || null;
      const before = this._riskMap;
      const cleanDisk = {};
      Object.keys(next).forEach((k) => {
        const s = next[k];
        if (s && typeof s === 'object' && !(s.error && !s.verdict && !s.pending)) cleanDisk[k] = s;
      });
      const merged = this.mergeRiskMap(before, cleanDisk);
      let changed = false;
      try {
        /* 这里只做容量兜底（外部回声里 [at] 可能很旧，单测也用极小 at 模拟同值回声，
         * 若在这里按 TTL 删会把“没变化的回声”误判成刷新）。过期条目由读盘/入队/落账/发送前裁。 */
        if (RA) {
          const cap = Number(RA.CACHE_MAX) > 0 ? Math.floor(RA.CACHE_MAX) : 200;
          const keys = Object.keys(merged);
          if (keys.length > cap) {
            keys.sort((a, b) => (Number(merged[a] && merged[a].at) || 0) - (Number(merged[b] && merged[b].at) || 0));
            for (let i = 0; i < keys.length - cap; i++) { delete merged[keys[i]]; changed = true; }
          }
        }
      } catch (e) { /* 裁剪失败仍按合并结果刷新 */ }
      Object.keys(cleanDisk).forEach((k) => { if (merged[k] !== before[k]) changed = true; });
      if (!changed) return false;
      this._riskMap = merged;
      try { this.decorateRiskAll(); } catch (e) { /* 面板已关 */ }
      return true;
    },

    /** 首次渲染时惰性读缓存；读完重画一遍卡（此时本地结论已在，AI 结论随后补）。 */
    loadRiskCache() {
      /* 【2.0.22.3 · 热修】RA 原本只是 decorateRisk 里的局部变量：riskEnqueue 直接引用会抛
       * ReferenceError，把整条「构图 → 深查入队」链路打断（面板空白 / 卡片半截）。
       * 每个用到它的方法各自取一次，别再依赖外层的 RA。 */
      const RA = (typeof KH !== 'undefined' && KH && KH.RiskAudit) || null;
      if (this._riskLoading || this._riskMap) return;
      /* 先占住内存表再异步读盘：读盘在飞期间 storage.onChanged 可能先送来后台刚写入的
       * 新结论，若这里还是 null，模块监听会直接丢弃事件，而随后旧快照 get 回调只带 pending，
       * 表现就是「实际已有结果却一直显示未查明」。占位 {} 让事件先并入，再按 at 合并旧快照。 */
      this._riskMap = {};
      this._riskLoading = true;
      const epoch = this.epoch || 0;
      const done = (obj) => {
        /* 面板已销毁/换新代：旧读盘回调只丢弃，不写已清空的内存表，也不触发任何刷新。 */
        if (epoch !== (this.epoch || 0)) return;
        /* 【2.0.22.4】按 key 合并，不整表替换：读盘这段时间里可能已经写下 pending 占位
         * （本帧刚入队 / 另一帧写的），整表盖掉会让占位失效，下一轮又重发。 */
        this._riskMap = this.mergeRiskMap(this._riskMap, obj || {});
        /* 磁盘上的历史「未查明」异常条目不是结论，读到即丢弃，避免重建后把真实缓存遮住。 */
        Object.keys(this._riskMap).forEach((k) => {
          const s = this._riskMap[k];
          if (s && s.error && !s.verdict && !s.pending) delete this._riskMap[k];
        });
        /* 【2.0.19 体检】读出来先裁一遍：过期条目本来就会重查，留着只让这个键只增不减。 */
        try {
          if (RA && typeof RA.trimCache === 'function' && RA.trimCache(this._riskMap).removed > 0) this.saveRiskCache();
        } catch (e) { /* 裁不动就按原样用 */ }
        /* 旧面板的读盘回调晚到时只并缓存，不清新挂载面板的 loading，也不再触发重绘。 */
        if (epoch !== (this.epoch || 0)) return;
        this._riskLoading = false;
        /* decorateRisk 已直接更新每张卡的深查徽标，不必再排一次 rAF 全量 refresh。
         * 只有在没有任何卡被覆盖到时才退回补刷一次，保证缓存读回后 pending→结论仍能显示。 */
        try {
          const painted = this.decorateRiskAll();
          if (!painted) this.requestRefresh('risk-cache');
        } catch (e) { /* 面板已关 */ }
      };
      try {
        const api = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
        if (!api) return done(null);
        api.get('khRiskAuditV1', (v) => done(v && v.khRiskAuditV1));
      } catch (e) { done(null); }
    },

    /* 【2.0.19 体检】落盘改成「防抖 + 先并再写」：
     *   · 深查每张卡回写一次整表（上限 200 条），50 张卡就是 50 次全量序列化；
     *   · 内容脚本 all_frames=true，每个 frame 各持一份内存表，整表覆盖会丢掉别的 frame 刚写下的结论，
     *     丢掉下次还得重查 = 把主标题+开发者重复发给站点，与「每张卡只查一次」对不上。
     * 所以先 400ms 合帧，落盘前把磁盘现值按 key 并进来（同 key 取 at 新的），再裁到上限写回。 */
    saveRiskCache() {
      try {
        const api = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
        if (!api) return;
        if (this._riskSaveTimer) clearTimeout(this._riskSaveTimer);
        this._riskSaveTimer = setTimeout(() => { this._riskSaveTimer = 0; this.riskFlush(); }, 400);
      } catch (e) { /* 存不下就少回填一次，不影响本次会话 */ }
    },

    /** 真正写盘：读磁盘现值 → 按 at 合并 → 裁上限 → 整表写。读不到就不写（宁可少回填，不覆盖别人的结论）。 */
    riskFlush() {
      /* 【2.0.22.3 · 热修】RA 原本只是 decorateRisk 里的局部变量：riskEnqueue 直接引用会抛
       * ReferenceError，把整条「构图 → 深查入队」链路打断（面板空白 / 卡片半截）。
       * 每个用到它的方法各自取一次，别再依赖外层的 RA。 */
      const RA = (typeof KH !== 'undefined' && KH && KH.RiskAudit) || null;
      try {
        /* 页面内存表也必须遵守与后台相同的上限/过期规则：扩展路径只发送不落盘，
         * 若不在这里裁，长时间不重开面板会只增不减，并且整表 clone 会越来越贵。 */
        if (this._riskMap && RA && typeof RA.trimCache === 'function') {
          try { RA.trimCache(this._riskMap); } catch (e) { /* 裁不动按原样发送 */ }
        }
        const api = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
        if (!api) return;
        /* 扩展运行时：交给后台串行合并写（RISK_CACHE_PUT），页面不再各自 get→整表 set。
         * 消息结构化克隆在调用时同步完成，所以 destroy 前调用也能把最后一批 pending/结论交出去。 */
        const rt = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') ? chrome.runtime : null;
        const MSG = (typeof KH !== 'undefined' && KH && KH.MSG) || null;
        if (rt && MSG && MSG.RISK_CACHE_PUT && this._riskMap) {
          try {
            rt.sendMessage({ type: KH.needMsg('RISK_CACHE_PUT'), entries: this.riskOutgoing(this._riskMap) }, () => {
              void (chrome.runtime && chrome.runtime.lastError);
            });
            return;
          } catch (e) { /* 没有后台接收方时退回下面的直接写 */ }
        }
        api.get('khRiskAuditV1', (v) => {
          try {
            const disk = (v && v.khRiskAuditV1 && typeof v.khRiskAuditV1 === 'object') ? v.khRiskAuditV1 : {};
            /* 【2.0.22.4】合并逻辑只剩 mergeRiskMap 一份（loadRiskCache 的 done 用同一份）。 */
            this._riskMap = this.mergeRiskMap(this._riskMap, disk);
            try {
              if (RA && typeof RA.trimCache === 'function') RA.trimCache(this._riskMap);
            } catch (e) { /* 裁不动就整表写 */ }
            const o = {};
            o.khRiskAuditV1 = this.riskOutgoing(this._riskMap);
            api.set(o);
          } catch (e) { /* 合并失败就少回填一次 */ }
        });
      } catch (e) { /* 读不到磁盘现值就不写 */ }
    },

    /**
     * 入队。front=true 时插到队首（用户点「重查」= 我要现在就看结果）。
     * 【2.0.22.2 · 用户 m04212】发出前先落一条 pending 占位：面板被关掉 / 页面被刷新后，
     * 重开时读到的就是它 —— 显示「核验中」，不重发、不重复消耗额度。
     */
    riskEnqueue(key, title, icon, dev, pkg, front) {
      /* 【2.0.22.3 · 热修】RA 原本只是 decorateRisk 里的局部变量：riskEnqueue 直接引用会抛
       * ReferenceError，把整条「构图 → 深查入队」链路打断（面板空白 / 卡片半截）。
       * 每个用到它的方法各自取一次，别再依赖外层的 RA。 */
      const RA = (typeof KH !== 'undefined' && KH && KH.RiskAudit) || null;
      if (!key) return;
      /* 【2.0.23.36】手动重查（第七个实参 true）可以抢占旧请求；自动入队仍不重复发。 */
      const manual = arguments[6] === true;
      if (!manual && this._riskPending && this._riskPending[key]) return;
      if (!this._riskMap) this._riskMap = {};
      /* 别的帧 / 刷新前的自己已经发过，且占位还没过期：不再发。 */
      if (!manual && RA && typeof RA.pendingFresh === 'function' && RA.pendingFresh(this._riskMap[key])) return;
      if (!this._riskQueue) this._riskQueue = [];
      if (!this._riskPending) this._riskPending = {};
      if (!this._riskJobs) this._riskJobs = {};
      this._riskPending[key] = true;
      /* 旧结论留在 prev 里：重查失败时还能退回上一次的判断（不缩水原来的承诺）。 */
      const prev = this._riskMap[key];
      this._riskSeq = (this._riskSeq || 0) + 1;
      const job = { key: key, title: String(title || ''), icon: String(icon || ''), dev: String(dev || ''), pkg: String(pkg || ''), seq: this._riskSeq, force: manual, epoch: this.epoch || 0 };
      /* 同一张卡旧请求作废：即使它之后回执，也不得再写状态（切走再返回/晚到回执不能覆盖新结论）。 */
      this._riskJobs[key] = job;
      if (manual && this._riskQueue.length) this._riskQueue = this._riskQueue.filter((q) => !q || q.key !== key);
      if (prev && !prev.pending) job.prev = prev;
      else if (prev && prev.prev) job.prev = prev.prev;
      this._riskMap[key] = { at: Date.now(), pending: true };
      if (job.prev) this._riskMap[key].prev = job.prev;
      try {
        if (RA && typeof RA.trimCache === 'function') RA.trimCache(this._riskMap);
      } catch (e) { /* 裁剪失败不阻断入队 */ }
      this.saveRiskCache();
      if (front) this._riskQueue.unshift(job); else this._riskQueue.push(job);
      if (manual) {
        /* 手动重查不排在旧慢请求后面：立刻另发一趟，后台按 force 开新代次。 */
        this._riskQueue = this._riskQueue.filter((q) => q !== job);
        this.riskRun(job);
      } else this.riskPump();
    },

    /** 【2.0.19.20 · 用户 m11366】强制重查一张卡：绕过「缓存没过期就不发请求」，排队逻辑不变。 */
    riskRecheck(key, title, icon, dev, pkg) {
      if (!key) return;
      /* 【2.0.23.36】用户明确点重查：不被旧的在途/缓存占位挡住，作废旧代次并立刻重新请求。 */
      this.riskEnqueue(key, title, icon, dev, pkg, true, true);   /* 插队 + 强制 */
      this.paintVerdictsAll();                                   /* 立刻切成「正在核验」 */
    },

    /** 单列串行：一次只发一张卡（站点有并发限制，也避免一次刷爆额度）。 */
    async riskPump() {
      if (this._riskRunning) return;
      this._riskRunning = true;
      try {
        while (this._riskQueue && this._riskQueue.length) {
          /* 【2.0.19 体检】每轮都重读开关：用户关掉自动深查后，已排队的那批卡不许继续发请求。 */
          const ncNow = this.cfg && this.cfg.importantNote;
          if (ncNow && ncNow.riskAuto === false) { this._riskQueue = []; break; }
          const job = this._riskQueue.shift();
          if (this._riskJobs && this._riskJobs[job.key] && this._riskJobs[job.key] !== job) continue;
          await this.riskRun(job);
        }
      } finally {
        this._riskNow = '';
        this._riskRunning = false;
      }
    },

    /** 跑一趟深查并落账。手动重查可并发调用；旧 job 的 settle 会按 seq 自动作废。 */
    async riskRun(job) {
      this._riskNow = job.key;
      let res = null;
      try {
        /* 晚到的回执（90s 超时之后才回）也交给 riskSettle；代次已变的旧回执会被忽略。 */
        res = await this.riskAsk(job, (late) => this.riskSettle(job, late, true));
      } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
      const cur = this._riskJobs && this._riskJobs[job.key];
      if (!cur || cur === job) this._riskNow = '';
      this.riskSettle(job, res, false);
    },

    /**
     * 发一条 RISK_SCAN。带 key 去后台：后台按 key 去重（两个帧同时要同一张只算一次），
     * 并在算完后自己把结论写回 khRiskAuditV1 —— 页面刷新掉了也不会丢。
     * 90s 超时只结束「这一次等待」，回调仍留着：真结果晚到会走 onLate 补进缓存。
     */
    riskAsk(job, onLate) {
      const RISK_ASK_MS = 90000;
      return new Promise((resolve) => {
        const api = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) ? chrome.runtime : null;
        if (!api) return resolve({ ok: false, error: '当前上下文没有后台通道' });
        const type = KH.needMsg('RISK_SCAN');
        try {
          let done = false;
          let timer = null;
          let cancel = null;
          const finish = (v) => {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            if (cancel && this._riskAsks) this._riskAsks.delete(cancel);
            resolve(v);
          };
          /* 面板销毁时主动结束等待并释放 90s 定时器；后台仍会把结果落盘，下次打开从缓存读。 */
          if (!this._riskAsks || typeof this._riskAsks.add !== 'function') this._riskAsks = new Set();
          cancel = () => finish({ ok: false, cancelled: true, error: '面板已关闭' });
          this._riskAsks.add(cancel);
          timer = setTimeout(() => finish({ ok: false, timeout: true, error: '后台还没回执（可能仍在算），结果到了会自动补上' }), RISK_ASK_MS);
          api.sendMessage({ type: type, key: job.key || '', title: job.title, icon: job.icon, dev: job.dev || '', pkg: job.pkg || '', force: !!job.force, seq: job.seq || 0 }, (res) => {
            void (chrome.runtime && chrome.runtime.lastError);
            const v = res || { ok: false, error: '后台没有回执' };
            if (done) {
              if (typeof onLate === 'function') { try { onLate(v); } catch (e) { /* 晚到回填失败不影响其它卡 */ } }
              return;
            }
            finish(v);
          });
        } catch (e) { resolve({ ok: false, error: String((e && e.message) || e) }); }
      });
    },

    /**
     * 一条深查的落账（2.0.22.2）：正常回执、90s 超时、以及超时之后才迟到的那条都走这里。
     * 超时 ≠ 失败：请求可能还在后台算，只刷新 pending 占位的 at，不写「失败」——
     * 否则一次慢请求会被缓存成一小时的失败结论。
     */
    riskSettle(job, res, late) {
      const key = job && job.key;
      if (!key) return;
      const RA = (typeof KH !== 'undefined' && KH && KH.RiskAudit) || null;
      /* 面板销毁后旧 job 的迟到回执（含晚到成功）一律不入账，避免给已清空的状态重新排定时器。 */
      if (job.epoch != null && job.epoch !== (this.epoch || 0)) return;
      /* 【2.0.23.36】切走/返回/手动重查可能已开了新代次：旧请求的成功、超时或失败一律丢弃。 */
      const curJob = this._riskJobs && this._riskJobs[key];
      if (job.seq && curJob && curJob !== job && curJob.seq !== job.seq) return;
      if (!this._riskMap) this._riskMap = {};
      const prev = (this._riskMap[key] && this._riskMap[key].prev) || job.prev || null;
      if (res && res.ok && res.data && ['safe', 'suspect', 'risky'].indexOf(String(res.data.verdict || '')) >= 0) {
        /* 原始回执一起存：卡片的「依据」就是它，解析失败时用户也能自己看模型说了什么。 */
        const clean = Object.assign({ at: Date.now(), text: String((res && res.text) || '').slice(0, 400) }, res.data);
        delete clean.error;
        delete clean.pending;
        this._riskMap[key] = clean;
      } else if (res && res.timeout) {
        this._riskMap[key] = { at: Date.now(), pending: true };
        if (prev) this._riskMap[key].prev = prev;
      } else if (late) {
        /* 晚到的失败不覆盖占位：让 pending 自然过期后再重试。 */
        return;
      } else {
        this._riskMap[key] = prev || { at: Date.now(), verdict: '', iconRisk: 'unknown', error: String((res && res.error) || '没拿到结论'), text: String((res && res.text) || '').slice(0, 400) };
      }
      if (this._riskPending) delete this._riskPending[key];
      try {
        if (RA && typeof RA.trimCache === 'function') RA.trimCache(this._riskMap);
      } catch (e) { /* 裁剪失败不阻断结论落账 */ }
      this.saveRiskCache();
      this.paintVerdictsAll();
    },

    /** 这张卡在排队里排第几（1 起）；不在队列里返回 0。 */
    riskQueuePos(key) {
      if (!key || !this._riskQueue) return 0;
      for (let i = 0; i < this._riskQueue.length; i++) {
        if (this._riskQueue[i] && this._riskQueue[i].key === key) return i + 1;
      }
      return 0;
    },

    /** 结论回来后重画所有卡（按签名早退，没变的卡不会重排）。 */
    paintVerdictsAll() {
      if (!this.bodyEl) return;
      const kids = this.bodyEl.children;
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i];
        if (!el || !el.classList || el.classList.contains('khin-item-ctx')) continue;
        try { this.decorateRisk(el); } catch (e) { /* 单卡失败不影响其它卡 */ }
      }
    },
    /**
     * 【2026-11-16 用户拍板】自动行只判这个关键词里标了「比对」的字段对（`开发者#比=著作权人`）：
     * 某行的字段名命中对子的一侧，就拿另一侧的值来判等（判定在 `Compare.Rules.autoVerdict`）。
     * 内置三条（企业名称 ↔ 开发者、承诺对象 ↔ 放行名单、著作权人 / 主办单位兜底）、设置页那张
     * 全局比对表与软著三方比对都已退场；开发者 ↔ 核准主体名称 走 paintEntity 的独立链路（含同法人查询）。
     * 行定位按字段名文本（自动行没有 DOM 标记，同值行还会被合并成一行）。
     */
    paintAuto(table, fields, item) {
      if (!table || !table.querySelectorAll) return;
      const dev = String((fields && fields.dev) || '').trim();
      /* 【2.0.13 · R3】判定收进 `compare/rules.js`，呈现收进 `compare/present.js`；
       * 本函数只剩三件事：取值 → 交给规则 → 把结论落到行上。 */
      const RULES = (KH.Compare && KH.Compare.Rules) || null;
      const PRESENT = (KH.Compare && KH.Compare.Present) || null;
      const Sources = (KH.Compare && KH.Compare.Sources) || null;
      if (!RULES || !PRESENT || !Sources) return;
      /* 可判定的行有两层：顶层抓取字段 <tr>，以及来源图片下自动识别出的 .kh-auto-kv。
       * 证书的著作权人 / 登记号进了子项后仍是字段；不能只扫 tr 把它们漏掉。 */
      const targets = [];
      const trs = table.querySelectorAll('tr');
      for (let i = 0; i < trs.length; i++) {
        const tr = trs[i];
        const tds = tr.querySelectorAll('td');
        if (tds.length < 2) continue;
        const labels = Sources.labelsOf(tds[0]);
        if (!labels.length) continue;
        targets.push({ row: tr, labels: labels, value: Sources.cellValue(tds[1]) });
      }
      const autoRows = typeof Sources.autoRows === 'function' ? Sources.autoRows(table) : [];
      for (let i = 0; i < autoRows.length; i++) {
        const a = autoRows[i];
        targets.push({ row: a.row, labels: a.labels, value: Sources.autoValue(a.row) });
      }
      /* 【2026-11-16】关键词内写的比对对子：只有**两侧的行都在这张表里**才拿来判。
       * 否则每张卡都会凭空多出一枚「？未查明」，把真正的差异淹掉。 */
      const kwPairs = [];
      const allPairs = (item && item.pairs instanceof Array) ? item.pairs : [];
      for (let pi = 0; pi < allPairs.length; pi++) {
        const p = allPairs[pi];
        if (!p) continue;
        const a = Sources.field(table, p.left);
        const b = Sources.field(table, p.right);
        if (a && a.found && b && b.found) kwPairs.push(p);
      }
      const pairSig = kwPairs.map((p) => p.kl + '~' + p.kr).join(',');
      /* 「开发者」这一行在不在：用来把「没配」和「配了没取到」分开（第 3 条）。 */
      const devTr = rowOfField(table, 'dev');
      for (let i = 0; i < targets.length; i++) {
        const tr = targets[i].row;
        const labels = targets[i].labels;
        const val = targets[i].value;
        const v = RULES.autoVerdict({
          labels: labels,
          value: val,
          dev: dev,
          devPresent: !!devTr,
          cfg: this.cfg,
          pairs: kwPairs,
          get: (f) => fetchField(table, f)
        });
        if (!v) {
          /* 这一行以前判过、现在没有对子了（改了关键词里的比对）⇒ 撤回标记与底色，别留上一轮的结论。 */
          if (tr.hasAttribute && tr.hasAttribute('data-kh-auto-sig')) {
            tr.removeAttribute('data-kh-auto-sig');
            tintRow(tr, '');
            setCheckTip(tr, '');
            setVerdictMark(tr, '', '');
          }
          continue;
        }
        const pres = PRESENT.presentVerdict({
          what: v.what, state: v.state, note: v.note, color: v.color,
          source: v.source, value: val
        });
        /* 同样内容不重画；值变了（OCR 重跑 / 用户改配置）才重判。 */
        const sig = [val, dev, pres.state, v.note, pairSig].join('\u0001');
        if (tr.getAttribute('data-kh-auto-sig') === sig) continue;
        tr.setAttribute('data-kh-auto-sig', sig);
        tintRow(tr, pres.color);
        setCheckTip(tr, pres.tip);
        setVerdictMark(tr, pres.state, pres.tip);
      }
    },

    /** 需求②：隐私政策行底色 + 「名」「开」徽标；悬停说明「拿什么去正文里找、找没找到」。 */
    paintPolicy(table, fields, NC) {
      const tr = rowOfField(table, 'policy');
      if (!tr) return;
      /* 链接正文缓存：同一份政策很多卡共用，抓一次就够（url → {ok,text,len,reason,at,cached}）。 */
      const cache = this._policyCache || (this._policyCache = new Map());
      const src = (typeof KH.Compare.Sources.policySource === 'function') ? KH.Compare.Sources.policySource(fields) : null;
      let got = src ? cache.get(src.url) : null;
      if (got && got.at && (Date.now() - got.at) > CACHE_TTL_MS) { cache.delete(src.url); got = null; }
      const cardBody = String(fields.policy || '');
      const flatLen = (t) => String(t || '').replace(/\s+/g, '').length;
      /* 【2.0.8.15】判定优先用「链接抓回来的正文」：卡片那一格常常只有链接 / 按钮文字 / 摘要，
       * 拿它去比必然说「没有」，而用户打开链接明明看得到。链接没抓到才退回卡片抓取值。 */
      let body = cardBody;
      let sourceLine = '正文来源：卡片抓取值（' + flatLen(cardBody) + ' 字）';
      if (got && got.ok) {
        body = String(got.text || '');
        /* 【2.0.8.22】来源要说清「抓到多深」：静态 HTML / 后台标签页 / 同源接口，
         * 用户排查「为什么这次读到了」时全靠这一行。 */
        const viaText = {
          'fetch': '隐私政策链接抓回的正文',
          'tab': '你已打开的页面读到的正文',
          /* 【2.0.16.4 · m19385】读不到才开的那张后台标签页：如实写出来，并说明已经关了。 */
          'tab-new': '后台标签页读到的正文（读完已关）',
          'fetch+api': '隐私政策链接抓回的正文 + 同源接口数据',
          'tab+api': '你已打开的页面读到的正文 + 同源接口数据',
          'tab-new+api': '后台标签页读到的正文（读完已关）+ 同源接口数据'
        };
        sourceLine = '正文来源：' + (viaText[got.via] || '隐私政策链接抓回的正文')
          + '（' + flatLen(body) + ' 字' + (got.cached ? '，缓存' : '') + (got.truncated ? '，已截断' : '') + '）';
      } else if (got && !got.ok) {
        sourceLine = '正文来源：卡片抓取值（' + flatLen(cardBody) + ' 字）；链接正文没抓到（' + (got.reason || '未知原因') + '）';
      } else if (src) {
        sourceLine = '正文来源：卡片抓取值（' + flatLen(cardBody) + ' 字）；正在抓取链接正文…';
        this.requestPolicyText(src.url, table, fields, NC);
      }
      /* 【2.0.12.1】把政策链接也带进判定：通用模板页常把主体名放在 URL 参数里（appName / appTheme）。 */
      const eff = { title: fields.title, dev: fields.dev, link: fields.link, entity: fields.entity, policy: body, url: (src && src.url) || '' };
      /* 签名只放正文长度 + 抽样哈希：正文可能有 12 万字符，整段塞进属性会把 DOM 撑肿。 */
      let bh = 0;
      for (let bi = 0; bi < body.length; bi += 37) bh = (bh * 31 + body.charCodeAt(bi)) | 0;
      const sig = [fields.title, fields.dev, fields.link, body.length, bh, sourceLine].join('\u0001');
      if (tr.getAttribute('data-kh-policy-sig') === sig) return;
      tr.setAttribute('data-kh-policy-sig', sig);
      const labelCell = tr.querySelector('td');
      if (labelCell) {
        const old = labelCell.querySelectorAll('.kh-policy-flag, .kh-policy-flags');
        for (let i = 0; i < old.length; i++) if (old[i].parentNode) old[i].parentNode.removeChild(old[i]);
      }
      tintRow(tr, '');
      let v = null;
      try { v = KH.Compare.policyVerdict(eff); } catch (e) { v = null; }
      if (!v) {
        /* 正文还没有（链接在途 / 抓不到且卡片那格不是正文）：如实说「先不判定」，不许装成「没有」。
         * 【台账 #5】未查明也必须有标记与文案 —— 旧写法在没链接时 tip 是空串，
         * 外观跟「这张卡没配隐私政策校验」完全一样，用户分不出「没判」和「没这项」。 */
        const tip = src
          ? ('隐私政策校验：暂时判不了（正文未返回）\n' + sourceLine + '\n打开链接后会自动重判。')
          : '隐私政策校验：无法核实（缺少正文）\n添加「隐私政策」字段或允许抓取链接后再试。';
        tintRow(tr, KH.Compare.COLOR_UNKNOWN);
        setCheckTip(tr, tip);
        setVerdictMark(tr, 'unknown', tip);
        return;
      }
      const labelOf = { title: '主标题', dev: '开发者', content: '隐私政策链接' };
      /* 【2026-12-14 · 优化六】正文没抓全（未回来 / 失败 / 过短 / 截断）时一律只给「暂时判不了」，
       * 不再因为「已经把卡片摘要当成正文」就下「不一致」。 */
      const bodyLen = flatLen(body);
      const truncated = !!(got && got.ok && got.truncated);
      const weakBody = !v.ok && (truncated || !(got && got.ok) || bodyLen < 400);
      /* 【2026-12-14 · 优化六】正文没抓全时是「暂时判不了」：不能再先涂成绿/黄，
       * 用独立的「无法判断」淡蓝底，与一致、不一致都能一眼分开。 */
      tintRow(tr, weakBody ? KH.Compare.COLOR_UNKNOWN : (v.ok ? KH.Compare.COLOR_OK : KH.Compare.COLOR_BAD));
      const lineOf = (it) => {
        const name = labelOf[it.key] || it.key;
        const needle = String(it.needle || '').replace(/\s+/g, ' ').trim();
        const shown = needle.length > 90 ? needle.slice(0, 90) + '…' : needle;
        /* 2026-12-23：主悬停只留「命中 / 没找到 + 简短原因」，不再塞长解释。 */
        const tail = it.hit
          ? (it.mode === 5
            ? '：一致（通用模板，主体名取自链接参数）'
            : '：命中' + (it.mode === 4
              ? '（差 1 字，疑似录入误差）'
              : (it.mode >= 2 ? '（写法略有差异）' : '')))
          : (weakBody
            ? '：暂未找到（正文可能没抓全，不据此判不一致）'
            : '：正文未找到');
        return name + '「' + shown + '」' + tail;
      };
      /* 【2.0.19.25 · 用户 m12696】卡片那一格只有 94 字时（多半是摘要 / 按钮文字，不是政策正文），
       * 链接正文又没抓到 ⇒ 三项必然「正文里没有」，据此判红等于冤枉。改成「暂时判不了」。
       * 正文真抓到（got.ok）时照常判；正文超过 400 字也照常判 —— 长到那个量级基本就是正文了。 */
      /* 弱正文只降结论、不吞小标：「开」「名」仍要挂出来（用户需要知道是谁没在正文里找到），
       * 只是结论从「不一致」改成「暂时判不了」，不能因为正文可能不全就假装这一行没校验过。 */
      /* 【2.0.22.9 · 用户 m08372】正文撞到上限被截断时也不算数：截掉的那截里可能就是标题/开发者，
       * 这时判「不一致」就是冤枉（frizdza 案例：39.98 万字是 base64/JS 噪声，正文在第 4 万字之后）。 */
      const lines = [];
      /* 小标横排放在同一个容器里（见 CSS 注释）：容器绝对定位、不参与排版，
       * 「名」「开」从左到右依次排开，需要时直接压在标题文字尾部。 */
      const doc = tr.ownerDocument || document;
      let flagBox = null;
      const flagBoxOf = () => {
        if (!labelCell) return null;
        if (flagBox) return flagBox;
        flagBox = doc.createElement('span');
        flagBox.className = 'kh-policy-flags';
        labelCell.appendChild(flagBox);
        return flagBox;
      };
      for (let i = 0; i < v.items.length; i++) {
        const it = v.items[i];
        lines.push(lineOf(it));
        /* 【2.0.8.17】全中时不再插「名」「开」小标：底色已经变绿，小标只剩噪音（用户原话
         * 「找到的情况…这是不需要的，底色标绿就够了」）。只有「有缺」时才给缺的那项挂一行
         * 橙色小标，指明是谁没找到；命中的那一项有绿底行就够，也不挂。 */
        if (!labelCell || v.ok || it.hit) continue;
        if (it.key !== 'title' && it.key !== 'dev') continue;
        const box = flagBoxOf();
        if (!box) continue;
        const flag = doc.createElement('span');
        flag.className = 'kh-policy-flag is-miss';
        flag.textContent = it.key === 'title' ? '名' : '开';
        flag.title = lineOf(it);
        box.appendChild(flag);
      }
      /* 没抓到的项也要写出来：不写的话用户会以为「这一项校验过并且通过了」。 */
      for (let i = 0; i < (v.missing || []).length; i++) {
        const k = v.missing[i];
        lines.push((labelOf[k] || k) + '：未抓到，不参与校验');
      }
      /* 悬停最多三句：结论 → 依据（压成一行）→ 口径。 */
      const miss = (v.missing || []).map((k) => labelOf[k] || k);
      const tipHead = weakBody
        ? (truncated
          ? ('暂时判不了（正文被截断，没抓全；不下「不一致」结论，可点链接打开后重试）')
          : ('暂时判不了（正文只有 ' + bodyLen + ' 字，多半是摘要；没抓全时不下「不一致」，可点链接打开后重试）'))
        : (v.ok
          ? (v.paramUsed ? '一致（通用模板，主体名取自链接参数）' : '一致（主标题 / 开发者 / 链接 均命中）')
          : '不一致（有项没对上）');
      const tip = [
        '隐私政策校验：' + tipHead,
        sourceLine + '；' + (lines.join('；') || '无可比项') + (miss.length ? '；未抓到：' + miss.join(' / ') : ''),
        '规则：忽略空格与全半角差异；链接整串找不到时只比域名。'
      ].join('\n');
      setCheckTip(tr, tip);
      /* 【台账 #3/#4】一致态挂 ✔一致；不一致态本来就有「名」「开」橙色小标（文字标记），
       * 再来一枚 ⚠ 会跟它们抢同一条右侧窄带、把标题压得看不见 —— 两态各有非颜色标记即达标，
       * 所以这里只给「全中」加徽标，有缺时把上一轮的徽标撤掉。 */
      setVerdictMark(tr, weakBody ? 'unknown' : (v.ok ? 'ok' : null), weakBody ? tip : (v.ok ? tip : ''));
    },

    /** 失败后自动再试几轮（页面打开后后台就能读到正文）；同一张卡最多 6 次。 */
    schedulePolicyRetry(url, table, fields, NC) {
      const tries = this._policyRetry || (this._policyRetry = new Map());
      const n = (tries.get(url) || 0) + 1;
      if (n > 6) return;
      /* 【2.0.20.8 · 稳定性体检】指数退避 + 整页总预算：证书拦截的站点上，原来 N 张卡 × 6 轮会
       * 把后台「串行开标签页」的队列占满（用户侧看到反复开后台页、CPU 与网络都被占）。
       * 现在 8s → 16s → 32s，整页最多 12 次。 */
      if (this._policyRetryBudget == null) this._policyRetryBudget = 12;
      if ((Number(this._policyRetryUsed) || 0) >= this._policyRetryBudget) return;
      this._policyRetryUsed = (Number(this._policyRetryUsed) || 0) + 1;
      tries.set(url, n);
      const wait = Math.min(32000, 8000 * Math.pow(2, n - 1));
      setTimeout(() => {
        if (!table || !table.isConnected) return;
        this.requestPolicyText(url, table, fields, NC);
      }, wait);
    },

    /**
     * 【2.0.8.15】把隐私政策链接的正文抓回来（发给 background，CORS 只有后台发得出去）。
     * 回来后就地重画这一行；同 URL 失败也只抓一次（会话内缓存失败原因，不反复打站点）。
     * 【2.0.8.22】把「这张卡要命中的词」一起带过去：后台据此决定要抓多深（空壳/模板页
     * 静态结果里没有目标词时升级到标签页渲染、再升级到同源接口），而不是只看到一个长度。
     */
    requestPolicyText(url, table, fields, NC) {
      const pending = this._policyPending || (this._policyPending = new Set());
      if (pending.has(url)) return;
      pending.add(url);
      const hints = [String((fields && fields.title) || ''), String((fields && fields.dev) || '')]
        .map((s) => s.trim()).filter(Boolean).slice(0, 4);
      /* 【2.0.9 体检·稳定性】后台可能被回收、回执可能丢：给看门狗。
       * 没有它的话，这一行会永远停在「正在抓取链接正文…」，而且 _policyPending 里那条 URL
       * 再也不会被删掉 —— 同一次页面会话里重试也发不出去。
       * 真机慢站实测：正文抓取最慢接近 19 秒，且之前还要直连+后台页串行等待；
       * 120 秒只负责兜底失联，正常回执一到就立即结算，不额外拖延。 */
      let settled = false;
      let timer = 0;
      const done = (res) => {
        if (settled) return;
        settled = true;
        if (timer) { clearTimeout(timer); timer = 0; }
        pending.delete(url);
        const cache = this._policyCache || (this._policyCache = new Map());
        const r = (res && res.ok)
          ? { ok: true, text: String(res.text || ''), len: res.len || String(res.text || '').replace(/\s+/g, '').length, reason: '', cached: !!res.cached,
              via: String(res.via || 'fetch'), truncated: !!res.truncated, url: String(res.url || url), at: Date.now() }
          : { ok: false, text: '', len: 0, reason: String((res && res.reason) || '后台没有回执'),
              via: String((res && res.via) || 'fetch'), truncated: !!(res && res.truncated), url: String((res && res.url) || url), at: Date.now() };
        cache.set(url, r);
        /* 页面内存也只按统一上限 14 天 / 200 条保留；过期先删，超条数删最早。 */
        const nowCache = Date.now();
        for (const k of Array.from(cache.keys())) {
          const e = cache.get(k);
          if (!e || !e.at || (nowCache - e.at) > CACHE_TTL_MS) cache.delete(k);
        }
        while (cache.size > CACHE_MAX_ENTRIES) { const oldest = cache.keys().next().value; cache.delete(oldest); }
        /* 【2.0.20.7 · 用户 m18169②】证书拦截这类失败，照提示手动打开一次就好了：
         * 页面打开后后台能读到那一页，所以这里自己再试几轮（8 秒一次、最多 6 次），
         * 用户不用回来点「重试」。成功一次就把计数清掉。 */
        if (r.ok) {
          if (this._policyRetry) this._policyRetry.delete(url);
        } else {
          this.schedulePolicyRetry(url, table, fields, NC);
        }
        if (!table || !table.isConnected) return;
        try { this.paintPolicy(table, fields, NC); } catch (e) { /* 下一轮重算 */ }
      };
      /* 看门狗先挂上：下面每条分支（注入点 / 无后台 / 抛错 / 回调）都会走 done() 把它清掉。 */
      timer = setTimeout(() => done({ ok: false, reason: '后台 120 秒没有回执' }), POLICY_TEXT_WAIT_MS);
      /* 单测注入点：不改全局 chrome（并发用例会互相抢），面板自己的发送函数优先。 */
      if (typeof this._policySend === 'function') {
        try { this._policySend(url, done); } catch (e) { done({ ok: false, reason: String((e && e.message) || e) }); }
        return;
      }
      let api = null;
      try { api = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) ? chrome : null; } catch (e) { api = null; }
      if (!api) { done({ ok: false, reason: '当前上下文没有后台通道' }); return; }
      try {
        const type = KH.needMsg('POLICY_TEXT');
        api.runtime.sendMessage({ type: type, url: url, hints: hints }, (res) => {
          void (chrome.runtime && chrome.runtime.lastError);
          done(res);
        });
      } catch (e) { done({ ok: false, reason: String((e && e.message) || e) }); }
    },

    /* 【2.0.16.7 · m20763】把后台回的评价渠道翻成用户看得懂的名字；认不出就返回空串（宁可不标，也不编）。 */
    entSourceLabel(src) {
      const V = (KH && KH.OcrCopy && KH.OcrCopy.VIEW) || {};
      const map = { sogou: V.entSrcSogou, shuidi: V.entSrcShuidi, cache: V.entSrcCache };
      const hit = map[String(src || '')];
      return hit ? String(hit) : '';
    },

    /** 需求③：开发者 / 核准主体 两边查法定代表人，再判断是否同一人。 */
    paintEntity(el, table, fields, NC) {
      /* 【2.0.15 · 问题②】同法人校验改成可选打开、**默认关闭**：法人链路经常
       * 查不到（未登录 / 验证 / 改版），以前每张卡都挂一个「？未查明」等于噪音。
       * 关着时这里直接收工 —— 不联网、不涂色、也不写未查明标记。 */
      const nc = this.cfg && this.cfg.importantNote;
      if (!(nc && nc.entityCheck)) return;
      const devTr = rowOfField(table, 'dev');
      const entTr = rowOfField(table, 'entity');
      if (!devTr || !entTr) return;
      const dev = String(fields.dev || '').trim();
      const ent = String(fields.entity || '').trim();
      if (!dev || !ent) return;
      /* 同一行有两种来法，不能一律跳：
       *   ① 两边名字一字不差 ⇒ 抓取表把它们合并成了一行（见 fetch.js 的「同值合行」）。
       *      名字相同就是同一主体，不用联网 —— 直接按「同法人」染绿，悬停写清依据。
       *      旧代码在这里直接 return，「两边名字完全相同也算同一主体」那条口径根本走不到。
       *   ② 字段名撞车（表里两行都叫「开发者」）⇒ 值不同，下不了结论，不做二次涂色。 */
      if (devTr === entTr) {
        if (dev === ent) {
          const sigSame = dev + '\u0001' + ent;
          if (devTr.getAttribute('data-kh-ent-sig') !== sigSame) {
            devTr.setAttribute('data-kh-ent-sig', sigSame);
            tintRow(devTr, KH.Compare.COLOR_OK);
            const tipSame = '同法人校验：同一主体（两边名字完全相同，不联网）\n'
              + '开发者与核准主体：「' + dev + '」';
            setCheckTip(devTr, tipSame);
            setVerdictMark(devTr, 'same', tipSame);
          }
        }
        return;
      }
      const sig = dev + '\u0001' + ent;
      if (entTr.getAttribute('data-kh-ent-sig') === sig) return;
      entTr.setAttribute('data-kh-ent-sig', sig);
      devTr.setAttribute('data-kh-ent-sig', sig);
      /* 卡片切到下一页时只是从 body 暂时摘下，并没有销毁：查询回来时 el/table 暂时
       * disconnected 是正常场景。此时必须把签名一起撤掉，否则切回本页时 renderItems
       * 重新 paintEntity 会被旧签名挡住，结论永远不显示。 */
      const entGone = () => !!((el && el.isConnected === false) || (table && table.isConnected === false));
      const clearEntSig = () => {
        try { entTr.removeAttribute('data-kh-ent-sig'); } catch (e) { /* 旧节点已移除 */ }
        try { devTr.removeAttribute('data-kh-ent-sig'); } catch (e) { /* 旧节点已移除 */ }
      };
      /* 兼容两种回法：字符串（老写法 / 单测打的桩）与 { rep, timedOut }（lookupEntity 现在给这个）。 */
      const asSide = (v) => (v && typeof v === 'object')
        ? { rep: String(v.rep || ''), timedOut: !!v.timedOut, error: String(v.error || ''), source: String(v.source || '') }
        : { rep: String(v || ''), timedOut: false, error: '', source: '' };
      const repOfSide = (name) => {
        if (KH.Compare.isPersonName(name)) return Promise.resolve({ rep: String(name), timedOut: false, error: '', source: '' });
        return this.lookupEntity(name).then((got) => asSide(got));
      };
      Promise.all([repOfSide(dev), repOfSide(ent)]).then((sides0) => {
        const reps = [sides0[0].rep, sides0[1].rep];
        const timedOut = !!(sides0[0].timedOut || sides0[1].timedOut);
        /* 卡片可能已经被下一次刷新换掉：旧节点不再画（新卡自己会重算）。 */
        if (entGone()) { clearEntSig(); return; }
        const verdict = KH.Compare.legalRep({ name: dev, rep: reps[0] }, { name: ent, rep: reps[1] }).state;
        /* 查不到法人时把失败原因跟在后面（要登录 / 超时 / 站点改版），面板不再只有一个「未查明」。 */
        const why = (s) => (s.rep ? '' : (s.error ? '（' + s.error + '）' : ''));
        /* 【2.0.16.7 · m20763】每条通道各自出结果，界面必须写清是哪一条给的；
         * 2026-12-28 起只保留搜狗/水滴信用两条本地公开信息通道，不再有 AI 推断来源。 */
        const srcMark = (s) => {
          const label = this.entSourceLabel(s.source);
          return label ? '（来源：' + label + '）' : '';
        };
        const sides = '开发者「' + dev + '」→ ' + (reps[0] || '未查到法人') + srcMark(sides0[0]) + why(sides0[0])
          + '\n核准主体「' + ent + '」→ ' + (reps[1] || '未查到法人') + srcMark(sides0[1]) + why(sides0[1]);

        const finish = () => {
          if (entGone()) { clearEntSig(); return; }
          if (verdict === 'unknown') {
            /* 无法判断用独立底色，原因也要说得清：【台账 #8】等满 20 秒没回执 = 超时（可以等会儿再看），
             * 其余才是「未查明」。两种情况以前都只写「未查明」，用户分不出该重试还是该放弃。 */
            const tip = (timedOut
              ? '同法人校验：超时（20 秒无回执）'
              : '同法人校验：暂时判不了（法人未查到）')
              + '\n' + sides
              + '\n稍后重新打开这张卡会自动重查。';
            setCheckTip(devTr, tip);
            setCheckTip(entTr, tip);
            /* 【台账 #5】未查明是独立的第三态：与一致/不一致不同底色，并带标记文案。 */
            tintRow(devTr, KH.Compare.COLOR_UNKNOWN);
            tintRow(entTr, KH.Compare.COLOR_UNKNOWN);
            setVerdictMark(devTr, timedOut ? 'timeout' : 'unknown', tip);
            setVerdictMark(entTr, timedOut ? 'timeout' : 'unknown', tip);
            return;
          }
          const color = verdict === 'same' ? KH.Compare.COLOR_OK : KH.Compare.COLOR_BAD;
          tintRow(devTr, color);
          tintRow(entTr, color);
          const tip = '同法人校验：' + (verdict === 'same' ? '同一主体（法定代表人相同）' : '不是同一主体（法定代表人不同）')
            + '\n' + sides;
          setCheckTip(devTr, tip);
          setCheckTip(entTr, tip);
          setVerdictMark(devTr, verdict, tip);
          setVerdictMark(entTr, verdict, tip);
        };

        finish();
      }).catch(() => {
        if (entGone()) { clearEntSig(); return; }
        /* 查询失败 = 无法判断：与一致/不一致不同底色，并留标记与说明（不然失败和「没校验」长得一样）。 */
        /* 走到这里说明 Promise 链自己出错了，拿不到每一侧的结果：不能引用 then 里的 `sides`（越作用域）。 */
        const tip = '同法人校验：暂时判不了（查询失败）\n稍后重新打开这张卡会自动重查。';
        setCheckTip(devTr, tip);
        setCheckTip(entTr, tip);
        tintRow(devTr, KH.Compare.COLOR_UNKNOWN);
        tintRow(entTr, KH.Compare.COLOR_UNKNOWN);
        setVerdictMark(devTr, 'unknown', tip);
        setVerdictMark(entTr, 'unknown', tip);
      });
    },

    /**
     * 查一家公司的法定代表人（走 background，结果本身在后台按 14 天 / 200 条缓存）。
     * 面板层再存一层内存缓存：同一张卡反复重建时不要再发消息。
     */
    lookupEntity(name) {
      const key = String(name || '').trim();
      /* 【台账 #8】超时是独立结局：一律 resolve { rep, timedOut }，调用方靠 timedOut 把它和
       * 「查不到法人」分开（以前两种都回空串，界面上长得一模一样）。 */
      if (!key) return Promise.resolve({ rep: '', timedOut: false, source: '' });
      this._entCache = this._entCache || new Map();
      if (this._entCache.has(key)) {
        /* 【2.0.16】缓存里放 { rep, source }（老数据可能还是字符串，兼容读出）：
         * 面板要能区分「官方站点查到的」和「太极AI 推断的」。 */
        const hit = this._entCache.get(key);
        const entTtl = Number(this._entCacheTTL) > 0 ? Number(this._entCacheTTL) : CACHE_TTL_MS;
        if (hit && typeof hit === 'object' && hit.at && (Date.now() - hit.at) > entTtl) {
          this._entCache.delete(key);
        } else {
        const obj = (hit && typeof hit === 'object') ? hit : { rep: String(hit || '') };
        return Promise.resolve({ rep: String(obj.rep || ''), timedOut: false, source: String(obj.source || '') });
        }
      }
      /* 同面板内同一公司只保留一趟在途查询：多个挂载点/刷新重叠时不再各自发消息。 */
      this._entPending = this._entPending || new Map();
      if (this._entPending.has(key)) return this._entPending.get(key);
      const epoch = this.epoch || 0;
      const pending = new Promise((resolve) => {
        /* 【2.0.9 体检·稳定性】后台被回收时回调可能永远不来：20s 后按「未查明」收口，
         * 否则这层 Promise 和 paintEntity 的 .then 会一直挂着。 */
        let settled = false;
        let timer = 0;
        /* 【2.0.14 · 问题②】把失败原因也带回面板：以前只回空串，界面永远写「未查明」，
         * 用户分不出是站点要登录、被拦、还是链路根本没通。 */
        const finish = (v, timedOut, error, source) => {
          if (settled) return;
          settled = true;
          if (timer) { clearTimeout(timer); timer = 0; }
          resolve({ rep: String(v || ''), timedOut: !!timedOut, error: String(error || ''), source: String(source || '') });
        };
        /* 等待上限默认 20 秒（判据口径）；单测把 this._entTimeoutMs 调小即可不等真 20 秒。 */
        const waitMs = Number(this._entTimeoutMs) > 0 ? Number(this._entTimeoutMs) : 20000;
        timer = setTimeout(() => finish('', true), waitMs);
        let api = null;
        try { api = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) ? chrome : null; } catch (e) { api = null; }
        if (!api) { finish(''); return; }
        const MSG = (KH && KH.MSG) || {};
        try {
          api.runtime.sendMessage({ type: MSG.ENTITY_LOOKUP, name: key }, (res) => {
            if (api.runtime.lastError) { finish('', false, api.runtime.lastError.message || '后台通道没接通'); return; }
            const rep = (res && res.ok && res.rep) ? String(res.rep) : '';
            const why = rep ? '' : String((res && res.error) || '');
            if (rep && epoch === (this.epoch || 0)) {
              /*【2.0.8.12 性能】缓存原来无上限：一天里翻几十张网页面，公司名会一条条攒着不释放。
                留最近 200 条足够（同一张卡内的重复查询都落在最近几十条里），超了就把最早的删掉。*/
              this._entCache.set(key, { rep: rep, source: String((res && res.source) || ''), at: Date.now() });
              if (this._entCache.size > 200) {
                const first = this._entCache.keys().next();
                if (!first.done) this._entCache.delete(first.value);
              }
            }
            finish(rep, false, why, (res && res.source) || '');
          });
        } catch (e) { finish(''); }
      });
      this._entPending.set(key, pending);
      const clear = () => {
        if (this._entPending && this._entPending.get(key) === pending) this._entPending.delete(key);
      };
      pending.then(clear, clear);
      return pending;
    },

    /**
     * 【2.0.8.6 需求①】把「自定义标题 ｜ 值」行贴在这张卡自己的抓取表下面。
     * 口径与「进表」一致：还是一张两列的表格，只是标题由配置给、值取同卡抓取表里那个字段的值
     * （不另发请求、不重算抓取）。`hidden` 的行默认收着，卡片底部给一个「显示 N 条」的开关。
     * 字段在表里没有值（没抓到 / 不在 `imgOcrNeed` 里）⇒ 不出这一行，也不留空壳。
     */
    decorateMerge(el, item) {
      if (!el || !el.querySelector) return;
      /* 【2026-12-24 · 需求⑥】表格合并字段名格（最短名 + 上标数量）的点击由标题本身触发顶层下拉。 */
      this.bindMergeTitles(el);
      /* 【2.0.8.7 口径 A1】合并行**直接并进「进表」那张表**（同一个 tbody），
       * 不再在表下面另起一张 `.kh-table-merge`：列对齐、复制/导出出来是连贯的一段。
       * 行上打 `kh-merge-row`：重画时能精确摘掉，`valueOf` 扫表时也会跳过它们。 */
      const clearRows = () => {
        const old = el.querySelectorAll('tr.kh-merge-row');
        for (let i = 0; i < old.length; i++) if (old[i].parentNode) old[i].parentNode.removeChild(old[i]);
        const more = el.querySelector('.kh-merge-more');
        if (more && more.parentNode) more.parentNode.removeChild(more);
      };
      /* 【2.0.8.7 需求①】只留**这次真的命中**的行：没命中的字段与没配一样，不留空壳。 */
      const rows = ((item && item.mergeRows) || []).filter((r) => r && r.hit);
      const table = el.querySelector('table.kh-table-fetch');
      if (!table) {
        clearRows();
        return;
      }
      const TN = KH.TextNorm;
      /* 【2.0.13 · A2】字段名改走 `NC.labelsOf`（剥掉左列上的判定标记），
       * 与 `paintAuto` 共用同一个取数实现 —— 顺带修掉「浮窗复用旧卡时结论行误报缺字段」。 */
      const valueOf = (field) => fetchValueOf(table, field);
      if (!rows.length) {
        clearRows();
        table.removeAttribute('data-kh-merge-sig');
        return;
      }
      const V = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
      const show = [];
      let hidden = 0;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {};
        /* 【2.0.8.18 需求①】两路的值**都保留**再判，别二选一：
         *   `fetchV` = DOM 抓取值（动态词路径的权威来源；静态路径取到也用）
         *   `ocrV`   = 图片进表值（静态路径的权威来源；动态路径可能另有）
         * 旧写法 `r.value || valueOf(field)` 直接二选一，另一路被丢 —— 冲突因此永远不可见。 */
        const fetchV = valueOf(r.field);
        const ocrV = String(r.ocrValue || '').trim();
        const fallback = String(r.value || '').trim();
        const verdict = TN ? TN.verdict(fetchV, ocrV) : 'none';
        const conflict = verdict === 'conflict';
        /* 【2.0.8.18 需求②·P1】冲突行按用户配的策略显示；非冲突行不受策略影响。
         * 无论哪一档，另一路的值都留在悬停里 —— 策略决定「显示哪个」，不决定「丢不丢信息」。 */
        const policy = (r.onConflict === 'both' || r.onConflict === 'ocr'
          || r.onConflict === 'fetch' || r.onConflict === 'skip') ? r.onConflict : 'mark';
        let value = fetchV || ocrV || fallback;
        if (conflict && policy === 'skip') continue;
        if (conflict && policy === 'ocr') value = ocrV || value;
        else if (conflict && policy === 'fetch') value = fetchV || value;
        else if (conflict && policy === 'both') {
          value = (fetchV || '（无）') + (V.conflictBothSep || ' ｜ ') + (ocrV || '（无）');
        }
        /* 【D6 修复】三路全空才丢行。旧写法只认 `r.value || valueOf`，静态词已命中、
         * 但抓取表里那个字段被合并改名时整行消失（用户看到「配了却不出现」）。 */
        if (!value) continue;
        let tip = '';
        if (conflict) {
          tip = (V.conflictTipOcr || '图片上的值：') + (ocrV || '（无）')
            + '\n' + (V.conflictTipFetch || '页面抓取值：') + (fetchV || '（无）');
          if (policy === 'both') tip += '\n' + (V.conflictTipBoth || '');
        } else if (verdict === 'weak') tip = V.conflictTipWeak || '';
        else if (verdict === 'only-a') tip = V.conflictTipOnlyA || '';
        else if (verdict === 'only-b') tip = V.conflictTipOnlyB || '';
        show.push({
          title: r.title || r.field, value: value, hidden: r.hidden === true,
          verdict: verdict, ocrValue: ocrV, fetchValue: fetchV, tip: tip
        });
        if (r.hidden) hidden++;
      }
      if (!show.length) {
        clearRows();
        table.removeAttribute('data-kh-merge-sig');
        return;
      }
      /* 【2.0.8.7 需求④·闪烁根因③】内容一模一样就**不拆不建**：
       * 旧写法每轮先 `remove()` 再 `insertBefore()`（没变也重排），
       * 而且「显示 N 条」按钮是表的兄弟节点，`remove()` 只摘表 ⇒ 每轮留一颗孤儿按钮。 */
      const sig = show.map((r) => r.title + '\u0001' + r.value + '\u0001' + (r.hidden ? '1' : '0')
        + '\u0001' + r.verdict + '\u0001' + r.ocrValue + '\u0001' + r.tip).join('\u0002');
      if (table.getAttribute('data-kh-merge-sig') === sig) return;
      clearRows();
      table.setAttribute('data-kh-merge-sig', sig);
      const doc = el.ownerDocument || document;
      const body = (table.tBodies && table.tBodies[0]) || table;
      for (let i = 0; i < show.length; i++) {
        const r = show[i];
        const tr = doc.createElement('tr');
        /* 【2.0.8.18 需求①】冲突不再静默：行上标 `data-kh-verdict`（same / fold-ws / fold-width /
         * fold-zero / fold-case / conflict / only-a / only-b / weak），
         * conflict 时给 `title` 把两路原值都摊开。视觉样式属于 P1（本轮只保证"信息不丢"，
         * 不改既有版面；用户没确认配色前不擅自加颜色）。 */
        const conflict = r.verdict === 'conflict';
        tr.className = 'kh-merge-row' + (i === 0 ? ' kh-merge-first' : '')
          + (r.hidden ? ' kh-merge-hidden' : '')
          + (conflict ? ' kh-merge-conflict' : '');
        tr.setAttribute('data-kh-verdict', r.verdict);
        /* 【2.0.8.18 需求②·P1】悬停里永远是两路原值 + 这一档的解释，不随策略裁剪。 */
        if (r.tip) tr.title = r.tip;
        const a = doc.createElement('td');
        a.className = 'kh-table-label';
        a.textContent = r.title;
        const b = doc.createElement('td');
        b.textContent = r.value;
        tr.appendChild(a);
        tr.appendChild(b);
        if (r.hidden) tr.hidden = true;
        body.appendChild(tr);
      }
      if (!hidden) { el.classList.remove('is-merge-open'); return; }
      const more = doc.createElement('button');
      more.type = 'button';
      more.className = 'kh-merge-more';
      more.textContent = KH.OcrCopy.VIEW.mergeMore.replace('{n}', String(hidden));
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        const on = el.classList.toggle('is-merge-open');
        more.textContent = on
          ? KH.OcrCopy.VIEW.mergeLess
          : KH.OcrCopy.VIEW.mergeMore.replace('{n}', String(hidden));
      });
      table.parentNode.insertBefore(more, table.nextSibling);
    },

    /** 只给单张卡补图上的命中框（摘要列展开时用；整页的 applyImgMarks 仍然管浮窗）。 */
    applyImgMarksToEl(el) {
      if (!el) return;
      applyImgMarksTo(el, this.imgItems);
    },

    /** 导出这几条：把笔记原文拼起来放剪贴板（按钮上给 1.2s 回执）。 */
    copyAll() {
      const text = this.items.map((it) => String(it.note == null ? '' : it.note).trim()).filter(Boolean).join('\n\n---\n\n');
      const done = () => {
        if (!this.copyBtnEl) return;
        const old = this.copyBtnEl.textContent;
        this.copyBtnEl.textContent = KH.OcrCopy.VIEW.copied;
        setTimeout(() => { if (this.copyBtnEl) this.copyBtnEl.textContent = old; }, 1200);
      };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
        else {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); } catch (e) { /* 无权限 */ }
          document.body.removeChild(ta);
          done();
        }
      } catch (e) { done(); }
    },

    /** 左缘 60px 内有 fixed/sticky 元素 ⇒ 贴边条自动停右缘（方案 §避让第一条）。 */
    renderContent() {
      if (!this.root) return;
      const perfT0 = perfNow();
      perfCounters.renderContentCalls++;
      /* 计数 = 笔记卡片 + 右键识别的图（那张「截图」卡也是用户眼里的内容，
       * 只有它的时候计数不许是 0 —— 那会让人以为面板里是空的） */
      const count = this.items.length + this.ctxItems().length;
      this.renderFloatContent(count);
      perfAddMs('renderContentMs', 'renderContentMaxMs', perfT0);
    },

    /** 唯一形态：悬窗（2.0.8.1 的左上角卡片，可拖动、可缩放）；收起态是 48px 圆形 FAB。 */
    renderFloatContent(count) {
      if (!this.root) return;

      // 收起态：整块换成圆形 FAB（单击/回车展开；拖动收尾与长按不算，见 startDrag）
      if (this.minimized) {
        this.panelEl = null;
        this.bodyEl = null;
        this.countEl = null;
        /* 【2.0.6.1 需求④】收起态**不再每轮重写 FAB**。
         * 旧写法无条件 `root.innerHTML = …`：整页每次重扫（页面自己动一下就算）都把 FAB 连同监听器
         * 一起换新 —— 用户看到的就是「没操作、没变动，面板也一直在重建闪一下」。FAB 上只有计数与
         * aria 文案会变，计数没变就什么都不用做（元素与监听器原样留用）。
         * `fabCount` 在展开态被重置成 -1（那里整块换了 DOM），所以收回来时必然重建一次。 */
        const fabNow = this.root.querySelector ? this.root.querySelector('.khin-fab') : null;
        if (fabNow && this.fabCount === count) return;
        this.fabCount = count;
        /* FAB 是真按钮（T29 / F4.1）：click 展开（原生 button 的 Enter/空格也派发 click，
         * 键盘通路到此闭合）、pointerdown 交给拖动；计数进 aria-label，📌 与徽标都是装饰。
         * 【台账 #2】双击不再单独绑 —— 它是第二条「展开」通路，与单击等价却是另一处要维护的行为。
         * 文案取自 KH.OcrCopy.VIEW（面板不许自己写这几句中文）。 */
        this.root.innerHTML =
          '<button class="khin-fab" type="button"><span aria-hidden="true">' + ico('note', 16) + '</span>' +
          '<span class="khin-fab-badge" aria-hidden="true">' + count + '</span></button>';
        const fab = this.root.querySelector('.khin-fab');
        const fabLabel = KH.OcrCopy.render(KH.OcrCopy.VIEW.fabLabel, { n: count }) +
          ' · ' + KH.OcrCopy.VIEW.shortcutShiftTip;
        fab.title = fabLabel;
        fab.setAttribute('aria-label', fabLabel);
        /* 需求④：空格留给页面滚动。焦点落在圆形按钮上时，空格不再二次激活展开；
         * 鼠标单击和键盘 Enter 仍可展开；Shift 是另一条不依赖焦点的收起/展开通路。 */
        const blockFabSpace = (e) => {
          if (e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space') { e.preventDefault(); e.stopPropagation(); }
        };
        fab.addEventListener('keydown', blockFabSpace);
        fab.addEventListener('keyup', blockFabSpace);
        /* 展开的唯一通路（FAB click；键盘激活同一条）。 */
        const openPanel = () => {
          this.minimized = false;
          this.renderContent();
          this.applyPosition();
        };
        fab.addEventListener('pointerdown', (e) => {
          this.fabPressAt = Date.now();      // T40：按住时长的起点（键盘不走这里 ⇒ 缺席=放行）
          this.fabHeldMs = 0;                // 清上一次的结算值：新的一次按下不该继承旧时长
          this.dragMoved = false;            // 每次按下先清上一次的拖动标记：拖动若没派发 click，
                                             // 别让它留在 true 上吞掉下一次键盘激活（T40 顺手补）
          this.startDrag(e);
        });
        fab.addEventListener('click', (e) => {
          /* 键盘激活（Enter / 空格）派发的 click 没有指针手势：detail === 0，且前面没有 pointerdown
           * ⇒ 一律放行，并清掉可能残留的手势状态（拖动收尾没派发 click、pointercancel 之后留下的
           * 旧值），否则键盘这一次会被上一次手势的旧状态吞掉。 */
          const keyboard = !e || e.detail === 0;
          if (keyboard) { this.dragMoved = false; this.fabHeldMs = 0; openPanel(); return; }
          if (this.dragMoved) { this.dragMoved = false; this.fabHeldMs = 0; return; }   // 刚才是拖动，不是点
          /* 长按否决（T40）：按住 ≥600ms 且没位移 ⇒ 不当作点击（真机取证：按住约 1 秒松手会误开面板）。
           * 时长由 startDrag 的 pointerup **结算**（T41：计时源必须是指针事件 —— click 的派发延迟
           * 是浏览器行为，触屏抬起后还要等双击/缩放手势判定，拿它当计时源会把快速轻点误判成长按）；
           * 这里只读结算值，缺席（没有 pointerdown）⇒ 0 ⇒ 放行。 */
          const heldMs = this.fabHeldMs;
          this.fabHeldMs = 0;
          if (heldMs >= FAB_LONG_PRESS_MS) return;
          openPanel();
        });
        /* 键盘：原生 <button> 的 Enter 与空格都会派发 click ⇒ 键盘通路到此闭合，
         * 不必再补 keydown（补了会双触发）。 */
        return;
      }

      // 展开态：外壳只创建一次（避免每次命中变化重播入场动画 → 闪烁）
      if (!this.panelEl) {
        this.fabCount = -1;   // 收起态那份 FAB 已被整块换掉（见上面 `this.minimized` 分支的说明）
        /* 题头措辞（含箭头字符）一律取自 KH.OcrCopy.VIEW（F3.4：原来两个题头逐字相同，
         * 读屏听不出展开的是哪一块）；aria-controls 指向受控区。
         * 【2.0.2.15】底部「🖼 图片」分区已删除（右键识别折进主模块那张「截图」卡之后，
         * 它是同一批结果的第二份展示面）。 */
        this.root.innerHTML =
          '<div class="khin-panel">' +
            '<div class="khin-header">' +
              '<span class="khin-header-icon" aria-hidden="true">' + ico('note', 15) + '</span>' +
              '<span class="khin-header-title">' + KH.OcrCopy.VIEW.panelTitle + '</span>' +
              '<span class="khin-header-count">0 条</span>' +
              '<button class="khin-header-btn" data-act="collapse"></button>' +
            '</div>' +
            /* 【2.0.8.4 需求④】页签：笔记 / AI 助手。两块互斥（hidden），共用面板宽度。 */
            '<div class="khin-tabs" role="tablist">' +
              '<button class="khin-tab" type="button" role="tab" data-tab="note"></button>' +
              '<button class="khin-tab" type="button" role="tab" data-tab="ai"></button>' +
            '</div>' +
            '<div class="khin-pane khin-pane-note">' +
              /* 【2.0.14 需求二】分页条（默认关；开着且有 2 页以上才显示）。放在 body 外面，
               * 否则卡片一滚它就跟着滚走。 */
              '<div class="khin-ptabs" role="tablist" hidden></div>' +
              /* 【2.0.22.9 · P1-3】图片识别进度条：只在有图在排队/失败时露出（见 syncOcrProgress） */
              '<div class="khin-ocrprog" hidden></div>' +
              '<div class="khin-body" id="khin-note-body" role="tabpanel"></div>' +
            '</div>' +
            '<div class="khin-ai" hidden></div>' +
            '<div class="khin-sr" role="status" aria-live="polite" aria-atomic="true"></div>' +
          '</div>';
        this.panelEl = this.root.querySelector('.khin-panel');
        /* 【2.0.21.1】拖拽改变的是内联 width，--khin-panel-w 仍停在配置值；
           标签上限等规则还按旧变量算就会溢出。这里把实测宽度回写变量，单一真源跟着面板走。 */
        this.resizeObs?.disconnect();
        if (typeof ResizeObserver !== 'undefined') {
          this.resizeObs = new ResizeObserver((entries) => {
            /* 必须读 border-box：contentRect 已扣掉 padding/border，写回 width 会一格比一格窄，
               实测会把 320px 一路缩到 min-width 200px。 */
            const e = entries[0];
            const box = (e && e.borderBoxSize && (e.borderBoxSize[0] || e.borderBoxSize)) || null;
            const w = Math.round((box && box.inlineSize) || this.panelEl.getBoundingClientRect().width || 0);
            if (w > 0 && Math.abs(w - this._lastPanelW) > 1) {
              this._lastPanelW = w;
              this.root.style.setProperty('--khin-panel-w', w + 'px');
              /* 用户拖动面板宽度后，标题列预算与内容裁切都要按新宽度重算；
                 只改 CSS 变量会让上一次的列宽/单行判定停在旧面板尺寸。 */
              scheduleFit(this.root);
              scheduleClip(this.root);
            }
          });
          this.resizeObs.observe(this.panelEl);
        }
        playEnter(this.panelEl);   // 【2.0.8.14 需求②】入场动画只播这一次
        this.bodyEl = this.root.querySelector('.khin-body');
        this.liveEl = this.root.querySelector('.khin-sr');
        this.ocrProgEl = this.root.querySelector('.khin-ocrprog');
        this.countEl = this.root.querySelector('.khin-header-count');
        this.ptabsEl = this.root.querySelector('.khin-ptabs');
        /* 【2.0.14 需求二】分页页签走事件委托（页签每次重画，逐个绑监听会跟着丢）。 */
        if (this.ptabsEl) {
          this.ptabsEl.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('.khin-ptab') : null;
            if (!btn) return;
            e.stopPropagation();
            this.setNotePage(btn.getAttribute('data-page') || '', true);
          });
          this.ptabsEl.addEventListener('keydown', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('.khin-ptab') : null;
            if (!btn) return;
            const tabs = Array.prototype.slice.call(this.ptabsEl.querySelectorAll('.khin-ptab'));
            const cur = tabs.indexOf(btn);
            if (cur < 0 || !tabs.length) return;
            let next = -1;
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (cur + 1) % tabs.length;
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (cur - 1 + tabs.length) % tabs.length;
            else if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = tabs.length - 1;
            if (next < 0) return;
            e.preventDefault();
            e.stopPropagation();
            this.setNotePage(tabs[next].getAttribute('data-page') || '', true);
          });
          this.ptabsEl.addEventListener('scroll', () => this.syncTabOverflow(), { passive: true });
        }
        const header = this.panelEl.querySelector('.khin-header');
        header.addEventListener('pointerdown', (e) => this.startDrag(e));
        /* 【台账 #2】收起只有一条路径：头部按钮 → 换回 FAB（原来的「双击标题栏」也是收起，已删）。
         * 收起后把焦点递给 FAB：键盘用户按一次 Tab 就能接着展开，不会被留在空壳里。 */
        const collapseBtn = this.panelEl.querySelector('[data-act="collapse"]');
        if (collapseBtn) {
          collapseBtn.title = KH.OcrCopy.VIEW.collapseTip;
          collapseBtn.textContent = KH.OcrCopy.VIEW.collapseBtn;
          collapseBtn.setAttribute('aria-label', KH.OcrCopy.VIEW.collapseBtn);
          collapseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.collapseToFab(true);
          });
        }
        /* 【2.0.8.4 需求④】浮窗也有「笔记 / AI」页签，与贴边摘列是同一份会话。 */
        this.bindTabs(this.panelEl);
      }

      if (this.countEl) this.countEl.textContent = count + ' 条';
      /* 笔记列表整块没有时也要藏（T29 / F6.1）：它带 min-height:60px，空着就是面板顶部
       * 一条 60px 白带（整页只有图片命中时最明显）。[hidden] 的规则与收起态并列写在 CSS 里。
       * 【2.0.2.13】右键识别的那张「截图」卡也住在这一块里 ⇒ 只有它时不能藏（否则点了右键，
       * 主模块整块消失，图只留在底部附属区）。 */
      const ctxN = this.ctxItems().length;
      if (this.bodyEl) this.bodyEl.hidden = !(this.items.length || ctxN);
      this.renderItems();
      /* 命中红框跟着卡片一起重建：卡片是整体换新的，标记必须在这一趟重算（旧框也在这趟摘掉） */
      this.applyImgMarks();
      this.syncOcrProgress();
      /* 【2.0.8.4 需求④】页签/对话面也跟着落（外壳刚建好时必须补这一次） */
      this.syncTab();
    },

    /* =====================【2.0.8.4 需求③】浮窗逐卡收起 =====================
     * 用户原话：「非贴边模式希望新增支持单独收起部分卡片的功能」。
     * 口径：只作用于**浮窗**卡片（摘要列已经有手风琴，不给同一块内容第二套折叠）；
     * 收起 = 正文整块藏起来、标签行留着；状态按 note 文本挂在面板侧，页面刷新后同一张卡保持收起。
     * ======================================================================== */

    /** 这张卡当前是否被单独收起（与 `ignored`/`expandedTags` 同一把钥匙：note 文本）。 */
    isCardCollapsed(item) {
      const key = String(item && item.note == null ? '' : item.note);
      if (this.collapsedNotes.has(key)) return true;
      if (this.expandedNotes && this.expandedNotes.has(key)) return false;
      /* 手动点过的卡优先（上面两行）；没点过就按这张卡对应关键词当前保存的默认态。 */
      return this.isCardDefaultCollapsed(item);
    },

    /** 这张卡当前的**默认态**（配置口径）：由组成它的关键词 noteDefaultCollapsed 决定；
     * 多条规则合成同一张卡时任一为收起即收起（与 head.build 一致）。读不到配置时回退
     * 命中时带进来的 item.cardCollapsed（单测替身 / 老路径）。 */
    isCardDefaultCollapsed(item) {
      const ids = cardKeywordIds(item);
      if (ids.length) {
        const kws = (this.cfg && Array.isArray(this.cfg.keywords)) ? this.cfg.keywords : [];
        let any = false;
        for (const k of kws) {
          if (!k || k.id == null || ids.indexOf(String(k.id).toLowerCase()) < 0) continue;
          any = true;
          if (k.noteDefaultCollapsed === true) return true;
        }
        if (any) return false;
      }
      return !!(item && item.cardCollapsed === true);
    },

    /** 把收起态落到一个具体卡元素上（**就地**更新，不重建 DOM —— 重建会丢滚动与图片解码）。 */
    applyCardCollapsed(el, item) {
      if (!el || !el.classList) return;
      const folded = this.isCardCollapsed(item);
      el.classList.toggle('khin-folded', folded);
      const head = el.firstElementChild;
      const vd = el.querySelector ? el.querySelector('.khin-verdicts') : null;
      if (vd) placeVerdicts(el, head, vd);
      const btn = head ? head.querySelector('.khin-item-fold') : null;
      if (btn) {
        btn.textContent = folded ? '▸' : '▾';
        btn.title = folded ? KH.OcrCopy.VIEW.cardExpand : KH.OcrCopy.VIEW.cardCollapse;
        btn.setAttribute('aria-expanded', folded ? 'false' : 'true');
      }
      const menu = head ? head.querySelector('.khin-default-menu') : null;
      if (menu) {
        const defFolded = this.isCardDefaultCollapsed(item);
        const opts = menu.querySelectorAll('.khin-dm-item');
        for (let i = 0; i < opts.length; i++) {
          const on = (opts[i].getAttribute('data-kh-default-opt') === 'collapsed') === defFolded;
          if (opts[i].classList) opts[i].classList.toggle('is-on', on);
          opts[i].setAttribute('aria-checked', on ? 'true' : 'false');
        }
        const more = head.querySelector('.khin-item-more');
        if (more) more.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
      }
    },

    /** 点一下收起/展开这张卡（只翻标记 + 就地刷这一个元素，绝不走 render()）。 */
    toggleCard(item) {
      const key = String(item && item.note == null ? '' : item.note);
      const next = !this.isCardCollapsed(item);
      if (!this.expandedNotes) this.expandedNotes = new Set();
      if (next) { this.collapsedNotes.add(key); this.expandedNotes.delete(key); }
      else { this.collapsedNotes.delete(key); this.expandedNotes.add(key); }
      const els = this.cardEls || [];
      for (let i = 0; i < els.length; i++) {
        const cur = this.items[i];
        if (cur && String(cur.note == null ? '' : cur.note) === key) this.applyCardCollapsed(els[i], cur);
      }
      /* 折叠时收起该卡的默认态菜单，避免浮在已折叠的卡头下方。 */
      for (let i = 0; i < els.length; i++) {
        const h = els[i] && els[i].firstElementChild;
        const m = h && h.querySelector ? h.querySelector('.khin-default-menu') : null;
        if (m && !m.hidden && typeof m.__close === 'function') m.__close();
      }
    },

    /** 往卡头塞那颗「收起/展开」按钮（新建卡时调用一次）。 */
    addFoldBtn(headEl, item) {
      const doc = document;
      const btn = doc.createElement('button');
      btn.className = 'khin-item-fold';
      btn.type = 'button';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleCard(headEl.__khinCardItem || item);
      });
      headEl.appendChild(btn);
      return btn;
    },

    /** 【2026-12-16 · 用户需求①】默认展开/收起收进卡头 ⋯ 二级菜单：不直接占卡头位置，避免误触；
     * 选任一项即写回关键词配置（setCardDefault），菜单内用单选圆点标出当前默认态。 */
    addDefaultBtn(headEl, item) {
      const doc = headEl.ownerDocument || document;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'khin-item-more';
      btn.textContent = '⋯';
      btn.title = '默认展开 / 默认收起';
      btn.setAttribute('aria-haspopup', 'menu');
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-label', '默认展开或收起设置');
      const menu = doc.createElement('div');
      menu.className = 'khin-default-menu';
      menu.setAttribute('role', 'menu');
      menu.hidden = true;
      menu.__btn = btn;
      const head = doc.createElement('div');
      head.className = 'khin-dm-head';
      head.textContent = '这张卡的默认状态';
      menu.appendChild(head);
      const closeMenu = () => {
        if (menu.hidden) return;
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        const d = menu.__doc;
        if (d && menu.__outside) d.removeEventListener('click', menu.__outside, true);
        if (d && menu.__esc) d.removeEventListener('keydown', menu.__esc, true);
      };
      menu.__close = closeMenu;
      const opts = [
        { want: false, title: '默认展开', desc: '打开页面就显示完整正文' },
        { want: true, title: '默认收起', desc: '打开页面只显示这行抬头' }
      ];
      opts.forEach((o) => {
        const ob = doc.createElement('button');
        ob.type = 'button';
        ob.className = 'khin-dm-item';
        ob.setAttribute('role', 'menuitemradio');
        ob.setAttribute('aria-checked', 'false');
        ob.setAttribute('data-kh-default-opt', o.want ? 'collapsed' : 'expanded');
        const radio = doc.createElement('span');
        radio.className = 'khin-dm-radio';
        const txt = doc.createElement('span');
        txt.className = 'khin-dm-text';
        const tt = doc.createElement('span');
        tt.className = 'khin-dm-title';
        tt.textContent = o.title;
        const dd = doc.createElement('span');
        dd.className = 'khin-dm-desc';
        dd.textContent = o.desc;
        txt.appendChild(tt);
        txt.appendChild(dd);
        ob.appendChild(radio);
        ob.appendChild(txt);
        ob.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (ob.disabled) return;
          const cur = headEl.__khinCardItem || item;
          closeMenu();
          ob.disabled = true;
          Promise.resolve(this.setCardDefault(cur, o.want)).then(() => {
            ob.disabled = false;
          }, () => { ob.disabled = false; });
        });
        menu.appendChild(ob);
      });
      const foot = doc.createElement('div');
      foot.className = 'khin-dm-foot';
      foot.textContent = '写入关键词配置，只改默认值';
      menu.appendChild(foot);
      const place = () => {
        const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
        const vw = (win && win.innerWidth) || 1024;
        const vh = (win && win.innerHeight) || 768;
        let r = { left: 0, right: 8, top: 0, bottom: 8 };
        try { r = btn.getBoundingClientRect(); } catch (e) { /* 测试替身无布局 */ }
        const w = 174;
        const h = menu.offsetHeight || 0;
        let left = Math.round((r.right || 8) - w);
        left = Math.max(8, Math.min(left, vw - w - 8));
        let top = Math.round((r.bottom || 8) + 4);
        if (h && top + h > vh - 8) top = Math.max(8, Math.round((r.top || 0) - h - 4));
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
      };
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!menu.hidden) { closeMenu(); return; }
        try {
          const rn = headEl.getRootNode ? headEl.getRootNode() : doc;
          const others = rn && rn.querySelectorAll ? rn.querySelectorAll('.khin-default-menu') : [];
          for (let i = 0; i < others.length; i++) {
            const m = others[i];
            if (m !== menu && !m.hidden && typeof m.__close === 'function') m.__close();
          }
        } catch (err) { /* 关闭旧菜单失败不影响当前菜单 */ }
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        menu.__doc = doc;
        menu.__outside = (ev) => {
          if (menu.hidden) return;
          const t = ev.target;
          if (t === btn || (menu.contains && menu.contains(t))) return;
          closeMenu();
        };
        menu.__esc = (ev) => {
          if (ev.key !== 'Escape') return;
          ev.stopPropagation();
          closeMenu();
          if (btn.focus) btn.focus();
        };
        doc.addEventListener('click', menu.__outside, true);
        doc.addEventListener('keydown', menu.__esc, true);
        place();
        place();
      });
      headEl.appendChild(btn);
      headEl.appendChild(menu);
      return btn;
    },

    /** 卡片抬头整块可点：标题/标签/空白处都切换展开收起；✕、默认态菜单、置顶手柄、
     * 命中词块与“更多”下拉各有自己的动作，不触发折叠。正文（表格/图片/子模块/链接/复制）
     * 一律不参与折叠 —— 收起态下也不靠点正文来展开，统一走抬头。 */
    bindCardHead(el, headEl, item) {
      headEl.addEventListener('click', (e) => {
        for (let cur = e.target; cur && cur !== headEl; cur = cur.parentNode) {
          if (cur.nodeType !== 1 || !cur.classList) continue;
          if (cur.classList.contains('khin-item-close') || cur.classList.contains('khin-item-more') ||
              cur.classList.contains('khin-item-fold') || cur.classList.contains('khin-pin-grip') ||
              cur.classList.contains('khin-tag-item') || cur.classList.contains('khin-default-menu') ||
              cur.classList.contains('khin-dm-item') || cur.classList.contains('khin-risk-flag') ||
              (cur.getAttribute && cur.getAttribute('data-kh-tag-title'))) return;
        }
        this.toggleCard(headEl.__khinCardItem || item);
      });
    },

    /** 把这张卡的默认收起/展开写回组成它的全部关键词（一张卡只认一份默认态；
     * 多条规则合成同卡时若只改一个，另一条仍会把它拉回收起）。保存成功后同步本地配置、
     * 清掉该卡的手动临时覆盖并就地刷新显示。 */
    async setCardDefault(item, collapsed) {
      const ids = cardKeywordIds(item);
      const want = collapsed === true;
      if (!ids.length) return false;
      const idSet = new Set(ids);
      const kws = (this.cfg && Array.isArray(this.cfg.keywords)) ? this.cfg.keywords : [];
      const targets = [];
      for (const k of kws) {
        if (k && k.id != null && idSet.has(String(k.id).toLowerCase())) targets.push(k.id);
      }
      if (!targets.length) return false;
      const store = (typeof KH !== 'undefined' && KH && KH.Store) || null;
      if (!store || typeof store.patchKeywords !== 'function') return false;
      const key = String(item && item.note == null ? '' : item.note);
      if (!this._defaultSaving) this._defaultSaving = new Set();
      if (this._defaultSaving.has(key)) return false;
      this._defaultSaving.add(key);
      let ok = false;
      try {
        await store.patchKeywords(targets, () => ({ noteDefaultCollapsed: want }));
        ok = true;
      } catch (e) {
        ok = false;
      } finally {
        this._defaultSaving.delete(key);
      }
      if (!ok) return false;
      /* 本地配置对象立即对齐（storage.onChanged → applyConfig 的整页刷新稍后才到）。 */
      for (const k of kws) {
        if (k && k.id != null && idSet.has(String(k.id).toLowerCase())) k.noteDefaultCollapsed = want;
      }
      const touched = new Set();
      for (const cur of this.items || []) {
        if (!cur) continue;
        const cids = cardKeywordIds(cur);
        if (!cids.some((id) => idSet.has(id))) continue;
        const ck = String(cur.note == null ? '' : cur.note);
        touched.add(ck);
        this.collapsedNotes.delete(ck);
        if (this.expandedNotes) this.expandedNotes.delete(ck);
        cur.cardCollapsed = want;
      }
      const els = this.cardEls || [];
      for (let i = 0; i < els.length; i++) {
        const cur = this.items[i];
        if (cur && touched.has(String(cur.note == null ? '' : cur.note))) this.applyCardCollapsed(els[i], cur);
      }
      if (this.liveEl) {
        this.liveEl.textContent = want ? KH.OcrCopy.VIEW.cardDefaultSavedCollapse : KH.OcrCopy.VIEW.cardDefaultSavedExpand;
      }
      return true;
    },

    /* 【2026-12-15 · 用户需求①④】收起 / 展开的唯一面板级实现：
     * 头部按钮调用时把焦点交给 FAB；全局 Shift 调用时不动焦点、不抢页面输入。 */
    collapseToFab(focusFab) {
      if (!this.root) return false;
      const aiInput = this.aiEl && this.aiEl.querySelector('.khin-chat-in');
      if (aiInput) this.aiDraftText = aiInput.value;
      const aiList = this.aiEl && this.aiEl.querySelector('.khin-chat-list');
      if (aiList) this.aiScrollTop = aiList.scrollTop;
      this.minimized = true;
      this.renderContent();
      this.applyPosition();
      const fab = this.root && this.root.querySelector('.khin-fab');
      if (focusFab && fab && fab.focus) { try { fab.focus({ preventScroll: true }); } catch (err) { /* 老内核 */ } }
      return true;
    },

    expandFromFab() {
      if (!this.root) return false;
      this.minimized = false;
      this.renderContent();
      this.applyPosition();
      return true;
    },

    /** 单独按一下 Shift：面板在窗口里就收起/展开；从没出现过则不凭空造壳。 */
    toggleByShiftShortcut() {
      if (!this.root || !this.host) return false;
      return this.minimized ? this.expandFromFab() : this.collapseToFab(false);
    },

    /* =====================【2.0.8.4 需求④】AI 对话助手 =====================
     * 一个模块、两种形态共用：贴边摘列与浮窗都用同一套「笔记 / AI」页签，对话存在 `aiMsgs` 里，
     * 切形态只重建界面、不丢会话。
     * 口径：**纯自由对话** —— 只发用户自己打的话（用户 2026-11-03 拍板，不带页面标题/URL/笔记内容）。
     * 请求走后台（`KH.MSG.AI_CHAT`）：内容脚本里的 fetch 按**页面来源**走 CORS，直连各家 API 会失败；
     * 后台是扩展来源 + host_permissions，才发得出去（实现见 `background/ai.js`）。
     * ====================================================================== */

    /** 页签绑定（每个壳建好时挂一次；元素随壳重建，所以不存在监听器叠加）。 */
    bindTabs(scope) {
      if (!scope || !scope.querySelectorAll) return;
      const V = KH.OcrCopy.VIEW;
      const tabs = scope.querySelectorAll('.khin-tab');
      for (let i = 0; i < tabs.length; i++) {
        const b = tabs[i];
        const name = b.getAttribute('data-tab') === 'ai' ? 'ai' : 'note';
        b.textContent = name === 'ai' ? V.tabAi : V.tabNote;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this.setTab(name);
        });
      }
    },

    /** 切页签（'note' | 'ai'）。切换只翻显隐与重画对话，不动笔记卡片。 */
    setTab(tab) {
      this.tab = (tab === 'ai') ? 'ai' : 'note';
      this.syncTab();
    },

    /** 把页签状态落到当前壳：笔记面板与 AI 面板互斥显示。 */
    syncTab() {
      if (!this.root) return;
      const aiOn = this.tab === 'ai';
      const tabs = this.root.querySelectorAll('.khin-tab');
      for (let i = 0; i < tabs.length; i++) {
        const on = tabs[i].getAttribute('data-tab') === (aiOn ? 'ai' : 'note');
        tabs[i].classList.toggle('is-on', on);
        tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
      }
      const pane = this.root.querySelector('.khin-pane-note');
      const box = this.root.querySelector('.khin-ai');
      if (pane) pane.hidden = aiOn;
      if (box) {
        box.hidden = !aiOn;
        if (aiOn) this.renderAiBox(box);
      }
      if (!aiOn) { this.aiEl = null; this.aiListEl = null; }
    },

    /** 【2.0.16.4 · 用户 m19483】只剩一条通路：太极AI（后台直连站点，不开标签页）。
     * 老的两条（web = DeepSeek 网页对话、api = OpenAI 兼容接口）已整条删除，这里恒回 'taiji'。 */
    aiMode() {
      return 'taiji';
    },

    /** 能不能发：只看有没有在设置里关掉 AI 助手（登录态由站点保证，没登录会在首问时如实报错）。 */
    aiReady() {
      const ai = (this.cfg && this.cfg.ai) || {};
      return ai.enabled !== false;
    },

    /**
     * 长连接（流式回包）：网页版是边生成边出字，`sendMessage` 的一问一答接不住。
     * 连不上就退化成"没有连接"，发送时如实报错，不假装成功。
     */
    ensureAiPort() {
      if (this.aiPort) return this.aiPort;
      try {
        if (!chrome || !chrome.runtime || typeof chrome.runtime.connect !== 'function') return null;
        const port = chrome.runtime.connect({ name: KH.needMsg('AI_PORT') });
        this.aiPort = port;
        port.onMessage.addListener((m) => this.onAiMessage(m));
        port.onDisconnect.addListener(() => {
          void (chrome.runtime && chrome.runtime.lastError);
          this.aiPort = null;
          if (this.aiBusy) {
            this.aiBusy = false;
            const last = this.aiMsgs[this.aiMsgs.length - 1];
            if (last && last.role === 'assistant' && last.streaming) { last.streaming = false; last.role = 'error'; last.text = last.text || '连接断开了（后台被回收？重开面板再试）'; }
            this.renderAiList();
          }
        });
        return port;
      } catch (e) {
        this.aiPort = null;
        return null;
      }
    },

    /** 后台推过来的三件事：增量 / 完成 / 出错。 */
    onAiMessage(m) {
      if (!m || !m.type) return;
      const last = this.aiMsgs[this.aiMsgs.length - 1];
      if (m.type === 'chunk') {
        if (last && last.role === 'assistant') { last.text = String(m.text == null ? '' : m.text); this.paintAiTail(last.text); }
        return;
      }
      if (m.type === 'done') {
        this.aiBusy = false;
        this.aiStopRequested = false;
        if (last && last.role === 'assistant') {
          last.text = String(m.text || last.text || '');
          last.streaming = false;
        } else {
          this.aiMsgs.push({ role: 'assistant', text: String(m.text || '') });
        }
        this.renderAiList();
        return;
      }
      /* 换模型成功回执：把下拉与本地状态对齐（别的标签页换过也能跟手） */
      if (m.type === 'model') {
        if (m.ok) {
          this.aiModel = String(m.model || '');
          const box = this.aiEl;
          const sel = box && box.querySelector('[data-act="ai-model"]');
          if (sel && this.aiModel && !sel.value) sel.value = this.aiModel;
        }
        return;
      }
      if (m.type === 'error') {
        this.aiBusy = false;
        this.aiStopRequested = false;
        /* 【2.0.21.1】用户主动停止不是故障：保留已生成的那半段文本，只把光标收掉。 */
        if (m.stopped) {
          if (last && last.role === 'assistant') {
            last.streaming = false;
            if (!String(last.text || '').trim()) last.text = '（已停止）';
          }
          this.renderAiList();
          return;
        }
        if (last && last.role === 'assistant' && last.streaming) this.aiMsgs.pop();
        this.aiMsgs.push({ role: 'error', text: String(m.error || '请求失败'), needLogin: !!m.needLogin });
        this.renderAiList();
      }
    },

    /** 建/刷对话面（容器只建一次，之后只重画消息列表 —— 重建会把正在输入的内容清掉）。 */
    renderAiBox(box) {
      if (!box) return;
      const V = KH.OcrCopy.VIEW;
      const doc = document;
      this.aiEl = box;
      if (box.getAttribute('data-kh-built') !== '1') {
        box.setAttribute('data-kh-built', '1');
        box.innerHTML =
          '<div class="khin-chat">' +
            '<div class="khin-chat-head">' +
              '<span class="khin-chat-dot"></span>' +
              '<span class="khin-chat-mode"></span>' +
              '<button class="khin-chat-btn" type="button" data-act="ai-clear"></button>' +
            '</div>' +
            '<div class="khin-chat-bar">' +
              '<span class="khin-chat-barlbl"></span>' +
              '<select class="khin-chat-model" data-act="ai-model" aria-label="换模型"></select>' +
            '</div>' +
            '<div class="khin-chat-list" role="log" aria-live="polite"></div>' +
            '<div class="khin-chat-form">' +
              '<div class="khin-chat-att">' +
                '<button class="khin-chat-btn khin-chat-web" type="button" data-act="ai-web"></button>' +
                '<button class="khin-chat-btn" type="button" data-act="ai-img"></button>' +
                '<input class="khin-chat-file" type="file" accept="image/*" multiple hidden>' +
                '<span class="khin-chat-chips"></span>' +
              '</div>' +
              '<div class="khin-chat-line">' +
                '<textarea class="khin-chat-in" rows="1"></textarea>' +
                '<button class="khin-chat-send" type="button" data-act="ai-send" aria-label="发送">↑</button>' +
              '</div>' +
            '</div>' +
          '</div>';
        const input = box.querySelector('.khin-chat-in');
        input.placeholder = V.aiPlaceholder;
        input.setAttribute('aria-label', V.aiPlaceholder);
        input.addEventListener('input', () => {
          input.style.height = 'auto';
          input.style.height = Math.min(96, Math.max(34, input.scrollHeight)) + 'px';
        });
        box.querySelector('[data-act="ai-send"]').addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.aiBusy) this.stopAi(); else this.sendAi();
        });
        const clear = box.querySelector('[data-act="ai-clear"]');
        clear.textContent = V.aiClear;
        clear.title = V.aiClearTip || '';
        clear.addEventListener('click', (e) => {
          e.stopPropagation();
          /* 【2.0.21.1】清空不可撤销：第一下只改成「再点一次清空」，3 秒内再点才真清。 */
          if (!this.aiClearArmed) {
            this.aiClearArmed = true;
            clear.textContent = V.aiClearConfirm || '再点一次清空';
            clear.classList.add('is-armed');
            this.aiClearTimer = setTimeout(() => {
              this.aiClearArmed = false;
              clear.textContent = V.aiClear;
              clear.classList.remove('is-armed');
            }, 3000);
            return;
          }
          this.aiClearArmed = false;
          if (this.aiClearTimer) { clearTimeout(this.aiClearTimer); this.aiClearTimer = null; }
          clear.textContent = V.aiClear;
          clear.classList.remove('is-armed');
          this.aiMsgs = [];
          this.renderAiList();
          /* 【2.0.18.3 · m28516】后台按标签页复用站点会话，所以「清理」只要通知后台清掉本页那条。 */
          if (this.aiPort) {
            try { this.aiPort.postMessage({ action: 'new' }); } catch (e) { /* 连接断了，下一次发送会重连 */ }
          }
        });
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.sendAi(); }
        });
        /* 【2.0.18 · m24086】模型下拉：直接放在对话窗顶部（用户口径「不用每次去设置页」） */
        const sel = box.querySelector('[data-act="ai-model"]');
        const barLbl = box.querySelector('.khin-chat-barlbl');
        if (barLbl) barLbl.textContent = V.aiModelLabel || '模型';
        if (sel) {
          sel.title = V.aiModelTip || '';
          sel.addEventListener('change', (e) => {
            e.stopPropagation();
            this.setAiModel(sel.value);
          });
        }
        /* 【2.0.18 · m24077】联网搜索开关：交给站点自己的 webSearch（不是本地抓取） */
        const web = box.querySelector('[data-act="ai-web"]');
        if (web) {
          web.textContent = V.aiWebSearch || '联网';
          web.title = V.aiWebSearchTip || '';
          web.addEventListener('click', (e) => {
            e.stopPropagation();
            this.aiWeb = !this.aiWeb;
            this.syncAiAtt();
          });
        }
        /* 【2.0.18 · m24105】发图：选中的图标/截图按 dataURL 随消息一起发（查「是不是蹭知名应用」） */
        const imgBtn = box.querySelector('[data-act="ai-img"]');
        const fileInput = box.querySelector('.khin-chat-file');
        if (imgBtn && fileInput) {
          imgBtn.textContent = V.aiAddImage || '+ 图片';
          imgBtn.title = V.aiAddImageTip || '';
          imgBtn.addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
          fileInput.addEventListener('change', () => {
            const files = Array.prototype.slice.call(fileInput.files || []);
            fileInput.value = '';
            this.addAiFiles(files);
          });
        }
        /* 【2.0.17.2 · m24684】粘贴/拖放直接收图：用户口径「从本地导入太麻烦了」。 */
        const grabFiles = (dt) => {
          const out = [];
          if (!dt) return out;
          const items = dt.items ? Array.prototype.slice.call(dt.items) : [];
          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (it && it.kind === 'file' && /^image\//i.test(it.type || '')) {
              const f = it.getAsFile ? it.getAsFile() : null;
              if (f) out.push(f);
            }
          }
          if (!out.length && dt.files) out.push.apply(out, Array.prototype.slice.call(dt.files));
          return out;
        };
        const onPaste = (e) => {
          const files = grabFiles(e.clipboardData);
          if (!files.length) return;
          e.preventDefault();
          e.stopPropagation();
          this.addAiFiles(files);
        };
        input.addEventListener('paste', onPaste);
        box.addEventListener('paste', onPaste);
        box.addEventListener('dragover', (e) => {
          if (!grabFiles(e.dataTransfer).length) return;
          e.preventDefault();
          e.stopPropagation();
        });
        box.addEventListener('drop', (e) => {
          const files = grabFiles(e.dataTransfer);
          if (!files.length) return;
          e.preventDefault();
          e.stopPropagation();
          this.addAiFiles(files);
        });
        this.loadAiModels();
        this.syncAiAtt();
      }
      /* 【2.0.21.1】收起会把整块面板换掉：输入框文字只活在 DOM 里，
         重建后要把它和附件区一起接回来，否则用户打了一半的话直接没了。 */
      const draftInput = box.querySelector('.khin-chat-in');
      if (draftInput && this.aiDraftText != null) {
        draftInput.value = this.aiDraftText;
        this.aiDraftText = null;
        draftInput.style.height = 'auto';
        draftInput.style.height = Math.min(96, Math.max(34, draftInput.scrollHeight)) + 'px';
      }
      this.syncAiHead();
      this.renderAiList();
      const chatList = box.querySelector('.khin-chat-list');
      if (chatList && this.aiScrollTop != null) {
        chatList.scrollTop = this.aiScrollTop;
        this.aiScrollTop = null;
      }
    },

    /** 顶部状态带：模式名 + 忙/闲小圆点（忙时呼吸）。 */
    syncAiHead() {
      const box = this.aiEl;
      if (!box) return;
      const V = KH.OcrCopy.VIEW;
      const modeEl = box.querySelector('.khin-chat-mode');
      const dot = box.querySelector('.khin-chat-dot');
      const ready = this.aiReady();
      if (modeEl) {
        /* 【2.0.16.4】只有太极AI：状态带就一行字 + 一句说明。登录态客户端无从判断，
         * 所以不写「未配置」，交给首问的报错说清楚。 */
        modeEl.textContent = ready ? V.aiModeTaiji : (V.aiModeTaiji + ' · ' + V.aiNotReady);
        modeEl.title = V.aiModeTaijiTip;
      }
      if (dot) {
        dot.classList.toggle('is-busy', !!this.aiBusy);
        dot.classList.toggle('is-off', !ready);
      }
      const send = box.querySelector('[data-act="ai-send"]');
      if (send) {
        /* 【2.0.21.1】同一个位置两态：空闲发「↑」；生成中变「■」，点它就是停止。
           原来忙时 send.disabled=true —— 用户唯一的出路是等，长回复只能干瞪眼。 */
        const busy = !!this.aiBusy;
        send.disabled = !ready && !busy;
        send.classList.toggle('is-stop', busy);
        send.textContent = busy ? (this.aiStopRequested ? '…' : '■') : '↑';
        send.setAttribute('aria-label', busy ? (this.aiStopRequested ? '正在停止' : '停止生成') : '发送');
        send.title = busy ? '停止生成' : '发送';
      }
    },

    /* ---------------- 面板内换模型 / 联网搜索 / 发图（2.0.18 · m24086/m24077/m24105） ---------------- */

    /** 拉一次站点的模型清单填进对话窗顶部下拉；失败就留空并给提示，不挡发消息。 */
    loadAiModels() {
      const box = this.aiEl;
      if (!box) return;
      const sel = box.querySelector('[data-act="ai-model"]');
      if (!sel) return;
      const V = KH.OcrCopy.VIEW;
      sel.innerHTML = '';
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = V.aiModelLoading || '模型…';
      sel.appendChild(opt0);
      const done = (list) => {
        sel.innerHTML = '';
        if (!Array.isArray(list) || !list.length) {
          const o = document.createElement('option');
          o.value = '';
          o.textContent = V.aiModelNone || '没有模型';
          sel.appendChild(o);
          return;
        }
        this.aiModels = list;
        const cfgModel = String((((this.cfg || {}).ai || {}).taiji || {}).model || '');
        for (const m of list) {
          const o = document.createElement('option');
          o.value = String(m.id || '');
          /* 【2.0.17.2 · m24684】标出能看图的模型：站点只对这些模型开放发图，选错会被后端拒。 */
          o.textContent = String(m.name || m.id || '') + (m.img ? ' · 可看图' : '');
          sel.appendChild(o);
        }
        const pick = cfgModel || this.aiModel || String(list[0].id || '');
        if (pick) sel.value = pick;
        this.aiModel = sel.value;
      };
      try {
        if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) throw new Error('no runtime');
        const type = KH.needMsg('AI_TAIJI_MODELS');
        chrome.runtime.sendMessage({ type: type }, (res) => {
          void (chrome.runtime && chrome.runtime.lastError);
          if (res && res.ok && Array.isArray(res.models)) done(res.models);
          else done([]);
        });
      } catch (e) { done([]); }
    },

    /** 面板里选中模型：立刻写配置（后台），下次发消息就用它。 */
    setAiModel(model) {
      const want = String(model || '').trim();
      this.aiModel = want;
      const port = this.ensureAiPort();
      if (!port) return;
      try { port.postMessage({ action: 'setModel', model: want }); }
      catch (e) { /* 后台不在就下次再说 */ }
      /* 下拉本身就是反馈：不发 toast，面板里没有提示层（不引第二套提示 UI） */
    },

    /** 把用户选的图片读成 dataURL 挂在待发列表里（站点收 dataURL，不是裸 base64）。 */
    addAiFiles(files) {
      const V = KH.OcrCopy.VIEW;
      /* 站点上限 3 张（模板 mFileCount 默认 3），多发会被后端拒。 */
      const limit = 3;
      const room = limit - this.aiFiles.length;
      if (room <= 0) return;
      const list = files.slice(0, room);
      for (const f of list) {
        if (!f || !/^image\//i.test(f.type || '')) continue;
        if (f.size > 5 * 1024 * 1024) continue;
        const item = { name: f.name || ('image-' + Date.now() + '.png'), data: '' };
        this.aiFiles.push(item);
        try {
          const fr = new FileReader();
          fr.onload = () => {
            item.data = String(fr.result || '');
            this.syncAiAtt();
          };
          fr.readAsDataURL(f);
        } catch (e) { this.aiFiles = this.aiFiles.filter(x => x !== item); }
      }
      this.syncAiAtt();
    },

    /** 附件条 + 联网开关的视觉同步（图片还没读完时显示「读取中」）。 */
    syncAiAtt() {
      const box = this.aiEl;
      if (!box) return;
      const V = KH.OcrCopy.VIEW;
      const web = box.querySelector('[data-act="ai-web"]');
      if (web) {
        web.classList.toggle('is-on', !!this.aiWeb);
        web.setAttribute('aria-pressed', this.aiWeb ? 'true' : 'false');
        web.textContent = (this.aiWeb ? (V.aiWebOn || '已联网') : (V.aiWebSearch || '联网'));
      }
      const chips = box.querySelector('.khin-chat-chips');
      if (!chips) return;
      chips.innerHTML = '';
      /* 【2.0.18】用 HTML 字符串拼（高亮铁律禁止造 span 节点）；点 × 走 chips 上的委托 */
      chips.innerHTML = this.aiFiles.map((f, i) =>
        '<span class="khin-chat-chip">' +
          '<span class="khin-chat-chip-t">' + escText((f.data ? '' : '…') + String(f.name || '图片')) + '</span>' +
          '<button type="button" class="khin-chat-chip-x" data-ai-file="' + i + '" title="' +
            escText(V.aiDropImage || '移除这张图') + '">×</button>' +
        '</span>'
      ).join('');
      chips.onclick = (e) => {
        const b = e.target && e.target.closest ? e.target.closest('.khin-chat-chip-x') : null;
        if (!b) return;
        e.stopPropagation();
        const idx = parseInt(b.getAttribute('data-ai-file'), 10);
        if (!(idx >= 0)) return;
        this.aiFiles.splice(idx, 1);
        this.syncAiAtt();
      };
    },

    /** 一行消息（用户 / 助手 / 错误），气泡 + 小头像；助手行带复制。 */
    buildAiRow(m) {
      const V = KH.OcrCopy.VIEW;
      const doc = document;
      const isMe = m.role === 'user';
      const isErr = m.role === 'error';
      const row = doc.createElement('div');
      row.className = 'khin-chat-row ' + (isMe ? 'is-me' : (isErr ? 'is-err' : 'is-bot'));
      const av = doc.createElement('span');
      av.className = 'khin-chat-av';
      av.textContent = isMe ? V.aiAvMe : (isErr ? '!' : 'AI');
      row.appendChild(av);
      const wrap = doc.createElement('div');
      wrap.style.minWidth = '0';
      const bubble = doc.createElement('div');
      bubble.className = 'khin-chat-bubble';
      const textEl = doc.createElement('span');
      textEl.className = 'khin-chat-text';
      /* 模型回包是**外来文本**，一律 textContent 落地，绝不按 HTML/Markdown 解析。 */
      textEl.textContent = String(m.text == null ? '' : m.text);
      bubble.appendChild(textEl);
      /* 【2.0.20.2 · 用户 m16306】把图片直接显示在气泡里：用户发的图按原样缩略，
       * 助手回包里认得出的图片地址也渲染出来（文字仍是纯文本，不解析 HTML）。 */
      const pics = isMe ? (Array.isArray(m.imgs) ? m.imgs : []) : imgUrlsOf(m.text);
      if (pics.length) {
        const strip = doc.createElement('div');
        strip.className = 'khin-chat-imgs';
        for (let pi = 0; pi < pics.length; pi++) {
          const im = doc.createElement('img');
          im.className = 'khin-chat-img';
          im.setAttribute('alt', '');
          im.setAttribute('referrerpolicy', 'no-referrer');
          im.src = String(pics[pi] || '');
          strip.appendChild(im);
        }
        bubble.appendChild(strip);
      }
      if (m.streaming) {
        const caret = doc.createElement('span');
        caret.className = 'khin-chat-caret';
        bubble.appendChild(caret);
      }
      wrap.appendChild(bubble);
      if (!isMe && !m.streaming && String(m.text || '').trim()) {
        const tools = doc.createElement('div');
        tools.className = 'khin-chat-tools';
        const copy = doc.createElement('button');
        copy.className = 'khin-chat-link';
        copy.type = 'button';
        copy.textContent = V.aiCopy;
        copy.addEventListener('click', (e) => {
          e.stopPropagation();
          const ok = this.copyAiText(String(m.text || ''));
          /* 【2.0.21.1】复制是"看不见的动作"：给按钮自己一个短暂回执，避免用户连点。 */
          copy.textContent = ok ? (V.aiCopied || '已复制') : (V.aiCopyFail || '复制失败');
          copy.disabled = true;
          setTimeout(() => {
            if (!copy.isConnected) return;
            copy.textContent = V.aiCopy;
            copy.disabled = false;
          }, 1200);
        });
        tools.appendChild(copy);
        wrap.appendChild(tools);
      }
      if (isErr && m.needLogin) {
        const tools = doc.createElement('div');
        tools.className = 'khin-chat-tools';
        const go = doc.createElement('button');
        go.className = 'khin-chat-link';
        go.type = 'button';
        /* 【2.0.16.4】只剩太极AI：登录在设置页（密码只在登录时用一次、不落盘），这里只给一个按钮指过去。 */
        go.textContent = V.aiOpenOptions;
        go.addEventListener('click', (e) => { e.stopPropagation(); this.openAiOptions(); });
        tools.appendChild(go);
        wrap.appendChild(tools);
      }
      row.appendChild(wrap);
      return row;
    },

    /** 只重画消息列表（发送 / 回包 / 清空都走这里）。 */
    renderAiList() {
      const box = this.aiEl;
      if (!box) return;
      const list = box.querySelector('.khin-chat-list');
      if (!list) return;
      this.aiListEl = list;
      const V = KH.OcrCopy.VIEW;
      const doc = document;
      const keepBottom = (list.scrollHeight - list.scrollTop - list.clientHeight) < 40;
      list.innerHTML = '';
      const ready = this.aiReady();
      if (!this.aiMsgs.length && !this.aiBusy) {
        const empty = doc.createElement('div');
        empty.className = 'khin-chat-empty';
        /* 【2.0.18 · m24795】空态分两层：一句邀请 + 一句说明；说明点名「联网已默认开」「图片能粘贴」，
         * 省得用户去猜那两个按钮是干什么的。 */
        const head = doc.createElement('div');
        head.className = 'khin-chat-empty-h';
        head.textContent = ready ? (V.aiEmptyHead || '问一句，或者发张图') : V.aiNeedKey;
        empty.appendChild(head);
        const tip = doc.createElement('div');
        tip.innerHTML = '';
        if (ready) {
          tip.textContent = V.aiEmptyHint || V.aiEmpty;
          empty.appendChild(tip);
        }
        if (ready) {
          const quick = doc.createElement('div');
          quick.className = 'khin-chat-quick';
          const seeds = [V.aiSeed1, V.aiSeed2, V.aiSeed3];
          for (let i = 0; i < seeds.length; i++) {
            if (!seeds[i]) continue;
            const b = doc.createElement('button');
            b.type = 'button';
            b.textContent = seeds[i];
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const input = this.aiEl && this.aiEl.querySelector('.khin-chat-in');
              if (input) { input.value = seeds[i]; input.focus(); }
            });
            quick.appendChild(b);
          }
          empty.appendChild(quick);
        } else {
          const go = doc.createElement('button');
          go.className = 'khin-chat-btn';
          go.type = 'button';
          go.textContent = V.aiOpenOptions;
          go.addEventListener('click', (e) => { e.stopPropagation(); this.openAiOptions(); });
          empty.appendChild(go);
        }
        list.appendChild(empty);
        this.syncAiHead();
        return;
      }
      for (let i = 0; i < this.aiMsgs.length; i++) list.appendChild(this.buildAiRow(this.aiMsgs[i] || {}));
      this.syncAiHead();
      list.scrollTop = keepBottom ? list.scrollHeight : list.scrollTop;
    },

    /** 流式增量只改最后一条气泡的文字（不重建列表 —— 高频重建会闪）。 */
    paintAiTail(text) {
      const list = this.aiListEl;
      if (!list) return;
      const rows = list.querySelectorAll('.khin-chat-row.is-bot');
      const row = rows[rows.length - 1];
      if (!row) return;
      const el = row.querySelector('.khin-chat-bubble .khin-chat-text');
      if (el) el.textContent = String(text == null ? '' : text);
      const nearBottom = (list.scrollHeight - list.scrollTop - list.clientHeight) < 40;
      if (nearBottom) list.scrollTop = list.scrollHeight;
    },

    /** 复制一段回复（剪贴板在内容脚本里走 execCommand 最稳，异步 API 需要用户手势）。 */
    copyAiText(text) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok !== false;
      } catch (e) { return false; }
    },

    /** 打开设置页（内容脚本不能稳定地直接开，统一交给后台）。 */
    openAiOptions() {
      try {
        const type = (KH.MSG && KH.MSG.AI_OPEN_OPTIONS) || '';
        if (!type || !chrome || !chrome.runtime || !chrome.runtime.sendMessage) return;
        chrome.runtime.sendMessage({ type: type }, () => { void (chrome.runtime && chrome.runtime.lastError); });
      } catch (e) { /* 老内核 / 扩展上下文已失效：静默 */ }
    },

    /** 【2.0.21.1】停止本轮生成：通知后台 abort 当前 fetch；等后台回 stopped 再收光标。 */
    stopAi() {
      if (!this.aiBusy) return;
      this.aiStopRequested = true;
      this.syncAiHead();
      try { if (this.aiPort) this.aiPort.postMessage({ action: 'stop' }); } catch (e) { /* 连接已断，走下面兜底 */ }
      /* 后台可能已被回收，stop 消息没人接：4 秒后自己收尾，别让按钮永远停在「停止中」。 */
      setTimeout(() => {
        if (!this.aiStopRequested || !this.aiBusy) return;
        this.aiBusy = false;
        this.aiStopRequested = false;
        const last = this.aiMsgs[this.aiMsgs.length - 1];
        if (last && last.role === 'assistant' && last.streaming) {
          last.streaming = false;
          if (!String(last.text || '').trim()) last.text = '（已停止）';
        }
        this.renderAiList();
      }, 4000);
    },

    /** 发一条：请求交给后台（长连接 → KhAi.chat → 太极AI 站点）。 */
    sendAi() {
      const box = this.aiEl;
      if (!box || this.aiBusy) return;
      const input = box.querySelector('.khin-chat-in');
      const text = String((input && input.value) || '').trim();
      /* 【2.0.18 · m24105】允许「只有图、没有字」：查图标时用户常常只丢一张图 */
      const ready = (this.aiFiles || []).filter(f => f && f.data);
      if (!text && !ready.length) return;
      const V = KH.OcrCopy.VIEW;
      /* 【2.0.17.2 · m24684】站点只对带 imageInput/anyFile 的模型开放发图：选到纯文本模型时后端回
       * code=1，这里先拦下并说清换哪个，别让用户对着一句看不懂的站点错误。 */
      if (ready.length) {
        const list = Array.isArray(this.aiModels) ? this.aiModels : [];
        let pick = null;
        for (let i = 0; i < list.length; i++) if (String(list[i].id || '') === String(this.aiModel || '')) { pick = list[i]; break; }
        if (pick && !pick.img) {
          this.aiMsgs.push({ role: 'error', text: V.aiModelNoImg });
          this.renderAiList();
          return;
        }
      }
      if (!this.aiReady()) {
        this.aiMsgs.push({ role: 'error', text: V.aiNeedKey });
        this.renderAiList();
        return;
      }
      input.value = '';
      input.style.height = '';
      const shotNames = ready.map(f => f.name).join('、');
      /* 【2.0.17.4 · m26013】只发图时不能把「［图片］x.png」当成问题发给站点：那等于空问题，
       * 联网一开就搜回一堆图片托管页，模型只能先描述图再反问「你要我做什么」。这里给模型
       * 一句真正的指令；气泡仍只显示图片名，故用 send 字段单独存「发给模型的那句话」。 */
      const askText = text || (ready.length ? V.aiImageAsk : '');
      this.aiMsgs.push({ role: 'user', text: text + (ready.length ? (text ? '\n' : '') + '［图片］' + shotNames : ''), send: askText, imgs: ready.map(f => f.data) });
      this.aiMsgs.push({ role: 'assistant', text: '', streaming: true });
      this.aiBusy = true;
      this.renderAiList();
      /* 只发对话本身：不带页面标题 / URL / 笔记（用户口径：纯自由对话）。 */
      const messages = [];
      for (let i = 0; i < this.aiMsgs.length; i++) {
        const m = this.aiMsgs[i];
        if (m && (m.role === 'user' || (m.role === 'assistant' && !m.streaming))) messages.push({ role: m.role, content: m.send || m.text });
      }
      const port = this.ensureAiPort();
      if (!port) {
        this.aiBusy = false;
        this.aiMsgs.pop();
        this.aiMsgs.push({ role: 'error', text: '扩展后台不可用（刷新页面或重装后再试）' });
        this.renderAiList();
        return;
      }
      try {
        port.postMessage({
          action: 'ask', messages: messages,
          model: this.aiModel || '',
          webSearch: !!this.aiWeb,
          files: ready.map(f => ({ name: f.name, data: f.data }))
        });
        /* 图片是「这一条」的附件：发出去就从待发区清掉，免得下一轮又带一遍 */
        this.aiFiles = [];
        this.syncAiAtt();
      } catch (err) {
        this.aiBusy = false;
        this.aiMsgs.pop();
        this.aiMsgs.push({ role: 'error', text: String((err && err.message) || err) });
        this.renderAiList();
      }
    },

    /**
     * 把 OCR 结果标到卡片里那些图上（2.0.2.7 用户 m00292：命中的图加红框）。
     *
     * 【2.0.6.1 需求⑧】边框三态：识别中（pending/idle）= 蓝框、命中 = 红框（保持 2.0.2.7 的观感）、
     * 完成但没命中 = 绿框；识别失败也归绿框（它不该装成"还在跑"），悬停里说失败原因。
     * 悬停同样三态：命中说命中了什么，没命中说清卡在哪（动态判据值 / 点名字段没取到值 / 没字）。
     * 判据只在 applyImgMarksTo 一处，面板重建与识别结果回来都走它。
     */
    applyImgMarks() {
      applyImgMarksTo(this.bodyEl, this.imgItems);
    },

    /**
     * 【2026-12-24 · 需求⑥】下拉浮层统一挂载点：优先卡片所在的 ShadowRoot / 文档（顶层，不被卡片
     * overflow 与面板动画的包含块裁切）；拿不到顶层容器时退回 ownerDocument.body。
     */
    _portalRootFor(node) {
      let r = node && node.getRootNode ? node.getRootNode() : null;
      if (r && r.nodeType === 11 && r.appendChild) return r;
      if (r && r.nodeType === 9) return r.body || r.documentElement;
      const d = (node && node.ownerDocument) || document;
      return d.body || d.documentElement;
    },

    /** 把浮层按触发元素的视口矩形定位（fixed）：优先正下方，放不下翻到上方，再不行夹在视口内。 */
    _placePopover(pop, trigger, opts) {
      opts = opts || {};
      const r = trigger && trigger.getBoundingClientRect ? trigger.getBoundingClientRect()
        : { left: 0, top: 0, bottom: 0, width: 0, height: 0 };
      const win = (trigger && trigger.ownerDocument && trigger.ownerDocument.defaultView) ||
        (typeof window !== 'undefined' ? window : null);
      const de = win && win.document && win.document.documentElement;
      const vw = (win && win.innerWidth) || (de && de.clientWidth) || 1024;
      const vh = (win && win.innerHeight) || (de && de.clientHeight) || 768;
      const maxW = Math.max(120, Math.min(opts.maxWidth || 320, vw - 16));
      const minW = Math.max(0, Math.min(opts.minWidth || 0, maxW));
      const w = Math.min(maxW, Math.max(minW, r.width || 0));
      pop.style.width = w + 'px';
      let left = r.left;
      if (left + w > vw - 8) left = vw - w - 8;
      if (left < 8) left = 8;
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = '0px';
      const maxH = Math.max(80, Math.min(opts.maxHeight || 260, vh - 16));
      pop.style.maxHeight = maxH + 'px';
      const ph = pop.offsetHeight || (pop.getBoundingClientRect ? pop.getBoundingClientRect().height : 0) || 0;
      let top = r.bottom + 4;
      if (ph && top + ph > vh - 8 && r.top - ph - 4 >= 8) top = r.top - ph - 4;
      else if (ph && top + ph > vh - 8) top = Math.max(8, vh - ph - 8);
      pop.style.top = Math.round(top) + 'px';
    },

    /** 浮层只绑一次的外部关闭 / 视口重排监听：点浮层与触发元素以外、Esc 关闭；滚动/缩放时重贴触发元素。 */
    _bindPortalOutside() {
      if (this._portalOutsideBound) return;
      const self = this;
      const onDown = (e) => {
        if (!self._tagPortal && !self._mergePortal) return;
        const path = e && e.composedPath ? e.composedPath() : [];
        const inPop = (p) => (path && path.indexOf(p.el) >= 0) ||
          (p.el && p.el.contains && e.target && p.el.contains(e.target));
        if (self._tagPortal) {
          const p = self._tagPortal;
          const onTrigger = path && path.indexOf(p.trigger) >= 0;
          if (!inPop(p) && !onTrigger) self.closeTagPortal(true);
        }
        if (self._mergePortal) {
          const p = self._mergePortal;
          const onTrigger = path && path.indexOf(p.trigger) >= 0;
          if (!inPop(p) && !onTrigger) self.closeMergePortal();
        }
      };
      const onKey = (e) => {
        if (!e || e.key !== 'Escape') return;
        if (self._tagPortal) self.closeTagPortal(true);
        if (self._mergePortal) self.closeMergePortal();
      };
      const onMove = () => {
        if (self._tagPortal) self._placeTagPortal();
        if (self._mergePortal) self._placeMergePortal();
      };
      const doc = (typeof document !== 'undefined') ? document : null;
      if (doc) {
        doc.addEventListener('mousedown', onDown, true);
        doc.addEventListener('click', onDown, true);
        doc.addEventListener('keydown', onKey, true);
        doc.addEventListener('scroll', onMove, true);
      }
      if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', onMove);
      this._portalOutsideBound = { doc: doc, onDown: onDown, onKey: onKey, onMove: onMove };
    },

    closeTagPortal(clearSet) {
      const p = this._tagPortal;
      if (!p) return;
      this._tagPortal = null;
      if (p.el && p.el.parentNode) p.el.parentNode.removeChild(p.el);
      if (p.trigger && p.trigger.setAttribute) p.trigger.setAttribute('aria-expanded', 'false');
      if (clearSet && p.tagsEl) p.tagsEl.__khTagSig = '';
      if (clearSet && p.note != null) {
        if (this.expandedTags && this.expandedTags.has(p.note)) this.expandedTags.delete(p.note);
        if (p.tagsEl) p.tagsEl.__khTagSig = '';
      }
    },

    _placeTagPortal() {
      const p = this._tagPortal;
      if (!p) return;
      if (p.trigger && p.trigger.isConnected === false) { this.closeTagPortal(true); return; }
      this._placePopover(p.el, p.trigger, { minWidth: 168, maxWidth: 320, maxHeight: 260 });
    },

    /** 打开抬头命中的下拉：内容来自 head.tagListHtml，浮层挂 ShadowRoot 顶层并贴住标题。 */
    openTagPortal(tagsEl, item, list, picked) {
      this.closeTagPortal(false);
      const root = this._portalRootFor(tagsEl);
      if (!root) return;
      const title = tagsEl.querySelector ? tagsEl.querySelector('[data-kh-tag-title]') : null;
      if (!title) return;
      const doc = tagsEl.ownerDocument || document;
      const box = doc.createElement('div');
      box.innerHTML = head.tagListHtml((item && item.entries) || []);
      const el = box.firstElementChild;
      if (!el) return;
      root.appendChild(el);
      this._tagPortal = { el: el, trigger: title, note: item.note, item: item, tagsEl: tagsEl, list: list, picked: picked };
      title.setAttribute('aria-expanded', 'true');
      title.title = KH.OcrCopy.render(KH.OcrCopy.VIEW.moreHits, { n: list.length });
      this._bindPortalOutside();
      this._placeTagPortal();
      const items = el.querySelectorAll('.khin-tag-item');
      for (let i = 0; i < items.length; i++) {
        if (!list[i]) continue;
        items[i].title = list[i].kw;
        if (i === picked) items[i].className += ' khin-tag-on';
        const pickOne = (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          if (e && e.preventDefault) e.preventDefault();
          this.pickedTags.set(item.note, i);
          this.expandedTags.delete(item.note);
          this.closeTagPortal(false);
          this.renderTags(tagsEl, item);
        };
        items[i].addEventListener('click', pickOne);
        items[i].addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') pickOne(e);
        });
      }
    },

    /** 表格合并字段名格里的全部字段名（来自隐藏的 .kh-table-all，<br> 分段）。 */
    _mergeParts(td) {
      const doc = (td && td.ownerDocument) || document;
      const all = td && td.querySelector ? td.querySelector('.kh-table-all') : null;
      if (!all) return [];
      const tmp = doc.createElement('div');
      tmp.innerHTML = all.innerHTML || '';
      const parts = [];
      let cur = '';
      const walk = (node) => {
        const kids = node.childNodes || [];
        for (let i = 0; i < kids.length; i++) {
          const ch = kids[i];
          if (ch.nodeType === 1) {
            if (String(ch.tagName || '').toUpperCase() === 'BR') { parts.push(cur); cur = ''; }
            else walk(ch);
          } else if (ch.nodeType === 3) cur += ch.nodeValue || '';
        }
      };
      walk(tmp);
      parts.push(cur);
      const out = [];
      for (let i = 0; i < parts.length; i++) {
        const t = String(parts[i] || '').replace(/\u00a0/g, ' ').trim();
        if (t) out.push(t);
      }
      return out;
    },

    closeMergePortal() {
      const p = this._mergePortal;
      if (!p) return;
      this._mergePortal = null;
      if (p.el && p.el.parentNode) p.el.parentNode.removeChild(p.el);
      if (p.trigger && p.trigger.setAttribute) p.trigger.setAttribute('aria-expanded', 'false');
    },

    _placeMergePortal() {
      const p = this._mergePortal;
      if (!p) return;
      if (p.trigger && p.trigger.isConnected === false) { this.closeMergePortal(); return; }
      const r = p.trigger.getBoundingClientRect ? p.trigger.getBoundingClientRect()
        : { left: 0, top: 0, bottom: 0, width: 0, height: 0 };
      this._placePopover(p.el, p.trigger, { minWidth: Math.max(120, (r && r.width) || 0), maxWidth: 320, maxHeight: 240 });
    },

    /** 打开表格合并字段名下拉：挂在 ShadowRoot 顶层（最高层、fixed），不撑高表格行。 */
    openMergePortal(trigger, td) {
      this.closeMergePortal();
      if (!trigger || !trigger.ownerDocument) return;
      const parts = this._mergeParts(td);
      if (!parts.length) return;
      const root = this._portalRootFor(trigger);
      if (!root) return;
      const doc = trigger.ownerDocument;
      const el = doc.createElement('div');
      el.className = 'kh-table-menu';
      el.setAttribute('role', 'listbox');
      for (let i = 0; i < parts.length; i++) {
        const it = doc.createElement('div');
        it.className = 'kh-table-menu-item';
        it.setAttribute('role', 'option');
        it.textContent = parts[i];
        it.title = parts[i];
        el.appendChild(it);
      }
      root.appendChild(el);
      this._mergePortal = { el: el, trigger: trigger, td: td };
      trigger.setAttribute('aria-expanded', 'true');
      this._bindPortalOutside();
      this._placeMergePortal();
    },

    /** 给每张卡的合并字段名标题格绑交互（每次 decorateMerge 都调；__khMergeBound 幂等）。 */
    bindMergeTitles(el) {
      if (!el || !el.querySelectorAll) return;
      const titles = el.querySelectorAll('.kh-table-label .kh-lbt[data-kh-merge-more]');
      for (let i = 0; i < titles.length; i++) {
        const t = titles[i];
        if (t.__khMergeBound) continue;
        t.__khMergeBound = true;
        if (t.setAttribute) {
          t.setAttribute('role', 'button');
          if (!t.getAttribute('tabindex')) t.setAttribute('tabindex', '0');
          t.setAttribute('aria-haspopup', 'listbox');
          if (!t.getAttribute('aria-expanded')) t.setAttribute('aria-expanded', 'false');
        }
        const parts = this._mergeParts(t.parentNode);
        if (parts.length) t.title = parts.join(' / ');
        const open = (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          if (e && e.preventDefault) e.preventDefault();
          if (this._mergePortal && this._mergePortal.trigger === t) { this.closeMergePortal(); return; }
          this.openMergePortal(t, t.parentNode);
        };
        t.addEventListener('click', open);
        t.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') open(e);
        });
      }
    },

    /**
     * 标签区就地重画（展开/收起/选条都走这里，**绝不走 refresh()/render()**）。
     * 为什么必须就地：`head.changed()` 在 entries 未变时判"不脏" ⇒ render() 整个空转、
     * 界面不更新（render 里的 dirty 判定），所以这里只重画这一个容器。
     * 【2026-12-24 · 需求⑥】合并命中时标题就是「内容²」，点击标题本身切换下拉；
     * 下拉是挂在 ShadowRoot 顶层的 fixed portal（openTagPortal），不再住进 tagsEl。
     */
    renderTags(tagsEl, item) {
      const entries = (item && item.entries) || [];
      const list = head.tagEntries(entries);
      const picked = this.pickedTags.get(item.note);
      const open = this.expandedTags.has(item.note);
      /* 签名没变就不重建；但若这张卡的旧浮层还开着而本次状态已变（open=false），由下面重建分支关掉。 */
      const pickIdx = (typeof picked === 'number' && picked >= 0) ? picked : -1;
      let sig = (open ? '1' : '0') + '|' + pickIdx + '|' + list.length;
      for (let i = 0; i < list.length; i++) sig += '|' + list[i].kw + '\u0001' + list[i].adj;
      const hasKids = !!(tagsEl.firstChild || (tagsEl.children && tagsEl.children.length));
      if (tagsEl.__khTagSig === sig && hasKids) return;
      /* 核验状态胶囊住在标签区末尾；重画命中标签时先摘下来再放回，不能把它一起清掉。 */
      const regSummary = tagsEl.querySelector ? tagsEl.querySelector('.khin-reg-summary') : null;
      if (regSummary && regSummary.parentNode) regSummary.parentNode.removeChild(regSummary);
      if (this._tagPortal && this._tagPortal.tagsEl === tagsEl) this.closeTagPortal(false);
      tagsEl.__khTagSig = sig;
      tagsEl.innerHTML = head.tagHtml(entries, picked);
      if (regSummary) tagsEl.appendChild(regSummary);
      const title = tagsEl.querySelector ? tagsEl.querySelector('[data-kh-tag-title]') : null;
      if (title) {
        title.setAttribute('aria-expanded', open ? 'true' : 'false');
        /* 悬停说明走 DOM 属性，不进字符串层（文案真源在 KH.OcrCopy.VIEW） */
        title.title = KH.OcrCopy.render(KH.OcrCopy.VIEW.moreHits, { n: list.length });
        const toggle = (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (this.expandedTags.has(item.note)) this.expandedTags.delete(item.note);
          else this.expandedTags.add(item.note);
          this.renderTags(tagsEl, item);
        };
        title.addEventListener('click', toggle);
        title.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') toggle(e);
        });
      }
      if (open) this.openTagPortal(tagsEl, item, list, picked);
    },

    /**
     * 右键识别的那些图（2.0.2.13 · 用户 m03971；2.0.2.15 用户 m00001 ②）。
     *
     * 为什么单列一张卡：右键识别**不属于任何规则**（`ruleId` 是 `@ctxmenu`），它没有命中词、
     * 没有抓取字段，所以永远进不了笔记卡片。2.0.2.15 起底部那个「🖼 图片」分区已经删除，
     * 这张卡就是右键结果**唯一**的展示面。
     * 只认有 `src` 的条目（读不到地址的图放不进 <img>）—— 但**受理那一刻**背景侧就给回执、
     * 内容侧已建好 `state:'pending'` 的行，所以图会立刻出现，不必等识别跑完。
     */
    ctxItems() {
      return (this.imgItems || []).filter((it) => it && it.via === 'contextMenu' && absSrc(it && it.src));
    },

    /**
     * 右键识别 → 一张卡片表格（用户 m03971 原话：*「作为一个卡片的表格展示，表头（左格内容）
     * 固定是截图，不管右键 ocr 了多少个图片，都放在表头右侧一个单元格内」*）。
     *
     * 于是不管几张图，永远是**一行两格**：左格写死「截图」（文案真源 `KH.OcrCopy.VIEW.ctxShotLabel`），
     * 右格把所有图并排塞进去（`.khin-ctx-cell` 是 flex-wrap，图多了往下折行 —— 但仍是同一个单元格）。
     * 一张都没有 ⇒ 返回 `null`，主模块不多出一条空卡。
     *
     * 图直接用 `<img>`：点击走宿主上那条**现有**的 IMG 委托（`root.addEventListener('click')`），
     * 灯箱会把同一个 `td` 里的图拼成相册、并带上各自的 OCR 全文与命中词 —— 不必另写一套。
     */
    /* 【2.0.11 · T1】右键卡里的候选行：只读 OCR 文本，不写配置、不进抓取表格。
     * 返回 `{rows, titles, done}`：rows 直接画成 ghost 行；titles 是「固定为字段」按钮要复制的名字；
     * done 用于区分「还没识别完」与「识别完了但认不出是哪种证」。 */
    ctxGhosts(list) {
      const rows = [];
      const titles = [];
      const seen = new Set();
      let done = 0;
      const auto = KH.OcrAuto;
      if (!auto || typeof auto.rowsFor !== 'function') return { rows: rows, titles: titles, done: done };
      for (const it of list) {
        if (!it || it.state !== 'done' || !it.text) continue;
        done++;
        let got = [];
        try { got = auto.rowsFor(it) || []; } catch (e) { got = []; }
        for (const r of got) {
          if (!r || !r.label || !r.value) continue;
          const sig = String(r.doc || '') + '\u0001' + String(r.label) + '\u0001' + String(r.value);
          if (seen.has(sig)) continue;
          seen.add(sig);
          rows.push({ label: String(r.label), value: String(r.value), doc: String(r.doc || '') });
          const name = GHOST_DOC_FIELD[String(r.doc || '')];
          if (name && titles.indexOf(name) < 0) titles.push(name);
        }
      }
      return { rows: rows, titles: titles, done: done };
    },

    ctxCard(doc) {
      const list = this.ctxItems();
      if (!list.length) return null;
      const el = doc.createElement('div');
      el.className = 'khin-item khin-item-ctx';
      /* 【2.0.2.16 需求⑦】右键识别的卡也要能关：关掉 = 这一批手动条目整批作废（`clearManual`）。
       * 文案走 `VIEW.removeTip`（"本次页面不再显示"），与笔记卡的 ✕ 同一句口径 —— 面板不许自己写死。
       * 关掉**不清文字缓存**：再右键同一张图不必重跑引擎（见 `KH.ImgOcr.clearManual` 的注释）。 */
      const headEl = doc.createElement('div');
      headEl.className = 'khin-item-head';
      const tagsEl = doc.createElement('div');
      tagsEl.className = 'khin-item-tags';
      const closeBtn = doc.createElement('button');
      closeBtn.className = 'khin-item-close';
      closeBtn.title = KH.OcrCopy.VIEW.removeTip;
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (KH.ImgOcr && typeof KH.ImgOcr.clearManual === 'function') KH.ImgOcr.clearManual();
      });
      headEl.appendChild(tagsEl);
      headEl.appendChild(closeBtn);
      el.appendChild(headEl);
      const noteEl = doc.createElement('div');
      noteEl.className = 'khin-item-note';

      const table = doc.createElement('table');
      table.className = 'kh-table kh-table-fetch';
      const tr = doc.createElement('tr');
      const th = doc.createElement('td');
      th.className = 'kh-table-label';
      const label = KH.OcrCopy.VIEW.ctxShotLabel;
      const lbt = doc.createElement('span');
      lbt.className = 'kh-lbt';
      lbt.textContent = label;
      lbt.title = label;
      th.appendChild(lbt);
      /* 还有图在识别（或刚失败）就写在标题格旁边：用户右键完立刻看到图，
       * 得知道"文字还在路上" —— 否则会以为识别压根没跑。 */
      const busy = list.some((it) => it.state === 'pending' || it.state === 'idle');
      const failed = !busy && list.some((it) => it.state === 'fail');
      if (busy || failed) {
        const st = doc.createElement('span');
        st.className = 'khin-ctxstate';
        st.textContent = busy ? KH.OcrCopy.VIEW.ctxBusy : KH.OcrCopy.VIEW.ctxFail;
        th.appendChild(st);
      }
      const td = doc.createElement('td');
      td.className = 'khin-ctx-cell';

      const seen = new Set();
      let drawn = 0;
      for (const it of list) {
        const src = absSrc(it.src);
        if (!src || seen.has(src)) continue;      // 同一张图多条条目只画一次（相册里同理）
        seen.add(src);
        const im = doc.createElement('img');
        // 先只写占位/原地址元数据，原串交给 prepareImgThumb 解析，避免插入前先直连下载一次原图。
        im.setAttribute('alt', String(it.label || ''));
        im.setAttribute('loading', 'lazy');
        prepareImgThumb(im, it.src);
        td.appendChild(im);
        drawn++;
      }
      if (!drawn) return null;
      tr.appendChild(th);
      tr.appendChild(td);
      table.appendChild(tr);
      /* 【2.0.11 · T1】贴图即出候选行（用户口径：先贴图再引导配置）。
       * 候选行只是展示，不参与抓取表格解析（行名用 `<td>` 而非 `.kh-table-label` 以外的钩子）；
       * 右键识别没有可写的规则目标 ⇒「固定为字段」只复制字段串，由用户粘到「抓取后续字段」。 */
      const ghost = this.ctxGhosts(list);
      for (const g of ghost.rows) {
        const gtr = doc.createElement('tr');
        gtr.className = 'khin-ghost-row';
        gtr.setAttribute('data-kh-ghost', '1');
        const gth = doc.createElement('td');
        gth.className = 'kh-table-label';
        const glbt = doc.createElement('span');
        glbt.className = 'kh-lbt';
        glbt.textContent = g.label;
        glbt.title = g.label;
        gth.appendChild(glbt);
        const gtd = doc.createElement('td');
        const gv = doc.createElement('div');
        gv.className = 'khin-ghost-val';
        gv.textContent = g.value;
        const gt = doc.createElement('span');
        gt.className = 'khin-ghost-tag';
        gt.textContent = KH.OcrCopy.VIEW.ghostTag;
        gtd.appendChild(gv);
        gtd.appendChild(gt);
        gtr.appendChild(gth);
        gtr.appendChild(gtd);
        table.appendChild(gtr);
      }
      noteEl.appendChild(table);
      if (ghost.rows.length) {
        const actions = doc.createElement('div');
        actions.className = 'khin-ghost-actions';
        for (const name of ghost.titles) {
          const spec = name + '#图';
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'khin-ghost-fix';
          btn.textContent = KH.OcrCopy.render(KH.OcrCopy.VIEW.ghostFix, { name: name });
    btn.title = '复制「' + spec + '」· 粘贴到抓取字段即可固定';
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            copyToClipboard(spec, el).then((ok) => {
              btn.textContent = ok
                ? KH.OcrCopy.render(KH.OcrCopy.VIEW.ghostCopied, { spec: spec })
                : KH.OcrCopy.render(KH.OcrCopy.VIEW.ghostCopyFail, { spec: spec });
              btn.disabled = true;
            });
          });
          actions.appendChild(btn);
        }
        if (actions.childNodes.length) noteEl.appendChild(actions);
      } else if (ghost.done) {
        /* 有识别完的图、却一条候选都没认出来：说清能认哪几种证，别让用户以为坏了。 */
        const none = doc.createElement('div');
        none.className = 'khin-ghost-none';
        none.textContent = KH.OcrCopy.VIEW.ghostNone;
        noteEl.appendChild(none);
      }
      el.appendChild(noteEl);
      return el;
    },

    /* 只重建右键那张「截图」卡：OCR 结果异步回来时用它补一块，标签区与已有卡片原地不动
     * （整块 `renderItems()` 重跑会把用户正在看的标签/滚动位置一起丢掉）。 */
    /* 右键卡的内容签名：图地址（解析后）+ 状态 + 标签。状态 or 图变了才值得重建
     * （pending→done 会让标题格多一句「识别中/失败」、灯箱里多一份 OCR 全文）。 */
    ctxSig() {
      return this.ctxItems()
        .map((it) => [absSrc(it.src), it.state || '', String(it.label || '')].join('\u0001'))
        .join('\u0002');
    },

    renderCtxCard() {
      if (!this.bodyEl) return;
      /* 【2.0.4 需求④】签名没变就**不拆不建**：这张卡唯一会变的内容是 OCR 状态与图清单，
       * 而 `renderImg()`（OCR 每变一次就调）走的正是这里 —— 旧写法每次都把卡连 `<img>` 换新，
       * 图重新解码，卡就会闪一下。签名一致时直接留着。 */
      const sig = this.ctxSig();
      if (!this.ctxEl || sig !== this.ctxSigCache) {
        if (this.ctxEl && this.ctxEl.parentNode) this.ctxEl.parentNode.removeChild(this.ctxEl);
        this.ctxEl = this.ctxCard(document);
        this.ctxSigCache = sig;
        /* 【2.0.2.16 需求⑦】右键那张「截图」卡排**最下方** —— 它是用户随手识别的产物，
         * 不该压在设置里的卡片（尤其是置顶排序排到最前的那些）上面。只在这里 append，
         * 不参与 `sortByPins`：卡间排序是笔记卡之间的事，右键卡不进那张表。 */
        if (this.ctxEl) this.bodyEl.appendChild(this.ctxEl);
      }
      this.bodyEl.hidden = !(this.items.length || this.ctxEl);
      this.watchThumbs();
    },

    /* 【第四轮 · 图片内存】只给真正进入可见区的卡片图片取小图；收起/隐藏/回收卡片的图不发请求。 */
    watchThumbs() {
      if (!this.bodyEl) return;
      const pending = Array.prototype.slice.call(this.bodyEl.querySelectorAll('img[data-kh-thumb="pending"]'));
      if (!pending.length) {
        if (this._thumbObs) this._thumbObs.disconnect();
        return;
      }
      if (typeof IntersectionObserver !== 'function') { pending.forEach(imgThumbLoad); return; }
      if (!this._thumbObs) {
        this._thumbObs = new IntersectionObserver((entries, obs) => {
          for (const en of entries) {
            if (!en.isIntersecting) continue;
            obs.unobserve(en.target);
            imgThumbLoad(en.target);
          }
        }, { rootMargin: '120px' });
      }
      for (const im of pending) this._thumbObs.observe(im);
    },

    /* 2.0.22.11：置顶顺序拖动落盘。只改 importantNote.pinOrder，其余嵌套键原样合并。 */
    async savePinOrder(keys, focus) {
      const order = KH.Config.normalizePinOrder(keys);
      if (!this.cfg) this.cfg = {};
      if (!this.cfg.importantNote) this.cfg.importantNote = {};
      this.cfg.importantNote.pinOrder = order;
      this.pinSig = '';
      const S = KH.Store;
      if (S && typeof S.patch === 'function') {
        try {
          await S.patch({ importantNote: Object.assign({}, this.cfg.importantNote, { pinOrder: order }) });
        } catch (e) { return; }
      }
      try { this.refresh(); } catch (e) { /* 存储订阅也会触发热更新 */ }
      if (focus && this.bodyEl) {
        const grips = this.bodyEl.querySelectorAll('.khin-pin-grip');
        if (grips[focus.rank] && typeof grips[focus.rank].focus === 'function') grips[focus.rank].focus();
        if (this.liveEl && focus.message) this.liveEl.textContent = focus.message;
      }
    },
    clearPinDragMarks() {
      if (!this.bodyEl || !this.bodyEl.querySelectorAll) return;
      const marked = this.bodyEl.querySelectorAll('.khin-item.is-pin-drop');
      for (let i = 0; i < marked.length; i++) marked[i].classList.remove('is-pin-drop');
    },
    /* 置顶卡加拖动手柄；拖到另一张置顶卡上松开 → 按新顺序重写 pinOrder。 */
    applyPinDrag(el, item, pins) {
      const rank = pinRankOf(item, pins);
      const panel = this;
      const headEl = el.firstElementChild;
      let grip = el.querySelector('.khin-pin-grip');
      if (rank < 0) {
        if (grip && grip.parentNode) grip.parentNode.removeChild(grip);
        el.classList.remove('khin-pin-draggable');
        return;
      }
      if (!headEl) return;
      if (!grip) {
        grip = document.createElement('button');
        grip.type = 'button';
        grip.className = 'khin-pin-grip';
        grip.textContent = '⋮⋮';
        grip.setAttribute('draggable', 'true');
    grip.title = '拖动调整顺序';
        const closeBtn = headEl.querySelector('.khin-item-close');
        if (closeBtn) headEl.insertBefore(grip, closeBtn); else headEl.appendChild(grip);
      }
      el.classList.add('khin-pin-draggable');
      grip.setAttribute('aria-label', '置顶第' + (rank + 1) + '位：拖动或按上下方向键调整顺序');
      grip.onkeydown = async function (e) {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const itemNow = el.__khinPinItem;
        const pinsNow = el.__khinPinPins || [];
        const from = pinRankOf(itemNow, pinsNow);
        const to = from + (e.key === 'ArrowUp' ? -1 : 1);
        if (from < 0 || to < 0 || to >= pinsNow.length) return;
        e.preventDefault();
        e.stopPropagation();
        const title = String((itemNow && itemNow.entries && itemNow.entries[0] && itemNow.entries[0].kw) || '置顶卡片');
        await panel.savePinOrder(head.reorderPins(pinsNow, from, to), {
          rank: to, message: '已将“' + title + '”' + (e.key === 'ArrowUp' ? '上移' : '下移') + '到第' + (to + 1) + '位'
        });
      };
      grip.ondragstart = function (e) {
        e.stopPropagation();
        panel._pinDragRank = rank;
        panel._pinDragEl = el;
        grip.classList.add('is-dragging');
        try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(rank)); } catch (e2) { /* 部分环境没有 dataTransfer */ }
      };
      grip.ondragend = function () {
        grip.classList.remove('is-dragging');
        panel.clearPinDragMarks();
        panel._pinDragRank = -1;
        panel._pinDragEl = null;
      };
      if (!el.__khinPinDragBound) {
        el.__khinPinDragBound = true;
        el.addEventListener('dragover', function (e) {
          if (panel._pinDragRank < 0 || !panel._pinDragEl || panel._pinDragEl === el) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          panel.clearPinDragMarks();
          el.classList.add('is-pin-drop');
        });
        el.addEventListener('dragleave', function () { el.classList.remove('is-pin-drop'); });
        el.addEventListener('drop', function (e) {
          if (panel._pinDragRank < 0) return;
          e.preventDefault();
          e.stopPropagation();
          const itemNow = el.__khinPinItem;
          const pinsNow = el.__khinPinPins || [];
          const to = pinRankOf(itemNow, pinsNow);
          const from = panel._pinDragRank;
          const srcEl = panel._pinDragEl;
          panel.clearPinDragMarks();
          panel._pinDragRank = -1;
          panel._pinDragEl = null;
          if (srcEl && srcEl.__khinGrip) srcEl.__khinGrip.classList.remove('is-dragging');
          if (from < 0 || to < 0 || from === to) return;
          panel.savePinOrder(head.reorderPins(pinsNow, from, to));
        });
      }
      el.__khinPinItem = item;
      el.__khinPinPins = pins;
      el.__khinGrip = grip;
    },

    renderItems() {
      if (!this.bodyEl) return;
      const doc = document;
      /* 【2.0.4 需求④】不再 `bodyEl.textContent = ''` 整块重建。
       * 旧写法每次重画都把卡片连同里面的 `<img>` 一起换新 ⇒ 浏览器重新解码、重排、
       * 滚动位置归零，用户看到的就是「看板频繁闪一下」。改为**按序复用**：
       * 正文串（note）没变的卡留用原元素，只重画标签区与内联样式；变了才重建那一张。
       * `note` 是卡片里唯一承重的内容（抓取表格、OCR 追加的键值行都在串里），
       * 所以"复用"不会漏更新；顺序变了就按新顺序落位。 */
      const prevEls = this.cardEls || [];
      const prevNotes = this.cardNotes || [];
      const els = [];
      const notes = [];
      /* 【2.0.14 需求二】分页：默认关（cfg.importantNote.pagedTabs），关着走原来那条路。
       * 开着时只把当前页的卡挂进 DOM —— 别的页不挂，clipValueBoxes 量到的就都是可见卡，
       * 不会因为隐藏页宽度为 0 把内容误收成一行。 */
      const paging = !!(this.cfg && this.cfg.importantNote && this.cfg.importantNote.pagedTabs);
      const pins = head.parsePins(this.cfg);
      this.pages = paging ? buildPages(this.items, pins, !!this.ctxEl, this.cfg) : [];
      if (paging) {
        const keys = this.pages.map((p) => p.key);
        if (keys.indexOf(this.notePage) < 0) this.notePage = keys[0] || '';
      }
      let insertAt = 0;
      const keepSet = new Set();
      /* 右键卡永远排最后：先摘下来，收尾统一由 `renderCtxCard()` 追加 */
      if (this.ctxEl && this.ctxEl.parentNode) this.ctxEl.parentNode.removeChild(this.ctxEl);
      /* 卡级内联样式两个分支都要落：复用旧卡时必须能**清掉**旧值（词级图片尺寸/字号/底色
       * 都可能在这两条笔记之间被改过 —— 只"有值才写"等于让旧值留在卡上）。 */
      const styleOf = (el, item) => {
        if (item.imgSize) el.style.setProperty('--kh-img-size', item.imgSize + 'px');
        else if (el.style && typeof el.style.removeProperty === 'function') el.style.removeProperty('--kh-img-size');
        /* 词级正文字号（2.0.2.2 需求 2）：卡级内联 `--kh-note-fs` 盖掉宿主级那个全局字号。
         * 该变量由 `.khin-item-note`（笔记正文）与抓取字段表格统一消费，所以写在这一层就能同时管住两者。 */
        if (item.noteFontSize) el.style.setProperty('--kh-note-fs', item.noteFontSize + 'px');
        else if (el.style && typeof el.style.removeProperty === 'function') el.style.removeProperty('--kh-note-fs');
        // 「复用高亮底色」：铺该词实际底色（分组色 > 词色 > 全局默认）；空串不铺。自定义底色自带可读的整套纸墨变量。
        applyCardBg(el, item.bg || '');
      };
      for (let i = 0; i < this.items.length; i++) {
        const item = this.items[i];
        const note = String(item.note == null ? '' : item.note);
        const prevEl = prevEls[i] || null;
        /* 【2.0.8.5 无感重建】先按"同一位置"复用，再按 **note 文本**兜底复用：
         * 置顶排序一变（新命中插到最上面）时，位置对应的旧卡全都换了内容 —— 只按位置判会把
         * 下面每一张都重造一遍，看起来就是"整块闪了一下"。note 是卡片的唯一承重内容，
         * 拿它当 key 就能让"内容没变但位置挪了"的卡整个搬过去，不重建。 */
        let el = (prevEl && prevNotes[i] === note) ? prevEl : (this.cardMap ? (this.cardMap.get(note) || null) : null);
        if (el) {
          /* 复用：标签区要按当前状态重画（展开/选中/命中序号都在里面），正文与 `<img>` 不动 */
          const tagsEl = el.firstElementChild && el.firstElementChild.firstElementChild;
          if (tagsEl) this.renderTags(tagsEl, item);
        } else {
          el = doc.createElement('div');
          el.className = 'khin-item';
          const headEl = doc.createElement('div');
          headEl.className = 'khin-item-head';
          const tagsEl = doc.createElement('div');
          tagsEl.className = 'khin-item-tags';
          this.renderTags(tagsEl, item);
          const closeBtn = doc.createElement('button');
          closeBtn.className = 'khin-item-close';
          closeBtn.title = KH.OcrCopy.VIEW.removeTip;   // 文案真源（T29 / F1.2）
          closeBtn.textContent = '✕';
          closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.ignored.add(item.note);
            this.refresh();
          });
        headEl.appendChild(tagsEl);
        /* 【2026-12-16】抬头顺序与示范一致：关键词 → ▾ → ⋯ → ✕。 */
        this.addFoldBtn(headEl, item);
        this.addDefaultBtn(headEl, item);
        headEl.appendChild(closeBtn);
        el.appendChild(headEl);
        this.bindCardHead(el, headEl, item);
        const noteEl = doc.createElement('div');
        noteEl.className = 'khin-item-note';
        noteEl.appendChild(this.noteFragment(doc, note));
        el.appendChild(noteEl);
        carryImgs(prevEl, el);
      }
      /* 复用旧卡时把当前 item 挂到卡头上：按钮监听器通过它读最新配置/身份，不吃建卡时的旧闭包。 */
      const headNow = el.firstElementChild;
      if (headNow) { headNow.__khinCardItem = item; headNow.__khinPanel = this; }
      styleOf(el, item);
        /* 【2.0.8.4 需求③】收起态每轮都对一遍：复用旧卡时也要跟上（新建卡则补上初始箭头）。 */
        this.applyCardCollapsed(el, item);
        /* 【2.0.22.11】置顶卡拖动排序：置顶卡挂手柄，其余卡片不挂。 */
        this.applyPinDrag(el, item, pins);
        /* 【2.0.8.6 需求①】合并行也每轮对一遍：字段值可能后到（异步抓取/OCR），
         * 幂等实现（先摘旧的再贴），不会叠行。 */
        this.decorateMerge(el, item);
        /* 【2.0.8.9 需求③】合规小校验（隐私政策 / 同法人）每轮都补一遍。
         * 旧代码只在"新建卡片"那条路上调 `decorateChecks`，浮窗复用旧卡时永远不跑 ⇒
         * 用户报的「只有贴边模式有这个小标」正是它：贴边展开每次都是新卡，浮窗是复用卡。
         * 内部按字段值签名早退，内容没变不会重画，也不会闪。 */
        this.decorateChecks(el, item);
        decorateCopyFields(el);
        /* 【2.0.22.7】复用卡也要补核验徽标（与 decorateChecks 同理：只在新建路径挂会漏掉浮窗复用卡）。 */
        try { if (KH.RegVerify) KH.RegVerify.decorate(el, this.cfg && this.cfg.importantNote); } catch (e) { /* 徽标不影响卡片 */ }
        this.decorateRisk(el);
        /* 【2.0.21.5 · 用户现场】二维码徽标必须跟着卡片走：真实面板卡由 renderItems 建，
         * 不走 buildCardEl（那条是死路径），漏了这一行 ⇒ 图标格永远不挂徽标。 */
        this.decorateQr(el);
        els.push(el);
        notes.push(note);
        /* 落位：同一位置已经是对的元素就跳过，避免无谓的 DOM 移动（移动即重排）。
         * 分页时只落当前页的卡，别的页的卡先不挂（仍在 els 里，切页时复用）。 */
        const pageKey = !paging ? '' : pageKeyOf(item, pins, this.cfg);
        if (!paging || pageKey === this.notePage) {
          keepSet.add(el);
          const cur = this.bodyEl.children[insertAt];
          if (cur !== el) this.bodyEl.insertBefore(el, cur || null);
          insertAt += 1;
        }
      }
      /* 条数变少了：把不在本次名单里的旧卡摘掉（按"在不在名单"判，
       * 挪过位的老卡不会被误删） */
      const keep = paging ? keepSet : new Set(els);
      const kids = Array.prototype.slice.call(this.bodyEl.children);
      for (const child of kids) {
        if (!keep.has(child)) this.bodyEl.removeChild(child);
      }
      this.cardEls = els;
      this.cardNotes = notes;
      this.cardMap = new Map();
      for (let i = 0; i < notes.length; i++) this.cardMap.set(notes[i], els[i]);
      /* 【2.0.2.16 需求⑦】右键「截图」卡排**最下方**，由 renderCtxCard 收尾追加；
       * 它自己也带签名闸，没变化就不重建。 */
      this.renderCtxCard();
      if (paging) {
        /* 右键截图卡归「未分组」页：不在当前页就先摘下来（内容还在，切回来时 renderCtxCard 会再挂）。 */
        if (this.ctxEl && this.notePage !== 'other' && this.ctxEl.parentNode) this.ctxEl.parentNode.removeChild(this.ctxEl);
        this.renderPageTabs();
      } else if (this.ptabsEl) {
        this.ptabsEl.hidden = true;
        this.ptabsEl.textContent = '';
        this.ptabsEl.classList.remove('can-scroll-left', 'can-scroll-right');
        if (this.bodyEl) this.bodyEl.removeAttribute('aria-labelledby');
      }
      /* 【2.0.8.13 需求①】整块重排之后统一量一次：超出一行的内容格才收成一行。
       * 【2.0.8.14 需求②】先**同步**量一次：旧写法只挂双 rAF，新卡会先按"未收行"的展开态
       * 绘一到两帧、半拍后再收成一行，看起来就是内容先铺开又缩回去的一闪。同步量完再补一帧
       * 等字体/换行落定（函数内按「文字 + 可用宽度」缓存，没变化就什么都不做）。 */
      const clipRoot = this.root || null;
      /* 先定标题格能开多宽，再量值格要不要收行 —— 顺序反了会按错误宽度裁一次。 */
      fitLabelCaps(clipRoot);
      clipValueBoxes(clipRoot);
      scheduleFit(clipRoot);
      scheduleClip(clipRoot);
      this.watchThumbs();
    },

    /** 【2.0.14 需求二】画分页条。只有一页时整条隐藏（一页页签没信息量还占一行高度）。 */
    renderPageTabs() {
      if (!this.ptabsEl) return;
      const doc = document;
      const pages = this.pages || [];
      if (pages.length <= 1) {
        this.ptabsEl.hidden = true;
        this.ptabsEl.textContent = '';
        this.ptabsEl.classList.remove('can-scroll-left', 'can-scroll-right');
        if (this.bodyEl) this.bodyEl.removeAttribute('aria-labelledby');
        return;
      }
      /* 2.0.23.5 回归：上一批删掉「收起笔记条」时，把这里的解除隐藏一并删了，
       * 导致分页开启后页签仍保持 hidden。分页开关只负责是否生成页签，显隐由这里统一决定。 */
      this.ptabsEl.hidden = false;
      const frag = doc.createDocumentFragment();
      pages.forEach((p, i) => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'khin-ptab' + (p.key === this.notePage ? ' is-on' : '');
        btn.setAttribute('role', 'tab');
        btn.setAttribute('data-page', p.key);
        btn.setAttribute('aria-selected', p.key === this.notePage ? 'true' : 'false');
        btn.tabIndex = p.key === this.notePage ? 0 : -1;
        btn.setAttribute('aria-controls', 'khin-note-body');
        btn.id = 'khin-ptab-' + i;
        btn.title = p.label + ' · ' + (p.count || 0) + ' 条';
        btn.setAttribute('aria-label', p.label + '，' + (p.count || 0) + ' 条');
        const name = doc.createElement('span');
        name.className = 'khin-ptab-name';
        name.textContent = p.label;
        btn.appendChild(name);
        const num = doc.createElement('span');
        num.className = 'khin-ptab-n';
        num.textContent = String(p.count || 0);
        btn.appendChild(num);
        frag.appendChild(btn);
      });
      this.ptabsEl.textContent = '';
      this.ptabsEl.appendChild(frag);
      if (this.bodyEl) {
        const active = this.pages.find((p) => p.key === this.notePage);
        if (active) this.bodyEl.setAttribute('aria-labelledby', 'khin-ptab-' + this.pages.indexOf(active));
      }
      this.syncTabOverflow();
    },

    /* 横向可滚提示：只有真的溢出才加渐隐类；由 scroll 事件继续同步左右两端状态。 */
    syncTabOverflow() {
      const el = this.ptabsEl;
      if (!el || el.hidden) return;
      const max = el.scrollWidth - el.clientWidth;
      const left = max > 1 && el.scrollLeft > 1;
      const right = max > 1 && el.scrollLeft < max - 1;
      el.classList.toggle('can-scroll-left', left);
      el.classList.toggle('can-scroll-right', right);
    },

    /** 切页：先存旧页滚动位置，重画后还原新页那次的位置（会话内记忆）。 */
    setNotePage(key, keepFocus) {
      if (!key) return;
      if (key === this.notePage) {
        if (keepFocus && this.ptabsEl) {
          const on = this.ptabsEl.querySelector('.khin-ptab.is-on');
          if (on && typeof on.focus === 'function') on.focus();
        }
        return;
      }
      if (this.bodyEl) this.pageScroll[this.notePage || ''] = this.bodyEl.scrollTop || 0;
      this.notePage = key;
      this.renderItems();
      if (this.bodyEl) this.bodyEl.scrollTop = this.pageScroll[key] || 0;
      if (keepFocus && this.ptabsEl) {
        const on = this.ptabsEl.querySelector('.khin-ptab.is-on');
        if (on) {
          if (typeof on.focus === 'function') on.focus();
          if (typeof on.scrollIntoView === 'function') {
            try { on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* jsdom 无布局 */ }
          }
        }
        this.syncTabOverflow();
      }
    },

    /**
     * 笔记内容 → DOM 片段。
     * 内容里**混有**两类东西：
     *   · 用户写的 Markdown（`KH.Markdown.toFragment`）
     *   · 抓取字段生成的 `<table class="kh-table kh-table-fetch">` HTML（`KH.Fetch.rowsToTableHtml`）
     * 这类表格是本插件自己生成的**可信结构**，必须原样插入而不是当 Markdown 文本转义掉；
     * 因此先把表格片段摘出来，其余按 Markdown 渲染，最后按原顺序拼回。
     */
    noteFragment(doc, note) {
      const frag = doc.createDocumentFragment();
      const src = String(note == null ? '' : note);
      // 兼容不带 `kh-table-fetch` 标记的旧串（历史数据 / 已缓存的笔记内容），两种都认
      // `check` 分支只为**旧笔记**保留（2.0.2.2 生成的核对结论表还留在用户已存的笔记里，
      // 丢了它会被当纯文本原样吐出来、标签可见）；2.0.2.4 起不再生成该类表格。
      const re = /<table class="kh-table(?: kh-table-(?:fetch|check))?">[\s\S]*?<\/table>/g;
      let last = 0;
      let m;
      const pushMd = (text) => {
        if (!text) return;
        frag.appendChild(KH.Markdown.toFragment(text, doc));
      };
      while ((m = re.exec(src)) !== null) {
        pushMd(src.slice(last, m.index));
        /* 【2026-12-16】不再把存进笔记的 HTML 直接塞 innerHTML：经 DOMParser 惰性解析后
         * 按白名单逐节点重建（去脚本/事件属性/内联样式/危险协议），防页面内容伪造表格注入。 */
        const tmp = safeNoteTable(doc, m[0]);
        if (!tmp) { pushMd(m[0]); last = m.index + m[0].length; continue; }
        /* 字段标题格补一层 .kh-lbt：抓取表格是**存进笔记**的 HTML，历史笔记里没有这层包裹，
         * 只改生成侧等于只对新笔记生效。这里就地补（幂等：已包裹的不重复包），
         * 「标题可截断、内容不截断」才对**所有**笔记一致（见 STYLE 里 .kh-lbt 的说明）。 */
        const labelCells = tmp.querySelectorAll('td.kh-table-label');
        for (const td of Array.from(labelCells)) {
          const first = td.firstElementChild;
          /* 【2026-12-24 · 需求⑥】新版合并字段名标题：span.kh-lbt.kh-merge-title（最短名 + 上标数量）
           * + 隐藏的 .kh-table-all（全部字段名数据源），已是新版就不再动。 */
          if (first && first.tagName === 'SPAN' && first.classList && first.classList.contains('kh-merge-title')
            && first.getAttribute('data-kh-merge-more')) continue;
          const partsOfAll = (all) => {
            const out = []; let cur = '';
            const walk = (n) => {
              const ks = n.childNodes || [];
              for (let k = 0; k < ks.length; k++) {
                const c = ks[k];
                if (c.nodeType === 1) {
                  if (String(c.tagName || '').toUpperCase() === 'BR') { out.push(cur); cur = ''; }
                  else walk(c);
                } else if (c.nodeType === 3) cur += c.nodeValue || '';
              }
            };
            if (all) walk(all);
            out.push(cur);
            return out.map((s) => String(s || '').trim()).filter(Boolean);
          };
          const rebuildMerged = (parts, shortHint) => {
            let best = String(shortHint || '').trim();
            if (!best) {
              best = parts[0];
              for (let k = 1; k < parts.length; k++) if (parts[k].length < best.length) best = parts[k];
            }
            const clip = doc.createElement('span');
            clip.className = 'kh-lbt kh-merge-title';
            clip.setAttribute('data-kh-merge-more', '1');
            clip.textContent = best;
            const sup = doc.createElement('sup');
            sup.className = 'kh-table-sup';
            sup.textContent = String(parts.length);
            clip.appendChild(sup);
            const all = doc.createElement('span');
            all.className = 'kh-table-all';
            for (let k = 0; k < parts.length; k++) {
              if (k) all.appendChild(doc.createElement('br'));
              all.appendChild(doc.createTextNode(parts[k]));
            }
            return [clip, all];
          };
          /* 旧版合并行（details>summary 或 span.kh-lbt + details）：就地迁成新版结构，历史笔记同样变成
           * 「最短名²、点标题在顶层展开」，全部字段名一个不丢；幂等。 */
          if (first && first.tagName === 'DETAILS' && first.className === 'kh-table-more') {
            const sum = first.querySelector('summary');
            const all = first.querySelector('.kh-table-all');
            const parts = partsOfAll(all);
            const oldLbt = sum ? sum.querySelector('.kh-lbt') : null;
            const hint = oldLbt ? (oldLbt.getAttribute('title') || oldLbt.textContent || '') : '';
            td.removeChild(first);
            if (parts.length >= 2) {
              const nodes = rebuildMerged(parts, hint);
              td.appendChild(nodes[0]); td.appendChild(nodes[1]);
            } else {
              const span = doc.createElement('span');
              span.className = 'kh-lbt';
              span.title = hint || (parts[0] || '');
              span.textContent = hint || parts[0] || '';
              td.appendChild(span);
            }
            continue;
          }
          if (first && first.tagName === 'SPAN' && first.className === 'kh-lbt') {
            const next = first.nextElementSibling;
            if (next && next.tagName === 'DETAILS' && next.className === 'kh-table-more') {
              const parts = partsOfAll(next.querySelector('.kh-table-all'));
              const hint = first.getAttribute('title') || first.textContent || '';
              if (next.parentNode) next.parentNode.removeChild(next);
              if (parts.length >= 2) {
                const nodes = rebuildMerged(parts, hint);
                td.insertBefore(nodes[0], first);
                td.insertBefore(nodes[1], first);
                td.removeChild(first);
              }
            }
            continue;
          }
          if (first && first.className === 'kh-lbt') continue;
          /* 【2.0.2.17 需求①】字段名格只剩名字（后缀不再进笔记），于是这里回到最简单的一步：
           * 整格文本包进 `.kh-lbt` —— 截断只发生在视觉上，全文在 `title` 里可悬停读回。 */
          const txt = td.textContent || '';
          const span = doc.createElement('span');
          span.className = 'kh-lbt';
          span.title = txt;            // 全文在悬停里可读回，截断只发生在视觉上
          span.textContent = txt;
          td.textContent = '';
          td.appendChild(span);
        }
        frag.appendChild(tmp);
        last = m.index + m[0].length;
      }
      pushMd(src.slice(last));
      const noteImgs = frag.querySelectorAll('img');
      for (let i = 0; i < noteImgs.length; i++) prepareImgThumb(noteImgs[i]);
      return frag;
    },

    /** 用户关掉某条后重算（不重建注册表） */
    refresh() {
      const perfT0 = perfNow();
      perfCounters.refreshCalls++;
      if (!this.host) { perfCounters.refreshSkipped++; return; }
      /* 同步刷新拿的是最新数据，已排队的异步刷新就是多余的一帧。 */
      if (refreshQueue.pending) {
        cancelPendingRefresh(false);
        perfCounters.refreshSuperseded++;
      }
      const hits = (KH.registry && typeof KH.registry.all === 'function') ? KH.registry.all() : [];
      const effective = collectEffective(hits);
      this.render(head.build(effective, this.ignored, this.cfg), this.cfg);
      perfAddMs('refreshMs', 'refreshMaxMs', perfT0);
    },

    /** 异步事件（OCR/实体/核验）统一走这里：同一帧只保留一次刷新。 */
    requestRefresh(reason) { return requestPanelRefresh(reason); },

    /* 显隐写成**幂等**的：重复 show/hide 不再写 attribute（少一次 DOM 变更，
     * 也避免把 hidden 属性翻转成"每次重建都抖一下"） */
    show() { if (this.root && this.root.hidden) this.root.hidden = false; },
    hide() { if (this.root && !this.root.hidden) this.root.hidden = true; },

    /**
     * 【2.0.8.4 需求①】面板是不是"正开着"（用户看得见内容）。
     *
     * 只回答一件事：**现在有没有一块内容需要跟着页面变**。
     *   · 浮窗展开态（不是收成 FAB）⇒ 开；
     *   · 贴边摘要列展开 ⇒ 开；
     *   · 只剩一根贴边条 ⇒ 关（条子上只有条数，条数由命中集决定，命中变了自然会走整页重建）。
     *
     * 调度侧（`scheduler._drainMutations`）在 Relevance 判 'skip' 时拿它做兜底：
     * 开着才补跑一次 Consume，避免"页面换了内容、面板还是旧值"。
     */
    isOpen() {
      if (!this.root || this.root.hidden) return false;
      /* 收起态（FAB）不算打开：调度层据此判断"面板此刻有没有展开"。 */
      return !this.minimized;
    },

    /**
     * 重建前清底：**不动显隐**（只保留外壳）。
     *
     * 【为什么不能在这里 hide()】旧实现是 `this.hide()`，于是每个重建周期都
     * `hide()`（⑧Clear，rebuilder 的 feature clear 钩子）→ `show()`（⑦Consume 的 render）。
     * 而 `.khin-wrap[hidden]` 是 `display:none`，它会**取消** `.khin-panel` 的入场动画 `khin-in`
     * （opacity 0→1 / 160ms）；重新显示时动画**从 0 重播** → 面板整体闪一下。
     * 关键在于同一次同步管线里、clear 与 consume 之间**必然发生一次强制样式刷新**
     * （scanner / renderer / fetch 里都有 getComputedStyle / getBoundingClientRect），
     * 浏览器因此真的"看见"了 display:none —— 光看代码只觉得"hide 一下再 show"，
     * 完全不像 bug（真浏览器实测：面板 opacity 掉到 0；把该动画置空后 opacity 全程为 1）。
     *
     * 显隐的唯一决定权在 `render()`：有内容 → show()，无内容 → hide()；
     * 彻底下线走 clear({reason:'destroy'}) → destroy()。这与 note-card 是同一条纪律
     * （重建不碰交互 UI，见 note-card.js 顶部注释）。
     */
    emptyKeepShell() { /* 故意留空：重建期间不隐藏 */ },

    destroy() {
      /* 【P1】递增面板代数并撤掉本面板排队的异步刷新；旧回调晚到只能看到代数变化，
       * 不能对新挂载的面板再触发一次重绘。 */
      this.epoch = (this.epoch || 0) + 1;
      panelDetached = true;
      cancelPendingRefresh(true);
      cancelPanelAsyncTimers();
      this._riskLoading = false;
      /* 灯箱是挂在 document.body 上的单例：面板下线时它若还开着，会留下大图、图库引用与
       * document/window 捕获监听。必须连监听一起摘掉并移出 DOM，下次打开重新建干净的宿主。 */
      try {
        const lb = typeof document !== 'undefined' ? document.getElementById(LIGHTBOX_ID) : null;
        if (lb) {
          const lbRoot = lb.shadowRoot || null;
          if (typeof lb._destroy === 'function') lb._destroy();
          else {
            if (typeof lb._close === 'function') lb._close();
            if (lb.parentNode) lb.parentNode.removeChild(lb);
          }
          if (KH.Scheduler && typeof KH.Scheduler.unobserveShadowRoot === 'function') {
            if (lbRoot) KH.Scheduler.unobserveShadowRoot(lbRoot);
          }
        }
      } catch (e) { /* 灯箱清理失败不能阻断面板下线 */ }
      /* 【P1 压力验收】面板的 ShadowRoot 是调度器为“页面变化”挂上的观察目标；
       * 销毁后宿主已离场，若不摘掉，观察器与 Scheduler._shadowRoots 会一直保留整棵旧面板 DOM。 */
      try {
        if (this.root && KH.Scheduler && typeof KH.Scheduler.unobserveShadowRoot === 'function') {
          KH.Scheduler.unobserveShadowRoot(this.root);
        }
      } catch (e) { /* 清理观察目标失败不能阻断面板下线 */ }
      if (this.host && this.host.parentNode) this.host.parentNode.removeChild(this.host);
      this.host = null;
      this.root = null;
      this.resizeObs?.disconnect();
      this.resizeObs = null;
      this._lastPanelW = 0;
      this.panelEl = null;
      this.bodyEl = null;
      this.countEl = null;
      this.collapsedNotes.clear();
      this.expandedNotes.clear();
      /* 【2.0.8.4 需求④】对话面引用与本次会话的对话一起清（面板都下线了，留着只是悬空引用）。 */
      this.aiEl = null;
      this.aiListEl = null;
      this.aiMsgs = [];
      this.aiBusy = false;
      this.aiFiles = [];
      this.aiModels = [];
      this.aiWeb = true;
      /* 【2.0.17.3 · 用户 m25410】自动深查的队列与在飞表：面板下线就作废（结论已落缓存，下次重排）。
       * 【2.0.22.2 · 用户 m04212】但磁盘里那条 pending 占位**刻意留着**：重开时靠它显示
       * 「核验中」而不是重发；后台算完仍会把结论写回 khRiskAuditV1，刷新也不丢。 */
      /* 销毁前把防抖里最后一批 pending/结论交出去，不能直接 clearTimeout 丢掉；
       * 再取消等待定时器、作废在途 job 与内存缓存，重开时重新读盘（后台回写的结果才不会被旧占位挡住）。 */
      try {
        if (this._riskSaveTimer) { clearTimeout(this._riskSaveTimer); this._riskSaveTimer = 0; this.riskFlush(); }
      } catch (e) { /* 清理失败不影响下线 */ }
      if (this._riskAsks && this._riskAsks.size) {
        try { Array.from(this._riskAsks).forEach((fn) => { try { fn(); } catch (e) { /* 单个等待已结束 */ } }); } catch (e) { /* 忽略 */ }
        this._riskAsks.clear();
      }
      this._riskQueue = [];
      this._riskPending = {};
      this._riskJobs = {};
      this._riskRunning = false;
      this._riskNow = '';
      this._riskMap = null;
      /* 【2.0.20.8 · 稳定性体检】政策正文缓存/重试表随面板一起清：原来只有整页刷新才释放。 */
      this._policyCache = new Map();
      this._policyRetry = null;
      this._policyPending = null;
      this._policyRetryUsed = 0;
      /* 面板级实体缓存也随下线清空：虽有 200 条上限，但换页换案例后旧公司数据不再有用。 */
      this._entCache = new Map();
      this._entPending = new Map();
      this._defaultSaving = null;
      this.tab = 'note';
      /* 【2.0.8.5】长连接也要断：不断的话后台会在端口上继续推 chunk，面板对象却已经没了。 */
      if (this.aiPort) {
        try { this.aiPort.disconnect(); } catch (e) { /* 已经断了 */ }
        this.aiPort = null;
      }
      /* 注意：`panelEl` 已置空 ⇒ 下一轮 ensure() 造的空壳必然走建壳分支（否则面板永久空白）。 */
      this.dragState = null;
      this.ignored.clear();
      this.items = [];
      /* 【2.0.8.5】按 key 复用的表随面板一起清（宿主已拆，留着是指向已删除节点的引用）。 */
      this.cardMap = new Map();
      /* 置顶签名随面板一起清：下次 render 从干净态重建，别拿上一站（另一个页面/另一次启动）的
       * 置顶表去比"顺序变没变"。 */
      this.pinSig = '';
      /* 【2.0.4 需求④】复用缓存/签名随面板一起清：host 已经没了，留着只是悬空引用 */
      this.cardEls = [];
      this.cardNotes = [];
      this.ctxEl = null;
      this.ctxSigCache = null;
      if (this._thumbObs) { this._thumbObs.disconnect(); this._thumbObs = null; }
      imgThumbs.clear();
      /* 【P1】取消本标签页仍在后台排队的缩略图，正在 fetch 的也中止，位置留给前台页。 */
      try {
        if (KH.MSG && KH.MSG.IMG_THUMB_CANCEL && typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          const p = chrome.runtime.sendMessage({ type: KH.MSG.IMG_THUMB_CANCEL });
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } catch (e) { /* 扩展上下文失效时忽略 */ }
    }
  };

  /**
   * 【2.0.2.17 需求⑥ / 2.0.4 需求①】图片 OCR 命中成功 ⇒ 把图上的「键：值」并进抓取字段表。
   *
   * 【2.0.4 收严口径（用户裁决）】旧行为是"凡是命中行里的 `X：Y` 都进表"，范围太大：
   * `一对一时间选择范围11:30.` 被拆成「一对一时间选择范围 | 11:30.」塞进卡片。
   * 现在**必须先给那个词配后缀标记**（写在「图片固定词」的胶囊末尾，`#表` / `#kv` 都认）：
   *   · 没标记的词 ⇒ 只做命中判定，**一行都不进表**（不再有"所有词都生效"）；
   *   · 标记是**逐词**的，一个词误配不波及其它词；
   *   · 进表时**标题格 = 那个命中词本身**（不是图上认出来的任意文字），值 = 紧跟其后的分隔符之后的内容。
   * 分隔符适度放宽（用户口径）：`：`/`:`/`｜`/`|`/`＝`/`=`，以及**空白**（OCR 把「词 值」读散很常见）。
   * 表格形式（图里就是两格）也照这个口径：**首格必须等于命中词**，值取它后面的格子。
   *
   * 两条纪律不变：只取命中行（整篇 OCR 抄进卡片会把表格撑爆）；同一 `词+值` 只留一条。
   */
  /* 【2.0.8.6 需求③】OCR 进表正则的模块级缓存（见 ocrExtraRows 里的 matchersFor）。 */
  const MATCHER_MEMO = new Map();
  const MATCHER_MEMO_MAX = 200;
  const squashWs = (s) => String(s == null ? '' : s).replace(/\s+/g, '');
  /** 键值行：命中词 + 分隔符 + 值。`{也` 之外的标点不算分隔符（`一对一时间范围11:30` 因此不会误拆）。 */
  const KV_LEAD_SEP = /^(?:\s*[：:｜|＝=]\s*|\s+)(\S[\s\S]*)$/;
  /** 命中词做**字面**匹配（可以带正则元字符），词内允许被 OCR 读散出空白 */
  function kvLiteralRe(word, siblings) {
    const chars = String(word || '').trim().split('');
    if (!chars.length) return null;
    const body = chars.map((c) => c.replace(/[.*+?$()|[\]\\{}]/g, '\\$&')).join('\\s*');
    /* 【2.0.6.3 需求⑦】本词只是本卡另一个已配置词的**后半截**时（用户现场：「授权方」之于「被授权方」），
     * 要求它左边不是汉字 —— 否则找「授权方」会命中「被授权方：沈阳…」那一行，把被授权方的值当成
     * 授权方的值，合并后标题格里凭空多出一个「授权方」。
     * 只在"有更长的同名字段"时加这道闸：普通词照旧允许前面有别的字（2.0.4 需求① 的口径：
     * OCR 把标签读成「编号登记号」时仍算命中，不能被这条误杀）。 */
    const tail = (siblings || []).some((o) => {
      const t = String(o == null ? '' : o).replace(/\s+/g, '');
      const me = String(word || '').replace(/\s+/g, '');
      return t && t !== me && t.length > me.length && t.slice(-me.length) === me;
    });
    const head = (tail && /^[\u4e00-\u9fa5]/.test(chars[0])) ? '(?<![\u4e00-\u9fa5])' : '';
    try { return new RegExp(head + body, 'i'); } catch (e) { return null; }
  }
  /** 这一行里命中词之后的部分：`hit`=命中，`sep`=紧跟分隔符，`value`=分隔符之后的内容 */
  function kvSegInLine(line, re) {
    const m = re.exec(line);
    if (!m) return { hit: false, sep: false, value: '' };
    const after = line.slice(m.index + m[0].length);
    const v = KV_LEAD_SEP.exec(after);
    if (v) return { hit: true, sep: true, value: String(v[1]).trim() };
    /* 分隔符后面是空的 —— OCR 常把「值」换到下一行（`词：` / `值`） */
    return { hit: true, sep: /^\s*[：:｜|＝=]\s*$/.test(after), value: '' };
  }
  /* 【2.0.6.2 需求⑥】值**截到下一个字段名之前**：OCR 归行会把贴得很近的两条物理行并成一行
   * （`offscreen/ocr.js` 的 `stitchRows`），于是本行的值后面常跟着下一行的标签
   * （`授权人 沈阳…分公司 授权人 合肥…分公司`）。旧写法「取右侧全部格 / 取整行剩余」会把
   * 标签和下一行的值一起塞进这一格——用户看到的「一个单元格里有两个字段名」。
   * 判据只有一条：命中词（同一个词再出现一次也算，那已经是下一条）出现的位置就是边界。 */
  function kvCutValue(raw, matchers, self) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return s;
    let cut = s.length;
    for (const mt of matchers) {
      /* 自己第一次出现就是标签本身（可能落在首位）⇒ 从 1 开始找第二次 */
      const from = (mt.word === self) ? 1 : 0;
      const m = mt.re.exec(s.slice(from));
      if (!m) continue;
      const at = from + m.index;
      if (at > 0 && at < cut) cut = at;
    }
    return s.slice(0, cut).trim();
  }
  /** 这一格是不是「字段名」（命中词之一；后面紧跟值也算 ⇒ 按前缀认） */
  function kvIsLabelCell(text, matchers) {
    const t = squashWs(text);
    if (!t) return false;
    for (const mt of matchers) {
      const w = squashWs(mt.word);
      if (!w) continue;
      if (t === w) return true;
      if (w.length >= 2 && t.indexOf(w) === 0 && t.length <= w.length + 2) return true;
    }
    return false;
  }

  /* ---------------- 进表值按字段语义裁剪（2026-11-11 需求④） ----------------
   * 用户原话：「授权方、被授权方这种进表内容，能不能做个针对性优化，只取公司名，后面冗余部分不要。
   * 登记号同理，只要那一串代码。」
   * OCR 归行常把后面的「（以下简称"甲方"）」「证书号 xxx」「授权人 合肥…分公司」一起读进值里，
   * 这些是相邻信息不是本字段的值 —— 进表只留能对上的那一段。
   * 只对**明确语义**的字段动手（普通字段原样返回）：裁错比不裁更伤人。 */
  const KV_ORG_LABEL = /(授权方|被授权方|授权公司|被授权公司|著作权人|权利人|开发者|运营者|主办单位|公司名称|单位名称)/;
  const KV_CODE_LABEL = /(登记号|登记证书|证书号|软著登字|备案号|备案编号|编号|批号)/;
  const KV_LEAD_LABEL = /^(?:授权方|被授权方|授权公司|被授权公司|著作权人|权利人|开发者|运营者|主办单位|公司名称|单位名称|登记号|登记证书|证书号|软著登字第?|备案号|备案编号|编号)\s*[：:｜|]\s*/;
  const KV_ORG_TAIL_G = /(股份有限公司|有限责任公司|有限公司|集团有限公司|集团|分公司|公司|厂|中心|研究院|研究所|事务所|工作室|合作社|协会|基金会|学校|大学|学院|医院|银行|支行|经营部|服务部|商行)/g;
  /* 【2.0.11 · T2】强形状：字段名是用户自定义的（「证照号码」「资质编号」）时也要能裁出代码。
   * 只收**几乎不可能出现在公司名/正文里**的三种（用户拍板 3A：不收「第 N 号」与 6 位以上纯数字 ——
   * 「第3号仓库」「订单20240101」都会被误裁）。 */
  const KV_STRONG_CODE = [
    /\b\d{4}\s*SR\s*\d{5,}\b/i,
    /软著登字第\s*\d+\s*号/,
    /[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领]\s*ICP\s*[备证]\s*\d{4,}\s*号(?:\s*-\s*\d+[A-Za-z]?)?/i
  ];
  /* 正文词开头一律不裁（把一句话裁成半个公司名，比不裁更伤人）。 */
  const KV_ORG_PROSE = /^(?:本(?:协议|授权|证书|合同|文件|声明|承诺|页)|该|兹|经|由|根据|双方|甲乙|甲方|乙方|我司|本公司|特此)/;
  /* 空格后跟另一个字段标签 = 明确的截断证据（与 kvOrgHead 同一张表）。 */
  const KV_ORG_NOISE = /\s+(?=(?:授权人|被授权|许可人|被许可人|日期|期限|地址|电话|邮箱|联系人|法定代表人|统一社会信用代码|证书号|登记号|编号|签章|盖章))/;
  /* 单位名：**从值开头**就要是「名字 + 单位后缀」，中间不许有逗号/句号/顿号。 */
  const KV_ORG_NAME = /^[^\s，,；;。：:、]{2,40}(?:股份有限公司|有限责任公司|有限公司|集团有限公司|集团|分公司|公司|厂|中心|研究院|研究所|事务所|工作室|合作社|协会|基金会|学校|大学|学院|医院|银行|支行|经营部|服务部|商行)/;

  function kvTrimValue(label, raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return s;
    const lab = String(label == null ? '' : label);
    s = s.replace(KV_LEAD_LABEL, '').trim();
    if (!s) return s;
    if (KV_CODE_LABEL.test(lab)) {
      /* 登记号只要那一串代码：优先「2018SR458983」这种软著登记号，其次「第 N 号」，再次长编号。 */
      const pats = [
        /\d{4}\s*SR\s*\d{5,}/i,
        /软著登字第\s*\d+\s*号/,
        /第\s*\d+\s*号/,
        /[A-Za-z0-9][A-Za-z0-9-]{5,}/,
        /\d{6,}/
      ];
      for (const re of pats) {
        const m = re.exec(s);
        if (m) return m[0].replace(/\s+/g, '');
      }
      return s;
    }
    /* 【2.0.11 · T2】强形状优先：custom 字段名（「证照号码」「资质编号」）里带了软著/备案编号，
     * 直接取那一串。识别不出语义的普通字段仍然原样返回 —— 只有强形状才越界裁。 */
    const strong = kvStrongCode(s);
    if (strong) return strong;
    if (!KV_ORG_LABEL.test(lab)) {
      /* 自定义字段名下的公司名：值开头就是单位名、且确实带噪音尾巴才收口。 */
      return kvShapeOrg(s) || s;
    }
    return kvOrgHead(s);
  }

  function kvStrongCode(s) {
    const raw = String(s == null ? '' : s);
    for (const re of KV_STRONG_CODE) {
      const m = re.exec(raw);
      if (m) return m[0].replace(/\s+/g, '');
    }
    return '';
  }

  /* 【2.0.16.6 · 用户 m19162 问题② / m19982】「像是一串噪声」的值：只做**怀疑**，
   * 不改写、不改判定（用户 m19385 选 A：只提示，比对仍按字面做）。
   * 现场样本（真值「上海利多星证券咨询有限公司」）：
   *   「上海利多星证券咨城化 L派千夕日江光次沟古阳八司证券咨询有限公司」
   * 能从字面判的客观特征只有两条，且都是"OCR 抄花了"的形状：
   *   ① 两个汉字之间夹着**孤立的 1–2 个拉丁字母**（`化 L派`）—— 简称/代号不会这么写；
   *   ② 汉字之间夹着空格，且整段够长（正常单位名里没有这种空格）。
   * 判据取「① 且（② 或 汉字数 ≥ 24）」。以下都不误报：带括号别称、`3M中国`、`北京 ABC 科技`、
   * `华为 Mate 60`（字母≥3 或没有两侧汉字）。 */
  const KV_GARBLED_LONE = /[\u4e00-\u9fff][ \u3000]*[A-Za-z]{1,2}[ \u3000]*(?=[\u4e00-\u9fff])/;
  const KV_GARBLED_SPACE = /[\u4e00-\u9fff][ \u3000]+[A-Za-z\u4e00-\u9fff]/;
  function kvLooksGarbled(v) {
    const s = String(v == null ? '' : v);
    if (!s) return false;
    if (!KV_GARBLED_LONE.test(s)) return false;
    const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
    return KV_GARBLED_SPACE.test(s) || cjk >= 24;
  }

  /* 逐字沿用 2.0.11 之前组织类字段的裁剪顺序：噪音标签 → 前半段 → 最后一个单位后缀。 */
  function kvOrgHead(s) {
    /* OCR 归行把下一段信息用空格接在后面（「上海某某有限公司 授权人 合肥分公司」）：
     * 空格后是另一类字段的标签时，公司名到空格为止。 */
    let head = s;
    const noise = head.search(KV_ORG_NOISE);
    if (noise > 0) head = head.slice(0, noise).trim();
    /* 公司名：先在「（以下简称」「逗号/分号/句号/换行」「连续空白」处切出前半段；
     * 只有前半段自己带单位后缀才采用（避免把「北京某某科技（集团）有限公司」从括号处切断）。 */
    const cutAt = head.search(/[（(]\s*以下简称|[，,；;。\n]|\s{2,}/);
    if (cutAt > 0) {
      const pre = head.slice(0, cutAt).trim();
      KV_ORG_TAIL_G.lastIndex = 0;
      if (KV_ORG_TAIL_G.test(pre)) head = pre;
    }
    /* 取**最后一个**单位后缀作为结尾：「北京某某有限公司上海分公司」整名保留，
     * 「A公司（以下简称…）」已在前一步切成「A公司」。 */
    let end = -1;
    let m;
    KV_ORG_TAIL_G.lastIndex = 0;
    while ((m = KV_ORG_TAIL_G.exec(head))) end = m.index + m[0].length;
    /* 【2.0.16.4 · m19162】单位后缀后面紧跟括号别称时，别称属于同一家单位，不能切掉。
     * 用户现场：「著作权人：精河县融媒体中心（精河县广播电视台）」进表只剩「精河县融媒体中心」——
     * 因为 KV_ORG_TAIL_G 只在「中心」收口，而「电视台」不在表里。括号配平到右括号为止
     * （最多 3 组，防病态输入；找不到右括号就不动，宁可多留也不切半截）。 */
    if (end > 0) {
      let tail = end;
      for (let k = 0; k < 3; k++) {
        const open = head.charAt(tail);
        if (open !== '（' && open !== '(') break;
        const closeAt = head.indexOf(open === '（' ? '）' : ')', tail + 1);
        if (closeAt < 0) break;
        tail = closeAt + 1;
      }
      end = tail;
      head = head.slice(0, end);
    }
    return head.trim() || s;
  }

  function kvShapeOrg(s) {
    const raw = String(s == null ? '' : s);
    if (KV_ORG_PROSE.test(raw)) return '';
    if (!KV_ORG_NAME.test(raw)) return '';
    /* 只认「明确的截断证据」：空格后跟另一个字段标签，或「（以下简称」/逗号/句号。
     * 光有「单位后缀后面还跟着字」不算证据 —— 「北京某某有限公司 132 号」是正文值，裁了就是丢信息。 */
    const cut = KV_ORG_NOISE.test(raw) || /[（(]\s*以下简称|[，,；;。\n]/.test(raw);
    if (!cut) return '';
    const head = kvOrgHead(raw);
    return head !== raw ? head : '';
  }

  /* ---------------- 值被 OCR 换行拆到下一行（`词：` / `值`） ----------------
   * 只在「命中词后面紧跟着分隔符、但分隔符后是空的」时才往下看，且必须过三道闸，
   * 否则宁可不进表 —— 这条功能最贵的错误就是「拉一段无关正文进卡片」：
   *   ① 下一行自己长得像「字段：值」（有冒号且左边短）⇒ 认为那是另一条，不偷；
   *   ② 下一行含别的命中词 ⇒ 不偷（它属于那一条）；
   *   ③ 单行太长（> KV_NEXT_LEN）⇒ 多半是正文段落，停。
   * 最多吃 KV_NEXT_MAX 行（值本身再折一行还能接住，再长就停）。 */
  const KV_NEXT_MAX = 2;
  const KV_NEXT_LEN = 40;
  const KV_NEXT_LABEL = /^\s*[^\s：:｜|＝=]{1,16}\s*[：:]/;
  const KV_LEAD_ONLY = /^\s*[：:｜|＝=]\s*/;
  function kvNextValue(lines, from, word, matchers) {
    const parts = [];
    let used = 0;
    for (let i = from; i < lines.length && used < KV_NEXT_MAX; i++) {
      let t = String(lines[i] == null ? '' : lines[i]).trim();
      if (!t) continue;
      if (!used) t = t.replace(KV_LEAD_ONLY, '');   /* 万一分隔符自己也落在下一行开头 */
      if (!t) continue;
      used++;
      if (KV_NEXT_LABEL.test(t)) break;
      let otherWord = false;
      for (const mt of matchers) {
        if (mt.word === word) continue;
        if (mt.re.test(t)) { otherWord = true; break; }
      }
      if (otherWord) break;
      if (squashWs(t).length > KV_NEXT_LEN) break;
      parts.push(t);
    }
    return parts.join(' ').trim();
  }

  function ocrExtraRows(meta) {
    const ruleId = meta && meta.pinId;
    if (!ruleId || !meta.imgOcr) return [];
    if (!KH.ImgOcr || typeof KH.ImgOcr.items !== 'function') return [];
    /* 只有被标记的词才进表（唯一实现：`KH.ImgOcr.kvWords`，与匹配口径同一份标记语法） */
    const words = (typeof KH.ImgOcr.kvWords === 'function') ? (KH.ImgOcr.kvWords(meta.imgOcrKeyword) || []) : [];
    /* 【2.0.10.1 需求】证书/授权书的结构化自动抽取（`src/features/ocr-auto.js`）：
     * 用户点名「没配命中词就不进表」这件事 —— 它不依赖 `imgOcrKeyword`，所以
     * 词表为空时**不能**在这里提前返回；下面按条目调 `rowsFor(it)` 直接补行。 */
    const autoApi = KH.OcrAuto;
    const autoOn = !!(autoApi && typeof autoApi.rowsFor === 'function');
    if (!words.length && !autoOn) return [];
    /* 【2026-12-17 用户纠正】#期 是**字段级**许可，不是关键词级：同一个关键词下可以有多个
     * 抓取字段，只有自己带 `#期` 的字段才允许抽期限。这里按字段收集许可：
     *   · `授权书#图#期`：只给这个图片字段（it.label === 授权书）的 OCR 结果抽期限，行名归它；
     *   · `授权期限#期`（不带图）：独立的期限输出字段，在没有任何带图字段声明 #期 时，
     *     承接已识别的授权书/合作协议期限；
     *   · 其它没写 #期 的字段，连期限候选扫描都不进入。 */
    const termSpecs = [];   /* { label, aliases, img } */
    try {
      const P = KH.Fetch && KH.Fetch.parseLabelSpec;
      if (typeof P === 'function') {
        for (const raw of String(meta.fetchLabels == null ? '' : meta.fetchLabels).split(/[|｜\n]/).map((x) => x.trim()).filter(Boolean)) {
          const sp6 = P(raw);
          if (!sp6 || !sp6.term) continue;
          const lab6 = String(sp6.label || '').trim();
          if (!lab6) continue;
          termSpecs.push({ label: lab6, aliases: (sp6.termLabels || []).map((a) => String(a || '').trim()).filter(Boolean), img: !!sp6.imgOnly });
        }
      }
    } catch (e0) { /* 解析不出来就当没写（= 不抓） */ }
    const termFieldPolicy = (it) => {
      const lab = String((it && it.label) || '').trim();
      const own = termSpecs.filter((s) => s.label === lab);
      const anyImgTerm = termSpecs.some((s) => s.img);
      const active = own.length ? own : (anyImgTerm ? [] : termSpecs.filter((s) => !s.img));
      const names = [], aliases = [];
      for (const s of active) {
        if (names.indexOf(s.label) < 0) names.push(s.label);
        for (const a of s.aliases) if (aliases.indexOf(a) < 0) aliases.push(a);
      }
      return { names, aliases };
    };
    const curTerm = { names: [], aliases: [] };
    /* 【2.0.7.1 需求②】`#表` 词也认 `@字段名` 作用域：某字段配了限定词，就只用限定词补行。
     * 同一个 label 只算一次（`kvLiteralRe` 要编译正则）。 */
    /* 【2.0.8.6 需求③ 提速】`kvLiteralRe` 每次都要编译正则，而 `ocrExtraRows` 在每张卡、每轮
     * 重绘时都会跑一遍 —— 同一份词表 + 同一个作用域字段的结果**完全一样**。这里用一张有上限的
     * 模块级缓存把它接住：命中即复用编译好的正则，词表/作用域变了 key 就变，不会串味。
     * 缓存是软上限（400 条，超了整张清空）：词表是用户配置，规模有限，不做 LRU 也够。 */
    const memoKey = String(meta.imgOcrKeyword || '') + '\u0001' + String(meta.fetchLabels || '');
    const matcherCache = new Map();
    const matchersFor = (label, gate) => {
      const k = String(label || '') + '\u0001' + gate.names.join('\u0002') + '\u0001' + gate.aliases.join('\u0002');
      if (matcherCache.has(k)) return matcherCache.get(k);
      let ws = words;
      if (typeof KH.ImgOcr.scopedRaw === 'function' && typeof KH.ImgOcr.scopeKnown === 'function') {
        try {
          const known = KH.ImgOcr.scopeKnown({ meta: meta }) || [];
          const scoped = KH.ImgOcr.scopedRaw(meta.imgOcrKeyword, k, known);
          ws = (typeof KH.ImgOcr.kvWords === 'function') ? (KH.ImgOcr.kvWords(scoped) || []) : words;
        } catch (e) { ws = words; }
      }
      const memok = memoKey + '\u0001' + k + '\u0001' + ws.join('\u0002');
      if (MATCHER_MEMO.has(memok)) { matcherCache.set(k, MATCHER_MEMO.get(memok)); return MATCHER_MEMO.get(memok); }
      const out = [];
      for (const w of ws) {
        /* 期限类命中词在**扫描/取值之前**就按当前图片字段的 #期 许可裁决：
         * 这个字段没配 #期（gate.names 为空）或该词不归它的期限字段时，连 matcher 都不生成。 */
        if (looksTermLabel(w, gate)) {
          if (!gate.names.length) continue;
          if (!termLabelForRow(w, gate.names, gate.aliases)) continue;
        }
        const re = kvLiteralRe(w, ws);
        if (re) out.push({ word: String(w).trim(), re: re });
      }
      if (MATCHER_MEMO.size >= MATCHER_MEMO_MAX) MATCHER_MEMO.clear();
      MATCHER_MEMO.set(memok, out);
      matcherCache.set(k, out);
      return out;
    };
    let list = [];
    try { list = KH.ImgOcr.items() || []; } catch (e) { return []; }
    const out = [];
    const seen = new Set();
    /* 【2026-12-16 用户第 1 条】著作权人彻底退出 OCR 提取：即使是用户在 OCR 关键词里显式写了
     * `著作权人#表`，只要这张图被认作软著登记证书 / 电子版权证书 / 变更或补充证明，关键词路径
     * 也不许把它送进表。著作权人只由登记号核验命中后经 KH.RegVerify.officialRows 从官方回写。
     * 其它文档（授权书等）的既有 #表 关键词行为不变，避免误伤与证书无关的配置。 */
    const curDoc = { value: '' };
    function looksTermLabel(lab0, gate) {
      const s = String(lab0 == null ? '' : lab0);
      const g = gate || curTerm;
      return /期限|有效期|到期日|到期时间|到期日期|授权期|起止日期/.test(s)
        || g.names.indexOf(s) >= 0 || g.aliases.indexOf(s) >= 0;
    }
    function termLabelForRow(lab0, ns0, as0) {
      return (KH.OcrAuto && typeof KH.OcrAuto.termLabelFor === 'function')
        ? KH.OcrAuto.termLabelFor(lab0, ns0, as0) : '';
    }
    const OWNER_LABEL_RE = /^(著作权人|版权所有人|版权人|软件著作权人)$/;
    const pushRow = (label, value, src, kind, doc) => {
      const rawOwnerLabel = String(label == null ? '' : label).replace(/\s+/g, '');
      const docKind = doc || curDoc.value;
      if ((docKind === 'cert' || docKind === 'amend') && OWNER_LABEL_RE.test(rawOwnerLabel)) return;
      /* 【2026-12-16 用户第 4 条】期限类字段的唯一闸门：没配 #期（names6 为空）⇒ 无论来自
       * 结构化抽取还是用户 OCR 关键词命中，一律不进表；配了 #期 也要过 termLabelFor 归属校验
       * （默认名 / 字段名 / 别名），并归到用户起的字段名下。放在去重与清洗之前，早拦截。 */
      const rawLabel = String(label == null ? '' : label);
      const looksTerm = looksTermLabel(rawLabel, curTerm);
      if (looksTerm) {
        /* 第二道闸：当前图片字段没配 #期 一律不放行；配了才按字段名/别名归属并改名。 */
        if (!curTerm.names.length) return;
        const termWant = termLabelForRow(rawLabel, curTerm.names, curTerm.aliases);
        if (!termWant) return;
        if (termWant !== rawLabel) label = termWant;
      }
      /* 【2026-11-11 需求④】进表前按字段语义收窄：授权方/被授权方只留公司名、登记号只留代码。
       * 放在这一处，三条取值路径（表格格 / 文本行 / 下一行）一起生效。 */
      const v = kvTrimValue(label, value);
      if (!v) return;
      /* 【2.0.6.2 需求⑧】去重键压掉空白：OCR 同一个值在不同图里可能一个带空格一个不带，
       * 按原样比会把同一条信息记两遍（表格里就出现两行一样的）。
       * 【2.0.8.18】改用唯一口径 `keyOf`：全半角/零宽/大小写也一起折 —— 旧 `squashWs` 只挡空白，
       * `abfx` 与 `ａｂｆｘ`（全角）会被记成两行，正是用户说的"同一个值出现两次"。 */
      const TN = KH.TextNorm;
      const kLabel = TN ? TN.keyOf(label) : squashWs(label);
      const kValue = TN ? TN.keyOf(v) : squashWs(v);
      const sig = kLabel + '\u0000' + kValue;
      if (seen.has(sig)) return;
      seen.add(sig);
      /* 【2.0.8.18 P0.5】行上带来源：`from` 让"判定值来自哪张图的进表"可追溯，
       * 也是 `needInfo` 回落取值的依据（只按 `label` 匹配，不按图；同卡多图取并集）。
       * 用**不可枚举**属性：行的对外形状仍是 `{label, value}`（既有断言/深比较按这个形状写死，
       * 加一个可枚举字段会把它们全变红，而它们守的是"进表规则"，不是"行有几个字段"）。 */
      const row = { label: label, value: v };
      /* 【2.0.16.6】看着像 OCR 噪声的值仍照常进表（值不改、判定不变），只在行上打标记，
       * 渲染层据此标「识别可能有误」+ 悬停说明。不可枚举：行的对外形状仍是 `{label, value}`。 */
      if (kvLooksGarbled(v)) {
        const VIEW_S = (KH.OcrCopy && KH.OcrCopy.VIEW) || {};
        Object.defineProperty(row, 'suspect', { value: true, enumerable: false });
        Object.defineProperty(row, 'suspectTip', {
          value: String(VIEW_S.imgSuspectTip || ''), enumerable: false
        });
      }
      Object.defineProperty(row, 'from', {
        value: { src: String(src == null ? '' : src), label: label, kind: kind || 'static' },
        enumerable: false
      });
      /* 【2.0.19.2 · m02412 需求⑤】文档类型（cert / amend / auth …）也挂在行上（不可枚举）：
       * 进表后要拿它判「这张图是变更证明」。行对外形状仍是 {label, value}。 */
      if (doc) Object.defineProperty(row, 'doc', { value: String(doc), enumerable: false });
      if (looksTerm) {
        Object.defineProperty(row, 'termGate', {
          value: { names: curTerm.names.slice(), aliases: curTerm.aliases.slice() }, enumerable: false
        });
      }
      out.push(row);
    };
    for (const it of list) {
      /* 【2.0.6.1 需求⑦】把「行」与「命中」拉回同一条判据：条目真没命中就不该往表里塞行
       * （否则出现「表格里有这行，OCR 全文里却不高亮、图也没有红框」的自相矛盾画面）。
       * 【2.0.7.1 需求⑤】图片动态词是**或**：命中任意一个抓取值就算命中（`judgeInfo` 已按 OR 算好），
       * 不再因为"另一个值图上没出现"整条拦掉（旧行为是 `needMissingValues` 非空就 `continue`，
       * 静态词明明命中、表里却一行不出 —— 用户报的「#表 偶发不生效」）。
       * `matched` 缺失 = 老条目（没有判决信息），按 done 照旧放行。 */
      if (!it || it.ruleId !== ruleId || it.state !== 'done' || !it.text) continue;
      curDoc.value = '';
      try {
        curDoc.value = (autoOn && typeof autoApi.docOf === 'function') ? String(autoApi.docOf(it) || '') : '';
      } catch (eDoc) { curDoc.value = ''; }
      const gate = termFieldPolicy(it);
      curTerm.names = gate.names;
      curTerm.aliases = gate.aliases;
      const autoOpts = { allowTerm: curTerm.names.length > 0, termNames: curTerm.names.concat(curTerm.aliases) };
      /* 【2026-11-17】证书的结构化行（著作权人 / 登记号）不该被「图片命中词没中」连坐：
       * 没配或没中命中词时，rowsFor 仍会按文档类型给出这两行，用户报的「没自动提取进表」就是这条门禁吞的。
       * 但**词表行（词 | 值）仍要求命中**，否则出现「表格有行、图上却没有红框」的自相矛盾画面。 */
      const pushAutoRows = () => {
        if (!autoOn) return;
        let autoRows = [];
        try { autoRows = autoApi.rowsFor(it, autoOpts) || []; } catch (e) { autoRows = []; }
        for (const ar of autoRows) pushRow(ar.label, ar.value, ar.src, 'auto', ar.doc);
      };
      if (Array.isArray(it.matched) && !it.matched.length) { pushAutoRows(); continue; }
      const matchers = matchersFor(it.label, curTerm);
      if (!matchers.length && !autoOn) continue;
      const rawLines = String(it.text).split(/\r?\n/);
      for (let li = 0; li < rawLines.length; li++) {
        const line = rawLines[li].trim();
        if (!line) continue;
        const cells = (it.lineList && it.lineList[li] && it.lineList[li].cells) || [];
        for (const mt of matchers) {
          /* ① 表格形式：搜到「格文本 == 命中词」的格 ⇒ 值 = 它后面的格（标题格就是那个词） */
          let vi = -1;
          for (let i = 0; i < cells.length; i++) {
            if (squashWs(cells[i] && cells[i].t) === squashWs(mt.word)) { vi = i; break; }
          }
          let rowDone = false;
          if (vi >= 0 && vi < cells.length - 1) {
            /* 【2.0.6.2 需求⑥】值只取到**下一个字段名之前**：被 `stitchRows` 并进来的下一行
             * 标签格（`cells.slice(vi+1)` 原本一路吃到行尾）不算值。 */
            const parts = [];
            for (let i = vi + 1; i < cells.length; i++) {
              const t = String((cells[i] && cells[i].t) || '').trim();
              if (!t) continue;
              if (kvIsLabelCell(t, matchers)) break;
              parts.push(t);
            }
            const value = kvCutValue(parts.join(' '), matchers, mt.word);
            if (value) { pushRow(mt.word, value, it.src); rowDone = true; }
          }
          if (rowDone) continue;
          /* ② 文本行：命中词 + 分隔符 + 值（**标题格必须是这个词**，值只取分隔符之后） */
          const seg = kvSegInLine(line, mt.re);
          if (!seg.hit) continue;
          if (seg.value) { pushRow(mt.word, kvCutValue(seg.value, matchers, mt.word), it.src); continue; }
          /* ③ 值被 OCR 换行拆到下面（图里是 `词：值`，识别成 `词：` / `值`）：
           * 只认「词后紧跟着分隔符」这一种（表格里词格后为空也算），其余一律不往下看。 */
          if (!seg.sep && vi < 0) continue;
          if (seg.sep && vi >= 0 && vi < cells.length - 1) continue; /* 后面有格但为空 ⇒ 不偷下一行 */
          const next = kvNextValue(rawLines, li + 1, mt.word, matchers);
          if (next) pushRow(mt.word, kvCutValue(next, matchers, mt.word), it.src);
        }
      }
      /* 【2.0.10.1 需求】证书/授权书的结构化行：`kind:'auto'` 让「值是自动抽的」可追溯，
       * 与用户命中词抽出来的行同表展示、同一套去重（同 label 同 value 不会出两行）。 */
      if (autoOn) {
        let autoRows = [];
        try { autoRows = autoApi.rowsFor(it, autoOpts) || []; } catch (e) { autoRows = []; }
        for (const ar of autoRows) pushRow(ar.label, ar.value, ar.src, 'auto', ar.doc);
      }
    }
    curDoc.value = '';
    /* 【2.0.19.2 · m02412 需求⑤】同一登记号既有证书又有「变更或补充证明」时，**旧主体不进表**：
     * 用户现场（图二）：证书写 上海能诚商务咨询有限公司、变更证明写「变更后内容：上海能诚一数健康
     * 科技有限公司」，两条都进表 ⇒ 动态词比对拿到的是旧著作权人。
     * 判据只用**同一登记号**（不是公司名远近）：变更证明自己就带登记号，这是唯一可靠的配对依据。
     * 只在"确实读到变更后主体"时才压旧值，抽不到就两边都留着 —— 宁可多一行，也不静默删证据。 */
    try {
      const amendRegs = new Set();
      const certRegBySrc = new Map();
      const OWNER_RE = /著作权人|版权所有人|版权人/;
      for (const row of out) {
        const doc = row.doc || '';
        if (doc !== 'amend' && doc !== 'cert') continue;
        const src = row.from && row.from.src;
        if (!src) continue;
        if (row.label === '登记号' && row.value) {
          if (doc === 'cert') certRegBySrc.set(src, String(row.value));
          else amendRegs.add(String(row.value));
        }
      }
      if (amendRegs.size) {
        for (let i = out.length - 1; i >= 0; i--) {
          const row = out[i];
          if (row.doc !== 'cert' || !OWNER_RE.test(String(row.label || ''))) continue;
          const reg = certRegBySrc.get(row.from && row.from.src);
          if (reg && amendRegs.has(reg)) out.splice(i, 1);
        }
      }
    } catch (e) { /* 保底：任何异常都不动表（宁可多一行旧主体，也不丢用户已经看到的内容） */ }
    /* 【2.0.19.25 · 用户 m12696】同一来源、同一标签出现「一条是另一条子串」时只留长的。
     * 现场：著作权人既有公司全名，又多出一条只有「股份有限公司」的残片（OCR 把换行拆开了）。
     * 判据收得很紧：同 src、同标签、短值 ≥4 字、短值是长值的子串 —— 「张三 / 张三丰」这种不会被吞。 */
    try {
      const K2 = (KH.TextNorm && typeof KH.TextNorm.keyOf === 'function')
        ? KH.TextNorm.keyOf : (x) => String(x == null ? '' : x).trim().toLowerCase();
      for (let i = out.length - 1; i >= 0; i--) {
        const a = out[i];
        const av = String((a && a.value) || '').replace(/\s+/g, '');
        if (av.length < 4) continue;
        for (let j = 0; j < out.length; j++) {
          if (i === j) continue;
          const b = out[j];
          if (!b) continue;
          if (K2(String(b.label || '')) !== K2(String(a.label || ''))) continue;
          if (String((a.from && a.from.src) || '') !== String((b.from && b.from.src) || '')) continue;
          const bv = String(b.value || '').replace(/\s+/g, '');
          if (bv.length > av.length && bv.indexOf(av) >= 0) { out.splice(i, 1); break; }
        }
      }
    } catch (e) { /* 保底：去重出问题也不动表 */ }
    /* 【2.0.19.2 需求⑥】期限行：每条抓取规则能单独关掉、也能点名只抓哪几个期限字段，
     * 进表的值统一成「至 yyyy-mm-dd」（终期）。用户口径 m02473：「自动抓取的期限字段改为可配置
     * （指定哪些抓、哪些不抓），进表统一为『至yyyy-mm-dd』」。 */
    try {
      const TERM_RE = /期限|有效期|到期日|到期时间|到期日期|授权期|起止日期/;
      const m6 = meta || {};
      /* 【2.0.19.3 · m03229 ④】改成**字段级**：抓取字段里写了 `#期` 才自动收期限行（`#期=别名` 补证书里的叫法）。
       * 【2.0.19.6 · 用户 m04768】一个字段都没写 ⇒ **一行期限都不收**。原话：「既然改成了可配置，
       * 历史的词没配置，就不应该再有。只有去配置了才有。」——期限从"默认全抓"改成"点名才抓"。
       * 只有期限类标签受这条影响；著作权人 / 登记号是证书写死的两行，不受影响。 */
      for (let i = out.length - 1; i >= 0; i--) {
        const row = out[i];
        const lab = String((row && row.label) || '');
        /* 每行只认它被抽取时所属字段的 #期 许可；不拿同一关键词下别的字段来放行。 */
        const gate6 = row && row.termGate;
        const configuredTerm = !!(gate6 && (gate6.names.indexOf(lab) >= 0 || gate6.aliases.indexOf(lab) >= 0));
        if (!TERM_RE.test(lab) && !configuredTerm) continue;
        /* 【2.0.19.7 · 用户 m05263】归属判据收在 ocr-auto.termLabelFor 里（纯函数，可单测）：
         * 旧判据只认"字段名 == 行标签"，而行标签固定是「授权期限」⇒ 字段起名「有效期#期」就整行被删，
         * 用户看到的就是"配了不生效"。返回 '' = 这次不抓这一行。 */
        if (!gate6 || !gate6.names || !gate6.names.length) { out.splice(i, 1); continue; }
        const want = termLabelForRow(lab, gate6.names, gate6.aliases || []);
        if (!want) { out.splice(i, 1); continue; }
        /* 【2.0.19.25 · 用户 m12696】记下这一行期限归哪个字段；多个字段都写了 #期 时，
         * 下面按这个标记把同名期限行合并成一行，不再出现两条一模一样的「授权期限」。 */
        row.termOf = want;
        if (want !== lab) {
          /* 改成用户起的字段名；已经有同名的行就不改（宁可留着「授权期限」，也不制造两行同名） */
          const taken = out.some((r) => r !== row && String((r && r.label) || '') === want);
          if (!taken) row.label = want;
        }
        if (KH.OcrAuto && typeof KH.OcrAuto.termEnd === 'function') {
          try { row.value = KH.OcrAuto.termEnd(row.value); } catch (e2) { /* 原样保留 */ }
        }
      }
      /* 同名期限行合并：抽出来的是**文档级同一段时间**，多字段 #期 不该重复成多行。
       * 值不同就用「 / 」并列（例如两份授权书日期不同），一行看全。 */
      const termSeen = new Map();
      for (let i = out.length - 1; i >= 0; i--) {
        const row = out[i];
        if (!row || !row.termOf) continue;
        const k = String(row.label || '');
        const prev = termSeen.get(k);
        if (!prev) { termSeen.set(k, row); continue; }
        const pv = String(prev.value || '');
        const rv = String(row.value || '');
        if (rv && pv.indexOf(rv) < 0) prev.value = pv ? (pv + ' / ' + rv) : rv;
        out.splice(i, 1);
      }
    } catch (e) { /* 保底：期限过滤出问题也不动表 */ }
    return out;
  }

  /**
   * 从注册表命中里筛出"内容有效的"重要命中。
   *
   * 抓取内容与**触发判据**都在这里结算一次（唯一出口）：
   *   · 触发判据（策划案 §7.5 坑 15 / 附录A §8）：配了 fetchLabels 的「仅抓取」命中，
   *     必须按标签**确实抓到内容**才算这条记录有效；抓不到 → 不显示、**不回退抓标题右格**。
   *   · 每轮重建都重算（值后到/异步填充后自动补上），不缓存"未命中"结论。
   */
  function collectEffective(hits) {
    const perfT0 = perfNow();
    perfCounters.collectCalls++;
    const list = (hits || []).filter(h => h && h.meta && h.meta.important);
    const effective = [];
    /* 【每轮重建复用抓取结果】否则大表格上**每个命中**都会重新枚举整张表 →
     * O(命中数 × 单元格数)，实测 1734 命中要 31 秒（页面卡死）。
     * 见 Fetch.blockFor 的说明：同一张表 + 同一组标签，结果完全相同。 */
    const fetchCache = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;
    for (const h of list) {
      try {
        h.meta.fetchHtml = (KH.Fetch && h.textNode)
          /* 【2.0.19.3 · m03229 ②③】图片占位与展示字数都改成**字段级**（跟着字段串的 `#占` / `~N` 走），
           * 这里不再传关键词级开关 —— 否则等于给整条规则的所有字段一起生效。 */
          ? (KH.Fetch.blockFor(h.textNode, h.meta.fetchLabels, fetchCache, h.meta.fetchScope,
            ocrExtraRows(h.meta)) || '')
          : '';
      } catch (err) {
        h.meta.fetchHtml = '';
      }
      // 仅抓取：抓不到内容即视为无内容（旧版 v1.13.6「空值守卫」）
      if (h.meta.fetchOnly && !h.meta.fetchHtml) continue;
      effective.push(h);
    }
    perfAddMs('collectMs', 'collectMaxMs', perfT0);
    return effective;
  }

  /* =================== 注册为 Feature（⑦Consume 消费者） =================== */

  if (KH.features) {
    KH.features.register('important-note', {      /** @param {object[]} hits 注册表全量命中 @param {object} cfg 当前配置 */
      consume(hits, cfg) {
        const list = (hits || []).filter(h => h && h.meta && h.meta.important);
        /* 右键识别的图与重要笔记**共用这块面板**：只要还有右键识别的图，panel.host 不存在时也得建出来，
         * 否则"这个词没开重要笔记、只有右键结果"就永远看不到东西（用户 m00001 ②）。 */
        const ctxCount = (KH.ImgOcr && typeof KH.ImgOcr.items === 'function')
          ? KH.ImgOcr.items().filter((it) => it && it.via === 'contextMenu').length : 0;
        if (!list.length && !ctxCount && !panel.host) return;    // 从没出现过：连外壳都不造
        panel.render(head.build(collectEffective(hits), panel.ignored, cfg), cfg);
      },

      clear(root, opts) {
        const reason = (opts && opts.reason) || 'rebuild';
        if (reason === 'destroy' || root) panel.destroy();
        /* 切标签页（visibility）：保持原有"收起"语义（隐藏的标签页不绘制，观感无差；
         * 但语义上"暂停即收起"仍是旧口径，不擅自改） */
        else if (reason === 'visibility') panel.hide();
        /* 重建（rebuild）：**绝不动显隐** —— 否则入场动画每次重建都重播 → 闪烁 */
        else panel.emptyKeepShell();
      }
    });
  }

  /* 图片识别的结果是**异步**回来的（OCR 在 offscreen 文档里跑），面板得自己刷新，
   * 不能等下一次页面重建 —— 否则用户要等页面变动才看见识别结果。
   * 右键识别同样走这条路：受理即展示（pending 行）与结果回来都在 `renderImg` 里落地。
   * 灯箱还开着时也要跟着刷（全文栏与「OCR 识别/隐藏全文」按钮的换脸都靠它）。
   * 【2.0.2.17 需求⑥】OCR 命中后笔记里要多出「键：值」行 ⇒ 结果变化时**笔记也要重建**；
   * 用指纹挡一道，避免每个条目每次状态抖动都把整块笔记重画一遍。 */
  let ocrNoteSigSeen = '';
  function ocrNoteSig() {
    if (!KH.ImgOcr || typeof KH.ImgOcr.items !== 'function') return '';
    try {
      /* 【2.0.6.2 需求①】指纹里要包含**命中词内容**而不只是条数：把命中词换成一个等长的词
       * （或同一条条目换了规则/换了动态值）时旧写法指纹不变 ⇒ 笔记表不重画，用户看到"加了词却没变"。 */
      return (KH.ImgOcr.items() || []).map((it) => [
        it && it.ruleId, it && it.key, it && it.state,
        String((it && it.text) || '').length,
        ((it && it.matched) || []).map((m) => String((m && m.text) || '')).join('|'),
        ((it && it.needMissingValues) || []).join('|'),
        /* 【2.0.23.31】比对结论变化（基准晚到、缺项/命中变化）也要触发笔记表重建，
         * 否则只有图片标框和行色更新，字段表内的核对结论仍停在上一帧。 */
        (it && it.cmp) ? [
          String(it.cmp.state || ''),
          ((it.cmp.items || []).map((x) => [
            String((x && x.name) || ''), (x && x.ok) ? '1' : '0',
            Number((x && x.values) || 0)
          ].join(','))).join('|')
        ].join('/') : ''
      ].join(':')).join(';');
    } catch (e) { return ''; }
  }
  /* 【2.0.22.9 · P2-3】每条 OCR 回执都全量重画：40 张图的场景里 `renderImg` + `ocrNoteSig`
   * （遍历所有条目拼串）+ `refresh` 会在同一帧里被叫几十次，长任务叠起来就是卡顿。
   * 现在只置脏、用 rAF 合并到下一帧画一次；同一帧内来多少条结果都只画一遍。 */
  let ocrDirty = false;
  let ocrRaf = 0;
  let ocrRafTimer = false;
  let panelDetached = false;
  function cancelPanelAsyncTimers() {
    if (ocrRaf) {
      try {
        if (ocrRafTimer) clearTimeout(ocrRaf);
        else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(ocrRaf);
      } catch (e) { /* 已触发 */ }
      ocrRaf = 0;
    }
    ocrRafTimer = false;
    ocrDirty = false;
    if (entReadyTimer) { clearTimeout(entReadyTimer); entReadyTimer = 0; }
    entReadyNames.length = 0;
  }
  function flushOcrChanges() {
    ocrRaf = 0;
    if (!ocrDirty) { perfCounters.ocrFlushSkipped++; return; }
    ocrDirty = false;
    if (panelDetached && !panel.host) { perfCounters.ocrFlushSkipped++; perfCounters.ocrStaleDrops++; return; }
    perfCounters.ocrFlushCalls++;
    panel.renderImg();
    const perfSigT0 = perfNow();
    const sig = ocrNoteSig();
    perfAddMs('ocrSigMs', 'ocrSigMaxMs', perfSigT0);
    if (sig !== ocrNoteSigSeen) {
      ocrNoteSigSeen = sig;
      perfCounters.ocrSigChanged++;
      if (panel.host) { perfCounters.ocrRefreshes++; panel.requestRefresh('ocr'); }     // OCR 行可能刚补进抓取字段表
    }
    const h = document.getElementById(LIGHTBOX_ID);
    if (h && typeof h._apply === 'function') h._apply();
  }
  function scheduleOcrFlush() {
    perfCounters.ocrScheduleCalls++;
    if (panelDetached && !panel.host) { perfCounters.ocrStaleDrops++; ocrDirty = false; return; }
    ocrDirty = true;
    if (ocrRaf) {
      perfCounters.ocrCoalesced++;
    }
    if (ocrRaf) return;
    if (typeof requestAnimationFrame === 'function') {
      ocrRafTimer = false;
      ocrRaf = requestAnimationFrame(flushOcrChanges);
    } else {
      ocrRafTimer = true;
      ocrRaf = setTimeout(flushOcrChanges, 16);
    }
  }
  if (KH.ImgOcr && typeof KH.ImgOcr.onChange === 'function') {
    /* 【2.0.22.9 · P2-2】`onChange` 现在返回注销函数：本模块是单例、注册一次，但要拿住它，
     * 页面卸载时能真正摘掉（旧实现只 push 不 pop，重载页面后旧回调仍在 notify 里被唤醒）。 */
    const offOcr = KH.ImgOcr.onChange(scheduleOcrFlush);
    if (typeof offOcr === 'function' && typeof window !== 'undefined') {
      window.addEventListener('pagehide', offOcr, { once: true });
    }
  }

  /* 【用户 m07376 问题二】后台查到了晚到的法人结果 ⇒ 先把值塞进面板缓存，再重画一次。
   * 重画走 `panel.refresh()`：复用卡会再次调用 `paintEntity`；这一步的查询命中面板缓存，
   * 不会再发网络请求。若卡片暂时在别的页（已摘下 DOM），签名已清掉，切回时同样能画出。
   * 节流 300ms：同一张卡的两个公司名可能先后回来，别连着重画两次。 */
  let entReadyTimer = 0;
  const entReadyNames = [];
  function onEntityReady(msg) {
    const name = String((msg && msg.name) || '').trim();
    const rep = String((msg && msg.rep) || '').trim();
    if (!name || !rep) return;
    if (panel._entCache && typeof panel._entCache.set === 'function') {
      panel._entCache.set(name, { rep: rep, source: String((msg && msg.source) || ''), at: Date.now() });
      if (panel._entCache.size > CACHE_MAX_ENTRIES) {
        const first = panel._entCache.keys().next();
        if (!first.done) panel._entCache.delete(first.value);
      }
    }
    if (!panel.host) return;
    if (entReadyNames.indexOf(name) < 0) entReadyNames.push(name);
    if (entReadyTimer) return;
    const epoch = panel.epoch || 0;
    entReadyTimer = setTimeout(() => {
      entReadyTimer = 0;
      entReadyNames.length = 0;
      if (panel.host && (panel.epoch || 0) === epoch) panel.requestRefresh('entity-ready');
    }, 300);
  }
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage &&
      typeof chrome.runtime.onMessage.addListener === 'function') {
    const MSG = (KH && KH.MSG) || {};
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.type !== MSG.ENTITY_READY) return;
      try { onEntityReady(msg); } catch (e) { /* 重画失败不影响主流程 */ }
    });
  }

  /* 【2026-12-15 · 用户需求④】全局 Shift 轻点切换重要笔记面板。
   * 捕获阶段装在 document 上，不要求面板或其中的按钮有焦点；只认“单独按一下 Shift”：
   * 按下后若又按了别的键、按住 Shift 点了鼠标、拖选或窗口失焦，这次都不触发。
   * 输入控件内也不接管（Shift 用于大小写/选字），只在事件冒到页面其它处理器前拦截。 */
  let shiftTap = null;
  let panelShiftBound = false;
  const isShiftKey = (e) => e && (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight');
  const isTypingTarget = (e) => {
    const t = (e && e.composedPath && e.composedPath()[0]) || (e && e.target);
    if (!t || t.nodeType !== 1) return false;
    if (t.isContentEditable) return true;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')) return true;
    return !!(t.closest && t.closest('[contenteditable="true"]'));
  };
  function bindPanelShiftShortcut() {
    if (panelShiftBound || typeof document === 'undefined' || !document.addEventListener) return;
    panelShiftBound = true;
    document.addEventListener('keydown', (e) => {
      if (isShiftKey(e)) {
        if (e.repeat) return;
        if (shiftTap) { shiftTap.used = true; return; }
        shiftTap = { code: e.code || e.key, used: false };
        return;
      }
      if (shiftTap) shiftTap.used = true;
    }, true);
    document.addEventListener('keyup', (e) => {
      if (!shiftTap || !isShiftKey(e)) return;
      const tap = shiftTap;
      if (e.code && tap.code && e.code !== tap.code) return; // 另一只 Shift 还按着：等它抬起
      shiftTap = null;
      if (tap.used || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      if (isTypingTarget(e)) return;
      let toggled = false;
      try { toggled = panel.toggleByShiftShortcut(); } catch (err) { toggled = false; }
      if (toggled) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    document.addEventListener('pointerdown', () => { if (shiftTap) shiftTap.used = true; }, true);
    document.addEventListener('mousedown', () => { if (shiftTap) shiftTap.used = true; }, true);
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('blur', () => { shiftTap = null; });
    }
  }
  bindPanelShiftShortcut();

  /* A-02：官方主体由 RegVerify 的核验事实驱动，笔记只负责按统一数据源重绘。
   * 不再在徽标绘制时直接改某一格 DOM——复用旧卡、重开面板、复制/导出和下游比对都必须看到同一结果。 */
  if (KH.RegVerify && typeof KH.RegVerify.subscribe === 'function') {
    KH.RegVerify.subscribe(function () {
      try { if (panel.host) panel.requestRefresh('reg-verify'); } catch (e) { /* 面板尚未挂载 */ }
    });
  }

  /* `paintHits` 直接导出给单测：灯箱要在垫片里走完 openLightbox 那条路成本太高（宿主/影子根/
   * 相册/停靠都在里面），而这个函数是纯 DOM 构造，喂文本就能验。
   * `markPdf` 同理由：三态判据（蓝/绿/红）就是这条需求的验收点，不该为了测它去搭整块面板。 */
  KH.ImportantNote = {
    panel, head, collectEffective, refresh: function () { panel.refresh(); }, IMG_PROTOCOL_OK, paintHits, paintOcrTable, cmpTipOf, ocrHits, ocrExtraRows, applyImgMarksTo, markPdf: markOnePdf, tintRow,
    perfSnapshot,
    /* 【2.0.8.7】合并闸门是「图这次真的 OCR 命中才出行」的判据所在 —— 纯函数 + 只读
     * `KH.ImgOcr.items()`，导出给单测，免得为了验一条判定去搭整块面板。 */
    mergeRowsFor, ocrFieldHit, rowBgOf, catOf,
    /* 【2.0.11 · T2】值裁剪是纯函数、没有别的入口 —— 导出给单测钉住五类既有裁剪与三条强形状。 */
    _trimValue: kvTrimValue,
    /* 【2.0.16.6】噪声嫌疑判据（纯函数）：单测钉住"只提示不改值"这条口径。 */
    _looksGarbled: kvLooksGarbled,
    _fitLabelCaps: fitLabelCaps,
  _decorateCopyFields: decorateCopyFields,
    _syncValCopy: syncValCopy,
    _flashCopyDone: flashCopyDone,
    _setVerdictMark: setVerdictMark,
    _clipValueBoxes: clipValueBoxes,
    /* 【2.0.20.4】灯箱入口导出给单测：钉住「关掉再开，滚轮/load/resize 仍在」这条回归。 */
    openLightbox,
    /* 【2.0.26 · P2-A】缩略图进 DOM 前的接线导出给单测：钉住「原图不会先直连一次」。 */
    _prepareImgThumb: prepareImgThumb,
    _noteCopySafeNode: noteCopySafeNode,

  };

  /* 深查结论可能由后台或另一个 frame 写入 storage：监听 khRiskAuditV1 的增量变更并只刷相关徽标。
   * 监听器挂在模块单例上一次，随内容脚本卸载自动释放，不为每次面板打开累积。 */
  function onRiskStorageChanged(changes, area) {
    if (area !== 'local' || !changes || !changes.khRiskAuditV1) return;
    if (!panel || !panel.host || !panel._riskMap || typeof panel.applyRiskDisk !== 'function') return;
    try { panel.applyRiskDisk(changes.khRiskAuditV1.newValue); } catch (e) { /* 面板正在关闭 */ }
  }
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function') {
    chrome.storage.onChanged.addListener(onRiskStorageChanged);
  }
})();
