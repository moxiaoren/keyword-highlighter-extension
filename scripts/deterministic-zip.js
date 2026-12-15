/* R-06：可复现 ZIP。STORE（不压缩）避免不同机器 zlib 版本造成字节差异；
 * 固定 DOS 时间 1980-01-01、UTF-8 名、POSIX 0644、路径字典序，不记录宿主 mtime/权限/uid。 */
'use strict';
const fs = require('fs');
const path = require('path');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function createZip(entries) {
  const list = entries.slice().sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const parts = [], central = [];
  let offset = 0;
  for (const e of list) {
    const name = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034B50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x0021, 12); // 00:00:00, 1980-01-01
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014B50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x0021, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36); ch.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    parts.push(lh, name, data); central.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  if (list.length > 0xFFFF) throw new Error('ZIP 条目过多');
  if (offset > 0xFFFFFFFF) throw new Error('ZIP 超过 4GB');
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(list.length, 8); eocd.writeUInt16LE(list.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat(parts.concat([cd, eocd]));
}

function walk(dir, rel, out) {
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name), r = rel ? rel + '/' + name : name;
    const st = fs.statSync(abs);
    if (st.isDirectory()) walk(abs, r, out);
    else if (st.isFile()) out.push({ name: r, data: fs.readFileSync(abs) });
  }
}
function zipDirectory(root, prefix, dest) {
  const files = [];
  walk(root, '', files);
  // prefix='' 表示 root 本身就是压缩包顶层（例如 stage-build/ 已含唯一顶层目录），不能再凭空加一层空斜杠或重复目录。
  const head = String(prefix || '').replace(/^\/+|\/+$/g, '');
  const entries = files.map((f) => ({ name: (head ? head + '/' : '') + f.name, data: f.data }));
  const buf = createZip(entries);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return { bytes: buf.length, files: entries.length };
}
module.exports = { crc32, createZip, zipDirectory };
