/* ============================================================================
 * content/content.js · 内容脚本入口（唯一启动点）
 * ----------------------------------------------------------------------------
 * 职责只有四件事，**不含任何业务逻辑**（铁律 §2：不许自己实现管线）：
 *   1. 调用 `KH.boot()` 启动
 *   2. 监听 storage 变化 → `KH.applyConfig()`
 *   3. 响 background 的快捷键消息（切换全局 / 切换本标签页禁用态 / 打开设置）
 *   4. 页面卸载时 `KH.destroy()`
 * ========================================================================= */

(function () {
  'use strict';

  if (window.__KH_CONTENT_BOOTED__) return;   // 防重复注入（all_frames + 动态注入可能叠加）
  window.__KH_CONTENT_BOOTED__ = true;

  const KH = window.KH;
  if (!KH) {
    console.warn('[KH] 核心模块未加载，内容脚本退出');
    return;
  }

  /* 消息常量提到最前：启动阶段（下面 ①）就要用它问后台"本标签页是否被临时禁用"，
   * 而它原来声明在 ③ 消息路由那一节（顺序一颠倒就是 undefined）。 */
  const MSG = KH.MSG;

  /* ---------------- ① 启动 ---------------- */

  /* 【2.0.23.35 专注模式】生命周期只有两种：运行态 / 专注休眠态。
   * 休眠态（专注模式开启、本页不在专注页也不是临时启用页）连 boot 都不调用，
   * 不装观察器、不跑高亮/OCR/政策缓存/PDF 暂存；消息只做轻量状态同步。
   * 所有上下线都排进同一条串行链，后到的 FOCUS_CHANGED 不会被在途 boot 反超。 */
  let focusDormant = false;
  let runtimeStarted = false;
  let reconcileChain = Promise.resolve();
  let pdfStashTried = false;
  let policyCacheTried = false;
  /* 【标签生命周期收紧】隐藏不再是销毁条件：旧页切走后保留运行态，只有
   * 新标签页**真的启动高亮**（内核 markState(true) → 上报 TAB_HIGHLIGHT_ACTIVE →
   * 后台核实前景后广播 TAB_OTHER_HIGHLIGHTED）才让隐藏旧页销毁。切到黑名单/非白名单/
   * 临时禁用/专注外等不触发高亮的页面时旧页原样保留，切回零 boot/零重建。 */
  let hideSuspendTimer = null;
  let backgroundSuspended = false;
  function isHiddenNow() {
    return document.visibilityState === 'hidden' || document.hidden === true;
  }
  function cancelHideSuspend() {
    if (hideSuspendTimer) { clearTimeout(hideSuspendTimer); hideSuspendTimer = null; }
  }
  function releaseTabResources() {
    try {
      if (KH.Fetch && typeof KH.Fetch.clearLocalPdfCache === 'function') KH.Fetch.clearLocalPdfCache();
    } catch (e) { /* ignore */ }
    try {
      if (MSG.TAB_SUSPEND && chrome && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        const p = chrome.runtime.sendMessage({ type: MSG.TAB_SUSPEND });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) { /* 扩展上下文失效时忽略 */ }
  }

  /** 真正进入高亮态才向后台报告；是否销毁别的标签页由后台核实前景后决定。 */
  function notifyHighlightActive() {
    if (focusDormant || backgroundSuspended || isHiddenNow()) return;
    if (!runtimeStarted || !(KH.state && KH.state.siteEnabled)) return;
    try {
      if (!MSG.TAB_HIGHLIGHT_ACTIVE || !chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') return;
      const p = chrome.runtime.sendMessage({ type: MSG.TAB_HIGHLIGHT_ACTIVE });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (err) { /* 后台没醒/扩展上下文失效：下次状态变化再报 */ }
  }

  /**
   * 【2.0.7.2 需求⑤】先把"本标签页是否被标签页级临时禁用"对齐，再 boot。
   * 为什么必须问后台：`chrome.storage.session` 只有扩展自己的页面与后台能读，内容脚本读不到；
   * tabId 也只有后台从 `sender.tab` 拿得到。判定留在后台，本页只把结论交给
   * `SiteRules.markTabDisabled()` —— 门禁唯一实现仍是 `SiteRules.shouldHighlight`。
   * 问不到（后台还没醒 / 扩展上下文刚失效）按"未禁用"处理，并把标记归零：
   * 宁可高亮，也不要因为一次通信失败把整页静默关掉，更不能让上一次的禁用态粘在本页。
   */
  async function syncTabDisabled() {
    let off = false;
    let focus = { mode: false, allowed: true, role: 'off' };
    let reachable = true;
    try {
      const r = await chrome.runtime.sendMessage({ type: MSG.TAB_DISABLED_QUERY });
      off = !!(r && r.ok && r.disabled);
      /* 【2.0.23.32 需求⑦】专注态与禁用态同一条回执带回：只有专注页 / 被临时启用的标签页 allowed=true */
      if (r && r.ok && typeof r.focusMode === 'boolean') {
        const role = typeof r.focusRole === 'string'
          ? r.focusRole
          : (r.focusMode ? (r.focusAllowed !== false ? 'temp' : 'other') : 'off');
        focus = { mode: r.focusMode, allowed: r.focusAllowed !== false, role: role };
      }
    } catch (e) {
      off = false;
      focus = { mode: false, allowed: true, role: 'off' };   // 通信失败按放行处理（与上面 off=false 的取舍一致）
      reachable = false;
    }
    if (KH.SiteRules && KH.SiteRules.markTabDisabled) KH.SiteRules.markTabDisabled(off);
    if (KH.SiteRules && KH.SiteRules.markFocus) KH.SiteRules.markFocus(focus);
    return { off: off, focus: focus, reachable: reachable };
  }

  /** 进入专注休眠：摘掉所有调度/视觉/注册表/悬窗，但保留消息监听等轻量入口。 */
  function enterFocusDormant() {
    if (focusDormant) return;
    focusDormant = true;
    backgroundSuspended = false;
    cancelHideSuspend();
    runtimeStarted = false;
    if (KH.Scheduler && KH.Scheduler.cancelInactiveClear) KH.Scheduler.cancelInactiveClear();
    try {
      if (KH.state && KH.state.booted) KH.destroy();
    } catch (err) { console.error('[KH] 进入专注休眠时下线失败', err); }
    /* 专注外休眠与后台休眠承担同样的资源责任：页面仍开着但不再执行，
     * 本地 PDF 缓存与后台为该标签页排队的任务也必须一起释放，不能等到标签关闭。 */
    releaseTabResources();
    markState(false);
  }

  /** 进入后台休眠：不保留高亮 DOM/命中表/识别与面板缓存；只保留轻量消息入口。 */
  function enterBackgroundSuspend() {
    cancelHideSuspend();
    if (backgroundSuspended && !runtimeStarted) return;
    backgroundSuspended = true;
    runtimeStarted = false;
    try {
      if (KH.state && KH.state.booted) KH.destroy();
    } catch (err) { console.error('[KH] 进入后台休眠时下线失败', err); }
    releaseTabResources();
    markState(false);
  }

  /** 只有后台认领的「专注标签页」本身（owner）才保留；临时启用页和普通页不算。 */
  function isFocusOwner(info) {
    return !!(info && info.mode === true && info.allowed !== false
      && info.gated !== true && info.role === 'owner');
  }

  /** 真正启动一次；先对齐标签页禁用态与专注态，专注外的页面绝不 boot。 */
  async function reconcileNow(kind) {
    const sync = await syncTabDisabled();
    const f = sync.focus || { mode: false, allowed: true, role: 'off' };
    if (f.mode && f.allowed === false) {
      enterFocusDormant();
      return false;
    }
    /* 已运行的页面隐藏后保留现场（不限专注 owner）：只有新页真的触发高亮的广播、
     * 或隐藏期间失去专注资格/被站点禁用，才回收。初始就在后台的页仍不 boot。 */
    if (isHiddenNow()) {
      const keepRunning = runtimeStarted && !focusDormant
        && kind !== 'tab-disabled' && kind !== 'site'
        /* 专注模式关闭/身份失效的配置变更仍要清掉后台运行态；普通切页不在此列。 */
        && (kind !== 'focus' || (f.mode === true && f.allowed !== false));
      if (!keepRunning) {
        enterBackgroundSuspend();
        markState(false);
        return false;
      }
      return !!(KH.state && KH.state.siteEnabled);
    }
    /* 已休眠且后台暂时问不到：保守继续睡，等下一次推送/FOCUS_CHANGED 再唤醒。 */
    if (!sync.reachable && focusDormant) {
      markState(false);
      return false;
    }
    if (KH.Scheduler && KH.Scheduler.cancelInactiveClear) KH.Scheduler.cancelInactiveClear();
    backgroundSuspended = false;
    /* 已经在运行且仍被允许（专注页 / 临时启用页 / 模式已关）：只同步标记，不 boot、不重建。 */
    if (runtimeStarted && !focusDormant && kind !== 'tab-disabled' && kind !== 'site') {
      return !!(KH.state && KH.state.siteEnabled);
    }
    focusDormant = false;
    runtimeStarted = true;
    let ok;
    try {
      ok = await KH.boot();
    } catch (err) {
      /* 启动失败必须允许下一次 FOCUS_CHANGED 重试，不能把 runtimeStarted 卡在 true。 */
      runtimeStarted = false;
      throw err;
    }
    /* 休眠期间跳过的机会式工作，这次真正被唤醒后补一次（不重复做）。 */
    runPdfStash();
    if (document.readyState === 'complete') runPolicyCache();
    return ok;
  }

  /** 生命周期/门禁任务共用一条串行链：配置热更新与专注、禁用、站点变更不能互相反超。 */
  function enqueueReconcile(task) {
    const job = reconcileChain.then(task, task);
    reconcileChain = job.then(() => {}, () => {});
    return job;
  }

  function reconcileTabState(kind) {
    return enqueueReconcile(() => reconcileNow(kind));
  }

  /** 先对齐标签页状态、再按需启动（第一次 / 从专注休眠唤醒才 boot） */
  function bootWithTabState() {
    return reconcileTabState('boot');
  }

  /**
   * 就绪标记（`<html data-kh-state="on|off">`）—— 实现已收敛到内核 `KH.markState`
   * （原因：URL 变化触发的那次重评走内核 `boot()`，不经过内容脚本的这几条路径，
   *  标记必须由内核统一发布才不会停在旧值）。这里保留同名转调，避免调用点散落。
   */
  function markState(ok) {
    if (KH.markState) { KH.markState(ok); return; }
    try { document.documentElement.setAttribute('data-kh-state', ok ? 'on' : 'off'); }
    catch (err) { /* documentElement 不可写时忽略 */ }
  }

  /* ---------------- ①b 机会式缓存：用户已经打开过的政策页 ----------------
   * 【2.0.14.6 · A 档】面板读隐私政策时不再开新标签页（C 档），可这类页多半要 JS 渲染，
   * 静态抓取读不到正文。那就别抓：用户自己打开它的时候，正文已经在 DOM 里了，抄一份送后台存缓存。
   * 于是「用户点开过一次」之后，面板判定的就是同一份正文。只读本页、只写缓存，不发任何网络请求。
   * 只做顶层 frame（子 frame 的正文属于别的页面），且要求地址像政策页、正文够长，避免把正常页面塞进缓存。 */
  /* 【2.0.15 · P5】URL 判据收窄：原来含 statement / protocol 这些**宽词**，
   * 「/statement/」直接命中银行对账单，整页正文就被抄进缓存 —— 这是隐私事故。
   * 现在只认政策/协议语义强的词，正文里还要求出现隐私/协议字样（见下）。 */
  const POLICY_URL_RE = /(privacy|privac|policy|ysxy|yinsi|zhengce|guize|pact|agreement|terms|xieyi)/i;
  /* 正文里必须有政策/协议语义：光看 URL 不够（对账单页面也可能带 policy 字样的路径）。 */
  const POLICY_TEXT_RE = /(隐私|个人信息|用户信息|个人数据|政策|协议|授权)/;
  function cachePolicyText() {
    try {
      if (window.top !== window) return;
      const u = String(location.href || '').split('#')[0];
      if (!/^https?:\/\//i.test(u) || !POLICY_URL_RE.test(u)) return;
      /* innerText 不含 shadow DOM：扩展自己画的卡片/面板不会混进正文（它们都在 shadowRoot 里）。 */
      const body = document.body ? String(document.body.innerText || '') : '';
      if (body.replace(/\s+/g, '').length < 400) return;
      if (!POLICY_TEXT_RE.test(body)) return;
      /* 只送 4 万字（后台缓存上限同为 4 万字）：再多也存不下，白白拷贝一次。
       * 敏感信息筛查（账单/证件号/银行卡）由后台 Policy.rememberText 统一做。 */
      chrome.runtime.sendMessage({ type: MSG.POLICY_CACHE, url: u, text: body.slice(0, 40000) }, () => {
        void chrome.runtime.lastError;   // 后台没醒/上下文失效：静默放弃，下次浏览再补
      });
    } catch (e) { /* 读不到就下次再说：缓存是加分项，不许影响高亮 */ }
  }
  function runPolicyCache() {
    if (focusDormant || backgroundSuspended || isHiddenNow() || policyCacheTried) return;
    policyCacheTried = true;
    cachePolicyText();
  }
  if (document.readyState === 'complete') setTimeout(runPolicyCache, 2000);
  else window.addEventListener('load', () => setTimeout(runPolicyCache, 2000), { once: true });

  function runPdfStash() {
    if (focusDormant || backgroundSuspended || isHiddenNow() || pdfStashTried) return;
    pdfStashTried = true;
    try { if (KH.Fetch && KH.Fetch.applyPdfStash) KH.Fetch.applyPdfStash(); } catch (e) {}
  }

  /* 可见性入口常驻且很轻：隐藏只保留现场，不排销毁；切回若仍在运行只同步状态。 */
  document.addEventListener('visibilitychange', () => {
    if (isHiddenNow()) return;
    cancelHideSuspend();
    reconcileTabState('visible').then((ok) => markState(ok)).catch((err) => {
      markState(false);
      console.error('[KH] 切回前台恢复失败', err);
    });
  });
  if (KH.Scheduler) KH.Scheduler._externalLifecycle = true;
  /* 内核 boot/applyConfig/URL 重评真正进入高亮态时统一经此回调上报（含 SPA 路由切换）。 */
  KH.onHighlightState = function (on) { if (on) notifyHighlightActive(); };

  bootWithTabState().then((ok) => {
    markState(ok);
    console.debug('[KH] boot', ok ? '高亮态' : '未启用',
      'v' + (chrome.runtime.getManifest ? chrome.runtime.getManifest().version : '?'),
      'build ' + (KH.BUILD_TIME || 'dev'));
  }).catch((err) => {
    markState(false);
    console.error('[KH] boot 失败', err);
  });

  /* 【2.0.14.7 · B 档】页面被「同标签页跳转抓取」带走又拨回来时，地址存在后台：
   * 重新注入后按控件令牌认领（见 fetch.js 的 applyPdfStash）。 */
  setTimeout(runPdfStash, 1200);

  /* ---------------- ② 配置热更新 ---------------- */

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || focusDormant || !runtimeStarted) return;
      /* 【2.0.15 · P3-A】只把**已知配置键**送进 applyConfig。
       * 病理：这里原来把每个变更键的 newValue 原样塞进 patch，而 applyConfig 首行是
       * 宽容 merge（未知键保留）⇒ 政策正文缓存 / 企业缓存 / OCR 模型与语言包标记这些
       * 几十 KB～几 MB 的对象从此常驻**每个标签页**的 state.config。
       * configSig 的 noop 只挡住了「不再重建页面」，没挡住这份内存与 IPC。
       * 判据与 config.js 的 storageKeys() 同一份（defaults 的键），不另立清单。 */
      const known = (KH.Config && KH.Config.storageKeys) ? KH.Config.storageKeys() : null;
      const patch = {};
      let n = 0;
      for (const k of Object.keys(changes)) {
        if (known && known.indexOf(k) < 0) continue;
        patch[k] = changes[k].newValue;
        n++;
      }
      if (!n) return;
      /* applyConfig 会**复核站点门禁**（白名单 / 禁用本站 / 全局开关都走这条路径），
       * 返回的 siteEnabled 是这次热更新后的真实状态，就绪标记必须跟着它走 ——
       * 否则白名单生效、高亮已经下线，标记却仍停在 on（诊断与回归都会看错）。 */
      KH.applyConfig(patch)
        .then((res) => markState(!!(res && res.siteEnabled)))
        .catch(err => console.error('[KH] 配置热更新失败', err));
    });
  } catch (err) {
    console.warn('[KH] storage.onChanged 不可用（扩展上下文已失效？）', err);
  }

  /* ---------------- ③ 快捷键 / 消息路由（统一协议，禁止硬编码字符串） ---------------- */

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || !msg.type) return false;
      switch (msg.type) {
        case MSG.GLOBAL_CHANGED:
          /* 全局开关也要过门禁：全局开了但本站被白名单排除 / 被临时禁用时，
           * 实际仍处于失效态 —— 标记与回执都按 applyConfig 的真实结果给。 */
          enqueueReconcile(async () => {
            if (focusDormant || backgroundSuspended || isHiddenNow()) {
              markState(false);
              return { ok: true, globalEnabled: !!msg.value, siteEnabled: false, suspended: true };
            }
            const res = await KH.applyConfig({ globalEnabled: !!msg.value });
            const on = !!(res && res.siteEnabled);
            markState(on);
            return { ok: true, globalEnabled: !!msg.value, siteEnabled: on };
          }).then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e) }));
          return true;

        case MSG.TAB_DISABLED_CHANGED: {
          /* 【2.0.7.2 需求⑤】后台刚改了本标签页的禁用态：**当场重评、当场上下线**，
           * 不许等下一次 boot —— 用户点了按钮，页面就该立刻变灰（或立刻恢复高亮）。 */
          if (KH.SiteRules && KH.SiteRules.markTabDisabled) KH.SiteRules.markTabDisabled(!!msg.disabled);
          reconcileTabState('tab-disabled').then(ok => markState(ok))
            .catch(e => console.error('[KH] 标签页禁用态热更新失败', e));
          return false;   // 后台推送，不需要回执（它只关心"该页有没有收到"）
        }

        case MSG.FOCUS_CHANGED: {
          /* 【2.0.23.35】专注开关 / 专注页 / 临时启用清单变了：串行对齐真实角色。
           * 专注外页面进入休眠（不 boot）；仍被允许的页面只同步标记，绝不因切页广播重建。 */
          reconcileTabState('focus').then(ok => markState(ok))
            .catch(e => console.error('[KH] 专注模式热更新失败', e));
          return false;
        }

        case MSG.SITE_CHANGED: {
          /* 【2.0.22】站点级（siteDisabledMap）变更：后台唯一写通道落盘后广播过来。
           * 旧版这条消息**没有接收方** —— 发出去没人管，设置页改了站点规则，页面要等
           * 下次刷新才变（体检 DUP/D01）。这里只做"按当前配置重评一遍"，判定仍由
           * SiteRules 那份真值表给，不在消息里传结论。 */
          const changedHost = msg && msg.host;
          if (changedHost && changedHost !== location.hostname) return false;   /* 别的站点，与我无关 */
          reconcileTabState('site').then(ok => markState(ok))
            .catch(e => console.error('[KH] 站点级门禁热更新失败', e));
          return false;
        }

        case MSG.TAB_SWITCH:
          /* 【2.0.6.2 需求⑤】切页了：新页可不可高亮由本页自己按配置判（SiteRules 唯一实现）。
           * 不可高亮 ⇒ 本页（即将看不见的那个页）什么都不清；可高亮 ⇒ 完全清理。
           * 返回 false：不需要回执，等它自己算完。 */
          if (!focusDormant && KH.Scheduler && typeof KH.Scheduler.noteTabSwitch === 'function') {
            KH.Scheduler.noteTabSwitch(msg && msg.url);
          }
          return false;

        case MSG.TAB_OTHER_HIGHLIGHTED: {
          /* 另一个标签页真的启动高亮了：只回收当前已隐藏的运行态；可见页/休眠页不动。
           * 放进串行链，避免与正在进行的 FOCUS_CHANGED/配置热更新互相反超。 */
          enqueueReconcile(async () => {
            if (!isHiddenNow() || !runtimeStarted || focusDormant) return;
            enterBackgroundSuspend();
            markState(false);
          }).catch((err) => console.error('[KH] 切换高亮页回收失败', err));
          return false;
        }


        case MSG.STATE_QUERY: {
          /* 回执带上**判定原因**（哪一条门禁关的）：弹窗/徽标直接展示结论，
           * 不必各自再猜一遍"为什么关"（旧版只回布尔，于是两处各写一份解释）。 */
          const gate = (KH.SiteRules && KH.SiteRules.explain)
            ? KH.SiteRules.explain(location.hostname, location.href, KH.config || {})
            : null;
          sendResponse({
            ok: true,
            siteEnabled: !!KH.state.siteEnabled,
            siteCode: gate ? gate.code : '',
            siteReason: gate ? gate.reason : '',
            /* 【2.0.7.2 需求⑤】本标签页是否被标签页级临时禁用（弹窗据此把按钮显示成"恢复"）。
             * 内容脚本读不到 session 区，这个标记是它启动时/收到推送时由后台告诉它的。 */
            tabDisabled: !!(KH.SiteRules && KH.SiteRules.isTabDisabled && KH.SiteRules.isTabDisabled()),
            /* 【2.0.23.32 需求⑦】专注模式：本页此刻是否处于专注外（弹窗再向后台问角色来定按钮文案） */
            focusMode: !!(KH.SiteRules && KH.SiteRules.focusInfo && KH.SiteRules.focusInfo().mode),
            focusAllowed: !(KH.SiteRules && KH.SiteRules.focusInfo && KH.SiteRules.focusInfo().gated),
            globalEnabled: !!(KH.config && KH.config.globalEnabled),
            hits: KH.registry.size,
            rules: KH.rules.length,
            version: KH.version,
            // 扩展点登记情况（诊断用；UN-06 据此验证"新功能只注册不改内核"）
            adapters: KH.Compiler ? KH.Compiler.adapters.names() : [],
            probes: KH.Scanner ? KH.Scanner.probes.names() : [],
            features: KH.features ? KH.features.names() : []
          });
          return false;
        }

        /* ---- 只读诊断（P1/P2 之后新增）----
         * popup 的「🩺 诊断」按钮读它：重建次数 / 最近触发来源 / 仅消费次数 / 最近一次相关性判定 /
         * 高亮组与命中规模 / 图片识别的排队情况。**只读**，不改任何行为，
         * 用来回答"这个页面为什么重建这么多次、为什么卡"（见 tests/E2E-REPORT.md K54）。 */
        case MSG.DEBUG_DIAG: {
          sendResponse(KH.diagnostics ? KH.diagnostics() : { ok: false, error: 'KH.diagnostics 不可用' });
          return;
        }

        default:
          return false;
      }
    });
  } catch (err) {
    console.warn('[KH] runtime.onMessage 不可用', err);
  }

  /* ---------------- ④ 卸载 / 前后退缓存（bfcache） ---------------- */

  /**
   * 【进入 bfcache 时**不要**下线】用户实测过一类"刷新就好"的毛病，这也是一条：
   * 旧实现在 `pagehide` 里**无条件** `destroy()`，而页面进入"后退/前进缓存"时同样会发
   * `pagehide`（此时 `event.persisted === true`，页面只是被冻结、随时会原样恢复）——
   * 下线把高亮与全部状态清掉，而恢复时没有任何事件把它救回来（全库此前没有 `pageshow` 处理）
   * → 从缓存回来的页面永久不高亮，只能刷新。
   * 所以：`persisted === true`（进缓存）→ 什么都不做，保持现成状态，恢复即可用；
   *       `persisted === false`（真卸载）→ 照旧下线，释放资源。
   */
  window.addEventListener('pagehide', (e) => {
    if (e && e.persisted) return;
    cancelHideSuspend();
    backgroundSuspended = true;
    runtimeStarted = false;
    try { KH.destroy(); } catch (err) { /* 页面正在销毁，忽略 */ }
    releaseTabResources();
    markState(false);
  });

  /**
   * 【从 bfcache 恢复 → 重新启动一次】兜底：万一状态已被清掉（例如真卸载路径先跑过、
   * 或浏览器/扩展更新导致旧上下文失效），恢复时必须能自己站起来，而不是等用户刷新。
   * `boot()` 本身幂等（内部先 destroy 再按最新配置上线），在这里调用是安全的。
   */
  window.addEventListener('pageshow', (e) => {
    if (!(e && e.persisted)) return;
    /* 走 bootWithTabState 而不是裸 boot：在缓存里待着的时候，这个标签页可能刚被禁用
     * （它收不到那条推送），恢复时必须重新问一次，否则会带着旧结论上线。 */
    bootWithTabState().then(markState).catch((err) => {
      markState(false);
      console.error('[KH] bfcache 恢复后重启失败', err);
    });
  });
})();
