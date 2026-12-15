'use strict';
/* R-02：发布后的幂等收尾 —— 只有清单/说明/产物已经提交并发布，才在最终提交上打
 * annotated tag、推送，并核对 本地 tag^{} == 远端 tag^{} == HEAD == GitHub Release target。
 *
 * 用法：
 *   node scripts/finalize-release.js --beta
 *   node scripts/finalize-release.js --channel=stable
 *   node scripts/finalize-release.js --beta --check   # 只核对，不创建/不推送
 * 可注入 --remote=<name>（默认 origin）。拒绝移动指向其他提交的 tag；同提交的轻量远端 tag
 * 会被修正为 annotated tag（peeled commit 不变），保证中断重跑幂等。 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OWNER = 'moxiaoren';
const REPO = 'keyword-highlighter-extension';

function tagFor(version, channel) {
  return 'v' + version + (channel === 'beta' ? '-beta' : '');
}

function gitTry(root, args, opts) {
  const o = opts || {};
  try {
    const out = execFileSync('git', ['-C', root].concat(args), {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true, timeout: o.timeout || 30000
    }).trim();
    return { ok: true, out: out };
  } catch (err) {
    return { ok: false, out: '', error: ((err && (err.stderr || err.message)) || 'git 命令失败').toString().trim() };
  }
}

function inspectLocalTag(root, name, gitFn) {
  const g = gitFn || gitTry;
  const r = g(root, ['rev-parse', '-q', '--verify', 'refs/tags/' + name]);
  if (!r.ok || !r.out) return { exists: false, annotated: false, commit: '' };
  const type = g(root, ['cat-file', '-t', 'refs/tags/' + name]);
  const commit = g(root, ['rev-parse', 'refs/tags/' + name + '^{commit}']);
  return { exists: true, annotated: type.ok && type.out === 'tag', object: r.out, commit: commit.ok ? commit.out : '' };
}

function inspectRemoteTag(root, name, remote, gitFn) {
  const g = gitFn || gitTry;
  const ref = 'refs/tags/' + name;
  const r = g(root, ['ls-remote', '--tags', remote || 'origin', ref, ref + '^{}'], { timeout: 30000 });
  if (!r.ok) return { ok: false, error: r.error || 'ls-remote 失败', exists: false, annotated: false, commit: '' };
  let direct = '', peeled = '';
  for (const line of String(r.out || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{40})\s+(\S+)$/.exec(line.trim());
    if (!m) continue;
    if (m[2] === ref + '^{}') peeled = m[1];
    else if (m[2] === ref) direct = m[1];
  }
  if (!direct && !peeled) return { ok: true, exists: false, annotated: false, commit: '' };
  return { ok: true, exists: true, annotated: !!peeled, object: direct, commit: peeled || direct };
}

function getGithubRelease(name) {
  try {
    const out = execFileSync('gh', ['api', 'repos/' + OWNER + '/' + REPO + '/releases/tags/' + name], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true
    });
    return { ok: true, release: JSON.parse(out) };
  } catch (err) {
    return { ok: false, error: ((err && (err.stderr || err.message)) || 'GitHub API 失败').toString().trim() };
  }
}

/** 纯编排：所有 git/gh 交互可注入，便于故障注入回归。返回 report，调用方按 ok/checkOnly 决定退出。 */
function finalizeRelease(opts) {
  const root = opts.root;
  const version = String(opts.version || '').trim();
  const channel = opts.channel === 'beta' ? 'beta' : 'stable';
  const name = tagFor(version, channel);
  const checkOnly = !!opts.checkOnly;
  const remote = opts.remote || 'origin';
  const gitFn = opts.gitFn || gitTry;
  const getRelease = opts.getRelease || getGithubRelease;
  const report = { ok: false, name: name, version: version, channel: channel, checkOnly: checkOnly, steps: [], errors: [] };
  const fail = (msg) => { report.errors.push(msg); return report; };
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) return fail('版本号格式非法：' + version);
  if (channel === 'beta' && !/^\d+\.\d+\.\d+\.\d+$/.test(version)) return fail('测试版版本号必须是四段：' + version);
  const headR = gitFn(root, ['rev-parse', 'HEAD']);
  if (!headR.ok || !headR.out) return fail('无法取得 HEAD：' + (headR.error || ''));
  const head = headR.out;
  report.head = head;

  let local = inspectLocalTag(root, name, gitFn);
  if (local.exists && local.commit !== head) {
    return fail('本地 tag ' + name + ' 指向 ' + local.commit + '，不是当前发布提交 ' + head + '；拒绝移动 tag。若代码已回退，请核清线上版本后再人工处理。');
  }
  if (local.exists && local.annotated && local.commit === head) {
    report.localTag = 'existing-ok';
  } else if (checkOnly) {
    return fail(local.exists ? '本地 tag ' + name + ' 不是 annotated tag' : '本地缺少 tag ' + name);
  } else {
    if (local.exists) {
      /* 同提交的旧轻量 tag：仅替换本地对象为 annotated，不改指向。 */
      const del = gitFn(root, ['tag', '-d', name]);
      if (!del.ok) return fail('无法把同提交轻量本地 tag 转为 annotated：' + (del.error || ''));
    }
    const made = gitFn(root, ['tag', '-a', name, '-m', 'release ' + version + '（' + channel + ' 通道）']);
    if (!made.ok) return fail('创建 annotated tag 失败：' + (made.error || ''));
    local = inspectLocalTag(root, name, gitFn);
    if (!local.exists || !local.annotated || local.commit !== head) return fail('创建后复核本地 tag 失败');
    report.localTag = 'created';
    report.steps.push('created-local');
  }
  report.localTagCommit = local.commit;

  let remoteInfo = inspectRemoteTag(root, name, remote, gitFn);
  if (!remoteInfo.ok) return fail('读取远端 tag 失败：' + remoteInfo.error);
  if (remoteInfo.exists && remoteInfo.commit !== head) {
    return fail('远端 tag ' + name + ' 指向 ' + remoteInfo.commit + '，不是发布提交 ' + head + '；拒绝覆盖或移动已发布 tag');
  }
  if (!checkOnly) {
    if (!remoteInfo.exists) {
      const pushed = gitFn(root, ['push', remote, 'refs/tags/' + name], { timeout: 60000 });
      if (!pushed.ok) return fail('推送 tag 失败：' + (pushed.error || ''));
      report.pushed = true;
      report.steps.push('pushed-new');
    } else if (!remoteInfo.annotated) {
      /* 旧 gh-release 以 API 建的轻量 tag：peeled commit 已确认等于 HEAD，只升级成 annotated。 */
      const forced = gitFn(root, ['push', '--force', remote, 'refs/tags/' + name], { timeout: 60000 });
      if (!forced.ok) return fail('远端同提交轻量 tag 升级为 annotated 失败：' + (forced.error || ''));
      report.pushed = true;
      report.steps.push('upgraded-remote-lightweight');
    } else {
      report.pushed = false;
      report.steps.push('remote-already-annotated');
    }
  }
  remoteInfo = inspectRemoteTag(root, name, remote, gitFn);
  if (!remoteInfo.ok) return fail('推送后读取远端 tag 失败：' + remoteInfo.error);
  if (!remoteInfo.exists || remoteInfo.commit !== head) return fail('远端 tag 校验失败：未指向发布提交 ' + head);
  if (!remoteInfo.annotated && !checkOnly) return fail('远端 tag 仍不是 annotated tag');
  report.remoteTagCommit = remoteInfo.commit;
  report.remoteAnnotated = remoteInfo.annotated;

  const rel = getRelease(name);
  if (!rel || !rel.ok || !rel.release) return fail('读取 GitHub Release 失败：' + ((rel && rel.error) || '未找到 ' + name));
  const target = String(rel.release.target_commitish || '').trim();
  report.releaseTarget = target;
  report.releaseTag = rel.release.tag_name || '';
  if (report.releaseTag && report.releaseTag !== name) return fail('GitHub Release tag 名不一致：' + report.releaseTag);
  if (!/^[0-9a-f]{40}$/.test(target) || target !== head) {
    return fail('GitHub Release ' + name + ' 的 target_commitish=' + (target || '（空）') + '，不是发布提交 ' + head + '；无法证明 Release 与该提交一致');
  }
  report.ok = true;
  report.steps.push('verified-tri-match');
  return report;
}

function parseArgs(argv) {
  const out = { checkOnly: false, root: ROOT, remote: 'origin' };
  for (const a of argv || []) {
    if (a === '--beta') out.channel = 'beta';
    else if (a === '--stable') out.channel = 'stable';
    else if (a === '--check') out.checkOnly = true;
    else if (a.startsWith('--channel=')) out.channel = a.slice(10);
    else if (a.startsWith('--version=')) out.version = a.slice(10);
    else if (a.startsWith('--remote=')) out.remote = a.slice(9);
    else if (a.startsWith('--root=')) out.root = a.slice(7);
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.help) {
    console.log('用法: node scripts/finalize-release.js <--beta|--channel=stable> [--version=X] [--check] [--remote=origin]');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(a.root, 'manifest.json'), 'utf8'));
  const version = a.version || manifest.version;
  const channel = a.channel || (String(version).split('.').length === 4 ? 'beta' : 'stable');
  const report = finalizeRelease({ root: a.root, version: version, channel: channel, checkOnly: a.checkOnly, remote: a.remote });
  if (!report.ok) {
    console.error('✗ Release 收尾未通过：' + report.name);
    for (const e of report.errors) console.error('  · ' + e);
    process.exitCode = 1;
    return;
  }
  console.log('✓ ' + report.name + ' 三方一致');
  console.log('  本地 annotated tag → ' + report.localTagCommit);
  console.log('  远端 peeled tag    → ' + report.remoteTagCommit);
  console.log('  GitHub Release     → ' + report.releaseTarget);
  console.log('  HEAD               → ' + report.head + (a.checkOnly ? '（只核对）' : '（步骤：' + report.steps.join(' → ') + '）'));
}

if (require.main === module) main();

module.exports = { tagFor, gitTry, inspectLocalTag, inspectRemoteTag, getGithubRelease, finalizeRelease, parseArgs };
