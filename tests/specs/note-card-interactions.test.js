/* tests/specs/note-card-interactions.test.js — 重要笔记卡片：抬头热区切换 + ⋯ 二级菜单回填默认态
 * 用户 2026-12-16 口径：①仅抬头（收起后那一条）除开关闭按钮外点击任意位置切换收起/展开，
 * 正文/图片/子项不触发折叠；②默认展开/收起收进 ⋯ 二级菜单，选任一项写回关键词配置，
 * 一张卡只认一份默认态；手动临时展开/收起不改默认配置。 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const head = KH.ImportantNote.head;

  function hit(display, note, extra) {
    return { id: display + '|' + note, textNode: {}, kind: 'normal',
      meta: Object.assign({ display, text: display, label: '', importantNote: note, important: true }, extra || {}) };
  }

  function makePanel(cfg, hits) {
    const p = Object.create(KH.ImportantNote.panel);
    p.bodyEl = H.el('div');
    p.ptabsEl = H.el('div');
    p.liveEl = H.el('div');
    p.cfg = cfg;
    p.items = head.build(hits, new Set());
    p.collapsedNotes = new Set();
    p.expandedNotes = new Set();
    p.renderItems();
    return p;
  }

  const click = (el) => el.dispatchEvent({ type: 'click', target: el, preventDefault() {}, stopPropagation() {} });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const menuOf = (card) => card.firstElementChild.querySelector('.khin-default-menu');
  const optOf = (card, kind) => menuOf(card).querySelector('.khin-dm-item[data-kh-default-opt="' + kind + '"]');

  suite('important-note · 卡片抬头点击与默认态二级菜单');

  await test('★ 点抬头整块（标题/标签区/箭头）就切换收起展开；点正文与子项不触发折叠', () => {
    const cfg = { importantNote: {}, keywords: [{ id: 'r1', groupId: '', noteDefaultCollapsed: false }] };
    const p = makePanel(cfg, [hit('甲', '正文甲', { pinId: 'r1' })]);
    const card = p.cardEls[0];
    const headEl = card.firstElementChild;
    const tagsEl = headEl.querySelector('.khin-item-tags');
    const noteEl = card.querySelector('.khin-item-note');
    eq(card.classList.contains('khin-folded'), false, '初始展开');
    click(noteEl);
    eq(card.classList.contains('khin-folded'), false, '展开时点正文不误折叠');
    click(tagsEl);
    eq(card.classList.contains('khin-folded'), true, '点抬头的标题标签区 ⇒ 收起');
    click(noteEl);
    eq(card.classList.contains('khin-folded'), true, '收起态下点正文不展开，只认抬头');
    click(headEl);
    eq(card.classList.contains('khin-folded'), false, '点抬头空白再展开');
    const fold = headEl.querySelector('.khin-item-fold');
    truthy(fold, '抬头保留箭头按钮');
    click(fold);
    eq(card.classList.contains('khin-folded'), true, '点箭头收起');
    click(fold);
    eq(card.classList.contains('khin-folded'), false, '点箭头展开');
  });

  await test('★ 默认态收进 ⋯ 二级菜单：点⋯只开菜单不折叠，点选「默认收起」才写回并生效', async () => {
    const calls = [];
    const origStore = KH.Store;
    KH.Store = { patchKeywords: (ids, fn) => { calls.push({ ids, patch: fn() }); return Promise.resolve(); } };
    try {
      const cfg = { importantNote: {}, keywords: [{ id: 'r1', groupId: '', noteDefaultCollapsed: false }] };
      const p = makePanel(cfg, [hit('甲', '正文甲', { pinId: 'r1' })]);
      p.ignored = new Set();
      p.refresh = () => {};
      const card = p.cardEls[0];
      const headEl = card.firstElementChild;
      const more = headEl.querySelector('.khin-item-more');
      const menu = menuOf(card);
      truthy(more && menu, '卡头有⋯按钮和二级菜单');
      eq(menu.hidden, true, '菜单默认收起');
      eq(optOf(card, 'expanded').classList.contains('is-on'), true, '默认展开时勾选「默认展开」');
      eq(optOf(card, 'collapsed').classList.contains('is-on'), false, '「默认收起」未勾选');
      click(more);
      eq(menu.hidden, false, '点⋯打开二级菜单');
      eq(card.classList.contains('khin-folded'), false, '打开菜单不误触折叠');
      eq(calls.length, 0, '仅打开菜单不写配置');
      click(optOf(card, 'collapsed'));
      await tick(); await tick();
      eq(calls.length, 1, '点选「默认收起」才调一次 Store.patchKeywords');
      eq(JSON.stringify(calls[0].ids), JSON.stringify(['r1']), '写回组成这张卡的关键词 id');
      eq(calls[0].patch.noteDefaultCollapsed, true, '默认态从展开改成收起');
      eq(cfg.keywords[0].noteDefaultCollapsed, true, '本地配置立即对齐');
      eq(card.classList.contains('khin-folded'), true, '默认收起生效，卡片就地收起');
      eq(menu.hidden, true, '选完收起菜单');
      eq(optOf(card, 'collapsed').classList.contains('is-on'), true, '圆点更新为「默认收起」');
      eq(optOf(card, 'expanded').classList.contains('is-on'), false);
      const close = headEl.querySelector('.khin-item-close');
      click(close);
      eq(p.ignored.has('正文甲'), true, '✕ 仍只负责忽略这条笔记');
      eq(cfg.keywords[0].noteDefaultCollapsed, true, '✕ 不改默认配置');
    } finally { KH.Store = origStore; }
  });

  await test('★ 手动临时展开不回写配置；默认态由配置决定（同页两张卡互不影响）', async () => {
    const calls = [];
    const origStore = KH.Store;
    KH.Store = { patchKeywords: (ids, fn) => { calls.push({ ids, patch: fn() }); return Promise.resolve(); } };
    try {
      const cfg = { importantNote: {}, keywords: [
        { id: 'r1', groupId: '', noteDefaultCollapsed: true },
        { id: 'r2', groupId: '', noteDefaultCollapsed: false }
      ] };
      const p = makePanel(cfg, [hit('甲', '甲的正文', { pinId: 'r1' }), hit('乙', '乙的正文', { pinId: 'r2' })]);
      const cardA = p.cardEls[0];
      const cardB = p.cardEls[1];
      eq(cardA.classList.contains('khin-folded'), true, 'A 默认收起');
      eq(cardB.classList.contains('khin-folded'), false, 'B 默认展开');
      click(cardA.firstElementChild);
      eq(cardA.classList.contains('khin-folded'), false, '点 A 抬头临时展开');
      eq(cardB.classList.contains('khin-folded'), false, 'B 不受影响');
      eq(calls.length, 0, '临时展开不写默认配置');
      eq(cfg.keywords[0].noteDefaultCollapsed, true, '默认配置保持收起');
      click(cardB.firstElementChild.querySelector('.khin-item-more'));
      click(optOf(cardB, 'collapsed'));
      await tick(); await tick();
      eq(calls.length, 1, '只写 B 对应的关键词');
      eq(JSON.stringify(calls[0].ids), JSON.stringify(['r2']));
      eq(calls[0].patch.noteDefaultCollapsed, true);
      eq(cardB.classList.contains('khin-folded'), true, 'B 变为默认收起');
      eq(cardA.classList.contains('khin-folded'), false, 'A 的临时展开保留（配置没动它）');
    } finally { KH.Store = origStore; }
  });

  await test('★ 多条规则合成同一张卡：改默认态时把所有组成关键词一起写回，只出一份默认态', async () => {
    const calls = [];
    const origStore = KH.Store;
    KH.Store = { patchKeywords: (ids, fn) => { calls.push({ ids: ids.slice(), patch: fn() }); return Promise.resolve(); } };
    try {
      const cfg = { importantNote: {}, keywords: [
        { id: 'r1', groupId: '', noteDefaultCollapsed: false },
        { id: 'r2', groupId: '', noteDefaultCollapsed: false }
      ] };
      const p = makePanel(cfg, [hit('甲', '同一段正文', { pinId: 'r1' }), hit('乙', '同一段正文', { pinId: 'r2' })]);
      eq(p.items.length, 1, '装置：两条命中合成一张卡');
      const card = p.cardEls[0];
      eq(card.querySelectorAll('.khin-item-more').length, 1, '合成卡只有一份 ⋯ 菜单入口');
      click(card.firstElementChild.querySelector('.khin-item-more'));
      click(optOf(card, 'collapsed'));
      await tick(); await tick();
      eq(calls.length, 1);
      eq(calls[0].ids.slice().sort().join(','), 'r1,r2', '同卡的两个来源关键词一起写回，避免各写各的');
      eq(cfg.keywords.every((k) => k.noteDefaultCollapsed === true), true);
      eq(card.classList.contains('khin-folded'), true);
    } finally { KH.Store = origStore; }
  });

  await test('★ 写回失败不假装成功：配置与折叠状态不变，菜单选项恢复可点', async () => {
    const origStore = KH.Store;
    KH.Store = { patchKeywords: () => Promise.reject(new Error('disk full')) };
    try {
      const cfg = { importantNote: {}, keywords: [{ id: 'r1', groupId: '', noteDefaultCollapsed: false }] };
      const p = makePanel(cfg, [hit('甲', '正文甲', { pinId: 'r1' })]);
      const card = p.cardEls[0];
      click(card.firstElementChild.querySelector('.khin-item-more'));
      const ob = optOf(card, 'collapsed');
      click(ob);
      await tick(); await tick();
      eq(cfg.keywords[0].noteDefaultCollapsed, false, '写失败不能改本地默认值');
      eq(card.classList.contains('khin-folded'), false, '仍按原默认态展开');
      eq(ob.disabled, false, '选项恢复可点，允许重试');
    } finally { KH.Store = origStore; }
  });
};
