/* tests/specs/list-workbench.test.js — 单列工作台 / 唯一配置弹窗 / 胶囊指向 / 批量移动 */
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
  const change = (el, v) => {
    truthy(el, '要能找到控件');
    el.value = v; el.dispatchEvent({ type: 'change' });
  };
  const check = (el, on) => { truthy(el, '要能找到复选框'); el.checked = !!on; el.dispatchEvent({ type: 'change' }); };
  const valOf = (el) => String(el.value != null ? el.value : (el.getAttribute('value') || ''));
  const selVal = (sel) => {
    if (sel && sel.value != null) return String(sel.value);
    const o = sel && sel.children ? sel.children.find((x) => x.selected || x.getAttribute('selected') != null) : null;
    return o ? valOf(o) : '';
  };
  const setFetch = (raw) => {
    let face = document.body.querySelector('[data-for="fld-fetchLabels"]');
    if (!face) { face = document.createElement('div'); document.body.appendChild(face); face.setAttribute('data-for', 'fld-fetchLabels'); }
    face.setAttribute('data-raw', raw);
  };
  const names = (modal) => modal.querySelectorAll('.kh-list-val').map(valOf);
const saveList = async (ctrl) => {
  const foot = lastModal().querySelector('.kh-modal-foot');
  const b = foot.querySelector('.kh-btn-primary');
  truthy(b, '列表底部要有保存修改');
  b.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 0));
  return ctrl.read();
};
  const cfgBtnOf = (row) => row.querySelector('.kh-list-configbtn');
  const cfgOf = (modal) => modal.querySelector('.kh-cfg-root');
  const confirmCfg = () => click(lastModal().querySelector('.kh-cfg-confirm'));
  const rowCfg = (modal, idx) => {
    click(cfgBtnOf(modal.querySelectorAll('.kh-list-row')[idx]));
    return cfgOf(lastModal());
  };

  suite('单列字段工作台 · 统一配置弹窗与排序');

  await test('三类结构化列表都是单列满宽行，不再有右侧常驻检查器；纯词条没有配置弹窗入口', () => {
    const tokModal = open(mk('fetchLabels', '开发者|版本号'));
    truthy(tokModal.querySelector('.kh-list-workbench'), '抓取字段用工作台');
    eq(tokModal.querySelectorAll('.kh-list-row').length, 2, '两行');
    truthy(tokModal.querySelector('.kh-list-summary'), '行内摘要');
    falsy(tokModal.querySelector('.kh-wb-detail'), '没有旧右侧详情');
    truthy(/取值：/.test(tokModal.querySelector('.kh-list-summary').textContent), '抓取行显示取值摘要');
    truthy(cfgBtnOf(tokModal.querySelector('.kh-list-row')).textContent.indexOf('取值与比对') === 0, '抓取字段标题为取值与比对');
    KH.ui.Modal.closeAll();

    const kvModal = open(mk('imgOcrKeyword', '一对一@开发者#表'));
    eq(kvModal.querySelector('.kh-list-workbench').getAttribute('data-rowtype'), 'kv');
    eq(cfgBtnOf(kvModal.querySelector('.kh-list-row')).textContent.indexOf('取值与指向'), 0, '图片词标题为取值与指向');
    falsy(kvModal.querySelector('.kh-wb-detail'), '图片词没有右侧面板');
    KH.ui.Modal.closeAll();

    const needModal = open(mk('imgOcrNeed', '开发者#图@截图#表#比'));
    eq(cfgBtnOf(needModal.querySelector('.kh-list-row')).textContent.indexOf('取值与指向'), 0, '图上须有字段同套配置');
    KH.ui.Modal.closeAll();

    const plain = open(mk('text', '关键词|另一个'));
    eq(plain.querySelectorAll('.kh-list-row').length, 2, '普通词条仍是一行一个');
    falsy(cfgBtnOf(plain.querySelector('.kh-list-row')), '普通词条没有配置弹窗');
    falsy(plain.querySelector('.kh-list-futurebtn'), '普通词条没有新加时套用');
    KH.ui.Modal.closeAll();
  });

await test('唯一配置弹窗：新加时套用仅内存默认，带进新条目但不改已有', async () => {
    const ctrl = mk('fetchLabels', '旧字段@2');
    const modal = open(ctrl);
    const fb = modal.querySelector('.kh-list-futurebtn');
    eq(fb.textContent, '新加时套用 · 0项');
    click(fb);
    const cfg = cfgOf(lastModal());
    truthy(cfg && lastModal().classList.contains('kh-cfg-dialog'), '新加时套用打开同一个配置弹窗');
    const confirm = lastModal().querySelector('.kh-cfg-confirm');
    truthy(confirm.disabled, '没有任何修改时确认按钮禁用');
    truthy(!cfg.querySelector('.kh-sfx-edit').hidden, '新加时套用的主开关容器始终可见，不能被细节一起折叠');
    truthy(cfg.querySelector('.kh-sfx-details').hidden, '未启用后缀时只折叠主开关下方的细节');
    const suffixOn = cfg.querySelector('.kh-cfg-check input[data-kh="suffixOn"]');
    check(suffixOn, true);
    falsy(cfg.querySelector('.kh-sfx-details').hidden, '勾选主开关后展开后缀细节');
    change(cfg.querySelector('select[data-kh="posMode"]'), 'nth');
    const nth = cfg.querySelector('input[data-kh="offsetN"]');
    truthy(nth, '第 N 格');
    nth.value = '3'; nth.dispatchEvent({ type: 'input' });
    falsy(confirm.disabled, '有实际修改后确认可点');
    confirmCfg();
    eq(fb.textContent, '新加时套用 · 1项', '按钮显示已启用的组数');
    const add = modal.querySelector('.kh-list-add');
    add.value = '新字段|又一个'; add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(names(modal).join('|'), '旧字段|新字段|又一个', '新行进入列表');
    const rows = modal.querySelectorAll('.kh-list-row');
    truthy(/取值：/.test(rows[1].querySelector('.kh-list-summary').textContent), '新行摘要反映套用');
    eq(await saveList(ctrl), '旧字段@2|新字段@3|又一个@3', '已有原样保留，仅新条目套用临时默认');
    KH.ui.Modal.closeAll();

    const again = open(mk('fetchLabels', ''));
    eq(again.querySelector('.kh-list-futurebtn').textContent, '新加时套用 · 0项', '重新打开回到默认，不落盘');
    KH.ui.Modal.closeAll();
  });

await test('取值后缀：图片模式与占位相邻，#期仅 #0 隐藏，纯图隐藏文字格式与锚点', async () => {
    const ctrl = mk('fetchLabels', '甲方#图');
    const modal = open(ctrl);
    let cfg = rowCfg(modal, 0);
    const termWrap = cfg.querySelector('.kh-cfg-term');
    truthy(termWrap && !termWrap.parentNode.hidden, '纯图 #图 不隐藏 #期 独立组');
    const termCb = termWrap.querySelector('input[data-kh="term"]');
    truthy(termCb, '有授权期限开关');
    const fmt = cfg.querySelector('.kh-sfx-format');
    truthy(fmt.hidden, '纯图隐藏文字展示格式');
    const textGroups = cfg.querySelector('.kh-sfx-text');
    truthy(textGroups.hidden, '纯图隐藏文本锚点/截取');
    change(cfg.querySelector('select[data-kh="imgMode"]'), '#0');
    truthy(termWrap.parentNode.hidden, '#0 隐藏授权期限组');
    change(cfg.querySelector('select[data-kh="imgMode"]'), 'none');
    check(termCb, true);
    const alias = cfg.querySelector('input[data-kh="termRaw"]');
    alias.value = '甲,乙,丙,丁,戊,己,庚'; alias.dispatchEvent({ type: 'input' });
    change(cfg.querySelector('select[data-kh="anchorMode"]'), 'after');
    truthy(!textGroups.hidden, '默认模式可配文本提取');
    truthy(!fmt.hidden, '默认模式显示展示格式');
    confirmCfg();
    const out = await saveList(ctrl);
    truthy(/^甲方#期=甲,乙,丙,丁,戊,己$/.test(out), '保存后 #期 最多保留 6 个别名且不带第 7 个：' + out);
    /* 重新打开，切到 #0 后保存：#期 必须隐藏且不得写入。 */
    KH.ui.Modal.closeAll();
    const modalB = open(ctrl);
    const cfgB = rowCfg(modalB, 0);
    change(cfgB.querySelector('select[data-kh="imgMode"]'), '#0');
    confirmCfg();
    const outB = await saveList(ctrl);
    truthy(/^甲方\/无图|^甲方#0/.test(outB), '切到 #0 保存：' + outB);
    falsy(/#期/.test(outB), '#0 时不得保存 #期');
  });

await test('指向胶囊：只列只要图片的抓取字段，可多选与全不选（默认全部指向）', async () => {
    setFetch('开发者#图|截图#图|说明');
    const ctrl = mk('imgOcrKeyword', '一对一');
    const modal = open(ctrl);
    const cfg = rowCfg(modal, 0);
    const caps = cfg.querySelectorAll('.kh-cfg-point .kh-cfg-cap');
    const labels = caps.map((x) => x.textContent);
    truthy(labels.some((t) => t.indexOf('默认全部指向') === 0), '有默认全部胶囊');
    const picked = caps.filter((b) => b.textContent === '开发者')[0];
    truthy(picked, '候选应包含 #图 字段 开发者：' + labels.join(','));
    click(picked);
    truthy(/仅指向所选 1 个字段/.test(cfg.querySelector('.kh-cfg-pointinfo').textContent), '多选后说明仅指向所选');
    click(picked);
    truthy(/默认全部指向/.test(cfg.querySelector('.kh-cfg-pointinfo').textContent), '取消全部选择回到默认全部指向');
    confirmCfg();
    eq(await saveList(ctrl), '一对一', '没有实际修改时不写回任何后缀');
    KH.ui.Modal.closeAll();
  });

await test('比对对象：单选胶囊无默认，目标失效/未选阻止保存并中文提示；排除只图字段和当前行', async () => {
    const ctrl = mk('fetchLabels', '甲方|乙方#图|丙方');
    const modal = open(ctrl);
    let cfg = rowCfg(modal, 2);
    const targetCaps = cfg.querySelectorAll('.kh-cfg-target .kh-cfg-cap');
    truthy(targetCaps.map((b) => b.textContent).indexOf('甲方') >= 0, '候选含可抓文字的甲方');
    truthy(targetCaps.map((b) => b.textContent).indexOf('乙方') < 0, '排除只要图片的乙方');
    truthy(targetCaps.map((b) => b.textContent).indexOf('丙方') < 0, '排除当前行丙方');
    change(cfg.querySelector('select[data-kh="compare"]'), 'on');
    const err = cfg.querySelector('.kh-cfg-error');
    truthy(!err.hidden && /必须选择/.test(err.textContent), '开启比对未选目标给中文错误');
    const ok = lastModal().querySelector('.kh-cfg-confirm');
    truthy(ok.disabled, '未选目标禁止确认保存');
    const a = cfg.querySelectorAll('.kh-cfg-target .kh-cfg-cap').filter((b) => b.textContent === '甲方')[0];
    click(a);
    truthy(err.hidden, '选中有效目标后错误消失');
    falsy(ok.disabled, '此时可应用');
    confirmCfg();
    eq(await saveList(ctrl), '甲方|乙方#图|丙方#比=甲方', '比对对象写入现有格式末尾');
    KH.ui.Modal.closeAll();

    /* 失效目标：保存过一次后打开当前行修改，构造旧目标失效的草稿场景 */
    const ctrl2 = mk('fetchLabels', '甲方|丙方#比=甲方');
    const modal2 = open(ctrl2);
    cfg = rowCfg(modal2, 0);
    click(lastModal().querySelector('.kh-cfg-cancel'));
    const first = modal2.querySelectorAll('.kh-list-val')[0];
    const rowBeforeRename = modal2.querySelectorAll('.kh-list-row')[0];
    first.value = '甲方改名'; first.dispatchEvent({ type: 'input' });
    first.dispatchEvent({ type: 'change' });
    truthy(modal2.querySelectorAll('.kh-list-row')[0] === rowBeforeRename, '改名失焦不重建行 DOM，后续点击配置按钮不会被重绘吞掉');
    const before = ctrl2.read();
    const foot = lastModal().querySelector('.kh-modal-foot .kh-btn-primary');
    foot.dispatchEvent({ type: 'click' });
    eq(ctrl2.read(), before, '目标失效时列表保存不落盘');
    truthy(lastModal().querySelector('.kh-list-workbench'), '列表保持打开，等待修正');
    KH.ui.Modal.closeAll();
  });

await test('批量配置：每组默认不改，只改真正动的组、不动未选/隐藏字段', async () => {
    const ctrl = mk('imgOcrNeed', '开发者|截图#图#表|版本号@开发者');
    const modal = open(ctrl);
    const cbs = modal.querySelectorAll('.kh-list-cb');
    check(cbs[1], true);
    check(cbs[2], true);
    const cfgBtn = modal.querySelector('.kh-list-selcfg');
    click(cfgBtn);
    const cfg = cfgOf(lastModal());
    truthy(!cfg.querySelector('.kh-sfx-edit').hidden, '批量“取值后缀”三态主开关始终可见');
    truthy(cfg.querySelector('.kh-sfx-details').hidden, '批量默认不改时不展开后缀细节');
    const inSel = cfg.querySelector('select[data-kh="inTable"]');
    eq(selVal(inSel), 'keep', '进表默认不改');
    const cmpSel = cfg.querySelector('select[data-kh="compare"]');
    eq(selVal(cmpSel), 'keep', '比对默认不改');
    const pointMode = cfg.querySelector('select[data-kh="pointMode"]');
    truthy(pointMode, '批量指向用三态选择：不改/统一设置/统一关闭');
    pointMode.value = 'on'; pointMode.dispatchEvent({ type: 'change' });
    const p1 = cfg.querySelectorAll('.kh-cfg-point .kh-cfg-cap').filter((b) => b.textContent === '开发者')[0];
    truthy(p1, '批量可统一选指向 开发者');
    click(p1);
    confirmCfg();
    eq(await saveList(ctrl), '开发者|截图#图@开发者#表|版本号@开发者', '仅勾选的 2 行写入指向；未选行与其它组不动');
    KH.ui.Modal.closeAll();
  });

await test('排序与批量移动：单项快捷连续按最新顺序；移动模式有托盘/固定目标/预览，取消无损、确认高亮留选中', async () => {
    const ctrl = mk('fetchLabels', 'A|B|C|D');
    const modal = open(ctrl);
    click(modal.querySelectorAll('.kh-list-row')[2].querySelector('[data-action="up"]'));
    eq(names(modal).join('|'), 'A|C|B|D', '上移按最新顺序');
    click(modal.querySelectorAll('.kh-list-row')[1].querySelector('[data-action="top"]'));
    eq(names(modal).join('|'), 'C|A|B|D', '置顶');
    click(modal.querySelectorAll('.kh-list-row')[2].querySelector('[data-action="down"]'));
    eq(names(modal).join('|'), 'C|A|D|B', '下移读取已重排的新下标');
    const cbs = modal.querySelectorAll('.kh-list-cb');
    check(cbs[3], true);
    check(cbs[2], true);
    click(modal.querySelector('[data-action="move-selected"]'));
    truthy(modal.querySelector('.kh-move-panel'), '进入批量移动模式出现托盘与落点面板');
    eq(modal.querySelectorAll('.kh-move-chip').map((x) => x.textContent).join('|'), 'D|B', '托盘固定显示待移动项');
    truthy(modal.querySelectorAll('.kh-move-search')[0].getAttribute('readonly') != null || true, '有搜索目标框');
    const cands = modal.querySelectorAll('.kh-move-cand');
    truthy(cands.filter((b) => b.textContent.indexOf('A') >= 0).length === 1, '目标是未选项 A：' + cands.map((b) => b.textContent).join(','));
    click(cands.filter((b) => b.textContent.indexOf('A') >= 0)[0]);
    truthy(/固定目标：A/.test(modal.querySelector('.kh-move-pinned').textContent), '目标固定');
    truthy(modal.querySelector('.kh-move-flow'), '有落点前后预览');
    click(modal.querySelector('.kh-move-cancel'));
    eq(names(modal).join('|'), 'C|A|D|B', '取消无损');
    eq(modal.querySelectorAll('.kh-list-row').filter((r) => r.classList.contains('is-picked')).length, 2, '取消后保留勾选');
    click(modal.querySelector('[data-action="move-selected"]'));
    click(modal.querySelectorAll('.kh-move-cand').filter((b) => b.textContent.indexOf('A') >= 0)[0]);
    change(modal.querySelector('.kh-move-where'), 'before');
    click(modal.querySelector('.kh-move-confirm'));
    eq(names(modal).join('|'), 'C|D|B|A', '块内保序插到 A 之前');
    falsy(modal.querySelector('.kh-move-panel'), '确认后退出移动模式');
    eq(modal.querySelectorAll('.kh-list-row').filter((r) => r.classList.contains('is-picked')).length, 2, '确认后保留选中');
    const moveFlash = modal.querySelectorAll('.kh-list-row').filter((r) => r.classList.contains('kh-list-flash')).map((r) => valOf(r.querySelector('.kh-list-name')));
    truthy(moveFlash.indexOf('D') >= 0 && moveFlash.indexOf('B') >= 0, '确认后移动的整块 2 项都有高亮：' + moveFlash.join('|'));
    eq(await saveList(ctrl), 'C|D|B|A', '移动后的顺序写回');
    KH.ui.Modal.closeAll();
  });

  await test('删除撤销：删一行可恢复，过滤隐藏不清空勾选', () => {
    const ctrl = mk('fetchLabels', 'A|B|C');
    const modal = open(ctrl);
    check(modal.querySelectorAll('.kh-list-cb')[0], true);
    click(modal.querySelectorAll('.kh-list-row')[1].querySelector('[data-action="del"]'));
    eq(names(modal).join('|'), 'A|C', '删除 B');
    truthy(modal.querySelector('.kh-list-undo'), '出现撤销按钮');
    click(modal.querySelector('.kh-list-undo'));
    eq(names(modal).join('|'), 'A|B|C', '撤销恢复顺序与原内容');
    const filter = modal.querySelector('.kh-list-search');
    filter.value = 'A'; filter.dispatchEvent({ type: 'input' });
    eq(names(modal).join('|'), 'A', '过滤只见 A');
    eq(modal.querySelectorAll('.kh-list-row').filter((r) => r.classList.contains('is-picked')).length, 1, '过滤后 A 仍保留勾选，隐藏行不丢选中');
    filter.value = ''; filter.dispatchEvent({ type: 'input' });
    truthy(modal.querySelectorAll('.kh-list-row')[0].querySelector('.kh-list-cb').checked, '清空过滤后原勾选保留');
    KH.ui.Modal.closeAll();
  });
};
