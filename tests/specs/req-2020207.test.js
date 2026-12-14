/**
 * 2.0.20.7 · 用户 m18169：① 登记号默认可复制；③ 深查缓存读完再决定入队。
 * 2026-12-14 用户改口径：复制按钮会遮挡内容，改成「点登记号内容直接复制」——
 *   - 不再生成 .kh-val-copy 按钮，反馈只让被点区域底色闪绿；
 *   - 顶层「登记号」值格与自动抓取进表的 .kh-auto-kv 子项都支持；
 *   - 点核验徽标、折叠摘要、截图、其他字段不触发复制；复制的纯值不带徽标文字。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

function mk(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

/* 卡片里是「容器 > table」，decorateCopyFields 按容器找表（querySelectorAll 不含自身）。 */
function makeTable(rows) {
  const wrap = mk('div', 'khin-item');
  const tb = mk('table', 'kh-table kh-table-fetch');
  rows.forEach((r) => {
    const tr = mk('tr');
    tr.appendChild(mk('td', 'kh-table-label', r[0]));
    tr.appendChild(mk('td', '', r[1]));
    tb.appendChild(tr);
  });
  wrap.appendChild(tb);
  return wrap;
}

function stubClipboard() {
  const box = { copied: [] };
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: (t) => { box.copied.push(String(t)); return Promise.resolve(); } } },
    configurable: true,
  });
  return box;
}

function restoreNavigator() {
  Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const N = KH.ImportantNote;
  const copySrc = fs.readFileSync(path.join(__dirname, '../../src/features/important-note.js'), 'utf8');

  suite('登记号点击内容直接复制（2026-12-14 取代复制按钮）');

  await test('登记号值格可点内容复制，不生成按钮；开发者行不标', () => {
    const tb = makeTable([['登记号', '2026SR1068812'], ['开发者', '广州酷宠物联科技有限公司']]);
    N._decorateCopyFields(tb);
    const rows = tb.querySelectorAll('tr');
    const regTd = rows[0].querySelectorAll('td')[1];
    const devTd = rows[1].querySelectorAll('td')[1];
    eq(regTd.querySelector('.kh-val-copy'), null, '登记号行不再有遮挡按钮');
    eq(regTd.getAttribute('data-kh-clickcopy'), '1', '登记号值格本身可点复制');
    truthy(regTd.classList.contains('kh-val-copy-host'), '值格带可复制光标标记');
    eq(regTd.getAttribute('tabindex'), '0', '键盘可以 Tab 到登记号值格');
    eq(devTd.getAttribute('data-kh-clickcopy'), null, '开发者行不该变成可复制区域');
    eq(devTd.querySelector('.kh-val-copy'), null, '开发者行没有复制按钮');
  });

  await test('点登记号值格复制纯文本，并给出无遮挡的已复制反馈', async () => {
    const tb = makeTable([['登记号', '2026SR1068812']]);
    N._decorateCopyFields(tb);
    const tdV = tb.querySelectorAll('tr')[0].querySelectorAll('td')[1];
    const c = stubClipboard();
    try {
      tdV.dispatchEvent({ type: 'click', target: tdV, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.join('|'), '2026SR1068812', '点值格复制完整登记号');
      eq(tdV.getAttribute('data-kh-copied'), '1', '单元格底色回执出现');
    } finally { restoreNavigator(); }
  });

  await test('复制的是完整值（优先 data-khfull），点内层值盒不重复触发', async () => {
    const tb = makeTable([['登记号', '2026SR1068…']]);
    const tdV = tb.querySelectorAll('tr')[0].querySelectorAll('td')[1];
    tdV.textContent = '';
    const box = mk('div', 'kh-val-box', '2026SR1068…');
    box.setAttribute('data-khfull', '2026SR1068812');
    tdV.appendChild(box);
    N._decorateCopyFields(tb);
    eq(tdV.querySelector('.kh-val-copy'), null, '不生成按钮');
    eq(box.getAttribute('data-kh-clickcopy'), '1', '内层值盒可直接点');
    const c = stubClipboard();
    try {
      box.dispatchEvent({ type: 'click', target: box, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.join('|'), '2026SR1068812', '复制完整登记号且只复制一次');
      eq(box.getAttribute('data-kh-copied'), '1', '反馈落在被点的值盒上');
    } finally { restoreNavigator(); }
  });

  await test('重复装饰不叠按钮、不叠监听', async () => {
    const tb = makeTable([['登记号', '2021SR0001']]);
    N._decorateCopyFields(tb);
    N._decorateCopyFields(tb);
    const tdV = tb.querySelectorAll('tr')[0].querySelectorAll('td')[1];
    eq(tb.querySelectorAll('.kh-val-copy').length, 0, '没有任何复制按钮');
    const c = stubClipboard();
    try {
      tdV.dispatchEvent({ type: 'click', target: tdV, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.length, 1, '同一格只绑定一次复制');
    } finally { restoreNavigator(); }
  });

  await test('自动抓取子项登记号：点值复制纯编号，徽标/摘要/其他字段不触发，键盘也能用', async () => {
    const wrap = mk('div', 'khin-item');
    const tb = mk('table', 'kh-table kh-table-fetch');
    const tr = mk('tr');
    tr.appendChild(mk('td', 'kh-table-label', '截图'));
    const td = mk('td', '');
    const shot = mk('img');
    shot.setAttribute('alt', 'APP 电子版权认证证书');
    td.appendChild(shot);
    const details = mk('details', 'kh-auto-kids');
    details.open = true;
    const summary = mk('summary', '', '自动识别2 项');
    details.appendChild(summary);
    const list = mk('div', 'kh-auto-list');
    const ownerKv = mk('div', 'kh-auto-kv');
    ownerKv.appendChild(mk('span', 'kh-auto-k', '著作权人'));
    const ownerV = mk('span', 'kh-auto-v', '南京大耳狗科技有限公司');
    ownerKv.appendChild(ownerV);
    const regKv = mk('div', 'kh-auto-kv');
    regKv.appendChild(mk('span', 'kh-auto-k', '登记号'));
    const regV = mk('span', 'kh-auto-v', '2026SA0129087');
    regKv.appendChild(regV);
    list.appendChild(ownerKv);
    list.appendChild(regKv);
    details.appendChild(list);
    td.appendChild(details);
    const badge = mk('button', 'khin-reg-flag', '核验入口');
    badge.type = 'button';
    regV.appendChild(badge);
    tr.appendChild(td);
    tb.appendChild(tr);
    wrap.appendChild(tb);

    N._decorateCopyFields(wrap);
    eq(wrap.querySelectorAll('.kh-val-copy').length, 0, '自动子项也不挂按钮');
    eq(regV.getAttribute('data-kh-clickcopy'), '1', '登记号自动子项的值可直接点复制');
    eq(regV.getAttribute('role'), 'button', '自动子项的值有按钮语义');
    eq(ownerV.getAttribute('data-kh-clickcopy'), null, '著作权人等其他子项不变成复制区');
    const c = stubClipboard();
    try {
  badge.dispatchEvent({ type: 'click', stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.length, 0, '点核验徽标不触发复制，徽标仍走自己的核验入口');
      summary.dispatchEvent({ type: 'click', stopPropagation() {} });
      td.dispatchEvent({ type: 'click', stopPropagation() {} });
      shot.dispatchEvent({ type: 'click', stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.length, 0, '点折叠摘要/截图/其他字段都不复制');
      regV.dispatchEvent({ type: 'click', target: regV, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.join('|'), '2026SA0129087', '点登记号值复制纯编号，剥掉徽标文字');
      eq(regV.getAttribute('data-kh-copied'), '1', '值区域底色反馈出现');
      regV.dispatchEvent({ type: 'keydown', key: 'Enter', target: regV, preventDefault() {}, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.length, 2, '键盘 Enter 同样可以复制');
    } finally { restoreNavigator(); }
  });

  await test('契约：缓存读完再入队，复制入口不再创建按钮', () => {
    truthy(copySrc.indexOf('const waiting = !!(auto && key && retry && ready && !this._riskLoading);') >= 0, '入队判据要排除「缓存还没读完」');
    truthy(copySrc.indexOf('const waiting = !!(auto && key && retry && ready);') < 0, '旧判据要消失');
    truthy(copySrc.indexOf('FIELD_COPY_LABELS') >= 0, '登记号字段清单要存在');
    eq(copySrc.split('decorateCopyFields(el);').length - 1, 2, '两处卡片渲染都要挂');
    eq(copySrc.indexOf("btn.className = 'kh-val-copy'"), -1, '不再创建绝对定位复制按钮');
    truthy(copySrc.indexOf('kh-auto-kv') >= 0, '已覆盖自动子项 .kh-auto-kv');
    truthy(copySrc.indexOf('data-kh-copied') >= 0, '保留无遮挡的已复制反馈');
  });

  suite('2.0.20.7 · 隐私证书文案与自动补抓 / 清空深查记忆');

  await test('② 证书被拦时，失败说明要点明「继续前往」并承诺自动重试', () => {
    const pol = fs.readFileSync(path.join(__dirname, '../../background/policy.js'), 'utf8');
    truthy(pol.indexOf('这类失败多半是证书问题（证书域名不匹配 / 自签 / 过期）') >= 0, '要写明多半是证书问题');
    truthy(pol.indexOf('也不能替你点「继续前往」') >= 0, '要把硬边界说清');
    truthy(pol.indexOf('net::ERR_') >= 0, '要认浏览器网络级错误');
  });

  await test('② 失败后自动再试：8s→16s→32s 退避、最多 6 次且整页 12 次预算，成功后清计数', () => {
    truthy(copySrc.indexOf('this.schedulePolicyRetry(url, table, fields, NC);') >= 0, '失败要点亮自动重试');
    truthy(copySrc.indexOf('if (this._policyRetry) this._policyRetry.delete(url);') >= 0, '成功要清计数');
    truthy(copySrc.indexOf('if (n > 6) return;') >= 0, '最多 6 次');
    truthy(copySrc.indexOf('const wait = Math.min(32000, 8000 * Math.pow(2, n - 1));') >= 0, '指数退避');
    truthy(copySrc.indexOf('this._policyRetryBudget = 12') >= 0, '整页总预算');
    truthy(copySrc.indexOf('}, wait);') >= 0, '按退避间隔重试');
  });

  await test('③ 清空深查记忆：只删本机 khRiskAuditV1，不碰其它设置', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../options/options.html'), 'utf8');
    const opt = fs.readFileSync(path.join(__dirname, '../../options/options.js'), 'utf8');
    truthy(html.indexOf('id="btn-risk-clear"') >= 0, '设置页要有清空按钮');
    truthy(html.indexOf('不随账号同步、不上传服务器') >= 0, '要写明只存本机');
    truthy(opt.indexOf("chrome.storage.local.remove('khRiskAuditV1'") >= 0, '只删这一条缓存');
    truthy(opt.indexOf('chrome.storage.sync') < 0, '绝不能用同步存储');
  });

  suite('2.0.20.8 · 复制不带按钮文字（用户 m18954，现无按钮但仍剥掉自有 UI）');

  await test('点登记号的值，粘贴出来只有值、不带「核验」等附加文字', async () => {
    const wrap = makeTable([['登记号', '2026SR1068812']]);
    const tdV = wrap.querySelectorAll('tr')[0].querySelectorAll('td')[1];
    const badge = mk('button', 'khin-reg-flag', '已核验');
    tdV.appendChild(badge);
    N._decorateCopyFields(wrap);
    const c = stubClipboard();
    try {
      tdV.dispatchEvent({ type: 'click', target: tdV, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 0));
      eq(c.copied.join('|'), '2026SR1068812', '值里不许混进核验徽标文字');
    } finally { restoreNavigator(); }
  });

  await test('契约：cellValue 的剥离清单保留旧复制按钮兜底', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/features/compare/sources.js'), 'utf8');
    truthy(src.indexOf('.kh-table-more, .kh-val-copy') >= 0, '旧按钮类名仍要在剥离清单里');
  });
};
