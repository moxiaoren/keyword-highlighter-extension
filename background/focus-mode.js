/* ============================================================================
 * 专注模式 · 会话状态（2.0.23.32 需求⑦）
 * ----------------------------------------------------------------------------
 * 用户口径：专注模式开启后，**默认只在当前标签页**执行高亮 / 重要笔记悬窗等功能；
 * 其他标签页一律不执行；其他标签页可以在弹窗里**手动临时启用**自己。
 *
 * 状态的归属（刻意的拆分）：
 *   · 开关本身 `focusMode` 是本地持久配置（config.js defaults，可跨重启保留）；
 *   · 「谁是专注页 / 哪些标签页被临时启用」是浏览器会话状态，放 chrome.storage.session
 *     （和 tab-disabled.js 的 disabledTabs 同一层），浏览器关掉即清空，不污染导出备份。
 *     结构：{ owner: number|null, tempOn: { "<tabId>": true } }
 *     - owner=null 且 focusMode 开着（刚开完还没有活动页认领）：所有标签页都算「专注外」，
 *       活动标签页的内容脚本自检（TAB_DISABLED_QUERY）或弹窗询问时再认领成 owner；
 *     - tempOn 只对「专注外」的另一个标签页生效；owner 本身不需要临时票。
 *   · 判定纯函数 stateFor(cfg, state, tabId) 是唯一口径：后台徽标、内容脚本门禁、
 *     弹窗文案都问它，别在别处再写一份 if。
 * ============================================================================ */
(function (root) {
  'use strict';

  const KH = (root.KH = root.KH || {});
  const KEY = 'focusModeState';
  const EMPTY = () => ({ owner: null, tempOn: {} });

  function area() {
    return (typeof chrome !== 'undefined' && chrome.storage) ? chrome.storage.session : null;
  }

  function norm(raw) {
    const s = (raw && typeof raw === 'object') ? raw : {};
    const owner = Number.isFinite(s.owner) ? s.owner : null;
    const tempOn = {};
    if (s.tempOn && typeof s.tempOn === 'object') {
      for (const k of Object.keys(s.tempOn)) if (s.tempOn[k]) tempOn[String(k)] = true;
    }
    return { owner: owner, tempOn: tempOn };
  }

  async function read() {
    const a = area();
    if (!a) return EMPTY();
    try {
      const got = await a.get(KEY);
      return norm(got && got[KEY]);
    } catch (e) {
      return EMPTY();
    }
  }

  async function write(state) {
    const a = area();
    if (!a) return;
    try { await a.set({ [KEY]: norm(state) }); } catch (e) { /* 会话存储不可用：按无专注页处理，不抛给 UI */ }
  }

  function keyOf(tabId) {
    return (tabId === null || tabId === undefined || tabId === '') ? '' : String(tabId);
  }

  /** 判定唯一口径。cfg 可为空（按关闭处理）。返回 { mode, allowed, role }：
   *  mode  专注模式是否开启；
   *  allowed 这个标签页此刻是否允许执行高亮；
   *  role  'off'（模式关）| 'owner'（专注页）| 'temp'（专注外但被临时启用）| 'other'（专注外，不执行）。 */
  function stateFor(cfg, state, tabId) {
    if (!cfg || cfg.focusMode !== true) return { mode: false, allowed: true, role: 'off' };
    const st = norm(state);
    const k = keyOf(tabId);
    if (k && st.owner !== null && String(st.owner) === k) return { mode: true, allowed: true, role: 'owner' };
    if (k && st.tempOn[k]) return { mode: true, allowed: true, role: 'temp' };
    return { mode: true, allowed: false, role: 'other' };
  }

  /** 开启并把当前标签页立为专注页（清空旧临时票）。 */
  async function enable(tabId) {
    const owner = (tabId === null || tabId === undefined) ? null : Number(tabId);
    const st = { owner: Number.isFinite(owner) ? owner : null, tempOn: {} };
    await write(st);
    return st;
  }

  /** 关闭：会话状态整组清空（之后重新开启时以当时活动页为新专注页）。 */
  async function disable() {
    const a = area();
    if (a) { try { await a.remove(KEY); } catch (e) { /* 同上 */ } }
    return EMPTY();
  }

  /** 专注页缺省时由活动标签页认领；已有 owner 不动。返回最新状态。 */
  async function claim(tabId) {
    const k = keyOf(tabId);
    const st = await read();
    if (!k || st.owner !== null) return st;
    const owner = Number(tabId);
    if (!Number.isFinite(owner)) return st;
    st.owner = owner;
    await write(st);
    return st;
  }

  /** 临时启用 / 取消临时启用某个标签页；返回最终是否处于临时启用。 */
  async function setTemp(tabId, on) {
    const k = keyOf(tabId);
    const st = await read();
    if (!k) return false;
    if (on === false) delete st.tempOn[k]; else st.tempOn[k] = true;
    await write(st);
    return !!st.tempOn[k];
  }

  /** 标签页关闭：清掉它的临时票；若它是专注页，owner 置空（由剩下的活动页重新认领）。返回是否变了。 */
  async function clearTab(tabId) {
    const k = keyOf(tabId);
    if (!k) return false;
    const st = await read();
    let changed = false;
    if (st.owner !== null && String(st.owner) === k) { st.owner = null; changed = true; }
    if (st.tempOn[k]) { delete st.tempOn[k]; changed = true; }
    if (changed) await write(st);
    return changed;
  }

  KH.FocusMode = { KEY, read, write, enable, disable, claim, setTemp, clearTab, stateFor };
})(typeof self !== 'undefined' ? self : globalThis);
