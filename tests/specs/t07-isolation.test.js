'use strict';
/* T-07：单测执行器自身的故障注入回归。用真实隔离子进程跑故意失败/挂死/空断言的夹具，
 * 证明污染到不了下一份 spec、超时有终态、无断言不能冒充通过。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const ROOT = path.join(__dirname, '..', '..');
const RUN = path.join(ROOT, 'tests', 'run.js');

function runFixture(name, extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-t07-'));
  const resultFile = path.join(dir, 'result.json');
  try {
    const r = spawnSync(process.execPath, [RUN, '--kh-single', './fixtures/' + name], {
      cwd: ROOT, env: Object.assign({}, process.env, { KH_SPEC_RESULT_FILE: resultFile }, extraEnv || {}),
      encoding: 'utf8', timeout: 8000
    });
    let snap = null;
    try { snap = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch (e) { snap = null; }
    return { status: r.status, signal: r.signal, output: String(r.stdout || '') + String(r.stderr || ''), snap };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 临时结果 */ }
  }
}

module.exports = async function run() {
  suite('T-07 · 单测隔离、单例超时与有效断言');
  await test('前一份 spec 故意失败并污染内存后，后一份在独立进程仍全绿', () => {
    const bad = runFixture('t07-polluter.test.js');
    eq(bad.status, 1, '污染者自己的失败必须如实报出');
    truthy(bad.snap && bad.snap.fail === 1 && bad.snap.pass === 1, '污染者只回传1条真实失败，正常对照照常通过');
    truthy(/T07_INTENTIONAL_FAILURE/.test(bad.output), '保留原始失败原因');
    const good = runFixture('t07-victim.test.js');
    eq(good.status, 0, '下一份不得受上一份失败污染');
    truthy(good.snap && good.snap.pass === 1 && good.snap.fail === 0, '干净 spec 通过');
    truthy(good.snap.assertions >= 4, '至少执行了四条真实断言');
  });
  await test('永不结束的用例在配置时限内失败，不会挂死整个 runner', () => {
    const r = runFixture('t07-hang.test.js', { KH_TEST_TIMEOUT_MS: '35' });
    eq(r.status, 1);
    truthy(r.snap && r.snap.fail === 1 && r.snap.pass === 1, '仅超时这1例计入失败，正常对照仍通过');
    truthy(/用例超时（35ms）/.test(r.output), '失败原因写清配置时限');
  });
  await test('不抛错但零断言的用例必须失败，不能记为通过', () => {
    const r = runFixture('t07-no-assert.test.js');
    eq(r.status, 1);
    truthy(r.snap && r.snap.fail === 1 && r.snap.pass === 1, '仅无断言这1例失败，正常对照仍通过');
    truthy(/没有任何断言/.test(r.output), '提示需要至少调用一次断言');
  });
};
