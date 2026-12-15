/* R-05：发布链路的请求必须有超时、有限退避重试与明确失败。
 * 仅处理瞬时错误（网络异常/超时、429、5xx）；4xx（401/403/404）不重试，免得把凭据/路径错误拖成长时间卡住。 */
'use strict';

class RequestTimeoutError extends Error {
  constructor(timeoutMs) {
    super('请求超时（>' + timeoutMs + 'ms）');
    this.name = 'RequestTimeoutError';
    this.code = 'ETIMEDOUT';
  }
}

async function fetchWithRetry(url, opts) {
  const o = opts || {};
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(o.timeoutMs || 15000);
  const maxAttempts = Math.max(1, Number(o.maxAttempts || 4));
  const baseDelayMs = Math.max(0, Number(o.baseDelayMs == null ? 500 : o.baseDelayMs));
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const fetchOpts = Object.assign({}, o);
  for (const k of ['fetchImpl', 'timeoutMs', 'maxAttempts', 'baseDelayMs', 'sleep']) delete fetchOpts[k];
  if (typeof fetchImpl !== 'function') throw new Error('当前运行环境没有 fetch');
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ctrl = new AbortController();
    let timer = null;
    let timedOut = false;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        try { ctrl.abort(); } catch (e) { /* ignore */ }
        reject(new RequestTimeoutError(timeoutMs));
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        fetchImpl(url, Object.assign({}, fetchOpts, { signal: ctrl.signal })),
        timeout
      ]);
      clearTimeout(timer);
      const status = Number(res.status);
      const transient = status === 429 || status >= 500 || (o.retryOn401 === true && status === 401);
      if (transient && attempt < maxAttempts) {
        try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch (e) { /* ignore */ }
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        await sleep(delay);
        continue;
      }
      return res;
    } catch (e) {
      clearTimeout(timer);
      lastErr = timedOut ? new RequestTimeoutError(timeoutMs) : e;
      if (attempt >= maxAttempts) break;
      await sleep(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
  throw lastErr || new Error('请求失败');
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 从线上 JSON / update.xml 提取版本号；解析失败返回 ''。 */
function liveVersion(text, isJson) {
  if (isJson) {
    try { return String((JSON.parse(text) || {}).version || ''); } catch (e) { return ''; }
  }
  return String((String(text).match(/<updatecheck[^>]*version=['"]([^'"]+)['"]/i) || [])[1] || '');
}

/** 防降级是写前闸门：探测失败/无版本/本地落后一律明确拒绝，不允许静默放行或退出 0。 */
function assertNoDowngrade(local, live) {
  if (!live) throw new Error('线上版本无法解析，拒绝在未知状态下发布');
  if (compareVersions(local, live) < 0) throw new Error('拒绝降级：本地 ' + local + ' < 线上 ' + live);
  return true;
}

module.exports = { fetchWithRetry, compareVersions, liveVersion, assertNoDowngrade, RequestTimeoutError };
