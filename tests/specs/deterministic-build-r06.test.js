'use strict';
/* R-06：同内容无论写入顺序/mtime/宿主平台如何，生成 ZIP 字节一致；CI 不漂移、停用发布工作流无 tag 触发。 */
const H = require('../harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const dz = require('../../scripts/deterministic-zip');
  suite('R-06 · 可复现 ZIP 与 CI 供应链固定');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-zip-'));
  try {
    await test('两棵内容相同但写入顺序/mtime 不同的目录 → ZIP 逐字节一致；固定时间与顺序，CRC 正确', () => {
      const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
      fs.mkdirSync(path.join(a, 'src'), { recursive: true }); fs.mkdirSync(path.join(b, 'src'), { recursive: true });
      fs.writeFileSync(path.join(a, 'b.txt'), 'B'); fs.writeFileSync(path.join(a, 'src', 'a.json'), '{"x":1}');
      fs.writeFileSync(path.join(b, 'src', 'a.json'), '{"x":1}'); fs.writeFileSync(path.join(b, 'b.txt'), 'B');
      const ta = new Date('2020-01-02T03:04:05Z'), tb = new Date('2025-09-09T09:09:09Z');
      fs.utimesSync(path.join(a, 'b.txt'), ta, ta); fs.utimesSync(path.join(b, 'b.txt'), tb, tb);
      fs.utimesSync(path.join(a, 'src', 'a.json'), ta, ta); fs.utimesSync(path.join(b, 'src', 'a.json'), tb, tb);
      const pa = path.join(tmp, 'a.zip'), pb = path.join(tmp, 'b.zip');
      dz.zipDirectory(a, 'ext', pa); dz.zipDirectory(b, 'ext', pb);
      const ba = fs.readFileSync(pa), bb = fs.readFileSync(pb);
      truthy(ba.equals(bb), 'mtime/写入顺序不同也必须同哈希');
      eq(crypto.createHash('sha256').update(ba).digest('hex'), crypto.createHash('sha256').update(bb).digest('hex'));
      eq(ba.readUInt32LE(0), 0x04034B50); eq(ba.readUInt16LE(8), 0, 'STORE 无压缩差异');
      const name0 = ba.slice(30, 30 + ba.readUInt16LE(26)).toString('utf8');
      eq(name0, 'ext/b.txt', '路径按字典序排序'); eq(ba.readUInt16LE(12), 0x0021, 'DOS 时间固定 1980-01-01');
      eq(dz.crc32(Buffer.from('123456789')), 0xCBF43926, '标准 CRC32 校验值');
      dz.zipDirectory(a, 'ext', pa); truthy(fs.readFileSync(pa).equals(ba), '同目录重打包仍字节一致');
    });

    await test('打包与测试版重打包共用确定性实现，产物旁输出 SHA256SUMS；旧压缩命令退出', () => {
      const pkg = fs.readFileSync(path.join(__dirname, '../../scripts/package.js'), 'utf8');
      const beta = fs.readFileSync(path.join(__dirname, '../../scripts/release-beta.js'), 'utf8');
      truthy(pkg.includes("deterministicZip.zipDirectory(stageDir, '', zipPath)"), 'stageDir 已包含唯一顶层目录，prefix 必须为空');
      truthy(beta.includes('deterministicZip.zipDirectory(dir, path.basename(dir), zipOut)'));
      truthy(pkg.includes("path.join(distDir, 'SHA256SUMS')"));
      truthy(!pkg.includes('Compress-Archive')); truthy(!beta.includes('Compress-Archive'));
    });

    await test('打包产物只有一层顶层目录：stageDir/keyword-highlighter-extension → ZIP 内 manifest 不再双层嵌套', () => {
      const stage = path.join(tmp, 'stage');
      const inner = path.join(stage, 'keyword-highlighter-extension');
      fs.mkdirSync(path.join(inner, 'src'), { recursive: true });
      fs.writeFileSync(path.join(inner, 'manifest.json'), '{"manifest_version":3}');
      fs.writeFileSync(path.join(inner, 'src', 'a.js'), '//a');
      const out = path.join(tmp, 'stage.zip');
      dz.zipDirectory(stage, '', out);
      const b = fs.readFileSync(out);
      const names = [];
      let eocd = b.length - 22;
      while (eocd >= 0 && b.readUInt32LE(eocd) !== 0x06054b50) eocd--;
      truthy(eocd >= 0, '必须有中央目录结束记录');
      const count = b.readUInt16LE(eocd + 10);
      let p = b.readUInt32LE(eocd + 16);
      for (let i = 0; i < count; i++) {
        eq(b.readUInt32LE(p), 0x02014b50, '中央目录记录签名');
        const nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32);
        names.push(b.slice(p + 46, p + 46 + nl).toString('utf8'));
        p += 46 + nl + el + cl;
      }
      eq(JSON.stringify(names), JSON.stringify(['keyword-highlighter-extension/manifest.json', 'keyword-highlighter-extension/src/a.js']));
      truthy(!names.some((n) => n.startsWith('keyword-highlighter-extension/keyword-highlighter-extension/')), '不得出现重复顶层目录');
    });

    await test('历史发布工作流已移出活动目录（不再 on push tags）；e2e 依赖 Node 版本文件且 Actions 全部钉 40 位提交 SHA', () => {
      const w = path.join(__dirname, '../../.github/workflows');
      truthy(fs.existsSync(path.join(w, 'release.yml.disabled')));
      truthy(!fs.existsSync(path.join(w, 'release.yml')), '活动目录不得保留发布 yml');
      const e2e = fs.readFileSync(path.join(w, 'e2e.yml'), 'utf8');
      truthy(e2e.includes("node-version-file: '.nvmrc'"));
      const uses = [...e2e.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
      truthy(uses.length >= 3);
      for (const u of uses) truthy(/@[0-9a-f]{40}$/.test(u), 'Action 必须钉 SHA：' + u);
      eq(fs.readFileSync(path.join(__dirname, '../../.nvmrc'), 'utf8').trim(), '24.19.0');
    });
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
};
