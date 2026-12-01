/* tests/specs/ai-chat-img.test.js — 2.0.20.2 · 用户 m16306：对话窗直接显示输入的图片与回包里的图片
 * 契约：①用户发出去的图要存进那条消息（imgs），气泡里渲染成缩略图；
 *       ②助手回包是外来文本，只从里面**识别**图片地址渲染，文字仍然是 textContent；
 *       ③样式要有独立类名，别把缩略图塞成文字。 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, truthy, falsy, eq } = H;

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
}

module.exports = async function run() {
  const src = read('src/features/important-note.js');

  suite('ai-chat · 对话窗内联图片（2.0.20.2）');

  await test('★ 发出去时把图片存进这条消息（否则气泡里没图可显示）', () => {
    truthy(src.indexOf('function imgUrlsOf(text)') >= 0, '回包图片地址提取器');
    truthy(src.indexOf('send: askText, imgs: ready.map(f => f.data) });') >= 0, '用户消息要带上 imgs');
  });

  await test('★ 气泡按来源渲染：用户看图，助手看文本里的地址', () => {
    truthy(src.indexOf('const pics = isMe ? (Array.isArray(m.imgs) ? m.imgs : []) : imgUrlsOf(m.text);') >= 0,'用户/助手分流');
    truthy(src.indexOf("im.className = 'khin-chat-img';") >= 0, '缩略图节点');
    truthy(src.indexOf("im.setAttribute('referrerpolicy', 'no-referrer');") >= 0, '外链图片不带来源头');
    truthy(src.indexOf("strip.className = 'khin-chat-imgs';") >= 0, '缩略图条容器');
    truthy(src.indexOf('out.length < 4') >= 0, '最多 4 张，别把对话撑爆');
  });

  await test('★ 识别三类图片地址（Markdown / data:image / 裸 URL），且不把 HTML 当内容', () => {
    truthy(src.indexOf('const md = /!\\[[^\\]]*\\]\\(([^)\\s]+)\\)/g;') >= 0, 'Markdown 图片');
    truthy(src.indexOf('data:image\\/[a-z0-9.+-]+;base64') >= 0, 'data:image');
    truthy(src.indexOf('png|jpe?g|gif|webp|bmp') >= 0, '裸图片 URL');
    truthy(src.indexOf('textEl.textContent = String(m.text == null') >= 0, '文字仍走 textContent（不解析 HTML）');
  });

  await test('★ 缩略图样式：正方形裁切、独立类名', () => {
    truthy(src.indexOf('.khin-chat-imgs { display: flex;') >= 0, '容器样式');
    truthy(src.indexOf('object-fit: cover') >= 0, '等比裁切');
    truthy(src.indexOf('.khin-chat-img {') >= 0, '图片样式');
  });
};