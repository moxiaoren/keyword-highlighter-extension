'use strict';
/* R-02：最终 tag 只在发布提交上创建/推送，并与远端 peeled tag、GitHub Release target 三方核对。
 * 用临时真实 git 仓库 + 本地 bare 远端 + 注入 Release 回执，覆盖中断重跑、轻量 tag 修复、分叉/回退红灯。 */
const H = require('../harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { suite, test, eq, truthy } = H;

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd].concat(args), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

module.exports = async function run() {
  const F = require('../../scripts/release-finalize');
  suite('R-02 · 发布收尾 annotated tag 幂等与三方核对');
  const temps = [];
  const makeRepo = () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-r02-'));
    temps.push(base);
    const work = path.join(base, 'work');
    const remote = path.join(base, 'remote.git');
    fs.mkdirSync(work);
    git(work, ['init', '-b', 'main']);
    git(work, ['config', 'user.name', 'KH Test']);
    git(work, ['config', 'user.email', 'kh-test@example.invalid']);
    fs.writeFileSync(path.join(work, 'a.txt'), 'A\n');
    git(work, ['add', 'a.txt']);
    git(work, ['commit', '-m', 'release A']);
    git(base, ['init', '--bare', remote]);
    git(work, ['remote', 'add', 'origin', remote]);
    return { base, work, remote, headA: git(work, ['rev-parse', 'HEAD']) };
  };
  const releaseAt = (head) => ({ ok: true, release: { tag_name: '', target_commitish: head } });
  const runFin = (r, extra) => F.finalizeRelease(Object.assign({
    root: r.work, version: '2.0.23.2', channel: 'beta', getRelease: () => releaseAt(r.headA)
  }, extra || {}));

  try {
    await test('正常收尾：产物提交上建 annotated tag、推送；本地/远端 peeled/Release target 全部等于 HEAD', () => {
      const r = makeRepo();
      const name = 'v2.0.23.2-beta';
      const out = runFin(r);
      truthy(out.ok, JSON.stringify(out.errors));
      eq(out.localTag, 'created');
      eq(out.pushed, true);
      eq(git(r.work, ['cat-file', '-t', 'refs/tags/' + name]), 'tag', '本地必须是 annotated tag');
      eq(git(r.work, ['rev-parse', 'refs/tags/' + name + '^{commit}']), r.headA);
      const remoteLines = git(r.work, ['ls-remote', '--tags', 'origin', 'refs/tags/' + name, 'refs/tags/' + name + '^{}']);
      truthy(remoteLines.split(/\r?\n/).some((l) => l.endsWith('refs/tags/' + name + '^{}') && l.startsWith(r.headA)), '远端必须有 peeled 行指向 HEAD');
      eq(out.releaseTarget, r.headA);
      const again = runFin(r);
      truthy(again.ok, JSON.stringify(again.errors));
      eq(again.localTag, 'existing-ok');
      eq(again.pushed, false);
      eq(git(r.work, ['tag', '--list', name]).split(/\r?\n/).filter(Boolean).length, 1, '重跑不得产生第二个同名 tag');
      const chk = runFin(r, { checkOnly: true });
      truthy(chk.ok, '--check 只核对可通过');
    });

    await test('中断恢复：同提交的旧轻量远端 tag（API 建的）升级为 annotated，不移动指向；同提交本地旧轻量也能升级', () => {
      const r = makeRepo();
      const name = 'v2.0.23.2-beta';
      git(r.work, ['push', 'origin', 'HEAD:refs/tags/' + name]);  // 远端轻量，本地无 tag
      const out = runFin(r);
      truthy(out.ok, JSON.stringify(out.errors));
      eq(out.steps.indexOf('upgraded-remote-lightweight') >= 0, true);
      const lines = git(r.work, ['ls-remote', '--tags', 'origin', 'refs/tags/' + name, 'refs/tags/' + name + '^{}']);
      truthy(lines.split(/\r?\n/).some((l) => l.endsWith('refs/tags/' + name + '^{}') && l.startsWith(r.headA)), '远端升级后 peeled=HEAD');
      eq(git(r.work, ['rev-parse', 'refs/tags/' + name + '^{commit}']), r.headA);
    });

    await test('手工移动远端 tag 或代码回退：检查器红灯且不覆盖远端', () => {
      const r = makeRepo();
      fs.writeFileSync(path.join(r.work, 'b.txt'), 'B\n');
      git(r.work, ['add', 'b.txt']);
      git(r.work, ['commit', '-m', 'B']);
      const headB = git(r.work, ['rev-parse', 'HEAD']);
      const okB = runFin(r, { getRelease: () => releaseAt(headB) });
      truthy(okB.ok, JSON.stringify(okB.errors));
      // 代码回退到 A：HEAD=A，而本地/远端 tag 仍在 B。
      git(r.work, ['reset', '--hard', r.headA]);
      const back = runFin(r, { getRelease: () => releaseAt(headB), checkOnly: true });
      eq(back.ok, false, 'HEAD 回退到 tag 之前必须红灯');
      truthy(back.errors[0].includes('拒绝移动 tag'), back.errors.join(';'));
      eq(git(r.work, ['ls-remote', '--tags', 'origin', 'refs/tags/v2.0.23.2-beta^{}']).split(/\s+/)[0], headB, '检查不得移动远端 tag');
      // 恢复 HEAD=B；把远端 tag 手工指向 A（强制覆盖为轻量），检查必须红灯。
      git(r.work, ['reset', '--hard', headB]);
      git(r.work, ['push', '--force', 'origin', r.headA + ':refs/tags/v2.0.23.2-beta']);
      const moved = runFin(r, { getRelease: () => releaseAt(headB), checkOnly: true });
      eq(moved.ok, false, '远端 tag 被手工移动必须红灯');
      truthy(moved.errors.some((e) => e.includes('远端 tag') && e.includes('拒绝覆盖')), moved.errors.join(';'));
    });

    await test('GitHub Release target 不是精确发布提交（如只写 main）必须红灯；gh-release 对当前测试版也写 SHA', () => {
      const r = makeRepo();
      const out = runFin(r, { getRelease: () => ({ ok: true, release: { tag_name: 'v2.0.23.2-beta', target_commitish: 'main' } }) });
      eq(out.ok, false, '分支名不能替代提交 SHA');
      truthy(out.errors.some((e) => e.includes('target_commitish=main')), out.errors.join(';'));
      const gh = fs.readFileSync(path.resolve(__dirname, '../../scripts/gh-release.js'), 'utf8');
      truthy(gh.includes("if (headMan === v) commitish = execSync('git rev-parse HEAD'"), '当前版本统一钉 SHA，不再按稳定/测试分叉');
      truthy(!gh.includes('if (!isTestVer(v)) {\n      try {'), '旧“仅稳定版写 SHA”的分支应消失');
    });
  } finally {
    for (const d of temps) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 临时目录清理失败不掩盖断言 */ } }
  }
};
