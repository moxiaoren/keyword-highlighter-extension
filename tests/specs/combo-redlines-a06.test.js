'use strict';
/* A-06：组合词静态红线必须先剥注释/字符串/正则字面量，正反样本锁住不假绿也不假红。 */
const H = require('../harness');
const { suite, test, truthy, eq } = H;

module.exports = async function run() {
  const { stripJsNoise, analyzeComboSources } = require('../../scripts/combo-redlines');
  suite('A-06 · 组合词红线剥注释与字符串');
  const OK_COMBO = "const r = util.matchKeyword(text, re); // util.matchKeyword 真调用";
  const OK_CELLS = "const nodes = Scanner.util.textNodesIn(root);";

  await test('注释/字符串里写 matchKeyword 不能冒充真实调用', () => {
    const fake = "// util.matchKeyword(text, re)\nconst s = 'matchKeyword(';\nconst x = 1;";
    const issues = analyzeComboSources(fake, OK_CELLS);
    truthy(issues.some((x) => x.includes('没有调用内核 util.matchKeyword')), '纯注释/字符串必须报缺调用');
  });

  await test('注释/字符串/正则字面量里举 new RegExp、exec、createTreeWalker 例子不假红', () => {
    const combo = "/* new RegExp( 只是注释 */\n// for (const m of xs) { m.exec(s) }\nconst label = 'new RegExp(';\nconst re = /new RegExp\\(/;\nconst r = U.matchKeyword(text, re);";
    const cells = "// createTreeWalker 注释\nconst hint = 'createTreeWalker';\nconst nodes = util.textNodesIn(root);";
    eq(analyzeComboSources(combo, cells).length, 0, '字面量/注释不应误报');
    truthy(stripJsNoise(combo).includes('U.matchKeyword'), '真实调用保留');
    truthy(!stripJsNoise(combo).includes('new RegExp('), '注释与正则字面量被剥掉');
  });

  await test('真实自建 RegExp、exec 遍历、createTreeWalker 必须报红', () => {
    const a = analyzeComboSources("const r = new RegExp(x); util.matchKeyword(t, r);", OK_CELLS);
    truthy(a.some((x) => x.includes('出现了自建正则')), '真实 new RegExp 必须报');
    const b = analyzeComboSources("util.matchKeyword(t, r); for (const m of xs) { while (m.exec(t)) break; }", OK_CELLS);
    truthy(b.some((x) => x.includes('自建的 exec 遍历循环')), '真实 exec 循环必须报');
    const c = analyzeComboSources(OK_COMBO, "doc.createTreeWalker(root); Scanner.util.textNodesIn(root);");
    truthy(c.some((x) => x.includes('自建了文本节点过滤器')), '真实 createTreeWalker 必须报');
    const d = analyzeComboSources(OK_COMBO, "// Scanner.util.textNodesIn(root)\nconst nothing = 1;");
    truthy(d.some((x) => x.includes('没有委托内核 textNodesIn')), '注释里委托不算数');
  });
};
