/* ============================================================================
 * offscreen/ocr.js · 图片文字识别（OCR）引擎封装（跑在 MV3 offscreen 文档里）
 * ----------------------------------------------------------------------------
 * 它只做四件事，业务（哪个词、哪个格子、怎么展示）一律不在这里：
 *   ① **语言包投递**：把语言包字节弄进 tesseract 读得到的地方（本地缓存优先）
 *   ② **引擎生命周期**：按语言集合建 worker、空闲即销毁（省内存）
 *   ③ **串行队列**：一次只识别一张图（CPU 密集，并发只会互相拖慢）
 *   ④ **结果回传**：统一 `{type: ocr:result, to:'background', requestId, ...}`
 *
 * ============================ 真浏览器实测得到的三条铁律 ============================
 * （_e2e/probe-ocr1~6.js，证据见 tests/E2E-REPORT.md「图片文字识别」小节）
 *
 * ① `langPath` **必须显式给**，而且要给一个"扩展内的本地目录"。
 *    tesseract 在 langPath 为空时会**自己去 jsDelivr CDN** 拉语言包（实测抓到
 *    `cdn.jsdelivr.net/npm/@tesseract.js-data/chi_sim/4.0.0_best_int/...`）。
 *    我们的隐私承诺是"除了本项目自己的语言包地址，不访问任何网络"，所以：
 *      · worker 的 langPath 固定 = `chrome-extension://<id>/vendor/lang`（本地目录，
 *        没放包时只会 404，**永远不会**退化成上网）；
 *      · 真正的语言包字节由**我们自己**取（下载 + sha256 校验 / 手动导入 / 本地文件）
 *        后写进 tesseract 的 IndexedDB 缓存，worker 读缓存 → 断网可用（实测 442ms 起引擎）。
 *
 * ② 语言包不能靠"把字节塞进 langs 参数"（`{code,data}`）—— 该版本 worker 里那条分支
 *    会导致 `initialization failed`（实测 4 种组合全败：gz/解压 × 单/双语言）。
 *    能用的只有两条：可访问的 langPath，或 tesseract 自己的缓存。我们选了后者（可校验）。
 *
 * ③ 缓存键 = `<cachePath>/<lang>.traineddata`，库 = `keyval-store` / 表 `keyval`，
 *    值是**解压后**的 traineddata（库代码：先按 gzip 魔数解压、再写缓存，所以写缓存也必须写解压后的）。
 * ========================================================================= */
'use strict';

(function () {
  const MSG = self.KH.MSG;

  /** 语言包本地缓存的键前缀（= tesseract 的 cachePath；改这里等于让旧缓存自动失效） */
  const CACHE_KEY = 'kh-ocr-lang-v1';
  const IDB_DB = 'keyval-store';
  const IDB_STORE = 'keyval';
  const MANIFEST_URL = 'vendor/tesseract/lang-manifest.json';
  /** 可选：完全离线时把 `<file>` 放进扩展目录的这里，引擎直接读本地文件（无需缓存） */
  const LOCAL_LANG_DIR = 'vendor/lang';

  /* ---- 主引擎（PP-OCR）的资产（S2）----
   * ORT 胶水 + wasm **随包**（MV3 的 `script-src 'self'` 禁远程脚本，而胶水就在 import 链上）；
   * 模型三件**运行时下载**（6.27MB，多数用户根本用不到），走站点 + 清单双闸（sha256 + bytes）。 */
  const ORT_GLUE_PATH = 'vendor/ort/ort.wasm.min.mjs';
  const ORT_DIR_PATH = 'vendor/ort/';
  const PPU_ENTRY_PATH = 'vendor/ppu-paddle-ocr/web/index.js';
  const MODEL_MANIFEST_URL = 'vendor/ppocr/models-manifest.json';
  /** 模型缓存键前缀：**清单里的 `cacheKey` 才是真源**，这只是清单读不到时的兜底（改这里等于换缓存） */
  const MODEL_CACHE_KEY = 'kh-ocr-model-v1';
  /** 主引擎冷启动（两个 session + 三份资产就位）给足时间：首次要下 6.27MB */
  const PPOCR_CREATE_TIMEOUT_MS = 180000;
  /** 识别引擎（#12）：`auto` 主引擎 + 会话内回落、`ppocr` 只用主引擎、`tesseract` 只用兼容引擎 */
  const ENGINE_PPOCR = 'ppocr';
  const ENGINE_TESSERACT = 'tesseract';
  const ENGINE_MODES = ['auto', ENGINE_PPOCR, ENGINE_TESSERACT];
  /** 识别前的最长边上限（表格截图通常 <1000px；再大只是白烧 CPU） */
  const MAX_EDGE = 1600;
  /* 【P3 安全】消息体上限：只接受扩展自己的页面/后台发来的消息，并给大字段设硬上限，
   * 避免任意来源把超大 base64/PDF 塞进不可见文档造成内存峰值。上限高于现有合法载荷：
   * 模型最大件 4.46MB（base64≈5.95M）、语言包 1.98MB（base64≈2.64M）、
   * 后台 PDF 直读上限 24MB（base64≈32M）、兼容旧路径 40MB（base64≈53.4M）。 */
  const MAX_BASE64_CHARS = 10 * 1024 * 1024;
  const MAX_DATA_URL_CHARS = 24 * 1024 * 1024;
  const MAX_PDF_DATA_CHARS = 56 * 1024 * 1024;
  /** 空闲多久销毁引擎（worker 常驻约几十 MB，闲着就该还回去） */
  /* 【2.0.22.9 · P1-1】空闲销毁时长。原来 90 秒，但 offscreen 是**不可见文档**，Chrome 对
   * 不可见文档的定时器按约「1 次/分钟」节流 —— 真机实测空闲 100 秒引擎仍在（定时器还没轮到）。
   * 降到 60 秒、并配一条「下次要用之前判超龄」的第二通道（见 getPpocr），
   * 这样"人走了"和"人回来了"两侧都有闸，不新增任何权限。 */
  const IDLE_MS = 60000;
  /** 单个语言集合的建引擎超时 */
  const CREATE_TIMEOUT_MS = 90000;

  const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

  /* ---------------- 小工具 ---------------- */

  function url(rel) { return chrome.runtime.getURL(rel); }

  function timeout(promise, ms, tag) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        const e = new Error('超时：' + tag + '（' + ms + 'ms）');
        e.code = 'timeout';
        reject(e);
      }, ms);
      Promise.resolve(promise).then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });
  }

  async function sha256Hex(bytes) {
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  function isGzip(bytes) { return bytes && bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b; }

  async function gunzip(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /* ---------------- IndexedDB（tesseract 用的就是 idb-keyval：库名/表名固定） ---------------- */

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_DB);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onerror = () => reject(req.error || new Error('打不开 IndexedDB'));
      req.onsuccess = () => resolve(req.result);
    });
  }

  async function idbRun(mode, fn) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, mode);
      const req = fn(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => { db.close(); resolve(req && req.result); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB 事务失败')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB 事务中止')); };
    });
  }

  const cacheGetKey = (lang) => CACHE_KEY + '/' + lang + '.traineddata';
  const idbGet = (key) => idbRun('readonly', (st) => st.get(key));
  const idbPut = (key, val) => idbRun('readwrite', (st) => st.put(val, key));
  const idbDel = (key) => idbRun('readwrite', (st) => st.delete(key));

  /* ---------------- 语言包清单 ---------------- */

  let manifestPromise = null;
  function getManifest() {
    if (!manifestPromise) {
      manifestPromise = fetch(url(MANIFEST_URL)).then((r) => {
        if (!r.ok) throw new Error('读不到语言包清单（HTTP ' + r.status + '）');
        return r.json();
      }).catch((e) => { manifestPromise = null; throw e; });
    }
    return manifestPromise;
  }

  /**
   * 兼容/兜底引擎（Tesseract）的语言包表。
   * 【S2 起档位取消（#12 裁决）】原来这里是 `packsOf(m, quality)` —— `fast` 走 `packs`、
   * `best` 走 `variants.best.packs`。现在清单里**只有快档两包**，"更准"由主引擎（PP-OCR）承担，
   * 所以整个档位维度（含缓存键后缀 `_std`、语言码后缀）一并删掉。
   * 用户可见的选择只剩 `imgOcr.engine`，而它选的是**引擎**，不是包。
   */
  function packsOf(m) { return (m && m.packs) || {}; }
  function packOf(m, lang) {
    const pack = packsOf(m)[lang];
    if (!pack) throw Object.assign(new Error('未知语言：' + lang), { code: 'lang-unknown' });
    return pack;
  }

  /** 关键词要哪些语言：含中日韩统一表意文字 → 中英双包；纯 ASCII → 只 eng（快一倍）。
   *  【2.0.1.17 右键任意图 OCR】没有关键词（用户随手右键一张图，没有词可参考）时**不能**按 ASCII 走
   *  ——那等于赌图上是拉丁字母，中文图会白白报「没认出文字」。这种情况取中英双包（缺哪个用哪个）。 */
  function langsForKeyword(text) {
    const s = String(text == null ? '' : text);
    if (!s.trim()) return ['chi_sim', 'eng'];
    return CJK_RE.test(s) ? ['chi_sim', 'eng'] : ['eng'];
  }

  /**
   * 实际可用的语言码：**清单里没有的包就丢掉它**。
   * 例：只下到中文包时，中文关键词仍可按 `chi_sim` 识别（标准模型对拉丁字母也够用），
   * 而不是因为缺 `eng` 整张图都识别不了。一个包都没有时给明确提示。
   */
  async function pickLangs(keyword) {
    const m = await getManifest();
    const packs = packsOf(m);
    const got = langsForKeyword(keyword).filter(function (code) { return !!packs[code]; });
    if (!got.length) {
      throw Object.assign(new Error('语言包未就绪（请到设置页 → 图片识别 → 兼容引擎语言包 里下载或手动导入）'),
        { code: 'lang-missing' });
    }
    return got;
  }

  /* ---------------- 语言包投递 ---------------- */

  /** 各语言的本地文件是否存在（可选路径；不存在不是错误） */
  async function hasLocalPack(file) {
    try {
      const r = await fetch(url(LOCAL_LANG_DIR + '/' + file), { cache: 'no-store' });
      return !!r.ok;
    } catch (e) { return false; }
  }

  /**
   * 保证某语言"引擎读得到"：
   *   ① 本地缓存里已有解压后的数据 → 直接可用（tesseract 会读缓存）
   *   ② 扩展目录里放了本地包 → 也直接可用（langPath 指向那里）
   *   ③ 都没有 → 报 `lang-missing`（**绝不偷偷上网**；用户去设置页下载或手动导入）
   */
  async function ensureLang(lang) {
    const m = await getManifest();
    const pack = packOf(m, lang);
    const cached = await idbGet(cacheGetKey(lang));
    if (cached && cached.length) return { lang: lang, source: 'cache', bytes: cached.length };
    if (await hasLocalPack(pack.file)) return { lang: lang, source: 'local', bytes: pack.bytes };
    throw Object.assign(new Error('语言包未就绪：' + (pack.label || lang)), { code: 'lang-missing', lang: lang });
  }

  /**
   * 运行时下载：自己 fetch → sha256 校验 → 解压 → 写缓存。
   * 只有**用户主动点「下载」**或首次识别缺包且用户已同意时才会走到这里；
   * 校验不通过一律不落盘（宁可报错也不把坏包喂给引擎）。
   */
  async function downloadLang(lang, opts) {
    const m = await getManifest();
    const pack = packOf(m, lang);
    const src = String((opts && opts.base) || m._base).replace(/\/$/, '') + '/' + pack.file;
    emitProgress({ job: 'lang', lang: lang, phase: 'download', url: src });
    const res = await fetch(src + (src.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw Object.assign(new Error('下载失败（HTTP ' + res.status + '）'), { code: 'download-failed' });
    const gzBytes = new Uint8Array(await res.arrayBuffer());
    emitProgress({ job: 'lang', lang: lang, phase: 'verify', bytes: gzBytes.length });
    const sha = await sha256Hex(gzBytes);
    if (pack.sha256 && sha !== String(pack.sha256).toUpperCase()) {
      throw Object.assign(new Error('语言包校验不一致（可能被截断或篡改），已丢弃'), {
        code: 'sha-mismatch', expect: pack.sha256, got: sha
      });
    }
    const plain = isGzip(gzBytes) ? await gunzip(gzBytes) : gzBytes;
    emitProgress({ job: 'lang', lang: lang, phase: 'store', bytes: plain.length });
    await idbPut(cacheGetKey(lang), plain);
    emitProgress({ job: 'lang', lang: lang, phase: 'done', bytes: plain.length });
    return { lang: lang, bytes: plain.length, gzBytes: gzBytes.length, sha256: sha, verified: true };
  }

  /** 手动导入（完全离线）：用户挑了本地文件 → 校验（能对上就用官方 sha256 标注）→ 写缓存 */
  async function importLang(lang, base64, opts) {
    const m = await getManifest();
    const pack = packOf(m, lang);
    const bin = atob(String(base64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (!bytes.length) throw Object.assign(new Error('文件是空的'), { code: 'import-empty' });
    const sha = await sha256Hex(bytes);
    const official = !!pack.sha256 && sha === String(pack.sha256).toUpperCase();
    const plain = isGzip(bytes) ? await gunzip(bytes) : bytes;
    await idbPut(cacheGetKey(lang), plain);
    return {
      lang: lang, bytes: plain.length, gzBytes: bytes.length, sha256: sha,
      official: official, name: (opts && opts.name) || pack.file
    };
  }

  async function clearLangs(langs) {
    const m = await getManifest();
    const list = (langs && langs.length) ? langs : Object.keys(packsOf(m));
    for (const l of list) await idbDel(cacheGetKey(l));
    return { cleared: list };
  }

  /** 语言包状态（设置页展示用；顺带告诉它本地目录里有没有可用的离线包） */
  async function langState() {
    const m = await getManifest();
    const packs = packsOf(m);
    const out = { cacheKey: CACHE_KEY, base: m._base, available: Object.keys(packs).length > 0, langs: {} };
    for (const lang of Object.keys(packs)) {
      const pack = packs[lang];
      const cached = await idbGet(cacheGetKey(lang));
      out.langs[lang] = {
        label: pack.label || lang,
        file: pack.file,
        fileBytes: pack.bytes,
        sha256: pack.sha256,
        cached: !!(cached && cached.length),
        cachedBytes: (cached && cached.length) || 0,
        local: await hasLocalPack(pack.file)
      };
    }
    return out;
  }

  /* ---------------- 引擎（worker）生命周期 ---------------- */

  let engine = null;          // { key, worker, langs, timer }
  let creating = null;        // 建引擎中的 promise（并发请求共用一次创建）
  /* ---------------- 【2.0.32 · 引擎公平闸门】图片 OCR 与扫描件 PDF OCR 共用同一套引擎 ----------------
   * ppu-paddle-ocr 的 recognize 没有并发锁，onnxruntime-web 的 wasm session 也不允许同一 session
   * 并发 run。2026-12-31 用户反馈「电子版权证书 PDF 插队提取文字后整条链路卡住」：图片 drain() 与
   * pdfOcrPages() 会同时调用同一个 ppocrSvc / tesseract worker，互斥缺失时两边都可能卡死在引擎里。
   * 这里用一把 FIFO 闸门顺序化所有引擎调用：
   *   · 图片任务：drain() 每条 runJob（含任务空档的用量重建销毁）全程持有；
   *   · PDF 扫描件：每页渲染完再拿闸门识别、页间释放 —— 等着的图片任务可以穿插，不被长扫描件饿死；
   *   · 证书优先：等待闸门的图片任务带 priority，可排到 PDF 页之前（PDF 页永远普通排队）；
   *   · 空闲销毁：只在这把闸门空闲时才开始计时，识别途中绝不销毁正在用的会话。 */
  let engineBusy = false;
  const engineWaiters = [];
  let engineTainted = false;

  function corePathOf() {
    /* 只用 simd+lstm 版：minimum_chrome_version 105 起 SIMD 必然可用，
     * 少带一份 3.8MB 的非 SIMD 内核（体积换确定性）。 */
    return url('vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js');
  }

  function touchEngine() {
    if (!engine) return;
    clearTimeout(engine.timer);
    engine.timer = null;
    /* 【2.0.32】空闲销毁只在引擎空闲时计时：忙碌时 arm 会在 60s 后 terminate 正在 recognize 的 worker。 */
    if (engineBusy) return;
    engine.timer = setTimeout(() => { if (!engineBusy) destroyEngine(); }, IDLE_MS);
  }

  /* 批次九死代码扫描：原签名 `destroyEngine(why)` 的 `why` 在函数体里从未出现（3 个调用点
   * 传的 'idle'/'switch'/'lang-cleared' 也没人读）—— 按死参数清理，签名与调用点一并去掉形参。
   * 若将来要查"引擎为什么被销毁"，再把理由接进日志即可。 */
  async function destroyEngine() {
    if (!engine) return;
    const e = engine;
    engine = null;
    clearTimeout(e.timer);
    try { await e.worker.terminate(); } catch (err) { /* 销毁失败无所谓 */ }
  }

  /** 拿共享引擎闸门。priority=true 的等待者可排到普通等待者前面（证书图片优先）。 */
  async function acquireEngine(priority) {
    if (engineBusy) {
      await new Promise((resolve) => {
        if (priority) engineWaiters.unshift(resolve); else engineWaiters.push(resolve);
      });
    }
    engineBusy = true;
    /* 空闲销毁的第二通道移到这里（原在 getPpocr 里）：定时器在隐藏文档里可能被节流，
     * 超龄的引擎在真正被下一次任务复用之前补一刀。此时闸门已归本任务独占，销毁不会撞上身。 */
    if (ppocr && ppocrLastUseAt && Date.now() - ppocrLastUseAt > IDLE_MS) {
      try { await destroyPpocr(); } catch (e) { /* 销毁失败就继续用旧的，不影响本次识别 */ }
    }
  }

  /** 释放共享引擎闸门；没人等了才算真空闲，这时才重新起空闲销毁计时。 */
  function releaseEngine() {
    const next = engineWaiters.shift();
    if (next) { next(); return; }
    engineBusy = false;
    if (ppocr) touchPpocr();
    if (engine) touchEngine();
  }

  /** 【2.0.32】识别超时后退役被污染的引擎：底层 recognize 可能还挂在旧会话上，不能交给下一个任务。
   * 销毁最多等 3s，等不到就放弃等待 —— 旧会话引用已摘掉，新任务会建新会话，不会再撞上它。 */
  async function retireEngines() {
    const ps = [];
    if (ppocr) ps.push(Promise.resolve(destroyPpocr()).catch(() => {}));
    if (engine) ps.push(Promise.resolve(destroyEngine()).catch(() => {}));
    for (const p of ps) {
      try { await Promise.race([p, new Promise((r) => setTimeout(r, 3000))]); } catch (e) { /* ignore */ }
    }
  }

  async function getEngine(langs) {
    const key = langs.slice().sort().join('+');
    if (engine && engine.key === key) { touchEngine(); return engine.worker; }
    if (engine) await destroyEngine();
    if (creating) await creating.catch(() => {});
    if (engine && engine.key === key) { touchEngine(); return engine.worker; }

    creating = (async () => {
      for (const l of langs) await ensureLang(l);
      const worker = await timeout(Tesseract.createWorker(langs, 1, {
        workerPath: url('vendor/tesseract/worker.min.js'),
        corePath: corePathOf(),
        /* ★ 关键：不给 blob（MV3 扩展页 CSP 会拦 blob: worker），并且 langPath 固定为
         *   扩展内本地目录 —— 永远不让它有机会自己去 CDN 拉包。 */
        workerBlobURL: false,
        langPath: url(LOCAL_LANG_DIR),
        cachePath: CACHE_KEY,
        gzip: true
      }), CREATE_TIMEOUT_MS, '建立 OCR 引擎');
      engine = { key: key, worker: worker, langs: langs.slice(), timer: null };
      touchEngine();
      return worker;
    })();
    try {
      return await creating;
    } finally {
      creating = null;
    }
  }

  /* ---------------- 主引擎：PP-OCR（onnxruntime-web WASM 单线程 + ppu-paddle-ocr） ----------------
   * 【为什么这么接（两条都是真机踩出来的，详见 decision-12）】
   *  ① `ort.env.wasm.wasmPaths` 必须在 `import('ppu-paddle-ocr/web')` **之前**赋值：ppu 的
   *     `web/platform.web.js` 在模块顶层就调 `applyDefaultWasmPaths()`，它一旦先跑，wasmPaths
   *     就被钉死在 jsDelivr —— MV3 的 CSP 下取不到，引擎直接起不来。所以两个都用动态 import。
   *  ② `processing.engine` 必须显式 `'canvas-native'`：默认 `'opencv'` 要外部 cv.js（我们没有）。
   *  ③ **不用上游默认模型地址**（那是指向 Hugging Face 的 `.ort`）：我们从自己的站点取 `.onnx`，
   *     下完先卡 sha256 + 字节数再落 IndexedDB ⇒ 断网可用、也不会有"悄悄出网拉第三方"这种事。 */

  /**
   * 动态 import 的**间接层**：真机就是原生 import；单测用 `self.__khOcrImport` 注入假引擎
   * （否则"引擎建不起来要回落"这类分支根本没法在 node 里测）。与 `self.__khOcrPure` 同样
   * 只做诊断/回归用途，不参与业务逻辑。
   */
  function dynImport(spec) {
    const f = self.__khOcrImport;
    return f ? Promise.resolve(f(spec)) : import(spec);
  }

  let ortPromise = null;
  function getOrt() {
    if (!ortPromise) {
      ortPromise = (async () => {
        const mod = await dynImport(url(ORT_GLUE_PATH));
        /* ★ 顺序不能变：先把 env 配好，再去让 ppu import 它 */
        mod.env.wasm.wasmPaths = url(ORT_DIR_PATH);
        mod.env.wasm.numThreads = 1;        // MV3 无交叉源隔离 ⇒ 本来就只能单线程，显式钉死
        mod.env.logLevel = 'error';
        return mod;
      })().catch((e) => { ortPromise = null; throw e; });
    }
    return ortPromise;
  }

  let modelManifestPromise = null;
  function getModelManifest() {
    if (!modelManifestPromise) {
      modelManifestPromise = fetch(url(MODEL_MANIFEST_URL)).then((r) => {
        if (!r.ok) throw new Error('读不到模型清单（HTTP ' + r.status + '）');
        return r.json();
      }).catch((e) => { modelManifestPromise = null; throw e; });
    }
    return modelManifestPromise;
  }

  const modelCacheKeyOf = (cacheKey, file) => cacheKey + '/' + file;
  /** `_loadResource` 认 `ArrayBuffer` 才当"已给数据"，所以要**切出正好那一截**（IDB 里可能是视图） */
  function toArrayBuffer(bytes) {
    return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  /**
   * 让三件模型"引擎读得到"：缓存优先；缺件才从站点下载，并**过双闸**（sha256 + 字节数）再落盘。
   * 校验不过一律不落盘 —— 宁可报错，也不把坏模型喂给 ONNX Runtime（那边的报错信息毫无可读性）。
   */
  /* 单个模型文件读一次卡多久算卡死（心跳之外的兜底：站点半死不活时不能永远等） */
  const MODEL_READ_STALL_MS = 30000;

  /**
   * 流式下载一个模型文件，**边读边报进度**。
   * 为什么不能用 `res.arrayBuffer()`：4.46MB 的识别模型在 60KB/s 的链路上要 74 秒，而后台看门狗
   * 对「收到过进度之后又静默」只给 60 秒（`background/ocr.js` 的 `NO_PROGRESS_MS`）—— 首次使用
   * （模型还没缓存）会被判成「识别引擎长时间没有回应」：2.0.14.7 真机验收里两张证书图约 75 秒
   * 失败就是这个原因，不是证书图有问题。按块读 + 每秒一条带 `got/total` 的心跳即可续命，
   * 顺手让设置页能看到真实下载进度。
   */
  async function fetchModelBytes(url, meta) {
    const res = await timeout(fetch(url, { cache: 'no-store' }), MODEL_READ_STALL_MS, '模型下载（' + meta.file + '）');
    if (!res.ok) throw Object.assign(new Error('模型下载失败（HTTP ' + res.status + '）：' + meta.file), { code: 'asset-missing', file: meta.file });
    const total = Number((res.headers && res.headers.get && res.headers.get('content-length')) || 0) || Number(meta.bytes) || 0;
    /* 拿不到可读流（老内核/被 polyfill 掉）就退回整块读，行为与旧实现一致 */
    if (!res.body || typeof res.body.getReader !== 'function') return new Uint8Array(await res.arrayBuffer());
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    let lastAt = 0;
    for (;;) {
      const step = await timeout(reader.read(), MODEL_READ_STALL_MS, '模型下载（' + meta.file + '）');
      if (step.done) break;
      if (step.value && step.value.length) {
        chunks.push(step.value);
        got += step.value.length;
        const now = Date.now();
        if (!lastAt || now - lastAt >= 1000) {
          lastAt = now;
          emitProgress({ job: 'model', file: meta.file, phase: 'download', bytes: meta.bytes, got: got, total: total });
        }
      }
    }
    const out = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }

  async function ensureModels() {
    const m = await getModelManifest();
    const cacheKey = String(m.cacheKey || MODEL_CACHE_KEY);
    const entries = Object.keys(m.files || {}).map((k) => ({ slot: k, meta: m.files[k] }));
    if (!entries.length) throw Object.assign(new Error('模型清单是空的'), { code: 'asset-missing' });
    const base = String(m._base || '').replace(/\/$/, '');
    const out = {};
    for (const e of entries) {
      const key = modelCacheKeyOf(cacheKey, e.meta.file);
      let bytes = await idbGet(key);
      if (!bytes || !bytes.length) {
        if (!base) throw Object.assign(new Error('模型清单没有 _base，取不到：' + e.meta.file), { code: 'asset-missing', file: e.meta.file });
        emitProgress({ job: 'model', file: e.meta.file, phase: 'download', bytes: e.meta.bytes, got: 0, total: Number(e.meta.bytes) || 0 });
        bytes = await fetchModelBytes(base + '/' + e.meta.file, e.meta);
        emitProgress({ job: 'model', file: e.meta.file, phase: 'verify', bytes: bytes.length });
        const sha = await sha256Hex(bytes);
        if (e.meta.sha256 && sha !== String(e.meta.sha256).toUpperCase()) {
          throw Object.assign(new Error('模型校验不一致，已丢弃：' + e.meta.file),
            { code: 'sha-mismatch', file: e.meta.file, expect: e.meta.sha256, got: sha });
        }
        if (e.meta.bytes && bytes.length !== Number(e.meta.bytes)) {
          throw Object.assign(new Error('模型字节数不对，已丢弃：' + e.meta.file),
            { code: 'sha-mismatch', file: e.meta.file, expect: e.meta.bytes, got: bytes.length });
        }
        emitProgress({ job: 'model', file: e.meta.file, phase: 'store', bytes: bytes.length });
        await idbPut(key, bytes);
        emitProgress({ job: 'model', file: e.meta.file, phase: 'done', bytes: bytes.length });
      }
      out[e.slot] = toArrayBuffer(bytes);
    }
    return { slots: out, count: entries.length, cacheKey: cacheKey, base: base };
  }

  /* ---- 模型资产：设置页那四条（状态 / 下载 / 导入 / 清除）----
   * 为什么 state 与 clear 是**整组**语义：det 找框、rec 认字、dict 是字符集，少一件识别不出东西，
   * 所以"半套模型"没有意义；只有导入按件（三件 6.27MB，用户可能分几次拿到文件）。 */

  /** 三件模型的缓存状态（只读，不下载任何东西） */
  async function modelState() {
    const m = await getModelManifest();
    const cacheKey = String(m.cacheKey || MODEL_CACHE_KEY);
    const entries = Object.keys(m.files || {}).map((k) => ({ slot: k, meta: m.files[k] }));
    const out = { cacheKey: cacheKey, base: m._base, available: entries.length > 0, files: {}, cachedBytes: 0, totalBytes: 0 };
    for (const e of entries) {
      const got = await idbGet(modelCacheKeyOf(cacheKey, e.meta.file));
      const n = (got && got.length) || 0;
      out.cachedBytes += n;
      out.totalBytes += Number(e.meta.bytes || 0);
      out.files[e.slot] = {
        label: e.meta.label || e.slot, file: e.meta.file,
        bytes: e.meta.bytes, sha256: e.meta.sha256,
        cached: n > 0, cachedBytes: n
      };
    }
    return out;
  }

  /**
   * 【2.0.22.9 · P1-2】面板预热：把主引擎建起来，但**不识别任何图**。
   * 关键约束：只有三件模型都已在本地缓存时才预热 —— 否则 getPpocr() 会顺手去下 6.27MB，
   * 用户只是打开一下面板就吃流量，不可接受。跳过时如实回 skipped 原因。
   */
  async function warmPpocr() {
    const st = await modelState();
    const slots = Object.keys(st.files || {});
    const ready = slots.length > 0 && slots.every((k) => st.files[k] && st.files[k].cached);
    if (!ready) return { ok: false, skipped: 'models-missing', cachedBytes: st.cachedBytes, totalBytes: st.totalBytes };
    await acquireEngine(false);
    try {
      if (ppocr) { touchPpocr(); return { ok: true, reused: true }; }
      const t0 = performance.now();
      try {
        await getPpocr();
        return { ok: true, reused: false, ms: Math.round(performance.now() - t0) };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    } finally {
      releaseEngine();
    }
  }

  /** 下载三件（`force` = 先清缓存再下）。逐件卡 sha256 + 字节数，任何一件不过就整组失败、不写半套。 */
  async function downloadModels(force) {
    const m = await getModelManifest();
    const cacheKey = String(m.cacheKey || MODEL_CACHE_KEY);
    if (force) {
      for (const k of Object.keys(m.files || {})) await idbDel(modelCacheKeyOf(cacheKey, m.files[k].file));
    }
    const got = await ensureModels();
    return { cacheKey: got.cacheKey, files: got.count, verified: true };
  }

  /**
   * 手动导入**一件**（完全离线）：用户挑本地文件 → 与清单比对 sha256 → 落缓存。
   * 对不上官方 sha256 也允许存（用户可能拿的是同版本的另一种构建），但**如实标注** `official:false`，
   * 让设置页把话说清楚 —— 不许把"没校验过"说成"官方件"。
   */
  async function importModel(slot, base64, opts) {
    const m = await getModelManifest();
    const cacheKey = String(m.cacheKey || MODEL_CACHE_KEY);
    const meta = (m.files || {})[slot];
    if (!meta) throw Object.assign(new Error('未知的模型件：' + slot), { code: 'model-unknown' });
    const bin = atob(String(base64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (!bytes.length) throw Object.assign(new Error('文件是空的'), { code: 'import-empty' });
    const sha = await sha256Hex(bytes);
    const official = !!meta.sha256 && sha === String(meta.sha256).toUpperCase();
    await idbPut(modelCacheKeyOf(cacheKey, meta.file), bytes);
    return {
      slot: slot, file: meta.file, bytes: bytes.length, sha256: sha,
      official: official, name: (opts && opts.name) || meta.file
    };
  }

  /** 清模型缓存（整组或指定几件）。清完把主引擎也销毁 —— 它手里正握着旧的 session。 */
  async function clearModels(slots) {
    const m = await getModelManifest();
    const cacheKey = String(m.cacheKey || MODEL_CACHE_KEY);
    const want = (slots && slots.length) ? slots : Object.keys(m.files || {});
    const cleared = [];
    for (const s of want) {
      const meta = (m.files || {})[s];
      if (!meta) continue;
      await idbDel(modelCacheKeyOf(cacheKey, meta.file));
      cleared.push(s);
    }
    if (cleared.length) {
      await acquireEngine(false);
      try { await destroyPpocr(); } finally { releaseEngine(); }
    }
    return { cleared: cleared };
  }

  let ppocr = null;            // { svc, timer }
  /* 【2.0.22.9 · P1-1】最后一次被使用（或建立）的时刻：空闲销毁的**第二通道**靠它判超龄。
   * 为什么不用 timer 自己算：timer 在隐藏文档里被节流，回调时刻不可信。 */
  let ppocrLastUseAt = 0;
  let ppocrCreating = null;    // 建引擎中的 promise（并发请求共用一次创建）

  /**
   * 会话级的引擎状态（#12 §3：回落**按会话持久化**，首次主动告知、绝不静默）。
   * 存在这里就够 —— offscreen 文档的生命周期就是这个"会话"；它被杀之后重新建，
   * 那时重新试主引擎也是对的（可能只是刚才那次网络不好）。
   */
  const session = { engine: '', reason: '' };

  /* 【2.0.22.8 · P0-3】引擎累计用量。连续使用会漂移（40 张同批真机实测：前 5 张均 11.3 s、
   * 后 5 张均 14.9 s，而 JS 堆增量为 0 ⇒ 压力在 WASM 侧而不是 JS 对象）。到量后**在任务空档**
   * 主动重建引擎，把漂移截断在阈值内；空闲销毁（`IDLE_MS`）那条路在隐藏文档里会被节流，
   * 所以用量触发是真正生效的那道闸。 */
  const PPOCR_REBUILD_DECODES = 20;
  const PPOCR_REBUILD_MS = 60000;
  const ppocrLoad = { decodes: 0, ms: 0, jobs: 0 };
  function shouldRebuildPpocr() {
    if (!ppocr) return false;
    return ppocrLoad.decodes >= PPOCR_REBUILD_DECODES || ppocrLoad.ms >= PPOCR_REBUILD_MS;
  }

  function touchPpocr() {
    ppocrLastUseAt = Date.now();
    if (!ppocr) return;
    clearTimeout(ppocr.timer);
    ppocr.timer = null;
    /* 【2.0.32】空闲销毁只在闸门空闲时 arm：PDF 扫描件一页可识别 100s+，旧实现 60s 定时器会在
     * PDF OCR 中途销毁正在使用的 ONNX 会话，把整条链路卡死。 */
    if (engineBusy) return;
    ppocr.timer = setTimeout(() => { if (!engineBusy) destroyPpocr(); }, IDLE_MS);
  }

  async function destroyPpocr() {
    if (!ppocr) return;
    const e = ppocr;
    ppocr = null;
    ppocrLastUseAt = 0;
    clearTimeout(e.timer);
    /* 【2.0.22.8】重建后用量从零开始，否则下一次任务会被立刻判定"又该重建了"。 */
    ppocrLoad.decodes = 0; ppocrLoad.ms = 0; ppocrLoad.jobs = 0;
    try { await e.svc.destroy(); } catch (err) { /* 销毁失败无所谓 */ }
  }

  async function getPpocr() {
    if (ppocr) {
      /* 空闲销毁的第二通道已移到 acquireEngine（拿闸门时、引擎确定没人用才执行）。 */
      touchPpocr();
      return ppocr.svc;
    }
    if (ppocrCreating) return ppocrCreating;
    ppocrCreating = (async () => {
      try {
        await getOrt();                                  // ① 先配 env（顺序见上面两条坑）
        const got = await ensureModels();                // ② 三件模型就位（缓存优先，缺件才下）
        const mod = await dynImport(url(PPU_ENTRY_PATH)); // ③ 这时才轮到 ppu 去 import ORT
        const svc = new mod.PaddleOcrService({
          model: {
            detection: got.slots.detection,
            recognition: got.slots.recognition,
            charactersDictionary: got.slots.dictionary
          },
          session: { executionProviders: ['wasm'], graphOptimizationLevel: 'all' },
          /* 【用户裁决（2026-10-06）：质量优先】`mainThreadYieldMs` 只影响"让不让出主线程"，
           * 不改变任何数学结果 ⇒ 纯速度旋钮、零质量风险（PoC 里把 init 从 187ms 降到 41.7ms 的
           * 就是这个变体）。 */
          recognition: { mainThreadYieldMs: 10 },
          processing: { engine: 'canvas-native' },
          debugging: { verbose: false, debug: false }
        });
        await timeout(svc.initialize(), PPOCR_CREATE_TIMEOUT_MS, '建立 PP-OCR 引擎');
        ppocr = { svc: svc, timer: null };
        touchPpocr();
        return svc;
      } finally {
        ppocrCreating = null;
      }
    })();
    return ppocrCreating;
  }

  /**
   * 决定这条 job 用哪个引擎（#12 §3 的回落顺序：`ppocr` → `tesseract(fast)` → 不可用）。
   * 返回 `{ kind, reason }`（`reason` 非空 = 已回落）；`ppocr` 模式下建不起来则返回 `{ fail }`
   * —— **如实报错，不偷偷退回**（那一档就是给排障用的）。
   * 会话里已经回落过就不再重试主引擎：否则以后每张图都要白等一次失败。
   */
  async function chooseEngine(want) {
    const mode = ENGINE_MODES.indexOf(want) >= 0 ? want : '';
    if (!mode) return { fail: { code: 'missing-engine', engine: null, engineReason: 'missing-engine' } };
    if (mode === ENGINE_TESSERACT || (mode === 'auto' && session.engine === ENGINE_TESSERACT)) {
      return { kind: ENGINE_TESSERACT, reason: mode === ENGINE_TESSERACT ? '' : session.reason };
    }
    try {
      await getPpocr();
      session.engine = ENGINE_PPOCR;
      session.reason = '';
      return { kind: ENGINE_PPOCR, reason: '' };
    } catch (e) {
      const reason = (e && e.code) || 'init-failed';
      if (mode === ENGINE_PPOCR) {
        return { fail: {
          code: 'engine-unavailable', engine: ENGINE_PPOCR, engineReason: reason,
          error: String((e && e.message) || e)
        } };
      }
      session.engine = ENGINE_TESSERACT;
      session.reason = reason;
      return { kind: ENGINE_TESSERACT, reason: reason };
    }
  }

  /**
   * PP-OCR 的结果 → 我们的行结构 `{t, conf, y, x, cells}`。
   * 上游形状（`flatten:true`）：`res.results` 是**扁平**词条数组，词条
   * `{text, confidence, box:{x,y,width,height}}`，坐标在**我们传进去那张画布**的像素空间里（含白边）
   * —— 所以还原公式与 tesseract 那条完全一致。
   * 【置信度必须 ×100】上游是 0–1，而我们全链路（`keepLine` 的 55 分线、`needsRotation` 的 70 分线、
   * 面板显示）都用 0–100 —— 不换算的话每一行都会被当成"低置信度"丢掉。
   *
   * 【2.0.2.19 需求①】为什么不再让引擎自己归行（真机证据：软著证书图丢掉顶部 6 行）：
   *   · det 会把**装饰边框**判成一个覆盖整张画布的框（案例图 528×704 全幅，y0 h704）；
   *   · 引擎的 `groupBoxesIntoLines` 按"相邻 y 差 ≤ 当前行平均高×0.5"归行，这个 704px 高的框把
   *     平均高抬到 352px，于是它连同下面 11 个框一起被并进同一"行"；
   *   · `mergeLineCrop` 随后把整幅图当一行送去识别 → 得到 conf **0.244** 的乱码，
   *     `splitTextByPositions` 再把乱码摊回各框，最后被 `minimumConfidence:0.5` 全部丢弃
   *     ⇒ 标题/证书号/软件名称/著作权人**凭空消失**（"识别成功"却少了一整块）。
   *   同一批框改成 `strategy:'per-box'` 逐框识别，每框 conf **0.98–0.999**，一字不差。
   *   所以这里：**逐框识别 + 自己归行**，并且把"占整幅 35% 以上的框"直接当边框扔掉。
   */
  const FRAME_AREA_RATIO = 0.35;

  /**
   * 【2.0.6 需求①：宽图/薄条丢字】"占画布 35% 以上就当边框扔掉"这条**只看面积**，在**薄**的画布上会误杀正文：
   * 一块 `1600×120` 的宽条，`margin` 之后画布约 `1664×184`（≈306k），一条通栏文字框 `1560×70` 就是 109k
   * ⇒ 35.7% ⇒ 被判成边框**丢掉** —— 而它本来就是这一块里唯一的一行字（宽图底边余块、细长横幅都是这样）。
   *
   * 但方向闸**不能**简单放宽成"两边各占 70% 就算框"：横排两张证书那种图上，每张纸自己的边框框
   * 约占画布一半（`350×470` / `720×500`），一经保留就会把那一整页的行**并成一行**（2.0.6 真机 e2e
   * ②b-2 就是这么红的）。真正的边框只有一种：**画布是一整页**时才有"把整页包住"的框。
   * 所以按画布形态分两档：
   *   · 整页画布（两边都 ≥ `FRAME_PAGE_EDGE`）⇒ 沿用旧口径（面积过线就是边框）；
   *   · 窄条 / 小块（一条字、一个值格）⇒ 只有几乎铺满画布（两边 ≥ `FRAME_FULL_RATIO`）才算框。
   * 画布尺寸未知时（`pre.w/pre.h` 缺失）沿用旧口径，行为不变。
   */
  const FRAME_PAGE_EDGE = 400;
  const FRAME_FULL_RATIO = 0.9;
  function isFrameBox(w, h, cw, ch, area) {
    if (!(area > 0)) return false;
    if (w * h < area * FRAME_AREA_RATIO) return false;
    if (!(cw > 0) || !(ch > 0)) return true;
    if (cw >= FRAME_PAGE_EDGE && ch >= FRAME_PAGE_EDGE) return true;
    return w >= cw * FRAME_FULL_RATIO && h >= ch * FRAME_FULL_RATIO;
  }

  /**
   * 同行多段文字的拼接口径（纯函数）：框与框**几乎无缝**（间隙 ≤ 0.6 行高）或前段以分隔符结尾 ⇒ 直接贴，
   * 否则留一个空格。【2.0.6 需求③：识别成功后的排版】旧写法一律 `join(' ')`，中文被 OCR 切成两段时会凭空
   * 多一个空格（「华为技术有限 公司」「词： 值」），这串空格还会跟着进重要笔记的表格值。
   * 英文/数字相邻时必须留空格（`Hel`+`lo` 那种只有真正粘在一起、间隙 ≤1px 才贴），中文没有词间空格。
   */
  const TIGHT_GAP_RATIO = 0.6;
  /**
   * 【2.0.6.4 需求②】同一段文字被识别成两个**压在一起**的框时（水印、印章、重影、低清重扫），
   * 拼出来就是「登记号：abdc adbc」。判据必须**只管同位置**：文字相同/后段是前段尾巴，
   * 且两框横向重叠超过窄者的一半 —— 原图真的重复写了两遍（位置不同）照旧两条都留。
   */
  function isDupPart(prev, cur, prevText, text) {
    const a = String(prevText || '').replace(/\s+/g, '');
    const b = String(text || '').replace(/\s+/g, '');
    if (!a || !b) return false;
    if (a.indexOf(b) < 0 && b.indexOf(a) < 0) return false;
    const p0 = Number(prev && prev.x), p1 = Number(prev && prev.x2);
    const c0 = Number(cur && cur.x), c1 = Number(cur && cur.x2);
    if (!isFinite(p0) || !isFinite(p1) || !isFinite(c0) || !isFinite(c1)) return false;
    const ov = Math.min(p1, c1) - Math.max(p0, c0);
    const narrow = Math.min(p1 - p0, c1 - c0);
    return narrow > 0 && ov >= 0.5 * narrow;
  }
  function joinParts(parts, lineH) {
    const list = Array.isArray(parts) ? parts : [];
    let text = '';
    let prevEnd = null;
    let prevPart = null;
    for (const p of list) {
      const t = String((p && p.t) || '');
      if (!t) continue;
      if (text && isDupPart(prevPart, p, text, t)) continue;   // 同位置重影：整段丢掉，不重复文字
      prevPart = p;
      const x = Number(p && p.x);
      const x2 = Number(p && p.x2);
      if (!text) {
        text = t;
      } else {
        const gap = isFinite(x) && isFinite(prevEnd) ? x - prevEnd : null;
        const a = text.slice(-1);
        const b = t.charAt(0);
        const latin = /[A-Za-z0-9]/.test(a) && /[A-Za-z0-9]/.test(b);
        const limit = latin ? 1 : Math.max(2, (Number(lineH) || 0) * TIGHT_GAP_RATIO);
        const tight = gap !== null && gap <= limit;
        text += (tight || /[：:｜|＝=]\s*$/.test(text) ? '' : ' ') + t;
      }
      prevEnd = isFinite(x2) ? x2 : null;
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  /* ==========================================================================
   * 【2.0.6.5 需求③：并排多张纸读成一句 / 一个花纹框把半张图糊成一行】
   * 用户现场（800×1067 的软著拼图：上排 3 张竖版证书并排、左下 1 张大证书、右下 2 张）：
   *   ① 三张纸的同一 y 带被归成一行 ⇒ 面板读成
   *      「中华人民共和国国家版权局 中华人民共和国国家版权局 中华人民共和国国家版权局」；
   *   ② 大证书的**边框花纹**被 det 当成一个 502×400 的"文字框"，它竖向跨了半张图，
   *      于是下面 90 个框全被并进同一"行"，拼成 701 字乱码（真机回执 `lineList[7]`）。
   * 两条修法都是**纯几何**的，不看文字内容：
   *   · `isTallNoise`：框高超过全图中位高的 3 倍（且至少多 24px）⇒ 当装饰/边框丢掉，
   *     不许它当"行磁铁"。正常大标题也就中位高的 2 倍左右，够不着这条线。
   *   · `splitLinesRuns`：归行**之后**按横向空隙把一行切成若干 run，每段单独成行 ——
   *     并排的纸各读各的。空隙阈值取「行高的 2.5 倍」：同一格里被切碎的字（间隙几个像素）
   *     拆不开，真机上并排两张纸的间隙 98px（行高 20）远超这条线。
   * 必须放在 `stitchRows` **之后**（跨块拼行要按整行去重，先拆就拼不回来了）。
   * 原始整行的 cells 留在首段的 `cellsAll` 上 ⇒ `img-ocr.js` 的 `layout()` 照旧按它排表格，
   * **表格展示口径一个字都没动**，变的只是"文字读法"与逐格取值的来源。
   * ========================================================================== */
  const TALL_BOX_RATIO = 3;
  const TALL_BOX_EXTRA = 24;
  const RUN_GAP_LINES = 2.5;

  /** 中位数（空数组 → 0）：判"异常高框"用平均会被离群值带跑 */
  function medianOf(list) {
    const a = (Array.isArray(list) ? list : [])
      .map((v) => Number(v))
      .filter((v) => isFinite(v))
      .sort((x, y) => x - y);
    if (!a.length) return 0;
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  /** 装饰框判据：高得离谱（> 中位高的 3 倍，且至少多 24px）—— 花边、竖排边框都属于这一类 */
  function isTallNoise(h, hMed) {
    if (!(h > 0) || !(hMed > 0)) return false;
    return h > Math.max(hMed * TALL_BOX_RATIO, hMed + TALL_BOX_EXTRA);
  }

  /**
   * 终局行列表 → 按横向空隙切成 run（纯函数，幂等）。
   * 每段带 `run`（0 起的序号）；首段额外带 `cellsAll`（整行原始的单元格），供表格排版用。
   */
  function splitLinesRuns(lines) {
    const list = Array.isArray(lines) ? lines : [];
    const out = [];
    for (const l of list) {
      const cs = (l && l.cells) || [];
      if (!l || cs.length < 2) { out.push(l); continue; }
      const lineH = Math.max(1, (Number(l.y2) || 0) - (Number(l.y) || 0));
      const limit = lineH * RUN_GAP_LINES;
      const sorted = cs.slice().sort((a, b) => (Number(a.x) || 0) - (Number(b.x) || 0));
      const groups = [];
      let cur = null;
      let prevX2 = null;
      for (const c of sorted) {
        const x = Number(c.x) || 0;
        const x2 = Number(c.x2) || x;
        if (!cur || (prevX2 !== null && x - prevX2 > limit)) { cur = []; groups.push(cur); }
        cur.push(c);
        if (prevX2 === null || x2 > prevX2) prevX2 = x2;
      }
      if (groups.length < 2) { out.push(l); continue; }
      groups.forEach((g, i) => {
        const xs = g.map((c) => Number(c.x) || 0);
        const x2s = g.map((c) => Number(c.x2) || 0);
        const one = {
          t: joinParts(g.map((c) => ({ t: c.t, x: c.x, x2: c.x2 })), lineH),
          conf: Number(l.conf) || 0,
          y: l.y, y2: l.y2,
          x: Math.min.apply(null, xs),
          run: i,
          cells: g
        };
        if (i === 0) one.cellsAll = cs.slice();
        out.push(one);
      });
    }
    return out;
  }

  function linesFromPpocr(res, chunk, pre) {
    const arr = (res && res.results) || [];
    const sc = (pre && pre.scale) || 1;
    const mg = (pre && pre.margin) || 0;
    const canvasW = (pre && pre.w) || 0;
    const canvasH = (pre && pre.h) || 0;
    const canvasArea = canvasW * canvasH;
    const bx = chunk ? chunk.x : 0;
    const by = chunk ? chunk.y : 0;
    const inv = (v) => (v === Infinity || typeof v !== 'number' ? 0 : Math.max(0, Math.round((v - mg) / sc)));
    const boxes = [];
    for (const it of arr) {
      const t = String((it && it.text) || '').replace(/\s+/g, ' ').trim();
      const box = (it && it.box) || {};
      const w = Number(box.width) || 0;
      const h = Number(box.height) || 0;
      if (!t || w <= 0 || h <= 0) continue;
      if (isFrameBox(w, h, canvasW, canvasH, canvasArea)) continue;  // 边框/底图，不是文字
      boxes.push({
        t: t,
        conf: Math.round(Number((it && it.confidence) || 0) * 100),
        x: Number(box.x) || 0,
        y: Number(box.y) || 0,
        w: w,
        h: h
      });
    }
    /* 【2.0.6.5 需求③】先把"高得离谱的框"当装饰剔掉：它不是行磁铁，下面几十个框就不会被并成一行。
     * 中位数从**本块的框**里取（不跨块），块内没有框就什么都不做。 */
    const hMed = medianOf(boxes.map((b) => b.h));
    if (hMed > 0) {
      for (let i = boxes.length - 1; i >= 0; i--) if (isTallNoise(boxes[i].h, hMed)) boxes.splice(i, 1);
    }
    /* 归行：竖向量叠 ≥ 半行高，或中心差 ≤ 半行高 —— 同一物理行的多个框（表格分格、一行断成几段）并起来。
     * 不依赖上游给的"平均高"，所以不会再被一个超大框带跑。 */
    boxes.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const lines = [];
    for (const b of boxes) {
      const cy = b.y + b.h / 2;
      let hit = null;
      for (const ln of lines) {
        const lh = ln.y2 - ln.y1;
        const ov = Math.min(b.y + b.h, ln.y2) - Math.max(b.y, ln.y1);
        if (ov / Math.min(b.h, lh) >= 0.5 || Math.abs(cy - (ln.y1 + ln.y2) / 2) <= Math.max(4, Math.max(b.h, lh) * 0.5)) {
          hit = ln;
          break;
        }
      }
      if (!hit) {
        lines.push({ y1: b.y, y2: b.y + b.h, items: [b] });
      } else {
        hit.items.push(b);
        if (b.y < hit.y1) hit.y1 = b.y;
        if (b.y + b.h > hit.y2) hit.y2 = b.y + b.h;
      }
    }
    const out = [];
    for (const ln of lines) {
      ln.items.sort((a, b) => a.x - b.x);
      const parts = ln.items.filter((b) => b.t);
      if (!parts.length) continue;
      let sum = 0;
      for (const b of ln.items) sum += b.conf;
      out.push({
        /* 【2.0.6 需求③】按框间距拼（原来一律空格 ⇒ 中文里凭空多空格） */
        t: joinParts(parts.map((b) => ({ t: b.t, x: b.x, x2: b.x + b.w })), ln.y2 - ln.y1),
        conf: Math.round(sum / ln.items.length),
        y: by + inv(ln.y1),
        /* 【2.0.6 需求①】行底部（原图坐标）：跨块拼行要知道"这两条是不是同一行带"，
         * 只靠 top 的 y 差算不准（同一行上大字号和小字号的 y 能差十几像素）。 */
        y2: by + inv(ln.y2),
        x: bx + inv(ln.items[0].x),
        /* 行的**单元格**（原图坐标）：需求②表格展示、需求⑤左右双栏要靠它，
         * 旧字段一个不动，多出来的字段不参与既有判决。 */
        cells: ln.items.map((b) => ({
          t: b.t, x: bx + inv(b.x), y: by + inv(b.y), x2: bx + inv(b.x + b.w)
        }))
      });
    }
    out.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    return out;
  }

  /* ---------------- 图片 → 可识别输入 ---------------- */

  /** 小图放大目标高度（tesseract 对 x-height 很敏感：截图越小越认不出） */
  const TARGET_H = 96;
  const MAX_SCALE = 4;

  /* ---------------- 长图分块与方向：参数与**纯判决层**（S1-c；口径见 D-14） ----------------
   * 【为什么不再"先缩后切"】旧路径把整张长图先降采样到 MAX_EDGE=1600（1080×8000 → 216×1600），
   * 再按**缩后高度**切 4 条 —— 正文小字在降采样那一步就没了，后面的 `keepLine` 把它们全部滤掉，
   * 于是回执是"识别成功、0 行"。**表现成"未命中"，不是报错**。
   * 现在的口径：**按原图切块、块内 1:1**（两个方向都不许超过上限，见 `layoutChunks`）。
   * 块高 1600 时不做任何缩放，20px 的字进去还是 20px。
   * 【2.0.2.5 需求②】旧版只沿长边切 ⇒ 竖图切出的横带长边 = **图宽**（2480），仍要被 `scaleFor`
   * 缩到 1600、det 再 ×0.75 ⇒ 有效 0.48；"只沿长边切"这个前提本身漏了跨轴。真机证据见 SPEC ② 与台账。
   * 下面这些全是**纯函数**（喂尺寸/统计出结论，不碰引擎、画布、时钟），
   * 通过 `self.__khOcrPure` 暴露给测试：判决逻辑与像素处理分开，才好钉住。
   */
  /** 块高（原图坐标）：≤1600 时块内 1:1，所以这个数直接决定"小字保不保得住" */
  const CHUNK_H = 1600;
  /** 块间重叠：≈6 行（40px 行距），足够渡过被切断的整行 */
  const CHUNK_OVERLAP = 240;
  const MIN_OVERLAP = 128;
  /**
   * 块数上限（T23）——纯护栏，不是"长图预算"。
   * · 8 块 ⇒ 14321px 就开始丢内容（1080 宽实测），而整页长图 2~4 万像素很常见 ⇒ 上限太小就是丢数据；
   * · 40 块 ⇒ 覆盖到 70640px（放宽几何 39×1760+2000）；真机实测长图 7 块 ≈ 32s（T51 A/B 同机同图）
   *   ⇒ 约 4.6s/块，40 块 ≈ 185s，仍在 background 的绝对上限 `JOB_ABS_MAX_MS = 600s` 内（3 倍余量）；
   * · 超了先把块高放宽到 2000 重算，仍超才截断（且**必须如实告知**覆盖率）。
   */
  const CHUNK_MAX = 40;
  const CHUNK_H_RELAXED = 2000;
  /** PSM 6 = 统一文本块（版式规整的一段正文），PSM 7 = 单行（表格里的一行值） */
  const PSM_BLOCK = '6';
  const PSM_SINGLE = '7';
  /** 试转顺序（D-14.3）：180 最常见，其次 270，最后 90 */
  const ROT_ORDER = [180, 270, 90];

  /** 块间重叠长度：块高的 15%，但在 [MIN_OVERLAP, CHUNK_OVERLAP] 之间夹住 */
  function overlapFor(chunkH) {
    const byRatio = Math.round(chunkH * 0.15);
    return Math.max(MIN_OVERLAP, Math.min(CHUNK_OVERLAP, byRatio));
  }

  /**
   * 单块缩放系数：**块高 ≤1600 ⇒ 1:1 不缩**；块高 1600–2000 时最多缩到 0.8（MAX_EDGE 硬顶）。
   *
   * 【2.0.4 需求③】再补一档**小图放大**：`max ≤ MAX_EDGE/2` 时一律 2×（放大后正好 ≤ MAX_EDGE）。
   * 这条来自本文件自己的诊断结论（见 `DENSE_RESCALE` 处：瓶颈是每行在像素上的**绝对高度**）——
   * 用户报的那张 395×700 缩略图上角标「2026」只有十来像素高，1:1 送进去 det 直接读成「29」。
   * 小图放大的像素成本极低（395×700 ⇒ 790×1400），而缩略图正是这个功能最常见的一类输入。
   */
  const SMALL_EDGE = MAX_EDGE / 2;
  /**
   * 【2.0.16 分级 · 极小图】最长边 ≤ 这个值就当"不可能是有文字方向的页面"处理：图标、角标、
   * 表头小标这类输入。真机实测（`_tmp/ocr-bench`，64×64 图标）：首遍 1 遍 + 3 次试转 + 整帧
   * 3× 重采 + 倾斜估计 ≈ **921 ms、7 次解码、0 行**——这些重活全是为了"倒置/歪斜的文档"准备的，
   * 而 64px 的图里既放不下一页纸，也不可能有横排与竖排之分 ⇒ 整段跳过，省掉 ~2/3 的时间。
   * 有字的极小图（值格 320×60 那种）仍走完整分级：它们 > 160。
   */
  const TINY_EDGE = 160;
  function scaleFor(w, h) {
    const W = Math.max(1, Math.round(w || 0));
    const Hh = Math.max(1, Math.round(h || 0));
    const max = Math.max(W, Hh);
    if (max > MAX_EDGE) return MAX_EDGE / max;
    if (Hh < TARGET_H) return Math.min(MAX_SCALE, TARGET_H / Hh);
    /* 【2.0.22.8 · 用户 m07128 P0-2】原来的"小图一律 2×"那行已删除：
     * 真机实测同一张证书 720×500（2× ⇒ 1440×1000）识别 10.3 s / conf 72，压到 1200×833
     * 直接 1:1 只要 5.2 s / conf 77 —— 小图无条件放大是**负收益**（更慢、还更不准）。
     * 小图并非放弃：整帧读到 0 行时仍会走 `DENSE_RESCALE` 救援档（见 `scanFrame` 之后那段），
     * 只是把"每次 2×"改成"失败才救"。数据见 docs/2026-12-13-性能稳定与占用-策划案.md §P0-2。 */
    return 1;
  }

  /**
   * 【2.0.4 需求③】非文字被认成文字：图标/装饰图形会被 det 框出来、rec 硬给几个字母
   * （用户报的那张图里「周 OL」的 `OL` 就是这类垃圾）。判据不靠字符表，靠**置信度**：
   * 真正的文字（哪怕只有两个字符）rec 基本都 ≥90，垃圾多在 55–75 之间。
   * 只对**短行**（≤3 字）收紧，长行低分仍可能是艺术字正文，不跟着遭殃。
   *
   * 放在模块级（而不是 `runJob` 里）是为了让 `self.__khOcrPure.keepLine` 能钉住这条口径 —
   * 识别的像素那一半在 node 里跑不了，判据这一半必须跑得了。
   */
  const SHORT_LINE_CONF = 75;
  function keepLine(l) {
    if (!l) return false;
    if (l.conf < 55) return false;
    const chars = String(l.t || '').replace(/\s/g, '');
    if (chars.length < 2) return false;
    if (chars.length <= 3 && l.conf < SHORT_LINE_CONF) return false;
    const wordish = (chars.match(/[\u4e00-\u9fffA-Za-z0-9]/g) || []).length;
    return wordish / chars.length >= 0.5;
  }

  /* 【2.0.16.6 · 用户 m19162 问题② / m19982】行文本卫生：OCR 偶尔在**长行**里插进孤立的
   * 1–2 个拉丁字母（现场：「上海利多星证券咨城化 L派千夕日江光次沟古阳八司…」）。
   * 只清「两侧都是汉字」的孤立字母，且**只清长行**（汉字 ≥ CLEAN_MIN_CJK）：
   *   · 短行里的字母是内容（「上海A股」「3M中国」），删了就是改数据；
   *   · 长行里的孤立字母不是任何真实的公司名/编号形态，属识别噪声。
   * 纯函数：`self.__khOcrPure.cleanLineText` 可直接钉住，无需跑像素。 */
  const LONE_LATIN_RUN = /([\u4e00-\u9fff])[ \u3000]*([A-Za-z]{1,2})[ \u3000]*(?=[\u4e00-\u9fff])/g;
  const CLEAN_MIN_CJK = 20;
  function cleanLineText(t) {
    const s = String(t == null ? '' : t);
    if (!s) return s;
    const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjk < CLEAN_MIN_CJK) return s;
    let out = s;
    for (let i = 0; i < 4; i++) {
      const next = out.replace(LONE_LATIN_RUN, '$1');
      if (next === out) break;
      out = next;
    }
    return out;
  }

  /**
   * 【2.0.6 需求①：OCR 把一行拆成两行】同一个物理行的多段要拼回一行（纯函数）。
   *
   * 用户现场：图上明明是 `词：值` 一行，识别结果却是 `词：` / `值` 两行，重要笔记里就串行了。
   * 根源不在"归行判据"（`linesFromPpocr` 已按竖向量叠把同行的框并起来），而在**切块**：
   * 图比 `MAX_EDGE` 宽时要沿 x 切（`layoutChunks`），左块只有「词：」、右块只有「值」，
   * 两块的文本**不同** ⇒ `mergeOverlap` 的"逐字相等"配不上 ⇒ 两行都留着。
   * 两行 y 相同 ⇒ 排出来就是「词：」``「值」上下两行，正是用户看到的样子。
   *
   * 所以这里在跨块去重之后补一步**按行重拼**：同一行带（竖向重叠 ≥ 半行高，或中心差 ≤ 0.6 行高，
   * 与 `linesFromPpocr` 同一口径）的分段按 x 排序拼成一行，分隔符结尾的直接贴（`词：` + `值`），
   * 其余用空格（与块内多格 join(' ') 一致）。
   * **去重**：重叠带让相邻两块各读到同一段时，右块那截是左块的子串 ⇒ 只并单元格、不重复文字。
   * 单块图（`linesFromPpocr` 已经并过行）走这里等价于原样返回，不改变今天的单块路径。
   */
  function stitchRows(lines) {
    const all = (Array.isArray(lines) ? lines : []).filter((l) => l && typeof l.t === 'string' && l.t.trim());
    if (all.length < 2) return all;
    const rows = [];
    const sorted = all.slice().sort((a, b) => (a.y - b.y) || ((a.x || 0) - (b.x || 0)));
    for (const l of sorted) {
      const y = Number(l.y) || 0;
      const y2 = typeof l.y2 === 'number' && l.y2 > y ? l.y2 : y + 8;
      const item = { y: y, y2: y2, parts: [{ t: l.t, x: Number(l.x) || 0, conf: Number(l.conf) || 0, cells: (l.cells || []).slice() }], src: [l] };
      let hit = null;
      for (const r of rows) {
        const hb = item.y2 - item.y;
        const hr = r.y2 - r.y;
        const ov = Math.min(item.y2, r.y2) - Math.max(item.y, r.y);
        const dcy = Math.abs((item.y + item.y2) / 2 - (r.y + r.y2) / 2);
        /* 【2.0.6.4 需求②】无竖向重叠时只认「几乎同一基线」（0.45 行高）：旧口径 0.6 会把
         * 行距偏紧的**下一行**并进来（框高普遍大于字高，0.6×框高常已跨到下一行中线）。 */
        if (ov >= 0.5 * Math.min(hb, hr) || dcy <= 0.45 * Math.max(hb, hr)) { hit = r; break; }
      }
      if (!hit) { rows.push(item); continue; }
      hit.parts = hit.parts.concat(item.parts);
      hit.src = hit.src.concat(item.src);
      if (item.y < hit.y) hit.y = item.y;
      if (item.y2 > hit.y2) hit.y2 = item.y2;
    }
    if (rows.every((r) => r.parts.length === 1)) return all;   // 没有可拼的 ⇒ 原样返回（不新建对象）
    return rows.map((r) => {
      const parts = r.parts.slice().sort((a, b) => a.x - b.x);
      let acc = '';
      let chars = 0;
      let confSum = 0;
      const cells = [];
      const kept = [];
      let prevX2 = null;   // 上一段读到的右边界：geometric 判据——两段到底有没有重叠
      for (const p of parts) {
        let t = String(p.t == null ? '' : p.t);
        let cs = (p.cells || []).filter((c) => c && isFinite(Number(c.x)) && isFinite(Number(c.x2)));
        const k = keyOf(t);
        /* 重叠带里的重复片段：**整段丢掉**（文字和单元格都不留）——留着单元格会把
         * 「有限公司」再追加到值后面（重要笔记的表格形式正是按单元格取值）。 */
        if (k && acc.indexOf(k) >= 0) continue;
        /* 【本轮修：半重叠接缝】整段去重只认"这一段整段在已拼文本里"，可相邻两块在重叠带里
         * 各读到**同一行的一截**时（真机：`供应商：华为技术有限` + `华为技术有限公司`）两段都只
         * 有一半重合 ⇒ 整段照加 ⇒ 拼出双写。判据仍是几何的：本段左边界落在上一段右边界之内
         * 才算接缝（`p.x < prevX2`），再按原文相等裁掉右块头上与左块尾部重合的那几个字。
         * 没 cells 的分段（tesseract 路径）拿不到右边界 ⇒ 不做接缝裁剪，保持旧行为。 */
        /* 【2.0.19.4 需求④】先做**带一个字噪声**的接缝裁剪：它只认原文重合，与坐标无关
         * （真机里两块的重叠带坐标对不上，几何判据放过了双写）。裁完还有剩余再走几何那条。 */
        if (t) {
          const fz = fuzzySeamCut(acc, t);
          if (fz) {
            t = t.slice(fz);
            cs = cs.filter((c) => Number(c.x2) > (prevX2 === null ? -Infinity : prevX2));
          }
        }
        if (prevX2 !== null && t && Number(p.x) < prevX2 - 0.5) {
          const cut = seamCut(acc, t);
          if (cut) {
            t = t.slice(cut);
            /* 接缝左侧的格子已经由左块给过，只留右侧真正新的那几格；
             * 跨在接缝上的格子（`x < prevX2 < x2`）**留着** —— 它是值的来源，宁可位置偏一点也不丢值
             * （代价：这种格子的起点可能比实际偏左，表格按列取文字不会重复取到）。 */
            cs = cs.filter((c) => Number(c.x2) > prevX2);
          }
        }
        const body = t.trim();
        if (!body) continue;   // 整段都在接缝里 ⇒ 不落文字也不落格子
        acc += t;
        /* 【2.0.6 需求③】段的左右边界取它自己那几格的坐标，交给 `joinParts` 按间距决定要不要空格 */
        const xs = cs.map((c) => Number(c.x));
        const x2s = cs.map((c) => Number(c.x2));
        const end = x2s.length
          ? Math.max.apply(null, x2s)
          : (isFinite(Number(p.x2)) ? Number(p.x2) : (isFinite(Number(p.x)) ? Number(p.x) : null));
        if (end != null) prevX2 = prevX2 === null ? end : Math.max(prevX2, end);
        kept.push({
          t: body,
          x: xs.length ? Math.min.apply(null, xs) : p.x,
          x2: x2s.length ? Math.max.apply(null, x2s) : null
        });
        const n = keyOf(body).length || 1;
        chars += n;
        confSum += (Number(p.conf) || 0) * n;
        for (const c of cs) cells.push(c);
      }
      const first = r.src.slice().sort((a, b) => (Number(a.x) || 0) - (Number(b.x) || 0))[0] || {};
      return {
        t: joinParts(kept, r.y2 - r.y),
        conf: chars ? Math.round(confSum / chars) : (Number(first.conf) || 0),
        y: r.y,
        y2: r.y2,
        x: Number.isFinite(Number(first.x)) ? Number(first.x) : 0,
        ci: first.ci,
        cells: cells.sort((a, b) => (a && a.x || 0) - (b && b.x || 0))
      };
    });
  }

  /**
   * 切块几何（纯函数）：**两个方向都切**，每块最多 `max(chunkH, MAX_EDGE)` 见方。
   *
   * 【2.0.2.5 需求②：为什么跨轴也要切】旧版只沿**长边**切 ⇒ 竖图（2480×3360）切出的是
   * "整幅图宽 × 1600"的横带，长边 = 图宽 2480 > MAX_EDGE ⇒ `scaleFor` 只能缩到 0.645，
   * 厂商 det 再 ×0.75 ⇒ 有效分辨率 0.48，正文整行消失（真机 A1：2480×3360 只读到 8 行、
   * 软件名称/版本/著作权人 3 行全丢）。同一张图裁成 1600×1600（1:1 + det 0.75）⇒ 10 行、一行不缺。
   * 所以块在**任一**方向都不许超过上限：竖图切横带、横带再切竖列，横图反之。
   * 跨轴上限取 `MAX_EDGE` 而不是 `chunkH`：`chunkH` 是可以调的（放宽档 2000、测试里的 800），
   * 它管的是"沿切块轴多高"，跨轴一列该多宽只跟"会不会被 scaleFor 缩小"有关，那是 MAX_EDGE 的事。
   */
  function layoutChunks(w, h, chunkH) {
    const overlap = overlapFor(chunkH);
    const step = Math.max(1, chunkH - overlap);
    const vertical = h >= w;
    const span = vertical ? h : w;
    const cross = vertical ? w : h;
    const crossCap = Math.max(chunkH, MAX_EDGE);
    /* 【本轮修】跨轴步长必须按**跨轴块宽**算（`crossCap - overlap`），不能借沿轴的 `step`：
     * 沿轴步长由 `chunkH` 推出来，而跨轴块宽是独立的上限（`crossCap`）。两者只在
     * `chunkH ≥ MAX_EDGE` 时碰巧相等（默认 1600 / 放宽 2000 都属于这种），所以老代码在生产常量下
     * 不自曝；一旦块高被调小（单测 800），跨轴就会以 672px 步长铺 1600px 宽的块 ⇒ 重叠 928px
     * 而设计值是 128px，同一片区域被重复识别 7 遍、块数虚增、更快撞上 `CHUNK_MAX` 的截断线。 */
    const cstep = Math.max(1, crossCap - overlap);
    const axis = vertical ? 'y' : 'x';
    const out = [];
    for (let p = 0; p < span; p += step) {
      const len = Math.min(chunkH, span - p);
      if (len <= 0) break;
      for (let q = 0; q < cross; q += cstep) {
        const clen = Math.min(crossCap, cross - q);
        if (clen <= 0) break;
        out.push({
          x: vertical ? q : p, y: vertical ? p : q,
          w: vertical ? clen : len, h: vertical ? len : clen,
          axis: axis
        });
        if (q + clen >= cross) break;
      }
      if (p + len >= span) break;
    }
    if (!out.length) out.push({ x: 0, y: 0, w: w, h: h, axis: axis });
    return out;
  }

  /**
   * 切块计划（纯函数）。超上限时**先放宽块高到 2000 重算**，仍超才截断，
   * 并在 `coverage` 里把"共几块 / 用了前几块 / 覆盖到原图哪一行 / 丢了几块"全都写上 ——
   * 面板要照这个如实告知（不许悄悄少读一半还说"未命中"）。
   */
  function planChunks(w, h, opt) {
    const W = Math.max(1, Math.round(w || 0));
    const H = Math.max(1, Math.round(h || 0));
    let chunkH = (opt && opt.chunkH) ? Math.round(opt.chunkH) : CHUNK_H;
    let all = layoutChunks(W, H, chunkH);
    let relaxed = false;
    if (all.length > CHUNK_MAX && chunkH < CHUNK_H_RELAXED) {
      chunkH = CHUNK_H_RELAXED;
      all = layoutChunks(W, H, chunkH);
      relaxed = true;
    }
    const truncated = all.length > CHUNK_MAX;
    const used = truncated ? all.slice(0, CHUNK_MAX) : all;
    const last = used[used.length - 1];
    return {
      w: W, h: H, chunkH: chunkH, overlap: overlapFor(chunkH),
      chunks: used,
      coverage: {
        totalH: H, totalChunks: all.length, usedChunks: used.length,
        coveredTo: last ? Math.min(H, last.y + last.h) : 0,
        truncated: truncated, relaxed: relaxed,
        droppedChunks: Math.max(0, all.length - used.length)
      }
    };
  }

  /**
   * 密排带之间的重叠：约 2 行（密排行距 ~20px），夹在 [24, MIN_OVERLAP]。
   * 比 `overlapFor` 的 128 下限小是有意的 —— 见 `bandPlan` 注释（重叠越大带越高，带里行越多 det 越容易丢）。
   */
  const denseBandOverlap = (base) => Math.max(24, Math.min(MIN_OVERLAP, Math.round(base * 0.32 / 8) * 8));

  /**
   * **密排切带计划**（纯函数，S3-⑥）：把图按横带切成 `n` 条（默认 `DENSE_BANDS`；**不沿长边** ——
   * 横图那样会被切成竖带、把每行从中间切断）。步进等分 `base = ceil(H/n)`、相邻重叠 2–3 行。
   * 返回形状与 `planChunks` 一致（`chunks` / `coverage` / `chunkH`），所以 `scanFrame` 与
   * `chosen.plan.coverage`（面板的"分几块"告知）都能直接用。
   *
   * 重叠为什么比海报那套小：`overlapFor` 的 128 下限是按 1600 高的海报条标定的；密排行距只有 ~20px，
   * 128 会把带高撑到半个图高。**带里行数越少，det 召回越稳**。
   * 为什么条数要**逐级加密**：109 上量到的是"这个形状在某个带高下能读到、换个带高就读不到"，
   * 900×600/24 行的常规字重图 —— 1 条（整图）✗、3 条（264 高）✗、4 条（198 高）✗、**5 条（160 高）✓**；
   * 同一张图的粗体版 3 条就能 ✓ ⇒ 与其猜一个"最优带高"，不如**从粗到细试两档**（见 `denseBandPlans`）。
   */
  function bandPlan(w, h, n) {
    const W = Math.max(1, Math.round(w || 0));
    const H = Math.max(1, Math.round(h || 0));
    const cnt = Math.max(2, Math.min(12, Math.round(n || DENSE_BANDS)));
    const base = Math.max(1, Math.ceil(H / cnt));        // 等分步进 ⇒ 正好 cnt 条
    const ov = denseBandOverlap(base);
    const out = [];
    for (let p = 0; p < H && out.length < cnt; p += base) {
      out.push({ x: 0, y: p, w: W, h: Math.min(H - p, base + ov), axis: 'y' });
    }
    const last = out[out.length - 1];
    return {
      w: W, h: H, chunkH: base, overlap: ov, axis: 'y', chunks: out,
      coverage: {
        totalH: H, totalChunks: out.length, usedChunks: out.length,
        coveredTo: last ? Math.min(H, last.y + last.h) : 0,
        truncated: false, relaxed: false, droppedChunks: 0
      }
    };
  }

  /**
   * **要试的切带档位**（纯函数，S3-⑥）：从粗到细两档（`DENSE_BANDS` → `DENSE_BANDS_FINE`）。
   * 接线处逐档扫、**一旦命中关键词就不试更细的**（命中就够，别烧时间）；粗档能成时只花粗档的钱。
   * 两档条数相同时只留一档（矮图：`ceil(H/3) == ceil(H/5)`，例如 H=10）。
   */
  function denseBandPlans(w, h) {
    const a = bandPlan(w, h, DENSE_BANDS);
    const b = bandPlan(w, h, DENSE_BANDS_FINE);
    return b.chunks.length > a.chunks.length ? [a, b] : [a];
  }

  /* ---- 跨块同一行的去重（第 4 项）----
   * 真机取证（1080×11560 / 480 行 / 行距 24）：同一行被相邻两块各读一次时
   *   · 两块的 y 换算只差 0–5px ⇒ **18px 阈值不是病根**；
   *   · 两次识别的差异**只在空白位置**（「第75行12.00」×「第75行 12.00」），
   *     而旧的 `prev.t === l.t` 是严格全等 ⇒ 判不中，6 条复制行一路活到最终 `text`。
   * 所以判等键 = **删掉全部空白字符**（空白位置本身就是 OCR 噪声，不是内容差异）；
   * **大小写仍不折**（大小写是真实文本差异）。 */
  const OVERLAP_MATCH_X = 16;      // 实测 |Δx| ≤ 5px（flat/tight 两轮样张）⇒ 取 ~3 倍余量；回执 overlap.maxDx 如实上报
  const keyOf = (t) => String(t == null ? '' : t).replace(/\s+/g, '');

  /**
   * 接缝长度：`acc` 的尾部与 `t` 的头部重合几个字（**≥2 才算**，返回值就是要从 `t` 头上裁掉的字数）。
   * 用于【本轮修】`stitchRows` 的半重叠拼行：相邻两块在重叠带里各读到同一行的一截时，
   * 右块的头就是左块的尾，整段照加会写出「供应商：华为技术有限华为技术有限公司」。
   * 只做**原文相等**比对（不折叠空白/大小写）：这层判据的唯一目的是"同一个字的两次读数"，
   * 多认一种近似就会把原图真的写了两遍的文本裁掉。上限 24 字：再长的重合只可能来自短行整段重复，
   * 那由调用方的整段去重（`acc.indexOf(keyOf(t))`）负责。
   */
  function seamCut(acc, t) {
    const s = String(acc == null ? '' : acc);
    const n = String(t == null ? '' : t);
    const max = Math.min(s.length, n.length, 24);
    for (let k = max; k >= 2; k--) if (s.slice(s.length - k) === n.slice(0, k)) return k;
    return 0;
  }

  /**
   * 【2.0.19.4 需求④】接缝的**带一个字噪声**版本：右块开头多认/认错一个字符时（真机：整行尾巴
   * 「…登记办法》的」在下一块又读成「已办法》的」），逐字相等（`seamCut`）吃不到，拼出来就是
   * 「…登记办法》的已办法》的」。判据仍只认原文：允许右段**跳过开头 1–2 个字**再与左段尾部逐字
   * 相等，重合 ≥4 字才算（比 `seamCut` 的 2 字严，因为这里放宽了起点，不放宽长度）。
   * 返回要从 `t` 头上裁掉的字数（含被跳过的那 1–2 个噪声字）；不吃就返回 0。
   */
  function fuzzySeamCut(acc, t) {
    const s = String(acc == null ? '' : acc);
    const n = String(t == null ? '' : t);
    const maxOff = Math.min(2, Math.max(0, n.length - 4));
    for (let off = 0; off <= maxOff; off++) {
      const max = Math.min(s.length, n.length - off, 24);
      for (let k = max; k >= 4; k--) {
        if (s.slice(s.length - k) === n.slice(off, off + k)) return off + k;
      }
    }
    return 0;
  }

  /**
   * 【T22 近失配对】逐字相等吃不到的那一类：同一物理行被相邻两块各读一次，**两次各带一个错字**
   * （真机样本「慎377行 2026-10-12」×「第377行2026-10-12」，字符二元 Dice 0.93）⇒ 最终 text 里留两行。
   * 判据（四条**同时**成立，比第一遍严得多）：
   *   · 同一个重叠带 + `ci` 不同 + `|Δx| ≤ OVERLAP_MATCH_X`（与第一遍同）；
   *   · **`|Δy| ≤ NEAR_MATCH_MAX_DY`** —— 同一物理行实测只差 0–5px（tight/flat 0–5、tall 2–4），
   *     而真机里"长得像但确实不是同一行"的假匹配跨 139–148px ⇒ 8px 这条线两边都够不着；
   *   · 字符二元 Dice ≥ 0.8（兄弟行「第12行 12.00」×「第13行 12.00」只有 0.75，被这条挡掉）；
   *   · 长度 ≥ 6 且长度差 ≤ 2（短串二元组太少，见下方 `NEAR_MATCH_SHORT_DICE` 的短串分支）。
   * 仍然**一对一**；留下**引擎更确信**的那条（见 `NEAR_CONF_MARGIN`）⇒ 原图里真的重复两遍的文本照样只配掉一半。
   * ponytail: 行距 <12px 的极密排图上相邻两行理论上能落进 8px 窗（密排样张未出现），
   *   真碰上就把 NEAR_MATCH_MAX_DY 收到 6 —— 宁可留重复，也不吃内容。
   */
  const NEAR_MATCH_MAX_DY = 8;
  const NEAR_MATCH_DICE = 0.8;
  const NEAR_MATCH_MIN_LEN = 6;
  const NEAR_MATCH_MAX_DLEN = 2;
  /**
   * 【短串换度量】（用户真机复现：「你好啊」被两个切片各读一次 —— 一块读成「尔好啊」、
   * 另一块读成「你好阿」⇒ 最终 text 里两行）。上面那条 `NEAR_MATCH_MIN_LEN = 6` 与二元 Dice
   * 在 3 字串上**必然吃不到**：二元组一边是 {尔好,好啊}、另一边 {你好,好阿}，交集为空 ⇒ Dice = 0，
   * 和"完全不相干的两句话"读数一样。病根是**度量选错了**：短串的二元组本来就只剩两组，
   * 一个错字就把一组打穿。
   * 所以短串（`keyOf` 长度 < `NEAR_MATCH_MIN_LEN`）改用**单字 Dice**，阈值 1/3 ——
   * 即"3 个字里至少对上 1 个"（「尔好啊」×「你好阿」正好 1/3，是该长度下的下限）。
   * 长度差同时收到 ≤1：短串多一个字往往已经是别的内容了。
   * ponytail: 单字 Dice 对「北京站 × 上海站」这类同尾短词是过宽的（0.33 也能过）——
   *   真正的护栏是几何：同一重叠带 + `|Δy| ≤ 8` + `|Δx| ≤ 16` 已经断言"这俩是同一条物理行"
   *   （行距 24 的相邻行 |Δy| ≥ 19，够不着）。同一物理行上不可能并存两段不同的原文。
   *   真遇上误吃，就把 `NEAR_MATCH_SHORT_DICE` 抬到 0.5（4 字以上就要对上 2 个字）。
   */
  const NEAR_MATCH_SHORT_DICE = 1 / 3;
  const NEAR_MATCH_SHORT_MAX_DLEN = 1;
  /**
   * 【谁更对，分不出来就别动】近失配对要**删掉一条**，就必须说清"留哪条"。
   * 依据（真机 tight 样张里唯一那条真错字对）：「第66行客户要求一对一最进」conf=92 ×
   * 「第66行客户要求一对一跟进」conf=96 ⇒ 引擎自己对**正确**那条更确信，差 4 分。
   * 所以判据 = 两边行 conf 差 ≥ 4 才配对，并留下 conf 高的那条；**差距不够就两条都留**
   * （用户看到重复，但内容不会被我猜错 —— T22 的红线是"不许误删真实内容"）。
   * 反例就是第一版实现：无脑"留 y 较小者"把 conf 高的正确读法丢了，真机真值命中 474 → 473。
   */
  const NEAR_CONF_MARGIN = 4;
  /** 字符二元组 Dice（纯函数）。短于 2 字的串返回 0 —— 长度闸由调用方先做。 */
  function bigramDice(a, b) {
    const A = String(a == null ? '' : a), B = String(b == null ? '' : b);
    if (A.length < 2 || B.length < 2) return 0;
    const cnt = new Map();
    for (let i = 0; i + 1 < A.length; i++) {
      const g = A.slice(i, i + 2);
      cnt.set(g, (cnt.get(g) || 0) + 1);
    }
    let hit = 0;
    for (let i = 0; i + 1 < B.length; i++) {
      const g = B.slice(i, i + 2);
      const c = cnt.get(g) || 0;
      if (c > 0) { hit += 1; cnt.set(g, c - 1); }
    }
    return (2 * hit) / ((A.length - 1) + (B.length - 1));
  }

  /**
   * 单字（多重集）Dice —— 短串的度量，见 `NEAR_MATCH_SHORT_DICE`。
   * 与 `bigramDice` 同一套归一化（`2 × 交集 / 总字数和`），只是把"字"换成"字"而不是"二元组"。
   * 用 `Array.from` 取码点：emoji / 生僻字是代理对，按 UTF-16 长度切会把它劈成半个。
   */
  function charDice(a, b) {
    const A = Array.from(String(a == null ? '' : a));
    const B = Array.from(String(b == null ? '' : b));
    if (!A.length || !B.length) return 0;
    const cnt = new Map();
    for (const ch of A) cnt.set(ch, (cnt.get(ch) || 0) + 1);
    let hit = 0;
    for (const ch of B) {
      const c = cnt.get(ch) || 0;
      if (c > 0) { hit += 1; cnt.set(ch, c - 1); }
    }
    return (2 * hit) / (A.length + B.length);
  }

  /**
   * **重叠带**（纯函数）：两块在某个轴上的**真邻接**公共区间。
   * 必须**从 plan 实际几何算** —— `overlapFor` 让重叠随块高变（1600⇒240、放宽 2000⇒仍 240、
   * 密排 `bandPlan`⇒24–128），写死 240 在密排那套上要错到 10 倍。
   *
   * 【2.0.2.5 需求②：为什么不再"只配下标相邻"】二维铺块后"相邻"≠"下标相邻"
   * （同一横带里左右两块下标差 1，上下两带的同列块下标差一整行）⇒ 改成**逐对按几何判**：
   * 某个轴上区间**部分相交**（互相都不含住对方）才算这个轴上的邻接；整段含住的那个轴不算
   * （横带的左右邻居在 y 上是同一段，那是"包含"而不是"邻接"）。
   * 一维切块下与旧口径**逐条等价**：非相邻块本来就不相交，相邻块只有一个轴部分相交。
   *
   * 【2.0.2.5 · R4 独立验收 H1 修】**先要两矩形真的相交**再看单轴邻接。旧版只判单轴部分相交，
   * 于是**对角两块**（如 (0,0) 与最后一列最后一行：x 部分相交、y 完全不相交）也会产出一条 x 带；
   * 那条带的池子按 x 过滤、**y 完全不设限** ⇒ 相距两三千像素的两条同文本行会被配成"同一物理行"
   * 互删 —— 静默丢字。40 块计划实测 444 条带里 270 条（61%）矩形根本不相交。
   */
  function overlapBands(chunks) {
    const list = Array.isArray(chunks) ? chunks : [];
    const out = [];
    /** 一个轴上的**相交区间**（互相含住也算相交 —— 左右邻居在 y 上就是同一段）。 */
    const inter = (a0, a1, b0, b1) => {
      const lo = Math.max(a0, b0), hi = Math.min(a1, b1);
      return hi > lo ? { lo: lo, hi: hi } : null;
    };
    /** **部分**相交（互相都不含住对方）才算这个轴上的邻接。 */
    const partial = (a0, a1, b0, b1) => !(a0 >= b0 && a1 <= b1) && !(b0 >= a0 && b1 <= a1);
    for (let i = 0; i + 1 < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (!a || !b) continue;
        const ax = a.x || 0, ay = a.y || 0, aw = a.w || 0, ah = a.h || 0;
        const bx = b.x || 0, by = b.y || 0, bw = b.w || 0, bh = b.h || 0;
        const ix = inter(ax, ax + aw, bx, bx + bw);
        const iy = inter(ay, ay + ah, by, by + bh);
        if (!ix || !iy) continue;                       // 两矩形必须真的相交（H1）
        if (partial(ax, ax + aw, bx, bx + bw)) out.push({ a: i, b: j, lo: ix.lo, hi: ix.hi, axis: 'x' });
        if (partial(ay, ay + ah, by, by + bh)) out.push({ a: i, b: j, lo: iy.lo, hi: iy.hi, axis: 'y' });
      }
    }
    return out;
  }

  /**
   * 跨块同一行的**唯一去重入口**（纯函数）。一条被丢要四条**同时**成立：
   *   ① 落在同一个重叠带内（两边的坐标都在 `[lo, hi]`）② 来自**不同**块（`ci` 不同）
   *   ③ `keyOf(t)` **非空且逐字相等** ④ `|Δx| ≤ OVERLAP_MATCH_X`
   *      （x 带另加 `|Δy| ≤ NEAR_MATCH_MAX_DY`，见第一遍配对处的 H1 说明；y 带不加）
   * 外加**一对一**：每行至多当一次伙伴 —— 只有"相邻两块各自多读一次"才配得掉一对，
   * 原图里真的重复两遍的文本（4 行）只能配掉 2 条、**仍留 2 条**。
   * 配对取**就近 |Δy|**（同带里若有真重复值，优先配同一物理行的那条）；保留 y 较小者。
   * 【T22】第一遍之后还有**第二遍近失配对**：逐字相等配不上、但错字只差一两个字的同一物理行
   * （判据见 `NEAR_MATCH_*` 常量），吃掉的那部分记在返回值的 `near` 里。
   * `chunks < 2` 或无重叠带 ⇒ 原样返回 `merged=0`（不许改变今天的单块路径）。
   */
  function mergeOverlap(lines, chunks) {
    const all = Array.isArray(lines) ? lines : [];
    const bands = (Array.isArray(chunks) && chunks.length > 1) ? overlapBands(chunks) : [];
    if (!bands.length) return { lines: all, merged: 0, near: 0, maxDy: null, maxDx: null };
    const drop = new Set();
    let merged = 0, near = 0, maxDy = null, maxDx = null;
    for (const band of bands) {
      const pool = [];
      for (let i = 0; i < all.length; i++) {
        const l = all[i];
        if (!l || drop.has(i)) continue;
        if (l.ci !== band.a && l.ci !== band.b) continue;
        const v = band.axis === 'x' ? l.x : l.y;
        if (typeof v !== 'number' || v < band.lo || v > band.hi) continue;
        const k = keyOf(l.t);
        if (!k) continue;
        pool.push({ i: i, l: l, k: k });
      }
      if (pool.length < 2) continue;
      const byKey = new Map();
      for (const p of pool) {
        if (!byKey.has(p.k)) byKey.set(p.k, []);
        byKey.get(p.k).push(p);
      }
      for (const grp of byKey.values()) {
        const yx = (p, q) => (p.l.y - q.l.y) || ((p.l.x || 0) - (q.l.x || 0));
        const A = grp.filter((p) => p.l.ci === band.a).sort(yx);
        const B = grp.filter((p) => p.l.ci === band.b).sort(yx);
        if (!A.length || !B.length) continue;
        const usedB = new Set();
        for (const pa of A) {
          let best = null, bestDy = Infinity;
          for (const pb of B) {
            if (usedB.has(pb.i)) continue;
            if (Math.abs((pa.l.x || 0) - (pb.l.x || 0)) > OVERLAP_MATCH_X) continue;
            const dy = Math.abs(pa.l.y - pb.l.y);
            /* 【2.0.2.5 · R4 独立验收 H1 修】x 带的池子**只按 x 过滤**（y 不设限）：二维铺块下
             * 同一横带里左右两块 y 跨度相同 ⇒ y 差几千像素的两条同文本行也能配上互删。
             * x 带上再要一条**垂直方向**容差 —— 与第二遍近失配对同口径（同一物理行实测只差 0–5px）。
             * y 带刻意不动：它的池子本来就按 y 收在重叠带里，加限会动一维竖图那条已验证的路径。 */
            if (band.axis === 'x' && dy > NEAR_MATCH_MAX_DY) continue;
            if (dy < bestDy) { best = pb; bestDy = dy; }
          }
          if (!best) continue;
          usedB.add(best.i);                                   // 一对一：这条 B 不再配别人
          drop.add((pa.l.y <= best.l.y) ? best.i : pa.i);       // 保留 y 较小者
          merged += 1;
          const dx = Math.abs((pa.l.x || 0) - (best.l.x || 0));
          maxDy = maxDy === null ? bestDy : Math.max(maxDy, bestDy);
          maxDx = maxDx === null ? dx : Math.max(maxDx, dx);
        }
      }
      /* —— 第二遍：近失配对（只在第一遍没吃掉的里面找，逐字相等的已被上面拿走）—— */
      const rest = pool.filter((p) => !drop.has(p.i));
      if (rest.length >= 2) {
        const A = rest.filter((p) => p.l.ci === band.a);
        const B2 = rest.filter((p) => p.l.ci === band.b);
        const cands = [];
        for (const pa of A) {
          const la = Array.from(pa.k).length;
          const shortA = la < NEAR_MATCH_MIN_LEN;
          for (const pb of B2) {
            const lb = Array.from(pb.k).length;
            const shortB = lb < NEAR_MATCH_MIN_LEN;
            if (shortA !== shortB) continue;               // 长×短不配（原先由长度闸整体挡掉的那类）
            if (pb.k === pa.k) continue;
            if (Math.abs(la - lb) > (shortA ? NEAR_MATCH_SHORT_MAX_DLEN : NEAR_MATCH_MAX_DLEN)) continue;
            if (Math.abs((pa.l.x || 0) - (pb.l.x || 0)) > OVERLAP_MATCH_X) continue;
            const dy = Math.abs(pa.l.y - pb.l.y);
            if (dy > NEAR_MATCH_MAX_DY) continue;
            const d = shortA ? charDice(pa.k, pb.k) : bigramDice(pa.k, pb.k);
            if (d < (shortA ? NEAR_MATCH_SHORT_DICE : NEAR_MATCH_DICE)) continue;
            const ca = typeof pa.l.conf === 'number' ? pa.l.conf : 0;
            const cb = typeof pb.l.conf === 'number' ? pb.l.conf : 0;
            const gap = Math.abs(ca - cb);
            /* 长串：conf 咬得近 ⇒ 谁更对分不出来，宁可留重复（T22 红线）。
             * 短串：几何已经断言"这俩是同一条物理行"（同一带 + |Δy| ≤ 8 + |Δx| ≤ 16），
             * 那就不存在"两段不同的原文"——"分不出谁更对"不是留两行的理由。conf 只用来
             * **决定留哪条**：conf 高者胜 → 字数多者胜（信息更全）→ y 小者胜（靠上稳定）。 */
            if (!shortA && gap < NEAR_CONF_MARGIN) continue;
            const keepA = shortA
              ? (ca !== cb ? ca > cb : (la !== lb ? la > lb : pa.l.y <= pb.l.y))
              : ca >= cb;
            cands.push({ a: pa, b: pb, dy: dy, d: d, gap: gap, keepA: keepA });
          }
        }
        cands.sort((p, q) => (p.dy - q.dy) || (q.gap - p.gap) || (q.d - p.d));
        const used = new Set();
        for (const c of cands) {
          if (used.has(c.a.i) || used.has(c.b.i)) continue;
          if (drop.has(c.a.i) || drop.has(c.b.i)) continue;
          used.add(c.a.i);
          used.add(c.b.i);
          drop.add(c.keepA ? c.b.i : c.a.i);              // 留 conf 高的那条，不是"留 y 小"
          near += 1;
        }
      }
    }
    if (!merged && !near) return { lines: all, merged: 0, near: 0, maxDy: null, maxDx: null };
    return { lines: all.filter((l, i) => !drop.has(i)), merged: merged, near: near, maxDy: maxDy, maxDx: maxDx };
  }

  /** 小角度纠偏的**候选角度**（拍屏/PPT 常见 2–8°；90 的倍数不在这里，那些走试转） */
  const TILT_CANDIDATES = [-8, -6, -4, -2, 2, 4, 6, 8];

  /**
   * 选小角度纠偏量（纯函数）。输入 = 每个候选角度的"行投影方差"，输出 = **要纠的角度**（0 = 不纠）。
   *   · 只在 |θ| ∈ (1.5°, 9°] 里挑（更大的交给试转那套 90/180/270）；
   *   · 必须**明显**优于 0°（≥8%）—— 把一张本来摆正的图转歪，比不转更糟；
   *   · 没有"行结构"的图（0° 方差本身就极低，例如整张是躺倒/竖排的）由调用方先挡掉（见 `estimateTilt`）。
   * 这里只负责**多给一个候选**，采用与否仍由 `judgeOrientation` 的"严格更优才采用"决定。
   */
  function pickTilt(cands) {
    const list = (cands || []).filter((c) => c && isFinite(c.deg) && isFinite(c.v));
    let zero = null, best = null;
    for (const c of list) {
      if (c.deg === 0) { zero = c.v; continue; }
      const a = Math.abs(c.deg);
      if (a <= 1.5 || a > 9) continue;
      if (!best || c.v > best.v) best = c;
    }
    if (!best) return 0;
    if (zero === null) return best.deg;
    return best.v >= zero * 1.08 ? best.deg : 0;
  }

  /**
   * 【S3-③ 采用闸】一个候选要被**采用**，光"行数更多"不够。
   * 真机事故（`_e2e/probe-s3-dense-diag.js`）：密排图首遍读空（conf 0、行 0），随后 270° 那遍给出
   * **5 行 conf 80 的全垃圾**，靠"行数多"被采用 ⇒ 面板显示一堆乱码。首遍读空时试转**最容易**产出
   * 这种"行多但全是垃圾"的帧。
   * 判据：被采用的候选 conf 必须 ≥ `ADOPT_MIN_CONF`。**依据（22 例真机）**：真正对的采用 conf 是
   * 92–100（rot90 92 / rot270 93 / rot180 98 / 小角度纠偏 99–100），而那次垃圾采用 conf 80
   * ⇒ 85 这条线正好分开它们。低于线就**不采用**：宁可如实报"没读到"（D-14.5 的告知字段会说），
   * 也不把乱码当识别结果喂给面板。
   */
  const ADOPT_MIN_CONF = 85;
  /**
   * 【S3-⑤ 密排重采倍数】首遍一个字都没读到 ⇒ 把同一帧按此倍数重采再扫（见 `scanFrame(0,false,k)`）。
   * **为什么是 3、而不是 2 或 4**（真机 + 代码算出来的，不是试出来的）：
   *   · det 把长边取 `clamp(0.75×长边, 960, 1920)`（`vendor/ppu-paddle-ocr/core/detection/box-geometry.js`），
   *     我们的重采**显式覆盖** `scaleFor` ⇒ 不撞 `MAX_EDGE=1600` 那道墙；
   *   · 密排样张（900×600 / 20px 行）：k=2 ⇒ det 长边 1350 ⇒ 行高 **30px**；900k ≥ 2560（k≥2.84）才顶到
   *     det 的 **1920 上限** ⇒ 行高 **42.7px**。**3 是"能拿到 det 最大分辨率"的最小倍数**，再大只是更糊；
   *   · 而糊要算账：109 上 30px 的模糊放大 0 框、26.7px 的**清晰**重画 9 框 ⇒ 尺寸不是唯一变量。
   * 所以这次把 2 → 3 是有依据的一步（S3：109 上 2× 没救回密排页）。
   */
  const DENSE_RESCALE = 3;

  /**
   * 【2.0.6 需求②】长图某**块**读空时的补救上限（块数）：整帧重采救不了"别的块有字、就这一块空"，
   * 而空白带本来就该读空 ⇒ 只在拿到旁证（别的块有行的坐标落进这块范围）时才补，且每帧最多补几块。
   */
  const MAX_EMPTY_RETRY = 2;
  /**
   * 【S3-⑥ 密排切带（E 方案）】把一页切成几条**横带**逐条识别。为什么必须有它（真机实测，109）：
   *   · 900×600 / 24 行 / 20px：首遍 det **0 框**；`DENSE_RESCALE` 3× 重采只出 **5 行且关键词那行仍丢**
   *     （109 的 22 例就是这一例不绿）；换成横带逐条识别 ⇒ **关键词命中**。
   *   · 切带为什么有用：det 的**行召回**在"一页 24 行小字"上只有 ~20%，切成几段后每遍十几行 ⇒ ~50%。
   *     这是**一次喂进去的行数**问题，不是像素高度问题 —— 所以放大（B）救不了、切带（E）能救。
   *   · 为什么分**两档**（3 条 → 5 条）：同一张图在某个带高下能读到、换个带高就读不到（109 实测
   *     常规字重那张：3 条 ✗、4 条 ✗、**5 条 ✓**；粗体那张 3 条就 ✓）⇒ 不猜"最优带高"，粗档先试、
   *     不中再加密（`denseBandPlans`，命中即停）。
   *   · 为什么是**横**带：`layoutChunks` 沿长边切（长图必须这样），但**横图**会被切成竖带 ⇒ 每行从中间
   *     切断，关键词正好断在边界上就永远读不出来（实测竖切 2 条：109 得 9 行、154 得 1 行）。
   *   · 代价：只在"已经读到一些行、却一个字都没命中"时触发（见 `runJob` 里的接线），正常图零成本。
   */
  const DENSE_BANDS = 3;
  const DENSE_BANDS_FINE = 5;
  /**
   * 选更该采用的候选（纯函数）。顺序＝① **关键词命中多者胜** ② 可信者（conf ≥ `ADOPT_MIN_CONF`）胜
   * ③ 保留行多者胜 ④ conf 高者胜。
   * 关键词排第一是实测逼出来的：154 上"2 条横带"候选有 **16 行**却恰好丢了关键词那行，而 3× 重采候选
   * 只有 **7 行**但命中 ⇒ **只看行数会挑错**，而本功能的目的就是找关键词。
   * `ha`/`hb` 由调用方用 `hitsOf` 算（本函数不碰关键词表，保持纯）。
   */
  function picksBetter(a, b, ha, hb) {
    const A = a || {}, B = b || {};
    const xa = Number(ha) || 0, xb = Number(hb) || 0;
    if (xa !== xb) return xa > xb;
    const ca = isCredible(A) ? 1 : 0, cb = isCredible(B) ? 1 : 0;
    if (ca !== cb) return ca > cb;
    const la = Number(A.lines) || 0, lb = Number(B.lines) || 0;
    if (la !== lb) return la > lb;
    return (Number(A.conf) || 0) > (Number(B.conf) || 0);
  }
  function isCredible(st, opt) {
    const o = opt || {};
    const min = Number(o.minConf == null ? ADOPT_MIN_CONF : o.minConf);
    return (Number((st || {}).conf) || 0) >= min;
  }

  /**
   * 关键词在识别行里命中了多少**行**（纯函数）。
   *
   * 【为什么要剔空白 · 2.0.2.4 需求③】OCR 把「登记号」读成「登记 号」是常态（分栏、字距、
   * 表格线都会插空白），而关键词是人手打的。原样 `indexOf` 数出来是 0，后果有两条：
   *   ① 面板写"已命中 0 处"，而内容脚本按剔空白判却能命中 ⇒ 同一张图两处说法不一致；
   *   ② **加密档重试的闸门就是这个 0**（`runJob` 里 `hitsOf(base.lines) === 0` ⇒ 从粗到细
   *      再识别好几轮）—— 假 0 会白白多跑最贵的那几档（真机量级：整图 1 次 vs 9 次）。
   * 所以这里与内容侧同口径：**两侧都剔掉空白**再比。分隔符（`,`/`，`/`、`/`|`）口径不变。
   * @param {Array<{t?:string}>} lines 识别行
   * @param {string} keyword 关键词串（可含多个候选）
   */
  function countHits(lines, keyword) {
    const keys = String(keyword || '').split(/[,，、|]/)
      .map((s) => s.replace(/\s+/g, '').toLowerCase()).filter(Boolean);
    if (!keys.length) return 0;
    let n = 0;
    for (const l of (lines || [])) {
      const t = String((l && l.t) || '').replace(/\s+/g, '').toLowerCase();
      for (const k of keys) { if (t.indexOf(k) >= 0) { n += 1; break; } }
    }
    return n;
  }

  /** 首遍之后要不要试转（D-14.3 的三条判据，任一成立即试） */
  function needsRotation(st) {
    const o = st || {};
    const conf = Number(o.conf) || 0;
    const lines = Number(o.lines) || 0;
    const rawLines = Number(o.rawLines) || 0;
    const text = String(o.text == null ? '' : o.text).trim();
    /* 【2026-10-06 · 换引擎后重新校准（S2-d 真机实测）】原来是 `conf < 70 && lines < 3`。
     * 那个 `lines < 3` 是**按 Tesseract 的失败形态**定的：tesseract 在倒置图上通常只给 1–2 行，
     * 于是"行少"能当触发条件。PP-OCR 不一样 —— 它在倒置图上会读出 **3 行 conf 59** 的"貌似合理"
     * 文本（真机样本：`lines 3 / rawLines 4 / conf 59`），旧条件因此**一次试转都不做**，
     * `rot180` 直接被判未命中（判据 2 要求 rot90/180/270 **100%**）。
     * 现在只按**置信度**触发：PP-OCR 正确方向 ≥98.8、错方向落在 58–67（`#19` A/B 实测），
     * 70 这条线正好把它们分开。代价有界 —— 只在 `conf < 70` 时多扫 2–3 遍，
     * 而 `conf < 70` 本身已经说明"这一遍不可信"，宁可多试一遍，也不要把倒置图当正常图报未命中。 */
    if (conf < 70) return true;
    if (text === '') return true;
    if (rawLines > 0 && lines < rawLines * 0.5) return true;
    return false;
  }

  /**
   * 额外试转几遍。**放宽条件必须与触发条件同源**（S1-c 真机修订，见 IMPL-LOG）：
   * 触发里"几乎没读到东西"就是 `conf<70 && lines<3` 与 `text===''` 这两条，所以放宽条件
   * 取同一档 `lines<3 || text===''` ⇒ 3 遍（共 4 遍）；常规情形 2 遍（共 3 遍）。
   *
   * 为什么不能只按"全空"放宽：横向躺倒的中文样张**常能读出 1–2 行乱码**（实测 20 行里留 1 行、
   * conf 66），按旧口径只试 180/270 —— **需要 90° 修正的样张就永远试不到 90**，实测表现是
   * `notice:'tilted'`，而那张图本来是好的。修正是**放宽**而不是改顺序：180→270→90 不变
   * （D-14.3），只是让 90 那一遍在"几乎没读到"时一定走到。
   */
  function rotationsFor(st) {
    const o = st || {};
    const conf = Number(o.conf) || 0;
    const text = String(o.text == null ? '' : o.text).trim();
    /* 【必须与 `needsRotation` 的**第一条**同源】放宽条件与触发条件取同一档：
     * `conf < 70`（或一个字都没读到）⇒ 试满 3 遍（共 4 遍），否则 2 遍（共 3 遍）。
     * 不同源就会重演 S1-c 与 S2-d 各踩过一次的同族事故 —— "需要 90° 修正"的图永远试不到 90。
     * 2026-10-06 换引擎后触发条件由 `conf<70 && lines<3` 改成只看 `conf<70`，这里同步跟着改。 */
    return (conf < 70 || text === '') ? ROT_ORDER.length : ROT_ORDER.length - 1;
  }

  /**
   * 试转判决（纯函数）。**只有严格更优才采用**：
   *   · 保留行数多者胜；
   *   · 行数相同 ⇒ conf 高者胜，但要高出 ≥1 分（同档识别的抖动就在 1 分内）；
   *   · 打平 ⇒ 用首遍，并标 `suspicious`（面板要说"方向可能不正，结果不可靠"）。
   */
  function judgeOrientation(cands) {
    const arr = (cands || []).map((c) => ({
      deg: Number(c && c.deg) || 0, lines: Number(c && c.lines) || 0, conf: Number(c && c.conf) || 0
    }));
    if (!arr.length) return { deg: 0, adopted: false, suspicious: false, candidates: arr, base: null };
    const base = arr[0];
    let best = base;
    let sawRival = false;
    for (let i = 1; i < arr.length; i++) {
      const c = arr[i];
      if (c.lines > best.lines) best = c;
      else if (c.lines === best.lines && c.conf >= best.conf + 1) best = c;
      if (c.lines > 0 && c.lines >= base.lines) sawRival = true;
    }
    const adopted = best !== base;
    return {
      deg: adopted ? best.deg : base.deg, adopted: adopted,
      suspicious: sawRival && !adopted, candidates: arr, base: base
    };
  }

  /**
   * 告知字段判决（纯函数，D-14.5）。返回 `null` 表示**允许**静默"未命中"
   * （唯一情形：读到了字、方向可信、确实没匹配上）。
   */
  function noticeOf(st) {
    const o = st || {};
    const lines = Number(o.lines) || 0;
    if (o.truncated) return 'truncated';          // 只读了前 8 块 → 先说要紧的（图没被读完）
    if (lines === 0) return 'no-text';            // rawLines>0 而 lines=0：字读出来了但全被丢掉
    if (o.suspicious) return 'tilted';
    const conf = Number(o.conf);
    if (isFinite(conf) && conf > 0 && conf < 50) return 'tilted';
    return null;
  }

  /** 【2.0.14 需求一】两条行框在横向上是否重叠（拿不到 x/x2 就返回 true = 退回旧口径）。
   * 18px 去重兜底原本只看纵向距离，多栏排版里左右同高的两条会被误删一条。 */
  function spanXOverlap(a, b) {
    const a0 = Number(a && a.x), a1 = Number(a && a.x2), b0 = Number(b && b.x), b1 = Number(b && b.x2);
    if (!isFinite(a0) || !isFinite(a1) || !isFinite(b0) || !isFinite(b1)) return true;
    return a0 < b1 && b0 < a1;
  }

  /** 【2.0.14 需求一】首遍已经读到「很多行」⇒ 再切成横带不会多出字。
   * 切带的用途是补「读漏了」，不是「读到了但没这个词」：首遍在一张 900px 高的图上读到十几行，
   * 说明整块喂进去 det 召回正常，切成 3/5 条只会把同一批像素再看 8 遍（实测每图 ~4.5s 白烧）。
   * 判据故意保守：行数必须达到「每 70px 至少一行」且不少于 6 行 —— 109 那张只读到 4–5 行，
   * 继续走切带；空白/装饰图没有行，根本进不到这里。 */
  function layoutCovered(orig, lines) {
    const H = Number(orig && orig.h) || 0;
    const n = (lines || []).filter((l) => l && isFinite(Number(l.y))).length;
    if (H <= 0) return false;
    return n >= Math.max(6, Math.round(H / 70));
  }

  const PURE = {
    CHUNK_H: CHUNK_H, CHUNK_OVERLAP: CHUNK_OVERLAP, CHUNK_MAX: CHUNK_MAX,
    CHUNK_H_RELAXED: CHUNK_H_RELAXED, MIN_OVERLAP: MIN_OVERLAP, ROT_ORDER: ROT_ORDER.slice(),
    overlapFor: overlapFor, scaleFor: scaleFor, keepLine: keepLine,
    layoutChunks: layoutChunks, planChunks: planChunks,
    bandPlan: bandPlan, denseBandPlans: denseBandPlans, DENSE_BANDS: DENSE_BANDS,
    overlapBands: overlapBands, mergeOverlap: mergeOverlap, keyOf: keyOf, stitchRows: stitchRows,
    fuzzySeamCut: fuzzySeamCut,
    isFrameBox: isFrameBox, joinParts: joinParts,
    /* 【2.0.6.5 需求③】并排多张纸：装饰高框 / 拆 run 两条纯判据（真机读数见本节头注） */
    medianOf: medianOf, isTallNoise: isTallNoise, splitLinesRuns: splitLinesRuns,
    /* 【2.0.16.6】行文本卫生（纯函数）：单测直接钉住"长行孤立字母才清、短行不动"。 */
    cleanLineText: cleanLineText,
    TALL_BOX_RATIO: TALL_BOX_RATIO, TALL_BOX_EXTRA: TALL_BOX_EXTRA, RUN_GAP_LINES: RUN_GAP_LINES,
    FRAME_AREA_RATIO: FRAME_AREA_RATIO, FRAME_PAGE_EDGE: FRAME_PAGE_EDGE, FRAME_FULL_RATIO: FRAME_FULL_RATIO, TIGHT_GAP_RATIO: TIGHT_GAP_RATIO,
    OVERLAP_MATCH_X: OVERLAP_MATCH_X,
    NEAR_MATCH_MAX_DY: NEAR_MATCH_MAX_DY, NEAR_MATCH_DICE: NEAR_MATCH_DICE,
    NEAR_MATCH_MIN_LEN: NEAR_MATCH_MIN_LEN, NEAR_MATCH_MAX_DLEN: NEAR_MATCH_MAX_DLEN,
    NEAR_MATCH_SHORT_DICE: NEAR_MATCH_SHORT_DICE, NEAR_MATCH_SHORT_MAX_DLEN: NEAR_MATCH_SHORT_MAX_DLEN,
    NEAR_CONF_MARGIN: NEAR_CONF_MARGIN,
    bigramDice: bigramDice, charDice: charDice,
    needsRotation: needsRotation, rotationsFor: rotationsFor,
    TILT_CANDIDATES: TILT_CANDIDATES.slice(), pickTilt: pickTilt,
    ADOPT_MIN_CONF: ADOPT_MIN_CONF, isCredible: isCredible,
    DENSE_RESCALE: DENSE_RESCALE, picksBetter: picksBetter,
    judgeOrientation: judgeOrientation, noticeOf: noticeOf, spanXOverlap: spanXOverlap,
    layoutCovered: layoutCovered,
    langsForKeyword: langsForKeyword, countHits: countHits
  };
  self.__khOcrPure = PURE;

  /** 直方图分位数（用于对比度拉伸；O(n) 累加，成本可忽略） */
  function percentileOf(hist, total, p) {
    let acc = 0;
    const want = total * p;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= want) return v; }
    return 255;
  }

  async function bytesFromRequest(req) {
    if (req.dataUrl) {
      const res = await fetch(req.dataUrl);
      return { blob: await res.blob(), origin: 'data' };
    }
    if (req.src) {
      /* 扩展页有 <all_urls> 主机权限：跨域图片也能读（页面 canvas 会被跨域污染，这里不会）。
       * credentials 省略 = 不带用户 cookie，避免"顺手把登录态带给图片服务器"。 */
      const res = await fetch(req.src, { credentials: 'omit', cache: 'force-cache' });
      if (!res.ok) throw Object.assign(new Error('图片读取失败（HTTP ' + res.status + '）'), { code: 'decode-failed' });
      return { blob: await res.blob(), origin: 'src' };
    }
    throw Object.assign(new Error('请求里没有图片'), { code: 'decode-failed' });
  }

  /* ---------------- 同图结果缓存（2.0.2.4 需求② / 票 #33） ----------------
   * 【问题】同一张图被多个关键词抓到时，内容侧本来按 `src` 串去重（img-ocr.js 的 `inflight` 与
   * `textCache`）—— 但这条链会断：走 canvas 的跨源图回执里没有 src、`srcset` 换址后字符串变了、
   * 内容侧 200 条 FIFO 把旧图挤掉，同一张图就会被**再识别一遍**。
   * 引擎侧按「图片字节 + 引擎 + 语言包」缓存整笔回执后，同一个抓取字段被多少个词调用，
   * 这张图也只用烧一次识别。
   *
   * 【为什么关键词**不**进键】票 #33 口径：关键词只允许影响进度提示与"要不要加密档重试"。
   * 于是命中之后还要过一道**本词的**闸：新关键词在既有文本里命中 ⇒ 直接复用（引擎零调用）；
   * 一个字都没命中、而上一笔**本来就没跑过**关键词驱动的加密档（`denseBanded` 为假 —— 说明那一笔
   * 的 base 文本里含着别的词、加密档压根没触发）⇒ 让这一笔正常跑完整条判决链。否则就是拿
   * "为别的词选的档"当本词的结论，把密排图上的本词漏掉（那才是真的识别不出）。
   * 【为什么引擎与语言包还进键】语言包决定模型（`pickLangs`，同一脚本的词取同一组包）、
   * 引擎决定识别路径（PP-OCR / Tesseract），结果不可互换。vendor 的 `globalImageCache`
   * 只认图像字节、不认语言 —— **不能**靠它跨档，只能自己按档隔离。
   * 【上限】与扩展内缓存统一口径：每类独立 14 天 / 200 条，LRU，越线即清。
   * 【票 #53】放行只认 `denseRescaled`（空帧整帧放大重采，与关键词无关，换任何词都受益）；
   * `denseBanded` 是给**当时那个词**挑的档，只作诊断记录，不给别的词当放行证。 */
  const RESULT_CACHE_MAX = 200;
  /* 【2.0.26 · 占用】每条缓存是整笔回执（全文 + 行/单元格/坐标）。只限 200 条时，
   * 高密度的图/大 PDF 能把离屏文档的常驻堆推到几十 MB 以上，且任务结束后不会自己退。
   * 再加一道字节预算，超了从最旧的丢（与内容侧 textCache 同一口径）。 */
  const RESULT_CACHE_BYTES_MAX = 16 * 1024 * 1024;
  const RESULT_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
  const resultCache = new Map();
  /** key → { chars, bytes }：put 时算一次，淘汰/估算都不再反复 JSON.stringify */
  const resultCacheSizes = new Map();

  function resultCacheMeasure(key, val) {
    let chars = 0; let bytes = 0;
    try {
      const json = JSON.stringify(val);
      const s = String(key) + (typeof json === 'string' ? json : '');
      chars = s.length;
      const enc = (typeof TextEncoder !== 'undefined') ? new TextEncoder() : null;
      bytes = enc ? enc.encode(s).length : s.length * 2;
    } catch (e) { chars = 0; bytes = 0; }
    return { chars: chars, bytes: bytes };
  }

  function resultCachePut(key, payload) {
    if (!key) return;
    const now = Date.now();
    for (const [k, v] of Array.from(resultCache)) {
      if (!v || !v.at || (now - v.at) > RESULT_CACHE_TTL_MS) { resultCache.delete(k); resultCacheSizes.delete(k); }
    }
    resultCache.delete(key);
    resultCacheSizes.delete(key);
    const val = Object.assign({}, payload, { at: now });
    const size = resultCacheMeasure(key, val);
    while (resultCache.size >= RESULT_CACHE_MAX) {
      const old = resultCache.keys().next().value;
      resultCache.delete(old);
      resultCacheSizes.delete(old);
    }
    let total = 0;
    for (const m of resultCacheSizes.values()) total += (m && m.bytes) || 0;
    while (total + size.bytes > RESULT_CACHE_BYTES_MAX && resultCache.size > 0) {
      const old = resultCache.keys().next().value;
      const om = resultCacheSizes.get(old);
      resultCache.delete(old);
      resultCacheSizes.delete(old);
      total -= (om && om.bytes) || 0;
    }
    resultCache.set(key, val);
    resultCacheSizes.set(key, size);
  }
  function resultCacheGet(key) {
    if (!key) return null;
    const hit = resultCache.get(key);
    if (!hit) return null;
    if (!hit.at || (Date.now() - hit.at) > RESULT_CACHE_TTL_MS) { resultCache.delete(key); resultCacheSizes.delete(key); return null; }
    resultCache.delete(key);
    resultCache.set(key, hit);
    return hit;
  }
  /* 【P0 只读估算】结果缓存按条数 + 字节封顶，但每条含全文、行与单元格文本，体积差异很大。
   * 诊断时直接汇总 put 时记下的估算（约等于 JSON 的 UTF-8 字节，不含 JS 对象开销），只读不改缓存。 */
  function resultCacheEstimate() {
    let chars = 0; let bytes = 0;
    for (const m of resultCacheSizes.values()) {
      if (!m) continue;
      chars += m.chars || 0;
      bytes += m.bytes || 0;
    }
    return { chars: chars, bytes: bytes };
  }

  /* 采样哈希：与 vendor 的 `ImageCache.generateKey` 同思路（等距采 ≤4096 字节 + 拼字节长）。
   * 拿不到字节（测试桩 / 读取失败）就回空串 ⇒ 该笔不进出缓存，行为与加缓存前完全一致。 */
  async function bytesHashOf(blob) {
    try {
      if (!blob || typeof blob.arrayBuffer !== 'function') return '';
      const buf = new Uint8Array(await blob.arrayBuffer());
      if (!buf.length) return '';
      const step = Math.max(1, Math.floor(buf.length / 4096));
      let hash = 0;
      for (let i = 0; i < buf.length; i += step) hash = ((hash << 5) - hash + buf[i]) | 0;
      return (hash >>> 0).toString(36) + ':' + buf.length;
    } catch (e) { return ''; }
  }

  /**
   * 预处理：**裁剪（可选）+ 缩放 + 灰度化 + 对比度拉伸 + 深底反色 + 留白边**（K64）。
   *
   * 【为什么必须做】表格里的"值"基本都是 200~400px 宽的小截图，而 tesseract 对过小的字
   * （x-height 太小、JPEG 糊、彩色底）识别率会断崖式下降 —— 实测"彩色底 + 界面杂讯 + JPEG"那张
   * 直接认成乱码（置信度 40）。四步都是低风险且对正常图无害的：
   *   ① 过大缩、过小放大（`opts.scale` 可由分块器指定；块高 ≤1600 时指定 **1** = 原图 1:1）；
   *   ② 灰度化（彩色底/彩色字对二值化判断是干扰）；
   *   ③ 2%~98% 分位对比度拉伸（浅灰字/低对比度截图的主要救命手段）；
   *   ④ 整图偏暗（深底浅字）时反色 —— LSTM 模型是按"浅底深字"训练的；
   *   ⑤ 四周留一圈白边（紧贴边缘的文字会被切掉/误判）。
   * `opts.sx/sy/sw/sh` 是**源矩形**（分块用）：裁剪与缩放**一趟完成**，
   * 不落中间 PNG —— 长图 6 块能省 6 次编解码。
   */
  /* 【T51】解码计数：本模块所有 `createImageBitmap` 都必须走 `openBitmap`，读数暴露在
   * `self.__khOcrDebug().decodes`（累计）与回执的 `decodes`（本任务）里。纯计数，不参与业务逻辑。 */
  let decodeCount = 0;
  async function openBitmap(blob) {
    decodeCount += 1;
    return createImageBitmap(blob);
  }

  async function prepareBlob(blob, opts, borrowed) {
    const o = opts || {};
    /* 【T51】`borrowed` = 调用方已经解好的整图 bitmap（长图逐块裁时复用同一张）：
     * 给了就不再解码，**也不许在这里 close** —— 见下面 `bitmap.close()` 处的说明。 */
    let bitmap = borrowed || null;
    try {
      if (!bitmap) bitmap = await openBitmap(blob);
    } catch (e) {
      throw Object.assign(new Error('这张图无法解码（可能不是图片或已失效）'), { code: 'decode-failed' });
    }
    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(o.sx || 0)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(o.sy || 0)));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(o.sw || (bitmap.width - sx))));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(o.sh || (bitmap.height - sy))));
    const scale = o.scale ? o.scale : scaleFor(sw, sh);
    const cw = Math.max(1, Math.round(sw * scale));
    const ch = Math.max(1, Math.round(sh * scale));
    const margin = Math.max(8, Math.round(Math.max(cw, ch) * 0.02));
    const cv = new OffscreenCanvas(cw + margin * 2, ch + margin * 2);
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, margin, margin, cw, ch);
    /* 【T51】借来的 bitmap（`borrowed`）**不属于本函数**：它由整任务的调用方（`runJob`）在
     * `finally` 里统一 close。这里关掉 = 第一个块识别完、后面所有块全炸（已解好的图不复存在）。 */
    if (!borrowed) bitmap.close();

    const pre = { scale: Number(scale.toFixed(2)), gray: false, invert: false, span: 0 };
    try {
      /* 【S2-d (b) 主引擎这条路默认跳过预处理】`raw:true` 时直接从这里跳出去，落到下面那个
       * 已经存在的 catch（它本来就是"像素处理失败就用缩放后的原图"）⇒ 语义一致、改动最小。
       * 为什么可以跳：PP-OCR 自带检测+识别两段网络，PoC 里喂**原始像素**就拿到 conf 0.9987（值格小图）
       * 与 0.985（整页）；而这段预处理每张要跑 `getImageData`（900×600 ⇒ 2.16MB）+ 54 万像素 LUT
       * 循环 + `putImageData`。兼容引擎（Tesseract）仍走完整预处理 —— 那条路的引擎本来就吃它。
       * 真机上若发现低对比度图变差，把这个判断去掉即可（一行回退）。 */
      if (o.raw) throw Object.assign(new Error('raw-mode: 跳过预处理'), { __skip: true });
      const img = ctx.getImageData(0, 0, cv.width, cv.height);
      const d = img.data;
      const hist = new Uint32Array(256);
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) {
        const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
        d[i] = d[i + 1] = d[i + 2] = y;
        hist[y] += 1;
        sum += y;
      }
      const total = cv.width * cv.height;
      const mean = sum / total;
      const lo = percentileOf(hist, total, 0.02);
      const hi = percentileOf(hist, total, 0.98);
      const span = Math.max(1, hi - lo);
      const lut = new Uint8Array(256);
      for (let v = 0; v < 256; v++) {
        const o = Math.round(((v - lo) * 255) / span);
        lut[v] = o < 0 ? 0 : (o > 255 ? 255 : o);
      }
      for (let i = 0; i < d.length; i += 4) {
        const v = lut[d[i]];
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      ctx.putImageData(img, 0, 0);
      pre.gray = true;
      pre.span = hi - lo;
      if (mean < 110) {                                    // 深底浅字 → 反色
        const g2 = ctx.getImageData(0, 0, cv.width, cv.height);
        const dd = g2.data;
        for (let i = 0; i < dd.length; i += 4) { dd[i] = 255 - dd[i]; dd[i + 1] = 255 - dd[i + 1]; dd[i + 2] = 255 - dd[i + 2]; }
        ctx.putImageData(g2, 0, 0);
        pre.invert = true;
      }
    } catch (e) { /* 像素读不出来（极少见）→ 就用缩放后的原图 */ }

    /* 【省掉一次白做的 PNG 编码】`noBlob` 由**消费方**决定，不由引擎喜好决定：ppocr 路径在
     * `recognizeChunk` 里直接吃画布（`pre.canvas`）⇒ 这里的 `convertToBlob` 在 ppocr 下**产出的字节没人读**
     * （900×600 实测它是 prepareBlob 里最贵的一步）。兼容引擎走 `worker.recognize(blob)`，必须保留。
     * 注意与 `raw` 的区别：`raw` 是"连预处理一起跳过"（只作真机 A/B 用，默认不开）；
     * `noBlob` 只删掉**没人用的那一步**，预处理一字不少。 */
    const out = (o.raw || o.noBlob) ? null : await cv.convertToBlob({ type: 'image/png' });
    /* `singleLine` 用**源矩形高度**判断：表格里的一行值基本都 ≤40px 高（单块长图 ⇒ false） */
    return {
      blob: out, canvas: cv, w: cv.width, h: cv.height,
      scale: scale, scaled: scale !== 1, pre: pre,
      rect: { x: sx, y: sy, w: sw, h: sh }, margin: margin,
      singleLine: sh <= 40
    };
  }

  /**
   * 【T51】量出**原图**尺寸 + **交出仍打开**的整图 bitmap（由调用方负责 close）—— 合掉了原来那次
   * "量完就关"的解码。
   *
   * 必须有量尺寸这一步：切块与"块内 1:1"都建立在**原图坐标**上。旧路径拿"降采样后的画布尺寸"去切条，
   * 于是 1080×8000 先被缩成 216×1600 —— 正文小字在那一刻就没了，后面怎么切都救不回来。
   *
   * 长图跑一趟原本是「这里解一次拿宽高 + 每块 `prepareBlob` 各解一次同一张图」（h=11560 / 7 块
   * ⇒ 8 次解码、整个任务期间压着好几张整图级位图）。这里与 `prepareBlob` 的 `borrowed` 参数配成
   * 一对：解码 8 → 1。
   */
  async function openSized(blob) {
    let bmp = null;
    try {
      bmp = await openBitmap(blob);
    } catch (e) {
      throw Object.assign(new Error('这张图无法解码（可能不是图片或已失效）'), { code: 'decode-failed' });
    }
    return { w: Math.max(1, bmp.width), h: Math.max(1, bmp.height), bitmap: bmp };
  }

  /* ---------------- 串行队列 ---------------- */

  const queue = [];
  /* 【2.0.22.9 · P1-3】排队上限：内容脚本侧只有「在飞 4 条」的额度，这里再兜一层队列上限。
   * 否则一张卡片带 20 张图会把队列堆到几十条——用户既没有进度感，也没法整体取消。 */
  const QUEUE_MAX = 12;
  let draining = false;
  /* 【2.0.22.9 · P2-2】上一单结束时刻（诊断读数；`lastJobEndAt` 与当前时间差 = 空闲了多久）。 */
  let lastJobEndAt = 0;
  /* 【2.0.12.10 性能·旧页拖累】正在跑的那一条 + 已取消的 requestId。
   * 用户口径：识别只该服务**当前标签页当前页面**。取消（页面导航/关闭、标签页关掉）时
   * 既摘掉排队中的，也把在跑的那条记进来 —— `runJob` 在每个块、每个方向、每个密排档之前
   * 查一次，查到就立刻收口。
   * 【2.0.23.32 需求②·换页语义】「在跑的那条记进来」只用于 watchdog 超时（cancelForRequest）；
   * 换页/导航（cancelForTab）改为：正在处理的那一张**自然做完**（结果回后台时路由已注销，会被丢弃），
   * 只摘掉还没开跑的旧页任务 —— 正在做的不浪费，新页面也不用排在旧页的队列后面。 */
  let currentJob = null;
  const ABORTED = new Set();
  function isAborted(id) { return ABORTED.has(id); }
  function abortError() {
    return Object.assign(new Error('识别已取消（页面已离开）'), { code: 'cancelled' });
  }

  function enqueue(job) {
    /* 满了如实回 false（调用方回 `busy`），**不静默丢弃** */
    if (queue.length >= QUEUE_MAX) return false;
    /* 【2.0.27】证书类优先：后台内容通道发来的优先任务排到普通排队任务之前（正在跑的那条不变）；
     * 无标签页来源（设置页自检）与优先任务同走队首。 */
    if (job.tabId != null && !job.priority) queue.push(job);
    else queue.unshift(job);
    drain();
    return true;
  }

  /** 给了 pageId 就只撤那一页；同 tabId 的上一页/下一页不许互相误伤（真机踩到过） */
  function cancelForTab(tabId, pageId) {
    const pid = pageId ? String(pageId) : '';
    const ofPage = (j) => !pid || !j.pageId || j.pageId === pid;
    let n = 0;
    /* 排队中的直接摘掉就够了，**不要**再往 ABORTED 里塞：那些 job 再也进不了 drain，
     * 塞进去的 requestId 没人删 ⇒ 集合只增不减（长会话里几百条）。只有"已经在引擎里"的那条才要标记。 */
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].tabId === tabId && ofPage(queue[i])) {
        queue.splice(i, 1);
        n++;
      }
    }
    /* 【旧页在途 OCR 隔离】取消旧页/休眠标签时，**在跑的旧页任务也必须可中止**：
     * 只在排队里的任务删掉不够——旧页若卡在引擎里，会一直占着唯一串行槽，新页任务永远轮不到。
     * 标记后 runJob 在每个检查点（块与块、救援档、方向尝试之间）立刻收口；若引擎调用本身不返回，
     * 后台的回收兜底会重建 offscreen 文档，绝不让旧页拖死当前页。 */
    if (currentJob && currentJob.tabId === tabId && ofPage(currentJob)) {
      ABORTED.add(currentJob.requestId);
      n++;
    }
    return n;
  }

  /**
   * 按 requestId 撤掉排队中的那一条（background 判超时时发 `OCR_CANCEL {requestId}`）。
   * 只能撤**还没开跑**的：已在跑的那条没有取消点（WASM 单线程），
   * 但它的结果回到 background 时路由已注销，会被安静丢掉 —— 不会再打扰用户，
   * 也不占内容脚本的额度（那边已按 token 归还）。
   */
  function cancelForRequest(requestId) {
    let n = 0;
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].requestId === requestId) { queue.splice(i, 1); n++; }
    }
    /* 只有"正在跑"的那条需要标记，下一个检查点收口（排队中被摘掉的不会再进 drain，标了就是泄漏） */
    if (currentJob && currentJob.requestId === requestId) {
      ABORTED.add(requestId);
      n += 1;
    }
    return n;
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        /* 排到它时页面已经走了 ⇒ 一次都不跑（省掉整张图的所有遍数） */
        if (isAborted(job.requestId)) { ABORTED.delete(job.requestId); continue; }
        /* 【2.0.32】图片任务全程持有引擎闸门（含空档的用量重建销毁）；证书图片可越过等待中的 PDF 页。 */
        await acquireEngine(!!job.priority);
        try {
          await runJob(job);
          lastJobEndAt = Date.now();
          if (engineTainted) { engineTainted = false; try { await retireEngines(); } catch (e) { /* ignore */ } }
          /* 【2.0.22.8 · P0-3】任务空档按用量重建引擎（下一条任务会自然重建，用户只多等一次
           * 引擎建立时间，换来的是"第 40 张和第 1 张一样快"）。销毁失败不影响后续任务。 */
          if (shouldRebuildPpocr()) {
            try { await destroyPpocr(); } catch (e) { /* 销毁失败就继续用旧引擎 */ }
          }
        } finally {
          releaseEngine();
        }
      }
      /* 【2.0.22.9 · P1-1】队排空了：从"最后一张真的识别完"重新起算空闲 ——
       * runJob 内部那次 touchPpocr 在识别开始前，直接用它计时会少算十几秒。 */
      if (!queue.length && ppocr) touchPpocr();
    } finally {
      draining = false;
    }
  }

  async function runJob(job) {
    const t0 = performance.now();
    currentJob = job;
    /* 收口的唯一判据：这条 job 被取消过。只在"任务内部换阶段"的边界调用 ——
     * 引擎调用本身不可中断（WASM 单线程），但一整张图的 4 遍方向 / 3 档密排是可以不跑的。 */
    const throwIfAborted = () => { if (isAborted(job.requestId)) throw abortError(); };
    let kind = '';
    let engineReason = '';
    /* 【T51】整图 bitmap 的唯一持有者：`openSized` 交出来、`finally` 里 close（正常/异常/回落都走那里）。
     * 声明在 `try` 之外，`finally` 才看得见它。 */
    let baseBmp = null;
    const reply = (payload) => post(Object.assign({
      requestId: job.requestId, tabId: job.tabId, src: job.src, keyword: job.keyword
    }, payload));
    try {
      /* 引擎裁决（含会话内回落）。`engine` 由 background 注入（#16 D-16.1：这里是**消费者**），
       * 契约是「payload 必含 engine」—— 缺了就如实报 `missing-engine`，不做任何猜测。 */
      const plan = await chooseEngine(job.engine);
      if (plan.fail) { reply(Object.assign({ ok: false }, plan.fail)); return; }
      kind = plan.kind;
      engineReason = plan.reason;
      let langs = [];
      let worker = null;
      let ppocrSvc = null;
      if (kind === ENGINE_PPOCR) {
        ppocrSvc = await getPpocr();                      // 已在 chooseEngine 里建好 ⇒ 这里命中缓存
      } else {
        langs = await pickLangs(job.keyword);             // 兼容引擎才需要语言包（主引擎自带中英）
        worker = await getEngine(langs);
      }
      throwIfAborted();
      const got = await bytesFromRequest(job);
      /* 【2.0.2.4 需求②】同一张图（同字节）+ 同引擎 + 同语言包 ⇒ 直接回先前那笔结果，
       * 解码与识别全跳过。`cached:true` 如实标记，真机与单测都据此核对"这张图只烧了一次"。
       * 【票 #53】放行条件只认**关键词无关**的那一档：整帧放大重采（空帧时跑的，换任何词都受益）。
       * 密排切带是"当前关键词零命中"才触发的，换一个词不能白拿那一档挑出来的结果。 */
      const imgHash = await bytesHashOf(got.blob);
      /* 键 = 字节 + 引擎 + 语言包（**不含关键词**，票 #33） */
      const cacheKey = imgHash ? [imgHash, kind, langs.join('+')].join('|') : '';
      const cachedEntry = resultCacheGet(cacheKey);
      /* 【2.0.14 需求一】缓存放宽到「关键词无关」的那一档：只有这一遍已经把该试的都试完、
       * 仍然一个命中都没有（exhaustedAll）才允许换词复用 —— 那时换任何词都只会走同一条零命中
       * 路径（试转 / 密排切带都按「零命中」触发），结果必然与重跑一致。缓存那遍若命中了，
       * 就仍只按「新词在这批行里也命中」复用，否则可能白拿一条没跑过密排切带的结果。 */
      const cachedLines = cachedEntry
        ? (Array.isArray(cachedEntry.lines) ? cachedEntry.lines : ((cachedEntry.payload && cachedEntry.payload.lineList) || []))
        : [];
      if (cachedEntry && (cachedEntry.denseRescaled || cachedEntry.exhaustedAll || countHits(cachedLines, job.keyword) > 0)) {
        reply(Object.assign({}, cachedEntry.payload, {
          cached: true, queueMs: Math.round(performance.now() - t0), totalMs: Math.round(performance.now() - t0)
        }));
        return;
      }
      /* 【T51】整图只解一次：`openSized` 量完尺寸**把 bitmap 留在打开状态交给本任务**，
       * deg 0 的每一块都借它裁（`chunkFor` → `prepareBlob(..., f.bitmap)`），
       * 本函数在 `finally` 里统一 close。关闭责任链：**谁 open 谁 close** ——
       * `rotateBlob`/`estimateTilt` 解的是它们自己的 blob（自解自关），与本图无关。
       * `decodes`（本任务解码次数）随回执上报，供真机核对"8 → 1"。 */
      const decBefore = decodeCount;
      const orig = await openSized(got.blob);
      baseBmp = orig.bitmap;
      /* 【2.0.16 分级】极小图（图标/角标）不走试转、整帧重采、倾斜估计：见 `TINY_EDGE` 头注。 */
      const tiny = Math.max(orig.w || 0, orig.h || 0) <= TINY_EDGE;
      const t1 = performance.now();
      /* PSM 只有 Tesseract 有（PP-OCR 是"检测给框 + 逐框识别"，没有这个旋钮） */
      const setPsm = async (psm) => {
        if (!worker) return;
        try {
          await worker.setParameters({
            tessedit_pageseg_mode: psm,
            user_defined_dpi: '300',
            preserve_interword_spaces: '1'
          });
        } catch (e) { /* 个别内核不支持某个参数：忽略，继续按默认跑 */ }
      };
      /* 【关键词在这里只用于**进度提示**】内容脚本那边的匹配可能带正则/大小写口径，
       * 这里的 `hits` 只服务"识别中 3/6，已命中 2 处"这句面板文案 —— 不是判定真源。
       * 【但它真的花钱】加密档重试的闸门就是这个数（`=== 0` 才从粗到细再跑）⇒
       * 判据口径必须与内容侧一致：**两侧都剔空白**（见 `countHits`，2.0.2.4 需求③）。 */
      const hitsOf = (lines) => countHits(lines, job.keyword);
      /* 【2.0.22.8 · P0-1】救援档的**总预算**：整帧重采 / 密排切带 / 试转 / 倾斜纠正过去各自独立触发、
       * 没有任何上限 —— 真机实测同一张 675×900 表格图 `decodes=5` 要 24–29 秒，而 `decodes=1`
       * 的同类只要 5–13 秒（成本由**扫描遍数**决定，不由图大小决定）。
       * 这里给"救援"单独记账（首遍不计入）：档数用完或超时就不再往下试，回执如实带 `scans.hit`。
       * 改法与数据见 docs/2026-12-13-性能稳定与占用-策划案.md §P0-1。 */
      /* `maxRescue` = 救援**档**数（一次 `scanFrame` 算一档，不是按块算）：默认 4 档正好覆盖
       * "首遍全空 ⇒ 整帧重采 1 + 三个方向试转 3"（倒置图必须三个方向都试过，见
       * tests/specs/ocr-long-image.test.js 的 r3 用例）；有字但零命中的图实际最多用
       * "切带 2–3 档 + 倾斜 1 档"，同样落在 4 档之内。 */
      const budget = { maxRescue: 4, deadline: t1 + 12000, used: 0, rescue: 0, hit: false, baseMs: 0 };
      function budgetOk(n) {
        const want = Math.max(1, n || 1);
        if (budget.rescue + want > budget.maxRescue) { budget.hit = true; return false; }
        const now = performance.now();
        if (now >= budget.deadline) { budget.hit = true; return false; }
        /* 【2.0.22.8 · P0-1 第二道闸】耗时预估：首遍自己就慢的图（675×900 表格图首遍 ~7 s），
         * 再救援一档只会把单张拖到 14–22 s。用首遍耗时当"这一档大概要多久"的估计，
         * 留 20% 余量 —— 慢图直接收手，快图（缩略图 / 密排小图首遍 1–2 s）照常救援。 */
        if (budget.baseMs && now + budget.baseMs * 0.8 > budget.deadline) { budget.hit = true; return false; }
        return true;
      }
      /* 【按「行」过滤 + 按位置排序（K66）】整张海报丢给引擎时，照片与装饰图形会产生大量垃圾"行"
       * （用户看到的 `Tory` / `rr i` / `Ve` 就是这些）。tesseract 每条行都带**置信度与坐标**，
       * 于是这里做三件事，把面板里的文本收拾成"人能读的样子"：
       *   ① 丢掉置信度过低（<55）或"一半以上不是字/数字/字母"的行；
       *   ② 按 y 坐标排序（切条是分块识别的，顺序本来就是乱的）；
       *   ③ 相邻且文字相同的行去重（切条之间是重叠的，同一行会被识别两次）。 */
      const linesFrom = (res, chunk, pre) => {
        const arr = (res && res.data && res.data.lines) || [];
        const out = [];
        const sc = (pre && pre.scale) || 1;
        const mg = (pre && pre.margin) || 0;
        for (const ln of arr) {
          const t = String((ln && ln.text) || '').replace(/\s+/g, ' ').trim();
          if (!t) continue;
          const bbox = (ln && ln.bbox) || {};
          /* 画布坐标（含白边、可能缩过）→ **原图坐标**：跨块的 y 才可比、去重才有效。
           * 旧代码把缩后坐标直接当原图坐标用，长图上"同一行"根本对不上（重叠去重因此形同虚设）。 */
          out.push({
            t: t, conf: (ln && ln.confidence) || 0,
            y: (chunk ? chunk.y : 0) + Math.round(((bbox.y0 || 0) - mg) / sc),
            x: (chunk ? chunk.x : 0) + Math.max(0, Math.round(((bbox.x0 || 0) - mg) / sc))
          });
        }
        return out;
      };
      /**
       * 识别**一块**：两种引擎在这里归一成同一种行结构 `{t, conf(0–100), y, x}`。
       * PSM 由调用方先设（只有 Tesseract 有那个旋钮）；这里只管把这一块的字节喂给当前引擎。
       */
      const recognizeChunk = async (pre, chunk) => {
        if (kind === ENGINE_PPOCR) {
          /* (a) 直接把**画布**交给引擎（PoC 就是这么喂的：`service.recognize(canvas)`）——
           * 省掉我们这边的 `convertToBlob` PNG 编码 + 引擎侧的再解码一次。
           * 【2.0.2.19 需求①】`strategy:'per-box'` + `minimumConfidence:0`：逐框识别（默认 per-line 会被
           * 边框大框带崩，丢整块文字，见 `linesFromPpocr` 头注），行归我们自己来做，置信度闸门也只留
           * `keepLine` 那一道（引擎那道用符号阈值 +0.3，会把本来就认对的行吞掉）。 */
          let r;
          try {
            r = await timeout(
              ppocrSvc.recognize(pre.canvas || pre.blob, {
                noCache: true, flatten: true, strategy: 'per-box', minimumConfidence: 0
              }),
              120000, '识别'
            );
          } catch (e) {
            /* 【2.0.32】timeout 只拒绝不取消底层 recognize：底层 ORT 还在跑时绝不能把这个会话
             * 交给下一个任务（并发 run 同一 wasm session 会卡死）。标记污染，本任务收口时退役重建。 */
            if (e && e.code === 'timeout') engineTainted = true;
            throw e;
          }
          return linesFromPpocr(r, chunk, pre);
        }
        let r;
        try {
          r = await timeout(worker.recognize(pre.blob), 60000, '识别');
        } catch (e) {
          if (e && e.code === 'timeout') engineTainted = true;
          throw e;
        }
        return linesFrom(r, chunk, pre);
      };
      /* 【2.0.4 需求③】非文字过滤口径搬到模块级 `keepLine`（`__khOcrPure.keepLine` 可测） */
      /* 最后一次 `tidy` 的跨块去重读数（进回执 `overlap`，additive） */
      let overlapStat = { merged: 0, near: 0, maxDy: null, maxDx: null };
      const tidy = (all, chunks) => {
        /* 【第 4 项】先跨块配对去重（重叠带内 + keyOf(t) 相等 + |Δx|≤16 + 一对一），
         * 【T22】再补一遍近失配对（错字导致逐字不等、但确实是同一物理行）；`near` 进回执 `overlap`。
         * 再 filter/sort；下面的 prev-only 18px 规则**保留当兜底**（它现在只管同块内那一道）。
         * 为什么合并必须在 sort 之前：`prev` 只比"上一个保留项"，同名两条一旦被别的行隔开就永远配不上。 */
        const mr = mergeOverlap(all, chunks);
        overlapStat = { merged: mr.merged, near: mr.near, maxDy: mr.maxDy, maxDx: mr.maxDx };
        /* 【2.0.6 需求①】去重之后再**按行重拼**：被切块切散的同一条物理行（左块「词：」、
         * 右块「值」）在这里并回一行 —— 否则 `text` 里就是上下两行，重要笔记跟着串行。 */
        const kept = stitchRows(mr.lines).filter(keepLine).sort((a, b) => (a.y - b.y) || (a.x - b.x));
        const out = [];
        for (const l of kept) {
          const prev = out[out.length - 1];
          /* 【T22 兜底修正】旧写法 `prev.t === l.t` 是**严格全等** ⇒ 「第171行12.00」与「第171行 12.00」
           * 只差一个空格就判不中。真机上那对是同一个物理行被相邻两块各读一次，但块 2 那条的 y
           * (4079) 落在重叠带下界(4080)外 1px ⇒ 第一遍的入池闸也收不到它，于是两行一路活到 text。
           * 这里改走 `keyOf`（去空白）归一化 + 非空守卫：空白差异不算内容差异（与第一遍同一口径），
           * 空行/纯空白不参与（否则会被吞掉）。18px 闸仍比常规行距(24px)小 ⇒ 不会跨物理行误吞。
           * 留哪条**与近失那遍同一口径：conf 高的胜**（真机就是靠这个选对原图写法：「第171行 12.00」
           * conf=100 胜出；只按 y 小保下来的那条 conf=99，会让真值逐字命中白掉 1）；conf 持平则保先出现的。 */
          if (prev && keyOf(l.t) !== '' && keyOf(prev.t) === keyOf(l.t) && Math.abs(prev.y - l.y) < 18 && spanXOverlap(prev, l)) {
            if (l.conf > prev.conf) out[out.length - 1] = l;
            continue;
          }
          out.push(l);
        }
        /* 【2.0.6.5 需求③】跨块拼行做完了才按横向空隙拆 run —— 并排多张纸各读各的。
         * 表格排版靠首段的 `cellsAll`，口径不变。 */
        /* 【2.0.16.6】行文本卫生放在**唯一出口**：`runJob` 的 text / lineList 全部来自这里，
         * 清洗一次，取值层（`ocrExtraRows`）与展示层拿到的就是同一份干净文本。 */
        return splitLinesRuns(out).map((l) => {
          if (!l || typeof l.t !== 'string') return l;
          const nt = cleanLineText(l.t);
          return nt === l.t ? l : Object.assign({}, l, { t: nt });
        });
      };
      /* ---- 帧（方向）与块：**全都按需惰性构造** —— 不试转，就一次多余的活都不干 ---- */
      const frames = new Map();        // deg -> {deg, blob, w, h, plan}
      const prepped = new Map();       // `${deg}:${块高}:${i}` -> prepareBlob 的结果

      /** 把整图转 deg 度（**只在试转真的发生时**才被调用） */
      async function rotateBlob(blob, w, h, deg) {
        const bmp = await openBitmap(blob);
        /* 【任意角度（S3-① 小角度纠偏要用）】外接矩形按 |cos|/|sin| 算；
         * 90 的整数倍自动退化成原来的 `swap ? h : w`。 */
        const rad = (deg * Math.PI) / 180;
        const cw = Math.ceil(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)));
        const ch = Math.ceil(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)));
        const cv = new OffscreenCanvas(Math.max(1, cw), Math.max(1, ch));
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.translate(cv.width / 2, cv.height / 2);
        ctx.rotate((deg * Math.PI) / 180);
        ctx.drawImage(bmp, -w / 2, -h / 2);
        bmp.close();
        return { blob: await cv.convertToBlob({ type: 'image/png' }), w: cv.width, h: cv.height };
      }

      /** 把图按 deg 倾斜后**逐行求暗像素和**，返回行间方差（越"成行"越大）。O(w·h) */
      function rowVarOf(g, w, h, deg) {
        const t = Math.tan((deg * Math.PI) / 180);
        const sums = new Float64Array(h);
        for (let y = 0; y < h; y++) {
          let s = 0;
          for (let x = 0; x < w; x++) {
            const yy = (y + (x - w / 2) * t) | 0;
            if (yy >= 0 && yy < h) s += 255 - g[yy * w + x];
          }
          sums[y] = s;
        }
        let m = 0;
        for (let y = 0; y < h; y++) m += sums[y];
        m /= h;
        let v = 0;
        for (let y = 0; y < h; y++) { const q = sums[y] - m; v += q * q; }
        return v / h;
      }

      /**
       * 估小角度倾斜（S3-①）。整图缩到 ≤360px 宽，对 `TILT_CANDIDATES + 0°` 各算一次行投影方差。
       * 只在**需要试转**时才被调用（正常图零成本）。两道闸：
       *   ① 结构闸：0° 的方差太低（整幅没有"成行的字"，例如图是躺倒的）⇒ 直接弃权，交给试转；
       *   ② 相对闸：候选要明显优于 0°（≥8%），由纯函数 `pickTilt` 判。
       */
      /* 【T51】参数是**调用方已解好的整图位图**（借用）：本函数不解码、也不 close —— 原来它自己
       * `createImageBitmap(got.blob)` 又解了一遍同一张图（这份像素早就有了）。 */
      async function estimateTilt(bmp) {
        const sc = Math.min(1, 360 / bmp.width);
        const w = Math.max(32, Math.round(bmp.width * sc));
        const h = Math.max(32, Math.round(bmp.height * sc));
        const cv = new OffscreenCanvas(w, h);
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bmp, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        const g = new Uint8Array(w * h);
        for (let i = 0, p = 0; i < d.length; i += 4, p++) g[p] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
        const vars = [0].concat(TILT_CANDIDATES).map((deg) => ({ deg: deg, v: rowVarOf(g, w, h, deg) }));
        let zero = 0;
        for (const v of vars) if (v.deg === 0) zero = v.v;
        if (zero < 0.02 * h * 255 * 255) return 0;      // 结构闸
        return pickTilt(vars);
      }

      async function frameFor(deg) {
        const k = String(deg);
        if (frames.has(k)) return frames.get(k);
        let f;
        if (!deg) {
          /* 首帧直接用**原图 blob**（不先整图预处理）—— 每一块自己裁自己缩，块内 1:1。
           * 【T51】顺手把那张**已经解好的整图 bitmap** 挂上来：同一帧的所有块共用它，
           * 不再每块解一次同一张图（`chunkFor` 把它当 `borrowed` 传给 `prepareBlob`）。 */
          f = { deg: 0, blob: got.blob, w: orig.w, h: orig.h, bitmap: baseBmp };
        } else {
          const r = await rotateBlob(got.blob, orig.w, orig.h, deg);
          f = { deg: deg, blob: r.blob, w: r.w, h: r.h };
        }
        f.plan = planChunks(f.w, f.h);
        frames.set(k, f);
        return f;
      }

      /**
       * 取"某帧第 i 块"的识别输入：**裁剪与缩放一趟做完**（不落中间 PNG），
       * 块高 ≤1600 时 scale 由 `scaleFor` 判成 1 ⇒ 原图 1:1。
       * 缓存按 `${deg}:${i}` 存 —— 被采用的那一帧已经识别过的块，不会再为了"重头跑一遍"烧第二次。
       */
      async function chunkFor(f, i, k) {
        const kk = k && k !== 1 ? k : 1;
        /* 缓存键要带**块高**：密排切带用的是另一套 `chunks`（`bandPlan`），
         * 若仍按 `deg:i` 存，`bandPlan` 的第 0 块会撞上整图那次的第 0 块、喂错图。 */
        const key = f.deg + ':' + f.plan.chunkH + ':' + i + (kk !== 1 ? '@' + kk : '');
        if (prepped.has(key)) return prepped.get(key);
        const c = f.plan.chunks[i];
        /* 【质量优先：主引擎**也**走完整预处理】S2-d 实测"跳过预处理（灰度+2%–98% 拉伸+深底反色）"
         * 只省 23ms（3%），而用户 2026-10-06 明确裁决**质量优先**（尤其艺术字/低对比度图不能认不出）
         * ⇒ 这里不传 `raw`，两条引擎同一套预处理。`prepareBlob` 的 `raw` 开关保留着，
         * 仅供真机上做"同图 A/B 对照"（省 23ms 换来什么代价，要有实测才敢开）。 */
        /* `kk>1` = **密排放大**（S3-②）：同一块按 kk 倍重采一次；不传就照 `scaleFor` 的常规判断。
         * 显式给 `scale` 会覆盖 prepareBlob 内部的 scaleFor ⇒ 几何换算（`pre.scale`）照样自洽。
         * 【2.0.4 需求③】取**较大者**而不是相乘：小图那条路 `scaleFor` 已经给到 2，再乘 3 就是 6×
         * （395×700 ⇒ 2370×4200 画布、40MB 像素），既慢又没好处 —— 救的是"绝对行高"，取大的那个就够。 */
        const baseScale = scaleFor(c.w, c.h);
        const wantScale = kk !== 1 ? Math.max(baseScale, kk) : 0;
        const pre = await prepareBlob(f.blob, Object.assign(
          { sx: c.x, sy: c.y, sw: c.w, sh: c.h },
          wantScale ? { scale: wantScale } : null,
          /* ppocr 吃画布 ⇒ 别产出没人读的 PNG（tesseract 仍需 blob） */
          kind === ENGINE_PPOCR ? { noBlob: true } : null
        ), f.bitmap);   // 【T51】deg 0 的块借整图那张 bitmap（试转出来的帧没有 ⇒ undefined ⇒ 自己解）
        prepped.set(key, pre);
        return pre;
      }

      /**
       * 识别一帧（整图的一个方向）：逐块裁 + 预处理 + 识别。
       *
       * **PSM 6「统一文本块」而不是过去的 PSM 11「稀疏文本」**：块内 1:1 之后，每块就是版式规整的
       * 一段正文，6 才是对的假设（11 是为"文字散落各处"设计的，用在整块正文上会把表格读成垃圾）。
       * 同时**废止**了旧的"整图 conf<70 ⇒ 换 PSM 11 再跑一遍"——那是对**同一张不旋转的图**重跑，
       * 长图/转 180° 那种图白烧一倍时间，还是认不出来（D-14.3 明确删除）。
       * 每块识别完回一次 progress，面板才能说"识别中 3/6，已命中 2 处"。
       */
      async function scanFrame(deg, tell, k, plan, rescue) {
        const f0 = await frameFor(deg);
        /* `plan` = 换一套切块计划再扫这一帧（S3-⑥ 密排切带用 `bandPlan`）。
         * **不改进缓存里的帧**（`frames` 复用同一对象），否则切带那次会把整图计划顶掉。 */
        const f = plan ? Object.assign({}, f0, { plan: plan }) : f0;
        const chunks = f.plan.chunks;
        const lines = [];
        const empties = [];
        let rawLines = 0, confSum = 0, keptN = 0, passes = 0, psm = PSM_BLOCK, pre0 = null;
        /* 【2.0.14 需求一】PSM 去抖：同一帧里各块从没变过 PSM，逐块重设一遍是白花的 IPC。 */
        let psmSet = null;
        for (let i = 0; i < chunks.length; i++) {
          throwIfAborted();                 // 每块之前：取消后剩下的块不再识别
          const pre = await chunkFor(f, i, k);
          if (i === 0) { pre0 = pre; psm = (chunks.length === 1 && pre.singleLine) ? PSM_SINGLE : PSM_BLOCK; }
          if (psmSet !== psm) { await setPsm(psm); psmSet = psm; }
          const raw = await recognizeChunk(pre, chunks[i]);
          throwIfAborted();              // 识别返回的第一时间：旧页结果到此为止，不再积累/进入下一块
          passes += 1;
          rawLines += raw.length;
          const kept = raw.filter(keepLine);
          keptN += kept.length;
          for (const l of kept) confSum += l.conf;
          /* 【第 4 项】逐行挂块号 `ci`（只增字段，行结构 = `{t, conf, y, x, ci}`）：
           * 跨块去重要知道"这两条来自哪一块"，否则 y 差小也认不出是重叠带里的同一行。 */
          lines.push.apply(lines, raw.map((l) => Object.assign({ ci: i }, l)));
          if (!raw.length && k !== DENSE_RESCALE && chunks.length > 1) empties.push(i);
          if (tell) {
            emitProgress({
              phase: 'band', requestId: job.requestId,
              index: i + 1, total: chunks.length, hits: hitsOf(kept)
            });
          }
        }
        /* 【2.0.6 需求②：长图整块丢字】`DENSE_RESCALE` 只在**整帧一个字都没读到**时才触发；长图有十几块，
         * 只要别的块读到字，某一块读空就再也没人管它 —— 那一块的内容永久消失（回执仍说"识别成功"）。
         * 但"读空"多半是**真的白**（分节之间的空白带），逐块无脑重采会把长图成本翻倍。所以只在拿到
         * **旁证**时才补：别的块有一行的坐标落进这一块的范围内 ⇒ 这块本来就该有字 ⇒ 放大重采它。
         * 每帧最多补 `MAX_EMPTY_RETRY` 块（够救"个别块失手"，不会把整帧重跑一遍）。 */
        if (empties.length) {
          let tried = 0;
          for (const i of empties) {
            if (tried >= MAX_EMPTY_RETRY) break;
            const c = chunks[i] || {};
            const axis = c.axis === 'x' ? 'x' : 'y';
            const lo = Number(c[axis]) || 0;
            const hi = lo + (Number(axis === 'x' ? c.w : c.h) || 0);
            const bear = lines.some((l) => {
              if (l.ci === i) return false;
              const v = Number(l[axis]);
              return isFinite(v) && v >= lo && v <= hi;
            });
            if (!bear) continue;                       // 这一块本来就空 ⇒ 不重采
            if (!budgetOk(1)) break;                      // 【2.0.22.8】旁证重采也算救援档
            tried += 1;
            try {
              throwIfAborted();
              const again = await chunkFor(f, i, DENSE_RESCALE);
              const raw2 = await recognizeChunk(again, chunks[i]);
              throwIfAborted();
              passes += 1;
              if (!raw2.length) continue;
              rawLines += raw2.length;
              const kept2 = raw2.filter(keepLine);
              keptN += kept2.length;
              for (const l of kept2) confSum += l.conf;
              lines.push.apply(lines, raw2.map((l) => Object.assign({ ci: i }, l)));
            } catch (e) { /* 重采失败就用首遍结果，不拖垮整帧 */ }
          }
        }
        /* 【2.0.22.8 · P0-1】预算记账：`used` 记本帧真正的识别次数（含块级旁证重采，供回执展示）；
         * `rescue` 记**救援档数**（一次调用算一档，不按块算 —— 否则 5 条横带一档就把预算吃光，
         * 而它跟"多扫了一遍整图"不是一个量级的钱）。首遍不计入 rescue。 */
        budget.used += passes;
        if (rescue) budget.rescue += 1;
        /* 首遍耗时（救援档的耗时估计基准；只记第一次） */
        if (!rescue && !budget.baseMs) budget.baseMs = Math.round(performance.now() - t1);
        return {
          deg: deg, lines: lines, plan: f.plan, passes: passes, psm: psm, pre0: pre0,
          stat: {
            conf: keptN ? Math.round(confSum / keptN) : 0,
            lines: keptN, rawLines: rawLines,
            text: lines.filter(keepLine).map((l) => l.t).join('\n')
          }
        };
      }

      /* ---- 首遍 0°（逐块报进度）+ 方向判决（D-14.3）---- */
      let base = await scanFrame(0, true);
      let orientation = {
        deg: 0, adopted: false, suspicious: false, tried: 0,
        candidates: [{ deg: 0, lines: base.stat.lines, conf: base.stat.conf }]
      };
      let chosen = base;
      /* 【S3-② 密排放大】诊断结论（`_e2e/probe-s3-dense-diag.js`，真机）：900×600 / 24 行 / 20px 的
       * 密排图，**检测阶段只出 6 个框、首遍 conf 0**；把同一份内容按 2× 分辨率画（40px/行）则
       * conf 98、文本基本正确 ⇒ 瓶颈是"每行在像素上的**绝对高度**"，不是版式、也不是模型容量。
       * 所以：**首遍一个字都没读到**时，把同一帧按 `DENSE_RESCALE` 倍重采再扫一遍；只有行数更多才采用
       * （与试转/纠偏同一个"严格更优"法则）⇒ 正常图零成本（`lines===0` 时才发生）。
       * 【S3-⑤】倍数由 2 提到 3：109 上 2× 救不回密排页（`probe-s3-dense-diag.js`：1× 0 框、
       * 2× 重采仍 0 行、清晰 2× 重画 9/24 行且关键词那行靠运气丢了）。3 是"顶到 det 1920 上限"的
       * 最小倍数（详见 `DENSE_RESCALE` 处推导）。 */
      /* 【票 #53】两件事别混用一个名字：
       *   ① `denseRescaled` = 空帧整帧放大重采 —— **与关键词无关**，换任何词都受益 ⇒ 可以给缓存放行；
       *   ② `denseBanded`   = 密排切带 —— 触发条件是"**当前关键词**零命中"，是给这个词挑的档 ⇒ 不给别的词放行。 */
      let denseRescaled = false;
      let denseBanded = false;
      if (base.stat.lines === 0 && !tiny && budgetOk(1)) {
        throwIfAborted();                   // 整帧放大重采 = 再扫一遍整张图，先看还要不要
        denseRescaled = true;
        try {
          const s2 = await scanFrame(0, false, DENSE_RESCALE, null, true);
          if (picksBetter(s2.stat, base.stat, hitsOf(s2.lines), hitsOf(base.lines))) { base = s2; chosen = s2; }
        } catch (e) { /* 放大失败就用原结果，不许拖垮首遍 */ }
      }
      /* 【S3-⑥ 密排切带（E 方案）】触发条件**故意很窄**，只覆盖实测到的那个形状：
       * "引擎读到了一些行、却一个字都没命中"（109 密排页＝4–5 行、conf 95、关键词全丢 —— 注意
       * conf 高**不能**当"读全了"的证据，`isCredible` 在这里救不了场）。再加两道闸：
       *   · `orig.h ≥ 400`：值格那种矮图（320×60）没必要切；
       *   · `usedChunks === 1 && !truncated`：**这一帧本来就是整块喂进去的**。长图已经按 1600 切块，
       *     再叠一层横带只会把块变大（4800 → 8000），越切越糟；而正常图（行都读到了）也不会
       *     进这个分支 ⇒ 代价只落在"小图密排读不动"这一类上。
       * 采用仍走 `picksBetter`（关键词命中优先）⇒ 154 那边 B 已经命中、根本不进这里，零回归。
       * 档位从粗到细（`denseBandPlans`）：**一旦命中关键词就停**（粗档能成只花粗档的钱；
       * 109 那张常规字重图要第 2 档（5 条）才命中，粗体那张第 1 档（3 条）就成）。 */
      if (orig.h >= 400 && base.stat.lines > 0 && hitsOf(base.lines) === 0
          && base.plan.coverage.usedChunks === 1 && !base.plan.coverage.truncated
          /* 【2.0.14 需求一】首遍已经把整页读得很密 ⇒ 切带只是白烧。见 layoutCovered 头注。 */
          && !layoutCovered(orig, base.lines)) {
        throwIfAborted();
        denseBanded = true;
        for (const plan of denseBandPlans(orig.w, orig.h)) {
          if (hitsOf(base.lines) > 0) break;              // 上一档已经命中 ⇒ 不再加密
          if (!budgetOk(1)) break;                        // 【2.0.22.8】预算用尽 ⇒ 不再加密
          try {
            const s3 = await scanFrame(0, false, 1, plan, true);
            if (picksBetter(s3.stat, base.stat, hitsOf(s3.lines), hitsOf(base.lines))) { base = s3; chosen = s3; }
          } catch (e) { /* 切带失败就用原结果 */ }
        }
      }
      /* 【2.0.12.10 试过又撤掉的一条】"一个检测框都没有就不试转"：看起来只省空图，实际上
       * **倒置/横排截图首遍常常就是 0 框**（S1-c 不变量 4 的用例正是这样），撤掉这条才不伤识别度。 */
      /* ⚠ 必须在 2× 重采**之后**再算：重采可能把 base 换掉（否则会在"已读空的旧 stat"上判试转）。 */
      const baseNeeds = needsRotation(base.stat);
      /* 【S3-① 补口（第二版，实测修正）】第一版用"行召回偏低"当预兆（`needsTiltProbe`）——**判不出来**：
       * 2° 那张检测到 7/8 行、conf 95，"保留 < 检测×0.8"不成立，纠偏依旧没跑（实测 7/12 不变）。
       * 结论：倾斜**没有**可靠的廉价预兆，那就**每次都估一次** —— 估计本身只要几毫秒（缩到 360px 宽
       * 的行投影），真正贵的"多扫一帧"只在估到非零角度时才发生；而且是否采用仍由 `judgeOrientation`
       * 的"严格更优"把关 ⇒ 摆在正处的图只多花 ~15ms，质量零风险（22 例实测 21 例逐字不变）。 */
      {
        const scans = { 0: base };
        const cands = orientation.candidates;
        if (baseNeeds && !tiny) {
          throwIfAborted();                             // 试转是最贵的一档：取消后一遍都不跑
          const tries = rotationsFor(base.stat);          // 首遍全空 ⇒ 3 遍，否则 2 遍
          for (let i = 0; i < tries; i++) {
            const deg = ROT_ORDER[i];
            if (!budgetOk(1)) break;                      // 【2.0.22.8】试转是单遍最贵的一档
            let s = null;
            try { s = await scanFrame(deg, false, undefined, null, true); } catch (e) { s = null; }   // 试转失败不拖垮首遍结果
            orientation.tried += 1;
            if (!s) continue;
            scans[deg] = s;
            cands.push({ deg: deg, lines: s.stat.lines, conf: s.stat.conf });
          }
        }
        /* 【S3-① 小角度纠偏】90/180/270 那三遍对"整幅歪 2–8°"的图是白跑（真机实测：歪 5° ⇒
         * conf 0、行 0/12、关键词全丢，而歪 2° 还有 58%）。这里**在既有判决之下**再加候选：
         * 估出倾斜角，按 ±角 各转一帧去识别（符号约定不靠推导、靠实测 —— 两个都试），
         * 采用与否仍由 `judgeOrientation`（保留行更多者胜、同数 conf 高 ≥1 分者胜）决定
         * ⇒ **对本来正常的图零副作用**。只在 `needsRotation` 已成立时才走这段，正常图不花这个钱。 */
        /* 【2.0.16 分级】倾斜那两遍整帧重扫只在"真需要"时才跑（每遍在 700×900 上约 3 s）：
         *   · 极小图 ⇒ 不跑（同上）；
         *   · 首遍已经命中关键词 ⇒ 不跑：结果里已经有要的词，再花 6 s 换几行旁文不值；
         *   · 其余（试转档成立 / 一字未命中）⇒ 照跑。
         * 倾斜**估计**本身只要十几毫秒，照估不误，`orientation.tilt` 仍如实上报（观测值，不影响采用）。 */
        const tiltWorth = !tiny && (baseNeeds || hitsOf(base.lines) === 0);
        let tiltDeg = 0;
        try {
          /* 【T51】借 `baseBmp`（已解的整图）来估斜 —— 这里原本又解了一次**同一张图**：
           * 长图一趟变成"量尺寸 1 次 + 逐块 7 次 + 估斜 1 次"共 9 次解码。借来的位图由
           * `runJob` 统一 close，`estimateTilt` 不碰它的生命周期。 */
          const est = await estimateTilt(baseBmp);
          tiltDeg = est;
          if (est && tiltWorth) {
            for (const d2 of [est, -est]) {
              if (!budgetOk(1)) break;                    // 【2.0.22.8】纠正那两遍同样受预算约束
              const s2 = await scanFrame(d2, false, undefined, null, true);
              orientation.tried += 1;
              if (s2) { scans[d2] = s2; cands.push({ deg: d2, lines: s2.stat.lines, conf: s2.stat.conf }); }
            }
          }
        } catch (e) { /* 估不出来就算了，不许拖垮首遍结果 */ }
        const verdict = judgeOrientation(cands);
        /* 【S3-③ 采用闸】"行数更多"之外还要求候选**可信**（conf ≥ 85，见 `isCredible`）。
         * 被否掉时不采用 ⇒ `chosen` 仍是首遍（哪怕它是空的），并标 `suspicious`
         * ⇒ D-14.5 的告知字段会如实说"方向可能不正/没读到"，而不是把乱码当结果喂给面板。 */
        const win = verdict.adopted && scans[verdict.deg] ? scans[verdict.deg] : null;
        /* 【S3-③ 采用闸（第二版：看本功能自己的真值）】第一版只卡 conf ≥85 —— **误伤真阳性**：
         * 22 例复跑时 `rot270` 那次的采用候选 conf 落在 80 被拦掉，关键词从"命中"变"漏"
         * （而那是真的认出来了：倒置图那行确实读对）。所以闸门改成：
         *   · 候选里**含关键词** ⇒ 一律放行（垃圾文本恰好含"一对一/供应商"的概率极低）；
         *   · 只有"低置信 **且** 一个字都没配上"才拦 —— 那正是密排图那次 5 行全乱码的情形。 */
        const winHits = win ? hitsOf(win.lines) : 0;
        const reject = !!(win && win.stat.lines > 0 && winHits === 0 && !isCredible(win.stat));
        orientation = {
          deg: reject ? 0 : verdict.deg,
          adopted: reject ? false : verdict.adopted,
          suspicious: reject ? true : verdict.suspicious,
          tried: orientation.tried, candidates: verdict.candidates,
          /* 估到的小角度倾斜（0 = 没估/弃权）。只作**观测**用：真正被采用的是 `deg`。 */
          tilt: tiltDeg,
          rejected: reject ? ('low-conf ' + win.stat.conf) : ''
        };
        if (!reject && win) chosen = win;
      }

      const finalLines = tidy(chosen.lines, chosen.plan.chunks);
      const text = finalLines.map((l) => l.t).join('\n');
      const cov = chosen.plan.coverage;
      /* 告知字段（不变量 1/2，D-14.5）：`null` = 唯一允许静默"未命中"的情形 */
      const notice = noticeOf({
        lines: finalLines.length, rawLines: chosen.stat.rawLines,
        conf: chosen.stat.conf, truncated: cov.truncated, suspicious: orientation.suspicious
      });
      /* 【2.0.22.8 · P0-3】把本任务的解码数与识别耗时记到引擎账上（`drain` 据此重建）。 */
      if (kind === ENGINE_PPOCR) {
        ppocrLoad.decodes += (decodeCount - decBefore);
        ppocrLoad.ms += Math.round(performance.now() - t1);
        ppocrLoad.jobs += 1;
      }
      const payload = {
        ok: true,
        /* 【不变量 6】回执必须带**实际**用了哪个引擎 + 回落原因（`engineReason` 空 = 没回落）。
         * 这两个字段是"用户能不能知道自己被降级了"的唯一依据，background 原样透传。 */
        engine: kind,
        engineReason: engineReason,
        text: text,
        confidence: chosen.stat.conf,
        langs: langs,
        w: orig.w, h: orig.h,
        scaled: !!(chosen.pre0 && chosen.pre0.scaled),
        psm: chosen.psm, passes: chosen.passes,
        /* 【2.0.22.8 · P0-1】预算读数：`used` = 本任务总扫描遍数（含首遍），`rescue` = 救援档用掉多少，
         * `hit` = 是否因档数 / 12 s 超时提前收手（true 时结果可能比"全都试一遍"少几行，如实上报）。 */
        scans: { used: budget.used, rescue: budget.rescue, max: budget.maxRescue, hit: budget.hit, baseMs: budget.baseMs },
        pre: (chosen.pre0 && chosen.pre0.pre) || {},
        bands: cov.usedChunks,
        /* 【第 4 项】跨块去重读数（additive）：合并了几条、配对的 |Δy|/|Δx| 上界各是多少。
         * `maxDx` 是 `OVERLAP_MATCH_X`（16）能不能再收的依据，必须如实给。 */
        overlap: overlapStat,
        lines: finalLines.length, rawLines: chosen.stat.rawLines,
        /* 【2.0.2.19 需求②⑤】结构化行（含每行的**单元格**坐标）—— 面板要把表格/左右双栏的 OCR
         * 全文摆成表格式，光有 `text` 是做不到的（空格分不清"表格分隔"还是"词间空格"）。
         * 只带渲染要用的四个字段；`conf` 面板已有整篇的，不必逐行再抄一遍。 */
        lineList: finalLines.map((l) => ({
          t: l.t, y: l.y, x: l.x,
          /* 【本轮修】`y2` 必须带过去：面板的表格排版（`img-ocr.js` 的 `layout`）用行高决定
           * "同一格里的两段文字要不要空格"，高/低限是 `max(2, 行高×0.6)`。少了 `y2`，
           * 行高恒为 0 ⇒ 限值退化到 2px ⇒ 「华为」+「技术有限公司」（间隙 8px，同一格）
           * 被写成「华为 技术有限公司」，脏空格跟着进重要笔记。 */
          y2: l.y2,
          cells: (l.cells || []).map((c) => ({ t: c.t, x: c.x, x2: c.x2 })),
          /* 【2.0.6.5 需求③】被拆开的行：首段带整行原始单元格（表格排版照旧），其余段只在 `run` 上留序号 */
          run: Number(l.run) || 0,
          cellsAll: Array.isArray(l.cellsAll) ? l.cellsAll.map((c) => ({ t: c.t, x: c.x, x2: c.x2 })) : undefined
        })),
        notice: notice, coverage: cov, orientation: orientation,
        /* 【T51】本任务的整图解码次数（长图 7 块原本 = 1 次量尺寸 + 7 次逐块 = 8）。 */
        decodes: decodeCount - decBefore,
        queueMs: Math.round(t1 - t0), ocrMs: Math.round(performance.now() - t1),
        totalMs: Math.round(performance.now() - t0),
        /* 【2.0.22.9 · P2-1】页面主线程那次 canvas 编码的耗时与体积（0/0 = 不是 blob 图路径）。 */
        encodeMs: Number(job.encodeMs) || 0, encodeBytes: Number(job.encodeBytes) || 0
      };
      /* 【2.0.2.4 需求②】成完之后才进缓存：失败的结果不缓存（否则一次网络抖动会被记住）。
       * `cached` 字段只在命中那笔加，缓存里的这份保持"原始识别"的样子。
       * 连同 `lines`/`denseRescaled`/`denseBanded` 一起存：`lines` 判"本词命中不命中"，
       * 后两个分别记"整帧放大重采跑过"（可给换词放行）与"密排切带跑过"（只作诊断，票据 #53）。 */
      /* 【2.0.27 · 占用】不再另存一份 finalLines：payload.lineList 已是同一批行，另存一份
       * 会把每条结果的文本/单元格对象图复制一倍；命中复用改从 payload.lineList 计数。 */
      resultCachePut(cacheKey, {
        payload: payload, denseRescaled: denseRescaled, denseBanded: denseBanded,
        /* 零命中且没被截断 ⇒ 该试的都试过了，换词可以白拿（见命中处注释）。 */
        exhaustedAll: countHits(finalLines, job.keyword) === 0 && !payload.truncated
      });
      reply(payload);
    } catch (err) {
      reply({
        ok: false, code: (err && err.code) || 'ocr-failed',
        error: String((err && err.message) || err),
        engine: kind || null, engineReason: engineReason || ''
      });
    } finally {
      /* 【T51】整图 bitmap 的**唯一 close 点**：正常回执、异常、引擎回落、提前 return 全都会经过这里。
       * 放到 `prepareBlob` 里关就成了"第一块识别完、其余块全炸"（那张图已经不存在了）。 */
      if (baseBmp) {
        try { baseBmp.close(); } catch (e) { /* 已关/已失效：忽略 */ }
        baseBmp = null;
      }
      if (currentJob === job) currentJob = null;
      ABORTED.delete(job.requestId);
    }
  }

  /* ---------------- pdf：抽正文文字（2.0.6.5 需求②） ----------------
   * 为什么不渲染 PDF：用户口径是「无需展示 pdf 源文件，只需要 pdf 占位」；而且 Chrome 内置 PDF
   * 阅读器是 `<embed>` 里的插件内容，内容脚本**读不到**它的文字（也拿不到它的选中文本）⇒
   * 要判命中只能自己把字节取下来解。浏览器自带的 pdf.js 不在扩展里（vendor 里没有），
   * 于是用 `offscreen/pdf-text.js` 这个最小抽取器（纯 Flate + 内容流 + ToUnicode，无依赖）。
   *
   * 为什么在 offscreen 而不是内容脚本：内容脚本的 `fetch` 受**页面** CORS 约束，跨源 PDF 直接
   * 被裁；offscreen 是扩展页，配了 `host_permissions: <all_urls>` 就能直取。
   * 【不进 OCR 队列】PDF 不跑引擎、不占识别额度，但解析是同步重活 ⇒ 串一条链，避免十个
   * PDF 一起 inflate 把文档线程卡死。 */
  const PDF_MAX_BYTES = 40 * 1024 * 1024;     // 再大就内存与超时都扛不住（回可读错误，不硬撑）
  const PDF_MAX_CHARS = 200000;               // 回执要塞进消息通道和面板，太长会拖垮两边
  const PDF_FETCH_MS = 20000;                 // 一份 PDF 取不回来就别让用户等超时看门狗（120s）
  /* 【2.0.19.28 · 用户 m14106】解析挪进 worker 之后主线程不再被同步解析占住：
   * · PDF_PARSE_MS = 单份解析上限，到点 terminate()，队列继续处理下一份（一份畸形 PDF 不再拖死后面）；
   * · PDF_BEAT_MS = 解析期间心跳，后台据此续命 —— 排队时间不再被算成超时。 */
  const PDF_PARSE_MS = 90000;
  const PDF_BEAT_MS = 5000;
  /* 【2.0.32】扫描件 PDF 回退：本地打包的 pdf.js 把每页渲染成位图，再交给现有 OCR 引擎。
   * 只在文字层为空（image-only / no-text / unmapped 等）时触发；文本型 PDF 的解析口径与性能不动。
   * 全程在本机 offscreen 文档里完成，不把 PDF 字节或识别文本发到扩展以外。 */
  const PDFJS_DIR = 'vendor/pdfjs/';
  const PDF_OCR_MAX_PAGES = 20;             // 只识别前 20 页，避免长扫描件长期占住串行链
  const PDF_OCR_TARGET_EDGE = 2000;         // 渲染出的页面最长边（像素）
  const PDF_OCR_MIN_SCALE = 1.5;
  const PDF_OCR_MAX_SCALE = 2.5;
  const PDF_OCR_ENGINE_MS = 120000;         // 单页识别上限（主引擎）
  const PDF_OCR_TESS_MS = 60000;            // 单页识别上限（兼容引擎）
  let pdfChain = Promise.resolve();
  let pdfWorkerSeq = 0;
  /* PDF 显式串行队列：入队即回执，最终结果单独投递。取消时排队项直接摘除，运行项
   * abort fetch / terminate 解析 Worker，立刻轮到下一份；不再让旧页 PDF 占住串行槽。 */
  const pdfQueue = [];
  let pdfDraining = false;
  let pdfCurrent = null;
  function pdfCancelledErr() { return pdfErr('cancelled', '识别已取消（页面已离开）'); }

  function enqueuePdf(msg) {
    const entry = {
      msg: msg, cancelled: false, abortFetch: null, abortParse: null, at: Date.now(),
      requestId: (msg && msg.requestId) || '', tabId: msg ? msg.tabId : undefined,
      pageId: (msg && msg.pageId) ? String(msg.pageId) : ''
    };
    /* 【2.0.32】PDF 串行队列一律 FIFO：证书优先只服务图片任务。扫描件回退要渲染 + OCR、可能跑很久，
     * 让证书 PDF 插队（unshift）会把其余 PDF 全部饿到后台看门狗超时（2026-12-31 用户反馈）。 */
    pdfQueue.push(entry);
    drainPdf();
    return entry;
  }

  function postPdfSettled(entry, payload) {
    post(Object.assign({ requestId: entry.requestId, tabId: entry.tabId, ms: Date.now() - entry.at }, payload));
  }

  function failPdfEntry(entry, err) {
    const e = err || pdfCancelledErr();
    postPdfSettled(entry, {
      ok: false, code: (e && e.code) || 'pdf-extract-failed',
      error: String((e && e.message) || e)
    });
  }

  /** 在跑的这份：中止正在等待的 fetch 或正在计算的解析 Worker，让它立刻以 cancelled 收口。 */
  function dropRunningPdf(entry) {
    if (!entry || entry.cancelled) return false;
    entry.cancelled = true;
    try { if (entry.abortFetch) entry.abortFetch(); } catch (e) { /* ignore */ }
    try { if (entry.abortParse) entry.abortParse(); } catch (e) { /* ignore */ }
    return true;
  }

  function cancelPdfForTab(tabId, pageId) {
    const pid = pageId ? String(pageId) : '';
    const ofPage = (e) => !pid || !e.pageId || e.pageId === pid;
    let n = 0;
    for (let i = pdfQueue.length - 1; i >= 0; i--) {
      const e = pdfQueue[i];
      if (e.tabId === tabId && ofPage(e)) {
        pdfQueue.splice(i, 1);
        e.cancelled = true;
        n += 1;
        failPdfEntry(e, pdfCancelledErr());
      }
    }
    if (pdfCurrent && pdfCurrent.tabId === tabId && ofPage(pdfCurrent)) {
      if (dropRunningPdf(pdfCurrent)) n += 1;
    }
    return n;
  }

  function cancelPdfForRequest(requestId) {
    let n = 0;
    for (let i = pdfQueue.length - 1; i >= 0; i--) {
      if (pdfQueue[i].requestId === requestId) {
        const e = pdfQueue.splice(i, 1)[0];
        e.cancelled = true;
        n += 1;
        failPdfEntry(e, pdfCancelledErr());
      }
    }
    if (pdfCurrent && pdfCurrent.requestId === requestId) {
      if (dropRunningPdf(pdfCurrent)) n += 1;
    }
    return n;
  }

  function drainPdf() {
    if (pdfDraining) return;
    pdfDraining = true;
    const run = (async function () {
      try {
        while (pdfQueue.length) {
          const entry = pdfQueue.shift();
          pdfCurrent = entry;
          try {
            const out = await extractPdf(entry.msg, entry);
            if (entry.cancelled) failPdfEntry(entry, pdfCancelledErr());
            else postPdfSettled(entry, Object.assign({ ok: true }, out));
          } catch (e) {
            failPdfEntry(entry, entry.cancelled ? pdfCancelledErr() : e);
          } finally {
            entry.abortFetch = null;
            entry.abortParse = null;
            if (pdfCurrent === entry) pdfCurrent = null;
          }
        }
      } finally {
        pdfDraining = false;
      }
    })();
    pdfChain = run.then(function () {}, function () {});
  }

  function pdfErr(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  /**
   * 【2.0.19.28】把同步解析放进 worker，并给它一个硬上限。
   * 到点无论 worker 卡在哪个对象上都直接 terminate —— 主线程与 `pdfChain` 照常往下走，
   * 后面的 PDF 不会因为前面一份畸形文件而永远「未抽取到」。
   * @param {ArrayBuffer} buf 已经取回来的字节
   * @param {string} [requestId] 只用于发进度（后台按它续命）
   */
  function pdfParseInWorker(buf, requestId, entry) {
    return new Promise(function (resolve, reject) {
      let w = null;
      let timer = null;
      let beat = null;
      let settled = false;
      let abortParse = null;
      const rid = requestId || '';
      const done = function (fn, arg) {
        if (settled) return;
        settled = true;
        if (entry && entry.abortParse === abortParse) entry.abortParse = null;
        if (timer) { clearTimeout(timer); timer = null; }
        if (beat) { clearInterval(beat); beat = null; }
        const dead = w;
        w = null;
        if (dead) { try { dead.terminate(); } catch (e) { /* ignore */ } }
        fn(arg);
      };
      abortParse = function () { done(reject, pdfCancelledErr()); };
      if (entry) {
        if (entry.cancelled) { done(reject, pdfCancelledErr()); return; }
        entry.abortParse = abortParse;
      }
      try {
        w = new Worker(chrome.runtime.getURL('offscreen/pdf.worker.js'));
      } catch (e) {
        done(reject, pdfErr('pdf-worker-missing', 'PDF 解析线程起不来：' + String((e && e.message) || e)));
        return;
      }
      pdfWorkerSeq += 1;
      const id = pdfWorkerSeq;
      w.onmessage = function (ev) {
        const d = (ev && ev.data) || {};
        if (d.id !== id) return;
        if (d.ok) done(resolve, d.out || {});
        else done(reject, pdfErr(d.code || 'pdf-extract-failed', d.error || 'PDF 解析失败'));
      };
      w.onerror = function (ev) {
        done(reject, pdfErr('pdf-worker-error', 'PDF 解析线程出错：' + String((ev && ev.message) || 'worker error')));
      };
      /* 开始解析＝后台的计时起点：排队不算超时 */
      emitProgress({ job: 'pdf', requestId: rid, phase: 'start' });
      beat = setInterval(function () {
        emitProgress({ job: 'pdf', requestId: rid, phase: 'parse', heartbeat: 1 });
      }, PDF_BEAT_MS);
      if (beat && typeof beat.unref === 'function') beat.unref();
      timer = setTimeout(function () {
        done(reject, pdfErr('pdf-parse-timeout', '这份 PDF 解析超时（' + Math.round(PDF_PARSE_MS / 1000) + 's），已跳过'));
      }, PDF_PARSE_MS);
      try {
        /* 【2.0.31.3】transfer 会把原 buf 分离成 detached。扫描件回退还要用同一份 buf 渲染，
         * 必须给 Worker 一份**真正的副本**（旧写法 new Uint8Array(buf) 只是同一 buffer 的视图）。 */
        const view = new Uint8Array(buf);
        const copy = new Uint8Array(view.length);
        copy.set(view);
        w.postMessage({ type: 'extract', id: id, buf: copy.buffer }, [copy.buffer]);
      } catch (e) {
        done(reject, pdfErr('pdf-worker-post-failed', '把 PDF 交给解析线程失败：' + String((e && e.message) || e)));
      }
    });
  }

  async function extractPdf(msg, entry) {
    const P = self.KHPdfText;
    const useWorker = (typeof Worker === 'function');
    if (!useWorker && (!P || typeof P.extractText !== 'function')) {
      throw pdfErr('pdf-engine-missing', 'PDF 解析模块未加载（扩展需要重新加载）');
    }
    const src = String((msg && msg.src) || '');
    if (!src) throw pdfErr('pdf-no-src', '没有 PDF 地址');

    let buf = null;
    const inline = (msg && typeof msg.pdfData === 'string' && msg.pdfData) ? msg.pdfData : '';
    if (inline) {
      /* 【2.0.23.38 · 同页查看器】页面内 blob:/data: PDF：内容脚本已在页面源里读过并确认是 PDF，
       * 连同任务带 base64 过来（离线解析不看地址协议）。 */
      try {
        const bin = atob(inline);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        buf = u8.buffer;
      } catch (e) {
        throw pdfErr('pdf-data-invalid', '页面内 PDF 数据无法解码');
      }
    } else {
      const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) { /* ignore */ } }, PDF_FETCH_MS) : null;
      const abortFetch = () => { try { if (ctl) ctl.abort(); } catch (e) { /* ignore */ } };
      if (entry) {
        if (entry.cancelled) throw pdfCancelledErr();
        entry.abortFetch = abortFetch;
      }
      try {
        const r = await fetch(src, ctl ? { signal: ctl.signal } : undefined);
        if (!r || !r.ok) throw pdfErr('pdf-fetch-failed', '取不到这份 PDF（HTTP ' + String(r && r.status) + '）');
        buf = await r.arrayBuffer();
      } catch (e) {
        if (e && e.code) throw e;
        throw pdfErr('pdf-fetch-failed', '取不到这份 PDF：' + String((e && e.message) || e));
      } finally {
        if (timer) clearTimeout(timer);
        if (entry && entry.abortFetch === abortFetch) entry.abortFetch = null;
      }
    }
    if (!buf || !buf.byteLength) throw pdfErr('pdf-empty', '这份 PDF 是空的');
    if (buf.byteLength > PDF_MAX_BYTES) {
      throw pdfErr('pdf-too-large', '这份 PDF 太大（' + Math.round(buf.byteLength / 1048576) + 'MB），暂不解析');
    }

    /* 【2.0.19.28】优先在 worker 里解：同步解析卡死也能 terminate()，队列不会一起堵。 */
    if (entry && entry.cancelled) throw pdfCancelledErr();
    const out = (useWorker
      ? await pdfParseInWorker(buf, msg && msg.requestId, entry)
      : (await P.extractText(new Uint8Array(buf)))) || {};
    if (entry && entry.cancelled) throw pdfCancelledErr();
    const warnings = Array.isArray(out.warnings) ? out.warnings.slice() : [];
    let lines = (Array.isArray(out.lines) ? out.lines : []).map((s) => String(s)).filter(Boolean);
    let text = lines.join('\n');
    let reason = out.reason || '';
    /* 【2.0.32】纯图片扫描件本来就没有字体，「没有 /Font 只能降级」是文字层的噪音，不该给用户看。 */
    if (reason === 'image-only') {
      for (let i = warnings.length - 1; i >= 0; i--) if (String(warnings[i]).indexOf('/Font') >= 0) warnings.splice(i, 1);
    }
    /* 【2.0.32】扫描件 PDF 回退：文字层为空 ⇒ 用本地 pdf.js 渲染每页 → 现有 OCR 引擎。
     * G1 的「无法判定」由内容侧按 ocrState/emptyReason 决定；这里只负责尽量把字拿到。 */
    const ocr = {
      state: '', engine: '', engineReason: '', pages: 0, totalPages: 0, truncated: false, error: ''
    };
    if (!text.trim()) {
      const force = !!(msg && msg.pdfForceOcr);
      const autoOn = !(msg && msg.pdfAutoOcr === false);
      const eligible = reason !== 'encrypted' && reason !== 'not-pdf';
      if (!eligible) {
        ocr.state = 'skipped';
      } else if (autoOn || force) {
        ocr.state = 'failed';
        ocr.engine = String((msg && msg.engine) || '');
        try {
          ocr.engine = '';
          const got = await pdfOcrPages(buf, msg, entry);
          ocr.engine = got.engine || '';
          ocr.engineReason = got.engineReason || '';
          ocr.pages = got.pages | 0;
          ocr.totalPages = got.total | 0;
          ocr.truncated = !!got.truncated;
          if (got.lines && got.lines.length) {
            ocr.state = 'done';
            text = got.lines.join('\n');
            warnings.length = 0; /* 文字层已经由本地 OCR 取代，它的警告不再适用 */
            if (got.truncated) warnings.push('扫描件只识别了前 ' + ocr.pages + ' 页（共 ' + ocr.totalPages + ' 页）');
            reason = '';
          } else {
            ocr.state = 'empty';
            reason = 'ocr-empty';
            if (got.truncated) warnings.push('扫描件只识别了前 ' + ocr.pages + ' 页（共 ' + ocr.totalPages + ' 页），未识别到文字');
          }
        } catch (e) {
          if (entry && entry.cancelled) throw pdfCancelledErr();
          ocr.state = 'failed';
          ocr.error = String((e && e.message) || e);
          if (e && e.code) ocr.engineReason = String(e.code);
          if (e && e.engine) ocr.engine = String(e.engine);
        }
      } else {
        ocr.state = 'off';
      }
    }
    if (text.length > PDF_MAX_CHARS) {
      text = text.slice(0, PDF_MAX_CHARS);
      lines = text.split('\n');
      warnings.push('文字太长，只取了前 ' + PDF_MAX_CHARS + ' 字');
    }
    /* `lines` 与 `text` 必须同源：内容脚本按「行号 ↔ lineList 下标」取值（重要笔记表格靠它）。 */
    lines = text ? text.split('\n') : [];
    return {
      via: 'pdf', src, lines, text,
      pages: out.pages | 0, fonts: out.fonts | 0, mapped: out.mapped | 0,
      /* 抽不到字时给原因（encrypted / image-only / unmapped / partial / ocr-empty），面板据此换提示语 */
      reason: reason, chars: text ? text.length : (out.chars | 0),
      warnings: warnings, conf: 0,
      ocrState: ocr.state, ocrEngine: ocr.engine, ocrEngineReason: ocr.engineReason,
      ocrPages: ocr.pages, ocrTotalPages: ocr.totalPages, ocrTruncated: ocr.truncated,
      ocrError: ocr.error, engine: ocr.engine || '', engineReason: ocr.engineReason || ''
    };
  }

  /* ---------------- 【2.0.32】扫描件 PDF：本地渲染 + 本地 OCR 回退 ---------------- */
  function pdfjsLib() {
    const lib = self.pdfjsLib;
    if (!lib || typeof lib.getDocument !== 'function') return null;
    if (!lib.__khWorkerSet) {
      try {
        lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(PDFJS_DIR + 'pdf.worker.min.js');
        lib.__khWorkerSet = true;
      } catch (e) { return null; }
    }
    return lib;
  }

  /* tesseract 结果 → 与 runJob 内 linesFrom 等价的行结构（单块整页：chunk=(0,0)、scale=1、margin=0）。 */
  function linesFromTessPdf(res) {
    const arr = (res && res.data && res.data.lines) || [];
    const out = [];
    for (const ln of arr) {
      const t = String((ln && ln.text) || '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      const bbox = (ln && ln.bbox) || {};
      out.push({
        t: t, conf: (ln && ln.confidence) || 0,
        y: Math.max(0, Math.round(bbox.y0 || 0)), x: Math.max(0, Math.round(bbox.x0 || 0))
      });
    }
    return out;
  }

  /**
   * 渲染 + 识别整份 PDF（最多 PDF_OCR_MAX_PAGES 页）。返回 { lines, pages, total, truncated, engine }。
   * 任何一步失败都抛错（带 code），由 extractPdf 兜住并如实回执；不把字节/文字发到扩展以外。
   */
  async function pdfOcrPages(buf, msg, entry) {
    const lib = pdfjsLib();
    if (!lib) throw pdfErr('pdfjs-missing', '内置 PDF 渲染引擎没加载（扩展需要重新加载）');
    /* 【2.0.32】引擎选择 / 获取延迟到每一页的闸门里面：一是与图片任务互斥，二是引擎可能在
     * 这份 PDF 排队期间被图片任务重建过，不能把旧的 ppocrSvc / worker 缓存跨页直接复用。 */
    let kind = '';
    let engineReason = '';
    const requestId = (msg && msg.requestId) || '';
    let aborted = false;
    const onAbort = () => { aborted = true; };
    if (entry) entry.abortParse = onAbort;
    const beat = setInterval(() => {
      emitProgress({ job: 'pdf', requestId: requestId, phase: 'ocr', heartbeat: 1 });
    }, PDF_BEAT_MS);
    if (beat && typeof beat.unref === 'function') beat.unref();
    let task = null, doc = null;
    const all = [];
    let pages = 0, total = 0, truncated = false;
    try {
      task = lib.getDocument({
        data: new Uint8Array(buf),
        cMapUrl: chrome.runtime.getURL(PDFJS_DIR + 'cmaps/'),
        cMapPacked: true,
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: false,
        disableRange: true,
        disableStream: true,
        useWorkerFetch: false
      });
      doc = await task.promise;
      total = doc.numPages | 0;
      pages = Math.min(total, PDF_OCR_MAX_PAGES);
      truncated = total > pages;
      for (let i = 1; i <= pages; i++) {
        if (aborted || (entry && entry.cancelled)) throw pdfCancelledErr();
        emitProgress({ job: 'pdf', requestId: requestId, phase: 'ocr-page', page: i, total: pages });
        const page = await doc.getPage(i);
        try {
          const vp0 = page.getViewport({ scale: 1 });
          const maxEdge = Math.max(vp0.width || 1, vp0.height || 1);
          const scale = Math.max(PDF_OCR_MIN_SCALE, Math.min(PDF_OCR_MAX_SCALE, PDF_OCR_TARGET_EDGE / maxEdge));
          const vp = page.getViewport({ scale: scale });
          const cw = Math.max(1, Math.round(vp.width));
          const ch = Math.max(1, Math.round(vp.height));
          const cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, cw, ch);
          /* 【2.0.31.3】离屏文档是隐藏页，requestAnimationFrame 不会触发；pdf.js 默认渲染循环用 rAF，
           * 在隐藏文档里 page.render().promise 永远不 resolve（真机卡满 240s 看门狗）。
           * 传 intent:'print' 后 pdf.js 走微任务调度（其内部 useRequestAnimationFrame=false），渲染照常完成。 */
          await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
          if (aborted || (entry && entry.cancelled)) throw pdfCancelledErr();
          let raw = [];
          /* 渲染不占引擎；识别前才拿闸门，识别完立刻释放，页与页之间让等待中的图片任务穿插。 */
          await acquireEngine(false);
          try {
            if (aborted || (entry && entry.cancelled)) throw pdfCancelledErr();
            const plan = await chooseEngine(msg && msg.engine);
            if (!plan || plan.fail) {
              const f = (plan && plan.fail) || {};
              const e = pdfErr(f.code || 'engine-unavailable', f.error || 'OCR 引擎不可用');
              e.engine = f.engine || ''; e.engineReason = f.engineReason || (f.code || '');
              throw e;
            }
            kind = plan.kind;
            engineReason = plan.reason || '';
            try {
              if (kind === ENGINE_PPOCR) {
                const ppocrSvc = await getPpocr();
                const r = await timeout(ppocrSvc.recognize(cv, {
                  noCache: true, flatten: true, strategy: 'per-box', minimumConfidence: 0
                }), PDF_OCR_ENGINE_MS, '识别');
                raw = linesFromPpocr(r, { x: 0, y: 0 }, { scale: 1, margin: 0, w: cw, h: ch });
              } else {
                const langs = await pickLangs(msg && msg.keyword);
                const worker = await getEngine(langs);
                try {
                  await worker.setParameters({
                    tessedit_pageseg_mode: '6', user_defined_dpi: '300', preserve_interword_spaces: '1'
                  });
                } catch (e) { /* 个别内核不支持某个参数：忽略 */ }
                const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
                if (!blob) throw pdfErr('render-failed', 'PDF 页渲染结果为空');
                const r = await timeout(worker.recognize(blob), PDF_OCR_TESS_MS, '识别');
                raw = linesFromTessPdf(r);
              }
            } catch (e) {
              /* timeout 只拒绝不取消底层 recognize：标记污染，离开闸门前把引擎退役，避免下一个任务撞上旧会话。 */
              if (e && e.code === 'timeout') engineTainted = true;
              throw e;
            }
          } finally {
            if (engineTainted) { engineTainted = false; try { await retireEngines(); } catch (e) { /* ignore */ } }
            releaseEngine();
          }
          if (aborted || (entry && entry.cancelled)) throw pdfCancelledErr();
          const kept = raw.filter(keepLine).sort((a, b) => (a.y - b.y) || (a.x - b.x));
          for (const l of kept) {
            const t = cleanLineText(l.t);
            if (t) all.push(t);
          }
        } finally {
          try { page.cleanup(); } catch (e) { /* ignore */ }
        }
      }
      return {
        pages: pages, total: total, truncated: truncated, lines: all,
        engine: kind, engineReason: engineReason || ''
      };
    } finally {
      if (beat) clearInterval(beat);
      if (entry && entry.abortParse === onAbort) entry.abortParse = null;
      try { if (doc) doc.destroy(); } catch (e) { /* ignore */ }
      try { if (!doc && task) task.destroy(); } catch (e) { /* ignore */ }
    }
  }

  /* ---------------- 消息 ---------------- */

  function post(payload) {
    try {
      chrome.runtime.sendMessage(Object.assign({ type: MSG.OCR_RESULT, to: 'background' }, payload));
    } catch (e) { /* 后台不在？下次再说 */ }
  }

  function emitProgress(p) {
    try { chrome.runtime.sendMessage(Object.assign({ type: MSG.OCR_PROGRESS, to: 'background' }, p)); } catch (e) { /* ignore */ }
  }

  /* 诊断钩子（真浏览器回归 / 排查用；不参与业务逻辑，读写都不会产生副作用） */
  self.__khOcrDebug = () => {
    const resultEst = resultCacheEstimate();
    return {
    engine: engine ? { key: engine.key, langs: engine.langs } : null,
    creating: !!creating,
    queue: queue.length,
    queueMax: QUEUE_MAX,
    draining: draining,
    /* 【2.0.22.9 · P2-2】按 P2 策划案的验收口径补齐可观测读数：
     * `resultCacheSize` = 结果缓存条数、`lastJobEndAt` = 上一单结束时刻（空闲判定用）、
     * `decodesSinceWarm` = 本引擎自建立/重建以来累计解码数（≈0 说明刚重建过）。 */
    resultCacheSize: resultCache.size,
    resultCacheChars: resultEst.chars,
    resultCacheBytes: resultEst.bytes,
    lastJobEndAt: lastJobEndAt,
    decodesSinceWarm: ppocrLoad.decodes,
    /* 【T51】本 offscreen 文档累计的 `createImageBitmap` 次数（每次 OCR 任务的 +N 见回执 `decodes`）。 */
    decodes: decodeCount,
    langs: (engine && engine.langs) || [],
    /** 主引擎（PP-OCR）与会话级回落状态（S2）：`session.reason` 非空 = 本次会话已回落 */
    ppocr: !!ppocr,
    ppocrCreating: !!ppocrCreating,
    /* 【2.0.22.8 · P0-3】引擎累计用量与重建阈值（真机核对"第 20 张之后是否真的重建"用）。 */
    warm: {
      decodes: ppocrLoad.decodes, ms: ppocrLoad.ms, jobs: ppocrLoad.jobs,
      rebuildDecodes: PPOCR_REBUILD_DECODES, rebuildMs: PPOCR_REBUILD_MS
    },
    session: { engine: session.engine, reason: session.reason },
    /* 当前在跑的图片/PDF 任务（只读诊断；后台取消回执与回收回归靠它判断是否仍有旧任务占槽）。 */
    currentJob: currentJob ? { requestId: currentJob.requestId, tabId: currentJob.tabId, pageId: currentJob.pageId } : null,
    pdfCurrent: pdfCurrent ? { requestId: pdfCurrent.requestId, tabId: pdfCurrent.tabId, pageId: pdfCurrent.pageId } : null
    };
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.to !== 'offscreen') return false;
    /* 【P3 安全】发送者必须是本扩展自己的可信页面（后台 SW / 设置页 / 弹窗）。
     * 网页内容脚本的 sender.origin 是页面来源，即使它也带 to:'offscreen' 也不能直接驱动
     * 离屏 OCR（否则可绕过后台额度/路由直接导入超大模型或提交大载荷）。 */
    let trusted = false;
    try {
      const base = chrome.runtime.getURL('');
      const origin = base.replace(/\/$/, '');
      trusted = !!(sender && chrome.runtime.id && sender.id === chrome.runtime.id &&
        ((typeof sender.url === 'string' && sender.url.indexOf(base) === 0) ||
         (typeof sender.origin === 'string' && sender.origin === origin)));
    } catch (e) { trusted = false; }
    if (!trusted) return false;
    const tooLarge = (typeof msg.base64 === 'string' && msg.base64.length > MAX_BASE64_CHARS) ||
      (typeof msg.dataUrl === 'string' && msg.dataUrl.length > MAX_DATA_URL_CHARS) ||
      (typeof msg.pdfData === 'string' && msg.pdfData.length > MAX_PDF_DATA_CHARS);
    if (tooLarge) {
      const payload = { ok: false, code: 'too-large', error: '请求消息体超过上限，已拒绝' };
      try { sendResponse(payload); } catch (e) { /* ignore */ }
      try { if (msg.requestId && typeof post === 'function') post(Object.assign({ type: MSG.OCR_RESULT, requestId: msg.requestId, tabId: msg.tabId }, payload)); } catch (e2) { /* ignore */ }
      return false;
    }
    const t0 = performance.now();

    /* 统一回执：既 post 给 background（它按 requestId 决定"兑现 promise"还是"送回标签页"），
     * 也 sendResponse（同一次 sendMessage 的直接回调）。
     * 【为什么必须 post】background 侧是用 `toOffscreen()` 转发 + `OCR_RESULT` 回执来兑现
     * RPC promise 的；只 sendResponse 的话，那个 promise 会一直等到超时 —— 实测踩过：
     * 语言包状态查询永远返回"OCR 引擎响应超时"。 */
    const settle = (promise, noPost) => {
      Promise.resolve(promise).then(
        (r) => {
          const payload = Object.assign({ ok: true, ms: Math.round(performance.now() - t0) }, r);
          if (!noPost) post(Object.assign({ requestId: msg.requestId, tabId: msg.tabId }, payload));
          try { sendResponse(payload); } catch (e) { /* 没有回调也能用 */ }
        },
        (err) => {
          const payload = {
            ok: false, code: (err && err.code) || 'error',
            error: String((err && err.message) || err), ms: Math.round(performance.now() - t0)
          };
          post(Object.assign({ requestId: msg.requestId, tabId: msg.tabId }, payload));
          try { sendResponse(payload); } catch (e) { /* ignore */ }
        }
      );
      return true;
    };

    if (msg.type === MSG.OCR_IMAGE) {
      const accepted = enqueue({
        requestId: msg.requestId, tabId: msg.tabId, pageId: (msg.pageId || ''),
        src: msg.src, dataUrl: msg.dataUrl, keyword: msg.keyword,
        priority: !!msg.priority,
        /* 【2.0.22.9 · P2-1】内容脚本在页面主线程上编码 blob 图花了多久（0 = 不是画布路） */
        encodeMs: Number(msg.encodeMs) || 0, encodeBytes: Number(msg.encodeBytes) || 0,
        /* 引擎由 background 注入（#16 D-16.1：内容脚本不传）。缺失时 `chooseEngine` 会如实回
         * `missing-engine` —— 我们**不猜**，猜错了就是"用户以为在用主引擎、其实一直在用兜底"。 */
        engine: msg.engine
      });
      if (!accepted) {
        /* 队列满：走 settle 的失败路径（post OCR_RESULT ⇒ background 按 requestId 投回发起方），
         * 内容脚本据此提示「排队已满」——绝不静默丢弃。 */
        return settle(Promise.reject(Object.assign(new Error('识别队列已满（当前 ' + queue.length + ' 张在等）'), { code: 'busy' })));
      }
      /* 图片任务是"排进队列"：**不能**在这里 post 回执 —— background 收到回执就把它当成
       * 最终结果（并且把 requestId 的路由记录删掉），真正的识别结果随后到达时就无处可送了。
       * 所以这条只 sendResponse，最终结果由 runJob 单独 post。 */
      settle(Promise.resolve({ queued: queue.length + (draining ? 1 : 0) }), true);
      return true;
    }
    if (msg.type === MSG.OCR_PDF) {
      /* 入队即回执，最终 OCR_RESULT 由 drainPdf 单独投递；后台不用一直等到整份 PDF 解析完。 */
      enqueuePdf(msg);
      return settle(Promise.resolve({ queued: pdfQueue.length + (pdfCurrent ? 1 : 0) }), true);
    }
    if (msg.type === MSG.OCR_CANCEL) {
      /* 【必须按字段分别撤】旧实现无条件调 `cancelForTab(msg.tabId)`：
       * background 判超时时只带 requestId（无 tabId）⇒ 比的是 `undefined`，
       * 而设置页自检的 job 正好**没有 tabId** ⇒ 会把自检那条误撤掉（潜在 bug，S1-b 一并修）。 */
      let cancelled = 0;
      const before = currentJob;
      const pdfBefore = pdfCurrent;
      const pdfWasActive = !!(pdfBefore && !pdfBefore.cancelled);
      if (msg.requestId) cancelled += cancelForRequest(msg.requestId);
      if (msg.tabId != null) cancelled += cancelForTab(msg.tabId, msg.pageId);
      /* PDF：排队项直接摘除并回 cancelled；运行项直接中止 fetch/worker。 */
      if (msg.requestId) cancelled += cancelPdfForRequest(msg.requestId);
      if (msg.tabId != null) cancelled += cancelPdfForTab(msg.tabId, msg.pageId);
      /* 【2.0.30】按 id 精确撤：换页丢弃后立刻重提的新任务不在这批 id 里，晚到的取消也不会误伤它。 */
      if (Array.isArray(msg.requestIds)) {
        for (const rid of msg.requestIds) {
          if (!rid) continue;
          cancelled += cancelForRequest(rid);
          cancelled += cancelPdfForRequest(rid);
        }
      }
      /* activeRequestId 只在“本次取消把正在跑的图片标成了中止”时回填。
       * 后台据此在宽限期内等 cancelled 结果；等不到就硬回收 offscreen，防 WASM 单线程不返回取消事件。 */
      const activeIds = [];
      if (before && currentJob === before && isAborted(before.requestId)) activeIds.push(before.requestId);
      if (pdfBefore && pdfWasActive && pdfBefore.cancelled) activeIds.push(pdfBefore.requestId);
      return settle(Promise.resolve({
        cancelled: cancelled,
        activeRequestId: activeIds[0] || '',
        activeRequestIds: activeIds
      }));
    }
    /* 语言包只服务**兼容引擎**（主引擎自带中英能力，没有"包"这个维度）。
     * 老设置页仍会带 `quality` 字段过来 —— 一律忽略（档位在 S2 已被 `imgOcr.engine` 取代）。 */
    if (msg.type === MSG.OCR_LANG_STATE) return settle(langState().then((s) => ({ state: s, engine: engine ? engine.key : null })));
    if (msg.type === MSG.OCR_LANG_DOWNLOAD) return settle(downloadLang(msg.lang, { base: msg.base, force: msg.force }));
    if (msg.type === MSG.OCR_LANG_IMPORT) return settle(importLang(msg.lang, msg.base64, { name: msg.name }));
    if (msg.type === MSG.OCR_LANG_CLEAR) return settle(clearLangs(msg.langs).then(async (r) => {
      /* 【2.0.32】拆引擎也走闸门：别把正在 recognize 的 worker 抽走。 */
      await acquireEngine(false);
      try { if (engine) await destroyEngine(); } finally { releaseEngine(); }
      return r;
    }));
    /* 主引擎的模型资产（S2-c）：四条与语言包那四条一一对应 */
    if (msg.type === MSG.OCR_MODEL_STATE) return settle(modelState());
    if (msg.type === MSG.OCR_MODEL_DOWNLOAD) return settle(downloadModels(msg.force));
    if (msg.type === MSG.OCR_MODEL_IMPORT) return settle(importModel(msg.slot, msg.base64, { name: msg.name }));
    if (msg.type === MSG.OCR_MODEL_CLEAR) return settle(clearModels(msg.slots));
    /* 【2.0.22.9 · P1】只读诊断：把内部状态（引擎/队列/累计用量 warm）原样交出去。
     * 走标准 settle ⇒ 回执经 background 的 rpcPending 兑现，设置页/测量脚本都能读到。 */
    if (msg.type === MSG.OCR_DEBUG) return settle(Promise.resolve({ debug: self.__khOcrDebug() }));
  if (msg.type === MSG.OCR_WARM) return settle(warmPpocr());
    return false;
  });
})();
