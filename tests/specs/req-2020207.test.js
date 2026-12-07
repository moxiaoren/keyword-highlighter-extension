/**
 * 2.0.20.7 · 用户 m18169：① 登记号默认带复制按钮；③ 深查缓存读完再决定入队。
 * ----------------------------------------------------------------------------
 * ①：自动抓取进表的「登记号」一行，即使没勾「只展示一行」，值格也要有复制按钮；
 *    其他字段（开发者等）不加。
 * ③：缓存是异步读的，读回来之前 _riskMap 为空、retry 恒真 ⇒ 明明查过也会再发一次；
 *    入队判据加 !this._riskLoading（读完会 refresh 重画，命中缓存就不再发）。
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
  const tb = mk('table', 'kh-table-fetch');
  rows.forEach((r) => {
    const tr = mk('tr');
    tr.appendChild(mk('td', 'kh-table-label', r[0]));
    tr.appendChild(mk('td', '', r[1]));
    tb.appendChild(tr);
  });
  wrap.appendChild(tb);
  return wrap;
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const N = KH.ImportantNote;
  const copySrc = fs.readFileSync(path.join(__dirname, '../../src/features/important-note.js'), 'utf8');

  suite('登记号默认复制（2.0.20.7）');

  await test('登记号行有复制按钮，开发者行没有', () => {
    const tb = makeTable([['登记号', '2026SR1068812'], ['开发者', '广州酷宠物联科技有限公司']]);
    N._decorateCopyFields(tb);
    const rows = tb.querySelectorAll('tr');
    const regBtn = rows[0].querySelectorAll('td')[1].querySelector('.kh-val-copy');
    const devBtn = rows[1].querySelectorAll('td')[1].querySelector('.kh-val-copy');
    truthy(regBtn, '登记号值格应该有复制按钮');
    eq(regBtn.hidden, false, '按钮要显示出来');
    eq(devBtn, null, '开发者行不该加复制按钮');
  });

  await test('复制的是完整值（优先 data-khfull）', async () => {
    const tb = makeTable([['登记号', '2026SR1068…']]);
    const tdV = tb.querySelectorAll('tr')[0].querySelectorAll('td')[1];
    const box = mk('div', 'kh-val-box', '2026SR1068…');
    box.setAttribute('data-khfull', '2026SR1068812');
    tdV.appendChild(box);
    N._decorateCopyFields(tb);
    const btn = tdV.querySelector('.kh-val-copy');
    truthy(btn, '要有按钮');
    let copied = '';
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: (t) => { copied = String(t); return Promise.resolve(); } } }, configurable: true });
    btn.dispatchEvent({ type: 'click', stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 0));
    eq(copied, '2026SR1068812', '要复制完整登记号');
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
  });

  await test('重复调用不叠按钮', () => {
    const tb = makeTable([['登记号', '2021SR0001']]);
    N._decorateCopyFields(tb);
    N._decorateCopyFields(tb);
    eq(tb.querySelectorAll('.kh-val-copy').length, 1, '同一格只应有一个按钮');
  });

  await test('契约：缓存读完再入队', () => {
    truthy(copySrc.indexOf('const waiting = !!(auto && key && retry && ready && !this._riskLoading);') >= 0, '入队判据要排除「缓存还没读完」');
    truthy(copySrc.indexOf('const waiting = !!(auto && key && retry && ready);') < 0, '旧判据要消失');
    truthy(copySrc.indexOf('FIELD_COPY_LABELS') >= 0, '登记号字段清单要存在');
    eq(copySrc.split('decorateCopyFields(el);').length - 1, 2, '两处卡片渲染都要挂');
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

  suite('2.0.20.8 · 复制不带按钮文字（用户 m18954）');

  await test('点登记号的复制，粘贴出来只有值、不带「复制」', async () => {
    const tb = makeTable([['登记号', '2026SR1068812']]);
    N._decorateCopyFields(tb);
    const tdV = tb.querySelectorAll('tr')[0].querySelectorAll('td')[1];
    const btn = tdV.querySelector('.kh-val-copy');
    truthy(btn, '要先有按钮');
    let copied = '';
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: (t) => { copied = String(t); return Promise.resolve(); } } }, configurable: true });
    btn.dispatchEvent({ type: 'click', stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 0));
    eq(copied, '2026SR1068812', '值里不许混进按钮文字');
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
  });

  await test('契约：cellValue 的剥离清单包含复制按钮', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/features/compare/sources.js'), 'utf8');
    truthy(src.indexOf('.kh-table-more, .kh-val-copy') >= 0, '复制按钮要在剥离清单里');
  });
};
