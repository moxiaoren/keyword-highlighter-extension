/* scripts/check-channels.js — 两条更新通道的「身份证」自检（发布前硬门禁）
 *
 * 为什么需要（2026-10-04 实测）：
 *   线上 `update-beta.xml` 的 appid 是**旧密钥**推出的 ID（ehjcahea…），
 *   而线上那份测试版 crx（keyword-highlighter-beta-v2.0.0.9.crx）**从它自己的字节**推导
 *   （crx3 头部的 crx_id 字段 + 内嵌 RSA 公钥求 sha256，两处独立）都是 ohjcahea…
 *   ⇒ 浏览器升级时是拿「我自己这个扩展的 ID」去 update xml 里找 <app appid=…>，
 *     对不上就**安静地不升级**：测试通道的自动更新一直是坏的，而没有任何地方会报错。
 *   当时的发布后自检只比 `latest*.json` 的 sha256 与 `update.xml` 里的 version，**从不比 appid**。
 *   本脚本把 appid、版本、codebase 指向的产物、以及（本机有 crx 时）crx 自身的 ID 全部纳入校验。
 *
 * 期望值来自哪里：
 *   `scripts/kh-autoupdate.bat` —— 用户真正双击运行的一键安装脚本（已入库），里面有
 *   `set BETA_ID=` / `set STABLE_ID=`。它写进注册表的 ID 必须与 update xml 里公告的 ID 完全一致，
 *   否则「装了扩展的人」和「更新源公告的扩展」根本不是同一个东西。
 *   （为什么不从密钥算：`key*.pub.txt` 与 `*.pem` 都被 .gitignore 排除，CI 的检出里没有它们；
 *     而 kh-autoupdate.bat 是入库文件，任何环境都能读到 —— 于是在 CI 里也能做这道硬校验。）
 *
 * 用法：
 *   node scripts/check-channels.js                # 本地 release/ 自检（发布前，不一致即 exit 1）
 *   node scripts/check-channels.js --live         # 额外拉线上 xml / 清单核对 appid 与版本，并探一次 codebase 是否可达
 *   node scripts/check-channels.js --live --deep  # 再**真的下载**线上产物：zip 核 sha256、crx 用自身字节核 ID
 * --live/--deep 一律以**线上清单**为基准判"线上链是否自洽"；仓库 release/ 里的镜像落后只提示不判失败
 * （CI 发布不回写 main，镜像落后是常态 —— 2026-10-04 实测：拿镜像当基准把自洽的线上链误判成失败）。
 * 但 **--live 必须真的核对到线上**：线上 xml / 清单拉不到（网络、代理、CDN 故障）即判失败 exit 1，
 * 不再静默降级成本地自检 —— 2026-10-04 实测踩到：本机代理挂掉时 --live 打印"拉取失败"却仍报
 * `CHANNELS ok`，那是一个**没有核对过任何线上东西的绿灯**。要离线只看本地就**别加 --live**。
 *   node scripts/check-channels.js --quiet        # 只打印机器可读摘要行
 *
 * 机器可读摘要：`CHANNELS ok stable=<id> beta=<id>` 或 `CHANNELS fail <原因…>`
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
/* 默认只读本仓 release 与正式站点；环境变量供故障注入回归指向临时夹具/本地服务。 */
const REL = process.env.KH_CHECK_REL || path.join(ROOT, 'release');
const SITE = (process.env.KH_CHECK_SITE || 'https://moxiaoren.github.io/keyword-highlighter-extension').replace(/\/+$/, '');
const ARGV = process.argv.slice(2);
const LIVE = ARGV.indexOf('--live') >= 0;
const QUIET = ARGV.indexOf('--quiet') >= 0;
const DEEP = ARGV.indexOf('--deep') >= 0;   // 需与 --live 同用：真的下载线上产物，核 sha256 / crx 自身 ID
/* 所有线上探测都必须有上限：fetch 默认不超时，一个挂起的 HEAD/GET 会让门禁永远不返回。
 * 环境变量只用于故障注入回归，生产默认 15 秒。 */
const REQUEST_TIMEOUT_MS = Number(process.env.KH_CHECK_TIMEOUT_MS) > 0 ? Number(process.env.KH_CHECK_TIMEOUT_MS) : 15000;
/* --deep 要下完整安装包。超时计时器必须覆盖“读完 body”，不能只覆盖收到响应头：
 * 2026-12-16 实测响应头 200 后 body 卡住，旧包装器提前 clearTimeout，进程永不返回并阻断发布。
 * 支持 Range 的站点按 128 KiB 分片并发下载；不支持 Range 则单连接读完整个 body。 */
const DOWNLOAD_TIMEOUT_MS = Number(process.env.KH_CHECK_DOWNLOAD_TIMEOUT_MS) > 0 ? Number(process.env.KH_CHECK_DOWNLOAD_TIMEOUT_MS) : 60000;
const DOWNLOAD_CHUNK = Number(process.env.KH_CHECK_DOWNLOAD_CHUNK) > 0 ? Number(process.env.KH_CHECK_DOWNLOAD_CHUNK) : 131072;
const DOWNLOAD_CONCURRENCY = Number(process.env.KH_CHECK_DOWNLOAD_CONCURRENCY) > 0 ? Number(process.env.KH_CHECK_DOWNLOAD_CONCURRENCY) : 6;
const DOWNLOAD_ATTEMPTS = Number(process.env.KH_CHECK_DOWNLOAD_ATTEMPTS) > 0 ? Number(process.env.KH_CHECK_DOWNLOAD_ATTEMPTS) : 8;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function requestBuffer(url, headers, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: 'no-store', headers: headers || {}, signal: ctrl.signal });
    const buf = Buffer.from(await res.arrayBuffer()); // 计时器必须覆盖到这里，body 停滞也会被中止
    return { ok: res.ok, status: res.status, headers: res.headers, buf };
  } catch (e) {
    /* undici 的 "fetch failed" 把真正的 socket/timeout 原因藏在 cause 里；否则线上只看得到一句
     * fetch failed，既无法区分 CDN 慢与分片不完整，也无法判断该不该重试。 */
    if (ctrl.signal.aborted) throw new Error('请求/读取超时 ' + (timeoutMs || DOWNLOAD_TIMEOUT_MS) + 'ms');
    const why = e && e.cause ? ((e.cause.code || e.cause.name || '') + (e.cause.message ? ' ' + e.cause.message : '')).trim() : '';
    throw new Error((e && e.message || String(e)) + (why ? '（' + why + '）' : ''));
  } finally { clearTimeout(timer); }
}
/* 2026-12-16 实测：Pages 的 Range 可用，但个别分片会超过 60 秒或报 fetch failed。
 * 旧实现只重试 2..N 片，第一片失败直接把整份深检判死；随后所有分片走同一套有限重试，
 * 但 12 路 × 256 KiB 时仍有一个固定 URL 连续 6 次全部超时（用 curl 直接取同范围 5.9 秒成功）。
 * 现在同时：降低并发、缩小分片、每次尝试更换缓存键（attempt 参与 query，绝不复用卡死的连接/缓存对象），
 * 并把最后一次错误原因带出门禁。失败仍是失败，不放宽哈希或完整性判据。 */
async function withAttempts(label, fn) {
  let lastErr = null;
  for (let attempt = 0; attempt < DOWNLOAD_ATTEMPTS; attempt++) {
    try { return await fn(attempt); } catch (e) {
      lastErr = e;
      if (attempt + 1 < DOWNLOAD_ATTEMPTS) await sleep(Math.min(3000, 400 * (attempt + 1)));
    }
  }
  throw new Error(label + '重试 ' + DOWNLOAD_ATTEMPTS + ' 次仍失败：' + (lastErr && lastErr.message || lastErr));
}
async function downloadArtifact(url, t) {
  const first = await withAttempts('首片', async (attempt) => {
    const r = await requestBuffer(withCacheBust(url, t + '-try' + (attempt + 1)), { Range: 'bytes=0-' + (DOWNLOAD_CHUNK - 1) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r;
  });
  if (first.status !== 206) return first.buf; // 站点不支持 Range：这一份就是完整响应
  const cr = String(first.headers.get('content-range') || '');
  const total = Number((cr.match(/\/(\d+)$/) || [])[1]);
  if (!(total > 0) || first.buf.length === 0) throw new Error('Range 响应缺少有效的总长度');
  const out = Buffer.alloc(total);
  first.buf.copy(out, 0);
  const chunks = [];
  for (let start = first.buf.length; start < total; start += DOWNLOAD_CHUNK) chunks.push({ start, end: Math.min(total - 1, start + DOWNLOAD_CHUNK - 1) });
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const c = chunks[next++];
      try {
        await withAttempts('分片 ' + c.start + '-' + c.end + ' ', async (attempt) => {
          const r = await requestBuffer(withCacheBust(url, t + '-' + c.start + '-try' + (attempt + 1)), { Range: 'bytes=' + c.start + '-' + c.end });
          if (r.status !== 206 || r.buf.length !== c.end - c.start + 1) throw new Error('分片响应不完整 HTTP ' + r.status + ' ' + r.buf.length + '/' + (c.end - c.start + 1));
          if (!String(r.headers.get('content-range') || '').endsWith('/' + total)) throw new Error('分片总长度改变');
          r.buf.copy(out, c.start);
        });
      } catch (e) { throw e; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, chunks.length) }, worker));
  return out;
}

async function request(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try { return await fetch(url, Object.assign({ cache: 'no-store' }, options || {}, { signal: ctrl.signal })); }
  finally { clearTimeout(timer); }
}
function withCacheBust(url, t) {
  return url + (url.includes('?') ? '&' : '?') + 't=' + t;
}

const problems = [];
function bad(msg) { problems.push(msg); if (!QUIET) console.error('  ✗ ' + msg); }
function ok(msg) { if (!QUIET) console.log('  ✓ ' + msg); }
function info(msg) { if (!QUIET) console.log('    ' + msg); }

/* ── 期望的扩展 ID：从入库的一键安装脚本里读 ───────────────────────────── */
function readBatIds() {
  const p = path.join(ROOT, 'scripts', 'kh-autoupdate.bat');
  if (!fs.existsSync(p)) return { error: '缺 scripts/kh-autoupdate.bat（入库的权威副本）' };
  const buf = fs.readFileSync(p);                       // GBK，按字节找 ASCII 模式即可
  const txt = buf.toString('latin1');
  const grab = (name) => {
    const m = txt.match(new RegExp('set\\s+' + name + '\\s*=\\s*([a-p]{32})', 'i'));
    return m ? m[1].toLowerCase() : null;
  };
  const stable = grab('STABLE_ID'), beta = grab('BETA_ID');
  if (!stable || !beta) return { error: '在 kh-autoupdate.bat 里读不到 STABLE_ID / BETA_ID' };
  return { stable, beta };
}

/* ── crx 自身推导 ID（crx3 头部 crx_id + 内嵌 RSA 公钥，两处独立）──────── */
function idFromDer(der) {
  const d = crypto.createHash('sha256').update(der).digest().subarray(0, 16);
  let s = '';
  for (const b of d) s += String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15));
  return s;
}
function hexToId(hex) { let s = ''; for (const c of hex) s += String.fromCharCode(97 + parseInt(c, 16)); return s; }
function pbWalk(buf) {
  let off = 0; const out = {};
  const vi = () => { let r = 0n, s = 0n; for (;;) { const b = buf[off++]; r |= BigInt(b & 0x7f) << s; if (!(b & 0x80)) break; s += 7n; } return Number(r); };
  while (off < buf.length) {
    const k = vi(), f = Math.floor(k / 8), w = k % 8;
    if (w === 2) { const l = vi(); (out[f] = out[f] || []).push(buf.subarray(off, off + l)); off += l; }
    else if (w === 0) { (out[f] = out[f] || []).push(vi()); }
    else throw new Error('protobuf wiretype ' + w);
  }
  return out;
}
/** 返回 {crxId, pubId, pub} —— 解析失败返回 null（不抛，调用方决定怎么报） */
function parseCrx(file) {
  try {
    const buf = fs.readFileSync(file);
    if (buf.readUInt32LE(0) !== 0x34327243) return null;          // 'Cr24'
    const ver = buf.readUInt32LE(4);
    if (ver === 2) {
      const pkLen = buf.readUInt32LE(8);
      const pub = buf.subarray(16, 16 + pkLen);
      return { ver, crxId: null, pubId: idFromDer(pub), pub };
    }
    if (ver !== 3) return null;
    const hlen = buf.readUInt32LE(8);
    const F = pbWalk(buf.subarray(12, 12 + hlen));
    let crxId = null, pub = null;
    if (F[10000]) { const sd = pbWalk(F[10000][0]); if (sd[1]) crxId = hexToId(Buffer.from(sd[1][0]).toString('hex')); }
    if (F[2]) { const p = pbWalk(F[2][0]); if (p[1]) pub = p[1][0]; }
    return { ver, crxId, pubId: pub ? idFromDer(pub) : null, pub };
  } catch { return null; }
}

/* ── xml / 清单解析 ──────────────────────────────────────────────────── */
function readXml(file) {
  if (!fs.existsSync(file)) return null;
  const t = fs.readFileSync(file, 'utf8');
  const appid = (t.match(/<app\s[^>]*appid="([^"]+)"/i) || [])[1] || null;
  const codebase = (t.match(/<updatecheck\s[^>]*codebase="([^"]+)"/i) || [])[1] || null;
  const version = (t.match(/<updatecheck\s[^>]*version="([^"]+)"/i) || [])[1] || null;
  return { appid, codebase, version, file };
}
function readManifest(name) {
  const p = path.join(REL, name);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return { __parseError: e.message }; }
}
const base = (u) => (u ? u.split('/').pop() : null);

/* ── 版本不变量：测试版必须留在「当前稳定版」这条线上 ─────────────────────
 * 用户 2026-10-04 明确要求：「后续稳定版发版 2.0.2 之前，测试版都会在 2.0.2 之下，这个你需要确保」。
 * 理由不是洁癖：Chrome 只在「新号 > 已装号」时升级。测试版一旦跨到**下一个稳定版**的前缀
 * （稳定版 2.0.1 却发了测试版 2.0.2.1），装过这个测试版的机器就永远收不到 2.0.2 ——
 * 只能靠再发 2.0.3 去救，等于给自己挖坑。
 * 判据（只看前三段）：测试版前缀不得**高于**稳定版前缀。
 *   相等 = 正线（稳定 2.0.1 ⇒ 测试版 2.0.1.1、2.0.1.2 …）；
 *   更低 = 旧线（无害，例如稳定 2.0.2 已发、测试版镜像还停在 2.0.1.1）。
 * 反方向（稳定版号必须**高于**线上测试版）由 `scripts/release.js` 那条 fail-closed 的
 * 回退守卫拦；这里拦的是「测试版越到下一个稳定版前面去」。 */
function triPrefix(v) {
  return String(v).split('-')[0].split('.').slice(0, 3).map((n) => parseInt(n, 10) || 0);
}
function checkVersionInvariant(stableVer, betaVer, where) {
  if (!stableVer || !betaVer) return;            // 缺一侧无从判断（各自通道的检查已报过缺文件）
  const a = triPrefix(betaVer), b = triPrefix(stableVer);
  const d = (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  if (d > 0) {
    bad(where + ' 版本不变量被破坏：测试版 ' + betaVer + ' 的前缀高于当前稳定版 ' + stableVer
      + ' ⇒ 装了该测试版的机器收不到稳定版（Chrome 只按「新号 > 已装号」升级）。'
      + '测试版必须留在当前稳定版的线上（稳定 ' + stableVer + ' ⇒ 测试版 ' + stableVer + '.1、' + stableVer + '.2 …）；'
      + '要晋级稳定版请用 node scripts/bump-version.js release 抬到 ' + b[0] + '.' + b[1] + '.' + (b[2] + 1));
  } else {
    ok('版本不变量 ✓（测试版 ' + betaVer + ' 不高于当前稳定版 ' + stableVer + ' 的前缀，不会挡住稳定版升级）');
  }
}

/* ── 一条通道的校验 ─────────────────────────────────────────────────── */
function checkChannel(label, expectId, xmlName, manifestName) {
  if (!QUIET) console.log('\n' + label + '：');
  const xml = readXml(path.join(REL, xmlName));
  if (!xml) { bad(label + ' 缺少 release/' + xmlName); return; }
  if (xml.appid !== expectId) bad(label + ' ' + xmlName + ' 的 appid=' + xml.appid + ' 与 kh-autoupdate.bat 的 ' + expectId + ' 不一致（这就是"装了的人和更新源说的不是同一个扩展"）');
  else ok(xmlName + ' appid=' + xml.appid + '（与 kh-autoupdate.bat 一致）');

  const mf = readManifest(manifestName);
  if (!mf) bad(label + ' 缺少 release/' + manifestName);
  else if (mf.__parseError) bad(label + ' ' + manifestName + ' 不是合法 JSON：' + mf.__parseError);
  else {
    if (mf.version === xml.version) ok(manifestName + ' version=' + mf.version + '（与 ' + xmlName + ' 一致）');
    else bad(label + ' ' + xmlName + ' 的 version=' + (xml.version || '缺失') + ' 与 ' + manifestName + ' 的 ' + mf.version + ' 不一致');

    const zb = base(xml.codebase);
    if (zb && /\.zip$/i.test(zb)) {
      const zp = path.join(REL, zb);
      if (!fs.existsSync(zp)) info('（本机没有 ' + zb + '，跳过包哈希核对）');
      else {
        const h = crypto.createHash('sha256').update(fs.readFileSync(zp)).digest('hex').toUpperCase();
        const want = String(mf.sha256 || '').toUpperCase();
        if (want && h !== want) bad(label + ' ' + zb + ' 的实际 sha256=' + h.slice(0, 16) + ' 与 ' + manifestName + ' 声明的 ' + want.slice(0, 16) + ' 不一致');
        else if (want) ok(zb + ' sha256=' + h.slice(0, 16) + '…（与清单一致）');
      }
    }
  }

  /* 本机若有对应 crx：用它自己的字节再核一遍 appid（最强证据，CI 里通常没有这个文件） */
  const cb = base(xml.codebase);
  if (cb && /\.crx$/i.test(cb)) {
    const cp = path.join(REL, cb);
    if (!fs.existsSync(cp)) info('（本机没有 ' + cb + '，跳过 crx 自身 ID 核对）');
    else {
      const r = parseCrx(cp);
      if (!r) bad(label + ' ' + cb + ' 无法解析（不是 crx3/crx2？）');
      else {
        if (r.crxId && r.crxId !== xml.appid) bad(label + ' ' + cb + ' 头部 crx_id 推导=' + r.crxId + ' ≠ xml appid=' + xml.appid);
        if (r.pubId && r.pubId !== xml.appid) bad(label + ' ' + cb + ' 内嵌公钥推导=' + r.pubId + ' ≠ xml appid=' + xml.appid);
        if ((!r.crxId || r.crxId === xml.appid) && (!r.pubId || r.pubId === xml.appid)) ok(cb + ' 自身推导 ID=' + (r.crxId || r.pubId) + '（与 xml 一致）');
      }
    }
  }
}

/* ── 线上产物：可达性（--live）与内容（--deep）───────────────────────
 * 为什么单独一段：本仓历史上出过「crx 压根没进上传列表，而 update.xml 已经指向它 ⇒ 用户端自动更新 404」。
 * 只比 xml 里的 appid/版本抓不到这一类，必须真的去取那个地址。 */
async function checkArtifact(label, url, expectId, manifestName, t, online) {
  if (!url) { bad(label + '：xml / 清单里没有产物地址'); return; }
  const name = url.split('/').pop();
  try {
    const head = await request(withCacheBust(url, t), { method: 'HEAD' });
    if (!head.ok) bad('线上 ' + label + ' 产物不可达：HTTP ' + head.status + ' ' + name + '（用户端自动更新会 404）');
    else ok('线上 ' + name + ' 可达（HTTP ' + head.status + '）');
  } catch (e) { bad(label + ' 产物探测失败：' + (e && e.message || e)); return; }
  if (!DEEP) { info('（加 --deep 会真的下载产物、核 sha256 与 crx 自身 ID）'); return; }
  let buf;
  try { buf = await downloadArtifact(url, t); }
  catch (e) { bad(label + ' ' + name + ' 下载失败：' + (e && e.message || e)); return; }
  if (/\.crx$/i.test(name)) {
    const tmp = path.join(os.tmpdir(), 'kh-chk-' + name);
    try {
      fs.writeFileSync(tmp, buf);
      const r = parseCrx(tmp);
      if (!r) bad(label + ' 线上 ' + name + ' 不是可解析的 crx/crx3');
      else {
        const ids = [['头部 crx_id', r.crxId], ['内嵌公钥', r.pubId]].filter(([, v]) => v);
        for (const [how, id] of ids) if (id !== expectId) bad(label + ' 线上 ' + name + ' 的' + how + '推导 ID=' + id + ' ≠ xml 公告的 ' + expectId);
        if (ids.length && ids.every(([, v]) => v === expectId)) ok('线上 ' + name + ' 自身推导 ID=' + expectId + '（与 xml 一致）');
      }
    } finally { try { fs.unlinkSync(tmp); } catch { /* 忽略 */ } }
  } else {
    const h = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
    /* 比对基准必须是**线上清单**：仓库里的 release/<manifest> 只是镜像，随时可能落后于线上
     * （CI 发布不回写 main）。2026-10-04 实测踩到：拿本地镜像当基准 ⇒ 线上明明自洽，
     * --deep 却报"线上 zip sha256 ≠ 清单声明"的假失败。 */
    /* 只拿**线上清单**的 sha256 当基准；绝不能用仓库镜像兜底，否则线上清单缺 sha256 时
     * 反而会拿本地哈希判一个假通过。缺声明/缺线上清单都是硬失败。 */
    const wantOnline = String((online || {}).sha256 || '').toUpperCase();
    if (!online) bad(label + ' 线上 ' + name + ' 无法核对 sha256：线上清单不可用');
    else if (!wantOnline) bad(label + ' 线上 ' + name + ' 无法核对 sha256：线上清单未声明 sha256');
    else if (h !== wantOnline) bad(label + ' 线上 ' + name + ' sha256=' + h.slice(0, 16) + '… ≠ 线上清单声明的 ' + wantOnline.slice(0, 16) + '…');
    else ok('线上 ' + name + ' sha256=' + h.slice(0, 16) + '…（与线上清单一致）');
    const lm = readManifest(manifestName) || {};
    const wantLocal = String(lm.sha256 || '').toUpperCase();
    if (wantOnline && wantLocal && wantOnline !== wantLocal) {
      info('⚠️ 仓库镜像 release/' + manifestName + ' 声明的 sha256=' + wantLocal.slice(0, 16)
        + '… 与线上清单 ' + wantOnline.slice(0, 16) + '… 不同（镜像待同步；本检查只判线上自洽，镜像落后不算失败）');
    }
  }
}

/* ── 线上核对（发布后）──────────────────────────────────────────────── */
async function checkLive(label, expectId, xmlName, manifestName) {
  if (typeof fetch !== 'function') { bad('--live：本机 Node 无 fetch，无法核对线上（--live 要求必须核对，跳过即判不一致；只用本地检查请去掉 --live）'); return; }
  const t = Date.now();
  /* **先拿线上清单**：--deep 的 sha256 比对必须以线上清单为基准（仓库镜像可能落后，见 checkArtifact 注释）。 */
  let online = null;
  try {
    const mres = await withAttempts('线上 ' + manifestName + ' ', async () => {
      const r = await requestBuffer(withCacheBust(SITE + '/' + manifestName, t), {});
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    });
    online = JSON.parse(mres.buf.toString('utf8'));
    if (!online || typeof online !== 'object' || Array.isArray(online)) throw new Error('响应不是 JSON 对象');
  } catch (e) {
    online = null;
    bad('线上 ' + manifestName + ' 拉取失败：' + (e && e.message || e) + '（--live 要求必须核对到线上，拉不到即判不一致；网络/CDN 恢复后重跑，或去掉 --live 只看本地）');
  }
  try {
    const xres = await withAttempts('线上 ' + xmlName + ' ', async () => {
      const r = await requestBuffer(withCacheBust(SITE + '/' + xmlName, t), {});
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    });
    const x = xres.buf.toString('utf8');
    const appid = (x.match(/<app\s[^>]*appid="([^"]+)"/i) || [])[1];
    const version = (x.match(/<updatecheck\s[^>]*version="([^"]+)"/i) || [])[1];
    if (appid !== expectId) bad('线上 ' + label + ' ' + xmlName + ' 的 appid=' + appid + ' ≠ ' + expectId + '（线上更新源指向的是另一个扩展，该通道实际不会升级；注意 CDN 缓存，稍后可重跑）');
    else ok('线上 ' + xmlName + ' appid=' + appid + ' version=' + version);
    if (!version) bad('线上 ' + label + ' ' + xmlName + ' 缺少 version');
    if (online) {
      const declared = String(online.version || '');
      if (!declared) bad('线上 ' + label + ' ' + manifestName + ' 缺少 version');
      else if (version && declared !== String(version)) bad('线上 ' + label + ' 版本不一致：' + manifestName + '=' + declared + '，' + xmlName + '=' + version);
      else if (version) ok('线上 ' + manifestName + ' version=' + declared + '（与 ' + xmlName + ' 一致）');
    }
    const cb = (x.match(/<updatecheck\s[^>]*codebase="([^"]+)"/i) || [])[1];
    await checkArtifact(label, cb, expectId, manifestName, t, online);
    if (online) {
      for (const u of [online.zip, online.crx]) if (u && u !== cb) await checkArtifact(label + '·清单', u, expectId, manifestName, t, online);
    }
  } catch (e) { bad('线上 ' + xmlName + ' 拉取失败：' + (e && e.message || e) + '（--live 要求必须核对到线上，拉不到即判不一致；网络/CDN 恢复后重跑，或去掉 --live 只看本地）'); }
  if (online) {
    const mf = readManifest(manifestName);
    if (mf && !mf.__parseError && String(online.version) !== String(mf.version)) {
      info('⚠️ 线上 ' + manifestName + ' version=' + online.version + ' ≠ 仓库镜像 release/' + manifestName + ' 的 ' + mf.version
        + '（镜像待同步，以线上为准）');
    }
  }
}

async function main() {
  if (!QUIET) console.log('=== 更新通道自检（appid / 版本 / 产物） ===');
  const ids = readBatIds();
  if (ids.error) { console.error('  ✗ ' + ids.error); console.log('CHANNELS fail ' + ids.error); process.exit(1); }
  if (!QUIET) console.log('  kh-autoupdate.bat: STABLE_ID=' + ids.stable + '  BETA_ID=' + ids.beta);

  checkChannel('稳定通道', ids.stable, 'update.xml', 'latest.json');
  checkChannel('测试通道', ids.beta, 'update-beta.xml', 'latest-beta.json');

  /* 两条通道各自判完，再判**两条通道之间**的版本不变量。取的就是 release/ 里的两份镜像，
   * 也就是"即将发布的版本"——CI 里本步在发布之前，判失败即拒绝发布。 */
  if (!QUIET) console.log('\n两条通道之间的版本不变量：');
  {
    const sm = readManifest('latest.json') || {};
    const bm = readManifest('latest-beta.json') || {};
    checkVersionInvariant(sm.version, bm.version, '两条通道');
  }

  if (LIVE) {
    if (!QUIET) console.log('\n线上核对（--live）：');
    await checkLive('稳定通道', ids.stable, 'update.xml', 'latest.json');
    await checkLive('测试通道', ids.beta, 'update-beta.xml', 'latest-beta.json');
  }

  if (problems.length) {
    console.error('\n共 ' + problems.length + ' 项不一致：');
    problems.forEach((p, i) => console.error('  ' + (i + 1) + '. ' + p));
    console.log('CHANNELS fail ' + problems.length + ' 项');
    process.exit(1);
  }
  if (!QUIET) console.log('\n两条通道的 appid / 版本 / 产物一致 ✓（本地与线上均要求清单和更新源版本相等）');
  console.log('CHANNELS ok stable=' + ids.stable + ' beta=' + ids.beta);
}

if (require.main === module) {
  main().catch((e) => { console.error('异常：' + (e && e.message || e)); process.exit(1); });
}

module.exports = { checkChannel, checkLive, checkArtifact, checkVersionInvariant, request, downloadArtifact };
