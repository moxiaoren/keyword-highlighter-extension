/* tests/specs/risk-inflight.test.js — 深查不重复发（2.0.22.2 · 用户 m04212）
 * ----------------------------------------------------------------------------
 * 用户口径：「落一条 inflight 记录，重开时若仍在飞就显示『核验中』而不是重发」，
 * 以及「超时之后晚到的回执，切回来/刷新能拿到结果」。
 * 这里锁四件事：
 *   ① aiState 认得在飞占位（新鲜 = 核验中；过期 = 允许重排）；
 *   ② 页面侧发出前先落占位、超时不算失败、晚到回执补落盘；
 *   ③ 后台按 key 去重，并把结论自己写回缓存（刷新也不丢）；
 *   ④ 排队能报「第几位」，重查会插队。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const R = KH.RiskAudit;
  const note = read('src/features/important-note.js');
  const sw = read('background/service-worker.js');

  suite('深查去重 · 在飞占位 / 晚到回执 / 队列位置（2.0.22.2 · m04212）');

  await test('★ aiState：新鲜的在飞占位 = 核验中，过期 = 允许重排', () => {
    const now = Date.now();
    const fresh = R.aiState({ at: now, pending: true });
    eq(fresh.pending, true, '新鲜占位要报 pending（页面据此显示核验中）');
    eq(fresh.stale, false, '新鲜的不能算过期');
    eq(fresh.title, 'unknown', '占位没有结论，标题格不能显示成已查明');
    const old = R.aiState({ at: now - R.PENDING_TTL - 1000, pending: true });
    eq(old.pending, false, '过期占位不算在飞');
    eq(old.stale, true, '过期要报 stale，调用方才会重新排队');
    eq(R.pendingFresh({ at: now, pending: true }), true);
    eq(R.pendingFresh({ at: now - R.PENDING_TTL - 1, pending: true }), false);
    eq(R.pendingFresh({ at: now }), false, '没有 pending 标记不算在飞');
    eq(R.pendingFresh(null), false);
  });

  await test('★ 页面侧：发出前先落占位，且占位没过期就不发', () => {
    const sig = 'riskEnqueue(key, title, icon, dev, pkg, front) {';
    const enqStart = note.indexOf(sig);
    truthy(enqStart > 0, '必须有 riskEnqueue');
    let ei = note.indexOf('{', enqStart), ed = 0, enqEnd = -1;
    for (; ei < note.length; ei++) {
      if (note[ei] === '{') ed++;
      else if (note[ei] === '}') { ed--; if (ed === 0) { enqEnd = ei + 1; break; } }
    }
    const enq = note.slice(note.indexOf('{', enqStart), enqEnd);
    truthy(/RA\.pendingFresh\(this\._riskMap\[key\]\)/.test(enq), '入队前先看在飞占位是否新鲜');
    truthy(/this\._riskMap\[key\] = \{ at: Date\.now\(\), pending: true \}/.test(enq), '发出前写 pending 占位');
    truthy(/job\.prev = prev/.test(enq), '重查时旧结论要留在 prev，失败能退回');
    truthy(/if \(front\) this\._riskQueue\.unshift\(job\); else this\._riskQueue\.push\(job\);/.test(enq), '重查要能插队');
  });

  await test('★ 页面侧：riskEnqueue 真跑一次不抛（RA 只能用在声明过它的方法里）', () => {
    /* 【2.0.22.2 事故 → 2.0.22.3 热修】riskEnqueue 里直接写了 RA.pendingFresh(...)，但 RA 只是
     * decorateRisk 的局部变量 ⇒ 真实运行时 ReferenceError，把「构图 → 深查入队」整条链路打断
     * （用户看到面板空白 / 卡片半截）。源码正则断言看不出来，这里把函数原样抽出来真跑一遍。 */
    const a2 = 'riskEnqueue(key, title, icon, dev, pkg, front) {';
    const start = note.indexOf(a2);
    truthy(start > 0, '必须有 riskEnqueue');
    let i = note.indexOf('{', start), depth = 0, end = -1;
    for (; i < note.length; i++) {
      if (note[i] === '{') depth++;
      else if (note[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    const body = note.slice(note.indexOf('{', start), end);
    const fn = new Function('return function anon(key, title, icon, dev, pkg, front)' + body)();
    const fake = {
      _riskMap: {}, _riskQueue: [], _riskPending: {},
      saveRiskCache() { this.saved = true; }, riskPump() { this.pumped = true; },
    };
    let err = null;
    try { fn.call(fake, 'k1', 'Title', 'icon', 'dev', 'pkg', false); } catch (e) { err = e; }
    eq(err, null, 'riskEnqueue 不许抛：抛了就是有未声明的变量（历史事故：RA）');
    eq(fake._riskMap.k1 && fake._riskMap.k1.pending, true, '发出前必须先落下 pending 占位');
    eq(fake._riskQueue.length, 1, '要进队列');
    eq(!!fake.saved, true, '占位要落盘（重开才能显示核验中）');
    eq(!!fake.pumped, true, '要接着发出去');
    /* 顺带锁住另外两个用到 RA 的方法也各自声明了它。 */
    ['loadRiskCache() {', 'riskFlush() {'].forEach((sig) => {
      const at = note.indexOf(sig);
      truthy(at > 0, '必须有 ' + sig);
      const seg = note.slice(at, at + 700);
      truthy(/const RA = \(typeof KH !== 'undefined' && KH && KH\.RiskAudit\) \|\| null;/.test(seg), sig + ' 必须自己声明 RA');
    });
  });

  await test('★ 页面侧：超时不算失败，晚到的回执仍然落盘', () => {
    truthy(/timeout: true/.test(note), '超时要与真失败区分开');
    const ask = note.slice(note.indexOf('riskAsk(job, onLate)'), note.indexOf('riskAsk(job, onLate)') + 1700);
    truthy(/key: job\.key \|\| ''/.test(ask), '请求要带 key，后台才能去重与落盘');
    truthy(/if \(done\)[\s\S]{0,160}onLate\(v\)/.test(ask), '超时之后到达的回执要交给 onLate');
    const settle = note.slice(note.indexOf('riskSettle(job, res, late)'), note.indexOf('riskSettle(job, res, late)') + 1900);
    truthy(/res\.timeout/.test(settle), 'timeout 分支必须存在');
    truthy(/pending: true/.test(settle), '超时后保留占位（后台可能还在算）');
    truthy(/else if \(late\)[\s\S]{0,80}return/.test(settle), '晚到的失败不许覆盖占位');
  });

  await test('★ 后台：同 key 在飞只算一次，算完自己写回缓存', () => {
    truthy(/const RISK_INFLIGHT = new Map\(\)/.test(sw), '后台要有在飞去重表');
    truthy(/if \(key && RISK_INFLIGHT\.has\(key\)\) return RISK_INFLIGHT\.get\(key\)/.test(sw), '第二个请求搭同一趟');
    truthy(/function persistRiskResult\(key, res\)/.test(sw), '后台要负责把结论写回缓存');
    truthy(/khRiskAuditV1|RISK_CACHE_KEY/.test(sw), '写回的键必须是页面读的那一张缓存');
    truthy(/\[MSG\.RISK_SCAN\]: \(msg, sender\) => riskScan\(msg \|\| \{\}, sender\)/.test(sw), 'handler 必须走 riskScan');
  });

  await test('★ 排队：能报第几位的卡，且页面显示这句文案', () => {
    truthy(/riskQueuePos\(key\)/.test(note), '要有「我在队列第几位」的查询');
    truthy(/queuePos = \(checking && this\._riskNow !== key\) \? this\.riskQueuePos\(key\) : 0/.test(note), '只有排队未跑的卡才报位置');
    truthy(/V\.riskQueuePos/.test(note), '位置要显示给用户');
    truthy(/V\.riskWaitBack/.test(note), '重开时在飞的卡要说明「不会重复发」');
  });

  await test('★ 刷新 / 新标签页不重发：缓存没读回来之前一个请求都不发', () => {
    /* 【2.0.22.4 · 用户 m05024】实测现象：同一张卡已经出了结论，刷新页面或另开标签页后又发给一次 AI。
     * 根因：缓存是异步读的（loadRiskCache），读回来之前 cached 为空 ⇒ retry 恒真 ⇒ 入队那行照发。
     * 2.0.20.7 把「等读完」只写进了显示变量 waiting，没写进入队条件。这里把两个纯判定抽出来真跑。 */
    const pick = (sig) => {
      const start = note.indexOf(sig);
      truthy(start > 0, '必须有 ' + sig);
      let i = note.indexOf('{', start), depth = 0, end = -1;
      for (; i < note.length; i++) {
        if (note[i] === '{') depth++;
        else if (note[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
      }
      return note.slice(note.indexOf('{', start), end);
    };
    const should = new Function('return function anon(o)' + pick('riskShouldAutoSend(o) {'))();
    const merge = new Function('return function anon(mem, disk)' + pick('mergeRiskMap(mem, disk) {'))();
    const base = { auto: true, key: 'k', ready: true, checking: false, loading: false, retry: true };
    eq(should(Object.assign({}, base, { loading: true })), false, '缓存还没读完：不许发（否则查过的也会重发）');
    eq(should(Object.assign({}, base, { retry: false })), false, '命中缓存（retry=false）：不发');
    eq(should(base), true, '读完确认没查过：发一次');
    eq(should(Object.assign({}, base, { auto: false })), false, '自动深查关了：不发');
    eq(should(Object.assign({}, base, { key: '' })), false, '没有缓存键：不发');
    eq(should(Object.assign({}, base, { ready: false })), false, '四件套不齐：不发');
    eq(should(Object.assign({}, base, { checking: true })), false, '已经在飞：不发');
    eq(should(null), false, '参数缺失按不发处理');

    const now = Date.now();
    const mem = { k: { at: now, pending: true } };
    const disk = { k: { at: now - 60000, verdict: 'ok' }, other: { at: 1, verdict: 'bad' } };
    const m1 = merge(mem, disk);
    eq(m1.k.pending, true, '读盘期间写下的 pending 占位不能被整表覆盖掉');
    eq(m1.other.verdict, 'bad', '磁盘上别的结论要并进来');
    eq(mem.k.pending, true, '不许改入参');
    const m2 = merge({ k: { at: now - 60000, verdict: 'ok' } }, { k: { at: now, verdict: 'bad' } });
    eq(m2.k.verdict, 'bad', '同 key 取 at 更新的那条');
    eq(Object.keys(merge(null, null)).length, 0, '两张表都没有就是空表');

    /* 接线：方法写了但入队那行不用它，等于没修。 */
    truthy(/riskShouldAutoSend\(\{ auto: auto, key: key, ready: ready, checking: checking, loading: this\._riskLoading/.test(note), '入队判定必须走 riskShouldAutoSend 并带上 loading');
    falsy(/if \(auto && key && retry && !checking && ready\) this\.riskEnqueue/.test(note), '旧的无条件入队必须消失');
    truthy(/this\._riskMap = this\.mergeRiskMap\(this\._riskMap, disk\)/.test(note), '落盘也走同一份合并（不许两份实现）');
    truthy(/this\._riskMap = this\.mergeRiskMap\(this\._riskMap, obj \|\| \{\}\)/.test(note), '读盘要合并而不是整表替换');
  });

  await test('★ 缓存读完必须补跑判定（重画命中「没变化」时也要补）', () => {
    const pick = (sig) => {
      const start = note.indexOf(sig);
      truthy(start >= 0, '找不到方法：' + sig);
      let i = note.indexOf('{', start);
      let depth = 0;
      let end = note.length;
      for (; i < note.length; i++) {
        if (note[i] === '{') depth++;
        else if (note[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
      }
      return note.slice(note.indexOf('{', start), end);
    };

    /* 执行型：decorateRiskAll 必须把页面上每张卡都重跑一遍判定（单卡抛错不连坐）。 */
    const all = new Function('return function anon()' + pick('decorateRiskAll() {'))();
    const seen = [];
    let thrown = 0;
    const fake = {
      root: { querySelectorAll: () => ([{ id: 1 }, { id: 2 }, { id: 3 }]) },
      decorateRisk(el) { seen.push(el.id); if (el.id === 2) throw new Error('单卡炸了'); }
    };
    try { all.call(fake); } catch (e) { thrown++; }
    eq(thrown, 0, '单卡抛错不能冒泡（否则一张坏卡会掐掉其余卡）');
    eq(seen.join(','), '1,2,3', '三张卡都要重跑判定');
    eq(all.call({ root: null }), undefined, '面板没 root 时安静返回');

    /* 接线：读完缓存那一刻先补跑一遍判定直接刷徽标；一张卡都没覆盖到才退回统一可取消调度补刷。 */
    truthy(/const painted = this\.decorateRiskAll\(\);[\s\S]{0,120}if \(!painted\) this\.requestRefresh\('risk-cache'\);/.test(note), 'loadRiskCache 读完必须先补跑 decorateRiskAll，未覆盖到卡时才 requestRefresh');
    truthy(/epoch !== \(this\.epoch \|\| 0\)\) return;/.test(note), '旧面板晚到的读盘回调不得重绘新面板');
    /* 签名含 loading：否则「还没读完」与「读完确认没查过」两帧签名相同，会被提前退出掐掉。 */
    truthy(/this\._riskLoading \? 1 : 0\]\.join/.test(note), '深查签名必须包含 _riskLoading');
  });
};
