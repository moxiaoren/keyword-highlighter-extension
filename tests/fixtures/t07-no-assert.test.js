'use strict';
/* T-07 自测装置：只返回不抛错、却一次断言都没执行的用例不能记为通过。 */
const H = require('../harness');
module.exports = async function run() {
  H.suite('T-07 无断言装置');
  await H.test('正常对照：空断言前已有一例通过', () => { H.eq(1, 1, '对照断言'); });
  await H.test('什么都没验证', () => {});
};
