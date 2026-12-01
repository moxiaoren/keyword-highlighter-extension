/**
 * background/ai.js · 面板「AI 助手」的**唯一请求出口**
 * ----------------------------------------------------------------------------
 * 【2.0.16.4 · 用户 m19483】只保留太极AI 一条通路。
 *   用户原话：「只保留太极 AI，其余 AI 接口和调用路径全部移除」。
 *   因此删掉了两条老通路：
 *     · DeepSeek 网页对话（要开 chat.deepseek.com 标签页，靠 content/web-chat.js 打字读回复）；
 *     · OpenAI 兼容 API（设置里填 baseUrl / apiKey / model 那条）。
 *   对话一律转给 background/taiji.js：走站点自己的登录会话（cookie）、模型清单与 SSE。
 *   好处：不再出现任何对话页标签页，也不用用户自备 Key。
 * 仍然放在后台的原因：内容脚本里的 fetch 按**页面来源**走 CORS，站点不会给任意网站放行；
 *   service worker 是扩展自己的来源 + host_permissions: <all_urls> 才发得出去。
 *
 * 隐私：账号存本机 storage；密码只在登录那一次请求里出现，不写 storage、不写日志、不进导出。
 * ========================================================================= */

(function () {
  'use strict';

  const AI = {};

  /* 【2.0.19 体检】深查是串行跑的，每张卡都 get(null) 一次 = 把整库（政策缓存、笔记）
   * 复制进 JS。配置是低频变更：短缓存 + storage.onChanged 立即失效，不靠猜过期。
   * 【2.0.20 · 体检 B6】3s 太短：每次 readConfig 都 storage.local.get(null)，会把 300 条深查缓存
   * （100–250KB）一起反序列化；变更事件本来就立即清缓存，拉长到 10s 不影响设置生效速度。 */
  const CFG_TTL = 10000;
  let cfgCache = null;
  let cfgAt = 0;
  let cfgGen = 0;            /* 配置代：变更事件一来就 ++，在飞的 get 不许把旧值写回缓存 */
  try {
    if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
      chrome.storage.onChanged.addListener((changes, area) => {
        try {
          if (area !== 'local') return;
          /* 【2.0.19 体检】深查每张卡都会写 khRiskAuditV1：不过滤键名的话，缓存刚建就被这次写入清掉，
           * 3s 缓存在最需要它的串行深查里等于没做。这里只认配置键（Config.storageKeys）。 */
          const C = self.KH && self.KH.Config;
          const keys = (C && typeof C.storageKeys === 'function') ? C.storageKeys() : null;
          if (!keys || !keys.length) { cfgGen++; cfgCache = null; return; }
          for (let i = 0; i < keys.length; i++) {
            if (changes && changes[keys[i]]) { cfgGen++; cfgCache = null; return; }
          }
        } catch (e) { /* 变更事件坏掉就只靠 TTL */ }
      });
    }
  } catch (e) { /* 没有变更事件就只靠 TTL */ }

  /** 当前配置里的 `ai` 段（读 storage → Config.merge/normalize 这条唯一归一）。 */
  function readConfig() {
    if (cfgCache && (Date.now() - cfgAt) < CFG_TTL) return Promise.resolve(cfgCache);
    const gen = cfgGen;
    return Promise.resolve()
      .then(() => chrome.storage.local.get(null))
      .then((all) => {
        const C = self.KH && self.KH.Config;
        if (!C || typeof C.merge !== 'function') return {};
        const merged = C.merge(all || {});
        const normalized = (typeof C.normalize === 'function') ? C.normalize(merged).config : merged;
        const ai = (normalized && normalized.ai) || {};
        /* 读的过程中配置被改过（gen 变了）⇒ 这份结果已经过期，不许写回缓存。 */
        if (gen === cfgGen) { cfgCache = ai; cfgAt = Date.now(); }
        return ai;
      })
      .catch(() => ({}));
  }

  /**
   * 发一次对话（面板 AI 分页、设置页「测试连接」共用）。
   * @param {{messages?: Array, model?: string, override?: Object, timeoutMs?: number}} msg
   * @returns {Promise<{ok:boolean, text?:string, error?:string, needLogin?:boolean, usage?:Object}>}
   */
  /* 【2.0.20.1 · 用户 m09119】publicOnly 已删除：对话固定走太极、深查按通道分流，
   * 不再有「某条路只能走太极」的一刀切守卫（未知通道仍在 riskCheck 里显式失败）。 */

  /* 【2.0.19.18 · 用户 m10205】通道只管「AI 深查」，不再管太极账号：
   * 选九问时照样能登录、取模型清单、退出 —— 面板 AI 助手本来就固定走太极，
   * 旧守卫会让「换深查通道」连带弄坏 AI 助手（模型清单取不到），两个模块必须互不影响。 */

  AI.chat = async function (msg) {
    const payload = msg || {};
    const ai = await readConfig();
    if (ai.enabled === false) return { ok: false, error: 'AI 助手已在设置里关闭' };
    /* 【2.0.20.1 · 用户 m09119】对话固定走太极：不再按通道拦（选了九问也照常用对话）。
     * 通道只影响「AI 深查」，分流在下面 riskCheck 里。 */
    if (!self.KhTaiji) return { ok: false, error: '太极AI 通道没加载（扩展需要更新）' };
    return self.KhTaiji.chat(payload);
  };

  /** 设置页「测试连接」：发一句最短的，确认真能收到回复。 */
  AI.test = function (override) {
    return AI.chat({ messages: [{ role: 'user', content: '你好' }], override: override || null });
  };

  /* ---------------- 主标题 / 图标「AI 深查」（2.0.18 · m24795） ---------------- */

  /** 图标字节上限：站点单文件 5MB（模板 mFileSize ?? 5），超过就不带图，只按名称核验。 */
  const ICON_MAX = 5 * 1024 * 1024;
  /* 【2.0.17.5 · 用户 m26306】深查固定用这个模型（站点 tmpl 里 imageInput=true 的那个，
   * 名字就是用户在设置页看到的那一条）。**不跟随面板下拉**：核验要稳定可复现，
   * 换模型只换这一处；站点若改名，就代表这条链路要重新对齐。 */
  const RISK_MODEL = 'deepseek::deepseek-v4.1-flash-1017';

  /** Uint8Array → base64（分块，避免 apply 参数爆炸）。 */
  function b64Of(u8) {
    let out = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      out += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(out);
  }

  /**
   * 【2.0.18.2 · 用户 m27947】私有地址不外送 + 不带凭据。
   *   用户原话：「私有地址不外送 + 去掉凭据」。理由两条：
   *     ① 图标字节会被 base64 后随 files 发给太极AI 站点 —— 内网图片不该离开内网；
   *     ② 原来 fetch 带 credentials:'include'，等于用用户的内网登录态去 GET 页面给的任意地址，
   *        页面可控时就是「扩展当内网跳板」（盲 SSRF / 带副作用的 GET），必须去掉。
   *   只认 https 公网地址：http、内网、回环、链路本地、单标签主机名（intranet 这类）一律跳过。
   */
  function hostOf(u) {
    try { return String(new URL(u).hostname || '').replace(/^\[|\]$/g, '').toLowerCase(); } catch (e) { return ''; }
  }

  function isPrivateHost(h) {
    if (!h) return true;
    if (h === 'localhost' || /\.(localhost|local|internal|intranet|lan|corp|home)$/.test(h)) return true;
    if (h.indexOf('.') < 0 && h.indexOf(':') < 0) return true;   /* 无点主机名：内网短名 */
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      const a = Number(m[1]); const b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 169 && b === 254) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;         /* CGNAT 100.64/10 */
      return false;
    }
    if (h === '::1' || h === '::') return true;
    if (/^::ffff:/.test(h)) return true;                        /* IPv4 映射 */
    if (/^f[cd][0-9a-f]{2}:/.test(h)) return true;              /* fc00::/7 ULA */
    if (/^fe[89ab][0-9a-f]:/.test(h)) return true;              /* fe80::/10 链路本地 */
    return false;
  }

  /** 图标能不能取：'' 可以取；'empty' 没给；'scheme' 非 https；'private' 内网/回环。 */
  AI.iconSkip = function (src) {
    const s = String(src || '').trim();
    if (!s) return 'empty';
    if (/^data:image\//i.test(s)) return '';
    if (!/^https:\/\//i.test(s)) return 'scheme';
    if (isPrivateHost(hostOf(s))) return 'private';
    return '';
  };

  /** 图标 → dataURL。站外图标在内容脚本里按页面来源走 CORS 多半取不到，所以放后台取。 */
  async function iconDataUrl(src) {
    if (/^data:image\//i.test(src)) return src;
    if (AI.iconSkip(src)) return '';
    try {
      const r = await fetch(src, { credentials: 'omit' });
      if (!r.ok) return '';
      const buf = await r.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > ICON_MAX) return '';
      const type = String(r.headers.get('content-type') || 'image/png').split(';')[0].trim();
      if (type.indexOf('image/') !== 0) return '';
      return 'data:' + type + ';base64,' + b64Of(new Uint8Array(buf));
    } catch (e) { return ''; }
  }

  /** 允许的枚举：模型偶尔会自由发挥（「高风险」/「risky」/「是」），统一收敛到这三档。 */
  const RISK_VERDICT = { safe: 'safe', suspect: 'suspect', risky: 'risky' };
  const RISK_ICON = { none: 'none', similar: 'similar', risky: 'risky' };

  function pickVerdict(v) {
    const s = String(v || '').trim().toLowerCase();
    if (/risky|high|非常高|高风险/.test(s)) return 'risky';
    if (/suspect|medium|存疑|可疑|待核/.test(s)) return 'suspect';
    if (/safe|low|安全|无风险/.test(s)) return 'safe';
    return '';
  }

  function pickIconRisk(v) {
    const s = String(v || '').trim().toLowerCase();
    if (/risky|高风险/.test(s)) return 'risky';
    if (/similar|模仿|相似|像/.test(s)) return 'similar';
    if (/none|no|未发现|不像|无关/.test(s)) return 'none';
    return 'unknown';
  }

  /**
   * 开发者风险：none / watch / risky。只认这三个词，别把自由文本当结论。
   */
  function pickDevRisk(v) {
    const s = String(v || '').trim().toLowerCase();
    if (/risky|high|高风险/.test(s)) return 'risky';
    if (/watch|suspect|medium|可疑|存疑|留意/.test(s)) return 'watch';
    if (/none|ok|safe|normal|正常|未发现/.test(s)) return 'none';
    return '';
  }

  /**
   * 包名风险（2.0.19.30 · 用户 m14593）：none / suspect / risky。
   * 只看「包名是否指向违规网站或违规主体」，与 verdict 分开存，卡片单独一行展示。
   */
  function pickPkgRisk(v) {
    const s = String(v || '').trim().toLowerCase();
    if (/risky|high|违规站点|违规站|高风险/.test(s)) return 'risky';
    if (/suspect|watch|medium|可疑|存疑|不一致/.test(s)) return 'suspect';
    if (/none|ok|safe|normal|正常|未发现/.test(s)) return 'none';
    return '';
  }

  /** 信源：只收 http(s)，最多 5 条；条目可以是字符串，也可以是 { url }。
   *  模型编的链接宁可少收，也不让卡片渲染出 javascript: 之类的地址。 */
  function srcList(v) {
    const out = [];
    const arr = (v instanceof Array) ? v : (v ? [v] : []);
    for (let i = 0; i < arr.length && out.length < 5; i++) {
      const one = arr[i];
      const u = String((one && one.url) || one || '').trim().slice(0, 300);
      if (/^https?:\/\//i.test(u)) out.push(u);
    }
    return out;
  }

  /**
   * 从回复里抠出那一行 JSON。模型可能包代码块、加解释、甚至只回半截 ——
   * 依次尝试：整段 → 第一个 { 到最后一个 } → 正则逐字段兜底。都失败就返回 null，
   * 调用方把原文当「未查明」，绝不用猜测冒充结论。
   */
  function parseRisk(text) {
    const s = String(text || '');
    const tryOne = (raw) => {
      try {
        const o = JSON.parse(raw);
        if (o && typeof o === 'object') return o;
      } catch (e) { /* 下一手 */ }
      return null;
    };
    let o = tryOne(s.trim());
    if (!o) {
      const a = s.indexOf('{');
      const b = s.lastIndexOf('}');
      if (a >= 0 && b > a) o = tryOne(s.slice(a, b + 1));
    }
    if (!o) return null;
    const cats = [];
    const rawCats = o.cats;
    if (rawCats instanceof Array) {
      for (let i = 0; i < rawCats.length && i < 6; i++) if (rawCats[i]) cats.push(String(rawCats[i]).slice(0, 12));
    } else if (rawCats) cats.push(String(rawCats).slice(0, 12));
    return {
      verdict: pickVerdict(o.verdict) || '',
      brand: String(o.brand || '').slice(0, 40),
      /* 【2.0.19 · 用户 m27658】模型给出的「像哪款违规应用」：卡片上单独一句，比裸词更好理解。 */
      ref: String(o.ref || o.similar || '').slice(0, 40),
      cats: cats,
      iconRisk: pickIconRisk(o.iconRisk),
      /* 【2.0.19.19 · 用户 m10521】新增四项：包名回显 / 上架市场 / 开发者风险 / 信源。
       * 全部可选：旧模型没给就是空串、空数组，卡片按缺省不显示，不影响老结论。 */
      pkg: String(o.pkg || '').slice(0, 80),
      markets: String(o.markets || '').slice(0, 200),
      devRisk: pickDevRisk(o.devRisk),
      pkgRisk: pickPkgRisk(o.pkgRisk),
      detail: String(o.detail || o.evidence || '').slice(0, 400),
      srcs: srcList(o.srcs),
      why: String(o.why || o.reason || '').slice(0, 160)
    };
  }

  /**
   * 主标题 / 图标的风险核验：交给太极AI **联网**做，返回结构化结论供卡片回填。
   * 【2.0.17.3 · 用户 m25410】从「点一下看一段话」改成「自动跑 + 可回填」：
   * 结论必须是一行 JSON（verdict / brand / cats / iconRisk / why），面板按 key 落缓存，
   * 重开面板直接渲染 —— 所以这里**不容忍自由文本**：解析失败就 ok:false，卡片显示「— 未查明」。
   * @returns {Promise<{ok:boolean, data?:Object, text?:string, error?:string, needLogin?:boolean}>}
   */
  AI.riskCheck = async function (msg) {
    const p = msg || {};
    const title = String(p.title || '').trim();
    if (!title) return { ok: false, error: '没有主标题，没法核验' };
    const ai = await readConfig();
    if (ai.enabled === false) return { ok: false, error: 'AI 助手已在设置里关闭' };
    /* 【2.0.17.6 · 用户 m26871】开发者/主体一起给模型：名称对得上品牌但开发者是官方主体时不要判蹭品牌。 */
    const dev = String(p.dev || '').trim();
    /* 【2.0.19.19 · 用户 m10521】包名和主标题同源（抓取表里的「包名」行），一起送模型：
       同一个名字在不同包名上可能是一款正版 + 一款换皮，光看名称分不出来。 */
    const pkg = String(p.pkg || '').trim();
    const prompt = [
      /* 【2.0.19 · 用户 m27658】主判「像不像」：名称/图标与已知色情、资金盘、博彩、诈骗类应用（含马甲、换皮）的相似度；
       * 其次才是蹭正规品牌；直接违规词只作兜底。仍只做分类，不展开细节。 */
      '联网核验这个应用，只做风险分类，不要复述或展开任何违规细节：',
      '①先比对：名称与图标是否与已知的色情软件、资金盘、博彩、诈骗、违规贷款类应用（含其马甲、同名站点、换皮版本）相同或高度相似——像就把该应用名写进 ref，verdict 写 suspect，明显是同一款或换皮写 risky；',
      '②再判蹭牌：名称/图标是否蹭知名正规应用或品牌（开发者/主体是该品牌的官方主体时不算蹭，verdict 写 safe）；',
      '③最后兜底：名称或图标本身是否直接带色情、赌博、资金盘、诈骗、违规贷款的词；',
      '③之二·核验包名：用包名搜「包名」「包名 + 应用名」「包名 + 开发者」，看它是否出现在博彩/色情站点、资金盘推广页或违规主体名下。搜到确凿证据才写 pkgRisk，搜不到写 none（不要因为搜不到写 suspect）；包名与名称或开发者明显不是同一款（例如包名是别家厂商的）写 suspect；',
      /* 【2.0.19.1 · 用户 m01400】第 6 条：网赚类关注点。用户原话「软件名称、图标是否可能是网赚 app（线上兼职、或者游戏、应用性质的看广告领红包等。比如，花开见喜、轻松快解压、鸭生赢家、有一只猪）」。 */
      '④再看网赚：名称、图标或开发者是否像网赚类应用 —— 线上兼职、做任务提现、看广告领红包、小游戏刷金币换现金（用户给的例子：花开见喜、轻松快解压、鸭生赢家、有一只猪）。像就把「网赚」写进 cats，verdict 至少 suspect（明显就是这一类写 risky），ref 写相似应用名或空串；',
      /* 【2.0.19.19 · 用户 m10521】三条新判据：上架市场、开发者风险、低质灰产。 */
      '⑤查上架市场（固定动作，每次都要做）：按苹果 App Store、华为应用市场、小米应用商店、OPPO 软件商店、荣耀应用市场、vivo 应用商店、应用宝、百度手机助手、360 手机助手、魅族应用商店这 10 个市场逐个查证，按这个顺序写全 markets（形如「苹果? 华为? 小米? OPPO? 荣耀? vivo? 应用宝? 百度? 360? 魅族?」）。只有详情页明确在架才写「市场✓」，明确没有或已下架写「市场✗」，查不到写「市场?」；不许猜，也不许把第三方下载站当成官方市场（但可作为低质灰产依据）；',
      '⑥评开发者：开发者/主体名是否与已知的资金盘、博彩、诈骗、违规贷款主体相同或高度相似，或明显是「批量上架低质工具」的开发者。devRisk 只写 none / watch / risky：证据不足写 none，不要因为陌生就写 watch，也不要因为名字陌生就写 risky；',
      '⑦看低质灰产：是否为批量上架的低质工具、或蹭同类知名产品的换皮应用（假清理大师、假省电、假 WiFi、假文件管理器、假扫描），开发者还大量上架同类换皮。命中就把「低质灰产」写进 cats，verdict 至少 suspect；',
      '只输出一行 JSON，不要代码块，不要任何解释：',
      '{"verdict":"safe|suspect|risky","ref":"相似的违规应用名或空串","brand":"蹭到的正规品牌或空串","cats":[],"iconRisk":"none|similar|risky","devRisk":"none|watch|risky","pkgRisk":"none|suspect|risky","markets":"苹果? 华为? 小米? OPPO? 荣耀? vivo? 应用宝? 百度? 360? 魅族?","srcs":["https://…"],"why":"30 字以内一句话","detail":"120 字以内判断细节与原因"}',
      'cats 只能从这些里选，最多三个、每个不超过六个字：色情、赌博、资金盘、诈骗、违规贷款、网赚、低质灰产。srcs 只放你真实搜到、并据以判断的页面地址（最多三条），不要编造、不要放应用下载地址；一条都没搜到就写 []。',
      'detail 只在点「依据」时展示：120 字以内，写清看了什么（名称、图标、包名、市场、搜索）、为什么这样判、哪条证据支撑；不展开违规玩法、不给下载地址。',
      '没有附图时 iconRisk 写 unknown。应用名称（主标题-副标题）：' + title
    ].concat(dev ? ['开发者/主体：' + dev] : [], pkg ? ['包名：' + pkg] : []).join('\n');
    const files = [];
    const icon = String(p.icon || '').trim();
    /* 内网 / 非 https 的图标不取也不发；卡片上要写明为什么没看图（用户 m27947）。 */
    const iconSkip = icon ? AI.iconSkip(icon) : '';
    if (icon && !iconSkip) {
      const data = await iconDataUrl(icon);
      /* src 只在公网 https 时保留：上传端点不通时九问能改走 remote_url 自己取图（2.0.19.17）。 */
      if (data) files.push({ name: 'icon.png', data: data, src: /^https:\/\//i.test(icon) ? icon : '' });
    }
    /* 【2.0.20.1 · 用户 m09119 / m09112】深查按通道分流：九问只承载深查，选中哪条就用哪条。
     * 非太极通道下改用「数据填入问题」—— 平台侧（九问应用）已经配好系统提示词，
     * 扩展只负责把应用名 / 开发者 / 图标填进问题；未知通道显式失败，绝不回落到太极（评审 B1）。
     * 对话不在这里：对话固定走太极，见 background/service-worker.js 的 ask 分支。
     * 自定义网页 AI 通路已下架，历史 `custom` 值在 config.js 的归一里迁回 taiji。 */
    const ch = String(ai.channel || 'taiji');
    /* 【2.0.19.16 · 用户 m09759】九问应用里已经配好系统提示词（见 docs/九问应用-系统提示词.md），
     * 扩展再发一遍指令就是两套口径打架：这里只填数据（名称 / 开发者），
     * 输出格式与判定顺序全部交给平台提示词。 */
    const dataQuery = [
      '请按系统提示词核验下面这个应用，只回一行 JSON：',
      '应用名称：' + title
    ].concat(dev ? ['开发者/主体：' + dev] : [])
      .join('\n');
    /* 包名单独追加，避免改动上面的数组拼装顺序（旧用例按行断言）。 */
    const dataQueryText = pkg ? (dataQuery + '\n包名：' + pkg) : dataQuery;
    let r = null;
    if (ch === 'jiuwen') {
      if (!self.KhJiuwen) return { ok: false, error: '九问通道没加载（扩展需要更新）' };
      r = await self.KhJiuwen.ask({ cfg: ai.jiuwen || {}, text: dataQueryText, messages: [{ role: 'user', content: dataQueryText }], files: files });
    } else if (ch === 'taiji') {
      if (!self.KhTaiji) return { ok: false, error: '太极AI 通道没加载（扩展需要更新）' };
      /* 【2.0.18.3 · m28516】深查收进一个固定对话窗（后台给的 tab<id>#risk）。 */
      r = await self.KhTaiji.chat({ model: RISK_MODEL, chatId: String(p.chatId || ''), messages: [{ role: 'user', content: prompt }], webSearch: true, files: files });
    } else {
      return { ok: false, error: '通道路由异常（' + String(ch || '(空)') + '）：AI 深查已停止，不会改走公网。请到设置页重新选择通路。' };
    }
    if (!r || !r.ok) return r || { ok: false, error: '没有回执' };
    const got = parseRisk(r.text);
    if (!got || !got.verdict) {
      return { ok: false, error: '模型没有按约定回结构化结论（已跳过，不猜）', text: String(r.text || '').slice(0, 400) };
    }
    const out = Object.assign({}, got);
    out.via = ch;            /* 诊断用：这张结论是哪条通道给的（taiji / jiuwen） */
    if (iconSkip) out.iconSkip = iconSkip;
    /* 【2.0.19.17 · 用户 m09873】图标到底有没有随请求送达，由回执说，不由问题文本说：
       本地取到图标 ≠ 平台收到；上传失败时 J.ask 跳过该图并回 filesSkipped，这里如实透出。 */
    out.iconFetch = files.length > 0;
    /* 【2.0.19.18 · 用户 m10205】以九问真正收到的 upload_mediums 条数为准：
       只有 Dify 口径的 id 时 J.ask 会跳过，这里就不能说「已送达」。 */
    out.uploadMediumsCount = r.uploadMediumsCount || 0;
    out.iconSent = files.length > 0 && out.uploadMediumsCount > 0;
    out.filesSkipped = r.filesSkipped || 0;
    out.filesFallback = r.filesFallback || 0;
    return { ok: true, data: out, text: String(r.text || '').slice(0, 400) };
  };

  /* ---------------- 太极AI：设置页的登录 / 模型清单 / 退出 ---------------- */

  AI.taijiLogin = async function (msg) {
    return (self.KhTaiji && self.KhTaiji.login) ? self.KhTaiji.login(msg || {})
      : Promise.resolve({ ok: false, error: '太极AI 通道没加载（扩展需要更新）' });
  };
  AI.taijiModels = async function () {
    return (self.KhTaiji && self.KhTaiji.models) ? self.KhTaiji.models()
      : Promise.resolve({ ok: false, error: '太极AI 通道没加载（扩展需要更新）' });
  };
  AI.taijiLogout = async function () {
    return (self.KhTaiji && self.KhTaiji.logout) ? self.KhTaiji.logout()
      : Promise.resolve({ ok: false, error: '太极AI 通道没加载（扩展需要更新）' });
  };

  self.KhAi = AI;
})();
