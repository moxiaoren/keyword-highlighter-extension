/* tests/specs/release-gates.test.js — 发版门禁与 Release 附件白名单的故障注入回归
 *
 * 业务口径（用户 m08144）：稳定版 Release 需要同版本测试版 crx+zip 来拉齐版本线；
 * 测试版 Release 绝不允许混入稳定版包。文件名正确不算数：还要打开包内 manifest 验版本/通道，
 * 上传后重新拉 Release 核对白名单/缺失/大小/摘要。任何发布失败都不能被 catch 成警告继续。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

const ROOT = path.join(__dirname, '..', '..');
const A = require('../../scripts/release-assets');
const T = require('../../scripts/release-transaction');
const G = require('../../scripts/gh-release');

const BETA_V = '2.0.23.9';
const STABLE_V = '2.0.23';
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
/** 极简 stored ZIP；只为真实走 readArchiveManifest 的本地文件头/中央目录解析。 */
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const name of Object.keys(files)) {
    const nb = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(files[name], 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nb);
    offset += lh.length + nb.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10); eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(locals.concat([cd, eocd]));
}
function crx3(zipBuf) {
  const h = Buffer.from([0x0a, 0x00]);
  const p = Buffer.alloc(12);
  p.writeUInt32LE(0x34327243, 0); p.writeUInt32LE(3, 4); p.writeUInt32LE(h.length, 8);
  return Buffer.concat([p, h, zipBuf]);
}
function manifestFor(version, beta, over) {
  return Object.assign({
    manifest_version: 3, version: version,
    version_name: beta ? version + ' beta' : String(version),
    update_url: 'https://example.test/' + (beta ? 'update-beta.xml' : 'update.xml')
  }, over || {});
}
function writePkg(file, version, beta, opts) {
  const o = opts || {};
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mf = manifestFor(version, beta, o.manifestOverride);
  const zipBuf = makeZip({ [(o.manifestAtRoot ? '' : 'keyword-highlighter-extension/') + 'manifest.json']: JSON.stringify(mf) });
  const buf = /\.crx$/.test(file) ? crx3(zipBuf) : zipBuf;
  fs.writeFileSync(file, buf);
  return buf;
}
function betaFiles(rel, version, opts) {
  const o = opts || {};
  const names = A.betaPackageNames(version || BETA_V);
  const out = {};
  out[names.crx] = writePkg(path.join(rel, names.crx), o.version || version || BETA_V, o.beta !== false, o);
  out[names.zip] = writePkg(path.join(rel, names.zip), o.zipVersion || o.version || version || BETA_V, true, o);
  return out;
}
function stableFiles(rel, version, opts) {
  const v = version || STABLE_V;
  const o = opts || {};
  const name = 'keyword-highlighter-extension-' + v + '.crx';
  const crx = writePkg(path.join(rel, 'release', name), v, false, o);
  return { name: name, crx: crx };
}
function throwsRelease(fn, re) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  truthy(err, '应抛错');
  truthy(err instanceof T.ReleaseFailure, '应为 ReleaseFailure，实际 ' + (err && err.name));
  truthy(!re || re.test(err.message), '错误信息应匹配 ' + re + '，实际：' + (err && err.message));
  return err;
}
async function withTemp(fn) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-rel-gate-'));
  try { return await fn(d); } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

module.exports = async function run() {
  suite('发布附件白名单 · 稳定版带同号测试包 / 测试版不许混稳定包 / 包内版本与通道');

  await test('★ 测试版只收自己的 beta crx + zip（即使磁盘有稳定同名 crx 也不入清单）', () => withTemp((rel) => {
    const files = betaFiles(rel, BETA_V);
    writePkg(path.join(rel, 'keyword-highlighter.crx'), STABLE_V, false);
    const inv = A.inspectLocalAssets(BETA_V, { rel: rel });
    eq(inv.ok, true, inv.errors.join('；'));
    H.deepEq(inv.assets.map((a) => a.name).sort(), Object.keys(files).sort());
    truthy(inv.assets.every((a) => a.role.indexOf('beta') === 0));
  }));

  await test('★ 稳定版允许并必须带同版本 beta crx+zip，外加自己的版本化稳定 crx / 可选稳定 zip', () => withTemp((rel) => {
    const beta = betaFiles(rel, STABLE_V);
    const st = stableFiles(rel, STABLE_V);
    const inv = A.inspectLocalAssets(STABLE_V, { rel: rel });
    eq(inv.ok, true, inv.errors.join('；'));
    const names = inv.assets.map((a) => a.name).sort();
    H.deepEq(names, [Object.keys(beta)[0], Object.keys(beta)[1], st.name].sort());
    truthy(inv.assets.some((a) => a.role === 'stable-crx' && a.name === st.name));
    writePkg(path.join(rel, 'keyword-highlighter-v' + STABLE_V + '.zip'), STABLE_V, false);
    const withZip = A.inspectLocalAssets(STABLE_V, { rel: rel });
    eq(withZip.ok, true, withZip.errors.join('；'));
    eq(withZip.assets.length, 4);
  }));

  await test('★ 稳定版缺同号 beta 任一必需包 ⇒ 失败', () => withTemp((rel) => {
    stableFiles(rel);
    betaFiles(rel, STABLE_V);
    for (const kind of ['crx', 'zip']) {
      fs.rmSync(path.join(rel, A.betaPackageNames(STABLE_V)[kind]));
      const inv = A.inspectLocalAssets(STABLE_V, { rel: rel });
      eq(inv.ok, false);
      truthy(inv.errors.join(' ').indexOf(A.betaPackageNames(STABLE_V)[kind]) >= 0, '应点名缺的包');
      betaFiles(rel, STABLE_V);
    }
  }));

  await test('★ 根文件 keyword-highlighter.crx 名字对但包内是旧版 ⇒ 不能冒充本版稳定包', () => withTemp((rel) => {
    betaFiles(rel, STABLE_V);
    writePkg(path.join(rel, 'keyword-highlighter.crx'), '2.0.22', false);
    const inv = A.inspectLocalAssets(STABLE_V, { rel: rel });
    eq(inv.ok, false);
    truthy(inv.errors.join(' ').indexOf('包内版本=2.0.22') >= 0);
  }));

  await test('★ 错版 / 错通道：beta crx 是稳定包、beta zip 版本不符、稳定包带 beta 标记 都拒绝', () => withTemp((rel) => {
    const names = A.betaPackageNames(BETA_V);
    writePkg(path.join(rel, names.crx), BETA_V, false);
    writePkg(path.join(rel, names.zip), BETA_V, true);
    let inv = A.inspectLocalAssets(BETA_V, { rel: rel });
    eq(inv.ok, false);
    truthy(inv.errors.join(' ').indexOf('不是测试版包') >= 0);

    writePkg(path.join(rel, names.crx), BETA_V, true);
    writePkg(path.join(rel, names.zip), '2.0.23.8', true);
    inv = A.inspectLocalAssets(BETA_V, { rel: rel });
    eq(inv.ok, false);
    truthy(inv.errors.join(' ').indexOf('包内版本=2.0.23.8') >= 0);

    betaFiles(rel, BETA_V);
    inv = A.inspectLocalAssets(BETA_V, { rel: rel, relDir: rel });
    eq(inv.ok, true, inv.errors.join('；'));
    // 稳定版自己的 crx 被误打成测试包也不行
    writePkg(path.join(rel, 'release', 'keyword-highlighter-extension-' + STABLE_V + '.crx'), STABLE_V, true);
    betaFiles(rel, STABLE_V);
    inv = A.inspectLocalAssets(STABLE_V, { rel: rel });
    eq(inv.ok, false);
    truthy(inv.errors.join(' ').indexOf('是测试版包，不能混入稳定版附件') >= 0);
  }));

  await test('★ 线上对账：白名单外/重名/未传完/缺必需/大小或摘要不符都失败；一致才通过', () => withTemp((rel) => {
    const files = betaFiles(rel);
    const inv = A.inspectLocalAssets(BETA_V, { rel: rel });
    const remote = inv.assets.map((a) => ({ name: a.name, state: 'uploaded', size: fs.statSync(a.p).size, digest: 'sha256:' + sha(fs.readFileSync(a.p)) }));
    let r = A.validateRemoteAssets(BETA_V, remote, { rel: rel, allowMissing: false });
    eq(r.ok, true, r.errors.join('；'));
    // 上传前允许缺，但仍必须遵守白名单
    r = A.validateRemoteAssets(BETA_V, [], { rel: rel, allowMissing: true });
    eq(r.ok, true, r.errors.join('；'));
    r = A.validateRemoteAssets(BETA_V, [], { rel: rel, allowMissing: false });
    eq(r.ok, false);
    truthy(r.errors.join(' ').indexOf('缺少必需附件') >= 0);
    const badCases = [
      { label: 'extra', mutate: (x) => x.push({ name: 'keyword-highlighter.crx', state: 'uploaded', size: 1 }), re: /白名单之外/ },
      { label: 'state', mutate: (x) => { x[0].state = 'starter'; }, re: /尚未上传完成/ },
      { label: 'size', mutate: (x) => { x[0].size = x[0].size + 1; }, re: /大小与本地不一致/ },
      { label: 'digest', mutate: (x) => { x[0].digest = 'sha256:' + 'A'.repeat(64); }, re: /sha256 与本地不一致/ },
      { label: 'dup', mutate: (x) => x.push(Object.assign({}, x[0])), re: /重名附件/ }
    ];
    for (const c of badCases) {
      const x = remote.map((a) => Object.assign({}, a));
      c.mutate(x);
      const rr = A.validateRemoteAssets(BETA_V, x, { rel: rel, allowMissing: false });
      eq(rr.ok, false, c.label);
      truthy(c.re.test(rr.errors.join(' ')), c.label + '：' + rr.errors.join('；'));
    }
  }));

  await test('★ 补传：已有且一致不上传，缺的成功上传；预置同名错内容时一个也不传', () => withTemp(async (rel) => {
    betaFiles(rel);
    const inv = A.inspectLocalAssets(BETA_V, { rel: rel });
    const existing = inv.assets[0];
    const remoteGood = [{ name: existing.name, state: 'uploaded', size: fs.statSync(existing.p).size, digest: 'sha256:' + sha(fs.readFileSync(existing.p)) }];
    const seen = [];
    let r = await A.syncAttachments({
      version: BETA_V, rel: rel, remoteAssets: remoteGood,
      upload: async (asset, buf) => { seen.push(asset.name); return { ok: true, status: 201, json: { state: 'uploaded' } }; }
    });
    eq(r.ok, true, r.errors.join('；'));
    eq(r.existing.length, 1);
    eq(r.uploaded.length, 1);
    eq(seen.length, 1, '已有且一致的附件不得重传');
    truthy(seen[0] !== existing.name);

    const seenBad = [];
    r = await A.syncAttachments({
      version: BETA_V, rel: rel,
      remoteAssets: [{ name: existing.name, state: 'uploaded', size: fs.statSync(existing.p).size + 8, digest: 'sha256:' + sha(fs.readFileSync(existing.p)) }],
      upload: async (asset) => { seenBad.push(asset.name); return { ok: true, status: 201, json: { state: 'uploaded' } }; }
    });
    eq(r.ok, false);
    eq(seenBad.length, 0, '预检不通过时不得上传任何东西');
    truthy(r.errors.join(' ').indexOf('大小与本地不一致') >= 0);
  }));

  await test('★ 补传故障注入：非 2xx、抛异常、201 但 state 非 uploaded 都累计失败', () => withTemp(async (rel) => {
    betaFiles(rel);
    const r = await A.syncAttachments({
      version: BETA_V, rel: rel, remoteAssets: [],
      upload: async (asset) => {
        if (/\.crx$/.test(asset.name)) return { ok: false, status: 500 };
        return { ok: true, status: 201, json: { state: 'starter' } };
      }
    });
    eq(r.ok, false);
    eq(r.errors.length, 2);
    truthy(r.errors.some((e) => e.indexOf('HTTP 500') >= 0));
    truthy(r.errors.some((e) => e.indexOf('state=starter') >= 0));
  }));

  suite('发布事务 · 晋级 / 签名 / 线上自检失败必须上抛');

  await test('★ promoteBeta：子进程抛错/非零必须抛 ReleaseFailure；成功时才返回', () => {
    const e = throwsRelease(() => T.promoteBeta({ script: 'C:/x/release-beta.js', root: ROOT, execFileSync: () => { throw new Error('exit 1'); } }), /测试通道晋级出包失败/);
    truthy(e.message.indexOf('exit 1') >= 0);
    let argv = null;
    const ok = T.promoteBeta({ node: 'node', script: 'C:/x/release-beta.js', root: ROOT, execFileSync: (file, args) => { argv = [file].concat(args); } });
    eq(ok, undefined);
    H.deepEq(argv, ['node', 'C:/x/release-beta.js', '--skip-gates']);
  });

  await test('★ assertBetaSigned：crx 未签出不能写新清单/打 tag；签出才放行', () => {
    throwsRelease(() => T.assertBetaSigned({ crxOk: false, reason: '浏览器没产出 crx' }), /测试版 crx 未生成.*未写 latest-beta\.json \/ update-beta\.xml，也未打 tag/);
    eq(T.assertBetaSigned({ crxOk: true }), undefined);
  });

  await test('★ verifyPublished：线上自检失败/超时不能被降级成警告', () => {
    throwsRelease(() => T.verifyPublished({ script: 'C:/x/check-channels.js', root: ROOT, execFileSync: () => { throw new Error('ETIMEDOUT'); } }), /线上通道自检未通过.*ETIMEDOUT/);
    let args = null;
    T.verifyPublished({ node: 'node', script: 'C:/x/check-channels.js', root: ROOT, timeoutMs: 1234, execFileSync: (f, a, o) => { args = [f].concat(a).concat([o.timeout]); } });
    H.deepEq(args, ['node', 'C:/x/check-channels.js', '--live', '--deep', 1234]);
    // 生产调用方不传注入函数：必须真的走 child_process.execFileSync，而不是依赖注入的测试替身。
    const noop = path.join(os.tmpdir(), 'kh-tx-noop-' + process.pid + '.js');
    fs.writeFileSync(noop, 'process.exit(0);');
    try {
      eq(T.promoteBeta({ script: noop, root: ROOT }), undefined, 'promoteBeta 省略注入器应实际执行成功');
      eq(T.verifyPublished({ script: noop, root: ROOT, timeoutMs: 5000 }), undefined, 'verifyPublished 省略注入器应实际执行成功');
    } finally { fs.rmSync(noop, { force: true }); }
  });

  function betaAlignFixture(dir, version) {
    const rel = path.join(dir, 'release');
    const names = A.betaPackageNames(version);
    betaFiles(rel, version);
    fs.writeFileSync(path.join(rel, 'latest-beta.json'), JSON.stringify({ version: version, sha256: sha(fs.readFileSync(path.join(rel, names.zip))) }), 'utf8');
    fs.writeFileSync(path.join(rel, 'update-beta.xml'), '<?xml version="1.0"?><gupdate><app appid="x"><updatecheck codebase="https://example.test/' + names.crx + '" version="' + version + '" /></app></gupdate>', 'utf8');
    return rel;
  }

  await test('★ assertBetaAligned：只有 latest-beta / zip 摘要 / beta crx 包体 / update-beta 全部同号同通道才算拉齐', () => withTemp((dir) => {
    const v = '2.0.23';
    const cases = [
      { label: 'latest version 旧', mutate: (rel) => { const p = path.join(rel, 'latest-beta.json'); const j = JSON.parse(fs.readFileSync(p)); j.version = '2.0.22.15'; fs.writeFileSync(p, JSON.stringify(j)); }, re: /latest-beta\.json version/ },
      { label: 'latest sha 旧', mutate: (rel) => { const p = path.join(rel, 'latest-beta.json'); const j = JSON.parse(fs.readFileSync(p)); j.sha256 = 'B'.repeat(64); fs.writeFileSync(p, JSON.stringify(j)); }, re: /sha256 与 latest-beta\.json 不一致/ },
      { label: 'beta crx 包内旧版', mutate: (rel) => { writePkg(path.join(rel, A.betaPackageNames(v).crx), '2.0.22.15', true); }, re: /包内版本=2\.0\.22\.15/ },
      { label: 'beta crx 是稳定包', mutate: (rel) => { writePkg(path.join(rel, A.betaPackageNames(v).crx), v, false); }, re: /不是测试通道包/ },
      { label: '缺 beta zip', mutate: (rel) => { fs.rmSync(path.join(rel, A.betaPackageNames(v).zip)); }, re: /缺同号测试版 zip/ },
      { label: '缺 beta crx', mutate: (rel) => { fs.rmSync(path.join(rel, A.betaPackageNames(v).crx)); }, re: /缺同号测试版 crx/ },
      { label: 'xml 版本落后', mutate: (rel) => { const p = path.join(rel, 'update-beta.xml'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('version="' + v + '"', 'version="2.0.22.15"')); }, re: /update-beta\.xml version=2\.0\.22\.15/ },
      { label: 'xml 指向错包', mutate: (rel) => { const p = path.join(rel, 'update-beta.xml'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(A.betaPackageNames(v).crx, 'keyword-highlighter-beta-v2.0.22.15.crx')); }, re: /codebase 未指向/ }
    ];
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const sub = path.join(dir, 'c' + i);
      fs.mkdirSync(sub);
      const rel = betaAlignFixture(sub, v);
      eq(T.assertBetaAligned({ rel: rel, version: v }).crx, A.betaPackageNames(v).crx, '合法基线：' + c.label);
      c.mutate(rel);
      throwsRelease(() => T.assertBetaAligned({ rel: rel, version: v }), c.re);
    }
  }));

  suite('GitHub Release 同步 · PATCH / 上传 / 终检故障注入');

  function fakeGitHub(opts) {
    const o = opts || {};
    const state = {
      exists: o.exists !== false, id: 77, assets: (o.remoteAssets || []).map((a) => Object.assign({}, a)),
      calls: [], uploads: [], patched: null, createdBody: null
    };
    const apiFn = async (method, url, body) => {
      state.calls.push(method + ' ' + url);
      if (method === 'GET' && /\/releases\/tags\//.test(url)) {
        return state.exists ? { ok: true, status: 200, json: { id: state.id, assets: state.assets.map((a) => Object.assign({}, a)) } } : { ok: false, status: 404, json: null };
      }
      if (method === 'PATCH' && /\/releases\/77$/.test(url)) {
        if (o.patchFail) return { ok: false, status: 500, json: null, text: 'boom' };
        state.patched = body;
        return { ok: true, status: 200, json: { id: state.id, assets: state.assets.map((a) => Object.assign({}, a)) } };
      }
      if (method === 'POST' && /\/releases$/.test(url)) {
        if (o.createFail) return { ok: false, status: 422, json: null, text: 'unprocessable' };
        state.exists = true; state.createdBody = body;
        return { ok: true, status: 201, json: { id: state.id, assets: [] } };
      }
      throw new Error('unexpected API ' + method + ' ' + url);
    };
    const uploadFn = async (asset, buf) => {
      state.uploads.push(asset.name);
      if (o.uploadFailFor === asset.name) return { ok: false, status: 500, text: 'boom' };
      if (o.uploadThrowFor === asset.name) throw new Error('socket hang up');
      if (o.dropAsset === asset.name) return { ok: true, status: 201, json: { state: 'uploaded' } };
      state.assets.push({ name: asset.name, size: buf.length, digest: 'sha256:' + (o.corruptDigestFor === asset.name ? 'C'.repeat(64) : sha(buf)), state: 'uploaded' });
      return { ok: true, status: 201, json: { state: 'uploaded' } };
    };
    return { state: state, apiFn: apiFn, uploadFn: uploadFn };
  }
  function ghInput(rel, fake, extra) {
    return Object.assign({
      v: BETA_V, apiFn: fake.apiFn, uploadFn: fake.uploadFn, log: () => {}, relDir: rel,
      notes: 'x', pre: true, body: 'body', commitish: 'main', createPayload: {}
    }, extra || {});
  }

  await test('★ 新建 Release：只上传 beta crx+zip，终检重拉与白名单/大小/摘要一致 ⇒ ok', () => withTemp(async (rel) => {
    betaFiles(rel);
    writePkg(path.join(rel, 'keyword-highlighter.crx'), BETA_V, false); // 磁盘上的稳定包绝不能被选中
    const fake = fakeGitHub({ exists: false });
    const r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'ok', (r.errors || []).join('；'));
    eq(r.created, 1);
    H.deepEq(fake.state.uploads.sort(), Object.values(A.betaPackageNames(BETA_V)).sort());
    eq(fake.state.assets.length, 2);
    truthy(fake.state.calls.filter((c) => /^GET .*\/releases\/tags\//.test(c)).length === 2, '必须 GET→创建→上传→再 GET 终检');
    eq(fake.state.createdBody.tag_name, 'v' + BETA_V + '-beta');
  }));

  await test('★ PATCH 更新说明失败：立即 failed、不上传任何附件，不打印完成绿字', () => withTemp(async (rel) => {
    betaFiles(rel);
    const fake = fakeGitHub({ patchFail: true });
    const r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    truthy(r.errors.join(' ').indexOf('更新 Release 说明失败 HTTP 500') >= 0);
    eq(fake.state.uploads.length, 0);
  }));

  await test('★ 上传 HTTP 500 / socket 异常：返回 failed，不能算更新完成', () => withTemp(async (rel) => {
    betaFiles(rel);
    const names = Object.values(A.betaPackageNames(BETA_V));
    let fake = fakeGitHub({ uploadFailFor: names[0] });
    let r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    truthy(r.errors.some((e) => /上传失败.*HTTP 500/.test(e)));
    fake = fakeGitHub({ uploadThrowFor: names[1] });
    r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    truthy(r.errors.some((e) => /上传失败.*socket hang up/.test(e)));
  }));

  await test('★ 上传 API 返回 201 但线上静默丢件 / 摘要不符：终检失败', () => withTemp(async (rel) => {
    betaFiles(rel);
    const names = Object.values(A.betaPackageNames(BETA_V));
    let fake = fakeGitHub({ dropAsset: names[0] });
    let r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    truthy(r.errors.some((e) => /缺少必需附件/.test(e)));
    fake = fakeGitHub({ corruptDigestFor: names[0] });
    r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    truthy(r.errors.some((e) => /sha256 与本地不一致/.test(e)));
  }));

  await test('★ 已有同名附件但内容错 / 线上混入稳定包：拒绝补传并 failed，不覆盖旧件', () => withTemp(async (rel) => {
    betaFiles(rel);
    const inv = A.inspectLocalAssets(BETA_V, { rel: rel });
    const crx = inv.assets.find((a) => /\.crx$/.test(a.name));
    let fake = fakeGitHub({ remoteAssets: [{ name: crx.name, size: 12, digest: 'sha256:' + 'D'.repeat(64), state: 'uploaded' }] });
    let r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    eq(fake.state.uploads.length, 0);
    truthy(r.errors.some((e) => /大小与本地不一致/.test(e)));
    fake = fakeGitHub({ remoteAssets: [{ name: 'keyword-highlighter.crx', size: 99, state: 'uploaded' }] });
    r = await G.syncVersionTarget(ghInput(rel, fake));
    eq(r.status, 'failed');
    eq(fake.state.uploads.length, 0);
    truthy(r.errors.some((e) => /白名单之外的附件/.test(e)));
  }));

  suite('线上通道自检 · 本地模拟 Pages 的故障注入（真实子进程 + 真实 HTTP）');

  async function withLiveSite(fn) {
    await withTemp(async (dir) => {
      const rel = path.join(dir, 'release');
      fs.mkdirSync(rel, { recursive: true });
      const bat = fs.readFileSync(path.join(ROOT, 'scripts', 'kh-autoupdate.bat')).toString('latin1');
      const stableId = /set STABLE_ID=([a-z0-9]+)/.exec(bat)[1];
      const betaId = /set BETA_ID=([a-z0-9]+)/.exec(bat)[1];
      const state = { files: {}, hang: new Set(), head404: new Set(), site: '', ranges: false, hangFirstAttempt: false, rangeGets: 0 };
      const server = http.createServer((req, res) => {
        const pathname = new URL(req.url, 'http://x').pathname;
        if (state.hang.has(pathname)) return; // 永不响应，由客户端的超时守护负责中止
        if (req.method === 'HEAD' && state.head404.has(pathname)) { res.writeHead(404); res.end('no head'); return; }
        if (!Object.prototype.hasOwnProperty.call(state.files, pathname)) { res.writeHead(404); res.end('no'); return; }
        const data = Buffer.isBuffer(state.files[pathname]) ? state.files[pathname] : Buffer.from(state.files[pathname], 'utf8');
        if (state.ranges && req.method === 'GET' && req.headers.range) {
          /* 模拟 2026-12-16 Pages 实测：同一缓存键的连接会卡住；只有换新键（-try2 起）才正常返回。 */
          state.rangeGets += 1;
          if (state.hangFirstAttempt && !/-try[2-9](?:&|$)/.test(req.url)) return;
          const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
          if (m) {
            const start = Number(m[1]), end = Math.min(Number(m[2]), data.length - 1);
            res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1,
              'Content-Range': 'bytes ' + start + '-' + end + '/' + data.length, 'Accept-Ranges': 'bytes' });
            res.end(data.subarray(start, end + 1));
            return;
          }
        }
        res.writeHead(200, { 'Content-Type': /\.json$/.test(pathname) ? 'application/json' : /\.xml$/.test(pathname) ? 'application/xml' : 'application/octet-stream', 'Content-Length': data.length });
        if (req.method === 'HEAD') res.end(); else res.end(data);
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const site = 'http://127.0.0.1:' + server.address().port;
      state.site = site;
      const stableZip = Buffer.from('stable-zip-bytes-2.0.23');
      const betaZip = Buffer.from('beta-zip-bytes-2.0.23.9');
      const write = (name, data) => { state.files['/' + name] = data; fs.writeFileSync(path.join(rel, name), data); };
      const stableMf = { version: STABLE_V, zip: site + '/stable.zip', sha256: sha(stableZip) };
      const betaMf = { version: '2.0.23.9', channel: 'beta', zip: site + '/beta.zip', sha256: sha(betaZip) };
      const xml = (id, ver, name) => '<?xml version="1.0"?><gupdate><app appid="' + id + '"><updatecheck codebase="' + site + '/' + name + '" version="' + ver + '" /></app></gupdate>';
      write('stable.zip', stableZip); write('beta.zip', betaZip);
      write('latest.json', JSON.stringify(stableMf)); write('latest-beta.json', JSON.stringify(betaMf));
      write('update.xml', xml(stableId, STABLE_V, 'stable.zip')); write('update-beta.xml', xml(betaId, '2.0.23.9', 'beta.zip'));
      function run(extraEnv) {
        return new Promise((resolve) => {
          // 必须异步 spawn：父进程自己就是这个模拟站点的 HTTP server，spawnSync 会堵住事件循环。
          const child = spawn(process.execPath, [path.join(ROOT, 'scripts/check-channels.js'), '--live', '--deep', '--quiet'], {
            cwd: ROOT,
            env: Object.assign({}, process.env, { KH_CHECK_SITE: site, KH_CHECK_REL: rel, KH_CHECK_TIMEOUT_MS: '250' }, extraEnv || {})
          });
          let stdout = '', stderr = '', timedOut = false;
          child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
          child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
          const timer = setTimeout(() => { timedOut = true; child.kill(); }, 6000);
          child.on('close', (code, signal) => { clearTimeout(timer); resolve({ status: code, signal: signal, timedOut: timedOut, stdout: stdout, stderr: stderr }); });
          child.on('error', (err) => { clearTimeout(timer); resolve({ status: null, signal: null, timedOut: timedOut, stdout: stdout, stderr: stderr + String(err) }); });
        });
      }
      try { await fn({ rel: rel, state: state, site: site, stableId: stableId, betaId: betaId, run: run, stableZip: stableZip, betaZip: betaZip }); }
      finally { try { server.closeAllConnections(); } catch (e) { /* ignore */ } await new Promise((resolve) => server.close(resolve)); }
    });
  }

  await test('★ 健康基线：本地 + 线上版本/摘要/HEAD/GET 全部一致 ⇒ exit 0', () => withLiveSite(async (c) => {
    const r = await c.run();
    eq(r.status, 0, (r.stdout || '') + (r.stderr || ''));
    truthy(/CHANNELS ok stable=.* beta=/.test(r.stdout), r.stdout);
  }));

  await test('★ Pages 分片同一缓存键卡住：每次重试换键，最终完整下载并通过 sha256 深检', () => withLiveSite(async (c) => {
    c.state.ranges = true;
    c.state.hangFirstAttempt = true;
    const r = await c.run({
      KH_CHECK_DOWNLOAD_CHUNK: '8', KH_CHECK_DOWNLOAD_CONCURRENCY: '2',
      KH_CHECK_DOWNLOAD_TIMEOUT_MS: '180', KH_CHECK_DOWNLOAD_ATTEMPTS: '3', KH_CHECK_TIMEOUT_MS: '900'
    });
    eq(r.status, 0, (r.stdout || '') + (r.stderr || ''));
    truthy(/CHANNELS ok stable=.* beta=/.test(r.stdout), r.stdout);
    truthy(c.state.rangeGets >= 8, '必须真走了分片下载与重试，实际 Range 请求 ' + c.state.rangeGets + ' 次');
  }));

  await test('★ 测试通道 XML 版本落后于线上清单：以前只提示，现在 exit 1', () => withLiveSite(async (c) => {
    const p = '/update-beta.xml';
    c.state.files[p] = String(c.state.files[p]).replace('version="2.0.23.9"', 'version="2.0.22.15"');
    const r = await c.run();
    truthy(r.status !== 0, '必须非零退出');
    truthy(r.stdout.indexOf('CHANNELS fail') >= 0);
    truthy((r.stderr || '').indexOf('版本不一致') >= 0, r.stderr);
  }));

  await test('★ 线上 zip 内容与线上清单 sha256 不符：exit 1', () => withLiveSite(async (c) => {
    c.state.files['/beta.zip'] = Buffer.from('tampered-beta-bytes');
    const r = await c.run();
    truthy(r.status !== 0);
    truthy((r.stderr || '').indexOf('sha256=') >= 0 && (r.stderr || '').indexOf('线上清单声明的') >= 0, r.stderr);
  }));

  await test('★ 线上清单没声明 sha256：不能回退本地镜像凑一个假通过 ⇒ exit 1', () => withLiveSite(async (c) => {
    const mf = JSON.parse(String(c.state.files['/latest.json']));
    delete mf.sha256;
    c.state.files['/latest.json'] = JSON.stringify(mf);
    const r = await c.run();
    truthy(r.status !== 0);
    truthy((r.stderr || '').indexOf('线上清单未声明 sha256') >= 0, r.stderr);
  }));

  await test('★ HEAD 挂着不返回：有界超时内判失败退出，不能永久挂起', () => withLiveSite(async (c) => {
    c.state.hang.add('/beta.zip');
    const started = Date.now();
    const r = await c.run({ KH_CHECK_TIMEOUT_MS: '180' });
    const ms = Date.now() - started;
    truthy(r.status !== 0, '超时必须非零退出，signal=' + r.signal);
    truthy(ms < 4000, '应在有界时间内返回，实际 ' + ms + 'ms');
    truthy((r.stderr || '').indexOf('产物探测失败') >= 0, r.stderr);
  }));

  await test('★ HEAD 404 但 GET 200：可达性仍失败 ⇒ exit 1', () => withLiveSite(async (c) => {
    c.state.head404.add('/stable.zip');
    const r = await c.run();
    truthy(r.status !== 0, (r.stdout || '') + (r.stderr || ''));
    truthy((r.stderr || '').indexOf('产物不可达：HTTP 404') >= 0, r.stderr);
  }));

  suite('真实入口接线 · 不能只写模块却没接进发布脚本');

  function src(rel) { return fs.readFileSync(path.join(ROOT, 'scripts', rel), 'utf8'); }

  await test('★ release-beta：assertBetaSigned 必须在写 latest-beta 之前；失败不再当成功；出包阶段不得打 tag', () => {
    const s = src('release-beta.js');
    const guardAt = s.indexOf('tx.assertBetaSigned(');
    const latestAt = s.indexOf("fs.writeFileSync(path.join(REL, 'latest-beta.json')");
    truthy(guardAt > 0 && latestAt > guardAt, '顺序必须为 护栏 → 清单');
    truthy(s.indexOf('guard.tagRelease(') < 0 && s.indexOf('finalize-release.js') >= 0, 'R-02：出包只记候选，最终 tag 交给发布后收尾脚本');
    truthy(s.indexOf("test channel crx can be skipped") < 0 && s.indexOf('跳过 crx（zip 仍可用）') < 0, '旧的 zip-only 放行文案/路径应消失');
  });

  await test('★ release：--promote 必须调用 promoteBeta（失败上抛）；同号通道必须走 assertBetaAligned；publish-gh 必须走 verifyPublished', () => {
    const s = src('release.js');
    truthy(s.indexOf('tx.promoteBeta(') >= 0);
    truthy(s.indexOf('tx.assertBetaAligned(') >= 0);
    truthy(s.indexOf('测试通道出包失败（不影响稳定版）') < 0, '旧 catch 后继续稳定版的降级分支必须删除');
    const p = src('publish-gh.js');
    truthy(p.indexOf('tx.verifyPublished(') >= 0);
    truthy(p.indexOf('log(\'  ⚠️ 线上通道自检未通过（见上）') < 0, '旧 warning-only catch 必须删除');
  });

  await test('★ gh-release：主流程必须调用 syncVersionTarget，失败列表必须让 exitCode=1；不得回到只补缺传、不看回执', () => {
    const s = src('gh-release.js');
    truthy(s.indexOf('await syncVersionTarget({') >= 0);
    truthy(s.indexOf('if (result.status === \'failed\')') >= 0 && s.indexOf('process.exitCode = 1') >= 0);
    truthy(s.indexOf('const have = {};') < 0 && s.indexOf('if (have[a.name]) continue;') < 0, '旧的吞上传失败代码应删除');
    truthy(s.indexOf('const { tagFor, inspectLocalAssets') >= 0, '必须从 release-assets 取严格白名单');
  });
};
