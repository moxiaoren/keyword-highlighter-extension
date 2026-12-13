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
    truthy(/if \(job\.tabId != null\) queue\.push\(job\);/.test(off), '入队语义不许改（有 tabId 排队、无 tabId 优先）');
    truthy(/if \(!accepted\) \{/.test(off) && /new Error\('识别队列已满/.test(off),
      'OCR_IMAGE 分支必须把 false 变成可读的 busy 回执（内容脚本才能说清"为什么没开始"）');
    truthy(/code: 'busy'/.test(off), '错误码必须是 busy（面板/单测按它区分"忙"和"失败"）');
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
    truthy(/ocrWarm: true,/.test(cfg), '配置默认开（关掉后等首次识别才建引擎）');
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
};
