/* ============================================================================
 * src/ui/components/keyword-editor.js · 关键词编辑弹窗（唯一实现）
 * ----------------------------------------------------------------------------
 * 关键词新增 / 修改的唯一实现，由设置页「关键词管理」通过 `KH.ui.openEditor()` 打开。
 * 工具栏弹窗不再内嵌或另开编辑器；两套交互早已收敛为这一份字段、校验与保存路径。
 *
 * 字段不在这里声明（那会变成第二份字段表）：一律遍历 `KH.FieldMap.FORM_SECTIONS`
 * 与 `KEYWORD_FIELDS` 生成控件，因此：
   *   · 新增字段 → 只加 FieldMap 一行 → 弹窗 / 批量栏 / CSV 同时生效；
 *   · 保存路径固定为 `FieldMap.toStore()` → `Store.sanitizeKeyword()` → 落盘。
 *
 * 保存前的三道闸（缺一不可，UN-08）：
 *   ① 必填校验（核心词为空时必须是"仅抓取"：有标题词 + 抓取字段）
 *   ② 判重（text + 标题词 + 组合方向，旧版 `_sameKeyword` 的键）
 *   ③ 往返校验（表单→存储→再读回，逐字段比对；不对称立刻报错而不是静默丢字段）
 * ========================================================================= */

(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));
  const ui = (KH.ui = KH.ui || {});
  const D = () => ui.dom;

  /**
   * 字段控件**已抽到共享工厂** `ui.Fields.create`（src/ui/components/fields.js）。
   *
   * 为什么要抽：分组编辑弹窗原先是手写的另一套控件，于是这边升级成
   * “开关胶囊 / 颜色胶囊 / 行内字段”之后，那边还停在“勾选框 / 旧色块”。
   * 收敛成一个工厂后，改一处 = 所有表单一起变（结构保证，不靠自觉）。
   * 字段声明的语义与 id 契约见该文件头部注释。
   */
  const control = (field, value, ctx) => ui.Fields.create(field, value, ctx);

  /**
   * @param {object} opts
   *   keyword  编辑对象（省略＝新建）
   *   cfg      当前配置
   *   mode     'options' | 'popup'
   *   onSaved  (kw) => void
   */
  /**
   * 图片识别（OCR）前置条件校验 —— 保存前"拦住并说清"的**唯一判据**。
   *
   * 抽成纯函数导出（`ui.KeywordEditor.ocrGate`）的理由：它是一条可单测的业务判据，
   * 而弹窗的 save 只是把它接到 `fail()` 上；埋在 250 行闭包里就只能靠真浏览器点了。
   *
   * 口径（用户确认第 1/2 条）：
   *   · 勾了「识别图片文字」但没配「抓取后续字段」→ 不通过（图片就是从这些字段的值格里取的）；
   *   · 勾了但「图片固定词」为空 → 不通过（它是唯一的匹配口径，留空等于没配）。
   * **取消勾选时不动已填文本**（本函数只在 `imgOcr` 为真时说话；清洗层也不清空该字段）。
   * @returns {string} '' = 通过；否则是给用户看的原因
   */
  function ocrGate(kw) {
    if (!kw || !kw.imgOcr) return '';
    if (!String(kw.fetchLabels || '').trim()) {
      return '已勾选「识别图片文字」：请先填写「抓取后续字段」—— 图片是从这些字段的值格里取的。';
    }
    /* 【2.0.2.19 需求③】判据有**两条**：图片固定词，或图片动态词点名的抓取字段。
     * 填了任意一条就成立 —— 只认前者会把"只用动态判据"的合法配置（用户例子：姓名、截图）拦住。 */
    if (!String(kw.imgOcrKeyword || '').trim() && !String(kw.imgOcrNeed || '').trim()) {
      const terms = KH.FieldMap.OCR_TERMS;
      return '已勾选「识别图片文字」：请填写「' + terms.fixed + '」（按正则匹配图里的文字），'
        + '或在「' + terms.dynamic + '」里填抓取字段名。';
    }
    return '';
  }

  function openEditor(opts) {
    const o = opts || {};
    const h = D().h;
    const fm = KH.FieldMap;
    const cfg = o.cfg || {};
    const groups = cfg.groups || [];
    const src = o.keyword || null;
    // 带 id = 编辑既有；不带 id = 新建（「复制」就是"预填但不带 id"，于是自然成为新建）
    const editing = (src && src.id) ? src : null;

    // 初值：编辑/预填＝按字段表回填；纯新建＝按字段表取默认（默认值来自 Config，不在这里写死）
    const form = src ? fm.toForm(src) : fm.defaults(cfg);

    const controls = [];
    /* 分区按 `FORM_SECTIONS[].col` 落到**独立竖列**里（见 fieldmap.js 里 col 的说明）：
     * 每列一个 flex 竖列，卡片在列内首尾相接，不再出现"同一行里矮卡片下面一大块空洞"。 */
    const cols = new Map();
    const colsBox = h('div', { class: 'kh-editor-cols' });
    const colOf = (n) => {
      if (!cols.has(n)) {
        const c = h('div', { class: 'kh-editor-col' });
        cols.set(n, c);
        colsBox.appendChild(c);
      }
      return cols.get(n);
    };

    for (const sec of fm.FORM_SECTIONS) {
      const bodyId = 'kh-sec-body-' + sec.id;
      // 分区标题做成可点击的折叠头（默认全展开）：长表单能按需收起，省得一路滚
      const headBtn = h('button', {
        class: 'kh-editor-sec-head', type: 'button',
        'aria-expanded': 'true', 'aria-controls': bodyId
      }, [
        h('span', { class: 'kh-editor-sec-chevron', text: '▾' }),
        h('span', { class: 'kh-editor-sec-title', text: sec.title }),
        /* 可见的只有这一句**短句**；长解释进 tooltip（`hintTitle`，见 fieldmap 的说明） */
        h('span', { class: 'kh-editor-sec-hint', text: sec.hint, title: sec.hintTitle || null })
      ]);
      const card = h('div', { class: 'kh-editor-sec', 'data-sec': sec.id }, [headBtn]);
      const bodyEl = h('div', { class: 'kh-editor-sec-body', id: bodyId });
      const headExtra = h('div', { class: 'kh-editor-sec-extra' });   // 标题行右侧插槽
      headBtn.addEventListener('click', () => {
        const closed = card.classList.toggle('is-collapsed');
        headBtn.setAttribute('aria-expanded', closed ? 'false' : 'true');
        headBtn.querySelector('.kh-editor-sec-chevron').textContent = closed ? '▸' : '▾';
      });
      /* `head: true` 的字段渲染到**标题行右侧**（如「启用」）：
       *   · 正文里不用为它单独占一行（用户实测："放右上角避免占空间"）；
       *   · 它不能塞进 `headBtn` 内部 —— 按钮里嵌交互控件既不合法、点一下还会顺带折叠分区，
       *     所以插槽是 headBtn 的**兄弟**，折叠热区只覆盖标题本身。
       * 正文排布（胶囊成行 / 竖线分隔 / 半行整行流式）统一交给 `ui.Fields.layout`，
       * 与分组弹窗共用同一份实现 —— 免得两边各写一套悄悄漂移。 */
      const headFields = [], bodyItems = [];
      for (const f of fm.fieldsOf(sec.id)) {
        const c = control(f, form[f.key], { groups, imgSize: form.imgSize, onChange: () => { /* 联动在下面按需处理 */ } });
        controls.push(c);
        if (f.head) headFields.push({ spec: f, ctrl: c });
        else bodyItems.push({ spec: f, ctrl: c });
      }
      for (const it of headFields) headExtra.appendChild(it.ctrl.el);
      ui.Fields.layout(bodyItems, bodyEl);
      card.appendChild(bodyEl);
      // 标题行 = 折叠按钮 + 右侧插槽（无插槽时不渲染，保持原样）
      if (headExtra.childNodes.length) {
        card.insertBefore(h('div', { class: 'kh-editor-sec-headrow' }, [headBtn, headExtra]), bodyEl);
        headBtn.classList.add('is-in-row');
      }
      colOf(Number(sec.col) || 1).appendChild(card);
    }
    const grid = colsBox;   // 后面的联动/查询都按 `grid.querySelector` 走，语义不变

    const byKey = (k) => controls.find(c => c.key === k) || null;

    // ---- 组合方向联动：只改「显示文案」，字段值一律不动（保存路径完全不受影响）----
    // 文案来自 FieldMap.axisLabels（单一来源），因此这里只是"贴文案"，不是第二张字段表。
    const comboCard = grid.querySelector('.kh-editor-sec[data-sec="combo"]');
    const comboHint = comboCard ? comboCard.querySelector('.kh-editor-sec-hint') : null;
    const axisCtl = byKey('comboAxis');
    let axisNote = null;
    let offsetNote = null;
    if (comboCard) {
      // 「勾了组合却没填标题词」是最常见的"看起来没生效"来源，用一行提示说清楚（文案随方向变）
      axisNote = h('div', { class: 'kh-editor-axis-note' });
      comboCard.querySelector('.kh-editor-sec-body').appendChild(axisNote);
      /* K71 方向自适应：「取值格（右起）」只对**左右格**成立。切到上下格时该字段
       * **禁用**（而不是藏起来，沿用 K70"真禁用"的先例）并给一行说明。
       * 为什么另开一个节点而不是复用 `axisNote`：两者的显隐条件互不相干
       * （axisNote = 填了标题词但没启用；offsetNote = 已启用 + 上下格 + 填过取值格），
       * 挤进同一个节点会互相覆盖。两条的显隐写成**互斥**，保证 combo 区最多 1 条可见说明。 */
      offsetNote = h('div', { class: 'kh-editor-axis-note' });
      offsetNote.hidden = true;
      comboCard.querySelector('.kh-editor-sec-body').appendChild(offsetNote);
    }
    function applyAxisLabels() {
      const com = byKey('cellVerify');
      const raw = com && com.el.querySelector('.kh-fld-label');
      if (raw) raw.dataset.baseLabel = raw.dataset.baseLabel || raw.textContent;   // 首次进入时留底，避免二次叠加
      const lb = fm.axisLabels(axisCtl ? axisCtl.read() : 'lr');
      if (raw) raw.textContent = lb.cellVerify + (raw.dataset.baseLabel.indexOf('*') >= 0 ? ' *' : '');
      const mode = byKey('cellVerifyMatchMode');
      if (mode) {
        /**
         * 「全词」这一项的精确含义随方向走：左右格 = 整词精确；上下格 = 整格相等。
         * 它现在渲染成**胶囊**（与表格列同一套说法，标签固定「全词」），
         * 所以这层方向差异落到胶囊的 tooltip 上，而不是可见文案 —— 可见文案必须与表格列一致。
         */
        const exactText = (lb.cellVerifyMatchMode === '列词匹配') ? '整词精确（整格相等）' : '整词精确';
        const chip = mode.el.classList && mode.el.classList.contains('kh-fld-chip') ? mode.el : null;
        if (chip) {
          chip.title = exactText;
        } else {
          const sel = mode.el.querySelector('select');
          const opts = sel ? sel.options : [];
          for (const op of opts) if (op.value === 'exact') op.textContent = exactText;
        }
      }
      if (comboHint) {
        comboHint.textContent = lb.hint;
        comboHint.title = lb.hintTitle || '';
      }
      if (axisNote || offsetNote) {
        // 只在"填了标题词但没启用组合"时提醒：这正是用户觉得"配了没反应"的场景
        const on = !!(byKey('cellVerifyEnabled') && byKey('cellVerifyEnabled').read());
        const axisTb = (axisCtl ? axisCtl.read() : 'lr') === 'tb';
        const hasTitle = !!(com && String(com.read() || '').trim());
        const offCtl = byKey('cellOffset');
        const hasOffset = !!(offCtl && String(offCtl.read() || '').trim());
        if (axisNote) {
          axisNote.hidden = !(!on && hasTitle);
          axisNote.textContent = axisNote.hidden ? '' : ('这份「' + lb.cellVerify + '」当前不会生效：请勾上本节右上角的「启用」。');
        }
        /* 两条说明**互斥**（上面那条要求 !on，这条要求 on）→ combo 区最多 1 条可见说明 */
        if (offsetNote) {
          offsetNote.hidden = !(on && axisTb && hasOffset);
          offsetNote.textContent = offsetNote.hidden ? ''
            : '「取值格（右起）」只对「左右格」成立：当前是「上下格」，这个值会保留但不生效。';
        }
      }
    }
    if (axisCtl) {
      const sel = axisCtl.el.querySelector('select');
      /* 方向一变要刷**两件事**：字段文案（applyAxisLabels）与"上下档禁用取值格"的禁用态。
       * 接 `syncCombo`（末尾会调 applyAxisLabels），顺序正好是"先算禁用、再写文案"。 */
      if (sel) sel.addEventListener('change', syncCombo);
    }
    applyAxisLabels();

    // 组合词联动：未勾选"启用组合"时，标题词相关字段不可用（避免留下半截状态）
    const enableCtl = byKey('cellVerifyEnabled');

    /** 字段禁用态的唯一实现（联动三处共用：组合词 / 抓取 / 重要笔记） */
    function setDisabled(c, disabled) {
      if (!c) return;
      c.el.classList.toggle('is-disabled', !!disabled);
      for (const inp of c.el.querySelectorAll('input, select, textarea, button')) inp.disabled = !!disabled;
      /* 【2.0.19.12 · UI 体检 A 档】「修改」按钮随分区一起 disabled 后点不动也无声（实测 5 个里
       * 4 个是禁用态，用户不知道要先启用）。disabled 元素不派发鼠标事件、title 也不弹，
       * 所以把原因挂在它的父行上（父行没被禁，悬停能读到）。 */
      const lb = c.el.querySelector('.kh-list-btn');
      if (lb && lb.parentElement) lb.parentElement.title = disabled ? '本模块已关闭：先点本区右上角「启用」，再来修改' : '';
    }

    /**
     * **富文本（contenteditable）字段**的禁用态（K71 裁定 1）：`disabled` 属性对
     * `[contenteditable]` 完全无效 —— 只加 `is-disabled` 会得到"看着灰、照样能打字"的假禁用
     * （R4 探针实测：未勾选状态下键入 `X`，正文由 `"R4原有笔记"` 变成 `"R4原有笔记X"`）。
     * 三条一起做才算真禁用：
     *   · 工具行 / 表格浮条按钮 → 通用 `setDisabled` 已覆盖（它们都是 `<button>`）；
     *   · 编辑区 → `contenteditable="false"`（不能落光标、不能键入；原值记在 `dataset` 里，勾回时还原）；
     *   · "不可点" → 容器上挂**捕获阶段**的 `mousedown`/`click` 拦截（否则点笔记里的图片/链接
     *     仍会弹出"修改地址"的对话框 —— 那也是可操作）。
     * ⚠️ **不碰 `pointer-events` / `overflow`**：笔记正文长了仍要能滚（锁滚动是另一类 bug，
     * 而且 R0 明确点名不许把滚动一起锁死）。内容一律保留（不清值、不写空）。
     */
    function setDisabledRich(c, disabled) {
      setDisabled(c, disabled);
      if (!c || !c.el) return;
      for (const ed of c.el.querySelectorAll('[contenteditable]')) {
        if (disabled) {
          if (ed.dataset.khCePrev === undefined) ed.dataset.khCePrev = ed.getAttribute('contenteditable') || 'true';
          ed.setAttribute('contenteditable', 'false');
        } else if (ed.dataset.khCePrev !== undefined) {
          ed.setAttribute('contenteditable', ed.dataset.khCePrev);
          delete ed.dataset.khCePrev;
        }
      }
      if (!c._khGuard) {
        c._khGuard = (e) => {
          if (c.el.classList.contains('is-disabled')) { e.preventDefault(); e.stopPropagation(); }
        };
        c.el.addEventListener('mousedown', c._khGuard, true);
        c.el.addEventListener('click', c._khGuard, true);
      }
    }

    function syncCombo() {
      const on = !!(enableCtl && enableCtl.read());
      for (const key of ['cellVerify', 'comboAxis', 'cellVerifyMatchMode', 'cellVerifyCaseSensitive', 'cellVerifyUseRegex']) {
        setDisabled(byKey(key), !on);
      }
      /* K71 方向自适应：「取值格（右起）」只对**左右格**成立 —— 上下档一并禁用
       * （值保留在表单/存储里，只是不生效；`toStore` 从不清 `cellOffset`，见 fieldmap）。 */
      const axisTb = (axisCtl ? axisCtl.read() : 'lr') === 'tb';
      setDisabled(byKey('cellOffset'), !on || axisTb);
      applyAxisLabels();
    }
    if (enableCtl) {
      const cb = enableCtl.el.querySelector('input');
      if (cb) cb.addEventListener('change', syncCombo);
      syncCombo();
    }
    /* K71 裁定 5：清空/改写标题词要**立即**刷新 combo 的说明（只加事件、不改判定）。
     * 原先只有 `cellVerifyEnabled` / 方向两个 change 会触发联动，于是标题词清空后
     * 那句"这份「列关键词(表头)」当前不会生效…"要等下一次联动事件才收起（用户能看见的文案错）。
     * 互斥不变量不受影响：`syncCombo` → `applyAxisLabels` 仍是同一套判据。 */
    {
      const cvCtl = byKey('cellVerify');
      const inp = cvCtl && cvCtl.el.querySelector('input, textarea');
      if (inp) { inp.addEventListener('input', syncCombo); inp.addEventListener('change', syncCombo); }
    }

    /* 【2.0.2.7 需求①】候选胶囊的**分法**取决于同排的「正则」开关：普通模式下 `|` 不是"或"，
     * 整串只画一个胶囊（`compiler.js` 会把整串转义 —— 画成多个候选就是骗人）。所以：
     *   · 建完字段就把开关真值**告诉**控件（控件的兄弟 DOM 此时还没挂上去，它自己查不到）；
     *   · 开关一翻就重画 —— 否则"勾了正则，胶囊还是老样子"，看起来像没生效。 */
    {
      const wire = (candKey, boolKey) => {
        const cc = byKey(candKey), bc = byKey(boolKey);
        if (!cc || typeof cc._repaint !== 'function' || !bc || typeof bc.read !== 'function') return;
        cc._repaint(!!bc.read());
        const cb = bc.el && bc.el.querySelector('input');
        if (cb) cb.addEventListener('change', () => cc._repaint(!!bc.read()));
      };
      wire('text', 'useRegex');
      wire('cellVerify', 'cellVerifyUseRegex');
    }

    /**
     * 「抓取后续字段」联动（K71 起含模块总开关 `fetchEnabled`；用户口径：**各管各的**）：
     *   · 模块没启用（`!on`）→ 本模块字段全部禁用（字段输入框 / 识别图片文字 / 关键词 / 每处最多），
     *     但**已填内容一律保留**（`read()` 照样读得到 disabled 控件的值 —— 不是靠缓存）；
     *   · 启用了但没填字段（`!hasLabels`）→ 「识别图片文字」仍禁用（K70 既有前置条件）；
     *   · 勾了识别但没填命中关键词 → 后两个禁用。
     * 禁用只是"别让人配出无效状态"，真正的兜底在 `Config.normalize`（存量脏配置）与保存校验。
     * `cellVerifyEnabled` / `important` **一律不参与**本联动（不做跨模块联动）。
     */
    const fetchOnCtl = byKey('fetchEnabled');
    const fetchCtl = byKey('fetchLabels');
    const ocrCtl = byKey('imgOcr');
    /* K70：OCR 三个控件已归入「抓取后续字段」分区，所以那句"当前不可用"的提示也**跟着搬**
     * （它解释的控件与它引用的 `抓取字段` 现在都在这一节里；留在「单元格组合」会变成
     *  一段指着不存在控件的提示）。K71 起这一个节点按三态换文案（**不新增第二个节点** ——
     *  既有 e2e 用单数 `querySelector` 取它）。 */
    const fetchCard = grid.querySelector('.kh-editor-sec[data-sec="fetch"]');
    let ocrNote = null;
    if (fetchCard) {
      ocrNote = h('div', { class: 'kh-editor-axis-note' });
      ocrNote.hidden = true;
      fetchCard.querySelector('.kh-editor-sec-body').appendChild(ocrNote);
    }
    function syncFetch() {
      // 缺控件时按"开"处理：宁可照旧可用，也不因为一次渲染异常把整块功能禁用掉
      const on = fetchOnCtl ? !!fetchOnCtl.read() : true;
      const hasLabels = !!(fetchCtl && String(fetchCtl.read() || '').trim());
      const ocrOn = !!(on && hasLabels && ocrCtl && ocrCtl.read());
      setDisabled(fetchCtl, !on);
      /* K74：「抓取范围」也跟着模块开关走（抓取模块没启用时它没有意义） */
      setDisabled(byKey('fetchScope'), !on);
      setDisabled(ocrCtl, !on || !hasLabels);
      for (const key of ['imgOcrKeyword', 'imgOcrNeed']) setDisabled(byKey(key), !on || !hasLabels || !ocrOn);
      if (ocrNote) {
        if (!on) {
          ocrNote.hidden = false;
          ocrNote.textContent = '本模块已关闭：字段置灰、已填内容保留，但抓取不生效。';
        } else if (!hasLabels) {
          ocrNote.hidden = false;
          /* C6：不复述控件名、也不复述模块名（用户点名的原则：标题写了就别在正文再说一遍） */
          ocrNote.textContent = '先在上面填要抓的字段，才能识别这些字段值格里的图片。';
        } else {
          ocrNote.hidden = true;
          ocrNote.textContent = '';
        }
      }
    }
    if (ocrCtl) {
      const cb = ocrCtl.el.querySelector('input');
      if (cb) cb.addEventListener('change', syncFetch);
    }
    if (fetchOnCtl) {
      const cb = fetchOnCtl.el.querySelector('input');
      if (cb) cb.addEventListener('change', syncFetch);
    }
    if (fetchCtl) {
      const inp = fetchCtl.el.querySelector('input, textarea');
      if (inp) { inp.addEventListener('input', syncFetch); inp.addEventListener('change', syncFetch); }
    }
    syncFetch();

    /**
     * 「重要笔记」联动（K71 裁定 1 · 红牌 A）——**各管各的**，覆盖 `fieldsOf('imp')` 里
     * **除胶囊自身（`important`）以外**的四个字段：
     *   `importantNote`（富文本编辑器）、`impNoteUseHlColor`（底色胶囊）、`imgSize`（尺寸）、
     *   `noteFontSize`（字号，2.0.2.2 需求 2 新增）、`noteDefaultCollapsed`（本词卡片默认收起，2.0.22.15）。
     * 未勾选 → 四个字段置灰不可操作、**内容一律保留**；勾回 → 立即可编辑、可保存。
     * **不新增说明节点**：胶囊就在同一标题行，置灰已自解释（imp 区不做"当前不会生效"那类说明；
     * 这同时保住了另两条已验的不变量：combo 区「最多 1 条可见说明」、fetch 区节点恒 1 个）。
     * 用户原话：「重要笔记相关部分都置灰无法操作，开启后才能填内容（当然，填了内容可以关闭，内容保留）」。
     */
    const impCtl = byKey('important');
    function syncImp() {
      const on = !!(impCtl && impCtl.read());
      setDisabledRich(byKey('importantNote'), !on);   // 富文本要额外处理 contenteditable
      setDisabled(byKey('impNoteUseHlColor'), !on);
      setDisabled(byKey('imgSize'), !on);
      setDisabled(byKey('noteFontSize'), !on);
      setDisabled(byKey('noteDefaultCollapsed'), !on);
    }
    if (impCtl) {
      const cb = impCtl.el.querySelector('input');
      if (cb) cb.addEventListener('change', syncImp);
      syncImp();
    }

    /** 汇总当前表单值 */
    function readForm() {
      const out = {};
      for (const c of controls) out[c.key] = c.read();
      return out;
    }

    const errBox = h('div', { class: 'kh-editor-err' });
    errBox.hidden = true;
    const wrap = h('div', { class: 'kh-editor' }, [grid, errBox]);

    function fail(msg) {
      errBox.textContent = msg;
      errBox.hidden = false;
      return false;
    }

    /* 【2.0.21.1 · UI 体检 P0】关窗前先比一次表单快照。
     * 之前 × / 取消 / 遮罩 / Esc 都直连 close()，三列表单填到一半按 Esc 就全丢，
     * 而同一产品的列表弹窗（`Fields` 列表弹窗）早有守卫 —— 唯独最长的这个表单没有。
     * 用快照而不是 input 监听：颜色芯片、富文本、程序化回填都能被覆盖；
     * 用户改了又改回去时快照相等，不会误弹。 */
    const initialForm = JSON.stringify(readForm());
    let asking = false;
    const requestClose = () => {
      if (asking) return;
      asking = true;
      let confirmInst = null;
      const keepBtn = h('button', {
        class: 'kh-btn', type: 'button', text: '继续编辑',
        on: { click: () => { asking = false; if (confirmInst) confirmInst.close(); } }
      });
      const dropBtn = h('button', {
        class: 'kh-btn kh-btn-danger', type: 'button', text: '放弃修改',
        on: { click: () => { asking = false; if (confirmInst) confirmInst.close(); modal.close(); } }
      });
      confirmInst = ui.Modal.open({
        title: '有未保存的修改',
        body: h('div', { class: 'kh-confirm-body', text: '关键词还没保存，直接关掉这次修改就丢了。' }),
        size: 'sm',
        mount: o.mount || null,
        footer: [keepBtn, dropBtn],
        onClose: () => { asking = false; }
      });
    };

    const modal = ui.Modal.open({
      title: editing ? '编辑关键词' : '添加关键词',
      body: wrap,
      /* 尺寸固定 lg（1040px 三列）：保持设置页关键词管理的主编辑器观感。
       * 工具栏弹窗不再承载编辑器；旧的 popup 变体已退役。 */
      size: 'lg',
      /* 挂载点：页面模式传 ShadowRoot，样式与 DOM 都活在 shadow 里，不污染页面 */
      mount: o.mount || null,
      bare: !!o.bare,          // 独立窗口里只留内容（去掉遮罩与标题行）
      /* 任何「想关窗」的入口（× / 取消 / 遮罩 / Esc）都先过这里；程序化 close() 不过闸，
       * 「放弃修改」才关得掉。 */
      onBeforeClose: () => {
        if (JSON.stringify(readForm()) === initialForm) return true;
        requestClose();
        return false;
      },
      /* 关闭回调：供调用方在编辑器关闭后做自己的收尾 */
      onClose: o.onClose || null,
      saveLabel: editing ? '保存' : '添加',
      onSave: async () => {
        errBox.hidden = true;
        const raw = readForm();

        // ③ 先跑往返校验：字段表若不对称，这里就会炸出来（而不是等用户发现"某个字段没存上"）
        const rt = fm.roundTrip(Object.assign({}, form, raw), cfg);
        if (!rt.ok) return fail('字段映射异常（请把下面这行反馈给开发者）：' + rt.diffs.join('；'));

        const submit = Object.assign({}, form, raw, { id: form.id });
        /* 结构化字段是内容与后缀的真源：没改的字段保留原 tokens（旧配置在此一次性迁移为结构），
         * 改过的字段才从输入串重新解析；否则编辑其他字段时也丢失结构、退回有歧义的整串拆分。 */
        if (KH.FieldTokens && typeof KH.FieldTokens.mergeEditedTokens === 'function') {
          submit.fieldTokens = KH.FieldTokens.mergeEditedTokens(o.keyword, form, raw);
        }
        const kw = KH.Store.sanitizeKeyword(submit, cfg);

        // ① 必填：核心词为空时，必须构成"仅抓取"（有标题词 + 抓取字段），否则等于没配
        const text = String(kw.text || '').trim();
        const fetchOnly = !!(kw.cellVerifyEnabled && kw.cellVerify && !text && String(kw.fetchLabels || '').trim());
        if (!text && !fetchOnly) {
          return fail(kw.cellVerifyEnabled && kw.cellVerify
            ? '核心词为空：若要「仅抓取」，请同时填写「抓取后续字段」'
            : '请填写关键词（核心词）');
        }
        kw.fetchOnly = fetchOnly;
        if (text === KH.Store.RARE_KEYWORD) kw.kind = 'rare';

        /* ①b 图片识别的前置条件（用户确认第 1/2 条）：**必须拦住并说清**，不许静默丢数据。
         * 校验放在这里而不是 `sanitizeKeyword`：保存路径是唯一能"把问题告诉用户"的地方
         * （清洗层只负责兜底存量脏配置，它没地方提示）。判据见 `ocrGate`（可单测）。 */
        const gate = ocrGate(kw);
        if (gate) return fail(gate);

        // ② 判重：编辑自身不算重复
        const list = (cfg.keywords || []).filter(k => k && (!editing || k.id !== editing.id));
        const dup = KH.Store.findDup(list, kw);
        if (dup) return fail(KH.Store.dupMessage(kw));

        const saved = await KH.Store.upsertKeyword(Object.assign(kw, { id: editing ? editing.id : kw.id }), cfg);
        D().toast(editing ? '已保存' : '已添加「' + (text || kw.cellVerify) + '」', 'ok');
        /* 【#116】保存后也要把「写错的指向」当面说出来：`@字段名` 配不上时 `splitScope` 会
         * 整段当普通词（老配置零影响），以前的结果是"规则看着配了、实际不按字段生效"却没有任何提示。
         * 只提醒、不拦保存 —— 老配置里可能真有把 `@` 当普通字符的词，硬拦会误伤。 */
        try {
          /* 【#116】诊断来自 `src/core/scope.js`（设置页没有 `KH.ImgOcr`，见那边的注释） */
          const issues = (KH.Scope && typeof KH.Scope.scopeIssuesOf === 'function')
            ? KH.Scope.scopeIssuesOf(kw) : [];
          if (issues.length) {
            /* 2.0.10：诊断现在分两种 —— 指向写错、动态词自己取不到文字（`#图`/`@0`）。
             * 旧文案一律说「指向不是已配的字段」，第二种情况会被误导，所以分开数。 */
            const bad = issues.filter((it) => it.kind !== 'noText');
            const noText = issues.filter((it) => it.kind === 'noText');
            const parts = [];
            if (bad.length) parts.push(bad.length + ' 个指向不是已配的抓取字段');
            if (noText.length) parts.push(noText.length + ' 条动态词自己取不到文字');
            D().toast('已保存，但有 ' + parts.join('、')
              + '（打开对应字段的「修改」可查看）', 'warn');
          }
        } catch (e) { /* 诊断失败绝不影响保存 */ }
        if (typeof o.onSaved === 'function') o.onSaved(saved);
        return true;
      }
    });

    /* 【2.0.6.4 需求①】这里原来在挂载后把三列的**实测宽度**写进 `style.minWidth`（票 #62 的
     * 「锁列宽」）。实测证明那条锁是布局被撑破的直接原因：候选框一展开，`min-width` 变成
     * 不可压缩的下限 ⇒ 整列从 327 长到 490，`.kh-editor-cols` 是 `flex-wrap: wrap`，第三列
     * （重要笔记）当场被挤到下一行，整张弹窗就散了。
     * 列宽本来就由 CSS 管：`.kh-editor-col { flex: 1 1 260px; min-width: 0 }` —— 空间够时三列
     * 等宽、拖宽时一起长、真挤不下才换行，且内容永远撑不宽它（`min-width: 0` 才是票 #62 想要
     * 的语义：别被压到 60px 是 `flex-basis: 260px` 给的，不是 `min-width` 给的）。
     * 所以这里**一行都不再写**，只留说明（删代码就是修复）。 */

    return modal;
  }

  ui.openEditor = openEditor;
  ui.KeywordEditor = { openEditor, control, ocrGate };
})();
