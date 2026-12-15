'use strict';
/* T-07 自测装置：在新的隔离子进程里验证前一份 spec 的内存污染一项都到不了这里。 */
const H = require('../harness');
const { mem, KH } = require('../bootstrap');
module.exports = async function run() {
  H.suite('T-07 后一份 spec 必须干净');
  await H.test('storage、全局对象、内核均为全新实例', () => {
    H.eq(mem.poisoned, undefined, '内存 storage 不得跨 spec 泄漏');
    H.eq(global.__T07_POISON__, undefined, 'global 污染不得泄漏');
    H.eq(global.window.__T07_POISON__, undefined, 'window 污染不得泄漏');
    H.eq(KH.__T07_POISON__, undefined, '被前例改过的内核不会被继承');
  });
};
