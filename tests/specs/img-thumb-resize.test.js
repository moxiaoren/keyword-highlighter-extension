/* tests/specs/img-thumb-resize.test.js — 2.0.27 · 30×10MB 大图占用
 * 后台缩略图不再整张原图解码：先只读文件头拿尺寸，再让 createImageBitmap 按 200px 目标尺寸解码。
 * 这里锁两件事：①文件头尺寸探针对 PNG/JPEG/GIF/WebP 读得准；②imgThumb 确实带 resizeWidth/resizeHeight，
 * 且拿不到尺寸或 resize 不支持时仍会回退整图解码（行为不变）。 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SW = fs.readFileSync(path.join(ROOT, 'background', 'service-worker.js'), 'utf8');

function extractFn(name, nextName) {
  const a = SW.indexOf('async function ' + name + '(');
  const b = SW.indexOf('async function ' + nextName + '(', a);
  if (a < 0 || b < 0) throw new Error('找不到函数 ' + name);
  const src = SW.slice(a, b).trim();
  return eval('(' + src + ')');
}

function pngHead(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
function jpegHead(w, h) {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x00, 0x00, 0x00, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}
function gifHead(w, h) {
  const b = Buffer.alloc(13);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8);
  return b;
}
function webpHead(w, h) {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(22, 4); b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii'); b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3);
  return b;
}

module.exports = async function run() {
  suite('2.0.27 · 后台缩略图按目标尺寸解码（30×10MB 不整图解码）');
  const dimsOf = extractFn('imgDimsOfBlob', 'imgThumb');

  await test('文件头尺寸探针：PNG / JPEG(SOF) / GIF / WebP 都能读，乱字节返回 null', async () => {
    const d = async (buf) => dimsOf(new Blob([buf]));
    eq(JSON.stringify(await d(pngHead(2200, 3000))), JSON.stringify({ w: 2200, h: 3000 }));
    eq(JSON.stringify(await d(jpegHead(4000, 3000))), JSON.stringify({ w: 4000, h: 3000 }));
    eq(JSON.stringify(await d(gifHead(320, 200))), JSON.stringify({ w: 320, h: 200 }));
    eq(JSON.stringify(await d(webpHead(1920, 1080))), JSON.stringify({ w: 1920, h: 1080 }));
    eq(await d(Buffer.from('not an image')), null);
    eq(await dimsOf(new Blob([])), null);
  });

  await test('imgThumb 用 resizeWidth/resizeHeight 解码，失败的 resize 回退整图解码', () => {
    const a = SW.indexOf('async function imgThumb(');
    const b = SW.indexOf('const RISK_INFLIGHT', a);
    const body = SW.slice(a, b);
    truthy(/createImageBitmap\(blob,\s*\{\s*resizeWidth:\s*rw,\s*resizeHeight:\s*rh/.test(body), '必须带目标尺寸解码大图');
    truthy(body.indexOf('if (resized) bmp = resized;') >= 0 && body.indexOf('else bmp = await createImageBitmap(blob);') >= 0, 'resize 失败/读不到尺寸必须回退整图解码');
    truthy(body.indexOf('imgDimsOfBlob(blob)') >= 0, '必须先读文件头拿尺寸再决定缩小比例');
  });
};
