'use strict';
/* A-03：内容脚本只能拿到注入块内的设计令牌；字体令牌必须随块内嵌，未知 var 无回退必须红灯。 */
const H = require('../harness');
const fs = require('fs');
const path = require('path');
const { suite, test, eq, truthy } = H;
const ROOT = path.resolve(__dirname, '../..');

module.exports = async function run() {
  const inj = require('../../scripts/tokens-inject');
  suite('A-03 · content.css 设计令牌自包含');
  await test('字体令牌在注入块内、content.css 实际有定义，副本与真源一致', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/ui/tokens.css'), 'utf8');
    const block = inj.blockOf(src) || '';
    truthy(block.includes('--font-sans:') && block.includes('--font-mono:'), '排版令牌位于 @inject 块内');
    const content = fs.readFileSync(path.join(ROOT, 'content/content.css'), 'utf8');
    truthy(content.includes('--font-sans:') && content.includes('--font-mono:'), 'content.css 实际内嵌两令牌');
    eq(inj.checkAll().length, 0, '副本与真源一致且无悬空引用');
  });
  await test('反向自测：注入块外漏定义 var 无回退必须被检查器捕获；有显式回退不误报', () => {
    const sample = '/* @inject:tokens:start */\n:root{--ok:1}\n/* @inject:tokens:end */\n.x{color:var(--font-mono)}';
    const bad = inj.missingVarsInCss(sample);
    truthy(bad.includes('--font-mono'), '漏注入 --font-mono 必须报缺');
    truthy(inj.missingVarsInCss(sample + '\n.y{color:var(--outside-token)}').includes('--outside-token'), '未在注入块内定义的令牌也报缺');
    eq(inj.missingVarsInCss('/* var(--commented) */ .x{color:var(--ok, blue)}').length, 0, '注释内引用与带逗号回退不误报');
    eq(inj.missingVarsInCss('.x{color:var(--missing, red)}').length, 0, '显式回退算可用');
    eq(inj.missingVarsInCss(':root{--ok:1}.x{color:var(--ok)}').length, 0, '有定义的不误报');
  });
};
