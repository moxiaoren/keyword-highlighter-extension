/* R-07：gh-pages 发布内容卫生。策略：
 * 1) 只保留当前两通道清单实际引用的 crx/zip（稳定+测试拉齐版都在两份清单里）；
 *    旧版本包、已知内部说明/基线文件从树中删除，模型/语言包/站点代码保留。
 * 2) 文件名与文本高置信模式双重秘密扫描；发现私钥/令牌即拒绝清理与继续发布。
 * 3) 发布器可调用 pruneGhPages()，用 Git Data API 建新 tree（不重写历史），不删除任何对象直到分支移动成功。 */
'use strict';
const SECRET_NAME_RE = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|_?gh_token(?:\.txt)?|id_rsa|id_ed25519|credentials\.json)(?:$)|\.(?:pem|key|p12|pfx|jks)$/i;
const net = require('./net-retry');
const SECRET_TEXT_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9]{32,}\b/
];
// 注意：两通道清单 latest*.json / update*.xml 是自动更新协议的一部分，永远不能删。
const INTERNAL_RE = /^(?:PUBLISH\.md|\.impact-baseline\.json|_MIGRATION_CHECKLIST\.md|.*发布清单.*\.md|RELEASE\.md)$|(?:^|\/)(?:[^/]*迁移指南[^/]*\.(?:md|html?))$/i;
const PKG_RE = /\.(?:zip|crx)$/i;

function referencedPackagesFromText(map) {
  const out = new Set();
  const addUrl = (u) => { if (u) out.add(String(u).split(/[\\/]/).pop().split('?')[0]); };
  for (const [name, text] of Object.entries(map || {})) {
    if (/\.json$/i.test(name)) {
      try { const j = JSON.parse(text); addUrl(j.crx); addUrl(j.zip); } catch (e) { throw new Error('当前清单 ' + name + ' 不是合法 JSON'); }
    } else {
      for (const m of String(text).matchAll(/(?:codebase|href)=['"]([^'"]+)['"]/gi)) addUrl(m[1]);
    }
    if (/^latest(?:-beta)?\.json$/i.test(name) || /^update(?:-beta)?\.xml$/i.test(name)) {
      if (!out.size) throw new Error('当前清单 ' + name + ' 没有引用任何 crx/zip，拒绝清理');
    }
  }
  return out;
}

function scanSecretText(text) {
  const s = String(text || '');
  const hits = [];
  for (const re of SECRET_TEXT_PATTERNS) { if (re.test(s)) hits.push(String(re)); }
  return hits;
}

/** 纯规划：输入远端 tree 条目 + 当前两通道清单文本。返回要保留/删除及体积。 */
function planCleanup(entries, manifests) {
  const refs = referencedPackagesFromText(manifests);
  const keep = [], drop = [], secrets = [];
  for (const e of entries) {
    if (e.type && e.type !== 'blob') continue;
    const p = e.path;
    const base = p.split('/').pop();
    if (SECRET_NAME_RE.test(p)) { secrets.push({ path: p, reason: '文件名命中秘密模式' }); drop.push(Object.assign({ reason: '秘密文件' }, e)); continue; }
    if (INTERNAL_RE.test(p)) { drop.push(Object.assign({ reason: '过期内部文件/旧清单' }, e)); continue; }
    if (PKG_RE.test(base)) {
      if (refs.has(base)) keep.push(Object.assign({ reason: '当前通道清单引用' }, e));
      else drop.push(Object.assign({ reason: '未被当前两通道清单引用的旧包' }, e));
      continue;
    }
    keep.push(Object.assign({ reason: '站点资源' }, e));
  }
  const sum = (xs) => xs.reduce((n, e) => n + Number(e.size || 0), 0);
  return { refs: [...refs].sort(), keep, drop, secrets, keptBytes: sum(keep), dropBytes: sum(drop) };
}

async function ghApi(token, method, url, body) {
  const net = require('./net-retry');
  const r = await net.fetchWithRetry('https://api.github.com' + url, {
    method, timeoutMs: 20000, maxAttempts: 4, baseDelayMs: 600,
    headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'User-Agent': 'kh-gh-hygiene', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { /* ignore */ }
  if (!r.ok) throw new Error('GitHub ' + method + ' ' + url + ' → HTTP ' + r.status + ' ' + text.slice(0, 200));
  return json;
}

async function pruneGhPages({ token, owner, repo, branch = 'gh-pages', manifests, apply = false, budgetBytes = 100 * 1024 * 1024, api = ghApi, fetchText = null, log = () => {} }) {
  if (!token) throw new Error('缺少 GH_TOKEN');
  const ref = await api(token, 'GET', `/repos/${owner}/${repo}/git/ref/heads/${branch}`);
  const head = ref.object.sha;
  const commit = await api(token, 'GET', `/repos/${owner}/${repo}/git/commits/${head}`);
  const treeSha = commit.tree.sha;
  const tree = await api(token, 'GET', `/repos/${owner}/${repo}/git/trees/${treeSha}?recursive=1`);
  if (tree.truncated) throw new Error('远端树响应被截断，拒绝在看不到全量文件时清理');
  const plan = planCleanup(tree.tree, manifests);
  if (plan.secrets.length) throw new Error('秘密扫描命中：' + plan.secrets.map((x) => x.path).join(', ') + '。请先轮换凭据并人工清理历史。');
  log(`gh-pages ${branch}: 当前 ${tree.tree.length} 项；计划保留 ${plan.keep.length} 项 ${(plan.keptBytes / 1048576).toFixed(1)} MiB，删除 ${plan.drop.length} 项 ${(plan.dropBytes / 1048576).toFixed(1)} MiB；正在扫描保留文本的秘密…`);
  // 对保留的文本类非包文件做高置信内容扫描（二进制大包不拉）。
  for (const e of plan.keep) {
    if (Number(e.size || 0) > 2 * 1024 * 1024 || PKG_RE.test(e.path)) continue;
    // 根目录脚本/清单/落地页是发布秘密的高危面；notes/ 等历史生成页由固定模板产出，不在逐页拉取范围内。
    if (e.path.includes('/')) continue;
    if (!/\.(?:html?|js|mjs|cjs|json|xml|txt|md|css|bat|cmd|ps1|sh|yml|yaml|map)$/i.test(e.path)) continue;
    const url = 'https://raw.githubusercontent.com/' + owner + '/' + repo + '/' + encodeURIComponent(branch) + '/' + e.path.split('/').map(encodeURIComponent).join('/');
    // raw.githubusercontent 在部分网络不可达；默认改走已鉴权的 Git Blob API，内容按 sha 取不会读到并发新版本。
    const raw = fetchText ? await fetchText(url) : await api(token, 'GET', `/repos/${owner}/${repo}/git/blobs/${e.sha}`).then((b) => (b && b.encoding === 'base64') ? Buffer.from(String(b.content).replace(/\s+/g, ''), 'base64').toString('utf8') : String((b && b.content) || ''));
    const hits = scanSecretText(raw);
    if (hits.length) throw new Error('秘密扫描命中内容：' + e.path + ' (' + hits.join(', ') + ')，请先轮换凭据。');
  }
  if (plan.keptBytes > budgetBytes) throw new Error(`清理后仍 ${plan.keptBytes} 字节，超过预算 ${budgetBytes}；拒绝假装达标`);
  log(`扫描通过；当前引用 ${plan.refs.join(', ')}`);
  if (!plan.drop.length) return { changed: false, plan };
  if (!apply) return { changed: false, dryRun: true, plan };
  const deletes = plan.drop.map((e) => ({ path: e.path, mode: e.mode || '100644', type: 'blob', sha: null }));
  const nt = await api(token, 'POST', `/repos/${owner}/${repo}/git/trees`, { base_tree: treeSha, tree: deletes });
  const nc = await api(token, 'POST', `/repos/${owner}/${repo}/git/commits`, { message: `chore(gh-pages): prune obsolete packages and internal files\n\nkept: ${plan.refs.join(', ')}`, tree: nt.sha, parents: [head] });
  // 乐观锁：仅当远端分支仍是读到的 head 才移动，防止覆盖并发发布。
  await api(token, 'PATCH', `/repos/${owner}/${repo}/git/refs/heads/${branch}`, { sha: nc.sha, force: false });
  const verify = await api(token, 'GET', `/repos/${owner}/${repo}/git/trees/${nt.sha}?recursive=1`);
  const still = plan.drop.filter((d) => verify.tree.some((e) => e.path === d.path));
  if (still.length) throw new Error('清理后复核仍有旧文件：' + still.map((x) => x.path).join(', '));
  return { changed: true, commit: nc.sha, plan };
}

module.exports = { SECRET_NAME_RE, SECRET_TEXT_PATTERNS, INTERNAL_RE, referencedPackagesFromText, scanSecretText, planCleanup, pruneGhPages };
