/* tests/specs/pdf-crosspage.test.js — 旧页 PDF 卡住时必须真正中止，不能拖死新页
 * 执行 offscreen/ocr.js：旧页 PDF 挂起的网络请求要收到 abort；旧页 PDF 卡在解析 Worker
 * 要被 terminate 并立即回 cancelled；旧页排队项直接回 cancelled，新页 PDF 马上能完成。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;

const root = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(root, 'offscreen/ocr.js'), 'utf8');
const MSG = {
  OCR_RESULT: 'kh:ocr:result', OCR_PROGRESS: 'kh:ocr:progress',
  OCR_PDF: 'kh:ocr:pdf', OCR_CANCEL: 'kh:ocr:cancel', OCR_IMAGE: 'kh:ocr:image', OCR_DEBUG: 'kh:ocr:debug'
};
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms || 0));

function makeOffscreen(opts) {
  const o = opts || {};
  const ref = { listener: null };
  const posts = [];
  const workers = [];
  const fetches = [];
  class FakeWorker {
    constructor(url) {
      this.url = url; this.terminated = false; this.messages = [];
      this.index = workers.length;
      workers.push(this);
    }
    postMessage(msg) {
      this.messages.push(msg);
      if (o.onWorkerPost) o.onWorkerPost(this, msg);
    }
    terminate() { this.terminated = true; }
  }
  function fakeFetch(url, init) {
    const rec = { url: url, init: init, signal: init && init.signal, aborted: false, settled: false };
    fetches.push(rec);
    if (o.fetch) return o.fetch(url, init, rec);
    const body = new Uint8Array([1, 2, 3, 4]).buffer;
    return Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(body) });
  }
  const sandbox = {
    console: console, setTimeout: setTimeout, clearTimeout: clearTimeout,
    setInterval: setInterval, clearInterval: clearInterval,
    AbortController: AbortController, Worker: FakeWorker, fetch: fakeFetch,
    performance: { now: () => Date.now() },
    chrome: {
      runtime: {
        id: 'ext-test',
        getURL: (p) => 'chrome-extension://ext-test/' + p,
        onMessage: { addListener: (fn) => { ref.listener = fn; } },
        sendMessage: (m) => { posts.push(Object.assign({}, m)); }
      }
    }
  };
  sandbox.self = sandbox;
  sandbox.KH = { MSG: MSG };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'offscreen/ocr.js' });
  const sender = { id: 'ext-test', url: 'chrome-extension://ext-test/offscreen/ocr.html' };
  const send = (msg) => new Promise((resolve) => {
    const input = Object.assign({ to: 'offscreen' }, msg);
    const ret = ref.listener(input, sender, resolve);
    if (ret !== true) resolve({ ok: false, noListener: true });
  });
  return { send: send, posts: posts, workers: workers, fetches: fetches, sandbox: sandbox };
}

module.exports = async function run() {
  suite('PDF 跨页不卡死：旧页 fetch/Worker/排队项真正中止');

  await test('★ 旧页 fetch 挂起时切页：请求收到 abort，旧页排队 PDF 立即回 cancelled，新页不必等旧请求', async () => {
    const off = makeOffscreen({
      fetch: (url, init, rec) => {
        if (url.indexOf('/old1.pdf') >= 0) {
          return new Promise((resolve, reject) => {
            rec.reject = reject;
            if (init && init.signal) init.signal.addEventListener('abort', () => {
              rec.aborted = true;
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            }, { once: true });
          });
        }
        const body = new Uint8Array([1, 2, 3, 4]).buffer;
        return Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(body) });
      },
      onWorkerPost: (w, msg) => {
        if (msg && msg.type === 'extract') setTimeout(() => w.onmessage({ data: { id: msg.id, ok: true, out: { lines: ['新页 PDF 文本'] } } }), 0);
      }
    });
    const ack1 = await off.send({ type: MSG.OCR_PDF, requestId: 'old1', tabId: 1, pageId: 'p-old', src: 'https://example.test/old1.pdf' });
    truthy(ack1 && ack1.ok !== false, '旧页正在跑的 PDF 入队即回执');
    await tick(10);
    eq(off.fetches.length, 1, '旧页第一份开始 fetch');
    truthy(off.fetches[0].signal, '旧页 fetch 必须带 abort signal');
    truthy(!off.fetches[0].aborted, '切页前旧页请求尚未被中止');

    await off.send({ type: MSG.OCR_PDF, requestId: 'old2', tabId: 1, pageId: 'p-old', src: 'https://example.test/old2.pdf' });
    await off.send({ type: MSG.OCR_PDF, requestId: 'new1', tabId: 1, pageId: 'p-new', src: 'https://example.test/new1.pdf' });
    eq(off.fetches.length, 1, 'PDF 串行：旧页排队项与新页都不能越过当前任务');

    const cancel = await off.send({ type: MSG.OCR_CANCEL, tabId: 1, pageId: 'p-old' });
    truthy(cancel && cancel.ok, '取消回执正常');
    truthy(Array.isArray(cancel.activeRequestIds) && cancel.activeRequestIds.indexOf('old1') >= 0, '取消回执要报告真正在跑的旧页 PDF');
    await tick(30);
    truthy(off.fetches[0].aborted, '旧页挂起的 fetch 必须被 abort，不能占着串行队列');
    truthy(off.fetches.every((f) => f.url.indexOf('/old2.pdf') < 0), '旧页排队 PDF 被摘除，不应再发网络请求');
    const resultOf = (id) => off.posts.filter((p) => p.type === MSG.OCR_RESULT && p.requestId === id);
    const old1 = resultOf('old1'), old2 = resultOf('old2'), fresh = resultOf('new1');
    truthy(old1.length === 1 && old1[0].ok === false && old1[0].code === 'cancelled', '旧页在跑 PDF 以 cancelled 收口');
    truthy(old2.length === 1 && old2[0].ok === false && old2[0].code === 'cancelled', '旧页排队 PDF 立即回 cancelled');
    truthy(fresh.length === 1 && fresh[0].ok === true && fresh[0].lines.join('') === '新页 PDF 文本', '新页 PDF 立即开始并成功返回文本');
    truthy(off.fetches.some((f) => f.url.indexOf('/new1.pdf') >= 0), '新页 fetch 真正开始');
    const newFetch = off.fetches.findIndex((f) => f.url.indexOf('/new1.pdf') >= 0);
    truthy(off.posts.findIndex((p) => p.requestId === 'old1' && p.type === MSG.OCR_RESULT) < off.posts.findIndex((p) => p.requestId === 'new1' && p.type === MSG.OCR_RESULT), '旧页中止收口在新页结果之前');
    eq(off.sandbox.__khOcrDebug().pdfCurrent, null, '新页完成后串行槽已释放');
    truthy(newFetch > 0);
  });

  await test('★ 旧页解析 Worker 卡死时切页：立即 terminate 旧 Worker、回 cancelled，排在新页后面的任务可完成', async () => {
    const off = makeOffscreen({
      onWorkerPost: (w, msg) => {
        if (!msg || msg.type !== 'extract') return;
        /* 第一个 Worker 模拟解析卡死：永不回消息，只能等 terminate。 */
        if (w.index === 0) return;
        setTimeout(() => w.onmessage({ data: { id: msg.id, ok: true, out: { lines: ['后页正常文本'] } } }), 0);
      }
    });
    const ack = await off.send({ type: MSG.OCR_PDF, requestId: 'stuck', tabId: 2, pageId: 'p-a', src: 'https://example.test/stuck.pdf' });
    truthy(ack && ack.ok !== false);
    await tick(15);
    eq(off.workers.length, 1, '旧页 PDF 已进入解析 Worker');
    const cur = off.sandbox.__khOcrDebug().pdfCurrent;
    truthy(cur && cur.requestId === 'stuck', '解析槽正被旧页卡住');
    await off.send({ type: MSG.OCR_PDF, requestId: 'next', tabId: 2, pageId: 'p-b', src: 'https://example.test/next.pdf' });
    eq(off.workers.length, 1, '旧页未退出前新页不能抢跑');
    const cancel = await off.send({ type: MSG.OCR_CANCEL, tabId: 2, pageId: 'p-a' });
    truthy(Array.isArray(cancel.activeRequestIds) && cancel.activeRequestIds.indexOf('stuck') >= 0, '取消回执要报告被 terminate 的解析任务');
    await tick(30);
    truthy(off.workers[0].terminated, '卡死的旧页解析 Worker 必须被 terminate');
    const stuck = off.posts.filter((p) => p.type === MSG.OCR_RESULT && p.requestId === 'stuck');
    truthy(stuck.length === 1 && stuck[0].ok === false && stuck[0].code === 'cancelled', '旧页 Worker 中止后立即回 cancelled，不拖到解析超时');
    eq(off.workers.length, 2, '旧 Worker 终止后新页立即创建自己的解析 Worker');
    const fresh = off.posts.filter((p) => p.type === MSG.OCR_RESULT && p.requestId === 'next');
    truthy(fresh.length === 1 && fresh[0].ok === true && fresh[0].lines.join('') === '后页正常文本', '新页 PDF 顺利完成');
    falsy(off.sandbox.__khOcrDebug().pdfCurrent, '完成或丢弃后当前 PDF 槽为空');
  });
};
