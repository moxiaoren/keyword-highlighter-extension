'use strict';
/* T-03 · 真实模型 OCR → 自动抽字段 → 来源字段子项 → 保存重开。
 *
 * 这里刻意不 mock OCR 回执：先用真实 PP-OCR 对仓库里的三张原始截图跑一遍，
 * 页面里只放普通表格和图片，规则由真实 options 页写进 chrome.storage.local。
 * 断言只读产品渲染出的 shadow DOM 与 storage，不调用内部 rowsFor 人为造结果。
 * （纯输入边界见单测 tests/specs/ocr-auto.test.js 的三份真实回执黄金输入。）
 */

const fs = require('fs');
const path = require('path');
const { group, test, eq, truthy, includes, shot } = require('./t');
const { CONFIG } = require('./test-config');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let modelsReady = false;

const BASE_RULE = {
  note: '', groupId: null, enabled: true, caseSensitive: false, wholeWord: false, useRegex: false,
  bgColor: '', textColor: '', impNoteUseHlColor: false, imgSize: '',
  cellVerifyEnabled: false, cellVerify: '', comboAxis: 'lr',
  cellVerifyMatchMode: 'include', cellVerifyCaseSensitive: false, cellVerifyUseRegex: false,
  imgOcr: true, imgOcrMax: 4, imgOcrKeyword: '有限公司', imgOcrNeed: '',
  noteDefaultCollapsed: false
};
const KW_APP = Object.assign({}, BASE_RULE, {
  id: 'kT03App', text: 'OCR样机APP', important: true,
  importantNote: 'T-03 真实 APP 证书与授权书',
  /* 授权书上的授权方与证书自动识别出的著作权人做 #比，锁住真实渲染链路的嵌套证书基准。 */
  fetchLabels: '软件全名|截图#图|授权方|授权书#图|授权期限#期|著作权人#比=授权方',
  fetchEnabled: true
});
const KW_SOFT = Object.assign({}, BASE_RULE, {
  id: 'kT03Soft', text: 'OCR样机软著', important: true,
  importantNote: 'T-03 真实软著证书',
  fetchLabels: '软件全名|截图#图',
  fetchEnabled: true
});

const cfgFor = (kw) => Object.assign({}, CONFIG, { keywords: [kw] });

async function primeModels(api) {
  if (modelsReady) return;
  const page = await api.extensionPage('options/options.html');
  const files = await page.evaluate(async () => {
    const send = (m) => new Promise((r) => chrome.runtime.sendMessage(m, (x) => { void chrome.runtime.lastError; r(x); }));
    const slots = [
      ['detection', 'PP-OCRv6_tiny_det.onnx'],
      ['recognition', 'PP-OCRv6_tiny_rec.onnx'],
      ['dictionary', 'ppocrv6_tiny_dict.txt']
    ];
    const out = [];
    for (const pair of slots) {
      const buf = await (await fetch(chrome.runtime.getURL('release/models/' + pair[1]))).arrayBuffer();
      const u8 = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      const r = await send({ type: 'kh:ocr:modelImport', slot: pair[0], base64: btoa(bin), name: pair[1] });
      out.push({ slot: pair[0], file: pair[1], bytes: r && r.bytes, official: r && r.official, err: r && r.error });
    }
    return out;
  });
  await page.close();
  for (const f of files) truthy(f.bytes && f.official !== false, '真实模型播种失败：' + JSON.stringify(f));
  modelsReady = true;
}

async function readPanel(page) {
  return page.evaluate(() => {
    const host = document.getElementById('kh-important-note-host');
    const sr = host && host.shadowRoot;
    if (!sr) return { host: false, cards: [], kvs: [] };
    const cards = Array.from(sr.querySelectorAll('.khin-item'));
    const kvs = [];
    const rows = [];
    for (const card of cards) {
      const table = card.querySelector('table.kh-table-fetch');
      if (!table) continue;
      for (const tr of table.querySelectorAll('tr')) {
        const lab = tr.querySelector(':scope > td.kh-table-label');
        if (!lab) continue;
        const vtd = Array.from(tr.children).find((td) => td !== lab);
        rows.push({ label: String(lab.textContent || '').trim(), value: String((vtd && vtd.textContent) || '').replace(/\s+/g, ' ').trim(), verdict: tr.getAttribute('data-kh-verdict') || '' });
      }
      for (const kv of table.querySelectorAll('.kh-auto-kv')) {
        const det = kv.closest('details.kh-auto-kids');
        const td = det && det.closest('td');
        const srcRow = td && td.closest('tr');
        const lab = srcRow && srcRow.querySelector(':scope > td.kh-table-label');
        const k = kv.querySelector('.kh-auto-k');
          const v = kv.querySelector('.kh-auto-v');
          /* 值节点末尾可能挂着同级的“核验”按钮；读数据值时必须只取原始值，不把动作文案当 OCR 文本。 */
          const clean = v ? v.cloneNode(true) : null;
          if (clean) clean.querySelectorAll('.khin-reg-flag,button').forEach((el) => el.remove());
          kvs.push({
            label: (k && k.textContent) || '', value: clean ? clean.textContent.trim() : '',
            sourceField: (lab && lab.textContent) || '', verdict: kv.getAttribute('data-kh-verdict') || ''
          });
      }
    }
    return {
      host: true, cards: cards.length, kvs,
      rows, html: cards.map((c) => c.innerHTML).join('\n').slice(0, 5000)
    };
  });
}

async function waitPanel(api, page, minKv, timeout) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < (timeout || 150000)) {
    const inflight = await api.sw.evaluate(() => {
      const d = (self.OcrHost && self.OcrHost._debug) ? self.OcrHost._debug() : null;
      return d ? (d.imageJobs || 0) : -1;
    }).catch(() => -1);
    last = await readPanel(page);
    if (last.kvs.length >= minKv && inflight === 0) {
      await delay(500);
      const settled = await readPanel(page);
      if (settled.kvs.length >= minKv) return settled;
    }
    await delay(400);
  }
  throw new Error('等待真实 OCR 自动子项超时；最近画面：' + JSON.stringify(last));
}

async function cfgFromStorage(api) {
  const p = await api.extensionPage('options/options.html');
  try {
    return await p.evaluate(() => new Promise((resolve) => chrome.storage.local.get(null, resolve)));
  } finally { await p.close(); }
}

module.exports = async function runOcrAuto(ctx) {
  const { api, origin } = ctx;
  await group('T-03 真实 OCR 自动抽取：真实模型 → 来源子项 → 保存重开', { aspects: ['fetch', 'hit', 'interact'] });

  try {
    await primeModels(api);
  } catch (err) {
    await test('★ T-03 真实 PP-OCR 模型就绪', () => { throw err; });
    return;
  }

  await test('★ T-03 真实 APP 证书 / 授权书：自动识别挂在来源字段下，重开仍一致', async () => {
    await api.setConfig(cfgFor(KW_APP));
    const page = await api.context.newPage();
    let after = null;
    let stored = null;
    try {
      await page.goto(origin + '/ocr-auto.html', { waitUntil: 'load' });
      const snap = await waitPanel(api, page, 3);
      await shot(page, 'audit-t03-app');
      const kv = snap.kvs;
      const owner = kv.find((x) => x.label === '著作权人');
      const reg = kv.find((x) => x.label === '登记号');
      const term = kv.find((x) => x.label === '授权期限');
      truthy(owner && reg && term, '真实 APP 证书应自动产出著作权人/登记号，授权书产出期限；实际 ' + JSON.stringify(kv));
      eq(owner.value, '南京大耳狗科技有限公司', 'APP 证书著作权人读自真实 OCR');
      eq(reg.value, '2026SA0129087', 'APP 证书认证号读自真实 OCR');
      eq(owner.sourceField, '截图', '著作权人挂在证书图所在字段下');
      eq(reg.sourceField, '截图', '登记号挂在证书图所在字段下');
      eq(term.value, '至 2028-08-31', '授权期限统一终期格式');
      eq(term.sourceField, '授权书', '授权期限挂在授权书字段下，不被平铺为顶层');
      truthy(!snap.rows.some((r) => /^(著作权人|登记号|授权期限)$/.test(r.label)), '顶层字段不出现自动子项同名行：' + JSON.stringify(snap.rows));
      /* 配了 #期 的授权期限也按来源归档：顶层只剩来源三行，期限只在授权书子项里，
       * 不把同一原始值再平铺一份到顶层。 */
      eq(JSON.stringify(snap.rows.map((r) => r.label)), JSON.stringify(['软件全名', '截图', '授权方', '授权书']), '顶层只保留原始来源字段；实际 ' + JSON.stringify(snap.rows));
      const ownerKv = snap.kvs.find((x) => x.label === '著作权人');
      eq(ownerKv && ownerKv.verdict, 'same', '授权方与证书自动子项的著作权人一致，结论 ' + (ownerKv && ownerKv.verdict));
      const party = snap.rows.find((r) => r.label === '授权方');
      eq(party && party.verdict, 'same', '授权方行与证书自动子项的基准一致：' + JSON.stringify(party));
      stored = await cfgFromStorage(api);
      eq(stored.keywords && stored.keywords[0] && stored.keywords[0].fetchLabels, KW_APP.fetchLabels, '配置保存进 chrome.storage.local');
      eq(stored.keywords[0].text, KW_APP.text);
      await page.close();
      const again = await api.context.newPage();
      try {
        await again.goto(origin + '/ocr-auto.html', { waitUntil: 'load' });
        after = await waitPanel(api, again, 3);
        const compact = (s) => s.kvs.map((x) => [x.sourceField, x.label, x.value].join('=')).sort().join('|');
        eq(compact(after), compact(snap), '关闭重开后从已存配置重新识别，显示结果一致');
        truthy(stored.keywords[0].id === 'kT03App', 'storage 中仍是保存的规则');
      } finally { await again.close().catch(() => {}); }
    } finally {
      await page.close().catch(() => {});
      await api.setConfig(CONFIG).catch(() => {});
    }
  });

  await test('★ T-03 真实软著证书：真实模型 OCR 自动抽出著作权人与登记号并归属截图', async () => {
    await api.setConfig(cfgFor(KW_SOFT));
    const page = await api.context.newPage();
    try {
      await page.goto(origin + '/ocr-auto.html', { waitUntil: 'load' });
      const snap = await waitPanel(api, page, 2);
      await shot(page, 'audit-t03-soft');
      const owner = snap.kvs.find((x) => x.label === '著作权人');
      const reg = snap.kvs.find((x) => x.label === '登记号');
      truthy(owner && reg, '真实软著证书应自动产出两行；实际 ' + JSON.stringify(snap.kvs));
      eq(owner.value, '厦门众创指购科技股份有限公司');
      eq(reg.value, '2025SR1291477');
      eq(owner.sourceField, '截图');
      eq(reg.sourceField, '截图');
      eq(snap.kvs.length, 2, '软著证书只产主体与登记号');
      truthy(!snap.kvs.some((x) => x.label === '授权期限'), '未配 #期 时真实软著自动行里不出现期限');
    } finally {
      await page.close().catch(() => {});
      await api.setConfig(CONFIG).catch(() => {});
    }
  });
};
