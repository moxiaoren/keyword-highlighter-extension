'use strict';
/* T-05：置顶/列表拖动排序的行为回归。纯函数锁定落点口径，避免删除源项后下标漂移。 */
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const move = KH.ui.Fields.computeMoveOrder;
  suite('T-05 · 拖动排序移动口径');

  await test('向后拖：落在目标后半区，插到目标之后（不是目标原下标前）', () => {
    eq(move(['A', 'B', 'C', 'D'], 0, 2, false).join(','), 'B,C,A,D');
    eq(move(['A', 'B', 'C', 'D'], 0, 1, false).join(','), 'B,A,C,D');
  });
  await test('向前拖：落在目标前半区/后半区', () => {
    eq(move(['A', 'B', 'C', 'D'], 3, 1, true).join(','), 'A,D,B,C');
    eq(move(['A', 'B', 'C', 'D'], 3, 1, false).join(','), 'A,B,D,C');
    eq(move(['A', 'B', 'C', 'D'], 2, 0, true).join(','), 'C,A,B,D');
  });
  await test('相邻项与边界：首位移到末尾、末位移到首位、同位置/越界保持原顺序', () => {
    eq(move(['A', 'B', 'C'], 0, 2, false).join(','), 'B,C,A');
    eq(move(['A', 'B', 'C'], 2, 0, true).join(','), 'C,A,B');
    eq(move(['A', 'B', 'C'], 1, 1, true).join(','), 'A,B,C');
    eq(move(['A', 'B', 'C'], -1, 2, false).join(','), 'A,B,C');
    eq(move(['A', 'B', 'C'], 0, 3, true).join(','), 'A,B,C');
  });
  await test('结果不修改输入数组，且输入只含可克隆的条目对象时仍保留元素身份', () => {
    const a = { k: 'a' }, b = { k: 'b' }, c = { k: 'c' };
    const src = [a, b, c];
    const out = move(src, 2, 0, true);
    truthy(src[0] === a && src[2] === c, '入参顺序不能变');
    truthy(out[0] === c && out[1] === a && out[2] === b, '返回新顺序且元素身份不变');
  });
};
