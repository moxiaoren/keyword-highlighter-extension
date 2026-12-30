/**
 * 2.0.6.5 需求②：PDF 占位命中。
 *
 * 用户口径（m00003 第 2 条）：「无需展示 pdf 源文件，只需要 pdf 占位。识别时蓝色框，无命中绿色框，
 * 命中时增加红框，点击后展示全文和命中内容」。
 *
 * 这条链被切成三段，本文件逐段钉住：
 *   ① 认引用：`Fetch.pdfRefOf` 只认页面自己声明的四种写法（a[href] / iframe / embed / object），
 *      并把它换成正文里的占位符 ⇒ `restoreImgs` 还原成 `<span class="khin-pdf" data-khpdf>`；
 *   ② 抽文字：`ImgOcr.build` 为这些引用建**另一类条目**（`kind:'pdf'`），发出去的消息是
 *      `MSG.OCR_PDF` 而不是 `MSG.OCR_IMAGE`；回执只有行文本，`_onResult` 把它统一成
 *      `lineList:[{t}]` —— 于是重要笔记的 `#表` 取值链对 PDF 也能用（它按「行号 ↔ lineList 下标」取值）；
 *   ③ 三态：`ImportantNote.markPdf` 的蓝/绿/红判据（本文件只测纯判据，DOM 全貌交给真机）。
 *
 * 不走真引擎：PDF 是**文本型**文件，抽取器在 `offscreen/pdf-text.js`（纯函数，自己一份 spec），
 * 这里只验"内容侧怎么认、怎么发、怎么落地"。
 */
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

/** 一行两格的表：[报告 | 若干元素]，并补上垫片缺的表格访问器 */
function pdfRow(elems, metaExtra) {
  const valueCell = H.el('td');
  for (const e of elems) valueCell.appendChild(e);
  const labelCell = H.el('td');
  labelCell.appendChild(H.txt('报告'));
  const tr = H.el('tr');
  tr.appendChild(labelCell); tr.appendChild(valueCell);
  tr.cells = tr.children;
  tr.cells.forEach((td, i) => { td.cellIndex = i; });
  tr.rowIndex = 0;
  const tbody = H.el('tbody'); tbody.appendChild(tr);
  const table = H.el('table'); table.appendChild(tbody);
  table.rows = [tr];
  const rule = {
    ruleId: 'kPdf', pattern: /关键词a/g, labelPattern: /报告/g, flags: {}, labelFlags: {},
    meta: Object.assign({
      imgOcr: true, imgOcrMax: 4, display: '关键词a', label: '报告',
      fetchLabels: '报告', imgOcrKeyword: '登记号#表'
    }, metaExtra || {})
  };
  return { rule: rule, anchorCell: labelCell, hitCell: labelCell, valueCells: [valueCell], table: table };
}

/** 锚点格里的文本节点当"真命中"（`cellOfHit` 会解析成那一格，再按抓取字段取值格） */
function hitOf(a) {
  const cell = a.anchorCell || a.hitCell;
  let tn = null;
  const walk = (n) => {
    for (const c of (n.childNodes || [])) {
      if (c.nodeType === 3 && String(c.nodeValue || '').trim()) { tn = c; return true; }
      if (c.nodeType === 1 && walk(c)) return true;
    }
    return false;
  };
  if (cell) walk(cell);
  if (!tn) { tn = H.txt('命中'); if (cell) cell.appendChild(tn); }
  return { ruleId: a.rule.ruleId, meta: a.rule.meta, textNode: tn };
}

const link = (href, extra) => H.el('a', Object.assign({ href: href }, extra || {}), [H.txt('下载')]);

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const O = KH.ImgOcr;
  const F = KH.Fetch;
  const N = KH.ImportantNote;
  const sent = () => (global.__OCR_SENT__ || []);
  /* 抓取回填会请调度器整页重算；单测里关掉它 —— 本文件只验地址能不能拿到、条目建不建得出来 */
  const savedRebuild = KH.rebuild;
  KH.rebuild = null;

  suite('2.0.14.4 需求 · 无感抓取：钩子装不上要如实回报，抢来的标签立刻压回后台');

  await test('★ 钩子注入失败必须回报 armed=false（否则点了就抢前台）', () => {
    const fs = require('fs');
    const path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    const fn = sw.slice(sw.indexOf('function khPdfHookInstall'), sw.indexOf('function khPdfHookStop'));
    truthy(/const err = chrome\.runtime\.lastError/.test(fn), '★ 要看 lastError，不许无条件 resolve(true)');
    truthy(/resolve\(!err\)/.test(fn), '★ 装没装上要如实回报（内容脚本据此决定点不点）');
    falsy(/void chrome\.runtime\.lastError; resolve\(true\)/.test(fn), '旧的无条件 true 应退场');
  });

  /* 【2.0.22.5 · 用户 m05552】旧口径是「一开就压后台、收尾无条件切回」。
   * 真机复现（.tmp/probe-tab-hijack.cjs）：这 9 秒里用户自己从原页开的标签会被当成抓取产物
   * —— 1.5 秒被压到后台（原页被硬拽回前台），9 秒时直接关掉。2.0.22.5 改成「确认是 PDF 才关」。
   *
   * 【2.0.22.6 · 用户 m05859】用户追问「9 秒内操作还会不会被影响，要完全不受影响」。
   * 真机再测发现 2.0.22.5 仍有一条窄路：用户自己点开一个**真 PDF**，opener 对得上、又在 3 秒内
   * ⇒ 被当成抓取产物关掉。根因是插件从来没有「这次点击是我发的」这个信号。现在补上：
   * 钩子只在自己**合成的**点击（isTrusted=false）落到抓取控件时回 MSG.PDF_GRAB_SYNTH，
   * 后台只认信号之后 1.2 秒内出现的标签。用户真点的钩子一律不上报 ⇒ 他的标签既不关也不切。 */
  await test('★ 关闭 / 切前台 / 拨回原页都只认「我方合成点击之后」的标签（m05859）', () => {
    const fs = require('fs');
    const path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    const fn = sw.slice(sw.indexOf('function openPdfGrab'), sw.indexOf('async function pdfGrab('));
    truthy(/if \(grabTouchable\(st, Date\.now\(\)\)\) \{ closeTab\(st\.createdId\); backToPage\(\); \}/.test(fn), '★ 关标签 + 切前台必须一起过 grabTouchable');
    falsy(/if \(st\.click && st\.gotPdf\) closeTab\(st\.createdId\);/.test(fn), '旧口径（click+gotPdf 就关）必须退场');
    falsy(/chrome\.tabs\.update\(id, \{ active: false \}\)/.test(fn), '★ 旧做法（一开就压后台）必须退场');
    truthy((fn.match(/if \(!grabSynthFresh\(st\)\) return;/g) || []).length >= 2, 'restoreThenFinish 与 onNavTarget 各自用「我方合成点击后无用户手势」设闸');
    truthy(fn.indexOf('if (!grabMaybeClaim(st)) return false;') >= 0, '认领新标签也要过资格闸');
    const hits = fn.split('st.gotPdf = true').length - 1;
    truthy(hits >= 3, '三条认出 PDF 的路都要置位（直接 .pdf / HEAD 是 pdf / 标签导航），实际 ' + hits);
  });

  /* 别只测字符串：把 grabTouchable / grabMaybeClaim 的真身抽出来跑全部组合。 */
  await test('★ grabTouchable：没有我方点击信号就绝不动标签（执行型）', () => {
    const fs = require('fs');
    const path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    /* 连常量一起抽：grabTouchable 依赖 PDF_GRAB_TOUCH_MS，单独抽函数体会 undefined。 */
    const src = sw.slice(sw.indexOf('const PDF_GRAB_TOUCH_MS'), sw.indexOf('function openPdfGrab'));
    const M = new Function(src + '; return { grabTouchable: grabTouchable, grabMaybeClaim: grabMaybeClaim, grabSynthFresh: grabSynthFresh };')();
    const mk = M.grabTouchable;
    const base = { click: true, gotPdf: true, synthAt: 1000 };
    truthy(mk(Object.assign({}, base), 1500) === true, '我方点击后 0.5 秒出现 ⇒ 可处置');
    truthy(mk(Object.assign({}, base), 1000 + 1200) === true, '正好在窗口边上 ⇒ 仍可处置');
    truthy(mk(Object.assign({}, base), 1000 + 1201) === false, '★ 超窗（用户后来自己开的）⇒ 不许动');
    truthy(mk(Object.assign({}, base, { synthAt: 0 }), 1500) === false, '★ 没有我方点击信号 ⇒ 一律不动');
    truthy(mk(Object.assign({}, base, { gotPdf: false }), 1500) === false, '没认出 PDF ⇒ 不动');
    truthy(mk(Object.assign({}, base, { click: false }), 1500) === false, '用户自己点的会话 ⇒ 不动');
    truthy(mk(null, 1500) === false, '空会话不炸');

    const mk2 = M.grabMaybeClaim;
    truthy(mk2({ click: false }) === true, '用户自己点：照旧旁听地址');
    truthy(mk2({ click: true, armed: false }) === true, '钩子没装上：旁听（不关标签）');
    truthy(mk2({ click: true, armed: true, synthAt: 0 }) === false, '★ 钩子装上但没见我方点击 ⇒ 用户标签，不认领');
    truthy(mk2({ click: true, armed: true, synthAt: 5 }) === true, '钩子装上且见过我方点击 ⇒ 认领');

    const fresh = M.grabSynthFresh;
    truthy(fresh({ click: true, synthAt: 1000, userAt: 0 }) === true, '我方合成点击后没有用户手势 ⇒ 归属我方（不再按 1.2 秒判）');
    truthy(fresh({ click: true, synthAt: 1000, userAt: 500 }) === true, '用户手势早于我方点击（如之前的点击）⇒ 仍属我方');
    truthy(fresh({ click: true, synthAt: 1000, userAt: 2500 }) === true, '用户在我方点击之后点了别处，不影响页面异步开出的产物（用户手势只在同步开窗时排除）');
    truthy(fresh({ click: true, synthAt: 0, userAt: 0 }) === false, '没见过我方合成点击 ⇒ 不算');
    truthy(fresh({ click: false, synthAt: 1000 }) === false, '用户自己点的会话（click=false）不走这条');
  });

  await test('★ 钩子只为自己合成的点击上报（isTrusted 那条早退还在）', () => {
    const fs = require('fs');
    const path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    const hook = sw.slice(sw.indexOf('function mainWorldPdfHook('), sw.indexOf('function mainWorldPdfHookStop('));
    /* 2.0.30：用户真点（isTrusted）只记手势并通知后台（不结束自动会话），之后不上报合成点击。 */
    const early = hook.indexOf('if (ev && ev.isTrusted) { markUser(); return; }');
    truthy(early >= 0, '★ 用户真点的点击只记手势并早退（不上报合成点击）');
    truthy(early < hook.indexOf('sendSynth();'), '★ 早退必须发生在任何合成点击上报之前');
    truthy(hook.indexOf("CustomEvent('kh:pdf:synth'") >= 0, '合成点击信号要能跨世界送出去');
    truthy(hook.indexOf("CustomEvent('kh:pdf:user'") >= 0, '用户手势信号要能跨世界通知后台');
    truthy(hook.indexOf('st.until = Date.now() + 15000;') >= 0, 'window.open 拦截不再用 1 秒短窗（页面异步开窗是常态）');
    truthy(hook.indexOf('!st.gesturing && u') >= 0, '只排除用户手势当下同步调用的 window.open，页面异步产物照认');
    truthy(hook.indexOf('st.gesturing = true;') >= 0, '用户手势要打标记');
    truthy(hook.indexOf("CustomEvent('kh:pdf:useropen'") >= 0, '用户手势当下自己开的窗要单独通知后台（随后 600ms 内的新标签不认）');
    truthy(KH.MSG.PDF_GRAB_USEROPEN === 'kh:pdf:useropen', '协议里要有 PDF_GRAB_USEROPEN');
    truthy(hook.indexOf('if (!armed) return;') >= 0
      && hook.indexOf('if (!armed) return;') < hook.indexOf('sendSynth();'),
      '只有落在抓取控件（带 data-pdf-arm）上的合成点击才上报（哪怕没有 href）');
    const fetchSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'fetch.js'), 'utf8');
    truthy(fetchSrc.indexOf("addEventListener('kh:pdf:synth'") >= 0, '内容脚本要旁听这条事件');
    truthy(fetchSrc.indexOf('MSG.PDF_GRAB_SYNTH') >= 0, '内容脚本要把它转给后台');
    truthy(fetchSrc.indexOf('MSG.PDF_GRAB_USEROPEN') >= 0, '内容脚本要转发用户自己开窗的信号');
    truthy(KH.MSG.PDF_GRAB_SYNTH === 'kh:pdf:synth', '协议里要有这一条');
  });

  /* 别只测字符串：把 backToPage 的真身抽出来跑三种前台位置（真机踩过「用户在第三张标签上看东西」。） */
  await test('★ backToPage 只在「用户还停在抓取标签上」时才切回前台', () => {
    const fs = require('fs');
    const path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    const body = sw.slice(sw.indexOf('function backToPage()'), sw.indexOf('st.finish = function'));
    truthy(body.indexOf('cur.id !== st.createdId') >= 0, '★ 用户在别的标签上时不许抢');
    const mk = new Function('chrome', 'tabId', 'st', body + '; return backToPage;');
    const run = (activeId) => {
      const calls = [];
      const chrome = {
        runtime: {},
        tabs: {
          query: (q, cb) => cb([{ id: activeId }]),
          update: (id, info) => { calls.push([id, info.active]); }
        }
      };
      mk(chrome, 1, { createdId: 5, click: true })();
      return calls;
    };
    eq(run(99).length, 0, '用户切到第三个标签 ⇒ 一次 update 都不许发，实际 ' + JSON.stringify(run(99)));
    eq(JSON.stringify(run(5)), JSON.stringify([[1, true]]), '用户还停在抓取标签 ⇒ 前台还给原标签');
    eq(run(1).length, 0, '已经在原标签 ⇒ 不动');
  });

  await test('★ 替用户点的控件打了标记：主世界钩子不再只认 .pdf 后缀', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..', '..');
    const sw = fs.readFileSync(path.join(root, 'background', 'service-worker.js'), 'utf8');
    const hook = sw.slice(sw.indexOf('function mainWorldPdfHook'), sw.indexOf('function mainWorldPdfHookStop'));
    truthy(hook.indexOf("closest('[data-pdf-arm]')") >= 0, '★ 钩子要认插件打下的标记');
    truthy(hook.indexOf('if (href && /^https?:/i.test(href)) { send(href); ev.preventDefault(); return; }') >= 0,
      '★ 标记内的一切 http(s) 锚点都要截地址 + 拦跳转（不再看 .pdf 后缀）');
    const fx = fs.readFileSync(path.join(root, 'src', 'features', 'fetch.js'), 'utf8');
    truthy(fx.indexOf("setAttribute('data-pdf-arm', String(requestId))") >= 0, '★ 点之前打标记');
    truthy(fx.indexOf("removeAttribute('data-pdf-arm')") >= 0, '★ 点完要摘标记（别误拦页面后续点击）');
  });

  suite('2.0.14.7 需求 · B 档：同标签页跳转 / 子 frame 开窗的 PDF 也要拿到地址');

  await test('★ 清单里有 webNavigation 权限，且只对「替用户点」的会话挂导航监听', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..', '..');
    const mf = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    truthy((mf.permissions || []).indexOf('webNavigation') >= 0, '★ 没有这个权限就收不到导航事件');
    const sw = fs.readFileSync(path.join(root, 'background', 'service-worker.js'), 'utf8');
    const fn = sw.slice(sw.indexOf('function openPdfGrab'), sw.indexOf('async function pdfGrab('));
    truthy(fn.indexOf('if (st.click && chrome.webNavigation)') >= 0, '★ 用户自己点开的会话不许挂（别旁听他的浏览）');
    truthy(fn.indexOf('chrome.webNavigation.onBeforeNavigate.addListener') >= 0, '★ 同标签页跳转靠 onBeforeNavigate');
    truthy(fn.indexOf('chrome.webNavigation.onCreatedNavigationTarget.addListener') >= 0, '★ 子 frame 开窗靠 onCreatedNavigationTarget');
    truthy(fn.indexOf('chrome.webNavigation.onBeforeNavigate.removeListener') >= 0, '★ 收工必须摘监听');
  });

  await test('★ 同标签页跳转：先确认是 PDF，再把页面拨回原处', () => {
    const fs = require('fs');
    const path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    truthy(/const PDF_GRAB_NAV_MS = 4000;/.test(sw), '★ 导航只认点击后 4 秒内（别把用户自己的跳转算进来）');
    const fn = sw.slice(sw.indexOf('function openPdfGrab'), sw.indexOf('async function pdfGrab('));
    truthy(/d\.frameId !== 0/.test(fn), '★ 只认顶层 frame 的导航');
    truthy(/headIsPdf\(u, st\.pageUrl\)\.then/.test(fn), '★ 地址必须真的是 PDF 才认领（普通跳转不许吃）');
    truthy(fn.indexOf('chrome.tabs.update(tabId, { url: st.pageUrl })') >= 0, '★ 页面被带走了要拨回来');
    truthy(/navPending/.test(fn), '★ 同一次导航只处理一次');
  });

  await test('★ 地址跨过一次重载仍能认领：后台存令牌、内容脚本启动时取回', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..', '..');
    const sw = fs.readFileSync(path.join(root, 'background', 'service-worker.js'), 'utf8');
    truthy(/const PDF_STASH_KEY = 'khPdfStash';/.test(sw), '★ 暂存要有自己的键');
    truthy(/stashPdf\(st\.pageUrl, st\.key, url\)/.test(sw), '★ 抓到地址时按页面+控件令牌暂存');
    truthy(/\[MSG\.PDF_STASH_QUERY\]:/.test(sw), '★ 内容脚本要能来问');
    const proto = fs.readFileSync(path.join(root, 'src', 'core', 'protocol.js'), 'utf8');
    truthy(/PDF_STASH_QUERY: 'kh:pdf:stashQuery'/.test(proto), '★ 协议常量');
    const fx = fs.readFileSync(path.join(root, 'src', 'features', 'fetch.js'), 'utf8');
    truthy(/key: autoPdfTokenKey\(host\)/.test(fx), '★ 抓取请求必须带上控件令牌');
    truthy(/function applyPdfStash\(\)/.test(fx), '★ 内容脚本侧要有认领入口');
    truthy(/rememberAutoPdf\(ctl, u\)/.test(fx), '★ 认领后写回控件');
    const ct = fs.readFileSync(path.join(root, 'content', 'content.js'), 'utf8');
    truthy(/KH\.Fetch\.applyPdfStash/.test(ct), '★ 启动后要真的调一次');
  });

  /* 【2.0.16.8 · 用户 m22343】容器里要显示 PDF 本体，不再只是占位牌 ⇒ 后台必须能把字节交给页面侧。
   * 页面脚本拿不到跨域字节（CORS/登录态都在后台），所以走一条专线：内容脚本发地址 → 后台带 cookie 取 → base64 回。 */
  await test('★ 2.0.16.8 容器里放 PDF 本体：后台带 cookie 取字节、限大小、走专线回页面', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..', '..');
    const proto = fs.readFileSync(path.join(root, 'src', 'core', 'protocol.js'), 'utf8');
    truthy(/PDF_BYTES: 'kh:pdf:bytes'/.test(proto), '★ 协议常量（内容脚本与后台各写一个字面量就会对不上）');
    const sw = fs.readFileSync(path.join(root, 'background', 'service-worker.js'), 'utf8');
    truthy(/\[MSG\.PDF_BYTES\]:/.test(sw), '★ HANDLERS 里要挂上这条消息，否则页面侧永远等不到字节');
    const at = sw.indexOf('async function pdfBytes(');
    truthy(at >= 0, '要有 pdfBytes 本体（没匹配到说明它被重写了）');
    const fn = sw.slice(at, sw.indexOf('\n}\n', at));
    truthy(/const creds = sameOrigin \? 'include' : 'omit';/.test(fn), '★ 同源才带 cookie：授权书/合同常要登录态，页面侧 fetch 拿不到');
    truthy(/rejectPrivate\(target\)/.test(fn) && /KH\.HostNet\.isPrivateHost/.test(sw), '★ 本机 / 内网地址一律拒绝，且只经 host-net 单源判定（不许当内网探测跳板）');
    truthy(/PDF_INLINE_MAX/.test(fn) && /PDF_INLINE_MS/.test(fn), '★ 大小上限与超时都要有（大文件不许卡死消息通道）');
    truthy(/b64: b64OfBytes\(new Uint8Array\(buf\)\)/.test(fn), '★ 回的是 base64 文本（runtime 消息不能直接把 ArrayBuffer 交给内容脚本）');
    truthy(/function b64OfBytes\(u8\) \{[\s\S]{0,200}?btoa\(/.test(sw), '★ base64 转换要有本体（分块拼接，别一行 apply 大数组炸栈）');
    truthy(/取不到这份 PDF/.test(fn) && /太大/.test(fn), '取不到时要回人话原因（页面侧原样显示在占位牌上）');
  });
  suite('2.0.6.5 需求②：PDF 占位 — 认引用与占位符');

  await test('★ 四种引用写法都认，`.pdf` 后面带查询串/锚点也认', () => {
    const a = H.el('a', { href: 'https://x.test/a.pdf' }, []);
    const b = H.el('a', { href: 'https://x.test/b.pdf?v=2#page=3' }, []);
    const rel = H.el('a', { href: '/files/r.pdf?k=1' }, []);
    const c = H.el('iframe', { src: 'https://x.test/c.PDF' }, []);
    const d = H.el('object', { data: 'https://x.test/d.bin', type: 'application/pdf' }, []);
    eq(F.pdfRefOf(a), 'https://x.test/a.pdf');
    eq(F.pdfRefOf(b), 'https://x.test/b.pdf?v=2#page=3', '查询串与锚点要原样保留（下载地址常带版本号）');
    eq(F.pdfRefOf(rel), new URL('/files/r.pdf?k=1', location.href).href, '相对地址按当前页解析（与图片同一口径）');
    eq(F.pdfRefOf(c), 'https://x.test/c.PDF', '扩展名大小写不敏感');
    eq(F.pdfRefOf(d), 'https://x.test/d.bin', '`type=application/pdf` 也算（不看扩展名）');
    eq(F.pdfRefOf(H.el('a', { href: 'https://x.test/a.html' }, [])), '', '普通链接不许被当成 PDF');
    eq(F.pdfRefOf(H.el('a', { href: 'javascript:void(0)' }, [])), '', '非 http(s) 协议一律不认');
  });

  await test('★ 2.0.7.1 需求④：点击跳转控件（真地址不在 href）也要认', () => {
    /* 用户现场：网页上是个按钮/链接，点开才跳到 PDF；href 只是 `javascript:;` 或跳板地址 */
    const btn = H.el('a', { href: 'javascript:;', 'data-href': '/files/contract.pdf?id=3' }, [H.txt('查看附件')]);
    eq(F.pdfRefOf(btn), new URL('/files/contract.pdf?id=3', location.href).href,
      '★ data-href 里的 .pdf 必须认（旧版只看 href，于是判不出来）');
    const dl = H.el('a', { href: 'javascript:void(0)', onclick: "open('/files/a.pdf')" }, [H.txt('下载')]);
    eq(F.pdfRefOf(dl), new URL('/files/a.pdf', location.href).href, '★ onclick 里带的 .pdf 地址也认');
    const jump = H.el('a', { href: '/api/doc/download?id=9988', title: '合同 PDF' }, []);
    eq(F.pdfRefOf(jump), new URL('/api/doc/download?id=9988', location.href).href,
      '★ 地址像下载入口 + 控件自己写着 PDF ⇒ 认（点击跳转的常见形态）');
    const plain = H.el('a', { href: 'https://x.test/news/1.html', title: 'PDF 规范解读' }, []);
    eq(F.pdfRefOf(plain), '', '普通页面链接哪怕标题有 PDF 也不许当附件（否则整页都在识别 HTML）');
  });

  await test('★ 占位符 ⇒ 正文里是 `<span class="khin-pdf" data-khpdf>`（不加载阅读器）', () => {
    const mark = F.pdfPlaceholder(H.el('a', { href: 'https://x.test/a.pdf', title: '合同.pdf' }, []));
    truthy(mark && mark.indexOf('KHPDF') >= 0, '先落成带哨兵的占位符（正文整体转义时靠它保住）');
    const html = F.restoreImgs(mark);
    truthy(/class="khin-pdf"/.test(html), '还原成占位元素');
    truthy(/data-khpdf="https:\/\/x\.test\/a\.pdf"/.test(html), '`data-khpdf` 是条目与占位之间的唯一约定');
    truthy(!/iframe|embed|object/i.test(html), '★ 绝不能把 `<embed>`/`<iframe>` 塞进面板（会真去加载阅读器）');
  });

  await test('★ 2026-11-18 用户口径：没有地址的 PDF 控件（span.content-pdf）点一次拿到地址后照常占位', () => {
    /* 现场：`<span class="content-pdf">PDF</span>` 由页面脚本在点击时才拼出地址，DOM 里没有 href。
     * 约定：内容脚本点一次（kickAutoPdf）→ 后台把新标签的 .pdf 地址回推（PDF_GRAB_RESULT）→ rememberAutoPdf。 */
    const span = H.el('span', { class: 'content-pdf' }, [H.txt('PDF')]);
    eq(F.pdfRefOf(span), '', '这种控件 DOM 里没有地址（所以不能靠 pdfRefOf 判）');
    eq(F.autoPdfOf(span), '', '还没点过 ⇒ 没有地址');
    const url = 'https://x.test/cdn/auto.pdf?sign=1';
    F.rememberAutoPdf(span, url);
    eq(F.autoPdfOf(span), url, '★ 抓回来的地址要挂在控件上（下一轮重建直接用）');
    const mark = F.pdfPlaceholder(span);
    truthy(mark && mark.indexOf('KHPDF') >= 0, '拿到地址后与 `<a href>` 完全同一条链路（落成占位）');
    truthy(new RegExp('data-khpdf="' + url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"').test(F.restoreImgs(mark)),
      '★ 占位里带的是真地址（后台据此下载抽字）');
    const td = H.el('td', {}, [span]);
    const got = F.cellText(td, false);
    truthy(got.indexOf('KHPDF') >= 0, '★ 单元格正文里必须是 PDF 占位，不是「PDF」两个字');
    truthy(got.indexOf('PDF') >= 0, '占位符自身含 KHPDF 字样');
    const dataPdf = H.el('span', { 'data-pdf': '' }, [H.txt('查看')]);
    F.rememberAutoPdf(dataPdf, 'https://x.test/d.pdf');
    eq(F.pdfRefOf(dataPdf), '', '`[data-pdf]` 空壳也不带地址');
    truthy(F.autoPdfOf(dataPdf).indexOf('.pdf') > 0, '`[data-pdf]` 形态同样认（选择器覆盖）');
  });

  /* 【2026-11-18 用户实测 m04718】上一版只把地址记在内存里：面板读到的是渲染时快照、PDF 条目
   * 只在 build 里建 ⇒ 抓到地址后什么都不变（用户看到「点了、标签开了、面板没东西」）。
   * 下面两条钉住两件事：重算时能建出条目、页面重画换掉元素也还能取回地址。 */
  await test('★ 2026-11-18（m04718）：没有 href 的 PDF 控件抓到地址后，也要建 PDF 条目', () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const before = sent().length;
    const sp = H.el('span', { 'class': 'content-pdf' }, [H.txt('PDF')]);
    F.rememberAutoPdf(sp, 'https://x.test/cdn/auto2.pdf');
    const a = pdfRow([sp]);
    O.build({}, {}, [hitOf(a)]);
    const items = O.items();
    eq(items.length, 1, '抓到地址 ⇒ 与 &#96;<a href>&#96; 同口径建条目');
    eq(items[0].kind, 'pdf');
    eq(items[0].src, 'https://x.test/cdn/auto2.pdf');
    const last = sent()[sent().length - 1];
    eq(sent().length - before, 1, '必须真的发出去一条请求');
    eq(last.type, 'kh:ocr:pdf', '★ 走 OCR_PDF（离线引擎读不了 PDF）');
  });

  await test('★ 2.0.25 并发：抓到地址只增量回填 PDF 条目并刷面板，不调用整页重建、不丢其他条目', async () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const sp = H.el('span', { 'class': 'content-pdf' }, [H.txt('PDF')]);
    const img = H.el('img', { src: 'https://x.test/not-a-pdf.png', alt: '普通图片' });
    const a = pdfRow([sp, img]);
    const hit = hitOf(a);
    O.build({}, {}, [hit]);
    const before = O.items();
    const imgItem = before.find((it) => it && it.kind !== 'pdf');
    truthy(imgItem, '先由完整构建产出非 PDF 条目');
    const nonPdfBefore = before.filter((it) => it && it.kind !== 'pdf').length;
    eq(before.filter((it) => it && it.kind === 'pdf').length, 0, '地址未抓到前不建 PDF 条目');

    const savedRebuild = KH.rebuild;
    let rebuilt = 0;
    KH.rebuild = () => { rebuilt += 1; };
    try {
      const url = 'https://x.test/cdn/auto-incremental.pdf';
      F.rememberAutoPdf(sp, url);
      await new Promise((resolve) => setTimeout(resolve, 1650));
      const after = O.items();
      const pdf = after.filter((it) => it && it.kind === 'pdf');
      eq(pdf.length, 1, '定时回填后出现 PDF 条目');
      eq(pdf[0].src, url);
      eq(rebuilt, 0, '★ 走增量回填，不调用 KH.rebuild 整页重构');
      eq(after.filter((it) => it && it.kind !== 'pdf').length, nonPdfBefore, '非 PDF 条目一个不少');
      truthy(after.indexOf(imgItem) >= 0, '★ 非 PDF 条目保留原对象，不重建、不打断已有识别状态');
      truthy(O.refreshAutoPdfs() >= after.length, '增量入口可直接重复调用而不清空表');
    } finally {
      KH.rebuild = savedRebuild;
    }
  });

  await test('★ 2026-11-18（m04718）：页面重画换掉控件，按「页地址 + 下标」还能取回地址', () => {
    const D = (typeof document !== 'undefined') ? document : global.document;
    const url = 'https://x.test/cdn/auto3.pdf';
    const first = H.el('span', { 'class': 'content-pdf' }, [H.txt('PDF')]);
    D.body.appendChild(first);
    F.rememberAutoPdf(first, url);
    eq(F.autoPdfOf(first), url, '同一个元素当然取得到');
    first.parentNode.removeChild(first);
    const second = H.el('span', { 'class': 'content-pdf' }, [H.txt('PDF')]);
    D.body.appendChild(second);
    eq(F.autoPdfOf(second), url, '★ 新元素（同页同下标）也要取得到 —— 否则重画一次就得重新点一次');
    second.parentNode.removeChild(second);
  });

  /* 【2.0.15 · 用户 m10932/m10954】PDF 抓取的"地址对不对"是这条链的根：
   * 两个字段抓住同一份 PDF ⇒ 内容相同 ⇒ 面板按"内容一致"合并成「A/B」，其中一个字段被藏起来。
   * 下面三条钉住：①同一地址只能归一个字段；②同一控件换了地址仍要更新；③后台只认本页开出来的标签。 */
  await test('★ 2.0.15：两个字段确实是同一份 PDF ⇒ 都记住（合并成一列是预期，不许拦）', () => {
    const D = (typeof document !== 'undefined') ? document : global.document;
    const url = 'https://x.test/cdn/shared-one.pdf';
    const a = H.el('span', { class: 'content-pdf' }, [H.txt('PDF')]);
    const b = H.el('span', { class: 'content-pdf' }, [H.txt('PDF')]);
    D.body.appendChild(a); D.body.appendChild(b);
    F.rememberAutoPdf(a, url);
    F.rememberAutoPdf(b, url);
    eq(F.autoPdfOf(a), url, '第一个字段拿到地址');
    eq(F.autoPdfOf(b), url, '★ 第二个字段也拿到同一地址（用户 m11077：真一样时合并是预期）');
    eq(b.getAttribute('data-khpdf-dup'), null, '不许给控件打「重复」标记');
    D.body.removeChild(a); D.body.removeChild(b);
  });

  await test('★ 2.0.15：一行两个标题格、PDF 在第三格 ⇒ 行标签取**紧邻**的那个标题（不是最左）', () => {
    const cellA = H.el('td'); cellA.appendChild(H.txt('互联网信息服务算法备案合作证明'));
    const cellB = H.el('td'); cellB.appendChild(H.txt('AI生成应用承诺函'));
    const valueCell = H.el('td');
    const pdf = H.el('span', { class: 'content-pdf' }, [H.txt('PDF')]);
    valueCell.appendChild(pdf);
    const tr = H.el('tr'); tr.appendChild(cellA); tr.appendChild(cellB); tr.appendChild(valueCell);
    tr.cells = tr.children; tr.cells.forEach((td, i) => { td.cellIndex = i; }); tr.rowIndex = 0;
    const tbody = H.el('tbody'); tbody.appendChild(tr);
    const table = H.el('table'); table.appendChild(tbody); table.rows = [tr];
    const D = (typeof document !== 'undefined') ? document : global.document;
    D.body.appendChild(table);
    const key = F.autoPdfKeyOf(pdf);
    truthy(/AI生成应用承诺函/.test(key), '★ 键里必须是紧邻控件的标题（AI生成应用承诺函）');
    truthy(!/互联网信息服务算法备案合作证明/.test(key), '不许拿最左那格当这个名字（会把两个字段的地址记混）');
    D.body.removeChild(table);
  });

  await test('★ 2.0.15：同一个控件换了地址，仍然要更新（不是一律拒绝）', () => {
    const D = (typeof document !== 'undefined') ? document : global.document;
    const sp = H.el('span', { class: 'content-pdf' }, [H.txt('PDF')]);
    D.body.appendChild(sp);
    F.rememberAutoPdf(sp, 'https://x.test/cdn/v1.pdf');
    F.rememberAutoPdf(sp, 'https://x.test/cdn/v2.pdf');
    eq(F.autoPdfOf(sp), 'https://x.test/cdn/v2.pdf', '★ 重新抓到的地址要覆盖旧的（字段确实换了 PDF）');
    D.body.removeChild(sp);
  });

  await test('★ 2.0.15：后台只认「本页开出来的」标签（openerTabId 对不上就不认领）', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'background', 'service-worker.js'), 'utf8');
    truthy(/function isOurs\(tab\)[\s\S]{0,320}tab\.openerTabId == null \|\| tab\.openerTabId !== tabId/.test(src),
      '认领判据必须比对 openerTabId（用户自己开的标签 openerTabId 为空）');
    truthy(/st\.onCreated = \(tab\) => \{\s*\n\s*if \(st\.done\) return;/.test(src),
      'onCreated 先看本轮是否已收工');
    truthy(/if \(!isOurs\(tab\)\) \{/.test(src),
      'onCreated 认领前必须过 isOurs，不再无条件认领第一个新标签');
    truthy(/if \(id !== st\.createdId\) return;/.test(src),
      '★ onUpdated 只更新已认下的那张（2.0.22.6：更新事件也会送到早就存在的标签，不能在这里认领）');
    truthy(/const PDF_GRAB_BY_TAB = new Map\(\)/.test(src), '每页同时只允许一个抓取窗口');
    truthy(/prevTab\.finish\(''\)/.test(src), '★ 同一页开新窗口时要先让上一个收工（否则它抢走新标签）');
    truthy(/if \(st\.click\) \{\s*if \(!grabSynthFresh\(st\)\) return false;/.test(src),
      '替用户点的那次只认「我方合成点击后无用户手势」的产物（不再用 1.2 秒短窗）');
  });

  suite('2.0.6.5 需求②：PDF 条目走 OCR 管线（发的是 OCR_PDF）');

  await test('★ 值格里的 PDF 链接 ⇒ 建 `kind:pdf` 条目，且发出去的是 `kh:ocr:pdf`', () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const before = sent().length;
    const a = pdfRow([link('https://x.test/a.pdf')]);
    O.build({}, {}, [hitOf(a)]);
    const items = O.items();
    eq(items.length, 1, 'PDF 也进条目表（与图片共用面板、缓存与额度）');
    eq(items[0].kind, 'pdf');
    eq(items[0].src, 'https://x.test/a.pdf');
    const last = sent()[sent().length - 1];
    eq(sent().length - before, 1, '必须真的发出去一条请求');
    eq(last.type, 'kh:ocr:pdf', '★ 类型必须是 OCR_PDF（离线引擎读不了 PDF，别让它白跑）');
    eq(last.src, 'https://x.test/a.pdf');
    truthy(!last.dataUrl, 'PDF 不搬图片字节（offscreen 自己去 fetch）');
  });

  await test('★ 没开「识别图片文字」的规则：PDF 也不采集（口径与图片一致）', () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const a = pdfRow([link('https://x.test/off.pdf')], { imgOcr: false });
    O.build({}, {}, [hitOf(a)]);
    eq(O.items().length, 0, '开关关着就不该有任何条目');
  });

  await test('★ 回执只有行文本 ⇒ `lineList` 统一成 `[{t}]`，`#表` 就能进重要笔记', () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const a = pdfRow([link('https://x.test/cert.pdf')]);
    O.build({}, {}, [hitOf(a)]);
    const it = O.items()[0];
    const text = '软件名称：某系统\n登记号：2025SR0456628\n著作权人：北京山禾不动产管理有限公司';
    O._onResult({
      requestId: sent()[sent().length - 1].requestId, ok: true, via: 'pdf',
      src: 'https://x.test/cert.pdf', text: text,
      lines: text.split('\n'), pages: 2, confidence: 0, ocrMs: 12
    });
    eq(it.state, 'done');
    eq(it.lineList.length, 3, '★ 每行一条（没有单元格坐标，重要笔记按行号取值）');
    eq(it.lineList[1].t, '登记号：2025SR0456628');
    eq(it.pages, 2, '页数要落下来（面板/诊断要看）');
    truthy(it.matched.length >= 1, '命中判定照常走（与图片同一套 judgeInfo）');
    const rows = N.ocrExtraRows({ pinId: 'kPdf', imgOcr: true, imgOcrKeyword: '登记号#表' });
    eq(rows.length, 1, '★ `登记号#表` 对 PDF 也加得出表格行');
    eq(rows[0].label, '登记号');
    eq(rows[0].value, '2025SR0456628', '值不许把下一行（著作权人）吞进来');
  });

  await test('★ P4：PDF 缓存命中重建后，页数/空结果原因/警告等元数据不许丢', () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const a = pdfRow([link('https://x.test/meta.pdf')]);
    O.build({}, {}, [hitOf(a)]);
    const it = O.items()[0];
    const text = '证书\n登记号：2025SR0456628';
    O._onResult({
      requestId: sent()[sent().length - 1].requestId, ok: true, via: 'pdf',
      src: 'https://x.test/meta.pdf', text: text, lines: text.split('\n'),
      pages: 3, confidence: 0, ocrMs: 12, reason: 'partial', warnings: ['第二页方向可疑', '仅取前两页']
    });
    eq(it.pages, 3, '首次结果页数落下来');
    eq(it.emptyReason, 'partial', '首次结果空结果原因落下来');
    eq(it.warnings.length, 2, '首次结果警告落下来');

    const sentBefore = sent().length;
    O.build({}, {}, [hitOf(a)]);
    const rebuilt = O.items()[0];
    eq(sent().length, sentBefore, '命中缓存，不重新 OCR');
    eq(rebuilt.state, 'done', '重建后保持完成态');
    eq(rebuilt.pages, 3, '★ 重建后页数仍在（否则面板/诊断看到 0 页）');
    eq(rebuilt.emptyReason, 'partial', '★ 重建后空结果原因仍在');
    eq(rebuilt.warnings.join('|'), '第二页方向可疑|仅取前两页', '★ 重建后警告仍在');
    eq(rebuilt.text, text, '正文当然也要在');
    eq(rebuilt.lineList.length, 2, '行文本缓存也保持原样');
  });

  await test('★ m12710：PDF 认不出证书标题时，#比 只取登记号；著作权人已不 OCR 提取', () => {
    KH.features.get('img-ocr').clear(null, { reason: 'destroy' });
    const a = pdfRow([link('https://x.test/plain.pdf')],
      { imgOcrKeyword: '著作权人#比|登记号#比', fetchLabels: '报告|著作权人|登记号' });
    O.build({}, {}, [hitOf(a)]);
    eq(O.items().length, 1, 'PDF 要建出条目（否则后面根本无从比对）');
    const it = O.items()[0];
    const text = '著作权人：北京山禾不动产管理有限公司\n登记号：2025SR0456628';
    O._onResult({
      requestId: sent()[sent().length - 1].requestId, ok: true, via: 'pdf',
      src: 'https://x.test/plain.pdf', text: text, lines: text.split('\n'),
      pages: 1, confidence: 0, ocrMs: 8
    });
    eq(KH.OcrAuto.rowsFor(it).length, 0, '前提：没有证书标题 ⇒ 结构化抽行一条都没有');
    const owner = (it.cmpReqs || []).filter((r) => r.name === '著作权人')[0];
    truthy(owner, '著作权人这一项要进比对清单');
    eq(owner.values.length, 0, '著作权人 OCR 自动提取已退场：官方核验回写前基准为空，普通 PDF 兜底也不再猜著作权人');
    truthy(owner.values.every((v) => String(v).indexOf('\u0001') < 0),
      '值里不许混进 PDF 占位串（那会把「没取到」说成「有值但不同」）');
    const reg = (it.cmpReqs || []).filter((r) => r.name === '登记号')[0];
    truthy(reg && reg.values.some((v) => String(v).toLowerCase().indexOf('2025sr0456628') >= 0),
      '★ 登记号要能从这条 PDF 的文本里取到（结构化抽行认不出文档类型时的兜底）');
  });

  suite('2.0.6.5 需求② + 2.0.23.33：PDF 占位框色与图片同一套判决');

  const span = () => H.el('span', { 'class': 'khin-pdf', 'data-khpdf': 'https://x.test/p.pdf' }, [H.txt('PDF')]);
  const has = (el, cls) => el.classList.contains(cls);

  await test('★ 命中 ⇒ 红框，且悬停说得出命中词', () => {
    const el = span();
    N.markPdf(el, { kind: 'pdf', src: 'https://x.test/p.pdf', state: 'done', text: '登记号：1', matched: [{ text: '登记号' }] });
    truthy(has(el, 'khin-pdfhit'), '命中挂红框');
    falsy(has(el, 'khin-pdfmiss') || has(el, 'khin-pdfbusy') || has(el, 'khin-pdffail'), '四态互斥');
    truthy(String(el.getAttribute('title') || '').indexOf('登记号') >= 0, '悬停要说出命中的是哪个词');
  });

  await test('★ 读完没命中：无比对⇒中性灰；比对一致⇒绿框；抽不出字要说"可能是扫描件"', () => {
    const el = span();
    N.markPdf(el, { kind: 'pdf', src: 'https://x.test/p.pdf', state: 'done', text: '别的字', matched: [] });
    truthy(has(el, 'khin-pdfneutral'), '没配比对又没命中 ⇒ 中性灰实线（不判安全）');
    falsy(has(el, 'khin-pdfmiss'), '无比对时未命中不许挂绿框');
    truthy(String(el.getAttribute('title') || '').indexOf('未命中') >= 0);
    /* 2.0.23.33：PDF 与图片一致 —— 比对成功且未命中才是绿框，悬停两维都说出来（旧版 PDF 这里只说未命中）。 */
    const same = span();
    N.markPdf(same, { kind: 'pdf', src: 'https://x.test/same.pdf', state: 'done', text: '别的字', matched: [],
      cmp: { state: 'same', items: [{ name: '著作权人', kind: 'need', ok: true, tried: ['A公司'], values: 1 }], missing: [] } });
    truthy(has(same, 'khin-pdfmiss'), '比对成功且未命中 ⇒ 绿框');
    falsy(has(same, 'khin-pdfneutral') || has(same, 'khin-pdfhit'), '绿框互斥');
    const st = String(same.getAttribute('title') || '');
    truthy(st.indexOf('比对一致') >= 0, '★ 悬停要说出比对一致：' + st);
    truthy(st.indexOf('未命中') >= 0, '★ 悬停同时说出命中判定未命中：' + st);
    const empty = span();
    N.markPdf(empty, { kind: 'pdf', src: 'https://x.test/q.pdf', state: 'done', text: '', matched: [] });
    truthy(has(empty, 'khin-pdfneutral'), '一个字没抽到也是读完的中性灰实线（不是蓝框，也不是绿框）');
    falsy(has(empty, 'khin-pdfmiss') || has(empty, 'khin-pdfbusy') || has(empty, 'khin-pdffail'), '中性灰与忙碌/失败互斥');
    truthy(String(empty.getAttribute('title') || '').indexOf('扫描件') >= 0, '要把"可能是扫描件"说出来，用户才知道为什么');
  });

  await test('★ 2.0.23.34 PDF 动态词未命中同样只补简短核对来源，不列未命中的值', () => {
    const el = span();
    N.markPdf(el, { kind: 'pdf', src: 'https://x.test/d.pdf', state: 'done', text: '承诺函正文', matched: [],
      label: '承诺函', need: ['某科技有限公司', '另一家公司'], needWant: ['开发者'], needMissingValues: ['某科技有限公司', '另一家公司'] });
    eq(String(el.getAttribute('title') || ''), '已读完，未命中（已核对：开发者 → 承诺函）', 'PDF 与图片同一份短来源，不罗列未命中的动态值');
    const noValue = span();
    N.markPdf(noValue, { kind: 'pdf', src: 'https://x.test/e.pdf', state: 'done', text: '承诺函正文', matched: [],
      label: '承诺函', need: [], needWant: ['开发者'], needMissing: ['开发者'] });
    eq(String(noValue.getAttribute('title') || ''), '已读完，未命中', '值没取到时没有真正核对过，不写已核对，也不罗列缺失字段');
  });

  await test('★ 排队/在读 ⇒ 蓝框；失败 ⇒ 灰虚线框（不借绿框）+ 失败原因', () => {
    const busy = span();
    N.markPdf(busy, { kind: 'pdf', src: 'https://x.test/p.pdf', state: 'pending' });
    truthy(has(busy, 'khin-pdfbusy'), '在途挂蓝框');
    const bad = span();
    N.markPdf(bad, { kind: 'pdf', src: 'https://x.test/p.pdf', state: 'fail', error: '取不回来' });
    truthy(has(bad, 'khin-pdffail'), '失败挂灰虚线（2.0.16.2：绿框=读完了没命中，不能被失败借用）');
    falsy(has(bad, 'khin-pdfmiss') || has(bad, 'khin-pdfbusy') || has(bad, 'khin-pdfhit') || has(bad, 'khin-pdfneutral'), '失败不许挂其他状态');
    truthy(String(bad.getAttribute('title') || '').indexOf('取不回来') >= 0, '失败原因要如实说出来');
    N.markPdf(busy, null);
    falsy(has(busy, 'khin-pdfbusy'), '`it` 为空 ⇒ 三个状态框全清（换帧/无条目时不许留残影）');
  });

  /* 【2.0.23.33 · 用户口径】图片与 PDF 共用一张真值表：
   *   比对成功 + 未命中 ⇒ 绿；比对失败 + 未命中 ⇒ 红；比对成功 + 命中 ⇒ 红；
   *   比对失败 + 命中 ⇒ 红；未配置比对 + 未命中 ⇒ 中性灰实线；未配置比对 + 命中 ⇒ 红。
   * 悬停保留两项判定（比对在前、命中在后），不再一维吞掉另一维。 */
  await test('★ 2.0.23.33 框色真值表：图片与 PDF 逐行同口径，悬停同时给出两项判定', () => {
    const needOk = { name: '登记号', kind: 'need', ok: true, values: 1 };
    const needBad = { name: '登记号', kind: 'need', ok: false, values: 1, tried: ['2026SR0000001'] };
    const rows = [
      { name: '比对成功+未命中', cmp: { state: 'same', items: [needOk], missing: [] }, matched: [], cls: 'miss',
        want: ['比对一致', '未命中'], deny: ['比对不一致', '出现了'] },
      { name: '比对失败+未命中', cmp: { state: 'diff', items: [needBad], missing: ['登记号'] }, matched: [], cls: 'hit',
        want: ['比对不一致', '未命中'], deny: ['比对一致'] },
      { name: '比对成功+命中', cmp: { state: 'same', items: [needOk], missing: [] }, matched: [{ text: '交友' }], cls: 'hit',
        want: ['比对一致', '出现了', '交友'], deny: ['未命中'] },
      { name: '比对失败+命中', cmp: { state: 'diff', items: [needBad], missing: ['登记号'] }, matched: [{ text: '交友' }], cls: 'hit',
        want: ['比对不一致', '出现了', '交友'], deny: ['比对一致', '未命中'] },
      { name: '未配置比对+未命中', matched: [], cls: 'neutral',
        want: ['未命中'], deny: ['比对一致', '比对不一致', '出现了'] },
      { name: '未配置比对+命中', matched: [{ text: '交友' }], cls: 'hit',
        want: ['出现了', '交友'], deny: ['比对一致', '比对不一致', '未命中'] }
    ];
    /* 图片：走面板真实落类路径 applyImgMarks，并校验 title。 */
    const p = Object.create(N.panel);
    const body = H.el('div');
    for (let i = 0; i < rows.length; i++) {
      const im = H.el('img');
      im.setAttribute('src', 'https://ex.com/truth-' + i + '.png');
      const td = H.el('td');
      td.appendChild(im);
      body.appendChild(td);
    }
    p.bodyEl = body;
    p.imgItems = rows.map((r, i) => Object.assign({ key: 'r|t' + i, src: 'https://ex.com/truth-' + i + '.png', state: 'done', text: 't' }, r.cmp ? { cmp: r.cmp } : {}, { matched: r.matched }));
    p.applyImgMarks();
    const ims = p.bodyEl.querySelectorAll('img');
    rows.forEach((r, i) => {
      const cl = ims[i].classList;
      eq(cl.contains('khin-img' + r.cls), true, '图片「' + r.name + '」应挂 khin-img' + r.cls);
      ['hit', 'miss', 'neutral', 'fail', 'busy'].filter((k) => k !== r.cls).forEach((k) => {
        eq(cl.contains('khin-img' + k), false, '图片「' + r.name + '」不许同时挂 khin-img' + k);
      });
      const tip = String(ims[i].title || '');
      r.want.forEach((w) => truthy(tip.indexOf(w) >= 0, '图片「' + r.name + '」悬停要有「' + w + '」：' + tip));
      r.deny.forEach((w) => truthy(tip.indexOf(w) < 0, '图片「' + r.name + '」悬停不许出现「' + w + '」：' + tip));
    });
    /* 悬停顺序：比对结论在前、命中结论在后。 */
    const both = String(ims[2].title || '');
    truthy(both.indexOf('比对一致') < both.indexOf('交友'), '悬停先比对后命中：' + both);
    /* PDF：同一张表逐个 markPdf，类名换前缀，断言完全一致。 */
    rows.forEach((r, i) => {
      const el = span();
      N.markPdf(el, Object.assign({ kind: 'pdf', src: 'https://x.test/truth-' + i + '.pdf', state: 'done', text: 't' }, r.cmp ? { cmp: r.cmp } : {}, { matched: r.matched }));
      eq(has(el, 'khin-pdf' + r.cls), true, 'PDF「' + r.name + '」应挂 khin-pdf' + r.cls);
      ['hit', 'miss', 'neutral', 'fail', 'busy'].filter((k) => k !== r.cls).forEach((k) => {
        eq(has(el, 'khin-pdf' + k), false, 'PDF「' + r.name + '」不许同时挂 khin-pdf' + k);
      });
      const tip = String(el.getAttribute('title') || '');
      r.want.forEach((w) => truthy(tip.indexOf(w) >= 0, 'PDF「' + r.name + '」悬停要有「' + w + '」：' + tip));
      r.deny.forEach((w) => truthy(tip.indexOf(w) < 0, 'PDF「' + r.name + '」悬停不许出现「' + w + '」：' + tip));
    });
    /* 同一元素跨轮重标必须清掉旧结论色与旧说明（先红后中性灰）。 */
    const reuse = span();
    N.markPdf(reuse, { kind: 'pdf', src: 'https://x.test/r.pdf', state: 'done', text: 't', matched: [{ text: '旧命中词' }] });
    truthy(has(reuse, 'khin-pdfhit'), '前提：先标成红框');
    N.markPdf(reuse, { kind: 'pdf', src: 'https://x.test/r.pdf', state: 'done', text: 't', matched: [] });
    truthy(has(reuse, 'khin-pdfneutral'), '重标成中性灰');
    falsy(has(reuse, 'khin-pdfhit'), '红框要摘掉');
    falsy(String(reuse.getAttribute('title') || '').indexOf('旧命中词') >= 0, '旧命中词不许留在 title');
    /* CSS 侧：中性灰实线对图片/PDF 都必须有描边规则（不能只改类名不改样式）。 */
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'important-note.js'), 'utf8');
    truthy(/\.khin-item-note \.khin-imgneutral \{[^}]*outline: 2px solid #[0-9a-f]{6}/i.test(src), '★ 图片中性灰要有实线描边');
    truthy(/\.khin-pdf\.khin-pdfneutral \{[^}]*box-shadow: inset 0 0 0 2px #[0-9a-f]{6}/i.test(src), '★ PDF 中性灰要有实线内框');
  });

  await test('★ 抓到的相对地址要绝对化：页面把 assets/x.pdf 交给 window.open 是常态', () => {
    eq(F.absPdfUrl('assets/attachment.pdf'), new URL('assets/attachment.pdf', location.href).href,
      '相对地址必须按当前页解析，否则面板里存的是用不了的短地址');
    eq(F.absPdfUrl('  assets/a.pdf  '), new URL('assets/a.pdf', location.href).href, '两侧空白要剪掉');
    eq(F.absPdfUrl('https://cdn.test/a.pdf'), 'https://cdn.test/a.pdf', '已经是绝对地址就原样留着');
    eq(F.absPdfUrl('javascript:void(0)'), '', '脚本伪地址不许当 PDF 地址');
  });
  await test('★ 一行里有多个标题格：值格归紧邻它的那个标题，不被行首格抢走', () => {
    const fs2 = require('fs');
    const p2 = require('path');
    const s2 = fs2.readFileSync(p2.join(__dirname, '..', '..', 'src', 'features', 'img-ocr.js'), 'utf8');
    truthy(/function rowLabelTexts\(cell\)/.test(s2), '要能取到这一格左边这一行里的所有标题格文本');
    truthy(/const rls = rowLabelTexts\(cell\);/.test(s2), '先收集本行所有标题格');
    truthy(/const near = rls\[rls.length - 1\];/.test(s2), '紧邻本值的标题格 = 本行最后一个标题格');
    truthy(/if \(conf\.indexOf\(near\) >= 0\) return false;/.test(s2), '值格归紧邻标题 ⇒ 别的字段不许认领');
    truthy(/function twoLabelRowCells\(fields\)/.test(s2), '紧邻标题的字段要单独补上它的值格');
    truthy(/const extra = twoLabelRowCells\(fields\);/.test(s2), 'cellsForHit 要调用这个补格逻辑');
    truthy(/\(f\.cells \|\| \[\]\)\.concat\(extra\.get\(f\) \|\| \[\]\)/.test(s2), '字段自己的格 + 补的格都要抓');
  });
  /* 等一拍：抓取回填的重算定时器还挂着，别让它落到后面的用例里（会污染调度器断言） */
  await new Promise((r) => setTimeout(r, 250));
  KH.rebuild = savedRebuild;
};
