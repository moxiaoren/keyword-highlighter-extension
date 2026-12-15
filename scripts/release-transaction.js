/* scripts/release-transaction.js — 发版事务中必须 fail-closed 的边界。
 * 失败通过异常上抛；CLI 入口统一转成 exit 1，调用方不得 catch 后继续发版。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync: defaultExecFileSync } = require('child_process');
const { betaPackageNames, readArchiveManifest, sha256File } = require('./release-assets');

class ReleaseFailure extends Error {
  constructor(message) { super(message); this.name = 'ReleaseFailure'; }
}

/** 稳定版晋级：同号 beta 包没出成功，稳定版本身也不能继续发。 */
function promoteBeta(opts) {
  const o = opts || {};
  try {
    (o.execFileSync || defaultExecFileSync)(o.node || process.execPath, [o.script, '--skip-gates'], { cwd: o.root, stdio: 'inherit' });
  } catch (e) {
    const why = e && e.message ? e.message : String(e);
    throw new ReleaseFailure('测试通道晋级出包失败，稳定版发布已中止：' + why);
  }
}

/** 测试版 crx 是强制产物；没签出来就不许写新清单、不许打 tag。 */
function assertBetaSigned(opts) {
  const o = opts || {};
  if (!o.crxOk) {
    throw new ReleaseFailure('测试版 crx 未生成：' + (o.reason || '找不到浏览器或签名失败') +
      '。zip-only 发布路径已删除；未写 latest-beta.json / update-beta.xml，也未打 tag。');
  }
}

/** 发布后线上自检失败必须让发布命令失败；即使提交已在远端，也不能返回成功。 */
function verifyPublished(opts) {
  const o = opts || {};
  try {
    (o.execFileSync || defaultExecFileSync)(o.node || process.execPath, [o.script, '--live', '--deep'], { cwd: o.root, stdio: 'inherit', timeout: o.timeoutMs || 600000 });
  } catch (e) {
    const why = e && e.message ? e.message : String(e);
    throw new ReleaseFailure('线上通道自检未通过，发布未完成验收（内容可能已推送；可稍后重跑 check-channels --live --deep）：' + why);
  }
}

/**
 * 稳定版发布前硬闸：测试通道必须真能拉到同版本包，而不只是本地清单写了同号。
 * 要求 latest-beta.version、update-beta.xml.version、beta zip 哈希、beta crx 包内版本全部吻合。
 */
function assertBetaAligned(opts) {
  const o = opts || {};
  const rel = o.rel;
  const version = String(o.version || '');
  const errors = [];
  const names = betaPackageNames(version);
  let latest = null;
  try { latest = JSON.parse(fs.readFileSync(path.join(rel, 'latest-beta.json'), 'utf8')); }
  catch (e) { errors.push('latest-beta.json 缺失或不是合法 JSON'); }
  if (latest && String(latest.version || '') !== version) errors.push('latest-beta.json version=' + (latest.version || '缺失') + ' ≠ 本次稳定版 ' + version);
  const zipPath = path.join(rel, names.zip);
  if (!fs.existsSync(zipPath)) errors.push('缺同号测试版 zip：' + names.zip);
  else if (latest && String(latest.sha256 || '').toUpperCase() !== sha256File(zipPath)) errors.push(names.zip + ' 的 sha256 与 latest-beta.json 不一致');
  const crxPath = path.join(rel, names.crx);
  if (!fs.existsSync(crxPath)) errors.push('缺同号测试版 crx：' + names.crx);
  else {
    try {
      const mf = readArchiveManifest(crxPath);
      if (String(mf.version || '') !== version) errors.push(names.crx + ' 包内版本=' + (mf.version || '缺失') + ' ≠ ' + version);
      if (!String(mf.update_url || '').includes('update-beta.xml')) errors.push(names.crx + ' 不是测试通道包（缺 update-beta.xml）');
    } catch (e) { errors.push(names.crx + ' 无法读取 manifest：' + e.message); }
  }
  let xml = '';
  try { xml = fs.readFileSync(path.join(rel, 'update-beta.xml'), 'utf8'); }
  catch (e) { errors.push('缺 update-beta.xml'); }
  if (xml) {
    const xv = (xml.match(/<updatecheck\s[^>]*version="([^"]+)"/i) || [])[1];
    const cb = (xml.match(/<updatecheck\s[^>]*codebase="([^"]+)"/i) || [])[1] || '';
    if (xv !== version) errors.push('update-beta.xml version=' + (xv || '缺失') + ' ≠ ' + version);
    if (!cb.endsWith('/' + names.crx)) errors.push('update-beta.xml codebase 未指向 ' + names.crx);
  }
  if (errors.length) throw new ReleaseFailure('稳定版 ' + version + ' 的同号测试通道尚未就绪：\n      ' + errors.join('\n      ') + '\n    正确做法：使用 --promote 重新出同号 beta 包并确认签名成功。');
  return { version: version, zip: names.zip, crx: names.crx };
}

module.exports = { ReleaseFailure, promoteBeta, assertBetaSigned, verifyPublished, assertBetaAligned };
