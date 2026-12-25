'use strict';
/* R-05：故障注入验证发布请求层的超时/退避/错误分类，以及写前防降级 fail-closed。 */
const H = require('../harness');
const fs = require('fs');
const path = require('path');
const { suite, test, eq, truthy, falsy } = H;

module.exports = async function run() {
  const net = require('../../scripts/net-retry');
  suite('R-05 · 发布链路超时重试、错误分类与防降级');
  const res = (status) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => '' } });

  await test('网络异常/超时后自动退避重试，第 3 次成功且等待为指数退避', async () => {
    let calls = 0; const waits = [];
    const r = await net.fetchWithRetry('https://example.invalid/x', {
      maxAttempts: 4, timeoutMs: 100, baseDelayMs: 10, sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => { calls++; if (calls === 1) throw new Error('ECONNRESET'); if (calls === 2) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } return res(200); }
    });
    eq(r.status, 200); eq(calls, 3); eq(JSON.stringify(waits), JSON.stringify([10, 20]));
  });

  await test('429/5xx 重试且第 k 次成功即停；普通 4xx 立即返回不浪费重试', async () => {
    const seq = [503, 429, 200]; let calls = 0; const waits = [];
    const r = await net.fetchWithRetry('https://example.invalid/x', {
      maxAttempts: 4, baseDelayMs: 7, sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => res(seq[calls++])
    });
    eq(r.status, 200); eq(calls, 3); eq(JSON.stringify(waits), JSON.stringify([7, 14]));
    let n = 0;
    const four = await net.fetchWithRetry('https://example.invalid/x', { maxAttempts: 4, sleep: async () => {}, fetchImpl: async () => { n++; return res(404); } });
    eq(four.status, 404); eq(n, 1);
  });

  await test('持续 5xx 只尝试有限次数并返回最后响应；挂起请求触发 Abort 超时且按次数收口，不永久挂起', async () => {
    let n = 0;
    const five = await net.fetchWithRetry('https://example.invalid/x', { maxAttempts: 3, baseDelayMs: 0, sleep: async () => {}, fetchImpl: async () => { n++; return res(502); } });
    eq(five.status, 502); eq(n, 3);
    let m = 0;
    let caught = null;
    try {
      await net.fetchWithRetry('https://example.invalid/x', { maxAttempts: 2, timeoutMs: 12, baseDelayMs: 0, sleep: async () => {},
        fetchImpl: async (url, opts) => { m++; return new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted')))); } });
    } catch (e) { caught = e; }
    truthy(caught && caught.name === 'RequestTimeoutError', '必须报明确的超时错误'); eq(m, 2);
  });

  await test('线上版本解析与防降级：本地更低红灯、同版/升级放行，响应无版本/非 JSON 也拒绝而不是放行', () => {
    eq(net.liveVersion('{"version":"2.0.23"}', true), '2.0.23');
    eq(net.liveVersion('<updatecheck version="2.0.23.1" codebase="x"/>', false), '2.0.23.1');
    eq(net.liveVersion('<html>维护中</html>', false), '');
    truthy(net.assertNoDowngrade('2.0.23.2', '2.0.23.1'));
    truthy(net.assertNoDowngrade('2.0.23.1', '2.0.23.1'));
    let e = null; try { net.assertNoDowngrade('2.0.22.9', '2.0.23'); } catch (x) { e = x; }
    truthy(e && /拒.*降级/.test(e.message), '降级必须抛错');
    let e2 = null; try { net.assertNoDowngrade('2.0.23', ''); } catch (x) { e2 = x; }
    truthy(e2 && /无法解析/.test(e2.message), '探测不到版本必须 fail-closed');
  });

  await test('接线守卫：publish-gh 的 API/探测走带超时重试层，降级不再 exit 0；清单按本次通道选；镜像先全量拉完再整套替换', () => {
    const pub = fs.readFileSync(path.join(__dirname, '../../scripts/publish-gh.js'), 'utf8');
    truthy(pub.includes("const net = require('./net-retry')"));
    truthy(pub.includes("net.fetchWithRetry(url.startsWith('http')"));
    truthy(pub.includes("net.fetchWithRetry(SITE + '/' + name"));
    truthy(pub.includes('net.assertNoDowngrade(local, live)'));
    truthy(pub.includes("await noDowngrade('latest-beta.json', betaVersion, true)"));
    truthy(pub.includes("await noDowngrade('latest.json', stableVersion, true)"),
      'stable latest.json 也是 JSON，不能用 update.xml 的解析口径做写前检查');
    truthy(!pub.includes("本次不发布（防止把通道降级）'));\n        process.exit(0)"), '旧降级 exit 0 必须删除');
    truthy(pub.includes("const manifestName = BETA_ONLY ? 'latest-beta.json' : 'latest.json'"));
    const sync = fs.readFileSync(path.join(__dirname, '../../scripts/sync-mirrors.js'), 'utf8');
    truthy(sync.includes('fetchWithRetry(url'));
    truthy(sync.includes('if (!DRY && !failed && staged.length)'));
    truthy(sync.includes('已拒绝写入任何镜像文件'));
    falsy(/fetch\(url, \{ headers: \{ Accept: 'application\/vnd\.github\.raw'/.test(sync), '镜像不得再裸 fetch');
  });
};
