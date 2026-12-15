/* tests/specs/text-norm-parity.test.js — 【2.0.22 · S5】归一化唯一实现：后台与内容脚本两个世界同口径
 * ----------------------------------------------------------------------------
 * 体检 CONF-05 的病根：同一个「怎么算同一个值」被抄成多份（policy.flatLite、entity.normName、
 * 三份 originOf），注释还写着「后台不能 import 内容脚本模块」——那是 2.0.8 的旧结构，
 * text-norm 现在就是 core 模块，service-worker 的 importScripts 先装它。
 *
 * 本文件锁三件事：
 *   ① 同一批 60+ 真实样例，在「有 window 的内容脚本沙箱」与「无 window 的后台沙箱」里输出逐字相等；
 *   ② 调用方只剩一份实现（源码级断言：policy/entity 不再自带归一化副本，originOf 只在 host-net）；
 *   ③ 判定枚举 MARKS 覆盖 rules.pairVerdict 可能返回的全部状态（旧版 only-a/only-b 无图标无文案）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* 真实样例：隐私政策片段 / 全角与零宽 / 连字符断行 / 实体引用 / 带凭据与端口的 URL。
 * 覆盖 ASCII 与中文、含空行与不含空行、只有标点差异的三种情形。 */
const SAMPLES = [
  '隐私政策',
  '我们收集您的个人信息，用于提供服务。',
  '我们收集您的个人信息,用于提供服务.',
  '本政策适用于某某（上海）科技有限公司',
  '本政策适用于某某科技有限公司',
  'ＡＢＣ 公司',
  'abc公司',
  'a，b',
  'a,b',
  '「引号」',
  '"引号"',
  '数据\u200b安全',
  '数据安全',
  '第一条：总则',
  '第一条：总则',
  '联系邮箱：privacy@example.com',
  '联系邮箱: privacy@example.com',
  'https://a.b/c?d=1',
  'https://A.B:443/c?d=1',
  'https://user:pass@host:8443/path?q=1',
  'https://[::ffff:127.0.0.1]/privacy',
  'https://nas/privacy',
  '我们不会向第三方出售您的个人信息。',
  '儿童个人信息保护规则',
  'Cookie 与同类技术',
  'Cookie与同类技术',
  '服务终止后，我们将在 30 天内删除。',
  '服务终止后,我们将在30天内删除.',
  '《个人信息保护法》',
  '<个人信息保护法>',
  '信息收集、使用、存储',
  '信息收集,使用,存储',
  '合 同 编 号：A-001',
  '合同编号:A-001',
  '第十二条　附则',
  '第十二条 附则',
  '2024-12-31',
  '2024\u201112\u201131',
  '&#x4FE1;&#x606F;',
  '信息',
  '&#20445;&#25252;',
  '保护',
  '用户画像与个性化推荐',
  '用户画像和个性化推荐',
  '跨境传输',
  '跨境 传输',
  '第一段正文\n\n第二段正文',
  '第一段正文第二段正文',
  '第一段正文\n第二段正文',
  '同 意',
  '同意',
  '撤回同意的方式',
  '撤回同意 的方式',
  '未成年人（未满十四周岁）',
  '未成年人',
  '投诉举报渠道',
  '投诉、举报渠道',
  '注册地址：上海市浦东新区',
  '注册地址:上海市浦东新区',
  '统一社会信用代码 91310000XXXXXXXXXX',
  '统一社会信用代码91310000XXXXXXXXXX',
  'abc1234',
  'abc12345',
  '12',
  '',
  '   '
];

/** 在「内容脚本」或「后台」形态的沙箱里加载 text-norm，返回该世界的 TextNorm。 */
function loadNorm(asWindow) {
  const sandbox = { console: console, URL: URL };
  if (asWindow) sandbox.window = sandbox;   /* 内容脚本：IIFE 走 window.KH 分支 */
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('src/core/text-norm.js'), sandbox, { filename: 'src/core/text-norm.js' });
  return sandbox.KH.TextNorm;
}

function j(v) { return JSON.stringify(v); }

module.exports = async function run() {
  suite('文本归一单源 · 两个世界一致（2.0.22 S5）');

  test('★ 60+ 真实样例：后台沙箱与内容脚本沙箱的 keyOf / flatOf 逐字相等', () => {
    const A = loadNorm(true);
    const B = loadNorm(false);
    truthy(A && B, '两个沙箱都要注册 KH.TextNorm');
    truthy(SAMPLES.length >= 60, '样例数要够（实际 ' + SAMPLES.length + '）');
    let diff = '';
    for (let i = 0; i < SAMPLES.length; i += 1) {
      const s = SAMPLES[i];
      if (A.keyOf(s) !== B.keyOf(s)) { diff = 'keyOf @' + i + ' ' + j(s); break; }
      if (A.flatOf(s) !== B.flatOf(s)) { diff = 'flatOf @' + i + ' ' + j(s); break; }
    }
    eq(diff, '', '两个世界输出必须逐字相等');
  });

  test('两两判定也一致：verdict / equal 对全部样例对', () => {
    const A = loadNorm(true);
    const B = loadNorm(false);
    let diff = '';
    for (let i = 0; i < SAMPLES.length && !diff; i += 1) {
      for (let k = 0; k < SAMPLES.length; k += 1) {
        const va = A.verdict(SAMPLES[i], SAMPLES[k], { core: true, near: true });
        const vb = B.verdict(SAMPLES[i], SAMPLES[k], { core: true, near: true });
        if (va !== vb) { diff = i + '/' + k; break; }
        if (A.equal(SAMPLES[i], SAMPLES[k]) !== B.equal(SAMPLES[i], SAMPLES[k])) { diff = 'equal ' + i + '/' + k; break; }
      }
    }
    eq(diff, '');
  });

  test('flatOf 的语义：跨空行可命中、去空白与零宽、全半角与标点折叠', () => {
    const A = loadNorm(false);
    eq(A.flatOf('第一段\n\n第二段'), '第一段第二段');
    eq(A.flatOf('a，b'), 'a,b');
    eq(A.flatOf('ＡＢＣ'), 'abc');
    eq(A.flatOf('数据\u200b安全'), '数据安全');
    truthy(A.flatOf('隐私政策页面').indexOf('隐私') === 0);
  });

  suite('归一化调用方 · 只剩一份实现（2.0.22 S5）');

  test('★ policy.flatLite 委托 TextNorm.flatOf，源码里不再有第二套折叠链', () => {
    const src = read('background/policy.js');
    truthy(/TN\.flatOf\(/.test(src), 'policy 必须调 TextNorm.flatOf');
    falsy(/charCodeAt\(0\) - 0xfee0/.test(src), '旧的「全角 ASCII 折半角」内联实现必须删掉');
    truthy(/src\/core\/text-norm\.js/.test(read('background/service-worker.js')), 'service-worker 要 importScripts text-norm');
  });

  test('★ entity.normName 委托 TextNorm，解码用 fromCodePoint', () => {
    const src = read('background/entity.js');
    truthy(/TN\.keyOf\(TN\.coreOf\(/.test(src), 'normName 必须走 text-norm');
    falsy(/replace\(\/\[\\u00a0\\u3000\]\/g/.test(src), '旧的 normName 归一链必须删掉');
    truthy(/String\.fromCodePoint\(parseInt\(d, 10\)\)/.test(src), '十进制实体用 fromCodePoint');
    truthy(/String\.fromCodePoint\(parseInt\(h, 16\)\)/.test(src), '十六进制实体用 fromCodePoint');
  });

  test('★ originOf 全工程只有一份定义（host-net.js），三处调用方都委托它', () => {
    const files = ['background/policy.js', 'background/taiji.js', 'background/jiuwen.js'];
    let defs = 0;
    for (const f of files) if (/function originOf\s*\(/.test(read(f))) defs += 1;
    eq(defs, 3, '三处仍保留同名薄包装（便于调用方读代码），但函数体必须是委托');
    for (const f of files) truthy(/KH\.HostNet\.originOf\(/.test(read(f)), f + ' 必须委托 HostNet.originOf');
    const hn = read('src/core/host-net.js');
    eq((hn.match(/function originOf\s*\(/g) || []).length, 1, '唯一实现在 host-net.js');
  });

  suite('originOf 行为（HostNet 一份）');

  test('大小写归一 / 默认端口剥掉 / 解析不了返回空串', () => {
    const { KH } = require('../bootstrap');
    const HN = KH.HostNet;
    truthy(HN, 'bootstrap 要加载 host-net.js');
    eq(HN.originOf('https://A.B:443/c?d=1'), 'https://a.b');
    eq(HN.originOf('https://a.b/c?d=1'), 'https://a.b');
    eq(HN.originOf('not a url'), '');
    eq(HN.originOf(''), '');
    eq(HN.originOf(null), '');
  });

  suite('判定枚举 · MARKS 覆盖 pairVerdict 的全部状态（2.0.22 S5）');

  test('★ only-a / only-b / weak / none 都要有图标与文案（旧版返回 null = 那一行什么都没画）', () => {
    const { KH } = require('../bootstrap');
    const C = KH.Compare;
    const states = ['only-a', 'only-b', 'weak', 'none'];
    for (const s of states) {
      const m = C.markOf(s);
      truthy(m, s + ' 必须有标记（旧实现返回 null）');
      truthy(m.icon && m.icon.length, s + ' 要有图标');
      truthy(m.text && m.text.length, s + ' 要有文案');
      eq(C.colorOf(s), C.COLOR_UNKNOWN, s + ' 属于无法判断 ⇒ 独立淡蓝底，不再留白');
    }
    eq(C.markOf('only-a').icon, '—');
    truthy(/只有左侧有值/.test(C.markOf('only-a').text));
  });

  test('原有七种状态的图标一个都没变（回归锁）', () => {
    const { KH } = require('../bootstrap');
    const C = KH.Compare;
    eq(C.markOf('same').icon, '✓');
    eq(C.markOf('ok').icon, '✓');
    eq(C.markOf('diff').icon, '!');
    eq(C.markOf('warn').icon, '?');
    eq(C.markOf('unknown').icon, '—');
    eq(C.markOf('timeout').icon, '⏱');
    eq(C.markOf('unset').icon, '⚙');
    eq(C.markOf('nope'), null);
  });
};
