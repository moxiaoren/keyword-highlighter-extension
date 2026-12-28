/* ============================================================================
 * src/features/site-rules.js · 站点规则（域名级 + 网址级 + 本地临时禁用）
 * ----------------------------------------------------------------------------
 * 语义**逐条对齐旧版 v1.52.0 `utils.js`**（不得改动判定顺序，否则线上行为会变）：
 *   ⓪ 标签页级临时禁用最优先（【2.0.7.2 需求⑤】只活在本页内存里，见下方 `tabDisabled`）
 *   ① 历史站点级禁用（siteDisabledMap 存量）其次 —— 命中即不高亮
 *      （旧按钮写的就是它；按钮改成标签页级后不再写它，但**存量继续生效** ——
 *        老用户升级不该被静默改变高亮行为，要撤销请到设置页那份「历史站点级禁用」列表里点掉）
 *   ② 网址级规则（scope='url'）先判；命中即按其 type 决定（whitelist=生效 / blacklist=不生效）
 *   ③ 再判域名级规则；命中同上
 *   ④ 一条都没命中：**存在任意白名单则默认不生效，否则默认生效**
 *
 * 统一化改造：旧版这个逻辑与"写 siteDisabledMap"分散在 content.js / service-worker.js /
 * options.js 三处各自实现（且 service-worker 用独立的 setSiteDisabled 包装）。
 * v2 收敛到本模块，三端一律调这里。
 * ========================================================================= */

(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  /* 【2.0.7.2 需求⑤】标签页级临时禁用 —— **只活在这个文档的内存里**：
   *   · 判定本身在 background 侧做（`chrome.storage.session` 只有扩展自己的页面/后台能读，
   *     内容脚本读不到；tabId 也只有 background 从 `sender.tab` 拿得到），
   *     内容脚本只在启动与收到推送时把结论记在这里；
   *   · 为什么不落 local：关了标签页、重启浏览器都该自动消失 —— 落了 local 就退化成
   *     "永久禁用整站"，正好是上一版被投诉的那个行为；
   *   · 为什么判据放在本模块：站点门禁的唯一实现是 `shouldHighlight`（`KH.boot()` 与
   *     `applyConfig()` 两条路径都经它），加在这里两条路径同时生效；分头改两处迟早漏一处。 */
  let tabDisabled = false;
  /* 【2.0.23.32 需求⑦】专注模式的门禁标记（同样只活在本页内存里，由后台判定、内容脚本记录）：
   * focusMode 专注开关是否开启；focusGated 本页是否属于「专注外且未被临时启用」。 */
  let focusMode = false;
  let focusGated = false;
  /* 后台判定的角色：off / owner / temp / other。只有 owner 是「专注标签页」，
   * 临时启用页切走后仍应释放资源；不能因为 allowed=true 就把两者混为一谈。 */
  let focusRole = 'off';

  const SiteRules = {
    /** 本页是否被标签页级临时禁用（内容脚本启动时问 background、以及后台推送变更时写进来） */
    markTabDisabled(on) { tabDisabled = !!on; },
    isTabDisabled() { return tabDisabled; },
    /** 记录专注态：{ mode, allowed, role }（后台 FOCUS_QUERY / TAB_DISABLED_QUERY 的结论）；也兼容直接传布尔 gated */
    markFocus(v) {
      if (v && typeof v === 'object') {
        focusMode = v.mode === true;
        focusGated = focusMode && v.allowed === false;
        const known = v.role === 'off' || v.role === 'owner' || v.role === 'temp' || v.role === 'other';
        focusRole = focusMode
          ? (known ? v.role : (focusGated ? 'other' : 'temp'))
          : 'off';
      } else {
        focusGated = !!v;
        focusMode = focusGated;
        focusRole = focusMode ? 'other' : 'off';
      }
    },
    isFocusGated() { return focusGated; },
    isFocusOwner() { return focusMode && !focusGated && focusRole === 'owner'; },
    focusInfo() { return { mode: focusMode, gated: focusGated, role: focusRole }; },

    /** 单条规则匹配（字段名与存储完全一致，防串位） */
    match(hostname, rule, url) {
      if (!rule || !rule.pattern) return false;
      const type = rule.matchType || 'exact';

      if (rule.scope === 'url') {
        const target = url || '';
        switch (type) {
          case 'prefix': return target.startsWith(rule.pattern);
          case 'regex':
            try { return new RegExp(rule.pattern).test(target); } catch (e) { return false; }
          default: return false;   // 网址级只支持 prefix / regex（与旧版一致）
        }
      }

      switch (type) {
        case 'exact': return hostname === rule.pattern;
        case 'subdomain': return hostname === rule.pattern || hostname.endsWith('.' + rule.pattern);
        case 'prefix': return hostname.startsWith(rule.pattern);
        case 'regex':
          try { return new RegExp(rule.pattern).test(hostname); } catch (e) { return false; }
        default: return false;
      }
    },

    /**
     * 站点门禁判定 —— **全扩展唯一真值表**（内容脚本、设置页徽标、弹窗都调这一个）。
     *
     * 判定顺序写死（与旧版 v1.52.0 逐条对齐，改顺序=线上行为变化）：
     *   ⓪ 本标签页临时禁用（session，内存标记）            → 关
     *   ① 历史站点级禁用 siteDisabledMap[hostname]（local）  → 关
     *   ② 网址级规则（scope:'url'）命中 → 按 rule.type 决定
     *   ③ 域名级规则命中               → 按 rule.type 决定
     *   ④ 一条都没命中 → 存在任意白名单则不生效，否则生效
     *
     * 注意：全局开关（globalEnabled，local）**不在本函数里**——它作用域是"整个扩展"，
     * 由调用方先判（内容脚本 boot 时已提前 return）；塞进来会让本函数同时回答两个问题。
     *
     * @param {string} hostname
     * @param {string} url
     * @param {object} cfg 完整配置
     * @returns {{on:boolean, code:string, reason:string}} code 供 UI 分支，reason 直接给人看
     */
    explain(hostname, url, cfg) {
      const rules = (cfg && cfg.siteRules) || [];
      const disabled = (cfg && cfg.siteDisabledMap) || {};

      /* 标签页级临时禁用：命中即"这个标签页里的任何网址都不走高亮"。
       * 只认内存标记（见文件上部 `tabDisabled`），不读任何存储 —— 内容脚本读不到 session 区。 */
      if (tabDisabled) return { on: false, code: 'tab-disabled', reason: '本标签页已临时禁用' };
      /* 【2.0.23.32 需求⑦】专注模式：非专注页（且未手动临时启用）一律不执行高亮与悬窗 */
      if (focusGated) return { on: false, code: 'focus-off', reason: '专注模式：仅专注页执行（可在弹窗临时启用本标签页）' };

      if (disabled[hostname]) return { on: false, code: 'site-disabled', reason: '此站点已禁用' };

      for (const rule of rules) {
        if (rule.scope === 'url' && this.match(hostname, rule, url)) {
          return rule.type === 'whitelist'
            ? { on: true, code: 'rule-url-allow', reason: '网址规则放行' }
            : { on: false, code: 'rule-url-block', reason: '网址规则拦截' };
        }
      }
      for (const rule of rules) {
        if (rule.scope !== 'url' && this.match(hostname, rule, url)) {
          return rule.type === 'whitelist'
            ? { on: true, code: 'rule-host-allow', reason: '域名规则放行' }
            : { on: false, code: 'rule-host-block', reason: '域名规则拦截' };
        }
      }

      if (rules.some(r => r.type === 'whitelist')) {
        return { on: false, code: 'whitelist-miss', reason: '白名单未包含此站' };
      }
      return { on: true, code: 'default-on', reason: '默认开启' };
    },

    /** 旧签名保留（内容脚本两条路径都在调）：布尔值一律由 explain() 派生，禁止再写第二份判定 */
    shouldHighlight(hostname, url, cfg) {
      return this.explain(hostname, url, cfg).on;
    },

  };

  /* ---------------- 工具栏状态映射表（徽标字 / 底色 / 悬停文案）· 唯一一份 ----------------
   * 【2.0.22 · 用户 m01957】用户口径：本标签页禁用不该点开弹窗才看得出来；**其他禁用原因
   * （黑名单网址、白名单未包含、站点级关闭、全局暂停）也要标明**，而且要统一 ——
   * 不许每个入口各画一套。
   *
   * 所以表在这里，画的地方（background/service-worker.js）只做 `paintOf(code)` 查表，
   * 不许在那边写 `code === 'xxx'` 的分支：加一种门禁只改这张表，不加画法。
   * 颜色用 CSS 颜色名而不是 hex：徽标底色属于浏览器 chrome UI，不参与主题令牌；
   * 用色名也不会被"裸色值"门禁当成样式硬编码。
   */
  const PAINT = {
    /* 正常态：不占位（徽标空、悬停也只说一句本页在做什么） */
    'default-on': { badge: '', color: '', title: '关键词高亮 · 本页高亮中' },
    'rule-url-allow': { badge: '', color: '', title: '关键词高亮 · 网址规则放行' },
    'rule-host-allow': { badge: '', color: '', title: '关键词高亮 · 域名规则放行' },
    /* 关的四种原因：一种一个字，悬停说清"为什么"与"去哪儿恢复" */
    'tab-disabled': { badge: 'OFF', color: 'gray', title: '本标签页已禁用高亮（点插件图标可恢复）' },
    'focus-off': { badge: '专', color: 'slategray', title: '专注模式：仅专注页执行（点插件图标可在弹窗临时启用本标签页）' },
    'site-disabled': { badge: '站', color: 'darkorange', title: '本站已关闭高亮（设置页「站点规则」可恢复）' },
    'rule-url-block': { badge: '黑', color: 'firebrick', title: '本页命中了网址黑名单' },
    'rule-host-block': { badge: '黑', color: 'firebrick', title: '本站命中了域名黑名单' },
    'whitelist-miss': { badge: '白', color: 'steelblue', title: '白名单未包含本站（设置页「站点规则」可加白）' },
    /* 不是"站点规则"的两种：全局暂停由图标表现，非普通网页没有本站概念 */
    'global-off': { badge: '', color: '', title: '全局高亮已暂停（Ctrl+Shift+H 可恢复）' },
    'no-host': { badge: '', color: '', title: '当前页不是普通网页，无法判定站点规则' }
  };
  /** 唯一查表口：未知原因码一律当"关了但说不清原因"，绝不静默成"正常" */
  function paintOf(code) {
    const p = PAINT[String(code == null ? '' : code)];
    return p || { badge: '禁', color: 'gray', title: '本页未高亮（原因未知）' };
  }

  SiteRules.paintOf = paintOf;
  SiteRules.PAINT = PAINT;

  KH.SiteRules = SiteRules;
})();
