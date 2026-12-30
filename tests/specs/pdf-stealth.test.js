/**
 * 2.0.23.40 · 自动抓取同页 PDF 的“视觉静默”。
 *
 * 真实环境里地址只存在于点击后创建的站点查看器中，方案一直读拿不到；这里锁住回退自动点击的压制层：
 * ① 只对插件合成点击开启，用户手动点击不隐藏；
 * ② 新插入/刚显示的查看器弹层在同一个 MutationObserver 回调里被压住，页面可见性判断忽略本插件遮罩（仍能读地址）；
 * ③ 成功抓到后先点站点自己的关闭按钮，再撤隐藏；失败/超时只恢复、不关用户页面；
 * ④ 关闭失败时 fresh 根移除、原有复用根恢复快照；多个会话同时挂 token 时前一会话不得拆掉后一会话的遮罩。
 * 真浏览器里“从未显示过一帧”由 .tmp/probe-pdf-stealth.cjs 覆盖。
 */
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeStealthHarness(F) {
  const src = read('src/features/fetch.js');
  const start = src.indexOf('const VIEWER_SEL =');
  const end = src.indexOf('function pdfRefOf(', start);
  truthy(start > 0 && end > start, '要能定位到观察器与静默压制实现');
  const code = src.slice(start, end);
  const ATTR = 'data-pdf-stealth';
  const VIEWER_SEL = 'iframe[src],frame[src],embed[src],object[data]';
  const observers = [];
  const elements = [];
  const timers = new Map();
  let timerSeq = 0;
  let now = 1000000;
  let styleSeq = 0;
  let intervalTick = null;
  const SESSION = 'data-pdf-stealth-session';
  const KEEP = 'data-pdf-keep';
  const ROOT_SEL = [
    '.el-dialog__wrapper', '.el-dialog', '.el-overlay-dialog', '.el-overlay',
    '[role="dialog"]', '[aria-modal="true"]', '.ant-modal-root', '.ant-modal-wrap',
    '.ivu-modal-wrap', '.ivu-modal', '.van-popup', '.layui-layer', '.v-modal',
    '.ant-modal-mask', '.modal-backdrop', '.el-loading-mask', '.modal'
  ];
  const tokensOf = (v) => String(v || '').trim().split(/\s+/).filter(Boolean);
  const hasAttrToken = (el, name, token) => tokensOf(el.attrs && el.attrs[name]).indexOf(token) >= 0;
  function matchesSimple(el, raw) {
    let sel = String(raw || '').trim();
    if (!sel || !el || el.nodeType !== 1) return false;
    if (sel === '*') return true;
    const not = /:not\(([^)]*)\)/.exec(sel);
    if (not) {
      if (matchesSimple(el, not[1])) return false;
      sel = sel.replace(not[0], '');
    }
    for (const m of sel.matchAll(/\[([a-zA-Z0-9_-]+)(?:(\*=|=|~=)"([^"]*)")?\]/g)) {
      const name = m[1];
      const op = m[2];
      const want = m[3];
      const have = el.getAttribute(name);
      if (op === '*=') { if (have == null || have.indexOf(want) < 0) return false; }
      else if (op === '=' || op === '~=') {
        if (have == null) return false;
        if (op === '=' ? have !== want : tokensOf(have).indexOf(want) < 0) return false;
      } else if (have == null) return false;
    }
    sel = sel.replace(/\[[^\]]*\]/g, '');
    for (const m of sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)) if (tokensOf(el.attrs.class).indexOf(m[1]) < 0) return false;
    const tag = (/^[a-zA-Z][a-zA-Z0-9-]*/.exec(sel) || [])[0];
    if (tag && String(el.tagName).toLowerCase() !== tag.toLowerCase()) return false;
    return true;
  }
  function matchesAny(el, sel) {
    return String(sel || '').split(',').some((part) => matchesSimple(el, part));
  }
  class FakeMO {
    constructor(cb) { this.cb = cb; this.off = false; observers.push(this); }
    observe() {}
    disconnect() { this.off = true; }
  }
  function isViewer(el) {
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'object') return Object.prototype.hasOwnProperty.call(el.attrs, 'data');
    return ['iframe', 'frame', 'embed'].indexOf(tag) >= 0 && Object.prototype.hasOwnProperty.call(el.attrs, 'src');
  }
  function isConnected(el) {
    let n = el;
    while (n) { if (n === document.documentElement) return true; n = n.parentNode; }
    return false;
  }
  function walk(node, fn) {
    for (const c of (node.children || [])) { fn(c); walk(c, fn); }
  }
  function makeEl(tag, attrs, opts) {
    opts = opts || {};
    const el = {
      nodeType: 1, tagName: String(tag).toUpperCase(), children: [],
      attrs: Object.assign({}, attrs || {}), nodeValue: '', parentNode: null, shadowRoot: null,
      _visible: opts.visible !== false,
      _rect: opts.rect || { width: 0, height: 0 },
      _position: opts.position || '',
      onclick: opts.onclick || null,
      _close: !!opts.close,
      matches(sel) { return sel === VIEWER_SEL ? isViewer(el) : matchesAny(el, sel); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k); },
      setAttribute(k, v) { el.attrs[k] = String(v); },
      removeAttribute(k) { delete el.attrs[k]; },
      appendChild(c) {
        if (c.parentNode && c.parentNode.removeChild) c.parentNode.removeChild(c);
        c.parentNode = el; c.parentElement = el;
        el.children.push(c);
        if (c.nodeType === 1) registerTree(c);
        return c;
      },
      removeChild(c) {
        const i = el.children.indexOf(c);
        if (i >= 0) el.children.splice(i, 1);
        c.parentNode = null; c.parentElement = null;
        return c;
      },
      checkVisibility() {
        if (!el._visible) return false;
        let n = el;
        while (n) {
          if (n.attrs) {
            const st = String(n.attrs.style || '');
            if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(st)) return false;
            if (Object.prototype.hasOwnProperty.call(n.attrs, 'hidden')) return false;
            if (tokensOf(n.attrs[ATTR]).length) return false;
          }
          n = n.parentNode;
        }
        const activeSessions = elements.filter((x) => x.tagName === 'STYLE' && x.parentNode &&
          x.attrs[ATTR + '-style']).map((x) => x.attrs[ATTR + '-style']);
        const enabled = activeSessions.filter((t) => hasAttrToken(html, SESSION, t));
        if (enabled.length) {
          for (let x = el; x && x.nodeType === 1 && x !== html; x = x.parentNode) {
            const preempt = matchesAny(x, ROOT_SEL.join(',')) ||
              (String(x.tagName).toUpperCase() === 'DIALOG' && x.hasAttribute('open'));
            if (!preempt) continue;
            if (enabled.some((t) => !hasAttrToken(x, KEEP, t))) return false;
          }
        }
        return true;
      },
      getClientRects() { return el._visible ? [{ width: el._rect.width, height: el._rect.height }] : []; },
      getBoundingClientRect() { return el._rect; },
      click() { if (typeof el.onclick === 'function') el.onclick({ target: el, preventDefault() {} }); },
      closest() { return null; },
      querySelector(sel) {
        let hit = null;
        walk(el, (d) => { if (!hit && d._close && /close|关闭|headerbtn/i.test(sel)) hit = d; });
        return hit;
      },
      querySelectorAll(sel) {
        if (sel === '*') { const out = []; walk(el, (d) => out.push(d)); return out; }
        if (sel === VIEWER_SEL) { const out = []; walk(el, (d) => { if (isViewer(d)) out.push(d); }); return out; }
        return [];
      },
      get src() { return el.attrs.src || ''; },
      get data() { return el.attrs.data || ''; },
      get className() { return el.attrs.class || ''; },
      get id() { return el.attrs.id || ''; },
      get type() { return el.attrs.type || ''; },
      get tagNameLower() { return String(el.tagName).toLowerCase(); }
    };
    Object.defineProperty(el, 'isConnected', { get() { return isConnected(el); } });
    el.classList = {
      _list() { return String(el.attrs.class || '').split(/\s+/).filter(Boolean); },
      [Symbol.iterator]() { return el.classList._list()[Symbol.iterator](); },
      contains(c) { return el.classList._list().indexOf(c) >= 0; },
      add(c) { const a = el.classList._list(); if (a.indexOf(c) < 0) a.push(c); el.attrs.class = a.join(' '); },
      remove(c) { el.attrs.class = el.classList._list().filter((x) => x !== c).join(' '); }
    };
    Object.defineProperty(el, 'parentElement', { writable: true, value: null });
    return el;
  }
  function registerTree(node) {
    if (!node || node.nodeType !== 1) return;
    if (elements.indexOf(node) < 0) elements.push(node);
    for (const c of node.children) registerTree(c);
  }
  const document = {
    nodeType: 9, documentElement: null, head: null, body: null,
    querySelectorAll(sel) {
      const live = elements.filter(isConnected);
      if (sel === '*') return live;
      if (sel === VIEWER_SEL || /iframe|frame|embed|object/.test(sel)) return live.filter(isViewer);
      return live.filter((el) => el.nodeType === 1 && el.tagName !== 'STYLE' && matchesAny(el, sel));
    },
    createElement(tag) {
      const el = makeEl(tag, {}, { visible: true });
      el.nodeType = 1;
      return el;
    }
  };
  const html = makeEl('html', {}); document.documentElement = html;
  const head = makeEl('head', {}); html.appendChild(head); document.head = head;
  const body = makeEl('body', {}); html.appendChild(body); document.body = body;
  html.classList.add('root');
  html.appendChild = (function (orig) { return function (c) { const r = orig.call(html, c); return r; }; })(html.appendChild);
  registerTree(html);
  const FakeKeyboardEvent = function (type, init) { this.type = type; Object.assign(this, init || {}); };
  FakeKeyboardEvent.prototype.preventDefault = function () { this.defaultPrevented = true; };
  const FakeDate = class { static now() { return now; } };
  const watch = new Function('MutationObserver', 'document', 'location', 'setInterval', 'clearInterval',
    'window', 'getComputedStyle', 'setTimeout', 'clearTimeout', 'KeyboardEvent', 'Date',
    'localPdfUrlOf', 'PDF_URL_RE', code + '\nreturn watchPdfViewers;')(
    FakeMO, document, { href: 'https://doc.example.test/form' },
    (fn) => { intervalTick = fn; return 1; }, () => { intervalTick = null; },
    { innerWidth: 1024, innerHeight: 768 },
    (el) => ({
      position: el._position || ((String(el.attrs && el.attrs.style || '').match(/position\s*:\s*([a-z-]+)/i) || [])[1] || ''),
      getPropertyValue(prop) { return String((el._computed && el._computed[prop]) || ''); }
    }),
    (fn, delay) => { const id = ++timerSeq; timers.set(id, { fn, at: now + Math.max(0, Number(delay) || 0) }); return id; },
    (id) => { timers.delete(id); },
    FakeKeyboardEvent, FakeDate, F.localPdfUrlOf, /\.pdf(?:[?#&]|$)/i);
  function notify(mut) {
    for (const o of observers) if (!o.off) o.cb([mut]);
  }
  return {
    html, head, body, elements, document,
    makeEl,
    append(parent, el) {
      parent.appendChild(el);
      notify({ type: 'childList', addedNodes: [el] });
      return el;
    },
    remove(parent, el) { parent.removeChild(el); },
    setAttr(el, name, value) {
      el.attrs[name] = value;
      notify({ type: 'attributes', attributeName: name, target: el });
    },
    isVisible(el) { return el.checkVisibility(); },
    attrOf(el) { return el.getAttribute(ATTR); },
    styles() { return elements.filter((el) => el.tagName === 'STYLE' && el.parentNode); },
    tick() {
      const fs = Array.from(timers.entries()); timers.clear();
      for (const [, t] of fs) t.fn();
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = target;
    },
    poll() { if (intervalTick) intervalTick(); },
    start(report, opts) { return watch(report, opts); }
  };
}

function buildViewer(h, src) {
  return h.makeEl('iframe', { src: src || '/real.pdf' });
}

function buildModal(h, opts) {
  opts = opts || {};
  const viewer = buildViewer(h, opts.src);
  const closeBtn = h.makeEl('button', { class: 'close', 'aria-label': '关闭' }, { close: true, visible: false });
  const wrapper = h.makeEl('div', { class: opts.className || 'pdf-modal' }, {
    visible: opts.visible !== false, position: 'fixed', rect: { width: 1024, height: 768 }
  });
  if (opts.preexistingHidden) wrapper.attrs.style = 'display:none;position:fixed';
  else wrapper.attrs.style = 'position:fixed';
  wrapper.appendChild(viewer);
  if (!opts.noClose) wrapper.appendChild(closeBtn);
  let closed = 0;
  closeBtn.onclick = function () {
    closed++;
    if (typeof opts.onClose === 'function') return opts.onClose(wrapper, viewer, closeBtn);
    wrapper.parentNode && wrapper.parentNode.removeChild(wrapper);
  };
  return { wrapper, viewer, closeBtn, closed: () => closed };
}

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const F = KH.Fetch;
  suite('2.0.23.40 自动抓取同页 PDF · 视觉静默与收尾');

  await test('源码契约：压制只改视觉、只用于合成点击；成功关闭/失败恢复分路', () => {
    const src = read('src/features/fetch.js');
    truthy(/visibility:hidden !important;opacity:0 !important;pointer-events:none !important;/.test(src));
    truthy(/\[' \+ ATTR \+ '\]::backdrop\{display:none !important;\}/.test(src));
    truthy(/if \(stealth\) stealth\.maskViewer\(el\)/.test(src));
    truthy(/doClick \? \{\s*stealth: true,\s*dismissOnHit:/.test(src), '只有合成自动点击传 stealth 与命中即关闭');
    truthy(/let activeAutoGrab = null;/.test(src), '自动静默会话仍需可撤销（翻页/提交走 cancelAutoPdf）');
    const userClickBody = src.slice(src.indexOf('function bindAutoPdfUserClick'), src.indexOf('const autoPdfTriedByKey'));
    falsy(/activeAutoGrab\.abort\(\)/.test(userClickBody), '用户真点不许中止自动会话（用户操作与自动抓取两条线隔离）');
    truthy(/if \(activeAutoGrab \|\| autoPdfRunning \|\| autoPdfQueue\.length\) return;/.test(userClickBody), '自动抓取运行期间用户点击不另开旁听会话');
    truthy(/PDF_STEALTH_ROOT_SEL/.test(src) && /\.el-dialog__wrapper/.test(src) && /\.v-modal/.test(src), '常见组件库弹层与独立遮罩纳入静默根');
    truthy(/!localPdfUrlOf\(raw\) && looksLikePdfViewer\(el, raw\)/.test(src), 'blob/data 先取字节再关；明确的查看器才命中即关');
    truthy(/cleanup\(true, true\)/.test(src), '抓到地址后关闭隐藏容器');
    falsy(/cleanup\(true, false\)/.test(src), '超时/失败也先尝试用站点关闭入口收起，避免恢复时闪烁');
    truthy(/function createPdfStealth\(\)/.test(src));
    truthy(/function findCloseControl\(root\)/.test(src));
    truthy(/PDF_STEALTH_ATTR = 'data-pdf-stealth'/.test(src));
  });

  await test('新弹层一出现即不可见，但仍能被观察器读到地址；成功后点站点关闭按钮且不留遮罩', () => {
    const h = makeStealthHarness(F);
    const reports = [];
    let closeBehavior = 'remove';
    const m = buildModal(h, { onClose: (wrapper) => {
      if (closeBehavior === 'remove') h.body.removeChild(wrapper);
      else wrapper._visible = false;
    } });
    const stop = h.start((u) => reports.push(u), { stealth: true });
    h.append(h.body, m.wrapper);
    eq(reports.length, 1, '插入当次 MutationObserver 回调就报出地址');
    eq(reports[0], '/real.pdf');
    truthy(!!h.attrOf(m.wrapper) && h.attrOf(m.wrapper).length > 0, '弹层根挂上临时遮罩 token');
    truthy(!h.isVisible(m.wrapper) && !h.isVisible(m.viewer), '遮罩生效时弹层与查看器都不可见');
    truthy(h.styles().length === 1 && /visibility:hidden/.test(h.styles()[0].textContent), '会话临时样式存在');
    stop(true);
    eq(m.closed(), 1, '成功收尾点击站点自己的关闭控件');
    truthy(m.wrapper.parentNode === null, '站点关闭处理把弹层移除');
    h.tick();
    eq(h.attrOf(m.wrapper), null, '临时 token 撤掉');
    eq(h.styles().length, 0, '临时样式移除，不常驻页面');
  });

  await test('站点关闭只隐藏不删节点：识别为已关闭，不兜底移除、不改回显示', () => {
    const h = makeStealthHarness(F);
    const reports = [];
    const m = buildModal(h, { onClose: (wrapper) => { wrapper._visible = false; } });
    const stop = h.start((u) => reports.push(u), { stealth: true });
    h.append(h.body, m.wrapper);
    eq(reports.length, 1);
    truthy(!h.isVisible(m.wrapper), '抓取期间看不到弹层');
    stop(true);
    h.tick();
    truthy(m.wrapper.parentNode === h.body, '站点用隐藏关闭时保留其节点与框架状态');
    truthy(!h.isVisible(m.wrapper), '撤掉遮罩后仍是站点关闭后的隐藏状态，不重新弹出');
    eq(h.attrOf(m.wrapper), null);
    eq(h.styles().length, 0);
  });

  await test('关闭控件缺失/无效的本次新建弹层：兜底移除并拆掉滚动锁，不留空白遮罩', () => {
    const h = makeStealthHarness(F);
    const m = buildModal(h, { noClose: true });
    h.body.classList.add('modal-open');
    h.html.classList.add('overflow-hidden');
    const stop = h.start(() => {}, { stealth: true });
    h.append(h.body, m.wrapper);
    truthy(!h.isVisible(m.wrapper));
    stop(true);
    truthy(m.wrapper.parentNode === h.body, 'finalize 之前仍先压住，避免关闭失败时闪出');
    h.tick();
    truthy(m.wrapper.parentNode === null, '本次新建且关不掉的弹层被兜底移除');
    truthy(!h.body.classList.contains('modal-open') && !h.html.classList.contains('overflow-hidden'), '兜底时释放常见滚动锁');
    eq(h.attrOf(m.wrapper), null);
    eq(h.styles().length, 0);
  });

  await test('2.0.23.41 真浏览器有 KeyboardEvent 但页面不监听 Esc：仍立即兜底，不白等 1.5s 隐藏整页', () => {
    const h = makeStealthHarness(F);
    const m = buildModal(h, { noClose: true });
    let escDispatched = 0;
    // 真 Edge 里 root.dispatchEvent 一定存在、KeyboardEvent 也构造得出来，但页面不监听时 defaultPrevented 为 false。
    m.wrapper.dispatchEvent = () => { escDispatched++; return true; };
    const stop = h.start(() => {}, { stealth: true });
    h.append(h.body, m.wrapper);
    truthy(!h.isVisible(m.wrapper), '抓取期间仍然首帧压住');
    stop(true);
    eq(escDispatched, 1, '会尝试一次 Esc');
    truthy(h.styles().length === 1, '兜底是异步的，调用栈内不先揭开');
    h.advance(0);
    truthy(m.wrapper.parentNode === null, '页面没响应 Esc 时立即走无入口兜底，移除本次新建弹层');
    eq(h.styles().length, 0, '会话样式同时撤掉，不留空白遮罩或滚动锁 CSS');
    eq(h.attrOf(m.wrapper), null);
  });

  await test('2.0.23.41 页面真的响应 Esc（preventDefault 并收起弹层）：保留节点并等轮询确认后收尾', () => {
    const h = makeStealthHarness(F);
    const m = buildModal(h, { noClose: true });
    let escDispatched = 0;
    m.wrapper.dispatchEvent = (ev) => {
      escDispatched++;
      ev.preventDefault();
      m.wrapper.attrs.style = 'display:none;position:fixed';
      return false;
    };
    const stop = h.start(() => {}, { stealth: true });
    h.append(h.body, m.wrapper);
    truthy(!h.isVisible(m.wrapper));
    stop(true);
    eq(escDispatched, 1);
    truthy(h.styles().length === 1, '有效入口的关闭结果由下一次轮询确认，不在调用栈内提前揭开');
    h.advance(0);
    truthy(h.styles().length === 1, '不误走无入口兜底删除站点自己关掉的复用弹层');
    h.advance(60);
    eq(h.styles().length, 0, '确认已收起后才撤遮罩');
    truthy(m.wrapper.parentNode === h.body, '站点自己关掉的节点保留，不替它删除');
    eq(h.attrOf(m.wrapper), null);
  });

  await test('原有复用弹层关闭无效：恢复点击前的隐藏样式与 class，不常驻隐藏属性', () => {
    const h = makeStealthHarness(F);
    const m = buildModal(h, { preexistingHidden: true, visible: false, noClose: true });
    h.body.appendChild(m.wrapper); // 点击前已存在（复用弹层，开始隐藏）
    const reports = [];
    const stop = h.start((u) => reports.push(u), { stealth: true });
    // 模拟站点点击后把原有弹层显示出来
    m.wrapper._visible = true;
    h.setAttr(m.wrapper, 'class', 'pdf-modal show');
    h.setAttr(m.wrapper, 'style', 'display:block;position:fixed');
    // 【2.0.25】普通节点的 class/style 变化不再进入观察器；已有候选的可见性
    // 由 300ms 候选轮询复查（这里直接触发一次轮询，等价于真实页面等待 ≤300ms）。
    h.poll();
    eq(reports.length, 1, '显示当次回调能抓地址并压住');
    truthy(!h.isVisible(m.wrapper));
    stop(true);
    h.tick();
    truthy(m.wrapper.parentNode === h.body, '不删除站点长期复用的弹层节点');
    truthy(/display\s*:\s*none/.test(m.wrapper.attrs.style || ''), '还原到点击前的隐藏样式');
    eq(m.wrapper.attrs.class, 'pdf-modal', 'class 也还原，不残留 show');
    truthy(!h.isVisible(m.wrapper), '恢复后页面看不到弹层');
    eq(h.attrOf(m.wrapper), null);
    eq(h.styles().length, 0);
  });

  await test('抓取失败/超时：只撤遮罩与样式，不点关闭、不删容器（保持旧行为）', () => {
    const h = makeStealthHarness(F);
    const m = buildModal(h);
    const stop = h.start(() => {}, { stealth: true });
    h.append(h.body, m.wrapper);
    truthy(!h.isVisible(m.wrapper), '抓取窗口内仍先压住');
    stop(false);
    h.tick();
    eq(m.closed(), 0, '失败路径不替用户关闭页面容器');
    truthy(m.wrapper.parentNode === h.body && h.isVisible(m.wrapper), '恢复页面原样');
    eq(h.attrOf(m.wrapper), null);
    eq(h.styles().length, 0);
  });

  await test('多份 PDF 串行：前会话延后收尾时不得拆掉后会话的遮罩或误删共享弹层', () => {
    const h = makeStealthHarness(F);
    let firstClosed = 0;
    const m = buildModal(h, { onClose: () => { firstClosed++; } }); // 关闭按钮无效果
    const reports1 = [];
    const stop1 = h.start((u) => reports1.push(u), { stealth: true });
    h.append(h.body, m.wrapper);
    eq(reports1[0], '/real.pdf');
    const token1 = h.attrOf(m.wrapper);
    truthy(!!token1);
    stop1(true); // 第一份已抓到，站点关闭无效，finalize 等待 180ms
    eq(firstClosed, 1);
    const reports2 = [];
    const stop2 = h.start((u) => reports2.push(u), { stealth: true });
    // 第二份复用同一弹层并换 src：第二会话忽略第一会话遮罩仍能读到
    h.setAttr(m.viewer, 'src', '/second.pdf');
    eq(reports2[reports2.length - 1], '/second.pdf');
    const tokenBoth = h.attrOf(m.wrapper);
    truthy(tokenBoth && tokenBoth.split(/\s+/).length === 2, '两个会话各自持有 token');
    h.tick(); // 只触发第一会话 finalize
    truthy(m.wrapper.parentNode === h.body, '还存在后会话 token 时前会话不得兜底删除');
    truthy(!h.isVisible(m.wrapper), '前会话撤掉自己 token 后仍由后会话压住');
    eq(h.styles().length, 1, '后会话临时样式仍在');
    stop2(false);
    h.tick();
    truthy(h.isVisible(m.wrapper), '后会话失败恢复后页面才恢复原样');
    eq(h.attrOf(m.wrapper), null);
    eq(h.styles().length, 0);
  });

  await test('2.0.30 晚到查看器：会话收尾后 2 秒观察窗内才弹出的查看器仍被收起并清掉样式', () => {
    const h = makeStealthHarness(F);
    const stop = h.start(() => {}, { stealth: true });
    stop(true); // 这次抓取还没看到任何查看器就收尾了
    const m = buildModal(h);
    h.append(h.body, m.wrapper); // 页面在收尾之后才异步弹出查看器
    h.tick();
    h.tick();
    truthy(m.wrapper.parentNode === null || !h.isVisible(m.wrapper), '晚到查看器被收起，不留在页面上');
    eq(h.attrOf(m.wrapper), null, '晚到会话的 token 不残留');
    eq(h.styles().length, 0, '晚到会话的临时样式随收尾移除');
  });

  await test('不传 opts（用户手动点击路径）：不创建压制样式、不隐藏弹层', () => {
    const h = makeStealthHarness(F);
    const m = buildModal(h);
    const reports = [];
    const stop = h.start((u) => reports.push(u));
    h.append(h.body, m.wrapper);
    eq(reports[0], '/real.pdf');
    truthy(h.isVisible(m.wrapper) && h.isVisible(m.viewer), '手动路径页面保持正常可见');
    eq(h.styles().length, 0);
    eq(h.attrOf(m.wrapper), null);
    stop(true);
    h.tick();
    eq(m.closed(), 0, '手动路径结束不会由观察器替用户关容器');
    truthy(h.isVisible(m.wrapper));
  });

  await test('地址一读到即提前关闭（不等核验返回）；收尾后同一会话不再重新遮罩页面', () => {
    const h = makeStealthHarness(F);
    const reports = [];
    const m = buildModal(h);
    const stop = h.start((u) => {
      reports.push(u);
    }, {
      stealth: true,
      dismissOnHit: () => true
    });
    h.append(h.body, m.wrapper);
    eq(reports[0], '/real.pdf');
    eq(m.closed(), 1, '观察回调一结束就让页面自己的关闭入口生效，不等后台核验或会话 stop');
    h.tick();
    truthy(!m.wrapper.parentNode, '关闭按钮已移除弹层');
    eq(h.styles().length, 0);
    const late = h.makeEl('div', { class: 'pdf-modal' }, { visible: true, position: 'fixed', rect: { width: 1024, height: 768 } });
    h.append(h.body, late);
    truthy(h.isVisible(late), '提前收尾后观察器仍可继续听地址，但不得再把新节点藏起来');
    eq(h.styles().length, 0);
    stop(false);
  });

  await test('2.0.23.41 会话预置：常见弹层插入后观察回调之前就已是不可见（首帧不露）', () => {
    const h = makeStealthHarness(F);
    const reports = [];
    const m = buildModal(h, { className: 'el-dialog show' });
    const stop = h.start((u) => reports.push(u), { stealth: true });
    const token = h.html.getAttribute('data-pdf-stealth-session');
    truthy(!!token, '点击/抓取前已挂会话令牌');
    eq(h.styles().length, 1);
    truthy(h.styles()[0].textContent.indexOf('visibility:hidden !important') >= 0);
    h.body.appendChild(m.wrapper); // 只插 DOM，不派发 MutationObserver：等价于浏览器刚完成布局的第一帧
    eq(reports.length, 0, '此时观察回调还没跑');
    truthy(!h.isVisible(m.wrapper), '会话样式已先压住新弹层根');
    truthy(!h.isVisible(m.viewer), '查看器随弹层一起首帧不可见');
    stop(false);
    h.tick();
    truthy(!m.wrapper.parentNode || h.isVisible(m.wrapper), '失败路径仍恢复页面');
    eq(h.html.getAttribute('data-pdf-stealth-session'), null);
    eq(h.styles().length, 0);
  });

  await test('2.0.23.41 点击前已开着的弹层带 keep 不被误隐藏；本次新弹层照常压住，收尾清干净', () => {
    const h = makeStealthHarness(F);
    const older = buildModal(h, { className: 'el-dialog existing', src: '/older.pdf' });
    h.body.appendChild(older.wrapper);
    const stop = h.start(() => {}, { stealth: true });
    const token = h.html.getAttribute('data-pdf-stealth-session');
    truthy(!!token);
    truthy(h.isVisible(older.wrapper), '点击前用户正在看的弹层保持可见');
    truthy(older.wrapper.getAttribute('data-pdf-keep').indexOf(token) >= 0, '旧弹层带 keep 豁免本次会话');
    const fresh = buildModal(h, { className: 'el-dialog incoming' });
    h.append(h.body, fresh.wrapper);
    truthy(!h.isVisible(fresh.wrapper) && !h.isVisible(fresh.viewer), '新弹层立即被隐藏');
    truthy(h.isVisible(older.wrapper), '隐藏新弹层不影响旧弹层');
    stop(true);
    h.advance(60);
    truthy(!fresh.wrapper.parentNode, '新弹层被站点关闭入口移除');
    truthy(older.wrapper.parentNode === h.body && h.isVisible(older.wrapper), '旧弹层保留且仍可见');
    eq(older.wrapper.getAttribute('data-pdf-keep'), null, 'keep 标记收尾清除');
    eq(h.html.getAttribute('data-pdf-stealth-session'), null);
    eq(h.styles().length, 0);
  });

  await test('2.0.23.41 冻结点击前滚动布局：会话样式用 !important 锁住 html/body 关键值，收尾撤掉', () => {
    const h = makeStealthHarness(F);
    h.html._computed = { 'overflow-x': 'hidden', 'overflow-y': 'scroll' };
    h.body._computed = {
      'overflow-x': 'hidden', 'overflow-y': 'auto', 'padding-right': '12px',
      'width': '1012px', 'position': 'static', 'top': '0px'
    };
    const stop = h.start(() => {}, { stealth: true });
    const token = h.html.getAttribute('data-pdf-stealth-session');
    const css = h.styles()[0].textContent;
    truthy(css.indexOf('html[data-pdf-stealth-session~="' + token + '"]{overflow-x:hidden !important;overflow-y:scroll !important;}') >= 0, 'html 滚动条被固定为点击前状态');
    truthy(css.indexOf('html[data-pdf-stealth-session~="' + token + '"] body{overflow-x:hidden !important;overflow-y:auto !important;padding-right:12px !important;width:1012px !important;position:static !important;top:0px !important;}') >= 0, 'body 的滚动锁/滚动条补偿被会话样式压住');
    stop(false);
    h.tick();
    eq(h.html.getAttribute('data-pdf-stealth-session'), null);
    eq(h.styles().length, 0, '会话样式不常驻页面');
  });

  await test('2.0.23.41 离场过渡：关闭后节点短暂仍在时保持隐藏，等页面真正收起才撤样式', () => {
    const h = makeStealthHarness(F);
    let closed = 0;
    const m = buildModal(h, { className: 'el-dialog', onClose: () => { closed++; } }); // 组件离场动画中，节点仍可见
    const stop = h.start(() => {}, { stealth: true });
    h.append(h.body, m.wrapper);
    stop(true);
    eq(closed, 1);
    h.advance(60);
    truthy(h.styles().length === 1 && !!h.attrOf(m.wrapper), '第一次轮询发现仍在离场，不提前揭开');
    truthy(m.wrapper.parentNode === h.body && !m.wrapper.attrs.style.includes('display:none'), '不替页面删除节点');
    // 模拟 ~300ms 离场结束：站点把弹层显示置为 none
    m.wrapper.attrs.style = 'display:none;position:fixed';
    h.advance(60);
    eq(h.styles().length, 0, '页面真正收起后才撤临时样式');
    eq(h.attrOf(m.wrapper), null);
    truthy(m.wrapper.parentNode === h.body, '保留站点节点与框架状态');
  });

  await test('2.0.23.41 抓到后提前关闭 + commit 再次 stop(true)：二次 dismiss 不提前拆掉离场中的遮罩', () => {
    const h = makeStealthHarness(F);
    let closed = 0;
    const m = buildModal(h, { className: 'el-dialog', onClose: () => { closed++; } });
    const reports = [];
    const stop = h.start((u) => reports.push(u), { stealth: true, dismissOnHit: () => true });
    h.append(h.body, m.wrapper);
    eq(reports[0], '/real.pdf');
    eq(closed, 1, '命中即关');
    stop(true); // 抓取提交时通常马上再 stop(true)
    truthy(h.styles().length === 1 && !!h.attrOf(m.wrapper), '提交收尾不能把离场中的弹层揭出来');
    m.wrapper.attrs.style = 'display:none;position:fixed';
    h.advance(60);
    eq(h.styles().length, 0);
    eq(h.attrOf(m.wrapper), null);
  });
};
