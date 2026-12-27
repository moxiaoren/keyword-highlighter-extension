/* tests/specs/perf-2020.test.js — 2.0.20 · 专家团体检后的稳定性/性能修复
 * ----------------------------------------------------------------------------
 * 用户 m14835：「调用专家团进行性能，稳定性，运行速度，占用等体检，解决体检到的问题后，发布稳定版」
 * 本用例钉住本轮改动的关键契约（都是「改回去会悄悄复发」的那种）：
 * ① SW 硬顶内的绝对上限；② 配置短缓存别每 3s 反序列化整库；③ 深查请求要有回执兜底；
 * ④ 发不出去的 OCR 也要记账；⑤ 灯箱监听可摘 + 滚轮合帧；⑥ 依据面板的高度与信源间距。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, truthy, eq } = H;

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

module.exports = async function run() {
  suite('体检修复：计时、缓存、回执、记账、监听（2.0.20）');

  await test('SW 绝对上限 240s：必须小于浏览器 5 分钟硬顶', () => {
    const bg = read('background/ocr.js');
    truthy(bg.indexOf('const JOB_ABS_MAX_MS = 240000;') >= 0, '绝对上限要落到 240s');
    truthy(bg.indexOf('const NO_PROGRESS_MS = 60000;') >= 0, '有过进度的 job 仍交给 60s 静默判死');
    truthy(bg.indexOf('const JOB_ABS_MAX_MS = 600000;') < 0, '旧值 600s 必须消失（比 SW 硬顶还大 = 兜底永不生效）');
  });

  await test('配置缓存 10s：不再每 3 秒把整库深查缓存反序列化一遍', () => {
    const ai = read('background/ai.js');
    truthy(ai.indexOf('const CFG_TTL = 10000;') >= 0, 'CFG_TTL 要是 10s');
    truthy(ai.indexOf('const CFG_TTL = 3000;') < 0, '旧值 3s 必须消失');
    truthy(ai.indexOf('storage.onChanged') >= 0, '变更事件仍要立即失效，改长 TTL 不能拖慢设置生效');
  });

  await test('深查请求 90s 回执兜底：SW 被回收不会把卡片永久挂在核验中', () => {
    const note = read('src/features/important-note.js');
    truthy(note.indexOf('const RISK_ASK_MS = 90000;') >= 0, '要有 90s 兜底');
    truthy(/const finish = \(v\) => \{[\s\S]{0,180}if \(done\) return;[\s\S]{0,220}clearTimeout\(timer\);[\s\S]{0,120}resolve\(v\);/.test(note), '回执与兜底只能resolve一次，且要清定时器');
    truthy(note.indexOf('后台还没回执') >= 0, '超时要给用户看得懂的话');
    truthy(note.indexOf('timeout: true') >= 0, '超时与真失败要分开（超时不写失败结论）');
    truthy(note.indexOf("const v = res || { ok: false, error: '后台没有回执' };") >= 0, '正常回调也要有回执兜底');
    truthy(note.indexOf('finish(v);') >= 0, '正常回调也要走 finish（否则定时器不会清）');
  });

  await test('OCR 发不出去也要记账：不记 failSrc 会每轮重发同一张', () => {
    const img = read('src/features/img-ocr.js');
    truthy(img.indexOf("noteFailWhy(cls.src, 'no-reply', entry.error);") >= 0, '无回执分支要记账');
    truthy(img.indexOf("noteFailWhy(cls.src, 'send-fail', entry.error);") >= 0, '发消息抛错也要记账');
    eq((img.match(/noteFail\(cls\.src\);/g) || []).length, 2, '两条失败分支各记一次 failSrc');
  });

  await test('灯箱监听可摘 + 滚轮合帧：开 N 次不会叠 N 份回调', () => {
    const note = read('src/features/important-note.js');
    /* 【2.0.20.4】监听只在建宿主分支里注册一次，不能在 close 里摘（摘掉后第二次打开挂不回来）。
     * 【2.0.23.30】但宿主的 document/window 监听必须能在面板销毁时一次性摘干净：
     * track 记账、_destroy 调 close 后逐个摘除；close 本身仍只作废在途 RAF/计时器。 */
    truthy(note.indexOf('const lbCleanup') < 0, '不许再有可摘清单（摘掉就挂不回来）');
    truthy(note.indexOf('while (lbCleanup.length)') < 0, 'close 不许逐个摘灯箱监听');
    truthy(note.indexOf('const lbTeardown = [];') >= 0, 'track 要记账供宿主销毁时摘除');
    truthy(note.indexOf('const track = (el, type, fn, opt) => {') >= 0, 'track 统一注册');
    truthy(note.indexOf('el.addEventListener(type, fn, opt);') >= 0 && note.indexOf('el.removeEventListener(type, fn, opt);') >= 0, 'track 可挂可摘');
    truthy(note.indexOf('for (const off of lbTeardown)') >= 0 && note.indexOf('host._destroy = () => {') >= 0, '宿主销毁时一次性摘净');
    truthy(note.indexOf("track(img, 'load',") >= 0, 'img load 走 track');
    truthy(note.indexOf("track(window, 'resize',") >= 0, 'resize 走 track');
    truthy(note.indexOf("track(box, 'wheel',") >= 0, 'wheel 走 track');
    truthy(note.indexOf('cancelAnimationFrame(wheelRAF)') >= 0, 'close 要取消在飞的缩放帧');
    truthy(note.indexOf('wheelQueued += Math.max(-2, Math.min(2, d));') >= 0, '滚轮量要累积再合帧');
    truthy(note.indexOf('if (e.deltaMode === 1) dy *= 16;') >= 0, '行模式滚动要按行高换算，否则一格只有 0.01 档');
    truthy(note.indexOf('Math.min(2, e.deltaY / 100)') < 0, '旧的高精度下几乎不动，必须消失');
    truthy(note.indexOf('wheelRAF = requestAnimationFrame(') >= 0, '一帧只缩放一次');
  });

  await test('徽标回执不留尸、在途映射有上限', () => {
    const sw = read('background/service-worker.js');
    truthy(sw.indexOf("setActionBadge('');") >= 0, '冷启动要清掉上一次没闪完的 OFF/ON');
    truthy(sw.indexOf('let flashTabTimer = 0;') >= 0, '闪回执仍是唯一写入口');
    const img = read('src/features/img-ocr.js');
    truthy(img.indexOf('if (pending.size > 400) {') >= 0, '在途映射要有上限');
    truthy(img.indexOf('if (!oldest.done) pending.delete(oldest.value);') >= 0, '超上限先丢最老的');
  });

  await test('依据面板：长细节可滚、信源不粘连', () => {
    const note = read('src/features/important-note.js');
    truthy(note.indexOf('max-height: 46vh;') >= 0, '细节再长也不许把面板撑满屏');
    truthy(note.indexOf('overflow-y: auto;') >= 0, '超出要在盒子内滚');
    truthy(note.indexOf('overscroll-behavior: contain;') >= 0, '滚到底不要带着页面一起滚');
    const src = note.slice(note.indexOf('.khin-ai-why-src {'), note.indexOf('.khin-ai-why-src {') + 400);
    truthy(src.indexOf('margin-right: 10px;') >= 0, '实机测量：6px 会让两个域名黏成一条');
    truthy(src.indexOf('max-width: 168px;') >= 0, '实机测量：132px 装不下常见域名');
  });
};
