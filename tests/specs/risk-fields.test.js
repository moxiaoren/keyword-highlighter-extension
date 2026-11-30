/* tests/specs/risk-fields.test.js — 深查新字段：包名入参、上架市场、开发者风险、可点击信源（2.0.19.19 · m10521）
 * ----------------------------------------------------------------------------
 * 用户口径：「把重要笔记里的包名一起输入」「增加上架市场查询」「开发者增加风险评估」
 *   「新增低质灰产」「依据可点击给出信源」。这一组锁四件事：
 *   ① readCard 从抓取表里读出「包名」行；
 *   ② 深查请求真的带上了包名（九问填进问题、太极拼进提示词）；
 *   ③ parseRisk 收下 devRisk/markets/srcs，信源只留 http(s)；
 *   ④ 依据面板只把 http(s) 渲染成新标签链接，且六个新文案键存在。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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
        return Promise.resolve({});
      },
      set(obj) { Object.assign(store, obj || {}); return Promise.resolve(); }
    }
  };
}

/** 在 vm 里加载 background/ai.js，stub 两条通道，返回 AI 与调用记录。 */
function loadAi(aiSeed, reply) {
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
    fetch: () => Promise.reject(new Error('这组用例不许联网'))
  };
  sandbox.self = sandbox;
  sandbox.self.KH = H.KH;
  sandbox.self.KhTaiji = {
    chat(m) {
      calls.taiji.push(m || {});
      return Promise.resolve({ ok: true, text: reply || '{"verdict":"safe","why":"测试桩"}' });
    }
  };
  sandbox.self.KhJiuwen = {
    ask(m) {
      calls.jiuwen.push(m || {});
      return Promise.resolve({ ok: true, text: reply || '{"verdict":"safe","why":"测试桩"}' });
    }
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('background/ai.js'), ctx, { filename: 'background/ai.js' });
  return { AI: sandbox.self.KhAi, calls: calls };
}

module.exports = async function run() {
  H.KH = require('../bootstrap').KH;
  const R = H.KH.RiskAudit;

  await test('★ 后台 RISK_SCAN 必须把包名转发给 riskCheck（2.0.19.22 修：handler 曾只挑 title/icon/dev）', () => {
    const sw = read('background/service-worker.js');
    truthy(sw.indexOf('pkg: (msg && msg.pkg)') >= 0, 'service-worker 的 RISK_SCAN handler 必须透传 msg.pkg，否则面板带了也白带');
  });

  await test('★ readCard 读出「包名」行（与主标题同源，来自抓取表）', () => {
    const d = H.el('div', {}, []);
    d.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">主标题</td><td>极速清理大师</td></tr>' +
      '<tr><td class="kh-table-label">副标题</td><td>Pro</td></tr>' +
      '<tr><td class="kh-table-label">包名</td><td>com.fast.clean.pro</td></tr>' +
      '<tr><td class="kh-table-label">开发者</td><td>某某科技有限公司</td></tr>' +
      '</tbody></table>';
    const got = R.readCard(d.querySelectorAll('table')[0]);
    eq(got.pkg, 'com.fast.clean.pro', '包名要读出来喂给深查');
    eq(got.dev, '某某科技有限公司');
    eq(R.auditCard(d.querySelectorAll('table')[0]).pkg, 'com.fast.clean.pro', 'auditCard 也要透出包名');
    /* 别名与空值：Bundle ID 同样认，空单元格不算。 */
    const d2 = H.el('div', {}, []);
    d2.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">主标题</td><td>微信</td></tr>' +
      '<tr><td class="kh-table-label">Bundle ID</td><td>com.tencent.mm</td></tr>' +
      '</tbody></table>';
    eq(R.readCard(d2.querySelectorAll('table')[0]).pkg, 'com.tencent.mm', 'Bundle ID 也是包名');
    const d3 = H.el('div', {}, []);
    d3.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">主标题</td><td>微信</td></tr>' +
      '<tr><td class="kh-table-label">包名</td><td></td></tr>' +
      '</tbody></table>';
    eq(R.readCard(d3.querySelectorAll('table')[0]).pkg, '', '空包名不当作有值');
  });

  await test('★ 深查请求带上包名：九问填进问题，太极拼进提示词', async () => {
    const a = loadAi({ channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } });
    const r1 = await a.AI.riskCheck({ title: '极速清理大师-Pro', dev: '某某科技', pkg: 'com.fast.clean.pro' });
    truthy(r1.ok, r1.error || '');
    eq(a.calls.jiuwen.length, 1);
    const q = a.calls.jiuwen[0].text;
    truthy(q.indexOf('包名：com.fast.clean.pro') >= 0, '九问问题里要有包名');
    truthy(q.indexOf('应用名称：极速清理大师-Pro') >= 0, '应用名仍要带');
    /* 没包名时不许凭空补一行空的「包名：」。 */
    const b = loadAi({ channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } });
    await b.AI.riskCheck({ title: '微信' });
    falsy(b.calls.jiuwen[0].text.indexOf('包名：') >= 0, '没有包名就不发空的包名行');

    const c = loadAi({ channel: 'taiji' });
    const r2 = await c.AI.riskCheck({ title: '极速清理大师-Pro', pkg: 'com.fast.clean.pro' });
    truthy(r2.ok, r2.error || '');
    const p = c.calls.taiji[0].messages[0].content;
    truthy(p.indexOf('包名：com.fast.clean.pro') >= 0, '太极提示词里也要有包名');
    truthy(p.indexOf('上架市场') >= 0, '太极提示词要新增查市场一条');
    truthy(p.indexOf('devRisk') >= 0 && p.indexOf('markets') >= 0 && p.indexOf('srcs') >= 0, '输出骨架要含新字段');
    truthy(p.indexOf('低质灰产') >= 0, '新增低质灰产品类');
  });

  await test('★ parseRisk 收下 devRisk / markets / srcs，信源只留 http(s)', async () => {
    const reply = JSON.stringify({
      verdict: 'suspect',
      cats: ['低质灰产'],
      iconRisk: 'similar',
      devRisk: 'watch',
      markets: '华为✓ 小米? 苹果✗',
      srcs: ['https://appgallery.huawei.com/app/C1', 'javascript:alert(1)', 'ftp://x.y/z', 'http://example.com/a', { url: 'https://example.com/b' }],
      why: '批量上架低质清理工具'
    });
    const a = loadAi({ channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } }, reply);
    const r = await a.AI.riskCheck({ title: '极速清理大师', pkg: 'com.fast.clean.pro' });
    truthy(r.ok, r.error || '');
    const d = r.data;
    eq(d.verdict, 'suspect');
    eq(d.devRisk, 'watch', '开发者风险要解析出来');
    eq(d.markets, '华为✓ 小米? 苹果✗', '市场短串原样留着');
    eq(d.srcs.length, 3, '只留三条 http(s)，javascript/ftp 都要丢掉');
    truthy(d.srcs[0].indexOf('https://') === 0);
    truthy(d.srcs.some((u) => u.indexOf('http://example.com/a') === 0), 'http 也要留');
    /* 旧模型不给这些字段：空串 / 空数组，不至于让卡片报错。 */
    const b = loadAi({ channel: 'jiuwen', jiuwen: { baseUrl: 'https://ai.example.com', apiKey: 'app-test-1234' } }, '{"verdict":"safe","why":"旧模型"}');
    const r2 = await b.AI.riskCheck({ title: '微信' });
    eq(r2.data.devRisk, '');
    eq(r2.data.markets, '');
    eq(r2.data.srcs.length, 0);
  });

  await test('★ 依据面板：新字段渲染成行，信源只放 http(s) 且新标签打开', () => {
    const panel = read('src/features/important-note.js');
    truthy(panel.indexOf('khin-ai-why-row') >= 0, '依据面板要分行');
    truthy(panel.indexOf("a.rel = 'noopener noreferrer'") >= 0, '外链要 noopener');
    truthy(panel.indexOf("a.target = '_blank'") >= 0, '信源要新标签打开');
    truthy(panel.indexOf('/^https?:\\/\\//i.test(u)') >= 0, '只渲染 http(s) 链接');
    truthy(panel.indexOf('cached.markets') >= 0 && panel.indexOf('cached.srcs') >= 0 && panel.indexOf('cached.devRisk') >= 0, '三个新字段都要用上');
    truthy(panel.indexOf('res.pkg') >= 0 && panel.indexOf('pkg: job.pkg') >= 0, '包名要从卡片一路带到深查请求');
    const copy = read('src/ui/ocr-copy.js');
    ['riskWhyMk', 'riskWhyDev', 'riskWhySrc', 'riskDevNone', 'riskDevWatch', 'riskDevRisky'].forEach((k) => {
      truthy(copy.indexOf(k + ":") >= 0, '要有一条文案 ' + k);
    });
  });
};
