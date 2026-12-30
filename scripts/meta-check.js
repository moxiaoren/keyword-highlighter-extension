/* scripts/meta-check.js — 交付前静态一致性自检（红灯 = 禁止交付）
 *
 * 为什么需要它（而不是"靠人记住"）：
 *   这次重构的每一条返工，追根到底都不是"手滑"，而是**某条约定只存在于文档和记忆里**：
 *     · 高亮路径被写回 splitText + 包 span（v2.0.0 / v2c 的翻页残留原点）
 *     · observer 漏 characterData（原地改 nodeValue 收不到 → 高亮残留）
 *     · 用"移除/新增内容形态"判定自身写入（误杀 td.textContent=新值 → 不重建）
 *     · 清理出现第二个出口（缓存漏清 → el-table 复用 td 后永不恢复）
 *     · 数值默认值用 `||` 把显式 0 吞掉（测试注入 0 失效 → 假绿）
 *     · 版本号在别处又写一遍（meta-check 自己都得跟着改）
 *   所以把这些约定做成**机械红灯**：谁再写回去，`node scripts/meta-check.js` 直接红。
 *
 * 用法：node scripts/meta-check.js
 * 退出码：0 = 绿灯；1 = 有错误（禁止交付）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const errors = [];
const warnings = [];
const passes = [];

function rel2abs(rel) { return path.join(root, rel); }
function read(rel) { return fs.readFileSync(rel2abs(rel), 'utf8'); }
function exists(rel) { return fs.existsSync(rel2abs(rel)); }

/** 收集工程内所有文件（相对路径，正斜杠）
 * 【为什么整目录跳过 vendor/】那里是**第三方原样引入**的代码（OCR 引擎 tesseract.js 及其
 * wasm 胶水，见 vendor/README.md）：它自带版本号、自带 DOM 操作实现，拿我们的红线（版本单一
 * 真源 / 不得 createElement('span') / 不得 splitText 等）去卡它只会产生假红灯，
 * 而这些红线约束的是**我们写的代码**。交付包里 vendor/ 仍然照发（体积与来源有记录）。 */
function walk(dir, filter, out) {
  out = out || [];
  const abs = rel2abs(dir);
  if (!fs.existsSync(abs)) return out;
  for (const name of fs.readdirSync(abs)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist' || name === 'vendor') continue;
    /* e2e/ 是装置不是交付物（package.js 的 EXCLUDE_DIRS 里也有它）：真机跑完会在
     * e2e/_profiles 下留一份浏览器 profile，里面有第三方扩展的 ES module 包与临时清单，
     * 拿「版本号字面量 / 语法检查」去扫它们只会几百条假红（2026-11-03 实测踩到）。
     * 装置自身的断言由 `node e2e/run.js` 负责，不归这里管。 */
    if (dir === '.' && name === 'e2e') continue;
    const rel = dir === '.' ? name : dir + '/' + name;
    const st = fs.statSync(rel2abs(rel));
    if (st.isDirectory()) walk(rel, filter, out);
    else if (!filter || filter(rel)) out.push(rel);
  }
  return out;
}

/** 该行是否是"有效代码"（整行注释不算），返回去掉行尾注释后的代码 */
function codeOf(line) {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return null;
  const code = line.replace(/\s\/\/.*$/, '');
  // 块注释起止同一行的情况（/* ... */）也去掉
  return code.replace(/\/\*[\s\S]*?\*\//g, '');
}

function ok(name) { passes.push(name); }
function bad(name, detail) { errors.push(name + (detail ? '\n      ' + detail : '')); }
function warn(name, detail) { warnings.push(name + (detail ? '\n      ' + detail : '')); }

/** 在若干文件里按行找 pattern，返回 "file:line  code" 列表 */
function findIn(files, pattern, opts) {
  const o = opts || {};
  const hits = [];
  for (const rel of files) {
    const lines = read(rel).split(/\r?\n/);
    lines.forEach((line, i) => {
      const code = o.raw ? line : codeOf(line);
      if (code == null) return;
      if (pattern.test(code)) hits.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 120));
      pattern.lastIndex = 0;
    });
  }
  return hits;
}

const JS_ALL = walk('.', r => r.endsWith('.js') && !r.startsWith('scripts/'));
/* `src/ui/changelog.js` 是**纯文案表**（一条条字符串，没有任何代码路径），
 * 但它会被下面那些"代码模式"红线扫到 —— 实测踩过一次：更新日志里为了说明历史，写了一句
 * `e.target.closest("[data-kh-highlighted]")`（描述 v1.52 的旧判据），
 * 于是"交互定位不得用 closest('.kh-*') 反查"这条红线**误报**，把可交付的包卡住了。
 * 文档里提到某个写法 ≠ 代码里用了它，所以把它从"运行时代码"集合里摘出去。 */
const JS_SRC = walk('src', r => r.endsWith('.js') && !/^src\/ui\/changelog\.js$/.test(r));
const JS_RUNTIME = JS_SRC.concat(walk('content', r => r.endsWith('.js')));

let manifest = null;
try { manifest = JSON.parse(read('manifest.json')); }
catch (err) { bad('manifest.json 解析失败', String(err.message)); }

/* ============================================================ 1. 版本单一真源 */

if (manifest) {
  // 版本号字面量的合法归属只有 manifest 与 changelog；
  // 占位版本 '0.0.0' 是"读不到 manifest 时的降级返回值"，不是第二真源，放行。
  const VERSION_ALLOWED = new Set(['manifest.json', 'src/ui/changelog.js']);
  const VERSION_LITERAL = /['"](\d+\.\d+\.\d+)['"]/g;
  const offenders = [];
  for (const rel of walk('.', r => /\.(js|html|css)$/.test(r))) {
    if (VERSION_ALLOWED.has(rel)) continue;
    // tests/ 里刻意模拟 manifest 版本（垫片 getManifest 返回值），不算第二真源
    if (rel.indexOf('tests/') === 0) continue;
    read(rel).split(/\r?\n/).forEach((line, i) => {
      let m;
      VERSION_LITERAL.lastIndex = 0;
      while ((m = VERSION_LITERAL.exec(line)) !== null) {
        if (m[1] === '0.0.0') continue;                 // 降级占位，不是版本声明
        offenders.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 120));
      }
    });
  }
  /* README 里**不许手抄「当前版本」**（票 #49）：当前版本唯一真源是 manifest 与四份清单，
   * 主页上的下载链接也是按清单现算的。手抄一份的下场就是 2.0.2.6 那次 —— 发到 2.0.2.8 之后
   * README 还写着「当前 2.0.2.6」，下载链接指向旧包。历史条目里「（v1.99.99.22）」这种**带 v
   * 前缀的回顾**不算声明当前版本，所以只盯「当前 + 版本号」这个组合。 */
  const curClaims = [];
  read('README.md').split(/\r?\n/).forEach((line, i) => {
    const re = /当前[^。\n]{0,12}?(\d+\.\d+\.\d+(?:\.\d+)?)/g;
    let cm;
    while ((cm = re.exec(line)) !== null) curClaims.push('README.md:' + (i + 1) + '  ' + line.trim().slice(0, 120));
  });
  if (offenders.length) bad('出现版本号字面量（版本唯一真源是 manifest.json）', offenders.join('\n      '));
  if (curClaims.length) bad('README 手抄了「当前版本」（当前版本只认清单：update-beta.xml / latest-beta.json）', curClaims.join('\n      '));
  if (!offenders.length && !curClaims.length) ok('除 manifest / changelog 外无版本号字面量（0.0.0 降级占位已放行），README 也没手抄当前版本');

  // changelog 最新版本必须等于 manifest.version（changelog 里写作 'v2.x.y'，manifest 不带 v）
  try {
    const cl = read('src/ui/changelog.js');
    const m = /version:\s*['"]v?(\d+(?:\.\d+){1,3})['"]/.exec(cl);   // 2~4 段：测试版是四段号（1.99.99.1）
    if (!m) warn('无法从 src/ui/changelog.js 解析出最新版本号，跳过一致性比对');
    else if (m[1] !== manifest.version) bad('changelog 最新版本与 manifest.version 不一致', m[1] + ' vs ' + manifest.version);
    else ok('版本一致：v' + manifest.version);
  } catch (err) { warn('changelog 校验跳过：' + err.message); }
}

/* ============================================ 2. 最高优先级铁律：高亮不改 DOM */

const SPLIT_PATTERNS = [
  { re: /\.splitText\s*\(/, desc: 'splitText（把文本节点摘成孤儿 → 翻页残留/新内容进不来）' },
  { re: /\.surroundContents\s*\(/, desc: 'surroundContents（等价于包 span）' },
  { re: /document\.createElement\(\s*['"]span['"]\s*\)/, desc: "createElement('span')（高亮必须用 CSS.highlights，不得造节点）" }
];
const splitHits = [];
for (const p of SPLIT_PATTERNS) {
  splitHits.push.apply(splitHits, findIn(JS_RUNTIME, p.re).map(h => '[' + p.desc + '] ' + h));
}
if (splitHits.length) {
  bad('高亮路径必须"纯视觉、绝不改 DOM"：发现拆/包文本节点的代码', splitHits.join('\n      '));
} else {
  ok('无 splitText / surroundContents / 造 span 的高亮实现（高亮纯视觉成立）');
}

/* ============ 2b. 多命中正则必须带 g（否则只命中第一个分支 / 死循环） ============ */

/**
 * 为什么单列一条红线：
 *   扫描/组合词的核心循环是 `while ((m = re.exec(text)) !== null)`，它靠 `lastIndex` 推进。
 *   正则**缺 `g`** 时 `exec` 每次都返回同一个首个匹配 → 轻则只命中第一个词
 *   （实测：全词 + 正则 `BUG|FEATURE` 只命中 BUG、FEATURE 永远漏，K7），重则 `while` 死循环。
 *   曾经为了躲"lastIndex 状态污染"把 `g` 去掉，把多命中能力整个打掉 —— 这条红线就是那次事故的护栏。
 */
// ① 构造正则的地方必须带 g
const BUILD_PATTERN_FILE = 'src/core/compiler.js';
const bpHits = findIn([BUILD_PATTERN_FILE], /let jsFlags = ['"]{2}\s*;/);
if (bpHits.length) {
  bad('buildPattern 的初始 flags 不能为空（必须含 g，否则多命中遍历只拿到第一个匹配）', bpHits.join('\n      '));
} else if (!/let jsFlags = 'g'/.test(read(BUILD_PATTERN_FILE))) {
  warn('未能在 buildPattern 里识别到 `let jsFlags = \'g\'`，请人工确认多命中前提仍在');
} else {
  ok('buildPattern 初始 flags 含 g（多命中遍历前提成立）');
}

// ② 遍历点必须做 `g` 兜底：出现 `new RegExp(x.pattern.source, x.pattern.flags)` 且同文件有 exec 循环
const TO_LOOP_FILES = ['src/core/scanner.js', 'src/features/combo/combo.js'];
const risky = [];
for (const rel of TO_LOOP_FILES) {
  if (!exists(rel)) continue;
  const src = read(rel);
  const hasLoop = /while\s*\(\(m\s*=\s*\w+\.exec\(/.test(src);
  const hasGuard = /flags\.indexOf\(['"]g['"]\)\s*>=\s*0/.test(src);
  if (hasLoop && !hasGuard) risky.push(rel + '（有 exec 循环但没有 `g` 兜底）');
}
if (risky.length) {
  bad('多命中遍历点必须对 flags 做 `g` 兜底', risky.join('\n      '));
} else {
  ok('多命中遍历点均有 `g` 兜底（scanner / combo）');
}

/* ============ 2c. exec 多命中循环不得依赖 `!re.global` 早退 ============ */

// `if (!re.global) break;` 会让"缺 g"从死循环变成**静默只命中第一个**，更难发现；
// 现在统一用 g 兜底，就不该再需要这种早退。
const earlyBreak = findIn(TO_LOOP_FILES, /if\s*\(!re\.global\)\s*break/);
if (earlyBreak.length) {
  bad('exec 多命中循环不得用 `if (!re.global) break` 掩盖缺 g（应改为确保 g 并遍历全部）', earlyBreak.join('\n      '));
} else {
  ok('exec 多命中循环无 `!re.global` 早退');
}

/* ============================ 3. CSS.highlights.set 只能出现在渲染层一个文件 ============================ */

const HL_SET_ALLOWED = ['src/core/renderer.js'];
const hlSetHits = findIn(JS_RUNTIME, /CSS\.highlights\.(set|delete)\s*\(/)
  .filter(h => !HL_SET_ALLOWED.some(a => h.startsWith(a)));
if (hlSetHits.length) {
  bad('CSS.highlights 的写入只允许出现在 ' + HL_SET_ALLOWED.join(', ') + '（渲染唯一实现）', hlSetHits.join('\n      '));
} else {
  ok('CSS.highlights 写入单源（' + HL_SET_ALLOWED.join(', ') + '）');
}

/* ============================ 3b. 默认文字色不得无条件覆盖网页原色 ============================ */
/* 用户实测场景：网页里本来标红的字，被命中后变成黑色。
 * 根因是 `::highlight` 规则里无条件写 `color`。现在只允许两种写法：
 *   · variant='auto' → **不写 color**（保留原网页文字色）
 *   · variant='fix'  → 写兜底色（原色与底色分不开时，保证看得见）
 *   · 显式字色（关键词/分组设过）→ 照旧强制
 * 这条红线钉住的是"整个渲染层不许再回到无条件写 color 的写法"。 */
if (exists('src/core/renderer.js')) {
  const R = read('src/core/renderer.js');
  /* auto 分支必须产出**空**颜色（＝规则里不写 color）。第一次写的判据只检查了
   * 旧的"无条件拼接"写法，反向验证时把 `color = ''` 改成 `color = style.textColor`
   * 它居然还是绿的 —— 红线太窄。收紧成"分支里必须赋空值"。
   * 注意：真正权威的护栏是 e2e 的行为用例（红字命中后仍落在不带 color 的组），
   * 这条静态检查只做早期预警。 */
  const autoEmpty = /variant\s*===\s*'auto'[\s\S]{0,80}?color\s*=\s*''/.test(R);
  const hasPercept = /MIN_DELTA_E/.test(R) && /readableOn/.test(R);
  const uncond = /::highlight\([^)]*\)\{background-color:'\s*\+\s*style\.bgColor\s*\+\s*';color:/.test(R);
  if (!autoEmpty) bad('renderer 的 auto 分支必须让 color 为空（保留原网页文字色），否则会把网页标红的字刷成黑字');
  else if (!hasPercept) bad('renderer 缺少感知判据（readableOn / MIN_DELTA_E）—— 决定何时该兜底');
  else if (uncond) bad('renderer 仍在无条件写 color（会把网页标红的字刷成黑字）');
  else ok('默认文字色不覆盖网页原色（auto 保留 / fix 兜底，判据 ΔE）');
}

/* ============================ 3c. 跨节点命中：只产出真正跨节点的 ============================ */
/* 用户实测要求：`审核(黑)<span red>不通过</span>` 应当命中「审核不通过」，且两段各自保留颜色。
 * 实现是新增的 `inline-run-regex` 探针（把相邻行内文本节点拼成 run 再匹配）。
 * 红线盯两件事：
 *   ① 探针必须存在（否则"被元素拆开的词"又回到不命中）；
 *   ② **必须跳过单节点命中**（`segs.length < 2` → continue）—— 否则单节点部分会与 node-regex
 *      在同位置双命中，统计与备注重复计数。 */
if (exists('src/core/scanner.js')) {
  const S = read('src/core/scanner.js');
  if (!/inline-run-regex/.test(S)) bad('scanner 缺少跨节点（inline run）探针 —— 被元素拆开的词会不命中');
  else if (!/segs\.length\s*<\s*2[\s\S]{0,60}continue/.test(S)) {
    bad('跨节点探针必须跳过"实际没跨节点"的命中（否则与 node-regex 重复命中/重复计数）');
  } else ok('跨节点命中：仅产出真正跨节点的命中（与单节点探针不重复）');
}

/* ============ 3d. 匹配口径单源（普通词 / 组合词 必须走同一个入口） ============ */
/* 用户口径（2026-09）："组合词只是在核心词上加一个定位的限制。处理逻辑应该统一，
 * 不要反复出现普通词能实现、组合词不行的问题，反之亦然。"
 *
 * 实测事故（v1.99.99.8 修的）：组合词 Probe 自己逐文本节点跑核心词正则，而普通词走的是内核
 * 的跨节点 run 扫描 → 页面把一个词拆成 `<span>来遇</span>见你` 时，普通规则亮、组合规则不亮。
 * 光靠"记得改两边"守不住，所以钉两条静态红线：
 *   ① `src/features/combo/combo.js` 不得自建正则/自建遍历 —— 匹配一律走内核 `util.matchKeyword`
 *      （`new RegExp(` 出现在这里 = 又开了一套匹配实现）；
 *   ② `src/features/combo/cells.js` 不得自建文本节点过滤器（`createTreeWalker` / 自己抄一份
 *      SKIP_TAGS）—— 必须委托内核 `Scanner.util.textNodesIn`，否则"组合词能扫到的文本"
 *      会和普通词不一致。 */
{
  const comboFile = 'src/features/combo/combo.js';
  const cellsFile = 'src/features/combo/cells.js';
  const combo = exists(comboFile) ? read(comboFile) : '';
  const cells = exists(cellsFile) ? read(cellsFile) : '';
  /* A-06：先剥注释/字符串/正则字面量，只对真实代码判定，避免注释假绿或举例假红。 */
  const issues = require('./combo-redlines').analyzeComboSources(combo, cells);
  if (issues.length) {
    bad('普通词与组合词必须共用同一套匹配实现（组合词只是多一个"定位在哪个格子"的限制）', issues.join('\n      '));
  } else {
    ok('匹配口径单源（组合词经内核 util.matchKeyword，不做第二套遍历/过滤）');
  }
}

/* ============ 3e. 后台模块必须挂到 self（service worker 里没有 window） ============ */
/* 实测事故：重写 update-checker 时只写了 window.UpdateChecker —— service worker 里没有 window，
 * 于是 self.UpdateChecker 为 undefined，popup 点「检查更新」永远显示"失败"（用户报的 bug）。
 * 这类"模块没挂上"的错在单测里发现不了（单测直接 require 模块），必须静态兜住。
 * 【2026-10-05】update-checker.js 已随"插件入口取消线上更新"删除；此处改盯仍然存在的后台模块
 * `background/ocr.js`（同一类风险：它必须挂 self.OcrHost，否则 service-worker 里的 OCR 路由取不到它）。 */
if (exists('background/ocr.js')) {
  const OCR = read('background/ocr.js');
  /* 必须是 **非 window** 的挂载（G. / self.）—— 只查子串的话 window.OcrHost 也能蒙混过关 ✗ */
  const assignsNonWindow = /(^|[^.\w])(G|self)\.OcrHost\s*=\s*(\{|OcrHost)/.test(OCR);
  if (!assignsNonWindow) {
    bad('background/ocr.js 必须把 OcrHost 挂到 self（service worker 里没有 window，否则后台取不到它）');
  } else ok('后台模块挂到 self（service worker 可用）');
}


/* ==================== 3d. 交付包不得含私钥/发布目录（安全红线） ==================== */
/* 实测事故：发布脚本在仓库根建 release/ 并放了 key.pem，打包时整包体积翻倍、**私钥被打进分发包**。
 * 这类事故靠记性防不住，必须由代码兜死 —— 这里静态盯住"排除清单里必须有 release 与密钥后缀"。 */
if (exists('scripts/package.js')) {
  const PK = read('scripts/package.js');
  /* 【P4/2026-12-09】打包从“排除清单”翻成**白名单**后，判据也跟着翻：
   * 不再是“排除清单里要有 release”，而是“INCLUDE_DIRS 必须存在，且里面不许出现发布/装置目录”。 */
  const incRaw = (/const INCLUDE_DIRS\s*=\s*\[([^\]]*)\]/.exec(PK) || [])[1] || '';
  const hasWhite = incRaw.length > 0;
  const leak = /'(release|dist|e2e|tests|scripts|node_modules|\.git)'/.test(incRaw);
  const noRelease = hasWhite && !leak;
  /* 用**朴素子串**判断，不套正则 —— 嵌套正则的转义本身就是新的出错点（第一版就写错了 ✗） */
  const noKey = PK.indexOf('EXCLUDE_KEY_RE') >= 0 && PK.indexOf('pem') >= 0 && PK.indexOf('crx') >= 0;
  if (!noRelease) bad('交付包白名单缺 release/ 或把发布/装置目录列进了 INCLUDE_DIRS —— 发布产物（含签名私钥）会被打进交付包');
  else if (!noKey) bad('打包缺少"密钥/证书/已签名包一律排除"的兜底规则');
  else ok('交付包按白名单打包（release/ 天然不在白名单）且密钥文件一律排除');
}

/* ============================== 4. 交互定位不得回退到 DOM 反查 ============================== */

const CLOSEST_HITS = findIn(JS_RUNTIME, /closest\s*\(\s*['"][^'"]*kh-[^'"]*['"]/);
if (CLOSEST_HITS.length) {
  bad("交互定位不得用 closest('.kh-*') 反查（命中只存在于注册表，必须走坐标定位）", CLOSEST_HITS.join('\n      '));
} else {
  ok('交互定位无 DOM 反查（closest 反查命中）');
}

if (!/caretPositionFromPoint|caretRangeFromPoint/.test(read('src/core/index.js'))) {
  bad('src/core/index.js 缺少坐标定位（caretPositionFromPoint / caretRangeFromPoint）');
} else {
  ok('坐标定位存在（caretPositionFromPoint → caretRangeFromPoint → 几何兜底）');
}

/* ============================ 5. MutationObserver 必须含 characterData ============================ */

const obsSrc = read('src/core/scheduler.js');
// 允许对象跨行（多行声明），所以按"从 _observerOptions 到其后第一个 }"取块
const obsIdx = obsSrc.indexOf('_observerOptions');
const scannerOpts = obsIdx < 0 ? null : [null, obsSrc.slice(obsIdx, obsSrc.indexOf('}', obsIdx) + 1)];
if (!scannerOpts) {
  bad('src/core/scheduler.js 找不到 _observerOptions（observer 配置单源）');
} else if (!/characterData\s*:\s*true/.test(scannerOpts[1])) {
  bad('MutationObserver 必须带 characterData:true（原地改 nodeValue 不发 childList，漏配 → 高亮残留）',
    scannerOpts[1].trim());
} else {
  ok('MutationObserver 含 characterData:true');
}

// 禁止"用 mutation 形态判定自身写入"的写法
const SHAPE_FILTER = findIn(['src/core/scheduler.js'],
  /removedAllOurs|addedAllText|removedNodes\.every|addedNodes\.every/);
if (SHAPE_FILTER.length) {
  bad('禁止用"移除/新增内容形态"判定自身写入（会把 td.textContent=新值 误杀 → 不重建）', SHAPE_FILTER.join('\n      '));
} else {
  ok('未使用 mutation 形态过滤（自身写入只靠重建抑制窗口 + data-kh-ext-ui 显式标记）');
}

/* ============================ 6. 数值默认值不得用 || 吞掉显式 0 ============================ */

/**
 * 只针对**来自配置的数值项**。判据是"右侧默认值看起来像个毫秒数"（>=100 的整数），
 * 这样 `imgSize || ''`（空串语义，0 不是合法配置）不会被误报，
 * 而 `pageRebuildGapMs || 2000`（把显式 0 吞掉）一定被抓。
 */
const FALSY_ZERO_KEYS = [
  'pageRebuildSilentMs', 'pageRebuildGapMs', 'pageFingerprintIntervalMs'
];
const falsyHits = [];
for (const rel of JS_RUNTIME) {
  read(rel).split(/\r?\n/).forEach((line, i) => {
    const code = codeOf(line);
    if (!code) return;
    for (const k of FALSY_ZERO_KEYS) {
      const re = new RegExp('\\.' + k + '\\s*\\|\\|\\s*(\\d+)');
      const m = re.exec(code);
      if (m && parseInt(m[1], 10) >= 100) {
        falsyHits.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 120));
      }
    }
  });
}
if (falsyHits.length) {
  bad('数值配置必须用 `!= null` 取默认值，不能用 `||`（会把显式 0 吞成默认值 → 测试注入失效）',
    falsyHits.join('\n      '));
} else {
  ok('数值配置未用 || 吞 0');
}

/* ============================ 7. 清理只有一个出口 ============================ */

// 除 rebuilder 外，不得直接调用 Renderer.clear()
const clearHits = findIn(JS_RUNTIME, /KH\.Renderer\.clear\s*\(/)
  .filter(h => !h.startsWith('src/core/rebuilder.js'));
if (clearHits.length) {
  bad('视觉清理只能经 Rebuilder.clear（唯一出口）；禁止直接调 Renderer.clear', clearHits.join('\n      '));
} else {
  ok('视觉清理单源（Rebuilder.clear）');
}

// 命中表只能由 registry 自身与门面 index.js 写
const registryAddHits = findIn(JS_RUNTIME, /KH\.registry\.add\s*\(/)
  .filter(h => !h.startsWith('src/core/index.js'));
if (registryAddHits.length) {
  bad('命中注册表只允许门面（src/core/index.js）写入；feature 不得自行登记命中', registryAddHits.join('\n      '));
} else {
  ok('命中注册表写入单源（src/core/index.js）');
}

/* ============================ 8. 废弃配置键不得重新出现 ============================ */

const DEPRECATED = [
  'noteFormat', 'comboFlipped', 'defaultBorderColor', 'defaultBorderWidth', 'defaultBorderRadius'
];
const depHits = [];
for (const rel of JS_RUNTIME) {
  read(rel).split(/\r?\n/).forEach((line, i) => {
    const code = codeOf(line);
    if (!code) return;
    for (const k of DEPRECATED) {
      // 只在"写入 config"的位置算命中：`k: value` 形式；config.js 的 DEPRECATED_KEYS 声明处放行
      if (rel === 'src/core/config.js') continue;
      if (new RegExp('\\b' + k + '\\s*:').test(code)) depHits.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 120));
    }
  });
}
if (depHits.length) {
  bad('已废弃的配置键不得再写入/声明（见 策划案 §6 ✚定稿）', depHits.join('\n      '));
} else {
  ok('无废弃配置键回流');
}

/* ============================ 9. 禁止"组合词左右翻转"迁移 ============================ */

const swapHits = findIn(JS_RUNTIME, /_ensureComboMigrated|comboFlipped\s*\)|_flipped\s*=\s*true/);
if (swapHits.length) {
  bad('不得重新实现组合词左右翻转迁移（v1.8.4 已闭环；二次翻转会翻坏已正确的词）', swapHits.join('\n      '));
} else {
  ok('无组合词翻转迁移（存量数据只宽容读取、不改写）');
}

/* ============================ 10. manifest 完整性 ============================ */

if (manifest) {
  const required = ['manifest_version', 'name', 'version', 'description', 'default_locale',
    'icons', 'action', 'options_page', 'background', 'content_scripts', 'permissions',
    'host_permissions', 'commands', 'update_url'];
  const missing = required.filter(k => manifest[k] === undefined);
  if (missing.length) bad('manifest 缺少必需键：' + missing.join(', '));
  else ok('manifest 必需键齐全');

  // 引用的文件都存在
  const refs = [];
  if (manifest.background) refs.push(manifest.background.service_worker);
  if (manifest.options_page) refs.push(manifest.options_page);
  if (manifest.action && manifest.action.default_popup) refs.push(manifest.action.default_popup);
  Object.values(manifest.icons || {}).forEach(v => refs.push(v));
  (manifest.content_scripts || []).forEach(cs => {
    (cs.js || []).forEach(f => refs.push(f));
    (cs.css || []).forEach(f => refs.push(f));
  });
  const badRefs = refs.filter(r => r && !exists(r));
  if (badRefs.length) bad('manifest 引用了不存在的文件', badRefs.join('\n      '));
  else ok('manifest 引用的资源都存在（' + refs.length + ' 项）');

  // content_scripts 里声明的每个 js 都要在仓库里，且顺序必须让依赖先加载
  const csJs = (manifest.content_scripts && manifest.content_scripts[0] && manifest.content_scripts[0].js) || [];
  const ORDER_RULES = [
    ['src/core/protocol.js', 'src/core/config.js'],
    ['src/core/config.js', 'src/core/registry.js'],
    ['src/core/registry.js', 'src/core/index.js'],
    ['src/core/index.js', 'src/features/site-rules.js'],
    ['src/features/combo/cells.js', 'src/features/combo/combo.js'],
    ['src/features/combo/combo.js', 'src/features/fetch.js'],
    ['src/ui/ocr-copy.js', 'src/features/important-note.js'],
    ['src/features/fetch.js', 'src/features/important-note.js'],
    ['src/features/img-ocr.js', 'src/features/important-note.js'],
    ['src/platform/markdown.js', 'src/features/important-note.js'],
    ['src/features/important-note.js', 'content/content.js']
  ];
  const orderBad = [];
  for (const pair of ORDER_RULES) {
    const a = csJs.indexOf(pair[0]);
    const b = csJs.indexOf(pair[1]);
    if (a < 0 || b < 0) { orderBad.push('清单缺少 ' + (a < 0 ? pair[0] : pair[1])); continue; }
    if (a > b) orderBad.push(pair[0] + ' 必须在 ' + pair[1] + ' 之前');
  }
  if (orderBad.length) bad('content_scripts 加载顺序不满足依赖', orderBad.join('\n      '));
  else ok('content_scripts 加载顺序满足依赖');

  // 权限使用情况
  const allRuntime = JS_RUNTIME.concat(walk('background', r => r.endsWith('.js'))).map(read).join('\n');
  (manifest.permissions || []).forEach(p => {
    const used = p === 'storage' ? /chrome\.storage/.test(allRuntime)
      : p === 'alarms' ? /chrome\.alarms/.test(allRuntime)
        : true;
    if (!used) warn('声明了但没用到权限：' + p);
  });
  if ((manifest.permissions || []).indexOf('storage') < 0) bad('缺少 storage 权限');
} else {
  bad('缺少 manifest.json');
}

/* ============ 10b. 交付目录不得含 `_` 开头的路径（Chromium 加载前提） ============
 * Chrome / Edge / 华为浏览器（都是 Chromium 系）加载未打包扩展时**拒绝**任何以 `_` 开头的
 * 文件或目录名，只有 Chrome 自己保留的 `_locales` / `_metadata` 例外。
 * 用户实测踩到过：把工作区根目录（含 `_audit` / `_stage` / `_e2e` / `_tools`）当扩展目录选进去，
 * 直接报 "Cannot load extension with file or directory name _audit"。
 * 这条守的是**交付目录自身**：工程里一旦长出 `_dump/` 或 `_tmp.js`，出包即红灯
 * （package.js 现在按白名单打包，`_` 路径本来就不会进包；这里是在**源头**再兜一道）。
 */
/* e2e（2026-11-01 入仓）与 tests/scripts 一样不进交付包（package.js 的 INCLUDE_DIRS 白名单里没有它），
 * 所以它跑出来的 e2e/ 下的 _out/（断言截图落点）不该触发「交付目录含 _ 路径」。 */
const SHIP_EXCLUDE = ['tests', 'scripts', 'dist', 'node_modules', '.git', 'e2e'];
(function checkUnderscorePath() {
  const badPaths = [];
  const scan = (dir) => {
    const abs = rel2abs(dir);
    if (!fs.existsSync(abs)) return;
    for (const name of fs.readdirSync(abs)) {
      const r = dir === '.' ? name : dir + '/' + name;
      if (SHIP_EXCLUDE.indexOf(r) >= 0) continue;
      if (fs.statSync(rel2abs(r)).isDirectory()) {
        if (name[0] === '_' && name !== '_locales' && name !== '_metadata') badPaths.push(r + '/');
        scan(r);
      } else if (name[0] === '_') {
        badPaths.push(r);
      }
    }
  };
  scan('.');
  if (badPaths.length) {
    bad('交付目录含 `_` 开头的路径 —— Chromium 系浏览器会拒绝加载扩展：\n      ' + badPaths.join('\n      '));
  } else {
    ok('交付目录无 `_` 开头的路径（Chromium 加载前提成立）');
  }
})();

/* ============================ 11. UI 契约：字段单源 + 保存往返 ============================ */

if (exists('src/ui/fieldmap.js')) {
  const fm = read('src/ui/fieldmap.js');
  // KEYWORD_FIELDS 必须仍是唯一声明：别处不得再写一份字段数组
  const second = findIn(JS_SRC.filter(r => r !== 'src/ui/fieldmap.js'), /KEYWORD_FIELDS\s*=\s*\[/);
  if (second.length) bad('关键词字段清单必须只有 src/ui/fieldmap.js 一份', second.join('\n      '));
  else ok('关键词字段清单单源（src/ui/fieldmap.js）');

  if (!/function roundTrip/.test(fm)) bad('fieldmap 缺少 roundTrip（保存往返校验）');
  else ok('保存往返校验存在（字段↔控件不对称会被当场抛错）');

  /**
   * 分区必须有合法的 `col`（弹窗分列打包用）。
   * 缺了会被兜成第 1 列 → 某一列被塞满、另外两列空着，"矮卡片拼一列"的效果就没了；
   * 所以这里必须每条都有、且落在 1..3。
   */
  const COL_MAX = 3;
  const secRows = (fm.match(/\{\s*id:\s*'[a-z]+',\s*title:[^}]*\}/g) || []);
  const colBad = secRows.filter((s) => {
    const m = /col:\s*(\d+)/.exec(s);
    return !m || Number(m[1]) < 1 || Number(m[1]) > COL_MAX;
  });
  if (!secRows.length) bad('读不到 FORM_SECTIONS 条目（正则失配，需同步 meta-check）');
  else if (colBad.length) bad('FORM_SECTIONS 有分区缺少合法的 col（1..' + COL_MAX + '）：\n      ' + colBad.join('\n      '));
  else ok('分区列位齐全（' + secRows.length + " 节都有 col，弹窗按列打包）");

  /**
   * 匹配开关的**胶囊文案必须与 chip.js 的 PARTS 逐字一致**。
   * 同一批开关在四处露面：关键词表格的「核心词匹配 / 标题词匹配」列、悬停 tooltip、
   * 批量设置、编辑弹窗。四处四套说法（旧版弹窗写「区分大小写 / 全词匹配 / 正则表达式」，
   * 表格写「大小写 / 全词 / 正则」）就是"同一件事两处不一样"的典型 —— 用户实测提出来了。
   * 这里把它变成机械约束：后续谁改了任一处，出包即红灯。
   */
  if (exists('src/ui/components/chip.js')) {
    const chipSrc = read('src/ui/components/chip.js');
    const partLabels = {};                       // key -> 胶囊文案
    const reChip = /\{\s*key:\s*'([a-zA-Z]+)',\s*label:\s*'([^']+)'/g;
    let cm;
    while ((cm = reChip.exec(chipSrc)) !== null) partLabels[cm[1]] = cm[2];
    // fieldmap 里的字段是多行对象，按 `key:` 切块，块内找 label / chip
    const blocks = fm.split(/\{\s*key:\s*'/).slice(1);
    const drift = [];
    for (const b of blocks) {
      const key = /^([a-zA-Z]+)'/.exec(b);
      const label = /label:\s*'([^']+)'/.exec(b);
      if (!key || !label) continue;
      if (!/\bchip:\s*true/.test(b)) continue;   // 只有胶囊字段要求文案一致
      // 注意 `key` 是正则匹配数组，键名在 `key[1]`（写成 key.key 会恒为 undefined → 判据永不触发）
      const k = key[1];
      if (partLabels[k] && partLabels[k] !== label[1]) {
        drift.push(k + '：fieldmap「' + label[1] + '」≠ chip.js「' + partLabels[k] + '」');
      }
    }
    if (!Object.keys(partLabels).length) bad('读不到 chip.js 的 PARTS 文案（正则失配，需同步 meta-check）');
    else if (drift.length) bad('匹配开关胶囊文案在两处不一致（表格列与编辑弹窗必须同一套说法）：\n      ' + drift.join('\n      '));
    else ok('匹配开关胶囊文案单源（fieldmap ↔ chip.js PARTS 一致，' + Object.keys(partLabels).length + ' 项）');
  }

  // fetchLabels 必须读自己的输入框：editor 里不得出现 cvInput.value.split 赋给 fetchLabels 的写法
  // （字段控件已抽到 components/fields.js，所以两个文件都要查 —— 只查一个会变成"看着有红线其实没覆盖"）
  if (exists('src/ui/components/keyword-editor.js')) {
    const ed = read('src/ui/components/keyword-editor.js') + read('src/ui/components/fields.js');
    if (/fetchLabels[\s\S]{0,120}(cvInput|cv\w*Input)\.value/.test(ed)) {
      bad('fetchLabels 疑似读了标题词输入框（附录A §7 串位 bug）');
    } else {
      ok('无 fetchLabels ↔ 标题词输入框串位写法');
    }
  }
  /* 字段控件的 id 契约：必须集中在共享工厂里生成，且 label 绑 for。
   * 分散到各表单各写一份，就会出现"某一边的控件没有 id、外部定位不到"（分组弹窗就漏过）。 */
  if (exists('src/ui/components/fields.js')) {
    const F = read('src/ui/components/fields.js');
    const okId = /id\s*=\s*\(c\.idPrefix \|\| 'fld-'\)\s*\+\s*spec\.key/.test(F);
    const okFor = /for:\s*id/.test(F);
    if (!okId) bad('fields.js 未统一生成 id="<idPrefix><key>"（外部按 id 逐字段定位的契约）');
    else if (!okFor) bad('fields.js 的 label 未绑定 for（无障碍 + 点标签聚焦）');
    else ok('字段 id 契约单源（fields.js 统一生成 id + label for）');
    // 分组弹窗必须走共享工厂，不许再手写控件
    if (exists('options/options.js')) {
      const O = read('options/options.js');
      const gStart = O.indexOf('function openGroup');
      const gEnd = O.indexOf('/* ==================================================================== ③', gStart);
      const seg = gStart >= 0 && gEnd > gStart ? O.slice(gStart, gEnd) : '';
      if (!seg) bad('找不到 openGroup 片段（meta-check 的定位标记可能已失效）');
      else if (!/ui\.Fields\.create/.test(seg)) bad('分组弹窗必须用共享字段工厂 ui.Fields.create 渲染控件（不许手写第二套）');
      else if (/kh-check/.test(seg)) bad('分组弹窗还在用旧的勾选框样式（.kh-check），应统一为开关胶囊');
      else ok('分组弹窗与关键词弹窗共用字段工厂（控件形态不会各自漂移）');
      /* 【已确认的允许差异】用户 2026-09 拍板：分组弹窗**保持 md 宽度、不加分区卡片**，理由是
       * 原版 1.52.0 的分组弹窗本来就是 modal-sm + .form-group 平铺，只有一张卡的量。
       * 钉成红线是为了防止以后"统一大扫除"顺手改掉 —— 要改必须先改这条判据（即先有决定）。 */
      if (seg) {
        const why = '分组弹窗刻意与关键词弹窗不同（用户已确认）：原版 1.52.0 就是 modal-sm + 无分区卡片，'
          + '只有一张卡的量。要改请先更新这条红线与 设计偏好.md 的"已确认的允许差异"。';
        if (!/size:\s*'md'/.test(seg)) bad('分组弹窗宽度应保持 md（' + why + '）');
        else if (/kh-editor-sec['"\s]/.test(seg)) bad('分组弹窗不该加分区卡片（' + why + '）');
        else ok('分组弹窗保持「md 宽度 + 无分区卡片」的既定差异（用户已确认）');
      }
    }
  } else {
    bad('缺少 src/ui/components/fields.js（表单字段控件的唯一实现）');
  }

  /* 【跨界面一致性】options.js 里**不许再手写字段容器**。
   * 用户 2026-09 明确要求"样式控件统一"；历史上每个弹窗各写一套的结果就是
   * 批量弹窗/站点规则/备注卡片样式落后于关键词弹窗（勾选框、旧色块、没有 id/for）。
   * 全部字段必须经 `ui.Fields.create`（+ `ui.Fields.layout`）出来。 */
  if (exists('options/options.js')) {
    const O = read('options/options.js');
    const hand = [];
    const pats = [
      [/class:\s*'kh-fld'/, "手写字段容器 class:'kh-fld'"],
      [/class:\s*'kh-fld-label'/, "手写字段标签 class:'kh-fld-label'"],
      [/class:\s*'kh-check'/, "旧勾选框 class:'kh-check'"]
    ];
    for (const [re, desc] of pats) if (re.test(O)) hand.push(desc);
    if (hand.length) bad('options.js 仍在手写字段控件（' + hand.join('；') + '）；应一律走 ui.Fields.create + ui.Fields.layout');
    else ok('options.js 无手写字段控件（全部经 ui.Fields 工厂，控件形态不会各自漂移）');
  }
} else {
  bad('缺少 src/ui/fieldmap.js');
}

/* ============================ 12. 抓取「多行内容」契约 ============================ */
/* 重要笔记面板的默认位置：**左上角**（v1.52.0 口径）。
 * 红线理由：v2 曾照`策划案`三处"页面右上角"改成右上角，用户实测后确认预期是左上角。
 * 规格那三处属过时口径 —— 钉住它是为了防止以后又来一次"照规格对齐"。要改先改这条判据。 */
if (exists('src/features/important-note.js')) {
  const IN = read('src/features/important-note.js');
  const m = IN.match(/setDefaultPosition\(\)\s*\{([\s\S]*?)\n\s{4}\}/);
  if (!m) bad('找不到 important-note.js 的 setDefaultPosition（meta-check 定位标记可能已失效）');
  else if (/innerWidth\s*-/.test(m[1])) bad('重要笔记面板默认位置被改成了右侧；应为左上角（v1.52.0 口径，用户已确认；策划案那三处"右上角"是过时口径）');
  else if (!/left:\s*gap/.test(m[1])) bad('重要笔记面板默认位置应显式写成左上角 `{ left: gap, top: gap }`');
  else ok('重要笔记面板默认左上角（v1.52.0 口径；策划案"右上角"已作废）');
}

if (exists('src/features/fetch.js')) {
  const f = read('src/features/fetch.js');
  const must = [
    ['cellVisualText', '视觉行提取（flex 同行合并 / 真实换行保留）'],
    ['collectRightBlock', 'rowspan 合并块抓取'],
    ['rowsToTableHtml', '多行表格渲染（两级分组）'],
    ['triggerOk', '仅抓取触发判据'],
    ['#\\s*1', 'fetchLabels 的 #1 简单模式'],
    ['[|｜,，]', '抓取字段多分隔符']
  ];
  const miss = must.filter(([re]) => !new RegExp(re).test(f)).map(([, d]) => d);
  if (miss.length) bad('src/features/fetch.js 缺少既有抓取能力：' + miss.join('；'));
  else ok('抓取单源能力齐全（视觉行/合并块/多行表格/触发判据/#1/多分隔符）');

  /**
   * 触发判据的「控件不算内容」契约（用户明确要求：右格只有按钮 → 不当成有内容）。
   * 三条缺一不可，否则会静默回退成"按钮文字也算内容"：
   *   ① `triggerOk` 自己要先排除"右邻格本身就是控件"；
   *   ② 弱信号类名表（opt-col / operate / caozuo / cell-ops …）要在；
   *   ③ 弱信号必须配"整段文字都是操作词"的守卫，否则会把
   *      `<div class="edit-area">南京市</div>` 这类"类名像操作、装的是正文"的容器整段删掉（丢内容）。
   */
  const ctrlMust = [
    [/isInteractive\(nx\)/, 'triggerOk 未排除"右邻格本身就是控件"'],
    [/WEAK_ACTION_CLS/, '缺少弱控件类名表（操作列 class 识别）'],
    [/ACTION_LABELS/, '缺少"整段文字都是操作词"守卫（会把正文容器误删）'],
    [/javascript:/, '缺少 javascript: 伪协议操作链接识别'],
    [/isPlaceholderText\(right\)/, 'triggerOk 未与"下一字段"判据共用 isPlaceholderText（空值口径会漂移）'],
    [/PLACEHOLDER_WORDS/, '缺少文字占位串词表（无 / 暂无 / N/A / null）']
  ];
  const ctrlMiss = ctrlMust.filter(([re]) => !re.test(f)).map(([, d]) => d);
  if (ctrlMiss.length) bad('抓取触发判据的"控件不算内容"契约被破坏：' + ctrlMiss.join('；'));
  else ok('触发判据排除控件/按钮（含操作列 class 与"整段是操作词"守卫）');
} else {
  bad('缺少 src/features/fetch.js（抓取唯一实现）');
}

// 多行展示必须保留换行
const preWrapFiles = [
  ['src/features/important-note.js', /white-space:\s*pre-(line|wrap)/],
  ['src/features/note-card.js', /white-space:\s*pre-(line|wrap)/]
];
for (const [rel, re] of preWrapFiles) {
  if (!exists(rel)) { bad('缺少 ' + rel); continue; }
  if (!re.test(read(rel))) bad(rel + ' 的多行容器缺少 white-space: pre-line/pre-wrap（\\n 会被折叠成一空格）');
  else ok(rel + ' 保留换行（pre-line/pre-wrap）');
}

/* ================= 12b. 抓取表格「首行不是表头」着色契约 =================
 * 为什么单列一条红线：
 *   抓取表格的第一行是**数据**（[字段 label][二级标题/分组标题][内容]），
 *   而 Markdown / 富文本表格的第一行**是**表头。两者共用 `.kh-table` 时，
 *   一条 `.kh-table tr:first-child td { background: … }` 会把
 *   「基本信息 / 驳回字段：X / 32位包:」全刷上底色 —— 用户实测反馈过
 *   "为什么每列第一个单元格都标了底色"。着色只能落在字段 label 格上。
 */
if (exists('src/features/fetch.js')) {
  const fj = read('src/features/fetch.js');
  if (fj.indexOf('kh-table-fetch') < 0) {
    bad('src/features/fetch.js 的抓取表格缺少 kh-table-fetch 标记类（会被"首行当表头"着色误伤）');
  } else if (fj.indexOf('kh-table-label') < 0) {
    bad('src/features/fetch.js 未给字段 label 格打 kh-table-label（列标题无处着色）');
  } else {
    ok('抓取表格带 kh-table-fetch / kh-table-label 标记（首行不着色）');
  }
}

if (exists('content/content.css')) {
  const cc = read('content/content.css');
  // 允许的写法：`.kh-table:not(.kh-table-fetch) tr:first-child td`
  // 判据要精确：`(?![\w:.-])` 避免把 `.kh-table-fetch` / `.kh-table:not(...)` 误当成无差别写法
  const badFirstRow = /\.kh-table(?![\w:.-])\s+tr:first-child/.test(cc);
  if (badFirstRow) {
    bad('content/content.css 存在无差别的 `.kh-table tr:first-child td` 表头着色 —— ' +
        '会把抓取表格的首行（真实数据）也刷上底色，必须写成 `.kh-table:not(.kh-table-fetch) tr:first-child td`');
  } else if (!/\.kh-table\s+\.kh-table-label/.test(cc)) {
    bad('content/content.css 缺少 `.kh-table .kh-table-label` 着色（字段 label 格应作为列标题着色）');
  } else {
    ok('表头着色只作用于真表头（Markdown/富文本），抓取表格只给字段 label 格上色');
  }
}

/* ============================ 13. 重要笔记聚合契约 ============================ */

if (exists('src/features/important-note.js')) {
  const ino = read('src/features/important-note.js');
  const aggMust = [
    ['tagHtml', '标签形态聚合（🔖 标题 → 关键词）'],
    ['🔖', '标签前缀'],
    ['dblclick', '双击收起/展开'],
    ['khin-fab', '圆形 FAB 收起态'],
    ['ignored', '单条关闭（本次会话）'],
    ['importantNote', '面板读的是重要笔记而不是备注']
  ];
  const miss = aggMust.filter(([re]) => ino.indexOf(re) < 0).map(([, d]) => d);
  if (miss.length) bad('重要笔记面板缺少既有能力：' + miss.join('；'));
  else ok('重要笔记能力齐全（内容分卡/标签聚合/FAB/单条关闭）');
  /* 【2026-09-22 删除一条自相矛盾的僵尸检查（K72 / R0）】
   * 这里原本是 `if (!/innerWidth - w - gap|innerWidth - width/.test(ino)) warn('面板默认位置疑似不在右上角（策划案 §3.4）')`。
   * 两个问题：① 它与上面第 645-653 行的**红线**（"必须是左上角"，用户已确认）**方向相反**，是策划案过时口径的残留；
   * ② 它**永远不触发**——不是因为面板在右边，而是因为 `important-note.js` 里拖动限位那行
   * `Math.max(8, window.innerWidth - width - 8)` 恰好命中了这个正则 ⇒ 这条检查一直是空转的死代码。
   * 删掉它不影响任何判定（`warn` 从未触发，通过数仍是 46），但留着迟早有人"照它把面板改回右上角"。 */
}

/* ============================ 14. 样式不得硬编码色值 ============================ */

const CSS_FILES = walk('src', r => r.endsWith('.css')).concat(walk('.', r => r.endsWith('.css') && (r.startsWith('options/') || r.startsWith('popup/') || r.startsWith('welcome/') || r.startsWith('content/'))));
const colorHits = [];
for (const rel of CSS_FILES) {
  if (rel === 'src/ui/tokens.css') continue;
  // 先整体去掉 /* ... */ 注释，避免把注释里提到的 rgba() 当成实际色值
  const css = read(rel).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  css.split(/\r?\n/).forEach((line, i) => {
    // 允许：① 自定义属性**声明**（--xxx: #hex —— 这些就是 token 定义处）
    //       ② 纯黑/纯白 rgba 叠加（阴影、遮罩）
    if (/^\s*--[a-z0-9-]+\s*:/i.test(line)) return;
    const m = line.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g);
    if (!m) return;
    const allNeutral = m.every(s => /^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*[,)]/.test(s) || /^rgba?\(\s*255\s*,\s*255\s*,\s*255\s*[,)]/.test(s));
    if (!allNeutral) colorHits.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 120));
  });
}
/* 2026-12-09（P4）：从 warn 翻成 bad —— 裸色值不是“风格建议”，是令牌体系漏了口子。
 * 翻红之前先确认全库归零（components.css / content.css 两份副本已删、内容脚本副本由
 * scripts/tokens-inject.js 生成），否则这条会天天红。 */
if (colorHits.length) bad('CSS 中出现硬编码色值（必须改用 tokens.css 变量，令牌单源是红灯）', colorHits.slice(0, 20).join('\n      '));
else ok('CSS 无硬编码色值（除 tokens.css 与它的生成副本）');

/* ============================ 15. 游离文件 / 测试资产 ============================ */

const TESTS = walk('tests', r => /\.(js|html)$/.test(r));
if (!TESTS.length) warn('没有测试资产（tests/），重构缺少回归网');
else ok('测试资产 ' + TESTS.length + ' 个');

/* ============================ 16. 语法自检（防止手改后残留半句） ============================ */

let syntaxBad = 0;
for (const rel of JS_ALL.concat(walk('background', r => r.endsWith('.js'))).concat(walk('scripts', r => r.endsWith('.js')))) {
  try {
    // 只做语法检查，不执行
    new Function(read(rel).replace(/^\s*importScripts\([^)]*\);?/gm, ''));
  } catch (err) {
    // content script / 带 IIFE 的模块用 new Function 可能因顶层 return 报错，忽略该情况
    if (/return/i.test(String(err.message)) && /^\s*return/m.test(read(rel))) continue;
    syntaxBad++;
    bad('语法检查失败：' + rel, String(err.message));
  }
}
if (!syntaxBad) ok('JS 语法自检通过（' + JS_ALL.length + ' 个文件）');

/* ============================ 17. 版本/构建信息一致 ============================ */

if (exists('src/build-info.js')) ok('存在 src/build-info.js（构建时间徽标）');
else warn('缺少 src/build-info.js（帮助页"构建时间"会显示 —）');

/* ===== 18. 外置记忆页「已发布」版本号不得超前于 manifest（F-90 反向核验） ===== */

// 为什么：`_memory/STATUS.md` 是每个会话开头读的"当前事实"页，它写着 2.0.1.11 而
// manifest 还是别的数（或反过来），下一轮就会拿错版本号做发版与线上核对 —— F-90 审计
// 发现的真实缺陷（同一页两个单测数字 614 / 608 没标时点，就是同类病）。
// 只看「已发布 / 线上核对」这两张表行的**第一列单元格**（即真正在声明当前版本的地方）：
//   ① 这些行里出现的版本号都不得**高于** manifest.version（行内的更早版本天然更低，自动豁免；
//      「已弃的 2.1.0/2.2.x 实验线」之类写在别的行，不会被误判）；
//   ② manifest.version 必须**出现**在这些行里（漏记当前版本 = 反向不通过）。
// 脱离工作区单独交付（交付包不含 .md）时 `_memory/` 不存在 ⇒ 跳过，不算红灯。
if (manifest && manifest.version) {
  const statusAbs = path.join(root, '..', '..', '_memory', 'STATUS.md');
  let statusSrc = null, statusWhy = '不存在：脱离工作区运行';
  try { statusSrc = fs.readFileSync(statusAbs, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') { warn('记忆页版本核对跳过：' + err.message); statusWhy = '读取失败：' + err.message; } }

  if (statusSrc === null) {
    ok('记忆页版本核对跳过（' + path.join('..', '..', '_memory', 'STATUS.md') + ' ' + statusWhy + '）');
  } else {
    const tuple = v => v.split('.').map(Number);
    const cmp = (a, b) => {                       // 2.0.1.11 vs 2.0.1 → 补 0 后逐段比
      const x = tuple(a), y = tuple(b), n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
      return 0;
    };
    const ahead = [];
    const seen = new Set();
    let rows = 0;
    statusSrc.split(/\r?\n/).forEach((line, i) => {
      const firstCell = (/^\|\s*([^|]*?)\s*\|/.exec(line) || [])[1] || '';
      if (!/已发布|线上核对|当前版本/.test(firstCell)) return;   // 只认「当前版本声明」那几行
      rows++;
      /* 每段 1–2 位数字：版本号长得都这样（2.0.7 / 2.0.6.6），而 IP 这类（127.0.0.1）
       * 首段 3 位数就匹配不上 —— 否则「本机回环 127.0.0.1」这种正常叙述会被当成
       * 「声称了 127.0.0.1 版」直接判红（round 68 真实踩到：状态页写了回环地址就红）。 */
      const re = /\b\d{1,2}\.\d{1,2}\.\d{1,2}(?:\.\d{1,2})?\b/g;
      let m;
      while ((m = re.exec(line)) !== null) {
        seen.add(m[0]);
        if (cmp(m[0], manifest.version) > 0) ahead.push('STATUS.md:' + (i + 1) + '  声称 ' + m[0] + '（manifest 是 ' + manifest.version + '）');
      }
    });
    // ② 同一条规则顺手核工作区根 `CONTEXT.md` 的「已发布」速览行（票 #50 收口）：它以前手抄
    //    2.0.0.7 / `storage, alarms, offscreen`，别的机器一同步就看到旧口径。手抄数字必然漂，
    //    所以这里拿 manifest（测试版）与 release/latest.json（稳定版）当真源比对。
    //    这半条故意并入本条的 ok()（不单开一条）：它核的是同一件事的另一个消费方，分开算会让
    //    「红线数」随文档整理而跳。真要加红线，README 的「机械红线（N 项）」必须同步（脚本会红）。
    const ctxAbs = path.join(root, '..', '..', 'CONTEXT.md');
    const ctxProblems = [];
    let ctxSrc = null;
    let ctxNote = 'CONTEXT.md 不存在（脱离工作区，跳过）';
    try { ctxSrc = fs.readFileSync(ctxAbs, 'utf8'); }
    catch (err) { if (err.code !== 'ENOENT') ctxProblems.push('CONTEXT.md 读取失败：' + err.message); }
    if (ctxSrc !== null) {
      const ctxLine = ctxSrc.split(/\r?\n/).find(l => /^\|\s*已发布\s*\|/.test(l)) || '';
      const beta = (/测试版 \*\*(\d+\.\d+\.\d+(?:\.\d+)?)\*\*/.exec(ctxLine) || [])[1];
      const stable = (/稳定版 \*\*(\d+\.\d+\.\d+(?:\.\d+)?)\*\*/.exec(ctxLine) || [])[1];
      let stableExpect = null;
      try { stableExpect = JSON.parse(read('release/latest.json')).version; } catch (err) { /* 没有稳定清单就不核这一半 */ }
      if (!ctxLine) ctxNote = 'CONTEXT.md 里没找到「已发布」速览行（跳过）';
      else {
        if (!beta) ctxProblems.push('CONTEXT.md 的「已发布」行没写测试版版本号（应写 `测试版 **' + manifest.version + '**`）');
        else if (beta !== manifest.version) ctxProblems.push('CONTEXT.md 写测试版 ' + beta + '，manifest 是 ' + manifest.version);
        if (stable && stableExpect && stable !== stableExpect) ctxProblems.push('CONTEXT.md 写稳定版 ' + stable + '，release/latest.json 是 ' + stableExpect);
        if (!ctxProblems.length) ctxNote = 'CONTEXT.md 速览行与真源一致（测试版 ' + (beta || '—') + ' · 稳定版 ' + (stable || '—') + '）';
      }
    }

    if (!rows) warn('记忆页里没找到「已发布 / 线上核对」行，版本一致性核对跳过');
    else if (ahead.length) bad('记忆页的当前版本声明比 manifest 更新（manifest = ' + manifest.version + '）', ahead.join('\n      '));
    else if (!seen.has(manifest.version)) bad('记忆页没有出现当前版本 ' + manifest.version + '（已发布版本还没记进 STATUS.md？）');
    else if (ctxProblems.length) bad('工作区速览页 CONTEXT.md 与真源不一致（手抄的版本号会漂，票 #50）', ctxProblems.join('\n      '));
    else ok('记忆页版本一致：manifest ' + manifest.version + ' 未被超前，且已记载（' + rows + ' 行声明）；' + ctxNote);
  }
}

/* ===== 19. 外置记忆页的体量纪律（C1 · 2026-11-01） ===== */

// 为什么：`_memory/STATUS.md` 曾长到 204,897 B / 181 行，最长单行 27,024 字符，开头还自称
// "30 行左右"——它同时干着现状、发版回执、决策、待办、历史五件事。每个会话开头读它要花几万
// token，读完还有一半是别的轮次的细节。体量只能靠机器守，靠自觉必然长回去。
// 三条：① ≤8 KB ② 单行 ≤400 字符（否则又是一坨连贴都贴不出来的长行）
// ③ 五个固定标题都在（会话只读这五节就知道现状）。
// 脱离工作区单独交付时 `_memory/` 不存在 ⇒ 三条都跳过，不算红灯。
{
  const statusAbs = path.join(root, '..', '..', '_memory', 'STATUS.md');
  const HEADINGS = ['## 当前版本', '## 门禁终值', '## 当前红灯', '## 本轮待办', '## 指针'];
  let src = null;
  try { src = fs.readFileSync(statusAbs, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') warn('记忆页体量核对跳过：' + err.message); }
  if (src === null) {
    ok('记忆页体量核对跳过（脱离工作区运行）');
  } else {
    const bytes = Buffer.byteLength(src, 'utf8');
    if (bytes <= 8192) ok('记忆页体量 ' + bytes + ' B ≤ 8192');
    else bad('记忆页 ' + bytes + ' B 超过 8 KB 上限（历史请挪 `_memory/archive/`）');

    let worst = 0, worstNo = 0;
    src.split(/\r?\n/).forEach((line, i) => {
      if (line.length > worst) { worst = line.length; worstNo = i + 1; }
    });
    if (worst <= 400) ok('记忆页最长单行 ' + worst + ' 字符 ≤ 400');
    else bad('记忆页第 ' + worstNo + ' 行有 ' + worst + ' 字符（上限 400：长内容要拆行或归档）');

    const missing = HEADINGS.filter(h => !new RegExp('^' + h + '\\s*$', 'm').test(src));
    if (!missing.length) ok('记忆页五个固定标题齐全（' + HEADINGS.length + ' 节）');
    else bad('记忆页缺固定标题：' + missing.join(' / '));
  }
}

/* ------------------------------------------------------- 注释里禁行号锚点（票 #51）
 * 为什么禁：全仓 57 处 `xxx.js:行号` 锚点实测只有 3 处仍准确 —— 17 处指向 v1 已删除的树
 * （lib/keyword-engine.js / lib/storage.js / utils.js / content/important-note.js …），18 处
 * 所指行已换成完全不相干的代码。命中率 5%：行号随任何一次编辑漂移，而注释没人会跟着改。
 * 符号名（`mergeDeep()` / `--khin-panel-w` / `renderTags`）可 grep、不随行号漂移 —— 跨文件
 * 引用一律写符号名，让读者自己去跳。确实要指出历史出处，写成 `v1: 原模块`（本行含 `v1:` 放行）。
 * 同一条规则顺手管住"裸行号"：只写行号、不写文件名的引用同样会烂，一并禁止。
 */
{
  const ANCHOR_HOSTS = JS_ALL
    .concat(walk('scripts', r => r.endsWith('.js')))
    .filter(r => r !== 'src/ui/changelog.js');          // 文案表里出现历史版本号/旧路径是正常的
  const ANCHOR_RE = /(?:^|[^\w:])([A-Za-z0-9_\-]+\.(?:js|css|html)):(\d+)/;
  const BARE_RE = /`:(\d+)`/;                            // 裸行号：反引号里只有一个行号
  const offenders = [];
  for (const rel of ANCHOR_HOSTS) {
    read(rel).split(/\r?\n/).forEach((line, i) => {
      const t = line.trim();
      // 只看注释段：行首注释整行算，行尾 `//` 之后的半截算；字符串里的 `x.js` 不算
      const isBlock = /^(\*|\/\*)/.test(t);
      const ci = line.indexOf('//');
      const seg = isBlock ? line : (ci >= 0 ? line.slice(ci) : '');
      if (!seg) return;
      if (/v1[:：]/.test(line)) return;                  // 显式历史出处放行
      const hit = ANCHOR_RE.exec(seg) || BARE_RE.exec(seg);
      if (!hit) return;
      offenders.push(rel + ':' + (i + 1) + '  ' + t.slice(0, 110));
    });
  }
  if (offenders.length) {
    bad('注释里出现行号锚点（已退役的约定：57 处里只有 3 处仍准确）—— 改用符号名引用'
      + '（`函数名()` / `--css-var` / `KH.Xxx.yyy`）；历史出处写成 `v1: 原模块`',
    offenders.join('\n      '));
  } else ok('注释无行号锚点（跨文件引用一律用符号名，历史出处走 `v1:` 前缀）');
}

/* ------------------------------------------------ 旧实现哨兵（票 #52，从 spec 搬来）
 * 这几条原本写在 `tests/specs/` 里，用 `readFileSync` 读源码做字符串匹配 —— 那是"禁止回潮"，
 * 不是行为断言：放 spec 里会随重构假红（换个等价写法就红），且读源码的 spec 让人误以为
 * 覆盖了行为。红线门禁才是它们该待的地方：红灯禁止交付，代价是每次改代码都会被扫一遍。
 * 搬进来同时给 spec 松绑：spec 只留真行为（渲染几个节点、状态挂哪、DOM 有没有重建）。
 */
{
  // ① K79：抓取层的层级靠内表递归自证，不许退回"向上找祖先链"的老实现（tableChain）
  const t1 = findIn(['src/features/fetch.js'], /tableChain/);
  if (t1.length) bad('禁止祖先链实现回潮（tableChain 已删净，层级靠内表递归自证）', t1.join('\n      '));
  else ok('抓取层无祖先链实现回潮（tableChain 已退役）');

  // ② 更新日志条目只许走文档档：welcome.js 不许 li.innerHTML =
  const t2 = findIn(['welcome/welcome.js'], /li\.innerHTML\s*=/);
  if (t2.length) bad('更新日志条目只许文档档（welcome.js 不许 li.innerHTML =，走 toDocFragment）', t2.join('\n      '));
  else ok('更新日志条目只许文档档（welcome.js 无 li.innerHTML）');

  // ③ 标签区唯一注入点：`head.tagHtml` 只许在 renderTags 里调用一次。
  //    （就地重画本身仍然用 innerHTML 换这个容器 —— 见 renderTags 的头注释；禁的是
  //     "renderItems 里顺手再加一行注入 item.entries"那种第二注入点，它会把展开态冲掉）
  const t3 = findIn(['src/features/important-note.js'], /head\.tagHtml\(/);
  if (t3.length !== 1) {
    bad('标签区只许一个注入点（renderTags 里调一次 head.tagHtml），实测 ' + t3.length + ' 处',
      t3.join('\n      '));
  } else ok('标签区唯一注入点（head.tagHtml 仅在 renderTags 内调用）');

  // ④ 面板文案单源：OCR 那两句只许从 KH.OcrCopy.VIEW 取，不许在逻辑里写死
  const t4 = findIn(['src/features/important-note.js'], /点开看全部|共 \{n\} 条/);
  if (t4.length) bad('面板文案单源：OCR 文案必须取 KH.OcrCopy.VIEW，不许写死字面量', t4.join('\n      '));
  else ok('面板文案单源（OCR 文案取自 KH.OcrCopy.VIEW）');
}

/* ------------------------------------------------ 能力清单单源（2026-11-14 · 台账第 1 条）
 * 背景：欢迎页首屏原来手写定位句 + 三枚标签 + 6 张能力卡，README 又手写一份散文；
 * 加一条能力要改两处，改漏一处就自相矛盾（首屏说六个、README 说八个）。
 * 现在唯一真源是 src/ui/abilities.js：欢迎页运行时渲染，README 由 scripts/gen-abilities.js 生成。
 * 两条红线各防一种回退，缺一条都会让「单源」在两周内烂掉：
 *   ① 有人手改 README 的块，或改了数据忘了重生成 → 块与数据不一致；
 *   ② 有人把卡片文案写回 welcome.html（看着更像直出、其实又变成两份），
 *      或改了界面把某个「界面落点」指到不存在的地方（首屏承诺点过去是空的）。
 */
{
  const gen = require('./gen-abilities');
  const A = gen.loadAbilities();
  const block = gen.renderBlock(A);
  const md = read('README.md');
  const i = md.indexOf(gen.BEGIN);
  const j = md.indexOf(gen.END);
  if (i < 0 || j < i) {
    bad('README 缺能力块标记（能力段只能由脚本生成）',
      '在「## 它做什么」之前插一行 ' + gen.BEGIN + ' 和一行 ' + gen.END + '，再跑 node scripts/gen-abilities.js --write');
  } else if (md.slice(i, j + gen.END.length) !== block) {
    bad('README 的能力块与 src/ui/abilities.js 不一致（手改了块，或改了数据没重生成）',
      '跑 node scripts/gen-abilities.js --write 重写；不要手改块里的字');
  } else {
    /* ⑤ 另外两个消费方：README 首段与工作区根 CONTEXT.md 的「## 0. 定位」。三处必须逐字一致（定位句只写一份）；少了任何一个核对，就等于判据只做了一半 —— 另一个消费方改错时没有任何红灯。 */
    const posProbs = [];
    if (md.indexOf(A.positioning) < 0) {
      posProbs.push('README 首段没有 abilities.js 的定位句 —— 原样写：' + A.positioning);
    }
    let ctxPos = null;
    try { ctxPos = fs.readFileSync(path.join(root, '..', '..', 'CONTEXT.md'), 'utf8'); }
    catch (e) { ctxPos = null; }
    if (ctxPos === null) {
      posProbs.push('CONTEXT.md 读不到（工作区根，交付仓库上一层）—— 无处核对「## 0. 定位」');
    } else if (ctxPos.indexOf(A.positioning) < 0) {
      posProbs.push('CONTEXT.md 的定位段与 abilities.js 不一致 —— 原样写：' + A.positioning);
    }
    if (posProbs.length) {
      bad('定位句的三处消费方不一致（abilities.js / README 首段 / CONTEXT.md 的「## 0. 定位」）',
        posProbs.join('\n      '));
    } else {
      ok('README 能力块由 src/ui/abilities.js 生成（逐字一致，'
        + (A.basics.length + A.selling.length) + ' 条）＋ README/CONTEXT 定位句逐字一致');
    }
  }

  const html = read('welcome/welcome.html');
  const probs = [];
  ['hero-tag', 'hero-chips', 'feats-basic', 'feats-selling'].forEach((id) => {
    /* 空容器：开标签后除了空白就是闭标签。一旦有人把卡片写回 HTML，这里立刻不空 → 红。 */
    const re = new RegExp('id="' + id + '"[^>]*>\\s*</(div|section)>');
    if (!re.test(html)) probs.push('welcome/welcome.html 缺少空容器 #' + id
      + '（能力文案必须由 abilities.js 渲染，不许写回 HTML）');
  });
  if (html.indexOf('src="../src/ui/abilities.js"') < 0) {
    probs.push('welcome/welcome.html 没有引入 src/ui/abilities.js（页面会白屏掉一整段）');
  }
  Object.keys(A.anchors || {}).forEach((k) => {
    const a = A.anchors[k] || {};
    const p = a.probe || {};
    if (!p.file || !p.needle) { probs.push('anchors.' + k + ' 缺 probe（file + needle）'); return; }
    let txt = '';
    try { txt = read(p.file); } catch (e) { probs.push('anchors.' + k + ' 的落点文件不存在：' + p.file); return; }
    if (txt.indexOf(p.needle) < 0) {
      probs.push('anchors.' + k + '（' + a.label + '）的探针在 ' + p.file + ' 里找不到「' + p.needle + '」');
    }
  });
  if (probs.length) bad('能力清单：欢迎页必须是空容器 + 每个「界面落点」都要指到真东西', probs.join('\n      '));
  else ok('能力清单：欢迎页空容器渲染 + ' + Object.keys(A.anchors || {}).length + ' 个界面落点全部命中');
}

/* ------------------------------------------------ 值一致口径的唯一实现（票 #113 / 2.0.8.18 需求①）
 * 为什么是红线而不是单测：单测只能证明"这一份实现对"，证明不了"别处没有第二份"。
 * 而这批缺陷的成因恰恰是四份实现各自成立、彼此不一致（面板说没命中、表里却出了行）。
 * 所以这里盯两件事：①新模块必须在 manifest 里（否则浏览器里根本没加载，单测却全绿）；
 * ②四个判决点必须真的调它，不许回退成手写的 `indexOf` / 空白归一。
 */
{
  // ① 模块必须在内容脚本清单里：不在 ⇒ 真机上 `KH.TextNorm` 是 undefined
  const mf = read('manifest.json');
  if (mf.indexOf('"src/core/text-norm.js"') < 0) {
    bad('值一致口径的唯一实现必须进 manifest 的 content_scripts（否则真机不加载，单测却绿）');
  } else ok('值一致口径单源（text-norm.js 已登记进 content_scripts）');

  // ② 动态判据必须走 `findInText`（带边界 + 区间映射），不许回退成剔空白后 indexOf
  const back = findIn(['src/features/img-ocr.js'], /flat\.indexOf\(needle\)/);
  if (back.length) bad('图片动态判据回退成「剔空白 + indexOf」：必须走 KH.TextNorm.findInText（边界/全半角/区间映射）', back.join('\n      '));
  else ok('图片动态判据无 indexOf 回退（走 KH.TextNorm.findInText）');

  /* 【2.0.24.18】"值在图上"的唯一比较点收敛到 `valueInText`（参数 boundary:false）：
   * judgeInfo（动态判据）/ cmpJudge（#比 比对）/ important-note 的原文高亮都调它。
   * 判定与高亮各写一份边界参数，正是「高亮却提示不一致」「实际一致却不亮也不提示」的根因 ——
   * 这里钉住"只许这一份参数、三个消费点都得调它"。 */
  const callJudge = findIn(['src/features/img-ocr.js'], /TN\.findInText\(raw, needle, \{ boundary: false \}\)/);
  const useJudge = findIn(['src/features/img-ocr.js'], /const hit = valueInText\(raw, needle\);/);
  const useHit = findIn(['src/features/important-note.js'], /F\.valueInText\(rawText, w\)/);
  const p2 = [];
  if (callJudge.length !== 1) p2.push('img-ocr.js 的 valueInText 必须且只能有一处 `TN.findInText(raw, needle, { boundary: false })`，实测 ' + callJudge.length + ' 处');
  if (useJudge.length !== 2) p2.push('judgeInfo 与 cmpJudge 必须都走 valueInText，实测 ' + useJudge.length + ' 处');
  if (useHit.length !== 1) p2.push('important-note.js 的 ocrHits 必须走 KH.ImgOcr.valueInText（与判定同一比较点），实测 ' + useHit.length + ' 处');
  if (p2.length) bad('图片动态「值在图上」比较点未单源（判定/高亮必须共用 valueInText）', p2.join('\n      '));
  else ok('图片动态判据/比对/原文高亮共用 valueInText（TextNorm.findInText boundary:false）');

  // ③ 合并/进表/命中三处的字段名与值比较，必须走 keyOf / verdict
  const needCalls = [
    ['ocrFieldHit 的字段名比较', /want = TN \? TN\.keyOf\(field\)/],
    ['ocrExtraRows 的去重键', /const kLabel = TN \? TN\.keyOf\(label\)/],
    ['decorateMerge 的冲突判定', /TN\.verdict\(fetchV, ocrV\)/]
  ];
  for (const [name, re] of needCalls) {
    const hit = findIn(['src/features/important-note.js'], re);
    if (hit.length !== 1) bad(name + ' 必须走 KH.TextNorm（keyOf/verdict），实测 ' + hit.length + ' 处', hit.join('\n      '));
    else ok(name + ' 走 KH.TextNorm');
  }

  /* ④ 【#116】写错的 `@字段名` 不许再静默：诊断入口必须在、UI 两个入口都得接上。
   *    这里查的是"接线还在不在"—— 判定仍走 `splitScope`（诊断不改行为），
   *    但只要有人把 UI 那两行删了，用户就又回到"配了不生效、毫无提示"的状态。 */
  const exp = findIn(['src/features/img-ocr.js'], /scopeIssues: scopeIssues, scopeIssuesOf: scopeIssuesOf/);
  if (exp.length !== 1) bad('img-ocr.js 必须继续导出 scopeIssues / scopeIssuesOf（内容脚本侧的兼容入口）', exp.join('\n      '));
  else ok('指向诊断单源（ImgOcr 转发到 KH.Scope）');

  /* 设置页/独立编辑窗口**不加载** img-ocr.js：诊断实现必须住在 core，否则设置页永远没有提醒 */
  const coreNeed = findIn(['src/core/scope.js'], /KH\.Scope = \{/);
  if (coreNeed.length !== 1) bad('src/core/scope.js 必须挂出 KH.Scope（设置页与内容脚本共用的唯一诊断实现）', coreNeed.join('\n      '));
  else ok('指向诊断实现住在 core/scope.js');

  const manNeed = findIn(['manifest.json'], /src\/core\/scope\.js/);
  if (manNeed.length !== 1) bad('manifest.json 必须加载 src/core/scope.js（内容脚本侧也要有 KH.Scope）', manNeed.join('\n      '));
  else ok('scope.js 已登记进 content_scripts');

  const optNeed = findIn(['options/options.html'], /src\/core\/scope\.js/);
  if (optNeed.length !== 1) bad('设置页必须加载 src/core/scope.js（否则写错的指向在设置页静默）', optNeed.join('\n      '));
  else ok('设置页加载指向诊断');

  /* 【2.0.8.21 缺陷③】调用要带上第三参（`needText` + 值规格），否则「名字对得上但取不到文字」
   * 那一种仍然静默；正则放宽到"必须传第三参"，但不写死 opts 的字面形状。 */
  const useBatch = findIn(['src/ui/components/fields.js'], /scope\.scopeIssues\(rawAll, known, opts\)/);
  if (useBatch.length !== 1) bad('「修改」弹窗必须调用 KH.Scope.scopeIssues（写错的 @字段名 当场可见）', useBatch.join('\n      '));
  else ok('「修改」弹窗接上指向诊断');

  const useSave = findIn(['src/ui/components/keyword-editor.js'], /KH\.Scope\.scopeIssuesOf\(kw\)/);
  if (useSave.length !== 1) bad('保存成功后必须用 KH.Scope.scopeIssuesOf 提醒一次（静默失败的最后一道提示）', useSave.join('\n      '));
  else ok('保存时接上指向诊断');

  /* 【2.0.8.21 缺陷③·回归】`fetchRawSeen` 必须声明在 `knownFields` 之前、且在 `control` 作用域里。
   * 曾经误写进 `openList()`：`knownFields()` 先跑 ⇒ 赋值命中 TDZ ⇒ 抛错被 `catch(e){return []}`
   * 吞掉 ⇒ `known` 恒空 ⇒ 所有 `@字段` 都被报成"没配过"、建议也消失。声明顺序就是这条红线的全部。 */
  const fieldsSrc = read('src/ui/components/fields.js');
  const seenAt = fieldsSrc.indexOf('let fetchRawSeen');
  const knownAt = fieldsSrc.indexOf('const knownFields = () =>');
  if (seenAt < 0 || knownAt < 0 || seenAt > knownAt) bad('fetchRawSeen 必须声明在 knownFields 之前（否则 known 恒空，所有 @字段 都被误报）', '见 src/ui/components/fields.js');
  else ok('值规格缓存的声明顺序');
}

/* ===== 台账列数：每行竖线数必须等于表头（台账 #9 · 2026-11-14） ===== */

/* 为什么：`_stage/REQUESTS.md` 的台账表靠人工追加，二十多行里出现过「状态写进落点列」「只写三格」
 * 的断行（2026-11-14 清出 87–89 三行）。列数错了 markdown 照样渲染，人眼很难看出来，只有机器数得出来。
 * 只认「日期打头的台账行」：文件里还有批次表、判据表，列数各不相同，不能一把尺子量。
 * 脱离工作区单独交付时 `_stage/` 不存在 ⇒ 跳过，不算红灯。 */
{
  const ledgerAbs = path.join(root, '..', '..', '_stage', 'REQUESTS.md');
  const HEAD_ROW = /^\|\s*日期\s*\|/;
  const DATE_ROW = /^\|\s*\d{4}-\d{2}-\d{2}\s*\|/;
  /* 表里可能有转义的竖线（用户原话里的 `著作权人\|b公司`），先去掉再数，否则正常行会被误判。 */
  const BACKSLASH = String.fromCharCode(92);
  const pipes = (line) => (line.split(BACKSLASH + '|').join('').match(/\|/g) || []).length;
  let ledgerSrc = null;
  try { ledgerSrc = fs.readFileSync(ledgerAbs, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') bad('台账读不到：' + err.message); }
  if (ledgerSrc !== null) {
    const lines = ledgerSrc.split(/\r?\n/);
    const headLine = lines.find((l) => HEAD_ROW.test(l)) || '';
    if (!headLine) warn('台账里没找到「| 日期 |」表头，列数核对跳过');
    else {
      const expect = pipes(headLine);
      const off = [];
      lines.forEach((l, i) => {
        if (!DATE_ROW.test(l)) return;
        const got = pipes(l);
        if (got !== expect) off.push('REQUESTS.md:' + (i + 1) + '  有 ' + got + ' 根竖线（表头 ' + expect + ' 根）');
      });
      if (off.length) bad('台账行与表头的列数对不上（状态会错进落点列）', off.join('\n      '));
      else ok('台账列数对得上（表头 ' + expect + ' 根竖线，全部日期行一致）');
    }
  }
}

/* ===== 权限披露与 manifest 一致（台账 #13 · 2026-11-14） =====

/* 为什么：`manifest.json` 的 `permissions` 是商店审核看的「实际要什么」，`PRIVACY.md` 的权限表
 * 是给用户和审核看的「为什么」。两边一旦漂移（2026-11-14 就发现 2.0.10.9 加了 `scripting`
 * 但隐私政策没写），披露就不实，属于上架会被驳的那类问题。这条只比名单，不检查用途文案。 */
{
  let man = null;
  try { man = JSON.parse(read('manifest.json')); }
  catch (err) { bad('manifest.json 读不了：' + err.message); }
  if (man) {
    let pv = null;
    try { pv = read('PRIVACY.md'); }
    catch (err) { if (err.code !== 'ENOENT') bad('PRIVACY.md 读不了：' + err.message); }
    if (pv === null) warn('没有 PRIVACY.md，权限披露核对跳过');
    else {
      const perms = Array.isArray(man.permissions) ? man.permissions : [];
      const miss = perms.filter((p) => pv.indexOf('`' + p + '`') < 0);
      if (!/host_permissions/.test(pv)) miss.push('host_permissions');
      if (miss.length) bad('PRIVACY.md 的权限表没覆盖 manifest 里的权限：' + miss.join(' / '),
        '商店要求隐私披露与实际权限一致；加一行到 PRIVACY.md 第四节');
      else ok('权限披露与 manifest 一致（' + perms.length + ' 项 + host_permissions）');
    }
  }
}

/* ===== 仓库体积守卫（2026-11-20 · 台账「测试用例/回归体积」） =====

/* 背景：release/.impact-baseline.json 由出包脚本自动生成。历史上有 7 个版本（10.7–21.4 MB）
 * 被当成普通源码提交，把 .git 撑到 197 MB —— 而「这次提交到底多大」肉眼永远看不出来。
 * 两条红线，分别管交付仓与工作区仓（工作区仓装着 _cases / docs / _stage 这些大体量文档）：
 *   ① 单个跟踪文件 ≤ 8 MB（vendor/ 与 release/models/ 是产品本体：wasm + 模型，走许可名单）；
 *   ② 跟踪内容合计：交付仓 ≤ 60 MB、工作区仓 ≤ 64 MB。
 * 阈值按 2026-11-20 实测定：交付仓 37.1 MB（最大 vendor wasm 13.6 MB）、工作区仓 47.7 MB
 * （最大 team/BASELINE-SHA256.json 4.0 MB）—— 8 MB 仍能拦住历史那次 10.7 MB 起的基线膨胀。
 * 只数当前 HEAD 的 git ls-files：历史体积清不掉，要清只能 filter-repo 重写。
 * 不在 git 仓里（脱仓交付的副本）⇒ 跳过，不算红灯。 */
{
  const { execFileSync } = require('child_process');
  const MAX_FILE = 8 * 1024 * 1024;
  const EXEMPT = ['vendor/', 'release/models/'];
  const TOTAL_LIMIT = { '交付仓': 60, '工作区仓': 64 };
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
  const scan = (dir) => {
    if (!fs.existsSync(path.join(dir, '.git'))) return null;
    let out = null;
    try {
      out = execFileSync('git', ['ls-files', '-z'], {
        cwd: dir, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch (err) { return null; }
    return out.split('\u0000').filter(Boolean).map((rel) => {
      let size = 0;
      try { size = fs.statSync(path.join(dir, rel)).size; } catch (err) { size = 0; }
      return { rel: rel, size: size };
    });
  };
  const judge = (label, dir) => {
    const files = scan(dir);
    if (!files) return;
    const total = files.reduce((s, f) => s + f.size, 0);
    const big = files.filter((f) => f.size > MAX_FILE && !EXEMPT.some((p) => f.rel.indexOf(p) === 0))
      .sort((a, b) => b.size - a.size);
    const top = files.slice().sort((a, b) => b.size - a.size).slice(0, 3)
      .map((f) => f.rel + ' ' + mb(f.size)).join('、');
    const limit = TOTAL_LIMIT[label];
    if (big.length) {
      bad(label + '有单个跟踪文件超过 8 MB（生成物被当源码提交了？）',
        big.map((f) => f.rel + '  ' + mb(f.size)).join('\n      '));
    } else if (total > limit * 1024 * 1024) {
      bad(label + '的跟踪内容到 ' + mb(total) + '，超过 ' + limit + ' MB 上限', '最大的三个：' + top);
    } else {
      ok(label + '体积守卫（' + files.length + ' 个文件 / ' + mb(total) + '，上限 ' + limit
        + ' MB；最大 ' + top + '）');
    }
  };
  judge('交付仓', root);
  judge('工作区仓', path.join(root, '..', '..'));
}

/* ===== 私网判定单源（SEC-01 · 2.0.22） =====

/* 为什么：内网/本机地址判定曾在三处各写一份 —— background/policy.js 与
 * background/service-worker.js 是**弱版**（只认 localhost/.local/.internal 与点分十进私网段），
 * background/ai.js 是强版（含 ::ffff: 映射、fc00::/7、fe80::/10、单标签主机名）。
 * 同一个 URL 走三条专线得三种结论，弱版那两条就是"用被检查页面的 URL 去读内网"的口子。
 * 现在唯一实现是 src/core/host-net.js（KH.HostNet）；后台三入口只许调它，不许再定义第二份。 */
{
  const HN = 'src/core/host-net.js';
  let hn = '';
  try { hn = read(HN); } catch (err) { bad(HN + ' 读不到：' + err.message); }
  if (hn) {
    const defs = [];
    for (const rel of JS_SRC) {
      if (rel === HN) continue;
      read(rel).split(/\r?\n/).forEach((line, i) => {
        if (/function\s+isPrivateHost\s*\(|isPrivateHost\s*[:=]\s*function/.test(line)) defs.push(rel + ':' + (i + 1));
      });
    }
    if (defs.length) bad('私网判定出现第二份实现（必须只剩 KH.HostNet）', defs.join('\n      '));
    else ok('私网判定单源（只有 src/core/host-net.js 定义 isPrivateHost）');

    const entrants = ['background/policy.js', 'background/ai.js', 'background/service-worker.js'];
    const stray = [];
    for (const rel of entrants) {
      let src = '';
      try { src = read(rel); } catch (err) { stray.push(rel + ' 读不到：' + err.message); continue; }
      if (src.indexOf('KH.HostNet') < 0) stray.push(rel + ' 没有调用 KH.HostNet');
    }
    if (stray.length) bad('后台网络入口必须只经 KH.HostNet 判内网', stray.join('\n      '));
    else ok('后台三入口（policy / ai / service-worker）都经 KH.HostNet 判内网');

    /* importScripts 是一行多参调用：按**出现顺序**比位置，别按字符串包含判。 */
    let swLine = '';
    try {
      swLine = read('background/service-worker.js').split(/\r?\n/).filter((l) => /importScripts\s*\(/.test(l))[0] || '';
    } catch (err) { swLine = ''; }
    const atHost = swLine.indexOf('host-net.js');
    const atPolicy = swLine.indexOf('policy.js');
    const atAi = swLine.indexOf('ai.js');
    if (!swLine) bad('service-worker.js 里找不到 importScripts');
    else if (atHost < 0) bad('service-worker.js 的 importScripts 没带 host-net.js（后台拿不到 KH.HostNet）');
    else if (atPolicy >= 0 && atHost > atPolicy) bad('host-net.js 必须排在 policy.js 之前加载（否则 policy 先跑时 KH.HostNet 还不存在）');
    else if (atAi >= 0 && atHost > atAi) bad('host-net.js 必须排在 ai.js 之前加载（否则 ai 先跑时 KH.HostNet 还不存在）');
    else ok('service-worker.js 的 importScripts 已带 host-net.js，且排在 policy / ai 之前');
  }
}

/* ===== 导出契约单源（SEC-02 / CONF-16 · 2.0.22） =====

/* 为什么："哪些块跟着导出走"曾经散在三处 —— STYLE_KEYS 漏了 imgOcr（完整备份静默丢档位）、
 * sharePayload 自己补一次 imgOcr、importJSON 再特判一次；同时 siteDisabledMap 按勾选写出，
 * 与同屏那句"不随导出分享"相反。现在口径只有一份：STYLE_KEYS（跟走）∪
 * EXCLUDE_FIELDS（块跟走、块内本机授权不跟）∪ LOCAL_ONLY_KEYS（任何导出都不带）。 */
{
  let st = '';
  try { st = read('src/platform/storage.js'); } catch (err) { bad('storage.js 读不到：' + err.message); }
  if (st) {
    const problems = [];
    const styleAt = st.indexOf('STYLE_KEYS: [');
    const styleEnd = styleAt < 0 ? -1 : st.indexOf('],', styleAt);
    const styleBlock = styleAt < 0 || styleEnd < 0 ? '' : st.slice(styleAt, styleEnd);
    if (!styleBlock) problems.push('找不到 STYLE_KEYS 数组');
    else if (styleBlock.indexOf("'imgOcr'") < 0) problems.push('STYLE_KEYS 缺 imgOcr（完整备份会静默丢掉默认识别张数 / 引擎）');
    if (!/EXCLUDE_FIELDS\s*:\s*\{[\s\S]{0,120}crossOriginSites/.test(st)) problems.push('EXCLUDE_FIELDS 没有剔 imgOcr.crossOriginSites（本机逐站点授权会被带走）');
    if (!/LOCAL_ONLY_KEYS\s*:\s*\[\s*'siteDisabledMap'\s*(?:,\s*'[^']+'\s*)*\]/.test(st)) problems.push('LOCAL_ONLY_KEYS 没有登记 siteDisabledMap（本机即时状态会被导出）');
    if (/out\.siteDisabledMap\s*=/.test(st)) problems.push('exportJSON 里又出现 out.siteDisabledMap = …（SEC-02 的承诺与实现相反）');
    if (/SHARE_DROP/.test(st)) problems.push('分享码又维护自己的丢弃清单 SHARE_DROP（应与 exportJSON 同源）');
    if (/data\.styles\.imgOcr\s*=/.test(st)) problems.push('sharePayload 又单独补 imgOcr（STYLE_KEYS 已含它）');
    if (/shIc/.test(st)) problems.push('importJSON 又特判 imgOcr（stylesFrom 已统一带出）');
    let html = '';
    let js = '';
    try { html = read('options/options.html'); } catch (err) { problems.push('options.html 读不到：' + err.message); }
    try { js = read('options/options.js'); } catch (err) { problems.push('options.js 读不到：' + err.message); }
    if (html.indexOf('exp-disabled') >= 0) problems.push('导出面板又出现 exp-disabled 勾选项（本机状态不该给"导出"开关）');
    if (js.indexOf('exp-disabled') >= 0) problems.push('options.js 又读 exp-disabled（该块已归 LOCAL_ONLY_KEYS）');
    if (problems.length) bad('导出契约不是单源（块跟走、块内本机授权不跟走）', problems.join('\n      '));
    else ok('导出契约单源（STYLE_KEYS / EXCLUDE_FIELDS / LOCAL_ONLY_KEYS 三张表，无补丁无勾选项）');
  }
}

/* ===== 设计令牌单源（S6 · 2.0.23） ===== */

/* 为什么：tokens.css 一直自称「唯一真源」，但没有任何机制阻止别人绕过它 ——
 * components.css 内嵌了一份号称「tools/build.js 注入」的手抄副本（该脚本从未存在），
 * 于是副本悄悄落后真源：漏了 --btn-solid-bg 等 5 个在用令牌和整个深色主题块（CONF-06）。
 * 现在的契约：
 *   · 页面一律 <link> tokens.css，组件层不复制令牌；
 *   · 唯一允许的副本在 content/content.css（内容脚本无法 @import），且必须由
 *     scripts/tokens-inject.js 从 tokens.css 的 @inject 标记块整块生成；
 *   · 除 tokens.css 与那段生成块外，任何 CSS 里再出现令牌字面量都算违规。 */
{
  const problems = [];
  let inj = null;
  try { inj = require('./tokens-inject.js'); } catch (err) { problems.push('tokens-inject.js 读不到：' + err.message); }
  if (inj) {
    for (const s of inj.checkAll()) problems.push(s + '（跑 node scripts/tokens-inject.js --write）');
  }
  /* 令牌字面量扫描：剥掉合法的生成块，剩下的地方不许再定义令牌值。 */
  const TOKEN_DEF = /^\s*--(?:brand|bg|card|text|border|r-|sh-|tr|fs-|lh-|z-|kh-|white|ink|overlay-|success|danger|warning|warn-|info|purple|btn-solid|font-)[A-Za-z0-9-]*\s*:/;
  const offenders = [];
  for (const rel of walk('.', r => r.endsWith('.css'))) {
    if (rel === 'src/ui/tokens.css') continue;
    /* 历史更新说明是独立静态归档（含旧版自带配色），由 release-notes-dedupe 按原字节外置；
     * 它们不调用产品组件，也不参与 tokens.css 注入。这里只检查产品自身 CSS 的单源。 */
    if (rel.startsWith('release/notes/assets/')) continue;
    let text = '';
    try { text = read(rel); } catch (err) { continue; }
    const blk = /\/\* @inject:tokens:start \*\/[\s\S]*?\/\* @inject:tokens:end \*\//.exec(text);
    if (blk) text = text.replace(blk[0], '');
    const hits = text.split('\n').filter(line => TOKEN_DEF.test(line));
    if (hits.length) offenders.push(rel + ' ×' + hits.length);
  }
  if (offenders.length) problems.push('这些 CSS 自带令牌字面量（应只写 var(--token)，真源=src/ui/tokens.css）：' + offenders.join('、'));
  let comp = '';
  try { comp = read('src/ui/components/components.css'); } catch (err) { /* 缺文件由其它检查兜底 */ }
  if (comp && /@inject:tokens:start/.test(comp)) problems.push('components.css 又内嵌了令牌副本（页面直连 tokens.css，不需要它）');
  /* 面板深色：值只许落在调色板块一次，规则里一律 var(--khin-*)；与 tokens.css 同名的项值必须一致。 */
  let note = '';
  try { note = read('src/features/important-note.js'); } catch (err) { problems.push('important-note.js 读不到：' + err.message); }
  if (note) {
    const pEnd = note.indexOf('--kh-brand-soft: var(--khin-brand-soft);');
    if (note.indexOf('/* ---------- 面板深色调色板') < 0 || pEnd < 0) problems.push('面板深色调色板块不见了（深色值必须集中在这一块）');
    else {
      const tail = note.slice(pEnd);
      const dStart = tail.indexOf(':host([data-kh-theme="dark"]) .khin-panel');
      const dEnd = tail.indexOf('.khin-wrap[hidden]');
      const darkRegion = dStart >= 0 && dEnd > dStart ? tail.slice(dStart, dEnd) : '';
      const hexes = darkRegion.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      if (hexes.length) problems.push('面板深色规则里又写了 ' + hexes.length + ' 处色值（一律 var(--khin-*)，值只在调色板块落一次）：' + hexes.slice(0, 6).join(' '));
      /* 与 tokens.css 深色块逐项比对（同名项：khin-x ↔ --x） */
      let tokens = '';
      try { tokens = read('src/ui/tokens.css'); } catch (err) { problems.push('tokens.css 读不到：' + err.message); }
      const dk = /:root\[data-kh-theme="dark"\]\s*\{([\s\S]*?)\n\}/.exec(tokens);
      const dkMap = {};
      if (dk) {
        const re = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
        let m2;
        while ((m2 = re.exec(dk[1]))) dkMap[m2[1]] = m2[2].trim();
      }
      const PALETTE_PAIRS = [
        ['khin-bg', 'bg'], ['khin-bg-2', 'bg-2'], ['khin-card', 'card'], ['khin-card-2', 'card-2'],
        ['khin-border', 'border'], ['khin-border-2', 'border-2'],
        ['khin-text', 'text'], ['khin-text-2', 'text-2'], ['khin-text-3', 'text-3'], ['khin-text-4', 'text-4'], ['khin-text-5', 'text-5'],
        ['khin-brand', 'brand'], ['khin-brand-2', 'brand-2'], ['khin-brand-deep', 'brand-deep'],
        ['khin-brand-soft', 'brand-soft'], ['khin-brand-on-soft', 'brand-on-soft'],
        ['khin-ink-on-solid', 'btn-solid-ink'], ['khin-warn-ink', 'warn-ink'], ['khin-danger-ink', 'danger-ink'], ['khin-danger-soft', 'danger-soft'],
      ];
      if (dk) {
        for (const [mine, theirs] of PALETTE_PAIRS) {
          const mv = new RegExp('--' + mine + '\\s*:\\s*([^;]+);').exec(note);
          if (!mv) { problems.push('调色板缺 --' + mine); continue; }
          if (!(theirs in dkMap)) { problems.push('tokens.css 深色块缺 --' + theirs + '（调色板在跟谁对齐？）'); continue; }
          if (mv[1].trim() !== dkMap[theirs]) problems.push('深色值漂移：--' + mine + ' = ' + mv[1].trim() + '，tokens.css 深色 --' + theirs + ' = ' + dkMap[theirs]);
        }
      } else {
        problems.push('tokens.css 里找不到 :root[data-kh-theme="dark"] 块');
      }
    }
  }
  if (problems.length) bad('设计令牌不是单源', problems.join('\n      '));
  else ok('设计令牌单源（tokens.css 唯一真源，content.css 副本由脚本生成并逐字比对）');
}

/* ===== 文案与折叠单源（S6 · 2.0.23） ===== */

/* 为什么："所有数据只存本地" 曾有四五种写法（其中一句还带 ✅ emoji），面板标题与灯箱按钮
 * 写死在 important-note.js，欢迎页与设置页各写一套"展开全部"（判据一个是总条数、一个是屏幕真值）——
 * 同一件事有两个说法，改一处漏一处（INC-03 / INC-04 / DUP-06 / DUP-07 / DUP-08）。
 * 现在的契约：
 *   · 用户可见措辞的机器可读副本在 src/ui/ocr-copy.js，页面只写 data-kh-copy="键"；
 *   · 页面上出现的键必须真的定义（写错键不报错、只会静默空白）；
 *   · 零读者的死键保持删除；
 *   · 折叠的判据与文案在 src/ui/changelog-render.js 一处实现，两页只调不写；
 *   · Ctrl+Shift+S 是标签页级，两页统一说"本标签页"。 */
{
  const problems = [];
  const DEAD = ['minTip', 'rowsEmpty', 'riskDeep', 'riskDeepTip', 'riskScanningHead'];
  const txt = {};
  for (const rel of ['src/ui/ocr-copy.js', 'src/ui/changelog-render.js', 'src/features/important-note.js',
    'options/options.html', 'options/options.js', 'welcome/welcome.html', 'welcome/welcome.js']) {
    try { txt[rel] = read(rel); } catch (err) { problems.push(rel + ' 读不到：' + err.message); txt[rel] = ''; }
  }
  const ocr = txt['src/ui/ocr-copy.js'];
  const keys = new Set();
  {
    /* 只在 VIEW 对象体里认键：整份文件还有 render/sentenceOf 等函数，别把它们也算成键。
     * 键可能带引号，也可能缩进 2 或 4 格 —— 用块范围限定，不靠缩进猜。 */
    const vStart = ocr.indexOf('const VIEW');
    const vEnd = vStart >= 0 ? ocr.indexOf('\n  };', vStart) : -1;
    const viewSrc = vStart >= 0 && vEnd > vStart ? ocr.slice(vStart, vEnd) : ocr;
    const re = /^\s+(?:'([A-Za-z][A-Za-z0-9]*)'|([A-Za-z][A-Za-z0-9]*))\s*:/gm;
    let m;
    while ((m = re.exec(viewSrc))) keys.add(m[1] || m[2]);
  }
  if (!keys.has('localData')) problems.push('ocr-copy.js 缺 localData（"数据只存本地"的唯一措辞）');
  for (const k of DEAD) {
    if (new RegExp('\\b' + k + '\\s*:').test(ocr)) problems.push('死键 ' + k + ' 又回来了（零读者：要么删掉，要么补上真的读者）');
  }
  for (const rel of ['options/options.html', 'options/options.js', 'welcome/welcome.html', 'welcome/welcome.js']) {
    const s = txt[rel];
    if (/所有数据(仅|只)保存/.test(s)) problems.push(rel + ' 又自己写了"数据只存本地"（改走 data-kh-copy="localData"）');
    if (/不上传任何服务器|不埋点/.test(s)) problems.push(rel + ' 的隐私措辞与单源不一致（统一到 ocr-copy.js 那句）');
    if (/临时禁用本站|恢复当前站/.test(s)) problems.push(rel + ' 仍把 Ctrl+Shift+S 说成"本站/当前站"（它是标签页级，统一说"本标签页"）');
  }
  for (const rel of ['options/options.html', 'welcome/welcome.html']) {
    const s = txt[rel];
    const re = /data-kh-copy="([^"]+)"/g;
    let m, n = 0;
    while ((m = re.exec(s))) {
      n += 1;
      if (!keys.has(m[1])) problems.push(rel + ' 的占位键 ' + m[1] + ' 在 ocr-copy.js 里没有定义（上屏会是空白）');
    }
    if (!n) problems.push(rel + ' 一个 data-kh-copy 占位都没有（措辞又硬写在页面里了）');
  }
  if (!/src\/ui\/ocr-copy\.js/.test(txt['welcome/welcome.html'])) problems.push('欢迎页没加载 ocr-copy.js（占位会永远空着）');
  const note = txt['src/features/important-note.js'];
  if (!/KH\.OcrCopy\.VIEW\.panelTitle/.test(note)) problems.push('面板标题没走 ocr-copy.panelTitle（INC-04）');
  if (/khin-header-title">重要笔记/.test(note)) problems.push('面板标题又写死在模板串里');
  if ((note.match(/KH\.OcrCopy\.VIEW\.lb/g) || []).length < 7) problems.push('灯箱按钮文字没全部走 ocr-copy.lb*（上一张/下一张/缩小/放大/旋转/复位/打开）');
  const wel = txt['welcome/welcome.js'], opt = txt['options/options.js'], clr = txt['src/ui/changelog-render.js'];
  if (!/function foldControl\(box, btn, opts\)/.test(clr)) problems.push('changelog-render.js 里没有 foldControl（折叠的唯一实现）');
  if (!/R\.foldControl\(box, btn/.test(wel)) problems.push('欢迎页没调 foldControl（又开始自己数条目了）');
  if (/getComputedStyle/.test(wel)) problems.push('欢迎页又自己判断哪些条目被藏起来（判据只许在 changelog-render.js）');
  if (/展开全部（/.test(wel)) problems.push('欢迎页又自己拼"展开全部（N 条）"文案');
  if (!/mode: 'versions', total: list\.length, recent: RECENT/.test(opt)) problems.push('设置页没把 total/recent 交给 foldControl（又自己拼文案了）');
  if (/展开全部 ' \+ list\.length/.test(opt)) problems.push('设置页又自己拼"展开全部 N 个版本"文案');
  if (problems.length) bad('文案 / 折叠不是单源', problems.join('\n      '));
  else ok('文案与折叠单源（措辞在 ocr-copy.js、折叠在 changelog-render.js、快捷键统一"本标签页"）');
}
/* ===== 站点门禁单写通道（S3 · 2.0.22） ===== */

/* 为什么："关掉本站高亮"曾经有四条入口、两套存储（标签页级 session / 域名级 local），
 * 各自直写 siteDisabledMap，于是同一个开关在不同 UI 上说的不是同一件事（审计 CONF-01 / CONF-02）。
 * 现在的契约：判定只有一份（SiteRules.explain），写只有一条（后台 SITE_STATE_SET），
 * siteDisabledMap 全工程只有一个写入点，且只接受 http(s)。 */
{
  const problems = [];
  const dirs = ['src', 'background', 'content', 'popup', 'options'];
  const files = [];
  for (const d of dirs) {
    try { files.push(...walk(d, r => r.endsWith('.js'))); } catch (err) { /* 目录不存在就跳过 */ }
  }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const writers = [];
  let siteToggle = 0;
  let proto = '';
  for (const rel of files) {
    let code = '';
    try { code = strip(read(rel)); } catch (err) { continue; }
    const n = (code.match(/Store\.patch\(\{\s*siteDisabledMap/g) || []).length;
    if (n) writers.push(rel + ' ×' + n);
    if (/SITE_TOGGLE/.test(code)) siteToggle++;
    if (/SITE_STATE_SET\s*:/.test(code)) proto += rel + ' ';
  }
  if (writers.length !== 1) problems.push('siteDisabledMap 必须只有一个写入点，实际：' + (writers.join('、') || '零处'));
  else if (writers[0].indexOf('background/service-worker.js') !== 0) problems.push('唯一写入点必须在 background/service-worker.js，实际：' + writers[0]);
  if (siteToggle) problems.push('旧消息 SITE_TOGGLE 仍有 ' + siteToggle + ' 个文件引用（写通道必须只剩 SITE_STATE_SET）');
  if (!proto) problems.push('protocol.js 里找不到 SITE_STATE_SET 常量');
  let js = '';
  try { js = strip(read('options/options.js')); } catch (err) { problems.push('options.js 读不到：' + err.message); }
  if (js && /siteDisabledMap\s*\[[^\]]*\]\s*=/.test(js)) problems.push('设置页又自己拼 siteDisabledMap（应发 SITE_STATE_SET）');
  if (js && js.indexOf('SITE_STATE_GET') < 0) problems.push('设置页页头徽标没有走 SITE_STATE_GET 读通道');
  let html = '';
  try { html = read('options/options.html'); } catch (err) { /* 交付包可能不含设置页 */ }
  if (html && /id="btn-site-toggle"[^>]*disabled/.test(html)) problems.push('页头本站徽标写成了 disabled（又变回死按钮）');
  if (problems.length) bad('站点门禁不是单写通道', problems.join('\n      '));
  else ok('站点门禁单写通道（判定一份、写入一处、旧 SITE_TOGGLE 已清空）');
}

/* ===== 存储信封（S4 · 2.0.22） ===== */

/* 为什么：配置写盘曾经散落在后台与设置页各处（CONF-04），结构版本号只写不读（CONF-14），
 * 「重置」只清 5 个全局键里的 1 个（CONF-15）。现在契约：
 *   · 配置键只经 Store.patch 落盘（storage.js 是唯一信封）；缓存/簿记键有自己的写入者；
 *   · 导入端必须校验 meta.schemaVersion 并走 migrate 链；
 *   · reset 的键清单来自 GLOBAL_KEYS / STYLE_KEYS 常量；
 *   · theme 读到坏值要回写修正。 */
{
  const problems = [];
  /* 允许直接写 chrome.storage.local 的文件：信封本身 + 缓存键写入者。
   * 新增一个文件就不许再直接写 —— 先想清楚它写的是配置键还是缓存键。 */
  const CACHE_WRITERS = [
    'src/platform/storage.js',
    'src/core/channel.js',
    'background/entity.js',
    'background/policy.js',
    'background/jiuwen.js',
    /* 登记号核验缓存（khRegVerifyV1）：编号→公开登记信息，只写缓存键，配置一律 Store.patch（见 17i）。 */
    'src/features/reg-verify.js',
    /* service-worker 只写一个缓存键（khRiskAuditV1 深查结论，见下面的窄断言），配置键一律 Store.patch。 */
    'background/service-worker.js'
  ];
  const dirs = ['src', 'background', 'content', 'popup', 'options', 'offscreen'];
  const files = [];
  for (const d of dirs) {
    try { files.push(...walk(d, r => r.endsWith('.js'))); } catch (err) { /* 目录不存在就跳过 */ }
  }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const rawWriters = [];
  for (const rel of files) {
    let code = '';
    try { code = strip(read(rel)); } catch (err) { continue; }
    if (!/chrome\.storage\.local\.set\(/.test(code)) continue;
    if (CACHE_WRITERS.indexOf(rel) < 0) rawWriters.push(rel);
  }
  if (rawWriters.length) {
    problems.push('这些文件绕过 Store.patch 直接写 chrome.storage.local：' + rawWriters.join('、')
      + ' —— 配置键必须走 storage.js 的唯一信封；确实写缓存键就登记进 CACHE_WRITERS');
  }
  /* service-worker 的直写只允许后台唯一串行事务的两处缓存键：RISK_CACHE_KEY、REG_CACHE_KEY；不许写配置键。 */
  const swRaw = (() => { try { return strip(read('background/service-worker.js')); } catch (err) { return ''; } })();
  if (swRaw) {
    const swSets = (swRaw.match(/chrome\.storage\.local\.set\(/g) || []).length;
    if (swSets !== 2) problems.push('service-worker.js 直接写 storage 有 ' + swSets + ' 处（只允许深查、登记核验两处串行事务缓存键）');
    if (swRaw.indexOf('o[RISK_CACHE_KEY] = cur;') < 0) problems.push('深查缓存事务必须写 RISK_CACHE_KEY 缓存键');
    if (swRaw.indexOf('chrome.storage.local.set({ [REG_CACHE_KEY]: map }') < 0) problems.push('登记核验缓存事务必须写 REG_CACHE_KEY 缓存键');
  }
  let storage = '';
  try { storage = strip(read('src/platform/storage.js')); } catch (err) { problems.push('storage.js 读不到：' + err.message); }
  if (storage) {
    if (!/checkSchema\(data\)/.test(storage)) problems.push('importJSON 没调 checkSchema（结构版本只写不读）');
    if (!/this\.SCHEMA_VERSION/.test(storage.replace('SCHEMA_VERSION: 1,', ''))) problems.push('SCHEMA_VERSION 没有任何读取点');
    if (!/for \(const k of this\.GLOBAL_KEYS\)/.test(storage)) problems.push('reset 没有循环 GLOBAL_KEYS（又会只重置一个键）');
  }
  let theme = '';
  try { theme = strip(read('src/ui/theme.js')); } catch (err) { /* 交付包可能不含主题模块 */ }
  if (theme && theme.indexOf('KH.Store.patch({ uiTheme:') < 0) problems.push('theme.js 读到坏值没有回写修正');
  if (problems.length) bad('存储信封不是单源', problems.join('\n      '));
  else ok('存储信封单源（配置写入一处、结构版本有校验、reset 覆盖全部全局键、主题坏值回写）');
}

/* ===== 归一化单源（S5 · 2.0.22） ===== */

/* 为什么：体检 CONF-05 查出同一个「怎么算同一个值」被抄成多份 ——
 *   background/policy.js 的 flatLite（注释写「后台不能 import 内容脚本模块」，那是旧结构）、
 *   background/entity.js 的 normName、以及 policy/taiji/jiuwen 三份一模一样的 originOf。
 * 现在契约：文本归一只有 src/core/text-norm.js；origin 归一只有 src/core/host-net.js。
 * 这三处调用方允许保留同名薄包装（读代码时知道在做什么），但函数体必须是委托。 */
{
  const problems = [];
  const must = (rel, re, why) => {
    let code = '';
    try { code = read(rel); } catch (err) { problems.push(rel + ' 读不到：' + err.message); return; }
    if (!re.test(code)) problems.push(rel + '：' + why);
  };
  const mustNot = (rel, re, why) => {
    let code = '';
    try { code = read(rel); } catch (err) { return; }
    if (re.test(code)) problems.push(rel + '：' + why);
  };
  must('background/policy.js', /TN\.flatOf\(/, '文本归一必须调 KH.TextNorm.flatOf（不许自带折叠链）');
  mustNot('background/policy.js', /charCodeAt\(0\) - 0xfee0/, '仍留着旧的全角折半角内联实现');
  must('background/entity.js', /TN\.keyOf\(TN\.coreOf\(/, '名字归一必须调 KH.TextNorm（keyOf + coreOf）');
  must('background/entity.js', /String\.fromCodePoint\(/, '实体解码必须用 fromCodePoint（星平面字符）');
  must('background/service-worker.js', /'..\/src\/core\/text-norm\.js'/, 'service-worker 没有 importScripts text-norm');
  let sw = '';
  try { sw = read('background/service-worker.js'); } catch (err) { /* 上面已经报过 */ }
  if (sw) {
    const atNorm = sw.indexOf("'../src/core/text-norm.js'");
    const atPolicy = sw.indexOf("'policy.js'");
    if (atNorm < 0 || atPolicy < 0 || atNorm > atPolicy) problems.push('importScripts 顺序：text-norm 必须在 policy.js 之前装（policy 一加载就要用）');
  }
  must('src/core/host-net.js', /function originOf\s*\(/, 'origin 的唯一实现必须留在 host-net.js');
  for (const rel of ['background/policy.js', 'background/taiji.js', 'background/jiuwen.js']) {
    must(rel, /KH\.HostNet\.originOf\(/, 'originOf 必须委托 HostNet（不许自带 try-new-URL）');
    mustNot(rel, /new URL\(String\([a-z]+ \|\| ''\)\)\.origin/, '仍留着本地的 origin 实现');
  }
  if (problems.length) bad('归一化不是单源', problems.join('\n      '));
  else ok('归一化单源（文本归一只有 text-norm、origin 只有 host-net、调用方全是委托）');
}

/* ==================== 17. 交付包白名单 · 第三方双根 · 文档漂移（P4 · 2.0.23） ==================== */

/* 17a. 协议死消息零复活（删过的东西不许偷偷回来） */
{
  const proto = read('src/core/protocol.js');
  const DEAD = ['STATE_REPLY', 'REBUILD_REQUEST', 'REBUILD_DONE', 'DEBUG_HITS', 'ACTION_RESULT', 'OCR_SELFTEST'];
  const alive = DEAD.filter(k => new RegExp('\\b' + k + '\\b').test(proto));
  if (alive.length) bad('协议里复活了已删除的死消息：' + alive.join('、') + '（发送方与接收方要一起加回来，否则又是僵尸）');
  else ok('协议死消息零复活（STATE_REPLY / REBUILD_* / DEBUG_HITS / ACTION_RESULT / OCR_SELFTEST）');
}

/* 17b. 取键单源：KH.needMsg 缺键抛错；业务代码不许 || 'kh:...' 兜底 */
{
  const proto = read('src/core/protocol.js');
  if (!/function needMsg\s*\(/.test(proto) || !/KH\.needMsg\s*=\s*needMsg/.test(proto)) {
    bad('protocol.js 必须提供 KH.needMsg(name)：协议缺键要当场抛错，不许写 || kh: 字符串兜底');
  } else ok('协议取键单源（KH.needMsg 缺键抛错）');

  const FB = JS_RUNTIME
    .concat(walk('background', r => r.endsWith('.js')))
    .concat(walk('offscreen', r => r.endsWith('.js')))
    .concat(walk('options', r => r.endsWith('.js')))
    .concat(walk('popup', r => r.endsWith('.js')))
    .concat(walk('welcome', r => r.endsWith('.js')));
  const fb = [];
  for (const rel of FB) {
    read(rel).split(/\r?\n/).forEach((line, i) => {
      const code = codeOf(line);
      if (code && /\|\|\s*'kh:/.test(code)) fb.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 80));
    });
  }
  if (fb.length) bad('仍写着 || kh: 硬编码兜底（协议改名后会静默失联）：\n      ' + fb.slice(0, 10).join('\n      '));
  else ok('无 MSG 字符串兜底（业务代码只用 MSG.X / KH.needMsg）');
}

/* 17c. 交付层根不许长杂项目录（GATE-04）：白名单以 package.js 的 INCLUDE_DIRS 为准 */
{
  const pkgSrc = exists('scripts/package.js') ? read('scripts/package.js') : '';
  const inc = (/const INCLUDE_DIRS\s*=\s*\[([^\]]*)\]/.exec(pkgSrc) || [])[1] || '';
  const incDirs = (inc.match(/'([^']+)'/g) || []).map(s => s.replace(/'/g, ''));
  const ROOT_OTHER = ['dist', 'docs', 'e2e', 'release', 'scripts', 'tests', 'build', 'node_modules'];
  if (!incDirs.length) {
    bad('package.js 没有 INCLUDE_DIRS 白名单（出包回到排除法，杂项目录会默默上车）');
  } else {
    const stray = fs.readdirSync(root).filter((name) => {
      if (name[0] === '.') return false;
      if (!fs.statSync(rel2abs(name)).isDirectory()) return false;
      return incDirs.indexOf(name) < 0 && ROOT_OTHER.indexOf(name) < 0;
    });
    if (stray.length) bad('交付层根出现白名单外的目录（会跟着发版一起带上车）：' + stray.join('、') + '\n      要么加进 package.js 的 INCLUDE_DIRS，要么删掉');
    else ok('交付层根无杂项目录（白名单 ' + incDirs.length + ' 个目录，其余不进包）');
  }
}

/* 17d. 第三方产物双根白名单：只许 vendor/ 与 src/vendor/ */
{
  const all = [];
  (function scan(dir) {
    for (const name of fs.readdirSync(rel2abs(dir))) {
      if (dir === '.' && /^(node_modules|\.git|dist|e2e|release|\.tmp)$/.test(name)) continue;
      const r = dir === '.' ? name : dir + '/' + name;
      if (fs.statSync(rel2abs(r)).isDirectory()) scan(r); else all.push(r);
    }
  })('.');
  const third = all.filter(r => /\.wasm$/i.test(r) || /\.min\.js$/i.test(r) || /(^|\/)jsqr\.js$/.test(r));
  const strayThird = third.filter(r => !/^vendor\//.test(r) && !/^src\/vendor\//.test(r));
  if (strayThird.length) bad('第三方产物只许放在 vendor/ 或 src/vendor/（双根规则见 docs/README.md 的「第三方依赖放哪」）：' + strayThird.join('、'));
  else ok('第三方产物双根白名单（vendor/ · src/vendor/，共 ' + third.length + ' 个文件）');
}

/* 17e. 文档漂移锁：CONTEXT 的硬闸与权限面、docs/README 的「十条」与 vendor 规则 */
{
  const mf = JSON.parse(read('manifest.json'));
  const probs = [];
  let ctxSrc = '';
  try { ctxSrc = fs.readFileSync(path.join(root, '..', '..', 'CONTEXT.md'), 'utf8'); }
  catch (err) { probs.push('CONTEXT.md 读不到（工作区根，交付仓库上一层）：' + err.message); }
  if (ctxSrc) {
    const mcReq = /minimum_chrome_version[^\n]*?（当前\s*`(\d+)`/.exec(ctxSrc);
    if (!mcReq) probs.push('CONTEXT.md 找不到「minimum_chrome_version … （当前 NNN）」一句');
    else if (Number(mcReq[1]) !== Number(mf.minimum_chrome_version)) {
      probs.push('CONTEXT.md 写最低 Chrome ' + mcReq[1] + '，manifest 是 ' + mf.minimum_chrome_version);
    }
    const pm = /\*\*权限面固定\*\*：`([^`]+)`/.exec(ctxSrc);
    if (!pm) probs.push('CONTEXT.md 找不到「**权限面固定**：…」一行');
    else {
      const cp = pm[1].split(',').map(s => s.trim()).filter(Boolean).sort().join(',');
      const mp = (mf.permissions || []).slice().sort().join(',');
      if (cp !== mp) probs.push('CONTEXT.md 权限 [' + cp + '] ≠ manifest [' + mp + ']');
    }
  }
  let rd = '';
  try { rd = fs.readFileSync(path.join(root, '..', '..', 'docs', 'README.md'), 'utf8'); }
  catch (err) { probs.push('docs/README.md 读不到：' + err.message); }
  if (rd) {
    if (!/十条硬约束/.test(rd)) probs.push('docs/README.md 不再写「十条硬约束」（CONTEXT.md §3 是十条）');
    if (!/第三方依赖放哪/.test(rd)) probs.push('docs/README.md 缺「第三方依赖放哪」小节（vendor 双根规则没有家）');
  }
  if (probs.length) bad('文档与真源漂移（手抄的数字一定会烂）', probs.join('\n      '));
  else ok('文档漂移锁（CONTEXT 硬闸 ' + mf.minimum_chrome_version + ' / 权限六项 / README 十条 + 第三方依赖规则）');
}

/* 17f. 术语与版本号格式锁（2026-12-09 §6）：抓取范围只叫 fetchRange，版本号上屏只由 labelVersion 拼 */
{
  const probs = [];
  const files = walk('src', null).concat(walk('options', null), walk('popup', null), walk('welcome', null));
  for (const rel of files) {
    if (!/\.js$/.test(rel)) continue;
    const src = read(rel);
    if (/normalizeFetchScope/.test(src)) probs.push(rel + '：仍用旧名 normalizeFetchScope（应为 normalizeFetchRange）');
    if (/\bFETCH_SCOPES\b/.test(src) && !/LEGACY_FETCH/.test(rel)) {
      // config.js 的 LEGACY_FETCH_RANGES 注释里允许提到历史名，其余一律不许
      if (!/LEGACY_FETCH_RANGES|历史名|旧名/.test(src)) probs.push(rel + '：仍用旧名 FETCH_SCOPES（应为 FETCH_RANGES）');
    }
  }
  const render = read('src/ui/changelog-render.js');
  if (!/function labelVersion\(/.test(render)) probs.push('changelog-render.js 缺 labelVersion（版本号上屏会各自拼前缀）');
  if (!/labelVersion\(verRaw\)/.test(render)) probs.push('changelog-render.js 的 entryEl 没走 labelVersion(verRaw)');
  if (!/normVersion: normVersion/.test(render)) probs.push('changelog-render.js 没导出 normVersion');
  let rd2 = '';
  try { rd2 = fs.readFileSync(path.join(root, '..', '..', 'docs', 'README.md'), 'utf8'); } catch (err) { rd2 = ''; }
  if (rd2) {
    if (!/三个容易混的词/.test(rd2)) probs.push('docs/README.md 缺术语口径小节（适用范围 / 抓取范围 / @ 指向）');
    if (!/fetchRange/.test(rd2)) probs.push('docs/README.md 术语口径没点名 fetchRange');
  }
  if (probs.length) bad('术语与版本号格式漂移（又长出第二套叫法）', probs.join('\n      '));
  else ok('术语与版本号格式锁（fetchRange 单名 / labelVersion 单源 / README 口径表）');
}

/* 17g. 深查缓存的两把锁：
 * ①作用域（2.0.22.2 事故）：riskEnqueue 直接引用了只存在于 decorateRisk 的 RA，真实运行时抛
 *   ReferenceError，把「构图 → 深查入队」打断（面板空白 / 卡片半截）。源码正则断言拦不住，
 *   所以要求用到 RA 的四个方法各自声明，且测试里有「把函数抽出来真跑」的断言。
 * ②异步读缓存（2.0.22.4 用户 m05024）：缓存没读回来之前 cached 为空、retry 恒真，照旧入队就
 *   等于「查过的案例刷新 / 另开标签页又发一次」。入队必须走 riskShouldAutoSend 并带上 loading。 */
{
  const probs = [];
  const f = read('src/features/important-note.js');
  const declRe = /const RA = \(typeof KH !== 'undefined' && KH && KH\.RiskAudit\) \|\| null;/g;
  const n = (f.match(declRe) || []).length;
  if (n < 4) probs.push('important-note.js 里 RA 的声明只有 ' + n + ' 处（decorateRisk / loadRiskCache / riskFlush / riskEnqueue 各要一处）');
  let spec = '';
  try { spec = read('tests/specs/risk-inflight.test.js'); } catch (e) { spec = ''; }
  if (!/riskEnqueue 真跑一次不抛/.test(spec)) probs.push('risk-inflight.test.js 缺「真跑一次不抛」的执行型断言（纯正则看不出未声明变量）');
  if (!/if \(this\.riskShouldAutoSend\(\{[\s\S]{0,220}loading: this\._riskLoading/.test(f)) probs.push('入队判定没走 riskShouldAutoSend / 没带 loading：缓存没读回来就会重发一次');
  if (/if \(auto && key && retry && !checking && ready\) this\.riskEnqueue/.test(f)) probs.push('旧的无条件入队又回来了（不看缓存是否读完）');
  if (!/this\._riskMap = this\.mergeRiskMap\(this\._riskMap, obj \|\| \{\}\)/.test(f)) probs.push('读缓存必须是按 key 合并，不许整表替换（会盖掉读盘期间的 pending 占位）');
  if (!/刷新 \/ 新标签页不重发/.test(spec)) probs.push('risk-inflight.test.js 缺「缓存没读回来之前不发」的执行型断言');
      if (!/(?:this\.decorateRiskAll\(\);[\s\S]{0,160}this\.requestRefresh\('risk-cache'\)|this\.requestRefresh\('risk-cache'\); this\.decorateRiskAll\(\);)/.test(f)) probs.push('读完缓存没补跑 decorateRiskAll：重画命中「内容没变」时那次入队判定会被整段跳过');
  if (!/decorateRiskAll\(\) \{/.test(f)) probs.push('decorateRiskAll 方法不见了（补跑判定的唯一入口）');
  if (!/this\._riskLoading \? 1 : 0\]\.join/.test(f)) probs.push('深查签名没含 _riskLoading：读完那一刻签名不变，会被「没变化就返回」提前掐掉');
  if (!/缓存读完必须补跑判定/.test(spec)) probs.push('risk-inflight.test.js 缺「缓存读完补跑判定」的执行型断言');
  if (probs.length) bad('深查函数的作用域漂移（会以 ReferenceError 打断构图链路）', probs.join('\n      '));
  else ok('深查 RA 作用域 + 缓存读完补跑判定（执行型回归断言）');
}


/* 17h. PDF 抓取只碰「自己点出来的」标签（2.0.22.6 用户 m05859）：
 * 旧实现只要 opener 对得上 + 3 秒内就认领，用户在 9 秒窗口里自己开的页会被压后台 / 拨回原页 /
 * 关掉。现在靠合成点击信号（kh:pdf:synth）区分「我方点击」与「用户点击」：关标签、切前台、
 * 拨回原页三条路都先过 grabTouchable；onUpdated 不再有认领资格（更新事件也会送到早就存在的标签）。 */
{
  const probs = [];
  const f = read('background/service-worker.js');
  const spec = read('tests/specs/pdf-hit.test.js');
  const pf = read('src/core/protocol.js');
  if (!/PDF_GRAB_SYNTH: 'kh:pdf:synth'/.test(pf)) probs.push("protocol.js 缺 PDF_GRAB_SYNTH（'这次点击是插件合成的'唯一信号源）");
  if (!/function grabTouchable\(st, now\) \{/.test(f)) probs.push('grabTouchable 不见了：关标签 / 切前台 / 拨回原页就没有统一闸门');
  if (/if \(st\.click && st\.gotPdf\) closeTab\(st\.createdId\)/.test(f)) probs.push('旧的无条件关标签又回来了（用户在 9 秒窗口里自己开的 PDF 会被关）');
  if (!/if \(grabTouchable\(st, Date\.now\(\)\)\) \{ closeTab\(st\.createdId\); backToPage\(\); \}/.test(f)) probs.push('finish 里的关标签 / 切前台没走 grabTouchable');
  if (!/function grabSynthFresh\(st\)/.test(f) || !/if \(!grabSynthFresh\(st\)\) return;/.test(f)) probs.push('restoreThenFinish 没加「见过我方合成点击」闸：没点击过的会话产物会被拨回原页');
  if (!/PDF_GRAB_USER: 'kh:pdf:user'/.test(pf) || !/function pdfGrabUser\(msg, sender\)/.test(f)) probs.push('缺少 PDF_GRAB_USER 手势通知（用户点击不能中止自动会话，只能阻止其产物被认领）');
  if (!/PDF_GRAB_USEROPEN: 'kh:pdf:useropen'/.test(pf) || !/function pdfGrabUserOpen\(msg, sender\)/.test(f)) probs.push('缺少 PDF_GRAB_USEROPEN（用户手势当下自己开的窗要排除，异步产物仍认）');
  if (!/st\.gesturing/.test(f)) probs.push('mainWorldPdfHook 缺手势标记：用户点击后异步开出的 PDF 会被误判成用户操作');
  if (!/if \(id !== st\.createdId\) return;/.test(f)) probs.push('onUpdated 必须只更新已认下的标签');
  if (/if \(!st\.createdId\) \{ if \(!isOurs\(tab\)\) return; st\.createdId = id; \}/.test(f)) probs.push('onUpdated 又在认领新标签（用户自己的页刷新一下就被当抓取产物）');
  if (!/function pdfGrabSynth\(msg\)/.test(f) || !/\[MSG\.PDF_GRAB_SYNTH\]:/.test(f)) probs.push('后台缺 PDF_GRAB_SYNTH 的接收与接线');
  if (!/if \(armed\) \{ sendSynth\(\); st\.synthAt = Date\.now\(\); \}/.test(f)) probs.push('钩子没在有标记的控件上回「这次是我点的」');
  if (!/★ 关闭 \/ 切前台 \/ 拨回原页都只认/.test(spec)) probs.push('pdf-hit.test.js 缺「三条路都只认我方点击」的断言');
  if (!/grabTouchable：没有我方点击信号/.test(spec)) probs.push('pdf-hit.test.js 缺 grabTouchable 执行型断言');
  if (!/钩子只为自己合成的点击上报/.test(spec)) probs.push('pdf-hit.test.js 缺「isTrusted 用户点击不上报」的断言');
  if (probs.length) bad('PDF 抓取可能动到用户自己的标签（抢前台 / 拨回 / 误关）', probs.join('\n      '));
  else ok('PDF 抓取只碰自己点出来的标签（合成点击信号 + 三条路统一闸门）');
}

/* 17i. 登记号核验只走「综合查询」一路（2.0.22.7 用户 m06574 / m06795）：
 * 用户明确「不需要证书编号，第二个分页单独登记号认证号就能查」。verifySingle 那条路要证书编号、
 * 还多扣一档配额，已经从方案与代码里删掉 —— 这条红线负责别让它偷偷回来，同时钉住三件事：
 *   ① 只有一处发起站点请求（第二份真源＝两份配额账、两套失败口径）；
 *   ② token 只在后台这一次调用里用，内容脚本不许碰（否则插件存储里就有登录态）；
 *   ③ 失败不许落缓存（掉线一次把「查不到」钉 7 天，用户会以为编号是假的）。 */
{
  const probs = [];
  let sw = '';
  let rv = '';
  try { sw = read('background/service-worker.js'); } catch (err) { probs.push('service-worker.js 读不到：' + err.message); }
  try { rv = read('src/features/reg-verify.js'); } catch (err) { probs.push('reg-verify.js 读不到：' + err.message); }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const swC = strip(sw);
  const rvC = strip(rv);
  if (sw && !/searchTotalInfo/.test(swC)) probs.push('后台找不到 searchTotalInfo：核验通道整个不见了');
  if ((swC.match(/searchTotalInfo/g) || []).length > 1) probs.push('发起查询的地方不止一处（第二份真源：配额账与失败口径会分叉）');
  if (/verifySingle/.test(swC) || /verifySingle/.test(rvC)) probs.push('verifySingle 又回来了（用户口径：不需要证书编号）');
  if (/certificateNum/.test(swC) || /certificateNum/.test(rvC)) probs.push('证书编号字段又回来了（registerNum + certificateNum 双必填是旧口径）');
  if (!/X-Access-Token/.test(swC)) probs.push('后台没带 X-Access-Token：核验会一直 401');
  if (/pro__Access-Token/.test(rvC)) probs.push('内容脚本里出现了 token 键：登录态不许进页面侧');
  if (!/if \(isFirst && auto\)/.test(rvC)) probs.push('自动核验不再只查第一条（多编号卡会一次扣多次配额）');
  if (!/cacheable\(entry\.state\)/.test(rvC) || !/state === 'hit' \|\| state === 'miss'/.test(rv)) probs.push('失败态没有拦在缓存外（nologin/error 落盘会把「查不到」钉住）');
  if (!/if \(t && t\.active\) return;/.test(swC)) probs.push('关自己开的标签前没看 active：用户正在看那张页会被关（2.0.22.5/2.0.22.6 同一课）');
  const spec = (() => { try { return read('tests/specs/reg-verify.test.js'); } catch (err) { return ''; } })();
  if (!/唯一查询通道是 searchTotalInfo/.test(spec)) probs.push('缺「单通道 + 证书编号零出现」的断言');
  if (!/nologin 不落缓存/.test(spec)) probs.push('缺「失败不缓存」的断言');
  if (probs.length) bad('登记号核验可能走错通道 / 漏登录态 / 误扣配额', probs.join('\n      '));
  else ok('登记号核验单通道（只走综合查询、token 不进页面、失败不缓存）');
}

/* 17j. OCR 多遍扫描预算 + 引擎用量重建（2.0.22.8 用户 m07128「越用越卡」）：
 * 单张成本由"扫了几遍"决定（真机 decodes=5 ⇒ 24–29 s，decodes=1 ⇒ 5–13 s）；小图无条件 2× 是
 * 负收益（10.3 s/conf 72 对 5.2 s/conf 77）；40 张连续使用漂移 +32% 而 JS 堆增量为 0。
 * 这条红线钉住：①小图不再无条件放大（只看**去注释后**的代码，注释里提旧行不算）；
 * ②四个救援档的调用点都标 rescue；③预算按「档」记账；④drain 里按用量重建且重建后归零；
 * ⑤有执行型断言（正则拦不住"写了预算没人用"——2.0.22.2 的事故就是这么漏过去的）。 */
{
  const probs = [];
  let oc = '';
  try { oc = read('offscreen/ocr.js'); } catch (err) { probs.push('offscreen/ocr.js 读不到：' + err.message); }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const C = strip(oc);
  if (/if \(max <= SMALL_EDGE\) return 2;/.test(C)) probs.push('小图无条件 2× 又回来了（实测更慢且更不准，见策划案 §P0-2）');
  if (!/const budget = \{ maxRescue: 4, deadline: t1 \+ 12000/.test(C)) probs.push('救援预算块不见了（档数 4 + 12 s 超时）');
  if (!/if \(rescue\) budget\.rescue \+= 1;/.test(C)) probs.push('预算记账必须按「档」而不是按块（按块会让 5 条横带一档吃光预算）');
  const rescues = (C.match(/scanFrame\([^)]*true\)/g) || []).length;
  if (rescues < 4) probs.push('救援档调用点只有 ' + rescues + ' 处（整帧重采 / 切带 / 试转 / 倾斜共 4 处）—— 有档没标 rescue 就绕过了预算');
  if (!/if \(base\.stat\.lines === 0 && !tiny && budgetOk\(1\)\) \{/.test(C)) probs.push('整帧重采没先过 budgetOk');
  if (!/if \(!budgetOk\(1\)\) break;/.test(C)) probs.push('切带 / 试转 / 倾斜循环没挡预算');
  if (!/if \(shouldRebuildPpocr\(\)\) \{/.test(C)) probs.push('drain 里没有按用量重建（漂移遏制只剩会被节流的 setTimeout）');
  if (!/ppocrLoad\.decodes = 0; ppocrLoad\.ms = 0; ppocrLoad\.jobs = 0;/.test(C)) probs.push('重建后用量没归零：下一条任务会被立刻再判一次重建');
  if (!/warm: \{/.test(C)) probs.push('__khOcrDebug 缺 warm 读数');
  if (!/scans: \{ used: budget\.used/.test(C)) probs.push('回执没带 scans（面板/探针无法知道"试了几遍、是否提前收手"）');
  const spec = (() => { try { return read('tests/specs/ocr-long-image.test.js'); } catch (err) { return ''; } })();
  if (!/P0-1：救援档总预算（档数 \+ 12s 超时）真的会拦/.test(spec)) probs.push('缺 budgetOk 的执行型断言');
  if (!/P0-1\/P0-3：回执带预算读数/.test(spec)) probs.push('缺「scans 回执 + 引擎重建接线」的断言');
  if (probs.length) bad('OCR 多遍扫描可能又失控（单张变慢 / 越用越卡）', probs.join('\n      '));
  else ok('OCR 多遍扫描受预算约束（按档记账 + 救援档全标 + 到量重建引擎）');
}

/* 17k. P1：队列上限 / 全局进度与整体取消 / 面板预热 / 空闲回收双通道（2.0.22.9 用户 m07931）：
 * 真机闭环读数（.tmp/probe-warm.log）：24 张连续识别中引擎在 ROW 3/6/10/14/18/22 被销毁重建，
 * 对应"累计识别耗时破 60 s"，重建两三次之间没有尖峰 ⇒ P0-3 是真生效的，不是靠单测推断。
 * 这条红线钉住：①队列有上限且超限如实回 busy；②空闲回收有"用前判超龄"第二通道（定时器会被节流）；
 * ③预热先查模型缓存（打开面板绝不偷下 6.27MB）；④进度/取消有真实调用点与文案；
 * ⑤不许为了这件事新增 alarms 权限。 */
{
  const probs = [];
  let oc = '', img = '', note = '', cfg = '', sw = '', prot = '', man = '', runjs = '';
  try { oc = read('offscreen/ocr.js'); } catch (err) { probs.push('offscreen/ocr.js 读不到：' + err.message); }
  try { img = read('src/features/img-ocr.js'); } catch (err) { probs.push('src/features/img-ocr.js 读不到：' + err.message); }
  try { note = read('src/features/important-note.js'); } catch (err) { probs.push('important-note.js 读不到：' + err.message); }
  try { cfg = read('src/core/config.js'); } catch (err) { probs.push('config.js 读不到：' + err.message); }
  try { sw = read('background/service-worker.js'); } catch (err) { probs.push('service-worker.js 读不到：' + err.message); }
  try { prot = read('src/core/protocol.js'); } catch (err) { probs.push('protocol.js 读不到：' + err.message); }
  try { man = read('manifest.json'); } catch (err) { probs.push('manifest.json 读不到：' + err.message); }
  try { runjs = read('tests/run.js'); } catch (err) { probs.push('tests/run.js 读不到：' + err.message); }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const OC = strip(oc), IMG = strip(img), NOTE = strip(note), CFG = strip(cfg), SW = strip(sw), PROT = strip(prot);
  /* ① 队列上限 */
  if (!/const QUEUE_MAX = 12;/.test(OC)) probs.push('offscreen 队列上限不见了（一张 20 图的卡会把队列堆到几十条）');
  if (!/if \(queue\.length >= QUEUE_MAX\) return false;/.test(OC)) probs.push('队列满了没有如实回 false');
  if (!/if \(!accepted\) \{/.test(OC) || !/code: 'busy'/.test(OC)) probs.push('超限没回 busy（静默丢会让面板永远停在"排队中"）');
  /* ② 空闲回收第二通道 */
  if (!/const IDLE_MS = 60000;/.test(OC)) probs.push('空闲时长不是 60 s（隐藏文档的定时器会被节流，90 s 实测拖到两三分钟）');
  if (!/let ppocrLastUseAt = 0;/.test(OC)) probs.push('没有"最后一次使用时刻"，用前判超龄的第二通道就没了');
  if (!/Date\.now\(\) - ppocrLastUseAt > IDLE_MS/.test(OC)) probs.push('getPpocr 没在使用前判超龄（定时器被节流时这是唯一靠得住的闸）');
  if (!/if \(!queue\.length && ppocr\) touchPpocr\(\);/.test(OC)) probs.push('队排空后没重新起算空闲（会从"识别开始前"算，少算十几秒）');
  if (/"alarms"/.test(man)) probs.push('为了空闲回收加了 alarms 权限 —— 会触发权限六项硬闸，且本机实测不需要');
  /* ③ 预热：先查缓存，没齐不许下 */
  if (!/OCR_WARM: 'kh:ocr:warm'/.test(PROT)) probs.push('protocol 里没有 OCR_WARM（字面量散落各处就不算唯一真源）');
  if (!/async function warmPpocr\(\)/.test(OC)) probs.push('offscreen 没有预热实现');
  if (!/const ready = slots\.length > 0 && slots\.every/.test(OC)) probs.push('预热没有逐件确认 cached —— 打开面板会偷下 6.27MB');
  if (!/skipped: 'models-missing'/.test(OC)) probs.push('模型没齐时没如实回 skipped（假装预热成功会误导排查）');
  if (!/if \(msg\.type === MSG\.OCR_WARM\) return settle\(warmPpocr\(\)\);/.test(OC)) probs.push('OCR_WARM 没有 offscreen 分支');
  if (!/\[MSG\.OCR_WARM\]: \(\) => self\.OcrHost\.warm\(\)/.test(SW)) probs.push('service worker 没登记 OCR_WARM');
  if (!/ocrWarm: true,/.test(CFG)) probs.push('2026-12-28 用户口径：ocrWarm 必须默认开（设置页仍可显式关闭）');
  if (!/id="pf-ocrWarm"/.test(read('options/options.html'))) probs.push('设置页没有 OCR 预热开关（默认开必须可显式关闭）');
  if (!/regVerifyAuto: true,/.test(CFG)) probs.push('2026-12-28 用户口径：regVerifyAuto 必须默认开（设置页仍可显式关闭）');
  if (!/id="pf-regVerifyAuto"/.test(read('options/options.html'))) probs.push('设置页没有登记号自动核验开关（默认开必须可显式关闭）');
  if (!/_ocrWarmSent/.test(NOTE) || !/MSG\.OCR_WARM/.test(NOTE)) probs.push('面板没真的发预热（写了方法没人调用）');
  /* ④ 进度与取消 */
  if (!/progress\(\) \{/.test(IMG)) probs.push('ImgOcr 没有 progress()（面板无法显示"完成 n/共 N"）');
  if (!/cancelAll\(\) \{/.test(IMG)) probs.push('ImgOcr 没有 cancelAll()（用户没法整体取消）');
  if (!/it\.why = 'cancelled';/.test(IMG)) probs.push('取消没标 why=cancelled（会冒充识别失败）');
  if (!/type: MSG\.OCR_CANCEL, pageId: PAGE_ID/.test(IMG)) probs.push('取消没按 pageId 通知后台（同 tabId 的上一页会被误伤）');
  if (!/syncOcrProgress\(\)/.test(NOTE)) probs.push('面板没调用进度同步');
  /* ⑤ 测试登记（没登记就根本不跑） */
  if (!/ocr-p1\.test\.js/.test(runjs)) probs.push('tests/run.js 没登记 ocr-p1.test.js（写了也不会跑）');
  if (probs.length) bad('P1 的队列/预热/空闲回收可能又回退（越用越卡 / 打开面板偷下模型 / 取消了没生效）', probs.join('\n      '));
  else ok('P1 落地（队列上限 12 + busy · 空闲双通道不靠 alarms · 预热先查缓存 · 进度与整体取消有调用点）');
}

/* 17l. P2 + 隐私政策截断误判（2.0.22.9 用户 m08372）：
 * 真机证据（.tmp/probe-policy-ext.log）：frizdza 页面 68 万字节，MAX_HTML 40 万字正好切在 <script> 里、
 * 没有闭合标签 ⇒ 旧 stripHtml 的「成对删除」匹配不到、「删开标签」又把 <script> 本身吃掉 ⇒
 * 39.98 万字 base64/JS 被当正文，真正的中文正文被 MAX_TEXT 4 万字挤出局 —— 于是「抓了 4 万字却说没有标题和开发者」。
 * 另一个方向：抓到的正文被截断时不许下「不一致」的结论（没抓全就不能断言没有）。
 * 这条红线钉住：①未闭合 script 必须整段砍掉，且顺序在「删开标签」之前；②正文上限 12 万字且 truncated 一路到判定层；
 * ③标签页读取放宽到 45 秒并对空 body 兜底；④blob 图编码改 JPEG（PNG 实测 159.6 ms / 2.04 MB）；
 * ⑤onChange 可注销、manual 有上限、面板刷新合并到一帧。 */
{
  const probs = [];
  let pol = '', img = '', note = '', oc = '';
  try { pol = read('background/policy.js'); } catch (err) { probs.push('background/policy.js 读不到：' + err.message); }
  try { img = read('src/features/img-ocr.js'); } catch (err) { probs.push('src/features/img-ocr.js 读不到：' + err.message); }
  try { note = read('src/features/important-note.js'); } catch (err) { probs.push('important-note.js 读不到：' + err.message); }
  try { oc = read('offscreen/ocr.js'); } catch (err) { probs.push('offscreen/ocr.js 读不到：' + err.message); }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const POL = strip(pol), IMG = strip(img), NOTE = strip(note), OC = strip(oc);
  /* ① 截断切进 script：两条都在，且顺序对 */
  if (!/<(script|style|noscript|template)\b[^>]*>(?:(?!<\/\1\s*>)[\s\S])*$/i.test(POL)) probs.push('未闭合 script/style 的兜底不见了 —— 截断后又会出现 4 万字 base64 当正文');
  const iCut = POL.indexOf('(?:(?!<\\/\\1\\s*>)[\\s\\S])*$');
  const iPair = POL.indexOf('[\\s\\S]*?<\\/\\1\\s*>/gi');
  if (iCut > 0 && iPair > 0 && iCut > iPair) probs.push('未闭合块的兜底排在「成对删除」之后 —— 那时 <script> 已被删掉，永远匹配不到（frizdza 就是这么错的）');
  /* ② 正文上限与 truncated 接线 */
  if (!/const MAX_TEXT = 120000;/.test(POL)) probs.push('正文上限不是 12 万字（4 万字会把长政策的标题/开发者也截掉）');
  if (!/truncated: !!\(clipped \|\| text\.length >= MAX_TEXT\)/.test(POL)) probs.push('抓取成功时没标记 truncated —— 判定层无从知道「没抓全」');
  if (!/truncated: !!hit\.truncated/.test(POL)) probs.push('缓存命中丢了 truncated（第二次判定又会冤枉成「不一致」）');
  if (!/const TAB_DEADLINE_MS = 45000;/.test(POL)) probs.push('后台标签页上限不是 45 秒（慢站实测可到 14 秒才出正文，且还要给渲染/pdf 留余量）');
  if (!/C && typeof C\.policyMatch === 'function'.*C\.policyMatch\(h, hint\)/.test(POL)) probs.push('后台隐私正文比对没有走统一的 KH.Compare.policyMatch（退出后首次抓取会漏掉名称归一与正文核验）');
  if (!/document\.documentElement/.test(POL) || !/d && d\.innerText/.test(POL)) probs.push('body 为空时没退到 documentElement（SPA 空壳读不到正文）');
  if (!/<\[\^<>\]\*\$/.test(POL)) probs.push('没有丢掉「截断在属性中间」的残标签（base64 图标会变成正文）');
  if (!/const lt = cut\.lastIndexOf\("<"\)/.test(POL) || !/cut\.indexOf\(">", lt\) < 0/.test(POL)) probs.push('clipHtml 没退到未闭合标签的开头');
  if (!/const truncated = !!\(got && got\.ok && got\.truncated\);/.test(NOTE)) probs.push('判定层没接 truncated');
      if (!/const weakBody = !v\.ok && \(truncated \|\| !\(got && got\.ok\) \|\| bodyLen < 400\)/.test(NOTE)) probs.push('截断时仍会下「不一致」的结论（没抓全就不能断言没有）');
  /* ③ blob 图编码 */
  if (!/const CANVAS_MIME = 'image\/jpeg';/.test(IMG)) probs.push('blob 图又改回 PNG 了（实测 159.6 ms / 2.04 MB，主线程卡顿）');
  if (/toDataURL\('image\/png'\)/.test(IMG)) probs.push('canvasDataUrl 里还有 PNG 调用');
  if (!/const CANVAS_QUALITY = 0\.92;/.test(IMG)) probs.push('JPEG 质量常量不见了');
  if (!/const CANVAS_MAX_EDGE = 1600;/.test(IMG)) probs.push('编码上限没与 offscreen 的 MAX_EDGE 对齐（1200 会先压小，识别更差）');
  if (!/encodeMs: \(lastEncode && lastEncode\.ms\) \|\| 0/.test(IMG)) probs.push('编码耗时没进请求（卡在哪一步查不到）');
  /* ④ 监听不涨 + 表有上限 */
  if (!/listeners\.splice\(i, 1\)/.test(IMG)) probs.push('onChange 不返回注销函数（重载面板后旧回调还在被叫）');
  if (!/const MANUAL_MAX = 200;/.test(IMG)) probs.push('manual 表上限未与统一缓存口径 200 对齐（长会话只涨不降）');
  if (!/if \(manual\.size > MANUAL_MAX\) \{/.test(IMG)) probs.push('manual 超限没淘汰');
  /* ⑤ 诊断读数与面板合并 */
  if (!/queueMax: QUEUE_MAX/.test(OC) || !/resultCacheSize: resultCache\.size/.test(OC)) probs.push('诊断口缺队列/缓存读数');
  if (!/lastJobEndAt: lastJobEndAt/.test(OC) || !/decodesSinceWarm: ppocrLoad\.decodes/.test(OC)) probs.push('诊断口缺空闲时长/距上次重建的解码数（卡死排查只能靠猜）');
  if (!/function scheduleOcrFlush\(\)/.test(NOTE) || !/requestAnimationFrame\(flushOcrChanges\)/.test(NOTE)) probs.push('面板刷新又变回每条回执全量重算');
  if (/b && b\.textContent/.test(POL)) probs.push('标签页读取又退到 textContent（Nuxt 的 window.__NUXT__ 会被当成正文）');
  if (!/const MAX_EMPTY = 16;/.test(POL)) probs.push('空壳等待拍数不是 16（水合要 5–10 秒，9 拍会提前收手）');
  if (!/blank: true/.test(POL)) probs.push('空白页没和「打不开」区分开（用户分不清是 APP 内才能看还是抓取失败）');
  if (!/const scriptHeavy = \(\) => scriptChars > 0 && scriptChars >= flatLen\(\) \* 0\.6;/.test(POL)) probs.push('脚本中文串占多数时不再深读（takeaway 会停在 6364 字噪声上判「不一致」）');
  if (!/if \(extra\) \{ body \+= '\\n' \+ extra; scriptChars = Math\.max\(scriptChars, extra\.length\); \}/.test(POL)) probs.push('没统计脚本串占比，scriptHeavy 永远是 0');
  if (probs.length) bad('隐私政策仍会误判 / OCR 编码与观测可能回退', probs.join('\n      '));
  else ok('隐私政策截断不再误判（未闭合块先砍 + truncated 降级）；P2 落地（JPEG 编码 / 可注销监听 / 有上限表 / 诊断读数 / 面板合并刷新）');
}

/* 17z. 历史说明页公共资源不得重复内联（2026-12-16 体积红线）
 * 158 个富说明页曾经每个都复制同一套框架 CSS/JS，release/notes 涨到 26.5 MB 的主要来源。
 * 固定入口：scripts/release-notes-dedupe.js --write（内容寻址外置到 notes/assets，文案/版本一个不删）。 */
{
  const D = require('./release-notes-dedupe');
  try {
    const r = D.dedupeNotes({ dir: path.join(root, 'release', 'notes'), write: false });
    if (r.changed.length) {
      bad('历史说明页还有可外置的重复内联资源（' + r.changed.length + ' 页）：先运行 node scripts/release-notes-dedupe.js --write',
        r.changed.slice(0, 5).map((x) => x.file + ' ' + x.before + ' → ' + x.after + ' B').join('\n      '));
    } else {
      ok('说明页共享资源已去重（无重新长回来的重复内联 CSS/JS）');
    }
  } catch (err) {
    bad('说明页资源去重检查失败：' + (err && err.message || err));
  }
}

/* ------------------------------------------------------------------ 输出 */

/* README 里的「机械红线（N 项）」必须就是本次实测条数 —— 手写数字一定会烂（票 #42）。
 * 这条**不计入 passes**（否则自指、数字还会跟着变），红的时候照样进 errors ⇒ 退出码 1。 */
{
  const m = /机械红线（(\d+) 项/.exec(read('README.md'));
  if (!m) bad('README 里找不到「机械红线（N 项）」—— 文档数字没人核对（票 #42）');
  else if (Number(m[1]) !== passes.length) {
    bad('README 写机械红线「' + m[1] + ' 项」，本次实测 ' + passes.length + ' 项（加了红线就要同步 README.md）');
  }
}

console.log('\n=== meta-check · 关键词高亮 v2 ===\n');
passes.forEach(p => console.log('  ✓ ' + p));
if (warnings.length) console.log('');
warnings.forEach(w => console.log('  ⚠ ' + w));
if (errors.length) console.log('');
errors.forEach(e => console.log('  ✗ ' + e));
console.log('\n通过 ' + passes.length + ' · 警告 ' + warnings.length + ' · 错误 ' + errors.length);

if (errors.length) {
  console.log('\n红灯：禁止交付。\n');
  process.exit(1);
}
console.log('\n绿灯。\n');
