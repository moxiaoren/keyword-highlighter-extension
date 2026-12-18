/* tests/specs/scope-batch-ui.test.js — 统一配置弹窗里的指向/进表/比对语义
 * 旧版右栏「全部字段」勾选框和左栏批量条已被单列工作台 + 唯一配置弹窗取代；
 * 这里保留原守卫意图，改锁新实现的真实契约（行为级测试见 list-workbench.test.js）。 */
'use strict';
const H = require('../harness');
const { suite, test, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const fields = read('src/ui/components/fields.js');
  const css = read('src/ui/components/components.css');

  suite('统一配置弹窗 · 指向 / 进表 / 比对（替代旧批量条守卫）');

  await test('★ 一个弹窗三种入口：新加时套用 / 当前行 / 勾选多项', () => {
    truthy(fields.indexOf("openConfig('future')") >= 0, '新加时套用打开同一套配置弹窗');
    truthy(fields.indexOf("openConfig('row', row.id)") >= 0, '当前行编辑打开同一套配置弹窗');
    truthy(fields.indexOf("openConfig('selection')") >= 0, '勾选多项上下文条打开同一套配置弹窗');
  });

  await test('★ 指向：一个都不选＝默认全部指向，选中具体字段才收窄', () => {
    truthy(fields.indexOf("text: '默认全部指向'") >= 0, '零选要有明确的「默认全部指向」胶囊');
    truthy(fields.indexOf('所有含图片的抓取字段生效') >= 0, '说明文字必须写清零选语义');
    truthy(fields.indexOf("if (!picked.length) { picked = []; }") >= 0 || fields.indexOf('pointPicked: new Set') >= 0,
      '指向状态用胶囊多选集合保存');
    truthy(fields.indexOf("if (isImgOnlySpec(sp))") >= 0 || fields.indexOf('if (!isImgOnlySpec(sp)) return;') >= 0,
      '指向候选只收只要图片的抓取字段');
  });

  await test('★ 比对必须选有效目标；未选/失效在头部拦截保存', () => {
    truthy(fields.indexOf('开启比对必须选择一个比对目标') >= 0, '开启比对未选目标要有中文提示');
    truthy(fields.indexOf('const invalidRows = () =>') >= 0 && fields.indexOf('return false;') >= 0, '失效目标要阻止保存');
    truthy(fields.indexOf('比对目标已失效') >= 0, '失效原因要明确告诉用户');
    truthy(fields.indexOf('if (!isFetchList) return [];') >= 0, '比对只属于抓取后续字段');
  });

  await test('★ 批量不改未勾选项：应用前只遍历 selected 中的行', () => {
    truthy(fields.indexOf("rows.filter((r) => selected.has(r.id))") >= 0, '批量应用只改已勾选行');
    truthy(fields.indexOf('if (e.suffix !== null)') >= 0 || fields.indexOf('e.suffix !== null') >= 0, '各组默认不改（null 不写）');
    truthy(fields.indexOf("mode === 'future'") >= 0 && fields.indexOf('仅本次新加时套用') >= 0, '新加时套用仅本次弹窗内存默认、不落盘');
  });

  await test('★ 新工作台样式只在目标作用域，弹窗可滚动且窄屏单列', () => {
    truthy(css.indexOf('.kh-list-workbench {') >= 0, '工作台选择器必须带作用域');
    truthy(css.indexOf('@media (max-width: 560px)') >= 0, '窄屏有单列适配');
    truthy(fields.indexOf('kh-cfg-open') >= 0, '配置弹窗打开时锁列表滚动');
  });
};
