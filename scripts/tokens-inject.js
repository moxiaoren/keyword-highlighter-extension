'use strict';
/* ============================================================================
 * scripts/tokens-inject.js · 设计令牌副本生成器（唯一真源 = src/ui/tokens.css）
 * ----------------------------------------------------------------------------
 * 为什么需要它：
 *   options / popup / welcome / editor 四个页面都直接 <link> 引 src/ui/tokens.css，
 *   不需要副本；但 content/content.css（内容脚本样式，注入到被访问页面）无法可靠地
 *   跨源 @import，只能内嵌一份。
 *
 * 于是副本的唯一允许形式就是「由本脚本从 tokens.css 的 @inject 标记块整块复制」：
 *   node scripts/tokens-inject.js --write   # 重新生成（改 tokens.css 后必跑）
 *   node scripts/tokens-inject.js --check   # 校验副本是否与真源逐字一致（meta-check 调用）
 *
 * 历史说明：旧注释写「由 tools/build.js 注入」，该文件从未存在 —— 副本一直是手抄的，
 * 因此漏了 --btn-solid-bg 等 5 个令牌和整个深色主题块。本脚本取代那句空话。
 * ========================================================================= */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src/ui/tokens.css');
const START = '/* @inject:tokens:start */';
const END = '/* @inject:tokens:end */';
const TARGETS = ['content/content.css'];

function readSrc() {
  const text = fs.readFileSync(SRC, 'utf8');
  const i = text.indexOf(START);
  const j = text.indexOf(END);
  if (i < 0 || j < 0 || j < i) throw new Error('src/ui/tokens.css 缺少 @inject:tokens:start/end 标记');
  return text.slice(i, j + END.length);
}

function blockOf(text) {
  const i = text.indexOf(START);
  const j = text.indexOf(END);
  if (i < 0 || j < 0 || j < i) return null;
  return text.slice(i, j + END.length);
}

/** 内容脚本 CSS 引用的 var(--x) 必须在 content.css 自身有定义（注入块）或显式回退。
 *  A-03：只比对注入块会漏掉块外新增的令牌引用；这里把“引用了却既无定义又无回退”直接报出来。 */
function missingVarsInCss(text, extraMissing) {
  const raw = String(text).replace(/\/\*[\s\S]*?\*\//g, '');
  /* 有注入标记时，令牌定义只认标记内的那一块；标记外的定义不会随 content.css 注入。 */
  const block = blockOf(raw);
  const defsText = block == null ? raw : block;
  const defined = new Set();
  for (const m of defsText.matchAll(/(?:^|[;{\n])\s*(--[\w-]+)\s*:/gm)) defined.add(m[1]);
  const missing = new Set();
  for (const m of raw.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)) {
    if (!defined.has(m[1]) && !m[2]) missing.add(m[1]);
  }
  if (Array.isArray(extraMissing)) for (const v of extraMissing) missing.add(v);
  return Array.from(missing);
}

function writeAll() {
  const src = readSrc();
  const done = [];
  for (const rel of TARGETS) {
    const abs = path.join(ROOT, rel);
    const text = fs.readFileSync(abs, 'utf8');
    const cur = blockOf(text);
    if (cur == null) throw new Error(rel + ' 缺少 @inject:tokens 标记，无法定位副本块');
    if (cur === src) { done.push(rel + '（已最新）'); continue; }
    fs.writeFileSync(abs, text.replace(cur, src), 'utf8');
    done.push(rel + '（已更新）');
  }
  return done;
}

function checkAll() {
  const src = readSrc();
  const bad = [];
  for (const rel of TARGETS) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const cur = blockOf(text);
    if (cur == null) { bad.push(rel + '：缺少 @inject:tokens 标记'); continue; }
    if (cur !== src) {
      const a = cur.split('\n'), b = src.split('\n');
      let line = 0;
      while (line < a.length && line < b.length && a[line] === b[line]) line++;
      bad.push(rel + '：副本与 tokens.css 不一致（第 ' + (line + 1) + ' 行起；副本 ' + a.length + ' 行 vs 真源 ' + b.length + ' 行）');
    }
    const missing = missingVarsInCss(text);
    if (missing.length) bad.push(rel + '：引用了未注入且无回退的令牌 ' + missing.join('、'));
  }
  return bad;
}

module.exports = { readSrc, blockOf, missingVarsInCss, checkAll, writeAll, TARGETS };

if (require.main === module) {
  if (process.argv.includes('--write')) {
    console.log(writeAll().map(s => '  · ' + s).join('\n'));
  } else {
    const bad = checkAll();
    if (bad.length) { console.error('设计令牌副本与真源不一致：\n  ' + bad.join('\n  ') + '\n先跑 node scripts/tokens-inject.js --write'); process.exit(1); }
    console.log('设计令牌副本与 src/ui/tokens.css 逐字一致');
  }
}
