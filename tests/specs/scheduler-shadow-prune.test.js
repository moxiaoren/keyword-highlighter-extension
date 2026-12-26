/* tests/specs/scheduler-shadow-prune.test.js — P1 压力验收：旧 ShadowRoot 不许被调度器一直持有
 * 根因：observeShadowRoot 把扩展面板/灯箱的 ShadowRoot 加进 _shadowRoots 并 observe；
 * 面板销毁/重建后只 remove host，没有 unobserve → MutationObserver 与 Set 强持有整棵旧 DOM。
 * 真机压力（e2e/p1-stress-raw.js）表现为 DOM 节点/listeners 随面板代数增长、不回落。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const S = KH.Scheduler;

  function fakeObserver() {
    const observed = new Set();
    return {
      observed,
      observe(target) { observed.add(target); },
      unobserve(target) { observed.delete(target); }
    };
  }
  function fakeRoot(connected) {
    const host = { isConnected: connected };
    return { host, marker: {} };
  }
  function withObserver(fn) {
    const savedObserver = S._observer;
    const savedRoots = S._shadowRoots;
    const ob = fakeObserver();
    S._observer = ob;
    S._shadowRoots = null;
    try { return fn(ob); }
    finally { S._observer = savedObserver; S._shadowRoots = savedRoots; }
  }

  suite('P1 压力验收：调度器 ShadowRoot 观察对象必须可摘除/自动清扫');

  await test('未连接的旧 ShadowRoot 会被 prune 摘掉并释放引用，连接中的保留', () => {
    withObserver((ob) => {
      const live = fakeRoot(true), old = fakeRoot(false);
      S.observeShadowRoot(live);
      S.observeShadowRoot(old);
      eq(ob.observed.size, 2, '两个 root 都应进入观察器');
      eq(S._shadowRoots.size, 2, 'Set 同步登记两个 root');
      old.host.isConnected = false;
      const removed = S.pruneShadowRoots();
      eq(removed, 1, '只摘掉宿主已离场的 root');
      truthy(ob.observed.has(live), '仍在文档里的面板/页面ShadowRoot继续观察');
      falsy(ob.observed.has(old), '旧面板ShadowRoot必须 unobserve，否则整棵旧DOM被强持有');
      eq(S._shadowRoots.size, 1, 'Set 不许留着旧root');
      falsy(S._shadowRoots.has(old), '旧root引用已释放');
      eq(S.pruneShadowRoots(), 0, '再次清扫是幂等的');
    });
  });

  await test('显式 unobserve 立即摘除；重复/未知 root 安全；prune 处理无宿主异常形态', () => {
    withObserver((ob) => {
      const a = fakeRoot(true), b = fakeRoot(true);
      S.observeShadowRoot(a);
      S.observeShadowRoot(b);
      S.unobserveShadowRoot(a);
      falsy(ob.observed.has(a), 'destroy 时调用 unobserveShadowRoot 必须立即生效，不等2秒清扫');
      truthy(ob.observed.has(b), '不影响其它 root');
      S.unobserveShadowRoot(a);
      S.unobserveShadowRoot(null);
      eq(ob.observed.size, 1, '重复/空值安全');
      const broken = { host: null };
      S._shadowRoots.add(broken);
      ob.observed.add(broken);
      const removed = S.pruneShadowRoots();
      eq(removed, 1, '没有任何可用宿主的记录也摘掉');
      falsy(S._shadowRoots.has(broken), '异常形态记录已从 Set 清除');
      truthy(ob.observed.has(b), '连接中的 b 不受影响');
      S.unobserveShadowRoot(b);
      eq(ob.observed.size, 0, '手动摘掉 b 后观察器清空');
    });
  });

  await test('unobserve 抛错（root已断开）时仍从 Set 删除，不能让清理半途失败', () => {
    withObserver(() => {
      const r = fakeRoot(true);
      S._shadowRoots = new Set([r]);
      S._observer = { observe() {}, unobserve() { throw new Error('already disconnected'); } };
      let threw = false;
      try { S.unobserveShadowRoot(r); } catch (e) { threw = true; }
      falsy(threw, '清理异常必须吞掉，不能影响面板 destroy 后续步骤');
      eq(S._shadowRoots.size, 0, '即便 unobserve 抛错也必须先失去强引用');
    });
  });
};
