'use strict';
/* 2026-12-28 用户改口径：OCR 预热与登记号自动核验默认开启、可各自独立关闭。
 * 锁住：全新配置默认 true（且加载不偷偷写回降级）；显式 false 保存后读回仍 false；
 * 缺键默认 true；非布尔脏值回默认并记账；关闭时真实 RegVerify.decorate 不发送后台消息。 */
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const C = KH.Config;
  suite('OCR 预热 / 登记号核验默认开启与独立关闭');

  await test('全新配置：两项默认均为 true', () => {
    const cfg = C.normalize({}).config;
    eq(cfg.importantNote.ocrWarm, true, 'ocrWarm 默认开');
    eq(cfg.importantNote.regVerifyAuto, true, 'regVerifyAuto 默认开');
    eq(C.defaults.importantNote.ocrWarm, true);
    eq(C.defaults.importantNote.regVerifyAuto, true);
  });

  await test('旧配置与缺键：存量的 true 保留为 true，不再按授权标记降级', () => {
    const r = C.normalize({ importantNote: { ocrWarm: true, regVerifyAuto: true } });
    eq(r.config.importantNote.ocrWarm, true);
    eq(r.config.importantNote.regVerifyAuto, true);
    eq(r.changed.invalid.indexOf('migrated.autoNetworkOptIn'), -1, '不应再生成降级迁移项');
    const again = C.normalize(r.config);
    eq(again.config.importantNote.regVerifyAuto, true);
    const partial = C.normalize({ importantNote: { ocrWarm: false } }).config;
    eq(partial.importantNote.ocrWarm, false, '只保存了一项 false 时该项保留');
    eq(partial.importantNote.regVerifyAuto, true, '缺失的另一项用默认 true');
  });

  await test('用户显式关闭：false 原样保留、两项互不影响；非布尔脏值回默认 true 并记账', () => {
    const a = C.normalize({ importantNote: { ocrWarm: true, regVerifyAuto: false } }).config;
    eq(a.importantNote.ocrWarm, true);
    eq(a.importantNote.regVerifyAuto, false, '用户关掉自动核验必须保留');
    const b = C.normalize({ importantNote: { ocrWarm: false, regVerifyAuto: true } }).config;
    eq(b.importantNote.ocrWarm, false, '用户关掉预热必须保留');
    eq(b.importantNote.regVerifyAuto, true);
    const dirty = C.normalize({ importantNote: { ocrWarm: 'false', regVerifyAuto: 0 } });
    eq(dirty.config.importantNote.ocrWarm, true, '字符串不是合法布尔，回到默认开');
    eq(dirty.config.importantNote.regVerifyAuto, true, '数字不是合法布尔，回到默认开');
    truthy(dirty.changed.invalid.indexOf('importantNote.ocrWarm') >= 0);
    truthy(dirty.changed.invalid.indexOf('importantNote.regVerifyAuto') >= 0);
  });

  await test('真实 Config.load：首次默认开不产生降级写回；显式关闭保存后重新读取仍为关', async () => {
    const makeStore = (seed) => {
      const raw = JSON.parse(JSON.stringify(seed || {}));
      let writes = 0;
      return {
        writes: () => writes,
        raw,
        async get() { return JSON.parse(JSON.stringify(raw)); },
        async set(patch) { writes++; Object.assign(raw, JSON.parse(JSON.stringify(patch))); }
      };
    };
    const fresh = makeStore({});
    const loaded = await C.load(fresh);
    eq(loaded.config.importantNote.ocrWarm, true);
    eq(loaded.config.importantNote.regVerifyAuto, true);
    eq(fresh.writes(), 0, '默认开不需要迁移标记，也不应为了默认值写盘');

    const saved = makeStore({ importantNote: { ocrWarm: false, regVerifyAuto: false } });
    const off = await C.load(saved);
    eq(off.config.importantNote.ocrWarm, false, '显式关闭的预热读回仍关');
    eq(off.config.importantNote.regVerifyAuto, false, '显式关闭的核验读回仍关');
    eq(saved.writes(), 0, '读取不得把用户显式 false 改回 true');
  });

  await test('设置页存在两项独立开关与披露；options.js 读 === true 并保存到 importantNote', () => {
    const root = path.resolve(__dirname, '../..');
    const html = fs.readFileSync(path.join(root, 'options/options.html'), 'utf8');
    const js = fs.readFileSync(path.join(root, 'options/options.js'), 'utf8');
    truthy(/id="pf-ocrWarm"/.test(html), '缺少 OCR 预热 checkbox');
    truthy(/id="pf-regVerifyAuto"/.test(html), '缺少登记号自动核验 checkbox');
    truthy(/默认开启/.test(html) && /第三方版权监测站点/.test(html) && /明文 HTTP/.test(html), '需明示默认开、外发对象与当前明文 HTTP');
    truthy(!/升级后默认关闭/.test(html), '不得残留旧默认关文案');
    truthy(/\$\('pf-ocrWarm'\)\.checked = \(cfg\.importantNote \|\| \{\}\)\.ocrWarm === true/.test(js));
    truthy(/\$\('pf-regVerifyAuto'\)\.checked = \(cfg\.importantNote \|\| \{\}\)\.regVerifyAuto === true/.test(js));
    truthy(/saveNested\(\{ importantNote: \{ ocrWarm: \$\('pf-ocrWarm'\)\.checked === true \} \}\)/.test(js));
    truthy(/saveNested\(\{ importantNote: \{ regVerifyAuto: \$\('pf-regVerifyAuto'\)\.checked === true \} \}\)/.test(js));
  });

  await test('行为：regVerifyAuto 缺省 / true 自动发一次；显式 false 不发送任何后台消息', async () => {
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
      eq(calls.length, 1, '显式 true 自动查首条');
      eq(calls[0].type, 'kh:reg:verify');

      const byDefault = make();
      R.decorate(byDefault, {});
      await new Promise((resolve) => setTimeout(resolve, 50));
      eq(calls.length, 2, '未显式设置时默认自动查首条');
      eq(calls[1].type, 'kh:reg:verify');
    } finally {
      chrome.runtime.sendMessage = old;
    }
  });
};
