/**
 * 2.0.23.39 · 方案一：不点击、不弹查看器，先从 PDF 控件自身已有的信息里直读地址。
 * 约束：只有被自动识别规则标成 PDF 的控件才读扩展属性；直读不到才回退旧的自动点击抓取，
 * 老链接、同格多 PDF 的控件归属都不改。
 */
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const readSrc = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const ABS = 'https://example.com';

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const F = KH.Fetch;
  const origSend = chrome.runtime.sendMessage;

  /** 只替身直读核验消息，其他消息照旧交给 bootstrap；返回本次直读调用记录 */
  async function withProbe(reply, fn) {
    const calls = [];
    chrome.runtime.sendMessage = function (msg, cb) {
      if (msg && msg.type === 'kh:pdf:directProbe') {
        calls.push(msg);
        if (typeof cb === 'function') cb(typeof reply === 'function' ? reply(msg) : reply);
        return 'direct-probe';
      }
      return origSend.call(chrome.runtime, msg, cb);
    };
    try { return await fn(calls); } finally { chrome.runtime.sendMessage = origSend; }
  }

  suite('2.0.23.39 · 方案一：PDF 控件直读地址（不点击、不弹出查看器）');

  await test('★ span.content-pdf 自带 data-pdf ⇒ 直接出真地址占位，不点控件、不发抓取请求', async () => {
    let clicked = 0;
    const span = H.el('span', { class: 'content-pdf', 'data-pdf': '/files/app.pdf?v=2' }, [H.txt('PDF')]);
    span.addEventListener('click', () => { clicked++; });
    const url = ABS + '/files/app.pdf?v=2';
    eq(F.pdfRefOf(span), url, '★ 控件点名 PDF 且自带地址 ⇒ 同步直读');
    eq(F.directPdfCandidatesOf(span)[0], url, '候选地址绝对化');
    await withProbe({ ok: false, url: '' }, async (calls) => {
      const mark = F.pdfPlaceholder(span);
      truthy(mark && mark.indexOf('KHPDF') >= 0, '照常落占位');
      truthy(F.restoreImgs(mark).indexOf('data-khpdf="' + url + '"') >= 0, '★ 占位里直接是真地址');
      eq(calls.length, 0, '★ 已有直读地址，不走后台直读核验');
      eq(clicked, 0, '★ 不触发控件点击（不会弹同页查看器）');
    });
  });

  await test('★ 只有明确标成 PDF 的控件才读取 data-url / data-href / onclick；普通元素不误读', () => {
    const byUrl = H.el('span', { class: 'content-pdf', 'data-url': '/api/file?id=11' }, [H.txt('查看')]);
    eq(F.directPdfCandidatesOf(byUrl).join('|'), ABS + '/api/file?id=11', '无 .pdf 后缀也先收为待核验候选');
    const byHref = H.el('button', { class: 'doc content-pdf', 'data-href': './files/scan.pdf#page=2' }, [H.txt('PDF')]);
    eq(F.pdfRefOf(byHref), ABS + '/a/files/scan.pdf#page=2', '相对 data-href 直读并保留锚点');
    const byClick = H.el('span', { class: 'content-pdf', onclick: "openPdf('/files/onclick.pdf?k=1')" }, [H.txt('PDF')]);
    truthy(F.directPdfCandidatesOf(byClick).indexOf(ABS + '/files/onclick.pdf?k=1') >= 0, 'onclick 里的地址也是已有信息，不执行点击');
    const byClickEndpoint = H.el('span', { class: 'content-pdf', onclick: "openDoc('/api/open?doc=7')" }, [H.txt('PDF')]);
    truthy(F.directPdfCandidatesOf(byClickEndpoint).indexOf(ABS + '/api/open?doc=7') >= 0, 'onclick 里的下载入口同样可核验');
    const plain = H.el('span', { 'data-url': '/files/not-a-pdf.pdf' }, [H.txt('普通文本')]);
    eq(F.directPdfCandidatesOf(plain).length, 0, '★ 页面没标成 PDF 的普通元素不读扩展属性');
    eq(F.pdfRefOf(plain), '', '普通元素不会被当 PDF 控件');
    const fake = H.el('span', { class: 'content-pdf', 'data-pdf': 'true', 'data-url': 'javascript:void(0)' }, [H.txt('PDF')]);
    eq(F.directPdfCandidatesOf(fake).length, 0, '标记值 / 脚本伪协议不当作地址');
  });

  await test('★ data-url 指向无 .pdf 后缀的下载入口 ⇒ 后台只读核验通过后记地址，仍不点击', async () => {
    let clicked = 0;
    const span = H.el('span', { class: 'content-pdf', 'data-url': '/api/download?id=9' }, [H.txt('查看')]);
    span.addEventListener('click', () => { clicked++; });
    const url = ABS + '/api/download?id=9';
    await withProbe({ ok: true, url: url }, async (calls) => {
      const first = F.pdfPlaceholder(span);
      truthy(first && first.indexOf('KHPDF') >= 0, '核验前先出等待占位');
      eq(calls.length, 1, '会发且只发一次直读核验');
      eq(calls[0].type, 'kh:pdf:directProbe');
      eq((calls[0].urls || []).join('|'), url, '候选交给后台验 %PDF-');
      eq(F.autoPdfOf(span), url, '★ 核验通过后地址挂到本控件');
      const html = F.restoreImgs(F.pdfPlaceholder(span));
      truthy(html.indexOf('data-khpdf="' + url + '"') >= 0, '下一次出占位就是真地址');
      eq(clicked, 0, '★ 全程不点击页面控件');
    });
  });

  await test('★ 同一单元格多份 PDF：各自直读/各自核验，地址不互换、不合并丢条目', async () => {
    const one = H.el('span', { class: 'content-pdf', 'data-pdf': '/files/one.pdf' }, [H.txt('PDF')]);
    const two = H.el('span', { class: 'content-pdf', 'data-pdf': '/files/two.pdf' }, [H.txt('PDF')]);
    const three = H.el('span', { class: 'content-pdf', 'data-url': '/api/file?id=3' }, [H.txt('查看')]);
    const td = H.el('td', {}, [one, two, three]);
    const url3 = ABS + '/api/file?id=3';
    await withProbe((msg) => ({ ok: msg.urls && msg.urls[0] === url3, url: url3 }), async (calls) => {
      const got = F.cellText(td, false);
      const html = F.restoreImgs(got);
      truthy(html.indexOf('data-khpdf="' + ABS + '/files/one.pdf"') >= 0, '第一份仍是自己的地址');
      truthy(html.indexOf('data-khpdf="' + ABS + '/files/two.pdf"') >= 0, '第二份仍是自己的地址');
      truthy(html.indexOf('data-khpdf="' + url3 + '"') >= 0, '第三份经只读核验后回填');
      eq(F.autoPdfOf(one), '', '直读第一份不写进后台抓取缓存');
      eq(F.autoPdfOf(three), url3, '只给需要核验的第三份记住地址');
      eq(calls.length, 1, '只有无扩展名入口走一次核验');
    });
  });

  await test('★ 识别条目也接直读地址：三份同格 PDF 不因没有旧抓取缓存而漏 OCR', async () => {
    const one = H.el('span', { class: 'content-pdf', 'data-pdf': '/files/one.pdf' }, [H.txt('PDF')]);
    const two = H.el('span', { class: 'content-pdf', 'data-pdf': '/files/two.pdf' }, [H.txt('PDF')]);
    const three = H.el('button', { class: 'doc content-pdf', 'data-url': '/api/file?id=3' }, [H.txt('查看')]);
    const td = H.el('td', {}, [one, two, three]);
    const url3 = ABS + '/api/file?id=3';
    await withProbe((msg) => ({ ok: msg.urls && msg.urls[0] === url3, url: url3 }), async () => {
      F.cellText(td, false);
      const got = KH.ImgOcr.collectPdfs({ ruleId: 'k', meta: { imgOcrMax: 0 } }, [
        { label: '执业证书', cells: [td] }
      ]);
      eq(got.length, 3, '★ 三份直读 PDF 各自成为一个识别条目（不被图片额度截掉）');
      eq(got.map((g) => g.label).join('|'), '执业证书|执业证书|执业证书', '三份都挂同一字段标题');
      eq(got.map((g) => g.src).join('|'),
        [ABS + '/files/one.pdf', ABS + '/files/two.pdf', url3].join('|'),
        '★ 每份条目仍是自己控件的地址，顺序不串');
    });
  });

  await test('★ 直读失败/核验不通过必须回退旧自动点击，且直读路径不调用 click/dispatchEvent', () => {
    const src = readSrc('src/features/fetch.js');
    const kick = (src.match(/function kickAutoPdf\(el\) \{[\s\S]*?\n  \}/) || [''])[0];
    const probe = (src.match(/function startDirectPdfProbe\(host, cands\) \{[\s\S]*?\n  \}/) || [''])[0];
    truthy(!!kick && !!probe, '能读到直读入口与核验函数');
    truthy(/enqueueAutoPdfGrab\(host\)/.test(kick), '无候选/无探测能力时回退旧队列');
    truthy(/enqueueAutoPdfGrab\(host\)/.test(probe), '核验失败/超时也回退旧队列');
    falsy(/\.click\(|dispatchEvent/.test(kick), '入口不触发点击');
    falsy(/\.click\(|dispatchEvent/.test(probe), '核验阶段不触发点击');
    const sw = readSrc('background/service-worker.js');
    const direct = (sw.match(/async function pdfDirectProbe\(msg, sender\) \{[\s\S]*?\n\}/) || [''])[0];
    truthy(!!direct, '后台存在只读直读核验');
    truthy(/await headIsPdf\(target\.href, pageUrl\)/.test(direct), '只做 headIsPdf 形态核验');
    truthy(/isPrivateHost\(target\.hostname\)/.test(direct), '跨源候选拒绝本机/内网地址，防借扩展探测内网');
    falsy(/\.click\(|dispatchEvent|openGrabWindow/.test(direct), '后台核验不点击页面、不开抓取窗口');
  });
};
