/* tests/specs/scope-batch-ui.test.js — 指向面板与批量指向交互（2.0.22.2 · 用户 m04343）
 * ----------------------------------------------------------------------------
 * 用户原话：「批量设置没有固定展示，当词很多滚到下面的时候就看不见了。而且批量里面的指向
 * 只有不改和清空。」另两处实测 bug：「取消勾选全部字段会默认选中全部」与「只列出会出图的
 * 字段勾选好像失效」。这里锁死四条行为，防止后续改样式/改面板时又退回去：
 *   ① 批量条在长列表里吸顶（`.kh-list-ops` 必须 sticky，且滚动容器是 `.kh-wb-list`）；
 *   ② 批量「指向」三档：不改 / 清空 / 只指向勾选的字段，且第三档没有勾选时不许静默跳过；
 *   ③ 取消「全部字段」= 从空白开始挑（不再全勾），取消到 0 个也不弹回「全部字段」；
 *   ④ 「只列会出图的字段」在「全部字段」态也隐藏写死 #0 的字段（原来只在框没勾上时藏，永假）。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const fields = read('src/ui/components/fields.js');
  const css = read('src/ui/components/components.css');

  suite('指向面板与批量指向（2.0.22.2 · m04343）');

  await test('★ 批量条吸顶：.kh-list-ops 是 sticky，且挂在滚动容器 .kh-wb-list 里', () => {
    const at = css.indexOf('.kh-list-ops');
    truthy(at >= 0, '必须有 .kh-list-ops 规则');
    const block = css.slice(at, at + 900);
    truthy(/position:\s*sticky/.test(block), '.kh-list-ops 必须 position: sticky（否则长列表里滚一下就没了）');
    truthy(/top:\s*-?\d/.test(block), 'sticky 必须给 top，否则等于没定位');
    truthy(/z-index:\s*\d/.test(block), 'sticky 需要 z-index，免得被行内容盖住');
  });

  await test('★ 批量「指向」三档，且第三档按勾选字段写回', () => {
    const at = fields.indexOf("mkItem('指向'");
    truthy(at >= 0, '批量设置里必须有「指向」这一项');
    const seg = fields.slice(at, at + 1500);
    truthy(seg.indexOf("'不改'") >= 0, '第一档：不改');
    truthy(seg.indexOf('清空指向') >= 0, '第二档：清空指向');
    truthy(seg.indexOf("'set'") >= 0 && seg.indexOf('只指向勾选的字段') >= 0, '第三档：只指向勾选的字段（用户点的就是这个）');
    truthy(seg.indexOf('r.scopes = picked.slice()') >= 0, '第三档要把勾选字段写进 scopes');
    truthy(seg.indexOf('kh-wb-bchips') >= 0, '字段勾选清单要有容器类名（样式与测试都靠它）');
  });

  await test('★ 批量「只指向勾选的字段」一个都没勾时必须拦下，不能静默当「不改」', () => {
    const at = fields.indexOf('scopePick && scopePick.sel.value');
    truthy(at >= 0, '应用前要有 scopePick 校验');
    const seg = fields.slice(at, at + 400);
    truthy(seg.indexOf('一个字段都没勾') >= 0, '要提示用户没勾字段');
    truthy(/return;/.test(seg), '校验失败要直接返回，不落盘');
  });

  await test('★ 取消「全部字段」= 从空白开始挑；取消到 0 个不弹回全选', () => {
    const at = fields.indexOf("scopeAll.addEventListener('change'");
    truthy(at >= 0, '必须有「全部字段」的 change 处理');
    const seg = fields.slice(at, at + 1200);
    truthy(/b\.cb\.checked = false/.test(seg), '取消「全部字段」要把各框清空（旧实现是全部勾上，用户以为没生效）');
    falsy(/b\.cb\.checked = true;\s*\}/.test(seg), '取消「全部字段」不许再把框勾上');
    const boxAt = fields.indexOf("cb.addEventListener('change'", fields.indexOf('const paintScopeList'));
    truthy(boxAt >= 0, '字段勾选框必须有 change 处理');
    const boxSeg = fields.slice(boxAt, boxAt + 900);
    falsy(/!picked \|\| allPicked/.test(boxSeg), '取消到 0 个不许再回弹成「全部字段」（旧实现的 !picked || allPicked 分支）');
    truthy(/scopeAll\.checked = allPicked/.test(boxSeg), '全都勾上时「全部字段」自动打勾，其余情况保持挑字段态');
    truthy(/b\.cb\.disabled = false/.test(boxSeg), '挑字段态下各框必须可点');
  });

  await test('★ 「只列会出图的字段」在「全部字段」态也要隐藏写死 #0 的字段', () => {
    const at = fields.indexOf('const deadHide');
    truthy(at >= 0, '必须有 deadHide 判据');
    const line = fields.slice(at, fields.indexOf('\n', at));
    truthy(/picking/.test(line), '判据要看「是否在挑字段态」，否则全部字段态下所有框都勾着、永远不隐藏');
    truthy(/!\(picking && b\.cb\.checked\)/.test(line), '挑字段态只留已勾选的（不然用户看不见自己选了什么也取消不掉）');
    truthy(fields.indexOf('已隐藏 ') >= 0, '隐藏了要给数量提示');
    truthy(fields.indexOf('一个都不勾＝全部字段') >= 0, '零勾选要写明等于全部字段，别让用户猜');
  });

  await test('★ 左栏批量条的两个入口也有 0 勾选守卫（替换/追加都不能变成清空）', () => {
    for (const [btn, word] of [['bulkReplace', '先勾选要改成的字段'], ['bulkAppend', '先勾选要追加的字段']]) {
      const at = fields.indexOf(btn + ".addEventListener('click'");
      truthy(at >= 0, btn + ' 必须有 click 处理');
      const seg = fields.slice(at, at + 600);
      truthy(seg.indexOf('scopeAll.checked') >= 0 && seg.indexOf(word) >= 0, btn + ' 要在 0 勾选时提示「' + word + '」');
    }
  });
};
