(function () {
  'use strict';
  /* background/jiuwen.js —— 九问（内网 Dify 兼容 API）第三条 AI 通道（2.0.20）
   * ----------------------------------------------------------------------------
   * 为什么单独一个文件：九问是**正式 API**（Bearer + SSE + conversation_id），和太极AI（网页会话）
   * 与「自定义网页AI」（DOM 模拟）都不是一回事；混进 taiji.js 会把两套失败模式搅在一起。
   *
   * 三条硬约束（评审 docs/2.0.20-九问接入评审.md）：
   *   ① 地址只来自配置：源码零主机名；origin 必须与配置全等，redirect 一律报错；
   *   ② Key 只在本机：请求头现取现用，绝不写进 trace / 诊断 / 错误文本；
   *   ③ 每个阶段都留痕：失败时能回答「卡在哪一步、服务器返回了什么状态」。
   *
   * 探测点（设置页「测试连接 / 端点探测 / 导出诊断」全部走这里）：
   *   地址合法性 / 连通性 / HTTP 状态 / 端点矩阵（/info 还是 /app-info）/ SSE 事件直方图 /
   *   首字节与首 token 延迟 / 半包与非 JSON 行 / conversation_id 与 task_id / abort 原因 /
   *   图片上传端点与返回字段。诊断导出只含 origin 与阶段，不含路径、不含 Key。
   */

  const J = {};
  /* 版本唯一真源是 manifest.json（meta-check 红线）：这里读运行时清单，不在源码里写死版本号。
   * 单测在 vm 里加载本文件时没有 chrome.runtime，回退成 'dev'。 */
  const VERSION = (function () {
    try { return String(chrome.runtime.getManifest().version || 'dev'); } catch (e) { return 'dev'; }
  })();
  const TRACE_MAX = 40;

  /* 超时：首 token 与整轮分开设；任意字节都算活跃（Dify 会推 ping，只认 data: 行会砍掉慢首 token）。 */
  const FIRST_MS = 30000;
  const IDLE_MS = 60000;
  const TOTAL_MS = 300000;
  const INFO_MS = 8000;

  const traceBuf = [];
  let seq = 0;
  let activeCtrl = null;

  function nowMs() { return Date.now(); }
  function errText(e) { return String((e && e.message) || e || '未知错误'); }

  /* 诊断里只出现 origin：路径可能带租户 id，查询串可能带 token。 */
  /** 【2.0.22 · S5】origin 只有一份实现（src/core/host-net.js）：诊断导出与 redirect 校验必须同一口径。 */
  function originOf(u) { return KH.HostNet.originOf(u); }

  function maskKey(k) {
    const s = String(k || '');
    if (!s) return '';
    return s.length <= 8 ? '****' : ('****' + s.slice(-4));
  }

  /* 把任意文本里的 Key 形态与 Bearer 串替换掉（错误文本、服务器回显都要过这一道）。 */
  function scrub(s) {
    let t = String(s == null ? '' : s);
    t = t.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ****');
    t = t.replace(/\b(app|sk)-[A-Za-z0-9._\-]{8,}/g, '$1-****');
    return t.slice(0, 300);
  }

  function push(stage, data) {
    seq += 1;
    const row = Object.assign({ id: 'j' + seq, at: nowMs(), stage: stage }, data || {});
    traceBuf.push(row);
    while (traceBuf.length > TRACE_MAX) traceBuf.shift();
    return row;
  }

  /**
   * 失败归类：只输出「阶段 + 状态码 + 归类」，不拼 res.url、不拼原始 message（可能带地址）。
   * 这是面板与卡片能看到的唯一错误文本（open shadow，页面脚本读得到）。
   */
  function failure(stage, code, status, hint) {
    return { stage: stage, code: code, status: status || 0, hint: scrub(hint || '') };
  }

  function describeFail(f) {
    const head = '[' + (f.stage || 'info') + '] ';
    if (f.code === 'CONFIG') return head + '地址不合法：' + (f.hint || '检查设置页');
    if (f.code === 'NET') return head + '连不上（DNS／代理／不在内网）' + (f.hint ? '：' + f.hint : '');
    if (f.code === 'TLS') return head + 'HTTPS 证书被拒绝（自签证书需要先导入系统信任）';
    if (f.code === 'REDIRECT') return head + '地址被重定向了：已按安全策略拒绝（怕把你的 Key 带去别的站）';
    if (f.code === 'AUTH') return head + '鉴权失败（HTTP ' + f.status + '）：Key 不对或没有该应用的权限';
    if (f.code === 'NOTFOUND') return head + '端点不存在（HTTP 404）：检查地址是否带 /v1';
    if (f.code === 'RATE') return head + '被限流（HTTP ' + f.status + '）：稍后再试';
    if (f.code === 'HTTP') return head + '服务器返回 HTTP ' + f.status;
    if (f.code === 'PARSE') return head + '返回内容不是预期的 JSON／SSE（可能是网关登录页）';
    if (f.code === 'EMPTY') return head + '连接成功但没收到正文（看看是不是要先用浏览器登录）';
    if (f.code === 'TIMEOUT') return head + '超时：' + (f.hint || '服务端没有继续输出');
    if (f.code === 'ABORT') return head + '已停止（你点了停止，或连接被回收）';
    return head + (f.hint || '未知错误');
  }

  /* ---------------- 地址校验（评审 B3：origin 钉扎） ---------------- */

  /**
   * 解析用户填的地址：只接受 http(s)，不许带用户名/密码（https://x@evil 会把 Key 送去 evil），
   * 不许带查询串与 hash（避免把 token 拼进 URL 后被日志带走）。
   * @returns {{origin:string, base:string, path:string}}
   */
  function parseBase(raw) {
    const s = String(raw || '').trim();
    if (!s) throw failure('config', 'CONFIG', 0, '还没填地址');
    let u = null;
    try { u = new URL(s); } catch (e) { throw failure('config', 'CONFIG', 0, '不是合法网址'); }
    if (!/^https?:$/.test(u.protocol)) throw failure('config', 'CONFIG', 0, '只支持 http / https');
    if (u.username || u.password) throw failure('config', 'CONFIG', 0, '地址里不许带用户名或密码');
    if (u.search || u.hash) throw failure('config', 'CONFIG', 0, '地址里不许带 ? 或 #');
    const path = u.pathname.replace(/\/+$/, '');
    return { origin: u.origin, base: u.origin + path, path: path };
  }

  function joinUrl(base, suffix) {
    return String(base || '').replace(/\/+$/, '') + suffix;
  }

  /**
   * 一次请求。redirect 一律 error：被投毒的内网入口回 302 时不能带着 Authorization 跟过去。
   * credentials omit：不接受重定向目标的 cookie，也不带本站 cookie（API Key 才是凭据）。
   */
  async function request(url, opt) {
    const o = opt || {};
    const info = parseBase(url);
    const budget = o.timeoutMs || INFO_MS;
    const ctrl = new AbortController();
    const timer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } }, budget);
    const t0 = nowMs();
    try {
      const res = await fetch(url, {
        method: o.method || 'GET',
        headers: o.headers || {},
        body: o.body,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: ctrl.signal
      });
      const ttfb = nowMs() - t0;
      if (originOf(res.url || url) !== info.origin) {
        throw failure(o.stage || 'request', 'REDIRECT', res.status, '最终地址和配置的 origin 不一致');
      }
      return { res: res, ttfb: ttfb, ms: nowMs() - t0, origin: info.origin };
    } catch (e) {
      if (e && e.code) throw e;
      const msg = errText(e);
      const aborted = (e && e.name === 'AbortError') || /abort/i.test(msg);
      if (aborted) throw failure(o.stage || 'request', 'TIMEOUT', 0, '超过 ' + Math.round(budget / 1000) + ' 秒没有响应');
      if (/redirect/i.test(msg)) throw failure(o.stage || 'request', 'REDIRECT', 0, '被重定向，已拒绝跟随');
      if (/certificate|SSL|TLS/i.test(msg)) throw failure(o.stage || 'request', 'TLS', 0, scrub(msg));
      throw failure(o.stage || 'request', 'NET', 0, scrub(msg));
    } finally {
      clearTimeout(timer);
    }
  }

  /** 把 HTTP 状态归类成失败；不读响应体（避免把 HTML 登录页当 JSON 解析）。 */
  function statusFail(stage, status) {
    if (status === 401 || status === 403) return failure(stage, 'AUTH', status);
    if (status === 404) return failure(stage, 'NOTFOUND', status);
    if (status === 429) return failure(stage, 'RATE', status);
    return failure(stage, 'HTTP', status);
  }

  /* ---------------- 端点矩阵探测（评审 §四：两种口径到底认哪个） ---------------- */

  const INFO_PATHS = ['/info', '/app-info', '/v1/info', '/parameters'];

  /**
   * 依次打四个候选端点，报告谁存在、谁要鉴权、返回什么形状。
   * 这一步不动业务数据，只回答「这台服务器认哪种契约」。
   */
  async function probeInfo(cfg) {
    const base = parseBase(cfg['baseUrl']);
    const rows = [];
    for (let i = 0; i < INFO_PATHS.length; i += 1) {
      const p = INFO_PATHS[i];
      const url = joinUrl(base.base, p);
      const t0 = nowMs();
      try {
        const out = await request(url, {
          stage: 'info',
          timeoutMs: INFO_MS,
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + String(cfg['apiKey'] || '') }
        });
        const ms = nowMs() - t0;
        const status = out.res.status;
        let shape = '';
        let keys = [];
        let bodyText = '';
        try { bodyText = await out.res.text(); } catch (e) { bodyText = ''; }
        if (bodyText) {
          try {
            const j = JSON.parse(bodyText);
            shape = 'json';
            keys = (j && typeof j === 'object' && !Array.isArray(j)) ? Object.keys(j).slice(0, 12) : [];
          } catch (e) {
            shape = 'text';
          }
        } else { shape = 'empty'; }
        rows.push({ path: p, status: status, ms: ms, ok: out.res.ok, shape: shape, keys: keys });
        push('info', { path: p, status: status, ms: ms, ok: out.res.ok, shape: shape });
        if (out.res.ok && shape === 'json') {
          return { ok: true, endpoint: p, rows: rows, keys: keys };
        }
      } catch (e) {
        const f = (e && e.code) ? e : failure('info', 'NET', 0, errText(e));
        rows.push({ path: p, stage: 'info', status: f.status || 0, ms: nowMs() - t0, ok: false, shape: 'error', code: f.code, hint: f.hint });
        push('info', { path: p, status: f.status || 0, ok: false, code: f.code, hint: f.hint });
      }
    }
    return { ok: false, rows: rows, error: describeFail(rows[rows.length - 1] || failure('info', 'NET', 0, '')) };
  }

  /* ---------------- SSE 解析（半包 / 注释行 / ping / 非 JSON） ---------------- */

  function parseBlock(raw) {
    const lines = String(raw || '').split('\n');
    let ev = '';
    const data = [];
    for (let i = 0; i < lines.length; i += 1) {
      const s = lines[i].replace(/\r$/, '');
      if (!s) continue;
      if (s.charAt(0) === ':') continue;
      if (s.indexOf('event:') === 0) ev = s.slice(6).trim();
      else if (s.indexOf('data:') === 0) data.push(s.slice(5).trim());
    }
    return { event: ev, data: data.join('\n') };
  }

  /** 从缓冲里切出完整事件块，剩下半包留在 state.buf（下一个 chunk 再拼）。 */
  function drain(state) {
    const out = [];
    let idx = state.buf.indexOf('\n\n');
    while (idx >= 0) {
      out.push(parseBlock(state.buf.slice(0, idx)));
      state.buf = state.buf.slice(idx + 2);
      idx = state.buf.indexOf('\n\n');
    }
    return out;
  }

  /* ---------------- 身份（user 用 deviceId，不用工号） ---------------- */

  async function deviceId() {
    try {
      const got = await chrome.storage.local.get('aiJiuwenDeviceId');
      let v = String((got && got.aiJiuwenDeviceId) || '');
      if (/^kh-[0-9a-f]{8}$/.test(v)) return v;
      v = 'kh-' + Math.random().toString(16).slice(2, 10);
      await chrome.storage.local.set({ aiJiuwenDeviceId: v });
      return v;
    } catch (e) {
      return 'kh-00000000';
    }
  }

  /* ---------------- 图片上传（本期范围内；两种契约都试） ---------------- */

  const UPLOAD_PATHS = ['/files/upload', '/files/media-upload'];
  /* 1×1 透明 PNG：端点探测拿它真打一次上传，不占带宽也不碰用户数据（2.0.19.17）。 */
  const PROBE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  /**
   * 上传一张图，返回引用。两种口径都试一遍，谁通用谁：
   *   官方 → { id }，之后 files:[{ type:'image', transfer_method:'local_file', upload_file_id }]
   *   另一口径 → { work_url }，之后 upload_mediums:[{ type:'image', url }]
   */
  async function uploadImage(cfg, file, user) {
    const base = parseBase(cfg['baseUrl']);
    const attempts = [];
    for (let i = 0; i < UPLOAD_PATHS.length; i += 1) {
      const p = UPLOAD_PATHS[i];
      const url = joinUrl(base.base, p);
      const form = new FormData();
      const blob = await (await fetch(file.data)).blob();
      form.append('file', blob, file.name || 'image.png');
      form.append('user', user);
      const t0 = nowMs();
      try {
        const out = await request(url, {
          stage: 'upload',
          method: 'POST',
          body: form,
          timeoutMs: 60000,
          headers: { Authorization: 'Bearer ' + String(cfg['apiKey'] || '') }
        });
        const ms = nowMs() - t0;
        if (!out.res.ok) {
          attempts.push({ path: p, status: out.res.status, ms: ms, ok: false });
          push('upload', { path: p, status: out.res.status, ok: false });
          continue;
        }
        const txt = await out.res.text();
        let j = null;
        try { j = txt ? JSON.parse(txt) : null; } catch (e) { j = null; }
        const id = j ? (j.id || (j.data && j.data.id) || '') : '';
        const workUrl = j ? (j.work_url || (j.data && j.data.work_url) || '') : '';
        attempts.push({ path: p, status: out.res.status, ms: ms, ok: true, hasId: !!id, hasUrl: !!workUrl });
        push('upload', { path: p, status: out.res.status, ok: true, hasId: !!id, hasUrl: !!workUrl });
        if (id || workUrl) return { ok: true, path: p, id: id, workUrl: workUrl, attempts: attempts };
      } catch (e) {
        const f = (e && e.code) ? e : failure('upload', 'NET', 0, errText(e));
        attempts.push({ path: p, status: f.status || 0, ok: false, code: f.code });
        push('upload', { path: p, status: f.status || 0, ok: false, code: f.code });
      }
    }
    return { ok: false, error: describeFail(attempts[attempts.length - 1] || failure('upload', 'HTTP', 0, '')), attempts: attempts };
  }

  /* ---------------- 对话 ---------------- */

  /**
   * 发一轮对话（流式）。
   * @param {{cfg:Object, messages:Array, text:string, conversationId:string, files:Array, onToken:Function}} msg
   * @returns {Promise<{ok:boolean, text?:string, conversationId?:string, taskId?:string, error?:string, trace?:Array}>}
   */
  J.ask = async function (msg) {
    const m = msg || {};
    const cfg = m.cfg || {};
    const t0 = nowMs();
    const ctx = {
      t0: t0,
      conversationId: String(m.conversationId || ''),
      taskId: '',
      firstByteMs: 0,
      firstTokenMs: 0,
      pings: 0,
      events: {},
      nonJson: 0,
      blocks: 0,
      answer: '',
      done: false,
      error: null
    };
    let base;
    try { base = parseBase(cfg['baseUrl']); } catch (e) {
      const f = e;
      push('config', { ok: false, code: f.code });
      return { ok: false, error: describeFail(f), code: f.code, trace: traceBuf.slice(-6) };
    }
    if (!String(cfg['apiKey'] || '').trim()) {
      const f = failure('config', 'CONFIG', 0, '还没填 Key');
      push('config', { ok: false, code: 'CONFIG' });
      return { ok: false, error: describeFail(f), code: 'CONFIG', trace: traceBuf.slice(-6) };
    }
    const user = await deviceId();
    const query = String(m.text || '');
    /* 【2.0.19.18 · 用户 m10205】九问只认 upload_mediums，条目是 { url, type:'image' }。
       Dify 口径的 files / transfer_method / upload_file_id 会被**静默忽略**，症状正是
       「文字问答正常、图标永远没到模型」⇒ iconRisk 恒为 unknown，API 也不报错。
       拿不到可外链 url（只有 Dify 的 id）时无法引用，跳过并记 ID_ONLY，由诊断如实透出。 */
    const uploadMediums = [];
    let filesSkipped = 0;
    let filesFallback = 0;
    if (Array.isArray(m.files) && m.files.length) {
      for (let i = 0; i < m.files.length; i += 1) {
        const one = m.files[i];
        const up = await uploadImage(cfg, one, user);
        if (!up.ok) {
          /* 上传端点不通时，若图标本身是公网 https 地址，直接把地址交给平台自己取。 */
          if (one && /^https:\/\//i.test(String(one.src || ''))) {
            uploadMediums.push({ url: String(one.src), type: 'image' });
            filesFallback += 1;
            push('upload', { ok: true, fallback: 'remote_url', skipped: 1 });
            continue;
          }
          /* 【为什么降级而不是整轮失败】深查默认带图标；平台若没开上传端点，整轮失败等于深查全废。
             这里跳过这张图继续文字问答，并把跳过次数记进 trace/诊断。 */
          filesSkipped += 1;
          push('upload', { ok: false, skipped: true, code: 'UPLOAD' });
          continue;
        }
        if (up.workUrl) uploadMediums.push({ url: String(up.workUrl), type: 'image' });
        else {
          /* 只回了 Dify 口径的 id：九问引用不到它，别假装发过了。 */
          filesSkipped += 1;
          push('upload', { ok: false, skipped: true, code: 'ID_ONLY' });
        }
      }
    }
    const body = {
      inputs: {},
      query: query,
      response_mode: 'streaming',
      conversation_id: ctx.conversationId,
      user: user
    };
    if (uploadMediums.length) body.upload_mediums = uploadMediums;
    const ctrl = new AbortController();
    activeCtrl = ctrl;
    let firstTimer = null;
    let idleTimer = null;
    let totalTimer = null;
    let lastByte = nowMs();
    function armIdle() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } ctx.error = ctx.error || failure('stream', 'TIMEOUT', 0, '服务端 ' + Math.round(IDLE_MS / 1000) + ' 秒没有输出'); }, IDLE_MS);
    }
    firstTimer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } ctx.error = ctx.error || failure('stream', 'TIMEOUT', 0, '首字超过 ' + Math.round(FIRST_MS / 1000) + ' 秒没来'); }, FIRST_MS);
    totalTimer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } ctx.error = ctx.error || failure('stream', 'TIMEOUT', 0, '整轮超过 ' + Math.round(TOTAL_MS / 1000) + ' 秒'); }, TOTAL_MS);
    armIdle();
    let res = null;
    try {
      res = await fetch(joinUrl(base.base, '/chat-messages'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: 'Bearer ' + String(cfg['apiKey'] || '')
        },
        body: JSON.stringify(body),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: ctrl.signal
      });
    } catch (e) {
      clearTimeout(firstTimer); clearTimeout(idleTimer); clearTimeout(totalTimer);
      activeCtrl = null;
      const msgText = errText(e);
      const aborted = (e && e.name === 'AbortError') || /abort/i.test(msgText);
      let f;
      if (ctx.error) f = ctx.error;
      else if (aborted) f = failure('request', 'ABORT', 0, '');
      else if (/redirect/i.test(msgText)) f = failure('request', 'REDIRECT', 0, '');
      else if (/certificate|SSL|TLS/i.test(msgText)) f = failure('request', 'TLS', 0, scrub(msgText));
      else f = failure('request', 'NET', 0, scrub(msgText));
      push('request', { ok: false, code: f.code, status: f.status });
      return { ok: false, error: describeFail(f), code: f.code, trace: traceBuf.slice(-8) };
    }
    const ttfb = nowMs() - t0;
    ctx.firstByteMs = ttfb;
    push('request', { ok: res.ok, status: res.status, ttfbMs: ttfb });
    if (!res.ok) {
      clearTimeout(firstTimer); clearTimeout(idleTimer); clearTimeout(totalTimer);
      activeCtrl = null;
      let hint = '';
      try { hint = scrub(await res.text()); } catch (e) { hint = ''; }
      const f = statusFail('request', res.status);
      if (hint) f.hint = hint;
      return { ok: false, error: describeFail(f), code: f.code, status: res.status, trace: traceBuf.slice(-8) };
    }
    const ctype = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
    if (ctype && ctype.indexOf('text/event-stream') < 0 && ctype.indexOf('json') < 0) {
      push('request', { ok: false, code: 'PARSE', ctype: ctype.slice(0, 40) });
      clearTimeout(firstTimer); clearTimeout(idleTimer); clearTimeout(totalTimer);
      activeCtrl = null;
      const f = failure('stream', 'PARSE', res.status, 'content-type=' + ctype.slice(0, 40));
      return { ok: false, error: describeFail(f), code: 'PARSE', trace: traceBuf.slice(-8) };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const state = { buf: '' };
    try {
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        lastByte = nowMs();
        armIdle();
        if (!ctx.firstTokenMs) { clearTimeout(firstTimer); }
        const chunk = decoder.decode(step.value, { stream: true }).replace(/\r\n/g, '\n');
        state.buf += chunk;
        const blocks = drain(state);
        for (let i = 0; i < blocks.length; i += 1) {
          ctx.blocks += 1;
          handle(blocks[i], ctx, m.onToken);
        }
        if (ctx.done) break;
      }
    } catch (e) {
      const msgText = errText(e);
      const aborted = (e && e.name === 'AbortError') || /abort/i.test(msgText);
      if (!ctx.error) ctx.error = aborted ? failure('stream', 'ABORT', 0, '') : failure('stream', 'NET', 0, scrub(msgText));
    } finally {
      clearTimeout(firstTimer); clearTimeout(idleTimer); clearTimeout(totalTimer);
      activeCtrl = null;
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
    }
    const elapsed = nowMs() - t0;
    push('done', {
      ok: !ctx.error && !!ctx.answer,
      code: ctx.error ? ctx.error.code : '',
      blocks: ctx.blocks,
      pings: ctx.pings,
      nonJson: ctx.nonJson,
      events: ctx.events,
      firstTokenMs: ctx.firstTokenMs,
      totalMs: elapsed,
      filesSkipped: filesSkipped,
      uploadMediums: uploadMediums.length
    });
    if (ctx.error && !ctx.answer) {
      return { ok: false, error: describeFail(ctx.error), code: ctx.error.code, trace: traceBuf.slice(-8) };
    }
    if (!ctx.answer) {
      const f = failure('stream', 'EMPTY', 0, ctx.events.message_end ? '收到 message_end 但没有 answer 字段' : '没有收到任何 message 事件');
      return { ok: false, error: describeFail(f), code: 'EMPTY', trace: traceBuf.slice(-8) };
    }
    return {
      ok: true,
      text: ctx.answer,
      conversationId: ctx.conversationId,
      taskId: ctx.taskId,
      filesSkipped: filesSkipped,
      filesFallback: filesFallback,
      uploadMediumsCount: uploadMediums.length,
      trace: { firstTokenMs: ctx.firstTokenMs, totalMs: elapsed, events: ctx.events, pings: ctx.pings, blocks: ctx.blocks, filesSkipped: filesSkipped, filesFallback: filesFallback, uploadMediums: uploadMediums.length }
    };
  };

  /** 解一个事件块：Dify 的 event 名在 data JSON 里，SSE 的 event: 行可选，两边都认。 */
  function handle(block, ctx, onToken) {
    if (!block.data) return;
    let j = null;
    try { j = JSON.parse(block.data); } catch (e) {
      ctx.nonJson += 1;
      return;
    }
    if (!j || typeof j !== 'object') { ctx.nonJson += 1; return; }
    const name = String(j.event || block.event || 'message');
    ctx.events[name] = (ctx.events[name] || 0) + 1;
    if (name === 'ping') { ctx.pings += 1; return; }
    if (name === 'message' || name === 'agent_message') {
      const add = String(j.answer || '');
      if (!ctx.firstTokenMs) ctx.firstTokenMs = nowMs() - (ctx.t0 || nowMs());
      if (add) {
        ctx.answer += add;
        if (typeof onToken === 'function') { try { onToken(add); } catch (e) { /* 面板已关 */ } }
      }
      if (!ctx.taskId && j.task_id) ctx.taskId = String(j.task_id);
      if (j.conversation_id) ctx.conversationId = String(j.conversation_id);
      return;
    }
    if (name === 'message_end') {
      if (j.conversation_id) ctx.conversationId = String(j.conversation_id);
      if (j.task_id && !ctx.taskId) ctx.taskId = String(j.task_id);
      ctx.done = true;
      return;
    }
    if (name === 'error') {
      ctx.error = failure('stream', 'HTTP', 0, scrub(String(j.message || j.code || 'server error')));
      ctx.done = true;
      return;
    }
    if (j.task_id && !ctx.taskId) ctx.taskId = String(j.task_id);
    if (j.conversation_id) ctx.conversationId = String(j.conversation_id);
    if (name === 'message_replace') {
      const rep = String(j.answer || '');
      if (rep) { ctx.answer = rep; if (typeof onToken === 'function') { try { onToken(''); } catch (e) {} } }
    }
  }

  J.stop = function () {
    if (activeCtrl) { try { activeCtrl.abort(); } catch (e) { /* ignore */ } }
    push('abort', { ok: true, code: 'ABORT' });
  };

  /* ---------------- 设置页：测试连接 / 端点探测 / 导出诊断 ---------------- */

  J.probe = async function (override) {
    const cfg = override || {};
    const t0 = nowMs();
    const report = { at: new Date().toISOString(), version: VERSION, steps: [], ok: false };
    function step(name, ok, detail) {
      report.steps.push({ name: name, ok: ok, ms: nowMs() - t0, detail: detail || null });
    }
    let base;
    try { base = parseBase(cfg['baseUrl']); } catch (e) {
      step('地址校验', false, { code: e.code, hint: e.hint });
      report.error = describeFail(e);
      return report;
    }
    step('地址校验', true, { origin: base.origin, path: base.path });
    if (!String(cfg['apiKey'] || '').trim()) {
      step('Key', false, { hint: '还没填 Key：地址能通但调用会被拒' });
      report.error = '还没填 Key';
      return report;
    }
    step('Key', true, { masked: maskKey(cfg['apiKey']) });
    const info = await probeInfo(cfg);
    step('端点矩阵', info.ok, { endpoint: info.endpoint || '', rows: info.rows });
    if (!info.ok) { report.error = info.error; return report; }
    const deviceId2 = await deviceId();
    report.deviceId = deviceId2;
    /* 【2.0.19.17 · 用户 m09918】上传自检：拿一张 1×1 PNG 真打一次上传端点，
       端点通不通、回执认不认 id/url，当场看出来，不必等深查失败。 */
    const probeUp = await uploadImage(cfg, { name: 'probe.png', data: PROBE_PNG }, deviceId2);
    step('上传自检', !!probeUp.ok, probeUp.ok
      ? { path: probeUp.path, hasId: !!probeUp.id, hasUrl: !!probeUp.workUrl }
      : { error: probeUp.error || '', attempts: probeUp.attempts || [] });
    /* 真打一句最短的话：只看能不能收到 message 与 message_end，不评价内容。 */
    const chat = await J.ask({ cfg: cfg, text: '你好', messages: [{ role: 'user', content: '你好' }] });
    if (chat.ok) {
      step('对话', true, { firstTokenMs: chat.trace.firstTokenMs, totalMs: chat.trace.totalMs, events: chat.trace.events, chars: String(chat.text || '').length });
      report.ok = true;
      report.sample = String(chat.text || '').slice(0, 60);
    } else {
      step('对话', false, { code: chat.code, error: chat.error });
      report.error = chat.error;
    }
    return report;
  };

  J.diagnose = function () {
    return {
      version: VERSION, at: new Date().toISOString(),
      traces: traceBuf.slice(-20).map(function (r) {
        return { id: r.id, stage: r.stage, path: r.path || '', ok: r.ok, code: r.code || '', status: r.status || 0, ms: r.ms || 0, events: r.events || null, pings: r.pings || 0, nonJson: r.nonJson || 0, firstTokenMs: r.firstTokenMs || 0, totalMs: r.totalMs || 0, filesSkipped: r.filesSkipped || 0, filesFallback: r.filesFallback || 0, uploadMediums: r.uploadMediums || 0, hasId: !!r.hasId, hasUrl: !!r.hasUrl };
      })
    };
  };

  J.reset = function () { traceBuf.length = 0; seq = 0; };
  J.VERSION = VERSION;

  /* 【2.0.20】纯函数出口：只给单测用（background 里没有模块系统）。
   * 这几个函数不碰网络、不碰存储，导出它们是为了把「地址钉扎 / SSE 半包 / 脱敏」
   * 变成可回归的断言，而不是靠真机碰运气。 */
  J.__test = {
    parseBase: parseBase,
    joinUrl: joinUrl,
    originOf: originOf,
    maskKey: maskKey,
    scrub: scrub,
    parseBlock: parseBlock,
    drain: drain,
    describeFail: describeFail,
    statusFail: statusFail
  };

  self.KhJiuwen = J;
})();
