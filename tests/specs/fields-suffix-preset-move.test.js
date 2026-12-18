/* tests/specs/fields-suffix-preset-move.test.js — 临时默认 / 排列体验（统一配置弹窗版）
 * 旧右栏与旧快加位置下拉已淘汰；保留原数据写回与「不改已有、仅本次生效」意图。 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const FM = KH.FieldMap;
  const mk = (key, val) => KH.ui.Fields.create(FM.byKey(key), val || '', {});
  const lastModal = () => {
    const all = document.body.querySelectorAll('.kh-modal');
    return all[all.length - 1];
  };
  const open = (ctrl) => {
    ctrl.el.querySelector('.kh-list-btn').dispatchEvent({ type: 'click' });
    return lastModal();
  };
  const click = (el) => { truthy(el, '要能找到可点击元素'); el.dispatchEvent({ type: 'click' }); return el; };
  const change = (el, v) => { truthy(el, '要能找到控件'); el.value = v; el.dispatchEvent({ type: 'change' }); };
  const check = (el, on) => { truthy(el, '要能找到复选框'); el.checked = !!on; el.dispatchEvent({ type: 'change' }); };
  const valOf = (el) => String(el.value != null ? el.value : (el.getAttribute('value') || ''));
  const names = (modal) => modal.querySelectorAll('.kh-list-val').map(valOf);
  const cfgOf = () => lastModal().querySelector('.kh-cfg-root');
  const confirmCfg = () => click(lastModal().querySelector('.kh-cfg-confirm'));
  const setFetch = (raw) => {
    let face = document.body.querySelector('[data-for="fld-fetchLabels"]');
    if (!face) { face = document.createElement('div'); document.body.appendChild(face); face.setAttribute('data-for', 'fld-fetchLabels'); }
    face.setAttribute('data-raw', raw);
  };
  const saveList = async (ctrl) => {
    const b = lastModal().querySelector('.kh-modal-foot .kh-btn-primary');
    truthy(b, '列表底部要有保存修改');
    b.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 0));
    return ctrl.read();
  };
  const add = (modal, text) => {
    const inp = modal.querySelector('.kh-list-add');
    inp.value = text;
    inp.dispatchEvent({ type: 'keydown', key: 'Enter' });
  };
  const futureCfg = (modal) => { click(modal.querySelector('.kh-list-futurebtn')); return cfgOf(); };

  suite('新测试版需求③⑤ · 统一配置弹窗的临时默认与排序（新工作台）');

  await test('③ 抓取后续字段：界面配置本批取值后缀 → 一次加多个词统一套用并正确落盘', async () => {
    const ctrl = mk('fetchLabels', '旧字段@2');
    const modal = open(ctrl);
    const cfg = futureCfg(modal);
    check(cfg.querySelector('.kh-cfg-check input[data-kh="suffixOn"]'), true);
    change(cfg.querySelector('select[data-kh="posMode"]'), 'nth');
    const nth = cfg.querySelector('input[data-kh="offsetN"]');
    nth.value = '3'; nth.dispatchEvent({ type: 'input' });
    confirmCfg();
    add(modal, '新字段|又一个');
    eq(names(modal).join('|'), '旧字段|新字段|又一个');
    eq(await saveList(ctrl), '旧字段@2|新字段@3|又一个@3', '已有原样保留，仅新增套用');
    KH.ui.Modal.closeAll();
  });

  await test('③ 本批设置只作用于新增、不改已有行，关掉弹窗即失效（不是预设、不落盘）', () => {
    const ctrl = mk('fetchLabels', '旧字段');
    const modal = open(ctrl);
    eq(modal.querySelector('.kh-list-futurebtn').textContent, '新加时套用 · 0项', '初始无默认');
    const cfg = futureCfg(modal);
    check(cfg.querySelector('.kh-cfg-check input[data-kh="suffixOn"]'), true);
    change(cfg.querySelector('select[data-kh="posMode"]'), 'nth');
    const nth = cfg.querySelector('input[data-kh="offsetN"]');
    nth.value = '2'; nth.dispatchEvent({ type: 'input' });
    confirmCfg();
    eq(modal.querySelector('.kh-list-futurebtn').textContent, '新加时套用 · 1项');
    add(modal, '新字段');
    eq(modal.querySelectorAll('.kh-list-row')[0].querySelector('.kh-list-summary').textContent.indexOf('默认右邻') >= 0, true, '旧行不改');
    eq(ctrl.read(), '旧字段', '确认新加时套用不等于保存列表，未点保存不落盘');
    KH.ui.Modal.closeAll();
    const again = open(mk('fetchLabels', ''));
    eq(again.querySelector('.kh-list-futurebtn').textContent, '新加时套用 · 0项', '重新打开回到默认');
    KH.ui.Modal.closeAll();
  });

  await test('③ 图片命中关键词：临时默认可配指向 + 进表，连续新增统一生效（不保存后缀）', async () => {
    setFetch('开发者#图|说明');
    const ctrl = mk('imgOcrKeyword', '');
    const modal = open(ctrl);
    const cfg = futureCfg(modal);
    check(cfg.querySelector('input[data-kh="pointOn"]'), true);
    const dev = cfg.querySelectorAll('.kh-cfg-point .kh-cfg-cap').filter((b) => b.textContent === '开发者')[0];
    truthy(dev, '候选指向开发者');
    click(dev);
    change(cfg.querySelector('select[data-kh="inTable"]'), 'on');
    confirmCfg();
    eq(modal.querySelector('.kh-list-futurebtn').textContent, '新加时套用 · 2项');
    add(modal, '一对一|二对二');
    eq(await saveList(ctrl), '一对一@开发者#表|二对二@开发者#表', '仅写入 @字段 与 #表');
    KH.ui.Modal.closeAll();
  });

  await test('③ 图上须有的字段值：临时默认可配取值后缀 + 指向 + 进表', async () => {
    setFetch('开发者#图|截图#图');
    const ctrl = mk('imgOcrNeed', '');
    const modal = open(ctrl);
    const cfg = futureCfg(modal);
    check(cfg.querySelector('.kh-cfg-check input[data-kh="suffixOn"]'), true);
    change(cfg.querySelector('select[data-kh="imgMode"]'), '#图');
    check(cfg.querySelector('input[data-kh="pointOn"]'), true);
    const dev = cfg.querySelectorAll('.kh-cfg-point .kh-cfg-cap').filter((b) => b.textContent === '开发者')[0];
    truthy(dev, '候选指向开发者');
    click(dev);
    change(cfg.querySelector('select[data-kh="inTable"]'), 'on');
    confirmCfg();
    add(modal, '开发者|版本号');
    const out = await saveList(ctrl);
    eq(out, '开发者#图@开发者#表|版本号#图@开发者#表', '取值后缀 + 指向 + 进表统一写入');
    KH.ui.Modal.closeAll();
  });

  await test('③ 普通词条列表不出现临时默认入口；关闭重开不保留临时设置', () => {
    const plain = open(mk('text', '普通'));
    falsy(plain.querySelector('.kh-list-futurebtn'), '普通词条没有新加时套用');
    falsy(plain.querySelector('.kh-list-configbtn'), '普通词条没有配置弹窗');
    eq(plain.querySelectorAll('.kh-list-row').length, 1);
    KH.ui.Modal.closeAll();
  });

  await test('⑤ 抓取字段快加：连续多条保持输入顺序，单列行内可见', async () => {
    const ctrl = mk('fetchLabels', 'A|B');
    const modal = open(ctrl);
    add(modal, 'C'); add(modal, 'D');
    eq(names(modal).join('|'), 'A|B|C|D', '连续新增保持输入顺序');
    eq(await saveList(ctrl), 'A|B|C|D', '顺序写回');
    KH.ui.Modal.closeAll();
  });

  await test('⑤ 批量移动：勾选同类移到目标之前/之后，确认高亮保留选中并落盘', async () => {
    const ctrl = mk('fetchLabels', 'A|B|C|D');
    const modal = open(ctrl);
    const cbs = modal.querySelectorAll('.kh-list-cb');
    check(cbs[1], true); check(cbs[2], true);
    click(modal.querySelector('[data-action="move-selected"]'));
    const target = modal.querySelectorAll('.kh-move-cand').filter((b) => b.textContent.indexOf('A') >= 0)[0];
    truthy(target, '目标胶囊有 A');
    click(target);
    change(modal.querySelector('.kh-move-where'), 'after');
    click(modal.querySelector('.kh-move-confirm'));
    eq(names(modal).join('|'), 'A|B|C|D', '块内保序移到 A 之后');
    eq(modal.querySelectorAll('.kh-list-row').filter((r) => r.classList.contains('is-picked')).length, 2, '确认后保留选中');
    truthy(modal.querySelectorAll('.kh-list-row').some((r) => r.classList.contains('kh-list-flash')), '确认后有高亮');
    eq(await saveList(ctrl), 'A|B|C|D', '移动后的顺序写回');
    KH.ui.Modal.closeAll();
  });

  await test('⑤ 行内快捷排序：置顶/上移/下移/置底不需要拖动，连续操作按最新顺序', async () => {
    const ctrl = mk('fetchLabels', 'A|B|C|D');
    const modal = open(ctrl);
    click(modal.querySelectorAll('.kh-list-row')[2].querySelector('[data-action="top"]'));
    eq(names(modal).join('|'), 'C|A|B|D', '置顶');
    click(modal.querySelectorAll('.kh-list-row')[0].querySelector('[data-action="down"]'));
    eq(names(modal).join('|'), 'A|C|B|D', '下移按最新顺序');
    click(modal.querySelectorAll('.kh-list-row')[1].querySelector('[data-action="bottom"]'));
    eq(names(modal).join('|'), 'A|B|D|C', '置底');
    eq(await saveList(ctrl), 'A|B|D|C', '排序结果写回');
    KH.ui.Modal.closeAll();
  });
};
