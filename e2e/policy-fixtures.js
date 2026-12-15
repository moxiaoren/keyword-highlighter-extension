'use strict';
/* T-04 隐私政策端到端夹具：全部内容由本地服务器提供，不访问外网。
 * 域名 kh-policy.test 由 harness 的 --host-resolver-rules 指到 127.0.0.1，
 * 这样既走产品真实的“公网 URL”路径，又能把请求留在本机。
 */

const HOST = 'kh-policy.test:8801';
const EN_TITLE = 'Sample Policy App';
const EN_DEV = 'Example Media Technology Co Ltd';

/* GBK 编码的完整中文政策（含标题、开发者与重定向后的最终链接）。 */
const GBK_BODY = Buffer.from('uePO97Gxsr/N5dH5wP3TptPD0v7LvdX+st8KCrG+06bTw9PJuePO97Gxsr/N5dH5wP2/xry809DP3rmry77Uy9OqoaPO0sPH1tjK08TjtcS49sjL0MXPorGju6SjrLKi0sC+3c/gudi3qMLJt6i55tbGtqixvtX+st+howqxvtX+st/LtcP3ztLDx8jnus7K1byvoaLKudPDoaK05rSioaK5ss/tus2xo7ukxOO1xLj2yMvQxc+io6zS1LywxOPP7dPQtcSy6dGvoaK4/NX9oaLJvrP9us2zt7vYzazS4rXIyKjA+6GjCtK7oaLO0sPHytW8r7XE0MXPoqO61NrE48q508OxvtOm08PKsaOszqrM4bmpxNrI3eSvwMChosvRy/e6zdXLusW3/s7xo6zO0sPHv8nE3MrVvK/J6LG40MXPoqGiyNXWvtDFz6LS1LywxOPW97avzOG5qbXE0MXPoqGjCrb+oaLO0sPHyOe6zsq508PQxc+io7rTw9PazOG5qbL6xre5psTcoaKxo9XPt/7O8bCyyKuhorjEvfjTw7unzOXR6aGjzrS+rcTjtcTNrNLio6zO0sPHsru74c/ytdrI/be9s/bK27j2yMvQxc+ioaMKyP2hotDFz6K5ss/t0+vF+8K2o7q99tTat6jCybeouebSqsfzu/K78bXDxOPK2siotcTH6b/2z8K5ss/toaMKy8ShotDFz6K05rSi0+uxo7uko7rO0sPH1NrW0LuqyMvD8bmyus25+r6zxNq05rSi0MXPoqOssqKyycihus/A7bXEsLLIq7Tryqm3wNa50MXPotC5wrahowrO5aGixOO1xMiowPujusTjv8nS1M2ouf2xvtX+st+5q7K8tcTBqs+1t73KvcGqz7XO0sPHo6zQ0Mq5sunRr6GiuPzV/aGiyb6z/aGi16LP+tXLusW6zbO3u9jNrNLitcTIqMD7oaMKwfmhorG+1f6y37/JxNy4+b7d0rXO8bHku6+4/NDCo6y4/NDCuvO9q9Tasb7Ss8PmuauyvLKizOHKvsTjoaMKxt+hosGqz7XO0sPHo7rI57bUsb7V/rLf09DIzrrO0snOyrvyzbbL36Osx+u3osvN08q8/tbBIHByaXZhY3lAZXhhbXBsZS50ZXN0oaMKsb7V/rLfyKvOxLXY1rejumh0dHA6Ly9raC1wb2xpY3kudGVzdDo4ODAxL3ByaXZhY3kvcmVkaXJlY3QtZ2JrIKGjx+vX0M+41MS2wcirzsSjrMHLveLO0sPHtKbA7bj2yMvQxc+itcS55tTyoaM=', 'base64');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const docs = {};

/* 把正文写成可读的英文长段落，同时原样带上三项待比对事实。 */
function longPolicy(title, dev, link) {
  const para = 'We respect your privacy. This policy explains what information we collect, how we use and store it, how we share it only when necessary, and the choices and rights available to you. We use reasonable safeguards to protect personal information and we do not sell personal information.';
  return [
    title + ' Privacy Policy',
    'This application is provided by ' + dev + '.',
    para,
    'Information we collect: account details you provide, device information and usage logs needed to deliver and secure the service.',
    para,
    'You may contact us to access, correct or delete your personal information, withdraw consent or close your account.',
    'The full policy is published at ' + link + ' and we will notify you here when this policy is updated.',
    para
  ].join('\n\n');
}

const idBase = 'http://' + HOST;
const CASES = {
  static: { keyword: '隐私样机静态', title: EN_TITLE, dev: EN_DEV, link: idBase + '/privacy/policy-static' },
  gbk: { keyword: '隐私样机国标', title: '广西北部湾样例应用', dev: '广西北部湾样例科技有限公司', link: idBase + '/privacy/redirect-gbk' },
  slow: { keyword: '隐私样机慢载', title: '异步渲染样例应用', dev: '异步渲染样例科技有限公司', link: idBase + '/privacy/slow' },
  short: { keyword: '隐私样机摘要', title: '短摘要样例应用', dev: '短摘要样例科技有限公司', link: idBase + '/privacy/short-summary' },
  shell: { keyword: '隐私样机继续', title: '继续访问样例应用', dev: '继续访问样例科技有限公司', link: idBase + '/privacy/shell' },
  pdf: { keyword: '隐私样机PDF', title: EN_TITLE, dev: EN_DEV, link: idBase + '/privacy/sample-policy.pdf' }
};

for (const id of Object.keys(CASES)) {
  const c = CASES[id];
  docs['/privacy/card-' + id] = (base) => ({
    type: 'text/html; charset=utf-8',
    body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>隐私政策回归 · ' + id + '</title>' +
      '<style>body{margin:24px;font:14px/1.6 system-ui,sans-serif;color:#222}table{border-collapse:collapse;width:720px}th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:left;vertical-align:top}th{width:130px;background:#f1f5f9}a{color:#1d4ed8;word-break:break-all}</style>' +
      '<h1>隐私政策回归样机</h1><table><tbody>' +
      '<tr><th>应用名称</th><td>' + esc(c.keyword) + '</td></tr>' +
      '<tr><th>主标题</th><td>' + esc(c.title) + '</td></tr>' +
      '<tr><th>开发者</th><td>' + esc(c.dev) + '</td></tr>' +
      '<tr><th>隐私政策</th><td><a href="' + esc(c.link) + '">' + esc(c.link) + '</a></td></tr>' +
      '</tbody></table></html>'
  });
}

docs['/privacy/policy-static'] = () => ({ type: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><title>' + EN_TITLE + ' Privacy Policy</title><article>' + esc(longPolicy(CASES.static.title, CASES.static.dev, CASES.static.link)).replace(/\n/g, '<br>') + '</article>' });
docs['/privacy/policy-gbk'] = () => ({ type: 'text/html; charset=gbk', body: Buffer.concat([Buffer.from('<!doctype html><meta charset="gbk"><title>广西北部湾样例应用隐私政策</title><article>'), GBK_BODY, Buffer.from('</article>')]) });
docs['/privacy/short-summary'] = () => ({ type: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><title>摘要</title><p>本页面仅展示应用简介与合规摘要，用于说明产品提供内容浏览服务，完整隐私政策正文请以正式条款页面为准，本文不构成完整条款。</p>' });

docs['/privacy/slow'] = () => ({
  type: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><title>异步渲染隐私政策</title><body><div id="app">正在加载隐私政策…</div><script>fetch("/privacy/slow-data",{cache:"no-store"}).then(function(r){return r.text()}).then(function(t){document.getElementById("app").textContent=t})</script></body>'
});

docs['/privacy/shell'] = () => {
  const c = CASES.shell;
  const full = longPolicy(c.title, c.dev, c.link);
  return {
    type: 'text/html; charset=utf-8',
    body: '<!doctype html><meta charset="utf-8"><title>继续访问网站</title><style>body{margin:24px;font:14px/1.6 system-ui,sans-serif}</style>' +
      '<div id="gate"><h1>请确认是否继续访问网站</h1><p>点击下方按钮后查看完整隐私政策。</p><button id="go">继续访问网站</button></div><div id="policy" hidden></div>' +
      '<script>document.getElementById("go").onclick=function(){document.getElementById("policy").textContent=' + JSON.stringify(full) + ';document.getElementById("gate").remove();document.getElementById("policy").hidden=false;};</script>'
  };
};

/* 不依赖第三方 PDF 库：生成合法的单页 Helvetica PDF（未压缩流），让真实离屏 pdf-text.js 抽字。 */
function makePdf() {
  const text = longPolicy(EN_TITLE, EN_DEV, CASES.pdf.link).replace(/\n+/g, '\n').split('\n');
  const escPdf = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const wrapped = [];
  for (const line of text) {
    for (let i = 0; i < line.length; i += 86) wrapped.push(line.slice(i, i + 86));
  }
  const lines = ['BT', '/F1 11 Tf', '72 740 Td'];
  wrapped.forEach((line, i) => { if (i) lines.push('0 -16 Td'); lines.push('(' + escPdf(line) + ') Tj'); });
  lines.push('ET');
  const stream = lines.join('\n') + '\n';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Length ' + Buffer.byteLength(stream, 'latin1') + ' >>\nstream\n' + stream + 'endstream'
  ];
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for (let i = 1; i <= objs.length; i++) out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(out, 'latin1');
}
const PDF = makePdf();
docs['/privacy/sample-policy.pdf'] = () => ({ type: 'application/pdf', body: PDF });

/**
 * 处理隐私政策夹具请求；命中返回 true。
 * stats 由调用方持有，用来断言产品确实请求过本地服务（不是凭空返回）。
 */
function handle(req, res, url, stats) {
  const p = url.pathname;
  stats = stats || {};
  if (!p.startsWith('/privacy/')) return false;
  const hit = (key) => { stats[key] = (stats[key] || 0) + 1; };
  if (p === '/privacy/redirect-gbk') {
    hit('redirect');
    res.writeHead(302, { Location: '/privacy/policy-gbk', 'Cache-Control': 'no-store' }).end();
    return true;
  }
  if (p === '/privacy/slow-data') {
    hit('slowData');
    const delay = Number(url.searchParams.get('delay')) || 1600;
    const c = CASES.slow;
    const body = longPolicy(c.title, c.dev, c.link);
    setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(body); }, delay);
    return true;
  }
  if (p === '/privacy/slow') hit('slowShell');
  if (p === '/privacy/policy-gbk') hit('gbkFinal');
  if (p === '/privacy/policy-static') hit('staticPolicy');
  if (p === '/privacy/shell') hit('shellPage');
  if (p === '/privacy/short-summary') hit('shortPolicy');
  if (p === '/privacy/sample-policy.pdf') hit('pdf');
  if (p.startsWith('/privacy/card-')) hit('cards');
  const make = docs[p];
  if (!make) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
    return true;
  }
  const d = make('http://' + (req.headers.host || HOST));
  res.writeHead(200, { 'Content-Type': d.type, 'Cache-Control': 'no-store' });
  res.end(d.body);
  return true;
}

module.exports = { HOST, EN_TITLE, EN_DEV, GBK_BODY, CASES, docs, makePdf, longPolicy, handle };
