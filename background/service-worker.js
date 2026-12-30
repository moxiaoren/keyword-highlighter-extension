/**
 * background/service-worker.js · 后台（MV3 Service Worker）
 * ----------------------------------------------------------------------------
 * 职责（严格限定，不含任何高亮业务逻辑）：
 *   1. 安装/更新：写默认值、打开欢迎页
 *   2. 快捷键：转发成统一消息给当前标签页 / 打开设置页
 *   3. 消息路由：统一走 `KH.MSG` 协议常量，禁止硬编码字符串
 *   4. 图标状态：随 globalEnabled 切换亮/灰图标
 *
 * 【2026-10-05 用户口径】后台不再做任何"线上更新"：`background/update-checker.js`、6h 轮询 alarm、
 * 动作栏 ↑ 徽标、`kh:update:*` 两条消息全部删除。更新通道只剩用户自己的本机开关
 * （`chrome.storage.local.khUpdateChannel`，读写见 src/core/channel.js），后台不再读它。
 *
 * 版本号唯一真源：manifest.json（本文件只读，不定义版本字面量）。
 */
'use strict';

importScripts('../src/core/protocol.js', '../src/core/config.js', '../src/core/host-net.js', '../src/core/text-norm.js', '../src/features/compare/core.js', '../src/platform/storage.js', '../src/features/site-rules.js', 'tab-disabled.js', 'focus-mode.js', 'pdf-cache.js', 'ocr.js', 'entity.js', 'policy.js', 'taiji.js', 'ai.js', 'jiuwen.js');
/* 【2.0.22 唯一写通道】后台也能调 `Store.patch`：storage.js 是"写"的唯一信封，
 * 后台不再自带 `chrome.storage.local.set`（S4 门禁：全仓只允许 storage.js 里出现 set）。
 * site-rules.js 进后台是为了让「站点门禁判定」也只有一份：设置页徽标不再去问内容脚本
 * （问的是自己所在的标签页 → 结构性死按钮，见体检 CONF-02）。 */

const MSG = self.KH.MSG;
/* 【2.0.7.2 需求⑤】标签页级临时禁用的状态机（storage.session 读写 + 关标签页清键）在旁边的模块里，
 * 这里只做路由与"改完推给那个标签页"。 */
const TabDisabled = self.KH.TabDisabled;
/* 【2.0.23.32 需求⑦】专注模式：会话级的「专注页 / 临时启用清单」在旁边的模块里，判定唯一口径是 FocusMode.stateFor。 */
const FocusMode = self.KH.FocusMode;

/** 版本唯一来源：manifest */
function currentVersion() {
  try { return chrome.runtime.getManifest().version || '0.0.0'; } catch (e) { return '0.0.0'; }
}

/* ---------------- 图标 ---------------- */

async function updateIcon(globalEnabled) {
  const suffix = globalEnabled ? '' : '-paused';
  const path = {
    16: chrome.runtime.getURL(`icons/icon16${suffix}.png`),
    32: chrome.runtime.getURL(`icons/icon32${suffix}.png`),
    48: chrome.runtime.getURL(`icons/icon48${suffix}.png`),
    128: chrome.runtime.getURL(`icons/icon128${suffix}.png`)
  };
  try { await chrome.action.setIcon({ path }); } catch (e) { console.warn('[KH] 更新图标失败', e); }
}

/* ---------------- 标签页广播 ---------------- */
async function broadcast(type, payload) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map(t => chrome.tabs.sendMessage(t.id, Object.assign({ type }, payload || {})).catch(() => {})));
}

/** 【2.0.7.2 需求⑤】只推给某一个标签页：标签页级禁用的"点完立刻生效"全靠这条
 *  （用户点完按钮不刷新页面就该变灰 / 复原，不能等下一次 boot）。
 *  发不到就当没发过 —— 该页没有内容脚本（chrome:// 内部页、刚打开还没注入）时，
 *  它下次 boot 会自己来问 `TAB_DISABLED_QUERY`。 */
async function notifyTabDisabled(tabId, disabled) {
  if (tabId == null) return;
  try { await chrome.tabs.sendMessage(tabId, { type: MSG.TAB_DISABLED_CHANGED, disabled: !!disabled }); }
  catch (e) { /* 见上：没有接收方是正常情况，不是错误 */ }
}

/** 【2.0.14.4 需求】快捷键要"看得见"：标签页级禁用在黑名单页上按下去，页面本来就没高亮，
 *  肉眼看不到任何变化 ⇒ 用户以为快捷键没生效（用户 m12534 的原话就是「点不了/没反应」）。
 *  用 action 徽标闪一下 OFF / ON 1.6 秒当回执，完了清空（徽标平时为空，不占位、不劫持别处）。 */
/** action 徽标 / 悬停提示的**唯一**写入口：快捷键回执与「本标签页为什么不高亮」常驻态
 *  都从这里走，别再各写一份 chrome.action.setBadgeText —— 两处并写时，后写的会把前一处
 *  还没到点的回执提前清掉。`tabId` 给了就**只画那个标签页**：徽标本来就是分标签页的，
 *  常驻态不分标签页的话，一处禁用会让所有标签页都顶着 OFF。 */
function setActionBadge(text, tabId) {
  const opt = (tabId == null) ? { text: text || '' } : { text: text || '', tabId: tabId };
  try { chrome.action.setBadgeText(opt); } catch (e) { /* 扩展已卸载：忽略 */ }
}

/** 悬停提示（同样分标签页）：禁用态要在这里说清"为什么不高亮"和"去哪儿恢复" */
const ACTION_TITLE_DEFAULT = '关键词高亮';
function setActionTitle(title, tabId) {
  const t = String(title || ACTION_TITLE_DEFAULT);
  const opt = (tabId == null) ? { title: t } : { title: t, tabId: tabId };
  try { chrome.action.setTitle(opt); } catch (e) { /* 同上 */ }
}

/* ---------------- 本标签页状态 → 徽标/悬停（【2.0.22 · 用户 m01957】） ----------------
 * 用户口径：本标签页禁用不该点开弹窗才看得出来；**其他禁用原因（黑名单网址等）也要标明**，
 * 并且统一 —— 不要每个入口各画一套。
 * 所以这里只做两件事：① 用站点门禁的唯一真值表算出这一页**为什么**不高亮；
 * ② 把原因码交给 `SiteRules.paintOf(code)` 那张唯一的映射表（徽标字 / 底色 / 悬停文案）。
 * 本文件里**不许**出现按原因码决定徽标的 `if/switch`：加一种门禁只改表，不改画法。
 */
async function tabUrlOf(tabId) {
  try { const t = await chrome.tabs.get(tabId); return (t && t.url) || ''; } catch (e) { return ''; }
}

/** 纯推导（只读入参）：配置 + 标签页禁用整表 + tabId/url + 专注态 → 门禁结论（形状同 SiteRules.explain） */
function tabLookFrom(cfg, offMap, tabId, url, focusState) {
  const t = resolveTarget({ url: url }, null);
  if (!t.host) return { on: false, code: 'no-host', reason: '当前页不是普通网页' };
  if (cfg && cfg.globalEnabled === false) return { on: false, code: 'global-off', reason: '全局高亮已暂停' };
  /* explain 读的 tabDisabled 是内容脚本内存里的那份；后台的真值在 session 区（offMap） */
  if (offMap && tabId != null && offMap[String(tabId)]) {
    return { on: false, code: 'tab-disabled', reason: '本标签页已临时禁用' };
  }
  /* 【2.0.23.32 需求⑦】专注模式：非专注页（且没被临时启用）一律不执行 */
  const f = FocusMode ? FocusMode.stateFor(cfg, focusState, tabId) : { mode: false, allowed: true };
  if (f.mode && !f.allowed) return { on: false, code: 'focus-off', reason: '专注模式：仅专注页执行（可在弹窗临时启用本标签页）' };
  return SiteRules.explain(t.host, t.url, cfg || {});
}

/** 画一个标签页：徽标字/底色/悬停文案全部来自 `SiteRules.paintOf`，这里不写任何判断 */
function paintTabBadge(tabId, state) {
  if (tabId == null) return;
  const p = (SiteRules && SiteRules.paintOf) ? SiteRules.paintOf(state && state.code) : {};
  setActionBadge(p.badge || '', tabId);
  if (p.color) { try { chrome.action.setBadgeBackgroundColor({ color: p.color, tabId: tabId }); } catch (e) { /* 旧内核不支持分标签页底色：只丢颜色，徽标字仍保留 */ } }
  setActionTitle(p.title || ACTION_TITLE_DEFAULT, tabId);
}

/** 重新计算并画某一个标签页（导航、新建、开关变更、快捷键回执结束都走它） */
async function syncTabBadge(tabId, url) {
  if (tabId == null) return null;
  let cfg = null;
  let offMap = {};
  let focusState = null;
  try {
    cfg = await Store.load();
    offMap = await TabDisabled.all();
    focusState = await FocusMode.read();
  } catch (e) { return null; }
  const target = (url === undefined) ? await tabUrlOf(tabId) : url;
  const st = tabLookFrom(cfg, offMap, tabId, target, focusState);
  paintTabBadge(tabId, st);
  return st;
}

/** 全部标签页重画一次：冷启动，以及站点规则 / 站点禁用表 / 全局开关变更之后 */
async function syncAllTabBadges() {
  let cfg = null;
  let offMap = {};
  let focusState = null;
  let tabs = [];
  try {
    cfg = await Store.load();
    offMap = await TabDisabled.all();
    focusState = await FocusMode.read();
    tabs = await chrome.tabs.query({});
  } catch (e) { return; }
  for (const t of tabs) {
    if (!t || t.id == null) continue;
    paintTabBadge(t.id, tabLookFrom(cfg, offMap, t.id, t.url || '', focusState));
  }
}

/* 【2.0.20 · 体检 B4】SW 随时可能被回收：徽标闪 1.6 秒的定时器会跟着一起死，OFF/ON 就永久挂在
 * 工具栏上。冷启动第一件事先把这件回执清掉（平常它本来就是空的）。 */
setActionBadge('');

/* 快捷键回执：闪 OFF / ON 1.6 秒。**分标签页**闪，闪完不是清空，而是回到该标签页的真实状态
 * （本来就被禁用的标签页，闪完必须继续显示常驻徽标，不能被回执顺手抹掉）。 */
let flashTabTimer = 0;
let flashTabId = null;
function flashTabState(disabled, tabId) {
  setActionBadge(disabled ? 'OFF' : 'ON', tabId);
  const p = SiteRules.paintOf(disabled ? 'tab-disabled' : 'default-on');
  setActionTitle(p ? p.title : ACTION_TITLE_DEFAULT, tabId);
  flashTabId = (tabId == null) ? null : tabId;
  if (flashTabTimer) { try { clearTimeout(flashTabTimer); } catch (e) {} }
  flashTabTimer = setTimeout(() => {
    flashTabTimer = 0;
    const id = flashTabId;
    flashTabId = null;
    if (id == null) { setActionBadge(''); return; }
    syncTabBadge(id).catch(() => {});
  }, 1600);
}

/* 导航后分标签页徽标可能被浏览器清掉（各版本行为不一致）：按 session 区真值补画一次。
 * 只认「开始加载 / 地址变了」—— 这个监听**不参与** OCR 取消（那是另一件事，见文件末尾说明）。 */
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!info || (info.status !== 'loading' && info.url === undefined)) return;
  syncTabBadge(tabId, (tab && tab.url) || undefined).catch(() => {});
});
/* 【P2 · PDF 字节复用】只在标签真实换了地址或关闭时清该标签的缓存。
 * 不能用 info.status==='loading'：真机在关闭内建 PDF 预览（blob iframe 卸载）时也会收到
 * 一次无 URL 的 loading/complete，按它清会把刚取回、即将重开的字节误删。
 * 同一地址刷新不清也无碍：新文档的 sender.documentId 不同，旧条目命中不了，TTL/容量会回收。 */
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info && info.url !== undefined) {
    try { if (self.KH && self.KH.PdfByteCache) self.KH.PdfByteCache.clearTab(tabId); } catch (e) { /* ignore */ }
  }
});
chrome.tabs.onCreated.addListener((tab) => {
  if (!tab || tab.id == null) return;
  /* 新建标签页的头几百毫秒还是 about:blank，等它落到真地址再画 */
  setTimeout(() => { syncTabBadge(tab.id).catch(() => {}); }, 400);
});

/* ---------------- 切页广播（2.0.6.2 需求⑤） ----------------
 * 用户口径：切到**不可高亮**的标签页（黑名单 / 白名单以外 / 该站被禁用 / chrome 内部页）时，
 * 不许把上一个标签页的高亮与重要笔记缓存清掉；切到**可高亮**页时才完全清理
 * （保证同一时刻只有一个标签页在建立高亮与笔记）。
 * 判定留在内容脚本侧（它手里有完整配置与 `SiteRules`），这里只负责把"新页是谁"发出去。 */
chrome.tabs.onActivated.addListener(async (info) => {
  let url = '';
  try {
    const t = await chrome.tabs.get(info.tabId);
    /* 拿不到 url（chrome:// 等内部页、无 host 权限的页）= 不可高亮，正好由内容脚本按空串处理 */
    url = (t && t.url) || '';
  } catch (e) { url = ''; }
  /* 【2.0.23.32 需求⑦】专注模式下切到了新的标签页：若原来的专注页已不在（owner 为空），
   * 只有「最后聚焦窗口的活动页」才认领；已有专注页时不动，新页属于「专注外」，
   * 内容脚本收到 FOCUS_CHANGED 后重新判定并下线。 */
  try {
    await claimForegroundOwner(info.tabId);
  } catch (e) { /* 会话存储暂不可用时按原判定 */ }
  await broadcast(MSG.TAB_SWITCH, { url: url, tabId: info.tabId });
  syncTabBadge(info.tabId, url).catch(() => {});
});

/* 切换/唤回窗口不会触发目标页的 tabs.onActivated（它早就 active），所以还要监听窗口聚焦；
 * 只有一个窗口的场景该事件与 onActivated 可能先后到，claim 串行且幂等，已有 owner 不重复改。 */
if (chrome.windows && chrome.windows.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener(async (windowId) => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) return;
    try {
      const tabs = await chrome.tabs.query({ active: true, windowId: windowId });
      if (tabs && tabs[0] && tabs[0].id != null) await claimForegroundOwner(tabs[0].id);
    } catch (e) { /* 窗口可能刚关闭；下一次切页/聚焦会再认领 */ }
  });
}

/* ---------------- 安装 / 更新 ---------------- */

/** 【2026-12-28】同法人/股权 AI 推断整体下线：启动与升级时清掉旧缓存，绝不继续复用旧推断。 */
function purgeRetiredEntityCaches() {
  const E = self.KH && self.KH.Entity;
  return (E && typeof E.purgeRetiredCaches === 'function') ? E.purgeRetiredCaches() : Promise.resolve();
}

if (chrome.runtime.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
  chrome.runtime.onStartup.addListener(() => { purgeRetiredEntityCaches().catch(() => {}); });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await purgeRetiredEntityCaches();
  if (details.reason === 'install' || details.reason === 'update') {
    await chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
  }
});

/* ---------------- 右键任意图 OCR（2.0.1.17 · SPEC 需求 6） ----------------
 * 权限增量只有 `contextMenus`（`host_permissions` 不变 —— 图能不能读由 `<all_urls>` 决定，
 * 而那是本功能之前就有的）。口径见 `SECURITY.md` 附录 B：右键即**逐次显式同意**，
 * 所以不走 `crossOriginSites` 白名单，也不新增任何 storage 键。
 */
const MENU_OCR_IMAGE = 'kh-ocr-image';

/** 注册（幂等）：`removeAll` + `create` —— SW 被 MV3 杀掉后菜单由浏览器保留，
 *  但更新/重载会丢，所以安装、更新与每次冷启动都补一次。 */
function registerMenus() {
  try {
    chrome.contextMenus.removeAll(() => {
      try {
        chrome.contextMenus.create({
          id: MENU_OCR_IMAGE,
          title: chrome.i18n.getMessage('menuOcrImage') || '用高亮词识别这张图',
          contexts: ['image']
        });
      } catch (e) { console.warn('[KH] 创建右键菜单失败', e); }
    });
  } catch (e) { console.warn('[KH] 注册右键菜单失败', e); }
}

/** B.5 第 1/2 步：只有 handler 拿得到 `info`；地址闸门（3–6 步）在 submitImage 入口，
 *  因为那里才有 `via` 可判（两条路汇入同一个函数 —— 见附录 B.6）。
 *  返回值只是给测试缝用（浏览器不看它）；失败一律静默：`via:'contextMenu'` 的回执
 *  不许往页面 DOM 回显任何东西（B.9）。 */
function onCtxMenuClicked(info, tab) {
  if (!info || info.menuItemId !== MENU_OCR_IMAGE) return;
  if (info.mediaType !== 'image') return;
  if (!info.srcUrl) return;
  return Promise.resolve()
    .then(() => self.OcrHost.submitImage(
      { type: MSG.OCR_IMAGE, src: info.srcUrl, via: 'contextMenu' },
      { tab: { id: (tab && tab.id != null) ? tab.id : null }, frameId: info.frameId || 0 }
    ))
    .catch(() => ({ ok: false, code: 'submit-failed' }));
}

chrome.contextMenus.onClicked.addListener(onCtxMenuClicked);

/* 真机探针的测试缝：原生右键菜单点不动（Chrome 的 UI 不给自动化），探针只能在 SW
 * 上下文里**直接调这个 handler**，传一份与浏览器同形的 `(info, tab)` —— 这才是与生产
 * 完全同形的入口（内容脚本自己 `sendMessage` 冒充右键过不了 `sender.tab` 那一关）。
 * 与 offscreen 的 `self.__khOcrDebug` 同类：只读不写、不参与业务路径。 */
self.__khCtxMenu = { onClicked: onCtxMenuClicked };

/* ---------------- 快捷键 ---------------- */

chrome.commands.onCommand.addListener(async (command) => {
  switch (command) {
    case 'toggle-highlight':
      /* 走唯一写通道（原先这里内联读+写，和 HANDLERS 是同一件事的两份实现） */
      await setGlobalEnabled(undefined);
      break;
    case 'toggle-site': {
      /* 【2.0.7.2 需求⑤】快捷键改成**标签页级**翻转：以前是把 SITE_TOGGLE 丢给内容脚本，
       * 由它去翻 localStorage 里的 siteDisabledMap（整站）。现在判定权在后台（只有它拿得到
       * tabId 与 session 区），内容脚本只负责"收到推送就上下线"。 */
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tabs.length || tabs[0].id == null) break;
      const got = await setTabDisabled(tabs[0].id, undefined);
      if (!got.ok) break;
      /* 徽标回执：黑名单页上页面本来就没高亮，不闪一下等于按了没反应。
       * 【2.0.22】回执只闪**这个标签页**，闪完由 syncTabBadge 落回真实常驻态。 */
      flashTabState(got.disabled, tabs[0].id);
      break;
    }
    case 'open-settings':
      chrome.runtime.openOptionsPage();
      break;
  }
});

/** 【2.0.7.2 需求⑤】取消息涉及哪个标签页：设置页/弹窗手上有 tabId 就直接给；
 *  内容脚本给不了（它不知道自己是谁），只能靠 `sender.tab` —— 这也是判定必须留在后台的原因。 */
function tabIdOf(msg, sender) {
  if (msg && msg.tabId != null) return msg.tabId;
  if (sender && sender.tab && sender.tab.id != null) return sender.tab.id;
  return null;
}

/* ---------------- 站点门禁：唯一写通道（2.0.22） ----------------
 * 三个作用域各自只落一次盘，且**只在本节**写：
 *   global → globalEnabled（local）        · 作用域=整个扩展
 *   site   → siteDisabledMap[host]（local）· 持久，换机器无意义（LOCAL_ONLY，不进导出）
 *   tab    → storage.session（见 tab-disabled.js）· 关标签页即失效
 * 旧版三处入口各写各的（快捷键走 session、弹窗走 session、设置页走 local），
 * 于是同一件事有两套存储、两种生命周期 —— 这正是"关了又自己打开"的根因。 */

const Store = self.KH.Store;
const SiteRules = self.KH.SiteRules;

/** 把消息/发送方归一成一个目标站点；只接受 http(s)（扩展页/内部页没有"本站"概念） */
function resolveTarget(msg, sender) {
  const raw = String((msg && (msg.url || msg.hostname)) || (sender && sender.tab && sender.tab.url) || '');
  if (!raw) return { host: '', proto: '', url: '' };
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw);
    return { host: u.hostname, proto: u.protocol, url: u.href };
  } catch (err) {
    return { host: '', proto: '', url: raw };
  }
}

/** 读：某站点此刻的判定与原因（徽标/弹窗只看这一份结论） */
async function siteState(url, tabId) {
  const t = resolveTarget({ url }, null);
  if (!t.host) return { ok: false, on: false, code: 'no-host', reason: '当前页没有可判定的站点' };
  const cfg = await Store.load();
  let res = SiteRules.explain(t.host, t.url, cfg);
  /* explain 的 tabDisabled 是内容脚本内存里的那份；后台要问 session 区 */
  const tabOff = tabId != null && await TabDisabled.isDisabled(tabId);
  if (tabOff) {
    res = { on: false, code: 'tab-disabled', reason: '本标签页已临时禁用' };
  } else if (tabId != null) {
    const f = FocusMode.stateFor(cfg, await FocusMode.read(), tabId);
    if (f.mode && !f.allowed) res = { on: false, code: 'focus-off', reason: '专注模式：仅专注页执行（可在弹窗临时启用本标签页）' };
  }
  return Object.assign({ ok: true, host: t.host }, res);
}

async function setGlobalEnabled(value) {
  let next = value;
  if (next === undefined) {
    const got = await chrome.storage.local.get('globalEnabled');
    next = !(got && got.globalEnabled !== false);
  }
  next = !!next;
  await Store.patch({ globalEnabled: next });
  await updateIcon(next);
  await broadcast(MSG.GLOBAL_CHANGED, { value: next });
  return { ok: true, globalEnabled: next };
}

async function setSiteDisabled(msg, sender, value) {
  const t = resolveTarget(msg || {}, sender);
  if (!t.host) return { ok: false, error: '无法解析主机名' };
  if (t.proto && t.proto !== 'http:' && t.proto !== 'https:') {
    return { ok: false, error: '当前页不是普通网页，没有本站开关' };
  }
  const cfg = await Store.load();
  const map = Object.assign({}, cfg.siteDisabledMap || {});
  const next = (value === undefined) ? !map[t.host] : !!value;
  if (next) map[t.host] = true; else delete map[t.host];
  await Store.patch({ siteDisabledMap: map });   /* ← siteDisabledMap 全扩展唯一写入点 */
  await broadcast(MSG.SITE_CHANGED, { host: t.host, disabled: next });
  return { ok: true, host: t.host, disabled: next };
}

async function setTabDisabled(tabId, value) {
  if (tabId == null) return { ok: false, error: '缺少 tabId' };
  const next = await TabDisabled.setDisabled(tabId, (value === undefined) ? undefined : !!value);
  await notifyTabDisabled(tabId, next);
  /* 【2.0.22】工具栏徽标是"不用点开弹窗就能看出本页被禁用"的唯一出口：
   * 三个写入入口（快捷键 / 弹窗 / 站点卡）最后都会到这里，所以在这里统一落一次。 */
  await syncTabBadge(tabId);
  return { ok: true, tabId, disabled: next };
}

/* ---------------- 【2.0.23.32 需求⑦】专注模式 ----------------
 * 开关 focusMode 是本地持久配置；「专注页 owner / 临时启用清单 tempOn」是会话状态。
 * 本页是专注页时不受自己影响；其他页默认 focus-off，可在弹窗里对本标签页手动临时启用。 */
/* 配置写入、会话认领、临时票、标签关闭清理共用一条后台串行链：
 * 否则「开专注 → 立刻切页/关页/点临时启用」时，各操作会拿着彼此的旧快照互相覆盖。 */
let focusOpTail = Promise.resolve();
function withFocusLock(task) {
  const run = () => Promise.resolve().then(task);
  const job = focusOpTail.then(run, run);
  focusOpTail = job.then(() => undefined, () => undefined);
  return job;
}

async function liveTab(tabId) {
  if (tabId == null || !chrome.tabs || typeof chrome.tabs.get !== 'function') return null;
  try { return await chrome.tabs.get(tabId); } catch (e) { return null; }
}

/** 只有「当前最后一聚焦窗口里的活动标签页」才有资格认领缺省专注页。
 * 仅看 tab.active 不够：另一个窗口里的 active 页在用户没看它时也会向后台自检，
 * 若不比较最后聚焦窗口，关掉原专注页后会被一个后台窗口抢走 owner。 */
async function isForegroundTab(tab) {
  if (!tab || tab.id == null || tab.active !== true) return false;
  if (chrome.windows && typeof chrome.windows.getLastFocused === 'function') {
    try {
      const win = await chrome.windows.getLastFocused({ populate: false });
      if (!win || win.id == null || win.id !== tab.windowId) return false;
    } catch (e) { return false; }
  }
  return true;
}

async function focusInfoForTab(tabId, opts) {
  return withFocusLock(async () => {
    const cfg = await Store.load();
    let st = await FocusMode.read();
    let claimed = false;
    /* 专注页缺省（刚开启 / 原专注页已关）时，由**最后聚焦窗口里的活动**标签页认领。
     * 默认必须校验前台身份；仅当调用方明确 requireForeground:false 才跳过（当前无此调用方）。 */
    const mayClaim = !opts || opts.claim !== false;
    if (cfg.focusMode === true && st.owner === null && tabId != null && mayClaim) {
      let foreground = true;
      if (!opts || opts.requireForeground !== false) foreground = await isForegroundTab(await liveTab(tabId));
      if (foreground) {
        const before = st.owner;
        st = await FocusMode.claim(tabId);
        claimed = (before === null && st.owner === Number(tabId));
      }
    }
    const f = FocusMode.stateFor(cfg, st, tabId);
    if (claimed) {
      notifyFocusChanged().catch(() => {});
      syncTabBadge(tabId).catch(() => {});
    }
    return { ok: true, tabId, focusMode: f.mode, focusAllowed: f.allowed, focusRole: f.role, owner: st.owner };
  });
}

async function notifyFocusChanged() {
  let focusMode = false;
  let owner = null;
  try {
    const cfg = await Store.load();
    focusMode = cfg.focusMode === true;
    owner = (await FocusMode.read()).owner;
  } catch (e) { /* 按关闭广播 */ }
  await broadcast(MSG.FOCUS_CHANGED, { focusMode: focusMode, owner: owner });
}

function setFocusMode(tabId, value) {
  return withFocusLock(async () => {
    const cfg = await Store.load();
    const next = (value === undefined) ? (cfg.focusMode !== true) : !!value;
    if (next) {
      if (tabId == null) return { ok: false, error: '缺少 tabId' };
      const tab = await liveTab(tabId);
      if (!tab) return { ok: false, error: '标签页不存在' };
      await Store.patch({ focusMode: true });
      await FocusMode.enable(tabId);
      /* 开启专注模式的这一页之前若被手动禁用过：清掉那条，保证「当前标签页生效」与开关语义一致 */
      if (await TabDisabled.isDisabled(tabId)) {
        await TabDisabled.setDisabled(tabId, false);
        await notifyTabDisabled(tabId, false);
      }
    } else {
      await Store.patch({ focusMode: false });
      await FocusMode.disable();
    }
    await notifyFocusChanged();
    await syncAllTabBadges();
    return { ok: true, focusMode: next };
  });
}

function setFocusTemp(tabId, on) {
  return withFocusLock(async () => {
    if (tabId == null) return { ok: false, error: '缺少 tabId' };
    const tab = await liveTab(tabId);
    if (!tab) return { ok: false, error: '标签页不存在' };
    const cfg = await Store.load();
    if (cfg.focusMode !== true) return { ok: false, error: '专注模式未开启' };
    const st = await FocusMode.read();
    const next = (on === undefined) ? !(st.tempOn && st.tempOn[String(tabId)]) : !!on;
    const temp = await FocusMode.setTemp(tabId, next);
    await notifyFocusChanged();
    await syncTabBadge(tabId);
    return { ok: true, tabId: tabId, temp: temp };
  });
}

/** 仅由最后一聚焦窗口的活动页认领缺省专注页；已有 owner / 模式关闭时什么也不做。 */
function claimForegroundOwner(tabId) {
  return withFocusLock(async () => {
    const cfg = await Store.load();
    if (cfg.focusMode !== true) return false;
    const st = await FocusMode.read();
    if (st.owner !== null) return false;
    const tab = await liveTab(tabId);
    if (!tab || !(await isForegroundTab(tab))) return false;
    const next = await FocusMode.claim(tab.id);
    const changed = next.owner === Number(tab.id);
    if (changed) {
      await notifyFocusChanged();
      await syncTabBadge(tab.id).catch(() => {});
    }
    return changed;
  }).catch(() => false);
}

async function claimLastFocusedActive() {
  try {
    let win = null;
    if (chrome.windows && typeof chrome.windows.getLastFocused === 'function') {
      win = await chrome.windows.getLastFocused({ populate: false });
    }
    const q = (win && win.id != null) ? { active: true, windowId: win.id } : { active: true, lastFocusedWindow: true };
    const tabs = await chrome.tabs.query(q);
    if (tabs && tabs[0] && tabs[0].id != null) return claimForegroundOwner(tabs[0].id);
  } catch (e) { /* 没有可用窗口时保持 owner 为空，等下一次切页/聚焦 */ }
  return false;
}

/* ---------------- 消息路由（统一协议） ---------------- */

/* ---------------- 【2026-11-18 用户口径】没有地址的 PDF 控件 ----------------
 * 页面把 PDF 做成 `<span class="content-pdf">PDF</span>`，地址只有点开才知道。
 * 约定：内容脚本先发 `MSG.PDF_GRAB{requestId}` 开窗 → 拿到回执后点页面控件 →
 * 这里盯住新开的标签，认出 PDF 就抓住、关掉标签、用 `MSG.PDF_GRAB_RESULT` 回推给原标签页。
 * 认地址的三种形态（实测都会出现）：
 *   ① 直链 `https://.../xxx.pdf`：.pdf 可能在路径里，后面还挂着 ?v=1、#page=2；
 *   ② 跳板页把真地址塞在 ?file= / ?url= 参数里（Chrome 自带 PDF 阅读器就是这样）；
 *   ③ 既不是 .pdf 结尾、参数也解不出来 —— 对新标签做一次 HEAD，content-type 含 pdf 就认。
 * 边界：9 秒窗口、每个 requestId 只回一次、**无论成败都关掉本次点开的新标签**
 * （用户实测 m04718：只认 .pdf 时阅读器地址匹配不上，标签就一直挂着）。
 * 为什么不自己开标签拿地址：地址由页面脚本在点击时才拼出来，DOM 里没有。 */
const PDF_GRAB_URL = /\.pdf(?=$|[?#&/])/i;
const PDF_GRAB_PARAMS = ['file', 'url', 'src', 'pdf', 'download'];
const PDF_GRAB_TTL = 12000;
/* 【2.0.14.7 · B 档】点击后多久内的导航才算这次抓取的产物。太宽会把用户自己的跳转认成 PDF。 */
const PDF_GRAB_NAV_MS = 4000;
const PDF_HOOK_KEY = '__khPdfHook';
/* 【2.0.22.6 · 用户 m05859】「这次点击之后多久内出现的新标签才算抓取产物」。
 * 从钩子回报合成点击的时刻起算 1.2 秒：插件替用户点 → 页面开标签是毫秒级；
 * 用户在这个窗口里另点一个链接的概率极低，而且他的点击钩子根本不上报（isTrusted），
 * 进不到这条判定里。超窗一律只读地址、不关标签、不切前台。 */
const PDF_GRAB_TOUCH_MS = 1200;
/** 只有「自己这次合成点击之后」出现的标签才允许关标签 / 切前台 / 拨回原页（纯函数，测试直接跑）。 */
function grabTouchable(st, now) {
  if (!st || !st.click || !st.gotPdf) return false;
  /* 认领期管的是「这张标签是不是我点出来的」；确实是我点出来的之后，收工就不再受那 1.2 秒限制
   * —— 大文件解析、网络慢时结论回来得晚，也该收。 */
  if (st.claimed) return true;
  if (!st.synthAt) return false;
  return (now - st.synthAt) <= PDF_GRAB_TOUCH_MS;
}
/** 认领新标签读地址的资格：用户自己点的（click=false）照旧旁听；钩子装上了就必须先见过我方点击。 */
function grabMaybeClaim(st) {
  if (!st) return false;
  if (!st.click) return true;
  if (!st.armed) return true;
  return st.synthAt > 0;
}
function grabSynthFresh(st) {
  if (!st || !st.click || !st.synthAt) return false;
  return true;
}
function grabParamUrl(u) {
  try {
    const s = String(u == null ? '' : u);
    const qi = s.indexOf('?');
    if (qi < 0) return '';
    const sp = new URLSearchParams(s.split('#')[0].slice(qi + 1));
    for (const k of PDF_GRAB_PARAMS) {
      const raw = sp.get(k);
      if (!raw) continue;
      let v = raw;
      try { v = decodeURIComponent(raw); } catch (e) { v = raw; }
      if (/^https?:/i.test(v)) return v;
    }
  } catch (e) { /* 非法 URL → 当没解到 */ }
  return '';
}
function pdfDirectOf(u) {
  const s = String(u == null ? '' : u).trim();
  if (!/^https?:/i.test(s)) return '';
  const noHash = s.split('#')[0];
  return PDF_GRAB_URL.test(noHash) ? noHash : '';
}
function pdfUrlOf(u) {
  const s = String(u == null ? '' : u).trim();
  if (!s) return '';
  return pdfDirectOf(s) || pdfDirectOf(grabParamUrl(s));
}
function pdfMagicIn(u8) {
  if (!u8 || !u8.length) return false;
  const n = Math.min(u8.length, 1024);
  for (let i = 0; i + 4 < n; i++) {
    if (u8[i] === 0x25 && u8[i + 1] === 0x50 && u8[i + 2] === 0x44 && u8[i + 3] === 0x46 && u8[i + 4] === 0x2d) return true;
  }
  return false;
}
/* 【2.0.23.38 · 同页查看器】验证候选地址是不是 PDF。
 * 有的站点不认 HEAD（405/403）、有的接口无 .pdf 后缀且响应头是 octet-stream，
 * 所以 HEAD 拿不到 pdf 类型时，再用同源凭据做一次只读前 1KB 的 Range GET，按文件头 %PDF- 认。 */
async function headIsPdf(u, pageUrl) {
  if (!/^https?:/i.test(String(u == null ? '' : u))) return false;
  let sameOrigin = false;
  let localTarget = true;
  try {
    const target = new URL(u);
    if (!/^https?:$/.test(target.protocol)) return false;
    localTarget = !KH.HostNet || KH.HostNet.isPrivateHost(target.hostname);
    const page = pageUrl ? new URL(pageUrl) : null;
    sameOrigin = !!(page && /^https?:$/.test(page.protocol) && page.origin === target.origin);
  } catch (e) { sameOrigin = false; }
  /* 【P3】公网页面给出的候选 PDF 若直接指向本机/内网，不探；本机/内网页面同源候选保留原能力。 */
  if (localTarget && !sameOrigin) return false;
  const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
  const timer = setTimeout(() => { try { if (ctl) ctl.abort(); } catch (e) {} }, 3000);
  const isPdfType = (r) => String((r && r.headers && r.headers.get('content-type')) || '').toLowerCase().indexOf('pdf') >= 0;
  try {
    const heads = sameOrigin ? ['omit', 'include'] : ['omit'];
    for (const creds of heads) {
      try {
        const redirectMode = (sameOrigin && localTarget) ? 'follow' : 'manual';
        const r = await fetch(u, { method: 'HEAD', credentials: creds, redirect: redirectMode, signal: ctl ? ctl.signal : undefined });
        if (r && (r.type === 'opaqueredirect' || r.status === 0)) return false;
        if (r && r.ok && isPdfType(r)) return true;
      } catch (e) { /* 换下一种验证方式 */ }
    }
    const r = await fetch(u, {
      method: 'GET', credentials: sameOrigin ? 'include' : 'omit',
      redirect: (sameOrigin && localTarget) ? 'follow' : 'manual',
      headers: { Range: 'bytes=0-1024' }, signal: ctl ? ctl.signal : undefined
    });
    if (r && (r.type === 'opaqueredirect' || r.status === 0)) return false;
    if (!r || !r.ok) return false;
    if (isPdfType(r)) { try { if (r.body && r.body.cancel) r.body.cancel(); } catch (e) {} return true; }
    const ct = String((r.headers && r.headers.get('content-type')) || '').toLowerCase();
    if (/^(text\/html|application\/json|text\/json|image\/|video\/|audio\/)/.test(ct)) {
      try { if (r.body && r.body.cancel) r.body.cancel(); } catch (e) {}
      return false;
    }
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader();
      const parts = [];
      let total = 0;
      try {
        while (total < 1024) {
          const step = await reader.read();
          if (!step || step.done) break;
          if (step.value && step.value.length) {
            parts.push(step.value);
            total += step.value.length;
          }
        }
      } finally { try { await reader.cancel(); } catch (e) {} }
      const buf = new Uint8Array(Math.min(total, 2048));
      let at = 0;
      for (const p of parts) {
        if (at >= buf.length) break;
        const take = Math.min(p.length, buf.length - at);
        buf.set(p.subarray(0, take), at);
        at += take;
      }
      return pdfMagicIn(buf.subarray(0, at));
    }
    const buf = new Uint8Array(await r.arrayBuffer());
    return pdfMagicIn(buf.subarray(0, 1024));
  } catch (e) {
    return false;
  } finally { clearTimeout(timer); }
}

/* 【2026-11-18 用户口径②】抓地址不能再抢前台。
 * 页面多半是「点一下 → window.open / 开个新标签」，这一步发生在**页面的主世界**，隔离世界改不到；
 * 所以用 `chrome.scripting.executeScript({ world: 'MAIN' })` 临时按一个钩子：
 *   · 覆盖 window.open：拿到地址就**不真的开窗**；
 *   · 捕获阶段拦 .pdf 锚点：preventDefault，把地址截下来；
 * 抓到后用 `CustomEvent('kh:pdf:grabbed')` 交给内容脚本（跨世界传值只能走 DOM 事件），
 * 内容脚本回 `MSG.PDF_GRAB_DONE` 收工 —— 从头到尾**没有新标签**，前台不会被抢。
 * 钩子装不上（站点 CSP / 旧内核）就退回「盯新标签」：新标签一出现立刻压后台、原标签切回前台。
 * 两个函数是注入到页面里跑的，必须自包含，拿不到本文件的任何东西。 */
function mainWorldPdfHook(rid, KEY, clickMode) {
  var doc = document;
  var prev = window[KEY];
  try { if (prev && typeof prev.stop === 'function') prev.stop(); } catch (e) {}
  var st = { rid: rid, stopped: false, open: window.open, stub: null, click: null, timer: 0, until: 0, restoreTimer: 0, synthAt: 0, userAt: 0, gesturing: false };
  var SYNTH_WINDOW_MS = 1000;
  /* 【2.0.30】地址一眼是不是 PDF：用户动手之后才异步开的非 PDF 窗（预览/下载/图片）不能被吞掉。 */
  function looksPdfUrl(u) {
    var s = String(u == null ? '' : u);
    try { s = decodeURIComponent(s); } catch (e) {}
    return /\.pdf(?=$|[?#&\/])/i.test(s) || /[?&](file|url|src|pdf|download)=[^&]*\.pdf/i.test(s);
  }
  /* 还原 window.open 前先确认「现在挂的还是我们那个」：页面自己换过就不许覆盖。 */
  function restoreOpen() {
    try { if (st.stub && window.open === st.stub) window.open = st.open; } catch (e) {}
    st.stub = null;
    st.until = 0;
    if (st.restoreTimer) { try { clearTimeout(st.restoreTimer); } catch (e) {} st.restoreTimer = 0; }
  }
  /* 【2026-12-30 · m06282】不再用 1 秒短窗：页面 handler 可能等接口/加载完才异步开窗（>1 秒是常态）。
   * 仍然只在「见过我方合成点击、且之后没有用户手势」时接管 window.open；
   * 用户一旦动手（st.userAt > st.synthAt），后续开窗一律走原生，绝不把用户的图片/链接当成抓取结果。
   * 会话结束、捕获或用户手势之后的撤销由后台 finish/stop 统一负责。 */
  function armOpen() {
    if (st.stopped) return;
    st.until = Date.now() + 15000;
    if (!st.stub && typeof st.open === 'function') {
      st.stub = function (u) {
        /* 只排除「用户手势当下同步调用的 window.open」；页面在用户点了别处之后才异步开出的窗口，
         * 仍是我方合成点击的产物，照样截下地址。 */
        if (st.until && st.synthAt && !st.gesturing && u) {
          /* 【2.0.30】用户已动过手、且这个地址一眼不是 PDF（预览/下载/图片）⇒ 当作页面给用户开的窗：
           * 走原生开窗并通知后台别把这张新标签认成抓取产物；不再吞掉用户的窗口。 */
          if (st.userAt > st.synthAt && !looksPdfUrl(u)) {
            try { doc.dispatchEvent(new CustomEvent('kh:pdf:useropen', { detail: JSON.stringify({ requestId: rid }) })); } catch (e) {}
            return st.open.apply(window, arguments);
          }
          try { send(u); } catch (e) {}
          restoreOpen();
          /* 页面可能拿返回值当窗口用（`.focus()` / `.close()`），给个哑对象比 null 安全。 */
          return { focus: function () {}, close: function () {}, closed: false, location: { href: String(u || '') } };
        }
        if (st.gesturing) {
          /* 告诉后台：这一下是用户自己开的窗，随后 600ms 内出现的新标签不认（会话照常继续）。 */
          try { doc.dispatchEvent(new CustomEvent('kh:pdf:useropen', { detail: JSON.stringify({ requestId: rid }) })); } catch (e) {}
        }
        return st.open.apply(window, arguments);
      };
      try { window.open = st.stub; } catch (e) { st.stub = null; }
    }
  }
  function markUser() {
    st.userAt = Date.now();
    st.gesturing = true;
    try { setTimeout(function () { st.gesturing = false; }, 0); } catch (e) {}
    try {
      doc.dispatchEvent(new CustomEvent('kh:pdf:user', { detail: JSON.stringify({ requestId: rid }) }));
    } catch (e) {}
  }
  /* 【2.0.30】用户这次点击若落在链接上：
   *  · target=_blank / 修饰键 / 中键 ⇒ 浏览器马上自己开新标签 → 告诉后台 600ms 内别认领；
   *  · 普通链接 ⇒ 这是用户的同页跳转（不是抓取产物），告诉后台后续 4s 的 PDF 导航不要拨回。 */
  function markLink(ev) {
    try {
      var t = ev && ev.target;
      var a = t && t.closest ? t.closest('a[href], area[href]') : null;
      if (!a) return;
      var tg = String(a.getAttribute('target') || '').toLowerCase();
      var blank = tg === '_blank' || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button === 1;
      if (blank) {
        try { doc.dispatchEvent(new CustomEvent('kh:pdf:useropen', { detail: JSON.stringify({ requestId: rid }) })); } catch (e) {}
      } else {
        try { doc.dispatchEvent(new CustomEvent('kh:pdf:user', { detail: JSON.stringify({ requestId: rid, link: 1 }) })); } catch (e) {}
      }
    } catch (e) {}
  }
  function send(url) {
    if (st.stopped) return;
    var u = String(url == null ? '' : url).trim();
    if (!u) return;
    try {
      doc.dispatchEvent(new CustomEvent('kh:pdf:grabbed', { detail: JSON.stringify({ requestId: rid, url: u }) }));
    } catch (e) {}
  }
  /* 【2.0.22.6 · 用户 m05859】「这次点击是插件合成的」—— 与地址无关的独立信号。
   * 页面用表单 / location.href 打开 PDF 时钩子截不到地址，但这条照样发得出去；
   * 后台据此认定「接下来 1.2 秒里出现的标签是这次点击的产物」。用户真点（isTrusted）不发。 */
  function sendSynth() {
    if (st.stopped) return;
    try {
      doc.dispatchEvent(new CustomEvent('kh:pdf:synth', { detail: JSON.stringify({ requestId: rid }) }));
    } catch (e) {}
  }
  /* clickMode=false（用户自己点）：**一个字节都不改页面** —— 不覆盖 window.open、不挂监听。
   * clickMode=true（插件替用户点）：进入会话时**不**立即接管 window.open；只有我方合成点击
   * 落到带 data-pdf-arm 的控件上时才接管，并在被截获 / 用户动手 / 1 秒后立刻还原。 */
  /* 唯一会动页面行为的地方：**我们自己的合成点击**落在「有明确 .pdf 地址的锚点」上时，
   * 截下地址并拦掉默认跳转（地址已知，不必真开标签）。
   * 【用户实测 2026-11-18】旧写法对 PDF 控件内的一切合成点击都 preventDefault + stopPropagation，
   * 而真实站点是「控件本身没有 href、由页面自己的 click 监听去 window.open」——
   * 拦掉冒泡，页面脚本压根不执行，window.open 一次都没调 ⇒ 永远抓不到地址。
   * 现在：控件的地址未知时**不拦**，让页面自己跑，靠 st.stub 截 window.open。
   * 用户真点的（isTrusted）一律不碰。 */
  st.click = function (ev) {
    try {
      if (!clickMode) return;
      /* 用户真实动手：只记时刻并通知内容脚本（后台据此不把用户随后打开的标签/查看器算作抓取产物），
       * 不撤 window.open 拦截、不结束自动会话——自动抓取继续等自己那一份。 */
      if (ev && ev.isTrusted) { markLink(ev); }
      if (ev && ev.isTrusted) { markUser(); return; }
      var t = ev && ev.target;
      if (!t || !t.closest) return;
      var a = t.closest('a[href], area[href]');
      var href = a ? (a.href || a.getAttribute('href') || '') : '';
      /* 【2.0.14.6 · 用户 m13895】内容脚本替用户点之前会给控件打 `data-pdf-arm`。
       * 标记内的一切 http(s) 锚点都截下 href 并拦掉跳转 —— 不再看 .pdf 后缀。
       * 服务端返回 PDF 的 `/download?id=1` 这类地址旧实现认不出，只能让页面真开一个标签、
       * 后台再压到后台并关掉（页签栏会闪）。现在地址在点击当场就拿到了。
       * 注意：页面若用 location.href / form 导航，没有可拦的锚点，仍走「开标签→关标签」兜底。 */
      var armed = null;
      try { armed = t.closest('[data-pdf-arm]'); } catch (e2) { armed = null; }
      /* 只认我方合成点击（带 data-pdf-arm 的控件，且 isTrusted=false）：别处来的脚本点击不截。 */
      if (!armed) return;
      /* 【2.0.22.6 · 用户 m05859】合成点击落在抓取控件上就先回「这次是我点的」。
       * 有没有 href 都发：页面用表单 / location.href 打开、钩子截不到地址时，
       * 后台靠这条认出产物，不会把用户在窗口里自己开的页当成抓取标签。 */
      if (armed) { sendSynth(); st.synthAt = Date.now(); }
      armOpen();
      if (href && /^https?:/i.test(href)) { send(href); ev.preventDefault(); return; }
    } catch (e) {}
  };
  st.gesture = function (ev) {
    try {
      if (!ev || !ev.isTrusted) return;
      if (ev.type === 'auxclick') { markLink(ev); return; }
      markUser();
    } catch (e) {}
  };
  if (clickMode) {
    doc.addEventListener('click', st.click, true);
    ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'auxclick'].forEach(function (t) {
      try { doc.addEventListener(t, st.gesture, true); } catch (e) {}
    });
  }
  st.stop = function () {
    if (st.stopped) return;
    st.stopped = true;
    restoreOpen();
    try { doc.removeEventListener('click', st.click, true); } catch (e) {}
    try {
      ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'auxclick'].forEach(function (t) { doc.removeEventListener(t, st.gesture, true); });
    } catch (e) {}
    try { if (st.timer) clearTimeout(st.timer); } catch (e) {}
    st.timer = 0;
    try { if (window[KEY] === st) delete window[KEY]; } catch (e) {}
  };
  /* 页面内自愈：后台标签页被回收 / stop 没送到时，8 秒后也一定还原（绝不长期劫持）。 */
  try { st.timer = setTimeout(function () { try { st.stop(); } catch (e) {} }, 15000); } catch (e) {}
  window[KEY] = st;
}
function mainWorldPdfHookStop(KEY, rid) {
  try {
    /* 【2.0.30】只停自己的会话：上一会话迟到的 stop 绝不能把下一会话刚装好的钩子杀掉。 */
    if (window[KEY] && (rid == null || window[KEY].rid === rid) && typeof window[KEY].stop === 'function') window[KEY].stop();
  } catch (e) {}
}
function khPdfHookInstall(tabId, requestId, clickMode) {
  return new Promise((resolve) => {
    try {
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        world: 'MAIN',
        args: [requestId, PDF_HOOK_KEY, !!clickMode],
        func: mainWorldPdfHook
      }, () => {
        /* 【2.0.14.4 · 用户 m12586】以前无条件 resolve(true)：注入失败（受保护页面 / 权限变更）
         * 也回报"钩子已就位"，内容脚本照样去点，页面自己开的新标签就把前台抢走了。
         * 现在如实回报 —— 装不上就让调用方走"盯新标签 + 立刻压回后台"那条路。 */
        const err = chrome.runtime.lastError;
        resolve(!err);
      });
    } catch (e) { resolve(false); }
  });
}
function khPdfHookStop(tabId, requestId) {
  try {
    chrome.scripting.executeScript({
      target: { tabId: tabId },
      world: 'MAIN',
      args: [PDF_HOOK_KEY, requestId],
      func: mainWorldPdfHookStop
    }, () => { void chrome.runtime.lastError; });
  } catch (e) {}
}

/** 一次抓取会话：钩子抓到地址 → finish(url)；钩子没装上 → 盯新标签（新标签一律压后台）。
 *  map 以 requestId 索引，`[MSG.PDF_GRAB_DONE]` 靠它找到对应会话收工。 */
const PDF_GRABS = new Map();
/* 【2.0.15 · PDF 错指】每个页面标签同时只允许一个抓取窗口：
 * 旧实现允许多个 requestId 在同一页并行等待（各字段各开一个），谁的窗口都愿意认领下一个新标签
 * ⇒ 字段 A 等的标签被字段 B 的会话先认领，A 就存下了 B 的地址（用户 m10954 的现场）。
 * 抓取本来就是"点一下、开一个标签"的串行动作，同一页并行没有意义。 */
const PDF_GRAB_BY_TAB = new Map();
function openPdfGrab(tabId, requestId, clickMode, key) {
  const st = { tabId: tabId, done: false, createdId: 0, click: !!clickMode, armAt: Date.now(), timer: null, poll: null, probed: new Set(), onCreated: null, onUpdated: null, onNav: null, onNavTarget: null, finish: null, key: String(key || ''), pageUrl: '', navPending: '', gotPdf: false, armed: false, synthAt: 0, userAt: 0, userOpenAt: 0, pendingCreated: null, pendingCandidates: [], claimed: false };
  /* 记住原页地址：同标签页跳转后要拨回来，也用来认出「这次导航不是本页」 */
  try {
    chrome.tabs.get(tabId, (tab) => {
      if (!chrome.runtime.lastError && tab) st.pageUrl = String(tab.url || tab.pendingUrl || '').split('#')[0];
    });
  } catch (e) {}
  /* 同一页上一个窗口必须收工（它等的那次点击已经过去了，留着只会抢别人的标签） */
  const prevTab = PDF_GRAB_BY_TAB.get(tabId);
  if (prevTab && prevTab !== st && prevTab.finish) prevTab.finish('');
  function stopWatch() {
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    if (st.poll) { clearInterval(st.poll); st.poll = null; }
    if (st.onCreated) { try { chrome.tabs.onCreated.removeListener(st.onCreated); } catch (e) {} }
    if (st.onUpdated) { try { chrome.tabs.onUpdated.removeListener(st.onUpdated); } catch (e) {} }
    if (st.onNav) { try { chrome.webNavigation.onBeforeNavigate.removeListener(st.onNav); } catch (e) {} }
    if (st.onNavTarget) { try { chrome.webNavigation.onCreatedNavigationTarget.removeListener(st.onNavTarget); } catch (e) {} }
  }
  function closeTab(id) {
    if (!id || id === tabId) return;
    try { chrome.tabs.remove(id); } catch (e) {}
  }
  /* 【2.0.22.5 · 用户 m05552】只在「前台本来就停在这张抓取标签上」时才把前台还给原页。
   * 用户已经切到别的标签时不再动他 —— 旧实现无条件 activate，抓取窗口里用户点开别的页会被硬拽回原页。 */
  function backToPage() {
    const q = (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.query) ? chrome.tabs.query : null;
    if (!q) return;
    try {
      q({ active: true, currentWindow: true }, (list) => {
        void chrome.runtime.lastError;
        const cur = (list && list[0]) || null;
        if (!cur) return;
        if (cur.id === tabId) return;                              /* 已经在原页：不必切 */
        if (cur.id !== st.createdId) return;                       /* 用户在别的标签上：不抢 */
        try { chrome.tabs.update(tabId, { active: true }); } catch (e) {}
      });
    } catch (e) {}
  }
  st.finish = function (url) {
    if (st.done) return;
    st.done = true;
    stopWatch();
    khPdfHookStop(tabId, requestId);
    if (PDF_GRABS.get(requestId) === st) PDF_GRABS.delete(requestId);
    if (PDF_GRAB_BY_TAB.get(tabId) === st) PDF_GRAB_BY_TAB.delete(tabId);
    /* 只有「插件替用户点」那次才允许关标签/切前台；用户自己点的标签一律不碰（用户口径 m05354） */
    /* 【2.0.14.7 · B 档】同标签页跳转时页面会被带走、内容脚本随之重载，这条结果消息没人接。
     * 地址另存一份（按控件令牌），内容脚本重新注入后自己来问。 */
    if (st.click && url && st.key && st.pageUrl) stashPdf(st.pageUrl, st.key, url);
    /* 【2.0.22.5 · 用户 m05552】没认出 PDF 就一个标签都不碰；认出来了也只关这一张。
     * 旧实现无条件关 + 无条件切回：用户在这 9 秒里自己从原页开的标签（opener 对得上）会被当成
     * 抓取产物 —— 先被压到后台，超时后又被关掉（真机 .tmp/probe-tab-hijack.cjs 复现）。 */
    /* 【2.0.22.6 · 用户 m05859】关标签 / 切前台只认「自己这次合成点击之后出现」的那张（grabTouchable）。
     * 旧口径是 click+gotPdf 就关：用户在 9 秒窗口里自己点开一个真 PDF，也会被当成抓取产物关掉。
     * 不满足就什么都不碰 —— 宁可不关，绝不错关。 */
    if (grabTouchable(st, Date.now())) { closeTab(st.createdId); backToPage(); }
    try { chrome.tabs.sendMessage(tabId, { type: MSG.PDF_GRAB_RESULT, requestId: requestId, url: url || '' }); } catch (e) {}
  };
  /* 只认「本页自己开出来的」标签：openerTabId 必须等于正在抓取的页面。
   * 为什么不再无条件认领：抓取窗口最长 9 秒（PDF_GRAB_TTL），这段时间里用户
   * 自己开的标签、或插件替另一个字段点开的 PDF，都会被当成这一轮的产物，
   * 于是 A 字段存下 B 的地址（两字段同值被面板合并成「A/B」），
   * 或者反过来把用户的标签关掉（m10954 的现场）。 */
  function isOurs(tab) {
    if (!tab || tab.id == null || tab.id === tabId) return false;
    if (tab.openerTabId == null || tab.openerTabId !== tabId) return false;
    if (!grabMaybeClaim(st)) return false;
    if (st.userOpenAt && Date.now() - st.userOpenAt < 600) return false;
    /* 【2026-12-30 · m06282】「替用户点」的那次：整个会话期（12 秒）都认，但只认
     * 「见过我方合成点击、且之后没有用户手势」的产物；用户动手后开出来的标签永远不会被认作抓取产物。
     * 旧版 1.2 秒短窗会把页面异步（>1 秒）才开标签的 PDF 全判成超时。 */
    if (st.click) {
      if (!grabSynthFresh(st)) return false;
    } else if (Date.now() - st.armAt > 3000) {
      return false;
    }
    return true;
  }
  function consider(id, u, inline, verify) {
    if (st.done || (!id && !inline)) return;
    /* 同页查看器报上来的候选只凭容器/地址「长得像」PDF，不能因为地址带 .pdf 就跳过核验：
     * 站点完全可能把一项 HTML 预览挂在 xxx.pdf 地址上；必须由 headIsPdf 看响应头/文件头。 */
    if (!verify) {
      const direct = pdfUrlOf(u);
      if (direct) { st.gotPdf = true; if (id && !st.createdId) st.createdId = id; st.finish(direct); return; }
    }
    const http = /^https?:/i.test(String(u || '')) ? String(u).split('#')[0] : grabParamUrl(u);
    if (!http || st.probed.has(http)) return;
    st.probed.add(http);
    headIsPdf(http, st.pageUrl).then((ok) => { if (ok && !st.done) { st.gotPdf = true; if (id && !st.createdId) st.createdId = id; st.finish(http); } });
  }
  st.onCreated = (tab) => {
    if (st.done) return;
    if (!isOurs(tab)) {
      /* 【2.0.22.6 · 用户 m05859】我方点击信号可能还在路上（跨世界消息是异步的）：先记下来，
       * 等 pdfGrabSynth 到了再决定认不认；没等到信号就一直不认（宁可漏抓，不许错关）。 */
      if (st.click && st.armed && !st.synthAt && tab && tab.id != null && tab.id !== tabId
          && tab.openerTabId === tabId && Date.now() - st.armAt <= PDF_GRAB_TOUCH_MS) {
        st.pendingCreated = { id: tab.id, at: Date.now() };
      }
      return;
    }
    if (!st.createdId) { st.createdId = tab.id; st.claimed = true; }
    if (tab.id !== st.createdId) return;
    /* 【2.0.22.5 · 用户 m05552】认领之后**不再**立刻压后台：这时候还不知道它是不是 PDF
     * （about:blank / 落地页都算），先压后台就等于「用户刚打开就被弹走」。
     * 真正的处理推迟到认出 PDF 的那一刻（见 finish 与 backToPage）。 */
    consider(tab.id, tab.url || tab.pendingUrl);
  };
  st.onUpdated = (id, info, tab) => {
    if (st.done || id === tabId) return;
    /* 还没认领时也只接受本页发起的标签（openerTabId 对不上就跳过，见 isOurs） */
    /* 【2.0.22.6 · 用户 m05859】只更新 onCreated 已经认下的那张：更新事件也会送到早就存在的标签
     * （用户自己的页刷新一下也算），在这里认领会把他那张当成本次抓取产物。 */
    if (id !== st.createdId) return;
    if (id !== st.createdId) return;
    /* 【2.0.22.5 · 用户 m05552】这里原本一认领就 update(active:false) + 把原页拉回前台（2.0.14.4）。
     * 那是「新标签一定是抓取产物」的旧假设：用户在抓取窗口里自己点开一个页（比如案例页），
     * 也会被压到后台、随后被关掉。现在只记录地址，确认是 PDF 之后才由 finish 收尾。 */
    consider(id, (info && info.url) || (tab && tab.url));
  };
  /* 【2.0.14.7 · 用户 m13895 B 档】两种「不产生新标签」的形态也要能拿到地址：
   * ① location.href = … / 表单提交把 PDF 送到**当前标签页**（没有 window.open 可拦）；
   * ② 子 frame 里 window.open（主世界钩子只装在顶层 frame，抓不到）。
   * 只在「替用户点」的会话里、且点击后 4 秒内生效；地址必须真的像 PDF（headIsPdf）才认。 */
  function navCandidate(u) {
    const s = String(u || '').split('#')[0];
    if (!/^https?:/i.test(s)) return '';
    if (st.probed.has(s)) return '';
    st.probed.add(s);
    return s;
  }
  /* 同标签页跳转：先让它走，700ms 后看地址有没有真的变过去。
   * 变了（浏览器已经把页面带到 PDF）就拨回原页 —— 地址已先记下，重载后由内容脚本认领；
   * 没变（服务端 Content-Disposition 直接下载）就只收地址，页面一次都不重载。 */
  function restoreThenFinish(u) {
    if (st.done || st.navPending === u) return;
    /* 【2.0.22.6 · 用户 m05859】拨回原页动的是用户正在看的那张主标签，必须是我方合成点击引起的导航：
     * 没有 synthAt 或已超窗（用户自己点了 PDF 链接）就整段不认，绝不把他的主页拨走。 */
    if (!grabSynthFresh(st)) return;
    /* 用户刚点过普通链接（同页跳转）⇒ 随后 4s 的导航是用户自己的，不拨回、不认。 */
    if (st.userNavAt && Date.now() - st.userNavAt <= PDF_GRAB_NAV_MS) return;
    st.navPending = u;
    setTimeout(() => {
      if (st.done) return;
      try {
        chrome.tabs.get(tabId, (tab) => {
          if (st.done) return;
          const cur = String((tab && (tab.url || tab.pendingUrl)) || '').split('#')[0];
          if (cur && st.pageUrl && cur !== st.pageUrl) {
            try { chrome.tabs.update(tabId, { url: st.pageUrl }); } catch (e) {}
          }
          st.finish(u);
        });
      } catch (e) { st.finish(u); }
    }, 700);
  }
  st.onNav = (d) => {
    if (st.done || !d || d.frameId !== 0 || d.tabId !== tabId) return;
    if (Date.now() - st.armAt > PDF_GRAB_NAV_MS) return;
    if (st.userNavAt && Date.now() - st.userNavAt <= PDF_GRAB_NAV_MS) return;
    const u = navCandidate(d.url);
    if (!u || u === st.pageUrl) return;
    headIsPdf(u, st.pageUrl).then((ok) => { if (ok && !st.done) restoreThenFinish(u); });
  };
  st.onNavTarget = (d) => {
    if (st.done || !d || d.sourceTabId !== tabId) return;
    if (Date.now() - st.armAt > PDF_GRAB_NAV_MS) return;
    /* 【2.0.22.6 · 用户 m05859】新标签同样只认我方合成点击的产物：没有 synthAt / 已超窗，
     * 说明这一下是用户自己点的（isTrusted）—— 标签留给他，地址也不当抓取结果。 */
    if (!grabSynthFresh(st)) return;
    if (st.userNavAt && Date.now() - st.userNavAt <= PDF_GRAB_NAV_MS) return;
    const u = navCandidate(d.url);
    if (!u || u === st.pageUrl) return;
    headIsPdf(u, st.pageUrl).then((ok) => {
      if (!ok || st.done) return;
      st.gotPdf = true;
      if (!st.createdId && d.tabId != null) st.createdId = d.tabId;
      st.finish(u);
    });
  };
  /* 同页查看器的候选地址由内容脚本观察到后送进来：仍复用同一条「确认是 PDF 才收工」的路。
   * 不传新标签 id（0）：既不会关任何标签，也不会把前台拨到别处。 */
  st.consider = (u) => consider(0, u, true, true);
  /* 两个模式都旁听新标签：用户自己点开的那次也能把地址记下来（不压后台、不关标签、不切前台） */
  {
    chrome.tabs.onCreated.addListener(st.onCreated);
    chrome.tabs.onUpdated.addListener(st.onUpdated);
    if (st.click && chrome.webNavigation) {
      try { chrome.webNavigation.onBeforeNavigate.addListener(st.onNav); } catch (e) {}
      try { chrome.webNavigation.onCreatedNavigationTarget.addListener(st.onNavTarget); } catch (e) {}
    }
  }
  /* onUpdated 会漏（同一 URL 重复上报、标签页定向前就先定位）→ 300ms 轮询兜底 */
  st.poll = setInterval(() => {
    if (st.done || !st.createdId) return;
    try {
      chrome.tabs.get(st.createdId, (tab) => {
        if (chrome.runtime.lastError || !tab) return;
        consider(st.createdId, tab.url || tab.pendingUrl);
      });
    } catch (e) {}
  }, 300);
  st.timer = setTimeout(() => st.finish(''), PDF_GRAB_TTL);
  PDF_GRABS.set(requestId, st);
  PDF_GRAB_BY_TAB.set(tabId, st);
  return st;
}
async function pdfGrab(msg, sender) {
  const requestId = String((msg && msg.requestId) || '');
  const tabId = (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : -1;
  if (!requestId || tabId < 0) return { ok: false, error: '没有可回推的标签页' };
  const clickMode = !!(msg && msg.click);
  const prev = PDF_GRABS.get(requestId);
  if (prev && prev.finish) prev.finish('');
  const session = openPdfGrab(tabId, requestId, clickMode, (msg && msg.key) || '');
  /* 先把钩子装好再回话：内容脚本拿到 `{armed:true}` 才去点，否则仍有竞态 */
  const armed = await khPdfHookInstall(tabId, requestId, clickMode);
  if (session) session.armed = !!armed;
  return { ok: true, armed: armed, click: clickMode, requestId: requestId };
}
/* 【2.0.14.7 · B 档】同标签页跳转抓到的地址要跨过一次页面重载：存 storage.session，
 * 内容脚本重新注入后按控件令牌（autoPdfTokenKey）认领回来。5 分钟过期、最多 40 条。 */
const PDF_STASH_KEY = 'khPdfStash';
const PDF_STASH_TTL = 5 * 60 * 1000;
function stashGet() {
  return new Promise((resolve) => {
    try {
      if (!chrome.storage || !chrome.storage.session) { resolve([]); return; }
      chrome.storage.session.get(PDF_STASH_KEY, (o) => {
        void chrome.runtime.lastError;
        const list = (o && Array.isArray(o[PDF_STASH_KEY])) ? o[PDF_STASH_KEY] : [];
        resolve(list);
      });
    } catch (e) { resolve([]); }
  });
}
async function stashPdf(pageUrl, key, url) {
  if (!pageUrl || !key || !url) return;
  const now = Date.now();
  const list = (await stashGet()).filter((x) => x && x.pageUrl && now - x.at < PDF_STASH_TTL);
  list.push({ pageUrl: String(pageUrl).split('#')[0], key: String(key), url: String(url), at: now });
  try { chrome.storage.session.set({ [PDF_STASH_KEY]: list.slice(-40) }); } catch (e) {}
}
async function pdfStashQuery(msg) {
  const page = String((msg && msg.pageUrl) || '').split('#')[0];
  const now = Date.now();
  const list = (await stashGet()).filter((x) => x && now - x.at < PDF_STASH_TTL && x.pageUrl === page);
  return { ok: true, items: list.map((x) => ({ key: x.key, url: x.url })) };
}
/** 【2.0.22.6 · 用户 m05859】钩子回报「插件这次合成点击落到抓取控件上了」。
 *  只记时刻，不做任何动作；关标签 / 切前台 / 拨回原页全部以它为准。 */
function pdfGrabSynth(msg) {
  const requestId = String((msg && msg.requestId) || '');
  const st = PDF_GRABS.get(requestId);
  if (!st) return { ok: false };
  st.synthAt = Date.now();
  /* 信号到之前就开出来的那张（同一轮里先到的 onCreated）：只有它是在点击窗口内出现、且还没被别的会话认下，
   * 才补认 —— 用户自己点的标签不会产生这条信号，所以永远走不到这里。 */
  const pend = st.pendingCreated;
  if (pend && !st.createdId && st.synthAt - pend.at <= PDF_GRAB_TOUCH_MS) { st.createdId = pend.id; st.claimed = true; }
  st.pendingCreated = null;
  /* 同页查看器候选也有同样的跨世界消息先到后到问题：点击信号到之前先存着，
   * 只有确实见过我方合成点击、且仍在触摸窗口内的才继续验证。用户自己点的不产生 synth，永远不认。 */
  const pending = st.pendingCandidates || [];
  st.pendingCandidates = [];
  if (pending.length) {
    const now = Date.now();
    for (const item of pending) {
      if (st.done) break;
      if (item && item.at && now - item.at <= PDF_GRAB_TOUCH_MS) st.consider(item.url);
    }
  }
  return { ok: true };
}
/** 【2026-12-30 · m06282】用户真实手势通知：只记录时刻，不结束会话、不撤钩子。
 *  之后出现的标签/查看器候选/导航不再算作这次自动抓取的产物。 */
function pdfGrabUser(msg, sender) {
  const requestId = String((msg && msg.requestId) || '');
  const st = PDF_GRABS.get(requestId);
  if (!st || st.done) return { ok: false };
  if (sender && sender.tab && st.tabId != null && sender.tab.id !== st.tabId) return { ok: false };
  st.userAt = Date.now();
  if (msg && msg.link) st.userNavAt = Date.now();
  return { ok: true };
}
/** 用户在手势当下自己调用的 window.open：之后 600ms 内出现的新标签不认（会话不中止）。 */
function pdfGrabUserOpen(msg, sender) {
  const requestId = String((msg && msg.requestId) || '');
  const st = PDF_GRABS.get(requestId);
  if (!st || st.done) return { ok: false };
  if (sender && sender.tab && st.tabId != null && sender.tab.id !== st.tabId) return { ok: false };
  st.userOpenAt = Date.now();
  return { ok: true };
}
/* 【2.0.23.38 · 同页查看器】内容脚本观察到 iframe/embed/object 的候选地址。
 * 只接受发起这次抓取的标签页；只验证/认领，不关标签、不切前台。
 * blob:/data: 由内容脚本在页面源里读出字节并核过 %PDF-，走 PDF_GRAB_DONE；这里只接 HTTP(S)
 * 以及浏览器阅读器跳板（chrome-extension://…?file=https://…）。 */
function pdfGrabCandidate(msg, sender) {
  const requestId = String((msg && msg.requestId) || '');
  const tabId = (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : -1;
  const st = PDF_GRABS.get(requestId);
  if (!st || st.done) return { ok: false, error: '抓取窗口已结束' };
  if (!st || tabId !== st.tabId) return { ok: false, error: '不是发起抓取的标签页' };
  const raw = String((msg && msg.url) || '').trim().slice(0, 8192);
  if (!raw) return { ok: false, error: '没有地址' };
  if (/^(blob|data):/i.test(raw)) return { ok: false, error: '本地地址由内容脚本验证' };
  const http = /^https?:/i.test(raw) ? raw : grabParamUrl(raw);
  if (!http || !/^https?:/i.test(http)) return { ok: false, error: '不是可验证的地址' };
  /* 合成点击的会话必须见过我方点击信号：信号还在路上就先挂起。 */
  if (st.click && st.armed && !st.synthAt) {
    if (Date.now() - st.armAt <= 3000) {
      if (!st.pendingCandidates) st.pendingCandidates = [];
      st.pendingCandidates.push({ url: raw, at: Date.now() });
      return { ok: true, queued: true };
    }
    return { ok: false, error: '没见到本次合成点击' };
  }
  if (st.click && st.armed && !grabSynthFresh(st)) {
    return { ok: false, error: '这段是用户操作打开的，不算自动抓取' };
  }
  st.consider(raw);
  return { ok: true };
}
/* 【2.0.23.39 · 方案一】不点击、不弹查看器：内容脚本从控件的 data-pdf / data-* / onclick
 * 直接读到的候选地址。只用只读 headIsPdf 验证（不下载整份、不落盘、不点击页面）；
 * 同一来源最多验 3 个候选，跨源候选拒绝本机/内网地址，避免页面借扩展探测内网。 */
async function pdfDirectProbe(msg, sender) {
  const tab = sender && sender.tab;
  if (!tab || tab.id == null) return { ok: false, url: '' };
  const pageUrl = String(tab.url || '');
  let pageOrigin = '';
  try { pageOrigin = new URL(pageUrl).origin; } catch (e) { pageOrigin = ''; }
  const list = Array.isArray(msg && msg.urls) ? msg.urls.slice(0, 3) : [];
  const seen = {};
  const started = Date.now();
  for (let i = 0; i < list.length; i++) {
    if (Date.now() - started > 4500) break;
    const raw = String(list[i] == null ? '' : list[i]).trim().slice(0, 2048);
    if (!/^https?:/i.test(raw) || seen[raw]) continue;
    seen[raw] = 1;
    let target = null;
    try { target = new URL(raw); } catch (e) { continue; }
    if (!/^https?:$/.test(target.protocol)) continue;
    if (target.origin !== pageOrigin && (!KH.HostNet || KH.HostNet.isPrivateHost(target.hostname))) continue;
    try {
      if (await headIsPdf(target.href, pageUrl)) return { ok: true, url: target.href };
    } catch (e) { /* 验不了就看下一个候选 */ }
  }
  return { ok: false, url: '' };
}
function pdfGrabDone(msg, sender) {
  const requestId = String((msg && msg.requestId) || '');
  const st = PDF_GRABS.get(requestId);
  if (!st || st.done) return { ok: false };
  if (sender && sender.tab && st.tabId != null && sender.tab.id !== st.tabId) return { ok: false };
  const raw = String((msg && msg.url) || '').trim();
  if (!raw) return { ok: true };
  /* 【2026-12-29】本地 blob/data 由内容脚本在页面源里核过 %PDF- 才上报，直接收；
   * http(s) 必须确认真的是 PDF（.pdf 直链或 HEAD/Range 看类型与文件头），
   * 不能把钩子截到的任意 window.open 地址（图片、普通页面）当成 PDF 存进字段。 */
  if (/^(blob|data):/i.test(raw)) { st.gotPdf = true; st.finish(raw); return { ok: true }; }
  const direct = pdfUrlOf(raw);
  if (direct) { st.gotPdf = true; st.finish(direct); return { ok: true }; }
  if (/^https?:/i.test(raw)) { st.consider(raw); return { ok: true }; }
  return { ok: false };
}
/* 【2026-12-29】内容脚本中止本次抓取（用户自己动手/页面切走/旧页放弃）：立刻结束会话并撤钩子，
 * 之后出现的新标签、候选地址一概不再认领。只在发起抓取的同一标签页内有效。 */
function pdfGrabAbort(msg, sender) {
  const requestId = String((msg && msg.requestId) || '');
  const st = PDF_GRABS.get(requestId);
  if (!st || st.done) return { ok: false };
  if (sender && sender.tab && st.tabId != null && sender.tab.id !== st.tabId) return { ok: false };
  if (st.finish) st.finish('');
  return { ok: true };
}
/** 点 PDF 小标看**正文**：内容脚本自己开标签会被站点拦，统一由这里开。 */
function pdfOpen(msg) {
  const raw = String((msg && msg.url) || '');
  const url = pdfUrlOf(raw) || raw;
  if (!/^https?:/i.test(url)) return { ok: false, error: '地址不可用' };
  try {
    chrome.tabs.create({ url: url, active: true });
    return { ok: true, url: url };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
/* 【2.0.16.8 · 用户 m22343】把 PDF 字节取回来给内容脚本当页渲染。
 * 为什么在后台取：内容脚本在页面世界里 fetch 跨域会被 CORS 与站点 CSP 拦；后台有 host_permissions，
 * 且 `credentials: 'include'` 能带上登录态（很多授权书是登录后才给的直链）。
 * 回传用 base64 是因为 sendMessage 只走结构化克隆的 JSON 子集，ArrayBuffer 不做转换会丢。 */
const PDF_INLINE_MAX = 24 * 1024 * 1024;   // 再大就别塞进消息通道：转 base64 会膨胀 1/3，接近 IPC 上限
const PDF_INLINE_MS = 30000;               // 取不回来也别让用户干等
function b64OfBytes(u8) {
  let out = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) {
    out += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  }
  return btoa(out);
}
/* 【2.0.20.8 · 安全体检】这条专线是页面侧取 PDF 字节的唯一通道（页面自己 fetch 跨域拿不到），不能删；
 * 就地加固：① 只允许抓「发消息的页面」同源的 PDF；② 跨源时一律不带凭据（credentials:'omit'）；
 * ③ 本机 / 内网地址一律拒绝 —— 免得它变成借用户身份读任意站点、或探测内网的入口。
 * 私网判定只有一份：src/core/host-net.js 的 KH.HostNet（此前这里是第三份弱版副本，认不出
 * ::ffff: 映射 / fc00::/7 / fe80::/10 / 单标签内网短名 —— 见 2026-12-09 体检 SEC-01）。 */
function rejectPrivate(urlObj) {
  const h = urlObj && urlObj.hostname;
  if (!KH.HostNet) return '这个地址是本机 / 内网';      /* 缺单源就按内网处理（失败即不放行） */
  return KH.HostNet.isPrivateHost(h) ? KH.HostNet.privateText(h) : '';
}

async function pdfBytes(msg, sender, opts) {
  const extra = opts || {};
  if (extra.signal && extra.signal.aborted) return { ok: false, cancelled: true, error: '已取消' };
  const url = String((msg && msg.url) || '');
  if (!/^https?:/i.test(url)) return { ok: false, error: '地址不可用' };
  let target = null;
  try { target = new URL(url); } catch (e) { return { ok: false, error: '地址不可用' }; }
  const whyPrivate = rejectPrivate(target);
  if (whyPrivate) return { ok: false, error: whyPrivate + '，不抓取' };
  let sameOrigin = false;
  try {
    const from = (sender && (sender.url || (sender.tab && sender.tab.url))) || '';
    if (from) sameOrigin = new URL(from).origin === target.origin;
  } catch (e) { sameOrigin = false; }
  const creds = sameOrigin ? 'include' : 'omit';
  /* 【P2 · PDF 字节复用】同一标签页/帧/文档内，自动 OCR 预取、点击阅读、关闭重开共用；
   * 拿不到作用域（无 documentId）时 get 返回 null，按原逻辑每次现取。 */
  const pdfCache = (self.KH && self.KH.PdfByteCache) || null;
  const cachedBytes = pdfCache ? pdfCache.get(sender, url) : null;
  if (cachedBytes && cachedBytes.length) {
    return { ok: true, b64: b64OfBytes(cachedBytes), bytes: cachedBytes.length, cached: true };
  }
  const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) { /* ignore */ } }, PDF_INLINE_MS) : null;
  const onAbort = () => { try { if (ctl) ctl.abort(); } catch (e) { /* ignore */ } };
  try { if (ctl && extra.signal) extra.signal.addEventListener('abort', onAbort, { once: true }); } catch (e) { /* ignore */ }
  try {
    const r = await fetch(url, ctl ? { signal: ctl.signal, credentials: creds, redirect: 'manual' } : { credentials: creds, redirect: 'manual' });
    if (r && (r.type === 'opaqueredirect' || r.status === 0)) {
      return { ok: false, error: '安全策略已拒绝：这份 PDF 的地址发生重定向，不跟随未校验地址' };
    }
    if (!r || !r.ok) return { ok: false, error: '取不到这份 PDF（HTTP ' + String(r && r.status) + '）' };
    const buf = await r.arrayBuffer();
    if (!buf || !buf.byteLength) return { ok: false, error: '这份 PDF 是空的' };
    if (buf.byteLength > PDF_INLINE_MAX) {
      return { ok: false, error: '这份 PDF 太大（' + Math.round(buf.byteLength / 1048576) + 'MB），不在当页打开' };
    }
    if (pdfCache) pdfCache.set(sender, url, new Uint8Array(buf));
    return { ok: true, b64: b64OfBytes(new Uint8Array(buf)), bytes: buf.byteLength };
  } catch (e) {
    return { ok: false, error: '取不到这份 PDF：' + String((e && e.message) || e) };
  } finally {
    if (timer) clearTimeout(timer);
    try { if (extra.signal) extra.signal.removeEventListener('abort', onAbort); } catch (e) { /* ignore */ }
  }
}
/* 【P2 · PDF 字节复用】自动 OCR 的公开 http(s) PDF：后台先走带作用域缓存的 pdfBytes，
 * 取到的 base64 直接随 OCR_PDF 任务交给离屏，离屏不再重复 fetch；随后用户点击/重开同一份 PDF
 * 时，pdfBytes 直接命中这份缓存。内网/本机、本地 blob/data（内容脚本已带 pdfData）、拿不到文档作用域
 * 或后台取失败时，都原样交给离屏按旧路径处理，不改变原有能力与安全边界。 */
/* PDF OCR 在转交离屏之前可能先做同源预取；旧页取消时若预取还没结束，任务尚未登记
 * 到 OcrHost，单靠 cancelTab 撤不到。这里在后台按 tab/page 登记预取令牌，取消时先
 * abort 预取并标 cancelled，submit 前再次核对；进入 OcrHost 后由其代次与显式队列继续兜底。 */
const PDF_PREFETCH = new Map();
function cancelPdfPrefetch(tabId, pageId) {
  if (tabId == null) return;
  const pid = pageId ? String(pageId) : '';
  const set = PDF_PREFETCH.get(tabId);
  if (!set) return;
  for (const token of Array.from(set)) {
    if (pid && token.pageId && token.pageId !== pid) continue;
    token.cancelled = true;
    try { if (token.ctl) token.ctl.abort(); } catch (e) { /* ignore */ }
  }
}
function cancelOcrForTab(tabId, pageId, ids) {
  cancelPdfPrefetch(tabId, pageId);
  try { self.OcrHost.cancelTab(tabId, pageId, ids); } catch (e) { /* ignore */ }
}
async function ocrPdfWithSharedBytes(msg, sender) {
  const cache = (self.KH && self.KH.PdfByteCache) || null;
  const src = String((msg && msg.src) || '');
  if (!cache || !msg || msg.pdfData || !cache.canScope(sender) || !/^https?:/i.test(src)) {
    return self.OcrHost.submitPdf(msg, sender);
  }
  const tabId = (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : null;
  const token = {
    tabId: tabId, pageId: (msg && msg.pageId) ? String(msg.pageId) : '', cancelled: false,
    ctl: (typeof AbortController === 'function') ? new AbortController() : null
  };
  if (tabId != null) {
    if (!PDF_PREFETCH.has(tabId)) PDF_PREFETCH.set(tabId, new Set());
    PDF_PREFETCH.get(tabId).add(token);
  }
  let next = msg;
  try {
    try {
      const got = await pdfBytes({ url: src }, sender, { signal: token.ctl ? token.ctl.signal : null });
      if (got && got.ok && got.b64) next = Object.assign({}, msg, { pdfData: got.b64 });
    } catch (e) { /* 预取失败：交给离屏走旧路径，不丢 OCR 结果 */ }
    if (token.cancelled) return { ok: false, code: 'cancelled' };
    return await self.OcrHost.submitPdf(next, sender);
  } finally {
    if (tabId != null && PDF_PREFETCH.has(tabId)) {
      const set = PDF_PREFETCH.get(tabId);
      set.delete(token);
      if (!set.size) PDF_PREFETCH.delete(tabId);
    }
  }
}
const QR_INLINE_MAX = 8 * 1024 * 1024;     // 图标一般几十 KB；8MB 只防畸形图撑爆消息通道
const QR_INLINE_MS = 15000;
/* 【2.0.21.6 · 用户 m03376】图标二维码的跨域兜底：canvas 读不到像素时，由后台按
 * host_permissions 取字节，再用 data: URL 回到页面里解码。安全口径与 pdfBytes 一致：
 * 只抓 http(s)、拒内网/本机、同源才带凭据、跨源 omit。 */
async function qrBytes(msg, sender) {
  const url = String((msg && msg.url) || '');
  if (!/^https?:/i.test(url)) return { ok: false, error: '地址不可用' };
  let target = null;
  try { target = new URL(url); } catch (e) { return { ok: false, error: '地址不可用' }; }
  const whyPrivate = rejectPrivate(target);
  if (whyPrivate) return { ok: false, error: whyPrivate + '，不抓取' };
  let sameOrigin = false;
  try {
    const from = (sender && (sender.url || (sender.tab && sender.tab.url))) || '';
    if (from) sameOrigin = new URL(from).origin === target.origin;
  } catch (e) { sameOrigin = false; }
  const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) { /* ignore */ } }, QR_INLINE_MS) : null;
  try {
    const r = await fetch(url, ctl ? { signal: ctl.signal, credentials: sameOrigin ? 'include' : 'omit', redirect: 'manual' } : { credentials: sameOrigin ? 'include' : 'omit', redirect: 'manual' });
    if (r && (r.type === 'opaqueredirect' || r.status === 0)) return { ok: false, error: '安全策略已拒绝：图片地址发生重定向，不跟随未校验地址' };
    if (!r || !r.ok) return { ok: false, error: '取不到图片（HTTP ' + String(r && r.status) + '）' };
    const type = String((r.headers.get('content-type') || '')).split(';')[0].trim().toLowerCase();
    if (type && !/^image\//.test(type)) return { ok: false, error: '返回的不是图片' };
    const buf = await r.arrayBuffer();
    if (!buf || !buf.byteLength) return { ok: false, error: '图片是空的' };
    if (buf.byteLength > QR_INLINE_MAX) return { ok: false, error: '图片太大（' + Math.round(buf.byteLength / 1048576) + 'MB）' };
    return { ok: true, b64: b64OfBytes(new Uint8Array(buf)), mime: type || 'image/png' };
  } catch (e) {
    return { ok: false, error: '取不到图片：' + String((e && e.message) || e) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
/* 【第四轮 · 图片内存】重要笔记悬窗的小图通道：按原图地址取一次、只在内存里缩成最长边 200px
 * 的 webp 小图回传，随后立刻 bmp.close()。卡片只保存这份小图与原图 URL 字符串 —— 原图的
 * 位图/大 data URL 不挂在缩略图 DOM 上，只有点开灯箱（或 OCR 自己按需取图）时才会完整解码。
 * 这里刻意不套 pdfBytes 的 rejectPrivate：E2E fixture 与不少用户的业务图就在 localhost/内网；
 * 本通道只回“这张图缩小后的样子”，不读文档、不写存储，且跨源仍不带凭据。 */
const IMG_THUMB_EDGE = 200;
const IMG_THUMB_FETCH_MAX = 16 * 1024 * 1024;
const IMG_THUMB_MS = 12000;
/* 【2.0.26 · P2】缩略图并发闸门：一张大原图要整份读入再解码，32 张同时进可见区时旧实现
 * 会同时发起 32 份 fetch+ImageBitmap，把 Service Worker 堆和解码内存顶出尖峰。这里只限
 * 本通道的并发（每张仍在完成/失败/超时后立刻 close 位图）；队列只存 Promise resolver，
 * 不存原图字节，页面关闭后回调自然落空，不跨会话保存任何内容。 */
const IMG_THUMB_MAX_ACTIVE = 3;
let imgThumbSeq = 0;
const imgThumbActiveJobs = new Map();
const imgThumbWaiters = [];
function imgThumbAcquire(tabId, ctl) {
  const id = ++imgThumbSeq;
  if (imgThumbActiveJobs.size < IMG_THUMB_MAX_ACTIVE) {
    imgThumbActiveJobs.set(id, { tabId: tabId, ctl: ctl });
    return Promise.resolve(id);
  }
  return new Promise((resolve) => {
    imgThumbWaiters.push({ id: id, tabId: tabId, ctl: ctl, cancelled: false, resolve: resolve });
  });
}
function imgThumbRelease(slot) {
  imgThumbActiveJobs.delete(slot);
  while (imgThumbWaiters.length) {
    const next = imgThumbWaiters.shift();
    if (next.cancelled) continue;
    imgThumbActiveJobs.set(next.id, { tabId: next.tabId, ctl: next.ctl });
    next.resolve(next.id);           /* 名额直接转交，活跃任务数保持不超上限 */
    return;
  }
}
/* 【P1 · 多标签回收】标签隐藏休眠/关闭/面板销毁时：排队中的直接撤回，正在 fetch 的中止，
 * 名额立即让给前台标签页；解码中的位图仍由 imgThumb 的 finally close。 */
function imgThumbCancelTab(tabId) {
  if (tabId == null) return 0;
  let n = 0;
  for (let i = imgThumbWaiters.length - 1; i >= 0; i--) {
    const w = imgThumbWaiters[i];
    if (w.tabId !== tabId) continue;
    imgThumbWaiters.splice(i, 1);
    w.cancelled = true;
    w.resolve(false);
    n++;
  }
  for (const job of imgThumbActiveJobs.values()) {
    if (job.tabId !== tabId) continue;
    try { if (job.ctl) job.ctl.abort(); } catch (e) { /* ignore */ }
    n++;
  }
  return n;
}
/* 【2.0.27 · 30×10MB 大图】缩略图只需 200px，旧实现 createImageBitmap(blob) 会把 10MB 原图按全尺寸
 * 解码（4000×3000 = 48MB RGBA）再缩掉，30 张同时可见时解码尖峰把 Service Worker 顶出内存抖动。
 * 先只读文件头拿尺寸（PNG/JPEG/GIF/WebP），再让 createImageBitmap 带 resizeWidth/resizeHeight
 * 直接按目标尺寸解码；读不到尺寸或平台不支持 resize 选项时回退整图解码，行为与旧版一致。 */
async function imgDimsOfBlob(blob) {
  try {
    const head = new Uint8Array(await blob.slice(0, 131072).arrayBuffer());
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (head.length >= 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return { w: dv.getUint32(16), h: dv.getUint32(20) };
    }
    if (head.length >= 10 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46) {
      return { w: head[6] | (head[7] << 8), h: head[8] | (head[9] << 8) };
    }
    if (head.length >= 30 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
      && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
      const tag = String.fromCharCode(head[12], head[13], head[14], head[15]);
      if (tag === 'VP8X') {
        return { w: 1 + (head[24] | (head[25] << 8) | (head[26] << 16)), h: 1 + (head[27] | (head[28] << 8) | (head[29] << 16)) };
      }
      if (tag === 'VP8 ') return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
      if (tag === 'VP8L') {
        const bits = dv.getUint32(21, true);
        return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8) {
      let i = 2;
      while (i + 9 < head.length) {
        if (head[i] !== 0xff) { i++; continue; }
        const m = head[i + 1];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd9) || m === 0xff) { i += (m === 0xff ? 1 : 2); continue; }
        if (m === 0xda) break;
        const len = (head[i + 2] << 8) | head[i + 3];
        if (len < 2) break;
        const isSof = (m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf);
        if (isSof) return { w: (head[i + 7] << 8) | head[i + 8], h: (head[i + 5] << 8) | head[i + 6] };
        i += 2 + len;
      }
    }
  } catch (e) { /* 读不到尺寸：回退 */ }
  return null;
}
async function imgThumb(msg, sender) {
  const url = String((msg && msg.src) || '');
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '地址不可用' };
  let target = null;
  try { target = new URL(url); } catch (e) { return { ok: false, error: '地址不可用' }; }
  let sameOrigin = false;
  try {
    const from = (sender && (sender.url || (sender.tab && sender.tab.url))) || '';
    if (from) sameOrigin = new URL(from).origin === target.origin;
  } catch (e) { sameOrigin = false; }
  const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
  const tabId = (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : null;
  const slot = await imgThumbAcquire(tabId, ctl);
  if (!slot) return { ok: false, cancelled: true, error: '已取消' };
  const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) { /* ignore */ } }, IMG_THUMB_MS) : null;
  let bmp = null;
  try {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
      return { ok: false, error: '当前环境不能生成小图' };
    }
    /* 【P3】本机/内网业务图仍按原能力直取；公网图片不自动跟随重定向（防公网入口 302 到内网）。
     * manual 下公网重定向是 opaqueredirect，直接拒绝并释放配额。 */
    const localImg = !!(KH.HostNet && KH.HostNet.isPrivateHost(target.hostname));
    const r = await fetch(url, {
      signal: ctl ? ctl.signal : undefined,
      credentials: sameOrigin ? 'include' : 'omit',
      redirect: localImg ? 'follow' : 'manual',
      cache: 'force-cache'
    });
    if (r && (r.type === 'opaqueredirect' || r.status === 0)) return { ok: false, error: '安全策略已拒绝：图片地址发生重定向' };
    if (!r || !r.ok) return { ok: false, error: '取不到图片（HTTP ' + String(r && r.status) + '）' };
    const type = String((r.headers.get('content-type') || '')).split(';')[0].trim().toLowerCase();
    if (type && !/^image\//.test(type)) return { ok: false, error: '返回的不是图片' };
    const len = Number(r.headers.get('content-length') || 0);
    if (len > IMG_THUMB_FETCH_MAX) return { ok: false, error: '图片太大' };
    /* 【2.0.27 · 大图占用】直接流进 Blob，不再 arrayBuffer→Blob 复制一份原图字节。 */
    const blob = typeof r.blob === 'function' ? await r.blob() : new Blob([await r.arrayBuffer()], { type: type || 'image/*' });
    if (!blob || !blob.size) return { ok: false, error: '图片是空的' };
    if (blob.size > IMG_THUMB_FETCH_MAX) return { ok: false, error: '图片太大' };
    /* 【2.0.27】按目标尺寸解码：先读头拿宽高，能缩小就直接带 resize 选项解码，不再整张原图解码。 */
    let resized = null;
    try {
      const dims = await imgDimsOfBlob(blob);
      if (dims && dims.w > 0 && dims.h > 0) {
        const ts = Math.min(1, IMG_THUMB_EDGE / Math.max(dims.w, dims.h));
        if (ts < 1) {
          const rw = Math.max(1, Math.round(dims.w * ts));
          const rh = Math.max(1, Math.round(dims.h * ts));
          try { resized = await createImageBitmap(blob, { resizeWidth: rw, resizeHeight: rh, resizeQuality: 'medium' }); } catch (e) { resized = null; }
        }
      }
    } catch (e) { resized = null; }
    if (resized) bmp = resized;
    else bmp = await createImageBitmap(blob);
    const w0 = bmp.width || 0, h0 = bmp.height || 0;
    if (!w0 || !h0) return { ok: false, error: '图片尺寸无效' };
    const scale = Math.min(1, IMG_THUMB_EDGE / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ok: false, error: '当前环境不能绘制小图' };
    ctx.drawImage(bmp, 0, 0, w, h);
    const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.72 });
    if (!out || !out.size) return { ok: false, error: '小图为空' };
    const bytes = new Uint8Array(await out.arrayBuffer());
    return { ok: true, dataUrl: 'data:' + (out.type || 'image/webp') + ';base64,' + b64OfBytes(bytes), w: w, h: h };
  } catch (e) {
    if (ctl && ctl.signal && ctl.signal.aborted) return { ok: false, cancelled: true, error: '已取消' };
    return { ok: false, error: '生成小图失败：' + String((e && e.message) || e) };
  } finally {
    if (timer) clearTimeout(timer);
    if (bmp && typeof bmp.close === 'function') { try { bmp.close(); } catch (e) { /* ignore */ } }
    imgThumbRelease(slot);
  }
}
/* 【2.0.22.2 · 用户 m04212】深查两道闸的第二道：请求已经发出去了，结果不能在页面刷新时丢。
 *   · 同一个 key 在飞时第二个请求直接搭同一趟 —— 两个帧/to 两处面板要同一张卡只算一次；
 *   · 算完把结论自己写回 khRiskAuditV1 —— 页面被刷新掉、面板被关掉，重开直接读缓存。
 * 第一道闸是页面侧的 pending 占位（important-note.js riskEnqueue），管「还没发出去」。 */
const RISK_INFLIGHT = new Map();
/* 【2.0.23.36】每次强制重查递增；旧代次的在途回执不得再写回缓存覆盖新结论。 */
const RISK_EPOCH = new Map();
const RISK_CACHE_KEY = 'khRiskAuditV1';
/* 与 src/features/risk-audit.js 的 AI_TTL / CACHE_MAX 一致；后台没有加载 risk-audit，
 * 在串行写入口做同一道过期与上限裁剪，避免后台回写把缓存变成只增不减。 */
const RISK_CACHE_TTL = 14 * 24 * 60 * 60 * 1000;
const RISK_CACHE_MAX = 200;
/* 后台是深查缓存的唯一合并写者：页面 pending/结论、后台 AI 回执全部串到这一条 Promise 链。
 * 串行化后每个事务都在上一个事务 set 完成后再 get，跨帧/跨上下文不会互相覆盖。 */
let riskCacheTail = Promise.resolve();

function trimRiskCache(cache, now) {
  if (!cache || typeof cache !== 'object') return false;
  let changed = false;
  const t = Number(now) > 0 ? Number(now) : Date.now();
  const keys = Object.keys(cache);
  for (let i = 0; i < keys.length; i++) {
    const it = cache[keys[i]];
    const at = (it && typeof it === 'object') ? Number(it.at) || 0 : 0;
    const badError = !!(it && typeof it === 'object' && it.error && !it.verdict && !it.pending);
    const badShape = !it || typeof it !== 'object' || Array.isArray(it) ||
      (!it.pending && ['safe', 'suspect', 'risky'].indexOf(String(it.verdict || '')) < 0);
    if (!at || t - at > RISK_CACHE_TTL || badError || badShape) { delete cache[keys[i]]; changed = true; continue; }
    /* 成功结论与错误标记不能共存：旧版本或跨页合并残留的 error 不得压过有效 verdict。 */
    if (it.verdict && it.error) { delete it.error; changed = true; }
  }
  const left = Object.keys(cache);
  if (left.length > RISK_CACHE_MAX) {
    left.sort((a, b) => (Number(cache[a] && cache[a].at) || 0) - (Number(cache[b] && cache[b].at) || 0));
    for (let i = 0; i < left.length - RISK_CACHE_MAX; i++) { delete cache[left[i]]; changed = true; }
  }
  return changed;
}

function riskCacheTransact(mutate) {
  const run = () => new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(!!ok);
    };
    try {
      chrome.storage.local.get(RISK_CACHE_KEY, (v) => {
        try {
          const cur = (v && v[RISK_CACHE_KEY] && typeof v[RISK_CACHE_KEY] === 'object') ? v[RISK_CACHE_KEY] : {};
          let changed = false;
          try { changed = mutate(cur) === true; } catch (e) { finish(false); return; }
          const trimmed = trimRiskCache(cur);
          if (!changed && !trimmed) { finish(true); return; }
          const o = {};
          o[RISK_CACHE_KEY] = cur;
          try {
            chrome.storage.local.set(o, () => {
              try { void (chrome.runtime && chrome.runtime.lastError); } catch (e) { /* 通道已失效 */ }
              finish(true);
            });
          } catch (e) { finish(false); }
        } catch (e) { finish(false); }
      });
    } catch (e) { finish(false); }
  });
  riskCacheTail = riskCacheTail.then(run, run);
  return riskCacheTail;
}

function persistRiskResult(key, res) {
  if (!key || !res || !res.ok || !res.data) return Promise.resolve(false);
  try {
    return riskCacheTransact((cur) => {
      const resultSeq = (res && res.__riskSeq != null) ? res.__riskSeq : null;
      if (resultSeq != null && (RISK_EPOCH.get(key) || 0) !== resultSeq) return false;
      const entry = Object.assign({ at: Date.now(), text: String((res && res.text) || '').slice(0, 400) }, res.data);
      if (['safe', 'suspect', 'risky'].indexOf(String(entry.verdict || '')) < 0) return false;
      delete entry.error;
      delete entry.pending;
      const old = cur[key];
      /* 已有更新的非 pending 结论就不覆盖（另一处先写成功了）；pending 可被同一代次结果覆盖。 */
      if (old && !old.pending && old.verdict && !old.error && (Number(old.at) || 0) > (Number(entry.at) || 0)) return false;
      cur[key] = entry;
      return true;
    });
  } catch (e) { return Promise.resolve(false); /* 落盘失败不影响本次回执 */ }
}

/* 页面侧 pending / 超时占位 / 本地回执的合并写入口：每个 key 取 at 更新的那条，等值保留旧值，
 * 防止迟到的 pending 快照盖掉已落盘的结论。入口只接受普通对象，上限由 trimRiskCache 统一裁剪。 */
function riskCacheMerge(msg) {
  const entries = (msg && msg.entries && typeof msg.entries === 'object') ? msg.entries : null;
  if (!entries) return Promise.resolve({ ok: false, error: '没有要合并的深查缓存' });
  return riskCacheTransact((cur) => {
    let changed = false;
    const keys = Object.keys(entries);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const s = entries[k];
      if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
      const at = Number(s.at) || 0;
      if (!at) continue;
      const old = cur[k];
      /* 页面传来的临时失败（未查明）只用于本页即时反馈，绝不进入持久缓存；
       * 同一时刻旧版本留下的 error 条目也按“无效旧值”处理，允许结论直接恢复。 */
      if (s.error && !s.verdict && !s.pending) continue;
      const clean = Object.assign({}, s);
      delete clean.error;
      if (clean.pending) {
        /* 在飞占位不能盖掉已经存在的有效结论：别的帧重开先看到旧结论，真正的成功回执随后原子覆盖。 */
        if (!old || (old.pending && at > (Number(old.at) || 0))) { cur[k] = clean; changed = true; }
        continue;
      }
      if (['safe', 'suspect', 'risky'].indexOf(String(clean.verdict || '')) < 0) continue;
      delete clean.pending;
      const oldValid = !!(old && !old.pending && !old.error && String(old.verdict || ''));
      if (!old || !oldValid || at > (Number(old.at) || 0)) { cur[k] = clean; changed = true; }
    }
    return changed;
  }).then((ok) => ({ ok: !!ok }));
}

/** 深查入口：按 key 去重 + 完成后落盘。key 为空（老页面）时退化成直接透传。 */
function riskScan(msg, sender) {
  const key = String((msg && msg.key) || '');
  const force = !!(msg && msg.force);
  if (force && key) {
    RISK_EPOCH.set(key, (RISK_EPOCH.get(key) || 0) + 1);
    RISK_INFLIGHT.delete(key);
  }
  if (key && RISK_INFLIGHT.has(key)) return RISK_INFLIGHT.get(key);
  const seq = key ? (RISK_EPOCH.get(key) || 0) : null;
  const p = self.KhAi.riskCheck({
    title: (msg && msg.title) || '', icon: (msg && msg.icon) || '',
    dev: (msg && msg.dev) || '', pkg: (msg && msg.pkg) || '',
    chatId: riskChatOf(sender)
  });
  if (!key) return p;
  const job = Promise.resolve(p).then((res) => {
    const tagged = (res && typeof res === 'object') ? Object.assign({}, res, { __riskSeq: seq }) : res;
    /* 等合并写真正落盘后再把回执交给页面：页面此时关掉也能从缓存读到结果。 */
    return persistRiskResult(key, tagged).then(() => res, () => res);
  });
  RISK_INFLIGHT.set(key, job);
  const clear = () => { if (RISK_INFLIGHT.get(key) === job) RISK_INFLIGHT.delete(key); };
  job.then(clear, clear);
  return job;
}

/* ============================================================================
 * 登记号核验（2.0.22.7 · 用户 m06574 / m06795）
 * ----------------------------------------------------------------------------
 * 内容脚本只发「编号 + 站点根」，这里负责三件事：找到站点登录态 → 发一次综合查询 → 回结构化结果。
 *
 * 为什么不把 token 交给内容脚本：token 一旦进了页面的扩展隔离世界或插件存储，就等于长期持有
 * 别人的账号凭据。这里每次现读、用完即弃，token 只活在一次函数调用里，不落盘、不进日志。
 *
 * 标签页纪律（2.0.22.5 / 2.0.22.6 的教训）：没有已打开的站点标签时，自己开一张后台页读完 token
 * 就关；关前先 `tabs.get`，用户正看着它就不关。绝不动用户自己的标签。
 * ========================================================================= */
const REG_VERIFY_INFLIGHT = new Map();
const REG_CACHE_KEY = 'khRegVerifyV1';
const REG_CACHE_TTL_HIT = 14 * 24 * 3600 * 1000;
const REG_CACHE_TTL_MISS = 14 * 24 * 3600 * 1000;
const REG_CACHE_MAX = 200;
let regCacheTail = Promise.resolve();
function regCacheTask(fn) {
  const run = () => Promise.resolve().then(fn);
  const next = regCacheTail.then(run, run);
  regCacheTail = next.then(() => undefined, () => undefined);
  return next;
}
function regCacheRead() {
  return new Promise((resolve) => {
    try {
      if (!chrome.storage || !chrome.storage.local) { resolve({}); return; }
      chrome.storage.local.get(REG_CACHE_KEY, (res) => {
        const map = (res && res[REG_CACHE_KEY]) || {};
        resolve(map && typeof map === 'object' ? map : {});
      });
    } catch (e) { resolve({}); }
  });
}
function regCacheTrim(cache, now) {
  now = now || Date.now();
  for (const key of Object.keys(cache)) {
    const e = cache[key];
    if (!e || typeof e !== 'object' || !e.at) { delete cache[key]; continue; }
    const ttl = e.state === 'hit' ? REG_CACHE_TTL_HIT : (e.state === 'miss' ? REG_CACHE_TTL_MISS : -1);
    if (ttl < 0 || (e.state === 'hit' && !e.changeAware) || (now - e.at) > ttl) delete cache[key];
  }
  const keys = Object.keys(cache).sort((a, b) => (cache[b].at || 0) - (cache[a].at || 0));
  for (let i = REG_CACHE_MAX; i < keys.length; i++) delete cache[keys[i]];
  return cache;
}
function regCacheWrite(map) {
  return new Promise((resolve) => {
    try {
      if (!chrome.storage || !chrome.storage.local) { resolve(); return; }
      chrome.storage.local.set({ [REG_CACHE_KEY]: map }, () => {
        void ((chrome.runtime && chrome.runtime.lastError) || null);
        resolve();
      });
    } catch (e) { resolve(); }
  });
}
/* 后台是登记核验缓存的唯一落盘者：两个标签同时得到结果时，后完成者不能拿旧快照盖掉先完成者。 */
function regCacheTransact(mutate) {
  return regCacheTask(async () => {
    const map = await regCacheRead();
    regCacheTrim(map, Date.now());
    if (typeof mutate === 'function') mutate(map);
    regCacheTrim(map, Date.now());
    await regCacheWrite(map);
    return map;
  });
}
function regMergeEntries(map, entries) {
  if (!entries || typeof entries !== 'object') return;
  for (const key of Object.keys(entries)) {
    const e = entries[key];
    if (!e || typeof e !== 'object' || !Number.isFinite(Number(e.at))) continue;
    if (e.state !== 'hit' && e.state !== 'miss') continue;
    if (e.state === 'hit' && !e.changeAware) continue;
    const prev = map[key];
    if (!prev || Number(e.at) >= Number(prev.at || 0)) map[key] = Object.assign({}, e, { at: Number(e.at) });
  }
}
async function regCachePersist(key, data) {
  if (!data || (data.state !== 'hit' && data.state !== 'miss')) return;
  const entry = Object.assign({}, data, { at: Date.now() });
  if (entry.state === 'hit' && !entry.changeAware) entry.changeAware = 1;
  await regCacheTransact((map) => { regMergeEntries(map, { [key]: entry }); });
}
async function regCacheMerge(msg) {
  const entries = msg && msg.entries;
  if (!entries || typeof entries !== 'object') return { ok: false };
  const map = await regCacheTransact((m) => { regMergeEntries(m, entries); });
  return { ok: true, kept: Object.keys(map).length };
}
const REG_SITE_DEFAULT = 'http://118.186.244.183:7280';
const REG_TAB_WAIT_MS = 12000;
const REG_NUM_RE = /^(?:2\d{3}SR[A-Z0-9]{4,9}|20(?:2[2-9]|[3-9]\d)SA\d{7})$/;

/** 站点根：只收 http(s) 的 origin；非法或空 → 用默认值。 */
function regBase(raw) {
  const s = String(raw == null ? '' : raw).trim() || REG_SITE_DEFAULT;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin;
  } catch (e) { return ''; }
}

/** R41 变更记录的 items 文案 → 统一字段名；不认识的项返回空串（不动）。 */
function regChangeKey(name) {
  const s = String(name == null ? '' : name).replace(/\s+/g, '');
  if (/软件全称|软件名称|应用名称/.test(s) && !/简称/.test(s)) return 'softwareFullName';
  if (/软件简称|应用简称/.test(s)) return 'softwareShortName';
  if (/版本/.test(s)) return 'version';
  if (/著作权人|版权人|版权所有人|权利人/.test(s)) return 'owners';
  return '';
}

/** 把 R41 变更记录按登记日期升序并入原始登记：只覆盖变更后的非空值，原记录不改。
 *  afterContent 的逗号值与 items 按顺序对应；只有一项时整串就是该项的值。
 *  值个数与项数对不上（如著作权人名单本身带逗号）时，名称类按开头位置、版本号按末尾位置，
 *  著作权人取两者之间的那段，避免把别的项目错位贴到名称上。 */
function regApplyChanges(base, list) {
  const out = Object.assign({}, base);
  const changes = [];
  const recs = list.filter((x) => x && String(x.publicityRegisterType || '').toUpperCase() === 'R41');
  recs.map((x, i) => ({ x: x, i: i, d: regDate(x.registerDate) }))
    .sort((a, b) => (a.d < b.d ? -1 : (a.d > b.d ? 1 : a.i - b.i)))
    .forEach((wrap) => {
      const rec = wrap.x;
      const items = String(rec.items || '').split(/[,，、;；\n]+/).map((x) => x.trim()).filter(Boolean);
      const rawAfter = String(rec.afterContent || '').trim();
      const after = rawAfter.split(/[,，;；\n]+/).map((x) => x.trim()).filter(Boolean);
      const assign = {};
      if (items.length === 1) {
        if (rawAfter) assign[items[0]] = rawAfter;
      } else if (items.length && after.length === items.length) {
        items.forEach((it, i) => { assign[it] = after[i]; });
      } else if (items.length && after.length) {
        let head = 0;
        while (head < items.length && head < after.length &&
          (regChangeKey(items[head]) === 'softwareFullName' || regChangeKey(items[head]) === 'softwareShortName')) {
          assign[items[head]] = after[head]; head += 1;
        }
        let tail = 0;
        while (tail < items.length - head && after.length - 1 - tail >= head &&
          regChangeKey(items[items.length - 1 - tail]) === 'version' &&
          /^[vV]?\d/.test(after[after.length - 1 - tail])) {
          assign[items[items.length - 1 - tail]] = after[after.length - 1 - tail]; tail += 1;
        }
        const ownerIdx = items.findIndex((it) => regChangeKey(it) === 'owners');
        if (ownerIdx >= 0 && ownerIdx >= head && ownerIdx < items.length - tail && after.length - tail > head) {
          assign[items[ownerIdx]] = after.slice(head, after.length - tail).join(',');
        }
      }
      const applied = {};
      Object.keys(assign).forEach((it) => {
        const k = regChangeKey(it);
        const v = String(assign[it] == null ? '' : assign[it]).trim();
        if (!k || !v) return;
        if (k === 'owners') out.owners = v;
        else out[k] = v;
        applied[k] = v;
      });
      changes.push({
        changeNumber: String(rec.changeNumber || ''),
        items: String(rec.items || ''),
        beforeContent: String(rec.beforeContent || ''),
        afterContent: rawAfter,
        registerDate: regDate(rec.registerDate),
        applied: applied
      });
    });
  return { hit: out, changes: changes };
}

/** 站点返回 → 统一形状（纯函数，测试直接抽出来跑）。
 *  查不到：数组里只有 {errorCode:204, publicityRegisterType:'error'}（HTTP 仍是 200）。
 *  同一登记号会同时带回原始登记（R11）和后续变更（R41）：必须以变更后的值为准。 */
function regParse(json) {
  const list = Array.isArray(json) ? json
    : (json && Array.isArray(json.result) ? json.result : (json ? [json] : []));
  if (!list.length) return { state: 'error' };
  const valid = list.filter((x) => x && typeof x === 'object' &&
    x.publicityRegisterType !== 'error' && Number(x.errorCode) !== 204);
  if (!valid.length) {
    const e = list[0] || {};
    if (Number(e.errorCode) === 204 || e.publicityRegisterType === 'error') return { state: 'miss' };
    return { state: 'error' };
  }
  const isChange = (x) => String(x.publicityRegisterType || '').toUpperCase() === 'R41';
  const hit = valid.filter((x) => !isChange(x))[0] || valid[0];
  const merged = regApplyChanges(hit, valid);
  const cur = merged.hit;
  const res = {
    state: 'hit',
    owners: String(cur.owners || ''),
    softwareFullName: String(cur.softwareFullName || cur.softwareShortName || ''),
    softwareShortName: String(cur.softwareShortName || ''),
    registerDate: regDate(cur.registerDate),
    rightScope: String(cur.rightScope || ''),
    rightObtainMode: String(cur.rightObtainMode || ''),
    version: String(cur.version || ''),
    registerNumber: String(hit.registerNumber || cur.registerNumber || ''),
    publicityRegisterType: String(hit.publicityRegisterType || ''),
    changeAware: 1
  };
  if (merged.changes.length) res.changes = merged.changes;
  return res;
}

/** 日期归一：软著登记号是 ISO（2026-06-01），APP 认证号是中文形（2026年08月04日）。 */
function regDate(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  m = s.match(/(\d{4})年(\d{1,2})月(\d{1,2})日?/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return s;
}

/** 在站点页面的**页面世界**里读登录态；executeScript 会把这段函数序列化过去，不许引用外层变量。 */
function readSiteToken() {
  try {
    const raw = localStorage.getItem('pro__Access-Token');
    if (!raw) return '';
    const o = JSON.parse(raw);
    const v = (o && o.value) ? String(o.value) : '';
    if (!v) return '';
    const ex = (o && o.expire) ? Number(o.expire) : 0;
    if (ex && ex < Date.now()) return '';
    return v;
  } catch (e) { return ''; }
}

async function regFindSiteTab(origin) {
  try {
    const list = await chrome.tabs.query({ url: origin + '/*' });
    const t = (list || [])[0];
    return (t && typeof t.id === 'number') ? t.id : -1;
  } catch (e) { return -1; }
}

function regWaitComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { chrome.tabs.onUpdated.removeListener(onUp); } catch (e) { /* 已移除 */ }
      if (timer) clearTimeout(timer);
      resolve(ok);
    };
    const onUp = (id, info) => { if (id === tabId && info && info.status === 'complete') finish(true); };
    timer = setTimeout(() => finish(false), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUp);
    chrome.tabs.get(tabId).then((t) => { if (t && t.status === 'complete') finish(true); })
      .catch(() => finish(false));
  });
}

async function regTokenFrom(tabId) {
  try {
    const out = await chrome.scripting.executeScript({
      target: { tabId: tabId }, world: 'MAIN', func: readSiteToken
    });
    const first = out && out[0];
    return String((first && first.result) || '');
  } catch (e) { return ''; }
}

/** 只关自己开的那张；用户正看着它就不关（关前再查一次 active）。 */
async function regDropOwnedTab(tabId) {
  try {
    const t = await chrome.tabs.get(tabId);
    if (t && t.active) return;
    await chrome.tabs.remove(tabId);
  } catch (e) { /* 已经被关掉了 */ }
}

async function regQuery(origin, token, num) {
  const url = origin + '/bqjc/certificate/searchTotalInfo?registerNumber=' + encodeURIComponent(num);
  let res;
  try {
    res = await fetch(url, {
      headers: { 'X-Access-Token': token, 'Accept': 'application/json' },
      credentials: 'omit', cache: 'no-store', redirect: 'manual'
    });
  } catch (e) { return { state: 'error' }; }
  if (res && (res.type === 'opaqueredirect' || res.status === 0)) return { state: 'error' };
  if (res.status === 401 || res.status === 403) return { state: 'nologin' };
  let text = '';
  try { text = await res.text(); } catch (e) { return { state: 'error' }; }
  let json = null;
  try { json = JSON.parse(text); } catch (e) { return { state: 'nologin' }; }  // 登录页是 HTML
  if (json && json.success === false && /次数|配额|已用完/.test(String(json.message || ''))) {
    return { state: 'error', error: 'quota' };
  }
  return regParse(json);
}

async function regVerify(msg) {
  const num = String((msg && msg.num) || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (!REG_NUM_RE.test(num)) return { ok: false, state: 'error', error: 'bad-number' };
  const origin = regBase(msg && msg.base);
  if (!origin) return { ok: false, state: 'error', error: 'bad-base' };
  const key = origin + '#' + num;
  if (REG_VERIFY_INFLIGHT.has(key)) return REG_VERIFY_INFLIGHT.get(key);
  const job = (async () => {
    let tabId = await regFindSiteTab(origin);
    let owned = false;
    if (tabId < 0) {
      try {
        const t = await chrome.tabs.create({ url: origin + '/storepage/VerifyForStore', active: false });
        tabId = (t && typeof t.id === 'number') ? t.id : -1;
        owned = true;
        if (tabId >= 0) await regWaitComplete(tabId, REG_TAB_WAIT_MS);
      } catch (e) { return { ok: true, data: { state: 'error' } }; }
    }
    if (tabId < 0) return { ok: true, data: { state: 'error' } };
    try {
      const token = await regTokenFrom(tabId);
      if (!token) return { ok: true, data: { state: 'nologin' } };
      const data = await regQuery(origin, token, num);
      /* 先由后台持久化再回包：内容页关闭/切走不会把已查到的结论一起丢掉。 */
      await regCachePersist(key, data);
      return { ok: true, data: data };
    } finally {
      if (owned) await regDropOwnedTab(tabId);
    }
  })();
  REG_VERIFY_INFLIGHT.set(key, job);
  const clear = () => { if (REG_VERIFY_INFLIGHT.get(key) === job) REG_VERIFY_INFLIGHT.delete(key); };
  job.then(clear, clear);
  return job;
}

const HANDLERS = {
  [MSG.STATE_QUERY]: async (msg, sender) => {
    const got = await chrome.storage.local.get('globalEnabled');
    const globalEnabled = !(got && got.globalEnabled === false);
    /* 回执带上门禁结论：旧版只回 globalEnabled，于是"调 STATE_QUERY 的那一端"要自己再判一次
     * 站点状态 —— 判定散成两份，弹窗与设置页由此得出不同结论（CONF-11/CONF-02）。 */
    const tabId = tabIdOf(msg, sender);
    const url = (msg && msg.url) || (sender && sender.tab && sender.tab.url) || '';
    const site = url ? await siteState(url, tabId) : { ok: false, on: false, code: 'no-host', reason: '' };
    return {
      ok: true, globalEnabled, version: currentVersion(),
      siteEnabled: site.on, siteCode: site.code, siteReason: site.reason
    };
  },

  /* 旧名保留（扩展内还有存量调用点）：实现一律转给唯一写通道，不再自带一份读写 */
  [MSG.GLOBAL_TOGGLE]: async (msg) => setGlobalEnabled(msg && msg.value === undefined ? undefined : !!msg.value),

  /* 站点门禁：读（徽标/弹窗只看这一份结论） */
  [MSG.SITE_STATE_GET]: async (msg, sender) => {
    const t = resolveTarget(msg, sender);
    return siteState(t.url || '', tabIdOf(msg, sender));
  },

  /* 站点门禁：写 —— 三个入口（快捷键 / 弹窗 / 设置页）只发这一条消息 */
  [MSG.SITE_STATE_SET]: async (msg, sender) => {
    const m = msg || {};
    const scope = m.scope || 'tab';
    const hasValue = (m.value !== undefined);
    if (scope === 'global') return setGlobalEnabled(hasValue ? !!m.value : undefined);
    if (scope === 'site') return setSiteDisabled(m, sender, hasValue ? !!m.value : undefined);
    if (scope === 'tab') return setTabDisabled(tabIdOf(m, sender), hasValue ? !!m.value : undefined);
    return { ok: false, error: '未知作用域：' + scope };
  },

  /* ---- 【2.0.7.2 需求⑤】标签页级临时禁用：问 / 设 ----
   * 为什么是"问"而不是直接让内容脚本读：`chrome.storage.session` 只有扩展自己的页面与后台能读；
   * tabId 也只有后台从 `sender.tab` 拿得到（内容脚本不知道自己属于哪个标签页）。
   * 所以判定一律由后台做，内容脚本只接收结论。 */
  [MSG.TAB_DISABLED_QUERY]: async (msg, sender) => {
    const tabId = tabIdOf(msg, sender);
    /* 【2.0.23.32 需求⑦】顺带把专注态判定带回给内容脚本；只有活动标签页才可认领缺省的专注页 */
    const active = !!(sender && sender.tab && sender.tab.active);
    const focus = await focusInfoForTab(tabId, { claim: active });
    return Object.assign(focus, { disabled: await TabDisabled.isDisabled(tabId) });
  },

  [MSG.TAB_DISABLED_SET]: (msg, sender) => {
    /* msg.disabled 省略 = 翻转（快捷键语义）；给了就按给定值写（按钮语义，幂等、不怕连点） */
    const m = msg || {};
    return setTabDisabled(tabIdOf(m, sender), m.disabled === undefined ? undefined : !!m.disabled);
  },

  /* ---- 【2.0.23.32 需求⑦】专注模式：问 / 开关 / 其他标签页临时启用 ---- */
  [MSG.FOCUS_QUERY]: async (msg, sender) => {
    const tabId = tabIdOf(msg, sender);
    return focusInfoForTab(tabId, { claim: true });
  },

  [MSG.FOCUS_TOGGLE]: (msg, sender) => {
    const m = msg || {};
    return setFocusMode(tabIdOf(m, sender), m.value === undefined ? undefined : !!m.value);
  },

  [MSG.FOCUS_TEMP_SET]: (msg, sender) => {
    const m = msg || {};
    return setFocusTemp(tabIdOf(m, sender), m.on === undefined ? undefined : !!m.on);
  },

  /* ---- 【2.0.8.4 需求④】AI 对话助手：内容脚本 / 设置页 → background（请求在这里发） ----
   * 只做转发，不在这里拼提示词（"纯自由对话，不带页面内容"的口径由面板那边只发用户输入保证）。 */
  [MSG.AI_CHAT]: (msg) => self.KhAi.chat(msg || {}),

  /* ---- 【2.0.8.8 需求③】查法定代表人（2026-12-28 起：搜狗企业卡 / 水滴信用两条本地通道，见 background/entity.js）----
   * 只读查询：失败一律回 `{ok:false,error}`，面板据此保持原底色（用户口径：未查明不改色）。 */
  [MSG.ENTITY_LOOKUP]: (msg, sender) => {
    const name = String((msg && msg.name) || '').trim();
    const p = self.KH.Entity.lookup(msg || {});
    /* 【用户 m07376 问题二】面板只等 20 秒，而联网通道常常要更久。
     * 结果晚到也要送回去：同一标签页里的面板收到 ENTITY_READY 就地重画，
     * 用户不用关卡片重开（以前只写后台缓存，面板停在「⏱ 超时」）。 */
    const tabId = (sender && sender.tab && sender.tab.id) || 0;
    if (tabId) {
      p.then((res) => {
        if (!res || !res.ok || !res.rep) return;
        try { chrome.tabs.sendMessage(tabId, { type: MSG.ENTITY_READY, name: name, rep: String(res.rep), source: String(res.source || '') }); } catch (e) { /* 标签页已关 */ }
      }, () => { /* 查询失败：面板自己按未查明收口 */ });
    }
    return p;
  },

  /* ---- 【2.0.8.15 需求①】隐私政策链接正文（用户口径：打开链接明明有，判定却说没有）----
   * 内容脚本里的 fetch 按页面来源走 CORS，政策站点不会放行；这里用扩展来源抓 + 最长 14 天 / 200 条缓存，
   * 只回 HTML 正文文字，抓不到就 `{ok:false, reason}`，面板退回卡片抓取值并写明原因。 */
  [MSG.POLICY_TEXT]: (msg) => self.KH.Policy.fetchText((msg && msg.url) || '', { hints: (msg && msg.hints) || [] }),
  /* 【2.0.14.6 · A 档】机会式缓存：用户自己打开过的政策页，内容脚本把正文送回后台存缓存。只读、无网络。 */
  [MSG.POLICY_CACHE]: (msg) => self.KH.Policy.rememberText((msg && msg.url) || '', (msg && msg.text) || ''),
  [MSG.POLICY_CACHE_CLEAR]: () => self.KH.Policy.clearCache(),

  /* 【2.0.16.4 · 用户 m19483】只留太极AI：网页对话（content/web-chat.js + 那三条路由）与 API 通路的
   * 后台函数都已在 2.0.16.4 删除，这里只剩「登录 / 模型清单 / 退出」，全都不开标签页。 */
  [MSG.AI_TAIJI_LOGIN]: (msg) => self.KhAi.taijiLogin(msg || {}),
  [MSG.AI_TAIJI_MODELS]: () => self.KhAi.taijiModels(),
  [MSG.AI_TAIJI_LOGOUT]: () => self.KhAi.taijiLogout(),
  /* 【2.0.17.3 · 用户 m25410】自动深查：一次问一张卡（不用长连接，面板随时关都不影响已发出的那条）。
   * 面板侧串行排队、结果落 chrome.storage.local；这里只负责取图标字节 + 走太极AI 联网核验。 */
  [MSG.RISK_SCAN]: (msg, sender) => riskScan(msg || {}, sender),
  [MSG.RISK_CACHE_PUT]: (msg) => riskCacheMerge(msg || {}),
  /* 【2.0.20 · 九问】设置页的「测试连接 / 端点探测」与「导出诊断」。
   * 一律读本机保存的配置，不接受页面传进来的地址（防被别的页面借去探测任意主机）。 */
  [MSG.JIUWEN_PROBE]: async () => {
    if (!self.KhJiuwen) return { ok: false, error: '九问通道没加载（扩展需要更新）' };
    const got = await self.KH.Config.load();
    const cfg = (got && got.config) || got || {};
    const ai = cfg.ai || {};
    return self.KhJiuwen.probe(ai.jiuwen || {});
  },
  [MSG.JIUWEN_DIAG]: async () => (self.KhJiuwen ? self.KhJiuwen.diagnose() : { traces: [] }),

  /* 面板在"还没配置"时给的一键入口：内容脚本调 chrome.runtime.openOptionsPage 不可靠（老内核没有）。 */
  [MSG.AI_OPEN_OPTIONS]: async () => {
    try { await chrome.runtime.openOptionsPage(); return { ok: true }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  },

  /* ---- 【2026-11-18 用户口径】没有地址的 PDF 控件：点一次，把新标签的 .pdf 地址抓回来 ---- */
  [MSG.PDF_GRAB]: (msg, sender) => pdfGrab(msg, sender),
  [MSG.PDF_GRAB_DONE]: (msg, sender) => pdfGrabDone(msg, sender),
  [MSG.PDF_GRAB_ABORT]: (msg, sender) => pdfGrabAbort(msg, sender),
  [MSG.PDF_GRAB_SYNTH]: (msg) => pdfGrabSynth(msg),
  [MSG.PDF_GRAB_USER]: (msg, sender) => pdfGrabUser(msg, sender),
  [MSG.PDF_GRAB_USEROPEN]: (msg, sender) => pdfGrabUserOpen(msg, sender),
  [MSG.PDF_GRAB_CANDIDATE]: (msg, sender) => pdfGrabCandidate(msg, sender),
  [MSG.PDF_DIRECT_PROBE]: (msg, sender) => pdfDirectProbe(msg, sender),
  [MSG.PDF_STASH_QUERY]: (msg) => pdfStashQuery(msg),
  [MSG.PDF_OPEN]: (msg) => pdfOpen(msg),

  /* ---- ocr：内容脚本/设置页 → background → offscreen 文档（引擎在那里跑） ---- */
  [MSG.PDF_BYTES]: (msg, sender) => pdfBytes(msg, sender),
  [MSG.QR_BYTES]: (msg, sender) => qrBytes(msg, sender),
  [MSG.IMG_THUMB]: (msg, sender) => imgThumb(msg, sender),
  [MSG.IMG_THUMB_CANCEL]: (msg, sender) => ({
    ok: true, cancelled: imgThumbCancelTab((sender && sender.tab && sender.tab.id != null) ? sender.tab.id : null)
  }),
  [MSG.TAB_SUSPEND]: (msg, sender) => {
    const tabId = (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : null;
    if (tabId == null) return { ok: false };
    try { cancelOcrForTab(tabId); } catch (e) { /* ignore */ }
    try { if (self.KH && self.KH.PdfByteCache) self.KH.PdfByteCache.clearTab(tabId); } catch (e) { /* ignore */ }
    imgThumbCancelTab(tabId);
    return { ok: true };
  },
  /* 【标签生命周期收紧】内容脚本真正进入高亮态后上报。只认最后聚焦窗口的活动页，再广播给其它标签页；
   * 隐藏旧页收到才销毁，从根上避免切到不亮高亮的页面也误销毁旧页。 */
  [MSG.TAB_HIGHLIGHT_ACTIVE]: async (msg, sender) => {
    const tabId = (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : null;
    if (tabId == null) return { ok: false };
    const tab = await liveTab(tabId);
    if (!tab || !(await isForegroundTab(tab))) return { ok: false, ignored: true };
    try {
      const tabs = await chrome.tabs.query({});
      await Promise.all((tabs || []).filter((t) => t && t.id != null && t.id !== tabId).map((t) =>
        chrome.tabs.sendMessage(t.id, { type: MSG.TAB_OTHER_HIGHLIGHTED, tabId: tabId }).catch(() => {})
      ));
    } catch (e) { /* 其它标签不可达时忽略 */ }
    return { ok: true };
  },
  [MSG.OCR_IMAGE]: (msg, sender) => self.OcrHost.submitImage(msg, sender),
  /* PDF 抽文字：与图片共用一套路由与看门狗，只是 offscreen 那边不跑引擎 */
  [MSG.OCR_PDF]: (msg, sender) => ocrPdfWithSharedBytes(msg, sender),

  [MSG.OCR_CANCEL]: (msg, sender) => cancelOcrForTab(
    (sender && sender.tab && sender.tab.id != null) ? sender.tab.id : msg.tabId,
    msg.pageId,
    msg.ids
  ),

  [MSG.OCR_LANG_STATE]: (msg) => self.OcrHost.ask(msg),
  [MSG.OCR_LANG_DOWNLOAD]: (msg) => self.OcrHost.ask(msg),
  [MSG.OCR_LANG_IMPORT]: (msg) => self.OcrHost.ask(msg),
  [MSG.OCR_LANG_CLEAR]: (msg) => self.OcrHost.ask(msg),
  /* 主引擎的模型资产（S2-c）：同样走 ask（请求-应答，等它下完/校验完再回设置页） */
  [MSG.OCR_MODEL_STATE]: (msg) => self.OcrHost.ask(msg),
  [MSG.OCR_MODEL_DOWNLOAD]: (msg) => self.OcrHost.ask(msg),
  [MSG.OCR_MODEL_IMPORT]: (msg) => self.OcrHost.ask(msg),
  [MSG.OCR_MODEL_CLEAR]: (msg) => self.OcrHost.ask(msg),
  /* 只读诊断：引擎/队列/累计用量（真机核对"是否真的重建"用；不碰引擎） */
  [MSG.OCR_DEBUG]: () => self.OcrHost.debug(),
  /* 面板预热：开面板就把引擎建好，省掉首张图的建引擎等待（见 offscreen 的 warmPpocr） */
  [MSG.OCR_WARM]: () => self.OcrHost.warm(),
  /* 登记号核验：内容脚本只发编号，这里读站点登录态 + 发一次综合查询（见文件上方的 regVerify）。 */
  [MSG.REG_VERIFY]: (msg) => regVerify(msg),
  [MSG.REG_CACHE_PUT]: async (msg) => regCacheMerge(msg || {}),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  /* offscreen 文档的回执/结果先给中转站（它按 requestId 决定"回 promise"还是"送回标签页"） */
  if (msg && msg.to === 'background' && self.OcrHost && self.OcrHost.onOffscreenMessage(msg)) return false;
  /* ⚠️ 带 `to` 标记的消息是**我们自己发出去的**（发给 offscreen / 广播给 UI）：
   * onMessage 是"所有扩展上下文都能收到"的，不在这里挡掉，背景自己就会把
   * `{to:'offscreen', type: ocr:image}` 当成"内容脚本的识别请求"再转发一次 → 无限自圈。 */
  if (msg && msg.to) return false;
  /* 【2.0.19 体检】纵深防御：只认本扩展自己的上下文（内容脚本/设置页/offscreen 的 sender.id 都是本扩展）。
   * 现在没有 externally_connectable，外部扩展本就连不进来；真加了别的入口时这一道能兜住。 */
  if (sender && sender.id && sender.id !== chrome.runtime.id) return false;
  const handler = msg && HANDLERS[msg.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then(sendResponse)
    .catch(err => sendResponse({ ok: false, error: String(err && err.message || err) }));
  return true; // 异步响应
});

/* 【2.0.18.3 · m28516】会话身份挂标签页：面板/悬窗重建都不断，只有点「清理」或关掉标签页才断。
 * 深查单独一把键（+ #risk），免得几十段 JSON 挤进助手那段对话里。 */
function tabChatOf(sender) {
  const tab = sender && sender.tab;
  return (tab && typeof tab.id === 'number') ? 'tab' + tab.id : '';
}
function riskChatOf(sender) {
  return tabChatOf(sender) + '#risk';
}

/* ---------------- 【2.0.8.5】AI 助手长连接（流式回包） ----------------
 * 为什么不用 sendMessage：`sendMessage` 只能"一问一答"一次回执，而网页对话是**边生成边出字**，
 * 面板要一行行地显示出来（否则要等十几秒才蹦出整段，体验差）。
 * 约定：面板 connect({name:'kh:ai'}) 后发
 *   { action:'ask', mode:'web'|'api', messages:[…] }
 * 后台回
 *   { type:'chunk', text }         —— 追加/覆盖的**全量**文本（面板直接覆盖最后一条）
 *   { type:'done',  text }         —— 成功结束（text 是最终全文）
 *   { type:'error', error, needLogin }
 * 同一条连接上可以连续问多轮；面板关掉（port 断开）时把没结束的请求标记为放弃。 */
chrome.runtime.onConnect.addListener((port) => {
  /* 【2.0.19 体检】长连接同样只收本扩展的页面（纵深防御，理由见 onMessage 的同名校验）。 */
  try {
    const sid = port && port.sender && port.sender.id;
    if (sid && sid !== chrome.runtime.id) { try { port.disconnect(); } catch (e) {} return; }
  } catch (e) { /* 拿不到 sender 就按原来的路走 */ }
  if (!port || port.name !== KH.needMsg('AI_PORT')) return;
  let busy = false;
  /* 【2.0.21.1】面板「停止」：持有本轮对话的 AbortController，stop 到达时真的掐断 fetch。 */
  let chatCtrl = null;
  port.onDisconnect.addListener(() => { busy = false; chatCtrl = null; });

  port.onMessage.addListener((msg) => {
    const m = msg || {};
    if (m.action === 'new') {
      /* 【2.0.16.4】只剩太极AI：清空面板对话本身是面板的事；
       * 【2.0.18.3 · m28365】但后台现在会复用站点会话（一个对话窗到底），所以这里要顺手把缓存的
       * sessionId 清掉，下一句才会在站点侧开新会话。 */
      try { if (self.KhTaiji && self.KhTaiji.resetSession) self.KhTaiji.resetSession(tabChatOf(port.sender)); } catch (e) { /* 没加载 */ }
      try { port.postMessage({ type: 'newChat', ok: true }); } catch (e) { /* 面板已关 */ }
      return;
    }
    /* 【2.0.21.1】停止本轮生成：只 abort 当前对话，不影响深查与下一条消息。 */
    if (m.action === 'stop') {
      try { if (chatCtrl) chatCtrl.abort(); } catch (e) { /* 已经结束 */ }
      return;
    }
    /* 【2.0.18 · m24086】面板里直接换模型：写 ai.taiji.model（和设置页同一个键），
     * 之后所有走 AI.chat 的请求读到的都是新模型，不必再去设置页。 */
    if (m.action === 'setModel') {
      const want = String(m.model || '').trim();
      (async () => {
        try {
          const got = await self.KH.Config.load();
          const cfg = (got && got.config) || got || {};
          const ai = Object.assign({}, cfg.ai || {});
          const tj = Object.assign({}, ai.taiji || {});
          tj.model = want;
          ai.taiji = tj;
          await Store.patch({ ai: ai });
          post({ type: 'model', ok: true, model: want });
        } catch (err) {
          post({ type: 'model', ok: false, error: String((err && err.message) || err) });
        }
      })();
      return;
    }
    if (m.action !== 'ask') return;
    if (busy) { try { port.postMessage({ type: 'error', error: '上一条还在回，等它说完' }); } catch (e) {} return; }
    busy = true;
    chatCtrl = new AbortController();
    const thisCtrl = chatCtrl;
    const post = (obj) => { try { port.postMessage(obj); } catch (e) { /* 页面关了 */ } };
    /* 【2.0.16.4】只剩太极AI：一律走 AI.chat（内部转 KhTaiji），不开任何标签页。
     * 【2.0.20.1 · 用户 m09119】对话固定走太极，不再按通道分流到九问 / 自定义网页 AI。 */
    const run = Promise.resolve()
      .then(() => {
        /* 【2.0.20.1 · 用户 m09119】AI 助手（面板对话）固定走太极AI：不看 ai.channel。
         * 通道选择只决定「AI 深查」走哪条路（background/ai.js 的 riskCheck）——
         * 用户明确要求九问只承载深查、对话仍走太极；设置页与 PRIVACY 已写明这一分工。 */
        return self.KhAi.chat({
          messages: m.messages,
          model: m.model || '',
          webSearch: !!m.webSearch,
          /* 【2.0.18.3 · m28516】按标签页复用站点会话：悬窗重建也不会每句一个新对话窗。 */
          chatId: tabChatOf(port.sender),
          files: Array.isArray(m.files) ? m.files : [],
          nativeTools: Array.isArray(m.nativeTools) ? m.nativeTools : [],
          signal: thisCtrl.signal
        });
      })
      .then((r) => (r && r.ok ? { ok: true, text: r.text } : { ok: false, stopped: !!(r && r.stopped), error: (r && r.error) || '请求失败', needLogin: !!(r && r.needLogin) }));
    Promise.resolve(run)
      .then((r) => {
        busy = false;
        if (chatCtrl === thisCtrl) chatCtrl = null;
        if (r && r.ok) post({ type: 'done', text: String(r.text || '') });
        else post({ type: 'error', stopped: !!(r && r.stopped), error: String((r && r.error) || '请求失败'), needLogin: !!(r && r.needLogin) });
      })
      .catch((err) => {
        busy = false;
        if (chatCtrl === thisCtrl) chatCtrl = null;
        post({ type: 'error', error: String((err && err.message) || err) });
      });
  });
});

/* 【2.0.12.10 性能·旧页拖累 OCR —— 这里故意不挂 chrome.tabs.onUpdated】试过，撤掉了：
 * 导航开始时就按 tabId 撤整个标签页的任务，看起来最直接，但事件是**异步**送到后台的，
 * 而新页面内容脚本排队可能更早 ⇒ 上一条取消会把**新页面**刚排上的图当旧页的撤掉。
 * 真机实测（700×900 密排 8 张）：这条监听在时，A 页首图 14.9s → 20.0s / 23.1s，去掉就回到 14.9s。
 * 现在的取消只来自两处，都不会误伤：①页面自己的 pagehide（带 pageId，见
 * src/features/img-ocr.js，后台 cancelTab(tabId, pageId) 只撤同一页）；②标签页关闭（onRemoved）。
 * 页面崩溃等 pagehide 收不到的情形，由 offscreen 的看门狗兜底（无进度 120s / 绝对 10 分钟）。
 */
/* 标签页关闭 → 丢掉它在排队的识别任务（免得为一个已经不存在的页面白烧 CPU）；
 * 顺手清掉它的标签页级禁用记录（【2.0.7.2 需求⑤】"关掉标签页就自动取消"的硬保证：
 * 靠"页面没了自然不高亮"是不够的，tabId 会被浏览器复用，残留记录会让新标签页一开就是灰的） */
chrome.tabs.onRemoved.addListener((tabId) => {
  try { cancelOcrForTab(tabId); } catch (e) { /* ignore */ }
  try { if (self.KH && self.KH.PdfByteCache) self.KH.PdfByteCache.clearTab(tabId); } catch (e) { /* ignore */ }
  try { imgThumbCancelTab(tabId); } catch (e) { /* ignore */ }
  TabDisabled.clearTab(tabId).catch(() => {});
  /* 需求⑦：关掉的若是专注页或临时启用页，清掉对应会话记录并通知其他页重算；
   * owner 被清空后主动让最后一聚焦窗口的活动页认领，不能等下一次切页才恢复。 */
  withFocusLock(async () => {
    const changed = await FocusMode.clearTab(tabId);
    if (changed) await notifyFocusChanged().catch(() => {});
    return changed;
  }).then((changed) => {
    if (changed) claimLastFocusedActive().catch(() => {});
  }).catch(() => {});
  /* 【2.0.18.3 · m28516】关掉标签页 = 下次新对话，不带上文：会话缓存也一起清（深查那条单独一把键）。 */
  try {
    if (self.KhTaiji && self.KhTaiji.resetSession) {
      self.KhTaiji.resetSession('tab' + tabId);
      self.KhTaiji.resetSession('tab' + tabId + '#risk');
    }
  } catch (e) { /* 通道没加载 */ }
});

/* ---------------- 存储变更 → 图标 ---------------- */

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.globalEnabled) updateIcon(changes.globalEnabled.newValue);
  /* 【2.0.22】会改变本站判定的三类配置变了 ⇒ 所有标签页的常驻徽标一起重算
   * （siteDisabledMap 只影响一个站点，但重算是廉价的：一次 Store.load + 每页一次纯函数）。 */
  if (area === 'local' && (changes.globalEnabled || changes.siteRules || changes.siteDisabledMap || changes.focusMode)) {
    syncAllTabBadges().catch(() => {});
  }
});

/* ---------------- 冷启动自检 ---------------- */

(async () => {
  registerMenus();
  const { globalEnabled = true } = await chrome.storage.local.get('globalEnabled');
  await updateIcon(globalEnabled);
  /* 【2.0.22】SW 冷启动时把每个标签页的常驻徽标按 session 区重画一遍：
   * 徽标由浏览器记着，但扩展重载/升级后可能与真实禁用表脱节。 */
  await syncAllTabBadges();
})();
