/* ============================================================================
 * src/core/host-net.js · 唯一的「这个主机能不能由扩展去取」判定
 * ----------------------------------------------------------------------------
 * 为什么要有这个文件（2026-12-09 体检 · SEC-01）：
 *   同一个判定原本有两份实现，而且**强弱不同**：
 *     · background/policy.js 的 isPrivateHost —— 真正被调的入口（Policy.fetchText，
 *       URL 来自被试用的页面），却只认 localhost/.local/.internal 与点分十进制私网段；
 *     · background/ai.js 的 isPrivateHost —— 写得全（::ffff: 映射、fc00::/7、fe80::/10、
 *       单标签主机名、CGNAT），但只用于「图标能不能取」。
 *   结果：页面给一个 http://[::ffff:127.0.0.1]/ 或 http://intranet/ 的「隐私政策」链接，
 *   后台 fetch 照样去抓 —— 扩展的 fetch 不受页面同源限制，等于把扩展当内网跳板（盲 SSRF）。
 *   所以判定只留一份，**强的那份**，两边都 import 它。
 *
 * 口径：只认 https 公网地址。下面这些一律判私网（= 不抓）：
 *   · 空主机名 / 无点主机名（intranet、nas、myrouter 这类内网短名）
 *   · localhost 及 .localhost/.local/.internal/.intranet/.lan/.corp/.home 后缀
 *   · IPv4：0/8、10/8、127/8、169.254/16、172.16/12、192.168/16、100.64/10（CGNAT）
 *   · IPv6：::1、::、::ffff:<IPv4>（IPv4 映射）、fc00::/7（ULA）、fe80::/10（链路本地）
 *   · 域名解析到内网不在本层能力内（DNS rebinding）：本层只挡字面量，**不声称**挡住解析类
 *     （见 docs/audit/2026-12-09-体检报告.md · SEC-01 的「未覆盖」注记）。
 *
 * 用法：
 *   KH.HostNet.isPrivateHost('intranet')            // true
 *   KH.HostNet.hostOf('https://[::1]/a')            // '::1'
 *   KH.HostNet.privateReason('http://10.0.0.1/x')   // 'ipv4-private'（给日志/提示用）
 *   KH.HostNet.canFetchFrom('https://example.com')  // true
 * ========================================================================= */

(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));

  /** 后缀即内网（.local 覆盖 mDNS 短名；.home/.lan/.corp 是企业/民用内网常见后缀） */
  const PRIVATE_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'lan', 'corp', 'home'];

  /** IPv4 私网/保留段：首字节 → 允许的次字节区间（次字节区间省略 = 全段） */
  const IPV4_RULES = [
    { a: 0, why: 'ipv4-zero' },
    { a: 10, why: 'ipv4-private' },
    { a: 127, why: 'ipv4-loopback' },
    { a: 169, b: [254, 254], why: 'ipv4-link-local' },
    { a: 172, b: [16, 31], why: 'ipv4-private' },
    { a: 192, b: [168, 168], why: 'ipv4-private' },
    { a: 100, b: [64, 127], why: 'ipv4-cgnat' }
  ];

  /** 提取主机名：去 scheme/端口/路径、去 IPv6 方括号、转小写。解析不了返回空串。
   *  也接受裸主机名（'intranet'、'10.1.2.3'）——调用方有时手里只有 hostname。 */
  function hostOf(input) {
    const s = String(input || '').trim();
    if (!s) return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      try { return String(new URL(s).hostname || '').replace(/^\[|\]$/g, '').toLowerCase(); } catch (e) { return ''; }
    }
    /* 裸形式：先剥掉可能的方括号与端口/路径 */
    let h = s.replace(/^\[|\]$/g, '');
    h = h.replace(/\/.*$/, '');
    if (/^[^:]+:\d+$/.test(h)) h = h.replace(/:\d+$/, '');
    return h.toLowerCase();
  }

  /** 判定：true = 本机/内网（不得由扩展去取）。空/无法解析一律按私网处理（失败即不放行）。 */
  function isPrivateHost(input) {
    return !!privateReason(input);
  }

  /** 同上，但返回判定的「哪一条」：'' = 公网可以取。给日志、提示文案、单测断言用。 */
  function privateReason(input) {
    const h = hostOf(input);
    if (!h) return 'empty';
    if (h === 'localhost') return 'localhost';
    if (h.indexOf('.') >= 0) {
      for (const suf of PRIVATE_SUFFIXES) {
        if (suf === 'localhost') continue;                 /* 已单独判过 */
        if (h.length > suf.length + 1 && h.slice(-(suf.length + 1)) === '.' + suf) return 'suffix:' + suf;
      }
    }
    /* 无点主机名：内网短名（intranet / nas）。注意先排除 IPv6 字面量（它带冒号）。 */
    if (h.indexOf('.') < 0 && h.indexOf(':') < 0) return 'single-label';
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (m) {
      const a = Number(m[1]); const b = Number(m[2]);
      for (const r of IPV4_RULES) {
        if (a !== r.a) continue;
        if (r.b && (b < r.b[0] || b > r.b[1])) continue;
        return r.why;
      }
      return '';
    }
    if (h === '::1' || h === '::') return 'ipv6-loopback';
    if (h.indexOf('::ffff:') === 0) return 'ipv6-mapped';      /* IPv4 映射，含 ::ffff:7f00:1 */
    if (/^f[cd][0-9a-f]{2}:/.test(h)) return 'ipv6-ula';       /* fc00::/7 */
    if (/^fe[89ab][0-9a-f]:/.test(h)) return 'ipv6-link-local';/* fe80::/10 */
    return '';
  }

  /** 扩展能不能从该地址取内容：只认 https 且主机不是内网。 */
  function canFetchFrom(url) {
    const u = String(url || '').trim();
    if (!/^https:\/\//i.test(u)) return false;
    return !isPrivateHost(u);
  }

  /** 判定码 → 中文原因（给用户看的提示用，一句到底） */
  const REASON_TEXT = {
    empty: '地址里没有主机名',
    localhost: '这个地址是本机',
    'single-label': '这个地址是内网短名',
    'ipv4-zero': '这个地址是保留网段',
    'ipv4-private': '这个地址是内网',
    'ipv4-loopback': '这个地址是本机',
    'ipv4-link-local': '这个地址是链路本地地址',
    'ipv4-cgnat': '这个地址是运营商内网段',
    'ipv6-loopback': '这个地址是本机',
    'ipv6-mapped': '这个地址是内网（IPv4 映射）',
    'ipv6-ula': '这个地址是内网（IPv6 私有段）',
    'ipv6-link-local': '这个地址是链路本地地址'
  };

  /** 给提示文案：'这个地址是内网' 之类；公网返回空串 */
  function privateText(input) {
    const why = privateReason(input);
    if (!why) return '';
    if (why.indexOf('suffix:') === 0) return '这个地址是内网（' + why.slice(7) + ' 后缀）';
    return REASON_TEXT[why] || '这个地址是本机 / 内网';
  }

  /** URL → origin（`https://a.b/c?d=1` → `https://a.b`）；解析不出来返回空串。
   *  【2.0.22 · S5】policy / taiji / jiuwen 曾各写一份（policy 那份还是正则版，保留大小写与端口），
   *  三处合并成这一份：比较 origin 的两侧必须走同一个归一。 */
  function originOf(url) {
    try { return new URL(String(url || '')).origin; } catch (e) { return ''; }
  }

  KH.HostNet = {
    hostOf: hostOf,
    originOf: originOf,
    isPrivateHost: isPrivateHost,
    privateReason: privateReason,
    privateText: privateText,
    canFetchFrom: canFetchFrom,
    PRIVATE_SUFFIXES: PRIVATE_SUFFIXES,
    IPV4_RULES: IPV4_RULES
  };
})();
