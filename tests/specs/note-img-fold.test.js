/* tests/specs/note-img-fold.test.js — 图在面板里的落点（2.0.2.7 m00292 → 2.0.2.15 m00001）
 * ----------------------------------------------------------------------------
 * 2.0.2.15 用户原话（m00001 ② + m00168）："既然右键 ocr 也出现在重要笔记版主模块，而且右键 ocr
 * 后立刻展示了。那图片 ocr 分区可以彻底删除了。"
 *
 * 于是这里钉的不再是"折进卡片、别的照旧画一行"，而是**只有两个图片显示面**：
 *   ① 卡片里抓到的图 —— 命中时铺红框 + title 说出命中的词（`applyImgMarks`）；
 *   ② 右键识别的图 —— 主模块顶部那张一行两格的「截图」卡（`ctxCard`，受理即出现）；
 * 外加灯箱「识别出的文字」栏的命中高亮（`paintHits`）。
 * 底部那个「🖼 图片」分区连同它的方法/状态/样式/CSS 一起删了 —— 下面第一条就是"它真的没了"的契约。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  suite('important-note · 图只有两个显示面（2.0.2.15 删掉图片分区）');

  /** 面板是单例字面量：原型继承造"影子面板"，只改自己的字段（同 important-note.test.js 手法） */
  const shadowPanel = () => Object.create(KH.ImportantNote.panel);

  /** 卡片正文：`renderItems` 把抓取字段生成的表格插进 `.khin-item-note`，图就在表格单元格里 */
  function bodyWithImgs(srcs) {
    const body = H.el('div');
    for (const s of srcs) {
      const im = H.el('img');
      im.setAttribute('src', s);           // 垫片没有网络：src 就是属性，`im.src` 读回同一个值
      const td = H.el('td');
      td.appendChild(im);
      body.appendChild(td);
    }
    return body;
  }

  /* ==========================================================================
   * ⓪ 契约：图片分区真的删净了（不是只藏起来）
   * ========================================================================== */


  /* ==========================================================================
   * ① 卡片里的图：命中铺红框、title 说出命中的词
   * ========================================================================== */

  /* 【2.0.15 · 问题③】用户口径：比对「一致」只是**这一项**忽略，不是整张图都忽略 ——
   * 图同时还命中别的词（图片命中/动态词）时该红框照样红；「不一致」恒红框（哪怕没命中词）。 */
  await test('★ 勾了比对的图：一致只忽略比对项，别的命中照旧红；不一致恒红', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/same-hit.png', 'https://ex.com/same-only.png', 'https://ex.com/diff.png']);
    const need = (ok) => ({ name: '登记号', kind: 'need', ok: ok, values: 1 });
    p.imgItems = [
      { key: 'r|sh', src: 'https://ex.com/same-hit.png', state: 'done', text: 't',
        matched: [{ text: '交友' }],
        cmp: { state: 'same', items: [need(true)], missing: [] } },
      { key: 'r|so', src: 'https://ex.com/same-only.png', state: 'done', text: 't',
        matched: [],
        cmp: { state: 'same', items: [need(true)], missing: [] } },
      { key: 'r|d', src: 'https://ex.com/diff.png', state: 'done', text: 't',
        matched: [],
        cmp: { state: 'diff', items: [need(false)], missing: ['登记号'] } }
    ];
    p.applyImgMarks();
    const ims = p.bodyEl.querySelectorAll('img');
    eq(ims[0].classList.contains('khin-imghit'), true,
      '★ 比对一致但还命中动态词 ⇒ 仍要红框（一致只忽略比对这一项，不是整张图）');
    eq(ims[1].classList.contains('khin-imghit'), false, '比对一致且没有别的命中 ⇒ 不铺红框');
    eq(ims[1].classList.contains('khin-imgmiss'), true, '⇒ 按无命中铺绿框');
    eq(ims[2].classList.contains('khin-imghit'), true, '★ 比对不一致 ⇒ 恒红框');
  });

  await test('★ 命中的图铺红框并说出命中了哪个词；无比对又没命中的铺中性灰且说清为什么没中', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/a.png', 'https://ex.com/b.png']);
    p.imgItems = [
      { key: 'r|a', src: 'https://ex.com/a.png', state: 'done', text: 't',
        matched: [{ text: '交友' }, { text: '供应商' }] },
      { key: 'r|b', src: 'https://ex.com/b.png', state: 'done', text: 't', matched: [] }
    ];
    p.applyImgMarks();
    const ims = p.bodyEl.querySelectorAll('img');
    eq(ims.length, 2, '装置：卡片里两张图');
    eq(ims[0].classList.contains('khin-imghit'), true, '命中的图铺红框');
    truthy(String(ims[0].title).indexOf('交友') >= 0 && String(ims[0].title).indexOf('供应商') >= 0,
      'title 把命中的词说全');
    eq(ims[1].classList.contains('khin-imghit'), false, '没命中的图不铺红框');
    /* 【2.0.23.33 · 用户口径】绿只留给「比对成功且未命中」；这张图没配 #比 比对，
     * 未命中只是没有风险信号，不许判安全 ⇒ 中性灰实线（与识别失败的灰虚线不同）。 */
    eq(ims[1].classList.contains('khin-imgneutral'), true, '没配比对且没命中的图铺中性灰实线');
    eq(ims[1].classList.contains('khin-imgmiss'), false, '无比对时未命中不许借绿框（绿框=比对成功且未命中）');
    truthy(String(ims[1].title).indexOf('未命中') >= 0, 'title 要说出「已识别，未命中」：' + ims[1].title);

    /* 标记是每轮重建的，不是叠上去的：这一轮没命中了，红框要摘掉 */
    p.imgItems = [{ key: 'r|a', src: 'https://ex.com/a.png', state: 'done', text: 't', matched: [] }];
    p.applyImgMarks();
    eq(ims[0].classList.contains('khin-imghit'), false, '这一轮没命中 ⇒ 红框摘掉');
    eq(ims[0].classList.contains('khin-imgneutral'), true, '⇒ 换成中性灰');
    eq(ims[0].classList.contains('khin-imgmiss'), false, '⇒ 不能留着/换成绿框');
  });

  /* 【2.0.23.34 · 用户 m01719】悬停描述优化：未命中不再逐条列举哪些词/字段/动态值没命中
   * （图片固定词、图片动态词往往很多，全摆出来又长又无意义），只说「已识别，未命中」。 */
  await test('★ 2.0.23.34 有字但未命中：悬停只说「已识别，未命中」，不罗列命中词/字数', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/cert.png']);
    const text = '计算机软件著作权登记证书\n著作权人：南京石诚星桥科技有限公司\n登记号：2024SR0242674';
    p.imgItems = [{ key: 'r|cert', src: 'https://ex.com/cert.png', state: 'done', text: text, matched: [],
      keyword: '登记号#表|著作权人#表' }];
    p.applyImgMarks();
    const im = p.bodyEl.querySelectorAll('img')[0];
    eq(im.classList.contains('khin-imgneutral'), true, '没配比对又没命中 = 中性灰（不判安全）');
    const tip = String(im.title);
    truthy(tip.indexOf('未命中') >= 0, '先说要「未命中」：' + tip);
    eq(tip, '已识别，未命中', '未命中悬停只保留结论，不再附命中词/字数：' + tip);
    truthy(tip.indexOf('登记号') < 0 && tip.indexOf('著作权人') < 0, '不许把配置的命中词或字段名摊进悬停：' + tip);
    truthy(tip.indexOf('识别到') < 0, '不许附识别字数：' + tip);
    truthy(tip.indexOf('没识别出文字') < 0, '有字就不许说「没识别出文字」');
  });

  /* 【2.0.23.33】蓝=识别中、红=命中、绿=比对成功且未命中、中性灰实线=未配比对且未命中、灰虚线=识别失败 */
  await test('★ 边框状态：识别中蓝、命中红、无比对未命中中性灰、识别失败灰虚线（不借绿框）', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/p.png', 'https://ex.com/f.png', 'https://ex.com/h.png']);
    p.imgItems = [
      { key: 'r|p', src: 'https://ex.com/p.png', state: 'pending', text: '', matched: [] },
      { key: 'r|f', src: 'https://ex.com/f.png', state: 'fail', text: '', matched: [] },
      { key: 'r|h', src: 'https://ex.com/h.png', state: 'done', text: 't', matched: [{ text: 'x' }] }
    ];
    p.applyImgMarks();
    const ims = p.bodyEl.querySelectorAll('img');
    eq(ims[0].classList.contains('khin-imgbusy'), true, '识别中 = 蓝框');
    eq(ims[0].classList.contains('khin-imgmiss'), false, '识别中不许提前判绿');
    eq(ims[1].classList.contains('khin-imgfail'), true, '失败归灰虚线框（用户口径：失败不许标绿）');
    eq(ims[1].classList.contains('khin-imgmiss'), false, '失败不能借绿框（绿框=读完了词不在图上）');
    truthy(String(ims[1].title).indexOf('失败') >= 0, '失败原因挂 title：' + ims[1].title);
    eq(ims[2].classList.contains('khin-imghit'), true, '命中 = 红框');

    /* 同一张图多条条目：识别中压不过已完成（否则结果回来了还一直蓝） */
    p.imgItems = [
      { key: 'r1|h', src: 'https://ex.com/h.png', state: 'pending', text: '', matched: [] },
      { key: 'r2|h', src: 'https://ex.com/h.png', state: 'done', text: 't', matched: [] }
    ];
    p.applyImgMarks();
    eq(ims[2].classList.contains('khin-imgbusy'), false, 'done 压过 pending（结果回来就别再显示识别中）');
    eq(ims[2].classList.contains('khin-imgneutral'), true);
    eq(ims[2].classList.contains('khin-imgmiss'), false);
  });

  await test('★ 2.0.23.34 未命中不向悬停倾倒动态值/字段名；只有没识别出文字才补一句非词表诊断', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/1.png', 'https://ex.com/2.png', 'https://ex.com/3.png']);
    p.imgItems = [
      { key: 'r|1', src: 'https://ex.com/1.png', state: 'done', text: '整个公司名被折成两行',
        matched: [], needMissingValues: ['徐州启明星教育科技有限公司', '第二个没找到的值', '第三个没找到的值'] },
      { key: 'r|2', src: 'https://ex.com/2.png', state: 'done', text: 't',
        matched: [], needMissing: ['著作权人', '登记号', '开发完成日期'] },
      { key: 'r|3', src: 'https://ex.com/3.png', state: 'done', text: '   ', matched: [] }
    ];
    p.applyImgMarks();
    const t = p.bodyEl.querySelectorAll('img').map((im) => String(im.title || ''));
    eq(t[0], '已识别，未命中', '★ 动态值没找到也不罗列值（哪怕很多个）：' + t[0]);
    eq(t[1], '已识别，未命中', '★ 点名字段没取到值也不罗列字段名：' + t[1]);
    eq(t[2], '已识别，未命中（没识别出文字）', '★ 图里没字才短补一句诊断：' + t[2]);
  });

  /* 【2.0.23.34 · 用户 m01719】「比对不用修改，不管是否比对成功都描述」：
   * 收短只作用于未命中后的词表解释，比对结论行（一致/不一致）保持原样并仍排在命中结论之前。 */
  await test('★ 2.0.23.34 比对一致/不一致都照常描述，未命中只跟在后面说「已识别，未命中」', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/same.png', 'https://ex.com/diff.png']);
    p.imgItems = [
      { key: 'r|s', src: 'https://ex.com/same.png', state: 'done', text: '整个公司名被折成两行', matched: [],
        needMissingValues: ['很长的动态值一', '很长的动态值二'],
        cmp: { state: 'same', items: [{ name: '著作权人', kind: 'need', ok: true, values: 1, tried: ['A公司'] }], missing: [] } },
      { key: 'r|d', src: 'https://ex.com/diff.png', state: 'done', text: 't', matched: [],
        needMissingValues: ['很长的动态值一', '很长的动态值二'],
        cmp: { state: 'diff', missing: ['登记号'], items: [{ name: '登记号', kind: 'need', ok: false, values: 1, tried: ['2026SR0000001'] }] } }
    ];
    p.applyImgMarks();
    const t = p.bodyEl.querySelectorAll('img').map((im) => String(im.title || ''));
    eq(t[0], '比对一致：「A公司」都在图上\n已识别，未命中', '比对成功照常描述，未命中不附长词表：' + t[0]);
    eq(t[1], '比对不一致：图上没有「2026SR0000001」\n已识别，未命中', '比对失败照常描述，未命中不附长词表：' + t[1]);
  });

  await test('★ 2.0.23.34 动态词未命中只给简短核对来源，不列未命中的值；纯固定词仍不占位', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/d1.png', 'https://ex.com/d2.png', 'https://ex.com/d3.png', 'https://ex.com/d4.png']);
    p.imgItems = [
      { key: 'r|d1', src: 'https://ex.com/d1.png', state: 'done', text: '承诺函正文', matched: [],
        label: '承诺函', need: ['某科技有限公司', '另一家公司'], needWant: ['开发者'], needMissingValues: ['某科技有限公司', '另一家公司'] },
      { key: 'r|d2', src: 'https://ex.com/d2.png', state: 'done', text: '承诺函正文', matched: [],
        label: '承诺函', need: ['某科技有限公司'], needWant: ['开发者'],
        cmp: { state: 'same', items: [{ name: '著作权人', kind: 'need', ok: true, values: 1, tried: ['A公司'] }], missing: [] } },
      { key: 'r|d3', src: 'https://ex.com/d3.png', state: 'done', text: '', matched: [],
        label: '承诺函', need: ['某科技有限公司'], needWant: ['开发者'], needMissingValues: ['某科技有限公司'] },
      { key: 'r|d4', src: 'https://ex.com/d4.png', state: 'done', text: '承诺函正文', matched: [],
        label: '承诺函', need: ['某科技有限公司'], needWant: ['开发者', '著作权人', '软件名称', '版本号'] }
    ];
    p.applyImgMarks();
    const t = p.bodyEl.querySelectorAll('img').map((im) => String(im.title || ''));
    eq(t[0], '已识别，未命中（已核对：开发者 → 承诺函）', '★ 动态词未命中要保留短来源，且不罗列多个未命中的值：' + t[0]);
    truthy(t[0].indexOf('某科技有限公司') < 0 && t[0].indexOf('另一家公司') < 0, '不许回显未命中的动态值：' + t[0]);
    eq(t[1], '比对一致：「A公司」都在图上\n已识别，未命中（已核对：开发者 → 承诺函）', '比对行保持原样，短来源只跟在未命中后面：' + t[1]);
    eq(t[2], '已识别，未命中（没识别出文字）', '没识别出文字时先保留非词表诊断，不声称已核对：' + t[2]);
    eq(t[3], '已识别，未命中（已核对：开发者、著作权人、软件名称 等4个字段 → 承诺函）', '来源字段很多时只截前三个并报个数：' + t[3]);
  });

  await test('★ 同一张图多条条目（不同关键词）⇒ 取有命中的那条', () => {
    const p = shadowPanel();
    p.bodyEl = bodyWithImgs(['https://ex.com/a.png']);
    p.imgItems = [
      { key: 'r1|a', src: 'https://ex.com/a.png', state: 'done', text: 't', matched: [] },
      { key: 'r2|a', src: 'https://ex.com/a.png', state: 'done', text: 't', matched: [{ text: '厂商' }] }
    ];
    p.applyImgMarks();
    const im = p.bodyEl.querySelectorAll('img')[0];
    eq(im.classList.contains('khin-imghit'), true, '先来的没命中、后来的命中 ⇒ 仍要铺红框');
    truthy(String(im.title).indexOf('厂商') >= 0, 'title 说的是命中那条的词');
  });

  await test('没有 bodyEl（面板还没造壳）⇒ 不抛也不画', () => {
    const p = shadowPanel();
    p.imgItems = [{ src: 'https://ex.com/a.png', key: 'r|a', matched: [{ text: 'x' }] }];
    p.applyImgMarks();          // 不该抛
    eq(1, 1);
  });

  /* ==========================================================================
   * ② 灯箱「识别出的文字」栏：把命中词标出来
   * ========================================================================== */

  const paint = KH.ImportantNote.paintHits;

  await test('★ 命中处插 mark，原文一字不动', () => {
    eq(typeof paint, 'function', '纯函数已导出（灯箱整条链路在垫片里跑不起来）');
    const el = H.el('div');
    paint(el, '甲。一对一乙。', ['一对一']);
    eq(el.querySelectorAll('mark.kh-lb-hit').length, 1, '命中处一个 mark');
    eq(el.querySelector('mark.kh-lb-hit').textContent, '一对一');
    eq(el.textContent, '甲。一对一乙。', '标出来不等于改内容');
  });

  await test('★ 同一位置命中多个词取最长的（短词不许把长词切碎）', () => {
    const el = H.el('div');
    paint(el, '一对一', ['一', '一对一']);
    eq(el.querySelectorAll('mark.kh-lb-hit').length, 1, '只标一次');
    eq(el.querySelector('mark.kh-lb-hit').textContent, '一对一', '取最长的那个词');
  });

  await test('★ 高亮不区分大小写：比对用词与原文大小写不同也要标出来，原文大小写不改', () => {
    const el = H.el('div');
    paint(el, 'Software: MyAppName v2', ['myappname']);
    eq(el.querySelectorAll('mark.kh-lb-hit').length, 1, '大小写不同也算命中');
    eq(el.querySelector('mark.kh-lb-hit').textContent, 'MyAppName', '标出来的是原文那一段');
    eq(el.textContent, 'Software: MyAppName v2', '原文内容一个字不动');
    const b = H.el('div');
    paint(b, 'ACME 科技有限公司', ['acme 科技有限公司']);
    eq(b.querySelectorAll('mark.kh-lb-hit').length, 1, '多字符大小写混排整段命中');
    eq(b.querySelector('mark.kh-lb-hit').textContent, 'ACME 科技有限公司');
  });

  await test('★ 高亮与 TextNorm 同口径：全角/OCR 插空白/零宽的同一词也标回原文区间', () => {
    const a = H.el('div');
    paint(a, '开发者为 甲 方 科 技 有 限 公 司（盖章）', ['甲方科技有限公司']);
    eq(a.querySelectorAll('mark.kh-lb-hit').length, 1, 'OCR 字距插空白仍能标出来');
    eq(a.querySelector('mark.kh-lb-hit').textContent, '甲 方 科 技 有 限 公 司');
    eq(a.textContent, '开发者为 甲 方 科 技 有 限 公 司（盖章）', '原文一个字不改');
    const b = H.el('div');
    paint(b, '登记号：ＡＢＣ１２３４', ['abc1234']);
    eq(b.querySelector('mark.kh-lb-hit').textContent, 'ＡＢＣ１２３４', '全角也能命中且保留原文');
    const c = H.el('div');
    paint(c, '名称：ab\u200Bc1234', ['abc1234']);
    eq(c.querySelectorAll('mark.kh-lb-hit').length, 1, '零宽字符不挡高亮');
  });

  await test('★ OCR 原文里的尖括号只是文本（不拼 HTML）；没有命中就整段原文', () => {
    const a = H.el('div');
    paint(a, '<b>x</b> 交友', ['交友']);
    eq(a.querySelectorAll('b').length, 0, '页面文本不许当 HTML 拼进来');
    eq(a.textContent, '<b>x</b> 交友', '尖括号原样是字');
    const b = H.el('div');
    paint(b, '原文', []);
    eq(b.querySelectorAll('mark').length, 0, '没命中就不标');
    eq(b.textContent, '原文');
    paint(b, '', ['交友']);
    eq(b.childNodes.length, 0, '空文本 ⇒ 空容器（与原来 textContent = "" 同形）');
  });


  /* 【2.0.24.18 · 用户】登记号作为图片动态词比对时「提示一致却不亮 / 亮了却提示不一致 /
   * 一致却既不亮也不提示」：根因是判定与高亮各有一套比较参数（boundary:true vs boundary:false
   * + allowWeak）与两套大小写处理；高亮还逐格各自找（值跨 td 永远找不到）。
   * 下面钉住新的单源契约：valueInText 是唯一比较点，高亮与提示都吃同一份结论。 */
  await test('★ 2.0.24.18 值在图上单源：判定 / 高亮 / 提示同一口径（大小写 / 贴连字符 / 全角）', () => {
    truthy(KH.ImgOcr.valueInText('编号No2026SR0635345V1.0', '2026sr0635345'), '大小写不同 + 贴着字母数字也算在图上');
    truthy(KH.ImgOcr.valueInText('登记号：2026sr0635345', '2026SR0635345'), '反方向大小写也一致');
    truthy(KH.ImgOcr.valueInText('登记号：２０２６ＳＲ０６３５３４５', '2026SR0635345'), '全角数字字母同一口径');
    falsy(KH.ImgOcr.valueInText('登记号：2026SR0635346', '2026SR0635345'), '真不同的号不许判命中');
    const it = { state: 'done', text: '编号No2026SR0635345V1.0', matched: [],
      cmp: { state: 'same', items: [{ name: '登记号', kind: 'need', ok: true,
        tried: ['2026sr0635345'], matched: ['2026SR0635345'], values: 1 }] },
      cmpReqs: [{ name: '登记号', kind: 'need', values: ['2026sr0635345'] }] };
    truthy(KH.ImportantNote.ocrHits(it).join('|').toLowerCase().indexOf('2026sr0635345') >= 0, '一致的登记号要在原文里高亮（高亮词按判定的小写值给，标回原文那一段）');
    const el = H.el('div');
    KH.ImportantNote.paintHits(el, it.text, KH.ImportantNote.ocrHits(it));
    eq(el.querySelector('mark.kh-lb-hit').textContent, '2026SR0635345', '标回原文大小写那一段');
    const tip = KH.ImportantNote.cmpTipOf(it);
    truthy(tip.indexOf('2026SR0635345') >= 0, '提示用图上原文：' + tip);
    falsy(tip.indexOf('2026sr0635345') >= 0, '不许把判定用的全小写 tried 当展示：' + tip);
  });

  await test('★ 2.0.24.18 表格里跨单元格 / 跨行的登记号也要高亮（逐格各自找永远找不到）', () => {
    const paintTable = KH.ImportantNote.paintOcrTable;
    truthy(paintTable, 'paintOcrTable 导出给单测');
    const el = H.el('div');
    const lay = { cols: 2, rows: [
      { cols: ['软件名称', '51买房软件'] },
      { cols: ['登记号', '2026SR06'] },
      { cols: ['', '35345'] },
      { wide: '证书编号 2026SR0635345' }
    ] };
    eq(paintTable(el, lay, ['2026sr0635345']), true, '有表格就接管');
    const marks = el.querySelectorAll('mark.kh-lb-hit');
    eq(marks.length, 3, '跨行的两截 + 通栏行一整段 = 3 个 mark');
    eq(marks[0].textContent, '2026SR06', '贴上格那段原文');
    eq(marks[1].textContent, '35345', '接下一格那段原文');
    eq(marks[2].textContent, '2026SR0635345', '通栏行整段命中');
    eq(el.textContent, '软件名称51买房软件登记号2026SR0635345证书编号 2026SR0635345', '原文一字不动（只是套了 mark）');
  });


  /* ==========================================================================
   * ③ 右键识别的图 → 主模块一张卡片表格（2.0.2.13 · m03971；2.0.2.15 起是唯一显示面）
   * ==========================================================================
   * 用户原话（m03971）："右键ocr图片的功能顺便优化一下（也展示在重要笔记主模块里，作为一个卡片
   * 的表格展示，表头（左格内容）固定是截图，不管右键ocr了多少个图片，都放在表头右侧一个单元格内）"。
   * 2.0.2.15（m00001 ②）再补一条：**受理那一刻就要出现**，不许等识别跑完。
   */

  await test('★ 没有右键识别的图 ⇒ 不出空卡（主模块不多一条白块）', () => {
    const p = shadowPanel();
    p.imgItems = [{ key: 'r|a', src: 'https://ex.com/a.png', state: 'done' }];   // 规则抓到的图，不是右键
    eq(p.ctxItems().length, 0, '只认 via = contextMenu');
    eq(p.ctxCard(document), null, '没有就返回 null');
  });

  await test('★ 一行两格，左格固定「截图」，所有图都在右边同一格', () => {
    const p = shadowPanel();
    p.imgItems = [
      { key: 'ctxmenu|a', src: 'https://ex.com/a.png', state: 'done', via: 'contextMenu' },
      { key: 'ctxmenu|b', src: 'https://ex.com/b.png', state: 'done', via: 'contextMenu' },
      { key: 'ctxmenu|c', src: 'https://ex.com/c.png', state: 'done', via: 'contextMenu' }
    ];
    const card = p.ctxCard(document);
    truthy(card, '有右键结果就该出卡');
    const rows = card.querySelectorAll('tr');
    eq(rows.length, 1, '永远只有一行（不是一张图一行）');
    const cells = rows[0].querySelectorAll('td');
    eq(cells.length, 2, '左格 + 右格');
    eq(cells[0].textContent.trim(), KH.OcrCopy.VIEW.ctxShotLabel, '左格（表头）固定是「截图」');
    eq(cells[0].querySelectorAll('img').length, 0, '左格只放标题，不放图');
    const right = cells[1];
    eq(right.className.indexOf('khin-ctx-cell') >= 0, true, '右格带排布类（flex-wrap，图多也只在这格里折行）');
    eq(right.querySelectorAll('img').length, 3, '三张图全在同一个单元格里');
  });

  await test('★ 同一张图多条条目只画一次（不重复占格）', () => {
    const p = shadowPanel();
    p.imgItems = [
      { key: 'ctxmenu|a', src: 'https://ex.com/a.png', state: 'done', via: 'contextMenu' },
      { key: 'ctxmenu|a2', src: 'https://ex.com/a.png', state: 'fail', via: 'contextMenu' }
    ];
    const card = p.ctxCard(document);
    eq(card.querySelectorAll('img').length, 1, '按 src 去重');
  });

  await test('★ 受理即出现：图还在识别时也有卡，并在标题格旁说「识别中…」', () => {
    const p = shadowPanel();
    p.imgItems = [{ key: 'ctxmenu|a', src: 'https://ex.com/a.png', state: 'pending', via: 'contextMenu' }];
    const card = p.ctxCard(document);
    truthy(card, '识别没跑完也得先出卡（用户 m00001 ②：右键那一刻就要看见）');
    eq(card.querySelectorAll('img').length, 1, '图本身立刻画出来');
    truthy(card.textContent.indexOf(KH.OcrCopy.VIEW.ctxBusy) >= 0, '并且说清"文字还在路上"');
  });

  await test('★ 识别失败也要说出来（不许静默留一张图）', () => {
    const p = shadowPanel();
    p.imgItems = [{ key: 'ctxmenu|a', src: 'https://ex.com/a.png', state: 'fail', via: 'contextMenu' }];
    const card = p.ctxCard(document);
    truthy(card.textContent.indexOf(KH.OcrCopy.VIEW.ctxFail) >= 0, '失败原因（无文字）要挂在卡上');
  });


  await test('★ 右键 OCR 状态变了 ⇒ 那张卡跟着重建（受理 / 结果 / 失败三条路）', () => {
    /* 现场（2.0.2.13）：右键公网图 ⇒ 提交成功，但主模块那张「截图」卡一直是 0 格。
     * 根因：KH.ImgOcr.onChange 只调了 panel.renderImg()，卡是 renderItems() 里 append 的，
     * 不跟着重建就永远等下一次页面变动。2.0.2.15 把刷新统一落在 renderImg() 里。 */
    const src = read('src/features/important-note.js');
    /* 2.0.22.9：回调改走 rAF 合并（scheduleOcrFlush），真正刷新在 flushOcrChanges 里 */
    const at = src.lastIndexOf('KH.ImgOcr.onChange(');
    const cb = src.slice(at, at + 300);
    truthy(cb.indexOf('scheduleOcrFlush') >= 0, '识别状态变化要登记刷新');
    const flushAt = src.indexOf('function flushOcrChanges()');
    truthy(flushAt > 0 && src.slice(flushAt, flushAt + 700).indexOf('panel.renderImg()') >= 0,
      '合并到一帧后仍要真正刷新面板');
    truthy(/renderImg\(\)\s*\{[\s\S]{0,900}?renderCtxCard\(\)/.test(src), 'renderImg 里要重建那张卡');
    truthy(/renderCtxCard\(\)\s*\{[\s\S]{0,500}?removeChild/.test(src), '重建前先摘掉旧节点（不叠卡）');
    /* 2.0.4 需求④ 起「建卡 + 记 ctxEl + 落位」收在 renderCtxCard 一处（renderItems 循环后调它，
     * 它自带签名闸）。契约不变：整块重建时新卡仍要记到 ctxEl，否则下次摘不到。 */
    truthy(/renderItems\(\)\s*\{[\s\S]{0,10000}?this\.renderCtxCard\(\);/.test(src),
      '整块重建时也要把新卡记到 ctxEl（现在由 renderCtxCard 统一建卡）');
    truthy(/renderCtxCard\(\)\s*\{[\s\S]{0,900}?this\.ctxEl = this\.ctxCard\(document\)/.test(src),
      'ctxEl 的赋值点必须在 renderCtxCard 里（唯一实现）');
  });

  /* ==========================================================================
   * ④ 右键那张卡：可关闭、排最下方、不干扰置顶排序（2.0.2.16 需求⑦）
   * ==========================================================================
   * 用户原话（m01585-7）："要支持关闭（视为之前添加的图片 OCR 都取消）；排序放在最下方；
   * 不要影响设置卡片置顶排序"。
   */

  await test('★ 卡上有 ✕，点了整批取消手动 OCR（面板不自己动内部表）', () => {
    const p = shadowPanel();
    p.imgItems = [{ key: 'ctxmenu|a', src: 'https://ex.com/a.png', state: 'done', via: 'contextMenu' }];
    const card = p.ctxCard(document);
    const head = card.querySelector('.khin-item-head');
    truthy(head, '卡上要有题头行（✕ 挂在这里，与笔记卡同构）');
    const btn = head.querySelector('.khin-item-close');
    truthy(btn, '★ 必须有 ✕（用户要求：右键 OCR 的卡要能关）');
    eq(btn.title, KH.OcrCopy.VIEW.removeTip, '悬停文案取面板真源（面板里不许写死）');
    eq(btn.textContent, '✕');
    /* 记下 clearManual 被调了几次（真实面板里它会 notify ⇒ 面板重画） */
    const imgOcr = KH.ImgOcr;
    const realClear = imgOcr && imgOcr.clearManual;
    let calls = 0;
    imgOcr.clearManual = () => { calls++; };
    try {
      btn.dispatchEvent({ type: 'click' });
    } finally { imgOcr.clearManual = realClear; }
    eq(calls, 1, '★ 点 ✕ 走 clearManual（整批作废，不是只藏这张卡）');
  });


};
