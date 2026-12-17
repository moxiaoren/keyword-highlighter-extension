/* tests/specs/fields-suffix-preset-move.test.js — 2026-12-17 新测试版需求③⑤
 * ③ 三个带后缀的列表接入「本批新增设置」（每次添加时界面配置、只作用于这次新加的条目、不落盘、不是预设）：
 *    · 抓取后续字段（fetchLabels）→ 面板里用可视化取值表单配好后缀（#图 / @2 等），本批新字段统一套用；
 *    · 图片命中关键词（imgOcrKeyword）→ 本批设置可配 @字段 指向 / #表 / #比；
 *    · 图上须有的字段值（imgOcrNeed）→ 本批设置可配取值后缀 + @字段 指向 + #表/#比；
 *    · 不改已有行、关掉弹窗即失效、不写 chrome.storage.local；普通词条（text）不出现这些控件。
 * ⑤ 抓取后续字段排序体验：
 *    · 快加可指定插入位置（末尾/选中行之后/选中行之前/最前）；
 *    · 批量「移动…」：筛选找同类后一次移动到最前/最后/某字段前或后/第 N 位；
 *    · 右侧详情提供 置顶/上移/下移/置底 快捷按钮。 */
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

  suite('新测试版需求③⑤ · 本批新增设置（界面配置后缀/指向） / 抓取字段排序');

  await test('③ 抓取后续字段：界面配置本批取值后缀 → 一次加多个词统一套用并正确落盘', async () => {
    const ctrl = mk('fetchLabels', '');
    const modal = openList(ctrl);
    const btn = modal.querySelector('.kh-add-cfgbtn');
    truthy(btn, '抓取字段列表要有「本批新增设置」按钮');
    const panel = modal.querySelector('.kh-addcfg');
    truthy(panel && (panel.hidden === true || panel.hasAttribute('hidden')), '本批设置面板默认收起');
    btn.dispatchEvent({ type: 'click' });
    eq(panel.hidden, false, '点「本批新增设置」要展开面板');
    const mode = panel.querySelector('.kh-sfx-mode');
    mode.value = '#图'; mode.dispatchEvent({ type: 'change' });
    const off = panel.querySelector('.kh-sfx-offset');
    off.value = '2'; off.dispatchEvent({ type: 'input' });
    eq(namesOf(modal).length, 0, '只配置本批设置不会凭空新增行');
    const sum = panel.querySelector('.kh-addcfg-sum');
    truthy(/取值：/.test(String(sum.textContent)), '面板要展示当前生效取值摘要：' + sum.textContent);
    const add = modal.querySelector('.kh-list-add');
    add.value = '开发者|版本号';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(namesOf(modal).join('|'), '开发者|版本号', '行里显示的是干净字段名');
    const saved = await saveModal(ctrl);
    eq(saved, '开发者#图@2|版本号#图@2', '每个新词都要套用本批取值后缀：' + saved);
    eq(add.value, '', '加完清空输入框');
    KH.ui.Modal.closeAll();
  });

  await test('③ 本批设置只作用于新增、不改已有行，关掉弹窗即失效（不是预设、不落盘）', async () => {
    const ctrl = mk('fetchLabels', '旧字段@2');
    const modal = openList(ctrl);
    const btn = modal.querySelector('.kh-add-cfgbtn');
    const panel = modal.querySelector('.kh-addcfg');
    truthy(panel && (panel.hidden === true || panel.hasAttribute('hidden')), '重新打开默认收起');
    btn.dispatchEvent({ type: 'click' });
    const off = panel.querySelector('.kh-sfx-offset');
    off.value = '3'; off.dispatchEvent({ type: 'input' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '新字段';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(await saveModal(ctrl), '旧字段@2|新字段@3', '已有行原样保留，只有新加的套用本批设置');
    KH.ui.Modal.closeAll();
    const mem = global.__MEM__ || {};
    falsy(mem.khSuffixPresetsV1, '本批设置不是用户级预设，不写 chrome.storage.local');
    const ctrl2 = mk('fetchLabels', '');
    const modal2 = openList(ctrl2);
    const panel2 = modal2.querySelector('.kh-addcfg');
    truthy(panel2 && (panel2.hidden === true || panel2.hasAttribute('hidden')), '新弹窗里本批设置回到默认收起态');
    const add2 = modal2.querySelector('.kh-list-add');
    add2.value = '默认字段';
    add2.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(await saveModal(ctrl2), '默认字段', '不配置时保持旧行为（只写字段名，不带上次设置）');
    KH.ui.Modal.closeAll();
    const src = read('src/ui/components/fields.js');
    falsy(/khSuffixPresetsV1|PRESET_KEY|presetKind/.test(src), '源码里不应再有旧预设存储/选择器');
  });

  await test('③ 图片命中关键词：本批设置可配 @字段 指向 + #表，连续添加多个词统一生效', async () => {
    ensureFetchFace('开发者|截图');
    const ctrl = mk('imgOcrKeyword', '开发者');
    const modal = openList(ctrl);
    const panel = modal.querySelector('.kh-addcfg');
    truthy(panel, '图片命中关键词列表要有本批新增设置面板');
    modal.querySelector('.kh-add-cfgbtn').dispatchEvent({ type: 'click' });
    const scopeBtn = panel.querySelector('.kh-addcfg-scope-btn');
    truthy(scopeBtn, '本批设置里要有「指向」按钮');
    scopeBtn.dispatchEvent({ type: 'click' });
    const sp = modal.querySelector('.kh-scope-panel');
    truthy(sp && sp.hidden === false, '点指向打开面板');
    truthy(panel.querySelector('.kh-scope-panel') === sp, '指向面板嵌在本批设置里，不跑右栏');
    const allCb = sp.querySelector('.kh-scope-all').children[0];
    allCb.checked = false; allCb.dispatchEvent({ type: 'change' });
    const opt = sp.querySelectorAll('.kh-scope-opt').filter((l) => String(l.textContent).trim().indexOf('开发者') === 0)[0];
    truthy(opt, '指向候选里要有「开发者」');
    const cb = opt.children[0];
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    const markLab = panel.querySelectorAll('.kh-sfx-check').filter((l) => String(l.textContent).indexOf('进表：') === 0)[0];
    truthy(markLab, '本批设置里要有「进表」勾选');
    const markCb = markLab.children[0];
    markCb.checked = true; markCb.dispatchEvent({ type: 'change' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '一对一|高价';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    const saved = await saveModal(ctrl);
    eq(saved, '开发者|一对一@开发者#表|高价@开发者#表', '图片命中词自动带指向与进表标记：' + saved);
    KH.ui.Modal.closeAll();
  });

  await test('③ 图上须有的字段值：本批设置可配取值后缀 + @字段 指向 + #表', async () => {
    ensureFetchFace('开发者#图|截图#图');
    const ctrl = mk('imgOcrNeed', '开发者');
    const modal = openList(ctrl);
    const panel = modal.querySelector('.kh-addcfg');
    truthy(panel && modal.querySelector('.kh-add-cfgbtn'), '图上须有的字段值列表要有本批设置面板');
    modal.querySelector('.kh-add-cfgbtn').dispatchEvent({ type: 'click' });
    const mode = panel.querySelector('.kh-sfx-mode');
    mode.value = '#图'; mode.dispatchEvent({ type: 'change' });
    panel.querySelector('.kh-addcfg-scope-btn').dispatchEvent({ type: 'click' });
    const sp = modal.querySelector('.kh-scope-panel');
    const allCb = sp.querySelector('.kh-scope-all').children[0];
    allCb.checked = false; allCb.dispatchEvent({ type: 'change' });
    const opt = sp.querySelectorAll('.kh-scope-opt').filter((l) => String(l.textContent).trim().indexOf('开发者') === 0)[0];
    truthy(opt, '指向候选里要有「开发者」');
    const cb = opt.children[0];
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    const markLab = panel.querySelectorAll('.kh-sfx-check').filter((l) => String(l.textContent).indexOf('进表：') === 0)[0];
    truthy(markLab, '本批设置里要有「进表」勾选');
    const markCb = markLab.children[0];
    markCb.checked = true; markCb.dispatchEvent({ type: 'change' });
    const add = modal.querySelector('.kh-list-add');
    add.value = '升级到';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    const saved = await saveModal(ctrl);
    eq(saved, '开发者|升级到#图@开发者#表', '图上须有的字段值自动带取值后缀与指向：' + saved);
    KH.ui.Modal.closeAll();
  });

  await test('③ 清空本批设置后恢复默认；普通词条列表不出现本批设置控件', async () => {
    ensureFetchFace('开发者#图|截图#图');
    const ctrl = mk('imgOcrKeyword', '');
    const modal = openList(ctrl);
    const panel = modal.querySelector('.kh-addcfg');
    modal.querySelector('.kh-add-cfgbtn').dispatchEvent({ type: 'click' });
    panel.querySelector('.kh-addcfg-scope-btn').dispatchEvent({ type: 'click' });
    const sp = modal.querySelector('.kh-scope-panel');
    const allCb = sp.querySelector('.kh-scope-all').children[0];
    allCb.checked = false; allCb.dispatchEvent({ type: 'change' });
    const opt = sp.querySelectorAll('.kh-scope-opt').filter((l) => String(l.textContent).trim().indexOf('开发者') === 0)[0];
    const cb = opt.children[0]; cb.checked = true; cb.dispatchEvent({ type: 'change' });
    const markLab = panel.querySelectorAll('.kh-sfx-check').filter((l) => String(l.textContent).indexOf('进表：') === 0)[0];
    const markCb = markLab.children[0]; markCb.checked = true; markCb.dispatchEvent({ type: 'change' });
    const reset = panel.querySelector('.kh-addcfg-reset');
    reset.dispatchEvent({ type: 'click' });
    truthy(/默认设置/.test(String(panel.querySelector('.kh-addcfg-sum').textContent)), '清空后摘要回到默认');
    const add = modal.querySelector('.kh-list-add');
    add.value = '随便一个词';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(await saveModal(ctrl), '随便一个词', '清空后新词按默认添加（不带指向/进表/后缀）');
    KH.ui.Modal.closeAll();

    const plain = openList(mk('text', ''));
    falsy(plain.querySelector('.kh-add-cfgbtn'), '普通词条不需要本批设置按钮');
    falsy(plain.querySelector('.kh-addcfg'), '普通词条不需要本批设置面板');
    KH.ui.Modal.closeAll();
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
