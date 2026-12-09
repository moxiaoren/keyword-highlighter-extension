/* tests/specs/host-net.test.js — 【2.0.22 · SEC-01】私网判定单源（KH.HostNet）
 *
 * 为什么要有这条 spec：这个判定原本有**三份副本、两种强度**，而真正被「页面给的 URL」
 * 驱动的三个入口（隐私政策链接、PDF 字节专线、图标二维码字节）用的都是**弱**的那份 ——
 * 页面给 http://[::ffff:127.0.0.1]/ 或 http://intranet/ 就能让后台去抓，等于把扩展
 * 当内网跳板（盲 SSRF）。合并成一份之后，这里用**表驱动**把每一条判据钉死：
 * 以后谁想「顺手优化」判定，改错了会红，而不是靠体检报告里的一句话。
 *
 * 口径（与 src/core/host-net.js 头部一致）：只认 https 公网；空/解析不了 ⇒ 判私网（失败即不放行）。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy } = H;

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const HN = KH.HostNet;

  suite('host-net · 私网判定单源（SEC-01）');

  await test('单源存在：KH.HostNet 五个入口都在', () => {
    truthy(HN, 'host-net.js 没有注册到 KH（单测的 bootstrap 要显式加载它）');
    ['hostOf', 'isPrivateHost', 'privateReason', 'privateText', 'canFetchFrom'].forEach((k) => {
      eq(typeof HN[k], 'function', 'KH.HostNet.' + k + ' 必须是函数');
    });
  });

  /* ---------------- 公网：必须一律放行（判成内网 = 正常抓取被误杀） ---------------- */
  await test('★ 公网地址一律放行（12 例）', () => {
    const pub = [
      'https://example.com/a',
      'https://cdn.example.com/a.png',
      'https://8.8.8.8/a.png',
      'https://223.5.5.5/',
      'https://172.15.0.1/',
      'https://172.32.0.1/',
      'https://192.169.0.1/',
      'https://100.63.0.1/',
      'https://100.128.0.1/',
      'https://11.0.0.1/',
      'https://[2606:4700::1111]/x',
      'https://xn--fsq.com/'
    ];
    for (const u of pub) {
      eq(HN.privateReason(u), '', '应判为公网：' + u);
      eq(HN.isPrivateHost(u), false, '应判为公网：' + u);
      eq(HN.canFetchFrom(u), true, 'https 公网应可抓：' + u);
    }
  });

  /* ---------------- 私网：逐条判据（每条一个原因码，便于排障） ---------------- */
  await test('★ 内网/本机一律拒绝，且原因码逐条可读（20 例）', () => {
    const priv = [
      ['localhost', 'localhost'],
      ['http://localhost:8080/x', 'localhost'],
      ['a.local', 'suffix:local'],
      ['a.internal', 'suffix:internal'],
      ['a.intranet', 'suffix:intranet'],
      ['a.lan', 'suffix:lan'],
      ['a.corp', 'suffix:corp'],
      ['a.home', 'suffix:home'],
      ['intranet', 'single-label'],
      ['wiki', 'single-label'],
      ['http://10.1.2.3/', 'ipv4-private'],
      ['http://172.16.0.1/', 'ipv4-private'],
      ['http://172.31.255.255/', 'ipv4-private'],
      ['http://192.168.1.5/', 'ipv4-private'],
      ['http://0.0.0.0/', 'ipv4-zero'],
      ['http://127.0.0.1/', 'ipv4-loopback'],
      ['http://169.254.1.1/', 'ipv4-link-local'],
      ['http://100.64.0.1/', 'ipv4-cgnat'],
      ['https://[::1]/a.png', 'ipv6-loopback'],
      ['https://[fd00::1]/a.png', 'ipv6-ula'],
      ['https://[fe80::1]/a.png', 'ipv6-link-local']
    ];
    for (const [u, why] of priv) {
      eq(HN.privateReason(u), why, '原因码不对：' + u);
      eq(HN.isPrivateHost(u), true, '应判为内网：' + u);
      eq(HN.canFetchFrom(u), false, '内网一律不可抓：' + u);
    }
    /* IPv4 映射两种写法都要认（::ffff:127.0.0.1 与压缩形式 ::ffff:7f00:1） */
    eq(HN.privateReason('::ffff:127.0.0.1'), 'ipv6-mapped');
    eq(HN.privateReason('https://[::ffff:10.0.0.1]/x'), 'ipv6-mapped');
    eq(HN.privateReason('::ffff:7f00:1'), 'ipv6-mapped', '压缩形式也是映射地址');
  });

  await test('空值 / 解析不了 ⇒ 判私网（失败即不放行）', () => {
    [null, undefined, '', '   ', 'http://', 'https://'].forEach((u) => {
      eq(HN.privateReason(u), 'empty', '应判 empty：' + String(u));
      eq(HN.isPrivateHost(u), true, '解析不了不许放行：' + String(u));
    });
  });

  await test('hostOf 归一：scheme/端口/大小写/路径/方括号', () => {
    eq(HN.hostOf('https://Example.COM:8443/a?b=c#d'), 'example.com');
    eq(HN.hostOf('http://[::1]:8080/x'), '::1');
    eq(HN.hostOf('localhost:8080'), 'localhost');
    eq(HN.hostOf('  Intranet  '), 'intranet');
    eq(HN.hostOf(''), '');
  });

  await test('canFetchFrom 只认 https + 公网（http 公网也不抓）', () => {
    eq(HN.canFetchFrom('http://example.com/x'), false, 'http 明文不抓');
    eq(HN.canFetchFrom('https://example.com/x'), true);
    eq(HN.canFetchFrom('ftp://example.com/x'), false);
    eq(HN.canFetchFrom(''), false);
  });

  await test('privateText 给人话原因（进提示文案，不露原因码）', () => {
    eq(HN.privateText('https://example.com'), '', '公网没有原因');
    eq(HN.privateText('http://10.1.2.3'), '这个地址是内网');
    eq(HN.privateText('http://127.0.0.1'), '这个地址是本机');
    eq(HN.privateText('https://wiki/a.png'), '这个地址是内网短名');
    truthy(HN.privateText('a.corp').indexOf('后缀') > 0, '后缀类原因要带上后缀名：' + HN.privateText('a.corp'));
  });

  /* ---------------- 调用方：三个入口都只经单源，且没有第二份定义 ---------------- */
  await test('★ 三个后台入口都只经 KH.HostNet，且工程内没有第二份 isPrivateHost 定义', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..', '..');
    const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
    const files = ['background/policy.js', 'background/ai.js', 'background/service-worker.js'];
    for (const f of files) {
      const code = read(f);
      truthy(/KH\.HostNet\.(isPrivateHost|privateText)/.test(code), f + ' 必须调 KH.HostNet（别再自己判）');
    }
    /* 唯一的定义在 host-net.js：'function isPrivateHost' 只许出现一次（跨三个调用方 + 模块自身） */
    const defs = files.filter((f) => /function isPrivateHost\s*\(/.test(read(f)));
    eq(defs.length, 0, '调用方不许再定义 isPrivateHost：' + defs.join(','));
    truthy(/function isPrivateHost\s*\(/.test(read('src/core/host-net.js')), '唯一实现在 host-net.js');
    /* 后台必须真的加载了它（否则运行时 KH.HostNet 是 undefined ⇒ 判定失败开放） */
    truthy(/src\/core\/host-net\.js/.test(read('background/service-worker.js')), 'service-worker 的 importScripts 要带上 host-net.js');
  });
};
