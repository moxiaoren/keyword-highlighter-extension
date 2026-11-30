/* tests/specs/risk-routing.test.js — 对话固定走太极、深查按通道分流（2.0.20.1 · 用户 m09119）
 * ----------------------------------------------------------------------------
 * 用户口径：「要测，不过九问我不可能提供给你。先确保ai助手不会走九问而是太极。
 *   ai深查配置了太极以外的通路理论上可以走通（数据填入问题）」
 * 这一组锁三件事：
 *   ① 对话（ask 端口）不再看通道，永远 self.KhAi.chat —— 九问只承载深查；
 *   ② 深查（AI.riskCheck）按 ai.channel 分流，非太极通道用「数据填入问题」；
 *   ③ 九问侧 SSE 能把 answer 拼成一行 JSON 结论（本地 stub fetch，不连真服务）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** chrome.storage.local 的最小实现：get(null) 回全量，get('k') 只回这条。 */
function storageOf(seed) {
  const store = Object.assign({}, seed);
  return {
    store: store,
    api: {
      get(keys) {
        if (!keys) return Promise.resolve(Object.assign({}, store));
        if (typeof keys === 'string') {
          const o = {};
          if (store[keys] !== undefined) o[keys] = store[keys];
          return Promise.resolve(o);
        }
        if (Array.isArray(keys)) {
          const o = {};
          keys.forEach((k) => { if (store[k] !== undefined) o[k] = store[k]; });
          return Promise.resolve(o);
        }
        return Promise.resolve({});
      },
      set(obj) { Object.assign(store, obj || {}); return Promise.resolve(); }
    }
  };
}

/** 造一个只回一段 SSE 的假响应（Dify 的 message / message_end 两个事件）。 */
function sseResponse(chunks) {
  let i = 0;
  return {
    ok: true,
    status: 200,
    url: 'https://ai.example.com/chat-messages',
    headers: { get: (n) => (/content-type/i.test(String(n)) ? 'text/event-stream' : null) },
    text: () => Promise.resolve(''),
    body: {
      getReader() {
        return {
          read() {
            if (i >= chunks.length) return Promise.resolve({ done: true, value: undefined });
            const value = new TextEncoder().encode(chunks[i]);
            i += 1;
            return Promise.resolve({ done: false, value: value });
          },
          releaseLock() {}
        };
      }
    }
  };
}

/** 在 vm 里加载 background 的 IIFE，stub 三条通道，返回 AI 与调用记录。 */
function loadAi(aiSeed, opt) {
  const o = opt || {};
  const st = storageOf({ ai: Object.assign({ enabled: true }, aiSeed) });
  const calls = { taiji: [], jiuwen: [] };
  const sandbox = {
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    URL: URL,
    btoa: btoa,
    TextDecoder: TextDecoder,
    TextEncoder: TextEncoder,
    AbortController: AbortController,
    Blob: Blob,
    FormData: FormData,
    chrome: {
      storage: { local: st.api, onChanged: { addListener() {} } },
      runtime: { getManifest: () => ({ version: '2.0.20' }) }
    },
    fetch: o.fetch || (() => Promise.reject(new Error('这组用例不许联网')))
  };
  sandbox.self = sandbox;
  sandbox.self.KH = H.KH;
  sandbox.self.KhTaiji = {
    chat(m) {
      calls.taiji.push(m || {});
      return Promise.resolve({ ok: true, text: '{"verdict":"safe","why":"测试桩"}' });
    }
  };
  const ctx = vm.createContext(sandbox);
  if (o.realJiuwen) {
    vm.runInContext(read('background/jiuwen.js'), ctx, { filename: 'background/jiuwen.js' });
  } else {
    sandbox.self.KhJiuwen = {
      ask(m) {
        calls.jiuwen.push(m || {});
        return Promise.resolve({ ok: true, text: '{"verdict":"risky","ref":"花开见喜","cats":["网赚"],"iconRisk":"unknown","why":"测试桩"}' });
      }
    };
  }
  vm.runInContext(read('background/ai.js'), ctx, { filename: 'background/ai.js' });
  return { AI: sandbox.self.KhAi, J: sandbox.self.KhJiuwen, calls: calls, store: st.store };
}

module.exports = async function run() {
  H.KH = require('../bootstrap').KH;

  suite('深查分流 · 对话固定走太极（2.0.20.1 · m09119）');

  await test('★ 太极通道：深查仍用原来的联网提示词 + 固定模型', async () => {
    const { AI, calls } = loadAi({ channel: 'taiji' });
    const r = await AI.riskCheck({ title: '某某借钱', dev: '某某科技' });
    truthy(r.ok, r.error || '');
    eq(r.data.via, 'taiji');
    eq(calls.taiji.length, 1);
    eq(calls.jiuwen.length, 0, '太极通道不许打别的通道');
    truthy(calls.taiji[0].messages[0].content.indexOf('某某借钱') >= 0, '提示词要带应用名');
    truthy(calls.taiji[0].messages[0].content.indexOf('开发者/主体：某某科技') >= 0, '提示词要带开发者');
    eq(calls.taiji[0].webSearch, true, '太极通道仍联网');
  });

  await test('★ 九问通道：深查走 KhJiuwen，问题是「数据填入」且不再打太极', async () => {
    const { AI, calls } = loadAi({ channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } });
    const r = await AI.riskCheck({ title: '花开见喜', dev: '某某公司' });
    truthy(r.ok, r.error || '');
    eq(r.data.via, 'jiuwen');
    eq(calls.jiuwen.length, 1);
    eq(calls.taiji.length, 0, '九问通道不许把应用数据发给太极AI');
    const q = calls.jiuwen[0].text;
    truthy(q.indexOf('请按系统提示词核验') >= 0, '保留一句引导，免得平台没把输入对上');
    truthy(q.indexOf('应用名称：花开见喜') >= 0, '问题里要填应用名');
    truthy(q.indexOf('开发者/主体：某某公司') >= 0, '问题里要填开发者');
    /* 【2.0.19.16 · 用户 m09759】九问应用已配系统提示词，扩展侧不再重复下指令与输出骨架。 */
    falsy(q.indexOf('只输出一行 JSON') >= 0, '不许再把输出指令发一遍');
    falsy(q.indexOf('"verdict"') >= 0, '不许再发 JSON 骨架（口径在平台提示词里）');
    /* 【2.0.19.17 · 用户 m09873】问题里不许自称附图：上传可能失败，说了附图实际没带就是假承诺。 */
    falsy(q.indexOf('附图') >= 0, '不许在问题里写附图（是否带上由图/回执决定）');
    eq(r.data.iconFetch, false, '没传图标要如实记 false');
    eq(r.data.iconSent, false, '没传图标要如实记没送达');
  });

  await test('★ 历史 custom 迁回 taiji：已下架的通路不再进深查分流', () => {
    const C = H.KH.Config;
    eq(C.normalizeAi({ channel: 'custom' }).channel, 'taiji', '老配置不该判成通道异常');
  });

  await test('★ 未知通道：深查显式失败，三条通道一个都不调（不回落到太极）', async () => {
    const { AI, calls } = loadAi({ channel: 'openai' });
    const r = await AI.riskCheck({ title: '随便什么' });
    falsy(r.ok);
    truthy(String(r.error).indexOf('通道路由异常') >= 0, '报错要说清是通道异常');
    truthy(String(r.error).indexOf('不会改走公网') >= 0, '报错要写明不改道');
    eq(calls.taiji.length + calls.jiuwen.length, 0);
  });

  await test('★ 九问端到端：SSE 两条事件 → 一行 JSON → 回填 verdict（不连真服务）', async () => {
    const answer = JSON.stringify({ verdict: 'risky', ref: '花开见喜', brand: '', cats: ['网赚'], iconRisk: 'unknown', why: '同名网赚应用' });
    const sse = 'data: ' + JSON.stringify({ event: 'message', answer: answer, conversation_id: 'c-1' }) + '\n\n'
      + 'data: ' + JSON.stringify({ event: 'message_end' }) + '\n\n';
    const { AI } = loadAi(
      { channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } },
      { realJiuwen: true, fetch: () => Promise.resolve(sseResponse([sse])) }
    );
    const r = await AI.riskCheck({ title: '花开见喜' });
    truthy(r.ok, r.error || '');
    eq(r.data.verdict, 'risky');
    eq(r.data.via, 'jiuwen');
    truthy(r.data.cats.indexOf('网赚') >= 0, 'cats 要解析出来');
    eq(r.data.ref, '花开见喜');
  });

  await test('★ 图片上传失败不阻断文字问答：跳过图片，仍回一行 JSON', async () => {
    const answer = JSON.stringify({ verdict: 'suspect', cats: ['资金盘'], iconRisk: 'unknown', why: '只有文字也够判' });
    const sse = 'data: ' + JSON.stringify({ event: 'message', answer: answer }) + '\n\n'
      + 'data: ' + JSON.stringify({ event: 'message_end' }) + '\n\n';
    const fetchStub = (url) => {
      const s = String(url);
      if (s.indexOf('data:') === 0) return Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })) });
      if (s.indexOf('/files/') >= 0) return Promise.resolve({ ok: false, status: 404, url: s, headers: { get: () => null }, text: () => Promise.resolve('not found'), body: null });
      return Promise.resolve(sseResponse([sse]));
    };
    const { J } = loadAi(
      { channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } },
      { realJiuwen: true, fetch: fetchStub }
    );
    const r = await J.ask({
      cfg: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' },
      text: '核验这个应用',
      files: [{ name: 'icon.png', data: 'data:image/png;base64,AAAA' }]
    });
    truthy(r.ok, r.error || '');
    eq(r.filesSkipped, 1, '上传 404 要记为跳过 1 张');
    truthy(String(r.text).indexOf('suspect') >= 0, '文字答案仍要回填');
    const diag = J.diagnose();
    truthy(diag.traces.some((t) => t.stage === 'upload' && t.path === '/files/upload' && t.ok === false), '诊断要能看出是哪个上传端点失败');
    truthy(diag.traces.every((t) => typeof t.path === 'string'), '每行 trace 都要带 path 字段（否则分不清 info 端点）');
  });

  await test('★ 对话固定走太极：ask 分支里没有九问/网页通道的调用', () => {
    const sw = read('background/service-worker.js');
    falsy(sw.indexOf('self.KhJiuwen.ask(') >= 0, '对话分支不许调九问');
    const at = sw.indexOf("if (m.action !== 'ask')");
    truthy(at >= 0, '要能找到 ask 分支');
    const seg = sw.slice(at, at + 3000);
    truthy(seg.indexOf('self.KhAi.chat(') >= 0, '对话只走 KhAi.chat（内部转太极）');
    falsy(seg.indexOf('const ch = ai.channel') >= 0, '对话分支不再读通道');
  });

  await test('★ 上传端点不通时改走 remote_url：公网图标仍随请求送到', async () => {
    const answer = JSON.stringify({ verdict: 'suspect', cats: ['网赚'], iconRisk: 'similar', why: '图标与网赚应用相似' });
    const sse = 'data: ' + JSON.stringify({ event: 'message', answer: answer }) + '\n\n'
      + 'data: ' + JSON.stringify({ event: 'message_end' }) + '\n\n';
    let chatBody = null;
    const iconUrl = 'https://cdn.example.com/icon.png';
    const fetchStub = (url, init) => {
      const s = String(url);
      if (s.indexOf('data:') === 0) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'image/png' }, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })), text: () => Promise.resolve('') });
      if (s === iconUrl) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'image/png' }, arrayBuffer: () => Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer), text: () => Promise.resolve('') });
      if (s.indexOf('/files/') >= 0) return Promise.resolve({ ok: false, status: 404, url: s, headers: { get: () => null }, text: () => Promise.resolve('not found'), body: null });
      if (s.indexOf('/chat-messages') >= 0) { chatBody = JSON.parse(String(init && init.body || '{}')); return Promise.resolve(sseResponse([sse])); }
      return Promise.resolve({ ok: false, status: 500, url: s, headers: { get: () => null }, text: () => Promise.resolve(''), body: null });
    };
    const { AI } = loadAi(
      { channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } },
      { realJiuwen: true, fetch: fetchStub }
    );
    const r = await AI.riskCheck({ title: '花开见喜', icon: iconUrl });
    truthy(r.ok, r.error || '');
    eq(r.data.iconFetch, true, '图标已取到');
    eq(r.data.filesSkipped, 0, '改成 remote_url 后不算跳过');
    eq(r.data.uploadMediumsCount, 1, '九问要收到 1 条 upload_mediums');
    eq(r.data.filesFallback, 1, '要记一次兜底');
    eq(r.data.iconSent, true, '图标随请求送达');
    truthy(chatBody, '要能抓到 /chat-messages 的请求体');
    eq(chatBody.files, undefined, 'body 不许再带 files（九问会静默忽略）');
    const f = (chatBody.upload_mediums || [])[0] || {};
    eq(f.type, 'image', 'upload_mediums 条目必须带 type=image');
    eq(f.url, iconUrl, '上传不通时 url 指回原图标地址，让平台自己取图');
  });

  await test('★ 只拿到 Dify 口径 id（无 url）⇒ 跳过并记 ID_ONLY，body 不带 upload_mediums', async () => {
    const answer = JSON.stringify({ verdict: 'safe', cats: [], iconRisk: 'unknown', why: '没图也能判' });
    const sse = 'data: ' + JSON.stringify({ event: 'message', answer: answer }) + '\n\n'
      + 'data: ' + JSON.stringify({ event: 'message_end' }) + '\n\n';
    let chatBody = null;
    const fetchStub = (url, init) => {
      const s = String(url);
      if (s.indexOf('data:') === 0) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'image/png' }, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })), text: () => Promise.resolve('') });
      if (s.indexOf('/files/') >= 0) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'application/json' }, text: () => Promise.resolve('{"id":"f-1"}'), body: null });
      if (s.indexOf('/chat-messages') >= 0) { chatBody = JSON.parse(String(init && init.body || '{}')); return Promise.resolve(sseResponse([sse])); }
      return Promise.resolve({ ok: false, status: 404, url: s, headers: { get: () => null }, text: () => Promise.resolve(''), body: null });
    };
    const { J } = loadAi({ channel: 'jiuwen' }, { realJiuwen: true, fetch: fetchStub });
    const r = await J.ask({ cfg: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' }, text: '核验', files: [{ name: 'icon.png', data: 'data:image/png;base64,AAAA' }] });
    truthy(r.ok, r.error || '');
    eq(r.filesSkipped, 1, '只有 id、引用不到，要算跳过');
    eq(r.uploadMediumsCount, 0, '没有任何可用的 url');
    eq(chatBody.upload_mediums, undefined, '没有可用 url 就不许发空数组');
    truthy(J.diagnose().traces.some((t) => t.stage === 'upload' && t.code === 'ID_ONLY'), '诊断要能看出是 ID_ONLY');
  });

  await test('★ 端点探测带「上传自检」：1×1 PNG 真打上传端点', async () => {
    const fetchStub = (url) => {
      const s = String(url);
      if (s.indexOf('data:') === 0) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'image/png' }, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })), text: () => Promise.resolve('') });
      if (s.indexOf('/chat-messages') >= 0) return Promise.resolve(sseResponse(['data: ' + JSON.stringify({ event: 'message', answer: '你好' }) + '\n\n']));
      if (s.indexOf('/files/') >= 0) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'application/json' }, text: () => Promise.resolve('{"id":"f-1"}'), body: null });
      if (s.indexOf('ai.example.com') >= 0) return Promise.resolve({ ok: true, status: 200, url: s, headers: { get: () => 'application/json' }, text: () => Promise.resolve('{"app_name":"九问"}'), body: null });
      return Promise.resolve({ ok: false, status: 404, url: s, headers: { get: () => null }, text: () => Promise.resolve(''), body: null });
    };
    const { J } = loadAi({ channel: 'jiuwen' }, { realJiuwen: true, fetch: fetchStub });
    const rep = await J.probe({ baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' });
    const up = (rep.steps || []).filter((x) => x.name === '上传自检')[0];
    truthy(up, '探测步骤里要有上传自检');
    eq(up.ok, true, '上传端点通：' + JSON.stringify(up.detail));
    eq(up.detail.hasId, true, '回执 id 要认出来');
  });
};
