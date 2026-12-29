/* tests/specs/perf-p0.test.js — P0 只读观测面（不涉及缓存/刷新/调度策略改动）
 * 这组用例只钉住“诊断可读、读取无副作用”：面板计数、OCR 估算、聚合快照。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, eq, truthy } = H;

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  suite('P0 · 性能只读计数');

  await test('★ 面板性能快照返回副本，核心计数均为非负有限数', () => {
    const a = KH.ImportantNote.perfSnapshot();
    for (const k of ['renderCalls', 'renderMs', 'renderMaxMs', 'renderContentCalls', 'renderImgCalls', 'refreshCalls', 'collectCalls', 'ocrScheduleCalls', 'ocrCoalesced', 'ocrFlushCalls']) {
      truthy(typeof a[k] === 'number' && isFinite(a[k]) && a[k] >= 0, k + ' 应为非负有限数');
    }
    a.renderCalls = 99999;
    truthy(KH.ImportantNote.perfSnapshot().renderCalls !== 99999, '外部修改快照不得污染内部计数器');
  });

  await test('★ 图片 OCR 诊断暴露文本缓存估算且读取不改缓存条数', () => {
    const a = KH.ImgOcr._debug();
    truthy(typeof a.cacheChars === 'number' && a.cacheChars >= 0, 'cacheChars');
    truthy(typeof a.cacheBytes === 'number' && a.cacheBytes >= 0, 'cacheBytes');
    truthy(a.cacheBytes >= a.cacheChars, 'UTF-8 字节估算不小于字符数');
    const b = KH.ImgOcr._debug();
    eq(b.cache, a.cache, '读取估算不应改变缓存条数');
    eq(b.cacheChars, a.cacheChars, '重复读取估算应稳定');
    const src = read('src/features/img-ocr.js');
    truthy(src.indexOf('function cacheEstimate()') >= 0 && src.indexOf('enc.encode(s).length') >= 0, '估算应走 UTF-8 字节');
  });

  await test('★ 聚合快照含面板与图片 OCR，只读不回写业务计数', () => {
    const a = KH.performanceSnapshot();
    truthy(a && a.ok === true, 'ok');
    truthy(a.panel && typeof a.panel.renderCalls === 'number', 'panel');
    truthy(a.imgOcr && typeof a.imgOcr.cacheBytes === 'number', 'imgOcr.cacheBytes');
    truthy(typeof a.hits === 'number' && typeof a.rebuildCount === 'number', '扫描计数');
    const b = KH.performanceSnapshot();
    eq(b.rebuildCount, a.rebuildCount, '快照不能触发重建');
    eq(b.panel.renderCalls, a.panel.renderCalls, '快照不能触发重绘');
    eq(b.imgOcr.cache, a.imgOcr.cache, '快照不能改变 OCR 缓存条数');
  });

  await test('★ offscreen 诊断暴露结果缓存体积估算', () => {
    const src = read('offscreen/ocr.js');
    truthy(src.indexOf('function resultCacheEstimate()') >= 0, 'resultCacheEstimate');
    truthy(src.indexOf('resultCacheChars: resultEst.chars') >= 0 && src.indexOf('resultCacheBytes: resultEst.bytes') >= 0, '诊断字段');
    truthy(src.indexOf('enc.encode(s).length') >= 0, '估算应按 UTF-8 字节');
  });

  /* 【2.0.26 · 占用】只按条数封顶不够：200 条大 PDF 全文能常驻几十 MB。
   * 入口用右键识别的真实回执路径（_onResult → adoptContextMenu → cachePut），只走公开执行面。 */
  await test('★ 图片 OCR 文本缓存按字节预算淘汰最旧条目，大文本不会无限常驻', () => {
    const O = KH.ImgOcr;
    const big = '中'.repeat(300000);   // 约 900KB UTF-8
    for (let i = 0; i < 8; i += 1) {
      O._onResult({ requestId: 'budget-' + i, ok: true, via: 'contextMenu', src: 'https://budget.test/big-' + i + '.png', text: big });
    }
    const d = O._debug();
    truthy(d.cacheBytes <= 6 * 1024 * 1024, '字节预算上限 6MB，实测 cacheBytes=' + d.cacheBytes);
    truthy(d.cache < 8, '8 条大文本必须淘汰掉旧条目，实测 cache=' + d.cache);
    const src = read('src/features/img-ocr.js');
    truthy(src.indexOf('const CACHE_BYTES_MAX = 6 * 1024 * 1024;') >= 0, 'CACHE_BYTES_MAX 预算常量');
    truthy(src.indexOf('while (tot.bytes > CACHE_BYTES_MAX && textCache.size > 1)') >= 0, '按字节超限淘汰最旧');
    const off = read('offscreen/ocr.js');
    truthy(off.indexOf('const RESULT_CACHE_BYTES_MAX = 16 * 1024 * 1024;') >= 0, '离屏结果缓存字节预算');
    truthy(off.indexOf('while (total + size.bytes > RESULT_CACHE_BYTES_MAX') >= 0, '离屏结果缓存按字节淘汰');
  });
};
