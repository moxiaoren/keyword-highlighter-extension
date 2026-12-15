'use strict';
/* T-07 自测装置：永不结束的异步用例必须被单例超时收口。 */
const H = require('../harness');
module.exports = async function run() {
  H.suite('T-07 超时装置');
  await H.test('正常对照：挂死前已有一例通过', () => { H.eq(1, 1, '对照断言'); });
  await H.test('永不 resolve 的 Promise', () => new Promise(() => {}));
};
