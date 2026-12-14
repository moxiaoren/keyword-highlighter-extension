/* ============================================================================
 * tests/specs/m12696.test.js · 2.0.19.25 · 用户 m12696 的五项修复
 * ----------------------------------------------------------------------------
 * ① 隐私政策校验：卡片那一格只有 94 字（摘要）时不再硬判「不一致」；
 * ② 电子版权认证证书：登记号别丢末位、别把「股份有限公司」当著作权人残片上屏；
 * ③ 计算机软件著作权登记证书：字母段 SRA 的 A 不许被搬成 4；
 * ④ 期限行：归到具体字段（termOf），多字段同名时合并成一行；
 * ⑤ 字段·修改界面：锚点「之前 / 之后 / 之间」要有可点的方向，而不是只支持之前。
 * ========================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
const map = (rows) => {
  const o = {};
  for (const r of rows) o[r.label] = r.value;
  return o;
};

module.exports = async function run() {
  const KH = H.loadKernel();
  const A = KH.OcrAuto;
  suite('用户 m12696 五项（2.0.19.25）');
  {
    await test('★ 登记号：字母段 SRA / SRD 原样保留，单字母 8 位流水号不裁', () => {
      const regOf = (label, code) => ((map(A.rowsFor({
        state: 'done', label: '计算机软件著作权登记证书',
        text: ['计算机软件著作权登记证书', '著作权人：辽宁省育小帮网络科技信息有限公司', label + '：' + code].join('\n')
      }))['登记号']) || '');
      eq(regOf('登记号', '2021SRA005403'), '2021SRA005403', '证书印的就是 SRA，A 不是 4');
      eq(regOf('登记号', '2026SRD0635345'), '2026SRD0635345', '三位字母也算');
      eq(regOf('认证号', '2024S40034739'), '2024S40034739', '单字母电子版权认证号 8 位流水号不许裁');
      eq(regOf('登记号', '2024SR02426747'), '2024SR0242674', '两位字母 + 多读一位 ⇒ 裁回 7 位');
    });

    await test('★ 图一电子版权认证证书：企业类型「股份有限公司」不许进表当著作权人', () => {
      const text = [
        '电子版权认证证书',
        'APP 软件名称：',
        '爱工帮服务',
        '企业名称：上海易屿辰智能科技股份有限公司',
        '企业类型：股份有限公司（非上市、自然人投资或控股）',
        '著作权人：上海易屿辰智能科技股份有限公司',
        '登记号：2024S40034739'
      ].join('\n');
      const rows = A.rowsFor({ state: 'done', label: 'APP电子版权证书', text });
      const owners = rows.filter((r) => r.label === '著作权人').map((r) => r.value);
      eq(owners.indexOf('股份有限公司'), -1, '企业类型那一格的残片不许当著作权人');
      truthy(owners.some((v) => v.indexOf('上海易屿辰智能科技股份有限公司') >= 0), '真正的公司全名要在');
      eq(map(rows)['登记号'], '2024S40034739', '登记号一位都不许少');
    });

    await test('★ 隐私弱正文：结论降级为「暂时判不了」，但仍挂「开」小标', () => {
      const src = read('src/features/important-note.js');
      /* 2.0.22.9：截断（truncated）也算「没抓全」，同一条规则一起降级 */
      truthy(src.indexOf('const truncated = !!(got && got.ok && got.truncated);') >= 0, '要认出「被截断」');
      truthy(src.indexOf('const bodyLen = flatLen(body);') >= 0, '要按归一后的正文字数判断是否抓全');
      truthy(src.indexOf('const weakBody = !v.ok && (truncated || !(got && got.ok) || bodyLen < 400);') >= 0,
        '正文是卡片摘要 / 没抓全 / 已被截断时不许判「不一致」');
      truthy(src.indexOf("'暂时判不了（正文只有 ' + bodyLen") >= 0, '结论要写清是暂时判不了');
      truthy(src.indexOf("setVerdictMark(tr, weakBody ? 'unknown'") >= 0, '徽标跟结论一致（未查明）');
      /* 关键回归：早期版本在这里 return，把小标一起吞了 —— 「开」还在，用户才知道是谁没找到。 */
      truthy(src.indexOf('flag.className = \'kh-policy-flag is-miss\';') >= 0, '缺项小标仍要渲染');
      falsy(src.indexOf('setCheckTip(tr, tip2);') >= 0, '不许再在降级分支里提前收工');
    });

    await test('★ 期限行：归到字段（termOf），同名多字段合并成一行', () => {
      const src = read('src/features/important-note.js');
      truthy(src.indexOf('row.termOf = want;') >= 0, '期限行要记住自己归哪个字段');
      truthy(src.indexOf('if (!row || !row.termOf) continue;') >= 0, '合并只碰期限行');
      truthy(src.indexOf("prev.value = pv ? (pv + ' / ' + rv) : rv;") >= 0,
        '同名期限值不同要并列，不许丢其中一段');
    });

    await test('★ 锚点方向：字段修改界面能选「之前 / 之后 / 之间」并写回三字段', () => {
      const js = read('src/ui/components/fields.js');
      truthy(js.indexOf("h('option', { value: 'after', text: '取它之后' })") >= 0, '要有「取它之后」');
      truthy(js.indexOf("h('option', { value: 'between', text: '取两者之间' })") >= 0, '要有「取两者之间」');
      truthy(js.indexOf("sp.anchorTo = (sp.anchor && am1 === 'between') ? at1 : '';") >= 0,
        '结束锚点要写进 spec.anchorTo');
      truthy(js.indexOf("sp.anchorMode = sp.anchor ? ((am1 === 'between' && !at1) ? 'before' : am1) : '';") >= 0,
        '方向要写进 spec.anchorMode；没填结束锚点退回「之前」');
      falsy(js.indexOf("else r.spec.anchorMode = 'before';") >= 0, '批量条不许再写死 before');
      truthy(js.indexOf('if (set && anchorMode.parentNode !== anchor.extra)') >= 0,
        '批量方向下拉只在选了「设为指定词」时才挂进 DOM（否则破坏「第一档都是不改」）');
    });
  }
};
