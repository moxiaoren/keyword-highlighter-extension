/* 2026-12-15 · T-01/T-08/A-01：发布真机门禁故障注入。 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { test, eq, truthy } = H;
const G = require('../../scripts/release-gate');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const report = (c, u) => '内容层真浏览器测试\n通过 ' + c + ' · 失败 0\n' +
  'UI 层真浏览器测试\n通过 ' + u + ' · 失败 0\n';

module.exports = async function run() {
  await test('T-01 两层都执行且有断言才通过', () => {
    const r = G.judgeReleaseE2E(report(10, 20), { exitCode: 0 });
    truthy(r.ok); eq(r.emergency, false);
    eq(r.content.pass, 10); eq(r.ui.pass, 20);
  });
  await test('T-01 装置缺失/无浏览器/进程失败/层缺失/零断言必须失败', () => {
    const cases = [
      ['', { missingReason: '真机装置不可用' }],
      ['', { missingReason: '找不到浏览器' }],
      [report(10, 20), { exitCode: 1 }],
      [report(10, 20), { spawnError: 'ENOENT' }],
      ['内容层真浏览器测试\n通过 10 · 失败 0\n', { exitCode: 0 }],
      ['UI 层真浏览器测试\n通过 20 · 失败 0\n', { exitCode: 0 }],
      ['内容层真浏览器测试\n通过 0 · 失败 0\nUI 层真浏览器测试\n通过 20 · 失败 0\n', { exitCode: 0 }],
      ['内容层真浏览器测试\n通过 10 · 失败 0\nUI 层真浏览器测试\n通过 0 · 失败 0\n', { exitCode: 0 }]
    ];
    for (const [out, opt] of cases) {
      const r = G.judgeReleaseE2E(out, opt);
      eq(r.ok, false, JSON.stringify(opt)); eq(r.emergency, false);
      truthy(r.problems.length > 0);
    }
  });
  await test('T-01 应急放行必须显式并留下非绿灯声明', () => {
    const r = G.judgeReleaseE2E('', { missingReason: '真机装置不可用', allowNonGreen: true });
    eq(r.ok, false); eq(r.emergency, true);
    truthy(G.emergencyNotice(r).includes('应急放行'));
    truthy(G.emergencyNotice(r).includes('非完整绿灯'));
    eq(G.emergencyNotice(G.judgeReleaseE2E(report(1, 1), { exitCode: 0 })), '');
  });
  await test('T-01 package 固定全量、不再识别静默跳过旗标并写入应急声明', () => {
    const p = read('scripts/package.js');
    truthy(!/SKIP_E2E/.test(p), '旧 SKIP_E2E 分支仍在');
    truthy(p.includes('const e2eSelector = \'--aspects=all\''));
    truthy(p.includes('ALLOW_NON_GREEN'));
    truthy(p.includes('emergencyNotice(E2E_VERDICT)'));
    truthy(p.includes('if (!E2E_VERDICT.ok && !ALLOW_NON_GREEN)'));
  });
  await test('T-08 空跑/零断言被判失败，发版禁止 only 过滤', () => {
    const t = read('e2e/t.js');
    truthy(t.includes('if (results.pass <= 0)'));
    truthy(t.includes("KH_RELEASE_GATE === '1'"));
    truthy(read('e2e/run.js').includes("process.exitCode = 1"));
  });
  await test('A-01 单测入口自动发现未登记 spec 并要求每文件至少通过一例', () => {
    const r = read('tests/run.js');
    truthy(r.includes("fs.readdirSync(specDir)"));
    truthy(r.includes("after.pass - before.pass <= 0"));
    const files = fs.readdirSync(path.join(root, 'tests/specs')).filter((f) => /\.test\.js$/.test(f));
    truthy(files.length >= 129);
  });
};
