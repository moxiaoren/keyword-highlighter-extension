/* tests/specs/reg-verify.test.js — 登记号核验（2.0.22.7 · 用户 m06574 / m06795）
 * ----------------------------------------------------------------------------
 * 用户口径：卡片里出现登记号 → 自动查第一条；同卡多条给手动「核验」按钮（点了才扣配额）；
 * 只走综合查询一路（不许出现证书编号 / verifySingle）。
 * 这里锁四件事：
 *   ① 编号识别：SR / SA 两种形状、从一段文字里抠、证书号不算；
 *   ② 缓存：合并保 pending、hit / miss 均 14 天（每类独立 200 条）、nologin 与 error 不写；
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
    const mem = { A: { at: 5, state: 'hit', changeAware: 1 }, B: { at: 9, state: 'miss' } };
    const disk = { A: { at: 7, state: 'miss' }, C: { at: 1, state: 'hit', changeAware: 1 } };
    const out = R.mergeStore(mem, disk);
    eq(out.A.at, 7, '磁盘更新的胜出');
    eq(out.B.at, 9, '内存更新的留着');
    eq(out.C.at, 1, '磁盘独有的要合进来');
    eq(mem.A.at, 5, '不许改入参');
    eq(Object.keys(R.mergeStore(null, null)).length, 0, '空进空出');
    /* 【2026-12-17 需求④】旧版缓存 hit 没合并过 R41 变更 → 视为过期丢弃，强制重查；
     * 新版（changeAware:1）的 hit 与 miss 照常合并。 */
    const legacy = R.mergeStore({}, { OLD: { at: 100, state: 'hit' }, NEW: { at: 100, state: 'hit', changeAware: 1 }, MISS: { at: 100, state: 'miss' } });
    eq(legacy.OLD, undefined, '旧版 hit 缓存（未合并变更）必须丢弃');
    truthy(legacy.NEW && legacy.MISS, '新版 hit 与 miss 保留');
  });

  await test('★ 缓存有效期：hit / miss 均 14 天、独立 200 条，nologin / error 根本不写', () => {
    const now = Date.now();
    truthy(R.isFresh({ at: now - 13 * 864e5, state: 'hit' }, now));
    falsy(R.isFresh({ at: now - 15 * 864e5, state: 'hit' }, now));
    truthy(R.isFresh({ at: now - 13 * 864e5, state: 'miss' }, now));
    falsy(R.isFresh({ at: now - 15 * 864e5, state: 'miss' }, now));
    falsy(R.isFresh(null, now));
    truthy(R.cacheable('hit'));
    truthy(R.cacheable('miss'));
    falsy(R.cacheable('nologin'), '掉线一次不许把「未查明」钉住 14 天');
    falsy(R.cacheable('error'));
  });

  await test('★ 主体名归一仅供事实状态使用，核验模块不再暴露著作权人比对器', () => {
    eq(R.normOwner(' 吉林省边疆新电商科技有限公司 '), '吉林省边疆新电商科技有限公司');
    eq(R.normOwner('Acme（HK） LTD'), 'acme(hk)ltd');
    eq(R.ownerList('A公司、B公司 / C（测试）').join('|'), 'a公司|b公司|c(测试)');
    eq(R.uniqueOwners('A公司、A公司、B公司').join('|'), 'A公司|B公司');
    eq(typeof R.compareOwners, 'undefined', '官方主体不是用来和 OCR 打分的');
  });

  await test('★ 徽标与悬停只陈述编号核验事实，不出现著作权人一致/不一致结论', () => {
    eq(R.verdictOf({ state: 'hit', owners: 'A公司' }).state, 'ok');
    eq(R.verdictOf({ state: 'hit', owners: '完全不同的公司' }).state, 'ok', 'OCR 值不参与结论');
    eq(R.verdictOf({ state: 'miss' }, 'A公司').state, 'miss');
    eq(R.verdictOf({ state: 'nologin' }, 'A公司').state, 'nologin');
    eq(R.verdictOf({ state: 'error' }, 'A公司').state, 'unknown');
    eq(R.verdictOf(null, 'A公司').state, 'unknown');
    eq(R.badgeText('ok'), '✓ 已核验');
    const entry = { state: 'hit', at: 1700000000000, owners: '官方A公司、官方B公司', softwareFullName: '黄时新闻', registerDate: '2025-12-19' };
    const tip = R.tipFor('2025SA0239675', entry, 'ok', 'applied');
    truthy(/已查到公开登记信息/.test(tip));
    truthy(/官方著作权人：官方A公司、官方B公司/.test(tip));
    truthy(/已采用官方登记信息/.test(tip));
    falsy(/一致|不一致|正确|错误|覆盖卡片/.test(tip), '命中/未命中都不得出现与 OCR 的比较评价：' + tip);
  });

  await test('★ 原始值读取：卡片里追加的核验徽标绝不进入著作权人', () => {
    const card = H.el('div', {}, []);
    card.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td>著作权人</td><td><div class="kh-val-box" data-khfull="河北广播电视台">河北广播电视台</div><button class="khin-reg-flag">✓ 已核验</button></td></tr>' +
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

  await test('★ 规范输入：官方主体在渲染前进入数据源，多主体拆成同标题不同内容的多行，原 OCR 对象不变', () => {
    const now = 1800000000000;
    const raw = [
      { label: '著作权人', rows: [[{ t: '河北广播?' }]] },
      { label: '登记号', rows: [[{ t: '2025SA0239675' }]] }
    ];
    const store = { '2025SA0239675': { state: 'hit', at: now - 1000, owners: '河北广播电视台、河北广电传媒集团', softwareFullName: '黄时新闻' } };
    const out = R.officialRows(raw, now, store);
    eq(raw.length, 2, '不修改采集对象');
    eq(raw[0].rows[0][0].t, '河北广播?', 'OCR 原值只保留在采集对象，不被官方值回写');
    eq(out.length, 3, '著作权人两行 + 登记号一行');
    eq(out[0].label, '著作权人');
    eq(out[1].label, '著作权人', '续行字段名相同');
    eq(out[0].rows[0][0].t, '河北广播电视台');
    eq(out[1].rows[0][0].t, '河北广电传媒集团', '不同主体各占一行内容，不拼进同一格');
    eq(out[2].label, '登记号');
    eq(R.officialRows(out, now, store).length, 3, '规范输入幂等，重复渲染不会越拆越多');
    const card = H.el('div', {}, []);
    card.innerHTML = KH.Fetch.rowsToTableHtml(raw, { regNow: now, regStore: store });
    const rows = card.querySelectorAll('tr');
    eq(rows.length, 3, '著作权人两行 + 登记号一行');
    eq(rows[0].querySelectorAll('td')[0].textContent, '著作权人');
    eq(rows[1].querySelectorAll('td')[0].textContent, '著作权人', '续行标题单元格与首行相同');
    eq(rows[0].querySelectorAll('td')[1].textContent, '河北广播电视台');
    eq(rows[1].querySelectorAll('td')[1].textContent, '河北广电传媒集团');
    eq(R.ownerApplyState(card, store['2025SA0239675']), 'applied');
    const stale = H.el('div', {}, []);
    stale.innerHTML = '<table class="kh-table-fetch"><tbody><tr><td>著作权人</td><td>OCR 旧值</td></tr></tbody></table>';
    eq(R.ownerApplyState(stale, store['2025SA0239675']), 'stale', '不能把未覆盖成功报成已采用');
    const none = R.officialRows(raw, now, { '2025SA0239675': { state: 'miss', at: now - 1 } });
    eq(none[0].rows[0][0].t, '河北广播?', '未命中不得改值');
    const expired = R.officialRows(raw, now + 31 * 864e5, store);
    eq(expired[0].rows[0][0].t, '河北广播?', '过期缓存不得改值');
  });

  await test('★ check：同一编号在飞只发一次，命中缓存不再发，nologin 不落缓存', async () => {
    const calls = [];
    const real = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === 'kh:reg:cachePut') {
        chrome.storage.local.set({ khRegVerifyV1: msg.entries }, () => {
          if (cb) cb({ ok: true });
        });
        return;
      }
      calls.push(msg.num);
      setTimeout(() => cb(msg.num === '2026SR0999999'
        ? { ok: false, state: 'nologin' }
        : { ok: true, state: 'hit', changeAware: 1, owners: 'A公司', softwareFullName: 'X' }), 0);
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

  await test('★ 自动子项仍绑核验：登记号挂在图片字段下也自动查，收起位置只显示核验三态、展开无标题无标识', async () => {
    const card = H.el('div', { class: 'khin-item' }, []);
    card.innerHTML = '<div class="khin-item-head"><div class="khin-item-tags"></div></div>' +
      '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">截图</td><td><img alt="图片">' +
      '<details class="kh-auto-kids"><summary><span class="kh-auto-status" data-kh-reg-state="idle">核验</span></summary>' +
      '<div class="kh-auto-list">' +
      '<div class="kh-auto-kv" data-kh-kind="reg" data-kh-label="登记号"><span class="kh-auto-v">2026SA0129087</span></div>' +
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
      const kv = card.querySelectorAll('.kh-auto-kv')[0];
      const val = kv.querySelector('.kh-auto-v');
      const badge = val.querySelector('.khin-reg-flag');
      truthy(badge, '核验徽标要贴在自动子项的登记号值上');
      eq(card.querySelectorAll('.khin-reg-flag').length, 1, '父字段与著作权人子项都不许多出徽标');
      eq(card.querySelector('.kh-auto-k'), null, '子项不再渲染「登记号」标题文字');
      eq(card.querySelector('.kh-auto-title'), null, '不再渲染「自动识别」抬头');
      eq(card.querySelector('.kh-auto-count'), null, '不再渲染「N 项」数量');
      eq(KH.Compare.Sources.autoValue(kv), '2026SA0129087', '展开时登记号只有值本身，徽标文字藏起（收起位置的标识只在 summary）');
      eq(badge.hidden, false, '核验中的徽标挂在值上但由样式隐藏');
      const inline = card.querySelector('.kh-auto-status');
      truthy(inline, '收起摘要要带核验状态');
      eq(card.querySelector('.khin-reg-summary'), null, '卡片抬头不再挂核验状态，状态只出现在子模块标题行右侧');
      eq(inline.hidden, false, '收起态胶囊始终可见');
      eq(inline.getAttribute('data-kh-reg-state'), 'wait', '查询中：子模块摘要为等待态');
      eq(inline.textContent, '核验中');
      truthy(card.contains(inline), '收起摘要里的核验中胶囊在卡片 DOM 中');
      await new Promise((resolve) => setTimeout(resolve, 30));
      eq(calls.length, 1, '自动识别出的第一个登记号仍会自动核验一次');
      eq(calls[0].type, 'kh:reg:verify');
      eq(calls[0].num, '2026SA0129087');
      eq(badge.getAttribute('data-kh-reg-state'), 'nologin');
      eq(badge.textContent, '? 未查明', '未登录只报未查明，不能伪装成核验通过');
      truthy(/\.kh-auto-v\s+\.khin-reg-flag\s*\{\s*display:\s*none/.test(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8')), '展开的登记号后徽标由样式隐藏（收起位置的标识只在 summary）');
      truthy(/请先在浏览器登录一次核验站点/.test(badge.title), '悬停说明下一步');
      eq(inline.textContent, '核验', '未查明时收起位置也只显示「核验」三态之一');
      eq(inline.getAttribute('data-kh-reg-state'), 'nologin');
      truthy(/is-unknown/.test(inline.className), '摘要与徽标共用状态色');
      eq(inline.title, badge.title, '子模块摘要悬停展示完整核验详情');
      eq(val.textContent.indexOf('2026SA0129087'), 0, '原始登记号文字不被徽标破坏');
    } finally {
      chrome.runtime.sendMessage = old;
    }
  });

  await test('★ 官方核验回写：OCR 只出登记号，命中后子项按 应用名称(全名+简称)→著作权人→登记号 排序，重复渲染幂等、不串源', () => {
    const now = 1800000000000;
    const src = 'https://example.test/cert.png';
    const parent = { label: '截图', rows: [[{ t: '见图\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001' }]], opt: null, ocr: false };
    const raw = [
      parent,
      { label: '登记号', rows: [[{ t: '2026SA0129087' }]], auto: true, sourceSrc: src }
    ];
    const full = '众创指购AI智能解梦分析系统企业版';
    const short = '众创指购AI';
    const entry = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司、南京大耳狗传媒有限公司', softwareFullName: full, softwareShortName: short };
    const out = R.officialRows(raw, now, { '2026SA0129087': entry });
    eq(out.length, 5, '父字段 + 应用名称 + 官方著作权人两行 + 登记号');
    eq(raw.length, 2, '原始 OCR 对象不被修改');
    eq(out.map((it) => it.label).join('|'), '截图|应用名称|著作权人|著作权人|登记号', '应用名称→著作权人→登记号的固定顺序');
    eq(out[1].officialName.full, full);
    eq(out[1].officialName.short, short, '简称随全名一起带出');
    eq(out[1].official.role, 'name');
    eq(out[2].auto && out[3].auto && out[1].auto, true, '官方名称/著作权人都是来源图片下的自动子项');
    eq(out[2].sourceSrc, src);
    eq(out[2].rows[0][0].t, '南京大耳狗科技有限公司');
    eq(out[3].rows[0][0].t, '南京大耳狗传媒有限公司');
    truthy(out[2].official && out[3].official, '行上标记官方来源与对应登记号');
    eq(out[2].official.source, '版权监测站点综合查询');
    eq(out[2].official.num, '2026SA0129087');
    eq(out[4].official.role, 'reg', '回写过的登记号行带标记，保证重复渲染幂等');
    const card = H.el('div', { class: 'khin-item' }, []);
    card.innerHTML = KH.Fetch.rowsToTableHtml(raw, { regNow: now, regStore: { '2026SA0129087': entry } });
    const kvs = card.querySelectorAll('.kh-auto-kv');
    /* 【2026-12-17 需求②】多著作权人在渲染层收成一条下拉，数据层仍按主体逐行。 */
    eq(kvs.length, 3, '自动子项：应用名称 + 著作权人（多条收成一条）+ 登记号');
    eq([...kvs].map((kv) => kv.getAttribute('data-kh-kind')).join('|'), 'name|owner|reg');
    eq([...kvs].map((kv) => kv.getAttribute('data-kh-label')).join('|'), '应用名称|著作权人|登记号');
    const nameLine = kvs[0].querySelector('.kh-auto-line');
    truthy(nameLine && nameLine.classList.contains('kh-auto-full'), '名称行有 kh-auto-full（面板清洗后仍保留）的独立标识类');
    eq(nameLine.textContent, full, '第一行应用全名');
    eq(kvs[0].querySelector('.kh-auto-short').textContent, short, '全名下方小字是简称，仍属同一条应用名称');
    eq(kvs[0].querySelector('.kh-auto-v').getAttribute('title'), full + '\n' + short, '整条名称悬停给全名+简称完整内容');
    eq(nameLine.getAttribute('title'), full, '全名行悬停全文（超长省略时可见完整）');
    eq(kvs[0].querySelector('.kh-auto-short').getAttribute('title'), short);
    truthy(kvs[1].classList.contains('kh-auto-owner'), '多著作权人收成一条');
    eq(kvs[1].getAttribute('data-kh-owner-count'), '2');
    eq([...kvs[1].querySelectorAll('.kh-owner-opt')].map((o) => o.textContent).join('|'), '南京大耳狗科技有限公司|南京大耳狗传媒有限公司', '点开后的完整名单');
    eq(kvs[1].querySelector('.kh-owner-cur').textContent, '南京大耳狗科技有限公司', '默认先展示第一个');
    eq(kvs[1].querySelectorAll('.kh-owner-opt').filter((o) => o.classList.contains('is-on')).length, 1, '当前选中有且只有一个');
    eq(kvs[2].querySelector('.kh-auto-v').textContent, '2026SA0129087', '登记号子项不被当成著作权人覆盖');
    {
      const trs0 = [...card.querySelectorAll('tr')];
      const topLabels0 = trs0.map((tr) => tr.querySelector('.kh-table-label') && tr.querySelector('.kh-table-label').textContent).filter(Boolean);
      eq(topLabels0.join('|'), '截图', '顶层字段只剩来源图片，官方核验信息全部挂在子项里');
    }
    /* 默认展示与开发者一致的那个；都没有一致的任选一个；点选项可切换。 */
    const tblEl = card.querySelector('table.kh-table-fetch');
    (tblEl.querySelector('tbody') || tblEl).insertAdjacentHTML('afterbegin', '<tr><td class="kh-table-label">开发者</td><td>南京大耳狗传媒有限公司</td></tr>');
    eq(R.ownerApplyState(card, entry), 'applied', '覆盖核对认的是完整名单而不是当前只显示的一个');
    R.applyOwnerCompare(card, entry);
    eq(kvs[1].querySelector('.kh-owner-cur').textContent, '南京大耳狗传媒有限公司', '默认展示与开发者一致的那个著作权人');
    eq(kvs[1].getAttribute('data-kh-owner-selected'), '1');
    /* 【2.0.23.32 · 需求④】底色与悬停说明只落在子模块里的著作权人行（.kh-auto-v），父单元格不染色。 */
    {
      const ownerLine = kvs[1].querySelector('.kh-auto-line');
      truthy(ownerLine && ownerLine.classList.contains('is-owner') && ownerLine.classList.contains('kh-auto-v'), '著作权人值是子模块内的值行');
      eq(String(ownerLine.style.backgroundColor || '').toLowerCase(), String(KH.Compare.colorOf('same')).toLowerCase(), '一致时值行铺成功色底');
      truthy(/copyright|重要/.test('重要') && /#c6e8cf/i.test(String(ownerLine.style.backgroundColor || '')), '成功色取 Compare 真源 #c6e8cf');
      truthy(/著作权人：一致/.test(ownerLine.title) && /南京大耳狗传媒有限公司/.test(ownerLine.title), '值行悬停给出比对结论');
      truthy(!kvs[1].getAttribute('title'), '外层容器不再挂比对说明，避免和父单元格混在一起');
      eq(kvs[1].style.background || '', '', '外层容器不着色');
      const srcTd = kvs[1].closest('td');
      truthy(srcTd && !srcTd.style.backgroundColor, '证书来源的父内容单元格不被著作权人比对着色');
      eq(kvs[1].getAttribute('data-kh-owner-compare'), 'same');
    }
    eq(kvs[1].querySelectorAll('.kh-owner-opt')[1].getAttribute('aria-selected'), 'true');
    const det = kvs[1].querySelector('details.kh-owner-pick');
    det.open = true;
    kvs[1].querySelectorAll('.kh-owner-opt')[0].onclick({ preventDefault() {}, stopPropagation() {} });
    eq(kvs[1].querySelector('.kh-owner-cur').textContent, '南京大耳狗科技有限公司', '点另一项即切换当前展示');
    eq(kvs[1].getAttribute('data-kh-owner-selected'), '0');
    eq(det.open, false, '选完收起下拉');
    /* 都不一致：任意展示第一个（不报错、不空白） */
    const card2 = H.el('div', { class: 'khin-item' }, []);
    card2.innerHTML = KH.Fetch.rowsToTableHtml(raw, { regNow: now, regStore: { '2026SA0129087': entry } });
    const t2 = card2.querySelector('table.kh-table-fetch');
    (t2.querySelector('tbody') || t2).insertAdjacentHTML('afterbegin', '<tr><td class="kh-table-label">开发者</td><td>完全无关的公司</td></tr>');
    R.applyOwnerCompare(card2, entry);
    eq(card2.querySelector('.kh-auto-owner .kh-owner-cur').textContent, '南京大耳狗科技有限公司', '都不一致时任意展示第一个');
    eq(card2.querySelector('.kh-auto-owner').getAttribute('data-kh-owner-selected'), '0');
    eq(kvs[0].querySelector('.kh-auto-k'), null, '子项不渲染任何可见字段标题');
    eq(card.querySelectorAll('.kh-auto-kids').length, 1);
    const sum = card.querySelector('.kh-auto-status');
    eq(card.querySelector('.kh-auto-title'), null);
    eq(sum.getAttribute('data-kh-reg-state'), 'idle');
    eq(sum.textContent, '核验');
    eq(R.ownerApplyState(card, entry), 'applied');
    eq(R.officialRows(out, now, { '2026SA0129087': entry }).length, 5, '重复渲染幂等');
    eq(R.officialRows(out, now, { '2026SA0129087': entry }).filter((it) => (it.label === '著作权人')).length, 2, '官方著作权人不叠加');
    eq(R.officialRows(out, now, { '2026SA0129087': entry }).filter((it) => (it.label === '应用名称')).length, 1, '应用名称也不叠加');
    /* 旧数据兼容：若历史 OCR 行里还残留著作权人，官方命中时就地替换为官方主体；其它来源的不动。 */
    const legacyRaw = [parent,
      { label: '著作权人', rows: [[{ t: '南京大耳狗科技?限公司' }]], auto: true, sourceSrc: src },
      { label: '登记号', rows: [[{ t: '2026SA0129087' }]], auto: true, sourceSrc: src }];
    const legacy = R.officialRows(legacyRaw, now, { '2026SA0129087': entry });
    eq(legacy.length, 5, '旧自动著作权人行被官方两行替换，不再另加顶层行');
    eq(legacy[1].label, '应用名称');
    eq(legacy[2].rows[0][0].t, '南京大耳狗科技有限公司');
    eq(legacy[3].rows[0][0].t, '南京大耳狗传媒有限公司');
    eq(legacy[4].label, '登记号');
    eq(legacyRaw[1].rows[0][0].t, '南京大耳狗科技?限公司', '原始 OCR 值不动');
    const otherSrc = R.officialRows(legacyRaw.map((it) => it.label === '著作权人' ? Object.assign({}, it, { sourceSrc: 'https://example.test/other.png' }) : it), now, { '2026SA0129087': entry });
    eq(otherSrc.length, 6, '另一来源的旧行原样保留，来源图片的官方子项各自生成');
    eq(otherSrc[1].rows[0][0].t, '南京大耳狗科技?限公司', '另一来源图片的同名/相似编号不得被本图官方主体串写');
    eq(otherSrc[3].rows[0][0].t, '南京大耳狗科技有限公司');
    eq(otherSrc[4].rows[0][0].t, '南京大耳狗传媒有限公司');
    const miss = R.officialRows(raw, now, { '2026SA0129087': { state: 'miss', at: now - 1 } });
    eq(miss.length, 2, '未命中/未查明不回写著作权人');
    eq(miss.filter((it) => it.label === '著作权人').length, 0, '没查到官方主体就保持无著作权人行，不拿 OCR 或授权书文字兜底');
    const none = R.officialRows([{ label: '截图', rows: [[{ t: '没有登记号' }]], ocr: false }], now, { '2026SA0129087': entry });
    eq(none.length, 1, '没有登记号时官方记录不落任何行');
    const topRaw = [{ label: '登记号', rows: [[{ t: '2026SA0129087' }]] }];
    const top1 = R.officialRows(topRaw, now, { '2026SA0129087': entry });
    eq(top1.map((it) => it.label).join('|'), '登记号|著作权人|著作权人', '顶层登记号命中后补官方著作权人行');
    eq(R.officialRows(top1, now, { '2026SA0129087': entry }).length, 3, '顶层登记号回写同样幂等，不重复追加著作权人');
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

  await test('★ 官方应用名称 ↔ 同卡主标题：命中只染命中字符、不命中整行浅橘红、不同主标题不影响同卡官方子项', () => {
    const now = 1800000000000;
    const src = 'https://example.test/cert.png';
    const parent = { label: '截图', rows: [[{ t: '见图\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001' }]], opt: null, ocr: false };
    const raw = [
      parent,
      { label: '登记号', rows: [[{ t: '2026SA0129087' }]], auto: true, sourceSrc: src }
    ];
    const full = '众创指购AI智能解梦分析系统企业版';
    const short = '众创指购AI';
    const entry = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司', softwareFullName: full, softwareShortName: short };
    const mkCard = (title) => {
      const c = H.el('div', { class: 'khin-item' }, []);
      const rows = (title != null && title !== '') ? [{ label: '主标题', rows: [[{ t: title }]] }].concat(raw) : raw;
      c.innerHTML = KH.Fetch.rowsToTableHtml(rows, { regNow: now, regStore: { '2026SA0129087': entry } });
      return c;
    };
    eq(typeof R.applyNameFocus, 'function', '名称着色要暴露给单测');

    /* 1) 全名包含主标题、简称不包含：只给全名里的命中片段浅绿底，简称不动，整行不染橘红。 */
    const c1 = mkCard('众创指购AI智能解梦');
    R.applyNameFocus(c1, entry);
    const nameRow1 = c1.querySelector('.kh-auto-name');
    eq(nameRow1.getAttribute('data-kh-name-focus'), 'hit');
    const fullLine1 = nameRow1.querySelector('.kh-auto-line');
    const shortLine1 = nameRow1.querySelector('.kh-auto-short');
    truthy(fullLine1.classList.contains('kh-auto-full') && fullLine1.classList.contains('is-name'), '全名行带 kh-auto-full 标识并保留旧 is-name 别名');
    eq(fullLine1.textContent, full, '包上 mark 后复制出来的全名仍与官方全名完全一致');
    eq(shortLine1.textContent, short, '简称没命中就不改文字');
    eq(fullLine1.querySelectorAll('mark').length, 1, '命中片段包一层 mark');
    truthy(fullLine1.querySelector('mark').classList.contains('kh-name-hit'), '标记带 kh-name-hit 类');
    eq(fullLine1.querySelector('mark').textContent, '众创指购AI智能解梦');
    eq(shortLine1.querySelectorAll('mark').length, 0);
    eq(String(nameRow1.style.backgroundColor || ''), '', '命中时不能整行铺失败橘红');

    /* 2) 简称也包含主标题：每一行各染各的命中片段；大小写不敏感，但保留官方原文大小写。 */
    const c2 = mkCard('ai');
    R.applyNameFocus(c2, entry);
    const nameRow2 = c2.querySelector('.kh-auto-name');
    eq(nameRow2.getAttribute('data-kh-name-focus'), 'hit');
    eq(nameRow2.querySelector('.kh-auto-line').querySelector('.kh-name-hit').textContent, 'AI');
    eq(nameRow2.querySelector('.kh-auto-short').querySelector('.kh-name-hit').textContent, 'AI');
    eq(nameRow2.querySelector('.kh-auto-line').textContent, full);
    eq(nameRow2.querySelector('.kh-auto-short').textContent, short);

    /* 3) 全名/简称都不包含主标题：整行浅橘红 #ffb59e，全名与简称都深色字。 */
    const c3 = mkCard('完全无关的应用名称');
    R.applyNameFocus(c3, entry);
    const nameRow3 = c3.querySelector('.kh-auto-name');
    eq(nameRow3.getAttribute('data-kh-name-focus'), 'miss');
    eq(String(nameRow3.style.backgroundColor || '').toLowerCase(), '#ffb59e');
    eq(String(nameRow3.querySelector('.kh-auto-line').style.color || '').toLowerCase(), '#1f2c2b');
    eq(String(nameRow3.querySelector('.kh-auto-short').style.color || '').toLowerCase(), '#1f2c2b');
    eq(nameRow3.querySelectorAll('mark').length, 0);
    eq(nameRow3.querySelector('.kh-auto-line').textContent, full);
    eq(nameRow3.querySelector('.kh-auto-short').textContent, short);

    /* 4) 还原：先染橘红再命中，旧底色/文字色必须清掉；未命中/重绘重复调用幂等，不叠 mark。 */
    c3.querySelectorAll('td')[1].textContent = '智能解梦';
    R.applyNameFocus(c3, entry);
    const nameRow4 = c3.querySelector('.kh-auto-name');
    eq(nameRow4.getAttribute('data-kh-name-focus'), 'hit');
    eq(String(nameRow4.style.backgroundColor || ''), '', '改判命中后旧橘红底要还原');
    eq(String(nameRow4.querySelector('.kh-auto-line').style.color || ''), '', '旧深色内联色要还原，交给主题字色');
    eq(nameRow4.querySelectorAll('mark').length, 1);
    R.applyNameFocus(c3, entry);
    eq(nameRow4.querySelectorAll('mark').length, 1, '重复调用不重复包 mark');
    eq(nameRow4.querySelector('.kh-auto-line').textContent, full);
    R.applyNameFocus(c3, null);
    eq(nameRow4.getAttribute('data-kh-name-focus'), null, '未命中/无核验结果时清掉状态，不强行染色');
    eq(nameRow4.querySelectorAll('mark').length, 0);
    eq(nameRow4.querySelector('.kh-auto-line').textContent, full);

    /* 4b) 官方名称包含主标题即可：空白、零宽、全半角、大小写、Markdown 装饰符差异不能造成漏判；
     *     命中仍映射回官方原文，只染实际字符；反向（主标题长于官方名）绝不判命中。 */
    const cIncl = mkCard(' 众创指购ＡＩ\u200b智能解梦 ');
    R.applyNameFocus(cIncl, entry);
    const nameIncl = cIncl.querySelector('.kh-auto-name');
    eq(nameIncl.getAttribute('data-kh-name-focus'), 'hit', '官方全称含抓取主标题即命中（忽略空白/零宽/全半角）');
    eq(nameIncl.querySelector('.kh-auto-line').textContent, full, '归一化比较不改官方原文');
    eq(nameIncl.querySelector('.kh-auto-line mark').textContent, '众创指购AI智能解梦', '只包住实际命中的官方字符');
    eq(String(nameIncl.style.backgroundColor || ''), '', '命中不铺橘红失败底');
    const cMark = mkCard('**智能 解梦');
    R.applyNameFocus(cMark, entry);
    eq(cMark.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), 'hit', '主标题带 Markdown 装饰/空格仍按实际字符包含');
    eq(cMark.querySelector('.kh-auto-line mark').textContent, '智能解梦');
    const cReverse = mkCard(full + '企业增强版');
    R.applyNameFocus(cReverse, entry);
    eq(cReverse.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), 'miss', '只认官方名称包含主标题，不反向匹配');
    eq(String(cReverse.querySelector('.kh-auto-name').style.backgroundColor || '').toLowerCase(), '#ffb59e');
    eq(cReverse.querySelectorAll('mark').length, 0);

    /* 5) 主标题为空或卡片没有主标题行：不猜、不染色。 */
    const c4 = mkCard('');
    R.applyNameFocus(c4, entry);
    eq(c4.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), null, '空主标题不判失败');
    eq(String(c4.querySelector('.kh-auto-name').style.backgroundColor || ''), '');
    const c5 = mkCard(null);
    R.applyNameFocus(c5, entry);
    eq(c5.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), null, '没有主标题行不猜');

    /* 6) 接线与样式令牌：paint 只在核验命中时传 entry；浅绿 #c6e8cf 只染命中字符、保深色字，橘红 #ffb59e 只用于整行失败。 */
    truthy(/applyNameFocus\(card, st === 'ok' \? entry : null\)/.test(rv), 'paint 要把命中结果接到名称行，非命中时清空');
    const noteCss = read('src/features/important-note.js');
    truthy(/\.kh-auto-name\[data-kh-name-focus="miss"\]\s*\{[^}]*background-color:\s*#ffb59e\s*!important/.test(noteCss), '整行未命中浅橘红底必须压过夜间主题');
    truthy(/\.kh-name-hit[\s\S]{0,260}background-color:\s*#c6e8cf\s*!important[\s\S]{0,160}color:\s*#14263d\s*!important/.test(noteCss), '命中片段浅绿底保深色字');
    /* 多著作权人菜单不依赖异步 toggle：摘要行显式 click 开关，浮层强制可点可 visible。 */
    truthy(/sumEl\.addEventListener\('click'/.test(rv), '下拉菜单用摘要行显式 click 开关');
    truthy(/pickEl\.open = true;\s*onOwnerToggle\(\{ currentTarget: pickEl \}\)/.test(rv), '打开后立刻把菜单挂到浮层');
    truthy(/menu\.style\.pointerEvents = 'auto'/.test(rv), '浮层显式恢复指针命中');
    truthy(/\.kh-owner-portal\s*\{[^}]*pointer-events:\s*auto\s*!important/s.test(noteCss), '浮层样式防止继承 pointer-events:none');
  });

  await test('★ 名称判定取明确的「主标题」行，不被更靠前的同义字段顶替；视觉同形字符不造成漏判（2.0.24.16）', () => {
    const now = 1800000000000;
    const src = 'https://example.test/cert.png';
    const full = '众创指购AI智能解梦分析系统企业版';
    const entry = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司', softwareFullName: full, softwareShortName: '众创指购AI' };
    const raw = [
      { label: '截图', rows: [[{ t: '见图\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001' }]], opt: null, ocr: false },
      { label: '登记号', rows: [[{ t: '2026SA0129087' }]], auto: true, sourceSrc: src }
    ];
    const mk = (rows, e) => {
      const c = H.el('div', { class: 'khin-item' }, []);
      c.innerHTML = KH.Fetch.rowsToTableHtml(rows, { regNow: now, regStore: { '2026SA0129087': e || entry } });
      return c;
    };
    /* 1) 更靠前有一个同义字段「应用名称」（值不在官方名里）：只认明确的「主标题」行，必须判命中。 */
    const c1 = mk([{ label: '应用名称', rows: [[{ t: '完全无关的别名' }]] }].concat([{ label: '主标题', rows: [[{ t: full }]] }], raw));
    R.applyNameFocus(c1, entry);
    const n1 = c1.querySelector('.kh-auto-name');
    eq(n1.getAttribute('data-kh-name-focus'), 'hit', '主标题与官方全名相同即命中，不被靠前的应用名称别名带偏');
    eq(String(n1.style.backgroundColor || ''), '', '命中不铺橘红底');
    eq(n1.querySelector('.kh-auto-line mark').textContent, full, '全名整段染浅绿');

    /* 2) 同义字段只是兜底：没有主标题/标题行时仍按 readFields 的别名字段判。 */
    const c2 = mk([{ label: '应用名称', rows: [[{ t: full }]] }].concat(raw));
    R.applyNameFocus(c2, entry);
    eq(c2.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), 'hit', '只有应用名称行时兜底仍生效');

    /* 3) 视觉同形不同码点：破折号/间隔号/变体选择符都要归一后再比，命中仍映射回官方原文。 */
    const dash = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司', softwareFullName: '众创指购AI-智能解梦分析系统企业版', softwareShortName: '众创指购AI' };
    const c3 = mk([{ label: '主标题', rows: [[{ t: '众创指购AI\u2014智能解梦' }]] }].concat(raw), dash);
    R.applyNameFocus(c3, dash);
    eq(c3.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), 'hit', '官方用连字符、主标题用破折号仍判包含');
    eq(c3.querySelector('.kh-auto-line mark').textContent, '众创指购AI-智能解梦', 'mark 包住官方原文的字符');
    const vs = mk([{ label: '主标题', rows: [[{ t: '众创指购AI\ufe0f智能解梦' }]] }].concat(raw));
    R.applyNameFocus(vs, entry);
    eq(vs.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), 'hit', '变体选择符（\ufe0f）不影响包含判断');
    eq(vs.querySelector('.kh-auto-line mark').textContent, '众创指购AI智能解梦', '变体选择符不进 mark 文字');
    const dotEntry = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司', softwareFullName: '众创指购\u00b7AI智能解梦分析系统企业版', softwareShortName: '众创指购AI' };
    const dot = mk([{ label: '主标题', rows: [[{ t: '众创指购\u30fbAI智能解梦' }]] }].concat(raw), dotEntry);
    R.applyNameFocus(dot, dotEntry);
    eq(dot.querySelector('.kh-auto-name').getAttribute('data-kh-name-focus'), 'hit', '间隔号・与·按同一字符比');
    eq(dot.querySelector('.kh-auto-line mark').textContent, '众创指购\u00b7AI智能解梦', 'mark 保留官方间隔号原字符');
  });

  await test('★ 回归（2.0.24.17）：面板白名单清洗剥掉 is-name 后，全名=主标题仍必须命中并高亮', () => {
    const now = 1800000000000;
    const src = 'https://example.test/cert.png';
    const full = '众创指购AI智能解梦分析系统企业版';
    const entry = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司', softwareFullName: full, softwareShortName: '众创指购AI' };
    const raw = [
      { label: '截图', rows: [[{ t: '见图\u0001KHIMG\u0001' + encodeURIComponent('APP电子版权证书') + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001' }]], opt: null, ocr: false },
      { label: '登记号', rows: [[{ t: '2026SA0129087' }]], auto: true, sourceSrc: src }
    ];
    const c = H.el('div', { class: 'khin-item' }, []);
    c.innerHTML = KH.Fetch.rowsToTableHtml([{ label: '主标题', rows: [[{ t: full }]] }].concat(raw), { regNow: now, regStore: { '2026SA0129087': entry } });
    /* 真实面板的表格过 safeNoteTable：class 只保留 kh-* 前缀，is-name 会被剥离。
     * 这里按同一规则去掉 is-name 模拟清洗结果；旧实现此时查不到全名行。 */
    const nameRow = c.querySelector('.kh-auto-name');
    const marked = nameRow.querySelectorAll('.is-name');
    eq(marked.length, 1, '渲染输出的全名行带 is-name（旧别名）');
    eq(marked[0].classList.contains('kh-auto-full'), true, '全名行同时带白名单保留的 kh-auto-full');
    marked[0].classList.remove('is-name');
    eq(nameRow.querySelectorAll('.is-name').length, 0, '清洗后 is-name 不复存在');
    R.applyNameFocus(c, entry);
    eq(nameRow.getAttribute('data-kh-name-focus'), 'hit', '全名与主标题完全相同必须判命中（清洗后仍能找到全名行）');
    eq(nameRow.querySelector('.kh-auto-full').querySelectorAll('mark').length, 1, '命中后全名行包 mark');
    eq(nameRow.querySelector('.kh-auto-full mark').textContent, full, 'mark 覆盖完整标题');
    eq(String(nameRow.style.backgroundColor || ''), '', '命中不铺橘红底');
    /* 只有全称、没有简称的命中场景同样成立。 */
    const solo = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司', softwareFullName: full, softwareShortName: '' };
    const cSolo = H.el('div', { class: 'khin-item' }, []);
    cSolo.innerHTML = KH.Fetch.rowsToTableHtml([{ label: '主标题', rows: [[{ t: full }]] }].concat(raw), { regNow: now, regStore: { '2026SA0129087': solo } });
    const rSolo = cSolo.querySelector('.kh-auto-name');
    rSolo.querySelectorAll('.is-name').forEach((el) => el.classList.remove('is-name'));
    R.applyNameFocus(cSolo, solo);
    eq(rSolo.getAttribute('data-kh-name-focus'), 'hit', '只有全称时全名=主标题也必须命中');
    eq(rSolo.querySelector('.kh-auto-full mark').textContent, full);
    /* 清洗后全名不包含、简称包含：简称单独命中，不因全名无命中判整行失败。 */
    const c2 = H.el('div', { class: 'khin-item' }, []);
    c2.innerHTML = KH.Fetch.rowsToTableHtml([{ label: '主标题', rows: [[{ t: '众创指购AI' }]] }].concat(raw), { regNow: now, regStore: { '2026SA0129087': entry } });
    const r2 = c2.querySelector('.kh-auto-name');
    r2.querySelectorAll('.is-name').forEach((el) => el.classList.remove('is-name'));
    R.applyNameFocus(c2, entry);
    eq(r2.getAttribute('data-kh-name-focus'), 'hit');
    eq(r2.querySelectorAll('.kh-auto-short mark').length, 1, '简称行命中');
    const noteSrc = read('src/features/important-note.js');
    truthy(/function noteSafeClass[\s\S]{0,320}\/\^\(\?:kh-\[a-z0-9-\]\+/.test(noteSrc), '清洗器 class 白名单只放行 kh-* 前缀');
  });

  await test('★ 回归（2.0.24.18）：面板白名单净化必须保留著作权人多选菜单的按钮选项', () => {
    const noteSrc = read('src/features/important-note.js');
    const allowM = /const NOTE_ALLOWED_TAGS = new Set\(\[([\s\S]*?)\]\);/.exec(noteSrc);
    const dropM = /const NOTE_DROP_TAGS = new Set\(\[([\s\S]*?)\]\);/.exec(noteSrc);
    truthy(allowM && allowM[1].indexOf("'BUTTON'") >= 0, 'NOTE_ALLOWED_TAGS 必须放行 BUTTON（否则 .kh-owner-opt 全被丢掉，真实面板下拉为空）');
    truthy(dropM && dropM[1].indexOf("'BUTTON'") < 0, 'NOTE_DROP_TAGS 不能再丢弃 BUTTON');
    /* 净化规则仍只保留白名单属性：事件属性/内联样式一律不进 DOM。 */
    truthy(/function noteSafeAttr[\s\S]{0,900}if \(n\.indexOf\('data-'\) === 0\) return \/\^data-kh\[a-z0-9-\]\*\$\/\.test\(n\) \? v : null/.test(noteSrc), 'data-* 只放行 data-kh*');
    /* 行为验证：两著作权人的 rowsToTableHtml 里，菜单内应有两个可点击选项。 */
    const now = 1800000000000;
    const src = 'https://example.test/cert.png';
    const entry = { state: 'hit', at: now - 1000, owners: '南京大耳狗科技有限公司,南京大耳狗传媒有限公司', softwareFullName: '示范软件', softwareShortName: '' };
    const raw = [
      { label: '截图', rows: [[{ t: '见图\u0001KHIMG\u0001' + encodeURIComponent('证书') + '|' + encodeURIComponent(src) + '\u0001ENDIMG\u0001' }]], opt: null, ocr: false },
      { label: '登记号', rows: [[{ t: '2026SA0129087' }]], auto: true, sourceSrc: src }
    ];
    const c = H.el('div', { class: 'khin-item' }, []);
    c.innerHTML = KH.Fetch.rowsToTableHtml(raw, { regNow: now, regStore: { '2026SA0129087': entry } });
    const opts = c.querySelectorAll('.kh-auto-owner .kh-owner-opt');
    eq(opts.length, 2, '多著作权人菜单应有 2 个 .kh-owner-opt 按钮');
    eq(opts.map((o) => o.textContent).join('|'), '南京大耳狗科技有限公司|南京大耳狗传媒有限公司', '两项名称都要在菜单里');
  });

  await test('★ 著作权人 ↔ 开发者比对：多个著作权人任一命中即一致，全不命中不一致，缺项或弱证据无法核实', () => {
    const C = KH.Compare;
    const hit = R.ownerCompareState('南京大耳狗科技有限公司', '南京大耳狗传媒有限公司、南京大耳狗科技有限公司、多的公司');
    eq(hit.state, 'same', '多个著作权人中只要有一个对上就算一致');
    eq(hit.color, C.colorOf('same'), '一致用比对的成功色');
    eq(hit.matched, '南京大耳狗科技有限公司');
    const bad = R.ownerCompareState('甲科技有限公司', '乙科技有限公司、丙信息科技有限公司');
    eq(bad.state, 'diff', '全部对不上就是不一致');
    eq(bad.color, C.colorOf('diff'), '不一致用比对的失败色');
    eq(R.ownerCompareState('', '乙科技有限公司').state, 'unknown', '没有开发者无法核实');
    eq(R.ownerCompareState('甲科技有限公司', '').state, 'unknown', '没有官方著作权人无法核实');
    eq(R.ownerCompareState('甲', '甲科技有限公司').state, 'unknown', '证据太弱不能给一致/不一致');
    eq(R.ownerCompareState('甲', '甲科技有限公司').color, C.colorOf('unknown'), '无法核实用中性色');
    const src = read('src/features/reg-verify.js');
    truthy(/\.kh-auto-kids \.kh-auto-kv\[data-kh-kind="owner"\]/.test(src), '只给官方著作权人子项单元格着色');
    truthy(/data-kh-owner-compare/.test(src) && /st === 'ok' \? entry : null/.test(src), '只在编号核验命中时写入比对结论');
    truthy(/S\.labelsOf\(tds\[0\]\)/.test(src) && /=== '开发者'/.test(src), '开发者与其它字段合并成一行时仍能取到开发者值');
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
