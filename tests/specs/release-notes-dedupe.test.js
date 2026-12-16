/* tests/specs/release-notes-dedupe.test.js — 历史说明页共享资源去重（2026-12-16 体积红线）
 * 守：重复大 CSS/JS 外置且字节不变、CSP 加同源、唯一内容保持内联、幂等、发布白名单带上资产。 */
'use strict';
const H = require('../harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { suite, test, eq, truthy } = H;
const D = require('../../scripts/release-notes-dedupe');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-notes-dedupe-'));
  const css = '\n/* common */\n' + '.card{color:#123;padding:12px;border:1px solid #ddd}\n'.repeat(140);
  const js = '\n/* common behaviour */\n' + 'window.__noteReady=(window.__noteReady||0)+1;\n'.repeat(140);
  const csp = 'default-src \'none\'; script-src \'sha256-abc=\'; style-src \'unsafe-inline\'; img-src data:';
  const page = (title, unique) => '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="' + csp + '"><title>' + title + '</title><style>' + css + '</style><style>.unique-' + title + '{color:red}</style></head><body>' +
    '<script>' + js + '</script><script>document.title += \' ' + title + '\';</script></body></html>';
  fs.writeFileSync(path.join(dir, 'v2.0.1.html'), page('a'), 'utf8');
  fs.writeFileSync(path.join(dir, 'v2.0.1.1.html'), page('b'), 'utf8');
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><style>.tiny{color:blue}</style><body>index</body></html>', 'utf8');
  return { dir: dir, css: css, js: js };
}

module.exports = async function run() {
  suite('2.0.23 体积治理 · 历史说明页共享资源去重');

  await test('★ 两页重复的大 CSS/JS 外置；唯一小样式与短脚本保持内联', () => {
    const f = fixture();
    const dry = D.dedupeNotes({ dir: f.dir, write: false });
    eq(dry.changed.length, 2, '检查模式应指出两页需要改写');
    eq(dry.assets.length, 2, '应有一份共享 CSS + 一份共享 JS');
    truthy(!fs.existsSync(path.join(f.dir, 'assets')), '检查模式不得写资产');
    const r = D.dedupeNotes({ dir: f.dir, write: true });
    eq(r.changed.length, 2);
    const fresh = fs.readdirSync(path.join(f.dir, 'assets')).sort();
    eq(fresh.length, 2);
    for (const name of fresh) {
      const body = fs.readFileSync(path.join(f.dir, 'assets', name), 'utf8');
      if (name.endsWith('.css')) { eq(name, D.hashOf(f.css) + '.css'); eq(body, f.css, 'CSS 必须逐字节保留'); }
      else { eq(name, D.hashOf(f.js) + '.js'); eq(body, f.js, 'JS 必须逐字节保留'); }
    }
    for (const file of ['v2.0.1.html', 'v2.0.1.1.html', 'index.html']) {
      const s = fs.readFileSync(path.join(f.dir, file), 'utf8');
      if (file === 'index.html') { truthy(s.indexOf('.tiny{color:blue}') >= 0); continue; }
      truthy(s.indexOf('assets/' + D.hashOf(f.css) + '.css') >= 0);
      truthy(s.indexOf('assets/' + D.hashOf(f.js) + '.js') >= 0);
      truthy(s.indexOf('/* common */') < 0 && s.indexOf('/* common behaviour */') < 0, '大块不得残留在页面里');
      truthy(s.indexOf('.unique-') >= 0, '唯一小样式仍内联');
      truthy(s.indexOf('document.title +=') >= 0, '页面独有的短脚本仍内联');
      truthy(s.indexOf('script-src \'sha256-abc=\' \'self\'') >= 0, '脚本策略保留原哈希并加 self');
      truthy(s.indexOf('style-src \'unsafe-inline\' \'self\'') >= 0, '样式策略保留原内联许可并加 self');
      truthy(s.indexOf('img-src data:') >= 0, '其他策略原样保留');
    }
  });

  await test('★ 改写后再次检查/写入幂等且不丢文案', () => {
    const f = fixture();
    D.dedupeNotes({ dir: f.dir, write: true });
    const s1 = fs.readFileSync(path.join(f.dir, 'v2.0.1.html'), 'utf8');
    const again = D.dedupeNotes({ dir: f.dir, write: true });
    eq(again.changed.length, 0, '第二次运行不应重写页面');
    eq(again.assets.length, 0, '已外置后不再产生新资产');
    eq(fs.readFileSync(path.join(f.dir, 'v2.0.1.html'), 'utf8'), s1);
    truthy(s1.indexOf('document.title +=') >= 0);
  });

  await test('★ 页面各自的脚本内容不同 ⇒ 不当成公共资源', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-notes-dedupe-unique-'));
    fs.writeFileSync(path.join(dir, 'v2.0.1.html'), '<script>' + 'var a=1;\n'.repeat(600) + '</script>', 'utf8');
    fs.writeFileSync(path.join(dir, 'v2.0.1.1.html'), '<script>' + 'var b=1;\n'.repeat(600) + '</script>', 'utf8');
    const r = D.dedupeNotes({ dir: dir, write: true });
    eq(r.assets.length, 0);
    eq(r.changed.length, 0);
  });

  await test('★ 发布白名单必须包含哈希命名的 notes/assets css/js（否则线上页面会掉样式/脚本）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'publish-gh.js'), 'utf8');
    truthy(/notes\\\/assets\\\/\[a-f0-9\]\{16\}\\\.\(css\|js\)/.test(src), '发布白名单缺少共享资源');
    truthy(/dedupeNotes/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'release-notes-dedupe.js'), 'utf8')));
  });
};
