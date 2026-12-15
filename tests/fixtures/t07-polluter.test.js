'use strict';
/* T-07 自测装置：故意失败，并在进程内存里留下多处污染。不得被主 runner 当作正式 spec。 */
const H = require('../harness');
const { mem, KH } = require('../bootstrap');
module.exports = async function run() {
  H.suite('T-07 故意污染的前一份 spec');
  await H.test('正常对照：隔离器允许同一 spec 里有真实通过的用例', () => {
    H.eq(2 + 2, 4, '隔离不应让正常断言失效');
  });
  await H.test('失败前篡改 storage / global / 内核', () => {
    mem.poisoned = 'from-polluter';
    global.__T07_POISON__ = true;
    global.window.__T07_POISON__ = true;
    KH.__T07_POISON__ = true;
    H.eq(1, 1, '先真实执行一次断言');
    throw new Error('T07_INTENTIONAL_FAILURE');
  });
};
