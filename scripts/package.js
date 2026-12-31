/* scripts/package.js — 交付打包（zip 解压包）
 *
 * 用法：node scripts/package.js
 * 产物：dist/keyword-highlighter-v<manifest.version>.zip
 *
 * 为什么要脚本而不是手敲 zip：
 *   ① 打包前**强制**先跑 meta-check + 单测，红灯直接中止（防止把红灯版本交给用户）；
 *   ② 排除测试与工具（tests/ scripts/ dist/ 以及 *.md），只装扩展真正需要的东西；
 *   ③ 版本号从 manifest 读，避免"包名版本 ≠ 扩展版本"；
 *   ④ 包内统一多一层 `keyword-highlighter-extension/` 目录，解压即覆盖同一文件夹。
 *
 * 交付方式（用户既定）：zip 解压覆盖同一文件夹 → chrome://extensions 点 ⟳ 重新加载。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');       // latest.json 里的 sha256（与更新检测的校验口径一致）
const deterministicZip = require('./deterministic-zip');
const { execFileSync, spawnSync } = require('child_process');
const os = require('os');               // runGate 用**临时文件**收子进程输出（不用管道：受限沙箱会拒 spawn 的管道，EPERM）

const ROOT = path.join(__dirname, '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const VERSION = MANIFEST.version;
const PREFIX = 'keyword-highlighter-extension';

/** 交付包**白名单**（2026-12-09 P4）：默认拒绝，只有这里列出的才进包。
 *  为什么从“排除清单”翻成“白名单”：排除只挡已知杂物，交付层根上**新出现**的目录（实测踩到 3 个
 *  pip-* 临时目录）会默默进包；白名单默认拒绝，新东西必须显式加进来 —— 加的时候就得回答
 *  “这玩意儿该发版吗”。 */
const INCLUDE_DIRS = ['_locales', 'background', 'content', 'icons', 'offscreen', 'options', 'popup', 'src', 'vendor', 'welcome'];
const INCLUDE_FILES = ['manifest.json'];
/** 交付层根允许存在、但**不打包**的目录（出包产物 / 装置 / 文档仓） */
const ROOT_OTHER = ['dist', 'docs', 'e2e', 'release', 'scripts', 'tests', 'build', 'node_modules'];

const EXCLUDE_FILE_RE = /\.(md|log|map)$/i;
/** 私钥 / 证书 / 已签名包**一律不进交付包**。
 *  实测踩到过一次：发布脚本在仓库根建了 release/ 并在里面放了 key.pem，
 *  结果整包体积翻倍、**私钥被打进了分发包** —— 这类事故必须由代码兜死，不能靠记性。 */
const EXCLUDE_KEY_RE = /\.(pem|key|p12|pfx|crx|jks)$/i;
/** 凭据文件也绝不进交付包（万一有人把 token 放在仓库里） */
const EXCLUDE_TOKEN_RE = /(^|[._-])gh[_.-]?token|token.*\.txt$|^\.env/i;

/* ---------------- 应急开关 ----------------
 * 说明：这两个开关**只在真有急事时用**，平时出包必须让门禁全绿。
 * （旧版本这里没有任何参数解析，release-beta.js 传进来的 --skip-gates 被静默忽略 —— 已修） */
const ARGV = process.argv.slice(2);
const SKIP_GATES = ARGV.indexOf('--skip-gates') >= 0;   // 应急：连 meta-check / 单测 / integrity 一起跳过
const ALLOW_NON_GREEN = ARGV.indexOf('--allow-non-green') >= 0; // 唯一应急放行：非完整绿灯，须写入发布说明
const FORCE_FULL = ARGV.indexOf('--full') >= 0;         // 不信影响面结论时：强制全跑真浏览器回归
const RELEASE_GATE = require('./release-gate');
if (ARGV.indexOf('--skip-e2e') >= 0) {
  console.error('\n✗ --skip-e2e 已删除：真浏览器回归是发版必过项。确需应急请显式使用 --allow-non-green，并在发布说明保留非绿灯标记。');
  process.exit(1);
}

/* ---------------- 体积预算（B5，2026-11-01） ----------------
 * 为什么要有：2.0.8 的解压包 20.6 MB，其中 `vendor/` 占 18 MB、ORT wasm 单文件 14.2 MB（占 69%）。
 * 体积是一次性涨上去的——上一次加模型时没人拦，下一次再加就还是没人拦，直到某天装不上/慢到离谱。
 * 这里在**暂存之前**按真实文件大小算，超了就拒绝出包（不是警告）：
 *   ① 解压总量 ≤ 23 MB（2.0.21.8 加入 zxing wasm 0.9 MB，实测 22.17 MB，留约 0.8 MB 余量）
 *   ② 单文件 ≤ 15 MB（当前 14.24 MB，是那个 wasm；换更大模型必须显式改这里 + 在 RELEASE.md 记一笔）
 * 应急：`KH_SKIP_SIZE_BUDGET=1`（只跳过这两条，其它门禁照常）。 */
/* 【2.0.19.24】内置 pdf.js（vendor/pdfjs：库 + worker + cmaps 共约 3.1 MB）后解压体积约 23.9 MB，
 * 预算从 22 MB 抬到 26 MB —— 只为这一件事，别拿它装别的。
 * 【2.0.32】扫描件 PDF 的本地渲染 + OCR 回退沿用同一份 pdf.js（未新增依赖）：解压合计约 25.70 MB，预算维持 26 MB。 */
const SIZE_TOTAL_MAX = 26 * 1024 * 1024;
const SIZE_FILE_MAX = 15 * 1024 * 1024;
const SKIP_SIZE = process.env.KH_SKIP_SIZE_BUDGET === '1';

/** 体积预算检查（B5）。`node scripts/package.js --size-only` 可单独跑，不打包、不起浏览器。 */
function checkSizeBudget(files) {
  const mb = (n) => (n / 1024 / 1024).toFixed(2) + ' MB';
  if (SKIP_SIZE) {
    console.error('\n⚠️ KH_SKIP_SIZE_BUDGET=1：已跳过体积预算（解压 ≤' + mb(SIZE_TOTAL_MAX) + ' / 单文件 ≤' + mb(SIZE_FILE_MAX) + '）');
    return;
  }
  let total = 0;
  const rows = [];
  for (const f of files) {
    let st;
    try { st = fs.statSync(path.join(ROOT, f)); } catch (e) { continue; }
    total += st.size;
    if (st.size > SIZE_FILE_MAX) rows.unshift({ f, size: st.size, over: true });
    else rows.push({ f, size: st.size, over: false });
  }
  rows.sort((a, b) => (b.over - a.over) || (b.size - a.size));
  console.log('\n=== 体积预算（B5）===');
  console.log('  解压合计：' + mb(total) + ' / 上限 ' + mb(SIZE_TOTAL_MAX) + '（' + files.length + ' 个文件）');
  for (const x of rows.slice(0, 3)) console.log('  · ' + mb(x.size).padStart(9) + '  ' + x.f);
  const over = [];
  if (total > SIZE_TOTAL_MAX) over.push('解压合计 ' + mb(total) + ' 超过上限 ' + mb(SIZE_TOTAL_MAX));
  for (const x of rows) if (x.over) over.push(x.f + ' = ' + mb(x.size) + ' 超过单文件上限 ' + mb(SIZE_FILE_MAX));
  if (over.length) {
    console.error('\n✗ 体积超出预算，拒绝出包：');
    for (const s of over) console.error('  ' + s);
    console.error('  真要发这个体积：先在 package.js 里显式改 SIZE_TOTAL_MAX / SIZE_FILE_MAX，并在 RELEASE.md 记一笔为什么。');
    process.exit(1);
  }
  console.log('  ✓ 在预算内');
}

/* 自检入口：只看体积，不打包、不起浏览器（受限沙箱里也能跑） */
if (ARGV.indexOf('--size-only') >= 0) {
  checkSizeBudget(packageFiles().sort());
  process.exit(0);
}

/** 真浏览器回归需要本机有 Chromium 系浏览器（找不到就明确警告并跳过，不静默） */function findBrowser() {
  const cands = [
    process.env.KH_CHROME,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { /* 忽略 */ } }
  return null;
}

function walk(dir, out) {
  const abs = path.join(ROOT, dir);
  for (const name of fs.readdirSync(abs)) {
    const rel = dir === '.' ? name : dir + '/' + name;
    const st = fs.statSync(path.join(ROOT, rel));
    if (st.isDirectory()) {
      walk(rel, out);
    } else {
      if (EXCLUDE_FILE_RE.test(rel)) continue;
      if (EXCLUDE_KEY_RE.test(rel)) continue;          // 私钥/证书/签名包
      if (EXCLUDE_TOKEN_RE.test(rel)) continue;        // 凭据文件
      if (/^_/.test(path.basename(rel))) continue;      // 临时/调试文件
      out.push(rel);
    }
  }
  return out;
}

/* ---------------- 白名单文件清单 + 交付层根守卫 ----------------
 * 出包清单只从 INCLUDE_DIRS / INCLUDE_FILES 来：根上的 pip-* 之类杂项目录再也不会被顺手带上车
 * （它还会**直接把出包打红**，逼你先删掉或在 INCLUDE_DIRS 里说清为什么它该发版）。 */
function packageFiles() {
  for (const d of INCLUDE_DIRS) {
    if (!fs.existsSync(path.join(ROOT, d))) { console.error('✗ 白名单目录不存在：' + d); process.exit(1); }
  }
  for (const f of INCLUDE_FILES) {
    if (!fs.existsSync(path.join(ROOT, f))) { console.error('✗ 白名单文件不存在：' + f); process.exit(1); }
  }
  const unknown = fs.readdirSync(ROOT).filter((name) => {
    if (name[0] === '.') return false;
    const st = fs.statSync(path.join(ROOT, name));
    if (!st.isDirectory()) return false;          // 根层文件只有 manifest 进包；README 等不进包，也不用拦
    return INCLUDE_DIRS.indexOf(name) < 0 && ROOT_OTHER.indexOf(name) < 0;
  });
  if (unknown.length) {
    console.error('\n✗ 交付层根出现白名单外的目录：' + unknown.join('、'));
    console.error('  要么它该进包（加进 INCLUDE_DIRS），要么它是垃圾（删掉）。默认拒绝，不许默默带上车。');
    process.exit(1);
  }
  const out = INCLUDE_FILES.slice();
  for (const d of INCLUDE_DIRS) walk(d, out);
  return out.sort();
}

function copyInto(fromRel, toRoot) {
  const src = path.join(ROOT, fromRel);
  const dst = path.join(toRoot, PREFIX, fromRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

/* ---------------- 回归数字：只认本次打包**实测**到的门禁输出 ----------------
 * 用户 2026-10-04 裁决：发布文案里的回归数字「自动调整，不写死」。
 * 真源 = 本次打包**实际执行**的门禁进程 stdout 汇总行，而不是任何手写数字或存档文件：
 *   meta-check.js → `通过 N · 警告 M · 错误 E`（N = 机械红线项数）
 *   tests/run.js  → `通过 N · 失败 M`（单测条数）
 *   _e2e 真机两层 → 标题 `内容层真浏览器测试` / `UI 层真浏览器测试` 之后的 `通过 N · 失败 M`
 * 读不到的项**不写**；一项都读不到就整条【回归】不加（宁缺毋假，不留占位符）。 */
const GATE = { meta: '', unit: '', e2e: '' };
let gateSeq = 0;

/** 跑一个门禁脚本并**捕获**输出（原来用 stdio:'inherit'，数字读不回来）。
 *  输出照旧原样回显；退出码非 0 时抛出 —— 调用处的 try/catch 与旧行为完全一致。
 *  ⚠ 刻意**不用管道**：Windows 沙箱等受限环境下 spawn 的管道会被拒（实测 spawnSync EPERM），
 *    所以把 stdout/stderr 重定向到临时文件再读回。代价是回显变成"跑完一次性贴出"（非流式）。 */
function runGate(scriptPath, args, cwd) {
  const outFile = path.join(os.tmpdir(), 'kh-gate-' + process.pid + '-' + (gateSeq++) + '.out');
  const errFile = outFile.replace(/\.out$/, '.err');
  const fdOut = fs.openSync(outFile, 'w');
  const fdErr = fs.openSync(errFile, 'w');
  let r;
  try {
    r = spawnSync(process.execPath, [scriptPath].concat(args || []), {
      cwd: cwd || ROOT, stdio: ['ignore', fdOut, fdErr], maxBuffer: 64 * 1024 * 1024
    });
  } finally {
    fs.closeSync(fdOut);
    fs.closeSync(fdErr);
  }
  let out = '';
  let err = '';
  try { out = fs.readFileSync(outFile, 'utf8'); } catch (e) { /* 读不到就当没有 */ }
  try { err = fs.readFileSync(errFile, 'utf8'); } catch (e) { /* 读不到就当没有 */ }
  try { fs.rmSync(outFile, { force: true }); fs.rmSync(errFile, { force: true }); } catch (e) { /* 清理失败不影响出包 */ }
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  runGate.last = { out, status: r.status, signal: r.signal, error: r.error || null };
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(scriptPath + ' 退出码 ' + r.status);
  return out;
}

/** 拼【回归】行：读不到的项不写，全读不到返回 null（调用方据此**不加**这一行） */
function regressionLine() {
  const pick = (text, re) => { const m = String(text).match(re); return m ? Number(m[1]) : null; };
  const parts = [];

  /* 单测条数：tests/run.js → `通过 N · 失败 M`（可带 ` · 跳过 K`） */
  const units = pick(GATE.unit, /通过 (\d+) · 失败 \d+/);
  if (units !== null) parts.push('单测 **' + units + '** 条');

  /* 机械红线项数：meta-check.js → `通过 N · 警告 M · 错误 E` */
  const reds = pick(GATE.meta, /通过 (\d+) · 警告 \d+ · 错误 \d+/);
  if (reds !== null) parts.push('机械红线 **' + reds + '** 项');

  /* 两层是两个独立的测试进程（content.test.js / ui.test.js 各跑一次，各自从 0 计数），
   * 报告里的「通过 N」就是这一层自己的条数：
   *   内容层 = 「内容层真浏览器测试」报告里那一层的通过数；
   *   UI 层  = 「UI 层真浏览器测试」报告里那一层的通过数。
   * （曾经按「两层共用同一个累加器」做减法，把 UI 层 162 算成 162−87=75，说明里少报了一半。）
   * 任一层没跑（数 0 / 标题缺失 / --skip-e2e）就**整项不写**，不写 0 冒充结果。 */
  const mC = GATE.e2e.match(/内容层真浏览器测试[\s\S]*?通过 (\d+) · 失败 \d+/);
  const mU = GATE.e2e.match(/UI 层真浏览器测试[\s\S]*?通过 (\d+) · 失败 \d+/);
  const c = mC ? Number(mC[1]) : 0;
  const u = mU ? Number(mU[1]) : 0;
  if (c > 0 || u > 0) {
    const layers = [];
    if (c > 0) layers.push('内容层 ' + c);
    if (u > 0) layers.push('UI 层 ' + u);
    parts.push('真浏览器回归 **' + layers.join(' + ') + '**' + (E2E_VERDICT.emergency ? '（应急非绿灯）' : ''));
  }

  if (!parts.length) return null;
  return '【回归】' + parts.join(' · ') + '（本次打包实测，未跑到的项不列）';
}

let E2E_VERDICT = { ok: false, emergency: false, problems: [] };

function main() {
  console.log('=== 交付前自检 ===\n');
  if (SKIP_GATES) console.error('⚠️ --skip-gates：已跳过 meta-check / 单测 / integrity（仅限应急，别当常规手段）');

  // ① meta-check（红灯禁止出包）
  try {
    if (!SKIP_GATES) GATE.meta = runGate(path.join(ROOT, 'scripts/meta-check.js'));
  } catch (err) {
    console.error('\n✗ meta-check 红灯，禁止打包。');
    process.exit(1);
  }

  // ①b 更新日志与真源同步（CHANGELOG.md 由 src/ui/changelog.js 生成，不同步禁止出包）
  console.log('');
  try {
    if (!SKIP_GATES) execFileSync(process.execPath, [path.join(ROOT, 'scripts/changelog.js'), '--check'], { stdio: 'inherit', cwd: ROOT });
  } catch (err) {
    console.error('\n✗ CHANGELOG.md 与 src/ui/changelog.js 不同步，禁止打包（跑 `node scripts/changelog.js` 重新生成）。');
    process.exit(1);
  }

  // ② 单测
  console.log('');
  try {
    if (!SKIP_GATES) GATE.unit = runGate(path.join(ROOT, 'tests/run.js'));
  } catch (err) {
    console.error('\n✗ 单测失败，禁止打包。');
    process.exit(1);
  }

  // ②b 结构一致性（脚本/id/CSS 变量引用是否都成立）
  console.log('');
  try {
    if (!SKIP_GATES) execFileSync(process.execPath, [path.join(ROOT, 'tests/integrity.js')], { stdio: 'inherit', cwd: ROOT });
  } catch (err) {
    console.error('\n✗ 结构一致性检查失败，禁止打包。');
    process.exit(1);
  }

  // ②c 真浏览器回归（**用户规矩：改到哪个方面就回归哪个方面；不好判断就全量**）
  /* 两层保障：
   *   ① 与 meta-check / 单测 / integrity 同级 —— 红灯禁止打包（应急用 --skip-e2e）；
   *   ② **回归范围由 scripts/impact.js 按本次真实改动算**（基线哈希比对，无需 git）：
   *      它把改动文件映射到**方面**（hit 命中 / visual 渲染 / interact 交互 / fetch 抓取 /
   *      site 站点门禁 / ui 管理端 / data 数据层），再交给 e2e 按方面裁组；
   *      只动测试/脚本/文档 → none（不跑浏览器层）；
   *      **拿不准一律 all**（未知文件 / 影响面大的文件 / 没有基线）。--full 可强制全跑。 */
  /* 影响面裁组只服务开发期定点回归；发版固定跑两层全量，不能拿局部层冒充发布绿灯。 */
  const e2eSelector = '--aspects=all';
  if (ALLOW_NON_GREEN) console.error('\n⚠️ --allow-non-green：允许门禁非绿灯继续出包；这不会被记成完整通过。');
  {
    console.log('\n=== 变更影响面（scripts/impact.js）===');
    try {
      console.log(execFileSync(process.execPath, [path.join(ROOT, 'scripts/impact.js')], { encoding: 'utf8', cwd: ROOT }).trim());
      /* `--areas` 输出三级结论的"选择器片段"：`--areas=a,b` / `--aspects=x,y` / `--aspects=all` / `none`。
       * 三级顺序（区域 → 方面 → 全量）与区域表都在 scripts/regression-areas.js（单一真源）。 */
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/impact.js'), '--areas'], { encoding: 'utf8', cwd: ROOT }).trim();
    } catch (e) {
      console.error('⚠️ 影响面分析失败，保守按全量处理：' + (e && e.message));
      e2eSelector = '--aspects=all';
    }
    if (FORCE_FULL) console.log('\n--full：强制全跑（发版本来就固定全量）');
  }

  let e2eMissing = '';
  let e2eExit = 0;
  {
    /* 双路径：仓内 `e2e/`（2026-11-01 起，CI 与干净检出都靠它）**优先**；
     * 老工作区根的 `_e2e/` 作回退（那边的探针脚本不进仓）。
     * 判据不只看 run.js 在不在，还要看依赖装没装（`playwright-core` 不进仓）：
     * 仓内刚 clone 下来是没装依赖的，这时回退到老位置，别把本机出包卡死。
     * 两个都不可用 = 装置缺失：明确说"没跑"，绝不假装绿。 */
    const e2eCands = [
      path.join(ROOT, 'e2e'),
      path.join(ROOT, '..', '..', '_e2e')
    ];
    const usable = (d) => fs.existsSync(path.join(d, 'run.js')) &&
      fs.existsSync(path.join(d, 'node_modules', 'playwright-core'));
    const e2eDir = e2eCands.find(usable) || null;
    const e2eRun = e2eDir ? path.join(e2eDir, 'run.js') : path.join(e2eCands[0], 'run.js');
    console.log('\n=== 真浏览器回归（' + e2eRun + ' ' + e2eSelector + '）===');
    if (!e2eDir) {
      e2eMissing = '真机装置不可用（试过 ' + e2eCands.join(' 与 ') +
        '：要么没有 run.js，要么没装 playwright-core）';
    } else if (!findBrowser()) {
      e2eMissing = '本机找不到 Edge/Chrome，真浏览器回归未执行';
    } else {
      try {
        process.env.KH_RELEASE_GATE = '1';
        GATE.e2e = runGate(e2eRun, [e2eSelector], e2eDir);
      } catch (err) {
        if (runGate.last) { GATE.e2e = runGate.last.out || ''; e2eExit = runGate.last.status; }
        e2eMissing = '真浏览器回归失败：' + (err && err.message);
      } finally {
        delete process.env.KH_RELEASE_GATE;
      }
    }
  }
  E2E_VERDICT = RELEASE_GATE.judgeReleaseE2E(GATE.e2e, {
    allowNonGreen: ALLOW_NON_GREEN, exitCode: e2eExit, missingReason: e2eMissing
  });
  if (!E2E_VERDICT.ok && !ALLOW_NON_GREEN) {
    console.error('\n✗ 发版真机门禁未通过，禁止打包：\n   - ' + E2E_VERDICT.problems.join('\n   - '));
    console.error('   修好并重跑全量回归；确需应急只能用 --allow-non-green，并在发布说明保留非绿灯标记。');
    process.exit(1);
  }
  if (E2E_VERDICT.emergency) console.error('\n✗ ' + RELEASE_GATE.emergencyNotice(E2E_VERDICT));

  // ③ 暂存到 dist/stage-build/<PREFIX>/… 再压缩（避免 tar 的路径前缀问题）
  //    注意：暂存目录**不能**叫 `_stage` —— `_` 开头在扩展目录里是 Chromium 保留名，
  //    打包中途崩了会留下它，之后 `work/keyword-highlighter` 这个开发目录就再也加载不进浏览器了。
  console.log('\n=== 打包 v' + VERSION + ' ===');
  const files = packageFiles().sort();

  /* ③b 包内**任何一级**路径都不得以 `_` 开头（Chrome 只放行 `_locales` / `_metadata`）。
   *    否则浏览器加载时报 "Cannot load extension with file or directory name _xxx"。
   *    walk() 只挡了顶层 `_` 文件，`_` 目录会漏网 —— 出包前在这里兜死。 */
  const badPaths = files.filter((f) => f.split('/').some(
    (seg) => seg[0] === '_' && seg !== '_locales' && seg !== '_metadata'));
  if (badPaths.length) {
    console.error('\n✗ 包内含 `_` 开头的路径，Chromium 系浏览器会拒绝加载：');
    console.error('  ' + badPaths.join('\n  '));
    process.exit(1);
  }

  /* ③c 体积预算（B5，2026-11-01）：超了**拒绝出包**，别等用户装不上才发现 */
  checkSizeBudget(files);

  const distDir = path.join(ROOT, 'dist');  const stageDir = path.join(distDir, 'stage-build');
  rmrf(stageDir);
  fs.mkdirSync(stageDir, { recursive: true });
  for (const f of files) copyInto(f, stageDir);

  const zipPath = path.join(distDir, 'keyword-highlighter-v' + VERSION + '.zip');
  rmrf(zipPath);

  const stageInner = path.join(stageDir, PREFIX);
  let ok = false;
  try {
    /* R-06：纯 Node STORE ZIP（固定 mtime/权限/路径序），不再让 PowerShell/zip 写当前时间戳。 */
// stageDir 里已经由 copyInto 建好唯一顶层 PREFIX/；prefix 传空，避免生成 PREFIX/PREFIX 双层目录。
deterministicZip.zipDirectory(stageDir, '', zipPath);
    ok = fs.existsSync(zipPath);
  } catch (err) {
    console.error('压缩失败：' + (err && err.message));
  }

  rmrf(stageDir);

  /* ③ 顺带产出**发布清单 latest.json** —— 这是"zip 通道"的单一数据源。
   *    更新检测会读它拿版本 / 下载地址 / **SHA256** / 更新说明；发版时把它和 zip 一起丢到 gh-pages 即可。
   *    放在这里生成而不是手写：版本与哈希都必须与**这次真正打出来的包**一致，手写必然会漂移。
   *    `notes` 取自 src/ui/changelog.js 里当前版本的条目（唯一来源，不另写一份）；
   *    【回归】那一行**不写死**：数字由本次打包**实测**到的门禁输出注入（见 regressionLine()），
   *    读不到的项不写、全读不到就整条不加（用户 2026-10-04 裁决：自动调整，不写死）。 */
  try {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex').toUpperCase();
    fs.writeFileSync(path.join(distDir, 'SHA256SUMS'), hash.toLowerCase() + '  ' + path.basename(zipPath) + '\n', 'utf8');
    let notes = '';
    try {
      const clPath = path.join(ROOT, 'src', 'ui', 'changelog.js');
      const sandbox = { window: {} };
      const src = fs.readFileSync(clPath, 'utf8');
      new Function('window', src)(sandbox.window);
      const list = sandbox.window.CHANGELOG || [];
      const hit = list.filter((e) => String(e.version).replace(/^v/i, '') === VERSION)[0];
      if (hit && (hit.items || []).length) {
        /* 取**前三条**（changelog 的书写约定 = 最重要的写在最前，`【自检】` 那种收尾条放最后）。
         * 2026-10-05 修：旧实现是 `slice(-3).reverse()`（假设"新条目追加在末尾"），结果 2.0.1.4
         * 的头条「入口取消线上更新」进了 changelog 却没进站点 notes，顶上来的反而是末尾的【自检】数字。
         * 两处过滤：
         *   · `【保持不回退】` 是给维护者看的"没退化"备注，不是更新说明；
         *   · `【自检】` 的回归数字由 `regressionLine()` 按**本次打包实测**注入，手写的那条重复且会挤掉真变更。 */
        const real = hit.items
          .map((s) => String(s).replace(/`/g, ''))
          .filter((s) => s.indexOf('【保持不回退】') !== 0 && s.indexOf('【自检】') !== 0);
        notes = real.slice(0, 3).join('\n\n');
        if (notes.length > 900) notes = notes.slice(0, 900) + '…';
        /* 【回归】数字不写死：用本次打包**实测**到的门禁输出拼出来；一项都没有就整条不加。
         * 前置拼接（回归放最前）＝既有排版；截断在**前**、注入在**后**，实测数字不会被截掉。 */
        const regression = regressionLine();
        if (regression) notes = notes ? regression + '\n\n' + notes : regression;
      }
    } catch (e) { notes = ''; }
    if (E2E_VERDICT.emergency) {
      notes = RELEASE_GATE.emergencyNotice(E2E_VERDICT) + (notes ? '\n\n' + notes : '');
    }
    const BASE = 'https://moxiaoren.github.io/keyword-highlighter-extension';
    const latest = {
      version: VERSION,
      zip: BASE + '/' + path.basename(zipPath),
      crx: BASE + '/keyword-highlighter.crx',
      sha256: hash,
      notes: notes || ('v' + VERSION + ' 更新'),
      publishedAt: new Date().toISOString().slice(0, 10),
      htmlUrl: 'https://github.com/moxiaoren/keyword-highlighter-extension/releases'
    };
    const latestPath = path.join(distDir, 'latest.json');
    fs.writeFileSync(latestPath, JSON.stringify(latest, null, 2) + '\n', 'utf8');
    console.log('✓ 发布清单：dist/latest.json  （sha256=' + hash.slice(0, 16) + '…）');
    console.log('  发版动作：把 latest.json + update.xml + crx 一起放到 gh-pages 根目录（zip 只在 release.js 加了 --with-zip 时才跟着发）');
  } catch (e) {
    console.error('（latest.json 生成失败，不影响 zip：' + (e && e.message) + '）');
  }

  if (!ok) {
    console.error('\n✗ 打包失败：本机没有可用的压缩工具（Windows 需要 PowerShell，其它平台需要 zip）。');
    console.error('  可手动打包：把以下文件按同样目录结构压成 zip（顶层目录 ' + PREFIX + '/）：');
    console.error('  ' + files.join('\n  '));
    process.exit(1);
  }

  const size = fs.statSync(zipPath).size;
  console.log('\n✓ 产物：' + path.relative(ROOT, zipPath).replace(/\\/g, '/') +
    '  (' + files.length + ' 个文件, ' + (size / 1024).toFixed(1) + ' KB)');
  console.log('\n安装：解压覆盖到扩展所在文件夹 → chrome://extensions → 点 ⟳ 重新加载。');
  console.log('真浏览器验收请照 tests/BROWSER-CHECKLIST.md 逐条过一遍。');

  /* ④ 出包成功后，把当前状态记为**影响面基线**（scripts/impact.js 下次据此算范围）。
   *    刻意不在 --skip-gates / --skip-e2e 的应急运行时写：否则会把"没验过的改动"
   *    记成基线，下次就被判成"无改动"而跳过回归 —— 那等于把应急开关变成永久豁免。 */
  if (!SKIP_GATES && E2E_VERDICT.ok) {
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/impact.js'), '--write-baseline'], { stdio: 'inherit', cwd: ROOT });
    } catch (e) {
      console.error('⚠️ 写影响面基线失败（不影响本次出包）：' + (e && e.message));
    }
  } else {
    console.log('（应急运行：本次不更新影响面基线，下次出包仍会按完整改动算范围）');
  }
}

main();
