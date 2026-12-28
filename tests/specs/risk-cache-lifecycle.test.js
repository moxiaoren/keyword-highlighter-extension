/* tests/specs/risk-cache-lifecycle.test.js — AI 深查缓存串行合并 & 面板生命周期（2.0.24.9）
 * ----------------------------------------------------------------------------
 * 锁四件事：
 *   ① 后台把页面 pending/结论与 AI 回执串到同一条写队列，不再各自 get→整表 set 互相覆盖；
 *   ② 后台合并也做 14 天过期 + 200 条上限裁剪，旧代次回执不得落盘；
 *   ③ 扩展环境的 riskFlush 走 RISK_CACHE_PUT 增量合并，不直接整表写 storage；
 *   ④ 面板销毁/换新代后迟到回执不入账；缓存读回已直接刷新徽标时不再多排一次 refresh。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeBackground(sw) {
  const start = sw.indexOf('const RISK_CACHE_TTL =');
  const end = sw.indexOf('function riskScan(', start);
  truthy(start >= 0 && end > start, '要能找到后台深查缓存事务实现');
  const src = sw.slice(start, end);
  return new Function('chrome', 'RISK_CACHE_KEY', 'RISK_EPOCH',
    src + '\n; return { persistRiskResult, riskCacheMerge, trimRiskCache };');
}

function mockStorage(delay) {
  let data = {};
  let sets = 0;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const wait = () => sleep(typeof delay === 'function' ? delay() : delay);
  const chrome = {
    runtime: { lastError: null },
    storage: {
      local: {
        get(key, cb) {
          wait().then(() => cb({ [key]: data[key] === undefined ? undefined : clone(data[key]) }));
        },
        set(obj, cb) {
          wait().then(() => {
            data = Object.assign({}, data, clone(obj));
            sets++;
            setTimeout(() => { if (cb) cb(); }, 0);
          });
        },
      },
    },
  };
  return { chrome, snapshot: () => clone(data), sets: () => sets };
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const note = read('src/features/important-note.js');
  const sw = read('background/service-worker.js');
  const originalChrome = global.chrome;
  const freshPanel = () => Object.assign({}, KH.ImportantNote.panel);

  suite('2.0.24.9 · AI 深查缓存串行合并与生命周期');

  await test('★ 页面 pending/结论与后台回执并发写不互相覆盖', async () => {
    const s = mockStorage(() => 2 + Math.floor(Math.random() * 6));
    const RISK_EPOCH = new Map([['a', 1], ['e', 1]]);
    const B = makeBackground(sw)(s.chrome, 'khRiskAuditV1', RISK_EPOCH);
    const now = Date.now();
    await Promise.all([
      B.persistRiskResult('a', { ok: true, __riskSeq: 1, data: { verdict: 'safe', iconRisk: 'none' }, text: 'ok-a' }),
      B.riskCacheMerge({ entries: { b: { at: now, pending: true }, c: { at: now + 1, verdict: 'risky', iconRisk: 'high' } } }),
      B.riskCacheMerge({ entries: { d: { at: now + 2, pending: true } } }),
      B.persistRiskResult('e', { ok: true, __riskSeq: 1, data: { verdict: 'safe', iconRisk: 'none' }, text: 'ok-e' }),
    ]);
    const cache = s.snapshot().khRiskAuditV1 || {};
    eq(Object.keys(cache).sort().join(','), 'a,b,c,d,e', '四条并发写入不能丢任何一条');
    eq(cache.a.text, 'ok-a');
    eq(cache.c.verdict, 'risky');
    eq(cache.b.pending, true);
    truthy(s.sets() >= 4, '事务应逐个落盘');
  });

  await test('★ 后台合并同 key 取 at 新的；旧代次回执不写；超上限/过期被裁掉', async () => {
    const s = mockStorage(1);
    const RISK_EPOCH = new Map([['a', 2]]);
    const B = makeBackground(sw)(s.chrome, 'khRiskAuditV1', RISK_EPOCH);
    const base = Date.now();
    await B.riskCacheMerge({ entries: { same: { at: base - 1000, verdict: 'suspect' }, drop: { at: base - 1000, verdict: 'suspect' } } });
    await B.riskCacheMerge({ entries: { same: { at: base, verdict: 'risky' }, drop: { at: base - 1000, verdict: 'safe' } } });
    let cache = s.snapshot().khRiskAuditV1;
    eq(cache.same.verdict, 'risky', '同 key 取 at 新的');
    eq(cache.drop.verdict, 'suspect', '等值旧快照不能盖掉已落盘结论');
    await B.persistRiskResult('a', { ok: true, __riskSeq: 1, data: { verdict: 'risky' } });
    cache = s.snapshot().khRiskAuditV1;
    falsy(cache.a, '旧代次回执不得落盘');
    const now = Date.now();
    const bulk = {};
    bulk.ttl = { at: now - 15 * 24 * 60 * 60 * 1000, verdict: 'safe' };
    for (let i = 0; i < 205; i++) bulk['k' + i] = { at: now - i * 1000, verdict: 'safe' };
    await B.riskCacheMerge({ entries: bulk });
    cache = s.snapshot().khRiskAuditV1;
    falsy(cache.ttl, '超过 14 天的条目应被裁掉');
    eq(Object.keys(cache).length, 200, '缓存总条数不得超过 200');
    truthy(!cache.k204 && cache.k0, '超限时裁掉 at 最旧的条目');
  });

  await test('★ 磁盘存量超限/过期但本次没有新条目时也要裁剪落盘，裁净后无变化不再写', async () => {
    const s = mockStorage(1);
    const B = makeBackground(sw)(s.chrome, 'khRiskAuditV1', new Map());
    const now = Date.now();
    const bulk = { expired: { at: now - 15 * 24 * 60 * 60 * 1000, verdict: 'safe' } };
    for (let i = 0; i < 205; i++) bulk['k' + i] = { at: now - i * 1000, verdict: 'safe' };
    await new Promise((resolve) => s.chrome.storage.local.set({ khRiskAuditV1: bulk }, resolve));
    const before = s.sets();
    /* 与磁盘等值的最新条目不会让 mutate 返回 true，唯一写盘理由只能是 trim。 */
    const r = await B.riskCacheMerge({ entries: { k0: { at: now, verdict: 'safe' } } });
    eq(r.ok, true);
    const cache = s.snapshot().khRiskAuditV1;
    falsy(cache.expired, '本次无新条目也不能让过期缓存永久留在磁盘');
    eq(Object.keys(cache).length, 200, '本次无新条目也不能让磁盘缓存超过 200 条');
    truthy(!cache.k204 && cache.k0, '裁剪保留 at 最新的条目');
    truthy(s.sets() > before, '裁剪后的表要落盘');
    const afterTrim = s.sets();
    await B.riskCacheMerge({ entries: { k0: { at: now, verdict: 'safe' } } });
    eq(s.sets(), afterTrim, '已干净且无变化时不应重复写盘');
  });

  await test('★ riskFlush 走后台增量合并；缓存读回已刷徽标时不再多排 refresh', () => {
    try {
      let sent = null;
      global.chrome = {
        runtime: { lastError: null, sendMessage(m, cb) { sent = m; if (cb) cb(); } },
        storage: { local: { get() { throw new Error('ext route should not direct get'); }, set() { throw new Error('ext route should not direct set'); } } },
      };
      const p = freshPanel();
      p._riskMap = { k: { at: Date.now(), pending: true } };
      p.riskFlush();
      eq(sent && sent.type, KH.MSG.RISK_CACHE_PUT, '扩展环境要发 RISK_CACHE_PUT');
      eq(sent.entries.k.pending, true);
      const p2 = freshPanel();
      p2.epoch = 1;
      p2._riskLoading = false;
      p2._riskMap = null;
      const painted = [1, 0];
      const refreshes = [];
      p2.decorateRiskAll = () => painted.shift();
      p2.requestRefresh = (r) => refreshes.push(r);
      p2.saveRiskCache = () => {};
      global.chrome = { storage: { local: { get(key, cb) { cb({ khRiskAuditV1: { k: { at: Date.now(), verdict: 'safe' } } }); } } } };
      p2.loadRiskCache();
      eq(refreshes.length, 0, 'decorateRiskAll 已更新卡片时不应再排 refresh');
      p2._riskLoading = false;
      p2._riskMap = null;
      p2.loadRiskCache();
      eq(refreshes.length, 1, '一张卡都没覆盖到时要退回补刷一次');
      eq(refreshes[0], 'risk-cache');
    } finally {
      global.chrome = originalChrome;
    }
  });

  await test('★ riskAsk 销毁可取消等待并清定时器；旧代次/销毁后迟到回执不入账', async () => {
    try {
      global.chrome = { runtime: { lastError: null, sendMessage() {} } };
      const p = freshPanel();
      p._riskAsks = new Set();
      const wait = p.riskAsk({ key: 'k', title: '', icon: '', dev: '', pkg: '', seq: 1, epoch: 0 }, () => {});
      eq(p._riskAsks.size, 1);
      for (const fn of Array.from(p._riskAsks)) fn();
      const res = await wait;
      eq(res.cancelled, true, '销毁取消应结束等待');
      eq(p._riskAsks.size, 0, '结束后移出等待表');
      const p2 = freshPanel();
      p2.epoch = 2;
      p2._riskMap = {};
      p2._riskJobs = {};
      let saved = 0;
      let painted = 0;
      p2.saveRiskCache = () => { saved++; };
      p2.paintVerdictsAll = () => { painted++; };
      p2.riskSettle({ key: 'k', seq: 1, epoch: 1 }, { ok: true, data: { verdict: 'safe' } }, true);
      eq(saved, 0, '销毁后迟到成功不得落盘');
      eq(painted, 0, '销毁后迟到成功不得重绘');
      falsy(p2._riskMap.k, '销毁后旧回执不得写内存表');
      truthy(/destroy\(\) \{[\s\S]{0,3200}this\._riskSaveTimer[\s\S]{0,260}this\.riskFlush\(\);[\s\S]{0,1200}this\._riskJobs = \{\};[\s\S]{0,260}this\._riskMap = null;/.test(note),
        'destroy 要先 flush 防抖缓存，再清 _riskJobs/_riskMap');
    } finally {
      global.chrome = originalChrome;
    }
  });

  await test('★ 外部 storage 的深查结论只增量合并并刷徽标，不覆盖更新本地结论、不自触发循环', () => {
    const p = freshPanel();
    const pending = { at: 100, pending: true };
    p._riskMap = { a: pending };
    let paints = 0;
    p.decorateRiskAll = () => { paints++; return 1; };
    eq(p.applyRiskDisk({ a: { at: 100, pending: true } }), false, '同值回声不该触发刷新');
    eq(paints, 0);
    eq(p.applyRiskDisk({ a: { at: 200, verdict: 'safe', iconRisk: 'none' }, b: { at: 210, verdict: 'risky' } }), true);
    eq(p._riskMap.a.verdict, 'safe', '后台新结论应替换本地 pending');
    eq(p._riskMap.b.verdict, 'risky', '另一 frame 的结论也并进来');
    eq(paints, 1, '只刷一次徽标，不整页重建');
    p._riskMap.c = { at: 300, verdict: 'risky' };
    eq(p.applyRiskDisk({ c: { at: 250, verdict: 'safe' } }), false, '较旧的外部快照不得覆盖本地更新结论');
    eq(p._riskMap.c.verdict, 'risky');
    truthy(/chrome\.storage\.onChanged\.addListener\(onRiskStorageChanged\)/.test(note), '模块单例要挂一次 storage 监听');
    truthy(/changes\.khRiskAuditV1[\s\S]{0,160}panel\.applyRiskDisk\(changes\.khRiskAuditV1\.newValue\)/.test(note), '只把 khRiskAuditV1 的 newValue 交给增量合并');
  });

  await test('★ 后台合并拒绝临时 error 覆盖已有结论；成功结论会清掉残留 error 且未来有效结果仍可更新', async () => {
    const s = mockStorage(1);
    const B = makeBackground(sw)(s.chrome, 'khRiskAuditV1', new Map([['k', 1]]));
    const now = Date.now() - 60000;
    await B.riskCacheMerge({ entries: { k: { at: now, verdict: 'safe', iconRisk: 'none', error: '旧残留' } } });
    let cache = s.snapshot().khRiskAuditV1;
    eq(cache.k.verdict, 'safe');
    falsy(cache.k.error, '写入有效结论时要剥掉残留 error');
    await B.riskCacheMerge({ entries: { k: { at: now + 5000, error: '较新的临时失败' }, bad: { at: now + 5000, error: '无结论' } } });
    cache = s.snapshot().khRiskAuditV1;
    eq(cache.k.verdict, 'safe', '较新的临时 error 不能覆盖已有有效结论');
    falsy(cache.k.error);
    falsy(cache.bad, '纯 error 条目不得落盘');
    await B.riskCacheMerge({ entries: { k: { at: now + 6000, verdict: 'risky', iconRisk: 'high' } } });
    cache = s.snapshot().khRiskAuditV1;
    eq(cache.k.verdict, 'risky', '比旧结论更新的有效结论仍能更新');
    await B.persistRiskResult('k', { ok: true, __riskSeq: 1, data: { verdict: 'suspect', iconRisk: 'unknown' }, text: '新结果' });
    cache = s.snapshot().khRiskAuditV1;
    eq(cache.k.verdict, 'suspect');
    falsy(cache.k.error);
  });
};
