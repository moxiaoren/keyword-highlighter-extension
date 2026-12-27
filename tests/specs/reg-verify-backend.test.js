/* tests/specs/reg-verify-backend.test.js — T-02
 * 核验后台真实实现（从 service-worker.js 原样截取，不用重写的同名函数）的故障注入回归。
 * 锁：站点登录态只从 MAIN world 读、token 仅随本次后台 fetch 发出；
 *     自己开的后台标签必关且不碰用户标签；401/HTML/配额/网络失败分类不冒充未登录或命中。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');

function makeBackend(opts) {
  opts = opts || {};
  const sw = fs.readFileSync(path.join(ROOT, 'background/service-worker.js'), 'utf8');
  const start = sw.indexOf('const REG_VERIFY_INFLIGHT');
  const end = sw.indexOf('const HANDLERS = {', start);
  truthy(start > 0 && end > start, '必须从真实 service-worker 截取核验段');
  const calls = { fetch: [], create: [], remove: [], get: [], query: [], exec: [], cacheGet: 0, cacheSet: 0 };
  let nextId = 50;
  const listeners = [];
  const tabs = (opts.tabs || []).map(t => Object.assign({}, t));
  const mem = opts.mem || {};
  const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const cacheDelay = Number(opts.storageDelay) || 0;
  const chrome = {
    storage: { local: {
      get: (key, cb) => {
        calls.cacheGet += 1;
        setTimeout(() => cb({ [key]: clone(mem[key]) }), cacheDelay);
      },
      set: (obj, cb) => {
        calls.cacheSet += 1;
        setTimeout(() => { for (const k of Object.keys(obj)) mem[k] = clone(obj[k]); cb(); }, cacheDelay);
      }
    } },
    tabs: {
      query: async (q) => { calls.query.push(q); const origin = String(q.url || '').replace(/\/\*$/, ''); return tabs.filter(t => String(t.url || '').startsWith(origin)); },
      create: async (o) => { calls.create.push(o); const t = Object.assign({ id: ++nextId, active: false, status: opts.newTabStatus || 'loading', url: o.url }, opts.createdTab || {}); tabs.push(t); return t; },
      get: async (id) => { calls.get.push(id); const t = tabs.find(x => x.id === id); if (!t) throw new Error('no tab'); return Object.assign({}, t); },
      remove: async (id) => { calls.remove.push(id); const i = tabs.findIndex(x => x.id === id); if (i >= 0) tabs.splice(i, 1); },
      onUpdated: {
        addListener: (fn) => { listeners.push(fn); if (opts.completeOnListen) setTimeout(() => fn(nextId, { status: 'complete' }), 1); },
        removeListener: (fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }
      }
    },
    scripting: {
      executeScript: async (o) => { calls.exec.push(o); return [{ result: opts.token === undefined ? 'secret-token-value' : opts.token }]; }
    }
  };
  const timers = new Set();
  const ctx = {
    chrome, URL, Promise, Map, Date, encodeURIComponent, console,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, Math.min(Number(ms) || 0, opts.maxDelay === undefined ? 12000 : opts.maxDelay)); timers.add(t); return t; },
    clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
    fetch: async (url, init) => {
      calls.fetch.push({ url, init });
      if (opts.fetchThrows) throw new Error('network down');
      if (opts.deferred) await opts.deferred;
      return {
        status: opts.status || 200,
        text: async () => opts.text !== undefined ? opts.text : JSON.stringify(opts.json === undefined ? [{
          errorCode: 0, owners: '河北广播电视台', softwareFullName: '黄时新闻', registerDate: '2025-12-19',
          registerNumber: '2025SA0239675', rightScope: '全部权利'
        }] : opts.json)
      };
    }
  };
  vm.createContext(ctx);
  vm.runInContext(sw.slice(start, end) + '\nthis.__api = { regVerify, regQuery, regParse, regBase, REG_VERIFY_INFLIGHT, regCachePersist, regCacheMerge, regCacheTrim };', ctx, { filename: 'service-worker.js#reg-verify' });
  const cleanup = () => { for (const t of timers) clearTimeout(t); timers.clear(); };
  return { api: ctx.__api, calls, chrome, cleanup, mem };
}

module.exports = async function run() {
  suite('T-02 · 登记号核验后台真实链路与故障注入');
  const ORIGIN = 'http://verify.example.test';
  const NUM = '2025SA0239675';

  await test('已有站点标签：复用登录态，token 只随本次 fetch，命中回官方多主体，不碰用户标签', async () => {
    const b = makeBackend({ tabs: [{ id: 7, url: ORIGIN + '/app', status: 'complete', active: true }] });
    try {
      const r = await b.api.regVerify({ num: '2025-SA-0239675', base: ORIGIN + '/ignored/path' });
      eq(r.ok, true); eq(r.data.state, 'hit'); eq(r.data.owners, '河北广播电视台'); eq(r.data.registerDate, '2025-12-19');
      eq(b.calls.create.length, 0); eq(b.calls.remove.length, 0); eq(b.calls.fetch.length, 1);
      eq(b.calls.fetch[0].url, ORIGIN + '/bqjc/certificate/searchTotalInfo?registerNumber=' + NUM);
      eq(b.calls.fetch[0].init.headers['X-Access-Token'], 'secret-token-value');
      eq(b.calls.fetch[0].init.credentials, 'omit'); eq(b.calls.fetch[0].init.cache, 'no-store');
      eq(b.calls.exec[0].world, 'MAIN'); eq(b.calls.exec[0].target.tabId, 7);
      falsy(JSON.stringify(r).includes('secret-token-value'), '回执不得泄漏 token');
      eq(b.api.REG_VERIFY_INFLIGHT.size, 0);
    } finally { b.cleanup(); }
  });

  await test('无站点标签：开头后台页读取完成即关；用户正在看的新页不关', async () => {
    for (const active of [false, true]) {
      const b = makeBackend({ tabs: [], completeOnListen: true, createdTab: { active } });
      try {
        const r = await b.api.regVerify({ num: NUM, base: ORIGIN });
        eq(r.data.state, 'hit'); eq(b.calls.create.length, 1);
        eq(b.calls.create[0].url, ORIGIN + '/storepage/VerifyForStore');
        eq(b.calls.create[0].active, false);
        eq(b.calls.remove.length, active ? 0 : 1);
        if (!active) eq(b.calls.remove[0], b.calls.exec[0].target.tabId);
      } finally { b.cleanup(); }
    }
  });

  await test('站点页一直没有 ready：有界超时，不永久挂起；读不到 token 判未登录并清理自己的标签', async () => {
    const b = makeBackend({ tabs: [], newTabStatus: 'loading', token: '', maxDelay: 12 });
    try {
      const t = Date.now();
      const r = await b.api.regVerify({ num: NUM, base: ORIGIN });
      truthy(Date.now() - t < 1000, '等待必须受 REG_TAB_WAIT_MS 上界约束');
      eq(r.data.state, 'nologin'); eq(b.calls.remove.length, 1);
    } finally { b.cleanup(); }
  });

  await test('401/403/登录 HTML：nologin；JSON 里的配额提示、断网、坏响应：error(quota) 不冒充未登录', async () => {
    for (const status of [401, 403]) {
      const b = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], status });
      try { eq((await b.api.regVerify({ num: NUM, base: ORIGIN })).data.state, 'nologin'); } finally { b.cleanup(); }
    }
    const html = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], text: '<html>登录</html>' });
    try { eq((await html.api.regVerify({ num: NUM, base: ORIGIN })).data.state, 'nologin'); } finally { html.cleanup(); }
    const quota = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], json: { success: false, message: '查询次数已用完' } });
    try { const r = await quota.api.regVerify({ num: NUM, base: ORIGIN }); eq(r.data.state, 'error'); eq(r.data.error, 'quota'); } finally { quota.cleanup(); }
    const net = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], fetchThrows: true });
    try { eq((await net.api.regVerify({ num: NUM, base: ORIGIN })).data.state, 'error'); } finally { net.cleanup(); }
  });

  await test('查无记录：官方 204 壳为 miss；非法编号/非法站点根为 error 且不外发请求', async () => {
    const miss = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], json: [{ errorCode: 204, publicityRegisterType: 'error' }] });
    try { eq((await miss.api.regVerify({ num: NUM, base: ORIGIN })).data.state, 'miss'); } finally { miss.cleanup(); }
    const bad = makeBackend();
    try {
      eq((await bad.api.regVerify({ num: 'abc', base: ORIGIN })).error, 'bad-number');
      eq((await bad.api.regVerify({ num: NUM, base: 'javascript:alert(1)' })).error, 'bad-base');
      eq(bad.calls.query.length, 0); eq(bad.calls.fetch.length, 0);
    } finally { bad.cleanup(); }
  });

  await test('同编号并发去重：只开一次查询，结束后清除在途标记允许重试', async () => {
    let release; const gate = new Promise(r => { release = r; });
    const b = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], deferred: gate });
    try {
      const p1 = b.api.regVerify({ num: NUM, base: ORIGIN });
      const p2 = b.api.regVerify({ num: NUM, base: ORIGIN });
      await new Promise(r => setTimeout(r, 10));
      eq(b.calls.fetch.length, 1); eq(b.api.REG_VERIFY_INFLIGHT.size, 1);
      release(); const [r1, r2] = await Promise.all([p1, p2]);
      eq(r1.data.state, 'hit'); eq(r1.data.owners, '河北广播电视台'); eq(r2.data.state, 'hit'); eq(r2.data.owners, '河北广播电视台');
      await new Promise(r => setTimeout(r, 0)); eq(b.api.REG_VERIFY_INFLIGHT.size, 0);
      await b.api.regVerify({ num: NUM, base: ORIGIN }); eq(b.calls.fetch.length, 2);
    } finally { release(); b.cleanup(); }
  });

  await test('变更记录 R41：软件名称/简称变更后以新值为准，原 R11 旧名称不再冒出（需求④）', async () => {
    const r11 = {
      errorCode: 0, publicityRegisterType: 'R11', registerNumber: '2024SR1876916', owners: '某某科技有限公司',
      softwareFullName: '旧应用名称', softwareShortName: '旧简称', version: 'V1.0', registerDate: '2024-11-20', rightScope: '全部权利'
    };
    const r41 = {
      errorCode: 0, publicityRegisterType: 'R41', registerNumber: '2024SR1876916', changeNumber: '1',
      items: '软件全称,软件简称,版本号', beforeContent: '旧应用名称,旧简称,V1.0', afterContent: '新应用名称,新简称,V2.0',
      registerDate: '2025-03-01'
    };
    const b = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], json: [r41, r11] });
    try {
      const r = await b.api.regVerify({ num: '2024SR1876916', base: ORIGIN });
      eq(r.ok, true); eq(r.data.state, 'hit');
      eq(r.data.softwareFullName, '新应用名称', '必须取变更后的软件全称');
      eq(r.data.softwareShortName, '新简称');
      eq(r.data.version, 'V2.0');
      eq(r.data.owners, '某某科技有限公司', '未变更的著作权人保持原样');
      eq(r.data.changeAware, 1, '新版结果带标记，前端才敢用这份缓存');
      eq(r.data.changes.length, 1);
      eq(r.data.changes[0].changeNumber, '1');
      eq(r.data.changes[0].beforeContent, '旧应用名称,旧简称,V1.0');
      eq(r.data.changes[0].applied.softwareFullName, '新应用名称');
      eq(r11.softwareFullName, '旧应用名称', '原始记录不许被改写');
    } finally { b.cleanup(); }

    const own = Object.assign({}, r41, { items: '著作权人', beforeContent: '旧版权方', afterContent: '新版权方', registerDate: '2025-06-01' });
    const b2 = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], json: [r11, r41, own] });
    try {
      const r = await b2.api.regVerify({ num: '2024SR1876916', base: ORIGIN });
      eq(r.data.owners, '新版权方', '著作权人变更同样以最新 R41 为准');
      eq(r.data.softwareFullName, '新应用名称', '更早的名称变更继续生效');
      eq(r.data.changes.map((c) => c.registerDate).join('|'), '2025-03-01|2025-06-01', '多条变更按登记日期升序累加');
    } finally { b2.cleanup(); }

    /* 著作权人名单本身带逗号、与 items 项数对不上：名称按位、著作权人取中间整段，不许错位贴到名称上 */
    const listChange = Object.assign({}, r41, { items: '软件全称,著作权人,版本号', beforeContent: '旧应用名称,旧版权方,V1.0', afterContent: '新应用名称,新版权方甲,新版权方乙,V3.0', registerDate: '2025-08-01' });
    const parsed = b.api.regParse([r11, listChange]);
    eq(parsed.softwareFullName, '新应用名称');
    eq(parsed.owners, '新版权方甲,新版权方乙');
    eq(parsed.version, 'V3.0');

    /* 只有 R41、没有 R11（换发/补发场景）：拿 R41 当底仍能给出新名称 */
    const only = b.api.regParse([Object.assign({}, r41, { softwareFullName: '旧应用名称', owners: '' })]);
    eq(only.state, 'hit'); eq(only.softwareFullName, '新应用名称');
  });

  await test('★ 登记核验缓存并发：两个编号同时落盘不互相覆盖，不同键都保留', async () => {
    const b = makeBackend({ tabs: [{ id: 7, url: ORIGIN, status: 'complete' }], storageDelay: 4 });
    try {
      const [a, c] = await Promise.all([
        b.api.regVerify({ num: NUM, base: ORIGIN }),
        b.api.regVerify({ num: '2025SR0239675', base: ORIGIN })
      ]);
      eq(a.data.state, 'hit'); eq(c.data.state, 'hit');
      eq(b.calls.fetch.length, 2);
      const map = b.mem.khRegVerifyV1 || {};
      truthy(map[ORIGIN + '#' + NUM], '第一个编号的核验结论必须落盘');
      truthy(map[ORIGIN + '#2025SR0239675'], '第二个编号的核验结论不能被旧快照覆盖');
      eq(Object.keys(map).length, 2);
    } finally { b.cleanup(); }
  });

  await test('★ 登记核验缓存统一14天/200条：过期和超出上限的最旧条目都清理', async () => {
    const now = Date.now();
    const seed = {};
    for (let i = 0; i < 205; i++) seed['seed#' + i] = { state: 'miss', at: now - i * 1000 };
    seed['seed#expired'] = { state: 'hit', changeAware: 1, at: now - 15 * 24 * 3600 * 1000 };
    const b = makeBackend({ mem: { khRegVerifyV1: seed }, storageDelay: 1 });
    try {
      await b.api.regCachePersist('new#key', { state: 'miss' });
      const map = b.mem.khRegVerifyV1;
      eq(Object.keys(map).length, 200, '超过200条必须裁到200');
      truthy(!map['seed#expired'], '超过14天的条目必须清理');
      truthy(!map['seed#204'], '最旧的超限条目必须清理');
      truthy(map['new#key'], '新写入条目保留');
      /* 同键旧版本回写不得覆盖更新的结论 */
      await b.api.regCacheMerge({ entries: { 'new#key': { state: 'hit', changeAware: 1, at: now - 1000 } } });
      eq(b.mem.khRegVerifyV1['new#key'].state, 'miss', '较旧的同键结论不得覆盖较新的结论');
    } finally { b.cleanup(); }
  });
};
