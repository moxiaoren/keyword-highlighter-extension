/* ============================================================================
 * popup/popup.js · 工具栏弹窗逻辑（策划案 §5.1 / §3.11）
 * ----------------------------------------------------------------------------
 * 统一化要点（与 v2 架构一致，勿回退）：
 *   · 全局开关 → `MSG.GLOBAL_TOGGLE`，由 background 统一落盘 + 广播 + 换图标
 *   · 站点禁用 → 【2.0.7.2 需求⑤】已改成**标签页级**（只影响当前这一个标签页，该标签页里打开
 *     任何网址都不高亮，关掉标签页自动取消）。状态由后台按 tabId 存 `chrome.storage.session`
 *     （内容脚本读不到 session 区，所以判定与落盘都在后台，弹窗只发 `MSG.TAB_DISABLED_SET`）。
 *     `storage.local.siteDisabledMap` 只剩"历史站点级禁用"的存量：**只读不写**，存量继续生效。
 *   · 版本显示 → `chrome.runtime.getManifest().version`（manifest 是唯一真源）
 *   · 关键词新增/修改统一在设置页「关键词管理」；工具栏弹窗只留「管理关键词」一个配置入口，
 *     不再承载快速添加或完整设置入口（2.0.23.14）。
 *   · 关键词数 → **直接读配置**（`cfg.keywords` 条数，按条目计、含已停用条目），
 *     与命中统计无关（命中统计功能已于 1.99.99.19 整体移除，弹窗不再读 `stats`）
 * ========================================================================= */

(function () {
  'use strict';

  /* 界面主题（2.0.8.13 需求④）：先上色再渲染，避免首帧白屏闪一下 */
  /* 注意：下面紧接着有 `const KH = window.KH`，同作用域里 `KH` 还在 TDZ —— 这里必须走 window.KH，
   * 否则整个 IIFE 在启动时直接 ReferenceError（弹窗会卡在「读取中…」、版本徽标变成 v—）。 */
  if (window.KH && window.KH.ui && window.KH.ui.theme && window.KH.ui.theme.boot) window.KH.ui.theme.boot();

  const KH = window.KH;
  const D = KH.ui.dom;
  const MSG = KH.MSG;
  /** getElementById 语义（写 id 不带 #） */
  const $ = (id) => document.getElementById(id);
  /** 图标 + 文案（2.0.21.3 起不再用 emoji 当图标） */
  const ico = (name, size) => (window.KH && window.KH.Icons ? window.KH.Icons.svg(name, { size: size || 16 }) : '');
  /** 更新检测超时兜底：不让提示条永远停在「检查更新中…」 */
  const UPDATE_TIMEOUT_MS = 15000;
  let cfg = null;
  let hostname = '';
  /* 【2.0.7.2 需求⑤】当前标签页是否被"标签页级临时禁用"（真值来源 = 内容脚本回报，
   * 因为判定在后台按 tabId 做；这里只缓存最近一次渲染的结果，给点击时决定"翻到哪一边"） */
  let curTabDisabled = false;
  /* 【2.0.23.32 需求⑦】专注模式：curFocusMode=开关是否开启；curFocusRole='off'|'owner'|'temp'|'other'（后台判定） */
  let curFocusMode = false;
  let curFocusRole = 'off';
  /* 专注区异步请求的界面状态：pending 期间只认用户的乐观选择，不许后台广播触发的 render 把勾提前抹掉、
   * 也不许把一个请求回来后的旧 render 快照写回界面。 */
  let focusTogglePending = false;
  let focusToggleValue = false;
  let focusTempPending = false;
  let renderSeq = 0;
  let renderChain = Promise.resolve();

  /* ---------------- 通用小工具 ---------------- */

  function read(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (r) => {
          const err = chrome.runtime.lastError;
          /* 读失败只影响本次视图（会用默认值渲染），如实记一笔即可，不打断主流程 */
          if (err) console.warn('[KH] popup：读取本地配置失败：', err.message || err);
          resolve(r || {});
        });
      } catch (e) { resolve({}); }
    });
  }

  /** background 不可用时的兜底落盘。**必须如实回报成败**，且必须走唯一信封：
   *  【2.0.22 · S4】旧写法直接 `chrome.storage.local.set`，绕过 Store.patch —— 配置键的
   *  写入口径（剔除废弃键 / 失败抛错）在这里被另写了一遍，正是审计 CONF-04 的同族问题。
   *  popup.html 已加载 src/platform/storage.js，Store.patch 可用；拿不到就如实返回 false。 */
  function write(obj) {
    if (!(KH.Store && KH.Store.patch)) return Promise.resolve(false);
    return KH.Store.patch(obj).then(() => true, (err) => {
      console.warn('[KH] popup：写入本地存储失败：', (err && err.message) || err);
      return false;
    });
  }

  async function activeTab() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      return (tabs && tabs[0]) || null;
    } catch (e) { return null; }
  }

  /** 给任意 Promise 加超时：**到点必定落地**（返回 `onTimeout()` 的结果；传入的值也接受）。
   *  Promise 自己 reject 时照旧 reject（不吞异常，调用方的 try/catch 语义不变）。
   *  【为什么必须有】内容脚本/后台"在，但卡住"时消息回执永不返回 —— 没有它，`render()` 会串行卡死、
   *  弹窗**永久半渲染**（点开关连 toast 都没有），用户看到的就是"这个弹窗坏了"（C7 F-4）。 */
  function withTimeout(promise, ms, onTimeout) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve(typeof onTimeout === 'function' ? onTimeout() : onTimeout);
      }, ms);
      Promise.resolve(promise).then(
        (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); },
        (e) => { if (done) return; done = true; clearTimeout(timer); reject(e); }
      );
    });
  }

  /** 向当前标签页内容脚本发消息；content script 不在（chrome:// 等）**或超时未答复**则返回 null 由调用方降级 */
  async function nudgeContent(type, payload) {
    const tab = await activeTab();
    if (!tab || tab.id == null) return null;
    try {
      return await withTimeout(
        chrome.tabs.sendMessage(tab.id, Object.assign({ type }, payload || {})),
        UPDATE_TIMEOUT_MS,
        () => {
          console.warn('[KH] popup：内容脚本 ' + (UPDATE_TIMEOUT_MS / 1000) + 's 未答复（' + type + '），按不可达降级');
          return null;
        }
      );
    } catch (e) { return null; }
  }

  /* 【2.0.14.4 需求】快捷键提示：把 toggle-site 的按键直接画在按钮上。
     用户要「这个功能加个快捷键」时才发现命令早就有了（Ctrl+Shift+S），
     只是弹窗里一个字都不提，没人知道。命令缺失（用户自己改过 / 浏览器没分配）
     时小标签整个不显示 —— 宁可没有，也不显示一个按了没用的键。 */
  let siteShortcut = '';
  let siteShortcutLoaded = false;
  async function loadSiteShortcut() {
    if (siteShortcutLoaded) return siteShortcut;
    siteShortcutLoaded = true;
    try {
      const all = await chrome.commands.getAll();
      for (const c of all || []) {
        if (c && c.name === 'toggle-site' && c.shortcut) { siteShortcut = String(c.shortcut); break; }
      }
    } catch (e) { /* 旧内核没有 commands API：不显示小标签 */ }
    return siteShortcut;
  }
  function paintSiteKey() {
    const el = $('btn-site-key');
    if (!el) return;
    el.textContent = siteShortcut;
    if (siteShortcut) el.removeAttribute('hidden'); else el.setAttribute('hidden', '');
  }

  /** 指定标签页在内容脚本里的**真值**：`siteEnabled`（受全局开关 × 本标签页禁用 × 站点规则共同决定）
   *  与 `tabDisabled`（本标签页是否被标签页级临时禁用，【2.0.7.2 需求⑤】）。
   *  站点卡原来只读 `siteDisabledMap`，于是被网址规则禁掉的页面显示「生效中」，按钮点两次页面零变化（C7 F-2）。
   *  返回 null = 内容脚本不可达（chrome:// / 扩展页 / 未注入），由调用方降级成「不可用」。 */
  async function contentSiteEnabled(tab) {
    if (!tab || tab.id == null) return null;
    try {
      const r = await withTimeout(
        chrome.tabs.sendMessage(tab.id, { type: MSG.STATE_QUERY }),
        UPDATE_TIMEOUT_MS,
        () => {
          console.warn('[KH] popup：内容脚本 ' + (UPDATE_TIMEOUT_MS / 1000) + 's 未答复（STATE_QUERY），站点卡按不可用降级');
          return null;
        }
      );
    if (r && typeof r.siteEnabled === 'boolean') {
        return {
          siteEnabled: r.siteEnabled,
          tabDisabled: !!r.tabDisabled,
          focusMode: !!r.focusMode,
          focusAllowed: r.focusAllowed !== false
        };
      }
    } catch (e) { /* 内容脚本不可达：不算错误，走降级分支 */ }
    return null;
  }

  /** 向 background 发消息。**background 不可用时返回 null**；**超时未答复返回 `{timedOut:true}`**
   *  ——两者必须区分：不可用要降级，超时要说"超时"（诊断/状态这类交互的 toast 就靠这个区分）。
   *  超时不许再等：`render()` 里连着三次 IPC，只要一次永不返回，整个弹窗就永久半渲染（C7 F-4）。 */
  async function askBackground(message) {
    try {
      return await withTimeout(
        chrome.runtime.sendMessage(message),
        UPDATE_TIMEOUT_MS,
        () => {
          console.warn('[KH] popup：background ' + (UPDATE_TIMEOUT_MS / 1000) + 's 未答复（'
            + ((message && message.type) || '?') + '），按不可用降级');
          return { timedOut: true };
        }
      );
    } catch (e) { return null; }
  }

  function toast(msg, type) {
    try { D.toast(msg, type || 'ok'); } catch (e) { /* 组件层不可用不影响主流程 */ }
  }

  /* 🩺 诊断（只读，两档）：把"整页重建次数 / 其中变更通道多少次 / 最近触发来源 / 仅消费次数 / 最近一次相关性判定 /
   * 高亮组与命中规模 / 图片识别排队"整理成一段文本 → 复制到剪贴板 + 打到控制台。
   * 【为什么放 popup】用户反馈"某页卡"时，第一件要知道的就是"到底重不重建、因为什么重建"；
   * 有这行数据就不必靠猜（解读可对照 tests/E2E-REPORT.md K54 的判据表）。
   * 【两档分工（C7 O-2）】按钮只有一个名字、title 却只承诺三个计数，实际复制出去的却是完整网址 +
   * iframe 地址 + 用户关键词 + 表格原文 —— 名实不符。现在拆成两档：
   *   `#btn-diag`        完整档：现场原样（含用户数据），title 如实写清；
   *   `#btn-diag-counts` 仅计数档：**不给任何用户数据机会出门** —— 网址只留主机名、iframe 地址换占位、
   *                      词只留条数、结论走内容侧的 `verdictKind` 枚举（无词判据）。
   * 两档读同一份数据，计数档只是"少打印"，判据不分叉。 */
  /** 无词结论表：键 = 内容侧 `selfCheck().verdictKind`（枚举，见 src/core/index.js） */
  const KIND_TEXT = {
    'hit': '有命中 —— 匹配与定位本身正常。',
    'editable-visible': '可见文本里的词全都在可编辑区（扫描默认跳过可编辑内容），不是匹配问题。',
    'visible-miss': '词就在**可见文本**里却零命中 → 属匹配/定位问题（这条值得发给开发者）。',
    'hidden-only': '词只在不可见内容里（折叠/未激活），可见性剪枝所致，等内容显出来会自动补。',
    'shadow': '词在开放影子根里 → 先看「影子 DOM」开关是否打开。',
    'form': '词在表单控件的值里（input/textarea/select 的 value 不是文本节点）→ 文本高亮天生看不到。',
    'attr': '词只出现在属性里（title / placeholder / aria-label / alt）→ 页面上没有可见目标。',
    'editable': '词在可编辑区（contenteditable）里 → 扫描默认跳过可编辑内容。',
    'same-origin-frame': '本层文档里没有规则词，正文在同源子框架里（见子框架计数）。',
    'img-canvas': '本层文档里没有规则词，页面里有图片/画布 → 可能是画出来的字（走图片识别那条路）。',
    'none': '本层文档里没有任何规则词，也没看到 iframe / 图片 / 画布（见上面的计数）。',
    'error': '内容侧自查本身失败了（见上面的状态行）。'
  };

  /** 仅计数档用：把地址缩成主机名，避免路径/查询串里夹带用户数据 */
  function diagHost(u) {
    try { return new URL(String(u)).host || '（未知主机）'; } catch (e) { return '（无法解析的地址）'; }
  }

  /** 组装诊断文本。mode='full' 完整档 / 'counts' 仅计数档。 */
  function buildDiag(d, mode) {
    const counts = mode === 'counts';
    const sc = d.selfCheck;
    /* 本站没生效时"零命中"是预期结果：若照打印内容侧的匹配结论，就会出现
     * 「本站生效=false」紧跟「是匹配/定位的问题」的自相矛盾（C7 O-2 附带项）。 */
    const siteOff = d.siteEnabled === false;
    const lines = [
      '关键词高亮 · ' + (counts ? '仅计数诊断（无网址路径 / 无关键词 / 无页面文本，可直接外发）'
        : '完整诊断（含完整网址、iframe 地址、关键词与页面文本，注意别外发）'),
      '页面: ' + (counts ? (diagHost(d.url) + '（仅计数档只留主机名）') : d.url),
      '状态: booted=' + d.booted + ' 本站生效=' + d.siteEnabled + ' 规则=' + d.rules + ' 命中=' + d.hits + ' 高亮组=' + d.groups,
      '整页重建: ' + d.rebuildCount + ' 次（其中变更通道 ' + d.mutationRebuildCount + ' 次）'
        + (d.lastRebuildSource ? '，最近来源=' + d.lastRebuildSource : ''),
      '仅消费(抓取字段变化): ' + d.consumeOnlyCount + ' 次'
        + (d.lastVerdict ? '，最近一次变更判定=' + d.lastVerdict + '（' + d.lastVerdictRecords + ' 条记录）' : ''),
      /* 调度侧现场：判断"页面变了却一直不重建"到底卡在哪一步（K55） */
      '调度: 观察器回调=' + d.observerFire + ' 次，裁决=' + d.drainCount + ' 次'
        + '，其中"拖过上限直接判"=' + d.deferCapped + ' 次'
        + '，动画/过渡兜底=' + (d.animFallback || 0) + ' 次，文本量暴涨兜底=' + (d.growthFallback || 0) + ' 次'
        + '，变更处理=' + (d.changeHandling === 'always' ? '保守（任何变动都整页重建 + 每秒指纹兜底）' : '智能（相关性预筛）'),
      d.imgOcr ? ('图片识别: 条目=' + d.imgOcr.items + ' 缓存=' + d.imgOcr.cache + ' 排队=' + d.imgOcr.pending + ' 在途=' + d.imgOcr.inflight
        + (d.imgOcr.blocked && Object.keys(d.imgOcr.blocked).length
          ? ('｜未识别原因: ' + Object.keys(d.imgOcr.blocked).map((k) => k + '×' + d.imgOcr.blocked[k]).join(' '))
          : '')) : '图片识别: 未启用'
    ];
    /* 「为什么一个都没命中」自查（K57）：命中=0 时才是重点，所以逐词/子框架/结论只在命中=0 时附上 */
    if (sc && sc.doc) {
      const f = sc.frame || {};
      lines.push('文档: 本层框架=' + (f.top ? '是' : '⚠ 否（这份诊断来自 iframe）')
        + ' 文本=' + sc.doc.textContentLen + '字（可见 ' + sc.doc.innerTextLen + '字）'
        + ' 文本节点=' + sc.doc.textNodes + ' 元素=' + sc.doc.elements
        + ' 图=' + sc.doc.imgs + ' 画布=' + sc.doc.canvases
        + ' 影子根=' + sc.doc.shadowRoots + ' iframe=' + (sc.iframes || []).length);
      if (sc.scan) {
        const rj = sc.scan.rejects || {};
        const aged = sc.scan.at ? Math.round((Date.now() - sc.scan.at) / 1000) : null;
        lines.push('上一轮扫描: 文本节点=' + sc.scan.textNodes + ' 规则=' + sc.scan.rules
          + ' 命中=' + sc.scan.hits + '（' + sc.scan.ms + 'ms）'
          + (aged == null ? '' : '，发生在 ' + aged + ' 秒前')
          + '｜没收进来的文本节点: 不可见子树=' + (rj.invisible == null ? sc.scan.prunedInvisible : rj.invisible)
          + ' script/style=' + (rj.skipTag || 0) + ' 可编辑区=' + (rj.editable || 0)
          + ' 插件自身UI=' + (rj.ownUI || 0) + ' 空文本=' + (rj.empty || 0) + ' 无父节点=' + (rj.orphan || 0));
      }
      if (!d.hits) {
        for (const fr of (sc.iframes || [])) {
          lines.push('子框架: ' + (fr.sameOrigin ? '' : '跨域 ') + (counts ? '（地址已省略）' : fr.src)
            + ' 文本=' + fr.textLen + '字 该框架规则=' + fr.khRules + ' 命中=' + fr.khHits + ' 已上线=' + fr.khBooted);
        }
        /* 词"待在别的通道里"的计数（表单值 / 属性 / 可编辑区 / 影子根）—— 只列有值的，避免刷屏 */
        const other = (sc.words || []).filter((w) => w.inForm || w.inAttr || w.inEditable || w.inShadow);
        if (other.length) {
          lines.push(counts
            ? ('其它通道(表单值/属性/可编辑/影子根): 有记录的规则 ' + other.length + ' 条（明细仅完整档打印）')
            : ('其它通道(表单值/属性/可编辑/影子根): ' + other.slice(0, 5)
              .map((w) => w.word + '=' + w.inForm + '/' + w.inAttr + '/' + w.inEditable + '/' + w.inShadow).join(' | ')));
        }
        /* 组合词定位体检：标题词找到了没有、旁边那格有没有核心词（数字本身不含用户词） */
        if (sc.combo) {
          lines.push('组合词定位: 左右轴 检查格=' + sc.combo.cells + ' 标题命中=' + sc.combo.labeled
            + ' 右格含核心词=' + sc.combo.withCore + ' 无右格=' + sc.combo.noRight
            + '；上下轴 表头格=' + sc.combo.tbHeaders + ' 标题命中=' + sc.combo.tbLabeled
            + ' 数据格=' + sc.combo.tbCells + ' 含核心词=' + sc.combo.tbWithCore);
        }
      }
      if (siteOff) {
        lines.push('自查结论: 本站当前**未生效**（站点被禁用 / 网址规则禁用 / 全局暂停）—— 本页零命中是预期结果，'
          + '不能据此判断匹配有问题；要排查匹配，请先在**启用**的页面上点诊断。');
      } else if (counts) {
        lines.push('自查结论(无词档): ' + (KIND_TEXT[sc.verdictKind] || '内容侧没有给出判据类型（可能是旧版本内容脚本）。'));
      } else if (sc.verdict) {
        lines.push('自查结论: ' + sc.verdict);
      }
      /* 逐规则命中明细 + 逐词：用户说"某个格子不亮"时，这一行能立刻区分
       * "那条规则根本没命中"和"命中了但画在别处"（K59）。仅计数档只留条数。 */
      if (sc.words && sc.words.length) {
        lines.push(counts
          ? ('逐词概览: 有字面词的规则 ' + sc.words.length + ' 条（可见文本里有 '
            + sc.words.filter((w) => w.inInner > 0).length + ' 条，只在隐藏文本里 '
            + sc.words.filter((w) => w.inText > 0 && w.inInner === 0).length + ' 条）'
            + (sc.noLiteral ? ('；另有 ' + sc.noLiteral + ' 条正则/逐字规则无法用字面词自查') : ''))
          : ('逐词(规则词在"含隐藏文本/可见文本"里各出现几次): '
            + sc.words.map((w) => w.word + '=' + w.inText + '/' + w.inInner).join(' | ')
            + (sc.noLiteral ? ('（另有 ' + sc.noLiteral + ' 条正则/逐字规则无法用字面词自查）') : '')));
      }
      if (sc.ruleHits) {
        lines.push(counts
          ? ('命中概览: 有命中的规则 ' + sc.rulesWithHits + ' 条 / 没命中的规则 ' + sc.rulesWithoutHits + ' 条')
          : ('命中明细: ' + (sc.ruleHits.length
            ? sc.ruleHits.map((r) => r.word + (r.label ? ('(组合·' + r.label + ')') : '') + '×' + r.hits).join(' | ')
            : '（没有任何规则命中）')
            + ' —— 有命中的规则 ' + sc.rulesWithHits + ' 条 / 没命中的规则 ' + sc.rulesWithoutHits + ' 条'));
      }
      /* 组合词"定位现场"：核心词在可见文本里却没命中的组合词，把它所在格子的结构打出来 */
      if (counts) {
        if ((sc.comboTrace || []).length) {
          lines.push('组合词未命中现场: ' + sc.comboTrace.length + ' 处（含格内文本与同行格，仅完整档打印）');
        }
      } else {
        for (const tr of (sc.comboTrace || [])) {
          lines.push('组合词未命中现场: 「' + tr.word + '」' + (tr.label ? ('（标签「' + tr.label + '」）') : '')
            + (tr.found ? '' : ' —— 可见文本里找不到这个词')
            + (tr.tag ? (' → 所在格 <' + tr.tag + (tr.colSpan ? (' colspan=' + tr.colSpan) : '') + (tr.rowSpan ? (' rowspan=' + tr.rowSpan) : '') + '>')
              + ' 格内="' + tr.text + '"'
              + (tr.prev ? ' 左邻="' + tr.prev + '"' : '')
              + (tr.next ? ' 右邻="' + tr.next + '"' : '')
              + (tr.rowCells ? ' 同行格=' + JSON.stringify(tr.rowCells) : '（不在 <tr> 里）')
              + ' 标签在同格=' + (tr.labelInCell ? '是' : '否') + '/在同行=' + (tr.labelInScope ? '是' : '否') : ''));
        }
      }
    }
    lines.push('解读: 整页重建长期偏高且来源多为 mutation/fingerprint → 该页有大量"看起来相关"的变动；仅消费次数多为正常（抓取字段在刷新）。');
    return lines.join('\n');
  }

  /** 绑定一档诊断：mode 决定复制出去的文本（'full' / 'counts'） */
  function wireDiag(btn, mode) {
    if (!btn) return;
    const counts = mode === 'counts';
    btn.addEventListener('click', async () => {
      const tab = await activeTab();
      const d = tab ? await nudgeContent(MSG.DEBUG_DIAG) : null;
      if (!d || !d.ok) {
        toast('拿不到诊断信息（当前标签页不是普通网页，或内容脚本未注入）', 'error');
        return;
      }
      const text = buildDiag(d, mode);
      console.log('[KH 诊断' + (counts ? '·仅计数' : '') + ']\n' + text);
      try {
        await navigator.clipboard.writeText(text);
        toast(counts ? '仅计数诊断已复制（不含网址路径与关键词）' : '诊断信息已复制到剪贴板', 'ok');
      } catch (e) { toast('已输出到控制台（剪贴板不可用）', 'ok'); }
    });
  }
  wireDiag(document.getElementById('btn-diag'), 'full');
  wireDiag(document.getElementById('btn-diag-counts'), 'counts');

  /* ---------------- 渲染：头部 / 站点卡 ---------------- */

  /* 全局开关：**首屏（HTML 里 aria-busy + disabled）到这一帧之间不声称任何状态**（C7 O-4）。
   * 旧版 popup.html 硬编码「全局已开启」而开关画着未勾选，前 39–43ms 自相矛盾；
   * 现在三件事在同一帧落地：摘 aria-busy、解 disabled、写值 + 文案。 */
  function renderGlobalState(enabled) {
    const lbl = $('lbl-global');
    if (lbl) lbl.removeAttribute('aria-busy');
    $('chk-global').disabled = false;
    $('chk-global').checked = !!enabled;
    $('global-state').innerHTML = enabled ? '高亮<span class="kh-pop-hl">已开启</span>' : '高亮<span class="kh-pop-hl">已暂停</span>';
    const shell = $('lbl-global') && $('lbl-global').closest('.kh-pop');
    if (shell) shell.classList.toggle('is-off', !enabled);
  }

  /* 状态**读不出来时不许猜**（C7 O-4）：开关留在"未就绪"外观且不可点，副标题说实话。
   * 与 renderGlobalState 互斥：谁最后跑谁定态，不存在"文案说开、开关画关"。 */
  function renderGlobalUnknown() {
    const lbl = $('lbl-global');
    if (lbl) lbl.setAttribute('aria-busy', 'true');
    $('chk-global').disabled = true;
    $('chk-global').checked = false;
    $('global-state').textContent = '状态读取失败';
    const shell = $('lbl-global') && $('lbl-global').closest('.kh-pop');
    if (shell) shell.classList.remove('is-off');
  }

  function setSiteDisabledView(disabled, known) {
    if (!known) {
      const badge = $('site-badge');
      badge.textContent = '不可用';
      badge.classList.remove('is-disabled');
      badge.classList.add('is-unknown');
      $('btn-site').disabled = true;
      $('btn-site-icon').innerHTML = ico('disable');
      $('btn-site-text').textContent = '禁用本标签页';
      paintSiteKey();
      return;
    }
    const badge = $('site-badge');
    badge.classList.remove('is-unknown');
    badge.textContent = disabled ? '已禁用' : '生效中';
    badge.classList.toggle('is-disabled', !!disabled);

    $('btn-site').disabled = false;
    $('btn-site-icon').innerHTML = ico(disabled ? 'enable' : 'disable');
    $('btn-site-text').textContent = disabled ? '恢复本标签页' : '禁用本标签页';
    $('btn-site').classList.toggle('is-site-disabled', !!disabled);
    $('btn-site').title = disabled ? '恢复本标签页的高亮（关掉这个标签页后自动恢复）'
      : '临时禁用本标签页的高亮：这个标签页里打开什么网址都不高亮，关掉它就自动取消';
    paintSiteKey();
  }

  /** 页面确实没高亮、但不是"本标签页禁用"造成的（全局暂停 / 历史站点级禁用 / 网址规则）：
   *  badge 说实话；**按钮永远可点**。
   *  【2.0.14.4 · 用户 m12534】旧写法按"点了有没有用"把按钮 disabled —— 可是「禁用本标签页」
   *  是**标签页级**的：它给这个标签页挂标记，之后导航到什么网址都保持禁用，跟当前这页现在
   *  亮不亮毫无关系。黑名单页上点不了，用户就得先开一个能启用的网址、点一下、再回来，
   *  等于把「禁用这个标签页」错当成「禁用这个网址」。所以这里只改说明，不禁用按钮。 */
  function setSiteBlockedView(label, reasonText) {
    const badge = $('site-badge');
    badge.classList.remove('is-unknown');
    badge.textContent = label;
    badge.classList.add('is-disabled');

    $('btn-site').disabled = false;
    $('btn-site-icon').innerHTML = ico('disable');
    $('btn-site-text').textContent = '禁用本标签页';
    $('btn-site').classList.remove('is-site-disabled');
    $('btn-site').title = '临时禁用本标签页的高亮：这个标签页里打开什么网址都不高亮，关掉它就自动取消'
      + (reasonText ? '（' + reasonText + '）' : '');
    paintSiteKey();
  }

  /** 【2.0.23.32 需求⑦】专注模式下的按钮文案 / 图标 / 悬停说明（只在专注外的标签页上出现） */
  function setFocusButton(text, isOn, title) {
    $('btn-site').disabled = false;
    $('btn-site-icon').innerHTML = ico(isOn ? 'enable' : 'disable');
    $('btn-site-text').textContent = text;
    $('btn-site').classList.toggle('is-site-disabled', !!isOn);
    $('btn-site').title = title;
    paintSiteKey();
  }
  /** 专注外、默认不执行：按钮 = 「临时启用本标签页」 */
  function setFocusOffView() {
    const badge = $('site-badge');
    badge.classList.remove('is-unknown');
    badge.textContent = '未生效';
    badge.classList.add('is-disabled');
    setFocusButton('临时启用本标签页', false,
      '专注模式已开启：本标签页默认不执行高亮与悬窗。点此只为这个标签页临时启用（关掉标签页或关闭专注模式后失效）');
  }
  /** 已临时启用且页面确实在生效：按钮 = 「取消临时启用」 */
  function setFocusTempView() {
    const badge = $('site-badge');
    badge.classList.remove('is-unknown');
    badge.textContent = '已临时启用';
    badge.classList.remove('is-disabled');
    setFocusButton('取消临时启用', true,
      '本标签页已在专注模式下临时启用；关掉这个标签页或关闭专注模式后自动失效');
  }

  /* ---------------- 渲染：专注模式开关文字 ---------------- */

  function renderFocus() {
    const chk = $('chk-focus');
    const cap = $('focus-state');
    const box = $('pop-focus');
    const lbl = $('lbl-focus');
    if (!chk || !cap) return;
    const busy = focusTogglePending || focusTempPending;
    const shownMode = focusTogglePending ? !!focusToggleValue : !!curFocusMode;
    chk.disabled = busy;
    chk.checked = shownMode;
    if (lbl) lbl.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (box) box.classList.toggle('is-on', shownMode);
    let text = '未开启 · 所有标签页正常执行';
    if (focusTogglePending) {
      text = focusToggleValue ? '正在开启专注模式…' : '正在关闭专注模式…';
    } else if (curFocusMode) {
      if (curFocusRole === 'owner') text = '已开启 · 本标签页是专注页';
      else if (curFocusRole === 'temp') text = '已开启 · 本标签页已临时启用';
      else if (curFocusRole === 'other') text = '已开启 · 本标签页不执行（可临时启用）';
      else text = '已开启';
    }
    cap.textContent = text;
    cap.title = text;
    paintFocusTempButton();
  }

  /** 【2.0.23.36】专注区里独立的临时启用按钮：不依赖内容脚本是否可达，其他标签页也能直接点到。 */
  function paintFocusTempButton() {
    const btn = $('btn-focus-temp');
    if (!btn) return;
    const show = !!hostname && !curTabDisabled && curFocusMode && (curFocusRole === 'other' || curFocusRole === 'temp');
    btn.hidden = !show;
    btn.disabled = !show || focusTogglePending || focusTempPending;
    btn.textContent = focusTempPending ? '正在切换…' : (curFocusRole === 'temp' ? '取消临时启用' : '临时启用本标签页');
    btn.title = curFocusRole === 'temp'
      ? '本标签页已在专注模式下临时启用；点此取消（仅本次会话生效）'
      : '专注模式已开启：本标签页默认不执行。点此只为这个标签页临时启用（仅本次会话生效）';
  }

  async function toggleFocusTemp() {
    if (focusTempPending || focusTogglePending) return;
    focusTempPending = true;
    const prevRole = curFocusRole;
    const want = curFocusRole !== 'temp';
    curFocusRole = want ? 'temp' : 'other';
    renderFocus();
    try {
      const tab = await activeTab();
      if (!tab || tab.id == null) { toast('拿不到当前标签页，无法临时启用', 'error'); return; }
      const res = await askBackground({ type: MSG.FOCUS_TEMP_SET, tabId: tab.id, on: want });
      if (!res || res.ok === false || res.timedOut) {
        curFocusRole = prevRole;
        toast('保存失败：' + ((res && res.error) || '后台未响应，本次改动未生效'), 'error');
        return;
      }
      toast(want ? '已临时启用本标签页（仅本次会话生效）' : '已取消临时启用', 'ok');
      await new Promise((r) => setTimeout(r, 120));
    } finally {
      focusTempPending = false;
      try { await render(); } catch (e) { /* 重画失败不影响后台已生效的改动 */ }
    }
  }

  /* ---------------- 渲染：关键词数（配置项计数，与命中统计无关） ---------------- */

  /**
   * 「关键词数」= 已配置条目数（按条目计，含已停用条目，与「关键词数」字面一致）。
   * @param {Array=} list 显式传入的关键词数组（storage 变更时用）；缺省则取当前配置
   */
  function renderKeywordCount(list) {
    const arr = list || (cfg && cfg.keywords) || [];
    $('keyword-count').textContent = String(arr.length);
  }

  /* ---------------- 渲染：站点状态（判据 = 内容脚本真值，storage 只决定按钮文案） ---------------- */

  /**
   * @param {object|null} eff 内容脚本回报的 `{ siteEnabled, tabDisabled }`（null = 不可达）
   * @param {boolean} globalEnabled 全局开关（用于区分"本标签页禁用"与"全局暂停"两种归因）
   */
  async function renderSite(eff, globalEnabled) {
    if (!hostname) {
      $('site-name').textContent = '（无法获取）';
      setSiteDisabledView(false, false);
      $('btn-site').title = '当前页面不支持站点设置';
      return;
    }
    $('site-name').textContent = hostname;
    $('site-name').title = hostname;
    /* 快捷键小标签：按键真值由浏览器给，这里只负责画 */
    await loadSiteShortcut();
    paintSiteKey();

    /* 历史站点级禁用（storage.local.siteDisabledMap 的存量）：**只读不写**。
     * 它是旧版「禁用本站」留下的整站禁用，新按钮管不到它，只能去设置页那份历史列表里恢复 ——
     * 所以卡片必须说实话，不能给一个点了没用的按钮。 */
    const { siteDisabledMap } = await read(['siteDisabledMap']);
    const legacyDisabled = !!((siteDisabledMap || {})[hostname]);

    /* 内容脚本不可达（chrome:// / 扩展页 / 未注入）：维持原有「不可用」降级，不猜 */
    if (eff === null) {
      setSiteDisabledView(false, false);
      $('btn-site').title = '当前页面不支持站点设置';
      return;
    }

    /* 真值来自内容脚本：它启动时问过后台"本标签页是否被禁用"，所以这里不必再问一遍 */
    curTabDisabled = !!eff.tabDisabled;

    /* ① 本标签页被临时禁用 —— 新按钮管的就是这一种，点一下即可恢复 */
    if (curTabDisabled) { setSiteDisabledView(true, true); return; }

    /* ①b 【2.0.23.32 需求⑦】专注模式：专注外的标签页默认不执行，按钮改成「临时启用本标签页」；
     * 已临时启用（且页面确实生效）时按钮改成「取消临时启用」。tabDisabled 优先级更高（上面已返回）。 */
    if (curFocusMode && curFocusRole === 'other') { setFocusOffView(); return; }
    if (curFocusMode && curFocusRole === 'temp') {
      if (eff.siteEnabled === true) { setFocusTempView(); return; }
      /* 临时启用已生效，但页面仍被其他门禁（全局暂停 / 历史站点禁用 / 站点规则）挡着：如实显示被挡原因 */
      const tempWhy = eff.siteReason || '';
      if (legacyDisabled) {
        setSiteBlockedView('已禁用', '该站点在旧版本被「禁用本站」禁过；恢复要到设置页的「历史站点级禁用」列表里操作');
      } else if (globalEnabled === false) {
        setSiteBlockedView('已暂停', '全局高亮已暂停，这个标签页仍可单独禁用');
      } else {
        setSiteBlockedView('已禁用', tempWhy || '该页面被站点规则禁用，到设置页可调整规则');
      }
      setFocusButton('取消临时启用', true, '本标签页已临时启用，但当前仍被其他门禁关闭；点此取消临时启用');
      return;
    }

    /* ② 真值 = 生效中：按钮按"现在能不能禁"显示（点一下禁掉这个标签页） */
    if (eff.siteEnabled === true) { setSiteDisabledView(false, true); return; }

    /* ③ 页面确实没高亮，归因决定 badge 说实话、按钮有没有用。
     * 归因**优先用内容脚本回报的 siteReason**（与 SiteRules 同一份真值表算出来的），
     * 拿不到才退回旧的推断链 —— 旧版这里是靠"猜"：先猜历史站点级禁用、再猜全局暂停、
     * 否则一律说"被网址规则挡掉"，白名单没包含这个站点时那句提示就是错的（INC-07）。 */
    const why = eff.siteReason || '';
    if (legacyDisabled) {
      setSiteBlockedView('已禁用',
        '该站点在旧版本被「禁用本站」禁过；恢复要到设置页的「历史站点级禁用」列表里操作');
      return;
    }
    if (globalEnabled === false) {
      setSiteBlockedView('已暂停', '全局高亮已暂停，这个标签页仍可单独禁用');
      return;
    }
    /* 剩下这些：白名单没包含本站 / 命中了黑名单 / 被网址规则挡掉。
     * 具体哪一条由 siteReason 说出来，不再由弹窗自己编。 */
    setSiteBlockedView('已禁用', why || '该页面被站点规则禁用，到设置页可调整规则');
  }

  /* ---------------- 更新通道切换 ----------------
   * 2026-10-05 用户口径：插件入口取消"线上更新" —— 检查更新 / 更新提示条 / 下载更新包 / 「稍后」，
   * 连同 `background/update-checker.js`、6h 轮询与 ↑ 徽标**全部删除**，只留「稳定版 ←→ 测试版」这一个开关。
   * 通道读写落在 `src/core/channel.js`（只碰 chrome.storage.local 一个键，不发任何网络请求）；
   * 所以这里不再有 currentUpdateInfo / DISMISS_KEY / checkUpdate，也不再加载任何 update-checker。 */

  /* ---------------- 总刷新 ---------------- */

  function render() {
    const seq = ++renderSeq;
    const job = renderChain.then(() => renderOnce(seq), () => renderOnce(seq));
    renderChain = job.then(() => {}, () => {});
    return job;
  }

  async function renderOnce(seq) {
    if (seq !== renderSeq) return;
    let version = '';
    try { version = chrome.runtime.getManifest().version || ''; } catch (e) { version = ''; }
    $('version').textContent = 'v' + (version || '—');
    $('version').title = '当前版本 ' + (version || '未知');

    const loadedCfg = await KH.Store.load();
    if (seq !== renderSeq) return;
    cfg = loadedCfg;

    // 当前站点 hostname：只有 http(s) 页面才有"站点"语义
    // （chrome:// / edge:// / about: 等 new URL() 也能解析出 hostname，但不是可管理站点）
    const tab = await activeTab();
    if (seq !== renderSeq) return;
    hostname = '';
    if (tab && tab.url) {
      try {
        const u = new URL(tab.url);
        if (u.protocol === 'http:' || u.protocol === 'https:') hostname = u.hostname || '';
      } catch (e) { hostname = ''; }
    }

    // 全局开关：storage 为准（background 落盘），background 不在也能显示正确
    const { globalEnabled } = await read(['globalEnabled']);
    if (seq !== renderSeq) return;
    const bg = await askBackground({ type: MSG.STATE_QUERY });
    if (seq !== renderSeq) return;
    const globalOn = bg && bg.globalEnabled !== undefined ? bg.globalEnabled : (globalEnabled !== false);
    renderGlobalState(globalOn);

    // 站点卡判据：向内容脚本要**真值**（它回报 siteEnabled 与本标签页禁用态，
    // siteDisabledMap 只在 renderSite 里当"历史存量"读一次，不参与本按钮的写）
    const eff = await contentSiteEnabled(tab);
    if (seq !== renderSeq) return;
    /* 【2.0.23.32 需求⑦】专注态：角色（专注页 / 临时启用 / 专注外）以后台判定为准 */
    const fi = await askBackground({ type: MSG.FOCUS_QUERY, tabId: (tab && tab.id != null) ? tab.id : undefined });
    if (seq !== renderSeq) return;
    if (fi && fi.ok && typeof fi.focusMode === 'boolean') {
      curFocusMode = !!fi.focusMode;
      curFocusRole = fi.focusRole || 'off';
    } else if (eff) {
      curFocusMode = !!eff.focusMode;
      curFocusRole = curFocusMode ? (eff.focusAllowed ? 'owner' : 'other') : 'off';
    } else {
      curFocusMode = !!(cfg && cfg.focusMode === true);
      curFocusRole = curFocusMode ? 'other' : 'off';
    }
    /* 当前标签页自身禁用时，不再露出临时启用按钮（它管不了站点级禁用）。 */
    curTabDisabled = !!(eff && eff.tabDisabled);
    renderFocus();
    await renderSite(eff, globalOn);
    if (seq !== renderSeq) return;
    renderKeywordCount();
  }

  /* ---------------- 事件绑定 ---------------- */

  // 全局开关：交给 background 统一落盘 + 广播（协议 GLOBAL_TOGGLE）
  $('chk-global').addEventListener('change', async (e) => {
    const value = !!e.target.checked;
    renderGlobalState(value);   // 乐观渲染（失败或 background 回执会修正）
    const res = await askBackground({ type: MSG.GLOBAL_TOGGLE, value });
    /* background 明确回报失败（例如配额顶满：它的处理器 reject 后被折成 ok:false）
     * —— 旧写法只判 `!res`，把 `{ok:false}` 当成成功继续报「已暂停全局高亮」。 */
    if (res && res.ok === false) {
      renderGlobalState(!value);
      toast('保存失败：' + (res.error || '本地存储不可用'), 'error');
      return;
    }
    /* `{timedOut:true}`（background 没在 15s 内答复）必须走**直接落盘兜底**并如实回报成败：
     * 旧写法只判 `!res`，超时对象是真值 ⇒ 掉进 else 分支当成功，用户以为开关保存了（C7 F-4 + F-1 同族）。 */
    if (!res || res.timedOut) {
      const ok = await write({ globalEnabled: value });   // background 不可用：直接落盘兜底
      if (!ok) {
        renderGlobalState(!value);
        toast('保存失败：本地存储已满或被禁用，本次改动未生效', 'error');
        return;
      }
    } else {
      renderGlobalState(res.globalEnabled !== undefined ? res.globalEnabled : value);
    }
    toast(value ? '已开启全局高亮' : '已暂停全局高亮', 'ok');
  });

  /* 【2.0.7.2 需求⑤】禁用改成**标签页级**：只影响当前这一个标签页（同站点的别的标签页不受影响），
   * 该标签页里打开任何网址都不高亮，关掉标签页自动取消。
   * 落盘在 background（storage.session 只有扩展页/后台能读，判定也要 tabId），这里只发消息。
   * 不再写 siteDisabledMap：那个键现在是"历史站点级禁用"的存量，只读不写（升级不改变老用户行为）。 */
  $('btn-site').addEventListener('click', async () => {
    const tab = await activeTab();
    if (!tab || tab.id == null) { toast('拿不到当前标签页，无法禁用', 'error'); return; }
    /* 【2.0.23.32 需求⑦】专注模式下，专注外的标签页这里点的是「临时启用 / 取消临时启用」（会话级） */
    if (curFocusMode && (curFocusRole === 'other' || curFocusRole === 'temp') && !curTabDisabled) {
      await toggleFocusTemp();
      return;
    }
    const next = !curTabDisabled;

    const res = await askBackground({ type: MSG.TAB_DISABLED_SET, tabId: tab.id, disabled: next });
    /* 先落盘、成了再翻卡片：后台明确回 ok:false、或压根没答复（timedOut / null）时，
     * 卡片一律不动并如实报错 —— 旧写法的毛病正是"先翻卡片再写、且不看返回值"，
     * 卡片说「已禁用」而磁盘没变、页面照常高亮，用户以为生效了（C7 F-1）。 */
    if (!res || res.ok === false || res.timedOut) {
      toast('保存失败：' + ((res && res.error) || '后台未响应，本次改动未生效'), 'error');
      return;
    }

    curTabDisabled = !!res.disabled;
    setSiteDisabledView(curTabDisabled, true);
    /* 【2.0.14.4】再走一遍完整判据：黑名单页上"恢复"之后页面仍被网址规则挡着，
     * 只按 tabDisabled 画会错说「生效中」。等一拍让内容脚本收下推送（它重评后才答 STATE_QUERY）。 */
    await new Promise((r) => setTimeout(r, 120));
    try { await render(); } catch (e) { /* 重画失败就保持上面的乐观态，不弹错 */ }
    /* 页面里的高亮由后台推 `TAB_DISABLED_CHANGED` 触发热生效（content 收到就重评上线/下线），
     * 所以这里不额外再发一条 —— 推送发不出去时（该页没有内容脚本）也没有需要它做的事。 */
    toast(curTabDisabled ? '已禁用本标签页的高亮' : '已恢复本标签页的高亮', 'ok');
  });

  /* 【2.0.23.36】专注区里的专属按钮：不随站点卡内容脚本不可达而隐藏。 */
  $('btn-focus-temp').addEventListener('click', async () => {
    if (!curFocusMode || (curFocusRole !== 'other' && curFocusRole !== 'temp') || curTabDisabled) return;
    await toggleFocusTemp();
  });

  /* 【2.0.23.32 需求⑦】专注模式开关：写 local focusMode 并重置会话状态（专注页 = 当前标签页） */
  $('chk-focus').addEventListener('change', async (e) => {
    const value = !!e.target.checked;
    if (focusTogglePending || focusTempPending) {
      e.target.checked = focusTogglePending ? !!focusToggleValue : !!curFocusMode;
      return;
    }
    const prevMode = curFocusMode;
    const prevRole = curFocusRole;
    focusTogglePending = true;
    focusToggleValue = value;
    curFocusMode = value;
    curFocusRole = value ? 'owner' : 'off';
    renderFocus();
    try {
      const tab = await activeTab();
      const res = await askBackground({ type: MSG.FOCUS_TOGGLE, value, tabId: (tab && tab.id != null) ? tab.id : undefined });
      if (!res || res.ok === false || res.timedOut) {
        curFocusMode = prevMode;
        curFocusRole = prevRole;
        toast('保存失败：' + ((res && res.error) || '后台未响应，本次改动未生效'), 'error');
        return;
      }
      toast(value ? '已开启专注模式：只在当前标签页生效' : '已关闭专注模式', 'ok');
      await new Promise((r) => setTimeout(r, 150));
    } finally {
      focusTogglePending = false;
      try { await render(); } catch (err) { /* 下一次打开弹窗会按后台真值重画 */ }
    }
  });

  /* 更新通道切换：稳定版 ←→ 测试版（只写本机设置；读写实现都在 src/core/channel.js）。
   * 旧注释写的是"测试版读 latest-beta.json、稳定版读 latest.json"—— 那是**检查更新**时代的模型；
   * 现在插件入口不再检查线上更新，这个开关只决定本机档位（并在独立测试版包上锁成只读）。
   * 另一句"crx 通道无法分通道、测试版只能走 zip 通道更新"也一并作废：两条通道各有自己的 crx 更新源。 */
  /* 通道确认窗口：单击只"准备"、再点一下才落盘（C7 O-1：原先是单击即持久化，无确认也无撤销） */
  const CHANNEL_CONFIRM_MS = 6000;
  let channelPending = '';    // '' | 'stable' | 'beta'：待确认的目标通道
  let channelTimer = 0;

  async function renderChannel() {
    const btn = $('btn-channel');
    if (!btn) return;
    /* 显示口径必须等于**决策口径**：`UpdateChannel.effective()` 认 manifest 里的 beta
     * （独立测试版包永远是测试通道），而 `get()` 只读用户设置 —— 两者分叉会把
     * "被强制成测试版"的包显示成「稳定版」（C7 O-1 附带项 / P-03）。 */
    const stored = await KH.UpdateChannel.get();
    const effective = await KH.UpdateChannel.effective();
    const forcedBeta = effective === 'beta' && stored !== 'beta';
    channelPending = '';
    clearTimeout(channelTimer);
    if (forcedBeta) {
      btn.disabled = true;
      const lockSvg = ico('lock') ||
        '<svg class="kh-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';
      btn.innerHTML = lockSvg + ' 测试版';
      btn.title = '这个包本身就是测试版（manifest 里写着 beta），更新通道固定为测试版，不能切换。';
      return;
    }
    btn.disabled = false;
    const label = effective === 'beta' ? '测试版' : '稳定版';
    const target = effective === 'beta' ? '稳定版' : '测试版';
    btn.innerHTML = ico('channel') + ' ' + label;
    btn.title = '更新通道：' + label + '（只影响你本机）；点一下准备切到' + target + '，再点一下确认；切完再点可切回。';
  }
  if ($('btn-channel')) {
    $('btn-channel').addEventListener('click', async () => {
      const btn = $('btn-channel');
      if (btn.disabled) return;                       // 被强制的测试版包：只读，点了也不动
      const cur = await KH.UpdateChannel.get();
      const next = cur === 'beta' ? 'stable' : 'beta';
      const nextLabel = next === 'beta' ? '测试版' : '稳定版';
      if (channelPending !== next) {                  // 第一次点：只准备，不落盘
        channelPending = next;
        btn.innerHTML = ico('help') + ' 切到' + nextLabel + '？';
        btn.title = '再点一下确认切到' + nextLabel + '（' + (CHANNEL_CONFIRM_MS / 1000) + ' 秒内有效，不点自动取消）';
        clearTimeout(channelTimer);
        channelTimer = setTimeout(() => { renderChannel(); }, CHANNEL_CONFIRM_MS);
        return;
      }
      clearTimeout(channelTimer);
      channelPending = '';
      try {
        await KH.UpdateChannel.set(next);
      } catch (err) {
        /* 写不进就别说"已切到"：否则用户以为通道换了，实际还是老通道（C7 F-1 同族） */
        toast('切换失败：' + ((err && err.message) || '本地存储不可用'), 'error');
        await renderChannel();
        return;
      }
      await renderChannel();
      /* 不再"切完顺带检查更新"：插件入口已经没有线上更新这条路了（2026-10-05 用户口径）。 */
      toast('已切到' + nextLabel + '（再点一下可切回）', 'ok');
    });
  }

  /* 【2.0.8.12 需求·弹窗深链接】设置页的 `goSection()` 早就在，但弹窗只会打开首页 ——
   *  从「关键词数」或「当前站点」点过去，还要自己再找分区。这里统一走一个入口：
   *  带 `#sec-<id>` 打开，设置页 `renderTabs()` 读 hash 直接落到那一节。
   *  走 `chrome.tabs.create` 而不是 `openOptionsPage()`：后者不接受锚点。 */
  function openOptions(section, failText) {
    const url = chrome.runtime.getURL('options/options.html' + (section ? '#sec-' + section : ''));
    try {
      chrome.tabs.create({ url });
      window.close();
    } catch (e) { toast(failText || '打开设置页失败', 'error'); }
  }

  // 帮助：跳到设置页「帮助与隐私」分区（v1 曾出现点击无效，这里保证绑定 + 可测）
  $('btn-help').addEventListener('click', () => openOptions('help', '打开帮助失败'));

  // 两个状态卡片直接深链到对应设置分区；都是原生 button，键盘由浏览器触发 click。
  $('card-keywords').addEventListener('click', () => openOptions('keywords'));
  $('card-site').addEventListener('click', () => openOptions('sites'));

  // 外部变更（background 广播 / 其它弹窗页 / 内容脚本）→ 实时同步
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.globalEnabled) renderGlobalState(changes.globalEnabled.newValue !== false);
    /* siteDisabledMap 是"历史站点级禁用"的存量（用户可能在设置页那份列表里点掉它）：
     * 它不再是我们自己写的键，所以不能直接拿去翻卡片 —— 整卡重算一次，判据仍走内容脚本真值。 */
    if (changes.siteDisabledMap && hostname) {
      const recalc = render();
      recalc.catch(() => { /* 重算失败不影响弹窗可用，下次打开会再算 */ });
    }
    if (changes.focusMode) {
      const recalcFocus = render();
      recalcFocus.catch(() => { /* 同上：下次打开会再算 */ });
    }
    if (changes.keywords) renderKeywordCount(changes.keywords.newValue);
  });

  /* 站点级判定变了（后台 SITE_STATE_SET 的唯一写通道落盘后广播）：整卡重算。
   * storage.onChanged 覆盖"键变了"，这里覆盖"键没变但判定该变"的场景，
   * 两条路都汇到 render() 这一处，弹窗里不再有第二套刷新逻辑。 */
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return false;
    if (msg.type === KH.MSG.SITE_CHANGED && (!msg.host || msg.host === hostname)) {
      const recalc = render();
      recalc.catch(() => { /* 重算失败不影响弹窗可用，下次打开会再算 */ });
    }
    /* 【2.0.23.32 需求⑦】专注态变了（开关 / 专注页 / 临时启用清单）：整卡重算 */
    if (msg.type === KH.MSG.FOCUS_CHANGED) {
      const recalcFocus = render();
      recalcFocus.catch(() => { /* 同上 */ });
    }
    return false;   /* 只监听，不回执 */
  });

  renderChannel();          // 更新通道徽标（稳定版 / 测试版）
  render().catch((err) => {
    console.error('[KH] popup 初始化失败', err);
    renderGlobalUnknown();      // 首屏那句「读取中…」必须收口，否则永远停在那儿（C7 O-4）
    setSiteDisabledView(false, false);
  });
})();
