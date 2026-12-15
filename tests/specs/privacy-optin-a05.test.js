'use strict';
/* A-05：本机预热与登记号自动外发必须显式 opt-in。
 * 锁住：默认关、旧版本存下的 true 无授权标记时迁移为关、显式打开后持久化保留、
 * 关闭时真实 RegVerify.decorate 不发送任何后台消息（手动按钮仍由其它回归覆盖）。 */
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const C = KH.Config;
  suite('A-05 · OCR 预热 / 登记号核验默认关与授权迁移');

  await test('全新配置：两项默认均为 false，不自动预热、不自动外发', () => {
    const cfg = C.normalize({}).config;
    eq(cfg.importantNote.ocrWarm, false, 'ocrWarm 默认关');
    eq(cfg.importantNote.regVerifyAuto, false, 'regVerifyAuto 默认关');
    eq(C.defaults.importantNote.ocrWarm, false);
    eq(C.defaults.importantNote.regVerifyAuto, false);
  });

  await test('升级路径：旧版本存下 true 但没有授权标记 → 迁移为关，并记入迁移标记', () => {
    const r = C.normalize({ importantNote: { ocrWarm: true, regVerifyAuto: true } });
    eq(r.config.importantNote.ocrWarm, false, '历史默认值不算授权');
    eq(r.config.importantNote.regVerifyAuto, false, '不得自动外发登记号');
    eq(r.config.migrated.autoNetworkOptIn, true, '迁移完成标记要落盘，避免后续每次误降');
    truthy(r.changed.invalid.indexOf('migrated.autoNetworkOptIn') >= 0, '要报告迁移项');
    const again = C.normalize(r.config);
    eq(again.config.importantNote.regVerifyAuto, false);
    eq(again.changed.invalid.indexOf('migrated.autoNetworkOptIn'), -1, '迁移后再次归一必须幂等');
  });

  await test('用户显式打开：带授权标记的 true 保留；另一项保持 false；改回 false 也保留', () => {
    const base = { migrated: { autoNetworkOptIn: true }, importantNote: { ocrWarm: true, regVerifyAuto: false } };
    const a = C.normalize(base).config;
    eq(a.importantNote.ocrWarm, true, '显式开启后不得被迁移吞掉');
    eq(a.importantNote.regVerifyAuto, false);
    const b = C.normalize({ migrated: { autoNetworkOptIn: true }, importantNote: { ocrWarm: false, regVerifyAuto: true } }).config;
    eq(b.importantNote.ocrWarm, false, '用户关掉预热必须保留');
    eq(b.importantNote.regVerifyAuto, true, '用户显式打开自动核验应保留');
  });

  await test('设置页存在两项独立开关与披露；options.js 读 === true 并保存到 importantNote', () => {
    const root = path.resolve(__dirname, '../..');
    const html = fs.readFileSync(path.join(root, 'options/options.html'), 'utf8');
    const js = fs.readFileSync(path.join(root, 'options/options.js'), 'utf8');
    truthy(/id="pf-ocrWarm"/.test(html), '缺少 OCR 预热 checkbox');
    truthy(/id="pf-regVerifyAuto"/.test(html), '缺少登记号自动核验 checkbox');
    truthy(/默认关闭/.test(html) && /第三方版权监测站点/.test(html) && /明文 HTTP/.test(html), '需明示默认关、外发对象与当前明文 HTTP');
    truthy(/\$\('pf-ocrWarm'\)\.checked = \(cfg\.importantNote \|\| \{\}\)\.ocrWarm === true/.test(js));
    truthy(/\$\('pf-regVerifyAuto'\)\.checked = \(cfg\.importantNote \|\| \{\}\)\.regVerifyAuto === true/.test(js));
    truthy(/saveNested\(\{ importantNote: \{ ocrWarm: \$\('pf-ocrWarm'\)\.checked === true \} \}\)/.test(js));
    truthy(/saveNested\(\{ importantNote: \{ regVerifyAuto: \$\('pf-regVerifyAuto'\)\.checked === true \} \}\)/.test(js));
  });

  await test('行为：regVerifyAuto:false 时真实装饰器不发送任何后台消息；true 才发送', async () => {
    const R = KH.RegVerify;
    const make = () => {
      const card = H.el('div', { class: 'khin-item' }, []);
      card.innerHTML = '<table class="kh-table-fetch"><tbody><tr><td class="kh-table-label">登记号</td>' +
        '<td><span class="kh-val-box">2025SA0239675</span></td></tr></tbody></table>';
      return card;
    };
    const old = chrome.runtime.sendMessage;
    const calls = [];
    chrome.runtime.sendMessage = (msg, cb) => {
      calls.push(msg);
      setTimeout(() => cb && cb({ ok: false, state: 'nologin' }), 0);
    };
    try {
      const off = make();
      R.decorate(off, { regVerifyAuto: false });
      await new Promise((resolve) => setTimeout(resolve, 50));
      eq(calls.length, 0, '关闭自动核验后不得发送任何 kh:reg:verify');
      truthy(off.querySelector('.khin-reg-flag'), '仍要显示手动核验入口');

      const on = make();
      R.decorate(on, { regVerifyAuto: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      eq(calls.length, 1, '显式开启后仍按原行为自动查首条');
      eq(calls[0].type, 'kh:reg:verify');
    } finally {
      chrome.runtime.sendMessage = old;
    }
  });
};
