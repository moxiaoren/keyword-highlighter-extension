/* tests/specs/storage-envelope.test.js — 【2.0.22 · S4】存储信封：结构版本 / reset 全量 / 主题回写 / 死键
 * ----------------------------------------------------------------------------
 * 锁四件事（docs/audit/2026-12-09-优化方案.md · S4）：
 *   ① 导入端真的读并校验 meta.schemaVersion（此前只写不读，高版本备份被当损坏文件）；
 *   ② reset('样式') 把 GLOBAL_KEYS 五个键**全部**回默认（旧实现只重置 globalEnabled）；
 *   ③ theme 读到坏值会回写修正成 auto（不再每次开页面重猜）；
 *   ④ pageCleanClick / pageFingerprintIntervalMs 这类无 UI 键不再进导出白名单。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** theme.js 用独立沙盒加载：它只依赖 document / window.matchMedia / chrome.storage / KH.Store */
function loadTheme(initialUiTheme) {
  const mem = {};
  if (initialUiTheme !== undefined) mem.uiTheme = initialUiTheme;
  const patched = [];
  const attrs = {};
  const document = {
    documentElement: {
      setAttribute: (k, v) => { attrs[k] = String(v); },
      removeAttribute: (k) => { delete attrs[k]; },
      getAttribute: (k) => (k in attrs ? attrs[k] : null)
    }
  };
  const chrome = {
    storage: {
      local: {
        get: (k, cb) => {
          const out = (typeof k === 'string') ? { [k]: mem[k] } : Object.assign({}, mem);
          if (typeof cb === 'function') { cb(out); return; }
          return Promise.resolve(out);
        }
      }
    }
  };
  const sandbox = {
    console: console,
    chrome: chrome,
    document: document,
    window: { matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) }
  };
  sandbox.self = sandbox;
  sandbox.KH = {
    Store: {
      patch: async (obj) => { patched.push(Object.assign({}, obj)); Object.assign(mem, obj); return obj; }
    }
  };
  sandbox.window.KH = sandbox.KH;
  vm.createContext(sandbox);
  vm.runInContext(read('src/ui/theme.js'), sandbox, { filename: 'src/ui/theme.js' });
  return { KH: sandbox.KH, mem, patched, attrs };
}

module.exports = async function run() {
  const { KH, mem } = require('../bootstrap');
  const S = KH.Store;

  suite('storage · 结构版本（CONF-14）');

  await test('★ schemaVersion 更高 ⇒ 明确拒绝，且一个键都不写', async () => {
    const before = JSON.stringify(mem);
    let err = null;
    try {
      await S.importJSON(JSON.stringify({ keywords: [], meta: { schemaVersion: S.SCHEMA_VERSION + 1 } }));
    } catch (e) { err = e; }
    truthy(err, '必须抛错而不是静默导入');
    truthy(/更新版本/.test(String(err && err.message)), '错误文案要说清是版本更高：' + String(err && err.message));
    truthy(/升级扩展/.test(String(err && err.message)), '要给出下一步：升级扩展');
    eq(JSON.stringify(mem), before, '拒绝路径不得留下半截写入');
  });

  await test('★ schemaVersion 等于 / 低于 / 缺失 ⇒ 照常导入（旧文件不能因缺字段被拒）', async () => {
    const a = await S.importJSON(JSON.stringify({ keywords: [], meta: { schemaVersion: S.SCHEMA_VERSION } }));
    truthy(a && typeof a === 'object', '同版本应可导入');
    const b = await S.importJSON(JSON.stringify({ keywords: [], meta: { schemaVersion: 0 } }));
    truthy(b && typeof b === 'object', '低版本应可导入');
    const c = await S.importJSON(JSON.stringify({ keywords: [] }));
    truthy(c && typeof c === 'object', '没有 meta 的旧文件应可导入');
  });

  await test('★ 迁移链骨架存在且被 importJSON 调用（将来加版本时不用再想起这一步）', () => {
    eq(typeof S.migrate, 'function');
    const src = read('src/platform/storage.js');
    truthy(/this\.migrate\(data\);/.test(src), 'importJSON 必须调用 migrate');
    truthy(/this\.checkSchema\(data\);/.test(src), 'importJSON 必须调用 checkSchema');
  });

  suite('storage · reset 全量（CONF-15）');

  await test('★ reset({styles:true}) 把 GLOBAL_KEYS 五个键全部回默认', async () => {
    const seed = { globalEnabled: false, shadowDOMEnabled: true, suspendInactiveTab: true, policy: true, riskLexicon: ['自定义'] };
    Object.assign(mem, seed);
    await S.reset({ styles: true });
    for (const k of S.GLOBAL_KEYS) {
      eq(JSON.stringify(mem[k]), JSON.stringify(KH.Config.defaults[k]), '全局键 ' + k + ' 必须回默认');
    }
  });

  await test('★ reset 的键清单来自 GLOBAL_KEYS / STYLE_KEYS 常量，不再手写第二份', () => {
    const src = read('src/platform/storage.js');
    truthy(/for \(const k of this\.GLOBAL_KEYS\)/.test(src), 'reset 要循环 GLOBAL_KEYS');
    falsy(/setObj\.globalEnabled = KH\.Config\.defaults\.globalEnabled;/.test(src), '旧的单键写法已删除');
  });

  suite('storage · 导出白名单不含无 UI 的死键（DUP-10）');

  await test('★ pageCleanClick 不在 STYLE_KEYS，也不出现在导出的 styles 里', () => {
    falsy(S.STYLE_KEYS.indexOf('pageCleanClick') >= 0, 'STYLE_KEYS 不得含 pageCleanClick');
    const out = JSON.parse(S.exportJSON({ styles: true }, { pageCleanClick: false, highlightStyle: { color: 'red' } }));
    truthy(out.styles, '样式块仍应导出');
    falsy('pageCleanClick' in out.styles, '导出文件里不得出现该键');
  });

  await test('★ pageFingerprintIntervalMs 是内部常量，不进导出', () => {
    falsy(S.STYLE_KEYS.indexOf('pageFingerprintIntervalMs') >= 0);
    falsy(S.GLOBAL_KEYS.indexOf('pageFingerprintIntervalMs') >= 0);
    const out = JSON.parse(S.exportJSON({ styles: true }, { pageFingerprintIntervalMs: 999 }));
    falsy(out.styles && 'pageFingerprintIntervalMs' in out.styles, '导出不得带它');
  });

  suite('theme · 坏值回写（CONF-04 残留）');

  await test('★ 存储里的主题是坏值 ⇒ 本帧按 auto 渲染，并把 auto 回写进存储', async () => {
    const t = loadTheme('DarkMode');
    await t.KH.ui.theme.boot();
    eq(t.attrs['data-kh-theme-mode'], 'auto', '渲染层必须落到 auto');
    eq(t.mem.uiTheme, 'auto', '存储里的坏值要被修正');
    eq(t.patched.length, 1, '只回写一次');
    eq(t.patched[0].uiTheme, 'auto');
  });

  await test('★ 合法主题不回写（dark 原样保留，不被强行改回 auto）', async () => {
    const t = loadTheme('dark');
    await t.KH.ui.theme.boot();
    eq(t.attrs['data-kh-theme'], 'dark');
    eq(t.mem.uiTheme, 'dark');
    eq(t.patched.length, 0, '合法值不该触发回写');
  });

  await test('★ 从未设置过主题（缺键）按 auto 渲染，且不算坏值、不回写', async () => {
    const t = loadTheme(undefined);
    await t.KH.ui.theme.boot();
    eq(t.attrs['data-kh-theme-mode'], 'auto');
    eq(t.patched.length, 0);
  });
};
