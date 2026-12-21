/* 后缀勾选项回填契约（2.0.23.23）
 * #占 / #期 / 去空白 / 单行 / 超链接 / 仅所选图片 的读取必须与 bind() 的写入同源：
 * 写入把 suffix 键放进 d.suffix，回显也必须先查 d.suffix，不能只读旧的顶层字段。 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, truthy } = H;

module.exports = async function run() {
  const src = fs.readFileSync(path.resolve(__dirname, '../../src/ui/components/fields.js'), 'utf8');
  suite('后缀配置 · 勾选项回填与 AI 布局（2.0.23.23）');

  await test('★ 统一配置弹窗的 check 初值走 suffix 同源分支', () => {
    const p = src.indexOf('const check = (key, label, attrs)');
    truthy(p > 0, '应能定位 openConfig 内的 check 工厂');
    const block = src.slice(p, p + 900);
    truthy(block.includes('Object.prototype.hasOwnProperty.call(d.suffix, key)'), '读取端先判断该键属于 d.suffix');
    truthy(block.includes('const checkedNow = inSuffix ? d.suffix[key] : d[key]'), 'suffix 键读 d.suffix，其余仍读 d[key]');
    truthy(block.includes('checked: checkedNow ? true : null'), '渲染时使用同源 checkedNow');
    truthy(block.indexOf('checked: d.suffix[key] || d[key]') < 0, '不得把数组真值或错误来源混进默认值');
  });

  await test('★ 六种后缀勾选写入后不会被初始化逻辑误判为未勾选', () => {
    const p = src.indexOf('const check = (key, label, attrs)');
    const block = src.slice(p, p + 900);
    const write = src.slice(src.indexOf('const bind = (el2, key)'), src.indexOf('const txt = (key, attrs)'));
    truthy(write.includes("if (key === 'sample' || (d.suffix && Object.prototype.hasOwnProperty.call(d.suffix, key))) d.suffix[key] = val;"), '写入端归口为 d.suffix');
    truthy(block.includes('const inSuffix = !!(d.suffix && Object.prototype.hasOwnProperty.call(d.suffix, key));'), '读取端按同一归属判断');
    truthy(block.includes('const checkedNow = inSuffix ? d.suffix[key] : d[key];'), '布尔值原样回显');
  });
};
