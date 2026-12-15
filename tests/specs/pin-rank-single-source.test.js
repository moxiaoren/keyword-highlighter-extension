'use strict';
/* A-04：置顶匹配单一口径。表驱动锁住大小写、关键词别名/规则 id 双路、多置顶取最小下标、坏值/空表。 */
const H = require('../harness');
const { suite, test, eq } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const C = KH.Config;
  const head = KH.ImportantNote.head;
  suite('A-04 · 置顶位次与排序共用 pinRankOf');

  await test('表驱动：rank 与位次语义（大小写不敏感、trim、双路别名、多命中取最小）', () => {
    const cases = [
      { name: '空置顶', item: { entries: [{ kw: 'Alpha' }] }, pins: [], want: -1 },
      { name: '坏值不抛', item: null, pins: {}, want: -1 },
      { name: '关键词文本命中', item: { entries: [{ kw: 'Alpha' }] }, pins: [' alpha '], want: 0 },
      { name: '规则 id 命中', item: { pinIds: ['ID-B', 'id-a'] }, pins: ['id-b'], want: 0 },
      { name: '关键词别名与规则 id 同卡取较前（id 在置顶表第 0 位）', item: { entries: [{ kw: '别名' }], pinIds: ['id-a'] }, pins: ['ID-A', ' 别名 '], want: 0 },
      { name: '靠后的置顶命中', item: { entries: [{ kw: 'Beta' }] }, pins: ['alpha', 'beta'], want: 1 },
      { name: '未命中不冒充末位', item: { entries: [{ kw: 'gamma' }] }, pins: ['alpha', 'beta'], want: -1 }
    ];
    for (const c of cases) {
      eq(C.pinRankOf(c.item, c.pins), c.want, c.name + '（pinRankOf）');
      eq(C.pinRanks(c.item, c.pins), c.want, c.name + '（pinRanks 别名同值）');
    }
  });

  await test('排序与查询一致：稳定排序、同卡取最前、字符串形式的置顶表也走同一归一', () => {
    const items = [
      { name: 'plain', entries: [{ kw: '普通' }] },
      { name: 'beta', entries: [{ kw: 'Beta' }], pinIds: ['id-b'] },
      { name: 'alpha', entries: [{ kw: 'ALPHA' }], pinIds: ['id-a'] },
      { name: 'beta-again', entries: [{ kw: 'beta' }], pinIds: ['ID-A'] }
    ];
    const sorted = head.sortByPins(items, ' beta，ID-A ');
    eq(sorted.map((x) => x.name).join(','), 'beta,beta-again,alpha,plain');
    eq(sorted.map((x) => C.pinRankOf(x, ' beta，ID-A ')).join(','), '0,0,1,-1');
    eq(head.sortByPins(items, '').map((x) => x.name).join(','), items.map((x) => x.name).join(','), '空表保持原顺序');
  });

  await test('设置页归一与匹配共用 pinOrderKeys：大小写去重保留首次写法、不截断数量', () => {
    const keys = C.pinOrderKeys(' Alpha , alpha，Beta、GAMMA\nDelta ');
    eq(keys.join('|'), 'Alpha|Beta|GAMMA|Delta');
    eq(C.normalizePinOrder(keys), 'Alpha, Beta, GAMMA, Delta');
    eq(C.pinRankOf({ pinIds: ['delta'] }, keys), 3, '保存后回显的大小写与匹配一致');
  });

  await test('设置页回显与候选禁用只调用共享口径，不保留 byId / cur.some 第三套比较', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../../options/options.js'), 'utf8');
    eq(/const byId\b|const taken = cur\.some\(/.test(src), false, '设置页不再自行按 id 比较');
    eq((src.match(/KH\.Config\.pinRankOf\(pinItem\(/g) || []).length, 2, '候选禁用与已选项回显都走共享函数');
    const opts = { importantNote: { pinOrder: ' alpha，BETA ' } };
    const live = [{ id: 'Alpha', text: '写错大小写也能回显' }, { id: 'beta', text: 'B' }];
    const item = (kw) => ({ pinIds: [kw.id], entries: [{ kw: kw.text }] });
    const keys = C.pinOrderKeys(opts.importantNote.pinOrder);
    eq(live.map((kw) => C.pinRankOf(item(kw), keys)).join(','), '0,1', '设置页看到的位次与排序函数一致');
  });
};
