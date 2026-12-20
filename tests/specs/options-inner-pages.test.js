'use strict';
/* 2.0.23.19 · 分组管理与样式页（甲·书衣案头）静态契约
 * 只锁定已确认的设计要素、原功能保留与日夜/响应式入口；真实观感、点击与持久化由 e2e 负责。 */
const fs = require('fs');
const path = require('path');
const { test, truthy } = require('../harness');
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
module.exports = function run() {
const html = read('options/options.html');
const css = read('options/options-inner-pages.css');
const js = read('options/options.js');
const wb = read('options/options-workbench.css');
const tokens = read('src/ui/tokens.css');

test('分组页：书衣案头页头 + 纸面列表 + 空态入口，原钩子保留', () => {
  truthy(/id="sec-groups" class="[^"]*kh-ip-groups/.test(html) || /class="[^"]*kh-ip-groups[^"]*" id="sec-groups"/.test(html), '分组分区挂载 kh-ip-groups 皮肤');
  truthy(/id="btn-group-add"/.test(html), '顶部新建按钮保留原 id');
  truthy(/id="group-list"/.test(html), '动态列表容器保留原 id');
  truthy(/kh-ip-gp-listhead/.test(html) && /全部分组/.test(html), '列表抬头是「全部分组」');
  truthy(/删除分组不会删除其中的关键词/.test(html), '仍明确提示删组不删词');
});

test('分组行：色签/重要/复用底色/计数/编辑删除全部保留并由原 openGroup 与确认框驱动', () => {
  truthy(/class: 'kh-color-dot kh-ip-ribbon'/.test(js), '沿用 kh-color-dot 并挂色签');
  truthy(/kh-group-name kh-ip-gp-name/.test(js) && /impBadge\(\)/.test(js) && /kh-ip-pin/.test(js), '组名和重要徽标保留');
  truthy(/复用底色/.test(js) && /kh-group-count kh-ip-gp-count/.test(js), '复用底色提示与关键词计数保留');
  truthy(/edit\.addEventListener\('click', \(\) => openGroup\(g\)\)/.test(js), '编辑仍打开原分组弹窗');
  truthy(/KH\.Store\.removeGroup\(g\.id\)/.test(js) && /D\.confirmBox/.test(js), '删除仍二次确认并走原存储 API');
  truthy(/id: 'btn-group-empty'/.test(js) && /openGroup\(null\)/.test(js), '空态按钮走同一个新建分组弹窗');
});

test('样式页：三段主题按钮替换下拉，但三档真值与保存路径不变', () => {
  truthy(/id="ui-theme"[^>]*role="group"/.test(html), 'ui-theme 变成按钮组容器');
  for (const m of ['auto', 'light', 'dark']) truthy(new RegExp('data-ui-theme-mode="' + m + '"').test(html), '缺少主题档 ' + m);
  truthy(/querySelectorAll\('\[data-ui-theme-mode\]'\)/.test(js), '点击绑定三枚真实按钮');
  truthy(/KH\.Store\.patch\(\{ uiTheme: next \}\)/.test(js), '仍只通过原 patch 通道写 uiTheme');
  truthy(/classList\.toggle\('is-on', on\)/.test(js) && /aria-pressed/.test(js), '回显同时写视觉与无障碍状态');
});

test('样式页：界面主题/高亮颜色/备注卡片三张卡分区，九字段与全部原 id 保留', () => {
  for (const id of ['hl-bg', 'hl-fg', 'hl-preview', 'btn-hl-reset', 'nc-fields', 'nc-preview', 'btn-nc-reset']) {
    truthy(new RegExp('id="' + id + '"').test(html), '缺少原控件 ' + id);
  }
  truthy(/kh-ip-theme-card/.test(html) && /kh-ip-color-card/.test(html) && /kh-ip-note-card/.test(html), '三张卡语义容器齐全');
  truthy(/fm\.NOTE_CARD_FIELDS/.test(js) && /ui\.Fields\.layout\(items, box\)/.test(js), '九项字段仍由共享工厂生成和布局');
  truthy(/kh-ip-subhead/.test(js) && /边框与阴影/.test(js) && /尺寸与排版/.test(js), '仅插入三个无交互分组标题');
  truthy(/默认背景色/.test(html) && /默认文字颜色/.test(html), '两枚全局高亮色保留');
});

test('实时预览：文本 input 只更新预览，change 才落库；恢复默认仍走原 API', () => {
  const block = js.slice(js.indexOf('function renderNoteCardStyle()'), js.indexOf("$('btn-nc-reset')"));
  truthy(/addEventListener\('input', \(\) => applyNotePreview\(\)\)/.test(block), '文本编辑时即时刷新右侧预览');
  truthy(/addEventListener\('change', \(\) => saveNested\(\{ noteCardStyle: \{ \[f\.key\]: inp\.value \} \}\)\)/.test(block), 'blur/change 才写存储');
  truthy(/function applyNotePreview\(\)/.test(block) && /cur\.shadow/.test(block) && /cur\.opacity/.test(block), '预览应用同一组九项值');
  truthy(/KH\.Store\.patch\(\{ noteCardStyle: KH\.Config\.defaults\.noteCardStyle \}\)/.test(js), '恢复卡片默认仍用配置默认值');
  truthy(/KH\.Store\.patch\(\{ highlightStyle: KH\.Config\.defaults\.highlightStyle \}\)/.test(js), '恢复颜色默认仍用配置默认值');
});

test('皮肤：只引用 tokens，不分日夜写两份；桌面/平板/手机/矮视口都有约束', () => {
  truthy(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), '新皮肤不写裸色值');
  truthy(/var\(--ws-heading\)/.test(css) && /var\(--ws-primary-bg\)/.test(css) && /var\(--ws-danger-bg\)/.test(css), '颜色走书衣案头语义令牌');
  truthy(/--ws-primary-bg/.test(tokens) && /--ws-primary-bg/.test(tokens.slice(tokens.lastIndexOf('--ws-primary-bg'))), '深浅主题都有主按钮令牌');
  truthy(/@media \(max-width: 900px\)/.test(css) && /@media \(max-width: 680px\)/.test(css) && /@media \(min-width: 901px\) and \(max-height: 840px\)/.test(css), '响应式与矮视口媒体查询齐全');
  truthy(/prefers-reduced-motion/.test(wb), '基础皮肤体系仍保留减少动效约定');
});
};
