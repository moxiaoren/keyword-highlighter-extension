/* scripts/gh-release.js — 给每个版本补 GitHub Release（V1.99.99.15）
 * ----------------------------------------------------------------------------
 * 为什么需要：gh-pages 只承载"自动更新源 + 安装包"，而**人**要看的是 Release 页
 * （历史版本、每个版本改了什么、直接下 zip/crx）。此前 Releases 长期停在老版本，
 * 每次发版都得手动补 —— 现在固化进脚本。
 *
 * 用法：
 *   node scripts/gh-release.js              # 当前 manifest.version：建/更新 release
 *   node scripts/gh-release.js --all        # 把 release/ 里所有有产物的版本都补齐（幂等）
 *   node scripts/gh-release.js --dry        # 只打印将要做什么
 *   node scripts/gh-release.js --prune-above=1.99.99.15   # 删掉版本号大于该值的 Release（含 tag）
 *   node scripts/gh-release.js --prune-test              # **删掉所有测试版 Release（四段版本号，含 tag）**
 *
 * 【用户口径（2026-11-09 更新）】**每个版本都建 Release**：测试版标 pre-release，稳定版标正式；
 * 正文与 HTML 说明页（`release/notes/v<版本>.html`，随 gh-pages 发布）**同源**——都取自
 * changelog.js，页尾再给一个「完整说明页」链接。稳定版正文仍是**这一段测试版要点的汇总**（见
 * stableNotes），不把十几条测试版说明原样铺上去。
 * （旧口径 2026-09「Release 只放稳定版」已作废；`--prune-test` 仅保留作清理用。）
 *
 * 设计要点：
 *   · **只给稳定版建 Release**：当前 manifest 是测试版（四段版本号）时直接跳过；
 *   · **幂等**：Release 已存在就更新说明、只补缺的附件（不会重复上传、不会报错退出）；
 *   · **说明取自 changelog.js（唯一来源）**，与扩展内"更新日志"逐字一致，不另写一份；
 *   · 附件：zip + crx（手动安装用）；老版本只有 zip 也能补；
 *   · tag 用 `v<version>`（测试版带 `-beta` 后缀，`release.yml` 靠它判通道），走 API 建在**发版时的默认分支 HEAD** 上——本脚本不读本地 git，
 *     仓库已经有完整历史（2026-10-29 之后），但 tag 指向哪个提交仍以 GitHub 上的 HEAD 为准；
 *     更精确的"版本 → 提交"由 `scripts/release-guard.js` 在出包成功后打的本地 tag 提供。
 * 凭据与 publish-gh.js 同一套（环境变量 GH_TOKEN / 工作区根目录 _gh_token.txt）。
 * ========================================================================= */
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { tagFor, inspectLocalAssets, validateRemoteAssets, syncAttachments, betaPackageNames } = require('./release-assets');

const ROOT = path.join(__dirname, '..');
const REL = path.join(ROOT, 'release');
const OWNER = 'moxiaoren';
const REPO = 'keyword-highlighter-extension';
const DRY = process.argv.indexOf('--dry') >= 0;
const ALL = process.argv.indexOf('--all') >= 0;
const PRUNE_ARG = (process.argv.find((a) => a.indexOf('--prune-above=') === 0) || '').split('=')[1] || '';
const PRUNE_TEST = process.argv.indexOf('--prune-test') >= 0;
/** 测试版 = 四段版本号（1.99.99.17 这种；稳定版是 1.99.100 / 2.0.0 三段） */
const IS_TEST_RE = /^\d+\.\d+\.\d+\.\d+$/;
const isTestVer = (v) => IS_TEST_RE.test(String(v).replace(/^v/, '').replace(/-beta$/, ''));

/** 版本号比较：`v1.99.99.15` 这类四段也支持；返回 -1/0/1 */
function cmpVer(a, b) {
  const p = (s) => String(s).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const A = p(a), B = p(b);
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i] || 0, y = B[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function readToken() {
  const cands = [
    path.join(ROOT, '..', '..', '_gh_token.txt'),
    path.join(ROOT, '..', '_gh_token.txt'),
    path.join(ROOT, 'release', '.gh_token')
  ];
  for (const f of cands) { try { if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim(); } catch (e) { /* next */ } }
  return '';
}
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || readToken();
const REQUEST_TIMEOUT_MS = Number(process.env.KH_GH_TIMEOUT_MS) > 0 ? Number(process.env.KH_GH_TIMEOUT_MS) : 30000;

async function timedFetch(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try { return await fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal })); }
  finally { clearTimeout(timer); }
}

async function api(method, url, body) {
  const res = await timedFetch(url.startsWith('http') ? url : 'https://api.github.com' + url, {
    method: method,
    headers: Object.assign({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'keyword-highlighter-gh-release'
    }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  return { ok: res.ok, status: res.status, json: json, text: text };
}
function die(m) { console.error('\n✗ ' + m); process.exit(1); }

/** changelog.js 是纯文案表 → 用 Function 取 CHANGELOG，不另写一份说明 */
function changelog() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'changelog.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  const fn = new Function('window', src + '\nreturn typeof CHANGELOG !== "undefined" ? CHANGELOG : (window.CHANGELOG || []);');
  try { return fn({}) || []; } catch (e) { return []; }
}
const NOTES_RE = /^\s*【([^】]+)】\s*/;

/** 测试版（1.99.99.x 这条测试线 / 四段版本号）标为 pre-release，稳定版不标。
 * **当前 manifest 版本例外**：它要是正式 Release，才会在 Releases 页显示成「Latest」——
 * 否则最新版会被一堆 pre-release 挤到列表后面（用户实测反馈过"看不出哪个是最新"）。 */
function isPre(v) { return /^\d+\.\d+\.\d+\.\d+$/.test(String(v)) || /^1\.99\./.test(String(v)); }

function notesFor(version, all) {
  const entry = (all || []).find((c) => String(c.version) === String(version));
  const items = (entry && entry.items) || [];
  if (!items.length) return '（本版说明见扩展内「帮助与隐私 → 更新日志」）';
  return items.map((s) => '- ' + String(s).replace(NOTES_RE, '**$1** ').trim()).join('\n');
}

/**
 * **稳定版说明 = 这一段测试版的汇总**（用户口径："稳定版更新内容是测试版重点总结"）。
 * 当前稳定版自己的条目按完整说明列出；「上一个稳定版 → 本版」之间的每个测试版由
 * `scripts/notes-summary.js` 统一整理（保留标签+正文、重复项只留最终形态），
 * 与说明页草稿注入用的是同一份数据，不再各写一套。
 */
function stableNotes(version, all) {
  const list = all || [];
  const self = list.find((c) => String(c.version) === String(version));
  const out = [];
  if (self && (self.items || []).length) {
    out.push(self.items.map((s) => '- ' + String(s).replace(NOTES_RE, '**$1** ').trim()).join('\n'));
  }
  const section = require('./notes-summary').markdown(list, version);
  if (section) {
    out.push(
      section
        .replace(require('./notes-summary').MARK_START, '')
        .replace(require('./notes-summary').MARK_END, '')
        .trim()
    );
  }
  return out.join('\n\n') || '（本版说明见扩展内「帮助与隐私 → 更新日志」）';
}

/**
 * 可注入的单个 Release 同步步骤。CLI 用真实 GitHub API，测试用内存假远端 +
 * 指定失败（PATCH/上传/最终对账）；返回值永远带 failed 列表，不把错误吞成“完成”。
 */
async function syncVersionTarget(input) {
  const {
    v, apiFn, uploadFn, log, dry = false, relDir = REL, owner = OWNER, repo = REPO,
    notes, pre, body, commitish, createPayload
  } = input;
  const tag = tagFor(v);
  const inv = inspectLocalAssets(v, { rel: relDir });
  if (!inv.ok) {
    for (const e of inv.errors) log('  ✗ ' + tag + '：' + e);
    return { status: 'failed', errors: inv.errors.slice() };
  }
  const assets = inv.assets;
  if (dry) { log('  · 将建/更新 ' + tag + '（白名单附件 ' + assets.length + ' 个：' + assets.map((a) => a.name).join(', ') + '）'); return { status: 'dry' }; }

  const exist = await apiFn('GET', '/repos/' + owner + '/' + repo + '/releases/tags/' + tag);
  if (!exist.ok && exist.status !== 404) return { status: 'failed', errors: ['查询 Release 失败 HTTP ' + exist.status] };
  let rel = null;
  let isNew = false;
  if (exist.ok && exist.json && exist.json.id) {
    const patched = await apiFn('PATCH', '/repos/' + owner + '/' + repo + '/releases/' + exist.json.id, {
      body: body, name: tag, draft: false, prerelease: pre
    });
    if (!patched.ok || !patched.json || !patched.json.id) return { status: 'failed', errors: ['更新 Release 说明失败 HTTP ' + patched.status] };
    rel = patched.json;
    log('  ↻ ' + tag + '：已存在 → 更新说明');
  } else {
    const payload = Object.assign({ tag_name: tag, name: tag, body: body, draft: false, prerelease: pre }, createPayload || {});
    const made = await apiFn('POST', '/repos/' + owner + '/' + repo + '/releases', payload);
    if (!made.ok || !made.json || !made.json.id) return { status: 'failed', errors: ['建 Release 失败 HTTP ' + made.status + '：' + String(made.text || '').slice(0, 160)] };
    rel = made.json;
    isNew = true;
    log('  ＋ ' + tag + '：新建');
  }

  const upload = async (asset, buf) => {
    const res = await timedFetch('https://uploads.github.com/repos/' + owner + '/' + repo + '/releases/' + rel.id + '/assets?name=' + encodeURIComponent(asset.name), {
      method: 'POST',
      headers: Object.assign({
        Accept: 'application/vnd.github+json',
        'Content-Type': /\.crx$/.test(asset.name) ? 'application/x-chrome-extension' : 'application/zip',
        'Content-Length': String(buf.length),
        'User-Agent': 'keyword-highlighter-gh-release'
      }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}),
      body: buf
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    return { ok: res.ok, status: res.status, json: json, text: text };
  };
  const sync = await syncAttachments({
    version: v, rel: relDir, remoteAssets: rel.assets || [], upload: uploadFn || upload,
    log: (m) => log('  ' + m)
  });
  if (!sync.ok) return { status: 'failed', errors: sync.errors.slice(), created: isNew ? 1 : 0, updated: isNew ? 0 : 1 };

  // 上传 API 返回后重新拉 Release：白名单、缺失、大小与摘要全部以线上最终状态为准。
  const finalRes = await apiFn('GET', '/repos/' + owner + '/' + repo + '/releases/tags/' + tag);
  if (!finalRes.ok || !finalRes.json) return { status: 'failed', errors: ['上传后拉取 Release 失败 HTTP ' + finalRes.status], created: isNew ? 1 : 0, updated: isNew ? 0 : 1 };
  const check = validateRemoteAssets(v, finalRes.json.assets || [], { rel: relDir, allowMissing: false });
  if (!check.ok) return { status: 'failed', errors: check.errors.slice(), created: isNew ? 1 : 0, updated: isNew ? 0 : 1 };
  log('  ✓ ' + tag + '：附件白名单核对通过（' + assets.map((a) => a.name).join('、') + '）');
  return { status: 'ok', created: isNew ? 1 : 0, updated: isNew ? 0 : 1, errors: [] };
}

async function main() {
  if (!TOKEN) die('缺少凭据：设置 GH_TOKEN，或把 token 放到工作区根目录 _gh_token.txt');
  if (!fs.existsSync(REL)) die('没有 release/ 目录 —— 先跑 node scripts/release.js');

  /* 凭据自检必须走**仓库级端点**：PAT 能读 /user，但 Actions 的安装令牌（secrets.GITHUB_TOKEN）
   * 读 /user 会被拒（403 Resource not accessible by integration）——那是安装令牌的正常行为，
   * 不代表凭据无效（2026-10-04 稳定通道 CI 首发实测：gh-release.js 因此把好好的发布判成失败）。 */
  const me = await api('GET', '/user');
  const repo = await api('GET', '/repos/' + OWNER + '/' + REPO);
  const who = (me.ok && me.json && me.json.login) ? me.json.login : 'Actions 安装令牌（无 /user 读权限，属正常）';
  if (!repo.ok) {
    if (!me.ok) die('token 无效或已过期（/user HTTP ' + me.status + '、/repos HTTP ' + repo.status + '）');
    die('读不到仓库（HTTP ' + repo.status + '）');
  }
  const def = (repo.json && repo.json.default_branch) || 'main';
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const cl = changelog();

  /* ① 清理模式：删 release + tag */
  if (PRUNE_ARG || PRUNE_TEST) {
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const r = await api('GET', '/repos/' + OWNER + '/' + REPO + '/releases?per_page=100&page=' + page);
      if (!r.ok || !r.json || !r.json.length) break;
      all.push.apply(all, r.json);
      if (r.json.length < 100) break;
    }
    /* `--prune-test`：删掉所有**测试版**（四段版本号）Release —— 用户口径"线上 Release 只放稳定版"；
     * `--prune-above=vX`：删掉版本号大于 X 的（当初用来清 2.x 那批失效测试版）。 */
    const targets = PRUNE_TEST
      ? all.filter((x) => isTestVer(x.tag_name))
      : all.filter((x) => cmpVer(x.tag_name, PRUNE_ARG) > 0);
    console.log((PRUNE_TEST ? '测试版（四段版本号）' : '大于 v' + PRUNE_ARG) + ' Release：' +
      (targets.length ? targets.map((x) => x.tag_name).join(', ') : '（无）'));
    for (const t of targets) {
      if (DRY) { console.log('  · 将删 ' + t.tag_name + '（id=' + t.id + '）'); continue; }
      const del = await api('DELETE', '/repos/' + OWNER + '/' + REPO + '/releases/' + t.id);
      console.log('  ' + (del.ok ? '已删 Release ' : '✗删除失败 ') + t.tag_name + (del.ok ? '' : '（HTTP ' + del.status + '）'));
      const tag = await api('DELETE', '/repos/' + OWNER + '/' + REPO + '/git/refs/tags/' + t.tag_name);
      console.log('    ' + (tag.ok ? '已删 tag ' : 'tag 未删 ') + t.tag_name + (tag.ok ? '' : '（HTTP ' + tag.status + '）'));
    }
    console.log('\n清理完成：' + (DRY ? '（dry run，未真的删）' : '删了 ' + targets.length + ' 个'));
    console.log('查看：https://github.com/' + OWNER + '/' + REPO + '/releases');
    return;
  }

  let versions = [];
  if (ALL) {
    const seen = {};
    for (const f of fs.readdirSync(REL)) {
      const m = /^keyword-highlighter(?:-beta)?-v(\d+\.\d+\.\d+(?:\.\d+)?)\.(?:zip|crx)$/.exec(f);
      if (m && !seen[m[1]]) { seen[m[1]] = 1; versions.push(m[1]); }
    }
    versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } else {
    versions = [manifest.version];
  }
  console.log('凭据用户：' + (me.json && me.json.login) + ' · 目标：' + versions.join(', ') + (DRY ? '（--dry 只打印）' : ''));

  let created = 0, updated = 0, skipped = 0;
  const failed = [];
  for (const v of versions) {
    /* 【2.0.8.21 修】测试版 tag 必须带 `-beta`：`release.yml` 靠它判定通道，
     * 没后缀会被当成稳定版，四段版本号直接被拒（「拒绝把测试版当稳定版发」）。 */
    const tag = tagFor(v);

    const notes = isTestVer(v) ? notesFor(v, cl) : stableNotes(v, cl);
    const page = 'https://' + OWNER + '.github.io/' + REPO + '/notes/v' + v + '.html';
    const body = notes + '\n\n---\n完整说明页（含门禁数字）：' + page +
      '\n\n安装：下载 `kh-autoupdate.bat`（见 [项目主页](https://' + OWNER + '.github.io/' + REPO + '/)）一键安装，' +
      '或下载本页 zip/crx 手动加载。\n';
    const pre = isTestVer(v);
    let commitish = def;
    try {
      const headMan = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8')).version;
      /* R-02：当前版本（含测试版）必须把 target_commitish 钉成精确的发布提交 SHA，
       * 不能只写 "main"（分支之后会前进，Release 就无法与源码提交对账）。历史版本才回退默认分支。 */
      if (headMan === v) commitish = execSync('git rev-parse HEAD', { cwd: path.join(__dirname, '..') }).toString().trim();
    } catch (e) { commitish = def; }
    const tagRef = await api('GET', '/repos/' + OWNER + '/' + REPO + '/git/ref/tags/' + tag);
    const createPayload = {};
    if (!(tagRef.ok && tagRef.json && tagRef.json.object)) createPayload.target_commitish = commitish;
    const result = await syncVersionTarget({
      v: v, apiFn: api, uploadFn: null, log: console.log, dry: DRY, relDir: REL,
      notes: notes, pre: pre, body: body, createPayload: createPayload
    });
    if (result.status === 'failed') {
      failed.push({ version: v, errors: result.errors });
      for (const e of result.errors) console.error('  ✗ ' + tag + '：' + e);
      continue;
    }
    if (result.status === 'dry') continue;
    created += result.created || 0;
    updated += result.updated || 0;
  }
  console.log('\n完成：新建 ' + created + ' · 更新 ' + updated + ' · 跳过 ' + skipped);
  console.log('查看：https://github.com/' + OWNER + '/' + REPO + '/releases');
  if (failed.length) {
    console.error('✗ GitHub Release 有 ' + failed.length + ' 个版本未通过附件/更新校验：' + failed.map((x) => x.version).join(', '));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((e) => { console.error('异常：', e && e.message); process.exitCode = 1; });
}

module.exports = { syncVersionTarget, inspectLocalAssets, validateRemoteAssets, betaPackageNames };
