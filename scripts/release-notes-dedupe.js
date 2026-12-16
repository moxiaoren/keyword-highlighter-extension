/* scripts/release-notes-dedupe.js — 把说明页里重复内联的公共 CSS/JS 抽成同源共享资源
 * ----------------------------------------------------------------------------
 * 背景（2026-12-16 体积红线）：158 个历史版本说明页每个都内联同一套框架样式与脚本，
 * 26.5 MB 的 release/notes 里其实是 5 份 CSS + 4 份 JS 的 300 多次重复；每发一版继续 +176 KB，
 * 最终撞穿交付仓 60 MB 红线。这里不删历史、不改文案：只把“至少出现在两页且 ≥4 KB”的
 * style/script 原样提取到 release/notes/assets/<sha256前16位>.(css|js)，页面里改为相对引用；
 * CSP 加上同源 'self'（保留原哈希/unsafe-inline，未外置的内联块继续按原策略运行）。
 * 小页面（例如 release-notes-html.js 生成的一页脚本文案）不满足阈值，保持原样。
 *
 * 用法：
 *   node scripts/release-notes-dedupe.js --check   # 只检查是否还有可提取的重复块；有就退出 1
 *   node scripts/release-notes-dedupe.js --write   # 提取共享资源并改写页面
 * 生成富说明页后（发布前）跑一次 --write；幂等，重复跑不再变化。
 * ========================================================================= */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DEFAULT_DIR = path.join(ROOT, 'release', 'notes');
const MIN_BYTES = 4096;
const STYLE_RE = /<style>([\s\S]*?)<\/style>/g;
const SCRIPT_RE = /<script>([\s\S]*?)<\/script>/g;
const CSP_RE = /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/i;

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hashOf = (s) => sha256(s).slice(0, 16);

function allowSelf(csp, directive) {
  const parts = csp.split(';').map((p) => p.trim()).filter(Boolean);
  const i = parts.findIndex((p) => p.split(/\s+/)[0].toLowerCase() === directive);
  if (i >= 0) {
    if (!parts[i].split(/\s+/).includes("'self'")) parts[i] = parts[i] + " 'self'";
  } else {
    parts.push(directive + " 'self'");
  }
  return parts.join('; ');
}

function externalizeHtml(html, wanted) {
  // wanted: Map<kind, Map<hash, true>> 仅包含需要外置的块
  const used = { css: false, js: false };
  let out = html.replace(STYLE_RE, (whole, body) => {
    const h = hashOf(body);
    if (!(wanted.css && wanted.css.has(h))) return whole;
    used.css = true;
    return '<link rel="stylesheet" href="assets/' + h + '.css">';
  });
  out = out.replace(SCRIPT_RE, (whole, body) => {
    const h = hashOf(body);
    if (!(wanted.js && wanted.js.has(h))) return whole;
    used.js = true;
    // 经典脚本保持同步、按原顺序执行（不加 async/defer）
    return '<script src="assets/' + h + '.js"></script>';
  });
  if (used.css || used.js) {
    out = out.replace(CSP_RE, (m, pre, csp, post) => {
      let next = csp;
      if (used.css) next = allowSelf(next, 'style-src');
      if (used.js) next = allowSelf(next, 'script-src');
      return pre + next + post;
    });
  }
  return out;
}

/** 返回 { changed: [{file,before,after}], assets: [{name,bytes}], inline: [{file,kind,hash}] } */
function dedupeNotes(opts) {
  const o = opts || {};
  const dir = o.dir || DEFAULT_DIR;
  const write = o.write === true;
  const files = fs.readdirSync(dir).filter((f) => /\.html$/i.test(f)).sort();
  const styles = new Map();
  const scripts = new Map();
  const sources = new Map();
  for (const f of files) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    sources.set(f, s);
    for (const [kind, re, bucket] of [['css', STYLE_RE, styles], ['js', SCRIPT_RE, scripts]]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s)) !== null) {
        const body = m[1];
        if (Buffer.byteLength(body, 'utf8') < MIN_BYTES) continue;
        const h = hashOf(body);
        if (bucket.has(h) && bucket.get(h).body !== body) throw new Error('哈希前缀碰撞：' + h);
        if (!bucket.has(h)) bucket.set(h, { body: body, count: 0 });
        bucket.get(h).count++;
      }
    }
  }
  const wanted = { css: new Map(), js: new Map() };
  const assets = [];
  for (const [kind, bucket] of [['css', styles], ['js', scripts]]) {
    for (const [h, info] of bucket) {
      if (info.count < 2) continue;
      wanted[kind].set(h, true);
      assets.push({ name: h + '.' + kind, body: info.body, bytes: Buffer.byteLength(info.body, 'utf8'), count: info.count });
    }
  }
  assets.sort((a, b) => a.name.localeCompare(b.name));
  const changed = [];
  const inline = [];
  if (write) {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    for (const a of assets) {
      const dest = path.join(dir, 'assets', a.name);
      let same = false;
      try { same = fs.readFileSync(dest, 'utf8') === a.body; } catch (e) { /* 首次写入 */ }
      if (!same) fs.writeFileSync(dest, a.body, 'utf8');
    }
  }
  const afterByFile = new Map();
  for (const f of files) {
    const before = sources.get(f);
    const after = externalizeHtml(before, wanted);
    afterByFile.set(f, after);
    if (after !== before) {
      changed.push({ file: f, before: Buffer.byteLength(before, 'utf8'), after: Buffer.byteLength(after, 'utf8') });
      if (write) fs.writeFileSync(path.join(dir, f), after, 'utf8');
    } else {
      for (const [kind, re, bucket] of [['css', STYLE_RE, styles], ['js', SCRIPT_RE, scripts]]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(before)) !== null) {
          if (wanted[kind].has(hashOf(m[1]))) inline.push({ file: f, kind: kind, hash: hashOf(m[1]) });
        }
      }
    }
  }
  const afterTotal = [...afterByFile.values()].reduce((n, s) => n + Buffer.byteLength(s, 'utf8'), 0) + assets.reduce((n, a) => n + a.bytes, 0);
  return { dir: dir, files: files.length, totalBefore: [...sources.values()].reduce((n, s) => n + Buffer.byteLength(s, 'utf8'), 0), totalAfter: afterTotal, changed: changed, inline: inline, assets: assets.map((a) => ({ name: a.name, bytes: a.bytes, count: a.count })) };
}

function main() {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const check = args.includes('--check') || !write;
  const r = dedupeNotes({ write: write });
  const kind = write ? '外置' : '检查';
  if (!write) {
    console.log('[说明页资源去重 · 检查] 页面 ' + r.files + ' 个，可外置的重复块 ' + r.changed.length + ' 个');
    if (r.changed.length) {
      console.error('发现仍内联的公共资源（先运行 node scripts/release-notes-dedupe.js --write）：');
      r.changed.slice(0, 20).forEach((x) => console.error('  ' + x.file + ' ' + x.before + ' → ' + x.after + ' B'));
      process.exitCode = 1;
    } else {
      console.log('说明页内联资源已去重 ✓');
    }
    return;
  }
  for (const a of r.assets) console.log('共享资源 ' + a.name + ' ' + a.bytes + ' B × ' + a.count + ' 页');
  for (const c of r.changed) console.log('重写 ' + c.file + ' ' + c.before + ' → ' + c.after + ' B');
  console.log('[说明页资源去重] ' + kind + '完成：' + r.assets.length + ' 份共享资源，' + r.changed.length + ' 页引用；重复运行应显示 0 页。');
}

if (require.main === module) main();
module.exports = { dedupeNotes, externalizeHtml, allowSelf, hashOf, MIN_BYTES };
