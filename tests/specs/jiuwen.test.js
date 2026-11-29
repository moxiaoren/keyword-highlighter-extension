/* tests/specs/jiuwen.test.js —— 九问 Bot API 第三条通道（2.0.20 · 用户 m08477）
 * ----------------------------------------------------------------------------
 * 用户口径：公司内网平台不方便提供地址 ⇒ 源码里不写任何主机名，地址与 Key 全部本机填；
 * 并且「做下各种问题探测点，方便后面实测出问题之后定位原因」。
 *
 * 这里锁六件事（评审 B1/B2/B3 的回归）：
 *   ① 地址钉扎：只收 http(s)、不许带账号密码 / 查询串 / 片段；
 *   ② Key 只在本机：maskKey / scrub 脱敏，诊断里不出现 Key、地址与路径；
 *   ③ SSE 半包：一块拆成两次到达时不丢不重，注释行与 ping 不影响 data 拼接；
 *   ④ 失败可定位：无地址 / 无 Key 时 fail-closed 返回结构化步骤，不抛、不静默成功；
 *   ⑤ 公网旁路关闭：通道不是太极AI 时，深查 / 补法人明确失败而不是改道；
 *   ⑥ 设置页接线：三值切换、password 输入、保存后永不回填。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* jiuwen.js 是 background 的 IIFE（没有模块系统），这里在 vm 里给它一个假 self 加载。
 * 只用到纯函数；chrome 只提供最小桩，任何网络调用都不会在这里发生。 */
function loadJiuwen() {
  const code = read('background/jiuwen.js');
  const sandbox = {
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    URL: URL,
    TextDecoder: TextDecoder,
    AbortController: AbortController,
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} } } }
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'background/jiuwen.js' });
  return sandbox.KhJiuwen;
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const C = KH.Config;

  suite('九问 Bot API 通道（2.0.20 · m08477）');

  await test('★ 配置归一：通道三值只认 taiji/custom/jiuwen，地址去尾斜杠、非 http(s) 丢弃', () => {
    eq(C.normalizeAi({ channel: 'jiuwen' }).channel, 'jiuwen');
    eq(C.normalizeAi({ channel: 'custom' }).channel, 'custom');
    eq(C.normalizeAi({ channel: 'taiji' }).channel, 'taiji');
    eq(C.normalizeAi({ channel: 'openai' }).channel, 'openai', '2.0.20 起：未知通道原样保留，交给后台 fail-closed（不再静默回落太极AI）');
    const j = C.normalizeAiJiuwen({ baseUrl: 'https://ai.example.com/v1/', apiKey: 'k-1', model: 'm' });
    eq(j.baseUrl, 'https://ai.example.com/v1', '尾斜杠去掉');
    eq(j.apiKey, 'k-1');
    eq(j.model, 'm');
    eq(C.normalizeAiJiuwen({ baseUrl: 'javascript:alert(1)' }).baseUrl, '', '非 http(s) 一律丢弃');
    eq(C.normalizeAiJiuwen({}).apiKey, '', '默认不带 Key');
    eq(C.defaults.ai.jiuwen.apiKey, '', '默认配置里没有 Key');
  });

  await test('★ 地址钉扎：带账号密码 / 查询串 / 片段 / 非 http(s) 一律拒绝（B1）', () => {
    const t = loadJiuwen().__test;
    const p = t.parseBase('https://ai.example.com/v1/');
    eq(p.origin, 'https://ai.example.com');
    eq(p.path, '/v1');
    eq(p.base, 'https://ai.example.com/v1');
    eq(t.joinUrl(p.base, '/info'), 'https://ai.example.com/v1/info', '拼端点不出现双斜杠');
    ['', 'ftp://ai.example.com/v1', 'https://u:p@ai.example.com/v1', 'https://ai.example.com/v1?a=1', 'https://ai.example.com/v1#h'].forEach((bad) => {
      let hit = null;
      try { t.parseBase(bad); } catch (e) { hit = e; }
      truthy(hit && hit.code === 'CONFIG', '应拒绝：' + bad);
    });
  });

  await test('★ Key 只在本机：maskKey 只留末 4 位，scrub 抹掉 Bearer / app- / sk-（B1）', () => {
    const t = loadJiuwen().__test;
    eq(t.maskKey('app-1234567890'), '****7890');
    eq(t.maskKey(''), '');
    const s = t.scrub('Authorization: Bearer abc.def.ghi ; key app-1234567890 ; alt sk-abcdefghij');
    falsy(s.indexOf('abc.def.ghi') >= 0, 'Bearer 后的值要抹掉');
    falsy(s.indexOf('app-1234567890') >= 0, 'app- Key 要抹掉');
    falsy(s.indexOf('sk-abcdefghij') >= 0, 'sk- Key 要抹掉');
    truthy(s.length <= 300, '错误文本截断到 300 字符');
    eq(t.originOf('https://a.b/c?d=1'), 'https://a.b');
    eq(t.originOf('not a url'), '');
  });

  await test('★ 状态归类：401/403→AUTH、404→NOTFOUND、429→RATE、其余→HTTP', () => {
    const t = loadJiuwen().__test;
    eq(t.statusFail('chat', 401).code, 'AUTH');
    eq(t.statusFail('chat', 403).code, 'AUTH');
    eq(t.statusFail('chat', 404).code, 'NOTFOUND');
    eq(t.statusFail('chat', 429).code, 'RATE');
    eq(t.statusFail('chat', 500).code, 'HTTP');
    truthy(t.describeFail(t.statusFail('chat', 401)).length > 0, '失败要有一句中文说明');
  });

  await test('★ SSE 解析：多行 data 拼接、注释行忽略、event 名保留', () => {
    const t = loadJiuwen().__test;
    const b = t.parseBlock('event: message\ndata: {"a":1}\ndata: tail\n: keep-alive\n');
    eq(b.event, 'message');
    eq(b.data, '{"a":1}\ntail');
    const d = t.parseBlock('data: ping');
    eq(d.event, '');
    eq(d.data, 'ping');
  });

  await test('★ SSE 半包：一块拆成两次到达时不丢不重（评审提到的流式坑）', () => {
    const t = loadJiuwen().__test;
    const st = { buf: 'data: {"a":1}\n\ndata: {"b"' };
    const one = t.drain(st);
    eq(one.length, 1);
    eq(one[0].data, '{"a":1}');
    eq(st.buf, 'data: {"b"', '半包留在缓冲里');
    st.buf += ':2}\n\n';
    const two = t.drain(st);
    eq(two.length, 1);
    eq(two[0].data, '{"b":2}');
    eq(st.buf, '', '切干净后不留残渣');
  });

  await test('★ fail-closed：没地址 / 没 Key 时 probe 返回结构化步骤，不抛也不假装成功', async () => {
    const J = loadJiuwen();
    const r1 = await J.probe({});
    falsy(r1.ok);
    truthy(r1.error);
    eq(r1.steps[0].name, '地址校验');
    falsy(r1.steps[0].ok);
    const r2 = await J.probe({ baseUrl: 'https://ai.example.com/v1' });
    falsy(r2.ok);
    eq(r2.error, '还没填 Key');
    eq(r2.steps.length, 2, '校验地址与 Key 两步');
  });

  await test('★ 诊断只导白名单字段：不含 Key、地址、路径（B1）', () => {
    const J = loadJiuwen();
    const d = J.diagnose();
    truthy(d.version);
    truthy(Array.isArray(d.traces));
    const txt = JSON.stringify(d);
    falsy(/apiKey|baseUrl|Authorization|Bearer/i.test(txt), '诊断 JSON 里不许出现 Key 与地址');
  });

  await test('后台接线：importScripts 有 jiuwen.js，ask 三值分流，未知通道不落到太极AI（B2）', () => {
    const sw = read('background/service-worker.js');
    truthy(sw.indexOf("'jiuwen.js'") >= 0, 'service worker 要加载九问模块');
    truthy(sw.indexOf("if (ch === 'jiuwen')") >= 0, '九问单独分流');
    truthy(sw.indexOf("if (ch !== 'taiji')") >= 0, '未知通道 fail-closed');
    truthy(sw.indexOf('MSG.JIUWEN_PROBE') >= 0, '设置页探测入口');
    truthy(sw.indexOf('MSG.JIUWEN_DIAG') >= 0, '设置页诊断入口');
    truthy(sw.indexOf('importScripts') >= 0, '后台要有 importScripts 段');
  });

  await test('公网旁路关闭：深查 / 补法人在非太极AI 通道下明确失败，不改道（B2）', () => {
    const ai = read('background/ai.js');
    truthy(ai.indexOf('async function publicOnly') >= 0, '要有通道守卫');
    truthy(ai.indexOf("publicOnly('对话')") >= 0, '对话要过守卫');
    truthy(ai.indexOf("publicOnly('AI 深查')") >= 0, '深查要过守卫');
    const ent = read('background/entity.js');
    truthy(ent.indexOf('当前不是太极AI') >= 0, '补法人要按通道守卫');
  });

  await test('★ B1 收口（2.0.20）：脏通道值不回落太极AI，空值才回默认，后台显式报错', () => {
    eq(C.normalizeAi({ channel: 'openai' }).channel, 'openai', '未知值原样保留');
    eq(C.normalizeAi({ channel: '' }).channel, 'taiji', '空值回默认');
    eq(C.normalizeAi({}).channel, 'taiji');
    eq(C.normalizeAi({ channel: '  jiuwen  ' }).channel, 'jiuwen', '两侧空白不算脏值');
    const sw = read('background/service-worker.js');
    truthy(sw.indexOf("'通道路由异常（'") >= 0, '未知通道要有可读的报错');
    truthy(sw.indexOf('不会改走公网') >= 0, '报错里要写明不改道');
    const js = read('options/options.js');
    truthy(js.indexOf('data-kh-unknown') >= 0, '通道值异常时下拉要显示出来而不是空白');
  });

  await test('★ B2 收口（2.0.20）：太极账号三件与自定义网页 AI 两条都过通道守卫', () => {
    const ai = read('background/ai.js');
    truthy(ai.indexOf('async function taijiOnly') >= 0, '要有太极专属守卫');
    truthy(ai.indexOf("taijiOnly('太极AI 登录')") >= 0, '登录要过守卫');
    truthy(ai.indexOf("taijiOnly('模型清单')") >= 0, '模型清单要过守卫');
    truthy(ai.indexOf("taijiOnly('退出登录')") >= 0, '退出要过守卫');
    const sw = read('background/service-worker.js');
    truthy(sw.indexOf('async function webAiOnly') >= 0, '要有自定义网页 AI 守卫');
    truthy(sw.indexOf("webAiOnly('选页面')") >= 0, '选页面要过守卫');
    truthy(sw.indexOf("webAiOnly('测试连接')") >= 0, '测试连接要过守卫');
    const ent = read('background/entity.js');
    truthy(ent.indexOf("ai.channel !== 'taiji'") >= 0, '补法人仍按通道守卫');
  });

  await test('设置页接线：九问卡、password 输入、三值切换、保存后永不回填', () => {
    const html = read('options/options.html');
    truthy(html.indexOf('id="ai-jiuwen-card"') >= 0, '要有九问卡片');
    truthy(html.indexOf('value="jiuwen"') >= 0, '通道下拉要有九问');
    truthy(html.indexOf('type="password" id="ai-jw-key"') >= 0, 'Key 输入必须是 password');
    truthy(html.indexOf('autocomplete="new-password"') >= 0, '避免浏览器自动填 Key');
    truthy(html.indexOf('id="ai-jw-out"') >= 0, '要能看到探测结果');
    const js = read('options/options.js');
    truthy(js.indexOf('function renderAiJiuwenForm()') >= 0);
    truthy(js.indexOf("keyEl.value = ''") >= 0, '渲染时清空 Key 输入框 = 永不回填');
    truthy(js.indexOf("v === 'custom' || v === 'jiuwen'") >= 0, '通道切换要认三值');
    truthy(js.indexOf('KH.MSG.JIUWEN_PROBE') >= 0, '测试连接走后台');
    truthy(js.indexOf('KH.MSG.JIUWEN_DIAG') >= 0, '导出诊断走后台');
  });


  await test('★ 导出与分享码都不带 Key：exportJSON / exportShare 里不出现 apiKey（B1）', () => {
    const cfg2 = JSON.parse(JSON.stringify(C.defaults));
    cfg2.ai = cfg2.ai || {};
    cfg2.ai.jiuwen = { baseUrl: 'https://ai.example.com/v1', apiKey: 'app-SECRET-1234567890', model: 'm' };
    const sc = { keywords: true, siteRules: true, siteDisabled: true, styles: true };
    const json = String(KH.Store.exportJSON(sc, cfg2));
    falsy(json.indexOf('app-SECRET-1234567890') >= 0, '导出 JSON 不许带九问 Key');
    falsy(json.indexOf('ai.example.com/v1') >= 0, '导出 JSON 连地址都不带');
    if (typeof KH.Store.exportShare === 'function') {
      let sh = '';
      try { sh = JSON.stringify(KH.Store.exportShare({ keywords: true, styles: true }, cfg2)); } catch (e) { sh = ''; }
      falsy(sh.indexOf('app-SECRET-1234567890') >= 0, '分享码不许带九问 Key');
    }
  });

  await test('隐私披露：PRIVACY.md 写明九问通路与「明确失败而不是改道」', () => {
    const pv = read('PRIVACY.md');
    truthy(pv.indexOf('九问 Bot API') >= 0);
    truthy(pv.indexOf('明确失败而不是改道') >= 0);
    truthy(pv.indexOf('不进导出、不进分享码') >= 0);
  });
};
