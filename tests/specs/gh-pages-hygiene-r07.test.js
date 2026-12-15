'use strict';
/* R-07：清理只删策略内旧件，绝不误伤当前两通道；秘密命中拒绝；远端并发/截断拒绝假装成功。 */
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const G = require('../../scripts/gh-pages-hygiene');
  suite('R-07 · gh-pages 清理与秘密扫描');
  const stableJson = JSON.stringify({ version: '2.0.23', zip: 'https://x/keyword-highlighter-v2.0.23.zip' });
  const betaJson = JSON.stringify({ version: '2.0.24.1', zip: 'https://x/keyword-highlighter-beta-v2.0.24.1.zip' });
  const stableXml = '<updatecheck codebase="https://x/keyword-highlighter.crx" version="2.0.23"/>';
  const betaXml = '<updatecheck codebase="https://x/keyword-highlighter-beta-v2.0.24.1.crx" version="2.0.24.1"/>';
  const manifests = { 'latest.json': stableJson, 'latest-beta.json': betaJson, 'update.xml': stableXml, 'update-beta.xml': betaXml };
  const entries = [
    { path: 'index.html', type: 'blob', size: 100 }, { path: 'kh-autoupdate.bat', type: 'blob', size: 50 },
    { path: 'keyword-highlighter-v2.0.23.zip', type: 'blob', size: 1000 }, { path: 'keyword-highlighter.crx', type: 'blob', size: 900 },
    { path: 'keyword-highlighter-beta-v2.0.24.1.zip', type: 'blob', size: 1100 }, { path: 'keyword-highlighter-beta-v2.0.24.1.crx', type: 'blob', size: 950 },
    { path: 'keyword-highlighter-beta-v2.0.23.1.zip', type: 'blob', size: 800 }, { path: 'keyword-highlighter-v2.0.22.zip', type: 'blob', size: 700 },
    { path: 'PUBLISH.md', type: 'blob', size: 200 }, { path: '.impact-baseline.json', type: 'blob', size: 20 },
    { path: 'latest.json', type: 'blob', size: 200 }, { path: 'latest-beta.json', type: 'blob', size: 200 },
    { path: 'update.xml', type: 'blob', size: 200 }, { path: 'update-beta.xml', type: 'blob', size: 200 }
  ];
  await test('两通道当前包 + 自动更新清单/站点资源保留；旧版本包和内部文件删除', () => {
    const p = G.planCleanup(entries, manifests);
    const keep = p.keep.map((x) => x.path), drop = p.drop.map((x) => x.path);
    for (const f of ['keyword-highlighter-v2.0.23.zip', 'keyword-highlighter.crx', 'keyword-highlighter-beta-v2.0.24.1.zip', 'keyword-highlighter-beta-v2.0.24.1.crx', 'latest.json', 'latest-beta.json', 'update.xml', 'update-beta.xml', 'index.html', 'kh-autoupdate.bat']) truthy(keep.includes(f), '应保留 ' + f);
    for (const f of ['keyword-highlighter-beta-v2.0.23.1.zip', 'keyword-highlighter-v2.0.22.zip', 'PUBLISH.md', '.impact-baseline.json']) truthy(drop.includes(f), '应删除 ' + f);
    eq(p.refs.length, 4); eq(p.secrets.length, 0);
  });
  await test('清单没有引用任何包时拒绝清理（防读错/缺文件把现役包当旧包删）', () => {
    let error = null; try { G.referencedPackagesFromText({ 'latest.json': '{"version":"1","zip":""}' }); } catch (e) { error = e; }
    truthy(error && /没有引用任何 crx\/zip/.test(error.message));
  });
  await test('秘密文件名永不保留；内容扫描覆盖私钥、gh token、GitHub PAT、AWS key、sk key，普通示例文本不误报', () => {
    const p = G.planCleanup(entries.concat([{ path: 'release/key.pem', type: 'blob', size: 3 }, { path: '.env', type: 'blob', size: 3 }]), manifests);
    truthy(!p.keep.some((x) => /key\.pem|\.env$/.test(x.path))); eq(p.secrets.length, 2);
    const fake = ['-----BEGIN ' + 'PRIVATE KEY-----', 'gh' + 'p_' + 'a'.repeat(36), 'github' + '_pat_' + 'b'.repeat(40), 'AK' + 'IA' + 'C'.repeat(16), 'sk' + '-' + 'd'.repeat(32)];
    for (const s of fake) truthy(G.scanSecretText('prefix ' + s + ' suffix').length > 0, '应命中 ' + s.slice(0, 8));
    eq(G.scanSecretText('这是发布说明，token 只从环境变量读取，不包含凭据。').length, 0);
  });
  function mockApi(opts) {
    const calls = [];
    const tree = opts.entries;
    const after = opts.afterTree || tree.filter((x) => !opts.dropPaths || !opts.dropPaths.includes(x.path));
    const api = async (token, method, url, body) => {
      calls.push({ method, url, body });
      if (method === 'GET' && url.includes('/git/ref/')) return { object: { sha: 'headcommit' } };
      if (method === 'GET' && url.includes('/git/commits/')) return { tree: { sha: 'oldtreesha' } };
      if (method === 'GET' && url.includes('/git/trees/oldtreesha')) return { truncated: !!opts.truncated, tree };
      if (method === 'GET' && url.includes('/git/trees/newtree')) return { tree: after };
      if (method === 'POST' && url.endsWith('/git/trees')) { eq(body.base_tree, 'oldtreesha'); truthy(body.tree.length && body.tree.every((x) => x.sha === null)); return { sha: 'newtree' }; }
      if (method === 'POST' && url.endsWith('/git/commits')) { eq(body.tree, 'newtree'); eq(body.parents[0], 'headcommit'); return { sha: 'newcommit' }; }
      if (method === 'PATCH' && url.includes('/git/refs/heads/')) { eq(body.force, false); eq(body.sha, 'newcommit'); return {}; }
      throw new Error('unexpected ' + method + ' ' + url);
    };
    return { api, calls };
  }
  await test('dry-run 不产生任何写请求；--apply 建新树提交、非强推、成功后复核', async () => {
    const m = mockApi({ entries });
    const r = await G.pruneGhPages({ token: 'x', owner: 'o', repo: 'r', manifests, apply: false, api: m.api, fetchText: async () => 'safe' });
    eq(r.dryRun, true); eq(m.calls.filter((c) => c.method !== 'GET').length, 0);
    const dropped = G.planCleanup(entries, manifests).drop.map((x) => x.path);
    const m2 = mockApi({ entries, dropPaths: dropped });
    const r2 = await G.pruneGhPages({ token: 'x', owner: 'o', repo: 'r', manifests, apply: true, api: m2.api, fetchText: async () => 'safe' });
    eq(r2.changed, true); eq(r2.commit, 'newcommit');
    truthy(m2.calls.some((c) => c.method === 'PATCH'));
  });
  await test('远端树 truncated 直接拒绝（看不到全量文件时不能清理）', async () => {
    const m = mockApi({ entries, truncated: true }); let error = null;
    try { await G.pruneGhPages({ token: 'x', owner: 'o', repo: 'r', manifests, apply: true, api: m.api, fetchText: async () => 'safe' }); } catch (e) { error = e; }
    truthy(error && /截断/.test(error.message)); eq(m.calls.filter((c) => c.method !== 'GET').length, 0);
  });
  await test('删除后复核仍见旧文件 → 报错暴露违规发布，不声称清理成功', async () => {
    const m = mockApi({ entries, afterTree: entries }); let error = null;
    try { await G.pruneGhPages({ token: 'x', owner: 'o', repo: 'r', manifests, apply: true, api: m.api, fetchText: async () => 'safe' }); } catch (e) { error = e; }
    truthy(error && /复核仍有旧文件/.test(error.message));
  });
  await test('超过体积预算拒绝假装达标；秘密文件存在时拒绝写远端', async () => {
    const m = mockApi({ entries }); let e1 = null;
    try { await G.pruneGhPages({ token: 'x', owner: 'o', repo: 'r', manifests, apply: true, budgetBytes: 100, api: m.api, fetchText: async () => 'safe' }); } catch (e) { e1 = e; }
    truthy(e1 && /超过预算/.test(e1.message));
    const bad = entries.concat([{ path: 'key.pem', type: 'blob', size: 3 }]); const m2 = mockApi({ entries: bad }); let e2 = null;
    try { await G.pruneGhPages({ token: 'x', owner: 'o', repo: 'r', manifests, apply: true, api: m2.api, fetchText: async () => 'safe' }); } catch (e) { e2 = e; }
    truthy(e2 && /秘密扫描命中/.test(e2.message)); eq(m2.calls.filter((c) => c.method !== 'GET').length, 0);
  });
};
