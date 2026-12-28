/**
 * background/entity.js · 【2.0.8.8 需求③】免费免登陆查「法定代表人」
 * ----------------------------------------------------------------------------
 * 用户口径：「在免费免登陆渠道搜索这两个公司是否同法人」。
 * 通道（2026-12-28 起三条）：
 *   ① 搜狗移动版企业卡：m.sogou.com/web/searchList.jsp 的 HTML 里直接内联企业卡，
 *      纯 fetch、免登录、约 1 秒（见 parseCard / fromSogouM）；桌面版会 302 到验证码，别用；
 *   ② 水滴信用公开企业信息：shuidi.cn 搜索接口返回企业列表，按公司全名精确匹配后取法定代表人
 *      （source 标 shuidi；模糊项绝不采用）；
 *   ③ 太极AI 兜底（可选开关）：前两条本地公开数据都没结论时问模型，source 标 ai，面板上显示成推断值；
 *   · 爱企查与 360 两条通道已于 2.0.19 下线（用户口径「这两太不稳定」）：前者要登录态、
 *     经常撞人机验证；后者对冷门公司常把别家的法人安过来。
 *   · 解析必须「公司名紧贴法定代表人」（nearName 的 45 字 / 无公司名间隔口径），
 *     否则宁可标「未查明」，绝不把一个别家公司的法人安到这家头上。
 *
 * 为什么放在 background：内容脚本里的 fetch 按**页面来源**走 CORS，企业信息站不会给任意商店页
 * 放行；service worker 是扩展来源 + `host_permissions: <all_urls>`，才发得出去，而且结果能
 * 复用 `chrome.storage.local` 缓存（同一家公司在很多卡片里重复出现，不该每次都发请求）。
 *
 * 口径与已知限制：
 *   · 只认「法定代表人」这一个字段，**不判断股权/实际控制人**（同名法人 ≠ 同一实控人）；
 *   · 站点改版、验证码、反爬都会导致查不到 —— 查不到就如实返回 `ok:false`，
 *     由面板保持原样（用户口径：不改底色），绝不猜一个法人名出来；
 *   · 请求串行 + 1.2s 间隔，一次卡片刷新最多 2 个公司，不会打爆对方站点。
 * ========================================================================= */
'use strict';

(function () {
  const Entity = {};
  /* 【2.0.20.7 · 用户 m18262】缓存键升版：旧缓存里可能存着「已注销公司的法人」，不能继续命中。 */
  const CACHE_KEY = 'khEntityCacheV2';
  /* 每类缓存独立 14 天 / 200 条，与扩展其余缓存统一；过期或超条数都会在读写时裁剪。 */
  const TTL_MS = 14 * 24 * 3600 * 1000;
  /* 确定性的查无结论与命中同样最多留 14 天；暂时性失败用下面的短冷却，不占长期结论。 */
  const MISS_TTL_MS = 14 * 24 * 3600 * 1000;
  /* 【2026-11-22】被拦 / 没登录 / 超时是**暂时性**失败，只记 2 分钟：以前一律记 6 小时，
   * 一次验证码就把这家公司锁半天，用户按提示重试也只能看到同一个「无法核实」。 */
  const SOFT_MISS_TTL_MS = 2 * 60 * 1000;
  /* AI 兜底这一次请求的上限：和本地三家并发，超时就当它没答。 */
  const AI_FALLBACK_MS = 8000;
  /* 模型推断仍是缓存条目，与其他企业缓存一样最多 14 天，并继续带 ai 标记供界面区分来源。 */
  const AI_TTL_MS = 14 * 24 * 3600 * 1000;
  const SOFT_MISS_RE = /验证|没登录|被拦|拦截|超时|安全策略|重定向|暂时|稍后|频繁|繁忙|限流|风控|改版|异常|没打开|没发出去/;
  const MAX_ENTRIES = 200;
  const TIMEOUT_MS = 12000;
  const GAP_MS = 1200;
  const MAX_HTML = 400000;
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  /* 法定代表人后面紧跟的可能是这些词（表格被拍平后的常见写法），不是人名，必须剔掉。 */
  /* 【2026-11-11】补搜索页的导航/卡片标签词：360 的标题与模块名里也有「法定代表人」，
   * 旧口径把「搜索」当成过法人（用户报「同法人校验一直未查明」的一部分误判）。 */
  const NOT_NAME = new Set([
    '信息', '变更', '姓名', '证明', '身份', '签字', '授权', '委托', '任职', '代表', '是否',
    '为是', '由谁', '的人', '页面', '查询', '数据', '简介', '详情', '为空', '未知', '暂无',
    '搜索', '导航', '反馈', '查看', '企业', '公司', '法人', '股东', '高管', '结果', '官网',
    '电话', '邮箱', '地址', '注册', '资本', '状态', '开业', '存续', '投资', '经营', '成立',
    '参保', '担任', '持股', '统一社会信用代码',
    /* 爱企查详情页的标签本身就是这些字，取相邻格时会把标签当值交上来（2026-11-16 单测抓到）。 */
    '法定代表人', '法人代表', '法定代表'
  ]);

  /** 【2.0.22 · S5】名字归一收口到 src/core/text-norm.js：`keyOf`（去空白/零宽、全半角与标点折叠、小写）
   *  + `coreOf`（去括号补充说明：`某某（松江）公司` → `某某公司`）。旧版这里自写一份，
   *  与 compare / 笔记面板的判等不是同一口径。 */
  function normName(s) {
    const TN = KH.TextNorm;
    if (!TN) throw new Error('background/entity.js 需要先加载 src/core/text-norm.js（归一化唯一实现）');
    return TN.keyOf(TN.coreOf(s));
  }

  /* ---------------- 网络 ---------------- */

  let queue = Promise.resolve();
  let lastAt = 0;

  /** 串行 + 最小间隔：两张卡同时缺数据时排队，不要并发打同一个站点。 */
  function serial(fn) {
    const run = queue.then(async () => {
      const wait = Math.max(0, lastAt + GAP_MS - Date.now());
      if (wait) await new Promise((r) => setTimeout(r, wait));
      lastAt = Date.now();
      return fn();
    });
    queue = run.catch(() => {});
    return run;
  }

  async function getHtml(url, ua, extraHeaders) {
    const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, TIMEOUT_MS) : 0;
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        headers: Object.assign({
          'User-Agent': ua || UA,
          'Accept': 'text/html,application/xhtml+xml,application/json;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9'
        }, extraHeaders || {}),
        credentials: 'omit',
        cache: 'no-store',
        /* 【P3 · 安全边界】扩展侧抓取不自动跟随重定向；manual 的 opaqueredirect 拒绝，防止公网入口转内网。 */
        redirect: 'manual',
        signal: ctrl ? ctrl.signal : undefined
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      const aborted = err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || '')));
      throw new Error(aborted ? '请求超时' : ('请求没发出去：' + String((err && err.message) || err)));
    }
    if (timer) clearTimeout(timer);
    if (res && (res.type === 'opaqueredirect' || res.status === 0)) {
      throw new Error('安全策略已拒绝：目标地址发生重定向，不跟随未校验地址（站点可能要求安全验证）');
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    return String(text || '').slice(0, MAX_HTML);
  }

  /* ---------------- 解析 ---------------- */

  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      /* 【2.0.22 · S5】fromCodePoint：`&#128512;` 这类星平面字符用 fromCharCode 会拆成两个半字。
       *  与 background/policy.js 的解码口径对齐（那边早就是 fromCodePoint）。 */
      .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch (e) { return m; } })
      .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return m; } });
  }

  /** HTML → 一段拍平的正文（去掉脚本/样式/注释，标签换空格）。 */
  function textOf(html) {
    return decodeEntities(String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* 【2.0.8.8 收紧】机构词尾巴：人名里出现这些就不该是人名（"张三工作室" 这类混进来会把法人判错）。 */
  const ORG_TAIL = /公司|集团|企业|工厂|商店|中心|学校|医院|银行|事务所|合作社|研究院|研究所|工作室|经营部|门市|基地|农场|超市|酒店|药房|店|厂|行|社|馆|局|委|院|校|部/;

  /**
   * 这一格是不是「人名」。
   * 收紧口径（2026-11-05 用户：先把解析收紧再发版）：
   *   · 中文 2–5 字（`·` 分隔的少数民族名放宽到 10 字）；
   *   · 命中机构词、或等于查询的公司名本身 → 不是法人。
   */
  function personOk(v, selfName) {
    const s = String(v || '').trim();
    if (!s || s.length < 2) return false;
    if (NOT_NAME.has(s)) return false;
    if (ORG_TAIL.test(s)) return false;
    if (selfName && normName(s) === normName(selfName)) return false;
    if (s.indexOf('·') >= 0) return /^[\u4e00-\u9fa5·]{3,10}$/.test(s);
    return /^[\u4e00-\u9fa5]{2,5}$/.test(s);
  }

  /* 兼容旧名：老单测/调用点还按 nameOk 找。 */
  const nameOk = personOk;

  /* 查询名必须**紧挨在**「法定代表人」前面，才算同一家公司的信息。
   * 【2026-11-16 实证】旧口径是前后 ±400 字里出现过查询名就算（NEAR_CHARS=400）：
   * 360 结果页底部的「其他人还搜 / 相关企业」区块离得太近，杭州矩远科技被判成了
   * 「哔哩哔哩」——别家公司的法人被安到这家头上，比查不到更危险。
   * 现在的口径（按真实企业卡的结构定的）：
   *   · 名字到「法定代表人」之间只能剩「统一社会信用代码 9111… / 企业名称 / 经营范围」这类
   *     卡片字段，长度 ≤ 45 字；
   *   · 这段里出现「公司 / 企业 / 集团」= 中间插了别家名字，一律不认。
   * 宁可标「未查明」，也不给一个错的法人。 */
  const NEAR_BEFORE = 200;
  const NEAR_GAP = 45;

  /** at 处往前 200 字内，queryName 是否紧贴着「法定代表人」，且中间没插别家公司名。 */
  function nearName(text, at, queryName) {
    if (!queryName) return true;
    const n = normName(queryName);
    if (!n) return true;
    const seg = normName(String(text || '').slice(Math.max(0, at - NEAR_BEFORE), at));
    const idx = seg.lastIndexOf(n);
    if (idx < 0) return false;
    const gap = seg.slice(idx + n.length);
    if (gap.length > NEAR_GAP) return false;
    if (/公司|企业|集团/.test(gap)) return false;
    return true;
  }

  /* 「法定代表人」后面紧跟的边界词（卡片字段被拍平后常粘在人名后面）：
   * 360 的「李广朝他投资的 1 家公司」、搜狗移动版的「梁娟 成立时间」都靠它截断。
   * parseRep / parseCard 共用一份，改口径只改这里。 */
  const REP_TAIL = '他|投资|经营状态|成立日期|注册资本|行政区划|参保|担任|持股|股东|法人|电话|邮箱|地址'
    + '|简介|详情|查看|反馈|统一社会信用代码|[（(，,、；;。\\s]|$';

  /**
   * 从一页 HTML 里抠「法定代表人」。
   * @returns {string} 人名；抠不到返回空串
   */
  Entity.parseRep = function (html, queryName) {
    const raw = String(html || '');
    const selfName = String(queryName || '').trim();

    /* ① 结构化数据：详情页把法人放在 JSON 里（`legalPerson` 等）。
     *    收紧：同页有多个 `legalPerson` 时只认**离查询名最近**的那个（搜索页会列出别家公司）；
     *    全页只有一个时才允许不看位置。 */
    const jsonKeys = ['legalPerson', 'legal_person', 'legalPersonName', 'operName'];
    const hits = [];
    for (let i = 0; i < jsonKeys.length; i++) {
      const re = new RegExp('"' + jsonKeys[i] + '"\s*:\s*"([^"]{2,20})"', 'g');
      let m;
      while ((m = re.exec(raw)) !== null) {
        if (personOk(m[1], selfName)) hits.push({ rep: String(m[1]).trim(), at: m.index });
      }
    }
    if (hits.length) {
      const near = hits.filter((h) => nearName(raw, h.at, selfName));
      if (near.length) return near[0].rep;
      if (hits.length === 1 && !selfName) return hits[0].rep;
      if (hits.length === 1 && nearName(raw, hits[0].at, selfName)) return hits[0].rep;
      /* 多个候选且都不在查询名附近 → 宁可查不到，也不安一个别家公司的法人。 */
      if (selfName) return '';
    }

    /* ② 拍平正文：`法定代表人：雷军` / `法定代表人 雷军`（表格拍平后冒号会丢）。
     * 【2026-11-11】名字常和卡片上的下一段标签粘连（360：「法定代表人 李广朝他投资的 1 家公司」），
     * 必须在边界词处截断；用**懒惰**量词先试 2 字再变长 —— 贪婪会把「李广朝他」当成 4 字人名。 */
    const text = textOf(raw);
    const pats = [
      new RegExp('法定代表人[^。；;\\n]{0,10}?[：:]\\s*([\\u4e00-\\u9fa5·]{2,5}?)(?=' + REP_TAIL + ')', 'g'),
      new RegExp('法人代表[^。；;\\n]{0,10}?[：:]\\s*([\\u4e00-\\u9fa5·]{2,5}?)(?=' + REP_TAIL + ')', 'g'),
      new RegExp('法定代表人\\s+([\\u4e00-\\u9fa5·]{2,5}?)(?=' + REP_TAIL + ')', 'g')
    ];
    for (let i = 0; i < pats.length; i++) {
      let m;
      while ((m = pats[i].exec(text)) !== null) {
        if (!personOk(m[1], selfName)) continue;
        if (!nearName(text, m.index, selfName)) continue;
        return String(m[1]).trim();
      }
    }
    return '';
  };

  /* ---------------- 通道 ----------------
   * 【2026-11-16 实证】只剩 360 一个通道，但它要换问法：
   *   · 爱企查搜索页已 302 到反爬空壳（正文里没有「法定代表人」）；
   *   · 必应结果页是 JS 渲染的空壳（正文 1.7KB，没有任何企业卡）；
   *   这两条以前只会各拖 12 秒再报「没解析出」，现在下线。
   * 360 的问法（按实测的产出排序）：
   *   ① 「公司名 法人」——小公司也能搜到 chinaz / 企查查的工商摘要（含法人）；
   *   ② 「"公司名" 法定代表人」——大公司首屏直接是企业卡；
   *   ③ 「公司名 法定代表人」——兜底。
   * 三种都只接受「公司名紧贴法定代表人」的解析（见 nearName 的收紧口径）。
   */

  /* ---------------- 搜狗移动版企业卡（2026-11-22 实测可用） ----------------
   * 桌面版 `www.sogou.com/web?query=` 会 302 到 `/captcha/`（连打两次就被拦），
   * **移动版** `m.sogou.com/web/searchList.jsp?keyword=` 直接返回内联企业卡的 HTML：
   *   `南京石诚星桥科技有限公司 - 企查查 - 企业信息 法定代表人： 梁娟 成立时间： …`
   * 234 KB、纯 HTML、免登录，实测约 0.9 秒。这是「开发者 ≠ 核准主体名称」时的新主力通道。
   * 解析要单写一支（parseCard）：这里的「名字 → 法定代表人」之间允许出现卡片标签
   * 「- 企查查 - 企业信息」（parseRep 的 nearName 见到「企业」就判死），但不允许出现
   * 别家公司的全名 —— 搜索结果页顶部是一行行公司名的「相关搜索」列表，放松这一条
   * 就会把别人家的法人安到这家头上（比查不到更危险）。 */
  const SOGOU_M_URL = 'https://m.sogou.com/web/searchList.jsp?keyword=';
  const SOGOU_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'
    + ' (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  /* 搜狗先跑多久：纯 fetch 约 1 秒出结论，1.5 秒还没动静就说明被拖住/被拦，放别的通道上。 */
  const SOGOU_HEADSTART_MS = 1500;
  const CARD_GAP = 200;
  const COMPANY_FULL = /[\u4e00-\u9fa5]{2,20}(?:股份有限公司|有限责任公司|有限公司|集团)/g;

  function repFromText(text, at, selfName) {
    const seg = String(text || '').slice(at, at + 400);
    const re = new RegExp('法定代表人[^。；;\\n]{0,10}?[：:]\\s*([\\u4e00-\u9fa5·]{2,5}?)(?=' + REP_TAIL + ')');
    const m = seg.match(re);
    if (!m) return '';
    const v = String(m[1]).trim();
    return personOk(v, selfName) ? v : '';
  }

  /**
   * 从**搜索结果页**里抠企业卡上的法定代表人（搜狗移动版 / 360 企业卡通用）。
   * 与 parseRep 的区别：允许名字与「法定代表人」之间有卡片标签，但要求这段里不出现别家全名。
   * @param {string} html
   * @param {string} queryName 查询的公司名
   * @returns {string} 人名；抠不到返回空串
   */
  /* 【2.0.20.7 · 用户 m18262】同名公司可能「旧公司已注销、后来又注册了同名的新公司」，
   * 搜索页常把旧公司排在前面：旧实现取「第一个匹配」就把已注销公司的法人安到新公司头上。
   * 现在把页面上所有「查询名紧贴法定代表人」的候选都收上来，再按这个顺序挑：
   *   ① 有别的候选时，跳过写着 注销 / 吊销 / 清算 / 撤销 的卡；
   *   ② 优先写明 存续 / 在业 / 在营 / 开业 的卡；
   *   ③ 仍有多张时取「成立时间」最新的那张（重新注册的那家必然更晚）。
   * 全是注销态时仍返回第一条（总比「未查明」多一个线索），但绝不把别家公司的法人交上去。 */
  const DEAD_RE = /注销|吊销|清算|撤销|停业|经营异常/;
  const LIVE_RE = /存续|在业|在营|开业|正常经营|登记成立/;

  /** 这张卡（从公司名到法定代表人之后一小段）里写的经营状态。 */
  function cardStatus(text, at, rep) {
    const seg = String(text || '').slice(at, Math.min(String(text || '').length, rep + 120));
    if (DEAD_RE.test(seg)) return 'dead';
    if (LIVE_RE.test(seg)) return 'live';
    return '';
  }

  /** 卡片上的「成立时间 / 成立日期」，折成 yyyymmdd 便于比大小；没有就 0。 */
  function cardEst(text, at, rep) {
    const seg = String(text || '').slice(at, Math.min(String(text || '').length, rep + 260));
    const m = seg.match(/成立(?:时间|日期)[：:]?\s*(\d{4})\s*[-年./]\s*(\d{1,2})\s*[-月./]\s*(\d{1,2})/);
    if (!m) return 0;
    return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
  }

  /**
   * 把搜索结果页里所有「这家公司」的企业卡候选收上来（同名旧公司/新公司各一条）。
   * @returns {{rep:string, status:string, est:number, at:number}[]}
   */
  Entity.parseCards = function (html, queryName) {
    const selfName = String(queryName || '').trim();
    const want = normName(selfName);
    const out = [];
    if (!want) return out;
    const text = textOf(html);
    let from = 0;
    for (let guard = 0; guard < 12; guard += 1) {
      const at = text.indexOf(selfName, from);
      if (at < 0) break;
      from = at + selfName.length;
      const rep = text.indexOf('法定代表人', at);
      if (rep < 0 || rep - at > CARD_GAP) continue;
      /* 名字与「法定代表人」之间插了别家公司全名 ⇒ 这是别家的卡片，跳过。 */
      const gap = text.slice(at + selfName.length, rep);
      COMPANY_FULL.lastIndex = 0;
      let m;
      let other = '';
      while ((m = COMPANY_FULL.exec(gap)) !== null) {
        if (normName(m[0]) !== want) other = m[0];
      }
      if (other) continue;
      const person = repFromText(text, rep, selfName);
      if (!person) continue;
      out.push({ rep: person, status: cardStatus(text, at, rep), est: cardEst(text, at, rep), at: at });
    }
    return out;
  };

  /**
   * 从**搜索结果页**里抠企业卡上的法定代表人（搜狗移动版 / 360 企业卡通用）。
   * 与 parseRep 的区别：允许名字与「法定代表人」之间有卡片标签，但要求这段里不出现别家全名；
   * 同名多张卡时优先没注销、写明存续、成立时间最新的那张（见 parseCards）。
   * @param {string} html
   * @param {string} queryName 查询的公司名
   * @returns {string} 人名；抠不到返回空串
   */
  Entity.parseCard = function (html, queryName) {
    const list = Entity.parseCards(html, queryName);
    if (!list.length) return '';
    const alive = list.filter((c) => c.status !== 'dead');
    const pool = alive.length ? alive : list;
    const marked = pool.filter((c) => c.status === 'live');
    const base = marked.length ? marked : pool;
    const dated = base.filter((c) => c.est > 0);
    if (dated.length > 1) {
      dated.sort((a, b) => b.est - a.est);
      return dated[0].rep;
    }
    return base[0].rep;
  };

  async function fromSogouM(name) {
    const url = SOGOU_M_URL + encodeURIComponent(name);
    let html;
    try {
      html = await getHtml(url, SOGOU_UA);
    } catch (err) {
      const why = String((err && err.message) || err);
      /* 【2026-12-28】验证码/安全策略拦截只是搜狗暂时不可用，不是“这家公司查不到法人”；
       * 保留搜狗通道与安全边界，提示稍后重查，并交由 SOFT_MISS_RE 走短缓存、允许下次重查。 */
      if (/安全策略|重定向|验证/.test(why)) throw new Error('搜狗移动版暂时无法访问（可能要求安全验证，请稍后重试）');
      throw new Error('搜狗移动版没打开：' + why);
    }
    /* 【2026-11-22】连打几次后搜狗会改给一个 5 KB 的拦截页（200，但正文只有「IP：… 访问时间：…」）。
     * 真实结果页 200+ KB，所以「太短」本身就是强信号 —— 比抠关键词稳，也避免把拦截页当成「这家公司不存在」
     * 记进硬负缓存（现在与其余核验缓存统一上限为 14 天 / 200 条）。 */
    if (html.length < 20000) {
      throw new Error('搜狗返回的是拦截页（' + html.length + ' 字节，过几分钟再试）');
    }
    if (/请完成验证|输入验证码|拖动|访问过于频繁/.test(html.slice(0, 6000))) {
      throw new Error('搜狗要求人机验证');
    }
    const rep = Entity.parseCard(html, name);
    if (!rep) throw new Error('搜狗结果里没有这家公司的法定代表人');
    return { rep: rep, source: 'sogou', url: url };
  }

  /* ---------------- 水滴信用公开企业信息（2026-12-28 新增，保留搜狗） ----------------
   * 站点返回 JSON 列表：只接受 company_name 与查询公司全名逐字（忽略空白/大小写/全半角）相同的行。
   * 列表里常有大量名称相近的模糊项，绝不能退而求其次取第一行；没精确命中就如实报查不到。 */
  const SHUIDI_URL = 'https://shuidi.cn/?action=search&keywords=';

  function exactCompanyName(s) {
    return String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  }

  async function fromShuidi(name) {
    const url = SHUIDI_URL + encodeURIComponent(name) + '&page=1';
    let text;
    try {
      text = await getHtml(url, UA, {
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': 'https://shuidi.cn/search?key=' + encodeURIComponent(name)
      });
    } catch (err) {
      const why = String((err && err.message) || err);
      throw new Error('水滴信用暂时无法查询：' + why);
    }
    let j;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!j || Number(j.status) !== 0 || !j.data || !Array.isArray(j.data.list)) {
      const msg = j && j.message ? '：' + String(j.message) : '';
      throw new Error('水滴信用返回异常（可能要求验证或接口已变更，请稍后再试）' + msg);
    }
    const want = exactCompanyName(name);
    const exact = j.data.list.filter(function (row) {
      return row && exactCompanyName(row.company_name) === want;
    });
    if (!exact.length) throw new Error('水滴信用没有精确匹配到这家公司');
    /* 同名旧公司已注销/新公司存续时优先存续；但绝不接受名称只有前缀相同的模糊项。 */
    const alive = exact.filter(function (row) { return !DEAD_RE.test(String(row.company_status || '')); });
    const row = alive[0] || exact[0];
    const rep = String(row.legal_person || '').trim();
    if (!personOk(rep, name)) throw new Error('水滴信用精确命中的公司没有可用的法定代表人');
    return { rep: rep, source: 'shuidi', url: url };
  }

  /**
   * 【2.0.16】第四条通道：太极AI 补法人。只在搜狗这条主通道没结论时才有意义。
   * 模型会「猜」，所以结果必须过 personOk 再交出去，source 标成 'ai' —— 面板上一眼能看出这是推断值。
   */
  async function fromAi(name) {
    /* 【2.0.20】九问/自定义通道下不要偷偷改走公网 AI 补法人（评审 B2）。 */
    try {
      const got = await self.KH.Config.load();
      const ai = ((got && got.config) || got || {}).ai || {};
      if (ai.channel && ai.channel !== 'taiji') {
        throw new Error('当前不是太极AI 通道，这一项不走公网 AI 补法人（需要时请到设置页切回太极AI）');
      }
    } catch (e) {
      if (e && e.message && e.message.indexOf('当前不是太极AI') === 0) throw e;
    }
    const T = self.KhTaiji;
    if (!T || typeof T.repOf !== 'function') throw new Error('太极AI 通道没加载');
    const res = await T.repOf(name, AI_FALLBACK_MS);
    if (!res || !res.ok || !res.rep) throw new Error((res && res.error) || 'AI 没给出人名');
    const rep = String(res.rep).trim();
    if (!personOk(rep, '')) throw new Error('AI 给的不是人名');
    return { rep: rep, source: 'ai' };
  }

  /* ---------------- 缓存 ---------------- */

  /* 【2.0.15 · P6】读的时候就清过期条目：原来只在命中判定里看 TTL，
   * 过期条目永远躺在存储里（200 条公司名/法人名），既占配额又长期留着企业标识。 */
  /* 缓存读改写必须串行：查询并发时各自 readCache 拿到的旧快照，
   * 结果回来直接整表写回会互相覆盖（后写的把另一家公司的结论删掉）。 */
  let entityCacheTail = Promise.resolve();
  function entityCacheTask(fn) {
    const run = function () { return Promise.resolve().then(fn); };
    const p = entityCacheTail.then(run, run);
    entityCacheTail = p.then(function () {}, function () {});
    return p;
  }

  function pruneEntityCache(map, now) {
    let dirty = false;
    for (const k of Object.keys(map)) {
      const v = map[k];
      const ttl = v && v.miss ? (v.soft ? SOFT_MISS_TTL_MS : MISS_TTL_MS) : (v.ai ? AI_TTL_MS : TTL_MS);
      const live = v && (now - (v.at || 0)) < ttl;
      if (!live) { delete map[k]; dirty = true; }
    }
    if (trimEntityCache(map)) dirty = true;
    return dirty;
  }

  function trimEntityCache(map) {
    let dirty = false;
    const keys = Object.keys(map);
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0));
      for (let i = 0; i < keys.length - MAX_ENTRIES; i++) { delete map[keys[i]]; dirty = true; }
    }
    return dirty;
  }

  async function readCache() {
    return entityCacheTask(async function () {
      try {
        const o = await chrome.storage.local.get(CACHE_KEY);
        const map = o && o[CACHE_KEY];
        if (!map || typeof map !== 'object') return {};
        if (pruneEntityCache(map, Date.now())) {
          try { await chrome.storage.local.set({ [CACHE_KEY]: map }); } catch (e2) {}
        }
        return map;
      } catch (e) { return {}; }
    });
  }

  /* 只把本 key 的新结论并进 storage 当前最新内容，不拿查询开始时的旧快照覆盖别人。 */
  async function writeCache(key, entry) {
    return entityCacheTask(async function () {
      try {
        const o = await chrome.storage.local.get(CACHE_KEY);
        const map = (o && o[CACHE_KEY] && typeof o[CACHE_KEY] === 'object') ? o[CACHE_KEY] : {};
        pruneEntityCache(map, Date.now());
        map[key] = entry;
        trimEntityCache(map);
        await chrome.storage.local.set({ [CACHE_KEY]: map });
      } catch (e) { /* 写缓存失败不影响本次结果 */ }
    });
  }

  /* 【2026-12-28】通道开关三条（搜狗 / 水滴信用 / 太极AI）：只有明确的 false 算关，缺键/坏值一律按开。
   * 老配置里的 aiqicha / so360 键直接忽略（那两条已经下线）。 */
  async function readChannels() {
    const DEF = { sogou: true, shuidi: true, ai: true };
    try {
      const C = (typeof self !== 'undefined' && self.KH && self.KH.Config) || null;
      if (!C || typeof C.load !== 'function') return DEF;
      const got = await C.load();
      const ch = (got && got.config && got.config.importantNote && got.config.importantNote.entityChannels) || {};
      return { sogou: ch.sogou !== false, shuidi: ch.shuidi !== false, ai: ch.ai !== false };
    } catch (e) { return DEF; }
  }
  Entity.readChannels = readChannels;

  /**
   * 查一家公司的法定代表人。
   * @param {{name:string}} msg
   * @returns {Promise<{ok:true, rep:string, source:string, cached?:boolean}|{ok:false, error:string}>}
   */
  const ENTITY_INFLIGHT = new Map();

  async function lookupEntity(msg) {
    const name = String((msg && msg.name) || '').trim();
    if (!name) return { ok: false, error: '公司名为空' };
    /* 单测把「搜狗先跑多久」压到毫秒级，否则每条 lookup 用例都要白等 1.5 秒。 */
    const headstartMs = Number(Entity._sogouHeadstartMs) > 0 ? Number(Entity._sogouHeadstartMs) : SOGOU_HEADSTART_MS;
    const key = normName(name);
    const cache = await readCache();
    const hit = cache[key];
    if (hit && hit.rep && (Date.now() - (hit.at || 0)) < (hit.ai ? AI_TTL_MS : TTL_MS)) {
      return { ok: true, rep: hit.rep, source: hit.source || 'cache', cached: true, name: name };
    }
    /* 【2026-11-16】查不到也缓存：同一张卡反复重建、同一家公司在很多卡片里出现，
     * 每次都连打搜狗 + 太极AI 太浪费，也容易被对方限速。 */
    if (hit && hit.miss && (Date.now() - (hit.at || 0)) < (hit.soft ? SOFT_MISS_TTL_MS : MISS_TTL_MS)) {
      return { ok: false, error: hit.error || '未查到', name: name, cached: true };
    }
    /* 只查单位：个人当主体时，面板那边直接按「本人就是法人」处理，不该来打网络。 */
    const errors = [];
    /* 三条通道：搜狗移动版企业卡 / 水滴信用公开企业信息同时跑（都是本地公开数据），
     * 都失败时太极AI 才按用户开关兜底（结果标 source:ai）。
     * 任何本地通道先给出法定代表人就以本地为准；全失败不提前收工，等都放出去且都没有结论才返回失败。 */
    /* 【2.0.16.7 · m20763】关掉的通道既不跑、也不计入「等齐」，所以全关要在起跑前就说清楚。 */
    const chans = await readChannels();
    const enabled = [chans.sogou, chans.shuidi, chans.ai].filter(Boolean);
    if (!enabled.length) return { ok: false, error: '所有法人通道都已关闭（在设置页「同法人校验」里打开）', name: name };
    const r = await new Promise(function (resolve) {
      let done = false;
      let pending = 0;   /* 在途通道数 */
      let opened = 0;    /* 已放出的通道数 */
      const total = enabled.length;
      const finish = function (out) {
        if (done) return;
        done = true;
        resolve(out || null);
      };
      /* AI 兜底结果先存着：本地任何一家先给结论就以本地为准（站点值 > 模型推断）。 */
      let aiOut = null;
      const maybeDone = function () {
        if (!done && pending === 0 && opened >= total) finish(aiOut);
      };
      const run = function (ch, direct) {
        const p = direct ? Promise.resolve().then(function () { return ch(name); })
          : serial(function () { return ch(name); });
        p.then(function (out) {
          if (out && out.rep) { finish(out); return; }
          pending -= 1;
          maybeDone();
        }).catch(function (err) {
          errors.push(String((err && err.message) || err));
          pending -= 1;
          maybeDone();
        });
      };
      if (chans.sogou) { pending += 1; opened += 1; run(fromSogouM, true); }
      if (chans.shuidi) { pending += 1; opened += 1; run(fromShuidi, true); }
      /* 太极AI 等本地通道先手（本地都关掉就没必要白等）；关掉的直接跳过。 */
      const startLater = function () {
        if (done) return;
        if (chans.ai) { pending += 1; opened += 1; run(fromAi, false); }
      };
      if ((chans.sogou || chans.shuidi) && headstartMs > 0) setTimeout(startLater, headstartMs);
      else startLater();
    });
    if (r && r.rep) {
      await writeCache(key, { rep: r.rep, source: r.source, at: Date.now(), name: name, ai: r.source === 'ai' });
      return { ok: true, rep: r.rep, source: r.source, name: name };
    }
    const errText = errors.join('；') || '查询失败';
    await writeCache(key, { rep: '', miss: true, soft: SOFT_MISS_RE.test(errText), error: errText, at: Date.now(), name: name });
    return { ok: false, error: errText, name: name };
  }

  Entity.lookup = function (msg) {
    const name = String((msg && msg.name) || '').trim();
    if (!name) return Promise.resolve({ ok: false, error: '公司名为空' });
    const key = normName(name);
    const old = ENTITY_INFLIGHT.get(key);
    if (old) return old;
    const p = lookupEntity(msg);
    ENTITY_INFLIGHT.set(key, p);
    const clear = function () { if (ENTITY_INFLIGHT.get(key) === p) ENTITY_INFLIGHT.delete(key); };
    p.then(clear, clear);
    return p;
  };

  /* 本地通道也单独暴露：真机排障要看「搜狗/水滴信用这一步到底有没有打开/被拦」。 */
  Entity.fromSogouM = fromSogouM;
  Entity.fromShuidi = fromShuidi;
  /* AI 兜底同样单测要直接打（不必真连站点）。 */
  Entity.fromAi = fromAi;

  /* ---------------- 【2026-12-14 · 优化四】股权直接关联（仅太极AI推断） ---------------- */
  const REL_CACHE_KEY = 'khEntityRelationCacheV1';
  const REL_TTL_MS = 14 * 24 * 3600 * 1000;
  const REL_TO_STATE = {
    mutual: { relation: 'related', label: '双方相互持股 / 互相控股' },
    'same-controller': { relation: 'related', label: '双方被同一家公司或同一实际控制人控股' },
    holding: { relation: 'related', label: 'A 直接控股 B' },
    subsidiary: { relation: 'related', label: 'B 直接控股 A' },
    none: { relation: 'none', label: '未发现直接控股关系' },
    unknown: { relation: 'unknown', label: '未能判断' }
  };
  Entity.REL_TO_STATE = REL_TO_STATE;

  let relCacheTail = Promise.resolve();
  function relCacheTask(fn) {
    const run = function () { return Promise.resolve().then(fn); };
    const p = relCacheTail.then(run, run);
    relCacheTail = p.then(function () {}, function () {});
    return p;
  }

  async function readRelCache() {
    return relCacheTask(async function () {
      try {
        const o = await chrome.storage.local.get(REL_CACHE_KEY);
        const map = o && o[REL_CACHE_KEY];
        if (!map || typeof map !== 'object') return {};
        if (pruneRelCache(map, Date.now())) { try { await chrome.storage.local.set({ [REL_CACHE_KEY]: map }); } catch (e2) {} }
        return map;
      } catch (e) { return {}; }
    });
  }

  function pruneRelCache(map, now) {
    let dirty = false;
    for (const k of Object.keys(map)) {
      if (!map[k] || (now - (map[k].at || 0)) >= REL_TTL_MS) { delete map[k]; dirty = true; }
    }
    const keys = Object.keys(map);
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0));
      for (let i = 0; i < keys.length - MAX_ENTRIES; i++) { delete map[keys[i]]; dirty = true; }
    }
    return dirty;
  }

  async function writeRelCache(key, entry) {
    return relCacheTask(async function () {
      try {
        const o = await chrome.storage.local.get(REL_CACHE_KEY);
        const map = (o && o[REL_CACHE_KEY] && typeof o[REL_CACHE_KEY] === 'object') ? o[REL_CACHE_KEY] : {};
        pruneRelCache(map, Date.now());
        map[key] = entry;
        pruneRelCache(map, Date.now());
        await chrome.storage.local.set({ [REL_CACHE_KEY]: map });
      } catch (e) { /* 写缓存失败不影响本次结果 */ }
    });
  }

  async function fromAiRelation(a, b) {
    try {
      const got = await self.KH.Config.load();
      const ai = ((got && got.config) || got || {}).ai || {};
      if (ai.channel && ai.channel !== 'taiji') {
        throw new Error('当前不是太极AI 通道，股权关联核验不走公网 AI（需要时请到设置页切回太极AI）');
      }
    } catch (e) {
      if (e && e.message && e.message.indexOf('当前不是太极AI') === 0) throw e;
    }
    const T = self.KhTaiji;
    if (!T || typeof T.relationOf !== 'function') throw new Error('太极AI 通道没加载');
    const res = await T.relationOf(a, b, AI_FALLBACK_MS + 2000);
    if (!res || !res.ok) throw new Error((res && res.error) || 'AI 没有给出关联结论');
    const one = REL_TO_STATE[res.relation] || REL_TO_STATE.unknown;
    return { relation: one.relation, type: res.relation || 'unknown', label: one.label, reason: String(res.reason || ''), source: 'ai', inferred: true };
  }

  /**
   * 查两家公司的直接控股关联。仅 AI 推断（source:'ai', inferred:true），不是工商登记结果。
   * @param {{a:string,b:string}} msg
   */
  const RELATION_INFLIGHT = new Map();

  async function relationLookupInner(msg) {
    const a = String((msg && msg.a) || '').trim();
    const b = String((msg && msg.b) || '').trim();
    if (!a || !b) return { ok: false, error: '公司名为空' };
    if (normName(a) === normName(b)) {
      return { ok: true, relation: 'related', type: 'same-controller', label: '同一主体', reason: '公司名称归一后相同', source: 'name', inferred: false };
    }
    const key = [normName(a), normName(b)].sort().join('\u0001');
    const cache = await readRelCache();
    const hit = cache[key];
    if (hit && hit.relation && (Date.now() - (hit.at || 0)) < REL_TTL_MS) {
      return { ok: true, relation: hit.relation, type: hit.type || '', label: hit.label || '', reason: hit.reason || '', source: hit.source || 'ai', inferred: true, cached: true };
    }
    const chans = await readChannels();
    if (!chans.ai) return { ok: false, error: '太极AI 通道已关闭（股权关联核验仅支持太极AI 推断）' };
    let out;
    try {
      out = await fromAiRelation(a, b);
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
    if (out.relation !== 'unknown') {
      await writeRelCache(key, { relation: out.relation, type: out.type, label: out.label, reason: out.reason, source: 'ai', at: Date.now() });
    }
    return Object.assign({ ok: true }, out);
  }

  Entity.relationLookup = function (msg) {
    const a = String((msg && msg.a) || '').trim();
    const b = String((msg && msg.b) || '').trim();
    if (!a || !b) return Promise.resolve({ ok: false, error: '公司名为空' });
    if (normName(a) === normName(b)) return relationLookupInner(msg);
    const key = [normName(a), normName(b)].sort().join('\u0001');
    const old = RELATION_INFLIGHT.get(key);
    if (old) return old;
    const p = relationLookupInner(msg);
    RELATION_INFLIGHT.set(key, p);
    const clear = function () { if (RELATION_INFLIGHT.get(key) === p) RELATION_INFLIGHT.delete(key); };
    p.then(clear, clear);
    return p;
  };
  Entity.fromAiRelation = fromAiRelation;

  self.KH = self.KH || {};
  self.KH.Entity = Entity;
})();
