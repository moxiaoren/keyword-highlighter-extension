/* tests/specs/reg-verify.test.js — 登记号核验（2.0.22.7 · 用户 m06574 / m06795）
 * ----------------------------------------------------------------------------
 * 用户口径：卡片里出现登记号 → 自动查第一条；同卡多条给手动「核验」按钮（点了才扣配额）；
 * 只走综合查询一路（不许出现证书编号 / verifySingle）。
 * 这里锁四件事：
 *   ① 编号识别：SR / SA 两种形状、从一段文字里抠、证书号不算；
 *   ② 缓存：合并保 pending、hit 30 天 / miss 7 天、nologin 与 error 不写；
 *   ③ 比对：全角括号/空格/大小写、多主体集合比、缺一方要有不同结论；
 *   ④ 接线：单通道、自动只查第一条、无站点标签才开、关之前看 active。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const R = KH.RegVerify;
  const rv = read('src/features/reg-verify.js');
  const sw = read('background/service-worker.js');
  const note = read('src/features/important-note.js');

  suite('登记号核验 · 编号 / 缓存 / 比对 / 接线（2.0.22.7 · m06574）');

  await test('★ 编号识别：SR / SA 两种形状，杂字符先剥掉，证书号不进这条路', () => {
    eq(R.kindOf('2026SR0635345'), 'sr');
    eq(R.kindOf(' 2026sr0635345 '), 'sr');
    eq(R.kindOf('2026SA0129087'), 'sa');
    eq(R.kindOf('2022SA0000002'), 'sa', '站点示例位也是合法形状（查不到由站点回 204）');
    eq(R.kindOf('91320191MAE7941B5X'), '', '统一社会信用代码不许被当编号');
    eq(R.kindOf('电子认证第R20260000129298号'), '');
    eq(R.kindOf('2019SR1'), '', '位数不够不算');
    const nums = R.findNums('登记号：2026SR0635345（2026-06-01） 认证号 2026SA0129087');
    eq(nums.join(','), '2026SR0635345,2026SA0129087');
    eq(R.findNums('2026SR0635345 再写一遍 2026SR0635345').length, 1, '同号只留一条');
    eq(R.findNums('证书号：软著认000535982号').length, 0, '证书号不是登记号');
  });

  await test('★ 缓存合并：同键取 at 新的、不改入参、读盘期间刚写的 pending 不被整表盖掉', () => {
    const mem = { A: { at: 5, state: 'hit' }, B: { at: 9, state: 'miss' } };
    const disk = { A: { at: 7, state: 'miss' }, C: { at: 1, state: 'hit' } };
    const out = R.mergeStore(mem, disk);
    eq(out.A.at, 7, '磁盘更新的胜出');
    eq(out.B.at, 9, '内存更新的留着');
    eq(out.C.at, 1, '磁盘独有的要合进来');
    eq(mem.A.at, 5, '不许改入参');
    eq(Object.keys(R.mergeStore(null, null)).length, 0, '空进空出');
  });

  await test('★ 缓存有效期：hit 30 天、miss 7 天，nologin / error 根本不写', () => {
    const now = Date.now();
    truthy(R.isFresh({ at: now - 29 * 864e5, state: 'hit' }, now));
    falsy(R.isFresh({ at: now - 31 * 864e5, state: 'hit' }, now));
    truthy(R.isFresh({ at: now - 6 * 864e5, state: 'miss' }, now));
    falsy(R.isFresh({ at: now - 8 * 864e5, state: 'miss' }, now));
    falsy(R.isFresh(null, now));
    truthy(R.cacheable('hit'));
    truthy(R.cacheable('miss'));
    falsy(R.cacheable('nologin'), '掉线一次不许把「未查明」钉住 7 天');
    falsy(R.cacheable('error'));
  });

  await test('★ 著作权人比对：全角括号/空格/大小写、多主体按集合比', () => {
    eq(R.normOwner(' 吉林省边疆新电商科技有限公司 '), '吉林省边疆新电商科技有限公司');
    eq(R.normOwner('Acme（HK） LTD'), 'acme(hk)ltd');
    const same = R.compareOwners('A公司、B公司', 'B公司 / A公司');
    eq(same.state, 'same');
    const diff = R.compareOwners('A公司', 'B公司');
    eq(diff.state, 'diff');
    eq(diff.miss.length, 1);
    eq(diff.extra.length, 1);
    eq(R.compareOwners('A公司', '').state, 'ours-empty', '卡片没那行 ≠ 不一致');
    eq(R.compareOwners('', 'A公司').state, 'unknown', '官方没主体就比不了');
  });

  await test('★ 徽标结论：命中即 ok，不再拿官方著作权人与 OCR 卡片值比对', () => {
    eq(R.verdictOf({ state: 'hit', owners: 'A公司' }).state, 'ok');
    eq(R.verdictOf({ state: 'hit', owners: 'A公司' }).state, 'ok', 'OCR 值不参与结论');
    eq(R.verdictOf({ state: 'miss' }, 'A公司').state, 'miss');
    eq(R.verdictOf({ state: 'nologin' }, 'A公司').state, 'nologin');
    eq(R.verdictOf({ state: 'error' }, 'A公司').state, 'unknown');
    eq(R.verdictOf(null, 'A公司').state, 'unknown');
  });

  await test('★ 原始值读取：卡片里追加的「✓ 一致」等徽标绝不进入著作权人', () => {
    const card = H.el('div', {}, []);
    card.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td>著作权人</td><td><div class="kh-val-box" data-khfull="河北广播电视台">河北广播电视台</div><button class="khin-reg-flag">✓ 一致</button></td></tr>' +
      '</tbody></table>';
    const td = card.querySelectorAll('td')[1];
    eq(R.cellText(td), '河北广播电视台', '带 data-khfull 时取原始值');
    td.removeAttribute('data-khfull'); td.querySelector('.kh-val-box').removeAttribute('data-khfull');
    eq(R.cellText(td), '河北广播电视台', '无 data-khfull 时也要剥掉徽标文字');
    /* 【2.0.22.11 · 优化⑤】未裁切的值格没有 data-khfull，里面还挂着自动子项：
     * 父字段取值必须剥掉 .kh-auto-kids，不能把子项的「自动识别 / 登记号 / 编号」拼进来。 */
    td.insertAdjacentHTML('beforeend',
      '<details class="kh-auto-kids" open><summary>自动识别 1 项</summary>' +
      '<div class="kh-auto-kv"><span class="kh-auto-k">登记号</span><span class="kh-auto-v">2025SA0239675</span></div></details>');
    eq(R.cellText(td), '河北广播电视台', '无 data-khfull 时也要剥掉自动子项文字');
  });

  await test('★ 官方覆盖：命中后直接覆盖著作权人；多个著作权人拆成同一标题、不同内容的多行', () => {
    const card = H.el('div', {}, []);
    card.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">著作权人</td><td><div class="kh-val-box" data-khfull="河北广播?">河北广播?</div><span class="kh-verdict">! 不一致</span></td></tr>' +
      '<tr><td class="kh-table-label">登记号</td><td><div class="kh-val-box" data-khfull="2025SA0239675">2025SA0239675</div><button class="khin-reg-flag">核验</button></td></tr>' +
      '</tbody></table>';
    const entry = { state: 'hit', owners: '河北广播电视台、河北广电传媒集团', softwareFullName: '黄时新闻' };
    eq(R.verdictOf(entry).state, 'ok');
    truthy(R.applyOfficialOwners(card, entry));
    let rows = card.querySelectorAll('tbody tr');
    eq(rows.length, 3, '著作权人两行 + 登记号一行');
    eq(rows[0].querySelectorAll('td')[0].textContent, '著作权人');
    eq(rows[1].querySelectorAll('td')[0].textContent, '著作权人', '续行标题单元格与首行相同');
    eq(rows[0].querySelectorAll('td')[1].textContent, '河北广播电视台', '原 OCR 错值被官方值覆盖');
    eq(rows[1].querySelectorAll('td')[1].textContent, '河北广电传媒集团');
    eq(rows[0].querySelectorAll('.kh-verdict').length, 0, '旧 OCR 不一致徽标要清掉');
    /* 幂等：重复刷新不越拆越多 */
    truthy(R.applyOfficialOwners(card, entry));
    eq(card.querySelectorAll('tbody tr').length, 3, '重复覆盖保持两行著作权人');
    falsy(R.applyOfficialOwners(card, { state: 'miss' }), '未命中时绝不覆盖 OCR 值');
  });

  await test('★ check：同一编号在飞只发一次，命中缓存不再发，nologin 不落缓存', async () => {
    const calls = [];
    const real = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = (msg, cb) => {
      calls.push(msg.num);
      setTimeout(() => cb(msg.num === '2026SR0999999'
        ? { ok: false, state: 'nologin' }
        : { ok: true, state: 'hit', owners: 'A公司', softwareFullName: 'X' }), 0);
    };
    try {
      const [a, b] = await Promise.all([R.check('2026SR0111111', ''), R.check('2026SR0111111', '')]);
      eq(calls.filter((n) => n === '2026SR0111111').length, 1, '并发两次只发一次');
      eq(a.state, 'hit');
      eq(b.state, 'hit');
      await R.check('2026SR0111111', '');
      eq(calls.filter((n) => n === '2026SR0111111').length, 1, '第二次走缓存');
      const nl = await R.check('2026SR0999999', '');
      eq(nl.state, 'nologin');
      await R.check('2026SR0999999', '');
      eq(calls.filter((n) => n === '2026SR0999999').length, 2, 'nologin 不缓存，所以会再问一次');
    } finally {
      chrome.runtime.sendMessage = real;
    }
  });

  await test('★ 自动子项仍绑核验：登记号挂在图片字段下也自动查，徽标贴在登记号值上而非父字段', async () => {
    const card = H.el('div', { class: 'khin-item' }, []);
    card.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">截图</td><td><img alt="图片">' +
      '<details class="kh-auto-kids" open><summary><span class="kh-auto-title">自动识别</span><span class="kh-auto-count">2 项</span></summary>' +
      '<div class="kh-auto-list">' +
      '<div class="kh-auto-kv"><span class="kh-auto-k">著作权人</span><span class="kh-auto-v">南京大耳狗科技有限公司</span></div>' +
      '<div class="kh-auto-kv"><span class="kh-auto-k">登记号</span><span class="kh-auto-v">2026SA0129087</span></div>' +
      '</div></details></td></tr>' +
      '</tbody></table>';
    const old = chrome.runtime.sendMessage;
    const calls = [];
    chrome.runtime.sendMessage = (msg, cb) => {
      calls.push(msg);
      setTimeout(() => cb({ ok: false, state: 'nologin' }), 0);
    };
    try {
      eq(R.decorate(card, { regVerifyAuto: true }), 1, '真实装饰器必须在自动子项里找到登记号');
      const kv = card.querySelectorAll('.kh-auto-kv')[1];
      const val = kv.querySelector('.kh-auto-v');
      const badge = val.querySelector('.khin-reg-flag');
      truthy(badge, '核验徽标要贴在自动子项的登记号值上');
      eq(card.querySelectorAll('.khin-reg-flag').length, 1, '父字段与著作权人子项都不许多出徽标');
      eq(kv.querySelector('.kh-auto-k').querySelector('.khin-reg-flag'), null, '标题文字保持干净');
      await new Promise((resolve) => setTimeout(resolve, 30));
      eq(calls.length, 1, '自动识别出的第一个登记号仍会自动核验一次');
      eq(calls[0].type, 'kh:reg:verify');
      eq(calls[0].num, '2026SA0129087');
      eq(badge.getAttribute('data-kh-reg-state'), 'nologin');
      eq(badge.textContent, '? 未查明', '未登录只报未查明，不能伪装成核验通过');
      truthy(/请先在浏览器登录一次核验站点/.test(badge.title), '悬停说明下一步');
      eq(val.textContent.indexOf('2026SA0129087'), 0, '原始登记号文字不被徽标破坏');
    } finally {
      chrome.runtime.sendMessage = old;
    }
  });

  await test('★ 官方覆盖自动子项里的著作权人：OCR 错值被替换，多主体拆成同标题多行，登记号与徽标保留', () => {
    const card = H.el('div', {}, []);
    card.innerHTML = '<table class="kh-table-fetch"><tbody><tr><td>截图</td><td>' +
      '<details class="kh-auto-kids" open><summary><span class="kh-auto-title">自动识别</span><span class="kh-auto-count">2 项</span></summary>' +
      '<div class="kh-auto-list">' +
      '<div class="kh-auto-kv"><span class="kh-auto-k">著作权人</span><span class="kh-auto-v">南京大耳狗科技?限公司</span></div>' +
      '<div class="kh-auto-kv"><span class="kh-auto-k">登记号</span><span class="kh-auto-v">2026SA0129087</span></div>' +
      '</div></details></td></tr></tbody></table>';
    const entry = { state: 'hit', owners: '南京大耳狗科技有限公司、南京大耳狗传媒有限公司' };
    truthy(R.applyOfficialOwners(card, entry), '自动子项里的著作权人也必须支持官方覆盖');
    let owners = card.querySelectorAll('.kh-auto-kv');
    eq(owners.length, 3, '原 OCR 著作权人一行替换为官方两行，登记号一行保留');
    eq(owners[0].querySelector('.kh-auto-k').textContent, '著作权人');
    eq(owners[1].querySelector('.kh-auto-k').textContent, '著作权人', '续行标题单元格相同');
    eq(owners[0].querySelector('.kh-auto-v').textContent, '南京大耳狗科技有限公司');
    eq(owners[1].querySelector('.kh-auto-v').textContent, '南京大耳狗传媒有限公司');
    eq(owners[2].querySelector('.kh-auto-k').textContent, '登记号', '登记号子项不被当成著作权人覆盖');
    eq(owners[2].querySelector('.kh-auto-v').textContent, '2026SA0129087');
    eq(card.querySelector('.kh-auto-count').textContent, '3 项', '拆行后自动识别计数跟着真实子项数走');
    truthy(R.applyOfficialOwners(card, entry));
    eq(card.querySelectorAll('.kh-auto-kv').length, 3, '重复刷新幂等，不越拆越多');
    eq(card.querySelectorAll('.kh-auto-count').length, 1);
    falsy(R.applyOfficialOwners(card, { state: 'miss' }), '未命中绝不覆盖 OCR 值');
  });

  await test('★ 接线：唯一查询通道是 searchTotalInfo，证书编号与 verifySingle 零出现', () => {
    /* 注释里提到旧接口不算实现：先剥掉注释再判（门禁看的是可执行代码）。 */
    const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const swC = code(sw);
    const rvC = code(rv);
    const sites = (swC.match(/searchTotalInfo/g) || []).length;
    eq(sites, 1, '发起查询的地方只许一处（多了就是第二份真源）');
    falsy(/verifySingle/.test(swC) || /verifySingle/.test(rvC), 'verifySingle 已按用户口径删除');
    falsy(/certificateNum/.test(swC) || /certificateNum/.test(rvC), '不再需要证书编号');
    truthy(/X-Access-Token/.test(sw), 'token 只在后台这一次调用里用');
    falsy(/pro__Access-Token/.test(rv), '内容脚本不许碰 token');
    truthy(/pro__Access-Token/.test(sw), 'token 由后台去站点页的页面世界读');
    truthy(/world: 'MAIN'|world:'MAIN'/.test(sw), '必须走页面世界才看得到站点 localStorage');
  });

  await test('★ 接线：只自动查第一条、其余按钮手动；关自己开的标签前看 active', () => {
    truthy(/if \(isFirst && auto\)/.test(rv), '自动只查每卡第一条');
    truthy(/badge\.onclick[\s\S]{0,120}run\(true\)/.test(rv), '手动点＝强制重查');
    truthy(/regDropOwnedTab/.test(sw));
    truthy(/if \(t && t\.active\) return;/.test(sw), '用户在看着那张标签就不关');
    truthy(/tabs\.create\(\{ url: [^}]*active: false/.test(sw), '后台自己开的标签必须是后台的');
    eq((note.match(/KH\.RegVerify\) KH\.RegVerify\.decorate\(/g) || []).length, 2, '新建卡与复用卡两条路都要挂徽标');
    truthy(KH.MSG.REG_VERIFY === 'kh:reg:verify');
  });
};
