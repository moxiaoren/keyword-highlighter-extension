/* tests/specs/fields-suffix-preset-move.test.js — 2026-12-17 新测试版需求③⑤
 * ③ 三个带后缀的列表接入用户级后缀预设（含 @字段 指向）：
 *    · 抓取后续字段（fetchLabels）→ 预设后缀接在字段名后（#图3~ 等）；
 *    · 图片命中关键词（imgOcrKeyword）→ 预设后缀可含 @字段 指向 / #表 / #比；
 *    · 图上须有的字段值（imgOcrNeed）→ 预设后缀可含取值后缀 + @字段 指向 + #表/#比；
 *    · 预设存 chrome.storage.local 的 khSuffixPresetsV1（fetch/img/need），无 storage 时本页内存生效；
 *    · 普通词条（text）不出现预设控件。
 * ⑤ 抓取后续字段排序体验：
 *    · 快加可指定插入位置（末尾/选中行之后/选中行之前/最前）；
 *    · 批量「移动…」：筛选找同类后一次移动到最前/最后/某字段前或后/第 N 位；
 *    · 右侧详情提供 置顶/上移/下移/置底 快捷按钮。
 */
'use strict';
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => require('fs').readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const FM = KH.FieldMap;
  const mk = (key, val) => KH.ui.Fields.create(FM.byKey(key), val || '', {});
  const lastModalEl = () => {
    const all = document.body.querySelectorAll('.kh-modal');
    return all[all.length - 1];
  };
  const openList = (ctrl) => {
    ctrl.el.querySelector('.kh-list-btn').dispatchEvent({ type: 'click' });
    return lastModalEl();
  };
  /* 垫片里 h() 的 value 走 setAttribute，不反射到 .value；真浏览器两者都有。读的时候两边都认。 */
  const valOf = (el) => String(el.value != null ? el.value : (el.getAttribute('value') || ''));
  const optVals = (sel) => sel.children.map((o) => String(o.value != null ? o.value : (o.getAttribute('value') || '')));
  const namesOf = (modal) => modal.querySelectorAll('.kh-list-val').map(valOf);
  const clickText = (scope, text) => {
    const btn = scope.querySelectorAll('button').filter((b) => String(b.textContent).trim() === text)[0];
    truthy(btn, '要能找到按钮：' + text);
    btn.dispatchEvent({ type: 'click' });
    return btn;
  };
  const saveModal = async (ctrl) => {
    const modal = lastModalEl();
    /* 要点底部栏里的「保存」——弹窗正文里还有隐藏面板的 .kh-btn-primary（如「替换选中」），
     * 不能直接 querySelector('.kh-btn-primary')。 */
    const foot = modal.querySelector('.kh-modal-foot');
    const save = foot ? foot.querySelectorAll('.kh-btn-primary')[0] : null;
    truthy(save, '弹窗底部要有保存按钮');
    save.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 0));
    return ctrl.read();
  };
  const ensureFetchFace = (raw) => {
    let face = document.body.querySelector('[data-for="fld-fetchLabels"]');
    if (!face) { face = document.createElement('div'); document.body.appendChild(face); face.setAttribute('data-for', 'fld-fetchLabels'); }
    face.setAttribute('data-raw', raw);
  };

  suite('新测试版需求③⑤ · 用户级后缀预设 / 抓取字段排序');

  await test('③ 抓取后续字段：保存预设（去重）→ 选预设 → 一次加多个词自动带后缀并正确落盘', async () => {
    const ctrl = mk('fetchLabels', '');
    const modal = openList(ctrl);
    const btn = modal.querySelector('.kh-add-preset-btn');
    truthy(btn, '抓取字段列表要有「预设…」按钮');
    const panel = modal.querySelector('.kh-preset-panel');
    truthy(panel && (panel.hidden === true || panel.hasAttribute('hidden')), '预设面板默认收起');
    btn.dispatchEvent({ type: 'click' });
    eq(panel.hidden, false, '点「预设…」要展开面板');
    const ta = modal.querySelector('.kh-preset-ta');
    truthy(ta, '要有预设编辑框');
    ta.value = '#图3~\n^关键词%4\n  #图3~  ';
    modal.querySelector('.kh-preset-save').dispatchEvent({ type: 'click' });
    eq(panel.hidden, true, '保存后收起面板');
    const sel = modal.querySelector('.kh-add-preset');
    truthy(sel, '快加栏要有预设下拉');
    const vals = optVals(sel);
    truthy(vals.indexOf('#图3~') >= 0 && vals.indexOf('^关键词%4') >= 0, '保存的两条预设要出现在下拉里：' + vals.join(' / '));
    eq(vals.filter((v) => v === '#图3~').length, 1, '重复预设要去重');
    eq(vals[0], '', '第一项是「不加预设后缀」');
    sel.value = '#图3~';
    sel.dispatchEvent({ type: 'change' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '开发者|版本号';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(namesOf(modal).join('|'), '开发者|版本号', '行里显示的是干净字段名（后缀解析进取值设置）');
    const saved = await saveModal(ctrl);
    eq(saved, '开发者#图3~|版本号#图3~', '每个新词都要自动带上选中的预设后缀：' + saved);
    eq(add.value, '', '加完清空输入框');
    KH.ui.Modal.closeAll();
  });

  await test('③ 抓取后续字段：不选预设时保持旧行为（不拼后缀）', async () => {
    const ctrl = mk('fetchLabels', '');
    const modal = openList(ctrl);
    const sel = modal.querySelector('.kh-add-preset');
    truthy(optVals(sel).indexOf('#图3~') >= 0, '上一次保存的预设保存在本机配置里，重新打开列表还在');
    sel.value = '';
    sel.dispatchEvent({ type: 'change' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '新字段';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(await saveModal(ctrl), '新字段', '不加预设时只写字段名');
    KH.ui.Modal.closeAll();
  });

  await test('③ 图片命中关键词：预设可含 @字段 指向 + #表，保存为 词@字段#表', async () => {
    ensureFetchFace('开发者|截图');
    const ctrl = mk('imgOcrKeyword', '开发者');
    const modal = openList(ctrl);
    const btn = modal.querySelector('.kh-add-preset-btn');
    truthy(btn, '图片命中关键词列表要有「预设…」按钮');
    btn.dispatchEvent({ type: 'click' });
    modal.querySelector('.kh-preset-ta').value = '@开发者#表';
    modal.querySelector('.kh-preset-save').dispatchEvent({ type: 'click' });
    const sel = modal.querySelector('.kh-add-preset');
    const vals = optVals(sel);
    truthy(vals.indexOf('@开发者#表') >= 0, '预设要出现在下拉里：' + vals.join(' / '));
    sel.value = '@开发者#表';
    sel.dispatchEvent({ type: 'change' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '一对一|高价';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    const saved = await saveModal(ctrl);
    eq(saved, '开发者|一对一@开发者#表|高价@开发者#表', '图片命中词自动带指向与进表标记：' + saved);
    KH.ui.Modal.closeAll();
  });

  await test('③ 图上须有的字段值：预设可含取值后缀 + @字段 指向 + #表', async () => {
    ensureFetchFace('开发者#图|截图#图');
    const ctrl = mk('imgOcrNeed', '开发者');
    const modal = openList(ctrl);
    truthy(modal.querySelector('.kh-add-preset-btn'), '图上须有的字段值列表要有「预设…」按钮');
    modal.querySelector('.kh-add-preset-btn').dispatchEvent({ type: 'click' });
    modal.querySelector('.kh-preset-ta').value = '#图3@开发者#表';
    modal.querySelector('.kh-preset-save').dispatchEvent({ type: 'click' });
    const sel = modal.querySelector('.kh-add-preset');
    truthy(optVals(sel).indexOf('#图3@开发者#表') >= 0, '预设要出现在下拉里');
    sel.value = '#图3@开发者#表';
    sel.dispatchEvent({ type: 'change' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '升级到';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    const saved = await saveModal(ctrl);
    eq(saved, '开发者|升级到#图3@开发者#表', '图上须有的字段值自动带取值后缀与指向：' + saved);
    KH.ui.Modal.closeAll();
  });

  await test('③ 普通词条列表不出现预设/排序控件；预设走 chrome.storage.local（键 khSuffixPresetsV1）', async () => {
    const plain = openList(mk('text', ''));
    falsy(plain.querySelector('.kh-add-preset'), '普通词条不需要后缀预设下拉');
    falsy(plain.querySelector('.kh-add-preset-btn'), '普通词条不需要预设按钮');
    KH.ui.Modal.closeAll();

    /* 测试装置的 chrome.storage.local 是内存实现（global.__MEM__），直接查它验证真正落盘到哪 */
    const mem = global.__MEM__ || {};
    const prevPreset = mem.khSuffixPresetsV1;
    delete mem.khSuffixPresetsV1;
    try {
      const ctrl = mk('fetchLabels', '');
      const modal = openList(ctrl);
      modal.querySelector('.kh-add-preset-btn').dispatchEvent({ type: 'click' });
      modal.querySelector('.kh-preset-ta').value = '@字段A%4~';
      modal.querySelector('.kh-preset-save').dispatchEvent({ type: 'click' });
      const savedObj = mem.khSuffixPresetsV1;
      truthy(savedObj, '要写入 chrome.storage.local 的 khSuffixPresetsV1');
      const arr = savedObj.fetch || [];
      truthy(arr.indexOf('@字段A%4~') >= 0, 'fetch 一类要包含新保存的预设：' + JSON.stringify(savedObj));
      truthy(!savedObj.img || Array.isArray(savedObj.img), '结构按三类分开存，互不覆盖');
      KH.ui.Modal.closeAll();
    } finally {
      if (prevPreset === undefined) delete mem.khSuffixPresetsV1; else mem.khSuffixPresetsV1 = prevPreset;
    }
    /* 预设对象结构必须是按类分桶的普通对象，而不是单一数组（三类后缀语法各不相同） */
    truthy(/PRESET_KEY = 'khSuffixPresetsV1'/.test(read('src/ui/components/fields.js')), '键名常量存在');
    truthy(/presetKind = isTok \? 'fetch' : \(isKv \? \(spec\.suffixChip \? 'need' : 'img'\) : ''\)/.test(read('src/ui/components/fields.js')), '三类映射到三个桶');
  });

  await test('⑤ 抓取后续字段：快加支持 末尾/选中行之后/之前/最前，连续多条保持输入顺序', async () => {
    const ctrl = mk('fetchLabels', '');
    const modal = openList(ctrl);
    const add = modal.querySelector('.kh-list-add');
    const pos = modal.querySelector('.kh-add-pos');
    truthy(pos, '抓取字段快加栏要有插入位置下拉');
    for (const n of ['甲', '乙', '丙']) { add.value = n; add.dispatchEvent({ type: 'keydown', key: 'Enter' }); }
    eq(namesOf(modal).join('|'), '甲|乙|丙', '默认加到末尾');
    const rows = () => modal.querySelectorAll('.kh-lrow');
    /* 选中「乙」（点行里的取值按钮触发 selectRow） */
    rows()[1].querySelector('.kh-lrow-suffix').dispatchEvent({ type: 'click' });
    pos.value = 'before';
    add.value = '乙前1|乙前2';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(namesOf(modal).join('|'), '甲|乙前1|乙前2|乙|丙', '选中行之前插入多条要保持输入顺序');
    pos.value = 'after';
    add.value = '乙后1|乙后2';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(namesOf(modal).join('|'), '甲|乙前1|乙前2|乙|乙后1|乙后2|丙', '选中行之后插入多条要保持输入顺序');
    pos.value = 'front';
    add.value = '头1|头2';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(namesOf(modal).join('|'), '头1|头2|甲|乙前1|乙前2|乙|乙后1|乙后2|丙', '加到最前且多条保持输入顺序');
    eq(await saveModal(ctrl), '头1|头2|甲|乙前1|乙前2|乙|乙后1|乙后2|丙', '保存顺序与列表一致');
    KH.ui.Modal.closeAll();
  });

  await test('⑤ 批量移动：勾选同类一次移到最前 / 某字段之后 / 第 N 位并落盘', async () => {
    const ctrl = mk('fetchLabels', '开发者|软著名称|版本号|软著著作权人|登记号');
    const modal = openList(ctrl);
    const cbs = modal.querySelectorAll('.kh-list-cb');
    eq(cbs.length, 5, '应有 5 行');
    /* 每次重查：批量移动后 renderAll 会重建行 DOM，旧复选框已脱离文档 */
    const pickAt = (idxs) => modal.querySelectorAll('.kh-list-cb').forEach((cb, i) => {
      cb.checked = idxs.indexOf(i) >= 0;
      cb.dispatchEvent({ type: 'change' });
    });
    const optVal = (o) => (o.value != null ? String(o.value) : String(o.getAttribute('value')));
    pickAt([1, 3]);
    const moveBtn = clickText(modal.querySelector('.kh-list-ops'), '移动…');
    truthy(moveBtn, '批量条要有移动…按钮');
    const panel = modal.querySelector('.kh-move-panel');
    truthy(panel && panel.hidden === false, '点移动…展开面板');
    const mode = modal.querySelector('.kh-move-mode');
    mode.value = 'front';
    mode.dispatchEvent({ type: 'change' });
    modal.querySelector('.kh-move-ok').dispatchEvent({ type: 'click' });
    eq(namesOf(modal).join('|'), '软著名称|软著著作权人|开发者|版本号|登记号', '勾选的同类整体移到最前且组内顺序不变');
    /* 再移动一次：把「登记号」移到「开发者」之后 */
    pickAt([4]);
    const anchor = modal.querySelector('.kh-move-anchor');
    mode.value = 'after';
    mode.dispatchEvent({ type: 'change' });
    const opt = anchor.children.filter((o) => String(o.textContent) === '开发者')[0];
    truthy(opt, '锚点候选里应有「开发者」：' + anchor.children.map((o) => String(o.textContent)).join(' / '));
    anchor.value = optVal(opt);
    modal.querySelector('.kh-move-ok').dispatchEvent({ type: 'click' });
    eq(namesOf(modal).join('|'), '软著名称|软著著作权人|开发者|登记号|版本号', '移到某字段之后');
    /* 第 N 位：把「版本号」移到第 1 位 */
    pickAt([4]);
    mode.value = 'index';
    mode.dispatchEvent({ type: 'change' });
    const idx = modal.querySelector('.kh-move-index');
    idx.value = '1';
    modal.querySelector('.kh-move-ok').dispatchEvent({ type: 'click' });
    eq(namesOf(modal).join('|'), '版本号|软著名称|软著著作权人|开发者|登记号', '移到第 N 位');
    eq(await saveModal(ctrl), '版本号|软著名称|软著著作权人|开发者|登记号', '批量移动后的顺序要写回');
    KH.ui.Modal.closeAll();
  });

  await test('⑤ 右侧详情：置顶/上移/下移/置底快捷排序，不需要拖动', async () => {
    const ctrl = mk('fetchLabels', 'A|B|C|D');
    const modal = openList(ctrl);
    const rows = () => modal.querySelectorAll('.kh-lrow');
    rows()[2].querySelector('.kh-lrow-suffix').dispatchEvent({ type: 'click' });
    const posBtns = () => modal.querySelectorAll('.kh-wb-posbtn');
    truthy(posBtns().length === 4, '右侧要有 4 个排序按钮');
    clickText(modal.querySelector('.kh-wb-posbar'), '上移');
    eq(namesOf(modal).join('|'), 'A|C|B|D', '上移');
    rows()[1].querySelector('.kh-lrow-suffix').dispatchEvent({ type: 'click' });
    clickText(modal.querySelector('.kh-wb-posbar'), '置顶');
    eq(namesOf(modal).join('|'), 'C|A|B|D', '置顶');
    rows()[0].querySelector('.kh-lrow-suffix').dispatchEvent({ type: 'click' });
    clickText(modal.querySelector('.kh-wb-posbar'), '置底');
    eq(namesOf(modal).join('|'), 'A|B|D|C', '置底');
    rows()[1].querySelector('.kh-lrow-suffix').dispatchEvent({ type: 'click' });
    clickText(modal.querySelector('.kh-wb-posbar'), '下移');
    eq(namesOf(modal).join('|'), 'A|D|B|C', '下移');
    eq(await saveModal(ctrl), 'A|D|B|C', '快捷排序结果要写回');
    KH.ui.Modal.closeAll();
  });
};
