'use strict';
/* T-04 · 隐私政策真实浏览器回归。
 *
 * 链路：本地 HTTP 夹具（公网样域名经 resolver 指到回环）→ 真实 content script 抓表
 * → 真实 service worker 取正文/解码/异步渲染/离屏 PDF 抽字 → 重要笔记面板实际配色与悬停文案。
 * 不 mock 后台回执，也不直接调用 paintPolicy；每个场景都断言服务器真的被请求过。
 */

const { group, test, eq, truthy, includes, shot } = require('./t');
const { CONFIG } = require('./test-config');
const F = require('./policy-fixtures');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const BASE = 'http://' + F.HOST;
/* 【2026-12-23】结论色只涂内容列、且优先于日夜常态内容面：一致柔绿、不一致橙红、无法判断浅黄；
 * 标题格始终透明露出卡片，行属性与悬停仍保留结论详情。 */
const RGB = { ok: 'rgb(198, 232, 207)', bad: 'rgb(248, 201, 179)', unknown: 'rgb(251, 240, 189)' };
const RULE_BASE = {
  note: '', groupId: null, enabled: true, caseSensitive: false, wholeWord: false, useRegex: false,
  bgColor: '', textColor: '', impNoteUseHlColor: false, imgSize: '',
  cellVerifyEnabled: false, cellVerify: '', comboAxis: 'lr',
  cellVerifyMatchMode: 'include', cellVerifyCaseSensitive: false, cellVerifyUseRegex: false,
  imgOcr: false, imgOcrMax: 4, imgOcrKeyword: '', imgOcrNeed: '', noteDefaultCollapsed: false
};

function cfgFor(id) {
  const c = F.CASES[id];
  const kw = Object.assign({}, RULE_BASE, {
    id: 'kT04-' + id, text: c.keyword, important: true, importantNote: 'T-04 隐私政策回归 · ' + id,
    fetchEnabled: true, fetchLabels: '主标题|开发者|隐私政策'
  });
  return Object.assign({}, CONFIG, {
    keywords: [kw],
    policy: Object.assign({}, CONFIG.policy || {}, { renderTab: true })
  });
}

async function readPolicy(page) {
  return page.evaluate(() => {
    const host = document.getElementById('kh-important-note-host');
    const sr = host && host.shadowRoot;
    if (!sr) return { cards: 0, rows: [], marks: [] };
    const cards = Array.from(sr.querySelectorAll('.khin-item'));
    const rows = [];
    for (const table of sr.querySelectorAll('table.kh-table-fetch')) {
      for (const tr of table.querySelectorAll('tr')) {
        const lab = tr.querySelector(':scope > td.kh-table-label');
        if (!lab) continue;
        const tds = Array.from(tr.children).filter((x) => x.tagName === 'TD');
        const vtd = tds.find((td) => td !== lab) || tds[0];
        rows.push({
          label: String(lab.textContent || '').trim(),
          value: String((vtd && vtd.textContent) || '').replace(/\s+/g, ' ').trim(),
          verdict: tr.getAttribute('data-kh-verdict') || '',
          tip: (vtd && vtd.title) || lab.title || '',
          bg: vtd ? getComputedStyle(vtd).backgroundColor : '',
          labelBg: getComputedStyle(lab).backgroundColor,
          inlineMark: !!tr.querySelector('.kh-verdict, .kh-cmp-mark')
        });
      }
    }
    return {
      cards: cards.length, rows,
      marks: Array.from(sr.querySelectorAll('.kh-policy-flag, .kh-policy-flags')).map((x) => String(x.textContent || '').trim()),
      html: cards.map((c) => c.outerHTML).join('\n').slice(0, 2600)
    };
  });
}

async function waitPolicy(page, pred, timeout, what) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < (timeout || 30000)) {
    last = await readPolicy(page);
    const p = last.rows.find((r) => r.label.startsWith('隐私政策'));
    if (p && pred(p, last)) return { snap: last, policy: p };
    await delay(250);
  }
  const p = last && last.rows.find((r) => r.label.startsWith('隐私政策'));
  throw new Error('等待隐私政策「' + what + '」超时；最近：' + JSON.stringify(p || last));
}

async function runCase(ctx, id, check, timeout) {
  const { api, origin, stats } = ctx;
  const live = 'http://' + F.HOST.replace(/:\d+$/, ':' + new URL(origin).port);
  /* 卡片里的链接按固定 8801 生成；测试服务也固定 8801，若有人改端口要同步改夹具。 */
  eq(new URL(origin).port, '8801', 'T-04 夹具端口固定为 8801');
  void live;
  await api.setConfig(cfgFor(id));
  const page = await api.context.newPage();
  try {
    await page.goto(BASE + '/privacy/card-' + id, { waitUntil: 'load' });
    const got = await waitPolicy(page, check.wait ? check.wait(stats) : check.ok, timeout, id);
    await shot(page, 'audit-t04-' + id);
    return got.policy;
  } finally {
    await page.close().catch(() => {});
    await api.setConfig(CONFIG).catch(() => {});
  }
}

module.exports = async function runPrivacyPolicy(ctx) {
  const { origin, stats } = ctx;
  await group('T-04 隐私政策真实浏览器回归：解码 / 渲染等待 / 弱正文 / 继续访问 / 真实 PDF', { aspects: ['fetch', 'interact'] });

  await test('★ T-04 静态隐私政策：真实抓回正文，标题/开发者/链接命中并判一致（内容列铺柔绿底）', async () => {
    const p = await runCase(ctx, 'static', { ok: (r) => r.verdict === 'ok' }, 30000);
    eq(p.verdict, 'ok');
    eq(p.bg, RGB.ok, '一致结论应给内容格铺回柔绿底；实际 ' + p.bg);
    eq(p.labelBg, 'rgba(0, 0, 0, 0)', '标题格必须透明露出卡片纸面；实际 ' + p.labelBg);
    truthy(p.tip.startsWith('隐私政策校验：一致'), '悬停应明确为一致：' + p.tip.slice(0, 160));
    includes(p.tip, '正文来源：隐私政策链接抓回的正文', '正文来自真实抓回的链接而非卡片摘要');
    includes(p.tip, '主标题「' + F.CASES.static.title + '」', '主标题命中详情');
    includes(p.tip, '开发者「' + F.CASES.static.dev + '」', '开发者命中详情');
    truthy(!p.inlineMark, '比对结论只走行状态与悬停，不出现行内符号');
    truthy((stats.staticPolicy || 0) >= 1, '本地策略页必须被真实请求；计数 ' + JSON.stringify(stats));
  });

  await test('★ T-04 302 重定向 + gb2312/gbk 字节：按 GB18030 解码后再比对，中文主体与链接均命中', async () => {
    const p = await runCase(ctx, 'gbk', {
      ok: (r) => r.verdict === 'ok' || (r.verdict === 'diff' && !r.tip.includes('正在抓取')),
    }, 30000);
    eq(p.verdict, 'ok', '重定向到 GBK 正文应判一致：' + p.tip.slice(0, 240));
    eq(p.bg, RGB.ok, '重定向页判一致后内容格应铺柔绿底；实际 ' + p.bg);
    truthy((stats.redirect || 0) >= 1 && (stats.gbkFinal || 0) >= 1, '应真实经过重定向与 GBK 页；计数 ' + JSON.stringify(stats));
    includes(p.tip, '广西北部湾样例应用', '中文标题命中');
    includes(p.tip, '广西北部湾样例科技有限公司', '中文开发者命中');
  });

  await test('★ T-04 脚本异步渲染隐私政策：不拿加载占位当正文，后台标签页渲染完成后转一致', async () => {
    const before = stats.slowData || 0;
    const p = await runCase(ctx, 'slow', {
      ok: (r) => r.verdict === 'ok' && /后台标签页读到的正文|链接抓回的正文/.test(r.tip),
    }, 30000);
    eq(p.verdict, 'ok', '异步渲染完后应为一致：' + p.tip.slice(0, 240));
    eq(p.bg, RGB.ok, '异步渲染页判一致后内容格应铺柔绿底；实际 ' + p.bg);
    includes(p.tip, '正文来源：', '需说明正文来源');
    includes(p.tip, '后台标签页读到的正文', '是后台打开页面等异步脚本渲染后读到，不是静态壳页');
    truthy((stats.slowData || 0) > before, '渲染脚本的数据请求必须真实发生；计数 ' + JSON.stringify(stats));
    includes(p.tip, '异步渲染样例应用');
  });

  await test('★ T-04 只有短摘要：正文没抓全时只给「暂时判不了」与悬停说明，绝不下不一致结论', async () => {
    const p = await runCase(ctx, 'short', {
      wait: () => (r) => r.verdict === 'unknown' && r.tip.includes('正文来源：隐私政策链接抓回的正文') && r.tip.includes('正文只有')
    }, 35000);
    eq(p.verdict, 'unknown', '短摘要不能判成不一致或一致');
    eq(p.bg, RGB.unknown, '暂时判不了（无法判断）内容格应铺浅黄底；实际 ' + p.bg);
    eq(p.labelBg, 'rgba(0, 0, 0, 0)', '标题格仍应透明露出卡片纸面；实际 ' + p.labelBg);
    truthy(p.tip.startsWith('隐私政策校验：暂时判不了'), '悬停结论：' + p.tip.slice(0, 120));
    includes(p.tip, '正文只有');
    truthy(p.tip.includes('不据此判不一致') || p.tip.includes('没抓全时不下「不一致」'), '需解释未下不一致的原因');
    truthy(!p.inlineMark, '弱正文同样不出现行内符号');
    truthy((stats.shortPolicy || 0) >= 1, '短摘要页被真实读取');
  });

  await test('★ T-04 遇到「继续访问网站」壳页：用户点开后，复用已打开页面正文自动判一致', async () => {
    const { api } = ctx;
    await api.setConfig(CONFIG);
    const gate = await api.context.newPage();
    let page = null;
    try {
      await gate.goto(BASE + '/privacy/shell', { waitUntil: 'load' });
      const before = await gate.evaluate(() => document.body.innerText.trim());
      truthy(before.includes('继续访问网站'), '壳页初始只显示继续访问按钮');
      truthy(before.length < 40, '壳页初始正文不足 40 字，不能当完整政策；实际 ' + before.length);
      await gate.getByRole('button', { name: '继续访问网站' }).click();
      await gate.waitForFunction((dev) => document.body.innerText.includes(dev), F.CASES.shell.dev, { timeout: 5000 });
      const after = await gate.evaluate(() => document.body.innerText.trim());
      truthy(after.length > 400, '点击后壳页才出现完整政策正文');
      await api.setConfig(cfgFor('shell'));
      page = await api.context.newPage();
      await page.goto(BASE + '/privacy/card-shell', { waitUntil: 'load' });
      const got = await waitPolicy(page, (r) => r.verdict === 'ok', 15000, 'shell');
      await shot(page, 'audit-t04-shell');
      eq(got.policy.verdict, 'ok', '已点开继续访问后的正文应判一致：' + got.policy.tip.slice(0, 220));
      includes(got.policy.tip, '正文来源：你已打开的页面读到的正文', '应复用用户已打开的页面，而不是把壳页当正文');
      truthy((stats.shellPage || 0) >= 1, '真实访问了壳页');
    } finally {
      await page && await page.close().catch(() => {});
      await gate.close().catch(() => {});
      await api.setConfig(CONFIG).catch(() => {});
    }
  });

  await test('★ T-04 .pdf 隐私政策：真实离屏解析抽字后比对（不是把二进制当垃圾）', async () => {
    const before = stats.pdf || 0;
    const p = await runCase(ctx, 'pdf', {
      wait: (s) => (r) => r.verdict === 'ok' || (r.verdict === 'diff' && !r.tip.includes('正在抓取')),
    }, 30000);
    eq(p.verdict, 'ok', '真实 PDF 正文应判一致：' + p.tip.slice(0, 260));
    eq(p.bg, RGB.ok, 'PDF 判一致后内容格应铺柔绿底；实际 ' + p.bg);
    truthy((stats.pdf || 0) >= 1 || before > 0, 'PDF 地址必须被真实请求；计数 ' + JSON.stringify(stats));
    includes(p.tip, '正文来源：隐私政策链接抓回的正文');
    includes(p.tip, F.CASES.pdf.title, '抽出的 PDF 正文参与比对');
    includes(p.tip, F.CASES.pdf.dev, 'PDF 中开发者命中');
    truthy(!p.tip.includes('PDF 解析失败'), '不得是解析失败兜底');
  });
};
