/* scripts/release-assets.js — Release 附件的本地白名单与线上对账（纯 Node，无网络）
 *
 * 发布通道是两份独立的扩展：
 *   · 稳定版：自己的稳定包里不含 beta 标记；Release 还必须带**同版本**的 beta crx + zip，
 *     用来把测试通道拉到同一版本线。
 *   · 测试版：只允许自己的 beta crx + zip；同号稳定包（如根 keyword-highlighter.crx）不许挂。
 *
 * 只按文件名挑资产不够：根 keyword-highlighter.crx 没有版本号，历史遗留文件很容易被当成本版。
 * 因此本地清单还会打开 zip / crx 读 manifest.json，核对 version 与通道标记；错版或缺必需包
 * 直接报错，上传失败/线上附件不符也返回错误，由 gh-release.js 汇总成非零退出码。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const DEFAULT_REL = path.join(__dirname, '..', 'release');
const BETA_URL_MARK = 'update-beta.xml';

function isBetaVersion(version) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(String(version || ''));
}

function tagFor(version) {
  return isBetaVersion(version) ? 'v' + version + '-beta' : 'v' + version;
}

function betaPackageNames(version) {
  return {
    crx: 'keyword-highlighter-beta-v' + version + '.crx',
    zip: 'keyword-highlighter-beta-v' + version + '.zip'
  };
}

function stableVersionedCrxName(version) {
  return 'keyword-highlighter-extension-' + version + '.crx';
}

/** 从一个合法 ZIP（可位于 CRX2/3 头部之后）读取顶层或单层目录内的 manifest.json。 */
function readArchiveManifest(file) {
  let buf = fs.readFileSync(file);
  if (buf.length >= 16 && buf.readUInt32LE(0) === 0x34327243) { // 'Cr24'
    const ver = buf.readUInt32LE(4);
    if (ver === 3) {
      const headerLen = buf.readUInt32LE(8);
      buf = buf.subarray(12 + headerLen);
    } else if (ver === 2) {
      const pubLen = buf.readUInt32LE(8);
      const sigLen = buf.readUInt32LE(12);
      buf = buf.subarray(16 + pubLen + sigLen);
    } else throw new Error('不支持的 CRX 版本 ' + ver);
  }
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error('不是 ZIP/CRX 归档');

  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('找不到 ZIP 中央目录');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen).replace(/\\/g, '/');
    if (/^(?:[^/]+\/)?manifest\.json$/i.test(name)) {
      if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('ZIP 本地文件头损坏');
      const ln = buf.readUInt16LE(localOff + 26);
      const le = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + ln + le;
      const raw = buf.subarray(start, start + compSize);
      let data;
      if (method === 0) data = raw;
      else if (method === 8) data = zlib.inflateRawSync(raw);
      else throw new Error('manifest.json 使用了不支持的压缩方式 ' + method);
      return JSON.parse(data.toString('utf8'));
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('归档里没有 manifest.json');
}

/**
 * 生成某版本允许/必需的附件清单。
 * 返回值永远列出 ok=false 的原因；调用方不得在 !ok 时继续上传或发布。
 */
function inspectLocalAssets(version, opts) {
  const o = opts || {};
  const rel = o.rel || DEFAULT_REL;
  const beta = isBetaVersion(version);
  const assets = [];
  const errors = [];
  const names = betaPackageNames(version);

  const add = (file, name, role, wantBeta) => {
    let mf;
    try { mf = readArchiveManifest(file); }
    catch (e) { errors.push(name + ' 无法读取包内 manifest.json：' + e.message); return; }
    if (String(mf.version || '') !== String(version)) {
      errors.push(name + ' 包内版本=' + (mf.version || '缺失') + '，与目标版本 ' + version + ' 不一致');
      return;
    }
    const updateUrl = String(mf.update_url || '');
    const markedBeta = updateUrl.includes(BETA_URL_MARK) || /\bbeta\b/i.test(String(mf.version_name || ''));
    if (wantBeta && (!updateUrl.includes(BETA_URL_MARK) || !/\bbeta\b/i.test(String(mf.version_name || '')))) {
      errors.push(name + ' 不是测试版包（缺 update-beta.xml 或 beta 版本标记）');
      return;
    }
    if (!wantBeta && (updateUrl.includes(BETA_URL_MARK) || /\bbeta\b/i.test(String(mf.version_name || '')))) {
      errors.push(name + ' 是测试版包，不能混入稳定版附件');
      return;
    }
    assets.push({ name: name, p: file, role: role });
  };

  const ownBeta = (role) => {
    for (const [kind, wantRole] of [['crx', 'beta-crx'], ['zip', 'beta-zip']]) {
      const name = names[kind];
      const file = path.join(rel, name);
      if (!fs.existsSync(file)) errors.push('缺' + (beta ? '测试版' : '稳定版同号测试通道') + '必需附件 ' + name);
      else add(file, name, wantRole, true);
    }
  };

  if (beta) {
    ownBeta();
    return { ok: errors.length === 0, errors: errors, assets: assets, channel: 'beta', version: String(version) };
  }

  const versioned = stableVersionedCrxName(version);
  const ownCandidates = [
    path.join(rel, 'release', versioned),
    path.join(rel, versioned)
  ];
  const foundVersioned = ownCandidates.find((p) => fs.existsSync(p));
  const flat = path.join(rel, 'keyword-highlighter.crx');
  if (foundVersioned) add(foundVersioned, versioned, 'stable-crx', false);
  else if (fs.existsSync(flat)) add(flat, 'keyword-highlighter.crx', 'stable-crx', false);
  else errors.push('缺稳定版必需附件：' + versioned + ' 或 keyword-highlighter.crx');

  const stableZip = 'keyword-highlighter-v' + version + '.zip';
  const stableZipPath = path.join(rel, stableZip);
  if (fs.existsSync(stableZipPath)) add(stableZipPath, stableZip, 'stable-zip', false);
  ownBeta();
  return { ok: errors.length === 0, errors: errors, assets: assets, channel: 'stable', version: String(version) };
}

/** 兼容旧调用：只返回已通过内容/通道核验的附件；严格调用方应同时检查 inspectLocalAssets().ok。 */
function assetsFor(version, opts) {
  return inspectLocalAssets(version, opts).assets;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function normalizeDigest(v) {
  return String(v || '').replace(/^sha256:/i, '').toUpperCase();
}

/**
 * 校验 GitHub Release 现有附件与本地白名单是否一致。
 * allowMissing=true 用于上传前（缺的将由上传补齐）；false 用于上传后最终验收。
 */
function validateRemoteAssets(version, remoteAssets, opts) {
  const o = opts || {};
  const inv = inspectLocalAssets(version, o);
  if (!inv.ok) return { ok: false, errors: inv.errors.slice(), inv: inv };
  const errors = [];
  const allowMissing = !!o.allowMissing;
  const remote = Array.isArray(remoteAssets) ? remoteAssets : [];
  const want = new Map(inv.assets.map((a) => [a.name, a]));
  const seen = new Set();
  for (const r of remote) {
    const name = r && r.name;
    if (!name) { errors.push('线上 Release 有缺少文件名的附件'); continue; }
    if (seen.has(name)) errors.push('线上 Release 有重名附件：' + name);
    seen.add(name);
    const local = want.get(name);
    if (!local) { errors.push('线上 Release 有白名单之外的附件：' + name); continue; }
    if (r.state && r.state !== 'uploaded') { errors.push('线上附件尚未上传完成：' + name + '（state=' + r.state + '）'); continue; }
    const size = Number(r.size);
    const actualSize = fs.statSync(local.p).size;
    if (Number.isFinite(size) && size !== actualSize) {
      errors.push('线上同名附件大小与本地不一致：' + name + '（线上 ' + size + '，本地 ' + actualSize + '）');
      continue;
    }
    const remoteHash = normalizeDigest(r.digest);
    if (remoteHash) {
      const localHash = sha256File(local.p);
      if (remoteHash !== localHash) errors.push('线上同名附件 sha256 与本地不一致：' + name);
    }
  }
  if (!allowMissing) for (const name of want.keys()) if (!seen.has(name)) errors.push('线上 Release 缺少必需附件：' + name);
  return { ok: errors.length === 0, errors: errors, inv: inv };
}

/**
 * 补传缺失附件；已有同名附件必须与本地字节大小/摘要相符，否则拒绝继续。
 * upload(asset, buf) -> {ok,status?,json?}; 任何异常/非 2xx 都累计进 errors，不提前当成功。
 */
async function syncAttachments(opts) {
  const o = opts || {};
  const inv = inspectLocalAssets(o.version, o);
  const errors = [];
  if (!inv.ok) return { ok: false, errors: inv.errors.slice(), uploaded: [], existing: [], inv: inv };
  const remote = Array.isArray(o.remoteAssets) ? o.remoteAssets : [];
  const pre = validateRemoteAssets(o.version, remote, Object.assign({}, o, { allowMissing: true }));
  if (!pre.ok) return { ok: false, errors: pre.errors, uploaded: [], existing: [], inv: inv };
  const have = new Map(remote.map((r) => [r.name, r]));
  const uploaded = [];
  const existing = [];
  for (const asset of inv.assets) {
    if (have.has(asset.name)) { existing.push(asset.name); if (o.log) o.log('    = 已存在 ' + asset.name + '（与本地一致）'); continue; }
    const buf = fs.readFileSync(asset.p);
    let res;
    try { res = await o.upload(asset, buf); }
    catch (e) { errors.push('上传失败：' + asset.name + '（' + (e && e.message) + '）'); if (o.log) o.log('    ✗ ' + asset.name + ' 上传异常：' + (e && e.message)); continue; }
    if (!res || !res.ok) {
      const code = res && res.status ? ' HTTP ' + res.status : '';
      errors.push('上传失败：' + asset.name + code);
      if (o.log) o.log('    ✗ ' + asset.name + ' 上传失败' + code);
      continue;
    }
    if (res.json && res.json.state && res.json.state !== 'uploaded') {
      errors.push('上传未完成：' + asset.name + '（state=' + res.json.state + '）');
      continue;
    }
    uploaded.push(asset.name);
    if (o.log) o.log('    ↑ ' + asset.name + '（' + Math.round(buf.length / 1024) + ' KB）');
  }
  return { ok: errors.length === 0, errors: errors, uploaded: uploaded, existing: existing, inv: inv };
}

module.exports = {
  isBetaVersion, tagFor, betaPackageNames, stableVersionedCrxName,
  readArchiveManifest, inspectLocalAssets, assetsFor,
  validateRemoteAssets, syncAttachments, sha256File
};
