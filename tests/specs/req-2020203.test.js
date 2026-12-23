'use strict';
/* tests/specs/req-2020203.test.js — 【2.0.20.3】用户 m16794 的四条修复
 * ----------------------------------------------------------------------------
 * ① 深查要拿到主标题 / 包名 / 图标 / 开发者四件套再发送（副标题不算必需）：
 *    旧门槛只有 key，缺图标 / 包名 / 开发者也会入队 ⇒ 模型只能猜，用户看到反复发送。
 * ② 抓取字段与图片动态词的「取它之后 / 取两者之间」配完不保存：序列化端只写 ^anchor，
 *    方向在落盘那一刻就被改回「取它之前」（解析端一直认 >x 与 ^x>y）。
 * ③ 大图模式滚轮缩放时好时坏：deltaY / 100 在行模式下只有 0.01~0.03 档，视觉上等于没动。
 * ⑤ 图片动态词比对取不到著作权人 / 登记号：面板与卡片在 shadow root 里，
 *    兜底只扫 document 穿不透边界 ⇒ 基准为空，报「没取到值」。
 */
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const fs = require('fs');
const path = require('path');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const O = KH.ImgOcr;
  const F = KH.Fetch;
  const read = (rel) => fs.readFileSync(path.join(__dirname, '../../', rel), 'utf8');
  const noteSrc = read('src/features/important-note.js');
  const fldSrc = read('src/ui/components/fields.js');
  const imgSrc = read('src/features/img-ocr.js');

  suite('后缀方向保存（2.0.20.3 · 需求②）');

  test('★ 展示串再解析回来必须是同一个方向（after / between / before）', () => {
    const cases = [
      { it: { anchor: '开票日期', anchorMode: 'after' }, mode: 'after', to: '' },
      { it: { anchor: '甲方', anchorMode: 'between', anchorTo: '乙方' }, mode: 'between', to: '乙方' },
      { it: { anchor: '备注', anchorMode: 'before' }, mode: 'before', to: '' }
    ];
    for (let i = 0; i < cases.length; i += 1) {
      const spec = F.suffixTextOf(cases[i].it);
      const back = F.parseLabelSpec('字段名' + spec);
      eq(back.anchor, cases[i].it.anchor, '锚点丢了：' + spec);
      eq(back.anchorMode, cases[i].mode, '方向丢了：' + spec);
      eq(back.anchorTo || '', cases[i].to, '区间终点丢了：' + spec);
      eq(back.label, '字段名', '字段名被后缀吃掉：' + spec);
    }
  });

  test('★ 契约：编辑器序列化三态齐全，旧单行写法已不存在', () => {
    truthy(fldSrc.indexOf("if (it.anchorMode === 'after') s += '>' + it.anchor;") > 0, '缺 after 分支');
    truthy(fldSrc.indexOf("it.anchorMode === 'between' && it.anchorTo") > 0, '缺 between 分支');
    eq(fldSrc.indexOf("if (it.anchor) s += '^' + it.anchor;"), -1, '旧单行写法还在：方向会再被吃掉');
  });

  suite('深查四件套门槛（2.0.20.3 · 需求①）');

  test('★ 缺项既不入队也让徽标说明缺什么', () => {
    truthy(noteSrc.indexOf('const missNeed = [];') > 0);
    truthy(noteSrc.indexOf('const ready = !missNeed.length;') > 0);
    /* 【2.0.22.4】入队判定收进 riskShouldAutoSend（并多拦一条「缓存还没读完」），
     * 四件套的 ready 仍必须在判定参数里。 */
    truthy(/riskShouldAutoSend\(\{[^}]*ready: ready/.test(noteSrc), '入队点没加 ready');
    truthy(/riskShouldAutoSend\(\{[^}]*loading: this\._riskLoading/.test(noteSrc), '入队点没等缓存读完');
    eq(noteSrc.indexOf('!checking) this.riskEnqueue(key'), -1, '旧入队点还在：缺四件套也会发');
    truthy(noteSrc.indexOf('riskNeedTitle') > 0 && noteSrc.indexOf('riskNeedPkg') > 0, '缺包名提示');
    truthy(noteSrc.indexOf('riskNeedIcon') > 0 && noteSrc.indexOf('riskNeedDev') > 0, '缺图标/开发者提示');
    truthy(noteSrc.indexOf('flagTip.push(') > 0 && noteSrc.indexOf("flag.title = flagTip.join('\\n')") > 0, '徽标没按多行说明缺什么');
  });

  test('★ 副标题不算必需（只算四项）', () => {
    const head = noteSrc.indexOf('const missNeed = [];');
    const tail = noteSrc.indexOf('const ready = !missNeed.length;');
    truthy(head > 0 && tail > head, '缺项块找不到');
    const block = noteSrc.slice(head, tail);
    eq(block.indexOf('subtitle'), -1, '副标题被算进必需项了');
    eq((block.match(/missNeed\.push/g) || []).length, 4, '必需项数量不是 4');
  });

  suite('大图滚轮缩放（2.0.20.3 · 需求③）');

  test('★ deltaMode 归一 + 不足一档按一档走', () => {
    truthy(noteSrc.indexOf('if (e.deltaMode === 1) dy *= 16;') > 0, '缺行模式归一');
    truthy(noteSrc.indexOf('else if (e.deltaMode === 2) dy *= 100;') > 0, '缺页模式归一');
    truthy(noteSrc.indexOf('if (d > 0 && d < 1) d = 1;') > 0, '正向不足一档没抬成一档');
    truthy(noteSrc.indexOf('else if (d < 0 && d > -1) d = -1;') > 0, '反向不足一档没抬成一档');
    eq(noteSrc.indexOf('Math.min(2, e.deltaY / 100)'), -1, '旧直接除法还在');
  });

  suite('比对取提取内容（2.0.20.3 · 需求⑤）');

  const rule = { meta: { imgOcrNeed: '登记号#比、著作权人#比', imgOcrKeyword: '' } };
  const valsOf = (reqs, name) => {
    const one = (reqs || []).filter((r) => r && r.name === name)[0];
    return one ? (one.values || []) : [];
  };
  const mount = (html) => {
    const box = H.el('div', {}, []);
    box.innerHTML = html;
    return box;
  };
  const TBL = (label, value) => '<table class="kh-table-fetch"><tbody><tr>' +
    '<td class="kh-table-label">' + label + '</td><td>' + value + '</td></tr></tbody></table>';

  test('★ 卡片在 shadow root 里也能取到（面板根是候选之一）', () => {
    const det = mount('<table class="kh-table-fetch"><tbody>' +
      '<tr><td class="kh-table-label">著作权人</td><td>深圳市万象租科技有限公司</td></tr>' +
      '<tr><td class="kh-table-label">登记号</td><td>2026SR1068812</td></tr>' +
      '</tbody></table>');
    const old = KH.ImportantNote;
    KH.ImportantNote = { panel: { root: det } };
    try {
      const reqs = O.cmpReqs(rule, '', null, '');
      eq(valsOf(reqs, '著作权人')[0], '深圳市万象租科技有限公司');
      eq(valsOf(reqs, '登记号')[0], '2026SR1068812');
    } finally { KH.ImportantNote = old; }
  });

  test('★ 两个 root 里值不同时一个都不取（仍然只认唯一值）', () => {
    const doc = mount(TBL('登记号', '浙作登字-2024-A-0001'));
    document.body.appendChild(doc);
    const det = mount(TBL('登记号', '浙作登字-2024-A-0002'));
    const old = KH.ImportantNote;
    KH.ImportantNote = { panel: { root: det } };
    try {
      const reqs = O.cmpReqs({ meta: { imgOcrNeed: '登记号#比' } }, '', null, '');
      eq(valsOf(reqs, '登记号').length, 0);
    } finally {
      KH.ImportantNote = old;
      if (doc.parentNode) doc.parentNode.removeChild(doc);
    }
  });

  test('★ 没有 ImportantNote 入口时不崩，退回 document', () => {
    const box = mount(TBL('登记号', '浙作登字-2024-A-00099999'));
    document.body.appendChild(box);
    const old = KH.ImportantNote;
    KH.ImportantNote = undefined;
    try {
      const reqs = O.cmpReqs({ meta: { imgOcrNeed: '登记号#比' } }, '', null, '');
      eq(valsOf(reqs, '登记号')[0], '浙作登字-2024-A-00099999');
    } finally {
      KH.ImportantNote = old;
      if (box.parentNode) box.parentNode.removeChild(box);
    }
  });

  test('★ 契约：多个 root 去重收集，旧单 root 写法已不存在', () => {
    truthy(imgSrc.indexOf('const pushRoot = (r0) => {') > 0);
    truthy(imgSrc.indexOf('KH.ImportantNote && KH.ImportantNote.panel') > 0, '没接面板根');
    truthy(imgSrc.indexOf('for (let ri = 0; ri < roots.length; ri += 1)') > 0);
    eq(imgSrc.indexOf("const tables = root.querySelectorAll('table.kh-table-fetch');"), -1, '旧单 root 还在');
    truthy(imgSrc.indexOf('if (all.length === 1) return all;') > 0, '唯一值原则被删了');
  });
};
