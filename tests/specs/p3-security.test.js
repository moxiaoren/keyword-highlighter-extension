/* tests/specs/p3-security.test.js — P3 安全边界：扩展网络出口不自动跟随重定向到未校验目标 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('../harness');
const { suite, test, truthy, falsy } = H;
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = async function run() {
  suite('P3 · 安全边界（公网目标/重定向/私网候选）');

  await test('★ 政策、实体搜索抓取用 redirect=manual，明确拒绝 opaqueredirect', () => {
    const p = read('background/policy.js');
    const e = read('background/entity.js');
    truthy(/function getPage\(url\)[\s\S]{0,1800}redirect: 'manual'/.test(p), 'policy.getPage 不得自动跟随重定向');
    truthy(/res\.type === 'opaqueredirect' \|\| res\.status === 0/.test(p), 'policy 必须识别 manual 下的不透明重定向并拒绝');
    truthy(/function readNewTabOnce[\s\S]{0,9000}isPrivateHost\(host\)/.test(p), '政策后台标签页兜底必须检查最终 URL 是否落到本机/内网');
    truthy(/async function getHtml\(url, ua(?:, extraHeaders)?\)[\s\S]{0,1400}redirect: 'manual'/.test(e), 'entity.getHtml 不得自动跟随重定向');
    truthy(/res\.type === 'opaqueredirect' \|\| res\.status === 0/.test(e), 'entity 必须拒绝不透明重定向');
  });

  await test('★ 后台附件通道：PDF/二维码禁跟随；缩略图公网禁跟随、本机业务图保留；注册核验禁跟随', () => {
    const sw = read('background/service-worker.js');
    const pdf = sw.slice(sw.indexOf('async function pdfBytes('), sw.indexOf('async function ocrPdfWithSharedBytes'));
    const qr = sw.slice(sw.indexOf('async function qrBytes('), sw.indexOf('const IMG_THUMB_EDGE'));
    truthy(/redirect: 'manual'/.test(pdf), 'pdfBytes 必须 manual');
    truthy(/opaqueredirect/.test(pdf), 'pdfBytes 遇重定向必须拒绝');
    truthy(/redirect: 'manual'/.test(qr), 'qrBytes 必须 manual');
    truthy(/opaqueredirect/.test(qr), 'qrBytes 遇重定向必须拒绝');
    truthy(/const localImg = !!\(KH\.HostNet && KH\.HostNet\.isPrivateHost\(target\.hostname\)\)/.test(sw), '缩略图要区分本机/内网业务图与公网图');
    truthy(/redirect: localImg \? 'follow' : 'manual'/.test(sw), '公网缩略图不得跟随重定向，本机业务图保留');
  truthy(/(?:const|let) localTarget = true/.test(sw) && /localTarget = !KH\.HostNet \|\| KH\.HostNet\.isPrivateHost\(target\.hostname\)/.test(sw), 'PDF 候选必须单源私网判定，缺 HostNet 失败关闭');
    truthy(/if \(localTarget && !sameOrigin\) return false/.test(sw), '★ 公网页面给的内网 PDF 候选不得探；本机同源保留');
    truthy(/X-Access-Token': token[\s\S]{0,220}redirect: 'manual'/.test(sw), '注册核验带 token 的请求不得自动跟随重定向');
  });

  await test('★ 聚合性能快照默认脱敏：imgOcr 只调用 _debug({redact:true})；存储写入串行化有单锁', () => {
    const idx = read('src/core/index.js');
    const img = read('src/features/img-ocr.js');
    truthy(/performanceSnapshot\(\)[\s\S]{0,3600}KH\.ImgOcr\._debug\(\{ redact: true \}\)/.test(idx), 'performanceSnapshot 默认不得带原始 OCR 状态 key');
    truthy(/function debug[\s\S]{0,300}redact|_debug: \(opts\) =>[\s\S]{0,700}const redact = !!\(opts && opts\.redact\)/.test(img), 'img-ocr 详细诊断保留域名，redact:true 只给分类');
    const st = read('src/platform/storage.js');
    truthy(/function withMutationLock\(fn\)/.test(st), '存储层必须有单一写入锁');
    truthy(/\['upsertKeyword'[\s\S]{0,600}withMutationLock\(function \(\) \{ return raw\.apply\(self, args\); \}\)/.test(st), '读改写入口必须经锁串行执行');
  });
};
