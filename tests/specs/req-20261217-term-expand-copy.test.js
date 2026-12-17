/* tests/specs/req-20261217-term-expand-copy.test.js — 2026-12-17 回归
 * ① #期 是字段级许可：同一关键词下多个抓取字段，只有自己写了 #期 的字段才抽期限；
 * ② 软著 / 电子版权证书核验成功后，对应自动子项默认展开；
 * ③ 「已复制」轻提示时长 0.5 秒。 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const IN = KH.ImportantNote;
  const R = KH.RegVerify;
  const ROOT = path.join(__dirname, '..', '..');
  const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  suite('2.0.23.8 · #期 字段级许可 / 核验成功默认展开 / 复制反馈 0.5 秒');

  await test('★ #期 是字段级：同关键词下一个字段要期限、另一个不要，只有写 #期的字段产出', () => {
    const orig = KH.ImgOcr;
    const text = '授权书\n授权方：南京大耳狗科技有限公司\n授权期限：2024年1月1日至2026年12月31日';
    const a = { ruleId: 'r-f', key: 'r-f|a', state: 'done', src: 'https://demo.kh.local/a.png', label: '授权书', text };
    const b = { ruleId: 'r-f', key: 'r-f|b', state: 'done', src: 'https://demo.kh.local/b.png', label: '推广协议', text };
    KH.ImgOcr = { kvWords: orig.kvWords, items: () => ([a, b]) };
    try {
      const meta = { pinId: 'r-f', imgOcr: true, imgOcrKeyword: '', fetchLabels: '授权书#图#期|推广协议#图' };
      const rows = IN.ocrExtraRows(meta);
      eq(rows.length, 1, '只有带 #期 的授权书字段抽期限，未带 #期 的推广协议不抽');
      eq(rows[0].label, '授权书', '期限行归到写了 #期的字段');
      eq(rows[0].value, '至 2026-12-31');
      const noImgTerm = IN.ocrExtraRows(Object.assign({}, meta, { fetchLabels: '授权书#图|推广协议#图' }));
      eq(noImgTerm.length, 0, '任何字段都没写 #期 ⇒ 一行期限都不产出');
      const standalone = IN.ocrExtraRows(Object.assign({}, meta, { fetchLabels: '授权书#图|授权期限#期' }));
      eq(standalone.length, 1, '独立输出字段「授权期限#期」仍兼容：从授权书抽期限并归到授权期限');
      eq(standalone[0].label, '授权期限');
      eq(standalone[0].value, '至 2026-12-31');
      const secondOnly = IN.ocrExtraRows(Object.assign({}, meta, { fetchLabels: '授权书#图|推广协议#图#期' }));
      eq(secondOnly.length, 1, '换成推广协议字段带 #期，就只从推广协议抽');
      eq(secondOnly[0].label, '推广协议');
      eq(secondOnly[0].value, '至 2026-12-31');
      /* 关键词命中词 #表 同样受字段级许可约束：没有 #期 的字段，连「授权期限#表」也不放行。 */
      KH.ImgOcr = { kvWords: orig.kvWords, items: () => ([a]) };
      const kw = IN.ocrExtraRows(Object.assign({}, meta, { imgOcrKeyword: '授权期限#表|有效期#表', fetchLabels: '推广协议#图' }));
      eq(kw.length, 0, '字段没写 #期，命中词里的期限也不得进表');
      const kwOk = IN.ocrExtraRows(Object.assign({}, meta, { imgOcrKeyword: '授权期限#表|有效期#表', fetchLabels: '授权书#图#期' }));
      eq(kwOk.length, 1, '字段写了 #期，命中词才放行');
      eq(kwOk[0].value, '至 2026-12-31');
    } finally { KH.ImgOcr = orig; }
  });

  await test('★ 核验成功后自动子项默认展开（从核验中进入核验完成时把所属 kh-auto-kids 打开）', async () => {
    const card = H.el('div', { class: 'khin-item' }, []);
    card.innerHTML = '<div class="khin-item-head"><div class="khin-item-tags"></div></div>' +
      '<table class="kh-table-fetch"><tbody><tr><td class="kh-table-label">截图</td><td><img alt="图片">' +
      '<details class="kh-auto-kids"><summary><span class="kh-auto-status" data-kh-reg-state="idle">核验</span></summary>' +
      '<div class="kh-auto-list"><div class="kh-auto-kv" data-kh-kind="reg" data-kh-label="登记号">' +
      '<span class="kh-auto-v">2026SA0129087</span></div></div></details></td></tr></tbody></table>';
    const old = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = (msg, cb) => {
      setTimeout(() => cb({ ok: true, state: 'hit', owners: '南京大耳狗科技有限公司', softwareFullName: '众创指购AI智能解梦分析系统', softwareShortName: '众创指购AI' }), 0);
    };
    try {
      const det = card.querySelector('.kh-auto-kids');
      falsy(det.open, '初始为收起态，只显示「核验」');
      eq(R.decorate(card, { regVerifyAuto: true }), 1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      eq(card.querySelector('.kh-auto-status').getAttribute('data-kh-reg-state'), 'ok', '核验成功');
      truthy(det.open, '核验成功后自动子项默认展开');
      truthy(/st === 'ok' && prevSt !== 'ok'/.test(src('src/features/reg-verify.js')), '只在状态进入 ok 时展开，不把用户之后的手动收起钉死');
    } finally { chrome.runtime.sendMessage = old; }
  });

  await test('★ 「已复制」轻提示时长 0.5 秒（内容值复制与二维码值复制一致）', () => {
    const note = src('src/features/important-note.js');
    const qr = src('src/features/qr-scan.js');
    truthy(/const COPY_TOAST_OK_MS = 500;/.test(note), '内容值复制成功反馈 500ms');
    truthy(/const COPY_TOAST_FAIL_MS = 2200;/.test(note), '失败提示仍为 2200ms，不误伤');
    truthy(/good \? 500 : 2200/.test(qr), '二维码值复制成功反馈 500ms');
    falsy(/good \? 1500/.test(qr), '二维码不再保留 1500ms');
  });
};
