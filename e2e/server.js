'use strict';
/* 本地静态服务器：把 fixtures/ 通过 http:// 提供（content_scripts 的 <all_urls> 不匹配 file://） */
const http = require('http');
const fs = require('fs');
const path = require('path');
const policyFixtures = require('./policy-fixtures');

const ROOT = path.join(__dirname, 'fixtures');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  /* T-03：真实软著素材是 jpg；没有 MIME 时 Chromium 可能把它当二进制不交给 OCR。 */
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

function start(port) {
  return new Promise((resolve) => {
    const stats = {};   /* T-04：动态夹具的真实命中计数（测试断言产品确实访问过它）。 */
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      if (policyFixtures.handle(req, res, parsed, stats)) return;
      const urlPath = decodeURIComponent(parsed.pathname);
      if (urlPath === '/favicon.ico') {                 // 避免 404 噪声混进"页面无报错"断言
        res.writeHead(204).end();
        return;
      }
      const file = path.join(ROOT, urlPath === '/' ? 'list.html' : urlPath.replace(/^\/+/, ''));
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(file));
    });
    server.listen(port, '127.0.0.1', () => {
      const p = server.address().port;  /* port=0 时由系统分配，必须回读真实端口 */
      resolve({ server, origin: 'http://127.0.0.1:' + p, stats });
    });
  });
}

module.exports = { start };
