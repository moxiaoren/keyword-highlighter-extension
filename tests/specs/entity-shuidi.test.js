/* tests/specs/entity-shuidi.test.js — 保留搜狗并新增水滴信用公开企业信息（2026-12-28）
 * 锁住：全名精确命中才采纳、存续优先、搜狗被安全策略拦截时给出明确暂时性提示、失败只做短缓存、不重复请求。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadEntity(opts) {
  const o = opts || {};
  const mem = o.mem || {};
  const calls = o.calls || [];
  const chrome = {
    storage: {
      local: {
        get: async (k) => {
          if (typeof k === 'string') return { [k]: mem[k] == null ? undefined : JSON.parse(JSON.stringify(mem[k])) };
          return JSON.parse(JSON.stringify(mem));
        },
        set: async (obj) => { Object.keys(obj).forEach((k) => { mem[k] = JSON.parse(JSON.stringify(obj[k])); }); },
        remove: async (keys) => { [].concat(keys).forEach((k) => { delete mem[k]; }); }
      }
    }
  };
  const sandbox = {
    console: console,
    chrome: chrome,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    AbortController: AbortController,
    fetch: async (url, init) => {
      calls.push({ url: String(url), headers: (init && init.headers) || {}, redirect: init && init.redirect });
      return o.fetch(url, init);
    },
    KH: { Config: o.config || { load: async () => ({ config: { importantNote: { entityChannels: o.channels || { sogou: false, shuidi: true } } } }) } },
    KhTaiji: o.taiji
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('src/core/text-norm.js'), sandbox, { filename: 'src/core/text-norm.js' });
  vm.runInContext(read('background/entity.js'), sandbox, { filename: 'background/entity.js' });
  return { E: sandbox.KH.Entity, mem: mem, calls: calls, sandbox: sandbox };
}

const jsonRes = (obj) => ({ ok: true, status: 200, type: 'basic', text: async () => JSON.stringify(obj) });

module.exports = async function run() {
  suite('entity · 水滴信用精确通道与搜狗暂时失败');

  await test('★ 水滴信用只接受全名精确命中，同名旧公司注销时选存续的那条', async () => {
    const calls = [];
    const data = {
      status: 0,
      data: {
        list: [
          { company_name: '南京大耳狗科技有限公司第八分公司', legal_person: '张三', company_status: '存续' },
          { company_name: '南京大耳狗科技有限公司', legal_person: '李四', company_status: '注销' },
          { company_name: '南京大耳狗科技有限公司', legal_person: '王五', company_status: '存续' }
        ]
      }
    };
    const { E } = loadEntity({ calls: calls, fetch: async () => jsonRes(data) });
    const r = await E.fromShuidi('南京大耳狗科技有限公司');
    eq(r.rep, '王五', '只取全名精确一致且存续的公司，绝不拿分公司或注销旧主体顶替');
    eq(r.source, 'shuidi');
    truthy(r.url.indexOf('action=search') >= 0 && r.url.indexOf('keywords=' + encodeURIComponent('南京大耳狗科技有限公司')) >= 0 && r.url.indexOf('page=1') >= 0, '请求走公开企业搜索 JSON 接口');
    eq(calls.length, 1);
    eq(calls[0].headers['X-Requested-With'], 'XMLHttpRequest', '带上站点 JSON 搜索的请求头');
    truthy(/application\/json/.test(calls[0].headers.Accept || ''), '明确要 JSON');
    eq(calls[0].redirect, 'manual', '仍由扩展自己校验重定向，不放开安全边界');
  });

  await test('★ 只有模糊项/接口改版/无可用法人时如实报错，不编造法人', async () => {
    const cases = [
      [{ status: 0, data: { list: [{ company_name: '南京大耳狗科技有限公司第八分公司', legal_person: '张三', company_status: '存续' }] } }, /没有精确匹配/],
      [{ status: 1, message: '请完成验证' }, /返回异常.*请完成验证/],
      [{ status: 0, data: { list: [{ company_name: '南京大耳狗科技有限公司', legal_person: '企业信息', company_status: '存续' }] } }, /没有可用的法定代表人/]
    ];
    for (const pair of cases) {
      const { E } = loadEntity({ fetch: async () => jsonRes(pair[0]) });
      let err = '';
      try { await E.fromShuidi('南京大耳狗科技有限公司'); } catch (e) { err = String(e && e.message || e); }
      truthy(pair[1].test(err), '应报明确原因：' + err);
    }
    const { E } = loadEntity({ fetch: async () => ({ type: 'opaqueredirect', status: 0, ok: false }) });
    let err = '';
    try { await E.fromShuidi('南京大耳狗科技有限公司'); } catch (e) { err = String(e && e.message || e); }
    truthy(/暂时无法查询/.test(err) && /安全策略/.test(err), '被重定向拦住时是“暂时无法查询”，不是“查无此公司”：' + err);
  });

  await test('★ 搜狗被重定向验证拦住时明确提示暂时失败；两本地通道失败也绝不调用太极AI（旧 ai:true 配置被忽略）', async () => {
    const calls = [];
    let aiHits = 0;
    const now = Date.now();
    const seed = { '南京大耳狗科技有限公司': { rep: '旧推断', source: 'ai', ai: true, at: now } };
    const opts = {
      calls: calls,
      mem: { khEntityCacheV2: seed },
      channels: { sogou: true, shuidi: true, ai: true },
      fetch: async (url) => {
        if (String(url).indexOf('sogou.com') >= 0) return { type: 'opaqueredirect', status: 0, ok: false };
        return jsonRes({ status: 1, message: '系统繁忙，请稍后重试' });
      },
      taiji: { repOf: async () => { aiHits += 1; return { ok: true, rep: '王五' }; } }
    };
    const { E, mem } = loadEntity(opts);
    E._sogouHeadstartMs = 5;
    const r = await E.lookup({ name: '南京大耳狗科技有限公司' });
    falsy(r.ok, '两本地通道没查到就必须如实失败，不能拿 AI 推断补位');
    eq(aiHits, 0, '同法人校验已彻底下线太极AI兜底，旧 ai:true 也不得调用');
    truthy(calls.some((c) => /sogou\.com/.test(c.url)) && calls.some((c) => /shuidi\.cn/.test(c.url)), '搜狗和水滴信用两路本地通道都保留并各自尝试');
    truthy(String(r.error).indexOf('搜狗移动版暂时无法访问') >= 0, '错误里保留搜狗暂时失败的可读提示：' + r.error);
    const cached = mem.khEntityCacheV2 && mem.khEntityCacheV2['南京大耳狗科技有限公司'];
    truthy(cached && cached.miss && cached.soft === true && !cached.ai, '旧 AI 缓存被剔除且不再写入 AI 结论；暂时失败只短缓存');
    falsy(cached && cached.rep, '失败缓存里不能残留旧 AI 的人名');
  });

  await test('★ 本地两路失败：错误里说明搜狗暂时不可用；短缓存到期后重查确实重新发请求', async () => {
    const calls = [];
    const { E, mem } = loadEntity({
      calls: calls,
      channels: { sogou: true, shuidi: true },
      fetch: async (url) => {
        if (String(url).indexOf('sogou.com') >= 0) return { type: 'opaqueredirect', status: 0, ok: false };
        return jsonRes({ status: 0, data: { list: [] } });
      }
    });
    const name = '南京大耳狗科技有限公司';
    const first = await E.lookup({ name: name });
    falsy(first.ok);
    truthy(first.error.indexOf('搜狗移动版暂时无法访问') >= 0, '不再甩出原始“安全策略拒绝”术语，告诉用户是暂时无法访问：' + first.error);
    truthy(first.error.indexOf('水滴信用没有精确匹配') >= 0, '另一路没全名命中也要如实说明：' + first.error);
    const key = Object.keys(mem.khEntityCacheV2)[0];
    const entry = mem.khEntityCacheV2[key];
    truthy(entry.miss && entry.soft === true, '验证/暂时性失败必须标 soft（2 分钟），不能锁 6 小时或 14 天');
    const before = calls.length;
    mem.khEntityCacheV2[key].at -= 3 * 60 * 1000;
    const second = await E.lookup({ name: name });
    falsy(second.ok);
    eq(calls.length, before + 2, '超过 soft TTL 后再查要重新尝试两路本地通道');
  });

  await test('★ 搜狗失败但水滴信用全名精确命中：采用水滴信用法人，即使旧配置留着 ai:true 也不调太极AI', async () => {
    const calls = [];
    let aiHits = 0;
    const { E, mem } = loadEntity({
      calls: calls,
      channels: { sogou: true, shuidi: true, ai: true },
      fetch: async (url) => {
        if (String(url).indexOf('sogou.com') >= 0) return { type: 'opaqueredirect', status: 0, ok: false };
        return jsonRes({ status: 0, data: { list: [{ company_name: '南京大耳狗科技有限公司', legal_person: '李四', company_status: '存续' }] } });
      },
      taiji: { repOf: async () => { aiHits += 1; return { ok: true, rep: '王五' }; } }
    });
    E._sogouHeadstartMs = 10;
    const r = await E.lookup({ name: '南京大耳狗科技有限公司' });
    truthy(r.ok && r.rep === '李四' && r.source === 'shuidi', '本地公开信息优先，来源写水滴信用');
    await sleep(30);
    eq(aiHits, 0, '本地已有结果，不再重复问 AI');
    const cached = mem.khEntityCacheV2 && mem.khEntityCacheV2['南京大耳狗科技有限公司'];
    truthy(cached && cached.source === 'shuidi' && !cached.ai && !cached.miss, '成功结果按本地通道 TTL 缓存');
  });
};
