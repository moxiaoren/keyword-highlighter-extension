/* tests/specs/list-modal-uplift.test.js — 统一配置弹窗工作台（旧右栏/图例已按 2026-12-18 需求整合）
 * 保留旧「批 1 / 批 2」关注点：结构、行型、快加、批量条、撤销、空态、未保存确认、长字段名与图候选过滤；
 * 已淘汰的 .kh-lrow/.kh-wb-* 右栏断言改为新的单列满宽 + 胶囊配置弹窗契约。 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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
  const click = (el) => { truthy(el, '要能找到可点击元素'); el.dispatchEvent({ type: 'click' }); return el; };
  const check = (el, on) => { truthy(el, '要能找到复选框'); el.checked = !!on; el.dispatchEvent({ type: 'change' }); };
  const setFetch = (raw) => {
    let face = document.body.querySelector('[data-for="fld-fetchLabels"]');
    if (!face) { face = document.createElement('div'); document.body.appendChild(face); face.setAttribute('data-for', 'fld-fetchLabels'); }
    face.setAttribute('data-raw', raw);
  };
  const valOf = (n) => (n.value !== undefined ? n.value : n.getAttribute('value'));
  const namesIn = (root) => root.querySelectorAll('.kh-list-name').map(valOf).join('|');
  const rowCfg = (modal, i) => {
    click(modal.querySelectorAll('.kh-list-configbtn')[i]);
    return lastModalEl().querySelector('.kh-cfg-root');
  };

  suite('列表弹窗 · 统一工作台（旧 DOM 断言已迁移）');

  await test('★ 单列满宽：快加 / 筛选 / 列表同在一个工作台，不再有右侧常驻检查器', () => {
    const modal = openList(mk('fetchLabels', '开发者|被授权公司'));
    const wb = modal.querySelector('.kh-list-workbench');
    truthy(wb, '要有单列工作台容器');
    truthy(wb.querySelector('.kh-list-addbar'), '要有快加区');
    truthy(wb.querySelector('.kh-list-toolbar'), '要有筛选/计数工具条');
    truthy(wb.querySelector('.kh-list-rows'), '要有列表主体');
    truthy(wb.querySelector('.kh-list-add'), '快加输入框还在');
    falsy(modal.querySelector('.kh-wb-form'), '不再有右侧常驻检查器');
    falsy(modal.querySelector('.kh-wb-empty'), '不再有右栏空态');
    falsy(modal.querySelector('.kh-lrow'), '旧两栏行已淘汰');
    const addPos = wb.children.findIndex((el) => el.classList.contains('kh-list-addbar'));
    const listPos = wb.children.findIndex((el) => el.classList.contains('kh-list-rows'));
    truthy(addPos >= 0 && listPos > addPos, '快加区在列表之前');
    const css = read('src/ui/components/components.css');
    truthy(/\.kh-list-workbench\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s.test(css), '工作台为单列纵向布局');
    truthy(!/\.kh-list-workbench\s*\{[^}]*max-width\s*:\s*\d+px/.test(css), '工作台不设固定窄宽');
    KH.ui.Modal.closeAll();
  });

  await test('★ 行型徽标：三类列表标明 rowtype，副标题说清怎么接着录', () => {
    const tok = openList(mk('fetchLabels', '开发者'));
    eq(String(tok.querySelector('.kh-list-workbench').getAttribute('data-rowtype')), 'tok');
    eq(String(tok.querySelector('.kh-list-type').textContent), '抓取字段');
    truthy(/回车/.test(String(tok.querySelector('.kh-list-kicker-t').textContent)), '副标题说清回车添加');
    KH.ui.Modal.closeAll();
    const kv = openList(mk('imgOcrKeyword', '一对一'));
    eq(String(kv.querySelector('.kh-list-workbench').getAttribute('data-rowtype')), 'kv');
    eq(String(kv.querySelector('.kh-list-type').textContent), '图片词');
    KH.ui.Modal.closeAll();
    const plain = openList(mk('text', '普通'));
    eq(String(plain.querySelector('.kh-list-workbench').getAttribute('data-rowtype')), 'plain');
    eq(String(plain.querySelector('.kh-list-type').textContent), '词条');
    KH.ui.Modal.closeAll();
  });

  await test('★ 快加连续录入：清空输入框、列表保持打开；行尾仍可单条删除', () => {
    const modal = openList(mk('fetchLabels', '开发者'));
    const add = modal.querySelector('.kh-list-add');
    add.value = '被授权公司';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(String(add.value), '', '加完清空输入框');
    eq(KH.ui.Modal.depth(), 1, '加完列表弹窗仍开着');
    eq(modal.querySelectorAll('.kh-list-row').length, 2, '新条目进入列表');
    const src = read('src/ui/components/fields.js');
    truthy(/addInp\.focus/.test(src), '快加保持输入焦点，支持键盘连续录入');
    truthy(/kh-list-del/.test(src), '行尾保留单条删除');
    KH.ui.Modal.closeAll();
  });

  await test('★ 勾选上下文条：只对已选操作；删除撤销恢复原条目与顺序', () => {
    const modal = openList(mk('fetchLabels', 'A|B|C'));
    const ctx = modal.querySelector('.kh-list-context');
    truthy(ctx, '要有上下文操作条');
    eq(ctx.hidden, true, '未勾选时不占位');
    check(modal.querySelectorAll('.kh-list-cb')[1], true);
    eq(ctx.hidden, false, '勾选后出现上下文条');
    truthy(/已选 1 项/.test(ctx.textContent), '上下文条报已选条数');
    const del = ctx.querySelector('.kh-list-seldel');
    truthy(del, '上下文条有删除已选');
    click(del);
    eq(namesIn(modal), 'A|C', '只删勾选的 B');
    const undo = modal.querySelector('.kh-list-undo');
    truthy(undo, '删除后出现撤销按钮');
    click(undo);
    eq(namesIn(modal), 'A|B|C', '撤销恢复顺序和内容');
    KH.ui.Modal.closeAll();
  });

  await test('★ 空态与筛选无结果：说清原因并能一键清空筛选，勾选不丢', () => {
    const empty = openList(mk('fetchLabels', ''));
    truthy(empty.querySelector('.kh-list-empty'), '空列表有引导空态');
    truthy(/还没有条目/.test(empty.querySelector('.kh-list-empty').textContent), '空态文案');
    KH.ui.Modal.closeAll();
    const modal = openList(mk('fetchLabels', 'A|B'));
    const filter = modal.querySelector('.kh-list-search');
    filter.value = 'zzz'; filter.dispatchEvent({ type: 'input' });
    const nores = modal.querySelector('.kh-list-nores');
    truthy(nores, '无结果有专门提示');
    truthy(/zzz/.test(nores.textContent), '说清筛的是什么');
    click(nores.querySelector('.kh-list-nores-btn'));
    eq(modal.querySelectorAll('.kh-list-row').length, 2, '清空筛选后行全回来');
    KH.ui.Modal.closeAll();
  });

  await test('★ 行内配置按钮打开唯一配置弹窗；未改时确认禁用，修改后可应用', () => {
    const modal = openList(mk('fetchLabels', '开发者'));
    const cfg = rowCfg(modal, 0);
    truthy(cfg, '点行内配置打开统一配置弹窗');
    truthy(lastModalEl().classList.contains('kh-cfg-dialog'), '是同一个配置弹窗壳');
    truthy(cfg.querySelector('.kh-cfg-preview'), '弹窗内带实时预览');
    truthy(lastModalEl().querySelector('.kh-cfg-confirm').disabled, '无实际修改不可应用');
    const sample = cfg.querySelector('.kh-cfg-sample');
    truthy(sample, '预览有示例原文');
    const pos = cfg.querySelector('select[data-kh="posMode"]');
    const old = pos.value;
    pos.value = old === 'nth' ? 'single' : 'nth';
    pos.dispatchEvent({ type: 'change' });
    truthy(!lastModalEl().querySelector('.kh-cfg-confirm').disabled, '有实际修改可应用');
    click(lastModalEl().querySelector('.kh-cfg-cancel'));
    falsy(modal.querySelector('.kh-cfg-root'), '取消关闭配置弹窗');
    truthy(modal.querySelector('.kh-list-workbench'), '取消后列表仍在');
    truthy(modal.querySelectorAll('.kh-list-badge').some((b) => b.textContent.indexOf('取值：') >= 0), '摘要含取值');
    KH.ui.Modal.closeAll();
  });

  await test('★ 批量配置：每组默认不改，仅改点名的指向组且不动未选行', async () => {
    setFetch('开发者#图|文字说明');
    const ctrl = mk('imgOcrNeed', '开发者|截图#图|版本号@开发者');
    const modal = openList(ctrl);
    const cbs = modal.querySelectorAll('.kh-list-cb');
    check(cbs[1], true);
    check(cbs[2], true);
    click(modal.querySelector('.kh-list-selcfg'));
    const cfg = lastModalEl().querySelector('.kh-cfg-root');
    truthy(cfg, '勾选多项后可打开统一配置弹窗');
    eq(String(cfg.querySelector('select[data-kh="suffixMode"]').value), 'keep', '后缀默认不改');
    eq(String(cfg.querySelector('select[data-kh="pointMode"]').value), 'keep', '指向默认不改');
    eq(String(cfg.querySelector('select[data-kh="inTable"]').value), 'keep', '进表默认不改');
    eq(String(cfg.querySelector('select[data-kh="compare"]').value), 'keep', '比对默认不改');
    const pm = cfg.querySelector('select[data-kh="pointMode"]');
    pm.value = 'on'; pm.dispatchEvent({ type: 'change' });
    const dev = cfg.querySelector('.kh-cfg-point .kh-cfg-pickrow[data-point="开发者"]');
    truthy(dev, '批量可选指向 开发者');
    click(dev);
    const btn = lastModalEl().querySelector('.kh-cfg-confirm');
    truthy(!btn.disabled, '动了指向组后确认可点');
    click(btn);
    const save = modal.querySelector('.kh-modal-foot .kh-btn-primary');
    save.dispatchEvent({ type: 'click' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rows = ctrl.read().split('|');
    eq(rows[0], '开发者', '未选中的第一行不动');
    truthy(rows[1].indexOf('@开发者') >= 0 && rows[2].indexOf('@开发者') >= 0, '只给已勾选两行写入指向');
    truthy(rows[1].indexOf('#图') >= 0 && rows[2].indexOf('版本号') >= 0, '未修改的取值/内容保持');
    KH.ui.Modal.closeAll();
  });

  await test('★ 批量关闭：统一设为后可显式统一关闭后缀与指向，不影响未改分组', async () => {
    const ctrl = mk('fetchLabels', '开发者#图|设计师');
    let modal = openList(ctrl);
    let cbs = modal.querySelectorAll('.kh-list-cb');
    check(cbs[0], true); check(cbs[1], true);
    click(modal.querySelector('.kh-list-selcfg'));
    let cfg = lastModalEl().querySelector('.kh-cfg-root');
    let sm = cfg.querySelector('select[data-kh="suffixMode"]');
    truthy(sm, '抓取字段批量有后缀三态选择');
    sm.value = 'off'; sm.dispatchEvent({ type: 'change' });
    click(lastModalEl().querySelector('.kh-cfg-confirm'));
    modal.querySelector('.kh-modal-foot .kh-btn-primary').dispatchEvent({ type: 'click' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    eq(ctrl.read(), '开发者|设计师', '统一关闭后两行后缀都被清除，名字不变');
    KH.ui.Modal.closeAll();

    const kvCtrl = mk('imgOcrKeyword', '甲@开发者|乙@开发者');
    modal = openList(kvCtrl);
    cbs = modal.querySelectorAll('.kh-list-cb');
    check(cbs[0], true); check(cbs[1], true);
    click(modal.querySelector('.kh-list-selcfg'));
    cfg = lastModalEl().querySelector('.kh-cfg-root');
    const pm = cfg.querySelector('select[data-kh="pointMode"]');
    truthy(pm, '图片词批量有指向三态选择');
    pm.value = 'off'; pm.dispatchEvent({ type: 'change' });
    click(lastModalEl().querySelector('.kh-cfg-confirm'));
    modal.querySelector('.kh-modal-foot .kh-btn-primary').dispatchEvent({ type: 'click' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const raw = kvCtrl.read();
    truthy(raw.indexOf('@开发者') < 0, '统一关闭指向后清空显式指向，回到默认全部指向');
    truthy(raw.indexOf('甲') >= 0 && raw.indexOf('乙') >= 0, '关闭指向不清词条本身');
    KH.ui.Modal.closeAll();
  });

  await test('★ 有未保存改动时关窗先确认；没改动就直接关', () => {
    KH.ui.Modal.closeAll();
    const modal = openList(mk('fetchLabels', ''));
    const add = modal.querySelector('.kh-list-add');
    add.value = '新字段';
    add.dispatchEvent({ type: 'keydown', key: 'Enter' });
    eq(KH.ui.Modal.depth(), 1, '加了一条，列表弹窗还开着');
    click(modal.querySelector('.kh-modal-x'));
    eq(KH.ui.Modal.depth(), 2, '有改动时点 × 先弹确认');
    const cf = lastModalEl();
    eq(String(cf.querySelector('.kh-modal-title').textContent), '有未保存的修改');
    click(cf.querySelector('.kh-btn-danger'));
    eq(KH.ui.Modal.depth(), 0, '放弃修改后两个都关掉');
    const clean = openList(mk('fetchLabels', ''));
    click(clean.querySelector('.kh-modal-x'));
    eq(KH.ui.Modal.depth(), 0, '没改过直接关');
  });

  await test('★ 长字段名不挤压列表：指向数据完整保留，待选与已选胶囊单行省略并可悬停看全名', () => {
    const longName = 'APP电子版权认证证书页内信息';
    setFetch('文本字段#0|' + longName + '#图|截图#图');
    const modal = openList(mk('imgOcrKeyword', '核心词@' + longName));
    const cfg = rowCfg(modal, 0);
    const defaultCard = cfg.querySelector('.kh-cfg-point-default');
    truthy(defaultCard && /默认全部指向/.test(defaultCard.textContent), '有默认全部指向状态卡');
    const caps = cfg.querySelectorAll('.kh-cfg-point .kh-cfg-pickrow').map((b) => b.getAttribute('data-point'));
    truthy(caps.indexOf(longName) >= 0, '完整长字段名在候选清单里，不截断数据');
    truthy(caps.indexOf('截图') >= 0, '含 #图 的字段在候选里');
    truthy(caps.indexOf('文本字段') < 0, '#0 只文字字段不算含图片抓取字段');
    const picked = cfg.querySelector('.kh-cfg-point .kh-cfg-pickrow[data-point="' + longName + '"]');
    truthy(/is-on/.test(String(picked.className)), '原指向在弹窗中高亮');
    truthy(String(picked.getAttribute('title')).indexOf(longName) >= 0, '候选胶囊悬停标题保留完整字段名');
    const chip = cfg.querySelector('.kh-cfg-point-chip');
    truthy(chip && String(chip.getAttribute('title')).indexOf(longName) >= 0, '已选摘要胶囊悬停标题保留完整字段名');
    eq(String(chip.querySelector('span').textContent), longName, '已选胶囊的文本数据不截断，省略只发生在视觉层');
    const css = read('options/options-field-dialogs.css');
    truthy(/\.kh-cfg-pickbox:not\(\.kh-cfg-targetbox\)[^\{]*\{[^}]*flex-wrap:\s*wrap/s.test(css), '多选指向候选宽屏为可换行的书签胶囊');
    truthy(/\.kh-cfg-pickname[^\{]*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s.test(css), '待选胶囊中的长名称单行省略');
    truthy(/\.kh-cfg-point-chip\s*>\s*span:first-child[^\{]*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s.test(css), '已选摘要胶囊中的长名称同样单行省略');
    truthy(/\.kh-cfg-pickbox:not\(\.kh-cfg-targetbox\)[^\{]*\{[^}]*max-width/s.test(css) || /\.kh-cfg-pickrow\s*\{[^}]*max-width/s.test(css) || /\.kh-cfg-pickbox:not\(\.kh-cfg-targetbox\)\s+\.kh-cfg-pickrow\s*\{[^}]*max-width/s.test(css), '待选书签有宽度上限');
    eq(valOf(modal.querySelectorAll('.kh-list-name')[0]), '核心词', '词名和指向分开显示');
    KH.ui.Modal.closeAll();
  });

  await test('★ 弹窗说明收口：文字试算只留静态说明，隐藏仅影响展示不删 DOM 与交互', () => {
    const html = read('options/options.html');
    const css = read('options/options-field-dialogs.css');
    truthy(/options-workbench\.css[^]*options-field-dialogs\.css/.test(html), '字段弹窗样式作为正式样式表在公共外壳之后加载');
    truthy(/\.kh-cfg-preview \.kh-cfg-preview-input[^\{]*\{[^}]*display:\s*none\s*!important/s.test(css), '文字试算不再显示输入框');
    truthy(/\.kh-cfg-preview \.kh-cfg-pvrow[^\{]*\{[^}]*display:\s*none\s*!important/s.test(css), '文字试算不再显示动态结果行');
    truthy(/\.kh-cfg-preview \.kh-cfg-note\s*\{[^}]*display:\s*inline\s*!important/s.test(css), '唯一保留的静态说明在试算标题下显示');
    setFetch('应用名称|版本号#图|截图#图');
    const modal = openList(mk('fetchLabels', '应用名称@应用名称'));
    const cfg = rowCfg(modal, 0);
    truthy(!!cfg.querySelector('.kh-cfg-preview .kh-cfg-preview-input'), '试算输入框仍保留在 DOM 中');
    truthy(!!cfg.querySelector('.kh-cfg-preview .kh-cfg-note'), '静态说明节点存在');
    KH.ui.Modal.closeAll();
  });

  await test('★ 宽屏总表首列固定 38px：唯一无宽列不再吞掉剩余宽度，复选框回到最左', () => {
    const dt = read('src/ui/components/data-table.js');
    const opt = read('options/options.js');
    truthy(/\{ key: '__check', class: 'col-check', width: 38 \}/.test(opt), '勾选列必须显式声明 38px 宽');
    truthy(/if \(col\.width\) checkTh\.style\.width = col\.width \+ 'px'/.test(dt), '表头必须把勾选列宽写到 th 上，宽屏 Auto 布局才有可用基准');
  });

  await test('★ 文字整理不出现占位空洞：纵向字段不继承 180px 横向 flex-basis，A/B 字数输入并排', () => {
    const css = read('options/options-field-dialogs.css');
    truthy(/\.kh-sfx-text \.kh-cfg-field\s*\{\s*flex:\s*0 0 auto\s*!important/s.test(css), '文字整理里的字段不能保留纵向 180px flex-basis');
    truthy(/\.kh-sfx-text \.kh-cfg-row\.kh-cfg-step\s*\{[^}]*align-items:\s*flex-end\s*!important/s.test(css), '字数截取控件与输入框底部对齐');
    truthy(/\.kh-sfx-text \.kh-cfg-row\.kh-cfg-step > \.kh-cfg-field,\s*body\.kh-options \.kh-cfg-dialog \.kh-sfx-text \.kh-cfg-row\.kh-cfg-step > \.kh-cfg-row > \.kh-cfg-field\s*\{[^}]*flex:\s*0 0 112px\s*!important/s.test(css), '前 N 字与第 A/B 字字段使用紧凑固定宽度');
  });

  await test('★ 主按钮悬停保持主色底与主色字，普通按钮悬停不作用于禁用态', () => {
    const css = read('options/options-workbench.css');
    truthy(/\.kh-btn:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--ws-btn-hover\)/s.test(css), '普通按钮只在可用时套悬停底色');
    truthy(/\.kh-btn-primary:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--ws-primary-bg\)[^}]*color:\s*var\(--ws-primary-ink\)/s.test(css), '主按钮悬停后仍用主色渐变底和主色文字，不能被浅色 hover 底覆盖');
  });

  await test('★ popup 外轮廓靠透明根底与 28px 壳体圆角：不透明 html/body 不得再把四角填方', () => {
    const popup = read('popup/popup.css');
    const tokens = read('src/ui/tokens.css');
    truthy(/html,\s*body\s*\{[^}]*background:\s*transparent/s.test(popup), 'popup 根节点必须透明，圆角才能透出窗口底');
    truthy(!/html,\s*body\s*\{[^}]*background:\s*var\(--pui-edge\)/s.test(popup), '禁止恢复不透明的根节点底色');
    truthy(/\.kh-pop\s*\{[^}]*border-radius:\s*var\(--pui-r-shell\)/s.test(popup), '弹窗外壳仍使用统一圆角令牌');
    truthy(/--pui-r-shell:\s*28px\s*;/.test(tokens), '弹窗外壳圆角为 28px（比旧 22px 更圆润）');
  });

  await test('★ 夜间悬停保持同主题：分段按钮不再刷浅蓝底，删除走暗红，禁用工具按钮悬停前后不变', () => {
    const css = read('options/options-field-dialogs.css');
    truthy(/\.kh-mini-btn:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--ws-btn-hover\)[^}]*color:\s*var\(--ws-heading\)/s.test(css), '普通小按钮只在可用时套浅色主题悬停');
    truthy(/\.kh-mini-btn:disabled:hover\s*\{[^}]*background:\s*var\(--ws-btn-bg\)[^}]*color:\s*var\(--ws-muted-strong\)/s.test(css), '禁用小按钮悬停保持静止配色');
    truthy(/html\[data-kh-theme="dark"\]\s+body\.kh-options\s+\.kh-cfg-dialog\s+\.kh-cfg-segbtn:hover:not\(\.is-on\):not\(:disabled\)\s*\{[^}]*background:\s*var\(--ws-control-hover\)[^}]*color:\s*var\(--ws-heading\)/s.test(css), '夜间分段按钮悬停使用夜间控件底与亮字');
    truthy(/html\[data-kh-theme="dark"\]\s+body\.kh-options\s+\.kh-lr-modal\s+\.kh-list-rowtools\s+\.kh-row-del:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--ws-danger-bg\)[^}]*border-color:\s*var\(--ws-danger-line\)[^}]*color:\s*var\(--ws-danger-strong\)/s.test(css), '夜间行内删除悬停使用同一套暗红危险色令牌');
  });
};
