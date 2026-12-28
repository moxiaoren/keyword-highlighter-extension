/* tests/specs/risk-paging-entity.test.js — 跨页/并发下的深查与法人核验（2.0.24.9）
 * 用户场景：结果还没回来就翻到下一页，后来再切回这一条；结果必须能回填，且不能重复发给 AI/搜狗/水滴信用。
 * 这里锁的是面板内存与后台缓存两条链路的执行行为，不只做源码字符串断言。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flush = async (n) => { for (let i = 0; i < (n || 8); i++) await Promise.resolve(); };
/* 测试垫片只实现了面板用到的主要 DOM 方法；decorateRisk 与翻页装置还需要这三个浏览器原生能力。 */
const elProto = Object.getPrototypeOf(H.el('div', {}, []));
if (!('firstChild' in elProto)) Object.defineProperty(elProto, 'firstChild', { get() { return this.childNodes[0] || null; } });
if (!('lastElementChild' in elProto)) Object.defineProperty(elProto, 'lastElementChild', { get() { return this.children[this.children.length - 1] || null; } });
if (!elProto.remove) elProto.remove = function () { if (this.parentNode) this.parentNode.removeChild(this); };
const detach = (n) => { if (n && n.parentNode) n.parentNode.removeChild(n); };

/* 独立沙盒加载后台 entity.js：storage.get 做深拷贝并用延迟打乱时序，更接近真实 MV3 storage。 */
function loadEntity(seedMem) {
  const mem = seedMem || {};
  let gets = 0;
  let sets = 0;
  const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const delay = () => sleep(1 + ((gets + sets) % 3));
  const chrome = {
    storage: {
      local: {
        async get(key) {
          gets += 1;
          await delay();
          const k = typeof key === 'string' ? key : null;
          if (k) return { [k]: clone(mem[k]) };
          return clone(mem);
        },
        async set(obj) {
          sets += 1;
          await delay();
          Object.assign(mem, clone(obj));
        },
        async remove(keys) {
          sets += 1;
          await delay();
          [].concat(keys).forEach((k) => { delete mem[k]; });
        }
      }
    }
  };
  const localWaiters = new Map();
  const calls = { local: [], rep: [], rel: [] };
  const jsonRes = (name, rep) => ({
    ok: true, status: 200, type: 'basic',
    text: async () => JSON.stringify({ status: 0, data: { list: [{ company_name: name, legal_person: rep, company_status: '存续' }] } })
  });
  const kh = {
    Config: {
      load: async () => ({
        config: {
          /* 故意带上旧 ai:true：必须被忽略，只走水滴信用本地通道。 */
          importantNote: { entityChannels: { sogou: false, shuidi: true, ai: true, equityCheck: true } },
          ai: { channel: 'taiji' }
        }
      })
    }
  };
  const sandbox = {
    console, chrome,
    setTimeout, clearTimeout, AbortController: AbortController,
    fetch: async (url) => {
      const u = String(url);
      if (u.indexOf('shuidi.cn') < 0) throw new Error('单测只允许本地水滴信用假响应：' + u);
      const name = new URL(u).searchParams.get('keywords');
      calls.local.push(name);
      return new Promise((resolve, reject) => {
        localWaiters.set(name, { resolve: (rep) => resolve(jsonRes(name, rep)), reject });
      });
    },
    KhTaiji: {
      async repOf(name) {
        calls.rep.push(name);
        return { ok: true, rep: 'AI 不应被采用' };
      },
      async relationOf(a, b) {
        calls.rel.push([a, b]);
        return { ok: true, relation: 'related', reason: '不应出现' };
      }
    },
    KH: kh
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('src/core/text-norm.js'), sandbox, { filename: 'src/core/text-norm.js' });
  vm.runInContext(read('background/entity.js'), sandbox, { filename: 'background/entity.js' });
  return { Entity: sandbox.KH.Entity, mem, calls, localWaiters, counts: () => ({ gets, sets }) };
}

/* 拍一张抓取表卡片：主标题/图标/开发者/包名齐全才会触发自动 AI 深查。 */
function makeCard(H, KH, title, dev) {
  const card = H.el('div', { class: 'khin-item' }, []);
  card.innerHTML = '<div class="khin-item-head"></div>' +
    '<table class="kh-table kh-table-fetch">' +
    '<tr><td class="kh-table-label">主标题</td><td>' + (title || '测试应用') + '</td></tr>' +
    '<tr><td class="kh-table-label">图标</td><td><img src="https://example.com/icon.png"></td></tr>' +
    '<tr><td class="kh-table-label">包名</td><td>com.example.app</td></tr>' +
    '<tr><td class="kh-table-label">开发者</td><td>' + (dev || '测试开发者') + '</td></tr>' +
    '<tr><td class="kh-table-label">核准主体信息</td><td>乙公司</td></tr>' +
    '</table>';
  return card;
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const originalChrome = global.chrome;
  const freshPanel = () => Object.assign({}, KH.ImportantNote.panel, { cfg: { importantNote: { entityCheck: true, equityCheck: true, riskAuto: true }, ai: { channel: 'taiji' } } });

  suite('2.0.24.9 · 跨页与并发：AI 深查 / 法人核验闭环');

  await test('★ AI 深查：页面内存表在入队、合并、发送前都守住 200 条上限，pending 不被误裁', () => {
    const now = Date.now();
    const p = freshPanel();
    p._riskMap = {};
    p._riskPending = {};
    p._riskJobs = {};
    p._riskQueue = [];
    p.riskPump = () => {};
    p.saveRiskCache = () => {};
    for (let i = 0; i < 305; i++) p._riskMap['old' + i] = { at: now - 100000 - i, verdict: 'safe' };
    p.riskEnqueue('fresh', '测试应用', '', '测试开发者', 'com.example.app', false);
    truthy(p._riskMap.fresh && p._riskMap.fresh.pending, '新入队 pending 不能被裁掉');
      truthy(Object.keys(p._riskMap).length <= 200, '入队后内存表不超过 200 条');

    const p2 = freshPanel();
    p2._riskMap = {};
    for (let i = 0; i < 305; i++) p2._riskMap['d' + i] = { at: now - i * 1000, verdict: 'safe' };
    const incoming = {};
    for (let i = 0; i < 20; i++) incoming['new' + i] = { at: now + 10 + i, verdict: 'risky' };
    eq(p2.applyRiskDisk(incoming), true);
      truthy(Object.keys(p2._riskMap).length <= 200, '外部合并后内存表不超过 200 条');
    truthy(p2._riskMap.new19 && p2._riskMap.new19.verdict === 'risky', '较新的外部结论保留');

    let sent = null;
    global.chrome = {
      runtime: { lastError: null, sendMessage(m, cb) { sent = m; if (cb) cb(); } },
      storage: { local: {} }
    };
    try {
      const p3 = freshPanel();
      p3._riskMap = {};
      for (let i = 0; i < 305; i++) p3._riskMap['s' + i] = { at: now - i * 1000, verdict: 'safe' };
      p3.riskFlush();
      truthy(sent && sent.type === KH.MSG.RISK_CACHE_PUT, '发送前应走 RISK_CACHE_PUT');
      truthy(Object.keys(sent.entries).length <= 200, '发往后台的整表快照也必须 ≤200 条，不能把溢出风险丢给消息通道');
      truthy(Object.keys(p3._riskMap).length <= 200, '发送后本页内存表也已裁剪');
    } finally {
      global.chrome = originalChrome;
    }
  });

  await test('★ AI 深查：结果在卡片已翻走时回来，先不碰脱离节点；切回重放后显示结论且不再入队/重发', () => {
    global.chrome = originalChrome;
    const p = freshPanel();
    p._riskMap = {};
    p._riskPending = {};
    p._riskJobs = {};
    p._riskQueue = [];
    p._riskAsks = new Set();
    p.bodyEl = H.el('div', {}, []);
    document.body.appendChild(p.bodyEl);
    const card = makeCard(H, KH, '测试应用', '测试开发者');
    p.bodyEl.appendChild(card);
    try {
      let enqueued = 0;
      let asked = 0;
      const realEnqueue = p.riskEnqueue;
      p.riskEnqueue = function () { enqueued++; return realEnqueue.apply(this, arguments); };
      p.riskAsk = () => { asked++; return Promise.resolve({ ok: false }); };
      p.riskPump = () => {};
      p.saveRiskCache = () => {};
      p.decorateRisk(card);
      eq(enqueued, 1, '首次可见且无缓存 → 自动入队一次');
      const key = Object.keys(p._riskMap)[0];
      truthy(key, '应有 pending 占位');
      p.riskSettle({ key: key, seq: 1, epoch: p.epoch || 0 }, { ok: true, data: { verdict: 'safe', iconRisk: 'none', iconRiskNote: '图标正常', summary: '绿色安全结论' } }, false);
      const flag = card.querySelector('.khin-risk-flag');
      truthy(flag && /is-ok/.test(flag.className), '当前页可见时应马上显示安全结论');

      /* 翻页：旧卡从文档摘下但对象仍活（renderItems 保留隐藏页节点）。 */
      detach(card);
      p._riskMap[key] = { at: Date.now() + 10, pending: true };
      p.paintVerdictsAll();
      truthy(card.querySelector('.khin-risk-flag').className.indexOf('is-ok') >= 0, '全局重绘只处理当前挂载的卡，不折腾脱离文档的旧卡');
      p.riskSettle({ key: key, seq: 1, epoch: p.epoch || 0 }, { ok: true, data: { verdict: 'risky', iconRisk: 'high', iconRiskNote: '高风险图标', summary: '红色风险结论' } }, false);
      const before = enqueued;
      p.decorateRisk(card);
      truthy(/is-bad/.test(card.querySelector('.khin-risk-flag').className), '切回（重新 decorateRisk）应显示风险结论');
      eq(enqueued, before, '已有新鲜结论时切回不得再次入队');
      const newKey = Object.keys(p._riskMap)[0];
      const card2 = makeCard(H, KH, '测试应用', '测试开发者');
      p.bodyEl.appendChild(card2);
      p.decorateRisk(card2);
      eq(enqueued, before, '另一张同缓存键的卡也应直接命中结论、不重复发送');
      eq(newKey, key);
    } finally {
      try { card.remove(); p.bodyEl.remove(); } catch (e) {}
    }
  });

  await test('★ AI 深查：同一条结果滞留、跨页回来仍只取缓存，不会因渲染次数重入队', () => {
    const p = freshPanel();
    p._riskMap = {};
    p._riskPending = {};
    p._riskJobs = {};
    p._riskQueue = [];
    p.riskEnqueue = () => { throw new Error('有结论时不得再入队'); };
    const card = makeCard(H, KH, '缓存应用', '缓存开发者');
    document.body.appendChild(card);
    try {
      const key = KH.RiskAudit.cacheKey('缓存应用', 'https://example.com/icon.png', '缓存开发者');
      p._riskMap[key] = { at: Date.now(), verdict: 'risky', iconRisk: 'high', iconRiskNote: '风险', summary: '风险结论' };
      for (let i = 0; i < 3; i++) {
        p.decorateRisk(card);
        detach(card);
        document.body.appendChild(card);
      }
      truthy(/is-bad/.test(card.querySelector('.khin-risk-flag').className), '多次切页重放仍应显示同一风险结论');
    } finally { detach(card); }
  });

  await test('★ AI 深查：重建读盘在飞时先到的新结论不被随后旧快照(pending)盖掉', () => {
    const p = freshPanel();
    p.epoch = 1;
    p._riskLoading = false;
    p._riskMap = null;
    p.decorateRiskAll = () => 1;
    p.requestRefresh = () => {};
    p.saveRiskCache = () => {};
    let getCb = null;
    global.chrome = {
      storage: {
        local: {
          get(key, cb) { getCb = cb; }
        }
      }
    };
    try {
      p.loadRiskCache();
      truthy(p._riskMap && typeof p._riskMap === 'object', '发起异步读盘前先占住内存表，供 storage 事件合并');
      const now = Date.now();
      const key = 'race-key';
      const pending = { at: now - 1000, pending: true };
      const done = { at: now, verdict: 'safe', iconRisk: 'none', summary: '后台刚写入的真实结论' };
      eq(p.applyRiskDisk({ [key]: done }), true, '读盘中先到的新结论必须并入并触发显影');
      getCb({ khRiskAuditV1: { [key]: pending } });
      eq(p._riskLoading, false, '旧快照回调最终完成加载');
      eq(p._riskMap[key] && p._riskMap[key].verdict, 'safe', '旧 pending 快照按 at 合并，不能覆盖已完成结论');
      truthy(!p._riskMap[key].pending, '不能停在核验中/未查明状态');
    } finally {
      global.chrome = originalChrome;
    }
  });

  await test('★ 法人核验：同公司在途复用同一次请求；结果回来时卡片已翻走会清签名，切回命中缓存落色、不重发', async () => {
    const p = freshPanel();
    p._entCache = new Map();
    p._entPending = new Map();
    p._entTimeoutMs = 2000;
    p._entCacheTTL = 60000;
    const card = makeCard(H, KH, '测试应用', '甲公司');
    const entTr = card.querySelectorAll('tr')[4];
    const msgs = [];
    global.chrome = {
      runtime: { lastError: null, sendMessage(msg, cb) { msgs.push({ msg, cb }); } },
      storage: { local: {} }
    };
    try {
      document.body.appendChild(card);
      p.decorateChecks(card, { pairs: [] });
      await flush(4);
      const pendingBefore = msgs.filter((x) => x.msg.name === '甲公司' || x.msg.name === '乙公司');
      truthy(pendingBefore.length >= 2, '应为两侧公司各发一次后台查询');
      const pendingA = p._entPending.get('甲公司');
      truthy(pendingA && p.lookupEntity('甲公司') === pendingA, '同一公司在途复用同一 Promise，不重复发消息');
      eq(msgs.filter((x) => x.msg.name === '甲公司').length, 1, '甲公司只发一次 ENTITY_LOOKUP');
      eq(msgs.filter((x) => x.msg.name === '乙公司').length, 1, '乙公司只发一次 ENTITY_LOOKUP');
      detach(card); /* 用户此时已翻到下一页 */
      for (const x of pendingBefore) x.cb({ ok: true, rep: '张三', source: 'sogou', name: x.msg.name });
      await flush(30);
      eq(entTr.getAttribute('data-kh-ent-sig'), null, '脱离卡片的在途签名必须清掉，否则切回永远卡在空查询');
      eq(p._entPending.size, 0, '回执到达后在途占位清空');
      truthy(p._entCache.get('甲公司') && p._entCache.get('甲公司').rep === '张三', '结果即使卡片不在当前页也先进入本帧缓存');
      truthy(p._entCache.get('乙公司') && p._entCache.get('乙公司').rep === '张三', '两侧结果都缓存，切回不用再查');
      const sentCount = msgs.length;
      /* 切回当前页：renderItems 会重新调用 decorateChecks；此时应命中面板缓存，不再问后台。 */
      document.body.appendChild(card);
      p.decorateChecks(card, { pairs: [] });
      await flush(30);
      eq(msgs.length, sentCount, '切回显示已有法人结论时不得重发后台/搜狗/AI');
      eq(entTr.getAttribute('data-kh-verdict'), 'same', '两侧都是张三 → 同为法人（same）并落色');
      const entTd = entTr.querySelectorAll('td')[1];
      eq(entTd.style.background, KH.Compare.COLOR_OK, '核准主体值单元格应涂上同法人底色');
      truthy(entTr.querySelectorAll('td').some((td) => String(td.title || '').indexOf('同一主体') >= 0), '悬停说明应写明同一主体/法人相同');
    } finally {
      try { detach(card); } catch (e) {}
      global.chrome = originalChrome;
    }
  });

  await test('★ 后台法人查询：仅水滴本地通道并发；同公司只发一次，两家不同公司不互相覆盖缓存，绝不调用 AI', async () => {
    const box = loadEntity();
    const E = box.Entity;
    try {
      const a1 = E.lookup({ name: '甲科技有限公司' });
      const a2 = E.lookup({ name: '甲科技有限公司' });
      truthy(a1 === a2, '同一公司在途必须返回同一个 Promise');
      for (let i = 0; i < 80 && !box.localWaiters.has('甲科技有限公司'); i++) await sleep(2);
      eq(box.calls.local.filter((n) => n === '甲科技有限公司').length, 1, '同公司并发只能真正请求一次本地通道');
      const b1 = E.lookup({ name: '乙科技有限公司' });
      for (let i = 0; i < 80 && !box.localWaiters.has('乙科技有限公司'); i++) await sleep(2);
      eq(box.calls.local.length, 2, '两家不同公司的本地查询互不等待，各发一次');
      /* 乙先回来：验证并发写缓存不会覆盖，也不要求谁先谁后。 */
      box.localWaiters.get('乙科技有限公司').resolve('李四');
      const rb = await b1;
      truthy(rb && rb.ok && rb.rep === '李四' && rb.source === 'shuidi', '乙公司应返回水滴信用法人李四');
      box.localWaiters.get('甲科技有限公司').resolve('张三');
      const [ra1, ra2] = await Promise.all([a1, a2]);
      eq(ra1.rep, '张三');
      eq(ra2.rep, '张三');
      eq(ra1.source, 'shuidi', '来源如实标水滴信用');
      const cache = box.mem.khEntityCacheV2 || {};
      const keys = Object.keys(cache);
      eq(keys.length, 2, '两家公司的结果都必须留在缓存，后写者不得覆盖先写者');
      eq(Object.keys(cache).map((k) => cache[k].rep).sort().join(','), '张三,李四', '两家结果都要保留原名对应的法人');
      eq(box.calls.local.length, 2, '两次后台入口但只发两条本地请求');
      eq(box.calls.rep.length + box.calls.rel.length, 0, '旧 ai:true 与 equityCheck 配置都必须忽略，零 AI 推断调用');
      /* 结果已落缓存：再次查询应命中缓存不再发请求。 */
      const ra3 = await E.lookup({ name: '甲科技有限公司' });
      truthy(ra3 && ra3.ok && ra3.rep === '张三' && ra3.cached === true, '再次查询应命中缓存');
      eq(box.calls.local.length, 2, '缓存命中不得再调用任何本地通道');
      eq(box.calls.rep.length + box.calls.rel.length, 0, '缓存命中也不得触发 AI 推断');
    } finally { /* 无后台定时器需清 */ }
  });

  await test('★ 后台法人缓存统一14天/200条：读时裁剪过期与最旧条目，命中结论仍可复用', async () => {
    const box = loadEntity();
    const E = box.Entity;
    const now = Date.now();
    const seed = { '甲公司': { rep: '张三', source: 'sogou', at: now + 1000, name: '甲公司' } };
    for (let i = 0; i < 205; i++) seed['seed' + i] = { rep: '法人' + i, source: 'sogou', at: now - i * 1000 };
    seed['expiredHit'] = { rep: '旧法人', source: 'sogou', at: now - 15 * 24 * 3600 * 1000 };
    seed['expiredMiss'] = { rep: '', miss: true, error: '未查到', at: now - 15 * 24 * 3600 * 1000 };
    seed['expiredAi'] = { rep: '旧推断', source: 'ai', ai: true, at: now - 15 * 24 * 3600 * 1000 };
    box.mem.khEntityCacheV2 = seed;
    const got = await E.lookup({ name: '甲公司' });
    truthy(got && got.ok && got.rep === '张三' && got.cached === true, '裁剪时不能丢掉仍新鲜的命中结论');
    const map = box.mem.khEntityCacheV2;
    eq(Object.keys(map).length, 200, '超过200条的法人缓存必须裁到200');
    truthy(map['甲公司'], '本次命中的较新条目保留');
    truthy(!map['seed204'], '超过上限的最旧条目必须清理');
    truthy(!map.expiredHit && !map.expiredMiss && !map.expiredAi, '超过14天的命中/查无/AI结论必须清理');
    eq(box.calls.rep.length, 0, '缓存命中不得触发AI查询');
  });

  await test('★ AI 推断整体下线：后台无股权关联/法人补查入口，旧股权缓存物理清除，失效 AI 法人缓存剔除而本地结论保留', async () => {
    const now = Date.now();
    const box = loadEntity({
      khEntityRelationCacheV1: { '甲|乙': { relation: 'related', source: 'ai', type: 'mutual', at: now } },
      khEntityCacheV2: {
        oldAi: { rep: '旧推断', source: 'ai', ai: true, at: now, name: '旧AI公司' },
        localOk: { rep: '张三', source: 'shuidi', at: now, name: '本地公司' }
      }
    });
    const E = box.Entity;
    try {
      falsy(typeof E.relationLookup === 'function', '后台不再提供股权关联查询入口');
      falsy(typeof E.fromAi === 'function', '后台不再提供 AI 补法人入口');
      falsy(typeof E.fromAiRelation === 'function', '后台不再提供 AI 股权关系入口');
      truthy(typeof E.lookup === 'function' && typeof E.fromShuidi === 'function' && typeof E.fromSogouM === 'function', '两本地通道和同法人入口仍保留');
      await E.purgeRetiredCaches();
      truthy(!Object.prototype.hasOwnProperty.call(box.mem, 'khEntityRelationCacheV1'), '升级/启动清理必须物理删除旧股权关联缓存键');
      const cache = box.mem.khEntityCacheV2 || {};
      falsy(cache.oldAi, '旧 AI 法人推断必须剔除');
      truthy(cache.localOk && cache.localOk.rep === '张三' && cache.localOk.source === 'shuidi', '仍有效的本地公开信息结论要保留');
      eq(box.calls.rep.length + box.calls.rel.length, 0, '清理过程绝不调用 AI');
    } finally { /* 无定时器 */ }
  });

  await test('★ 面板/协议/配置同步下线：没有股权查询方法或消息，旧 equityCheck/ai 通道写回时清零', async () => {
    const p = freshPanel();
    falsy(typeof p.lookupRelation === 'function', '面板不得再暴露 lookupRelation');
    falsy(typeof KH.MSG.ENTITY_RELATION === 'string', '协议不得再保留股权关联消息');
    const channels = KH.Config.normalizeEntityChannels({ sogou: true, shuidi: false, ai: true, equityCheck: true });
    eq(JSON.stringify(channels), JSON.stringify({ sogou: true, shuidi: false }), '旧 ai/equityCheck 字段不得进入归一后的通道配置');
    const ent = read('background/entity.js');
    falsy(/lookupRelation|fromAiRelation|relationLookup/.test(ent), '后台源码不得残留股权关联/旧 AI 法人入口');
    const proto = read('src/core/protocol.js');
    falsy(/ENTITY_RELATION|RELATION_LOOKUP|ENTITY_AI/.test(proto), '协议不得残留股权关联/旧 AI 法人消息');
    const note = read('src/features/important-note.js');
    falsy(/lookupRelation|_relCache|_relPending/.test(note), '面板不得残留股权关联缓存或在途表');
    const optHtml = read('options/options.html');
    falsy(/pf-noteEquityCheck|pf-ent-ai"/.test(optHtml), '设置页不得残留股权关联或同法人 AI 开关');
  });

  await test('★ AI 深查：带有效结论的旧条目即使残留 error 也显示结论；纯临时 error 不持久化', async () => {
    global.chrome = originalChrome;
    const p = freshPanel();
    p._riskMap = {};
    p._riskLoading = false;
    p._riskPending = {};
    p._riskQueue = [];
    p.riskEnqueue = () => { throw new Error('已有新鲜结论时不得再入队'); };
    const card = makeCard(H, KH, '测试应用', '测试开发者');
    const key = KH.RiskAudit.cacheKey('测试应用', 'https://example.com/icon.png', '测试开发者');
    p._riskMap[key] = { at: Date.now(), verdict: 'risky', iconRisk: 'high', summary: '真实风险结论', error: '旧版本残留错误' };
    document.body.appendChild(card);
    try {
      p.decorateRisk(card);
      const line = card.querySelector('.khin-ai-line');
      truthy(/is-bad/.test(line.className), '有效 risky 结论不能被残留 error 降级成未查明');
      eq(line.querySelector('.khin-ai-hdt').textContent, KH.OcrCopy.VIEW.riskHdBad || '发现风险');
      truthy(!/is-unknown/.test(line.className));
      eq(Object.keys(p.riskOutgoing(p._riskMap)).length, 1, '成功结论允许持久化');
      falsy(p.riskOutgoing(p._riskMap)[key].error, '发送/写盘前应剥掉成功结论上的残留 error');
      p._riskMap[key] = { at: Date.now() + 10, error: '后来一次请求失败' };
      eq(Object.keys(p.riskOutgoing(p._riskMap)).length, 0, '纯临时 error 不得写盘');
      const merged = p.mergeRiskMap({ [key]: { at: Date.now() + 20, error: '更新的临时失败' } }, { [key]: { at: Date.now(), verdict: 'safe', iconRisk: 'none' } });
      eq(merged[key].verdict, 'safe', '其他页面较新的临时 error 不能盖掉已有有效结论');
      falsy(merged[key].error);
    } finally {
      try { card.remove(); } catch (e) {}
    }
  });

  await test('★ AI 深查：只有 error 时不伪造结论；自动深查关闭显示未查明，开启则自动重试一次', async () => {
    global.chrome = originalChrome;
    const p = freshPanel();
    p._riskMap = {};
    p._riskLoading = false;
    p._riskPending = {};
    p._riskQueue = [];
    p._riskJobs = {};
    p.cfg = Object.assign({}, p.cfg, { importantNote: Object.assign({}, p.cfg && p.cfg.importantNote, { riskAuto: false }) });
    p.riskPump = () => {};
    p.saveRiskCache = () => {};
    const card = makeCard(H, KH, '失败应用', '失败开发者');
    const key = KH.RiskAudit.cacheKey('失败应用', 'https://example.com/icon.png', '失败开发者');
    p._riskMap[key] = { at: Date.now() - 2 * 3600 * 1000, error: '本次查不到' };
    document.body.appendChild(card);
    try {
      p.decorateRisk(card);
      eq(card.querySelector('.khin-ai-hdt').textContent, KH.OcrCopy.VIEW.riskHdUnknown || '未查明');
      card.remove();
      const c = freshPanel();
      c._riskMap = { [key]: { at: Date.now() - 2 * 3600 * 1000, error: '本次查不到' } };
      c._riskLoading = false;
      c._riskPending = {};
      c._riskQueue = [];
      c._riskJobs = {};
      let enqueued = 0;
      c.riskEnqueue = () => { enqueued++; };
      c.riskPump = () => {};
      c.saveRiskCache = () => {};
      const card2 = makeCard(H, KH, '失败应用', '失败开发者');
      document.body.appendChild(card2);
      c.decorateRisk(card2);
      eq(enqueued, 1, '自动深查开启且已过重试窗口应重试一次');
      card2.remove();
    } finally {
      try { card.remove(); } catch (e) {}
    }
  });
};
