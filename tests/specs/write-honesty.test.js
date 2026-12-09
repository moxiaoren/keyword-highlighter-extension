/* tests/specs/write-honesty.test.js — C7 F-1 回归：**存储写失败必须让用户看见**
 * ----------------------------------------------------------------------------
 * 缺陷原状（三处同族，都是"把失败当成功"）：
 *   ① `src/platform/storage.js` 的 `Store.patch()`：`new Promise((resolve) => s.set(safe, resolve))`
 *      —— chrome 写失败时**不抛错**，只把错误放进 `chrome.runtime.lastError`（回调照常被调用），
 *      无条件 resolve ⇒ 调用方以为写成功了；
 *   ② `popup/popup.js` 的 `write()`：同样无条件 `resolve(true)`；全局开关只判 `if (!res)`
 *      ⇒ background 折出来的 `{ok:false}` 被当成成功，照报「已暂停全局高亮」；
 *      站点卡先翻卡片再写、不看返回值 ⇒ 写失败时卡片显示「已禁用」而页面照常高亮；
 *   ③ `UpdateChannel.set()`（原在 `background/update-checker.js`，2026-10-05 起独立为
 *      `src/core/channel.js`）空 catch 吞错 + `options.js` 的 `mutate()` 让异常逃逸成
 *      unhandled rejection（用户零提示，界面按成功重渲染）。"成功"重渲染）。
 *
 * 为什么是**源码级契约**：这三处都是 IIFE + 完整 popup/options DOM（`chrome.tabs.query`、
 *   `KH.ui.dom` 全套），垫片跑不起来；行为级证据由真机探针
 *   `_stage/wayfinder-kh-ui/probe-f1-postfix.js`（注入配额失败）提供。
 *   本文件钉的是"代码里必须存在的那几条诚实性"，**旧代码逐条都过不了**。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** 取 `needle` 之后 `len` 个字符（源码片段断言用） */
const after = (src, needle, len) => {
  const i = src.indexOf(needle);
  return i < 0 ? '' : src.slice(i, i + (len || 400));
};
/** 取两个锚点之间的源码（含头不含尾） */
const between = (src, a, b) => {
  const i = src.indexOf(a);
  if (i < 0) return '';
  const j = src.indexOf(b, i + a.length);
  return j < 0 ? src.slice(i) : src.slice(i, j);
};
/** 去注释后再断言：契约只看**代码**，不能因为自己的说明里写了「旧写法如何如何」而误判 */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

module.exports = async function run() {
  const { KH, mem } = require('../bootstrap');
  const S = KH.Store;

  suite('write-honesty · 平台写入口（行为级）');

  await test('★ Store.patch 写失败必须 reject（不许把失败当成功）', async () => {
    const saved = JSON.parse(JSON.stringify(mem));
    const local = chrome.storage.local;
    const realSet = local.set;
    try {
      /* 造一次"配额顶满"：chrome 的真实行为是 —— 不抛错，回调照常调用 + lastError 有值 */
      local.set = function (obj, cb) {
        chrome.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
        if (typeof cb === 'function') { cb(); return undefined; }
        return Promise.resolve();
      };
      let threw = null;
      try { await S.patch({ globalEnabled: false }); } catch (err) { threw = err; }
      truthy(threw, '★ 写失败必须抛错（旧写法无条件 resolve ⇒ 调用方以为成功）');
      truthy(/写入失败/.test(String(threw && threw.message)), '错误信息应说清是本地存储写入失败：' + (threw && threw.message));
    } finally {
      local.set = realSet;
      chrome.runtime.lastError = null;
      for (const k of Object.keys(mem)) delete mem[k];
      Object.assign(mem, saved);
    }
  });

  await test('★ 写成功时 patch 照常 resolve（没把正常路径一起改坏）', async () => {
    const saved = JSON.parse(JSON.stringify(mem));
    try {
      await S.patch({ globalEnabled: false });
      eq(mem.globalEnabled, false, '正常写必须真的落盘');
    } finally {
      for (const k of Object.keys(mem)) delete mem[k];
      Object.assign(mem, saved);
    }
  });

  suite('write-honesty · popup / options / channel（源码契约）');

  await test('★ popup.write() 走唯一信封并如实回报成败（不再自己直写）', () => {
    const src = readSrc('popup/popup.js');
    const body = code(between(src, 'function write(obj) {', '\n  async function activeTab'));
    truthy(body, '应能找到 write() 函数体');
    /* 【2.0.22 · S4】兜底也必须走 Store.patch：读 lastError / 报告失败是信封的职责，
     * popup 再写一遍就是第二套口径（审计 CONF-04）。 */
    truthy(/KH\.Store\.patch\(/.test(body), '★ write() 必须经 Store.patch 落盘');
    falsy(/chrome\.storage\.local\.set\(/.test(body), '★ 不许绕过信封直写');
    truthy(/\.then\(\(\) => true/.test(body), '★ 成功要回报 true');
    truthy(/return false/.test(body), '★ 失败要回报 false（不能当成功）');
    falsy(/resolve\(true\)/.test(body), '★ 不许再无条件下 resolve(true)');
  });

  await test('★ popup：全局开关认得 background 的 {ok:false}（旧写法只判 !res）', () => {
    const src = readSrc('popup/popup.js');
    const body = code(between(src, "$('chk-global').addEventListener", "$('btn-site').addEventListener"));
    truthy(/res && res\.ok === false/.test(body), '★ 必须显式判 {ok:false}');
    truthy(/renderGlobalState\(!value\)/.test(body), '失败要把乐观渲染回滚');
    truthy(/保存失败/.test(body), '失败要给出用户可见提示');
    truthy(/const ok = await write\(/.test(body), 'background 不可达时仍走直接落盘兜底，但要看返回值');
  });

  await test('★ popup：站点卡「先落盘、成了再翻卡片」（标签页级通道）', () => {
    const src = readSrc('popup/popup.js');
    const body = code(between(src, "$('btn-site').addEventListener", '快速添加'));
    truthy(body, '应能找到站点按钮处理器');
    const ask = body.indexOf('MSG.TAB_DISABLED_SET');
    const flip = body.indexOf('setSiteDisabledView(');
    truthy(ask >= 0, '应能看到落盘调用（发后台的 TAB_DISABLED_SET —— 判定与落盘都在后台）');
    truthy(flip >= 0, '应能看到卡片翻转调用');
    truthy(ask < flip, '★ 落盘必须在翻卡片**之前**（旧代码顺序相反且不看返回值）');
    truthy(/if \(!res \|\| res\.ok === false \|\| res\.timedOut\)/.test(body),
      '★ 后台回 ok:false / 没答复（timedOut / null）都必须提前 return，不翻卡片、不报成功');
    truthy(/保存失败/.test(body), '失败要有用户可见提示');
  });

  await test('★ 通道切换：写失败不许报「已切到…」', () => {
    const checker = readSrc('src/core/channel.js');
    const setBody = code(between(checker, 'set: function (ch) {', '/** 实际生效通道'));
    truthy(setBody, '应能找到 UpdateChannel.set 函数体');
    truthy(/chrome\.runtime\.lastError/.test(setBody),
      '★ chrome.storage 写失败**不抛错**，只把错误放进 lastError ⇒ set() 必须读它');
    truthy(/if \(err\) reject\(new Error\('本地存储写入失败/.test(setBody),
      '★ 写失败必须 reject 且说清"通道未切换"（旧版空 catch 吞掉 ⇒ 界面报已切换、磁盘零写入）');
    truthy(/else resolve\(v\);/.test(setBody), '★ 只有 else 分支才 resolve（不许无条件当成功）');
    truthy(/chrome\.storage\.local\.set\(\{ \[KEY\]: v \}/.test(setBody), '仍要真的写盘');

    const popup = readSrc('popup/popup.js');
    const chBody = code(between(popup, "$('btn-channel').addEventListener", "$('btn-help')"));
    truthy(chBody, '应能找到通道切换处理器');
    truthy(/catch \(err\)/.test(chBody), '★ popup 必须接住 set 抛出的失败');
    truthy(/切换失败/.test(chBody), '失败要有用户可见提示');
    truthy(/return;/.test(chBody), '失败要提前返回，不许继续报成功');
  });

  await test('★ options.mutate() 写失败要 toast（旧写法让异常逃逸成 unhandled rejection）', () => {
    const src = readSrc('options/options.js');
    const body = code(between(src, 'async function mutate(fn) {', 'async function reload()'));
    truthy(body, '应能找到 mutate() 函数体');
    truthy(/catch \(err\)/.test(body), '★ 必须接住写失败');
    truthy(/D\.toast\('保存失败：'/.test(body), '★ 失败必须给用户可见提示');
    truthy(/cfg = await KH\.Store\.load\(\)/.test(body), '失败后要把磁盘真值读回来对账（不假装成功）');
  });

  /* ---------------- C7 F-2：站点卡判据 = 内容脚本真值 ---------------- */

  await test('★ 站点卡：判据取自内容脚本真值，不再只读 siteDisabledMap', () => {
    const src = readSrc('popup/popup.js');
    const body = code(between(src, 'async function renderSite(', '/* ---------------- 更新通道'));
    truthy(body, '应能找到 renderSite 函数体');
    truthy(/eff === null/.test(body), '内容脚本不可达要有降级分支');
    truthy(/当前页面不支持站点设置/.test(body), '降级文案');
    truthy(/globalEnabled === false/.test(body), '★ 全局暂停要单独归因（badge 说实话：已暂停）');
    truthy(/setSiteBlockedView\('已禁用'/.test(body), '★ 网址规则挡掉的页面不得再显示「生效中」');
    truthy(/站点规则/.test(body), '要告诉用户去哪改（设置页「站点规则」；2.0.22 起按 siteReason 说实话，不再一律归因网址规则）');
  });

  await test('★ 站点卡：render() 把内容脚本真值喂进 renderSite（STATE_QUERY，不靠 background）', () => {
    const src = readSrc('popup/popup.js');
    const helper = code(between(src, 'async function contentSiteEnabled(tab) {', 'async function askBackground'));
    truthy(helper, '应能找到 contentSiteEnabled');
    truthy(/chrome\.tabs\.sendMessage\(tab\.id, \{ type: MSG\.STATE_QUERY \}\)/.test(helper), '★ 必须问内容脚本要 siteEnabled');
    falsy(/siteDisabledMap/.test(helper), 'helper 不该再摸 siteDisabledMap（判据与按钮文案分离）');

    const renderBody = code(between(src, 'async function render() {', '/* ---------------- 事件绑定'));
    truthy(/const eff = await contentSiteEnabled\(tab\)/.test(renderBody), 'render() 必须取真值');
    truthy(/await renderSite\(eff, globalOn\)/.test(renderBody), '★ 真值必须传进 renderSite（旧写法是无参 renderSite()）');
  });

  /* C7 F-3（手动「检查更新」必须把 interactive 翻成 force 透传到后台）已随
   * 【2026-10-05 用户口径】"插件入口取消线上更新"整体退场：popup 不再有「检查更新」按钮，
   * background 不再有 `checkForUpdates()` 与 `UPDATE_CHECK` handler，本文件不再钉它。 */

  /* ---------------- C7 F-12：卡面快捷键必须来自真值 ---------------- */

  await test('★ manifest：open-settings 不得再用被浏览器占用的 Ctrl+Shift+O', () => {
    const mf = JSON.parse(readSrc('manifest.json'));
    const cmds = mf.commands || {};
    truthy(cmds['toggle-highlight'] && cmds['toggle-site'] && cmds['open-settings'], '三条命令都要在');
    for (const name of Object.keys(cmds)) {
      truthy(cmds[name].suggested_key && cmds[name].suggested_key.default, name + ' 要有 default 建议键');
      truthy(cmds[name].suggested_key.mac, name + ' 要有 mac 建议键');
    }
    /* 真机读数：Ctrl+Shift+O 由 Chrome 的「书签管理器」占用，suggested_key 会被**静默丢弃**
     * （`chrome.commands.getAll()` 回 shortcut:""）⇒ 用户按了没反应。这条不许改回去。 */
    eq(cmds['open-settings'].suggested_key.default === 'Ctrl+Shift+O', false, '★ 不许退回被占用的 Ctrl+Shift+O');
  });

  await test('★ 卡面两条路径都按 chrome.commands.getAll() 真值渲染，不再写死', () => {
    const wjs = code(readSrc('welcome/welcome.js'));
    const wBody = between(wjs, 'async function renderShortcuts()', 'boot(renderStatus,');
    truthy(wBody, '应能找到 welcome 的 renderShortcuts');
    truthy(/await chrome\.commands\.getAll\(\)/.test(wBody), '★ 必须读真值');
    truthy(/未分配/.test(wBody), '★ 真值里没有按键时要如实写「未分配」（不许抄 manifest 的愿望）');
    truthy(/is-unset/.test(wBody), '未分配要有专门的样式钩子');
    truthy(/boot\(renderShortcuts, '快捷键卡'\)/.test(wjs),
      '初始化时必须调用（走 boot 兜底：单个渲染失败不许把整页剩下的渲染一起带走）');
    falsy(/querySelectorAll\('\.kh-key kbd'\)[\s\S]{0,120}textContent === 'Ctrl'/.test(wjs),
      '旧的「把所有 Ctrl 换成 ⌘」写死替换必须退休（改由真值 + MAC_LABEL 映射）');

    const ojs = code(readSrc('options/options.js'));
    const oBody = between(ojs, 'async function renderShortcuts()', 'reload().then(');
    truthy(oBody, '应能找到 options 的 renderShortcuts');
    truthy(/await chrome\.commands\.getAll\(\)/.test(oBody), '★ 必须读真值');
    truthy(/未分配/.test(oBody), '★ 未分配要如实显示');
    truthy(/renderShortcuts\(\)/.test(between(ojs, 'reload().then(', '})();')), '初始化时必须调用');
  });

  await test('★ 静态兜底与说明文案：不再教人按 Ctrl+Shift+O，也不再声称「在任何网页上生效」', () => {
    const wh = readSrc('welcome/welcome.html');
    const oh = readSrc('options/options.html');
    for (const [name, html] of [['welcome.html', wh], ['options.html', oh]]) {
      falsy(/Ctrl\+Shift\+O/.test(html), name + ' 不许再写死 Ctrl+Shift+O');
      for (const cmd of ['toggle-highlight', 'toggle-site', 'open-settings']) {
        truthy(html.indexOf('data-kh-cmd="' + cmd + '"') >= 0, name + ' 要有 ' + cmd + ' 的真值占位');
      }
    }
    falsy(/在任何网页上生效/.test(wh), '★ toggle-site 走内容脚本，浏览器内置页/扩展商店/PDF 上无效，不许这么写');
    truthy(/在普通网页上生效/.test(wh), '要改写成实话');
    truthy(/未分配/.test(oh) && /未分配/.test(wh), '两页都要解释「未分配」是什么');
  });

  /* ---------------- C7 F-13：「展开全部」必须按真被折叠的条数给 ---------------- */

  await test('★ 更新日志的「展开全部」按屏幕真值判（判据与文案都在 changelog-render 单源）', () => {
    const wjs = code(readSrc('welcome/welcome.js'));
    const body = between(wjs, 'async function renderLog()', 'await chrome.storage.local.set({ khLastSeenVersion');
    truthy(body, '应能找到 renderLog 主体');
    /* P3 3.5：欢迎页只调唯一实现，自己不再数、不再写文案 */
    truthy(/R\.foldControl\(box, btn/.test(body), '★ 欢迎页必须调 KH.ChangelogRender.foldControl');
    falsy(/getComputedStyle/.test(body), '★ 计数不许再在页面里实现第二份');
    falsy(/展开全部（/.test(body), '★ 按钮文案不许再在页面里写死');
    const R = code(readSrc('src/ui/changelog-render.js'));
    truthy(/function foldControl\(box, btn, opts\)/.test(R), '唯一实现必须在 changelog-render.js');
    truthy(/\.display === 'none'/.test(R) && /getComputedStyle/.test(R),
      '★ 必须按计算样式数真被藏起来的条目（判据不许改成数总条数）');
    truthy(/hiddenCount <= 0/.test(R), '一条都没藏起来就不给按钮（死按钮的根因）');
    truthy(/'展开全部（' \+ hiddenCount \+ ' 条）'/.test(R), '按钮数字必须是「要展开的条数」');
    truthy(/open \? '收起' : label/.test(R), '收起后文案要还原同一个数字');
  });

  await test('★ 折叠规则（CSS 每块露前 3 条）与判据同源，DOM 结构不许变', () => {
    const css = readSrc('welcome/welcome.css');
    truthy(/\.kh-clip:not\(\.is-open\) \.kh-rel-items li:nth-child\(n \+ 4\)\s*\{\s*display:\s*none;\s*\}/.test(css),
      '★ welcome.css 的折叠规则变了的话，按计算样式数的判据也跟着变，这条钉住两者同源');
    /* 台账 #10：版本块 DOM 只由 src/ui/changelog-render.js 产出，欢迎页只负责传类名。
     * 断言仍落在这两件事实上：结构在共享模块里、类名由欢迎页传入。 */
    const clr = code(readSrc('src/ui/changelog-render.js'));
    truthy(/wrap\.className = o\.itemClass/.test(clr), '每块要挂调用方给的类（欢迎页传 kh-clip = CSS 折叠的锚点）');
    truthy(/ul\.className = o\.listClass/.test(clr), '条目列表要挂调用方给的类（欢迎页传 kh-rel-items）');
    truthy(/const li = d\.createElement\('li'\);/.test(clr) && /ul\.appendChild\(itemEl\(it, d\)\);/.test(clr),
      '条目要真的建成 li（否则计算样式数不到）—— C7 F-6 把建成方式从 innerHTML 换成了节点渲染');
    const wjs = code(readSrc('welcome/welcome.js'));
    truthy(/itemClass: 'kh-clip'[\s\S]{0,60}?listClass: 'kh-rel-items'/.test(wjs),
      '★ 欢迎页必须把这两个类名传给唯一渲染入口（否则 CSS 折叠与计算样式判据都没有锚点）');
  });

  /* ---------------- C7 F-14：第二级失败（独立窗口）不许零反馈 ---------------- */

  await test('★ 独立编辑窗口开不出来时必须明说（不再零 toast、零日志地停在原地）', () => {
    const wjs = code(readSrc('popup/popup.js'));
    const body = between(wjs, 'async function openQuickAdd(', 'KH.popupOpenQuickAdd');
    truthy(body, '应能找到 openQuickAdd 主体');
    /* ① windows.create 之后必须紧跟 catch + 明说文案（旧写法后面是 window.close()，直接不成立） */
    truthy(/await chrome\.windows\.create\([\s\S]{0,300}?\}\s*catch \(err\)[\s\S]{0,200}?无法打开编辑窗口/.test(body),
      '★ windows.create 必须在 try 内、失败要 toast「无法打开编辑窗口…」');
    truthy(/无法打开编辑窗口，请重试或到设置页添加/.test(body), '★ 文案要给出下一步（重试 / 到设置页添加）');
    truthy(/return 'failed'/.test(body), '★ 失败要如实返回，不能假装开成了（旧写法紧接着 window.close()）');
    /* ② 调用处兜底：意外异常也不许变成 unhandled rejection */
    const caller = between(wjs, "$('btn-add').addEventListener", 'KH.popupOpenQuickAdd');
    truthy(/openQuickAdd\(null\)\.catch\(/.test(caller), '★ 调用处必须接住 rejection（旧写法只有 openQuickAdd(null);）');
  });

  /* ---------------- C7 F-4：IPC 必须有超时（否则弹窗永久半渲染） ---------------- */

  await test('★ 三类 IPC 都要有超时原语，且「超时」与「不可用」必须区分', () => {
    const wjs = code(readSrc('popup/popup.js'));
    truthy(/function withTimeout\(/.test(wjs), '★ 旧代码里根本没有超时原语：内容脚本/后台卡住就永远 await');
    const nudge = between(wjs, 'async function nudgeContent(', 'async function contentSiteEnabled(');
    truthy(/withTimeout\(/.test(nudge), '★ nudgeContent 必须带超时');
    const site = between(wjs, 'async function contentSiteEnabled(', 'async function askBackground(');
    truthy(/withTimeout\(/.test(site), '★ contentSiteEnabled 也在 render() 的串行链上（F-2 之后新增的第三次 IPC）');
    const ask = between(wjs, 'async function askBackground(', 'function toast(');
    truthy(/withTimeout\(/.test(ask), '★ askBackground 必须带超时');
    truthy(/\{ timedOut: true \}/.test(ask), '★ 超时要回 `{timedOut:true}`：与"不可用"的 null 混为一谈就分不清该说什么');
  });

  await test('★ 更新检查的重复超时计时器不得回归（updateTimer 已随线上更新一起退场）', () => {
    const wjs = code(readSrc('popup/popup.js'));
    /* 旧写法在 checkUpdate 里又并了一个同样 15s 的 settled 计时器：谁先到点决定的只是提示文案，
     * 等于把结论交给运气。【2026-10-05】线上更新整体取消后这段已删，这条断言防它被抄回来。 */
    falsy(/updateTimer/.test(wjs), '★ updateTimer 这个重复兜底不许回归（留着就是两条超时来源）');
    falsy(/MSG\.UPDATE_CHECK/.test(wjs), '★ popup 不许再出现线上更新检查消息（插件入口已取消线上更新）');
    falsy(/khUpdateInfo/.test(wjs), '★ 弹窗不许再消费后台缓存的那份更新信息');
  });

  await test('★ 全局开关：后台超时不许当成功，必须走直接落盘兜底并如实回报', () => {
    const wjs = code(readSrc('popup/popup.js'));
    const body = between(wjs, "$('chk-global').addEventListener", "$('btn-site').addEventListener");
    truthy(body, '应能找到全局开关处理器');
    truthy(/if \(!res \|\| res\.timedOut\)/.test(body),
      '★ 旧写法只判 !res，而 `{timedOut:true}` 是真值 ⇒ 掉进 else 分支当成功，用户以为开关保存了');
    truthy(/const ok = await write\(\{ globalEnabled: value \}\)/.test(body), '兜底必须是"自己落盘 + 看返回值"');
  });

  await test('★ 「＋ 快速添加」路径超时后落到独立窗口，且点击路径的超时明显短于数据路径', () => {
    const wjs = code(readSrc('popup/popup.js'));
    const body = between(wjs, 'async function openQuickAdd(', 'KH.popupOpenQuickAdd');
    truthy(/withTimeout\(\s*chrome\.tabs\.sendMessage\(id, \{ type: KH\.MSG\.EDITOR_OPEN \}\)/m.test(body),
      '★ EDITOR_OPEN 必须是带超时的调用（旧写法是裸 await，卡住就没有任何反应）');
    truthy(/EDITOR_OPEN[\s\S]{0,400}?return null;[\s\S]{0,120}?if \(r && r\.ok\)/.test(body),
      '★ 超时要按"没答复"处理（回 null）⇒ 自然落到独立窗口兜底，不许假装成功');
    const m = wjs.match(/const EDITOR_TIMEOUT_MS = (\d+);/);
    truthy(m, '要有独立的点击路径超时常量');
    truthy(Number(m[1]) > 0 && Number(m[1]) < 15000,
      '★ 点击路径超时必须比 15s 短：兜底窗口与页面委派等价，让人对着没反应的按钮等 15s 是坏体验');
  });

  /* ---------------- C7 F-7：tooltip 不许与实现反向 ---------------- */

  await test('★ 快速添加的 tooltip 与实现同向（不再声称"在当前弹窗内添加"）', () => {
    const html = readSrc('popup/popup.html');
    const btn = between(html, 'id="btn-add"', '>');
    truthy(/title="在网页上加词（弹窗会关闭）"/.test(btn),
      '★ 两条路（委托网页 / 另开独立窗口）都会关掉本弹窗，tooltip 必须这么说');
    truthy(html.indexOf('在当前弹窗内快速添加关键词') < 0,
      '★ 旧文案与实现相反：用户看到"在当前弹窗内"，点下去弹窗却消失了');
    /* 顶部注释里那句「在弹窗内联」同样要清掉（留着就是下一个人照抄的模板） */
    const raw = readSrc('popup/popup.js');
    truthy(raw.indexOf("KH.ui.openEditor({mode: 'popup'})") < 0,
      '★ 旧注释声称「快速添加 → KH.ui.openEditor({mode:\'popup\'})，在弹窗内联」，与实际两条路都不符');
    truthy(/MSG\.EDITOR_OPEN/.test(raw) && /popup\/editor\.html/.test(raw),
      '注释要写清真实的两条路：页面委派（EDITOR_OPEN）+ 独立编辑窗口（popup/editor.html）');
  });

  /* C7 F-8（「更新」按钮判据与下载处理器同源：`updateDownloadUrl(info)` + 解释性 title）
   * 已随线上更新提示条一起退场：popup 不再有 `#btn-update` 下载按钮，也就没有两套判据可漂移。
   * 【2026-10-05】入口只留「稳定版 ⇄ 测试版」通道切换（本文件的通道切换用例仍钉着它）。 */

  /* ---------------- C7 F-10：welcome 的失败路径（读失败 ≠ 没有新版本） ---------------- */

  await test('★把"数据源取不到"与"没有新版本"分开（不许伪装成空日志再标记已读）', () => {
    const wjs = code(readSrc('welcome/welcome.js'));
    truthy(/const CHANGELOG = Array\.isArray\(window\.CHANGELOG\) \? window\.CHANGELOG : null;/.test(wjs),
      '★ 旧写法 `window.CHANGELOG || []` 把"脚本没加载出来"伪装成"空日志"');
    truthy(/if \(!CHANGELOG\)/.test(wjs), '★ 取不到数据要走单独分支');
    truthy(/更新日志数据没能加载/.test(wjs), '★ 要如实说，并给出下一步（重新打开本页）');
    truthy(/更新日志数据没能加载[\s\S]{0,240}?return;/.test(wjs),
      '★ 这条路径必须提前 return —— 否则照样往下走到"标记已读"');
  });

  await test('★读 khLastSeenVersion 失败时不许标记已读（下次打开还能看到）', () => {
    const wjs = code(readSrc('welcome/welcome.js'));
    truthy(/let readOk = false;/.test(wjs),
      '★ 旧写法直接解构 await 的结果：get 一 reject 就整段抛出，用户从此再也看不到这次更新');
    truthy(/读取 khLastSeenVersion 失败，本次不标记已读/.test(wjs), '读失败要如实记一笔');
    const mark = wjs.indexOf('if (!readOk) return;');
    const set = wjs.indexOf('khLastSeenVersion: version');
    truthy(mark > 0 && set > mark, '★ 标记已读必须被 readOk 挡在门内，且写在它后面');
    truthy(/写入 khLastSeenVersion 失败[\s\S]{0,160}?下次打开还会显示/.test(wjs),
      '★ 写失败也要留痕：宁可见两遍，不许一次都见不到');
  });

  /* ---------------- C7 F-10 续（issue #20）：当前版本说明永远可见 ---------------- */

  await test('★「当前版本」那一块不许被 lastSeen 过滤掉（自动弹过那次 ≠ 用户主动看过）', () => {
    const wjs = code(readSrc('welcome/welcome.js'));
    const body = between(wjs, 'async function renderLog()', 'await chrome.storage.local.set({ khLastSeenVersion');
    truthy(body, '应能找到 renderLog 主体');
    /* 台账 #10：未读判据搬进唯一渲染入口，这里按新落点核两件事 ——
     * ① 切分规则本身（当前版本永不丢）；② 欢迎页真的调它、不再自己 filter。 */
    const clr = code(readSrc('src/ui/changelog-render.js'));
    const pick = between(clr, 'function pickEntries(list, opts) {', 'return { unread, read };');
    truthy(pick, '应能找到 pickEntries 主体（否则下面是在空串上跑）');
    truthy(/if \(vsCurrent > 0\) continue;/.test(pick), '比当前版本更新的条目不上屏');
    truthy(/if \(lastSeen && cmp\(lastSeen, version\) >= 0\) read\.push\(e\); else unread\.push\(e\);/.test(pick),
      '★ 当前版本块必须留下（未读或已读都可回看）：升级后那次是 onInstalled 自动弹开并标记已读的，' +
      '事后用户自己点进来时 lastSeen 就等于 version，旧判据把这一块一起滤掉 → 页面恒为「暂无新版本说明」');
    truthy(/const seenCurrent = !isFirst && cmp\(lastSeen, version\) >= 0;/.test(body),
      '要能区分「本次更新还没看过」与「已读过、可回看」');
    truthy(/ChangelogRender[\s\S]{0,40}?pickEntries\(CHANGELOG \|\| \[\]/.test(body),
      '★ 欢迎页必须调唯一渲染入口的 pickEntries（第二份 filter 就是漂移的起点）');
    falsy(/filter\(\(e\) =>/.test(body), '旧的自己 filter 写法必须退场');
  });

  await test('★welcome 三个渲染各自兜底 + 订阅 storage 变化（一个坏掉不许带走整页）', () => {

    const wjs = code(readSrc('welcome/welcome.js'));
    /* 兜底从 fn().catch(...) 换成 Promise.resolve().then(fn)：能力清单渲染是同步的，
     * 数据缺失会在调用时就 throw，旧写法连 catch 都到不了（台账 2026-11-14 第 1 条）。 */
    truthy(/const boot = \(fn, what\) => Promise\.resolve\(\)\s*\.then\(fn\)\s*\.catch\(/.test(wjs),
      '★ 旧写法是三个裸调用：谁先 reject 谁把后面的一起带走，且是 unhandled rejection；'
      + '而且同步 throw 根本落不进 catch');
    ['renderAbilities', 'renderStatus', 'renderLog', 'renderShortcuts'].forEach((fn) => {
      truthy(new RegExp('boot\\(' + fn + ',').test(wjs), fn + ' 必须走 boot 兜底');
    });
    truthy(/chrome\.storage\.onChanged\.addListener\(/.test(wjs),
      '★ 旧代码对 storage 变化一无所知：状态条永远是打开那一刻的旧数字');
    truthy(/\(!changes\.keywords && !changes\.groups\)/.test(wjs), '只在关键词/分组变化时刷新状态条');
    truthy(/renderStatus\(\)\.catch\(/.test(wjs), '状态条刷新也要兜底');
    truthy(/onChanged 不可用/.test(wjs), 'addListener 本身失败要有降级日志（不静默）');
  });

  /* ---------------- C7 F-6：更新日志渲染单源（标记不上屏 / 不产链接） ---------------- */

  await test('★文档档是"同一套语法 + 两个开关"，不是第三份渲染实现', () => {
    const md = code(readSrc('src/platform/markdown.js'));
    truthy(/function toDocFragment\(md, doc\) \{ return toFragment\(md, doc, \{ code: true, plain: true \}\); \}/.test(md),
      '★ 文档档必须复用 toFragment，只带 code/plain 两个开关');
    truthy(/KH\.Markdown = \{ toFragment, toDocFragment,/.test(md), '要对外导出（两处调用方共用）');
    truthy(/if \(o\.code && text\[i\] === '`'\)/.test(md), '行内代码分支必须受 o.code 控制（默认关 = 笔记行为不变）');
    truthy(/if \(!o\.plain && \(m = \/\^!\\\[/.test(md), '图片分支要受 o.plain 控制');
    truthy(/if \(!o\.plain && \(m = \/\^\\\[/.test(md), '链接分支要受 o.plain 控制');
    truthy(/if \(!o\.plain && \(m = BARE_URL\.exec/.test(md), '裸网址分支要受 o.plain 控制');
    truthy(/inline\(c\.trim\(\), doc, kids, opts\);/.test(md), '★ 开关要传到表格单元格（漏一处就是半开半闭）');
    truthy(/inline\(lines\[i\], doc \|\| document, kids, o\);/.test(md), '★ 开关要传到段落行');
  });

  await test('★options 侧的更新日志条目也走同一个入口（旧代码是 h(li,{text}) 原样印标记）', () => {
    const ojs = code(readSrc('options/options.js'));
    truthy(/function logRenderer\(\)/.test(ojs), '★ options 要有一个明确的渲染器探测函数（拿不到就如实说，不静默）');
    truthy(/R\.entryEl\(entry, \{ anchorId:/.test(ojs), '★ 版本块必须由唯一渲染入口产出（旧代码自己 h(div)+h(ul)+h(li)）');
    falsy(/function changelogLi\(/.test(ojs), '★ 第二套条目渲染必须退场（改一处漏一处的根因）');
    truthy(ojs.indexOf("h('li', { text: String(t) })") < 0, '★ 旧写法必须退场');
    const clr = code(readSrc('src/ui/changelog-render.js'));
    const body = between(clr, 'function itemEl(text, doc) {', 'function entryEl(');
    truthy(body, '应能找到共享条目渲染函数');
    truthy(/li\.textContent = String\(text\)/.test(body),
      '★ 渲染器不可用时退回**纯文本**（如实显示标记），不许静默丢内容');
  });
};
