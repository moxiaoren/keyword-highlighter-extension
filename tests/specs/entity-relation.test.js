/* tests/specs/entity-relation.test.js — 【2026-12-14 · 优化四】开发者 ↔ 核准主体直接控股关联
 * 只测后台状态映射 / 缓存 / 通道约束；全部用假 KhTaiji，不联网。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadEntity(opt) {
  const o = opt || {};
  const mem = {};
  let calls = 0;
  const sandbox = {
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    AbortController: AbortController,
    fetch: async () => { throw new Error('单测不联网'); },
    chrome: {
      storage: {
        local: {
          get: async (k) => (typeof k === 'string' ? { [k]: mem[k] } : Object.assign({}, mem)),
          set: async (obj) => { Object.assign(mem, obj); }
        }
      }
    }
  };
  sandbox.self = sandbox;
  sandbox.KH = {};
  sandbox.KH.Config = {
    load: async () => ({
      config: {
        ai: { channel: o.channel || 'taiji' },
        importantNote: { entityChannels: { sogou: true, ai: o.aiOn !== false } }
      }
    })
  };
  sandbox.KhTaiji = {
    relationOf: async (a, b) => {
      calls += 1;
      if (o.throws) throw new Error('站点报错');
      return o.reply || { ok: true, relation: 'mutual', reason: '双方交叉持股', source: 'ai', inferred: true };
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(read('src/core/text-norm.js'), sandbox, { filename: 'src/core/text-norm.js' });
  vm.runInContext(read('background/entity.js'), sandbox, { filename: 'background/entity.js' });
  return { E: sandbox.KH.Entity, calls: () => calls };
}

module.exports = async function run() {
  suite('优化四 · 开发者 ↔ 核准主体：直接控股关联（仅太极AI 推断）');

  await test('互相控股 ⇒ related，并带 AI 推断标记与中文说明', async () => {
    const h = loadEntity();
    const r = await h.E.relationLookup({ a: '甲公司', b: '乙公司' });
    eq(r.ok, true);
    eq(r.relation, 'related');
    eq(r.type, 'mutual');
    eq(r.source, 'ai');
    eq(r.inferred, true);
    truthy(r.label.indexOf('相互持股') >= 0);
    truthy(r.reason.indexOf('交叉持股') >= 0);
  });

  await test('同一控制人 ⇒ related；明确无关联 ⇒ none；拿不准 ⇒ unknown', async () => {
    for (const [rel, want] of [['same-controller', 'related'], ['holding', 'related'], ['subsidiary', 'related'], ['none', 'none'], ['unknown', 'unknown']]) {
      const h = loadEntity({ reply: { ok: true, relation: rel, reason: '测试', source: 'ai', inferred: true } });
      const r = await h.E.relationLookup({ a: '丙公司', b: '丁公司' });
      eq(r.ok, true);
      eq(r.relation, want, rel + ' 应映射成 ' + want);
    }
  });

  await test('同一对结果进缓存；第二次不再问模型', async () => {
    const h = loadEntity();
    await h.E.relationLookup({ a: '甲公司', b: '乙公司' });
    const r2 = await h.E.relationLookup({ a: '乙公司', b: '甲公司' });
    eq(r2.cached, true);
    eq(r2.relation, 'related');
    eq(h.calls(), 1, '换顺序的同一对也要命中缓存');
  });

  await test('unknown 不落缓存，下次允许重试', async () => {
    const h = loadEntity({ reply: { ok: true, relation: 'unknown', reason: '', source: 'ai', inferred: true } });
    await h.E.relationLookup({ a: '戊公司', b: '己公司' });
    await h.E.relationLookup({ a: '戊公司', b: '己公司' });
    eq(h.calls(), 2);
  });

  await test('太极AI 通道关闭 / 非太极通道 / 模型报错 ⇒ 明确失败，不编造关联', async () => {
    const off = await loadEntity({ aiOn: false }).E.relationLookup({ a: '甲公司', b: '乙公司' });
    falsy(off.ok);
    truthy(off.error.indexOf('太极AI 通道已关闭') >= 0);
    const bad = await loadEntity({ channel: 'jiuwen' }).E.relationLookup({ a: '甲公司', b: '乙公司' });
    falsy(bad.ok);
    truthy(bad.error.indexOf('当前不是太极AI') >= 0);
    const err = await loadEntity({ throws: true }).E.relationLookup({ a: '甲公司', b: '乙公司' });
    falsy(err.ok);
    truthy(err.error.indexOf('站点报错') >= 0);
  });

  await test('公司名归一后相同 ⇒ 同一主体，不调用模型', async () => {
    const h = loadEntity();
    const r = await h.E.relationLookup({ a: '某某科技（北京）有限公司', b: '某某科技有限公司' });
    eq(r.ok, true);
    eq(r.relation, 'related');
    eq(r.source, 'name');
    eq(h.calls(), 0);
  });

  await test('【用户补充】默认关闭；且开启后 AI 推断只作附加提示，不覆盖原判定/颜色/勾叉', async () => {
    truthy(/equityCheck:\s*false/.test(read('src/core/config.js')), '配置默认必须为 false');
    const html = read('options/options.html');
    truthy(/id="pf-noteEquityCheck">/.test(html), '设置项默认不勾选');
    truthy(/equityCheck\(\)?.*=== true|equityCheck === true/.test(read('options/options.js')), '未保存过时读出 false');
    const note = read('src/features/important-note.js');
    truthy(/nc\.equityCheck === true/.test(note), '总闸必须严格为 true 才查询');
    const start = note.indexOf("if (rel && rel.ok && rel.relation === 'related')");
    const end = note.indexOf("if (verdict === 'unknown')", start);
    truthy(start > 0 && end > start);
    const branch = note.slice(start, end);
    truthy(branch.indexOf('不改变上述同法人判定') >= 0);
    falsy(/tintRow\(/.test(branch), '关联推断不得改颜色');
    falsy(/setVerdictMark\(/.test(branch), '关联推断不得改勾叉/判定标记');
    falsy(/return;/.test(branch), '关联提示必须回落到原有判定路径后再收口');
  });
};
