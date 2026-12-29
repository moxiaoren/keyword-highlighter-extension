/* tests/specs/important-note.test.js — 重要笔记：内容分卡 / 标签形态聚合 / 抓取挂载 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const head = KH.ImportantNote.head;

  /** 面板是单例字面量：用原型继承造"影子面板"，只改自己的字段，不污染真面板 */
  const shadowPanel = () => Object.create(KH.ImportantNote.panel);

  /** 造一条命中（只看面板消费用到的 meta 字段） */
  function hit(display, label, note, extra) {
    return { id: display + '|' + label, textNode: {}, kind: 'normal',
      meta: Object.assign({ display, label, importantNote: note, important: true }, extra || {}) };
  }

  suite('important-note · 内容分卡（铁律：内容不一致绝不进同一卡）');

  await test('★ 内容不同的两条 → 两张卡', () => {
    const items = head.build([hit('甲', '', '笔记A'), hit('乙', '', '笔记B')], new Set());
    eq(items.length, 2);
  });

  await test('★ 内容相同的两条 → 合成一张卡（标签列举）', () => {
    const items = head.build([hit('甲', '', '同一段笔记'), hit('乙', '', '同一段笔记')], new Set());
    eq(items.length, 1);
    eq(items[0].entries.length, 2);
  });

  await test('完全相同（内容+词+标题）→ 去重不留重复标签', () => {
    const items = head.build([hit('甲', '', '笔记'), hit('甲', '', '笔记')], new Set());
    eq(items.length, 1);
    eq(items[0].entries.length, 1);
  });

  await test('内容为空 → 不占面板', () => {
    eq(head.build([hit('甲', '', '')], new Set()).length, 0);
  });

  await test('被用户关掉的内容（ignored）→ 不再出现', () => {
    eq(head.build([hit('甲', '', '笔记')], new Set(['笔记'])).length, 0);
  });

  suite('important-note · 多命中只展最短一条 + 计数小标 + 下拉（2.0.1.15 需求 1）');

  /* 标签前统一 SVG 图标（2.0.21.3），这里只断言「有图标 + 文本对」，不钉 SVG 具体路径。 */
  const hasTag = (html, word) => new RegExp(
    '<span class="khin-item-kw">(?:<svg[\\s\\S]*?</svg>)?\\s*' +
    word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:</span>|<span)'
  ).test(html);

  /* ★ 原「标签形态聚合」四条的老意图全部保留，只是**断言方向反了**：
   * 旧行为把同卡多命中平铺/合并（`🔖 a|b`、`🔖 标题1|标题2 → a`）会撑爆 200px 面板；
   * 新行为一律只展**最短的一条** + 右侧计数小标，具体名字去下拉里看。
   * 所以「含有聚合串」改成「不再含有聚合串」，并补上「出小标 + 小标报数」。 */

  await test('★ 无标题多值：只展最短一条，不再平铺 `🔖 a|b`', () => {
    const html = head.tagHtml([{ kw: 'a', adj: '' }, { kw: 'b', adj: '' }]);
    truthy(hasTag(html, 'a'), html);
    falsy(html.indexOf('a|b') >= 0, '多值不许再平铺：' + html);
    truthy(html.indexOf('data-kh-tag-title="1"') >= 0, '命中 2 个时标题本身成为下拉触发器：' + html);
    /* 【2026-12-24 · 需求⑥】不再生成数字胶囊按钮，改成标题右上角上标「内容²」。 */
    truthy(html.indexOf('<sup class="khin-tag-sup">2</sup>') >= 0, '标题后面跟上标数量：' + html);
    falsy(html.indexOf('khin-tag-more') >= 0 || />2<\/button>/.test(html), '旧数字胶囊按钮必须删掉：' + html);
  });

  await test('★ 同标题多值 → 只展最短那条 `🔖 标题 → kw`', () => {
    const html = head.tagHtml([{ kw: 'a', adj: '状态' }, { kw: 'b', adj: '状态' }]);
    truthy(hasTag(html, '状态'), html);
    truthy(html.indexOf('→ a') >= 0, html);
    falsy(html.indexOf('→ a|b') >= 0, html);
    truthy(html.indexOf('<sup class="khin-tag-sup">2</sup>') >= 0, html);
  });

  await test('★ 多标题同值 → 标题不再合并 `🔖 标题1|标题2`', () => {
    const html = head.tagHtml([{ kw: 'a', adj: '状态' }, { kw: 'a', adj: '结果' }]);
    truthy(hasTag(html, '状态') && html.indexOf('→ a') >= 0, html);
    falsy(html.indexOf('🔖 状态|结果') >= 0, '标题不许再合并：' + html);
    truthy(html.indexOf('<sup class="khin-tag-sup">2</sup>') >= 0, html);
  });

  await test('★ 各标题单值但值不同 → 只展最短那条，不再逐条平铺', () => {
    const html = head.tagHtml([{ kw: 'a', adj: '状态' }, { kw: 'b', adj: '结果' }]);
    truthy(hasTag(html, '状态') && html.indexOf('→ a') >= 0, html);
    falsy(html.indexOf('🔖 结果') >= 0, '第 2 条不许再平铺到卡上：' + html);
    falsy(html.indexOf('→ b') >= 0, html);
    falsy(/状态\|结果/.test(html), '不应把不同标题合并：' + html);
    truthy(html.indexOf('<sup class="khin-tag-sup">2</sup>') >= 0, html);
  });

  await test('单条命中：逐字钉死形态，且不出小标', () => {
    truthy(hasTag(head.tagHtml([{ kw: 'a', adj: '' }]), 'a'), '单条：图标 + 文本');
    const one = head.tagHtml([{ kw: 'a', adj: '状态' }]);
    truthy(hasTag(one, '状态') && one.indexOf('<span class="khin-item-adj">→ a</span>') >= 0, one);
  });

  await test('★「最短」按码点数算：代理对不许用 String.length 误算', () => {
    // 😀 码点数 1、ab 码点数 2 ⇒ 展 😀。若误用 String.length，😀 也是 2 ⇒ 并列取文档序首个 ab，本断言必红。
    const html = head.tagHtml([{ kw: 'ab', adj: '' }, { kw: '😀', adj: '' }]);
    truthy(hasTag(html, '😀'), '😀 码点数 1 最小，应展它：' + html);
    falsy(hasTag(html, 'ab'), html);
  });

  await test('★ 并列最短取文档序第一个（不排序、不随机）：连调两次结果相同', () => {
    const es = [{ kw: 'ab', adj: '甲' }, { kw: 'cd', adj: '乙' }, { kw: 'ef', adj: '丙' }];
    const a = head.tagHtml(es);
    const b = head.tagHtml(es);
    eq(a, b, '同一输入必须得到同一结果（可复现、可测，不许随机挑）；a=' + a + ' b=' + b);
    truthy(hasTag(a, '甲'), '三条并列最长 2，取文档序第一个：' + a);
    // 入参顺序反过来就该跟着反 —— 证明跟的是文档序，不是"哪个词看着好"
    const r = head.tagHtml([{ kw: 'cd', adj: '乙' }, { kw: 'ab', adj: '甲' }]);
    truthy(hasTag(r, '乙'), '并列时跟着文档序走：' + r);
  });

  await test('★ 命中数 ≤1：不显示小标、不可展开', () => {
    eq(head.tagHtml([]), '');
    eq(head.tagHtml(null), '');
    falsy(head.tagHtml([{ kw: 'a', adj: '' }]).indexOf('data-kh-tag-title') >= 0);
    falsy(head.tagHtml([{ kw: 'a', adj: '' }]).indexOf('khin-tag-sup') >= 0);
  });

  await test('★ 空文本命中（全空白）既不参与"最短"、也不计入命中数', () => {
    truthy(hasTag(head.tagHtml([{ kw: 'a', adj: '' }, { kw: '   ', adj: '' }]), 'a'));
  });

  await test('★ 下拉内容：头行报总数、条目逐字完整，超过 20 条只渲染 20 条（不截断数据）', () => {
    const many = [];
    for (let i = 0; i < 5; i++) many.push({ kw: '命中' + i, adj: '' });
    many.push({ kw: '长'.repeat(40), adj: '' });
    const html = head.tagListHtml(many);
    truthy(html.indexOf('共 6 条') >= 0, html);
    truthy(html.indexOf('长'.repeat(40)) >= 0, '长文本必须逐字完整（超出只许 CSS 省略号）：' + html);
    eq((html.match(/class="khin-tag-item"/g) || []).length, 6);
    eq(head.tagListHtml([]), '');

    const over = [];
    for (let i = 0; i < 25; i++) over.push({ kw: 'k' + i, adj: '' });
    const h2 = head.tagListHtml(over);
    truthy(h2.indexOf('共 25 条') >= 0, '头行报的是真实总数（不许被 20 条截断）：' + h2);
    eq((h2.match(/class="khin-tag-item"/g) || []).length, 20, '最多渲染 20 条');
  });

  await test('标签文本被 HTML 转义（防注入）', () => {
    const html = head.tagHtml([{ kw: '<img src=x onerror=1>', adj: '' }]);
    falsy(html.indexOf('<img') >= 0, html);
    truthy(html.indexOf('&lt;img') >= 0);
  });

  await test('★ 命中文本绝不进 HTML 属性（escText 放行引号 ⇒ 属性就是新增注入面）', () => {
    // 下拉：命中只落文本节点，连 title 都不出（完整文本走 DOM 层 el.title）
    const list = head.tagListHtml([{ kw: '<b>x</b>" onmouseover="alert(1)', adj: '' }]);
    falsy(list.indexOf('<b>') >= 0, '尖括号要转义：' + list);
    truthy(list.indexOf('&lt;b&gt;') >= 0, list);
    falsy(/\stitle=/.test(list), '下拉里不许出现 title 属性：' + list);
    // 小标：字符串层只有骨架 + 计数，悬停说明在 DOM 层挂（下面那条契约用例钉它）
    const badge = head.tagHtml([{ kw: 'a', adj: '' }, { kw: 'b', adj: '' }]);
    falsy(/\stitle=/.test(badge), '小标串里不许带属性文案：' + badge);
    truthy(badge.indexOf('data-kh-tag-title="1"') >= 0, badge);
    truthy(badge.indexOf('<sup class="khin-tag-sup">2</sup>') >= 0, badge);
  });

  await test('★ 文案真源：小标悬停说明 / 下拉头行都从 KH.OcrCopy.VIEW 取，面板不写死中文', () => {
    const src = read('src/features/important-note.js');
    const copy = read('src/ui/ocr-copy.js');
    truthy(/moreHits:\s*'展开全部 \{n\} 个命中'/.test(copy), '文案真源要落在 ocr-copy.js 的 VIEW 表里');
    truthy(/hitsTotal:\s*'共 \{n\} 条'/.test(copy), copy.slice(0, 40));
    truthy(src.indexOf('KH.OcrCopy.VIEW.moreHits') >= 0 && src.indexOf('KH.OcrCopy.VIEW.hitsTotal') >= 0,
      '面板只许引用 VIEW，不许自己写这两句');
    /* 「面板里不许出现这两句字面量」这条静态哨兵已迁到 scripts/meta-check.js 的红线列表。 */
    truthy(src.indexOf('title.title = KH.OcrCopy.render(KH.OcrCopy.VIEW.moreHits') >= 0,
      '悬停说明要在 renderTags 的 DOM 层挂（字符串层不带 title 属性）');
  });

  await test('★ 契约：展开/收起就地重画标签区（不走 refresh/render ⇒ head.changed 不脏也能更新）', () => {
    /* 真跑 renderTags：同一个容器画三遍（原样 / 展开 / 收起 / 选过一条），
     * 并盯住 refresh()/render() 一次都不许被调 —— 它们在 head.changed 判"不脏"时是整个空转的，
     * 走它们等于"点了小标屏上没反应"（这条契约的存在理由）。
     * （旧写法按行切函数体正则找 `this.refresh(` —— 换行/抽小函数就假红，且证明不了运行结果。） */
    const panel = KH.ImportantNote.panel;
    truthy(panel.expandedTags instanceof Set, '展开态要挂面板侧（head 每次重建会把状态清掉）');
    truthy(panel.pickedTags instanceof Map, '选中态要挂面板侧');

    const p = shadowPanel();
    p.expandedTags = new Set();          // 影子面板用自己的集合/映射，别污染真面板单例
    p.pickedTags = new Map();
    let refreshes = 0;
    let renders = 0;
    p.refresh = () => { refreshes += 1; };
    p.render = () => { renders += 1; };

    const item = { note: '甲', entries: [{ kw: '长词条甲', adj: '' }, { kw: '短', adj: '' }] };
    const tagsEl = H.el('div');
    /* 真实面板里标签区挂在已连接的卡片上；垫片要求节点连到文档根才认 isConnected。 */
    document.body.appendChild(tagsEl);
    p.renderTags(tagsEl, item);
    truthy(tagsEl.innerHTML.indexOf('短') >= 0, '未展开时只展示最短那条命中（就地画进传入的容器）');
    eq(tagsEl.querySelectorAll('.khin-tag-list').length, 0, '未展开时不许出下拉列表');
    /* 【2026-12-24 · 需求⑥】下拉不再是 tagsEl 里的内联块，而是挂在 ShadowRoot/文档顶层的 fixed portal：
     * 卡片收起时它也不会被卡片 overflow 裁掉。 */
    truthy(tagsEl.querySelector('[data-kh-tag-title="1"]') && tagsEl.innerHTML.indexOf('<sup class="khin-tag-sup">2</sup>') >= 0,
      '未展开时标题本身就带上标 ²，整条标题可点');
    falsy(!!p._tagPortal, '未展开时没有浮层');

    p.expandedTags.add(item.note);
    p.renderTags(tagsEl, item);
    eq(tagsEl.querySelectorAll('.khin-tag-list').length, 0, '展开后下拉列表不塞进卡片内部');
    truthy(!!p._tagPortal && !!p._tagPortal.el, '展开后应有顶层浮层');
    const portalEl = p._tagPortal.el;
    truthy(portalEl.parentNode && portalEl.parentNode !== tagsEl, '★ 浮层必须挂在卡片容器之外（ShadowRoot/文档顶层），不在 tagsEl 里');
    eq(portalEl.querySelectorAll('.khin-tag-item').length, 2, '下拉要列出全部命中');

    p.expandedTags.delete(item.note);
    p.renderTags(tagsEl, item);
    eq(tagsEl.querySelectorAll('.khin-tag-list').length, 0, '收起后列表必须回到没有（还是同一个容器）');
    falsy(!!p._tagPortal, '收起后顶层浮层也要移除');
    falsy(portalEl.parentNode, '移除的浮层不再挂在顶层容器上');

    p.pickedTags.set(item.note, 0);      // 用户在列表里选了第一条
    p.renderTags(tagsEl, item);
    truthy(tagsEl.innerHTML.indexOf('长词条甲') >= 0, '选过的条目要成为展示的那一条');
    falsy(!!p._tagPortal, '选择后浮层关闭');

    /* 点击标题（而不是数字胶囊）：开 → 再点关。标题只做下拉开关，不触发卡片收起（另有一条委托护栏用例）。 */
    const titleEl = tagsEl.querySelector('[data-kh-tag-title]');
    truthy(!!titleEl, '展开态/多命中时标题带 data-kh-tag-title');
    let stopped = 0;
    const fire = () => {
      const ev = { type: 'click', stopPropagation() { stopped += 1; }, preventDefault() {} };
      titleEl.dispatchEvent(ev);
    };
    fire();
    truthy(!!p._tagPortal, '点标题直接打开下拉');
    eq(tagsEl.querySelectorAll('.khin-tag-list').length, 0, '打开的仍是顶层浮层，不搬进卡片');
    fire();
    falsy(!!p._tagPortal, '再点标题关闭下拉');
    truthy(stopped >= 2, '点标题时阻止冒泡，避免顺带触发卡头折叠');

    eq(refreshes, 0, '★ 不许走 refresh()（head.changed 判不脏 ⇒ 整条 render 会空转）');
    eq(renders, 0, '★ 不许走 render()（同上）');
  });

  suite('important-note · 脏检查（命中未变不重建 DOM）');

  await test('相同集合 → 不脏', () => {
    const a = head.build([hit('甲', '', '笔记')], new Set());
    const b = head.build([hit('甲', '', '笔记')], new Set());
    falsy(head.changed(a, b));
  });

  await test('条目数变化 → 脏', () => {
    const a = head.build([hit('甲', '', '笔记')], new Set());
    const b = head.build([hit('甲', '', '笔记'), hit('乙', '', '笔记')], new Set());
    truthy(head.changed(a, b));
  });

  await test('条目数相同但内容不同 → 脏', () => {
    const a = head.build([hit('甲', '', '笔记A')], new Set());
    const b = head.build([hit('甲', '', '笔记B')], new Set());
    truthy(head.changed(a, b));
  });

  /* 单卡尺寸是**渲染期**写的内联 `--kh-img-size`（renderItems），
   * 所以"只改尺寸、内容没变"必须也算脏，否则卡片尺寸不会刷新（删掉词级尺寸时旧值还会残留） */
  await test('★ 只有 imgSize 变化 → 必须判脏（否则卡片尺寸不刷新）', () => {
    const a = head.build([hit('甲', '', '笔记', { imgSize: '70' })], new Set());
    const b = head.build([hit('甲', '', '笔记', { imgSize: '88' })], new Set());
    truthy(head.changed(a, b), '尺寸变了却不判脏 → 卡片会一直用旧尺寸');
  });

  await test('★ imgSize 从有到无 → 也必须判脏（否则旧内联尺寸会残留）', () => {
    const a = head.build([hit('甲', '', '笔记', { imgSize: '88' })], new Set());
    const b = head.build([hit('甲', '', '笔记')], new Set());
    truthy(head.changed(a, b));
  });

  await test('imgSize 相同 → 不脏（不能因为加了这一项就无谓重建）', () => {
    const a = head.build([hit('甲', '', '笔记', { imgSize: '88' })], new Set());
    const b = head.build([hit('甲', '', '笔记', { imgSize: '88' })], new Set());
    falsy(head.changed(a, b));
  });

  /* 2.0.2.2 需求 2：词级**正文字号**与尺寸同构——也是渲染期内联 `--kh-note-fs`，
   * 判脏口径必须一模一样（漏了就会出现"改了字号卡片不变、删掉字号旧字一直残留"） */
  await test('★ 只有 noteFontSize 变化 → 必须判脏（否则该词字号不刷新）', () => {
    const a = head.build([hit('甲', '', '笔记', { noteFontSize: '14' })], new Set());
    const b = head.build([hit('甲', '', '笔记', { noteFontSize: '18' })], new Set());
    truthy(head.changed(a, b), '字号变了却不判脏 → 卡片会一直用旧字号');
  });

  await test('★ noteFontSize 从有到无 → 也必须判脏（否则旧内联字号会残留）', () => {
    const a = head.build([hit('甲', '', '笔记', { noteFontSize: '18' })], new Set());
    const b = head.build([hit('甲', '', '笔记')], new Set());
    truthy(head.changed(a, b));
  });

  await test('noteFontSize 相同 → 不脏；且字号与尺寸互不串味', () => {
    const a = head.build([hit('甲', '', '笔记', { noteFontSize: '18' })], new Set());
    const b = head.build([hit('甲', '', '笔记', { noteFontSize: '18' })], new Set());
    falsy(head.changed(a, b));
    /* 同一条笔记、只换尺寸不换字号：仍要判脏（说明两个键各占一格，没有互相顶掉） */
    const c = head.build([hit('甲', '', '笔记', { noteFontSize: '18', imgSize: '70' })], new Set());
    const d = head.build([hit('甲', '', '笔记', { noteFontSize: '18', imgSize: '96' })], new Set());
    truthy(head.changed(c, d));
  });

  await test('★ noteFontSize 从有到无（同笔记另一词仍带值）也得判脏', () => {
    const a = head.build([hit('甲', '', '笔记', { noteFontSize: '18' })], new Set());
    const b = head.build([hit('甲', '', '笔记', { noteFontSize: '' })], new Set());
    truthy(head.changed(a, b));
  });

  suite('important-note · 展示内容（用**实际命中的文本**，不是配置原文）');

  await test('★ 正则 `a|b` 只命中 `a` → 卡片标签展示 `a`（旧实现展示配置原文 `a|b`）', () => {
    const items = head.build([hit('a|b', '', '笔记', { text: 'a' })], new Set());
    eq(items.length, 1);
    eq(items[0].entries.map(e => e.kw).join(','), 'a', '应展示实际命中的 a，而不是配置原文 a|b');
  });

  await test('★ 罕见字命中 → 展示命中的那个字（不是「罕见字」三个字；稳定版有此能力）', () => {
    const items = head.build([hit('罕见字', '', '笔记', { text: '昉', rareKey: 'hjz#' })], new Set());
    eq(items.length, 1);
    eq(items[0].entries.map(e => e.kw).join(','), '昉');
  });

  await test('命中文本为空（仅抓取）→ 回落到配置展示名，行为不变', () => {
    const items = head.build([hit('应用名称', '', '笔记', { text: '', fetchOnly: true })], new Set());
    eq(items.length, 1);
    eq(items[0].entries.map(e => e.kw).join(','), '应用名称');
  });

  await test('★ 仅抓取：标签不许写成「🔖 标题 → 标题」（2.0.2.17 需求④）', () => {
    /* 仅抓取没有核心词 ⇒ 编译层 `display` 退回标签词（见 combo.js: `core.trim() || label`），
     * 于是 `→ 后半截` 与前半截一字不差 —— 白占一行宽度（用户原话："节省空间"）。 */
    const items = head.build([hit('计算机软件著作权登记证书', '计算机软件著作权登记证书', '笔记', { text: '', fetchOnly: true })], new Set());
    eq(items.length, 1);
    eq(items[0].entries.length, 1);
    eq(items[0].entries[0].kw, '计算机软件著作权登记证书');
    eq(items[0].entries[0].adj, '', '★ 前后同一个词时不许再出「→」那段');
    truthy(hasTag(head.tagHtml(items[0].entries), '计算机软件著作权登记证书'), '标签串：图标 + 文本');
  });

  await test('★ 前后不是同一个词时「→ 后半截」照旧（不许把这条一刀切掉）', () => {
    const items = head.build([hit('华为', '供应商', '笔记')], new Set());
    eq(items[0].entries[0].adj, '供应商');
    truthy(head.tagHtml(items[0].entries).indexOf('→ 华为') >= 0, '组合词形态不变');
  });

  await test('普通词命中文本与配置一致时照旧（不引入无谓变化）', () => {
    const items = head.build([hit('审核不通过', '', '笔记', { text: '审核不通过' })], new Set());
    eq(items[0].entries.map(e => e.kw).join(','), '审核不通过');
  });

  suite('important-note · 抓取内容挂载到卡片');

  await test('★ 抓取表格 HTML 被拼进卡片内容（多行内容随卡片一起展示）', () => {
    const h = hit('应用名称', '', '用户写的笔记', { fetchHtml: '<table class="kh-table"><tr><td>包名</td><td>com.foo</td></tr></table>' });
    const items = head.build([h], new Set());
    eq(items.length, 1);
    truthy(items[0].note.indexOf('用户写的笔记') >= 0);
    truthy(items[0].note.indexOf('<table class="kh-table">') >= 0, '抓取表格应在内容里');
  });

  await test('只有抓取、没有手写笔记 → 也算有内容（占面板）', () => {
    const h = hit('应用名称', '', '', { fetchHtml: '<table class="kh-table"><tr><td>a</td><td>b</td></tr></table>' });
    eq(head.build([h], new Set()).length, 1);
  });

  await test('★ 消费侧：fetchHtml 为 \'\' / null ⇒ 该字段卡片不渲染（真值判定在 important-note.js 那一处）', () => {
    // 空串与 null 对下游不可区分 ⇒ 两种入参都要落进"没有内容 ⇒ 不留卡"
    eq(head.build([hit('应用名称', '', '', { fetchHtml: '' })], new Set()).length, 0);
    eq(head.build([hit('应用名称', '', '', { fetchHtml: null })], new Set()).length, 0);
    // 反例：真有表格照旧成卡（上面两条不是把"抓取内容"整体关掉了）
    const ok = head.build([hit('应用名称', '', '',
      { fetchHtml: '<table class="kh-table"><tr><td>a</td><td>b</td></tr></table>' })], new Set());
    eq(ok.length, 1);
    // 手写笔记 + 空 fetchHtml：卡片照旧 —— 空掉的是"抓取那一块"，不是整张卡
    const withNote = head.build([hit('应用名称', '', '用户写的笔记', { fetchHtml: '' })], new Set());
    eq(withNote.length, 1);
    truthy(withNote[0].note.indexOf('<table') < 0, '空 fetchHtml 不许留下表格痕迹：' + withNote[0].note);
  });

  await test('★ 复用高亮底色：impNoteBg 进卡片，空串则不铺', () => {
    const withBg = head.build([hit('甲', '', '笔记', { impNoteBg: '#112233' })], new Set());
    eq(withBg[0].bg, '#112233');
    const noBg = head.build([hit('甲', '', '笔记')], new Set());
    eq(noBg[0].bg, '');
  });

  await test('图片尺寸随卡片（词 > 分组 > 全局由编译期解决，这里只透传）', () => {
    const items = head.build([hit('甲', '', '笔记', { imgSize: 88 })], new Set());
    eq(items[0].imgSize, 88);
  });

  /* ==========================================================================
   * 🖼 图片分区：「用户手动收起过」的**作用范围**（K80）
   *
   * 缺陷背景（用户 2026-10-06 报的）：原实现只记一个布尔值 `imgUserCollapsed`，而它
   * **谁也不清**（rebuild 不清、destroy 也不清）⇒ 实际是**整页范围的长期记忆**。
   * 用户场景是"提交之后翻到下一页"—— 那是全新场景、新的图，却因为上一页收过一次
   * 而再也不自动展开了。要的是：同一批条目内尊重收起；换代即作废、有命中照常展开。
   * ========================================================================== */

  suite('important-note · 默认宽度 320px 可经设置页调整（T26 / 2026-11-29：250 → 320）');

  await test('★ 宽度只有一处真源（--khin-panel-w 变量），默认值跟 config 对表', () => {
    const src = read('src/features/important-note.js');
    const panel = (src.match(/\.khin-panel \{[\s\S]*?\n    \}/) || [''])[0];
    truthy(panel.length > 0, '要能定位 .khin-panel 样式块（否则下面的断言跑在空串上等于没测）');
    truthy(/width:\s*var\(--khin-panel-w\)/.test(panel), '.khin-panel 的宽度必须走变量：' + panel);
    /* 反例防回归：宽度原来写死在这里（200px）——「设置页能填、面板不理」就是从这儿来的。
     * [^-] 是为了放过 min-width / max-width 两条合法声明（它们的值本来就不吃这个变量）。 */
    falsy(/[^-]width:\s*\d+px/.test(panel), '.khin-panel 里不许再写死宽度数字：' + panel);
    const wrap = (src.match(/\.khin-wrap \{[\s\S]*?\n    \}/) || [''])[0];
    truthy(/--khin-panel-w:\s*\d+px/.test(wrap), '变量默认值要定义在 .khin-wrap（render 往同一元素写内联值）：' + wrap);
    eq((src.match(/--khin-panel-w:\s*\d+px/g) || []).length, 1, '变量的默认值只许有一处定义');
    /* 两处真源不许漂移：CSS 默认值 == config 默认值；min-width == config 的下界。 */
    eq(Number((wrap.match(/--khin-panel-w:\s*(\d+)px/) || [])[1]), KH.Config.defaults.notePanelWidth,
      'CSS 的默认宽度必须跟 config 的默认值一致（漂移了，设置页读到的与面板显示的不是一回事）');
    truthy(new RegExp('min-width:\\s*' + KH.Config.PANEL_WIDTH_MIN + 'px').test(panel),
      'min-width 必须等于 config 的下界 ' + KH.Config.PANEL_WIDTH_MIN + 'px（min-width 压过 width，只改 width 白改）');
    /* 命中词块的上限是**派生**的：卡片外边距 12 + 边框 2 + 内边距 20 + 卡头按钮 20/22/22 + 间隙 3*3 = 107，
     * 面板宽度或卡头按钮变化时这个减数必须跟着走，不留会过期的字面量 */
    const kw = (src.match(/\.khin-item-kw \{[\s\S]*?\n    \}/) || [''])[0];
    truthy(/max-width:\s*calc\(var\(--khin-panel-w\) - 107px\)/.test(kw),
      '命中词块上限必须跟着面板宽度变量走，且减数 = 卡片外边距 12 + 边框 2 + 内边距 20 + 卡头三按钮 64 + 间隙 9：' + kw);
    /* 卡片化的那一半契约：减数改了，卡片的内边距/外边距也得是那个口径 —— 两边漂了会截字或溢出。 */
    /* 2.0.8.13 需求③：垂直留白收窄（外 6→5、内 7→5）以露出更多首屏卡片；
     * **水平仍是 10**，与 -62px 减数同源。行首锚定是为了跳过深色主题里的 :host(...) .khin-item 规则。 */
    const item = (src.match(/(?:^|\n)    \.khin-item \{[\s\S]*?\n    \}/) || [''])[0];
    truthy(/margin:\s*0 6px 5px/.test(item) && /padding:\s*5px 10px/.test(item) && /border:\s*1px/.test(item),
      '卡片口径（外边距 6 / 内边距 10 / 1px 边框）必须与上面那条减数对得上：' + item);
    truthy(/border-radius:\s*8px/.test(item), '条目的圆角（需求 3：卡片化）：' + item);
    const ap = (src.match(/applyPosition\([^)]*\)\s*\{[\s\S]*?\n    \}/) || [''])[0];
    truthy(ap.length > 0, '要能定位 applyPosition');
    const apCode = ap.replace(/\/\*[\s\S]*?\*\//g, '');   // 只看代码，不看注释里的解释文字
    /* 反例防回归：以前这里是 `const width = this.minimized ? 56 : 360;` ——
     * 改 CSS 后钳位不跟、用户 resize 拉宽后 maxLeft 算错，所以钉住「不许再出现宽度字面量」。 */
    truthy(!/\b360\b/.test(apCode), 'applyPosition 里不许再出现写死的 360（那是 CSS 宽度的第二处真源）');
    truthy(/getBoundingClientRect\(\)\.width/.test(apCode) || /rect\.width/.test(apCode),
      '水平钳位必须读面板实测宽度（rect.width），否则 CSS 改了钳位不生效');
  });

  await test('★ 新配置键 notePanelWidth：默认 250、越界夹边界、坏值回默认（归一函数只有一个）', () => {
    const C = KH.Config;
    eq(C.defaults.notePanelWidth, 320, '默认宽度 320（2026-11-29：250 → 320，值列截断）');
    eq(C.normalize({}).config.notePanelWidth, 320, '缺键 ⇒ 回默认');
    eq(C.normalize({ notePanelWidth: 320 }).config.notePanelWidth, 320, '合法值原样保留');
    eq(C.normalize({ notePanelWidth: 100 }).config.notePanelWidth, 200, '小于下界 ⇒ 夹到 200（不丢用户的数）');
    eq(C.normalize({ notePanelWidth: 9999 }).config.notePanelWidth, 1200, '超过上界 ⇒ 夹到 1200');
    for (const bad of [0, -5, '', null, undefined, 'abc', NaN]) {
      eq(C.normalize({ notePanelWidth: bad }).config.notePanelWidth, 320, '坏值 ⇒ 回默认 320：' + String(bad));
    }
    eq(C.normalizePanelWidth('320'), 320, '字符串数字要认（导入的旧备份里存过字符串）');
    eq(C.normalizePanelWidth(250.6), 251, '面板宽度只收整数');
    eq(C.PANEL_WIDTH_MIN, 200, '下界常量（用户 2026-10-13 拍板 160 → 200）');
    eq(C.PANEL_WIDTH_MAX, 1200, '上界常量（2.0.2.7 用户 2026-10-15：600 → 1200）');
    /* 配置 → 面板的接线：真跑一次 render，直接看 CSS 变量上落下来的值。
     * 以前这里靠正则找 `setProperty('--khin-panel-w', ⏎ …)`（精确到换行缩进）与函数名 ——
     * 等价改写就假红，而"到底写没写上去"仍然没人证明。 */
    const p = shadowPanel();
    p.render([], { notePanelWidth: 320 });
    eq(p.root.style.getPropertyValue('--khin-panel-w'), '320px',
      '面板宽度必须由 render() 从 cfg.notePanelWidth 写到 CSS 变量上（否则设置页改了面板不理）');
    const q = shadowPanel();
    q.render([], { notePanelWidth: 9999 });
    eq(q.root.style.getPropertyValue('--khin-panel-w'), KH.Config.PANEL_WIDTH_MAX + 'px',
      '越界值必须经 config 的唯一归一函数夹到上界（渲染层不许自己复制一份边界）');
    /* consume(hits, cfg) 必须把 cfg 交给 render —— 否则上面那条在真实链路上永远拿不到用户选的值 */
    const src = read('src/features/important-note.js');
    const cons = (src.match(/consume\(hits, cfg\) \{[\s\S]*?\n      \},/) || [''])[0];
    truthy(/panel\.render\([\s\S]*?, cfg\)/.test(cons), 'consume 必须把 cfg 传给 render：' + cons);
  });

  await test('★ 三个外观数字的范围：字号 8 必须能用，越界值仍按各自口径处理（2.0.2.7 放宽）', () => {
    const C = KH.Config;
    /* 用户 2026-10-15 原话：「我有的字号设置为 8，而范围最小是 10，这不符合预期」⇒ 8 必须原样保留 */
    eq(C.normalizeNoteFontSize(8), 8, '★ 8 号字必须原样保留（以前被判越界、回落成 11）');
    eq(C.normalizeNoteFontSize('8'), 8, '字符串数字照收（导入的旧备份里存过字符串）');
    truthy(C.NOTE_FONT_MIN <= 8, '★ 下限必须 ≤ 8（用户真在用的设置），实际 ' + C.NOTE_FONT_MIN);
    eq(C.normalizeNoteFontSize(C.NOTE_FONT_MIN), C.NOTE_FONT_MIN, '下界本身是合法值');
    eq(C.normalizeNoteFontSize(C.NOTE_FONT_MAX), C.NOTE_FONT_MAX, '上界本身是合法值');
    /* 「放宽」不等于「不设界」：明显不合理的值仍按各自口径处理（用户口径：只有 999 这种才拦） */
    eq(C.normalizeNoteFontSize(999), 11, '字号越界 ⇒ 回落默认 11（2.0.2.2 起的老口径，本轮不翻案）');
    eq(C.normalizeImgSize(9999), C.IMG_SIZE_MAX, '图片尺寸越界 ⇒ 夹到边界');
    eq(C.normalizeImgSize(0), C.IMG_SIZE_DEFAULT, '图片尺寸坏值 ⇒ 回默认');
    /* 范围次序：任一对边界写反（lo > default 或 default > hi）都会让"填了不生效"，这里当场红 */
    for (const [lo, def, hi, what] of [
      [C.NOTE_FONT_MIN, C.NOTE_FONT_DEFAULT, C.NOTE_FONT_MAX, '字号'],
      [C.IMG_SIZE_MIN, C.IMG_SIZE_DEFAULT, C.IMG_SIZE_MAX, '图片尺寸'],
      [C.PANEL_WIDTH_MIN, C.PANEL_WIDTH_DEFAULT, C.PANEL_WIDTH_MAX, '面板宽度']
    ]) {
      truthy(lo <= def && def <= hi, what + ' 的区间必须含默认值：' + lo + ' ≤ ' + def + ' ≤ ' + hi);
    }
  });

  await test('★ 设置页三个数字输入的 min/max 都取自 config 常量（imgSize / 字号 / 面板宽度）', () => {
    const html = read('options/options.html');
    const pairs = [
      ['pf-imgSize', 'IMG_SIZE_MIN', 'IMG_SIZE_MAX'],
      ['pf-noteFontSize', 'NOTE_FONT_MIN', 'NOTE_FONT_MAX'],
      ['pf-notePanelWidth', 'PANEL_WIDTH_MIN', 'PANEL_WIDTH_MAX']
    ];
    for (const [id] of pairs) {
      truthy(html.indexOf('id="' + id + '"') >= 0, '设置页要有 #' + id);
      falsy(new RegExp('id="' + id + '"[^>]*min=').test(html),
        '#' + id + ' 的 min 不许写死在 HTML 里（那会和 config 的下界漂移）');
      falsy(new RegExp('id="' + id + '"[^>]*max=').test(html), '#' + id + ' 的 max 也不许写死');
    }
    const js = read('options/options.js');
    for (const [id, lo, hi] of pairs) {
      truthy(new RegExp("limitInput\\(\\$\\('" + id + "'\\), KH\\.Config\\." + lo + ", KH\\.Config\\." + hi + "\\)").test(js),
        '#' + id + ' 的 min/max 必须从 config 的边界常量写进去（2.0.2.6 起三个数字输入统一走 limitInput）');
    }
    truthy(/KH\.Config\.normalizePanelWidth\(\$\('pf-notePanelWidth'\)\.value\)/.test(js),
      '保存前必须过 config 的归一函数（坏值不许落盘）');
    truthy(/patch\(\{ notePanelWidth: w \}\)/.test(js), '归一后的值才落盘（顶层键，不走 saveNested）');
    truthy(js.indexOf("$('pf-notePanelWidth').value = w;") >= 0,
      '归一后的值要回显进框里（别让框里停着一个没生效的数）');
    /* 陈旧说明：那段「📋 复制这张图的全部识别文字」说的是 T25 已删的按钮 */
    falsy(html.indexOf('复制这张图的全部识别文字') >= 0, '设置页不许再描述那个已删的复制按钮');
    /* 2.0.2.1 需求 4 起全文栏默认可见、还能拖走，措辞随之改；断言只钉「通路说清没有」，
     * 不钉整句 —— 否则改一句文案就红，护栏变成绊脚石。 */
    truthy(html.indexOf('选中后 Ctrl+C') >= 0, '要写清真正可用的复制通路（大图全文栏选中复制）');
    truthy(html.indexOf('全文栏') >= 0 && html.indexOf('一键复制') >= 0,
      '复制通路要连「去哪复制」一起说清：全文栏 + 它自带的一键复制');
  });

  suite('important-note · 抓取字段标题可截断、内容必须完整（用户 2026-10-11：标题省宽度）');



  /* 【2.0.2.17 需求①】字段名格不再带后缀 ⇒ 补包裹回到「整格文本包一层」这最简单的一步。
   * 只锁源码形状：垫片的 `ShimElement` 没有 `firstChild`，`noteFragment` 的搬移循环在 node 环境里跑不起来
   * （上面那条"历史笔记同样生效"也是源码断言，同一原因）；真机行为由 `_e2e/ui.test.js` 覆盖。 */

  suite('important-note · 面板 UI 修复批（T29）');

  /** 单行规则（`{ … }` 不换行的那种）—— CSS_OF 用的是"到下一个 4 空格缩进的 }"，单行规则会多吞。 */
  const RULE = (src, sel) => (src.match(new RegExp(sel.replace(/\./g, '\\.').replace(/\s+/g, '\\s+') + ' \\{[^}]*\\}')) || [''])[0];



  await test('★ 长按不当作点击：按住 ≥600ms 且没位移 ⇒ 不打开面板（T40 / T37 真机实测）', () => {
    const src = read('src/features/important-note.js');
    /* 真机实测（qa 取证）：按住约 1 秒不动再松手 ⇒ 面板自己弹开，鼠标与触屏都复现
     * —— FAB 同时是「展开」按钮与「拖动」把手，长按在浏览器眼里就是一次普通 click。
     * 判据：按住 ≥600ms 且期间无位移 ⇒ 不打开；快击照旧；拖完仍由 dragMoved 否决；
     * 键盘（Enter/空格不派发 pointerdown）必须仍然可用。 */
    const clickAt = src.indexOf("fab.addEventListener('click'");
    truthy(clickAt >= 0, 'FAB 的 click 通路不见了（T29 加的展开入口）');
    const fabClick = src.slice(clickAt, src.indexOf('});', clickAt));
    const downAt = src.indexOf("fab.addEventListener('pointerdown'");
    truthy(downAt >= 0, 'FAB 的 pointerdown 通路不见了（拖动把手）');
    const fabDown = src.slice(downAt, src.indexOf('});', downAt));

    truthy(/const FAB_LONG_PRESS_MS = 600;/.test(src), '阈值必须是具名常量 600ms（用户拍板值）');
    const constAt = src.indexOf('const FAB_LONG_PRESS_MS = 600;');
    truthy(/真机|按住/.test(src.slice(Math.max(0, constAt - 400), constAt)),
      '常量上方要写明理由（真机实测：按住约 1 秒松手会误开面板）');

    truthy(/this\.fabPressAt = Date\.now\(\);/.test(fabDown),
      '按下时要记时间戳 —— 这是时长判定的起点');
    truthy(/this\.dragMoved = false;/.test(fabDown),
      '每次按下先清掉上一次的拖动标记：拖动后若没派发 click，别让它吞掉下一次键盘激活');
    truthy(/fabPressAt: 0/.test(src), '时间戳默认值是 0（未记录 = 放行）');

    /* T41（lead 2026-10-12 口径）：时长必须在**指针事件**里量、click 只读 —— click 的派发延迟是
     * 浏览器行为（触屏尤其明显：指针抬起后还要等一次双击/缩放手势判定），拿它当计时源会把一次
     * 快速轻点误判成长按，"轻点开面板"在触屏上就没了。结算点 = startDrag 的 pointerup 收尾。 */
    truthy(/fabHeldMs: 0/.test(src), '要有一个结算字段，默认 0（未记录 = 放行，供键盘通路用）');
    truthy(/if \(this\.fabPressAt\) \{ this\.fabHeldMs = Date\.now\(\) - this\.fabPressAt; this\.fabPressAt = 0; \}/.test(src),
      '时长必须在 pointerup 里结算（指针事件里量），不许在 click 里现算');
    truthy(/window\.addEventListener\('pointercancel', up\)/.test(src),
      'pointercancel（触屏被系统接管，没有 pointerup）也要结算并清干净：否则残留时间戳会把下一次真实点击当成长按否决');
    truthy(/const heldMs = this\.fabHeldMs;/.test(fabClick), 'click 只读结算值，不参与计时');
    falsy(/Date\.now\(\)/.test(fabClick), 'click 里不许出现计时源（派发延迟不可控）');
    truthy(/const keyboard = !e \|\| e\.detail === 0;/.test(fabClick),
      '键盘激活（detail 为 0，前面没有 pointerdown）必须能分辨出来');
    truthy(/if \(keyboard\) \{ this\.dragMoved = false; this\.fabHeldMs = 0; openPanel\(\); return; \}/.test(fabClick),
      '键盘这一次一律放行，并清掉可能残留的手势状态（否则拖动收尾/pointercancel 的旧状态会吞掉键盘激活）');
    falsy(/keyboard[\s\S]{0,120}?FAB_LONG_PRESS_MS/.test(fabClick),
      '键盘通路不许过时长闸门（T29 刚让 FAB 键盘可达，不许改回不可达）');
    truthy(/this\.fabHeldMs = 0;/.test(fabClick), '结算值用完即清，别把上一次的按住时长带到下一次');
    truthy(/if \(heldMs >= FAB_LONG_PRESS_MS\) return;/.test(fabClick),
      '按住 ≥600ms 且没位移 ⇒ 直接返回，不打开面板');
    truthy(/if \(this\.dragMoved\) \{ this\.dragMoved = false; this\.fabHeldMs = 0; return; \}/.test(fabClick),
      '拖完补发的 click 仍由 dragMoved 否决，并且要一起清掉结算值（别让拖动时长污染下一次点击）');
    falsy(/setTimeout|setInterval/.test(fabClick), '不许为此新造长按定时器（按下记时间戳足够）');
    falsy(/(keydown|keyup)[^]{0,160}?fabPressAt/.test(src),
      '键盘通路不许与按住时长挂钩（T29 刚把 FAB 变成键盘可达，别改回不可达）');
  });




  await test('★ T43：大图平移放开到整屏 —— 只保证"不被拖丢"（120px 仍在视口内）', () => {
    const src = read('src/features/important-note.js');
    /* 用户原话（2026-10-12）："大图模式，图片拖动范围有点小，被限制在容器里面"。
     * 旧式是「图边贴视口边 + 60px 余量」，而大图常态是 84vw < 视口宽 ⇒ Math.max(0, …) 把整项压成 0
     * ⇒ scale=1 时只剩 60px 可挪。新式按「至少 KEEP 像素还在视口内」推导，图可以摆到整屏任意位置。 */
    truthy(/const LIGHTBOX_PAN_KEEP = 120;/.test(src),
      '常量必须是 LIGHTBOX_PAN_KEEP = 120（lead 拍板值：不至于把图拖丢的下限）');
    const fnAt = src.indexOf('const clampPan = (tx, ty) => {');
    truthy(fnAt >= 0, '要有 clampPan 本体（没匹配到说明它被重写了）');
    const fn = src.slice(fnAt, src.indexOf('};', fnAt));
    truthy(/const limX = Math\.max\(0, \(window\.innerWidth \+ r\.width\) \/ 2 - LIGHTBOX_PAN_KEEP\);/.test(fn),
      'X 上界必须是 (视口宽 + 图宽) / 2 − KEEP：图能摆到整屏，只保证不被拖丢');
    truthy(/const limY = Math\.max\(0, \(window\.innerHeight \+ r\.height\) \/ 2 - LIGHTBOX_PAN_KEEP\);/.test(fn),
      'Y 同构（一次改完 X/Y，别只改一半）');
    truthy(/Math\.min\(limX, Math\.max\(-limX, tx\)\)/.test(fn), '夹紧仍绕原点对称（复位/双击回中的前提）');
    /* 反向守卫：只加不改 —— 旧式一旦留下，小图又会退回"只剩 60px 可挪"，而且更难发现。
     * 注意注释里也不许写出旧式，否则这条会把注释算成命中。 */
    falsy(/r\.width - window\.innerWidth/.test(src), '旧式（图边贴视口边）不许留在文件里');
    falsy(/r\.height - window\.innerHeight/.test(src), 'Y 同构的旧式同样不许留');
    falsy(/LIGHTBOX_PAN_SLACK/.test(src), '旧常量名必须彻底消失（不许两个常量并存）');
    /* 求值顺序（lead 追加要求）：clampPan 读的是**活的** getBoundingClientRect ⇒ 必须先把本次
     * 缩放/旋转写进 transform、再夹紧。顺序反了它拿到的是上一次留下的尺寸 —— 从 4× 缩回 1× 时
     * 按旧的大盒算出很大的边界，平移量原样留下（用户看到"缩回来图飞出去"），要等下次 apply 才收回。 */
    const ap = (src.match(/const paintTransform = \(\) => \{[\s\S]*?\n      \};/) || [''])[0];
    truthy(ap.length > 0, '要有 paintTransform 本体（apply 末尾调用它来写 transform 并夹紧）');
    const firstTransform = ap.indexOf('img.style.transform');
    const clampCall = ap.indexOf('clampPan(');
    truthy(firstTransform >= 0 && clampCall > firstTransform,
      'paintTransform 里必须"先写 transform 再 clampPan"（否则按上一次的盒算边界）');
    /* 反向守卫（可判定，不是永远为真）：被夹紧时要写第二次 transform ⇒ apply 体内恰好两次赋值；
     * 旧顺序只有一次赋值 ⇒ 这条会红。且第二次必须在"确实被夹紧"的条件里，不夹紧不许写。 */
    eq((ap.match(/img\.style\.transform/g) || []).length, 2,
      'paintTransform 体内 img.style.transform 必须恰好两次（首次无条件、第二次只在被夹紧时）');
    truthy(/if \(p\.x !== tx0 \|\| p\.y !== ty0\) \{[\s\S]{0,240}?img\.style\.transform/.test(ap),
      '第二次赋值必须在"确实被夹紧"的条件分支里（不夹紧时不许多写一次 style）');
  });


  /* ==========================================================================
   * T60 回归：「双击收起态 FAB 无法展开面板」——真机 e2e（_e2e/content.test.js
   * 「★ 双击标题栏收起为圆形 FAB，再双击展开」）第二步红，`.khin-panel` 300ms 后不存在。
   *
   * 机制（源码全路径，逐行可核）：一次鼠标双击 = down/up/click(1) → down/up/click(2) → dblclick。
   *   · click(1) 落点 = FAB 中心：`important-note.js` 的 click 过三道具后调 openPanel()
   *     （:1252-1256），里面 `renderContent()` **就地换壳** `this.root.innerHTML = …`
   *     （:1245-1247 的 FAB → :1288-1311 的 `.khin-panel` + `.khin-header`）；
   *   · 第二次 click 与 dblclick 仍落在同一屏幕坐标 —— 坐标处已经是刚生成的 `.khin-header`
   *     （FAB 是 48×48 的圆、贴 wrap 左上角，wrap 就是面板起画点；header 是面板第一行、
   *      横向铺满，两盒必然相交），于是命中 :1377-1381 的 header dblclick ⇒ 当场 `minimized = true`
   *     又收回去（用户看到闪一下）⇒ e2e 断言 `.khin-panel` 不存在。
   * 回归来处：click 打开 FAB 是 T29 把 FAB 从 div 改成真 <button> 时加的（:1241-1243 注释），
   * 在那之前 FAB 只绑 dblclick、第一次 click 不开面板，所以这条用例当时是绿的。
   *
   * 装置说明（与上面 T40 / T52 同一条边界）：tests/harness.js 的 ShimElement **有**事件通道
   * （T38 起），但 pointerdown/pointerup 的**拖拽管线在 window 上**（window === global，
   * Node 的 global 不是 EventTarget），document 的监听器也是空实现（:357）——
   * 本套件里没有可用的指针事件管线，所以这里照本文件既有手法**逐字钉住源码表达式**。
   * 「≤600ms 不许收起」这条同时封住 "删掉守卫" 与 "守卫挂错事件" 两种改法（下面第 ② 条）。
   * 真机复验（第二次落点是不是 header）由 qa 用 _e2e 仪器做，本文件不下结论。
   * ========================================================================== */

  /* ==========================================================================
   * 四态入口（2026-11-03 用户拍板 A：贴边条 / 摘要列 / 手风琴 / 浮窗）。
   * 旧 T60 用例钉的是「FAB 展开同一秒内双击标题栏不许收起」——FAB 入口已删，默认形态变成
   * 贴边条；双击标题栏的新语义是「浮窗 → 贴边条」，不再有「FAB 换壳后第二次落点撞 header」。
   * 该竞态守卫仍保留在 header 里（fabOpenedAt 窗口），所以下面仍钉住它，但不再钉 FAB 源码。
   * ========================================================================== */

  suite('important-note · 四态入口：贴边条悬停/点击 + 浮窗标题栏双击回贴边');



  /* ==========================================================================
   * 【T63 · 真机 e2e 抓到的真产品缺陷】命中词块的复制反馈被列表重建吃掉
   *
   * 现场：点图片命中卡片上的命中词 chip，产品给它加 `.copied`（成功）/ `.failed`（失败）并改
   * title，1200ms 后复位 —— 这是承诺给用户的反馈窗口。但 `renderImgSection()` 每次都把列表
   * **整体重建**（`this.imgListEl.textContent = ''`，:1554），而只要 OCR 状态一变
   * （`KH.ImgOcr.onChange(() => panel.renderImg())`，:1918）就会重建一次 ⇒ 被点的 chip 当场游离，
   * 类名留在死节点上，屏幕上的绿框约 1/4 秒就没了。
   * qa（T62）真机读数：点击后 `.copied` 在 ms≈17–21 出现；ms≈94–330 图片列表整段 childList 删+加；
   * ms≈306–335 被点的 chip 已 `connected:false`，活着的面板里同文本 chip 的类名已不含 copied。
   *
   * 修法（本套用例钉的就是它）：这份瞬时反馈从**节点状态**提升为**面板级待显示状态**
   * `panel.imgCopyMark = { key, ok, at }`；建 chip 时命中同一稳定键且仍在窗口内就把类与 title
   * 一并补上（重建自动重放）；窗口一到由 `imgClearCopyMark` 在**活着的**列表里按 `dataset.k`
   * 找回 chip 复位 —— 只用节点 classList 记状态，就必然被下一次重建吃掉。
   *
   * 装置说明（与上面 T40 / T52 同一条边界）：tests/harness.js 的 ShimElement **有**事件通道
   * （T38 起）与 dataset（本 rig 补的），但 document 的监听器仍是空实现（:357）——
   * 这里给原型临时补 `dataset`、用完原样还原（同 k76-r4 那个文件对
   * querySelector 的处理手法）；`setTimeout` 收进队列由用例自己触发（**不真等 1200ms**）；
   * 剪贴板成败由 navigator.clipboard 的有无决定（垫片没有 execCommand ⇒ 退回 legacyCopy 必然 false，
   * 失败态因此是**真实**走出来的，不是硬塞的）。面板实例照本文件既有手法：原型继承造影子面板。
   * ========================================================================== */

  suite('important-note · T38 垫片事件通道：面板装进页面 + click 委托（原来完全没跑过）');

  /** 往给定容器里放一张缩略图（真实 DOM 里 :1602 就是这么写 thumb.src 的） */
  const thumbIn = (into, src, alt) => {
    const im = H.el('img');
    im.setAttribute('src', src);
    im.setAttribute('alt', alt || '');
    into.appendChild(im);
    return im;
  };

  await test('★ T38-1 panel.ensure(document) 在垫片里不再抛：宿主进 body、wrap 记到 root、重复调用复用同一宿主', () => {
    const p = shadowPanel();
    const before = document.body.children.length;

    const host = p.ensure(document);

    truthy(host, 'ensure 必须有返回值（修前在 :1100 当场抛，连这一行都到不了）');
    eq(document.body.children.length, before + 1, '只许挂一个宿主进 body');
    /* ⚠️ 元素只能比引用，别交给 eq / truthy 的**自动报错串**：eq 是先把
     * `JSON.stringify(expected)` 与 `stringify(actual)` 拼好消息再断言 ⇒ 元素带 parentNode
     * 回环，即使两边相等也当场抛 "Converting circular structure to JSON"（本用例第一版就栽在这）。
     * 带 msg 的 truthy/falsy 不受影响（`msg || JSON.stringify(v)` 短路）。 */
    truthy(document.body.children[document.body.children.length - 1] === host,
      '新宿主就是刚 append 的那个');
    eq(host.id, 'kh-important-note-host', '宿主 id 走唯一真源 HOST_ID');
    eq(host.getAttribute('data-kh-ext-ui'), '1',
      '自身 UI 标记：内容脚本的清理 / observer / 悬停命中都靠它整体跳过');
    truthy(p.root && p.root.classList.contains('khin-wrap'),
      'ensure 要把 .khin-wrap 记到 root —— 下面那条 click 委托就挂在它上面');
    truthy(p.ensure(document) === host,
      '宿主已经在 body 里（isConnected）⇒ 重复 ensure 必须复用它');
    eq(document.body.children.length, before + 1, '重复调用后 body 里的宿主数量不变');
  });

  await test('★ T38-2 冒泡 click 走 :1100 的委托：点影子根里的缩略图 ⇒ 灯箱打开并显示这张图', () => {
    const p = shadowPanel();
    p.ensure(document);
    /* 包一层 div：监听器在 root、目标 img 是孙辈 ⇒ 这条命中的是**冒泡**。
     * 若有人把处理器改成直接绑在 img 上，真机点缩略图的通路照样断，这里是钉子。 */
    const wrap = H.el('div');
    const im = thumbIn(wrap, 'https://ex.com/a.png', '甲');
    p.root.appendChild(wrap);

    const before = document.body.children.length;
    im.dispatchEvent({ type: 'click' });

    const fresh = document.body.children.slice(before);
    eq(fresh.length, 1, '点缩略图必须新建一个灯箱宿主（0 = 委托没跑；>1 = 装了两次）');
    eq(fresh[0].id, 'kh-note-lightbox', '宿主 id 走唯一真源 LIGHTBOX_ID');
    const sr = fresh[0].shadowRoot;
    truthy(sr.querySelector('.kh-lb'), '灯箱容器要在影子根里');
    eq(sr.querySelector('.kh-lb-img').getAttribute('src'), 'https://ex.com/a.png',
      '灯箱里那张图必须就是被点的那张 —— 打开态的硬证据（只在 apply() 里写）');
  });

  /* 【2.0.16.8 · m21072】用户要一边看大图、一边对面板里的重要笔记 ⇒ 三件事缺一不可：
   * 遮罩不再压暗（背景透明）、灯箱层级低于面板（否则透明遮罩照样吃点击）、有一个看得见的关闭入口。 */
  await test('★ 2.0.16.8 大图容器不压暗整页，且层级让位给面板、带显式关闭（用户 m21072）', () => {
    const src = read('src/features/important-note.js');
    truthy(/\.kh-lb \{ position: fixed; inset: 0; z-index: 2147483400; background: transparent;/.test(src),
      '★ 遮罩必须透明（压暗之后面板里的参照物就看不见了）且层级写死在这个值上');
    const m = /\.kh-lb \{ position: fixed; inset: 0; z-index: (\d+)/.exec(src);
    truthy(m && Number(m[1]) < 2147483646,
      '★ 灯箱层级必须低于面板（面板 z-index: 2147483646）—— 否则透明遮罩依旧挡住面板的点击');
    truthy(src.indexOf("kh-lb-close") >= 0, '工具条里要有显式关闭按钮（不能只靠 Esc 与点空白）');
    truthy(src.indexOf('VIEW.lbClose') >= 0, '关闭按钮的文案必须走 ocr-copy 单源（门禁：面板文案不许硬编码）');
  });


  /* 【2.0.16.8 · 用户 m22343】反馈两点：①容器里是占位牌不是 PDF 本体；②PDF 的识别文字栏漂到左上角。
   * 本体：iframe + 后台取字节建 blob:；
   * 【2.0.16.9 · 用户 m22479】全文栏最终改成**固定默认位**（视口右侧）——不量任何图片/PDF 矩形，
   * 宽高由用户拖右下角抓手自己定 ⇒ 上面那条「漂移」从根上消失。 */
  await test('★ 2.0.16.8/2.0.16.9 容器里放 PDF 本体，全文栏默认位固定、不跟图矩形走（m22343 / m22479）', () => {
    const src = read('src/features/important-note.js');
    truthy(/\.kh-lb-pdfframe \{[\s\S]{0,80}?width: min\(84vw, 900px\); height: min\(78vh, 860px\);/.test(src),
      '★ 本体用一个有明确尺寸的 iframe（尺寸不定时内建阅读器会塌成一条）');
    truthy(src.indexOf('class="kh-lb-pdfframe" hidden') >= 0, '★ 默认 hidden：没有字节时不摆空白 iframe');
    truthy(src.indexOf('kh-lb-pdfstate') >= 0, '占位牌里要有状态句（正在打开/为什么打不开）');
    truthy(/type: MSG\.PDF_BYTES, url: src/.test(src), '★ 走专线拿字节（页面侧自己 fetch 跨域拿不到）');
    truthy(/URL\.createObjectURL\(new Blob\(\[u8\], \{ type: 'application\/pdf' \}\)\)/.test(src),
      '★ 字节要在页面侧转 blob: 再喂 iframe（站点 URL 直接塞 iframe 会被 X-Frame-Options 挡）');
    truthy(/URL\.revokeObjectURL\(it\.url\)/.test(src), '★ 关灯箱要回收 blob（不然每次开关都漏一份 PDF 内存）');
    /* 【2.0.16.17 · 体检】关灯箱时还在路上的取字节请求必须作废：否则回调回来照样建 blob、
     * 写缓存、给隐藏 iframe 设 src，那份 PDF 就常驻内存到下次「同相册打开再关闭」。 */
    truthy(src.indexOf('host._lbSeq = (host._lbSeq || 0) + 1;') >= 0, '★ 关闭时作废在途请求（序号 +1）');
    truthy(/const seq = host\._lbSeq \|\| 0;/.test(src), '★ 发请求时记下序号');
    truthy(/const stale = \(host\._lbSeq \|\| 0\) !== seq;/.test(src), '★ 回调先判过期');
    truthy(/if \(made\) \{ try \{ URL\.revokeObjectURL\(made\); \}/.test(src), '★ 过期回调新建的 blob 要就地回收');
    /* 【2.0.16.9 · m22479】漂移的根治：默认位固定在视口右侧，不再量任何舞台矩形。 */
    truthy(src.indexOf('const stageEl = (!img.hidden') < 0,
      '★ 不许再按 img/pdf 的矩形摆全文栏（PDF 时矩形全 0 就是漂到左上角的根因）');
    truthy(/const custom = host\._sideSize \|\| null;/.test(src),
      '★ 宽高优先用用户自己拖出来的 `_sideSize`');
    truthy(/side\.style\.top = '88px';/.test(src), '★ 默认位固定（视口右侧 top:88），与图片矩形无关');
    truthy(src.indexOf('kh-lb-side-rs') >= 0, '★ 右下角要有调整宽高的抓手');
    truthy(src.indexOf('VIEW.paneResize') >= 0, '★ 抓手文案走 ocr-copy 单源');
    /* 【2.0.16.10 · 用户 m22896】缺值/比对只报**值本身**，不再挂「（某字段抓到的内容）」；
     * 还没读到基准时说「还没读到…值」而不是「页面上没有内容」；命中词回显**裸词**。 */
    truthy(src.indexOf('V.imgMissValueFrom') < 0 && src.indexOf('V.imgCmpDiffFrom') < 0,
      '★ 不许再挂「（某字段抓到的内容）」这一类字段说明');
    /* 【2.0.23.34 · 用户 m01719】未命中的悬停不再罗列缺的字段 / 动态值 / 命中词，只保留「没识别出文字」。 */
    truthy(src.indexOf('V.imgMissValue') < 0 && src.indexOf('V.imgMissField') < 0 && src.indexOf('V.imgMissNoWord') < 0,
      '★ 2.0.23.34 未命中的悬停不再罗列缺的字段/动态值/命中词');
    truthy(/function missNote\(it\) \{[\s\S]*?return V\.imgMissEmpty \|\| '';/.test(src),
      '★ 图片未命中只剩「没识别出文字」这条非词表诊断');
    truthy(src.indexOf('x.tried') >= 0, '★ 比对缺项要读试过的值');
    truthy(src.indexOf('V.imgCmpNoValue') >= 0, '★ 基准没到时要说明「还没读到值」');
    /* 【2.0.23.33】悬停说明改由 `frameVerdictOf` 一次拼好（比对行在前、命中行在后），
     * `markOneImg` 只消费结果、不再二次前置拼接 ⇒ 任何一维都不会重复或吞掉另一维。 */
    truthy(src.indexOf('if (cmpLine && tip !== cmpLine)') < 0, '★ 2.0.17.5/2.0.23.33 比对提示只拼一次，悬停不重复');
    truthy(/const lines = \[\];\s*if \(cmpLine\) lines\.push\(cmpLine\);\s*if \(hitLine\) lines\.push\(hitLine\);/.test(src),
      '★ 2.0.23.33 悬停两维一次拼好（比对在前、命中在后）');
    truthy(src.indexOf('const tip = got ? got.tip : null;') >= 0, '★ markOneImg 只消费判决结果，不再二次拼接');
    /* 【2.0.17.5 · 用户 m26340】深查结论块要看得清：徽标 + 结论短语 + 依据三层，不再是一行灰字。 */
    truthy(src.indexOf('khin-ai-badge') >= 0, '深查块要有状态徽标（形状可辨，不只靠颜色）');
    truthy(src.indexOf('khin-ai-hdt') >= 0, '深查块要有结论短语层');
    truthy(src.indexOf('V.riskHdScan') >= 0, '结论短语走文案单源');
    truthy(src.indexOf('RA.auditCard(table, this.cfg)') >= 0, '本地初筛要吃用户自定义词库');
    truthy(src.indexOf('okVals') >= 0, '★ 比对一致时也要展示内容本身（值），不是只给字段名');
    truthy(src.indexOf('missReason(') < 0, '★ 2.0.23.34 旧的未命中词表解释入口已删除（不再拼长串括号说明）');
    /* 【2.0.16.10 · 用户 m22896】PDF 文字栏也要标命中词（旧实现 hits 恒空 ⇒ 一片纯文本）。 */
    truthy(src.indexOf('hits: pHits') >= 0, '★ PDF 条目要带命中词进灯箱');
    truthy(src.indexOf('ocrHits(one)') >= 0, '★ PDF 命中词与图片共用同一份 ocrHits');
    const copy = read('src/ui/ocr-copy.js');
    truthy(copy.indexOf('imgMissValueFrom:') < 0 && copy.indexOf('imgCmpDiffFrom:') < 0,
      '文案单源里也要删掉字段说明模板');
    truthy(copy.indexOf('imgCmpNoValue:') >= 0, '文案单源要有 imgCmpNoValue');
    truthy(copy.indexOf('imgMissNoWord:') < 0 && copy.indexOf('imgMissValue:') < 0 && copy.indexOf('imgMissField:') < 0,
      '★ 2.0.23.34 未命中词表/缺值/字段名的文案模板一并删除，不留死文案');
    truthy(copy.indexOf('paneResize:') >= 0, '文案单源要有 paneResize');
    /* 「在新标签页打开」原先只读 img.src，PDF 条目上点了没反应。 */
    truthy(/const cur0 = \(host\._gallery \|\| \[\]\)\[host\._idx \|\| 0\];/.test(src),
      '★ 逃生口要从相册条目取地址（img 在 PDF 条目上没有 src）');
    truthy(/cur0 && cur0\.pdf\) \? String\(cur0\.src/.test(src), '★ PDF 条目要用自己的 src');
    /* 【2.0.16.10 · 用户 m22896】证书图与授权书分属两条规则时，重算与基准都要跨规则：
     * 只认本规则 ⇒ 授权书永远「没取到值」。 */
    const ocrSrc = read('src/features/img-ocr.js');
    /* 【2.0.23.x】比对结果必须随晚到候选值刷新：不再跳过已通过/已有值的条目，否则旧 diff 永不更新；队列仍按证书优先 */
    truthy(ocrSrc.indexOf('function refreshCmp(afterIt)') >= 0, '★ 结果到达后刷新 done 条目的比对结论');
    truthy(ocrSrc.indexOf('cmpUnsettled(it)') < 0, '★ 不再只重算还没拿到基准的条目（晚到候选值也要能纠正旧 diff）');
    truthy(/function refreshCmp\(afterIt\) \{[\s\S]*?if \(!it \|\| it\.state !== 'done' \|\| !it\.text\) continue;[\s\S]*?it\.cmp = cmpJudge/.test(ocrSrc),
      '★ 每笔结果到达后，所有 done 条目都重算比对');
    truthy(ocrSrc.indexOf('function recordCmpForRule') < 0, '★ 全量重算入口应当已经删除');
    truthy(ocrSrc.indexOf('orderedForOcr()') >= 0, '★ 提交队列走优先级顺序');
    truthy(ocrSrc.indexOf('alt.length === 1') >= 0, '★ 跨规则找基准只接受唯一值（两个不同值不猜）');
  });
  await test('★ T38-3 反向：点非 IMG、或 IMG 没有 src ⇒ 不许开灯箱（同时证明上面那条不是空断言）', () => {
    const p = shadowPanel();
    p.ensure(document);
    const wrap = H.el('div');
    const im = thumbIn(wrap, 'https://ex.com/a.png', '甲');
    const chip = H.el('span');
    chip.textContent = '一对一';
    wrap.appendChild(chip);
    const noSrc = H.el('img');                     // IMG 但没有 src
    wrap.appendChild(noSrc);
    p.root.appendChild(wrap);

    const before = document.body.children.length;
    chip.dispatchEvent({ type: 'click' });         // 委托第一行 `t.tagName !== 'IMG'` 就该 return
    noSrc.dispatchEvent({ type: 'click' });        // `!t.src` 同样 return
    eq(document.body.children.length, before, '点这两种都不许新建灯箱宿主');

    im.dispatchEvent({ type: 'click' });           // 反向用例的另一半：同一个装置里点真 IMG 必须开
    eq(document.body.children.length, before + 1,
      '同一装置里点真 IMG 必须开 —— 否则上面那条"没开"是空断言（装置坏了也说没开）');
  });

  await test('★ T38-4 垫片事件通道本身：注册序 / stopPropagation / removeEventListener / target', () => {
    const parent = H.el('div');
    const child = H.el('span');
    parent.appendChild(child);
    const seq = [];
    const a = () => seq.push('a');
    const b = (e) => { seq.push('b'); e.stopPropagation(); };
    child.addEventListener('click', a);
    child.addEventListener('click', b);
    parent.addEventListener('click', (e) => seq.push('parent:' + (e.target === child)));

    child.dispatchEvent({ type: 'click' });
    eq(seq.join(','), 'a,b',
      '同一元素上的多个监听器按注册序执行；stopPropagation 之后不再往祖先冒泡');

    child.removeEventListener('click', b);
    seq.length = 0;
    child.dispatchEvent({ type: 'click' });
    eq(seq.join(','), 'a,parent:true',
      '摘掉监听器后冒泡恢复；target 是**被派发的那个节点**，不是当前正在跑的监听器宿主');
  });

  await test('★ T38-5 window 事件通道（需求 1 的垫片前提）：window 就是 global，现给它 add/remove + __khFire', () => {
    eq(typeof window.addEventListener, 'function', 'window 上必须有 addEventListener（生产代码挂 resize 靠它）');
    eq(typeof window.removeEventListener, 'function', 'window 上必须有 removeEventListener');
    eq(typeof window.__khFire, 'function', '要有派发口，单测才谈得上"派发一次 resize"');
    const seq = [];
    const a = () => seq.push('a');
    const b = () => seq.push('b');
    window.addEventListener('resize', a);
    window.addEventListener('resize', b);
    window.__khFire('resize');
    eq(seq.join(','), 'a,b', '按注册序派发');
    window.removeEventListener('resize', a);
    seq.length = 0;
    window.__khFire('resize');
    eq(seq.join(','), 'b', 'removeEventListener 真摘掉（不是只摆个空实现）');
    window.removeEventListener('resize', b);
    seq.length = 0;
    window.__khFire('resize');
    eq(seq.join(','), '', '摘干净后再派发不该有回调');
  });

  /* ==================================================================
   * 2.0.2.4 需求②：**同一张图只占一行**
   *
   * 【用户原话】「关键词a，抓取字段：截图，图片命中词，一对一；关键词b，抓取字段：截图，
   *   图片命中词，美女。这种情况会重复识别，浪费资源。」引擎侧只识别一次由 ocr-long-image
   *   那条端到端钉住；这里钉面板侧：同一张图（同 `src`）的多条命中并成一行，**每个关键词
   *   各占一行命中词块**，不许把命中词丢掉、也不许把两个词的关键词头糊成一个。
   * ================================================================== */
  suite('important-note · 置顶排序：解析口径（不限数量 / 分隔符 / 去空去重 / 坏值不抛）');

  const cfgPin = (v) => ({ importantNote: { pinOrder: v } });

  await test('★ 三种分隔符 + 逐项 trim：逗号 / 中文逗号 / 顿号', () => {
    H.deepEq(head.parsePins(cfgPin('甲, 乙，丙')), ['甲', '乙', '丙']);
    H.deepEq(head.parsePins(cfgPin(' 甲 、乙,丙 ')), ['甲', '乙', '丙']);
  });

  await test('★ 换行也算分隔符，空项（含纯空白项）直接丢', () => {
    H.deepEq(head.parsePins(cfgPin('甲\n乙\n\n丙')), ['甲', '乙', '丙']);
    H.deepEq(head.parsePins(cfgPin(' , 甲 ,, 乙 , ')), ['甲', '乙']);
    H.deepEq(head.parsePins(cfgPin('甲，,、乙')), ['甲', '乙']);
  });

  await test('★ 2.0.22.11 放开数量限制：超过 3 项全部保留', () => {
    H.deepEq(head.parsePins(cfgPin('a,b,c,d,e')), ['a', 'b', 'c', 'd', 'e']);
    H.deepEq(head.parsePins(cfgPin(['a', 'b', 'c', 'd'])), ['a', 'b', 'c', 'd'], '数组形态同样不截断');
    eq(KH.Config.NOTE_PIN_MAX, Infinity, '常量不再限制为 3');
  });

  await test('★ 去重按首次出现（匹配不区分大小写 ⇒ 去重也必须不区分，否则同一个词占两格）', () => {
    H.deepEq(head.parsePins(cfgPin('甲, 甲, 乙')), ['甲', '乙']);
    H.deepEq(head.parsePins(cfgPin('Abc, abc, def')), ['Abc', 'def'], '保留用户第一次写的形态');
  });

  await test('★ 坏值/缺配置 → 空列表（配置是信任边界，不许抛）', () => {
    H.deepEq(head.parsePins(null), []);
    H.deepEq(head.parsePins({}), []);
    H.deepEq(head.parsePins({ importantNote: {} }), []);
    H.deepEq(head.parsePins(cfgPin('')), []);
    H.deepEq(head.parsePins(cfgPin('   ')), []);
    H.deepEq(head.parsePins(cfgPin(123)), [], '非字符串不置顶（也不许把 123 当关键词）');
    H.deepEq(head.parsePins(cfgPin(null)), []);
    H.deepEq(head.parsePins(cfgPin(['甲', null, ' 乙 ', ''])), ['甲', '乙'], '数组里的空项照丢');
  });

  suite('important-note · 置顶排序：排序口径（稳定 / 精确相等 / 取最靠前下标）');

  /* 五张卡：关键词 甲..戊，笔记 N甲..N戊（note 用来对 DOM 顺序取名） */
  const fiveCards = () => head.build([
    hit('甲', '', 'N甲'), hit('乙', '', 'N乙'), hit('丙', '', 'N丙'),
    hit('丁', '', 'N丁'), hit('戊', '', 'N戊')
  ], new Set());
  const kwOrder = (arr) => arr.map((it) => it.entries[0].kw).join('');
  const pin = (v) => head.parsePins(cfgPin(v));

  await test('★ 回归钉：空配置 = 行为与今天逐字节一致（原序、原数组内容）', () => {
    eq(kwOrder(head.sortByPins(fiveCards(), [])), '甲乙丙丁戊', '空配置不许动顺序');
    eq(kwOrder(head.sortByPins(fiveCards(), pin(''))), '甲乙丙丁戊');
    eq(kwOrder(head.sortByPins(fiveCards(), pin('   '))), '甲乙丙丁戊');
    eq(kwOrder(head.sortByPins(fiveCards(), pin('不存在'))), '甲乙丙丁戊', '匹配不上的关键词静默忽略');
  });

  await test('★ 单条置顶命中：第 3 位那张跳到第 1 位', () => {
    eq(kwOrder(head.sortByPins(fiveCards(), pin('丙'))), '丙甲乙丁戊');
  });

  await test('★ 两条置顶：按填写顺序（后填的排在前填的后面）', () => {
    eq(kwOrder(head.sortByPins(fiveCards(), pin('丁, 乙'))), '丁乙甲丙戊');
    eq(kwOrder(head.sortByPins(fiveCards(), pin('乙, 丁'))), '乙丁甲丙戊', '反着填就是反着的顺序');
  });

  await test('★ 未命中卡片保持原相对顺序（五张钉住：置顶卡只是"抽到前面"，其余不动）', () => {
    eq(kwOrder(head.sortByPins(fiveCards(), pin('戊'))), '戊甲乙丙丁');
    eq(kwOrder(head.sortByPins(fiveCards(), pin('丙, 甲'))), '丙甲乙丁戊');
    eq(kwOrder(head.sortByPins(fiveCards(), pin('乙, 戊'))), '乙戊甲丙丁');
  });

  await test('★ 一张卡命中两个置顶项 ⇒ 取最靠前的那个下标（不是最后一个）', () => {
    /* 卡 A：note=N乙（单个关键词 乙）；卡 B：note=N共（两个关键词 乙、甲）。
     * 原序 [A, B]，置顶表 ['甲','乙']：B 命中下标 1 与 0 ⇒ 取 0 ⇒ B 必须排到 A 前面。
     * 若实现取"最后一个匹配项"，B 的下标会算成 1、与 A 并列，稳定排序下顺序不变 ⇒ 本断言会红。 */
    const cards = head.build([hit('乙', '', 'N乙'), hit('乙', '', 'N共'), hit('甲', '', 'N共')], new Set());
    eq(cards.length, 2, '两张卡：一张单词卡、一张两词卡');
    eq(cards.map((it) => it.note).join(','), 'N乙,N共', '原序：单词卡在前');
    eq(head.sortByPins(cards, pin('甲, 乙')).map((it) => it.note).join(','), 'N共,N乙',
      '两词卡命中更靠前的下标 ⇒ 排在单词卡前面');
  });

  await test('★ 超过 3 项：第 4 项及以后同样生效', () => {
    eq(kwOrder(head.sortByPins(fiveCards(), pin('戊, 丁, 丙, 甲'))), '戊丁丙甲乙');
    eq(kwOrder(head.sortByPins(fiveCards(), pin('戊, 丁, 丙, 乙, 甲'))), '戊丁丙乙甲');
  });

  await test('★ 拖动排序纯函数：任意方向移动一项，其余顺序不变；越界返回新数组', () => {
    const src = ['a', 'b', 'c', 'd', 'e'];
    H.deepEq(head.reorderPins(src, 0, 2), ['b', 'c', 'a', 'd', 'e'], '第 1 项拖到第 3 位');
    H.deepEq(head.reorderPins(src, 4, 1), ['a', 'e', 'b', 'c', 'd'], '末项拖到第 2 位');
    H.deepEq(head.reorderPins(src, 9, 1), src, '越界不动');
    H.deepEq(src, ['a', 'b', 'c', 'd', 'e'], '不改入参');
    truthy(head.reorderPins(src, 1, 1) !== src, '始终返回新数组');
  });

  await test('★ 大小写与首尾空白容错（中文无感，英文大小写混写很常见）', () => {
    const cards = head.build([hit('abcd', '', 'N1'), hit('ABC', '', 'N2')], new Set());
    eq(head.sortByPins(cards, pin(' abc ')).map((it) => it.note).join(','), 'N2,N1',
      '" abc " 要命中 "ABC"');
    eq(head.sortByPins(cards, pin('ABCD')).map((it) => it.note).join(','), 'N1,N2',
      '"ABCD" 要命中 "abcd"');
  });

  await test('★ 精确相等，不做包含匹配（"abc" 不许把 "abcd" 也顶上去）', () => {
    const cards = head.build([hit('abcd', '', 'N1'), hit('x', '', 'N2')], new Set());
    eq(head.sortByPins(cards, pin('abc')).map((it) => it.note).join(','), 'N1,N2');
  });

  await test('★ 纯函数：返回新数组，不动入参（render 会反复拿同一批 items 重排）', () => {
    const src = fiveCards();
    const out = head.sortByPins(src, pin('戊'));
    truthy(out !== src, '必须返回新数组');
    eq(kwOrder(src), '甲乙丙丁戊', '入参顺序原样保留');
    eq(kwOrder(out), '戊甲乙丙丁', '返回值才是置顶后的顺序');
  });

  await test('★ 重排真的落到 DOM：renderItems 按 this.items 的顺序铺卡', () => {
    const p = shadowPanel();
    p.bodyEl = H.el('div');
    p.items = head.sortByPins(fiveCards(), pin('戊、丙'));
    p.renderItems();
    const notes = p.bodyEl.querySelectorAll('.khin-item-note').map((el) => el.textContent);
    eq(notes.join(','), 'N戊,N丙,N甲,N乙,N丁', 'DOM 里的卡片顺序 = 置顶后的顺序（未命中的三张保持甲乙丁）');
  });

  suite('important-note · 置顶排序：改配置立刻重排（脏判据）');

  await test('★ 改 pinOrder 必须重排面板；同配置重复 render 不许重建', () => {
    /* 【这条是本需求最容易漏的一步】`head.changed(old, new)` 只比"每张卡的内容"
     * （长度 + 每卡 note/bg/字号/词条集合），**卡间顺序变了它照样返回 false**
     * ⇒ 不把置顶签名并进脏判据，用户改了「置顶排序」屏上不会重排（render 走 else 只刷图片分区）。
     * 反向那条同样重要：不许把脏判据写成"永远为真"来糊过去。 */
    const p = shadowPanel();
    const cards = fiveCards();
    let content = 0;        // renderContent 次数（= 列表重建）
    let imgOnly = 0;        // 局部刷新次数（= 只补命中标记 + 截图卡，笔记卡片不动）
    /* 本用例只钉"顺序变没变"这一个判据 ⇒ 把两个渲染出口换成本地探针（分开计数：
     * 不重建时走的是 renderImgSection，混在一起数就把"没重建"误读成"重建了"）；
     * `panelEl` 先给个非空桩（真壳由 renderContent 建，这里换掉了，所以得自己摆上），
     * 否则 `!this.panelEl` 会让每一轮都判脏，"同配置不重建"那条反证就测不出来了。 */
    p.panelEl = H.el('div');
    p.renderContent = () => { content += 1; };
    p.applyImgMarks = () => {};
    p.renderCtxCard = () => { imgOnly += 1; };
    p.show = () => {};
    const ocr = KH.ImgOcr;
    const savedItems = ocr && ocr.items;
    if (ocr) ocr.items = () => [];          // 本用例只钉"笔记卡片的重排"，图片分区不参与
    try {
      p.render(cards, cfgPin('丙'));
      eq(kwOrder(p.items), '丙甲乙丁戊', '第一轮：丙置顶');
      truthy(content > 0, '外壳未建 ⇒ 第一轮必须走 renderContent');

      const n1 = content;
      p.render(cards, cfgPin('戊'));
      eq(kwOrder(p.items), '戊甲乙丙丁', '第二轮：换成戊置顶 ⇒ items 顺序跟着变');
      truthy(content > n1,
        '★ 只改了置顶项也必须重排（head.changed 对同内容卡返回 false，光靠它这里不会重建）');

      const n2 = content;
      p.render(cards, cfgPin('戊'));
      eq(content, n2, '反证：同配置重复 render 不许重建（否则上面那条就成了"永远脏"）');
      eq(imgOnly, 1, '且必须落到"只补命中标记 + 截图卡"那一支（没重建 ≠ 什么都没做）');
      eq(kwOrder(p.items), '戊甲乙丙丁');
      p.render(cards, cfgPin('戊, 戊, 戊'));
      eq(content, n2, '归一后等价的写法（同一词多写几遍）⇒ 也不该重建');
      p.render(cards, cfgPin('戊, 甲, 乙'));
      truthy(content > n2, '换成别的置顶表（前 3 位变了）⇒ 必须重建');
    } finally {
      if (ocr) ocr.items = savedItems;
    }
  });


  suite('important-note · 置顶排序：设置页有序管理列表（2.0.23.5）');


  await test('★ 设置页接线：候选来自关键词表、完整顺序列表可拖动/↑↓/✕，全部落盘过同一处归一', () => {
    const js = read('options/options.js');
    truthy(js.indexOf("$('pf-notePinOrder')") >= 0, '下拉框必须在 options.js 里接线');
    truthy(/KH\.Config\.pinOrderKeys\(\(cfg\.importantNote \|\| \{\}\)\.pinOrder\)/.test(js),
      '★ 回显与"再加一个"都要从 pinOrderKeys 现取（上限 / 拆项 / 去重只在这一处判）');
    truthy(/saveNested\(\{ importantNote: \{ pinOrder: KH\.Config\.normalizePinOrder\(cur\.concat\(\[id\]\)\) \} \}\)/.test(js),
      '新增走 normalizePinOrder（上限 3 / 去重一处判），落盘走嵌套子键 importantNote.pinOrder');
    truthy(/const saveOrder = async \(next, focusKey, focusAct\)/.test(js)
      && /saveNested\(\{ importantNote: \{ pinOrder: KH\.Config\.normalizePinOrder\(next\) \} \}\)/.test(js),
      '★ 拖动/上移/下移/取消都经 saveOrder 调同一个 normalizePinOrder');
    truthy(/ui\.Fields\.computeMoveOrder\(cur, i, i - 1, true\)/.test(js)
      && /ui\.Fields\.computeMoveOrder\(cur, i, i \+ 1, false\)/.test(js)
      && /ui\.Fields\.computeMoveOrder\(cur, from, i, from > i\)/.test(js),
      '★ 拖动和 ↑/↓ 都复用 computeMoveOrder（视觉上下移动，不另写一套下标交换）');
    truthy(/cur\.filter\(\(x, idx\) => idx !== i\)/.test(js), '✕ 取消置顶只移除当前项，顺序仍走 saveOrder 归一');
    truthy(/h\('ol', \{ class: 'kh-pin-list', 'aria-label': '已置顶关键词（按面板显示顺序）' \}\)/.test(js)
      && /class: 'kh-pin-name'/.test(js), '★ 已置顶项渲染为有序列表，全名可换行完整显示而非压缩进截断胶囊');
    truthy(/h\('button', \{[\s\S]*?pinAction: kind/.test(js) && /draggable: cur\.length > 1/.test(js),
      '每项提供原生按钮 ↑/↓/✕；拖动把手只在多项时列为可拖拽');
    truthy(/renderPinOrder\(\)/.test(js), '候选与顺序列表必须在 renderAll 里重建（关键词增删改后要跟着变）');
    truthy(/disabled: taken/.test(js) && /const takenOf = \(kw\) => KH\.Config\.pinRankOf\(pinItem\(kw\), cur\) >= 0/.test(js),
      '★ 已置顶的不再出现在候选里；A-04 起判定只走共享 pinRankOf，不再由设置页另写比较');
    truthy(js.indexOf('NOTE_PIN_MAX') < 0, '设置页不再保留截断上限检查');
    truthy(fs.readFileSync(path.join(ROOT, 'options/options.html'), 'utf8').indexOf('不限数量') >= 0, '设置页文案明确不限数量');
    falsy(js.indexOf('ui.Fields.labelChip({') >= 0 && /function renderPinOrder\(\)[\s\S]*?labelChip/.test(js.slice(js.indexOf('function renderPinOrder()'), js.indexOf('function renderPerf()'))),
      '★ 置顶列表不再借用会截断的 labelChip 胶囊工厂');
  });

  /* 【2.0.2.17 需求⑥ → 2.0.4 需求①收严】图片 OCR 命中后把「键：值」行并进抓取字段表，
   * 但**必须先对那个词配后缀标记**（`#表`/`#kv`）：没标记的词只做命中判定，一行都不进表。
   * 【2.0.25 需求①】证书类文档的结构化自动抽取只认 登记号/认证号：
   * 哪怕写了「著作权人#表」，证书里的著作权人也不再 OCR 提取进表，改由官方核验回写。 */
  await test('★ 需求①：只有配了后缀标记的词走命中词进表；证书类文档另有自动抽取补行', () => {
    const IN = KH.ImportantNote;
    const orig = KH.ImgOcr;
    KH.ImgOcr = {
      kvWords: orig.kvWords,      // 标记语法的唯一实现在真模块里，桩不许另写一份
      items: () => ([
        { ruleId: 'r6', key: 'r6|a', state: 'done',
          text: '计算机软件著作权登记证书\n登 记 号： 2018SR458983\n著 作 权 人： 某某公司' },
        { ruleId: 'r6', key: 'r6|b', state: 'done',
          text: '登 记 号： 2018SR458983' },
        { ruleId: 'r-other', key: 'x', state: 'done', text: '登记号：别的词' },
        { ruleId: 'r6', key: 'r6|c', state: 'pending', text: '' }
      ])
    };
    try {
      const meta = { pinId: 'r6', imgOcr: true, imgOcrKeyword: '登记号#表|著作权人#表' };
      eq(JSON.stringify(IN.ocrExtraRows(meta)),
        JSON.stringify([
          { label: '登记号', value: '2018SR458983' }
        ]),
        '「登 记 号」被 OCR 读散也要认；证书里的著作权人即使配了 #表 也不再提取，两张图同值只留一条');
      eq(JSON.stringify(IN.ocrExtraRows(Object.assign({}, meta, { imgOcrKeyword: '登记号' }))),
        JSON.stringify([
          { label: '登记号', value: '2018SR458983' }
        ]),
        '★ 一个 #表 都没配：命中词一行都不进表，只剩证书自动抽取的登记号一行');
      eq(JSON.stringify(IN.ocrExtraRows(Object.assign({}, meta, { imgOcr: false }))), '[]', '没勾「识别图片文字」⇒ 不补行');
      eq(JSON.stringify(IN.ocrExtraRows(Object.assign({}, meta, { pinId: 'r-none' }))), '[]', '别的规则的结果不许串味');
      eq(JSON.stringify(IN.ocrExtraRows(null)), '[]', '没有 meta ⇒ 安全返回空');
    } finally { KH.ImgOcr = orig; }
  });


  /* 【2026-11-11 需求④】用户口径：「授权方、被授权方这种进表内容，只取公司名，后面冗余部分不要。
   * 登记号同理，只要那一串代码。」只对明确语义的字段动手。 */
  await test('★ 需求④：进表值按字段语义收窄（授权方只留公司名、登记号只留代码）', () => {
    const IN = KH.ImportantNote;
    const orig = KH.ImgOcr;
    KH.ImgOcr = {
      kvWords: orig.kvWords,
      items: () => ([{
        ruleId: 'r7', key: 'r7|a', state: 'done',
        text: '授权方：北京某某科技有限公司（以下简称“甲方”）\n'
          + '被授权方：上海某某信息技术有限公司，授权期限三年\n'
          + '登记号：2018SR458983 证书号 软著登字第12345号\n'
          + '著作权人：某某工作室\n'
          + '版本号：v1.2.3 build 2026'
      }])
    };
    try {
      const rows = IN.ocrExtraRows({
        pinId: 'r7', imgOcr: true,
        imgOcrKeyword: '授权方#表|被授权方#表|登记号#表|著作权人#表|版本号#表'
      });
      const got = {};
      rows.forEach((r) => { got[r.label] = r.value; });
      eq(got['授权方'], '北京某某科技有限公司', '只留公司名，去掉「（以下简称…）」');
      eq(got['被授权方'], '上海某某信息技术有限公司', '逗号后的授权期限不算公司名');
      eq(got['登记号'], '2018SR458983', '只要那串登记代码，后面的证书号不要');
      eq(got['著作权人'], '某某工作室', '工作室也是单位名，原样保留');
      eq(got['版本号'], 'v1.2.3 build 2026', '普通字段不裁剪（裁错比不裁更伤人）');
    } finally { KH.ImgOcr = orig; }
  });

  /* ==========================================================================
   * 需求④：悬浮窗反复重建闪烁 / 拖动卡顿（2.0.6.1）
   * ==========================================================================
   * 用户原话：「重要笔记悬浮窗反复重建闪烁、拖动卡顿不跟手…尤其是重建闪烁问题，
   * 无操作、无变动也自动重建」。锁三条判据（都是源码契约，行为由真机覆盖）：
   *   ① 收起态计数没变就不重写 FAB（旧写法每轮重扫都换新元素 = 无变动也闪）
   *   ② 拖动按一帧一次落位（旧写法每个 pointermove 都写 left/top）
   *   ③ 卡片重建时按 src 复用旧 <img>（旧写法换新元素 = 图重新解码闪一下）
   */
  suite('重要笔记面板不许无意义重建（2.0.6.1 需求④）');


  /* ==========================================================================
   * 2.0.8.9 需求②③（源码契约，行为由真机 e2e 覆盖）
   * ==========================================================================
   * ② 用户原话：「请改成默认悬窗，贴边模式才应该是备选」「贴标模式展开后，不需要那个
   *    缩略内容了，无端的占位置」。
   * ③ 用户原话：「只有贴边模式有？以及需要优化，疑似不生效（隐私政策里面有，但是出现
   *    小标提示没有。而且有时候底色变绿了，还是有小标且说没有）」。
   *    ⇒ 两条根因：徽标写进左列污染字段名；浮窗复用旧卡时压根不跑 decorateChecks。
   */
  suite('2.0.8.9 默认悬窗 / 展开收掉缩略 / 合规小标（需求②③）');

  /* 【台账 #2 · 2.0.10.6】用户拍板 A：只留悬窗，贴边条与摘要列整条删掉。
   * 这一条从「默认值必须是 float」改成「再也没有第二种形态可切」。 */
  await test('只剩一种形态：悬窗（贴边条 / 摘要列已删净）', () => {
    const src = read('src/features/important-note.js');
    falsy(/mode:\s*'(float|rail|list)'/.test(src), '`panel.mode` 这个概念必须消失，否则还剩第二条路径');
    falsy(/setMode\(|renderRailContent\(|renderRows\(/.test(src), '切形态 / 贴边 / 摘要列的入口要一起删');
    truthy(/minimized: false/.test(src), '收起态仍由 minimized 记（换回 FAB）');
    truthy(/data-act="collapse"/.test(src), '头部按钮改成「收起」，不再是「贴边」');
  });

  await test('贴边条与摘要列的样式已删净（不留死选择器）', () => {
    const src = read('src/features/important-note.js');
    falsy(/\.khin-(rail|drawer|dh|rows?)\b/.test(src), '贴边条 / 摘要列 / 行元素的选择器不许还留在注入样式里');
    truthy(/\.khin-fab \{/.test(src), 'FAB 的样式必须留着 —— 它是唯一收起态');
  });

  await test('浮窗复用旧卡也要跑合规校验（否则「只有贴边有」会复发）', () => {
    const src = read('src/features/important-note.js');
    /* renderItems 里 decorateMerge 与 decorateChecks 必须成对出现——旧写法只有 buildCardEl 那边调 */
    const at = src.indexOf('renderItems() {');
    truthy(at > 0, '找不到 renderItems 定义');
    const seg = src.slice(at, at + 6000);
    truthy(seg.indexOf('this.decorateMerge(el, item)') >= 0, '合并行每轮对齐');
    truthy(seg.indexOf('this.decorateChecks(el, item)') >= 0,
      '★ 复用分支必须补跑 decorateChecks：旧代码只在新建卡片时跑 ⇒ 悬窗永远没有小标');
  });

  /* 【2.0.8.14】用户要的「悬停展示会校验什么关键词」。
   * 真浏览器里 tag 标题太小看不清，所以判定结论和**实际拿去匹配的原文**都挂在悬停里；
   * 这里用真的表格渲染 + 真的 paintPolicy 跑一遍 DOM，锁住文案里必须有抓到的内容。 */
  await test('悬停说明：写出实际匹配的主标题 / 开发者原文，合并行也照常校验', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '主标题', rows: [[{ t: '某某清理大师' }]], opt: null },
      { label: '开发者', rows: [[{ t: '北京某某科技有限公司' }]], opt: null },
      { label: '核准主体名称', rows: [[{ t: '北京某某科技有限公司' }]], opt: null },
      /* 隐私政策与「隐私政策内容」同值 ⇒ 合并行，顺带验证合并标签上的悬停也不丢 */
      { label: '隐私政策', rows: [[{ t: '某某清理大师由北京某某科技有限公司运营。' }]], opt: null },
      { label: '隐私政策内容', rows: [[{ t: '某某清理大师由北京某某科技有限公司运营。' }]], opt: null }
    ]);
    const panel = shadowPanel();
    /* 【2.0.15 · 问题②】同法人校验默认关了：要验这条链路得显式打开 */
    panel.cfg = { importantNote: { entityCheck: true } };
    panel.decorateChecks(div, {});
    const trs = div.querySelectorAll('tr');
    const policyTr = trs[trs.length - 1];
    const cells = policyTr.querySelectorAll('td');
    const tip = cells[0].getAttribute('title') || cells[0].title;
    truthy(tip.indexOf('某某清理大师') >= 0, '悬停要写出主标题抓到的原文');
    truthy(tip.indexOf('北京某某科技有限公司') >= 0, '★ 悬停要写出开发者抓到的原文（合并行被吞时这里会是空的）');
    truthy(tip.indexOf('命中') >= 0, '要写命中结论');
    truthy(tip.indexOf('正文') >= 0, '要写正文字数口径');
    /* 【2.0.8.17】全中 ⇒ 只留绿底，不插「名」「开」小标（用户原话：找到的情况不需要小标） */
    eq(policyTr.querySelectorAll('.kh-policy-flag').length, 0,
      '全中时不许再挂「名」「开」小标：底色变绿已经说明命中');
    /* 合并出来的标签格自带 title，悬停时它会盖住 td 的 —— 说明必须拼在它后面 */
    const lbt = cells[0].querySelector('.kh-lbt');
    truthy(lbt, '隐私政策 / 隐私政策内容同值应合并成带 .kh-lbt 的标签');
    truthy(String(lbt.title).indexOf('隐私政策校验') >= 0, '合并标签的 title 里也要有校验说明');
    /* 开发者与核准主体同名被并成一行 ⇒ 同一主体，这行要按「同法人」染绿并写明依据
     * （旧代码 devTr === entTr 直接 return，这条口径永远走不到）。 */
    const devTr = trs[1];
    const devTds = devTr.querySelectorAll('td');
    eq(devTds[0].style.background + '|' + devTds[1].style.background, '|' + KH.Compare.COLOR_OK,
      '同值合并行标题列不涂；内容列铺一致柔绿底（结论色优先于常态内容面）');
    truthy(String(devTr.querySelectorAll('td')[0].getAttribute('title') || '').indexOf('名字完全相同') >= 0,
      '悬停要写清「为什么算同一主体」');
  });

  await test('悬停说明：有缺时只给缺的那项挂一枚「开」小标（不挂命中的「名」）', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '主标题', rows: [[{ t: '某某清理大师' }]], opt: null },
      { label: '开发者', rows: [[{ t: '北京某某科技有限公司' }]], opt: null },
      /* 正文只有主标题，没有公司名 ⇒ 开发者没找到 */
      { label: '隐私政策', rows: [[{ t: '某某清理大师隐私政策：我们重视你的隐私。' }]], opt: null }
    ]);
    const panel = shadowPanel();
    panel.decorateChecks(div, {});
    const trs = div.querySelectorAll('tr');
    const policyTr = trs[trs.length - 1];
    const flags = policyTr.querySelectorAll('.kh-policy-flag');
    eq(flags.map((f) => f.textContent).join(''), '开', '只给没找到的「开发者」挂小标');
    truthy(flags[0].classList.contains('is-miss'), '缺项小标是 miss 态（橙色）');
    /* 【2.0.22.11 · 优化六】正文只有卡片摘要、未抓全 ⇒ 只能判「暂时判不了」，内容列用第三态浅黄底。 */
    const policyTds = policyTr.querySelectorAll('td');
    eq(policyTds[0].style.background + '|' + policyTds[1].style.background, '|' + KH.Compare.COLOR_UNKNOWN,
      '正文没抓全 ⇒ 标题列不涂；内容列无法判断用浅黄独立底色，不借用橙红/绿，也不留白');
  });

  await test('字段名一律走 labelText / fieldKeysOf（徽标与合并标签不许污染 readFields / rowOfField）', () => {
    const sources = read('src/features/compare/sources.js');
    const note = read('src/features/important-note.js');
    truthy(sources.indexOf('Sources.labelText = function') >= 0, '来源层要导出 labelText');
    /* 2.0.8.14：读字段名从「单名」升级成「一行可能有多个名称」（开发者/核准主体名称同值会合并）。
     * 入口是 fieldKeysOf ⇒ labelsOf ⇒ labelText，三层都必须走，任何一层绕过就会重新吞字段。 */
    truthy(/fieldKeysOf = function \(td\)[\s\S]{0,200}labelsOf\(td\)/.test(sources), 'fieldKeysOf 先取全部名称');
    truthy(/const keys = Sources\.fieldKeysOf\(tds\[0\]\)/.test(sources), 'readFields 用 fieldKeysOf 取字段名（合并行一个都不许漏）');
    truthy(/if \(!out\.length\) push\(Sources\.labelText\(td\)\)/.test(sources), 'labelsOf 兜底也要走 labelText');
    truthy(/S\.fieldKeysOf\(tds\[0\]\)/.test(note), 'rowOfField 也必须用 fieldKeysOf，否则合并行找不回 policy/dev 行');
    falsy(/fieldKey\(tds\[0\]\.textContent\)/.test(sources), '不许再直接读 textContent');
    falsy(/fieldKey\(tds\[0\]\.textContent\)/.test(note), '面板层同样不许直接读 textContent');
  });
  /* 【2.0.8.14 需求②】用户仍报「重要笔记悬窗无端闪烁」。上一版修的是"重建时 hide→show 重播动画"，
   * 这一版补两条独立的残留成因：入场动画本身挂在"可见"上（任何 hidden 翻转都重播），
   * 以及标签区每轮 render 都 innerHTML 重造（hover 态与展开中的下拉当场消失）。 */
  suite('重要笔记 · 悬窗不闪（2.0.8.14 需求②）');

  await test('★ 入场动画只挂在 .khin-enter 上：显示/隐藏不许重播', () => {
    const src = read('src/features/important-note.js');
    const ruleOf = (sel) => {
      const re = new RegExp(sel.replace(/\./g, '\\.') + ' \\{[\\s\\S]*?\\n    \\}');
      const m = src.match(re);
      return m ? m[0] : '';
    };
    const panelRule = ruleOf('.khin-panel');
    truthy(panelRule && !/animation\s*:/.test(panelRule), '★ .khin-panel 基础规则里不许再有 animation（否则每次显示都重播）');
    falsy(/\.khin-drawer/.test(src), '摘要列已删，不该再有它的动画规则');
    truthy(/\.khin-panel\.khin-enter \{ animation: khin-in/.test(src), '动画改挂到 .khin-panel.khin-enter');
    truthy(/function playEnter\(el\)/.test(src), '要有一个只播一次的工具函数');
    truthy(/playEnter\(this\.panelEl\)/.test(src), '悬窗造壳后要播一次');
    truthy(/addEventListener\('animationend', stop/.test(src) && /setTimeout\(stop, 400\)/.test(src),
      'animationend 与兜底定时器都要能摘类（被提前隐藏时 animationend 不派发）');
  });

  await test('★ 标签区：签名没变就不重建（否则每轮重扫都把胶囊与下拉换新）', () => {
    const src = read('src/features/important-note.js');
    const i = src.indexOf('renderTags(tagsEl, item) {');
    truthy(i >= 0, '要有 renderTags');
    const seg = src.slice(i, i + 1800);
    const guard = seg.indexOf('__khTagSig');
    const write = seg.indexOf('tagsEl.innerHTML = head.tagHtml');
    truthy(guard >= 0 && write > guard, '签名判等必须早于 innerHTML 重建');
    truthy(/return;/.test(seg.slice(guard, write)), '签名一致要直接 return（一个子节点都不动）');
  });

  await test('★ 标签区 DOM：同一份命中重复 render 要复用原节点，内容变了才换', () => {
    const tagsEl = H.el('div', { class: 'khin-item-tags' }, []);
    const panel = shadowPanel();
    panel.pickedTags = new Map();
    panel.expandedTags = new Set();
    const item = { note: 'n1', entries: [{ kw: '高亮词', adj: '' }, { kw: '关键词', adj: '标题' }] };
    panel.renderTags(tagsEl, item);
    const first = tagsEl.children[0];
    truthy(first, '第一轮要渲染出节点');
    panel.renderTags(tagsEl, item);
    truthy(tagsEl.children[0] === first, '★ 同一份命中再 render 必须复用节点（旧代码每轮都换新）');
    panel.renderTags(tagsEl, { note: 'n1', entries: [{ kw: '另一个词', adj: '' }] });
    truthy(tagsEl.children[0] !== first, '命中变了要重建');
    truthy(String(tagsEl.textContent).indexOf('另一个词') >= 0, '重建后要是新内容');
  });

  /* 【2.0.8.15】用户实测：打开链接明明是正文，判定却说没有 —— 因为「隐私政策」那一格抓到的只是链接。
   * 现在这一格是链接时必须找后台抓正文，抓回来按正文重判（不许拿 URL 本身去比命中词）。 */
  suite('重要笔记 · 隐私政策改为跟链接抓正文（2.0.8.15 需求）');

  await test('★ 隐私政策那一格是链接：后台抓回正文后自动重判，悬停写明正文来源', async () => {
    const calls = [];
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '主标题', rows: [[{ t: '某某清理大师' }]], opt: null },
      { label: '开发者', rows: [[{ t: '北京某某科技有限公司' }]], opt: null },
      /* 抓取表里「隐私政策」这一格只有链接本身 —— 旧代码直接拿这条 URL 去比命中词 */
      { label: '隐私政策', rows: [[{ t: 'https://a.test/p' }]], opt: null }
    ]);
    /* 垫片的 isConnected 要求挂到 document 上；真实页面里抓取表本来就在文档里 */
    if (document.body) document.body.appendChild(div);
    try {
      const panel = shadowPanel();
      panel._policyCache = new Map();
      panel._policyPending = new Set();
      /* 注入发送函数：真环境走 chrome.runtime.sendMessage；单测改全局 chrome 会与并发用例抢 */
      panel._policySend = (url, done) => {
        calls.push({ url: url });
        setTimeout(() => done({
          ok: true,
          text: '某某清理大师隐私政策：本应用由北京某某科技有限公司运营，详见 https://a.test/p 。',
          len: 46
        }), 0);
      };
      panel.decorateChecks(div, {});
      await new Promise((r) => setTimeout(r, 30));
      const trs = div.querySelectorAll('tr');
      const tr = trs[trs.length - 1];
      const tip = String(tr.querySelectorAll('td')[0].getAttribute('title') || '');
      eq(calls.length, 1, '★ 必须把链接发给后台抓正文');
      eq(calls[0].url, 'https://a.test/p', '发出去的必须就是这一格的链接');
      truthy(tip.indexOf('抓回的正文') >= 0, '悬停要写明正文来源（链接抓回）');
      truthy(tip.indexOf('北京某某科技有限公司') >= 0, '按正文重判要能找到开发者原文');
      truthy(tip.indexOf('命中') >= 0, '正文里明明有 ⇒ 必须判命中，不许说没有');
      const policyTds = tr.querySelectorAll('td');
      eq(policyTds[0].style.background + '|' + policyTds[1].style.background, '|' + KH.Compare.COLOR_OK,
        '三项都在正文里 ⇒ 标题列不涂；内容列铺一致柔绿底');
    } finally {
      if (div.parentNode) div.parentNode.removeChild(div);
    }
  });

  /* 【2026-11-16 用户拍板】内置三条自动比对（企业名称 ↔ 开发者、承诺对象 ↔ 放行名单、
   * 著作权人 / 主办单位 ↔ 开发者 兜底）已退场：没配比对对时这些行一律不上色、也不挂标记。
   * 保留的是「开发者 ↔ 核准主体名称」独立链路（含同法人），用例见本文件末尾。 */
  await test('★ 内置自动行已退场：企业名称 / 承诺对象都不再自动上色（要判就在设置里配比对对）', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
      { label: '企业名称', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
      { label: '承诺对象', rows: [[{ t: '华为技术有限公司' }]], opt: null }
    ]);
    const panel = shadowPanel();
    panel.decorateChecks(div, {});
    const trs = div.querySelectorAll('tr');
    for (let i = 0; i < trs.length; i++) {
      const cell = trs[i].querySelectorAll('td')[0];
      falsy(cell.style.background, '第 ' + i + ' 行不许自动上色');
      eq(cell.querySelector('.kh-verdict'), null, '第 ' + i + ' 行不许挂判定标记');
    }
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  /* 【台账 #3/#4/#5 · 2026-11-14】原先三态各挂非颜色标记；【2026-12-15 · 用户 m04077 ③】
   * 一致/通过不再画可见 ✓（绿底 + 悬停详情够用），待确认/未查明等仍需非颜色符号。 */
  await test('★ 判定行：成功只留绿底和悬停，待确认也不画行内标记、只留底色和悬停（配置对）', () => {
    const mk = (other) => {
      const div = H.el('div', {}, []);
      div.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '企业名称', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
        { label: '主办单位', rows: [[{ t: other }]], opt: null }
      ]);
      return div;
    };
    const panel = shadowPanel();
    /* 【2026-11-16】比对只认关键词里标的 `#比=对象`（item.pairs）；设置页那张全局表已退场。 */
    const item = { pairs: KH.Compare.Rules.pairsOfLabels('企业名称#比=主办单位') };
    const divSame = mk('北京知行灵动科技有限公司');
    panel.decorateChecks(divSame, item);
    /* 【2026-12-15 · 用户 m04077 ③ + m04451】所有判定状态都不再渲染行内符号。 */
    const sameTr = divSame.querySelectorAll('tr')[0];
    const sameCell = sameTr.querySelectorAll('td')[1];
    const sameMark = sameCell.querySelector('.kh-verdict');
    eq(sameMark, null, '★ 一致行不再画可见 ✓');
    eq(sameTr.getAttribute('data-kh-verdict'), 'same', '成功状态仍记在行上（卡片汇总/样式仍可读）');
    truthy(String(sameCell.getAttribute('title') || '').indexOf('一致') >= 0, '中文含义留在悬停里');
    truthy(sameCell.style.background, '绿底保留，颜色承担成功态的区分');
    falsy(sameCell.classList.contains('kh-verdict-host'), '不占右侧给徽标留的空白');
    const divDiff = mk('上海乙信息技术有限公司');
    panel.decorateChecks(divDiff, item);
    const warnTr = divDiff.querySelectorAll('tr')[0];
    const warnCell = warnTr.querySelectorAll('td')[1];
    const warnMark = warnCell.querySelector('.kh-verdict');
    eq(warnMark, null, '★ 不一致行同样不画可见 !，避免挤占内容');
    eq(warnTr.getAttribute('data-kh-verdict'), 'diff', '不一致状态仍记在行上');
    truthy(String(warnCell.getAttribute('title') || '').length > 0, '不一致的中文详情改在悬停里');
    truthy(warnCell.style.background, '⚠底色保留');
    if (divSame.parentNode) divSame.parentNode.removeChild(divSame);
    if (divDiff.parentNode) divDiff.parentNode.removeChild(divDiff);
  });

  await test('★ 未查明是独立第三态：浅黄底、不画符号、悬停非空（配置对，另一侧值是空的）', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">企业名称</td><td>北京知行灵动科技有限公司</td></tr>' +
      '<tr><td class="kh-table-label">开发者</td><td></td></tr></tbody></table>';
    const panel = shadowPanel();
    panel.decorateChecks(div, { pairs: KH.Compare.Rules.pairsOfLabels('企业名称#比=开发者') });
    const tr0 = div.querySelectorAll('tr')[0];
    const td = tr0.querySelectorAll('td')[0];
    eq(td.style.background + '|' + tr0.querySelectorAll('td')[1].style.background, '|' + KH.Compare.COLOR_UNKNOWN,
      '标题列不涂；内容列未查明用浅黄第三态底色，不再留白');
    const mark = tr0.querySelector('.kh-verdict');
    eq(mark, null, '★ 未查明不再画 —，但状态仍留在行上');
    eq(tr0.getAttribute('data-kh-verdict'), 'unknown');
    truthy(String(td.getAttribute('title') || '').indexOf('无法核实') >= 0, '★ 悬停要写明无法核实（T6 统一结论词）');
    truthy(String(td.getAttribute('title') || '').indexOf('不改底色') < 0, '悬停不再说旧口径');
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  await test('★ 标记取消后字段名照旧；改判待确认到一致只换底色与悬停，不留也不新建符号', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
      { label: '著作权人', rows: [[{ t: '华为技术有限公司' }]], opt: null }
    ]);
    const panel = shadowPanel();
    /* 【2026-11-16】这里刻意用一个**非主体名**的字段（著作权人）：开发者 ↔ 核准主体名称/主办单位
     * 这类主体名要走去查法人的那条链路（paintEntity），本用例验的是纯字面比对的标记。 */
    const item = { pairs: KH.Compare.Rules.pairsOfLabels('著作权人#比=开发者') };
    panel.decorateChecks(div, item);
    const tr1 = div.querySelectorAll('tr')[1];
    const cell = tr1.querySelectorAll('td')[0];
    const first = tr1.querySelector('.kh-verdict');
    eq(first, null, '待确认也不画行内 !');
    eq(tr1.getAttribute('data-kh-verdict'), 'diff', '前提：判定是待确认');
    truthy(String(tr1.querySelectorAll('td')[1].getAttribute('title') || '').length > 0, '待确认详情在悬停里');
    eq(String(KH.Compare.Sources.labelText(cell)), '著作权人', 'labelText 要从右端把徽标剥掉');
    eq(KH.Compare.Sources.labelsOf(cell).join('|'), '著作权人', 'labelsOf 也照旧只认字段名');
    /* 值改成与开发者同名 ⇒ 判定从「待确认」翻成「一致」：底色与悬停换新，两种状态都没有行内符号。 */
    const valCell = cell.parentNode.querySelectorAll('td')[1];
    const vNodes = valCell.childNodes || [];
    for (let vi = 0; vi < vNodes.length; vi += 1) {
      if (vNodes[vi] && vNodes[vi].nodeType === 3) { vNodes[vi].nodeValue = '北京知行灵动科技有限公司'; break; }
    }
    panel.decorateChecks(div, item);
    const second = tr1.querySelector('.kh-verdict');
    eq(second, null, '★ 改判成功后不再保留待确认的 !，也不新建可见 ✓');
    eq(tr1.getAttribute('data-kh-verdict'), 'same', '成功状态记在行上');
    eq(valCell.style.background, KH.Compare.COLOR_OK, '绿底保留');
    truthy(String(valCell.getAttribute('title') || '').indexOf('一致') >= 0, '结论与详情仍可在悬停中读到');
    eq(String(KH.Compare.Sources.labelText(cell)), '著作权人', '没有徽标后字段名照旧');
    if (div.parentNode) div.parentNode.removeChild(div);
  });
  /* 【2.0.11 · 用户 m00001】逐字段证据行（值 / 来源 / 读取时间 / 原页入口）已删。
   * 用户原话：「并不需要直接展示详细说明」——结论只在徽标与悬停里说，不往值格里堆细节。 */
  await test('★ 待确认判定行不画逐字段证据行或符号：只说悬停（值 / 来源 / 时间 / 原页都不堆）', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
      { label: '企业名称', rows: [[{ t: '华为技术有限公司' }]], opt: null }
    ]);
    const panel = shadowPanel();
    panel.decorateChecks(div, { pairs: KH.Compare.Rules.pairsOfLabels('企业名称#比=开发者') });
    const tr = div.querySelectorAll('tr')[1];
    eq(tr.querySelectorAll('td')[1].querySelector('.kh-evidence'), null, '★ 值格里不许再出现证据行');
    const mark = tr.querySelector('.kh-verdict');
    eq(mark, null, '待确认也不画行内符号');
    eq(tr.getAttribute('data-kh-verdict'), 'diff', '判定本身仍留着');
    truthy(String(tr.querySelectorAll('td')[1].getAttribute('title') || '').length > 0, '结论改在悬停里说');
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  await test('★ 未查明行也不画证据行或符号：状态留在行上、结论看悬停', () => {
    const div = H.el('div', {}, []);
    div.innerHTML = '<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">企业名称</td><td>北京知行灵动科技有限公司</td></tr>' +
      '<tr><td class="kh-table-label">开发者</td><td></td></tr></tbody></table>';
    const panel = shadowPanel();
    panel.decorateChecks(div, { pairs: KH.Compare.Rules.pairsOfLabels('企业名称#比=开发者') });
    const tr = div.querySelectorAll('tr')[0];
    eq(tr.querySelectorAll('td')[1].querySelector('.kh-evidence'), null, '未查明也不画证据行');
    eq(tr.querySelector('.kh-verdict'), null, '未查明不再画 —');
    eq(tr.getAttribute('data-kh-verdict'), 'unknown');
    truthy(String(tr.querySelectorAll('td')[1].getAttribute('title') || '').indexOf('无法核实') >= 0, '悬停写明无法核实');
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  /* 【台账 #8】查询超时 = 第四态：2026-12-15 m04451 起也不画行内 ⏱，超时结论看悬停。 */
  await test('★ 查询超时不再画 ⏱：浅黄底、状态仍记着超时、悬停写明超时', async () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
      { label: '核准主体', rows: [[{ t: '华为技术有限公司' }]], opt: null }
    ]);
    /* 同法人判定在 Promise 回调里画，回调会先看 isConnected —— 垫片的 div 不挂到文档上会被当已卸载跳过 */
    if (document.body) document.body.appendChild(div);
    const panel = shadowPanel();
    /* 【2.0.15 · 问题②】同法人校验默认关了：要验这条链路得显式打开 */
    panel.cfg = { importantNote: { entityCheck: true } };
    panel.lookupEntity = () => Promise.resolve({ rep: '', timedOut: true });
    panel.decorateChecks(div, {});
    await new Promise((r) => setTimeout(r, 20));
    const trs = div.querySelectorAll('tr');
    eq(trs.length, 2, '前提：开发者与核准主体各一行');
    const cell = trs[1].querySelectorAll('td')[0];
    const mark = trs[1].querySelector('.kh-verdict');
    eq(mark, null, '★ 超时行同样不画行内符号');
    eq(trs[1].getAttribute('data-kh-verdict'), 'timeout');
    eq(cell.style.background + '|' + trs[1].querySelectorAll('td')[1].style.background, '|' + KH.Compare.COLOR_UNKNOWN,
      '标题列不涂；内容列超时属于无法判断 ⇒ 浅黄第三态底色');
    eq(trs[0].querySelectorAll('td')[0].style.background + '|' + trs[0].querySelectorAll('td')[1].style.background, '|' + KH.Compare.COLOR_UNKNOWN,
      '两侧都只在内容列标明无法判断');
    truthy(String(cell.getAttribute('title') || '').indexOf('超时') >= 0, '★ 悬停要写明超时，而不是只写未查明');
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  /* 数据层：20 秒（单测缩短到 25ms）没回执时 lookupEntity 要回 timedOut，
   * 且 Promise 必须收口（判据：20s 后不留悬挂 Promise）。 */
  await test('★ 没回执时 lookupEntity 回 timedOut=true 且 Promise 一定收口', async () => {
    const had = Object.prototype.hasOwnProperty.call(global, 'chrome') ? global.chrome : undefined;
    const panel = shadowPanel();
    panel._entTimeoutMs = 25;
    panel._entCache = new Map();
    global.chrome = { runtime: { lastError: null, sendMessage: function () { /* 后台被回收：永不回执 */ } } };
    try {
      const res = await panel.lookupEntity('某某超时科技有限公司');
      eq(typeof res, 'object', '★ 结果要带上「是不是超时」，不能只回空串');
      eq(res.timedOut, true, '★ 没回执 ⇒ timedOut 必须为 true');
      eq(res.rep, '');
    } finally {
      if (had === undefined) delete global.chrome; else global.chrome = had;
    }
  });

  /* 【2.0.14 · 问题②】爱企查/360 的失败原因要带回面板：只写「未查明」时用户分不出
   * 是没登录、被拦，还是链路根本没通。 */
  await test('★ 后台回的失败原因要原样带回来（不再只剩一个「未查明」）', async () => {
    const had = Object.prototype.hasOwnProperty.call(global, 'chrome') ? global.chrome : undefined;
    const panel = shadowPanel();
    panel._entTimeoutMs = 200;
    panel._entCache = new Map();
    const reason = '爱企查没登录（在浏览器里登录后再试）';
    global.chrome = { runtime: { lastError: null, sendMessage: function (msg, cb) { cb({ ok: false, error: reason }); } } };
    try {
      const res = await panel.lookupEntity('北京易车互联信息技术有限公司');
      eq(res.rep, '', '前提：没查到法人');
      eq(res.error, reason, '★ 失败原因必须带回来，否则面板只能说「未查明」');
    } finally {
      if (had === undefined) delete global.chrome; else global.chrome = had;
    }
  });

  await test('★ 未查明行的悬停要点名真实原因（爱企查要登录 ≠ 查不到这家公司）', async () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '北京易车互联信息技术有限公司' }]], opt: null },
      { label: '核准主体', rows: [[{ t: '北京易车信息科技有限公司' }]], opt: null }
    ]);
    if (document.body) document.body.appendChild(div);
    const panel = shadowPanel();
    /* 【2.0.15 · 问题②】同法人校验默认关了：要验这条链路得显式打开 */
    panel.cfg = { importantNote: { entityCheck: true } };
    panel.lookupEntity = () => Promise.resolve({ rep: '', timedOut: false, error: '爱企查没登录（在浏览器里登录后再试）' });
    panel.decorateChecks(div, {});
    await new Promise((r) => setTimeout(r, 20));
    const cell = div.querySelectorAll('tr')[1].querySelectorAll('td')[0];
    const mark = div.querySelectorAll('tr')[1].querySelector('.kh-verdict');
    eq(mark, null, '未查明也不画行内符号');
    eq(div.querySelectorAll('tr')[1].getAttribute('data-kh-verdict'), 'unknown', '前提：仍然收在「未查明」态');
    truthy(String(cell.getAttribute('title') || '').indexOf('爱企查没登录') >= 0, '★ 悬停必须写出后台给的原因');
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  /* 【2.0.15 · 问题②】用户口径：爱企查确认法人一直跑不通 ⇒ 改成可选打开、**默认关闭**。
   * 关着时不许联网，也不许挂「？未查明」——关着就是「没做这项校验」，不是「查不到」。 */
  await test('★ 同法人校验默认关闭：不查法人、不挂未查明标记', async () => {
    const div = H.el('div', {}, []);
    div.innerHTML = KH.Fetch.rowsToTableHtml([
      { label: '开发者', rows: [[{ t: '北京易车互联信息技术有限公司' }]], opt: null },
      { label: '核准主体', rows: [[{ t: '北京易车信息科技有限公司' }]], opt: null }
    ]);
    if (document.body) document.body.appendChild(div);
    const panel = shadowPanel();
    let called = 0;
    panel.lookupEntity = () => { called++; return Promise.resolve({ rep: '', timedOut: false, error: 'x' }); };
    panel.cfg = { importantNote: {} };     // 默认配置：entityCheck 没有 / 为假
    panel.decorateChecks(div, {});
    await new Promise((r) => setTimeout(r, 20));
    eq(called, 0, '★ 默认关闭 ⇒ 一次法人查询都不许发（爱企查跑不通，别白打）');
    eq(div.querySelectorAll('.kh-verdict').length, 0, '★ 也不许挂「？未查明」：关着就是没校验，不是查不到');
    const cell = div.querySelectorAll('tr')[1].querySelectorAll('td')[0];
    falsy(cell.style.background, '关着也不涂色');
    if (div.parentNode) div.parentNode.removeChild(div);
  });

  /* 【台账 #7·2026-11-16 改口径】判定只认这个关键词里标的比对（item.pairs）：
   * 同一张表换成另一对 ⇒ 判定跟着变；把对子删掉 ⇒ 上一轮的标记与底色要撤回。 */
  await test('★ 面板按关键词里标的比对判：换对子 ⇒ 判定跟着变；删掉对子 ⇒ 撤回标记', () => {
    const make = () => {
      const div = H.el('div', {}, []);
      div.innerHTML = KH.Fetch.rowsToTableHtml([
        { label: '企业名称', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null },
        { label: '主办单位', rows: [[{ t: '上海乙信息技术有限公司' }]], opt: null },
        { label: '开发者', rows: [[{ t: '北京知行灵动科技有限公司' }]], opt: null }
      ]);
      return div;
    };
    const panel = shadowPanel();
    const dA = make();
    panel.decorateChecks(dA, { pairs: KH.Compare.Rules.pairsOfLabels('企业名称#比=主办单位') });
    const aTr = dA.querySelectorAll('tr')[0];
    const aCell = aTr.querySelectorAll('td')[0];
    eq(aCell.style.background + '|' + aTr.querySelectorAll('td')[1].style.background, '|' + KH.Compare.COLOR_BAD,
      '两家不一致 ⇒ 标题列不涂；内容列橙红底');
    eq(aTr.querySelector('.kh-verdict'), null, '不一致也不画行内 !');
    eq(aTr.getAttribute('data-kh-verdict'), 'diff', '不一致状态仍可在行上读到');
    truthy(String(aCell.getAttribute('title') || '').length > 0, '不一致详情在悬停里');
    const dB = make();
    panel.decorateChecks(dB, { pairs: KH.Compare.Rules.pairsOfLabels('企业名称#比=开发者') });
    const bTr = dB.querySelectorAll('tr')[0];
    const bCell = bTr.querySelectorAll('td')[0];
    eq(bCell.style.background + '|' + bTr.querySelectorAll('td')[1].style.background, '|' + KH.Compare.COLOR_OK,
      '★ 换成同值的一对 ⇒ 标题列不涂；内容列柔绿底');
    eq(bTr.querySelector('.kh-verdict'), null, '★ 成功不画可见标识');
    eq(bTr.getAttribute('data-kh-verdict'), 'same', '成功状态仍可在行上读到');
    /* 同一张卡：对子删掉后重画 ⇒ 标记与底色必须撤回（否则屏幕上留着上一轮的结论） */
    panel.decorateChecks(dB, { pairs: [] });
    eq(bTr.querySelector('.kh-verdict'), null, '★ 删掉对子后标记要撤掉');
    eq(bTr.getAttribute('data-kh-verdict'), null, '成功状态也要撤回');
    falsy(bCell.style.background || bTr.querySelectorAll('td')[1].style.background, '标题列与内容列底色也要还原');
    if (dA.parentNode) dA.parentNode.removeChild(dA);
    if (dB.parentNode) dB.parentNode.removeChild(dB);
  });

  /* 【2.0.19 · 体检 / 用户 m00292】全文栏宽度自增：dockSide 曾把读回的 side.offsetWidth 当基准，
   * 而浮层是 content-box（写 340 渲染成 342）⇒ 每次 apply() 长 2px 并把左缘往左挪；
   * 滚轮缩放与拖动图片都会连续触发 apply()，用户看到的就是"浮层跟着图片缩放/拖动跑"。 */
  await test('★ 2.0.19 全文栏宽度不再自增：缩放/拖动图片时浮层不漂（m00292 体检）', () => {
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('(side.offsetWidth || 340)') < 0,
      '★ 停靠基准不许读回渲染宽度（自己叠自己的差值 ⇒ 每触发一次 apply 长 2px）');
    truthy(/const w = Math\.min\(Math\.max\(220, custom \? custom\.w : 340\), Math\.max\(220, vw - 24\)\)/.test(src),
      '★ 基准宽度只用常量 340（自定义尺寸走 _sideSize）：夹紧值不许写回');
    truthy(src.indexOf('host._sideW') < 0, '★ 不再缓存停靠基准：它会把窄视口夹紧到的 276 永久固化，双击复位也回不到 340');
    truthy(/\.kh-lb-side \{[^}]*box-sizing: border-box;/.test(src),
      '★ 浮层盒模型要含边框：否则 style.width 与渲染宽度永远差 2px，读回就再叠一次');
  });

  /* 【2.0.19.1 · m01400 第 1 条】大图模式去掉容器：只留图片、翻页进底栏、提示删除、
   * 点图片外（含原容器内空白）退出；图片占位可点击看大图。 */
  await test('★ 2.0.19.1 大图模式无容器：舞台透明、翻页在底栏、提示已删、点图外关闭', () => {
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('kh-lb-hint') < 0, '★ 那句「滚轮缩放；拖动图片可平移…」必须整条删掉（含样式与 DOM）');
    truthy(/\.kh-lb-stage \{[^}]*background: transparent;/.test(src), '★ 舞台不再有底色（容器外观去掉）');
    truthy(/\.kh-lb-stage \{[^}]*border: 0;/.test(src), '★ 舞台不再有边框');
    /* 翻页键必须在底栏里：以 .kh-lb-bar 后的 DOM 片段为准 */
    const barAt = src.indexOf('kh-lb-bar');
    truthy(barAt > 0 && src.indexOf("kh-lb-prev", barAt) > 0 && src.indexOf("kh-lb-next", barAt) > 0,
      '★ 上一张/下一张要移进控件栏（底栏 DOM 里各出现一次）');
    /* 【2.0.19.5 · 用户 m04179】口径再次反转：单击一律不关（页面滚动条、悬浮播放器要能照常点），
     * 退出只认 document 上的左键双击，落点在自家控件里就不关。 */
    truthy(src.indexOf("track(document, 'dblclick', onDocDbl, true);") >= 0,
      '★ 退出只认 document 上的左键双击（且经 track 登记，面板销毁时一并摘除）');
    truthy(src.indexOf('for (const n of path) { if (n === host) return; }') >= 0,
      '★ 双击落点在自家宿主（图/栏/全文栏/PDF 牌）里就不关');
    falsy(src.indexOf('const keepers = [img, bar, side, pdfCard];') >= 0, '旧的「保留区单击不关」判定已删');
    truthy(src.indexOf('const lbClose = sr.querySelector(' + "'.kh-lb-close');") >= 0, '关闭按钮仍在（显式退出）');
    /* 【2.0.19.7 · 用户 m05263】遮罩给页面让出指针后，PDF 的 iframe 必须自己把指针要回来，
     * 否则内建阅读器整块惰性（滚不动/点不了/缩放失效）——用户原话「大图模式 pdf 不兼容」。 */
    truthy(/\.kh-lb-pdfframe \{[^}]*pointer-events: auto;/.test(src),
      '★ PDF 的 iframe 要有 pointer-events:auto（遮罩层是 none，子元素各自要回来）');
    truthy(/\.kh-lb-stage \{[^}]*pointer-events: none;/.test(src),
      '★ 舞台本身仍不能拦截指针（页面滚动条、悬浮播放器要能操作）');
  });

  await test('★ 2.0.19.1 图片占位：渲染在抓取层、点击仍能开大图看原图', () => {
    const f = read('src/features/fetch.js');
    truthy(f.indexOf('function imgToPlaceholder(html)') >= 0, '占位渲染必须有一处集中实现');
    truthy(/khin-imgph" data-khimg="/.test(f), '★ 占位元素要带原图地址，否则点开看不了大图');
    truthy(f.indexOf('if (it && it.opt && it.opt.ph) html = imgToPlaceholder(html);') >= 0,
      '★ 2.0.19.3 起占位是字段级（#占），不再按整条规则一刀切');
    truthy(f.indexOf('const limOf = (it) => {') >= 0, '★ 2.0.19.3 起展示字数也是字段级（~N），缓存键天然区分');
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('imgPlaceholder: !!(h.meta') < 0, '★ 关键词级 imgPlaceholder 已删除，面板不再传');
    truthy(src.indexOf("span.khin-imgph[data-khimg]") >= 0, '★ 灯箱相册要同时收 <img> 与占位，点占位能看原图');
  });

  await test('★ 2.0.19.9 占位只留一个图标、PDF 牌更窄、AI 深查结论可选中复制', () => {
    const f = read('src/features/fetch.js');
    const src = read('src/features/important-note.js');
    /* ① 图片占位：牌面文本必须为空 —— 图标走 CSS ::before。
     * 牌面上任何真实字符（文件名、🖼）都会被读表格文字的环节当成字段值，
     * 这正是用户说的「勾了图片占位之后 OCR 命中、比对就不生效了」。 */
    truthy(/\.khin-imgph::before \{[\s\S]*?-webkit-mask:/.test(src), '★ 图标要由伪元素画（2.0.21.3 起 SVG mask），元素文本留空');
    truthy(/\.khin-imgph \{[^}]*padding: 0 2px;/.test(src), '★ 占位牌要窄（只有 2px 内边距，容不下文件名）');
    falsy(/\.khin-imgph \{[^}]*max-width: 22em/.test(src), '★ 宽度上限已撤（那是给文件名留的）');
    falsy(/\.khin-imgph \{[^}]*text-overflow: ellipsis/.test(src), '★ 不再需要省略号（牌面没有文字了）');
    /* ② PDF 牌：两边 3px、字号 9px。仍写 PDF —— 三态边框与命中判读靠它。 */
    truthy(/\.khin-pdf \{[^}]*padding: 0 3px;/.test(src), '★ PDF 牌再收窄一档（0 3px）');
    truthy(/\.khin-pdf \{[^}]*font-size: 9px;/.test(src), '★ PDF 牌字号 9px');
    truthy(/\.khin-pdf \{[^}]*letter-spacing: 0;/.test(src), '★ 字距归零，否则看起来还是宽');
    /* ③ AI 深查：结论块放开文本选择（此前全继承外壳的 user-select:none，框选不到）。 */
    truthy(/\.khin-ai-txt,/.test(src) && /user-select: text/.test(src), '★ AI 结论正文要能选中');
    truthy(/\.khin-ai, \.khin-ai-main, \.khin-ai-hd/.test(src), '★ 结论外壳也要放开（否则子节点被父级挡住）');
    truthy(/\.khin-ai-badge, \.khin-ai-more \{ user-select: none;/.test(src), '★ 徽标与折叠按钮保持不可选，免得拖选时误点');
    truthy(/\.khin-ai ::selection \{/.test(src), '★ 选中高亮要跟笔记正文一致');
    truthy(/\+ '"><\/span>';/.test(f), '★ 占位元素收尾必须是空内容（图标不写在 HTML 里）');
    falsy(f.indexOf('>🖼<') >= 0, '★ 图标不许写进 HTML 文本');
  });

  /* 【2.0.19 · 体检】深查队列与结论落盘：关掉自动深查后已排队的卡不许继续发；
   * 落盘要防抖并合并磁盘现值（all_frames 下每个 frame 各持一份内存表）。 */
  await test('★ 2.0.19 深查关掉后清队、结论落盘防抖并合并磁盘（体检）', () => {
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('if (ncNow && ncNow.riskAuto === false) { this._riskQueue = []; break; }') >= 0,
      '★ riskPump 每一轮都要重读 riskAuto：关掉开关后已排队的卡立即停发');
    truthy(src.indexOf('this._riskSaveTimer = setTimeout(() => { this._riskSaveTimer = 0; this.riskFlush(); }, 400);') >= 0,
      '★ 回写要合帧：50 张卡不该产生 50 次整表序列化');
    truthy(src.indexOf("api.get('khRiskAuditV1', (v) => {") >= 0,
      '★ 写盘前先读磁盘现值：整表覆盖会丢掉别的 frame 刚写下的结论');
    truthy(src.indexOf('(Number(s.at) || 0) > (Number(has.at) || 0)') >= 0, '★ 同 key 取 at 新的那条');
  });

  /* 【2.0.19.2 · m02412 需求⑤】软著证书 + 变更/补充证明同时出纸：同登记号时旧的著作权人要退场。
   * 判据只认「同一登记号」——不同登记号属于另一件作品，不能互相替换。 */
  await test('★ 2.0.19.2 变更证明优先：同登记号的旧著作权人不再进表（m02412 ⑤）', () => {
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('const amendRegs = new Set();') >= 0, '先收集变更证明里的登记号');
    truthy(src.indexOf('const certRegBySrc = new Map();') >= 0, '证书侧要能按图回查登记号');
    truthy(src.indexOf("if (doc === 'cert') certRegBySrc.set(src, String(row.value));") >= 0);
    truthy(src.indexOf("else amendRegs.add(String(row.value));") >= 0);
    truthy(src.indexOf('const OWNER_RE = /著作权人|版权所有人|版权人/;') >= 0, '著作权人按标签识别');
    truthy(src.indexOf('if (reg && amendRegs.has(reg)) out.splice(i, 1);') >= 0, '★ 只有同登记号才删旧主体');
    truthy(src.indexOf('if (amendRegs.size) {') >= 0, '没有变更证明时保持原样');
    truthy(src.indexOf("pushRow(ar.label, ar.value, ar.src, 'auto', ar.doc)") >= 0, '★ 行要带文档细类才分得清证书与变更证明');
  });

  /* 【2.0.19.10 · 用户 m06263/m06306】两条报障的行为锚：
   *   ① 比对高亮要标「抓到的内容」，不是字段名（著作权人 / 登记号 只是配置里的名字）；
   *   ② 勾了「#占」的字段，图是 span.khin-imgph[data-khimg] —— 三态框与行结论必须照样落。
   * 源码契约锁不住这两件事（选择器差一个 span 也能过），所以这里直接跑内核。 */
  await test('★ 2.0.19.10 比对高亮只标抓到的值，不标字段名（m06263）', () => {
    const it = {
      src: 'https://cdn.test/cert.png', state: 'done',
      text: '著作权人：成都香城智慧城市科技有限责任公司 登记号：2026SR1047740',
      matched: [],
      cmp: { state: 'same', items: [
        { name: '著作权人', kind: 'need', ok: true, tried: ['成都香城智慧城市科技有限责任公司'], values: 1 },
        { name: '登记号', kind: 'need', ok: true, tried: ['2026SR1047740'], values: 1 }
      ] },
      cmpReqs: [
        { name: '著作权人', kind: 'need', values: ['成都香城智慧城市科技有限责任公司'] },
        { name: '登记号', kind: 'need', values: ['2026SR1047740'] }
      ]
    };
    const hits = KH.ImportantNote.ocrHits(it);
    truthy(hits.indexOf('成都香城智慧城市科技有限责任公司') >= 0, '★ 抓到的值要标');
    truthy(hits.indexOf('2026SR1047740') >= 0, '★ 抓到的登记号要标');
    falsy(hits.indexOf('著作权人') >= 0, '★ 字段名不许当成被比的内容标出来');
    falsy(hits.indexOf('登记号') >= 0, '★ 字段名不许当成被比的内容标出来');
    /* 静态词比对（kind==='word'）反过来：词本身就是要比的那段字，必须标。 */
    const w = { text: '图上有 a公司 字样', matched: [], cmp: { state: 'same', items: [{ name: 'a公司', kind: 'word', ok: true }] }, cmpReqs: [] };
    truthy(KH.ImportantNote.ocrHits(w).indexOf('a公司') >= 0, '★ 静态词比对仍要标词本身');
  });

  await test('★ 2.0.19.10 图片占位也能挂三态框与行结论（m06306）', () => {
    const ph = H.el('span', { class: 'khin-imgph', 'data-khimg': 'https://cdn.test/cert.png', 'data-khimg-name': 'cert.png' });
    const im = H.el('img', { src: 'https://cdn.test/shot.png' });
    const tr = H.el('tr', {}, [H.el('td', {}, [H.txt('著作权人')]), H.el('td', {}, [ph, im])]);
    const body = H.el('div', {}, [H.el('table', {}, [H.el('tbody', {}, [tr])])]);
    const it = {
      src: 'https://cdn.test/cert.png', state: 'done',
      text: '著作权人：成都香城智慧城市科技有限责任公司',
      matched: [{ text: '一对一' }],
      cmp: { state: 'same', items: [{ name: '著作权人', kind: 'need', ok: true, tried: ['成都香城智慧城市科技有限责任公司'], values: 1 }] },
      cmpReqs: [{ name: '著作权人', kind: 'need', values: ['成都香城智慧城市科技有限责任公司'] }]
    };
    KH.ImportantNote.applyImgMarksTo(body, [it]);
    truthy(String(ph.className).indexOf('khin-imghit') >= 0, '★ 占位图要有绿/红框（原来是 img 专属，span 上一个类都挂不上）');
    truthy(/比对一致/.test(String(ph.getAttribute('title') || '')), '★ 悬停要能说出比对结论');
    eq(tr.getAttribute('data-kh-imgcmp-sig'), 'same|著作权人|', '★ 这一行也要有比对结论（行底色与 ✔ 徽标的判据）');
    /* 状态回落到「还在识别」时：框要换成忙碌态，旧行结论必须撤掉（否则会留一条已经不成立的绿行）。 */
    KH.ImportantNote.applyImgMarksTo(body, [{ src: 'https://cdn.test/cert.png', state: 'pending', matched: [] }]);
    truthy(String(ph.className).indexOf('khin-imgbusy') >= 0, '★ 重新排队时框要回到忙碌态');
    falsy(tr.getAttribute('data-kh-imgcmp-sig'), '★ 结论不再成立时要撤掉行签名');
    /* CSS 侧：三态框的选择器不许再限定 img.，否则 span 挂上类也没有描边。 */
    const src = read('src/features/important-note.js');
    truthy(/\.khin-item-note \.khin-imghit \{/.test(src), '★ 三态框选择器不能再限定 img.');
    falsy(/\.khin-item-note img\.khin-imghit/.test(src), '★ 旧写法（img.khin-imghit）已撤');
  });

  await test('★ 2.0.23.31 PDF 比对不一致也标红框，不被命中词/空文案吞掉', () => {
    const pdf = H.el('span', { class: 'khin-pdf', 'data-khpdf': 'https://cdn.test/cert.pdf' });
    const tr = H.el('tr', {}, [H.el('td', { class: 'kh-table-label' }, [H.txt('著作权人')]), H.el('td', {}, [pdf])]);
    const body = H.el('div', {}, [H.el('table', {}, [H.el('tbody', {}, [tr])])]);
    const it = {
      kind: 'pdf', src: 'https://cdn.test/cert.pdf', state: 'done', text: '著作权人：另一家公司', matched: [],
      cmp: { state: 'diff', items: [{ name: '著作权人', kind: 'need', ok: false, values: 1, tried: ['成都香城智慧城市科技有限责任公司'] }] }
    };
    KH.ImportantNote.applyImgMarksTo(body, [it]);
    truthy(String(pdf.className).indexOf('khin-pdfhit') >= 0, '★ PDF 比对不一致要红框');
    truthy(/比对不一致/.test(String(pdf.getAttribute('title') || '')), '★ 悬停要说出不一致的缺项');
    eq(tr.getAttribute('data-kh-imgcmp-sig'), 'diff||著作权人', '★ 这一行的比对签名也应为 diff');
  });

  await test('★ 2.0.23.31 同一张图多条记录时，diff 记录不被先到的普通 done 遮住', () => {
    const im = H.el('img', { src: 'https://cdn.test/dup.png' });
    const ph = H.el('span', { class: 'khin-imgph', 'data-khimg': 'https://cdn.test/dup.png' });
    const tr = H.el('tr', {}, [H.el('td', {}, [H.txt('著作权人')]), H.el('td', {}, [im, ph])]);
    const body = H.el('div', {}, [H.el('table', {}, [H.el('tbody', {}, [tr])])]);
    const plain = { src: 'https://cdn.test/dup.png', state: 'done', text: '没有命中', matched: [], cmp: { state: 'same', items: [{ name: '著作权人', kind: 'need', ok: true, values: 1 }] } };
    const diff = { src: 'https://cdn.test/dup.png', state: 'done', text: '著作权人：另一家', matched: [], cmp: { state: 'diff', items: [{ name: '著作权人', kind: 'need', ok: false, values: 1, tried: ['A公司'] }] } };
    KH.ImportantNote.applyImgMarksTo(body, [plain, diff]);
    truthy(String(im.className).indexOf('khin-imghit') >= 0, '★ 普通 done 不能把同一张图的 diff 红框顶掉');
    truthy(String(ph.className).indexOf('khin-imghit') >= 0, '★ 占位图同样取优先级更高的 diff 条目');
    eq(tr.getAttribute('data-kh-imgcmp-sig'), 'diff||著作权人', '★ 行结论必须取 diff 那条记录');
    /* 反过来先传 diff 再传 plain，结果也不变。 */
    KH.ImportantNote.applyImgMarksTo(body, [diff, plain]);
    truthy(String(im.className).indexOf('khin-imghit') >= 0, '★ 先 diff 后 plain 仍是红框');
  });

  await test('★ 2.0.23.31 自动子项只给著作权人那一行上底色，不刷整块 .kh-auto-kv', () => {
    const ownerLine = H.el('summary', { class: 'kh-auto-v kh-auto-line is-owner' }, [H.txt('成都香城智慧城市科技有限责任公司')]);
    const nameLine = H.el('span', { class: 'kh-auto-line is-name' }, [H.txt('应用名称')]);
    const kv = H.el('div', { class: 'kh-auto-kv kh-auto-owner' }, [
      H.el('details', { class: 'kh-owner-pick' }, [ownerLine]),
      H.el('div', {}, [nameLine])
    ]);
    KH.ImportantNote.tintRow(kv, '#fde8e8');
    eq(kv.style.background || '', '', '★ 容器不能整块铺底色');
    eq(ownerLine.style.background, '#fde8e8', '★ 著作权人那一行要有底色');
    eq(nameLine.style.background || '', '', '★ 其他行不许被染');
    KH.ImportantNote.tintRow(kv, '');
    eq(ownerLine.style.background || '', '', '★ 撤销时要清掉著作权人行底色');
    eq(kv.style.background || '', '', '★ 撤销时不残留容器底色');
  });

  await test('★ 2.0.23.31 核验结果悬窗与自动子项放开文字选择，头部/按钮保持不可选', () => {
    const src = read('src/features/important-note.js');
    truthy(/\.kh-verify-card \{[^}]*user-select: text; -webkit-user-select: text;/.test(src), '★ 核验结果悬窗要能选中复制');
    truthy(/\.kh-auto-kids, \.kh-auto-kids \.kh-auto-list, \.kh-auto-kids \.kh-auto-line, \.kh-auto-kids \.kh-auto-v,/.test(src), '★ 自动子项要放开选择');
    truthy(/\.kh-verify-card ::selection \{/.test(src), '★ 悬窗选中高亮与正文一致');
    truthy(/\.kh-verify-card button, \.kh-verify-card \.kh-vc-head, \.kh-vc-head \* \{ user-select: none;/.test(src), '★ 按钮与拖动手柄保持不可选');
    truthy(/\.khin-item-head, \.khin-item-head \* \{ user-select: none;/.test(src), '★ 卡片抬头仍不可选，防连点扩选');
  });

  await test('★ 2.0.19.28 大图手势：单击不翻页、双击不复位，空格=下一张，两侧热区已删', async () => {
    const src = read('src/features/important-note.js');
    truthy(src.indexOf('const PRESS_LONG_MS = 350;') >= 0, '长按阈值要显式定义');
    truthy(src.indexOf('const PRESS_SLOP = 6;') >= 0, '移动阈值要显式定义');
    /* 2.0.19.21（用户 m11600）：图片上的上一张/下一张 UI 全部删掉 —— 不要热区、不要 placeEdges。 */
    falsy(src.indexOf('kh-lb-edge') >= 0, '两侧热区（DOM/CSS/绑定）要删干净');
    falsy(src.indexOf('placeEdges') >= 0, '按矩形摆热区的函数要删干净');
    falsy(src.indexOf('_lbEdgeOnResize') >= 0, '热区的 resize 监听要删干净');
    /* 【2.0.19.28 · 用户 m14124】单击翻页（含 220ms 等待）与双击复位整套删除，改由空格翻下一张。 */
    falsy(src.indexOf('pendingNext') >= 0, '单击待翻页的定时器要删干净');
    falsy(src.indexOf('const tap = !drag.moved && !drag.long;') >= 0, '不再需要单击判定');
    falsy(/img\.addEventListener\('dblclick'/.test(src), '图片上的双击复位要删掉');
    falsy(/dblclick[\s\S]{0,240}resetView\(\);/.test(src), '双击不再复位缩放');
    truthy(src.indexOf("e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space'") >= 0, '空格要能翻下一张');
    truthy(src.indexOf('if (tag === \'button\' || tag === \'input\'') >= 0, '焦点在按钮上时不抢空格');
    truthy(src.indexOf('on(sr.querySelector(\'.kh-lb-reset\'), resetView);') >= 0, '复位仍可从底栏 ⟳ 走');
    /* 上一张不从图片点击走：底栏按钮 + 键盘 ←。 */
    truthy(src.indexOf('on(prev, () => step(-1));') >= 0, '底栏要能上一张');
    truthy(src.indexOf("if (e.key === 'ArrowLeft') { e.stopPropagation(); step(-1); return; }") >= 0, '键盘 ← 上一张');
    truthy(src.indexOf("if (e.key === 'ArrowRight') { e.stopPropagation(); step(1); return; }") >= 0, '键盘 → 下一张');
    /* 右键只出浏览器菜单：不再拦 contextmenu，也不再翻页（2.0.19.19 · 用户 m10650）。 */
    falsy(/img\.addEventListener\('contextmenu'/.test(src), '右键不再拦 contextmenu');
    falsy(src.indexOf('rightDownAt') >= 0, '旧的右键计时逻辑要删干净');
    /* 【2.0.20 · 用户 m15234】单击立刻翻下一张（只去掉 220ms 等待与双击复位）。 */
    truthy(src.indexOf('const clicked = !!(drag && !drag.moved && !drag.long);') >= 0, '单击判定：拖过/长按过都不算');
    truthy(src.indexOf('if (clicked && !box.hidden) step(1);') >= 0, '单击要立刻翻下一张');
    falsy(src.indexOf('pendingNext') >= 0, '仍不许回到 220ms 等待');
    falsy(src.indexOf('tapX') >= 0, '旧的落点翻页要删干净');
    /* 拖动必须过阈值才生效：否则手抖一下就把单击吃掉。 */
    truthy(src.indexOf('if (!drag.moved && Math.abs(dx) + Math.abs(dy) < PRESS_SLOP) return;') >= 0, '小于阈值的移动不算拖动');
    /* 2.0.22.11：拖动只重算 transform，不重画 OCR 正文/全文栏，且禁止原生图片拖拽。 */
    truthy(/const paintTransform = \(\) => \{[\s\S]*?img\.style\.transform/.test(src), '要有只更新图片变换的轻量函数');
    truthy(/if \(keepSideScroll\) sideText\.scrollTop = keepSideScroll;[\s\S]{0,3200}?paintTransform\(\);\s*\};/.test(src), 'apply() 末尾复用它');
    truthy(/host\._tx = drag\.tx \+ dx;[\s\S]{0,200}?host\._ty = drag\.ty \+ dy;[\s\S]{0,200}?paintTransform\(\);/.test(src),
      '★ pointermove 拖动只调 paintTransform，不再调用整段 apply()');
    truthy(src.indexOf("img.setAttribute('draggable', 'false')") >= 0, '大图要显式禁止原生拖拽');
    truthy(/track\(img, 'dragstart', \(e\) => \{ e\.preventDefault\(\); e\.stopPropagation\(\); \}\);/.test(src),
      '原生 dragstart 必须被拦掉');
    truthy(/keepSideScroll = \(host\._sideKey === sideKey\) \? \(sideText\.scrollTop \|\| 0\) : 0/.test(src),
      '同一张图刷新时保留 OCR 正文滚动位置');
  });

  await test('★ 2.0.19.20/21 依据可收起、深查可重查（热区已随 2.0.19.21 删除）', async () => {
    const src = read('src/features/important-note.js');
    const copy = read('src/ui/ocr-copy.js');
    /* ① 热区跟随曾被 2.0.19.20 实现，2.0.19.21（用户 m11600）整体删除，这里反向守住。 */
    falsy(src.indexOf('placeEdges') >= 0, '热区摆位函数已删');
    /* ② 依据面板是 line 的兄弟节点：收起必须在整张卡里找，否则每点一次叠一层（用户 m11392）。 */
    truthy(src.indexOf("let why2 = el.querySelector('.khin-ai-why2');") >= 0, '依据面板要在卡片范围里找');
    falsy(src.indexOf("let why2 = line.querySelector('.khin-ai-why2');") >= 0, '旧的窄范围查找要删干净');
    /* ③ 重查（用户 m11366）：缓存命中默认不重跑，卡片给显式入口。 */
    truthy(src.indexOf('class="khin-ai-recheck"') >= 0, '卡片要有重查按钮');
    truthy(src.indexOf('riskRecheck(key, title, icon, dev, pkg) {') >= 0, '要有强制重查方法');
    truthy(src.indexOf('this.riskEnqueue(key, title, icon, dev, pkg, true, true);') >= 0, '用户点重查要强制另发一趟');
    truthy(src.indexOf('const manual = arguments[6] === true;') >= 0 && src.indexOf('if (!manual && this._riskPending && this._riskPending[key]) return;') >= 0, '自动入队仍去重，手动重查可作废旧请求');
    truthy(copy.indexOf("riskRecheck: '重查'") >= 0, '文案键 riskRecheck 要存在');
  });

  await test('★ 2.0.19.21 PDF 占位牌按状态说话：在读 / 失败 / 扫描件 / 缺映射 / 加密', async () => {
    const src = read('src/features/important-note.js');
    const copy = read('src/ui/ocr-copy.js');
    truthy(src.indexOf('let pHint = V.lbPdfNoText;') >= 0, '占位牌默认文案');
    truthy(src.indexOf('V.lbPdfTextFail') >= 0, '读失败要单独说');
    truthy(src.indexOf('pdf-not-pdf') < 0, '2.0.19.27：PDF 链回退到 .21，不再分流「取到的不是 PDF」');
    truthy(src.indexOf('V.lbPdfReading') >= 0, '正在读要说正在读');
    truthy(src.indexOf('V.lbPdfFetching') < 0 && src.indexOf('V.lbPdfParsing') < 0, '2.0.19.27：阶段进度随回退移除');
    truthy(src.indexOf('pHint = V.lbPdfScan;') >= 0, '扫描件要说扫描件');
    truthy(src.indexOf('pHint = V.lbPdfUnmapped;') >= 0, '字体缺映射要说清');
    truthy(src.indexOf('pHint = V.lbPdfEncrypted;') >= 0, '加密要单独说');
    truthy(src.indexOf('pHint = V.lbPdfNotPdf;') >= 0, '取回来的不是 PDF 要单独说（不能误报扫描件）');
    truthy(src.indexOf('reason === \'not-pdf\'') >= 0, '卡片也要按 not-pdf 换文案');
    truthy(src.indexOf("hint: pText ? '' : pHint") >= 0, '有文字就不显示占位');
    for (const k of ['lbPdfReading', 'lbPdfTextFail', 'lbPdfScan', 'lbPdfUnmapped', 'lbPdfEncrypted', 'lbPdfNotPdf', 'pdfEmptyNotPdf']) {
      truthy(copy.indexOf(k + ':') >= 0, '文案键 ' + k + ' 要存在');
    }
    /* 乱码治理：抽字器不许再「没有 ToUnicode 就整段 latin1 硬吐」。 */
    const pdf = read('offscreen/pdf-text.js');
    truthy(pdf.indexOf('dec.cid') >= 0, 'CID 字体要能被识别并跳过');
    truthy(pdf.indexOf('encName') >= 0, '要靠 /Subtype 与 /Encoding 判 CID');
  });

  /* 【2.0.22.15】两种口径都要守住：
   *   ① 授权书的期限行只有在当前关键词配了 #期 才允许进表；入口与出口双闸。
   *   ② 默认展开/收起是每张卡自己的设置，同一页面可以一张默认开、另一张默认关。 */
  await test('★ 2.0.22.15 没配 #期：授权书即使有期限行也绝不进表；配了才进并统一格式', () => {
    const IN = KH.ImportantNote;
    const orig = KH.ImgOcr;
    const auth = { ruleId: 'r-term', key: 'r-term|a', state: 'done', src: 'https://demo.kh.local/license.png', label: '授权书',
      text: '授权书\n授权方：南京大耳狗科技有限公司\n授权期限：2024年1月1日至2026年12月31日' };
    KH.ImgOcr = { kvWords: orig.kvWords, items: () => ([auth]) };
    try {
      const meta = { pinId: 'r-term', imgOcr: true, imgOcrKeyword: '', fetchLabels: '软件全名|开发者|授权书#图' };
      eq(IN.ocrExtraRows(meta).length, 0, '普通图片字段 + 未配 #期 ⇒ 一行期限都不进表');
      eq(IN.ocrExtraRows(Object.assign({}, meta, { fetchLabels: '授权书#图|授权期限|有效期|#0' })).length, 0, '仅出现“授权期限/有效期”等字样但未带 #期也不得放行');
      /* 【2026-12-16 需求④】命中词路径 (#表) 只是「词命中 OCR」，不等于「期限允许进表」：
       * 关键词写了「授权期限#表」但规则没配 #期 时，期限行必须在入口就被拦下；
       * 也不能因为文档是证书类（自动抽取已认出类型）就放行。 */
      eq(IN.ocrExtraRows(Object.assign({}, meta, { imgOcrKeyword: '授权期限#表|有效期#表' })).length, 0, '命中词配了 #表 但规则没配 #期 ⇒ 授权期限/有效期仍不得进表');
      const certTerm = { ruleId: 'r-term', key: 'r-term|c', state: 'done', src: 'https://demo.kh.local/cert.png', label: '电子版权证书',
        text: '电子版权认证证书\n认证号：2026SA0129087\n授权期限：2024年1月1日至2026年12月31日' };
      KH.ImgOcr = { kvWords: orig.kvWords, items: () => ([certTerm]) };
      const certRows = IN.ocrExtraRows(Object.assign({}, meta, { imgOcrKeyword: '授权期限#表|有效期#表' }));
      eq(certRows.map((r) => r.label).join(','), '登记号', '证书类只有自动抽取的登记号，命中词里的授权期限/有效期无 #期 不进表');
      KH.ImgOcr = { kvWords: orig.kvWords, items: () => ([auth]) };
      const rows = IN.ocrExtraRows(Object.assign({}, meta, { fetchLabels: '授权书#图|授权期限#期' }));
      eq(rows.length, 1, '显式配置 #期 才收到一行');
      eq(rows[0].label, '授权期限');
      eq(rows[0].value, '至 2026-12-31', '仍统一收成「至 yyyy-mm-dd」');
      const rowsByHit = IN.ocrExtraRows(Object.assign({}, meta, { imgOcrKeyword: '授权期限#表', fetchLabels: '授权书#图|授权期限#期' }));
      eq(rowsByHit.length, 1, '配了 #期 后，命中词「授权期限#表」才允许进表');
      eq(rowsByHit[0].label, '授权期限', '进表标签用用户配置的字段名');
      eq(rowsByHit[0].value, '至 2026-12-31');
    } finally { KH.ImgOcr = orig; }
  });

  await test('★ 2.0.22.15 默认展开/收起按卡片生效：同页一张开一张关互不影响，用户临时操作优先', () => {
    const IN = KH.ImportantNote;
    const items = head.build([
      hit('甲', '', '甲的笔记', { pinId: 'r1', cardCollapsed: true }),
      hit('乙', '', '乙的笔记', { pinId: 'r2', cardCollapsed: false })
    ], new Set());
    eq(items.length, 2, '两张独立卡片');
    const yes = items.find((i) => i.note === '甲的笔记');
    const no = items.find((i) => i.note === '乙的笔记');
    const p = shadowPanel();
    p.collapsedNotes = new Set();
    p.expandedNotes = new Set();
    eq(p.isCardCollapsed(yes), true, 'A 规则配默认关 ⇒ A 卡片默认收起');
    eq(p.isCardCollapsed(no), false, 'B 规则配默认开 ⇒ B 卡片默认展开');
    p.expandedNotes.add(yes.note);
    eq(p.isCardCollapsed(yes), false, '用户手动展开 A 后，本轮以手动状态为准');
    eq(p.isCardCollapsed(no), false, 'A 的手动展开不影响 B');
    const plain = head.build([hit('丙', '', '未配置的笔记', {})], new Set())[0];
    eq(p.isCardCollapsed(plain), false, '旧规则没这个字段 ⇒ 保持原有默认展开');
  });

  suite('important-note · 2.0.23.5 置顶键盘排序与分页可访问性');

  await test('★ 置顶手柄：↑↓ 经同一归一出口改顺序、保持焦点位置并播报；边界/组合键不改', async () => {
    const p = shadowPanel();
    p.bodyEl = H.el('div');
    p.liveEl = H.el('div');
    p.cfg = cfgPin('甲,乙,丙');
    p.items = head.sortByPins(fiveCards(), head.parsePins('甲,乙,丙'));
    p.renderItems();
    const grips = p.bodyEl.querySelectorAll('.khin-pin-grip');
    eq(grips.length, 3, '三张置顶卡各有一个可聚焦把手');
    eq(grips[0].getAttribute('aria-label'), '置顶第1位：拖动或按上下方向键调整顺序', '读屏能听到当前名次和操作方式');
    const calls = [];
    p.savePinOrder = async (keys, focus) => { calls.push({ keys, focus }); };
    /* 轻量 DOM 垫片只派发 addEventListener 监听，不调用 onkeydown 属性；
     * 真浏览器两种都会调用。这里直接调用生产代码挂上的 onkeydown，并等它 await 写回完成。 */
    const press = async (el, key, mods) => {
      await el.onkeydown(Object.assign({ type: 'keydown', key, preventDefault() {}, stopPropagation() {} }, mods || {}));
    };
    await press(grips[0], 'ArrowDown');
    eq(calls.length, 1, '↓ 触发一次写回');
    eq(JSON.stringify(calls[0].keys), JSON.stringify(['乙', '甲', '丙']), '第一项下移一位');
    eq(calls[0].focus.rank, 1, '重绘后焦点跟到新名次（第 2 位）');
    truthy(/甲/.test(calls[0].focus.message) && /下移/.test(calls[0].focus.message) && /第2位/.test(calls[0].focus.message),
      'aria-live 播报卡片与移动后的名次');
    await press(grips[2], 'ArrowUp');
    eq(JSON.stringify(calls[1].keys), JSON.stringify(['甲', '丙', '乙']), '末项上移一位');
    eq(calls[1].focus.rank, 1);
    truthy(/上移/.test(calls[1].focus.message) && /第2位/.test(calls[1].focus.message));
    await press(grips[0], 'ArrowUp');
    await press(grips[2], 'ArrowDown');
    eq(calls.length, 2, '首项↑、末项↓ 在边界不得写回或循环');
    await press(grips[0], 'ArrowDown', { altKey: true });
    eq(calls.length, 2, 'Alt+↓ 不属于排序手势');
  });

  await test('★ 置顶手柄：28px 命中区以负外边距抵消，不增加置顶卡行高；焦点有可见环', () => {
    const src = read('src/features/important-note.js');
    const grip = (src.match(/\.khin-pin-grip \{[\s\S]*?\n    \}/) || [''])[0];
    truthy(/width:\s*28px/.test(grip) && /height:\s*28px/.test(grip), '手柄实际命中区 28×28，不靠伪元素放大');
    truthy(/margin:\s*-5px 0 -5px 2px/.test(grip), '上下 -5px 抵消 28px 高度，原 18px 行高与卡片高度不变');
    truthy(/\.khin-pin-grip:focus-visible \{[^}]*outline:\s*2px solid/.test(src), '键盘聚焦时保留 2px 可见环');
    truthy(/\.khin-sr \{[^}]*position:\s*absolute/.test(src) && /role="status" aria-live="polite"/.test(src), '有独立的读屏播报区');
  });

  await test('★ 分页页签：roving tabindex / aria-controls / 完整名称提示，方向键 Home End 接线齐全', () => {
    const src = read('src/features/important-note.js');
    const p = shadowPanel();
    p.ptabsEl = H.el('div');
    p.bodyEl = H.el('div');
    p.pages = [
      { key: 'pin', label: '置顶', count: 2 },
      { key: 'g:这是一个很长的内容分类名称', label: '这是一个很长的内容分类名称', count: 3 },
      { key: 'other', label: '未分组', count: 1 }
    ];
    p.notePage = 'g:这是一个很长的内容分类名称';
    /* 2.0.23.5 回归：从单页/关闭分页状态切到多页时，必须解除 hidden，否则页签虽存在却完全不可见、不可点。 */
    p.ptabsEl.hidden = true;
    p.renderPageTabs();
    const tabs = p.ptabsEl.querySelectorAll('.khin-ptab');
    eq(tabs.length, 3);
    eq(p.ptabsEl.hidden, false, '多页时必须解除隐藏，页签才能显示并接受键盘/点击');
    eq(tabs[0].tabIndex, -1);
    eq(tabs[1].tabIndex, 0, '只有当前页签进入 Tab 顺序');
    eq(tabs[2].tabIndex, -1);
    eq(tabs[1].getAttribute('aria-selected'), 'true');
    eq(tabs[0].getAttribute('aria-selected'), 'false');
    for (const t of tabs) eq(t.getAttribute('aria-controls'), 'khin-note-body', '每个页签声明所控内容区');
    truthy(tabs[1].title.indexOf('这是一个很长的内容分类名称') === 0 && tabs[1].title.indexOf('3 条') > 0, 'title 保留完整名称与条数');
    truthy(tabs[1].getAttribute('aria-label').indexOf('3 条') > 0, 'aria-label 同样读出条数');
    eq(p.bodyEl.getAttribute('aria-labelledby'), 'khin-ptab-1', '内容区由当前页签命名');
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']) {
      truthy(src.indexOf("e.key === '" + key + "'") > 0, '键盘处理包含 ' + key);
    }
    truthy(/setNotePage\(tabs\[next\]\.getAttribute\('data-page'\) \|\| '', true\)/.test(src), '方向键切页后保留焦点');
    truthy(/scrollIntoView\(\{ block: 'nearest', inline: 'nearest' \}\)/.test(src), '切页后把当前页签滚入可见区');
    truthy(/\.khin-ptabs\.can-scroll-right \{[^\n]*mask-image:/.test(src)
      && /\.khin-ptabs\.can-scroll-left\.can-scroll-right \{[^\n]*mask-image:/.test(src),
      '横向溢出两端用渐隐提示；能出现左、右、双端三种状态');
  });

  await test('★ 分页页签显隐：零页/单页隐藏，重新出现第二页时恢复显示', () => {
    const p = shadowPanel();
    p.ptabsEl = H.el('div');
    p.bodyEl = H.el('div');
    p.pages = [{ key: 'pin', label: '置顶', count: 1 }];
    p.ptabsEl.hidden = false;
    p.renderPageTabs();
    eq(p.ptabsEl.hidden, true, '单页时隐藏整条分页栏');
    p.pages.push({ key: 'other', label: '未分组', count: 2 });
    p.notePage = 'pin';
    p.renderPageTabs();
    eq(p.ptabsEl.hidden, false, '多页时重新显示分页栏');
    eq(p.ptabsEl.querySelectorAll('.khin-ptab').length, 2);
  });

  await test('★ 分页切页保留焦点：页签重绘后聚焦新的 is-on，而不是留在已被删除的旧按钮上', () => {
    const p = shadowPanel();
    p.pageScroll = {};
    p.notePage = 'pin';
    p.bodyEl = H.el('div'); p.bodyEl.scrollTop = 12;
    p.ptabsEl = H.el('div');
    const a = H.el('button', { class: 'khin-ptab', 'data-page': 'pin' });
    const b = H.el('button', { class: 'khin-ptab is-on', 'data-page': 'dev' });
    let focused = 0; let scrolled = 0;
    b.focus = () => { focused += 1; };
    b.scrollIntoView = () => { scrolled += 1; };
    p.ptabsEl.appendChild(a); p.ptabsEl.appendChild(b);
    /* 轻量垫片的 querySelector 不支持复合类选择器；真实浏览器支持 `.khin-ptab.is-on`。 */
    p.ptabsEl.querySelector = (sel) => (sel === '.khin-ptab.is-on' ? b : null);
    p.renderItems = () => {};
    p.setNotePage('dev', true);
    eq(p.notePage, 'dev');
    eq(focused, 1, '焦点转到当前页签');
    eq(scrolled, 1, '并尝试滚入可见区');
    eq(p.pageScroll.pin, 12, '旧页滚动位置仍按原逻辑保存');
  });

  await test('★ P2-A：普通图片进 DOM 前换成占位，原图地址只进 data 属性，不先直连', () => {
    const im = H.el('img');
    KH.ImportantNote._prepareImgThumb(im, 'https://example.test/a.png?x=1');
    eq(im.getAttribute('data-kh-full-src'), 'https://example.test/a.png?x=1');
    eq(im.getAttribute('data-kh-thumb'), 'pending');
    truthy(/^data:image\/gif;base64,/.test(im.getAttribute('src') || ''), 'src 立刻是内联占位，不是原图');
    const shown = H.el('img');
    const host = H.el('div');
    const node = {
      nodeType: 1, tagName: 'IMG', childNodes: [],
      attributes: [{ name: 'src', value: 'https://example.test/copy.png' }, { name: 'alt', value: '证据图' }]
    };
    const fakeDoc = { createElement: (tag) => H.el(tag) };
    KH.ImportantNote._noteCopySafeNode(node, fakeDoc, host);
    const el = host.childNodes[0];
    eq(el.getAttribute('alt'), '证据图', '普通展示属性照旧保留');
    eq(el.getAttribute('data-kh-full-src'), 'https://example.test/copy.png');
    eq(el.getAttribute('data-kh-thumb'), 'pending');
    truthy(/^data:image\/gif;base64,/.test(el.getAttribute('src') || ''), '复制节点也从未把原图写进 src');
  });
};
