/* tests/specs/ocr-auto.test.js — 证书 / 授权书自动抽取进表（2026-11-12 用户需求）
 * ----------------------------------------------------------------------------
 * 用户原话：「现在进表依靠著作权人、登记号、授权方、授权人之类的 OCR 命中结果，
 * 没有命中就不会进表。有没有办法实现针对性优化，自动识别对应内容，然后进表展示。」
 *
 * 本 spec 守的是**判据边界**，不是某一张证书的 OCR 逐字结果：
 *   · 认得出文档类型才抽（字段名 → 标题），普通截图一行都不许出；
 *   · 证书只出 著作权人 + 登记号；授权书只出 授权方/被授权方/应用名称/包名/授权期限；
 *   · `被授权方` 不能被 `授权方` 抢走；`登记号` 优先于 `证书号`；
 *   · 值的形状不对宁可少一行（包名不带点、登记号不是编号）。
 * ========================================================================= */
'use strict';

const H = require('../harness');
const fs = require('fs');
const path = require('path');
const { suite, test, eq, truthy } = H;

const CERT = [
  '中华人民共和国国家版权局',
  '计算机软件著作权登记证书',
  '证书号：软著登字第1234567号',
  '软件名称：智慧门店管理系统 V2.0',
  '著作权人：北京知行灵动科技有限公司',
  '登记号：2019SR0456789'
].join('\n');

const AUTH = [
  '计算机软件著作权登记证书授权书',
  '授权方（甲方）：北京知行灵动科技有限公司',
  '被授权方（乙方）：上海云启信息技术有限公司',
  '应用名称：云启助手',
  '包名：com.yunqi.helper',
  '授权期限：2024年1月1日至2026年12月31日'
].join('\n');

const map = (rows) => {
  const o = {};
  for (const r of rows) o[r.label] = r.value;
  return o;
};

module.exports = async function run() {
  const KH = H.loadKernel();
  const A = KH.OcrAuto;

  suite('2.0.10.1 · 证书/授权书自动抽取');

  await test('★ 登记证书：只自动出登记号（登记号优先于证书号），著作权人不再 OCR 提取', () => {
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', src: 'a.png', text: CERT });
    eq(rows.map((r) => r.label).join(','), '登记号', '只出登记号一行');
    const m = map(rows);
    eq(m['著作权人'], undefined, '著作权人改由官方核验回写，OCR 侧完全剔除');
    eq(m['登记号'], '2019SR0456789', '同一张证书上「证书号」在前，但用户点名的是登记号');
    eq(rows[0].doc, 'cert');
  });

  /* 【2.0.22.7 · 用户 m06644】电子版权认证证书样图：统一社会信用代码 91320191MAE7941B5X
   * 里的「2019 + MAE + 7941B5」曾被读成登记号 2019MAE794185（B 修成 8），
   * 而真正的认证号 2026SA0129087 在下半部、位置更靠后，被整条挤掉。 */
  await test('★ 统一社会信用代码不许被当成登记号（认证书：必须取到 2026SA0129087）', () => {
    const text = [
      '电子版权认证证书',
      '证书号：电子认证第R20260000129298号',
      'APP 软件名称： 临时工日结兼职',
      '统一社会信用代码： 91320191MAE7941B5X',
      '企业名称： 南京大耳狗科技有限公司',
      '著作权人： 南京大耳狗科技有限公司',
      '证书号： 软著认 000535982 号',
      '认证号：2026SA0129087',
      '认证日期： 2026 年 08 月 27 日'
    ].join('\n');
    const m = map(A.rowsFor({ state: 'done', label: '电子版权认证证书', src: 'a.png', text }));
    eq(m['登记号'], '2026SA0129087', '信用代码在前也不许抢；认证号才是登记号');
    truthy(m['登记号'].indexOf('MAE') < 0, '信用代码片段绝不许出现在登记号里');
    eq(m['著作权人'], undefined, '著作权人不再从 OCR 提取');
  });

  /* 【2026-11-17 用户第 3 条】除「计算机软件著作权登记证书」（含 APP 电子版权证书）与软著
   * 「登记事项变更或补充证明」外，授权书 / 备案核准 / 合作协议 / 营业执照 / 承诺函的自动进表
   * 全部退场，这些内容改由关键词配置表达。唯一例外：授权期限仍要自动进表。 */
  await test('★ 授权书模板已退场：配了 #期 才留「授权期限」，不再出授权方/被授权方/应用名称/包名', () => {
    const it = { state: 'done', label: '计算机软件著作权登记证书授权书', src: 'b.png', text: AUTH };
    eq(A.rowsFor(it).length, 0, '未配 #期 ⇒ 授权期限也不得自动进表');
    const rows = A.rowsFor(it, { allowTerm: true, termNames: ['授权期限'] });
    eq(rows.map((r) => r.label).join(','), '授权期限', '退场后只剩授权期限这一行');
    truthy((rows[0].value || '').indexOf('2024年1月1日') >= 0, '期限照旧认得出');
  });

  await test('★ 认不出文档类型 ⇒ 一行都不出（不许在普通截图里瞎猜）', () => {
    /* 2026-11-13：营业执照已升级为「认得出」的文档类型（抽企业名称），
     * 这条改用真正无信号的普通截图，守住「不许瞎猜」本意。 */
    const text = ['会议纪要', '时间：2024年1月1日', '地点：三楼会议室', '参会人：张三、李四'].join('\n');
    eq(A.rowsFor({ state: 'done', label: '会议纪要', src: 'd.png', text }).length, 0);
    eq(A.docOf({ label: '会议纪要', text }), '');
  });

  await test('★ 标签独占一行、值在下一行也能取到', () => {
    const text = ['计算机软件著作权登记证书', '著作权人', '北京知行灵动科技有限公司', '登记号', '2019SR0456789'].join('\n');
    const m = map(A.rowsFor({ state: 'done', label: '登记证书', src: 'e.png', text }));
    eq(m['著作权人'], undefined, '著作权人不进 OCR 自动行');
    eq(m['登记号'], '2019SR0456789');
  });

  await test('★ 字段名没有信号时，用 OCR 顶部标题认文档类型', () => {
    const text = ['APP电子版权证书', '著作权人：北京知行灵动科技有限公司', '登记号：2020SR0123456'].join('\n');
    eq(A.docOf({ label: '', text }), 'cert');
    const m = map(A.rowsFor({ state: 'done', label: '', src: 'f.png', text }));
    eq(m['著作权人'], undefined);
    eq(m['登记号'], '2020SR0123456');
  });

  await test('★ 授权书里的包名 / 被授权方不再自动进表', () => {
    const text = ['计算机软件著作权登记证书授权书', '被授权方：上海云启信息技术有限公司', '包名：com.yunqi.helper'].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '授权书', src: 'g.png', text });
    eq(rows.length, 0, '没有授权期限 ⇒ 一行都不出');
  });

  await test('★ 登记号/授权期限有形状兜底（标签被 OCR 认坏时仍能捞回）', () => {
    const regText = ['计算机软件著作权登记证书', '著作权人：北京知行灵动科技有限公司', '编号 2019SR0456789'].join('\n');
    eq(map(A.rowsFor({ state: 'done', label: '登记证书', src: 'h.png', text: regText }))['登记号'], '2019SR0456789');
    const termText = ['计算机软件著作权登记证书授权书', '授权有效期从 2024-01-01 至 2026-12-31'].join('\n');
    const termIt = { state: 'done', label: '授权书', src: 'i.png', text: termText };
    eq(A.rowsFor(termIt).length, 0, '未配 #期 ⇒ 形状兜底也不行');
    eq(map(A.rowsFor(termIt, { allowTerm: true, termNames: ['授权期限'] }))['授权期限'], '2024-01-01 至 2026-12-31');
  });

  await test('★ 登记号必须是编号形状：2026SA0112833 出，纯数字不出', () => {
    const mk = (v) => ['计算机软件著作权登记证书', '著作权人：北京知行灵动科技有限公司', '登记号：' + v].join('\n');
    const code = (v) => (map(A.rowsFor({ state: 'done', label: '登记证书', text: mk(v) }))['登记号'] || '');
    eq(code('2026SA0112833'), '2026SA0112833', '年份 + 两位字母 + 数字');
    eq(code('2019SR0456789'), '2019SR0456789');
    eq(code('软著登字第1234567号'), '软著登字第1234567号', '中文形仍认');
    eq(code('20260112833'), '', '纯数字不是登记号（用户点名的毛病）');
    eq(code('12345'), '', '太短不算');
    eq(code('北京知行灵动科技有限公司'), '', '公司名不是登记号');
  });

  /* 【2026-11-17 用户实测】同一种证书、同样的正文，却没有自动进表。
   * 真机截图前面常压着「中华人民共和国国家版权局」➕扫描件水印/编号等噪声行，
   * 标题被挤出「前 4 行」窗口后 docOf 认不出证书，整条自动抽取就不跑。
   * 现在窗口放到 6 行，并加了「前 12 行里有一行本身就是证书标题」的兜底。 */
  await test('★ 证书标题被水印噪声行挤到第 7 行也认得出，照样只出登记号', () => {
    const USER = [
      '扫描件 仅供核对',
      '中华人民共和国国家版权局',
      '防伪码 8F2A-9C31',
      '本页无正文',
      '第 1 页 共 1 页',
      'NO.07625320',
      '计算机软件著作权登记证书',
      '证书号： 软著登字第7140492号',
      '软件名称：舆情秘书系统',
      'V4.0',
      '著作权人：北京智慧星光信息技术有限公司',
      '开发完成日期： 2020年05月05日',
      '登 记 号： 2021SR0418265'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '', text: USER });
    eq(rows.map((r) => r.label).join(','), '登记号', '标题被压在噪声行下面也只抽登记号');
    const m = map(rows);
    eq(m['著作权人'], undefined, '著作权人不再由 OCR 提取');
    eq(m['登记号'], '2021SR0418265', '登记号取年号+字母+数字，不取证书号');
    /* 反向：标题根本没出现（只有水印与正文片段）⇒ 一行都不许出。 */
    const junk = ['扫描件', 'NO.07625320', '著作权人：北京智慧星光信息技术有限公司', '登记号：2021SR0418265'].join('\n');
    eq(A.rowsFor({ state: 'done', label: '', text: junk }).length, 0, '认不出文档类型就不许猜');
  });

  await test('★ APP 电子版权证书：只出登记号，不出著作权人与「限责任公司」「核验中心」残片', () => {
    /* 2026-11-17 用户报障：这张图的 OCR 把同一行读了两遍拼在一起
     * （芯聆启悦（南玲启悦（南京）网络科技有限公司：两个左括号一个右括号），
     * 全文兜底又把每行的公司片段收进来，进表多出 `限责任公司` `cn）核验中心` 两行。 */
    const text = [
      '电子版权链',
      'Electronic(lectronic Copyright Blockchain',
      '证书号：电子认证第R2026000010257)260000102579号',
      'APP 软件名称：',
      '简搭衣橱答衣櫥',
      'APP版本号：',
      'V1.0',
      '证书号： 软著认000510716号',
      '软件名称：简搭衣橱',
      '组织机构信息',
      '统一社会信用代码：91320115MAKF3320115MAKF3N9N1F',
      '企业名称：',
      '芯聆启悦（南玲启悦（南京）网络科技有限公司',
      '企业类型：',
      '有限责任公司',
      '著作 权人： 芯聆启悦（南京）网络科技有限公司',
      '企业注册地：江苏省南京市江宁区清水亭东路1286号春鸿海智创业园4层412-1（江宁开发区）',
      '成立日期：2026年05月226年05月20日',
      '软件著作权认证信息',
      '著作权人：',
      '芯聆启悦（南玲启悦（南京）网络科技有限公司',
      '登记号： 2026SA0103191',
      'cn）核验中心'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: 'APP电子版权证书', text });
    eq(rows.map(r => r.label).join(','), '登记号', '只出登记号一行');
    eq(rows[0].value, '2026SA0103191', '登记号照取');
    eq(rows.some(r => r.label === '著作权人'), false, '著作权人不再由 OCR 提取');
    eq(rows.some(r => /限责任公司|核验中心|^\(?cn/.test(r.value)), false, '不许出公司名残片或页面尾巴');
  });

  await test('★ APP 电子版权证书：编号叫「认证号」也照取，且只认「年号+字母+数字」形状', () => {
    const mk = (label, v) => ['APP电子版权证书', '著作权人：北京知行灵动科技有限公司', label + '：' + v].join('\n');
    const code = (label, v) => (map(A.rowsFor({ state: 'done', label: '', text: mk(label, v) }))['登记号'] || '');
    eq(code('认证号', '2023SR1234567'), '2023SR1234567', 'APP 证书上叫认证号，同样是编号');
    eq(code('认证编号', '2023SR1234567'), '2023SR1234567', '认证编号同一个意思');
    eq(code('登记号', '2026SR0635345'), '2026SR0635345', '软著 Registration 仍照旧');
    eq(code('证书号', '软著登字第17849626号'), '', '证书号不是登记号（用户点名的毛病）');
    eq(code('认证号', '2026011234567'), '', '纯数字不是编号');
    eq(code('认证号', '北京知行灵动科技有限公司'), '', '公司名不是编号');
    /* 形状放宽到「1–3 位字母 + 5–10 位数字」，但不许吃进超长/超短的串。 */
    eq(code('登记号', '2026S0635345'), '2026S0635345', '一位字母也算');
    eq(code('登记号', '2026SRD0635345'), '2026SRD0635345', '三位字母也算');
    eq(code('登记号', '2026SR06353'), '2026SR06353', '五位数字也算');
    eq(code('登记号', '2026SR063'), '', '四位数字太短，不是编号');
  });

  /* 【2026-11-18 用户样图】新式软著证书：数字位被 OCR 认成字母（0→O、1→I/l、5→S…），
   * 以及「登 记 号：」与号码分处两行。这两种都不该让登记号整条消失。 */
  await test('★ 数字位被认成字母时，归一后照样取出登记号（2026SR08464O4）', () => {
    const one = (text) => (map(A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', text }))['登记号'] || '');
    eq(one('计算机软件著作权登记证书\n著作权人：云南拓景信息技术有限公司\n登记号：2026SR08464O4'),
      '2026SR0846404', 'O 改回 0，卡片上给修好的号码');
    eq(one('计算机软件著作权登记证书\n著作权人：厦门安答迎风科技有限公司\n登记号：2O26SR1OO1O64'),
      '2026SR1001064', '年份与尾数都被认成 O 也能救回来');
    eq(one('计算机软件著作权登记证书\n登 记 号：\n2026SR08464O4'), '2026SR0846404', '号码在下一行也认');
  });
  /* 【2026-11-18 用户问题五】抓取字段名写成「…登记证书授权书」时，图片本身是证书，
   * 不能因为名字里有「授权书」就把登记号/著作权人丢光。 */
  await test('★ 字段名带「授权书」但正文是证书 ⇒ 仍按证书抽登记号与著作权人', () => {
    const text = '中华人民共和国国家版权局\n计算机软件著作权登记证书\n'
      + '软件名称：听栗英语APP V1.0\n著作权人：云南拓景信息技术有限公司\n登 记 号：2026SR0846404';
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书授权书', text });
    const m = map(rows);
    eq(m['登记号'], '2026SR0846404', '登记号要抽出来');
    eq(m['著作权人'], undefined, '著作权人不再从证书正文自动提取');
  });
  /* 【2026-11-18 用户口径】授权书挂在证书字段下也不许把「授权方」抽成著作权人。 */
  await test('★ 授权书正文挂在证书字段下 ⇒ 不抽著作权人 / 登记号；配了 #期 才留授权期限', () => {
    const auth = '计算机软件著作权\n授权书\n授权方：宣城星岑科技有限公司\n被授权方：安徽普类智能科技有限公司\n'
      + '授权方系《录音无损转文字》(登记号：\n2026SA0177412)作品的唯一合法人著作权方。\n授权期限：2026年11月4日至2029年11月4日';
    const it = { state: 'done', label: '计算机软件著作权登记证书', text: auth };
    eq(A.rowsFor(it).length, 0, '未配 #期 ⇒ 一行都不出');
    const m = map(A.rowsFor(it, { allowTerm: true, termNames: ['授权期限'] }));
    eq(m['著作权人'], undefined, '授权方不是著作权人');
    eq(m['登记号'], undefined, '授权书里的登记号只用于比对，不进表');
    eq(/^2026年11/.test(String(m['授权期限'] || '')), true, '授权期限仍照旧');
  });
  await test('★ 真授权书（正文没有证书标题）不会被当成证书', () => {
    const text = '计算机软件著作权\n授权书\n授权方：宣城星岑科技有限公司\n被授权方：安徽普类智能科技有限公司\n登记号：2026SA0177412';
    eq(A.docOf({ label: '计算机软件著作权登记证书授权书', text }), 'auth', '没有证书标题就仍按授权书');
  });
  await test('★ 归一不放水：纯数字、公司名、证书号仍然不是登记号', () => {
    const one = (text) => (map(A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', text }))['登记号'] || '');
    eq(one('著作权人：云南拓景信息技术有限公司\n登记号：2026011234567'), '', '纯数字不是编号');
    eq(one('著作权人：云南拓景信息技术有限公司\n证书号：软著登字第18060685号'), '', '证书号不是登记号');
    eq(one('著作权人：云南拓景信息技术有限公司\n登记号：OOOOSR08464O4'), '', '年份不是数字的不认');
  });

  /* 【2026-11-16 用户样图】两张真实软著证书的共同版式：四字标签**逐字拉开**
   * （`著 作 权 人：` / `登 记 号：`），而且证书号（软著登字第…号）排在登记号之前。
   * 用户口径：「可以参考这两个。格式一般都是这样的。有例外后面再补充。」 */
  await test('★ 真实软著版式：标签逐字带空格（登 记 号）也照取，著作权人不进 OCR 行', () => {
    const S1 = [
      '中华人民共和国国家版权局',
      '计算机软件著作权登记证书',
      '证书号：软著登字第11075721号',
      '软 件 名 称：小快云智慧安全管理系统APP',
      '[简称：小快云]',
      '1.0.0',
      '著 作 权 人：湖南小快智造电子科技有限公司',
      '开 发 完 成 日 期：2023年03月08日',
      '权 利 取 得 方 式：原始取得',
      '登 记 号：2023SR0488550',
      'No. 12564021'
    ].join('\n');
    const rows1 = A.rowsFor({ state: 'done', label: '', text: S1 });
    eq(rows1.map((r) => r.label).join(','), '登记号', '一张证书只出登记号一行');
    const m1 = map(rows1);
    eq(m1['著作权人'], undefined, '著作权人不再由 OCR 提取');
    eq(m1['登记号'], '2023SR0488550', '证书号在前，登记号不许被它顶掉');

    const S2 = [
      '中华人民共和国国家版权局',
      '计算机软件著作权登记证书',
      '证书号：软著登字第5334421号',
      '软件名称：P2生物安全实验室废水智能处理系统',
      'V1.0',
      '著作权人：深圳喜格实业有限公司',
      '开发完成日期：2020年02月04日',
      '登 记 号：2020SR0455725',
      'No. 05677359'
    ].join('\n');
    const m2 = map(A.rowsFor({ state: 'done', label: '', text: S2 }));
    eq(m2['著作权人'], undefined);
    eq(m2['登记号'], '2020SR0455725');
  });

  await test('★ 真实版权授权书样例：模板已退场，只留授权期限', () => {
    const SAMPLE = [
      '版权授权书',
      '致趣娱科技（深圳) 有限公司（被授权公司)：',
      '《包包源头》(以下简称“授权应用，软件著作权登记号：2022SR0727825)是我司自是我司白',
      '在授权期限内，贵司对授权应用享有非独家、不可转让、可分授权的、有限的权利。',
      '授权期限：2025年9月12日至2050年12月31 日'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书授权书', src: 'b.png', text: SAMPLE }, { allowTerm: true, termNames: ['授权期限'] });
    eq(rows.map((r) => r.label).join(','), '授权期限', '被授权方 / 授权方 / 应用名称都不再自动出');
    truthy((rows[0].value || '').indexOf('2025年9月12日') >= 0, '期限仍认得出');
  });

  await test('★ APP 备案核准模板已退场：主办单位 / 备案号 / 域名都不再自动进表', () => {
    const SAMPLE = [
      'APP备案核准通知书',
      '主办单位：北京知行灵动科技有限公司',
      '备案号：京ICP备2023012345号-6A',
      '应用名称：包包源头',
      '网站域名：app.baobaoyuantou.com',
      '服务内容：移动应用'
    ].join('\n');
    eq(A.docOf({ state: 'done', label: 'APP备案核准函', text: SAMPLE }), 'record', '类型仍认得');
    eq(A.rowsFor({ state: 'done', label: 'APP备案核准函', src: 'r.png', text: SAMPLE }).length, 0, '但不再自动进表');
  });

  await test('★ 合作协议模板已退场：授权方 / 应用 / 包名 / 合作内容都不再自动进表，只剩授权期限', () => {
    const SAMPLE = [
      '软件合作推广协议',
      '甲方（授权方）：北京知行灵动科技有限公司',
      '乙方（被授权方）：致趣娱科技（深圳）有限公司',
      '合作应用名称：包包源头',
      '包名：com.baobao.yt',
      '合作期限：2025年9月12日至2026年9月11日',
      '合作内容：在指定渠道推广并运营授权应用'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '软件合作推广协议', src: 'a.png', text: SAMPLE }, { allowTerm: true, termNames: ['授权期限'] });
    eq(rows.map((r) => r.label).join(','), '授权期限');
    truthy((rows[0].value || '').indexOf('2025年9月12日') >= 0);
  });

  /* 【2026-11-17 用户优化1】软著「登记事项变更或补充证明」：主体名在「著作权人姓名或名称」
   * 下面那条「变更后内容：」里，上面还有一条软件名称的「变更后内容」，不能拿错。 */
  await test('★ 软著变更证明：只取登记号，著作权人取「变更后内容」的提取已退场', () => {
    const text = [
      '中华人民共和国国家版权局',
      '计算机软件著作权登记事项变更或补充证明',
      '编号： 软著变补字第202627257号',
      '登记号：2022SR1484008',
      '变更或补充事项：',
      '软件名称',
      '变更后内容：选点到家按摩软件[简称：选点到家]V1.0',
      '著作权人姓名或名称',
      '变更后内容：安庆市选点到家网络科技有限公司',
      '注：此变更证明书同计算机软件著作权登记证书一并使用。'
    ].join('\n');
    const it = { state: 'done', label: '', src: 'a.png', text };
    eq(A.docOf(it), 'amend');
    const rows = A.rowsFor(it);
    eq(rows.map((r) => r.label).join(','), '登记号');
    const m = map(rows);
    eq(m['著作权人'], undefined, '变更证明的著作权人不再由 OCR 提取');
    eq(m['登记号'], '2022SR1484008');
  });

  await test('★ APP 电子版权认证证书：字段名写着证书也认得出，只出认证号，不出著作权人与企业名称', () => {
    const text = [
      '电子版权认证证书',
      '证书号：电子认证第R20260000153077号',
      '企业名称:长沙厚德乐群科技有限公司',
      '著作权人:长沙厚德乐群科技有限公司',
      '认证号：2026SA0151284'
    ].join('\n');
    const it = { state: 'done', label: 'APP电子版权认证证书', src: 'b.png', text };
    eq(A.docOf(it), 'cert', '「认证证书」不能把它判成营业执照类');
    const rows = A.rowsFor(it);
    eq(rows.map((r) => r.label).join(','), '登记号');
    eq(rows.length, 1, '只有登记号一行');
    eq(map(rows)['登记号'], '2026SA0151284');
  });

  await test('★ 条目没跑完 / 没文本 ⇒ 不抽', () => {
    eq(A.rowsFor({ state: 'pending', label: '登记证书', text: CERT }).length, 0);
    eq(A.rowsFor({ state: 'done', label: '登记证书', text: '' }).length, 0);
    eq(A.rowsFor(null).length, 0);
  });

  /* ==========================================================================
   * 2026-11-13 用户口径：不靠标签也要取到值
   *   「并不是一定要出现空格和冒号才能取到值……软著、app 版权的图片里必然会有类似
   *    2026SR0635345 这种固定形状的编号，就能直接定位；公司或者人名属于著作权人
   *    （也可能出现多个，存在转移关系 a 转给 b）。」
   * ========================================================================== */
  await test('★ 真实软著①：登记号被噪声粘住仍然取对，著作权人不进 OCR 行', () => {
    const T1 = [
      '中华人民共和国国家版权局',
      '计算机软件著作权登记证书',
      '证书号： 软著登字第17849626号',
      '软件名称：吉边购APP',
      '[简称：吉边购]',
      'V1.0',
      '著作权人吉林省边疆新电商科技有限公司',
      '权利取得方式：原始取得',
      '权利范围：全部权利',
      '登记号：2026SR0635345 6O Kcp o',
      '根据《计算机软件保护条例》和《计算机软件著作权登记办法》的',
      '规定，经中国版权保护中心审核，对以上事项予以登记。'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', text: T1 });
    const m = map(rows);
    eq(m['著作权人'], undefined, '著作权人不再由 OCR 提取');
    eq(m['登记号'], '2026SR0635345', '尾巴上的 OCR 噪声不影响；证书号不许顶上来');
    truthy(rows.every((r) => r.value !== '软著登字第17849626号'), '证书号不是登记号');
  });

  await test('★ 真实软著②：标签被读成「记 号」仍然取对，著作权人是人名也不再抽取', () => {
    const T2 = [
      '中华人民共和国国家版权局',
      '计算机软件著作权登记证书',
      '证书号： 软著登字第17846210号',
      '软件名称：装小恢装修系统',
      '著作权人：李天',
      '记 号： 2026SR0631929 C COOR'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', text: T2 });
    const m = map(rows);
    eq(m['著作权人'], undefined, '著作权人（含人名）不再由 OCR 提取');
    eq(m['登记号'], '2026SR0631929', '「登」被 OCR 吃掉也要按形状定位');
  });

  await test('★ 完全没有标签：固定形状编号能进表，公司名不再被当成著作权人抽取', () => {
    const text = [
      '计算机软件著作权登记证书',
      '北京知行灵动科技有限公司',
      '2026SR0635345'
    ].join('\n');
    const m = map(A.rowsFor({ state: 'done', label: '', text }));
    eq(m['著作权人'], undefined, '公司名不再由 OCR 猜成著作权人');
    eq(m['登记号'], '2026SR0635345');
  });

  await test('★ 多个著作权人 / 转移关系：OCR 不再抽任何著作权人行，只留登记号', () => {
    const text = [
      '计算机软件著作权登记证书',
      '著作权人：北京甲科技有限公司（转让给上海乙信息技术有限公司）',
      '登记号：2026SR0635345'
    ].join('\n');
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', text });
    eq(rows.map((r) => r.label).join(','), '登记号');
    eq(map(rows)['登记号'], '2026SR0635345');
  });

  /* 【2026-11-19 用户报障】惰性后缀把一家公司切成两个主体：`南京楷灿科技有限公司` + `杭州分公司`、
   * `鼎信数智技术集团` + `股份有限公司`，进表成了两行。相邻片段必须合并成同一个名字，括号里的分公司也要保留。 */
  await test('★ 著作权人相邻片段合并逻辑已退场：OCR 不再产出著作权人行', () => {
    const cert = (owner) => ['计算机软件著作权登记证书', '著作权人：' + owner, '登记号：2024SR0242674'].join('\n');
    const ownersOf = (owner) => A.rowsFor({ state: 'done', src: 'a.png', label: '计算机软件著作权登记证书', text: cert(owner) })
      .filter((r) => r.label === '著作权人').map((r) => r.value);
    eq(ownersOf('南京楷灿科技有限公司杭州分公司').length, 0);
    eq(ownersOf('鼎信数智技术集团股份有限公司').length, 0);
    eq(ownersOf('南京楷灿科技有限公司（杭州分公司）').length, 0);
  });

  /* 合并只在同一行内做：OCR 把公司名切成两行时，两行各算各的，不许拼成一家。 */
  await test('★ 跨行不合并（已退场）：分行的两个片段都不再产出著作权人行', () => {
    const text = ['计算机软件著作权登记证书', '著作权人：南京楷灿科技有限公司', '杭州分公司'].join('\n');
    const owners = A.rowsFor({ state: 'done', src: 'c.png', label: '计算机软件著作权登记证书', text })
      .filter((r) => r.label === '著作权人').map((r) => r.value);
    eq(owners.length, 0, '不再产出任何著作权人行');
  });
  /* 【2026-11-19 用户报障】证书上是 `2024SR0242674`，OCR 末尾多读一位（`2024SR02426747:`），
   * 自动进表跟着多一位。软著/认证登记号固定 7 位流水号，超出部分要裁掉。 */
  await test('★ 登记号尾巴多读一位：裁到 7 位流水号', () => {
    const text = ['计算机软件著作权登记证书', '登 记 号：2024SR02426747:'].join('\n');
    const rows = A.rowsFor({ state: 'done', src: 'b.png', label: '计算机软件著作权登记证书', text });
    const reg = rows.filter((r) => r.label === '登记号').map((r) => r.value);
    eq(reg[0], '2024SR0242674');
  });
  /* 【2026-11-19 用户补充】OCR 对登记号的破坏不止「末尾多一位」：
   * 年份读重（202424SR…）、流水号开头的 0 读成字母（2024SRO…）、数字位读成字母（2O26SR1OO1O64）。
   * 这些都要还原成同一条编号，而不是丢掉或原样进表。 */
  await test('★ 登记号各种 OCR 破坏形态都还原成同一条', () => {
    const regOf = (code) => A.rowsFor({
      state: 'done', src: 'd.png', label: '计算机软件著作权登记证书',
      text: ['计算机软件著作权登记证书', '登记 号：' + code].join('\n')
    }).filter((r) => r.label === '登记号').map((r) => r.value);
    eq(regOf('202424SR0242674').join('|'), '2024SR0242674', '年份读重');
    eq(regOf('2024SRO242674').join('|'), '2024SR0242674', '流水号开头的 0 读成 O');
    eq(regOf('2O24SR08464O4').join('|'), '2024SR0846404', '数字位读成字母');
    eq(regOf('2024SR0242674').join('|'), '2024SR0242674', '正常形态一个字符都不许改');
  });
  await test('★ 授权书无线索（甲方/乙方、A 授权 B、致：收件人）不再自动猜授权方与被授权方', () => {
    const t1 = ['授权书', '北京甲科技有限公司（以下简称“甲方”）同意授权上海乙信息技术有限公司（以下简称“乙方”）在指定渠道运营。'].join('\n');
    const t2 = ['授权书', '北京甲科技有限公司授权上海乙信息技术有限公司运营授权应用。', '包名：com.demo.app'].join('\n');
    const t3 = ['授权书', '致：上海乙信息技术有限公司', '北京甲科技有限公司（我司）特此授予贵司运营权。'].join('\n');
    for (const text of [t1, t2, t3]) {
      const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书授权书', text });
      eq(rows.length, 0, '模板退场后不再猜角色');
    }
  });

  /* 【2026-11-17 用户第 3 条】营业执照 / 资质证书 / 承诺函的自动进表也退场：
   * 主体名与平台名改由关键词配置表达，抽取层不再替用户猜。 */
  await test('★ 营业执照 / 资质证书模板已退场：不再自动抽企业名称', () => {
    const biz = [
      '营业执照',
      '统一社会信用代码 91110108MA01ABCD2X',
      '名称 北京知行灵动科技有限公司',
      '类型 有限责任公司(自然人投资或控股)',
      '法定代表人 张三',
      '住所 北京市海淀区中关村大街1号'
    ].join('\n');
    const it = { state: 'done', src: 'b.png', label: '营业执照', text: biz };
    eq(A.docOf(it), 'license', '类型仍认得');
    eq(A.rowsFor(it).length, 0, '但不再自动进表');
    const lic = ['增值电信业务经营许可证', '企业名称：上海乙信息技术有限公司', '许可证编号：B2-20230001', '有效期至：2028年12月31日'].join('\n');
    eq(A.rowsFor({ state: 'done', src: 'c.png', label: '增值电信业务经营许可证', text: lic }).length, 0);
  });

  await test('★ 承诺函模板已退场：承诺对象 / 承诺方不再自动进表', () => {
    const t1 = ['应用上架承诺函', '致：维沃移动通信有限公司', '我司承诺遵守平台规则，所提交材料真实有效。', '承诺方：北京甲科技有限公司'].join('\n');
    const t2 = ['应用上架承诺函', '承诺对象：华为技术有限公司', '承诺单位：北京甲科技有限公司'].join('\n');
    const t3 = ['应用上架承诺函', '本公司承诺遵守各应用平台的上架规范。'].join('\n');
    for (const text of [t1, t2, t3]) {
      eq(A.rowsFor({ state: 'done', src: 'e.png', label: '应用上架承诺函', text }).length, 0, '交给关键词配置');
    }
  });

  /* 【2026-11-19 用户需求三】有效期自动进表：
   * 「有效期为 N 年，自双方均盖章之日起生效」⇒ 盖章日起算；「到期无异议自动续约」⇒ 叠加；
   * 没写次数按 1 次（用户口径），写「次数不限」才写「长期」；日期读不到时不猜。 */
  await test('★ 有效期推算：盖章日 + N 年，双方盖章取较晚那天', () => {
    const text = [
      '合作授权协议',
      '本协议有效期为三年，自双方均盖章之日起生效。',
      '甲方盖章：2026年1月1日',
      '乙方盖章：2026年1月2日'
    ].join('\n');
    const it = { state: 'done', src: 't1.png', label: '合作授权协议', text };
    eq(A.rowsFor(it).length, 0, '未配 #期 ⇒ 期限推算值也不得进表');
    const rows = A.rowsFor(it, { allowTerm: true, termNames: ['授权期限'] });
    const term = rows.filter((r) => r.label === '授权期限');
    eq(term.length, 1, '要进表一行授权期限');
    eq(term[0].value, '2026-01-02 至 2029-01-02（有效期3年）');
    eq(A.termCalc('本协议有效期为一年，自双方均盖章之日起生效。'), '待补：盖章日期（有效期1年）', '读不到日期不许猜');
  });

  await test('★ 有效期推算：自动续约叠加 / 次数不限 / 显式区间不重复算', () => {
    const once = '协议有效期为一年，自双方均盖章之日起生效。若到期双方无异议，自动续约一年。\n盖章日期：2025年12月1日';
    eq(A.termCalc(once), '2025-12-01 至 2027-12-01（有效期1年，到期无异议自动续约1年×1次）', '没写次数按 1 次');
    const unlim = '本协议有效期一年，到期双方无异议自动续约，续约次数不限。\n签署日期：2025-03-01';
    eq(A.termCalc(unlim), '长期（自 2025-03-01 起，有效期1年，到期无异议自动续约）');
    eq(A.termCalc('有效期：2024年1月1日至2026年12月31日'), '', '显式区间交给原取值路径');
    eq(A.termCalc('完全无关的文本，没有任何期限。'), '');
  });

  await test('★ 有效期推算：写明「有效期至」时在终期上叠加续约', () => {
    eq(A.termCalc('本协议有效期至2025年12月1日，到期双方无异议自动续约一年。'),
      '2025-12-01 至 2026-12-01（到期无异议自动续约1年×1次）');
    eq(A.termCalc('有效期至2024年2月29日，到期无异议自动续约一年，最多续约2次。'),
      '2024-02-29 至 2026-02-28（到期无异议自动续约1年×2次）');
  });

  await test('★ 有效期推算：闰日夹取 / 月末夹取 / 天单位', () => {
    eq(A.termCalc('有效期为两年。\n盖章：2024年2月29日'), '2024-02-29 至 2026-02-28（有效期2年）', '闰日落到 2/28');
    eq(A.termCalc('本协议有效期为三个月，自签署之日起生效。签署日期：2025年1月31日'), '2025-01-31 至 2025-04-30（有效期3个月）');
    eq(A.termCalc('本协议有效期为九十天，盖章日期：2025年3月1日'), '2025-03-01 至 2025-05-30（有效期90天）');
  });

  await test('★ 集成契约：进表路径真的接了自动行，且脚本在 manifest 里', () => {
    const root = path.join(__dirname, '..', '..');
    const note = fs.readFileSync(path.join(root, 'src/features/important-note.js'), 'utf8');
    truthy(note.indexOf('KH.OcrAuto') >= 0, 'ocrExtraRows 要读 KH.OcrAuto');
    truthy(note.indexOf('autoApi.rowsFor(it, autoOpts)') >= 0, '逐条目抽行，并把当前关键词的期限开关传进抽取入口');
    truthy(note.indexOf("pushRow(ar.label, ar.value, ar.src, 'auto', ar.doc)") >= 0, '自动行要带 kind:auto 与文档细类');
    truthy(note.indexOf('if (!words.length && !autoOn) return [];') >= 0, '词表为空时不能提前返回');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    const js = (manifest.content_scripts[0] || {}).js || [];
    const iAuto = js.indexOf('src/features/ocr-auto.js');
    truthy(iAuto >= 0, 'manifest 要加载 ocr-auto.js');
    truthy(iAuto < js.indexOf('src/features/important-note.js'), '必须在 important-note 之前加载');
  });

  await test('★ 2.0.19.2 期限统一「至 yyyy-mm-dd」：取终期，长期/待补不硬塞日期（m02412 ⑥）', () => {
    eq(A.termEnd('2024-01-01 至 2026-12-31'), '至 2026-12-31', '区间取后一个');
    eq(A.termEnd('2026-01-02 至 2029-01-02（有效期3年）'), '至 2029-01-02', 'termCalc 的推算值也取终期');
    eq(A.termEnd('自2024年1月1日起至2027年12月31日止'), '至 2027-12-31', '中文年月日');
    eq(A.termEnd('长期（自 2025-03-01 起，有效期1年）'), '长期（自 2025-03-01 起，有效期1年）', '长期不许当成到期日');
    eq(A.termEnd('待补：盖章日期（有效期1年）'), '待补：盖章日期（有效期1年）', '待补原样');
    eq(A.termEnd('没有任何日期'), '没有任何日期', '读不到就原样');
    eq(A.termEnd(''), '');
  });

  await test('★ 2.0.19.7 期限行归属：按 字段名 / 默认名 / 别名 认，认不出才丢（m05263）', () => {
    const A2 = A;
    eq(typeof A2.termLabelFor, 'function', 'termLabelFor 必须挂出来（归属判据要能单测）');
    /* 没配 #期 ⇒ 一行都不收（2.0.19.6 的默认关不退回） */
    eq(A2.termLabelFor('授权期限', [], []), '', '没字段声明 ⇒ 丢');
    /* 字段就叫授权期限：默认名直接命中 */
    eq(A2.termLabelFor('授权期限', ['授权期限'], []), '授权期限', '字段名与默认名相同');
    /* ★ 用户报障那条：字段起名「有效期#期」，抽出来的行仍叫「授权期限」 */
    eq(A2.termLabelFor('授权期限', ['有效期'], []), '有效期', '★ 名字对不上也要收，并改成用户起的名字');
    eq(A2.termLabelFor('有效期', ['有效期'], []), '有效期', '标签本身就是字段名');
    /* 别名：证书里可能写作「合作期限」 */
    eq(A2.termLabelFor('合作期限', ['授权期限'], ['合作期限']), '合作期限', '#期=别名 要能认出来');
    eq(A2.termLabelFor('营业期限', ['授权期限'], ['合作期限']), '', '既不是默认名、也不在名单里 ⇒ 不收');
    /* 多个 #期 字段时不改名，避免两行同名 */
    eq(A2.termLabelFor('授权期限', ['授权期限', '合作期限'], []), '授权期限', '多字段保持默认名');
    eq(A2.termLabelFor('', ['有效期'], []), '', '空标签不收');
  });

  await test('★ 2.0.19.3 期限抓取是字段级（#期）：名单来自字段串，进表统一格式（m03229 ④）', () => {
    const root = path.join(__dirname, '..', '..');
    const note = fs.readFileSync(path.join(root, 'src/features/important-note.js'), 'utf8');
    truthy(note.indexOf('const TERM_RE = /期限|有效期|到期日|到期时间|到期日期|授权期|起止日期/;') >= 0, '期限行按标签识别');
    truthy(note.indexOf('const termSpecs = [];') >= 0, '★ 名单来自字段串，不再来自关键词级开关');
    truthy(note.indexOf('const termFieldPolicy = (it) =>') >= 0, '★ #期 按图片字段单独裁决，不再一个字段配置全关键词放行');
    truthy(note.indexOf('if (!sp6 || !sp6.term) continue;') >= 0, '只有写了 #期 的字段才进名单');
    truthy(note.indexOf('aliases: (sp6.termLabels || [])') >= 0, '别名跟着字段走');
    truthy(note.indexOf('if (!want) { out.splice(i, 1); continue; }') >= 0,
      '★ 归属判据给空 ⇒ 一行期限都不收（2.0.19.6 用户 m04768：没配置就不该有）');
    truthy(note.indexOf('row.value = KH.OcrAuto.termEnd(row.value);') >= 0, '进表前统一格式');
    const map = fs.readFileSync(path.join(root, 'src/ui/fieldmap.js'), 'utf8');
    truthy(map.indexOf("key: 'autoTerm'") < 0 && map.indexOf("key: 'autoTermLabels'") < 0,
      '★ 关键词级两个控件已删除（改到字段的「修改」弹窗里）');
    const cfg = fs.readFileSync(path.join(root, 'src/core/config.js'), 'utf8');
    truthy(cfg.indexOf('o.autoTerm') < 0, '读路径不再归一 autoTerm');
    const store = fs.readFileSync(path.join(root, 'src/platform/storage.js'), 'utf8');
    truthy(store.indexOf('autoTerm:') < 0, '写路径不再落 autoTerm');
    const comp = fs.readFileSync(path.join(root, 'src/core/compiler.js'), 'utf8');
    truthy(comp.indexOf('autoTerm') < 0, 'meta 里不再有 autoTerm');
  });

  await test('★ 期限在抽取入口即受 #期 控制：不传选项 / 显式关闭 / 只开 allowTerm 都不产出，必须给已配置的字段名', () => {
    const unknown = { state: 'done', label: '授权文件', src: 'u.png', text: '授权期限：2024年1月1日至2026年12月31日' };
    eq(A.rowsFor(unknown).length, 0, '不传选项的 raw 调用（OCR 命中 / 右键候选 / 公证基准）默认不产出期限');
    eq(A.rowsFor(unknown, { allowTerm: false }).length, 0, '明确关闭后，即使认不出文档类型也不产出期限');
    eq(A.rowsFor({ state: 'done', label: '授权书', src: 'a.png', text: AUTH }, { allowTerm: false }).length, 0, '已识别的授权书同样不产出任何授权元信息');
    eq(A.rowsFor(unknown, { allowTerm: true }).length, 0, '只开 allowTerm 却没有字段名（没配 #期）⇒ 仍不产出');
    eq(A.rowsFor(unknown, { allowTerm: true, termNames: [] }).length, 0, '字段名单为空 ⇒ 不产出');
    eq(A.rowsFor({ state: 'done', label: '授权书', src: 'a.png', text: AUTH }, { allowTerm: true, termNames: ['授权期限'] }).map((r) => r.label).join(','), '授权期限', '配了 #期 且传入字段名才产出期限');
  });

  await test('★ T-03 真实模型黄金输入：APP 证书 → 只出认证号，不出著作权人（不捏造 OCR 文本）', () => {
    const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'ocr-real-ocr-app.json'), 'utf8'));
    eq(real.engine, 'ppocr', '黄金输入来自真实 PP-OCR 回执');
    truthy(real.lineList.length >= 30, '真实回执保留逐行识别与坐标');
    eq(real.lineList.map((l) => l.t).join('\n'), real.text, 'lineList 与原样 text 对得上');
    const rows = A.rowsFor({ state: 'done', label: 'APP 电子版权认证证书', src: 'app.png', text: real.text, lineList: real.lineList }, { allowTerm: true, termNames: ['授权期限'] });
    eq(map(rows)['著作权人'], undefined, '著作权人不从 OCR 提取，改由官方核验回写');
    eq(map(rows)['登记号'], '2026SA0129087', '认证号别被证书号/软著号抢走');
    eq(rows.map((r) => r.label).join(','), '登记号', '普通证书只出登记号这一个结构化字段');
  });

  await test('★ T-03 真实模型黄金输入：软著证书 → 只出登记号，不出著作权人（不依赖伪造回执）', () => {
    const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'ocr-real-ocr-soft.json'), 'utf8'));
    eq(real.engine, 'ppocr', '黄金输入来自真实 PP-OCR 回执');
    truthy(real.lineList.length >= 15, '真实回执保留逐行识别与坐标');
    eq(real.lineList.map((l) => l.t).join('\n'), real.text, 'lineList 与原样 text 对得上');
    const rows = A.rowsFor({ state: 'done', label: '计算机软件著作权登记证书', src: 'soft.png', text: real.text, lineList: real.lineList }, { allowTerm: true, termNames: ['授权期限'] });
    eq(map(rows)['著作权人'], undefined, '著作权人不从 OCR 提取');
    eq(map(rows)['登记号'], '2025SR1291477');
    eq(rows.map((r) => r.label).join(','), '登记号', '软著证书只出登记号');
  });

  await test('★ T-03 真实模型黄金输入：授权书期限受 #期 入口控制并统一成「至 yyyy-mm-dd」', () => {
    const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'ocr-real-ocr-auth.json'), 'utf8'));
    eq(real.engine, 'ppocr', '黄金输入来自真实 PP-OCR 回执');
    truthy(real.lineList.length >= 20, '真实回执保留逐行识别与坐标');
    eq(real.lineList.map((l) => l.t).join('\n'), real.text, 'lineList 与原样 text 对得上');
    const it = { state: 'done', label: '授权书', src: 'auth.png', text: real.text, lineList: real.lineList };
    const on = A.rowsFor(it, { allowTerm: true, termNames: ['授权期限'] });
    eq(on.length, 1, '开启后才产出期限');
    eq(on[0].label, '授权期限');
    eq(A.termEnd(on[0].value), '至 2028-08-31', '真实授权书终期统一格式');
    eq(on[0].doc, 'auth');
    eq(A.rowsFor(it).length, 0, '未配置 #期（默认调用）：真实回执也不能自动抓期限');
    eq(A.rowsFor(it, { allowTerm: true }).length, 0, '未传已配置字段名同样不抓期限');
    eq(A.rowsFor(it, { allowTerm: false, termNames: ['授权期限'] }).length, 0, '显式关闭优先');
  });

  await test('★ T-03 消息装置只对登记过的后台请求给回执，未知/拼错类型直接失败', () => {
    const before = (global.__OCR_SENT__ || []).length;
    let boom = '';
    try { chrome.runtime.sendMessage({ type: 'kh:ocr:unknown', src: 'x.png' }); } catch (e) { boom = String(e.message || e); }
    truthy(/未登记的 content→background 消息类型/.test(boom), '未知消息必须抛错而不是伪装成功：' + boom);
    eq((global.__OCR_SENT__ || []).length, before, '被拒绝的请求不进入已发送记录');
    let ok = null, cbReply = null;
    try { ok = chrome.runtime.sendMessage({ type: KH.MSG.OCR_IMAGE, src: 'x.png' }, (res) => { cbReply = res; }); } catch (e) { ok = 'unexpected:' + e.message; }
    truthy(ok === 'r' + (before + 1) && cbReply && cbReply.requestId === ok, '已登记的真实类型仍按真机形状回 requestId：' + JSON.stringify({ ok, cbReply }));
    eq((global.__OCR_SENT__ || []).length, before + 1, '合法请求正常记录一次');
  });
};
