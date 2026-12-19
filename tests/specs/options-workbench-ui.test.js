'use strict';
/* 设置页公共外壳 + 关键词管理的「书衣案头」皮肤契约。
 * 这里只锁结构、语义和边界条件，不锁像素：
 * 匹配三开必须仍是一枚书签；长词只能在单元格内省略；翻页口径仍是每页 50 条。 */
const fs = require('fs');
const path = require('path');
const { test, truthy, eq } = require('../harness');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = function run() {
  const html = read('options/options.html');
  const js = read('options/options.js');
  const table = read('src/ui/components/data-table.js');
  const chip = read('src/ui/components/chip.js');
  const css = read('options/options-workbench.css');
  const tokens = read('src/ui/tokens.css');

  test('设置页皮肤独立成文件并由 options.html 最后加载，不改页面数据入口', () => {
    truthy(/<link[^>]+href="options-workbench\.css"/.test(html), 'options.html 要显式加载 options-workbench.css');
    const i = html.indexOf('options-workbench.css');
    truthy(i > html.indexOf('options.css') && i > html.indexOf('components.css'), '新皮肤要排在既有样式之后，才能覆盖而不污染旧样式源');
    truthy(/<body class="kh-options">/.test(html), '设置页保留 kh-options 作用域，样式不外泄到扩展外页面');
    truthy(/\.kh-page-head/.test(css) && /\.kh-sidebar\{|\.kh-sidebar\s*\{/.test(css.replace(/^body\.kh-options\s+/gm, '') + css.replace(/^body\.kh-options\s+/gm, '')), '皮肤要覆盖公共顶栏与侧栏');
  });

  test('设置页公共主题令牌走单一注入块，浅色/深色都不在页面 CSS 里造第二份根令牌', () => {
    truthy(tokens.includes('--ws-ledger-bg'), '--ws-* 设计令牌真源在 src/ui/tokens.css');
    truthy(css.includes('var(--ws-') && css.includes('var(--font-serif)'), '新皮肤必须接入数据源令牌，不写死一套浅色');
    truthy(!/:root\s*\{/.test(css), 'options-workbench.css 不另起 :root 根令牌');
    eq((read('content/content.css').match(/--ws-ledger-bg\s*:/g) || []).length > 0, true, '注入产物 content/content.css 要包含新令牌');
  });

  test('关键词页骨架：短说明、真按钮位、五步筛选保留旧 ID', () => {
    truthy(html.includes('所有关键词的总表：新增、编辑、启停、批量操作都在这里；点表格里的词就能改。'), '关键词页说明应收成一句人话，不再四行压首屏');
    ['btn-kw-add', 'btn-batch-import', 'kw-filter-group', 'kw-filter-status', 'kw-filter-axis', 'kw-filter-sort', 'kw-search'].forEach((id) => {
      truthy(html.includes('id="' + id + '"'), '关键词页保留原功能入口 #' + id);
    });
    truthy(/<div class="kh-kw-actions">/.test(html), '添加/批量导入必须在同一个右对齐操作组里');
    const actions = html.slice(html.indexOf('class="kh-kw-actions"'), html.indexOf('class="kh-kw-actions"') + 700);
    truthy(actions.indexOf('btn-kw-add') >= 0 && actions.indexOf('btn-batch-import') > actions.indexOf('btn-kw-add'), '添加作为主操作在左，批量导入作为次操作在右');
  });

  test('关键词表仍是 11 列，关键词列有独立宽度以容纳长词并省略', () => {
    const cs = js.indexOf('const COLUMNS = [');
    const c = js.slice(cs, js.indexOf('];', cs));
    const keys = Array.from(c.matchAll(/key:\s*'([^']+)'/g)).map((m) => m[1]);
    eq(keys.length, 11, '关键词表列数必须仍为 11，新皮肤不得砍列');
    truthy(keys.includes('text') && keys.includes('match') && keys.includes('titleMatch'), '核心列保留关键词/核心词匹配/标题词匹配');
    truthy(/key:\s*'text'.*width:\s*1\d\d/.test(c), '关键词列必须给足宽度（≥100），长词在格内省略而不是挤到邻列');
    truthy(/columns:\s*COLUMNS/.test(js) && /pageSize:\s*50/.test(js), '表列定义与分页口径仍从 options.js 注入');
  });

  test('匹配三开仍合并为一枚 24px 可点书签：只改外观，不改选项语义与立即生效', () => {
    truthy(/class:\s*'mr-chip mr-bookmark'|class: 'mr-chip mr-bookmark'/.test(chip), '三开合并书签必须保留 .mr-chip.mr-bookmark 原类名');
    truthy(/labels\.join\(['"]\s*·\s*['"]\)/.test(chip), '三开文案按正则、Aa、全词的顺序用间隔点合成一枚标签');
    truthy(chip.includes('列表显示') && chip.includes('kh-mode-pop'), '点书签仍打开匹配弹层并带「列表显示」预览');
    truthy(!/event\.preventDefault\(\)[\s\S]{0,120}caseSensitive/.test(chip), '弹层点击不阻断默认勾选');
    truthy(css.includes('.mr-bookmark') && /min-height:\s*2[4-9]px/.test(css), '真实书签点击高度至少 24px');
  });

  test('匹配标签与默认文本在真实表格里可分：默认是安静文本，三开不再撑高行', () => {
    truthy(/\.mr-default\b/.test(css), '全不开时用 .mr-default 纯文本');
    truthy(/\.mr-bookmark\s*\{[\s\S]{0,500}white-space:\s*nowrap/.test(css), '合并书签不换行，避免多开把行撑高');
    truthy(/\.mr-chip\b/.test(css) && /\.mr-chip-rare\b/.test(css), '保留全部模式标签样式，含 rare 稀有标记');
  });

  test('长词只在格内省略，悬停可读全；文本不向外层溢出', () => {
    truthy(/\.kh-kw-text\s*\{[\s\S]{0,400}text-overflow:\s*ellipsis/.test(css), '关键词文本必须单行省略号');
    truthy(/h\('span',\s*\{\s*class:\s*'kh-kw-text',\s*text:\s*txt,\s*title:\s*txt\s*\}\)/.test(js), '长词要有完整 title 供悬停查看');
    truthy(/\.kh-kw-text\s*\{[\s\S]{0,400}overflow:\s*hidden/.test(css), '关键词文本不横向溢出单元格');
    truthy(/el\.title = el\.textContent \|\| t/.test(js), '长备注也要把完整文本挂到 title');
  });

  test('翻页口径固定为每页 50 条，保留原版首页/上一页/跳页/下一页/末页五个控件', () => {
    truthy(/PAGE_SIZE\s*=\s*50/.test(table), 'data-table 默认每页 50 条不变');
    truthy(/共 ' \+ rows\.length \+ ' 条 · 第 ' \+ page \+ '\/' \+ pc \+ ' 页 · 每页 ' \+ pageSize \+ ' 条/.test(table), '原版完整分页状态行保留');
    truthy(table.includes('首页') && table.includes('上一页') && table.includes('下一页') && table.includes('末页'), '五控件必须齐全');
    truthy(/只按当前这一页|当前页|本页/.test(table), '全选应仍是本页口径');
    truthy(/pageSize:\s*50/.test(js), '关键词页显式继续用 50');
  });

  test('窄屏不压扁 11 列：横向滑动提示 + 前两列固定只在新皮肤 CSS 内做', () => {
    truthy(table.includes('左右滑动查看全部 11 列') && table.includes('前两列固定'), 'data-table 要提供窄表格的滑动说明');
    truthy(/\.kh-table-swipe-hint/.test(css), '滑动提示要有自己的样式');
    truthy(/position:\s*sticky[\s\S]{0,180}left:\s*0/.test(css), '窄屏前两列 sticky 固定');
    truthy(/@media\s*\(max-width:\s*900px\)/.test(css) && /@media\s*\(max-width:\s*480px\)/.test(css), '900/480 两档手机布局必须在');
    truthy(/\.kh-table-scroll\s*\{[\s\S]{0,220}overflow:\s*auto/.test(css), '表格容器可横向滚动，不能压扁列宽');
  });

  test('书签浮层是原配置弹窗的触发器，不再重复造第二套正则/大小写/全词设置', () => {
    truthy(chip.includes('即生效') && chip.includes('写入本机浏览器存储'), '弹层说明必须说清立即生效且写入本地存储');
    truthy(/\.kh-mode-pop/.test(css), '浮层复用 kh-mode-pop 类');
    truthy(/ui\.MatchChip\.create\(\{/.test(js), '关键词页仍复用原 MatchChip 组件');
    truthy(/onChange:\s*\(patch\)\s*=>\s*mutate\(\(\)\s*=>\s*KH\.Store\.patchKeywords\(\[kw\.id\],\s*\(\)\s*=>\s*patch\)\)/.test(js), '勾选后写回原存储入口，不是演示用的假状态');
  });
};
