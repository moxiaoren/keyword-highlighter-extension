/* tests/specs/copy-single-source.test.js — P3（S6）文案单源 + 折叠控件单源
 * ----------------------------------------------------------------------------
 * 体检 INC-03/INC-04/DUP-07/DUP-08 的收敛结果，钉四件事：
 *   ① 「数据只存本地」只有一处措辞（src/ui/ocr-copy.js 的 localData），页面只写占位；
 *   ② 页面上每个 data-kh-copy 键都真的定义了 —— 键写错不报错、只会上屏空白；
 *   ③ 面板标题 / 灯箱按钮文字不再写死在 important-note.js；
 *   ④ 折叠控件只有一处实现（判据 + 文案），两种模式行为都正确。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { suite, test, eq, truthy, falsy } = require('../harness');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 已被删掉的零读者死键：谁把它们加回来，说明又有一份文案在别处生长 */
const DEAD_KEYS = ['minTip', 'rowsEmpty', 'riskDeep', 'riskDeepTip', 'riskScanningHead'];

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const H = require('../harness');
  H.loadKernel(['src/ui/ocr-copy.js', 'src/ui/changelog-render.js']);
  const COPY = KH.OcrCopy;
  const V = COPY.VIEW;
  const R = KH.ChangelogRender;

  suite('x9 · 文案与折叠单源（P3 / S6）');

  await test('★ 「数据只存本地」全库只有一处措辞，页面只写 data-kh-copy 占位', () => {
    truthy(typeof V.localData === 'string' && V.localData.length > 10,
      '★ ocr-copy.js 必须给出唯一那一句 localData');
    for (const p of ['options/options.html', 'welcome/welcome.html', 'options/options.js', 'welcome/welcome.js']) {
      const s = read(p);
      falsy(/所有数据(仅|只)保存/.test(s), '★ ' + p + ' 不许再自己写这句措辞（改走 data-kh-copy）');
      falsy(/不上传任何服务器|不埋点/.test(s), '★ ' + p + ' 与单源措辞不一致的旧说法必须退场');
    }
    truthy(/data-kh-copy="localData"/.test(read('options/options.html')),
      '设置页必须用占位（导入导出导语 / 帮助 / 隐私承诺 / 功能说明 / footer 共 5 处）');
    truthy(/data-kh-copy="localData"/.test(read('welcome/welcome.html')), '欢迎页 footer 也要用占位');
    truthy(/src\/ui\/ocr-copy\.js/.test(read('welcome/welcome.html')),
      '★ 欢迎页不加载 ocr-copy.js，占位就永远空着（它原来确实没加载）');
  });

  await test('占位里的每一个键都必须真的存在（键名写错会静默空白）', () => {
    const files = ['options/options.html', 'welcome/welcome.html'];
    const seen = new Set();
    for (const f of files) {
      const re = /data-kh-copy="([^"]+)"/g;
      const s = read(f);
      let m;
      while ((m = re.exec(s))) seen.add(m[1]);
    }
    truthy(seen.size > 0, '两页至少要有一处 data-kh-copy');
    for (const k of seen) {
      truthy(typeof V[k] === 'string' && V[k].length > 0, '★ 键 ' + k + ' 在 ocr-copy.js 里不存在');
    }
    const box = document.createElement('div');
    box.innerHTML = '<span data-kh-copy="localData"></span><span data-kh-copy="no-such-key"></span>';
    eq(COPY.hydrate(box), 1, 'hydrate 只替换认识的键');
    eq(box.children[0].textContent, V.localData, '替换后的文字必须就是 VIEW 那句');
    eq(box.children[1].textContent, '', '未知键留空（不写 undefined）');
    eq(COPY.copyOf('no-such-key'), '', 'copyOf 缺键返空串');
  });

  await test('已删的死键不许复活，面板标题与灯箱按钮不再写死中文', () => {
    const ocr = read('src/ui/ocr-copy.js');
    for (const k of DEAD_KEYS) {
      falsy(new RegExp('\\b' + k + '\\s*:').test(ocr), '★ 死键 ' + k + ' 必须保持删除（零读者）');
    }
    const note = read('src/features/important-note.js');
    truthy(/KH\.OcrCopy\.VIEW\.panelTitle/.test(note), '★ 面板标题必须取 VIEW.panelTitle');
    falsy(/khin-header-title">重要笔记/.test(note), '★ 面板标题不许再写死在模板串里');
    const lbRefs = (note.match(/KH\.OcrCopy\.VIEW\.lb/g) || []).length;
    truthy(lbRefs >= 7, '★ 灯箱 7 处文字（上一张/下一张/缩小/放大/旋转/复位/打开）都要走 VIEW，实际 ' + lbRefs);
    truthy(/panelTitle\s*:/.test(ocr), 'panelTitle 必须在 ocr-copy.js 里定义');
  });

  await test('★ 折叠控件只有一处实现：页面不再自己数条目 / 不再自己拼文案', () => {
    const wel = read('welcome/welcome.js');
    truthy(/R\.foldControl\(box, btn/.test(wel), '★ 欢迎页必须调唯一实现');
    falsy(/getComputedStyle/.test(wel), '★ 欢迎页不许再自己判断哪些条目被藏起来');
    falsy(/展开全部（/.test(wel), '★ 欢迎页不许再自己拼按钮文案');
    const opt = read('options/options.js');
    truthy(/mode: 'versions', total: list\.length, recent: RECENT/.test(opt),
      '★ 设置页只给参数（总条数 / 最近条数），文案交给渲染器');
    falsy(/展开全部 ' \+ list\.length/.test(opt), '★ 设置页不许再自己拼文案');
    truthy(typeof R.foldControl === 'function', 'KH.ChangelogRender.foldControl 必须对外导出');
  });

  await test('foldControl · versions：只看最近 N 个 ↔ 展开全部，条数不够就没有按钮', () => {
    const btn = document.createElement('button');
    let toggled = 0;
    const r1 = R.foldControl(null, btn, { mode: 'versions', total: 369, recent: 8, expanded: false,
      onToggle: () => { toggled += 1; } });
    eq(r1.count, 361, '可展开的条数 = 总数 - 最近数');
    eq(btn.hidden, false, '369 > 8，按钮要出现');
    eq(btn.textContent, '展开全部 369 个版本', '文案要带真实总数');
    btn.onclick();
    eq(toggled, 1, 'onToggle 必须被接线（折叠状态由页面持有）');
    const btn2 = document.createElement('button');
    const r2 = R.foldControl(null, btn2, { mode: 'versions', total: 369, recent: 8, expanded: true });
    eq(btn2.textContent, '只看最近 8 个', '展开后文案切到收起方向');
    eq(r2.hidden, false, '');
    const btn3 = document.createElement('button');
    const r3 = R.foldControl(null, btn3, { mode: 'versions', total: 5, recent: 8 });
    eq(r3.hidden, true, '★ 全部条目都在最近里时不出现按钮（死按钮的根因）');
    eq(btn3.onclick, null, '藏起来时不许留着点击处理');
    eq(R.foldControl(null, null, {}).hidden, true, '没有按钮元素时安全返回');
  });

  await test('foldControl · items：按计算样式数真被藏的条目，点开/收起文案来回切', () => {
    const box = document.createElement('div');
    const ul = document.createElement('ul');
    ul.className = 'kh-rel-items';
    box.appendChild(ul);
    for (let i = 0; i < 3; i += 1) {
      const li = document.createElement('li');
      const clip = document.createElement('div');
      clip.className = 'kh-clip';
      li.appendChild(clip);
      if (i < 2) li.setAttribute('data-hidden', '1');
      ul.appendChild(li);
    }
    const gcs = (el) => ({ display: el.getAttribute('data-hidden') === '1' ? 'none' : 'block' });
    const btn = document.createElement('button');
    const r = R.foldControl(box, btn, { getComputedStyle: gcs });
    eq(r.count, 2, '只数千真被藏起来的条目');
    eq(btn.hidden, false, '');
    eq(btn.textContent, '展开全部（2 条）', '★ 数字是要展开的条数，不是全部条数');
    btn.onclick();
    truthy(box.classList.contains('is-open-log'), '点开后容器带展开类');
    eq([].slice.call(box.querySelectorAll('.kh-clip')).filter((e) => e.classList.contains('is-open')).length, 3,
      '所有折行都要展开');
    eq(btn.textContent, '收起', '展开后文案切「收起」');
    btn.onclick();
    falsy(box.classList.contains('is-open-log'), '再点一次收起');
    eq(btn.textContent, '展开全部（2 条）', '收起后文案还原同一个数字');
    const btnNo = document.createElement('button');
    const boxNo = document.createElement('div');
    const ulNo = document.createElement('ul');
    ulNo.className = 'kh-rel-items';
    boxNo.appendChild(ulNo);
    const rEmpty = R.foldControl(boxNo, btnNo, { getComputedStyle: () => ({ display: 'block' }) });
    eq(rEmpty.hidden, true, '一条都没藏时不出现按钮');
    eq(btnNo.textContent, '', '藏起来时清空文案，避免残留旧数字');
  });
};
