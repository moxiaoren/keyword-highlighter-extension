/* ============================================================================
 * scripts/release-beta.js — **独立测试版**：自己的私钥 / 自己的扩展 ID / 自己的更新源
 * ----------------------------------------------------------------------------
 * 与 release.js 的区别（用户选的方案：两者彻底分开）：
 *
 *   release.js      → 正式版：用 release/key.pem 签名，ID = kpakjonpfookjchkfinfhkojiamjcedj
 *   release-beta.js → 测试版：用 release/key-beta.pem 签名，ID = ohjcaheamdifcldcofpblbejlpmgnhjc
 *
 * 测试版包在打包时会**改三处 manifest**：
 *   · `key`          = 测试版公钥（固定 ID：解压安装也认得出是同一个测试版扩展）
 *   · `update_url`   = …/update-beta.xml（测试版**走自己的自动更新通道** ✓）
 *   · `version_name` = "x.y.z beta"（扩展据此知道自己跑在测试通道，检查更新走测试清单）
 *
 * 好处：两个扩展完全隔离 —— 可同时安装、各自自动更新、测试版怎么折腾都不碰正式版 ✓
 * 代价（必须让测试者知道）：
 *   · 测试版是**另一个扩展**：晋级正式版后，装了测试版的人**不会**被自动升到正式版 ✗，
 *     需要卸载测试版再装正式版；
 *   · 测试版有**自己的 storage**：关键词/分组是空的，需要从正式版导出 JSON/CSV 再导入。
 *
 * 用法：
 *   node scripts/release-beta.js              # 出测试版产物到 release/
 *   node scripts/release-beta.js --skip-gates
 *   node scripts/publish-gh.js                # 推上线（与正式版同一个发布器）
 * ========================================================================= */

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const guard = require('./release-guard');
const tx = require('./release-transaction');

const ROOT = path.join(__dirname, '..');
const REL = path.join(ROOT, 'release');
const BASE = 'https://moxiaoren.github.io/keyword-highlighter-extension';
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
const SKIP_GATES = process.argv.indexOf('--skip-gates') >= 0;
const ALLOW_NON_GREEN = process.argv.indexOf('--allow-non-green') >= 0; // 唯一应急放行，写进非绿灯说明
if (process.argv.indexOf('--skip-e2e') >= 0) {
  console.error('\n✗ --skip-e2e 已删除：改用 --allow-non-green（会在发布说明醒目标明未过门禁）。');
  process.exit(1);
}
const TAG = 'v' + VERSION;   // 文件名里已有 beta，别重复

const KEY = path.join(REL, 'key-beta.pem');
const PUB = path.join(REL, 'key-beta.pub.txt');
const ZIP_NAME = 'keyword-highlighter-beta-' + TAG + '.zip';
const CRX_NAME = 'keyword-highlighter-beta-' + TAG + '.crx';

function log(m) { console.log(m); }
function die(m) { console.error('\n✗ ' + m); process.exit(1); }
function sha256(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase(); }

function findChromium() {
  const c = [
    process.env.KH_CHROME,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  for (const x of c) { try { if (fs.existsSync(x)) return x; } catch (e) { /* 忽略 */ } }
  return null;
}

/* 跨平台（与 release.js 同一口径）：win32 走 powershell，其余用 unzip / zip 系统命令。
 * 2026-11-05：DSH 沙箱里 `spawn powershell` 直接 EPERM（本机打包必踩），补一条 **python zipfile 兜底** ——
 * python 用的是系统解释器（与 node 同级放行），产物口径一致：解包到指定目录、压缩时包内顶层 = 目录名。
 * 顺序仍是 powershell 优先：有它就用它，行为和以前一个字不差。 */
function pyFallback(code, args) {
  execFileSync('python', ['-c', code].concat(args), { stdio: 'inherit' });
}
function extractZip(zipPath, destDir) {
  if (process.platform === 'win32') {
    try {
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        'Expand-Archive -Path "' + zipPath + '" -DestinationPath "' + destDir + '" -Force'], { stdio: 'inherit' });
    } catch (e) {
      pyFallback('import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', [zipPath, destDir]);
    }
  } else {
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', destDir], { stdio: 'inherit' });
  }
}
/* 压缩目录为 zip（包内顶层 = 目录名，与官方 Compress-Archive 行为一致） */
function makeZip(dir, zipOut) {
  if (process.platform === 'win32') {
    try {
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        'Compress-Archive -Path "' + dir + '" -DestinationPath "' + zipOut + '" -CompressionLevel Optimal -Force'], { stdio: 'inherit' });
    } catch (e) {
      const code = [
        'import sys,os,zipfile',
        'd,out=sys.argv[1],sys.argv[2]',
        'base=os.path.basename(d)',
        'z=zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED)',
        'for root,dirs,files in os.walk(d):',
        '    for f in files:',
        '        p=os.path.join(root,f)',
        '        z.write(p,os.path.join(base,os.path.relpath(p,d)))',
        'z.close()'
      ].join(String.fromCharCode(10));
      pyFallback(code, [dir, zipOut]);
    }
  } else {
    const base = path.basename(dir);
    const cwd0 = process.cwd();
    process.chdir(path.dirname(dir));
    try { execFileSync('zip', ['-q', '-r', zipOut, base], { stdio: 'inherit' }); }
    finally { process.chdir(cwd0); }
  }
}

(async () => {
  log('关键词高亮 · **独立测试版**   版本 ' + VERSION);
  if (!fs.existsSync(KEY)) die('缺测试版密钥：' + KEY + '\n  先生成一把：node scripts/release-beta.js 需要 release/key-beta.pem（见 RELEASE.md）');
  if (!fs.existsSync(PUB)) die('缺测试版公钥文本：' + PUB);
  fs.mkdirSync(REL, { recursive: true });

  /* ⓪ 事务前置（B6）：工作树干净 + 线上同名测试版未被占用（清单看 latest-beta.json）。
   * 事故背景见 scripts/release-guard.js 头注释（2.0.7.2 被同名版本顶掉）。 */
  {
    const allowDirty = process.argv.indexOf('--allow-dirty') >= 0;
    const allowReuse = process.argv.indexOf('--allow-reuse') >= 0;
    log('\n[0] 事务前置：工作树 / 版本占用');
    try {
      const clean = guard.assertCleanTree(ROOT, { allowDirty });
      if (!clean.checked) log('    ⚠️ ' + clean.reason);
      else if (clean.allowed) log('    ⚠️ --allow-dirty：带着 ' + clean.dirty + ' 个未提交改动发版');
      else log('    ✓ 工作树干净');
    } catch (e) {
      die('工作树不干净，拒绝发版：\n      ' + (e.detail || e.message) +
        '\n    修法：先 commit（或 stash）再发；确实要在脏树上发，加 --allow-dirty（不建议）。');
    }
    try {
      const v = await guard.assertVersionUnused({ version: VERSION, manifestUrl: BASE + '/latest-beta.json', allowReuse });
      if (!v.checked) log('    ⚠️ ' + v.reason);
      else if (v.reuse) log('    ⚠️ --allow-reuse：测试版 ' + VERSION + ' 线上已存在，正在覆盖');
      else log('    ✓ 测试版 ' + VERSION + ' 未被占用（线上当前 ' + v.online + '）');
    } catch (e) {
      die('版本占用检查未通过：' + e.message);
    }
  }

  /* ⓪b 发版口径（2026-11-12 用户要求）：说明页草稿 + html 必须在，缺一个就不许出包。 */
  {
    log('\n[0b] 发版口径：说明页');
    const r = require('./release-audit').audit({ root: ROOT, version: VERSION });
    if (!r.ok) {
      die('发版口径断言未通过：\n      ' + r.errors.join('\n      ') +
        '\n    修法：先写 .tmp/notes/v' + VERSION + '.md，用 am 渲染成 release/notes/v' + VERSION + '.html，再出包。');
    }
    log('    ✓ 说明页草稿与 html 都在（' + VERSION + '）');
  }

  /* ① 门禁 + 常规打包（复用正式版那套，保证产物内容一致） */
  {
    const pkgArgs = [];
    if (SKIP_GATES) pkgArgs.push('--skip-gates');
    if (ALLOW_NON_GREEN) pkgArgs.push('--allow-non-green');
    log('\n[1] 门禁 + 打包（复用 package.js）' + (ALLOW_NON_GREEN ? '（⚠ 应急非绿灯）' : ''));
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/package.js'), ...pkgArgs], { cwd: ROOT, stdio: 'inherit' });
  }
  const srcZip = path.join(ROOT, 'dist', 'keyword-highlighter-v' + VERSION + '.zip');
  if (!fs.existsSync(srcZip)) die('没找到打包产物：' + srcZip);

  /* ② 解包 → 改 manifest 三处 → 重打成"测试版 zip" */
  log('\n[2] 改 manifest（key / update_url / version_name）并重打成测试版包');
  const work = path.join(ROOT, 'dist', '_beta');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  extractZip(srcZip, work);
  const inner = path.join(work, 'keyword-highlighter-extension');
  const mfPath = path.join(inner, 'manifest.json');
  if (!fs.existsSync(mfPath)) die('包里没有 manifest.json');
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  mf.key = fs.readFileSync(PUB, 'utf8').trim();                 // 固定测试版 ID
  mf.update_url = BASE + '/update-beta.xml';                    // 测试版自己的自动更新源
  mf.version_name = VERSION + ' beta';                          // 扩展据此走测试通道
  fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2) + '\n', 'utf8');
  log('    key（固定 ID）/ update_url=' + mf.update_url + ' / version_name=' + mf.version_name);

  const betaZip = path.join(REL, ZIP_NAME);
  fs.rmSync(betaZip, { force: true });
  makeZip(inner, betaZip);
  log('    release/' + ZIP_NAME + '  sha256=' + sha256(betaZip).slice(0, 16) + '…');

  /* ③ 用测试版私钥签 crx */
  log('\n[3] 用测试版密钥签 crx');
  const browser = findChromium();
  let crxOk = false;
  fs.rmSync(path.join(REL, CRX_NAME), { force: true });
  if (!browser) log('    ✗ 本机没找到 Chrome/Edge，无法签测试版 crx');
  else {
    try {
      execFileSync(browser, ['--pack-extension=' + inner, '--pack-extension-key=' + KEY, '--no-message-box'], { stdio: 'inherit' });
      const produced = inner + '.crx';
      if (fs.existsSync(produced)) { fs.copyFileSync(produced, path.join(REL, CRX_NAME)); fs.rmSync(produced, { force: true }); crxOk = true; log('    release/' + CRX_NAME); }
      else log('    ⚠️ 浏览器没产出 crx');
    } catch (e) { log('    ⚠️ 打 crx 失败：' + (e && e.message)); }
  }
  fs.rmSync(work, { recursive: true, force: true });
  // 失败即停：不能写下 zip-only 的新清单，更不能把这个版本打成 tag。
  tx.assertBetaSigned({ crxOk, reason: browser ? '浏览器打包失败或没有产出 crx' : '本机没找到 Chrome/Edge' });

  /* ④ 测试版自己的配置：latest-beta.json + update-beta.xml */
  log('\n[4] 生成测试版配置');
  const betaId = (() => {
    const b64 = fs.readFileSync(PUB, 'utf8').trim();
    const der = Buffer.from(b64, 'base64');
    const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
    let id = ''; for (const c of hex) id += String.fromCharCode(97 + parseInt(c, 16));
    return id;
  })();
  const latest = {
    version: VERSION,
    channel: 'beta',
    zip: BASE + '/' + ZIP_NAME,
    sha256: sha256(betaZip),
    notes: '测试版 ' + VERSION,
    publishedAt: new Date().toISOString().slice(0, 10),
    htmlUrl: 'https://github.com/moxiaoren/keyword-highlighter-extension/releases'
  };
  fs.writeFileSync(path.join(REL, 'latest-beta.json'), JSON.stringify(latest, null, 2) + '\n', 'utf8');
  log('    release/latest-beta.json（版本 ' + VERSION + '）');
  if (crxOk) {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">',
      '  <app appid="' + betaId + '">',
      '    <updatecheck codebase="' + BASE + '/' + CRX_NAME + '" version="' + VERSION + '" />',
      '  </app>',
      '</gupdate>',
      ''
    ].join('\n');
    fs.writeFileSync(path.join(REL, 'update-beta.xml'), xml, 'utf8');
    log('    release/update-beta.xml（appid=' + betaId + ' ← 测试版自己的 ID）');
  }

  /* ⑤ 收尾：自动打 tag（只打本地，推不推由人决定） */
  {
    const t = guard.tagRelease(ROOT, VERSION, { channel: 'beta' });
    if (t.tagged) log('\n    ✓ 已打 tag ' + t.name + ' → ' + t.commit + '（要触发 CI 构建再 `git push origin ' + t.name + '`）');
    else log('\n    · ' + t.reason);
  }

  log('\n测试版产物：release/' + ZIP_NAME + '、latest-beta.json' + (crxOk ? '、' + CRX_NAME + '、update-beta.xml' : ''));
  log('发布：node scripts/publish-gh.js');
  log('安装给测试者：拖 crx 进 chrome://extensions（或解压 zip 用「加载已解压的扩展程序」）');
  log('⚠️ 测试版是**另一个扩展**（ID ' + betaId + '）：与正式版可共存，但晋级正式版后不会被自动升级，需手动换装。');
})().catch((e) => die('异常：' + (e && e.message)));
