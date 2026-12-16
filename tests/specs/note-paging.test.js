/* tests/specs/note-paging.test.js — 重要笔记按页收录
 * ----------------------------------------------------------------------------
 * 2026-12-16 口径修正：分页按**关键词管理里的分组**（kw.groupId → cfg.groups）归类，
 * 不再按组合词备注 meta.label 归类；旧用例里“只按 label 分页”的断言全部迁到这里的新口径。
 * 钉住：开关默认关、页序（置顶 → cfg.groups 顺序 → 未分组）、置顶不重复、只挂当前页、
 * 单页隐藏页签、全名不截断、切页记位置、同卡多组只归配置最靠前的一组、label 不再决定归属。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const head = KH.ImportantNote.head;

  /** 面板是单例字面量：原型继承造影子面板，只改自己的字段（同 important-note.test.js 手法） */
  const shadowPanel = () => Object.create(KH.ImportantNote.panel);

  /** 造一条命中：pinId = 规则 id（卡片 pinIds 与关键词管理分组的唯一关联键）。
   *  label 只是组合词备注（旧分页依据），新分页故意给成与组名无关的值来证明它不再影响分组。 */
  function hit(display, note, extra) {
    const meta = Object.assign({ display: display, text: display, label: '', importantNote: note, important: true }, extra || {});
    return { id: display + '|' + note, textNode: {}, kind: 'normal', meta: meta };
  }

  const cardsOf = (arr) => head.build(arr, new Set());

  /** 按给定卡与完整配置跑一次 renderItems（ptabsEl 给桩，否则收起联动那段没对象可写） */
  function renderWith(items, cfg) {
    const p = shadowPanel();
    p.bodyEl = H.el('div');
    p.ptabsEl = H.el('div');
    p.cfg = cfg || {};
    p.items = items;
    p.renderItems();
    return p;
  }

  const baseCfg = (over) => Object.assign({
    importantNote: { pagedTabs: true, pinOrder: 'k1' },
    groups: [
      { id: 'g1', name: '项目管理规范' },
      { id: 'g2', name: '项目管理流程' },
      { id: 'g4', name: '没有任何卡的空组' }
    ],
    keywords: [
      { id: 'k1', groupId: 'g1' },
      { id: 'k2', groupId: 'g1' },
      { id: 'k3', groupId: 'g2' },
      { id: 'k4', groupId: '' },
      { id: 'k5', groupId: '已被删除的组' }
    ]
  }, over || {});

  const keysOf = (p) => (p.pages || []).map((x) => x.key).join(',');
  const notesIn = (p) => p.bodyEl.querySelectorAll('.khin-item-note').map((el) => el.textContent).join(',');

  suite('important-note · 按关键词分组分页');

  await test('★ 开关默认关：不建页表、不显示页签（与旧版一致）', () => {
    const cfg = baseCfg({ importantNote: {} });
    const p = renderWith(cardsOf([hit('甲', 'N甲', { pinId: 'k1', label: '规范' }), hit('乙', 'N乙', { pinId: 'k3', label: '流程' })]), cfg);
    eq((p.pages || []).length, 0, '关着不许算出页表');
    truthy(p.ptabsEl.hidden === true, '关着页签条必须隐藏');
    eq(p.bodyEl.children.length, 2, '关着就是一条长列表（两张卡都在）');
  });

  await test('★ 页序：置顶页 → 各分组页（按分组管理顺序）→ 未分组末页', () => {
    const items = cardsOf([
      hit('甲', 'N甲', { pinId: 'k1', label: '别的备注' }),
      hit('乙', 'N乙', { pinId: 'k2', label: '旧分类A' }),
      hit('丙', 'N丙', { pinId: 'k3', label: '旧分类A' }),
      hit('丁', 'N丁', { pinId: 'k4', label: '旧分类B' })
    ]);
    const p = renderWith(items, baseCfg());
    eq(keysOf(p), 'pin,gid:g1,gid:g2,other');
    eq(p.pages[0].label, '置顶');
    eq(p.pages[0].count, 1, '置顶页只有那一张');
    eq(p.pages[1].label, '项目管理规范');
    eq(p.pages[1].count, 1, '置顶卡不许在分组页里再算一次');
    eq(p.pages[2].label, '项目管理流程', 'label 相同也不并页：按关键词 groupId 归到各自组');
    eq(p.pages[3].label, '未分组');
    eq(p.pages[3].count, 1, '空 groupId 的关键词卡归未分组');
  });

  await test('★ 只在当前页挂卡：置顶页只挂置顶那张，切走之后消失', () => {
    const items = cardsOf([
      hit('甲', 'N甲', { pinId: 'k1', label: '规范' }),
      hit('乙', 'N乙', { pinId: 'k2', label: '规范' }),
      hit('丙', 'N丙', { pinId: 'k3', label: '流程' })
    ]);
    const p = renderWith(items, baseCfg());
    eq(p.bodyEl.children.length, 1, '首屏是置顶页，只挂 1 张');
    eq(notesIn(p), 'N甲');
    p.setNotePage('gid:g1');
    eq(p.bodyEl.children.length, 1, '规范组页只有没置顶的那张');
    eq(notesIn(p), 'N乙');
    p.setNotePage('gid:g2');
    eq(notesIn(p), 'N丙');
  });

  await test('★ 分组名用全名：前 8 字相同也不许并成一页', () => {
    const cfg = {
      importantNote: { pagedTabs: true },
      groups: [
        { id: 'ng1', name: '项目管理规范文档' },
        { id: 'ng2', name: '项目管理流程文档' }
      ],
      keywords: [{ id: 'a', groupId: 'ng1' }, { id: 'b', groupId: 'ng2' }]
    };
    const items = cardsOf([hit('甲', 'N甲', { pinId: 'a' }), hit('乙', 'N乙', { pinId: 'b' })]);
    const p = renderWith(items, cfg);
    eq(keysOf(p), 'gid:ng1,gid:ng2', '页 key 用完整分组 id');
    eq(p.pages[0].label, '项目管理规范文档', 'label 也用全名（页签自己 ellipsis）');
    eq(p.pages[1].label, '项目管理流程文档');
  });

  await test('★ 只有一页时整条页签隐藏（一页页签没信息量还占高度）', () => {
    const items = cardsOf([hit('甲', 'N甲', { pinId: 'k2' }), hit('乙', 'N乙', { pinId: 'k2' })]);
    const p = renderWith(items, baseCfg());
    eq((p.pages || []).length, 1);
    eq(p.pages[0].key, 'gid:g1');
    truthy(p.ptabsEl.hidden === true, '单页必须隐藏页签条');
    eq(p.bodyEl.children.length, 2, '单页照样两张卡都在');
  });

  await test('★ 置顶为空就不出置顶页；没有未分组卡也不出未分组页', () => {
    const items = cardsOf([hit('甲', 'N甲', { pinId: 'k2' }), hit('乙', 'N乙', { pinId: 'k3' })]);
    const p = renderWith(items, baseCfg({ importantNote: { pagedTabs: true, pinOrder: '' } }));
    eq(keysOf(p), 'gid:g1,gid:g2');
  });

  await test('★ 切页记住各自的滚动位置', () => {
    const items = cardsOf([hit('甲', 'N甲', { pinId: 'k2' }), hit('乙', 'N乙', { pinId: 'k3' })]);
    const p = renderWith(items, baseCfg());
    p.bodyEl.scrollTop = 120;
    p.setNotePage('gid:g2');
    eq(p.bodyEl.scrollTop, 0, '新页从顶部开始');
    p.bodyEl.scrollTop = 40;
    p.setNotePage('gid:g1');
    eq(p.bodyEl.scrollTop, 120, '切回来要还原那次的位置');
  });

  await test('★ 页按分组管理顺序排，不按文档出现顺序；没有卡的空组与已删组不出页', () => {
    const cfg = {
      importantNote: { pagedTabs: true },
      groups: [
        { id: 'g2', name: '流程组' },
        { id: 'g1', name: '规范组' },
        { id: 'g4', name: '空组' },
        { id: 'g3', name: '   ' }
      ],
      keywords: [
        { id: 'a', groupId: 'g1' },
        { id: 'b', groupId: 'g2' },
        { id: 'c', groupId: 'g3' },
        { id: 'd', groupId: 'ghost' }
      ]
    };
    const items = cardsOf([
      hit('甲', 'N甲', { pinId: 'c' }),
      hit('乙', 'N乙', { pinId: 'b' }),
      hit('丙', 'N丙', { pinId: 'a' }),
      hit('丁', 'N丁', { pinId: 'd' })
    ]);
    const p = renderWith(items, cfg);
    eq(keysOf(p), 'gid:g2,gid:g1,other', 'g2 在配置里排第一 → 页也第一；g4 空组不出页');
    eq(p.pages.map((x) => x.label).join(','), '流程组,规范组,未分组');
    eq(p.pages[2].count, 2, '组名空白 / 组不存在或已删的卡都归未分组');
  });

  await test('★ 合并卡含多个关键词且分属多组：只归配置顺序最靠前的一组，不在两页重复', () => {
    const cfg = {
      importantNote: { pagedTabs: true },
      groups: [{ id: 'g1', name: '一组' }, { id: 'g2', name: '二组' }],
      keywords: [{ id: 'k2', groupId: 'g2' }, { id: 'k1', groupId: 'g1' }]
    };
    const items = cardsOf([hit('甲', '同一张卡', { pinId: 'k2' }), hit('乙', '同一张卡', { pinId: 'k1' })]);
    eq(items.length, 1, '装置：两条命中合成一张卡');
    const p = renderWith(items, cfg);
    eq(keysOf(p), 'gid:g1', '只出一组页；配置顺序 g1 在前，即便第一个命中的是 k2');
    eq(p.pages[0].count, 1);
    eq(notesIn(p), '同一张卡');
  });

  await test('★ 没有关键词 id 的卡（如右键截图卡）只进未分组页；旧 label 不再造页', () => {
    const items = cardsOf([hit('甲', 'N甲', { label: '旧分类名' })]);
    const p = renderWith(items, baseCfg());
    eq(keysOf(p), 'other');
    eq(p.pages[0].label, '未分组');
  });
};
