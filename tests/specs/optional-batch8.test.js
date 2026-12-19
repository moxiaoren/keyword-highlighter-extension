/* tests/specs/optional-batch8.test.js — popup 首屏真实性 + 旧页内编辑器/快速添加退役守卫
 *
 * 2.0.23.14 popup 改版后：
 *   · O-4：首屏不猜全局状态；读到真值后由 renderGlobalState 一次落定，读失败由 renderGlobalUnknown 收口。
 *   · O-5/O-6：独立 popup 编辑器、页内编辑器桥接与「快速添加」整条路径已退役；
 *     此文件改为防回归守卫：旧文件不得复活，popup.html 不得再加载编辑组件。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (s) => String(s)
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const between = (src, a, b, what) => {
  const i = src.indexOf(a);
  const j = src.indexOf(b, i + 1);
  truthy(i >= 0 && j > i, '找不到锚点：' + (what || a));
  return src.slice(i, j);
};

module.exports = async function run() {
  suite('C7 O-4 · popup 首屏不声称任何全局状态');

  const html = read('popup/popup.html');
  const popupJs = read('popup/popup.js');
  const popupCss = read('popup/popup.css');

  await test('★ 首屏状态标题是中性占位，不写死「高亮已开启 / 已暂停」', () => {
    const m = /<h2[^>]*class="kh-pop-status"[^>]*id="global-state"[^>]*>([^<]*)<\/h2>/.exec(html);
    truthy(m, 'popup.html 里找不到 #global-state 的首屏文本');
    truthy(/读取|加载|…/.test(m[1]), '首屏应是中性占位，实际「' + m[1] + '」');
    eq(code(html).indexOf('已开启'), -1, 'popup.html 里不应静态写死「已开启」');
    eq(code(html).indexOf('已暂停'), -1, 'popup.html 里不应静态写死「已暂停」');
  });

  await test('★ 首屏开关是「未就绪」态：disabled + aria-busy，且不带 checked', () => {
    const input = /<input[^>]*id="chk-global"[^>]*>/.exec(html);
    truthy(input, '找不到 #chk-global 的标签');
    truthy(/\bdisabled\b/.test(input[0]), '状态还没读到，开关必须先 disabled');
    falsy(/\bchecked\b/.test(input[0]), '首屏不许带 checked —— 那是"猜"出来的状态');
    const label = /<label[^>]*class="kh-switch"[^>]*>/.exec(html);
    truthy(label, '找不到 .kh-switch 标签');
    truthy(/aria-busy="true"/.test(label[0]), '.kh-switch 首屏要标 aria-busy');
    truthy(/\.kh-switch\[aria-busy="true"\]/.test(code(popupCss)), 'CSS 要有 aria-busy 的"未就绪"外观规则');
  });

  await test('★ renderGlobalState 一帧落实：摘 aria-busy / 解 disabled / 写值+文案', () => {
    const body = code(between(popupJs, 'function renderGlobalState(', '\n  }', 'renderGlobalState'));
    truthy(body.indexOf("removeAttribute('aria-busy')") >= 0, '要摘掉 aria-busy');
    truthy(/chk-global'\)\.disabled = false/.test(body), '要解除 disabled');
    truthy(/checked = !!enabled/.test(body), '要写勾选态');
    truthy(body.indexOf("已开启</span>") >= 0, '要写「已开启」文案');
    truthy(body.indexOf("已暂停</span>") >= 0, '要写「已暂停」文案');
    truthy(body.indexOf('disabled = false') < body.indexOf('checked = !!enabled'), '解 disabled 必须早于写 checked');
  });

  await test('★ 状态读不出来不许猜：renderGlobalUnknown 收口，初始化失败也调用它', () => {
    const unk = code(between(popupJs, 'function renderGlobalUnknown(', '\n  }', 'renderGlobalUnknown'));
    truthy(/setAttribute\('aria-busy', 'true'\)/.test(unk), '读失败要保留"未就绪"外观');
    truthy(/disabled = true/.test(unk), '读失败时开关不可点');
    truthy(unk.indexOf('状态读取失败') >= 0, '标题要直说失败，而不是猜一个状态');
    const boot = code(between(popupJs, 'render().catch(', '});', 'render().catch'));
    truthy(boot.indexOf('renderGlobalUnknown()') >= 0, '初始化失败也要收口首屏的「读取中…」');
  });

  await test('★ 状态文案只有一处真源（popup.js 里「已开启」只许出现一次）', () => {
    const hits = code(popupJs).split('>已开启</span>').length - 1;
    eq(hits, 1, '「已开启」状态文案只许由 renderGlobalState 写一次，实际 ' + hits + ' 处');
    falsy(/全局已开启|全局已暂停/.test(code(popupJs)), '不再保留旧版「全局已开启/已暂停」文案');
  });

  suite('C7 O-5 · 页内编辑器与快速添加路径退役守卫');
  const removed = ['popup/editor.html', 'popup/editor.js', 'src/features/page-editor.js'];

  await test('★ 独立 popup 编辑器与页内编辑器源文件已删除，不得复活', () => {
    for (const f of removed) falsy(fs.existsSync(path.join(ROOT, f)), f + ' 应已删除');
  });

  await test('★ popup.html 不再加载任何关键词编辑组件或页内编辑器', () => {
    for (const f of ['keyword-editor.js', 'page-editor.js', 'popup/editor.js', 'fields.js', 'modal.js']) {
      falsy(html.indexOf(f) >= 0, 'popup.html 不应再引用 ' + f);
    }
  });

  await test('★ popup.js 不再保留快速添加、独立编辑窗口与 EDITOR_OPEN 桥接', () => {
    const js = code(popupJs);
    for (const token of ['openQuickAdd', 'EDITOR_OPEN', 'EDITOR_WIN', 'EDITOR_WIN_W', 'popup/editor.html', '快速添加']) {
      falsy(js.indexOf(token) >= 0, 'popup.js 不应再出现 ' + token);
    }
  });
};
