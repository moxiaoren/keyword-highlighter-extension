/* tests/specs/ocr-p1.test.js — 2.0.22.9 · P1（性能与稳定的第二期）
 * ----------------------------------------------------------------------------
 * 四件事，每条都既验"判决"也验"接线"——只测纯函数的话，"回执里有没有那个字段""消息有没有人接"
 * 没人验，判决写得再对也照样能全绿（这是 P0 时踩过的教训）。
 *
 *   P1-3 队列上限 12 + 超限如实回 busy（不静默丢）；面板全局进度与「全部取消」；
 *   P1-1 空闲回收双通道（timer 缩短到 60s + 用之前判超龄），**不加 alarms 权限**；
 *   P1-2 面板预热：先查三件模型缓存，没齐就跳过（绝不顺手下 6.27MB）；
 *   P0-3 的现场读数通道（OCR_DEBUG）仍在，新消息都从 protocol 的唯一清单里出。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, deepEq, truthy, falsy } = H;
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
/** 去注释：红线断言只看真代码，别被注释里复制来的旧代码骗过（P0 时踩过） */
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\n)\s*\/\/[^\n]*/g, '$1');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const O = KH.ImgOcr;
  const off = strip(read('offscreen/ocr.js'));
  const img = strip(read('src/features/img-ocr.js'));
  const note = strip(read('src/features/important-note.js'));
  const bg = strip(read('background/ocr.js'));
  const sw = strip(read('background/service-worker.js'));
  const cfg = strip(read('src/core/config.js'));

  suite('2.0.22.9 · P1：队列上限、全局进度、整体取消、面板预热、空闲双通道');

  await test('★ P1-3：offscreen 队列有上限（12），满了如实回 busy —— 不静默丢、也不无限堆', () => {
    truthy(/const QUEUE_MAX = 12;/.test(off), '队列上限常量必须在，且是 12（与面板「共 N 张」口径一致）');
    truthy(/if \(queue\.length >= QUEUE_MAX\) return false;/.test(off),
      '满了必须 return false —— 静默丢弃会让面板永远停在"排队中"');
    truthy(/if \(job\.tabId != null && !job\.priority\) queue\.push\(job\);/.test(off),
      '入队语义：普通有 tabId 排队；无 tabId（设置页自检）或带 priority（两类证书插队）走队首');
    truthy(/if \(!accepted\) \{/.test(off) && /new Error\('识别队列已满/.test(off),
      'OCR_IMAGE 分支必须把 false 变成可读的 busy 回执（内容脚本才能说清"为什么没开始"）');
    truthy(/code: 'busy'/.test(off), '错误码必须是 busy（面板/单测按它区分"忙"和"失败"）');
  });

  /* 【2.0.27 · 用户】软著/电子版权证书必须真的"第一个"识别：内容侧允许证书越过已占满的普通并发槽；
   * 后台把 priority 透传给离屏；离屏图片队列的优先任务排到普通排队任务之前（在跑的那条不动）。
   * 【2.0.32 修正】证书优先只给图片：PDF 一律按创建顺序 FIFO，不再 unshift 插队。 */
  await test('★ 2.0.27 证书优先通道：内容侧溢出额度、后台透传、离屏图片队列插到普通任务前', () => {
    truthy(/const PRIORITY_OVERFLOW = 2;/.test(img), '证书类要有独立的小段溢出额度');
    truthy(/const limit = priority \? MAX_INFLIGHT \+ PRIORITY_OVERFLOW : MAX_INFLIGHT;/.test(img),
      '★ 只有证书类能用溢出额度，普通图并发上限仍是 MAX_INFLIGHT');
    truthy(/priority: priority \? 1 : 0/.test(img), '内容脚本要在任务里带 priority 给后台');
    truthy(/keyword: msg\.keyword, priority: priority,/.test(bg), '后台 PDF 出站要透传 priority');
    truthy(/engine: engine, priority: priority/.test(bg), '后台图片出站要透传 priority');
    truthy(/if \(job\.tabId != null && !job\.priority\) queue\.push\(job\);/.test(off),
      '离屏图片队列：普通任务排队，优先任务走队首');
    truthy(/const priority = entry\.kind !== 'pdf' && certRank\(entry\) === 0;/.test(img),
      '2.0.32：内容侧只给非 PDF 条目 priority，PDF 不再占用证书溢出额度');
    truthy(/if \(it && it\.kind === 'pdf'\) return 1;/.test(img),
      '2.0.32：certRank 对 PDF 一律普通档（保持建表顺序）');
    truthy(/pdfQueue\.push\(entry\);/.test(off) && !/pdfQueue\.unshift\(entry\)/.test(off),
      '2.0.32：离屏 PDF 队列一律 FIFO，不再有优先任务走队首');
    truthy(/priority: !!msg\.priority,/.test(off), '离屏 OCR_IMAGE 分支要把 priority 带进 job');
  });

  await test('★ P1-3：面板能拿到「完成 n/共 N」的全局进度，并能一次取消这一页', () => {
    const p = O.progress();
    deepEq(Object.keys(p).sort(), ['blocked', 'done', 'failed', 'pending', 'total'],
      'progress() 的五个字段是面板文案与回归测试的共用契约，少一个就有人算错');
    eq(typeof O.cancelAll, 'function', 'ImgOcr 必须暴露 cancelAll（面板「全部取消」用它）');
    truthy(/it\.state = 'fail';/.test(img) && /it\.why = 'cancelled';/.test(img),
      '取消必须如实标 why=cancelled —— 不许冒充识别失败（用户会以为是图坏了）');
    truthy(/for \(const t of Array\.from\(held\.keys\(\)\)\) releaseHold\(t\);/.test(img),
      '必须归还全部额度 —— 不还的话这一页的 MAX_INFLIGHT 会被永久占死');
    truthy(/type: MSG\.OCR_CANCEL, pageId: PAGE_ID/.test(img),
      '必须按 pageId 通知后台撤任务：同一个 tabId 的上一页/下一页不许互相误伤');
    truthy(/syncOcrProgress\(\)/.test(note), '面板必须真的调用进度同步（不然方法写了也没人用）');
    truthy(/\.khin-ocrprog/.test(note), '进度条的样式类必须在（复用节点靠它查）');
    const copy = strip(read('src/ui/ocr-copy.js'));
    for (const k of ['ocrProgBusy', 'ocrProgFail', 'ocrProgStop', 'ocrProgTip']) {
      truthy(new RegExp('\\b' + k + ':').test(copy), '文案 ' + k + ' 必须在 ocr-copy.js（界面文字的唯一来源）');
    }
  });

  await test('★ P1-1：空闲回收双通道（timer 60s + 用前判超龄），且**没有**新增 alarms 权限', () => {
    truthy(/const IDLE_MS = 60000;/.test(off), '空闲时长必须是 60s（隐藏文档的 timer 会被节流，90s 实测拖到两三分钟）');
    truthy(/let ppocrLastUseAt = 0;/.test(off), '必须有"最后一次使用时刻"——第二通道靠它判超龄');
    truthy(/ppocrLastUseAt = Date\.now\(\);/.test(off), '每次使用（touch）都要刷新时刻');
    truthy(/Date\.now\(\) - ppocrLastUseAt > IDLE_MS/.test(off),
      'getPpocr 必须在使用前判一次超龄：定时器被节流时，这是唯一靠得住的闸');
    truthy(/if \(!queue\.length && ppocr\) touchPpocr\(\);/.test(off),
      '队排空后要重新起算空闲 —— 从"最后一张真的识别完"开始，而不是它开始前');
    truthy(/ppocrLastUseAt = 0;/.test(off), '销毁后必须把时刻清掉（否则下一次会误判成"刚用过"）');
    const manifest = read('manifest.json');
    falsy(/"alarms"/.test(manifest), '不许为了空闲回收加 alarms 权限（会触发权限六项硬闸，且本机实测不需要）');
  });

  await test('★ P1-2：预热先查模型缓存 —— 三件没齐就跳过，绝不顺手下载 6.27MB', () => {
    eq(KH.MSG.OCR_WARM, 'kh:ocr:warm', 'OCR_WARM 必须从 protocol 的唯一清单出（其余文件不许写字面量）');
    truthy(/async function warmPpocr\(\)/.test(off), 'offscreen 必须有预热实现');
    truthy(/const ready = slots\.length > 0 && slots\.every/.test(off),
      '预热前必须逐件确认 cached —— 这是"打开面板不下 6MB"的唯一保证');
    truthy(/if \(!ready\) return \{ ok: false, skipped: 'models-missing'/.test(off),
      '没齐必须如实回 skipped=models-missing（不许假装预热成功）');
    truthy(/if \(msg\.type === MSG\.OCR_WARM\) return settle\(warmPpocr\(\)\);/.test(off), '消息必须有人接');
    truthy(/warm: \(\) => ask\(\{ type: MSG\.OCR_WARM \}\)/.test(bg), 'background 的 OcrHost 必须转一手（内容脚本不直连 offscreen）');
    truthy(/\[MSG\.OCR_WARM\]: \(\) => self\.OcrHost\.warm\(\)/.test(sw), 'service worker 必须登记处理器');
    truthy(/ocrWarm: true,/.test(cfg), '2026-12-28 用户口径：预热默认开（仍可在设置页显式关闭）');
    truthy(/_ocrWarmSent/.test(note) && /MSG\.OCR_WARM/.test(note),
      '面板必须真的发一次预热（每个实例一次，别每次重画都发）');
  });

  await test('★ P0-3 读数通道仍在：OCR_DEBUG 一路接到 __khOcrDebug（引擎/队列/warm 累计用量）', () => {
    eq(KH.MSG.OCR_DEBUG, 'kh:ocr:debug', 'debug 消息必须在 protocol 清单里');
    truthy(/if \(msg\.type === MSG\.OCR_DEBUG\) return settle\(Promise\.resolve\(\{ debug: self\.__khOcrDebug\(\) \}\)\)/.test(off),
      'offscreen 必须回 __khOcrDebug()');
    truthy(/debug: \(\) => ask\(\{ type: MSG\.OCR_DEBUG \}\)/.test(bg), 'OcrHost 必须暴露 debug');
    truthy(/\[MSG\.OCR_DEBUG\]: \(\) => self\.OcrHost\.debug\(\)/.test(sw), 'SW 必须登记 debug 处理器');
    truthy(/warm: \{/.test(off), '__khOcrDebug 必须带 warm 累计用量（P0-3 的现场读数就靠它）');
  });

  /* ---------------- 2.0.22.9 · P2：编码 / 缓存与可观测 / 面板刷新节流 ---------------- */
  await test('★ P2-1：blob 图改用 JPEG 且不再预放大到 1200 —— 主线程编码是卡顿来源', () => {
    truthy(/const CANVAS_MAX_EDGE = 1600;/.test(img), '编码上限要与 offscreen 的 MAX_EDGE 对齐（1200 会先把图压小，识别反而更差）');
    truthy(/const CANVAS_MIME = 'image\/jpeg';/.test(img), '★ 不许再用 image/png：实测 1200×833 的 PNG 编码 159.6ms / 2.04MB');
    truthy(/const CANVAS_QUALITY = 0\.92;/.test(img), '质量 0.92（策划案口径，文本截图肉眼无损）');
    falsy(/toDataURL\('image\/png'\)/.test(img), 'canvasDataUrl 里不许残留 PNG 调用');
    truthy(/let lastEncode = null;/.test(img), '编码读次要存下来（回执与探针都读它）');
    truthy(/lastEncode = \{ ms:/.test(img), '要记 {ms, bytes, type, w, h}');
    truthy(/encodeMs: \(lastEncode && lastEncode\.ms\) \|\| 0/.test(img), '★ blob 图必须把编码耗时带进请求（否则卡在哪一步永远查不到）');
    truthy(/encodeBytes: \(lastEncode && lastEncode\.bytes\) \|\| 0/.test(img), '编码后的字节数也要带（体积回归靠它）');
  });

  await test('★ P2-2：onChange 能注销、manual 表有上限 —— 挂载/卸载 50 次不许涨监听', () => {
    eq(typeof O.onChange, 'function', 'onChange 必须对外暴露（面板靠它订阅）');
    const off1 = O.onChange(() => {});
    eq(typeof off1, 'function', '★ onChange 必须返回注销函数（旧实现只 push 不 pop，面板重载后旧回调还在被叫）');
    truthy(/listeners\.splice\(i, 1\)/.test(img), '注销必须真的从 listeners 里摘掉');
    off1();
    truthy(/const MANUAL_MAX = 200;/.test(img), 'manual（右键条目）必须有上限且不超过统一口径 200');
    truthy(/if \(manual\.size > MANUAL_MAX\) \{/.test(img), '超限就要淘汰（否则只涨不降）');
    truthy(/const oldest = manual\.keys\(\)\.next\(\);/.test(img), '淘汰顺序按插入序：取 Map 的第一条（天然有序）');
    truthy(/if \(!oldest\.done && oldest\.value !== key\) manual\.delete\(oldest\.value\);/.test(img), '不许把刚写进去的那条自己删掉');
  });

  await test('★ P2-2：诊断口能说清为什么卡（队列上限 / 结果缓存 / 上一单何时结束 / 预热用了几次解码）', () => {
    truthy(/queueMax: QUEUE_MAX/.test(off), '要报队列上限（对照 queue.length 才知道是不是在堆）');
    truthy(/resultCacheSize: resultCache\.size/.test(off), '要报结果缓存条数（上限 64，堆满后命中率掉）');
    truthy(/lastJobEndAt: lastJobEndAt/.test(off), '要报上一单结束时刻（now 减它 = 空闲了多久）');
    truthy(/decodesSinceWarm: ppocrLoad\.decodes/.test(off), '要报距上次重建用了几次解码（P0-3 阈值是 20）');
    truthy(/let lastJobEndAt = 0;/.test(off) && /lastJobEndAt = Date\.now\(\);/.test(off), '这个读数必须真的被写');
  });

  await test('★ P2-3：面板刷新合并到一帧（rAF），不再每条回执都全量重算', () => {
    truthy(/function scheduleOcrFlush\(\)/.test(note), '要有置脏 + 预约一帧的入口');
    truthy(/function flushOcrChanges\(\)/.test(note), '真正刷新收在一处');
    truthy(/ocrRaf = requestAnimationFrame\(flushOcrChanges\)/.test(note), '优先 rAF（与浏览器绘制同节拍）');
    truthy(/ocrRaf = setTimeout\(flushOcrChanges, 16\)/.test(note), '没有 rAF 的环境要有 16ms 兜底（单测与老浏览器）');
    truthy(/if \(ocrRaf\) return;/.test(note), '同一帧内只排一次（这是合并的关键）');
    truthy(/addEventListener\('pagehide', offOcr/.test(note), '页面卸载要把订阅摘掉');
  });
};
