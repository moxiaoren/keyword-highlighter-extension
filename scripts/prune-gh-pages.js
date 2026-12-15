/* R-07 CLI：默认只读 dry-run；--apply 才会提交新的清理 commit（不改写历史）。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pruneGhPages } = require('./gh-pages-hygiene');
const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || (() => { try { return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return ''; } })();
if (!token) { console.error('✗ 缺少 GitHub 凭据：设置 GH_TOKEN 或先 gh auth login'); process.exit(1); }
let repo = 'moxiaoren/keyword-highlighter-extension';
const repoArg = args.find((a) => a.startsWith('--repo='));
if (repoArg) repo = repoArg.slice(7);
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { console.error('✗ --repo 必须是 owner/name'); process.exit(1); }
const [owner, name] = repo.split('/');
const manifests = {};
for (const f of ['latest.json', 'latest-beta.json', 'update.xml', 'update-beta.xml']) {
  manifests[f] = fs.readFileSync(path.join(ROOT, 'release', f), 'utf8');
}
pruneGhPages({ token, owner, repo: name, manifests, apply: APPLY, log: (m) => console.log('  ' + m) }).then((r) => {
  if (r.dryRun) console.log('✓ dry-run 通过；加 --apply 才会更新 gh-pages。');
  else if (r.changed) console.log('✓ gh-pages 已清理并复核，commit ' + r.commit);
  else console.log('✓ gh-pages 已是策略内最小集合，无需改动。');
}).catch((e) => { console.error('✗ ' + (e.message || e)); process.exitCode = 1; });
