/* tests/specs/list-search-hit.test.js — 单列工作台筛选（2026-12-18 契约迁移）
 * 旧 .kh-lrow/.kh-list-filter/.kh-list-hit 搜索高亮 UI 已随两栏检查器淘汰；
 * 关键能力保留：筛选口径覆盖名字/取值/指向/进表/摘要、计数报总数与筛中数、无结果可一键清空。 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const FM = KH.FieldMap;
  const lastModalEl = () => {
    const all = document.body.querySelectorAll('.kh-modal');
    return all[all.length - 1];
  };
  const open = (key, val) => {
    const ctrl = KH.ui.Fields.create(FM.byKey(key), val || '', {});
    ctrl.el.querySelector('.kh-list-btn').dispatchEvent({ type: 'click' });
    const modal = lastModalEl();
    return { ctrl: ctrl, modal: modal, box: modal.querySelector('.kh-list-workbench') };
  };
  const rowsOf = (box) => box.querySelectorAll('.kh-list-row');
  const type = (box, q) => {
    const f = box.querySelector('.kh-list-search');
    f.value = q;
    f.dispatchEvent({ type: 'input' });
    return f;
  };
  const countOf = (box) => String(box.querySelector('.kh-list-count').textContent);
  const nameOf = (box) => {
    const n = box.querySelector('.kh-list-name');
    return n.value !== undefined ? n.value : n.getAttribute('value');
  };

  suite('列表工作台 · 筛选与计数');

  await test('★ 不筛选时计数报总数，勾选后追加已选数', () => {
    const o = open('fetchLabels', '开发者#图|设计师');
    eq(countOf(o.box), '共 2 项', '未筛选且未勾选只报总数');
    const cb = o.box.querySelectorAll('.kh-list-cb')[0];
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    eq(countOf(o.box), '共 2 项 · 已选 1', '勾选后追加已选数');
    KH.ui.Modal.closeAll();
  });

  await test('★ 筛选时计数报总数与筛中数，数字随筛选词/清空变化', () => {
    const o = open('fetchLabels', '开发者#图|设计师');
    type(o.box, '开发');
    eq(countOf(o.box), '共 2 项 · 筛中 1 项');
    type(o.box, '');
    eq(countOf(o.box), '共 2 项', '清空后不残留筛中数');
    KH.ui.Modal.closeAll();
  });

  await test('★ 名字筛选：只渲染命中的行，其余不占列表', () => {
    const o = open('fetchLabels', '开发者#图|设计师');
    type(o.box, '设计');
    eq(rowsOf(o.box).length, 1, '只保留命中的那一条');
    eq(nameOf(o.box), '设计师');
    KH.ui.Modal.closeAll();
  });

  await test('★ 命中在取值后缀：按 raw 后缀筛也能找到', () => {
    const o = open('fetchLabels', '开发者#图|设计师');
    type(o.box, '#图');
    eq(rowsOf(o.box).length, 1);
    eq(nameOf(o.box), '开发者');
    KH.ui.Modal.closeAll();
  });

  await test('★ 命中在摘要（比对/进表）：仍属筛选口径，不只搜名字', () => {
    const o = open('imgOcrKeyword', '甲@开发者#表|乙');
    type(o.box, '比对：否');
    truthy(rowsOf(o.box).length >= 1, '摘要里的比对状态可被筛到');
    eq(nameOf(o.box), '甲@开发者');
    KH.ui.Modal.closeAll();
  });

  await test('★ 指向字段命中：图片词按 @ 指向里的字段名筛', () => {
    const o = open('imgOcrKeyword', '甲@字段A|乙@字段B');
    type(o.box, '字段B');
    eq(rowsOf(o.box).length, 1);
    eq(nameOf(o.box), '乙@字段B');
    KH.ui.Modal.closeAll();
  });

  await test('★ 零命中：说清筛选词并一键清空，所有行回来且勾选不丢', () => {
    const o = open('fetchLabels', '开发者#图|设计师');
    const cb = o.box.querySelectorAll('.kh-list-cb')[0];
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    type(o.box, 'zzz');
    eq(rowsOf(o.box).length, 0, '无命中不渲染行');
    const noRes = o.box.querySelector('.kh-list-nores');
    truthy(noRes, '要有零结果条');
    truthy(String(noRes.textContent).indexOf('zzz') >= 0, '要说清筛的是哪个词');
    eq(countOf(o.box), '共 2 项 · 筛中 0 项 · 已选 1', '计数老实报 0 且保住已选数');
    noRes.querySelector('.kh-list-nores-btn').dispatchEvent({ type: 'click' });
    eq(String(o.box.querySelector('.kh-list-search').value), '', '一键清空要真的清掉筛选词');
    eq(rowsOf(o.box).length, 2, '清空后行全回来');
    eq(countOf(o.box), '共 2 项 · 已选 1', '筛选期间未隐式丢勾选');
    KH.ui.Modal.closeAll();
  });
};
