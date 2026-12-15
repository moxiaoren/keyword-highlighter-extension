'use strict';
/* 发布门禁的纯规则层（不启动进程/浏览器，供 package.js 与故障注入单测共用）。
 * 一次真机回归只有在内容层、UI 层都实际执行了断言且零失败时才算通过。
 * 应急 --allow-non-green 只在调用方显式允许时放行，并返回 emergency 标记供发布说明披露。 */

function layerReport(output, title) {
  const s = String(output || '');
  const i = s.indexOf(title);
  if (i < 0) return null;
  const m = /通过\s+(\d+)\s+·\s*失败\s+(\d+)/.exec(s.slice(i, i + 500));
  if (!m) return null;
  return { pass: Number(m[1]), fail: Number(m[2]) };
}

/** 校验最终门禁记录（不是影响面推断，也不是进程退出码本身）。 */
function judgeReleaseE2E(output, opts) {
  const o = opts || {};
  const content = layerReport(output, '内容层真浏览器测试');
  const ui = layerReport(output, 'UI 层真浏览器测试');
  const problems = [];
  if (o.missingReason) problems.push(o.missingReason);
  if (!content) problems.push('内容层真浏览器测试未执行/报告缺失');
  else if (content.pass <= 0) problems.push('内容层真浏览器测试零断言');
  else if (content.fail !== 0) problems.push('内容层真浏览器测试有失败');
  if (!ui) problems.push('UI 层真浏览器测试未执行/报告缺失');
  else if (ui.pass <= 0) problems.push('UI 层真浏览器测试零断言');
  else if (ui.fail !== 0) problems.push('UI 层真浏览器测试有失败');
  if (o.exitCode !== 0) problems.push('真机回归进程退出码 ' + (o.exitCode === null || o.exitCode === undefined ? '缺失' : o.exitCode));
  if (o.signal) problems.push('真机回归被信号中断：' + o.signal);
  if (o.spawnError) problems.push('无法启动真机回归：' + o.spawnError);
  if (o.skipped) problems.push('真机回归被跳过：' + o.skipped);
  const ok = problems.length === 0;
  return { ok, emergency: !ok && !!o.allowNonGreen, content, ui, problems };
}

/** 给发布说明/构建日志用的醒目声明；通过时返回空串。 */
function emergencyNotice(result) {
  if (!result || !result.emergency) return '';
  return '【应急放行｜非完整绿灯】本次未通过真机门禁仍出包，禁止当作正式验证结果：' +
    (result.problems || []).join('；');
}

module.exports = { layerReport, judgeReleaseE2E, emergencyNotice };
