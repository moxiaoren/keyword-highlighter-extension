/* ============================================================================
 * src/ui/components/fields.js · 表单字段控件工厂（**所有表单界面的唯一实现**）
 * ----------------------------------------------------------------------------
 * 为什么必须抽出来（用户 2026-09 明确要求）：
 *   本工程有多个"新增/编辑"表单 —— 关键词编辑弹窗、分组编辑弹窗、（后续还会有别的）。
 *   原先字段控件只在 keyword-editor.js 里实现，分组弹窗是手写的另一套 —— 于是关键词那边
 *   升级成"开关胶囊 / 颜色胶囊 / 行内字段"之后，分组那边还停在"勾选框 / 旧色块 / 标签一行+控件一行"。
 *   **靠人工同步必然漏**，所以把字段控件收敛成这一个工厂：改这里 = 所有表单一起变。
 *
 * 契约（关键词弹窗的自动化断言就是靠它）：
 *   · **每个可读控件都挂 `id="<idPrefix><key>"`，label 用 `for` 绑上去** ——
 *     否则保存往返没法逐字段断言、无障碍也绑不上、排查时不能在控制台直接取控件。
 *   · `read()` 只吐**一个** key 的值；两态开关（select + chip）也必须满足这条，
 *     否则调用方的 `out[c.key] = c.read()` 与 byKey 联动全要改。
 *
 * spec（字段声明）支持的键：
 *   key/label/type/width(2=整行)/inline/chip/short/hint/placeholder/required
 *   type: text | textarea | richtext | bool | int | select | color | labels | cands
 *   bool+chip  → 开关胶囊；color+chip → 颜色胶囊（文案用 short，完整名进 tooltip）
 *   select+chip+onValue/offValue → 两态开关胶囊
 *   int  → 常态**值胶囊**（点开才出数字框，见 `attachPop`）；cands → 常态**候选胶囊**
 *   cands+regexKey（兄弟开关的 key，如 `useRegex`）/ cands+regexAlways（恒为正则，如图片命中词）
 *     → 决定 `|` 是"或"（切胶囊）还是普通字符（整串一个胶囊）。
 * ========================================================================= */

(function () {
  'use strict';

  const KH = (typeof window !== 'undefined' ? (window.KH = window.KH || {}) : (globalThis.KH = globalThis.KH || {}));
  const ui = (KH.ui = KH.ui || {});
  const D = () => ui.dom;
  const OCR_TERMS = () => (KH.FieldMap && KH.FieldMap.OCR_TERMS) || { fixed: '图片固定词', dynamic: '图片动态词' };

  /**
   * @param {object} spec  字段声明
   * @param {*} value      初值
   * @param {object} ctx   { idPrefix='fld-', groups, imgSize, onChange(key, v) }
   * @returns {{el: HTMLElement, read: Function, key: string}}
   */
  function create(spec, value, ctx) {
    const c = ctx || {};
    const h = D().h;
    const id = (c.idPrefix || 'fld-') + spec.key;
    /** 半行/整行容器类（所有类型统一走这个，避免只有文本框认 `width`） */
    const fldCls = 'kh-fld' + (spec.width === 2 ? ' kh-fld-wide' : '');
    /* 【K71 口径 B】容器带 `title: spec.hint` —— 长解释从此**有地方住**：
     * 弹窗正文只留短句/短标签，完整语义进 tooltip。`h()` 对 null/false 直接跳过（dom.js），
     * 所以没有 hint 的字段不会写出一个空 title。 */
    const hintTitle = spec.hint || null;
    /** 标签 + 控件。`inline: true` 时两者**同一行**（如 `尺寸：[ ]`） */
    const fieldBox = (labelText, ctrl) => h('div', { class: fldCls + (spec.inline ? ' kh-fld-inline' : ''), title: hintTitle }, [
      h('label', { class: 'kh-fld-label', text: labelText, for: id }), ctrl
    ]);

    /**
     * 开关**胶囊**：与关键词表格「核心词 / 标题词匹配」列、悬停 tooltip、批量设置
     * 用的是同一套说法与同一套交互语言（见 chip.js PARTS）。状态只用颜色区分（无勾选框）。
     * 用 JS 切 `is-on` 而不是 CSS `:has(input:checked)` —— 旧内核不支持 `:has()`，会"点了没反馈"。
     */
    function chipEl(inputEl, label, hint, onCls) {
      const wrap = h('label', { class: 'kh-fld-chip', for: id, title: hint || label }, [
        inputEl, h('span', { class: 'kh-fld-chip-t', text: label })
      ]);
      const paint = () => wrap.classList.toggle('is-on', !!onCls());
      paint();
      inputEl.addEventListener('change', paint);
      wrap._paint = paint;
      return wrap;
    }

    /**
     * 【2.0.2.7 需求①②】「常态只显胶囊，点一下才出输入框」——把真输入框按需摆进浮层。
     *
     *   · 点锚点（值胶囊 / `+` 按钮）打开；**再点一下＝收起**（值随 `input` 事件实时生效，
     *     不存在"确定/取消"的语义歧义）；
     *   · 关闭时把框**移回 `host`**（字段自己的容器，CSS 常态 `display:none`）——
     *     这样 `getElementById('<id>')` 在浮层关着时也取得到，`read()` / 保存往返 / 自动化装置
     *     全都不受"节点只活在浮层里"的影响；
     *   · 每次输入都调 `paint()` 把值刷到胶囊上（浮层也可能被 Escape / 滚动 / 点别处关掉，
     *     不能只在关闭时才刷）；
     *   · 没有浮层实现时（理论上不会：`ui.Popover` 就在同一个 components 目录）就地摆出来 ——
     *     功能优先，样式其次。
     *
     * @param {HTMLElement} anchor  稳定锚点（**不要**传会被重画的节点：浮层要按它的 rect 定位）
     * @param {HTMLElement} inputEl 真输入框（id / read / 保存路径都挂在它身上）
     * @param {HTMLElement} host    关闭时框回落到哪
     * @param {Function} paint      值 → 胶囊文案
     * @param {Function} [before]   打开之前把状态就位（如"把这一段载回框里"）
     * @returns {Function} open(force) —— 供别的锚点复用（换一段编辑时强制重开）
     */
    function attachPop(anchor, inputEl, host, paint, before) {
      let openFor = null;   // 当前浮层是不是我这个锚点开的（关闭回调里清掉）
      const open = (force) => {
        if (!(ui.Popover && typeof ui.Popover.open === 'function')) {
          host.appendChild(inputEl);
          if (typeof inputEl.focus === 'function') inputEl.focus();
          return;
        }
        if (openFor === anchor) {
          if (!force) { ui.Popover.close(); return; }
          if (typeof inputEl.focus === 'function') inputEl.focus();
          return;
        }
        ui.Popover.open(anchor, inputEl, () => { openFor = null; host.appendChild(inputEl); }, { className: 'kh-pop-edit' });
        openFor = anchor;
        if (typeof inputEl.focus === 'function') inputEl.focus();
        if (typeof inputEl.select === 'function') inputEl.select();   // 打开即全选：直接打字就是替换
      };
      anchor.addEventListener('click', () => {
        if (typeof before === 'function') before();
        open();
      });
      inputEl.addEventListener('input', () => { if (typeof paint === 'function') paint(); });
      inputEl.addEventListener('keydown', (ev) => {
        if (!ev || ev.key !== 'Enter') return;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (typeof paint === 'function') paint();
        if (ui.Popover && typeof ui.Popover.close === 'function') ui.Popover.close();
      });
      return open;
    }

    switch (spec.type) {
      case 'bool': {
        const cb = h('input', { type: 'checkbox', checked: value ? true : null, id: id });
        cb.addEventListener('change', () => { if (c.onChange) c.onChange(spec.key, cb.checked); });
        /* 【2.0.2.11 票 #64】`tool: true` = 这颗开关要住进富文本工具栏（和 B / I / 链接同一排）。
         * 长相照抄工具栏按钮（`.kh-mini-btn` + `.is-on` 表示亮着），真值仍是这个勾选框：
         * `id` / `.checked` / `change` 一字不变，装置与保存路径都直接取它，它只是**搬了家**。
         * ⚠️ 必须排在 `chip` **之前**判断：这两颗字段本来也是胶囊（`chip: true`），
         * 不给它优先权就永远走不到工具栏那条分支。 */
        if (spec.tool) {
          const b = h('button', {
            class: 'kh-mini-btn kh-tool-toggle', type: 'button',
            text: spec.short || spec.label, title: spec.hint || spec.label,
            /* 工具栏的按钮都是纯文字，读屏与真机回归都靠 aria-label 认它 */
            'aria-label': spec.label
          });
          const paint = () => b.classList.toggle('is-on', !!cb.checked);
          b.addEventListener('click', () => {
            cb.checked = !cb.checked;
            paint();
            if (c.onChange) c.onChange(spec.key, cb.checked);
          });
          paint();
          return { el: h('span', { class: 'kh-tool-field', title: spec.hint || spec.label }, [b, cb]), read: () => cb.checked, key: spec.key };
        }
        if (spec.chip) return { el: chipEl(cb, spec.label, spec.hint, () => cb.checked), read: () => cb.checked, key: spec.key };
        /* 【2.0.2.10 票 #57】`width: 2` 的勾选行独占一行（图片 OCR 子块的开关行用它，
         * 否则它会以 17px 的高度底对齐浮在上一行右端，看着像挂错了地方）。 */
        const boolCls = 'kh-fld-bool' + (spec.width === 2 ? ' kh-fld-bool-wide' : '');
        return { el: h('div', { class: boolCls, title: hintTitle }, [cb, h('span', { class: 'kh-fld-bool-label', text: spec.label })]), read: () => cb.checked, key: spec.key };
      }
      case 'textarea': {
        const ed = ui.RichEditor.create({
          value: value,
          rows: spec.rows || 2,
          placeholder: spec.placeholder,
          id: id
        });
        /* 「预览」工具行**跟字段标题同一行**（右对齐），不自己占一行；
         * 工具行由 RichEditor 暴露（`ed.toolsRow`），这里只负责拼进标题行。 */
        const labelRow = h('div', { class: 'kh-fld-labelrow' }, [
          h('label', { class: 'kh-fld-label', text: spec.label, for: id }),
          ed.toolsRow || null
        ]);
        /* 【票 #56】`spec.grow`：这一块吃掉卡片多出来的高度（CSS 见 `.kh-fld-grow`）。 */
        return { el: h('div', { class: fldCls + (spec.grow ? ' kh-fld-grow' : '') }, [labelRow, ed]), read: () => ed.getValue(), key: spec.key };
      }
      case 'richtext': {
        // 所见即所得（图片/链接/加粗/斜体/表格）；编辑框里的图片大小跟随"图片缩略尺寸"（旧版 v1.8.17 口径）
        const ed = ui.RichEditor.create({
          value: value,
          wysiwyg: true,
          imgSize: c.imgSize || '',
          placeholder: spec.placeholder || '与页面显示一致：图片、加粗、表格、链接直接在框内显示',
          id: id
        });
        /* 【2.0.2.11 票 #64】`noLabel` = 不画可见标题（用户口径：删掉「笔记内容」这行文案，
         * 它和工具栏重复、白占一行）。字段名不能只剩一个视觉标签 —— 给编辑器上 `aria-label`，
         * 读屏与自动化仍认得出这块是什么。 */
        if (spec.noLabel) {
          try { if (ed.setAttribute) ed.setAttribute('aria-label', spec.label || '重要笔记内容'); } catch (e) { /* 垫片可能没有 setAttribute：纯视觉退化，不影响存取 */ }
          return {
            el: h('div', { class: fldCls + (spec.grow ? ' kh-fld-grow' : '') }, [ed]),
            read: () => ed.getValue(), key: spec.key
          };
        }
        return { el: h('div', { class: fldCls + (spec.grow ? ' kh-fld-grow' : '') }, [
          h('label', { class: 'kh-fld-label', text: spec.label, for: id }), ed
        ]), read: () => ed.getValue(), key: spec.key };
      }
      case 'color': {
        /* `chip: true` → 颜色控件自己就是胶囊（`● 底`），由外层按"胶囊行"排布；
         * 否则退回"标签 + 色块"的半行字段。
         * 胶囊文案用 `short`（单字）以塞进一行，`label`（完整名）进 tooltip。
         * `spec.onChange(v)` 会透传给 ColorField —— 批量弹窗靠它区分"没点过（不修改）"与"选了色"。 */
        const cf = ui.ColorField.create({
          value: value, title: spec.label, id: id,
          chip: !!spec.chip, label: spec.short || spec.label,
          onChange: typeof spec.onChange === 'function' ? spec.onChange : undefined
        });
        if (spec.chip) return { el: cf, read: () => cf.getValue(), key: spec.key };
        return { el: fieldBox(spec.label, cf), read: () => cf.getValue(), key: spec.key };
      }
      case 'select': {
        /** `chip` 的 select = **两态开关**（如 cellVerifyMatchMode：include ↔ exact）。 */
        if (spec.chip) {
          const onV = spec.onValue, offV = spec.offValue;
          const cb = h('input', { type: 'checkbox', id: id, checked: value === onV ? true : null });
          const el = chipEl(cb, spec.label, spec.hint, () => cb.checked);
          return { el: el, read: () => (cb.checked ? onV : offV), key: spec.key };
        }
        const sel = h('select', { class: 'kh-input', id: id });
        const options = spec.groupSource
          ? [h('option', { value: '', text: '（未分组）' })].concat((c.groups || []).map(g => h('option', { value: g.id, text: g.name || '(未命名)' })))
          : (spec.options || []).map(o2 => h('option', { value: o2.v, text: o2.t }));
        for (const op of options) sel.appendChild(op);
        sel.value = value == null ? '' : String(value);
        return { el: fieldBox(spec.label, sel), read: () => (spec.groupSource ? (sel.value || null) : sel.value), key: spec.key };
      }
      case 'int': {
        /* min/max/step 改为**字段可覆盖**（原来写死 40–600，那是 imgSize 的量纲）——
         * `noteFontSize`（正文字号）与 `imgOcrMax`（张数）共用这一条分支，写死的范围只会误导。
         * 不声明就沿用老值，既有字段渲染出的 DOM 一字不变。
         * 【2.0.2.7】值可以是**函数**（`fieldmap.js` 里的尺寸/字号就是这么写的）：范围只有一处真源
         * （`KH.Config` 的常量），而那张字段表在脚本加载期就构造、那时 Config 未必就位 ⇒ 惰性取。 */
        /* 名字按**它做的事**起（票 #52）：取值 + 空兜底 + 转字符串，不是夹边界（夹边界是 `input` 的 min/max）。 */
        const numOf = (v, fallback) => { const n = typeof v === 'function' ? v() : v; return n == null ? fallback : String(n); };
        const inp = h('input', {
          class: 'kh-input', type: 'number', id: id,
          min: numOf(spec.min, '40'),
          max: numOf(spec.max, '600'),
          step: numOf(spec.step, '1'),
          /* C5：原来硬编码「留空＝用全局默认尺寸」—— 但 `#fld-imgOcrMax`（每处最多＝**张数**）
           * 走的是同一条分支，提示写错了对象。改为优先用字段自己的 hint。 */
          title: spec.hint || '留空＝用全局默认', value: value === '' || value == null ? '' : String(value),
          placeholder: spec.inline ? '默认' : '留空＝默认'
        });
        /* 【2.0.2.7 需求②·二改】常态＝**一颗小按钮**（内容＝当前值，留空写「默认」），点它才在
         * 浮层里出数字框。样式直接复用「重要笔记」工具栏那一排（`.kh-mini-btn`：24px 高、细边框、
         * 悬停变品牌色、`title` 提示）—— 用户口径（m02566）"参考重要笔记的表格、图片、加粗之类的
         * 按钮，点击之后才能修改"。原来那枚胶囊是"标签"长相，跟工具栏按钮不像，也占地方。
         * 输入框本体（`#fld-imgSize` 这类 id / `type=number` / `coerce` 口径）一个字不改 ——
         * 装置与保存路径都直接取它，它只是**搬了家**：空闲时回到 `host` 里藏着。 */
        /* 【2.0.2.11 票 #64】`tool: true` 时这颗按钮要进富文本工具栏：文案带一个前缀字
         * （`A` 字号 / `▭` 图片尺寸），否则两颗都写「默认」时分不清谁是谁；完整字段名在 title 里。
         * 不带前缀的老字段文案不变（「默认 / 数值」）。 */
        const prefix = (spec.tool && spec.toolPrefix) ? String(spec.toolPrefix) : '';
        const shown = () => {
          const v = String(inp.value);
          if (!v) return prefix || '默认';
          return prefix + v;
        };
        const btn = h('button', {
          class: 'kh-mini-btn kh-num-btn', type: 'button',
          title: '点一下改「' + spec.label + '」', text: shown(),
          'aria-label': spec.label
        });
        const host = h('div', { class: 'kh-num-box' + (spec.tool ? ' kh-tool-field' : '') }, [btn]);
        /* 住进工具栏时容器不再有「标签」，字段名的解释只能靠 title 带（真机回归按容器读 tooltip） */
        if (spec.tool) host.title = spec.hint || spec.label;
        host.appendChild(inp);
        attachPop(btn, inp, host, () => { btn.textContent = shown(); });
        /* 工具栏里只要这颗按钮，不要再套一层「标签 + 控件」（那块标签没人看，宽度还翻倍） */
        if (spec.tool) return { el: host, read: () => KH.FieldMap.coerce(spec, inp.value), key: spec.key };
        const box = fieldBox(spec.label, host);
        return { el: box, read: () => KH.FieldMap.coerce(spec, inp.value), key: spec.key };
      }
      /* 【2.0.2.4 需求④ + 2.0.2.6 升级】「字段」专用控件：**可编辑的胶囊列表** + 一行后缀图例。
       * 为什么要预览：`!`/`%`/`^` 早就实现了却零提示（只出现在更新日志里），用户看不出自己写的那串
       * 被认成了什么。这里把「原文 → 逐段解析结果」当场摊开：每段一个胶囊（名字 + 后缀徽标），
       * `✕` 删掉那一段。
       * 【2.0.2.6 升级】输入框只承载**正在录/正在改的那一段**：回车把它收成胶囊（框随之为空，
       * 接着录下一段；用户口径："字段配置输入显示胶囊之后，输入框可以不保留内容"），点胶囊把那一
       * 段的原文载回框里改。已确定的段存在 `raw` 里 —— 没有待定内容时 `read()` **逐字返回 `raw`**
       * （与旧实现同值），有待定内容时也会把它带上（没回车就直接保存不会丢数据）。
       * 解析走 `KH.Fetch` 的同一份语法（见 `labelSegs`），不养第二套。
       * 存储契约一个字没变：`read()` 仍是**整串原文**（CSV 仍第 17 列、分隔符由 storage 归一）。 */
      case 'labels': {
        const inp = h('input', { class: 'kh-input', type: 'text', id: id, value: '', placeholder: spec.placeholder });
        const prev = h('div', { class: 'kh-lbl-preview' });
        /* 【2.0.2.10 票 #58】图例改**默认收起**：这段 151 字的语法说明常驻时实测 83px / 5 行，
         * 把「字段」控件撑到 135px，是这张卡里最显眼的一块灰字。信息一个字不删，只是搬到
         * `<details>` 里 —— 想知道后缀怎么写的人点一下，不想知道的人不必每眼都读一遍。 */
        const legend = legendEl();
        const box = h('div', { class: fldCls, title: hintTitle }, [
          h('label', { class: 'kh-fld-label', text: spec.label + (spec.required ? ' *' : ''), for: id }),
          inp, prev, legend
        ]);
        /* 状态机（待定段 / 段号 / 提交 / 改动通知）与候选词共用一份，见 `segEditor`；切段口径是标签自己的。 */
        const st = segEditor(inp, (s) => ((KH.Fetch && typeof KH.Fetch.splitLabelTokens === 'function') ? KH.Fetch.splitLabelTokens(s) : [String(s)]), value);
        /** 重画预览（唯一入口：输入时、编辑/删除后都走它）。 */
        const draw = () => {
          prev.textContent = '';
          for (const seg of labelSegs(st.displayRaw())) {
            prev.appendChild(labelChip({
              name: seg.name, suffix: seg.suffix,
              chipTitle: '点一下改这一段',
              delTitle: '删掉这一段：' + seg.raw,
              onDelete: () => {
                /* 按**原始段序号**删（不按文本删：`备注|备注` 这种重复段删一个才不会两个一起没） */
                st.commit();
                const list = st.parts();
                list.splice(seg.i, 1);
                st.raw = list.join('|');
                draw();
                st.notify();
              },
              onClick: () => {
                st.commit();
                const list = st.parts();
                if (seg.i >= list.length) return;   // 上面那次 commit 把段并掉了：没得改
                st.editIdx = seg.i;                 // 载回框里改；此时 read() 与改之前同值
                inp.value = list[seg.i];
                draw();
              }
            }));
          }
          inp.classList.toggle('is-editing', st.editIdx >= 0);
        };
        inp.addEventListener('input', draw);
        inp.addEventListener('keydown', (ev) => {
          if (!ev || ev.key !== 'Enter') return;
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          st.commit(); draw(); st.notify();
        });
        draw();
        return { el: box, read: () => st.displayRaw(), key: spec.key };
      }
      /* 【2.0.2.7 需求①】候选词控件（核心词 / 标题词 / 图片命中词共用）：常态只显**胶囊**，
       * 输入框藏在浮层里（点末尾的 `+` 打开），回车把这一段收成胶囊，点胶囊载回框里改。
       *
       * **怎么切**（2.0.2.11 票 #65 起：`|` 在**两种模式**下都是「多个词」的分隔符）：
       *   · 普通模式：每段按**字面量**编译（`compiler.js` 对每段 `escapeRegex`）——段里就算写了正则
       *     元字符，也只是普通字符；
       *   · 正则模式：每段**各自**当表达式编译（`compiler.js` 把多段拼成 `(?:a|b)`），胶囊之间互不影响。
       * 差别只在"每段怎么编译"，不再体现在"要不要切开"。
       * 这里默认**不解析后缀**（`#`/`%`/`^`）——在图片命中词与正则候选里那些是正文字符，照 `labels`
       * 那套解析会把用户的正则吃掉；只有 `spec.token`（抓取后续字段）才解析后缀并画徽标。
       *
       * 不变式与 `labels` 完全一致：没动过 ⇒ `read()` 逐字返回原串；有待定文本 ⇒ 也带上
       * （没回车直接保存不丢数据）。存储契约不变（仍是整串原文，分隔符由 storage 归一）。 */
      case 'cands': {
        /* `size: 1`：文本态把这个框整行显示时，输入框**默认 `size=20` 的内在宽度**会顺着卡片
         * 把整列撑宽（实测卡片正文 305 → 468、退出文本态后列已被 `min-width` 钉住不回缩）。
         * 视觉宽度由 CSS 的 `width: 100%` 决定，`size` 只用于内在宽度 ⇒ 设成 1 不影响任何观感。 */
        const inp = h('input', { class: 'kh-input', type: 'text', id: id, size: 1, value: '', placeholder: spec.placeholder });
        /* 【2.0.2.17 需求③】文本态改用 **textarea**：一整串候选在单行 `input` 里只能横向滚动，
         * 想改中段就得左右拖着看（用户原话：内容过长时输入框并不能完全展示，改成过长时默认展开输入框）。
         * `ta` 只在文本态露面，常态仍由 `inp`（浮层里编辑单段）与胶囊负责。 */
        const ta = h('textarea', { class: 'kh-input kh-cand-ta', rows: 1, spellcheck: 'false', autocomplete: 'off', hidden: true });
        const prev = h('div', { class: 'kh-lbl-preview' });
        const addBtn = h('button', {
          class: 'kh-cand-add', type: 'button',
          title: '加一个候选（也可以用 | 一次写多个）',
          text: '+'
        });
        const tip = h('div', { class: 'kh-cand-tip' });
        /* `data-for` 给自动化当稳定钩子：输入框藏在浮层里，e2e 要先点 `+` 才能往真框里打字 */
        /* 【2.0.2.7 需求①·二改】胶囊装在**一个输入框样子的框**里（用户口径 m02566：一个输入框，
         * 里面展示胶囊内容；点 `+` 才弹出小输入框编辑，回车回到展示模式）。空态把 placeholder
         * 画在框里 —— 否则"没内容"看起来不像一个空输入框。
         * `min-height: 30px` ＝普通输入框高 ⇒ 字段盒总高与相邻字段一致，`.kh-editor-sec-body`
         * 是 `align-items: flex-end`（components.css，靠**底边**对齐），盒高不等就会让「标题词」
         * 比旁边的「组合方向」低一截（真机回归量盒顶就是这个）。 */
        const ph = h('span', { class: 'kh-cand-ph', text: spec.placeholder || '' });
        /* 列表模式的框面**没有 `+`**：录入改走「修改」弹窗（用户 2026-11-02 口径） */
        const frame = h('div', { class: 'kh-cand-field' }, spec.listEdit ? [prev, ph] : [prev, ph, addBtn]);
        /* 【2.0.2.16 需求②】文本态：点框面**空白处** ⇒ 胶囊还原成**一整串文本**（`|` 分隔），
         * 回车 / 点框外再收成胶囊。为什么要有这条路：常态是胶囊，想整体改（粘贴一串、大改顺序、
         * 把已有的串原样看一遍）就只能一段一段在浮层里敲。顺带把"原文本里的 `|` 到底算不算分词"
         * 当面讲清楚（2.0.2.11 起两种模式都按 `|` 切，用户容易按字面理解成"或"）。 */
        let textMode = false;
        const textTip = h('div', {
          class: 'kh-cand-tip kh-cand-texttip', hidden: true,
          title: '| 是分隔符：这里的每个 | 都会拆成多个候选（不是正则的「或」）。回车或点框外收起为胶囊。',
          text: '| 是分隔符：这里的每个 | 都会拆成多个候选（不是正则的「或」）。回车或点框外收起为胶囊。'
        });
        const labelEl = h('label', { class: 'kh-fld-label', text: spec.label + (spec.required ? ' *' : ''), for: id });
        /* 【2026-11-02 需求】五个候选框的录入改成**弹窗列表**：标题行挂「修改」，框面只做只读展示，
         * 不再挂 `+`、也不画后缀徽标 —— 后缀只在这个列表里按原文回显与编辑。
         * 为什么不做成"每个词一个浮层"：这五个字段要管的是"这一格有哪些条目"，
         * 逐条点开浮层在几十条时没法总览，也没法一眼看出漏了哪个。 */
        const listBtn = spec.listEdit ? h('button', {
          class: 'kh-mini-btn kh-list-btn', type: 'button', text: '修改',
          title: '在弹窗里按行管理这一格的所有条目（可增、删、改）'
        }) : null;
        const kids = [inp, ta, frame, tip, textTip];
        /* 【2.0.2.11 票 #63】「抓取后续字段」沿用候选词的手感，但**默认不长大**：单行裁切，
         * 词多到看不全时点「展开」占整行（用户口径 m01713：「宽度高度都默认不变，超出隐藏超出部分，
         * 但支持手动展开/收起」）。展开态只是给盒子加 `.kh-fld-wide`，不另造一套渲染。
         * 后缀徽标同样只在 `spec.token` 时画（解析走 `labelSegs`，与「字段」控件同一份语法）。 */
        /* 【2.0.19.2 需求③】「展开/收起」按钮**已删**。用户口径 m02484：「完全可以把这个删掉呀。
         * 反正有修改按钮了。可以在修改弹窗里面看完整的。」所以多出来的词不再换行铺开，
         * 改成**单行收纳 + 省略号**（看全走「修改」弹窗：整列表能一次看全、还能批量改）。
         * `spec.clamp` 仍然保留 —— 盒子照旧带 `kh-cand-clamp`，那份 CSS 现在只负责"单行不换行"。 */
        /* 标签行保持原样：「修改」按钮就在标签这一行的右端（用户 m03024 原话「修改按钮的位置不要变」）。
         * 单行收纳改的是**框内**的胶囊排布（nowrap + 省略），不去动框外那一行。 */
        let headEl = labelEl;
        if (listBtn) headEl = h('div', { class: 'kh-fld-labelrow' }, [labelEl, listBtn]);
        /* 后缀图例跟着「修改」弹窗走：添加关键词的弹窗里不重复展示后缀相关内容 */
        if (spec.token && !spec.listEdit) kids.push(legendEl());
        const boxCls = fldCls + ' kh-cand-box'
          + (spec.clamp ? ' kh-cand-clamp' : '')
          + (spec.token ? ' kh-cand-token' : '');
        const box = h('div', { class: boxCls, 'data-for': id, title: hintTitle }, [headEl].concat(kids));
        /* 已确定整串 / 待定段 / 段号这一族交给 `segEditor`（与标签控件同一份实现，票 #52）；`modeOn` 是本字段自己的。 */
        /* `modeOn`：外层（关键词弹窗）**明确告知**的正则状态。控件构造时兄弟开关还没进 DOM
         * （`create()` 只造节点，挂载由调用方做），这时 `getElementById` 只能猜错；所以弹窗建完
         * 字段后会用 `_repaint(!!正则控件的值)` 把真值送进来 —— 没人送才自己查 DOM。 */
        let modeOn = null;
        /** 现在是不是「正则模式」：决定 `|` 是"或"还是普通字符 */
        const regexOn = () => {
          if (modeOn !== null) return modeOn;
          if (spec.regexAlways) return true;
          if (!spec.regexKey) return false;
          try {
            const el = document.getElementById((c.idPrefix || 'fld-') + spec.regexKey);
            return !!(el && el.checked);
          } catch (e) { return false; }   // 取不到兄弟开关（如单测垫片）⇒ 按普通模式算，最保守
        };
        /* 2.0.2.11 票 #65：两种模式**都按 `|` 切**，差别只在 `compiler.js` 对每段怎么编译
         * （普通模式 escape 成字面量、正则模式原样当表达式）⇒ 这里不再看 `regexOn()`。
         * `spec.token`（抓取字段）另有更严的切法：`KH.Fetch.splitLabelTokens` 认 `|` `｜`
         * 以及「不属于 `@表达式` 的逗号」—— 那是落盘口径，控件不许比它切得粗，否则
         * `应用截图@1,3` 会被显示成一个胶囊、保存后又变成两个字段（看着一个、存成两个）。 */
        const plainSplit = (s) => {
          const str = String(s == null ? '' : s);
          if (!str.length) return [];
          const S = KH.Scope;
          const out = (S && typeof S.splitTop === 'function')
            ? S.splitTop(str, '|')
            : str.split('|').map((one) => one.trim()).filter((one) => one.length);
          return out.length ? out : [str];
        };
        const tokenSplitter = spec.token && KH.Fetch && KH.Fetch.splitLabelTokens;
        /* 【2.0.3 需求②】`csvSplit`：这一格填的是**抓取字段名**（人习惯用逗号写多个），逗号也当分隔符。
         * 只有显式声明这个开关的字段才这么切 —— 另外四个候选框里的逗号是**正文字符**（关键词 `a,b`），
         * 跟着宽切就等于改口径。所以「一处改、全体一致」管的是控件与外壳，不是切分规则。 */
        const csvSplit = !!spec.csvSplit && !tokenSplitter;
        const split = tokenSplitter ? (s) => {
          const arr = KH.Fetch.splitLabelTokens(String(s == null ? '' : s));
          return (arr && arr.length) ? arr : plainSplit(s);
        } : !csvSplit ? plainSplit : (s) => {
          const str = String(s == null ? '' : s);
          const S = KH.Scope;
          /* 图片动态词与运行期同一套切分：除了括号里的逗号，`开发者^甲,乙@承诺函` 这类
           * 取值后缀里的逗号也是正文；普通逗号/顿号/分号仍可用来一次录入多个字段。 */
          if (S && typeof S.splitNeedTokens === 'function') {
            const arr = S.splitNeedTokens(str, knownFields());
            return arr.length ? arr : (str.length ? [str] : []);
          }
          if (S && typeof S.splitTop === 'function') {
            const arr = S.splitTop(str, ',，、;；|');
            return arr.length ? arr : (str.length ? [str] : []);
          }
          return plainSplit(str.replace(/[,，、;；]/g, '|'));
        };
        const st = segEditor(inp, split, value);
        /** 文本态高度跟着内容走（上限 9 行，再多就滚动）：进文本态是为了**改**，看不全就没意义。 */
        const autoGrow = () => {
          if (!textMode) return;
          try {
            ta.rows = 1;               // 先复位，scrollHeight 才反映真实内容高度
            /* 行高/内边距**实测**，不写死 20：CSS 里的 `font: inherit` 会把 `line-height` 重置，
             * 真机算出来是 23.1px（2.0.2.18 验收页实测）—— 硬编码 20 会让行数永远偏少。 */
            const cs = (window.getComputedStyle ? window.getComputedStyle(ta) : null);
            const lineH = (cs && parseFloat(cs.lineHeight)) || 20;
            const padY = cs ? ((parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)) : 0;
            const need = Math.max(0, (ta.scrollHeight || 0) - padY);
            ta.rows = Math.max(1, Math.min(9, need > 0 ? Math.ceil(need / lineH) : 1));
          } catch (e) { /* 垫片没有 layout：保持 rows=1 */ }
        };
        /** 重画胶囊（唯一入口：输入时、增删改后、正则开关翻动后都走它）。 */
        const draw = () => {
          prev.textContent = '';
          box.classList.toggle('is-texed', textMode);
          ta.hidden = !textMode;
          if (textMode) {
            /* 文本态：胶囊 / 占位让位给那块 textarea（宽度不变，见 CSS 的 `.is-texed:not(.is-open)`） */
            ph.hidden = true;
            textTip.hidden = false;
            tip.hidden = true; tip.textContent = '';
            inp.classList.remove('is-editing');
            autoGrow();
            return;
          }
          textTip.hidden = true;
          const list = split(st.displayRaw());
          for (let i = 0; i < list.length; i++) {
            /* `spec.token`（抓取后续字段）：每段本来就带 `#`/`%`/`^` 后缀 ⇒ 胶囊名取解析后的 label、
             * 后缀画成徽标（用户口径 m01713：词的数量多也能看清各自的后缀）。解析走 `labelSegs`，
             * 与「字段」控件同一份语法；没写后缀时它就是原串。
             * 【2.0.6.1 需求②】`suffixChip`（图片动态词）：这框填的也是**抓取字段名**（可带
             * `!`/`^` 等修饰），后缀同样不参与命中 —— 画成徽标才看得见"名字是名字、修饰是修饰"，
             * 否则用户会以为 `开发者 ! ^高价` 整串都要在图里出现。 */
            const tok0 = (spec.token || spec.suffixChip || spec.kvSuffix)
              ? (labelSegs(list[i], { kv: spec.kvSuffix })[0] || { name: list[i], suffix: '' })
              : { name: list[i], suffix: '' };
            /* 【2.0.7.2 需求④】原先这里还有一条 `suffixHide`（图片动态词只显示名字、不画后缀徽标，
             * 因为 2.0.7.1 认定"后缀只用来认出字段名、不改取值"）。那个认定本轮被推翻：
             * 后缀在这一格**真生效**（`开发者^高价` 先裁出 `a公司` 再比），所以徽标必须画出来 ——
             * 一个"能改取值"的后缀却画成名字的一部分，用户没法判断自己到底配了什么。
             * 分支已删：现在只有"画徽标"一种口径，不再有第二个开关。 */
            const tok = tok0;
            /* 【2026-11-03 需求 m00625】图片命中词 / 图片动态词在「添加关键词」里**只显示词条名**：
             * `@指向字段` 与后缀都只在「修改」弹窗里看。`labelSegs` 的 kv 分支只剥 `#表`，
             * `一对一@应用名称` 这种会整串当名字 ⇒ 这里再把 `@字段` 与后缀剥掉，只留 label。 */
            const chipName = (spec.listEdit && spec.kvBatch) ? kvDisplayName(list[i], {
              /* 图片固定词整格都是正则：`.*`、`^`、`$`、`+` 都是表达式本身，不能拿去按
               * 抓取字段的取值后缀解析。图片动态词填的是字段名，后缀仍要按原口径剥成徽标。 */
              regex: !!(spec.regexAlways && !spec.suffixChip),
              known: knownFields()
            }) : tok.name;
            prev.appendChild(labelChip({
              name: chipName,
              /* 【2026-11-02 需求】列表模式：框面只显示条目名，**不画后缀徽标** ——
               * 后缀内容一律进「修改」弹窗看（否则这一格看起来还是一堆 "#图3 / @截图"）。 */
              suffix: spec.listEdit ? '' : tok.suffix,
              /* 【2.0.19.2 需求③】悬停就给出**完整原文**（含后缀/指向），长词被省略号截断后能看全；
               * 以前这里是一句泛化提示，等于把「看清这一条」的唯一通路也堵上了。 */
              chipTitle: spec.listEdit ? list[i] : '点一下改这一个候选',
              delTitle: '删掉这个候选：' + list[i],
              onDelete: () => {
                /* 先 commit（把待定文本并进 `raw`）再按序号删：段序号才是稳的 */
                st.commit();
                const arr = st.parts();
                arr.splice(i, 1);
                st.raw = arr.join('|');
                draw(); st.notify();
              },
              onClick: () => {
                /* 列表模式：点胶囊＝打开列表（不再逐段弹小浮层） */
                if (spec.listEdit) { openList(); return; }
                st.commit();
                const arr = st.parts();
                if (i >= arr.length) return;   // 上面那次 commit 把候选并掉了：没得改
                st.editIdx = i;
                inp.value = arr[i];
                draw();
                openPop(true);                 // 浮层锚在稳定的 `+` 上（胶囊刚被这次 draw 重建过）
              }
            }));
          }
          /* 普通模式下 `|` 不是"或"：值里真出现 `|` 时当场说清楚（否则用户以为配了好几个词） */
          ph.hidden = list.length > 0;      // 框里有胶囊就不必再摆占位文字
          /* 与 `labels` 同一约定：正在改某一段时输入框带 `is-editing`（浮层里也认得出"在改哪一段"） */
          inp.classList.toggle('is-editing', st.editIdx >= 0);
          /* 普通模式下每段都是**字面量**：段里写了正则式子（`\d+`、`.*`、`(a|b)`）时提醒一句，
           * 否则用户会以为已经生效。2.0.2.11 票 #65 起 `|` 已经是分隔符，不再需要提醒"| 不是或"。
           * 【2.0.6.1 需求②】图片动态词（`suffixChip`）**不出这句**：它填的是抓取字段名，
           * 后缀本来就不是匹配内容（`!`/`^` 是取值修饰），拿"正则不生效"去吓它纯属错位；
           * 而且它的匹配本来就不是字面匹配（大小写不敏感、非全词、剔空白，见 `img-ocr.js` 的 judge）。 */
          const warn = !spec.token && !spec.suffixChip && !regexOn() && /[\\^$.*+?()[\]{}]/.test(String(st.raw));
          tip.hidden = !warn;
          /* 【2.0.19.2 需求③】没有「展开」按钮了，这里不再判溢出 */
          tip.textContent = warn ? '普通匹配按字面找词：这里写的 . * + ? ( ) [ ] { } \\ ^ $ 都只是普通字符；要当正则用请勾上「正则」' : '';
          /* 【2.0.7.2 需求①·根因】把**当前整串**挂到框上：别的控件（尤其同一张表单里的
           * 「抓取后续字段」）要靠它知道"到底配了哪些字段"。为什么不能读 `input.value`：
           * 候选框常态是**胶囊**，那个 `input` 只活在点 `+` 弹出的小浮层里、平时是空的 ——
           * 读它永远得到空串 ⇒ 批量弹窗的「设为该字段」下拉框恒为灰、`@截图` 被当普通词
           * （用户报的正是这两条）。`draw()` 是唯一重画入口，所以这里永远不会读到旧值。 */
          try { box.setAttribute('data-raw', st.displayRaw()); } catch (e) { /* 垫片没有 setAttribute 就算了 */ }
        };
        /** 进文本态：把已确定的整串摊进 textarea（`|` 原样保留，`read()` 仍返回原文） */
        const enterText = () => {
          st.commit();                 // 先把浮层里的待定段收进 raw
          textMode = true;
          ta.value = st.raw == null ? '' : String(st.raw);
          draw();
          try { if (typeof ta.focus === 'function') ta.focus(); if (typeof ta.select === 'function') ta.select(); } catch (e) { /* 垫片没有 focus/select：不影响值 */ }
        };
        /** 出文本态：把那段文本收成 raw（切段交给 `split`，与胶囊同一份口径） */
        const exitText = () => {
          if (!textMode) return false;
          st.raw = String(ta.value == null ? '' : ta.value);
          st.editIdx = -1;
          ta.value = '';
          textMode = false;
          draw();
          return true;
        };
        /** 点 `+` / 点框面空白处 ＝ **新录一个候选**：先把上一段的待定文本（或文本态）收起来 */
        const startNew = () => {
          exitText();                  // 文本态先落盘，否则下面那次 commit 会把它丢掉
          st.commit();                 // 先把上一段的待定文本收起来
          st.editIdx = -1; inp.value = '';
          draw();
        };
        const openPop = attachPop(addBtn, inp, box, () => draw(), startNew);
        /**
         * 【2026-11-02 需求】「修改」弹窗：把这一格的条目摊成**按行的列表**，整批查看 / 增 / 删 / 改。
         * · 写回只改这一格自己的整串（仍是 `|` 连接的原文），存储格式与字段语义都不变；
         * · 后缀不拆控件，直接按原文显示在行里 —— 这五个字段的后缀语法本来就各不相同，
         *   在这里重造一套表单只会和 `fetch.js` 的解析口径二次漂移；
         * · `dirty` 为假时**不写回**：打开看一眼再点保存，绝不能把原串的空格/分隔符归一掉。
         */
        let listModal = null;
        /**
         * 【2026-11-03 需求】「修改」弹窗 = 这一格**唯一的管理入口**（原「批量」并进来，用户口径
         * 「这是一个东西」）。三种行型各管各的：
         *   · 普通词（核心词 / 标题词）：每行一个词，只增删改；
         *   · 图片命中词 / 图片动态词（`kvBatch`）：每行还要管 `@指向` 与 `#表`。指向不再把
         *     `@截图@名称` 摊在行里（字段一多就读不动），改成「可搜索 + 多选」的面板，行里只显示摘要；
         *   · 抓取后续字段（`token`）：后缀不再手敲，行里点「后缀：…」展开结构化编辑器
         *     （取哪一格 / 值格位置 / 取什么内容 / 怎么清理），并能拿一段原文试「取到」什么。
         * 写回：没动过的行一个字节都不碰（原串的空格与分隔符原样保留）；只有新增行时才整串重排。
         */
        const openList = () => {
          exitText();
          st.commit();
          return openListWorkbench({
            spec: spec,
            known: knownFields(),
            fetchFields: (fetchSpecsSeen || []).map((f) => Object.assign({}, f)),
            origRaw: String(st.raw == null ? '' : st.raw),
            box: box,
            mount: (() => {
              try {
                const r = (typeof box.getRootNode === 'function') ? box.getRootNode() : null;
                return (r && r !== document && r.host) ? r : null;
              } catch (e) { return null; }
            })(),
            applyRaw: (out) => {
              st.raw = out;
              st.editIdx = -1;
              inp.value = '';
              draw();
              st.notify();
            }
          });
        };
        /** 已配置的抓取字段裸名 —— 作用域的**唯一合法取值**（取同表单「抓取后续字段」控件现算）。
         *  查找必须落在**控件自己的根**上：页面编辑器的弹窗挂在 Shadow DOM 里，
         *  `document.getElementById` 在那边永远找不到（那会让 `@字段` 全被当成普通词）。
         *  取不到（单测垫片没有真的 `getElementById` / 控件还没挂进表单）⇒ 空表 ⇒ 所有 `@…`
         *  都按普通词处理，正是"老配置零影响"要的行为，也保证这条路永不抛。 */
        /* 【2.0.8.21 缺陷③】`knownFields()` 顺手把「抓取后续字段」的原始串留在这里，
         * 供诊断条解析值规格（`#图` / `@0` 这类取不到文字的配置）。必须声明在 `knownFields`
         * **之前**、且在 `control` 作用域里：写进 `openList` 会造成 TDZ / 隐式全局，
         * 赋值抛错被 `catch` 吞掉 ⇒ `known` 恒空 ⇒ 所有 `@字段` 都被报成"没配过"。 */
        let fetchRawSeen = '';
        /* 【2.0.16.8 · m21072】每个抓取字段的值规格（只为了判断「这个字段会不会出图」）：
         * 与 `fetchRawSeen` 同一次解析得出，避免指向面板再解析一遍字串、两处口径分叉。 */
        let fetchSpecsSeen = [];
        const knownFields = () => {
          try {
            let root = document;
            try {
              const r = (typeof box.getRootNode === 'function') ? box.getRootNode() : null;
              if (r && r !== document && typeof r.getElementById === 'function') root = r;
            } catch (e) { root = document; }
            const wantId = (c.idPrefix || 'fld-') + 'fetchLabels';
            /* 【2.0.7.2 需求①·根因】候选框的真实值在**框的 `data-raw`** 上（胶囊态时那个
             * `input` 是空的）。原来只读 `el.value` ⇒ 恒空 ⇒ 下拉框灰、`@字段` 不算作用域。
             * 先找 `[data-for=id]` 的框面（`cands`/`labels` 都挂这个钩子），取不到再退回 `input.value`。 */
            let raw = '';
            try {
              const face = (root && typeof root.querySelector === 'function')
                ? root.querySelector('[data-for="' + wantId + '"]') : null;
              if (face && typeof face.getAttribute === 'function') raw = String(face.getAttribute('data-raw') || '');
            } catch (e) { raw = ''; }
            if (!raw) {
              const el = (root && typeof root.getElementById === 'function') ? root.getElementById(wantId) : null;
              if (el) raw = String(el.value == null ? '' : el.value);
            }
            /* 【2.0.8.21 缺陷③】把原文留给诊断条去解析值规格（`#图` / `@0` 这类取不到文字的配置）。 */
            fetchRawSeen = raw;
            const F = KH.Fetch;
            fetchSpecsSeen = [];
            if (!raw || !F || typeof F.parseLabels !== 'function') return [];
            const out = [];
            for (const it of (F.parseLabels(raw) || [])) {
              const n = String((it && it.label) || '').trim();
              if (n && out.indexOf(n) < 0) out.push(n);
              if (n) fetchSpecsSeen.push({ name: n, noImg: !!it.noImg, imgOnly: !!it.imgOnly, imgLimit: it.imgLimit || '', imgPick: it.imgPick || null });
            }
            return out;
          } catch (e) { return []; }
        };
        if (listBtn) {
          listBtn.addEventListener('click', (ev) => {
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
            openList();
          });
        }
        /* 框面本身也可点（像真输入框那样"点哪儿都能开始录入"）；胶囊与 `+` 各自有主，别抢它们的活。
         * `closest('...[kh-]...')` 在本仓库是机械红线（meta-check），祖先查找统一走 `dom.js` 的 `upClass`
         * （票 #52：这一圈原先与 `rich-editor.js` 各手写了一份）。`frame` 是边界 —— 框里的胶囊算"点了框"，
         * 框外的同 class 一律不算。 */
        const inNode = (t, cls) => !!D().upClass(t, cls, frame);
        frame.addEventListener('click', (ev) => {
          if (inNode(ev.target, 'kh-lbl-chip') || inNode(ev.target, 'kh-cand-add')) return;
          /* 禁用态（`setDisabled` 只把 input 设成 disabled，不像富文本那样有点击拦截）：进去也打不了字 ⇒ 不进 */
          if (box.classList.contains('is-disabled')) return;
          /* 列表模式：点框面任意位置（含胶囊）＝打开「修改」弹窗；不再有行内文本态 */
          if (spec.listEdit) { openList(); return; }
          /* 【2.0.2.16 需求②】点框面空白处 = **还原成文本**（不再是"新录一个候选"）：
           * 常态胶囊适合逐个改，整串改（粘贴、看全、调顺序）需要一行能直接编辑的文本。
           * 新录一个候选仍然有入口 —— 右边那颗 `+`。 */
          enterText();
        });
        /* 回车 = "这一段录完了"：收进 `raw` 并清空输入框（与「字段」控件同一手感）。
         * 浮层由 `attachPop` 那颗 keydown 监听顺手关掉，这里只管把值收好。 */
        inp.addEventListener('keydown', (ev) => {
          if (!ev || ev.key !== 'Enter') return;
          /* 文本态：回车就是把这一整串收成胶囊（`|` 切段），与浮层里"回车收这一段"同一手感 */
          if (textMode) { if (typeof ev.preventDefault === 'function') ev.preventDefault(); exitText(); st.notify(); return; }
          st.commit(); draw(); st.notify();
        });
        /* 文本态那块 textarea：回车收（**不换行** —— `|` 才是分隔符，换行没有语义）、Esc 放弃这次改动、边打边长高 */
        ta.addEventListener('keydown', (ev) => {
          if (!ev) return;
          if (ev.key === 'Enter') {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            exitText(); st.notify();
          } else if (ev.key === 'Escape') {
            ta.value = st.raw == null ? '' : String(st.raw);
            exitText(); st.notify();
          }
        });
        ta.addEventListener('input', () => { autoGrow(); });
        /* 文本态下点框外 / 滚走 / 关弹窗都会先 blur：值先落盘，别让用户的输入停在"没提交"的状态 */
        inp.addEventListener('blur', () => { if (textMode) { exitText(); st.notify(); } });
        ta.addEventListener('blur', () => { if (textMode) { exitText(); st.notify(); } });
        draw();
        return {
          el: box,
          /* 文本态下 `ta.value` **就是**整串（再走 `st.displayRaw()` 会把待定段多拼一遍 ⇒ 值重复），
           * 所以这一支单独读；两种态的返回值都是"整串原文"（存储契约不变）。 */
          read: () => (textMode ? String(ta.value == null ? '' : ta.value) : st.displayRaw()),
          key: spec.key,
          /* 供外层（关键词弹窗）把「正则」开关的真值告诉它，并在开关翻动时重画 */
          _repaint: (on) => { if (typeof on === 'boolean') modeOn = on; draw(); },
          /* 列表修改入口（`listEdit` 的五个候选框才有；原来是「修改」+「批量」两个弹窗） */
          _list: spec.listEdit ? openList : null
        };
      }
      default: {
        /* `placeholder: spec.placeholder`（**不兜 `|| ''`**）：没声明占位的字段就**真的没有**
         * 这个属性 —— `h()` 对 null/undefined 直接跳过（dom.js）。写成 `''` 会在 DOM 里
         * 留下一个空 placeholder，C4 的判定（"空值时不再恒显占位"）就没法用属性判死了；
         * 渲染效果一样（空串也什么都不显示），但语义干净。 */
        const inp = h('input', { class: 'kh-input', type: 'text', id: id, value: value == null ? '' : String(value), placeholder: spec.placeholder });
        return { el: fieldBox(spec.label + (spec.required ? ' *' : ''), inp), read: () => inp.value, key: spec.key };
      }
    }
  }

  /**
   * 「已确定整串 + 一段待定文本」的状态机（票 #52：`labels` 与 `cands` 曾各写一份逐字相同的实现，
   * 改一处必忘另一处）。两分支**唯一**的差别是**怎么切段** —— `split` 由调用方注入：
   * 标签按分隔符 + 后缀解析、候选按正则模式的 `|`；其余（编辑中段号、预览整串、提交、改动通知）
   * 必须一模一样，否则两个控件手感各走一路。
   * 为什么返回对象而不是闭包变量：`draw()` 里要改段号、要换整串（`st.editIdx = i` / `st.raw = …`）。
   */
  function segEditor(inp, split, initial) {
    const st = { raw: initial == null ? '' : String(initial), editIdx: -1 };   // ≥0 = 正在改第几段
    const parts = () => (String(st.raw).length ? split(st.raw) : []);
    const pending = () => (String(inp.value).length ? split(inp.value) : []);
    st.parts = parts;
    /** 当前"会存下去"的整串：没有待定/编辑 ⇒ 原样返回 `raw`（一个字都不动）。 */
    st.displayRaw = () => {
      const t = pending();
      if (st.editIdx < 0 && !t.length) return st.raw;
      const list = parts();
      if (st.editIdx >= 0) list.splice(st.editIdx, 1, ...t);
      else for (const one of t) list.push(one);
      return list.join('|');
    };
    /** 把待定内容收进 `raw` 并清空输入框（回车、点胶囊、✕ 之前都先落一下，段序号才稳定）。 */
    st.commit = () => { st.raw = st.displayRaw(); st.editIdx = -1; inp.value = ''; };
    /** 让外层（弹窗的"改动过"标记等）也收到一次改动通知；调度器不支持就算了。 */
    st.notify = () => {
      try { if (typeof inp.dispatchEvent === 'function') inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { /* 无 Event 构造器：上面的 draw() 已经画好了 */ }
    };
    return st;
  }

  /**
   * 【2.0.2.4 需求④】「抓取字段」原文 → 逐段解析结果（供胶囊预览用）。
   *
   * **语法只有一份**：解析一律走 `KH.Fetch.splitLabelTokens` / `parseLabelSpec`（抓取实现本体），
   * 这里只负责把结果排成界面要看的样子（名字 + 后缀串）。`KH.Fetch` 缺席时（理论上不会——
   * options.html 已加载它）退回"整串当一个名字"，宁可少画徽标，也不在这里养第二套后缀语法。
   *
   * @returns {Array<{i:number, raw:string, name:string, suffix:string}>} `i` = 原始段序号（删段用）
   */
  /** 「添加关键词」里 kv 词条的**显示名**：去掉 `@指向字段`、`#表` 与后缀，只留词条本身。
   *  存储串一个字节不动 —— 这是纯展示口径（用户 m00625：指向只在「修改」弹窗里看）。 */
  function kvDisplayName(raw, opts) {
    const o = opts || {};
    let s = String(raw == null ? '' : raw).trim();
    /* 图片固定词恒为正则，只剥运行时同样认的 `#表`/`#比` 与「确实配过的 @字段名」。
     * 正则里的 `@`（例如邮箱）与 `.*`、`^`、`+` 原样留在展示名里；存储值本来就没动。 */
    if (o.regex && KH.Scope && typeof KH.Scope.splitChip === 'function') {
      try {
        const parsed = KH.Scope.splitChip(s, o.known || []);
        const name = String((parsed && parsed.name) || '').trim();
        if (name) return name;
      } catch (e) { /* 退回普通展示 */ }
    }
    const Sc = KH.Scope;
    if (Sc && typeof Sc.splitChip === 'function') {
      /* 动态词同样按判定侧口径剥：只剥顶层、确实配过的 @字段，括号里的 @/|/逗号是字段名正文。
       * 旧的 `/@...$/` 会把「邮箱（qq@163.com）」从括号中间截断。 */
      const parsed = Sc.splitChip(s, o.known || []);
      const name = String((parsed && parsed.name) || '').trim();
      if (name) s = name;
    } else {
      for (;;) {
        const cm = KV_CMP_RE.exec(s);
        if (cm) { s = s.slice(0, cm.index).trim(); continue; }
        const mm = KV_MARK_RE.exec(s);
        if (mm) { s = s.slice(0, mm.index).trim(); continue; }
        break;
      }
      for (;;) {
        const m = /@\s*([^@\s]+)$/.exec(s);
        if (!m) break;
        s = s.slice(0, m.index).trim();
      }
    }
    const F = KH.Fetch;
    if (F && typeof F.parseLabelSpec === 'function') {
      try {
        const sp = F.parseLabelSpec(s);
        if (sp && sp.label) return String(sp.label).trim();
      } catch (e) { /* 退回裸串 */ }
    }
    return s;
  }

  function labelSegs(raw, opts) {
    const F = KH.Fetch;
    const s = raw == null ? '' : String(raw);
    const kv = !!(opts && opts.kv);
    const toks = (F && typeof F.splitLabelTokens === 'function') ? F.splitLabelTokens(s) : [s];
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      /* 【2.0.7.1 需求③】`#表` 是「这个命中词要往重要笔记的抓取表补行」的标记，不是名字的一部分；
       * 剥成徽标才看得见"词是词、标记是标记"（此前它跟着词一起当名字，和隔壁框的后缀画法两副面孔）。 */
      if (kv) {
        let rest = String(tok);
        let badge = '';
        for (;;) {
          const cm = KV_CMP_RE.exec(rest);
          if (cm) { badge = '#比' + badge; rest = rest.slice(0, cm.index).trim(); continue; }
          const mm = KV_MARK_RE.exec(rest);
          if (mm) { badge = '#表' + badge; rest = rest.slice(0, mm.index).trim(); continue; }
          break;
        }
        if (badge && rest) { out.push({ i: i, raw: tok, name: rest, suffix: badge }); continue; }
      }
      const spec = (F && typeof F.parseLabelSpec === 'function') ? F.parseLabelSpec(tok) : null;
      if (spec) {
        if (!spec.label) continue;                     // 空段（结尾多个 `|`、或只写了后缀）不画胶囊
        out.push({ i: i, raw: tok, name: spec.label, suffix: (typeof F.suffixTextOf === 'function' ? F.suffixTextOf(spec) : '') });
      } else if (String(tok).trim()) {
        out.push({ i: i, raw: tok, name: String(tok), suffix: '' });
      }
    }
    return out;
  }

  /* ==========================================================================
   * 【需求】「图片固定词 / 图片动态词」词条的**批量解析与写回**
   * --------------------------------------------------------------------------
   * 用户原话：「这个词多时候不会管理。最好能够批量处理（批量改通用，还是针对某个字段抓取到的
   * 图片。#表，也是最好能批量修改。）」
   *
   * **口径只有一份**：`#表` 必须挂在词条**最末**，`@字段名` 只有命中**已配置的抓取字段裸名**
   * 才算作用域（否则整段当普通词 ⇒ 老配置零影响）—— 这就是 `src/features/img-ocr.js` 的
   * `kvChips` / `splitScope` 那两条语义。这里镜像成同一套纯函数，原因是**管理端拿不到那份实现**：
   * `options.html` 的 script 清单里没有 img-ocr.js。这与 `fetch.js` 里 `normalizeLabels` 的处境
   * 一样（"同一语义的第二个必需实现"，不是漏改）。
   * 锁口径的是 `tests/specs/imgkw-batch.test.js`：把这里的解析结果与 `KH.ImgOcr` 的
   * `scopedRaw / stripKvMarks / kvWords` 链逐条对账 —— 那边改口径，这里当场红。
   * ponytail: 同一语义的第二份实现（约 120 行），天花板是"改 img-ocr 必须同时看这里"；
   *   升级路径：把 img-ocr.js 的纯函数段拆成独立文件（去掉 L1549 的 `KH.features.register`
   *   载入副作用），管理端与内容端共用一份即可删掉这段镜像。
   */
  const KV_MARK_RE = /(?:#|＃)\s*(?:表|kv)\s*$/i;
  /* 【2.0.11 需求】`#比`：**逐词**的比对标记（同一张图上打了标记的项都得在）。与 `#表` 独立、可连写。 */
  const KV_CMP_RE = /(?:#|＃)\s*(?:比|cmp)\s*$/i;
  /* 【2026-11-16 用户拍板·方案 A】抓取后续字段之间的比对：`开发者#比=著作权人`。
   * 和图片词上的 `#比` 是同一套标记，但抓取字段这一侧**必须带对象**（用户原话
   * 「配置对比，必须指定对象」）——所以这里连 `=xxx` 一起剥，剥完才知道和谁比。 */
  const FETCH_CMP_RE = /(?:#|＃)\s*(?:比|cmp)\s*(?:=\s*([^|｜\s~@#!%^]+))?\s*$/i;
  const KV_TAIL_SEP_RE = /(?:#|＃)\s*(?:表|kv|比|cmp)([\s,，、;；]+)/gi;
  const KV_AT_RE = /@([^@\s]+)$/;

  /** 切词：与 `img-ocr.js` 的 `kvChips` 同口径（`|`/`｜` 永远切一刀，`#表` 后面跟分隔符也切） */
  function kvChips(raw) {
    const out = [];
    const S = KH.Scope;
    const segs = (S && typeof S.splitTop === 'function')
      ? S.splitTop(raw, '|｜')
      : String(raw == null ? '' : raw).split(/[|｜]/);
    for (const seg of segs) {
      let rest = seg;
      for (;;) {
        KV_TAIL_SEP_RE.lastIndex = 0;
        const m = KV_TAIL_SEP_RE.exec(rest);
        if (!m) break;
        const at = m.index + m[0].length - m[1].length;
        if (m.index + m[0].length >= rest.length) break;
        out.push(rest.slice(0, at));
        rest = rest.slice(at).replace(/^[\s,，、;；]+/, '');
        if (!rest) break;
      }
      if (rest) out.push(rest);
    }
    return out.map((c) => c.trim()).filter(Boolean);
  }

  /** 字段名比较：与 `img-ocr.js` 的 `sameField` 同口径（去空白、去首尾、小写） */
  function kvSameField(a, b) {
    const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '').trim().toLowerCase();
    const x = norm(a);
    return !!x && x === norm(b);
  }

  /**
   * 整串 → 词条行（弹窗列表的数据源）。
   * @param {string} raw 字段原文
   * @param {Array<string>} known 已配置的抓取字段裸名；空表 ⇒ 所有 `@…` 都按普通词
   * @returns {Array<{raw:string, name:string, scope:string, mark:boolean}>}
   *   `raw` 是**原文那一段**（写回时靠它定位，`|` 两侧的空格也因此不会被归一）；
   *   `scope` 取的是 `known` 里的规范值（与 `splitScope` 一致）
   */
  function kvRows(raw, known) {
    const ks = (known || []).filter(Boolean);
    return kvChips(raw).map((chip) => {
      /* 尾部两个逐词标记都剥掉（顺序不限）：`#表` 进表、`#比` 比对 */
      let body = chip;
      let mark = false;
      let cmp = false;
      for (;;) {
        const cm = KV_CMP_RE.exec(body);
        if (cm) { cmp = true; body = body.slice(0, cm.index).trim(); continue; }
        const mm = KV_MARK_RE.exec(body);
        if (mm) { mark = true; body = body.slice(0, mm.index).trim(); continue; }
        break;
      }
      let name = body.trim();
      /* 【2.0.7.2 需求①】一个词**可以连写多个** `@字段名`（`一对一@截图@名称`）：从后往前剥，
       * 只要有一个不是真配过的字段名就停手（剩下那段含 `@` 按普通词，老配置零影响）。
       * 与 img-ocr.js 的 `splitScope` 同口径，门禁在 tests/specs/imgkw-batch.test.js。 */
      const scopes = [];
      if (KH.Scope && typeof KH.Scope.splitChip === 'function') {
        /* 与判定侧同一套解析：字段名可含空白或分隔符。 */
        const parsed = KH.Scope.splitChip(body, ks);
        scopes.push.apply(scopes, parsed.scopes || []);
        name = parsed.name || '';
      } else {
        for (;;) {
          const at = KV_AT_RE.exec(name);
          if (!at) break;
          let hit = '';
          for (const k of ks) { if (kvSameField(k, at[1])) { hit = k; break; } }
          if (!hit) break;
          if (scopes.indexOf(hit) < 0) scopes.unshift(hit);
          name = name.slice(0, at.index).trim();
        }
      }
      return { raw: chip, name: name, scopes: scopes, scope: scopes.join(','), mark: mark, cmp: cmp };
    });
  }

  /**
   * 改一条词条：`@字段` 在前、`#表` 在后（标记必须收尾，否则读的时候不算）。
   * @param {object} row `kvRows` 的一行
   * @param {{scope:*, mark:*}} o 省略的键＝保留原样；`scope` 给 `null`/`''` ＝ 设为通用
   * @returns {string|null} 解析不出名字的怪词条返回 null（不参与改写，也不能被抹成空串）
   */
  function kvPatch(row, o) {
    const p = o || {};
    if (!row || !row.name) return null;
    const scopes = (p.scopes === undefined) ? (row.scopes || []) : (p.scopes || []);
    const mark = (p.mark === undefined) ? row.mark : !!p.mark;
    const cmp = (p.cmp === undefined) ? row.cmp : !!p.cmp;
    /* 写回顺序：名字 + `@指向` + `#表` + `#比`（解析端从末尾逐个剥，两种标记顺序其实都认） */
    return row.name + scopes.map((s) => '@' + s).join('') + (mark ? '#表' : '') + (cmp ? '#比' : '');
  }

  /**
   * 写回整串：**只换被点名的那几行，其余一个字不动**（`|` 写法、两侧空格、`｜` 都原位保留）。
   * @param {string} raw 字段原文
   * @param {Array} rowsIn `kvRows(raw, known)` 的结果（顺序即原文顺序）
   * @param {Array<string|null>} next 与 `rowsIn` 等长；`null`/省略＝这一行不动，`''`＝删掉这一行
   *   （连它紧邻的一个分隔符一起收走，否则会留下 `a||c` 这种看着像"空词"的脏数据）
   */
  function kvApply(raw, rowsIn, next) {
    const str = String(raw == null ? '' : raw);
    const list = rowsIn || [];
    const nx = next || [];
    const spans = [];
    let from = 0;
    for (let i = 0; i < list.length; i++) {
      const chip = list[i].raw;
      /* `kvChips` 是按原文顺序切出的独立片段 ⇒ 从上一个片段末尾往后找，命中的必定是本段
       * （同一个词重复出现也对得上：游标已经推过去了）。找不到就退回"按 `|` 重排"。 */
      const at = str.indexOf(chip, from);
      if (at < 0) {
        return list.map((r, k) => (nx[k] == null ? r.raw : nx[k])).join('|');
      }
      const v = nx[i];
      let s0 = at;
      let s1 = at + chip.length;
      if (v === '') {
        const after = /^[ \t]*[|｜][ \t]*/.exec(str.slice(s1));
        if (after) s1 += after[0].length;
        else {
          const before = /[|｜][ \t]*$/.exec(str.slice(0, s0));
          if (before) s0 -= before[0].length;
        }
      }
      if (v != null) spans.push({ s: s0, e: s1, text: v });
      from = at + chip.length;
    }
    if (!spans.length) return str;              // 一个都没改 ⇒ 逐字原样（往返一致靠这一行）
    let out = '';
    let pos = 0;
    for (const sp of spans) { out += str.slice(pos, sp.s) + sp.text; pos = sp.e; }
    return out + str.slice(pos);
  }

  /**
   * 抓取字段后缀 → **落盘语法**（`suffixTextOf` 拼的是给人看的展示串，两者一一对应）。
   * 按 `parseLabelSpec` 剥离顺序倒着写（`#` → `@` → `!` → `~` → `^` → `%` → `*`）：解析端从末尾逐个剥，
   * 所以这个顺序写出来能被原样读回。空串＝这个字段不写任何后缀。
   * 显示选项 `~` 写在锚点之前（旧写法 `^(~` 仍兼容解析），规范新写法如 `~^(`。
   *
   * 【2.0.8.14 需求①】旧实现只拼到 `%` 就收工 —— 交互面板里勾的「只显示一行（`~`）」
   * 与「做成超链接（`*`）」保存后整条丢失（手打能生效，是因为原文进了 `name` 被原样拼回去）。
   * `~` 必须写在 `*tpl` **之前**：解析端先剥 `*`（模板一直吃到行尾）再剥 `~`。
   */
  function suffixOf(it) {
    if (!it) return '';
    let s = '';
    if (it.noImg) s = '#0';
    else if (it.imgPick && it.imgPick.length) s = '#' + (it.imgOnly ? '图' : '') + it.imgPick.join(',');
    else if (it.imgOnly) s = it.imgLimit ? '#图' + it.imgLimit : '#图';
    else if (it.imgLimit) s = '#' + it.imgLimit;
    else if (it.simple) s = '#1';
    /* 【2.0.19.3 · m03229 ②④】字段级的两条 `#` 标记：`#占` / `#期[=别名]`（解析端从末尾逐个剥，顺序随意） */
    if (it.ph) s += '#占';
    if (it.term) s += '#期' + ((it.termLabels && it.termLabels.length) ? ('=' + it.termLabels.join(',')) : '');
    if (it.offset) s += '@' + it.offset;
    if (it.stripSpace) s += '!';
    /* 规范新写法：显示选项 `~` 在锚点之前。旧写法 `^(` 后置 `~` 仍由解析端兼容。 */
    if (it.clip) s += it.clipChars ? ('~' + it.clipChars) : '~';
    /* 【2.0.20.3 · 用户 m16794 ②】方向必须一起写回去：只写 ^anchor，等于把「取它之后」
     * 与「取两者之间」静默改回「取它之前」—— 解析端 parseLabelSpec 认 >x 与 ^x>y，
     * 与 suffixTextOf 的一一对应关系由单测钉住（两处必须同步，改一处就会复发）。 */
    if (it.anchor) {
      if (it.anchorMode === 'after') s += '>' + it.anchor;
      else if (it.anchorMode === 'between' && it.anchorTo) s += '^' + it.anchor + '>' + it.anchorTo;
      else s += '^' + it.anchor;
    }
    if (it.sliceSpec) s += '%' + it.sliceSpec;
    if (it.link) s += '*' + (it.linkTpl || '');
    return s;
  }

  /**
   * 【2.0.2.7】后缀胶囊的**唯一渲染实现**：`名字 [+ 后缀徽标] [+ ✕]`。
   *
   * 两处都用它：字段控件的「可编辑胶囊列表」（`case 'labels'`）与设置页「重要笔记置顶」
   * （`options.js renderPinOrder`）。原先各写一份 —— 骨架（类名嵌套）是视觉契约，
   * 抄两份迟早漏一处（`components.css` 是样式那半边的单一来源，这里是结构那半边）。
   *
   * **只共用骨架**：文案、"✕ 干什么"、"点胶囊干什么"都由调用方给（两处行为本来就不同）。
   *
   * @param {object} o
   *   name      名字（必填，直接当文本；要序号/分组前缀请调用方自己拼进 name）
   *   suffix    后缀徽标文本（可选，空则不画）
   *   chipTitle 胶囊 title（可选）
   *   delTitle  `✕` 的 title（可选）
   *   onDelete  点 `✕`（可选；不传就**不画** ✕）
   *   onClick   点胶囊本体（可选；不传就不可点）
   * @returns {HTMLElement}
   */
  function labelChip(o) {
    const h = D().h;
    const c = o || {};
    /* `h()` 只跳过 null/undefined（dom.js），写 `''` 会在 DOM 里留一个空 title ⇒ 没值就别写这个键 */
    const chipAttrs = { class: 'kh-lbl-chip' };
    if (c.chipTitle) chipAttrs.title = c.chipTitle;
    const kids = [h('span', { class: 'kh-lbl-name', text: c.name })];
    if (c.suffix) kids.push(h('span', { class: 'kh-lbl-suffix', text: c.suffix }));
    if (typeof c.onDelete === 'function') {
      const delAttrs = { class: 'kh-lbl-del', type: 'button', text: '✕' };
      if (c.delTitle) delAttrs.title = c.delTitle;
      const del = h('button', delAttrs);
      del.addEventListener('click', (ev) => {
        /* ✕ 长在胶囊里：不拦的话调用方挂在胶囊上的"点一下改这一段"会跟着触发 */
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        c.onDelete(ev);
      });
      kids.push(del);
    }
    const chip = h('span', chipAttrs, kids);
    if (typeof c.onClick === 'function') chip.addEventListener('click', (ev) => c.onClick(ev));
    return chip;
  }

  /**
   * 【2.0.2.10 票 #58 / 2.0.2.11 票 #63】「后缀怎么写」图例的**唯一实现**：默认收起、点开看全部。
   *
   * 这段 151 字的语法说明常驻时实测 83px / 5 行，会把控件撑高一倍且每眼都要重读一遍；
   * 搬进 `<details>` 后信息一个字不少，默认只占一行。2.0.2.11 起「抓取后续字段」也用它
   * （抓取字段改成了候选词控件，同一套 `#`/`%`/`^` 语法，图例必须同源）。
   *
   * @returns {HTMLElement}
   */
  function legendEl() {
    const h = D().h;
    /* 【2026-11-14 批1】原来是一串 151 字、用 `/` 硬拼的段落 —— 想查一个记号得在长句里找。
     * 现在一项一行：左边记号（等宽），右边白话。记号本身与解析顺序**一个字都没改**。 */
    const rows = [
      ['#1', '右邻这一格'],
      ['#图', '只要图片（PDF 附件照留）'],
      ['#图3', '只要图片，最多 3 张（3 换成你要的张数）'],
      ['#3', '图上文字与图，最多 3 张'],
      ['#0', '这个字段不要图'],
      ['@2', '取值格在右邻第 2 格（@字段名 = 只取那个字段的格）'],
      ['^锚文本', '只取锚点之前的部分'],
      ['%4', '只取前 4 字（%1-3 = 取第 1–3 字）'],
      ['~', '内容格只显示一行，悬停看全文'],
      ['*', '内容格做成超链接（可写模板 https://…/?q={v}）'],
      ['!', '去掉内部空白'],
      ['| 或 ｜', '一次写多个字段；弹窗里每行一条，回车添加下一条']
    ];
    return h('details', { class: 'kh-lbl-legend' }, [
      h('summary', { text: '取值后缀怎么写（点开看全部）' }),
      h('div', { class: 'kh-legend-body' }, rows.map((pair) => h('div', { class: 'kh-legend-row' }, [
        h('code', { class: 'kh-legend-code', text: pair[0] }),
        h('span', { class: 'kh-legend-val', text: pair[1] })
      ])))
    ]);
  }

  /**
   * 把一组**已生成**的控件排进正文容器（唯一的排布实现，关键词弹窗与分组弹窗共用）。
   *
   * 规则（都是实测踩出来的，见 设计偏好.md）：
   *   · `chip` 开关**连续几个自成一行**（`.kh-fld-chips`）—— 否则 flex 会让"半行字段"
   *     继续收缩去给胶囊腾地方（实测「组合方向」被压到 60px 宽）；
   *   · `sepBefore: true` 的胶囊与前面那颗**同一行但插一条竖线** —— 留白只能说"离得远"，
   *     竖线才说明"这是另一组"；
   *   · 其余字段交给 `.kh-fld / .kh-fld-wide` 的"半行 / 整行"流式规则（两个半行自动并排）。
   *
   * @param {Array<{spec:object, ctrl:object}>} items
   * @param {HTMLElement} bodyEl
   */
  function layout(items, bodyEl) {
    const h = D().h;
    let chipRow = null;
    let subBox = null;
    let subKey = null;
    /* 【2.0.2.11 票 #64】`toolOf` 的字段**不进正文**：它们要搬进某个富文本的工具栏（B / I / 链接那一排）。
     * 目标找不到（没有富文本，或那棵树里没渲染工具栏）就退回正文 —— 绝不能"消失"。 */
    const toolsOf = new Map();
    for (const it of items) {
      if (!it || !it.spec || !it.spec.toolOf) continue;
      if (!toolsOf.has(it.spec.toolOf)) toolsOf.set(it.spec.toolOf, []);
      toolsOf.get(it.spec.toolOf).push(it);
    }
    /* 【2.0.2.10 票 #56】本卡若有 `grow` 字段（备注 / 笔记内容——列高撑满后要多出来的高度）：
     * 其余字段先排进一个「上半排」容器（照老规则 wrap），body 本身转成**纵向** flex，
     * `grow` 字段独占余下高度。为什么不能纯靠 CSS：body 是 wrap 容器，`align-content: stretch`
     * 会把多出来的高度**平均分给每一行** —— 实测「基本信息」里胶囊行被推离 77px，比原来的死白更难看。 */
    const useGrow = items.some((it) => it.spec.grow);
    let host = null;
    if (useGrow) bodyEl.classList.add('kh-editor-sec-body-grow');
    /* 上半排**按需创建**：整卡只有 grow 字段时（如「重要笔记」只剩笔记正文 + 工具栏三件）
     * 再建一个空容器就成了 0×0 的死节点。 */
    const hostOf = () => {
      if (!host) host = useGrow ? h('div', { class: 'kh-fld-rows' }) : bodyEl;
      return host;
    };
    for (const it of items) {
      const f = it.spec, c = it.ctrl;
      if (f.toolOf) continue;                 // 票 #64：住工具栏的字段，正文里不占位置
      if (f.grow) { chipRow = null; bodyEl.appendChild(c.el); continue; }
      /* 【2.0.2.10 票 #57】`sub` = **子块**：连续的、`sub` 相同的字段收进一个 `.kh-fld-sub`（整行占位）。
       * 图片 OCR 那三件原本是「勾选框 17px / 候选框 49px / 内联数字 24px」三种高度，在
       * `.kh-editor-sec-body{align-items:flex-end}` 下各自换行、底对齐成阶梯，看着像三件不相干的东西。 */
      const sk = f.sub || null;
      if (sk !== subKey) { subKey = sk; subBox = null; }
      if (sk) {
        if (!subBox) {
          subBox = h('div', { class: 'kh-fld-sub', 'data-sub': sk });
          hostOf().appendChild(subBox);
        }
        subBox.appendChild(c.el);
        chipRow = null;
        continue;
      }
      if (f.chip) {
        if (!chipRow) {
          /* 若该行**第一个**字段带 `width:2`，说明它要独占整行
           * （历史上「启用组合」用过它来保证后面「标题关键词 | 组合方向」能并排；
           *  K70 起该开关改挂分区标题行，这条分支留作通用能力） */
          chipRow = h('div', { class: 'kh-fld-chips' + (f.width === 2 ? ' kh-fld-chips-wide' : '') });
          hostOf().appendChild(chipRow);
        }
        if (f.sepBefore && chipRow.childNodes.length) {
          chipRow.appendChild(h('span', { class: 'kh-chip-sep' }));
        }
        chipRow.appendChild(c.el);
      } else {
        chipRow = null;
        hostOf().appendChild(c.el);
      }
    }
    /* 【2.0.2.11 票 #64】把工具栏字段搬进目标富文本的 `.kh-rt-toolbar`：插在「清空」之前，
     * 清空永远压最右（`.kh-rt-clear{margin-left:auto}`）。前面加一条竖线，与编辑器自带的那排分开。 */
    for (const [targetKey, list] of toolsOf) {
      const target = items.find((x) => x && x.spec && x.spec.key === targetKey);
      const holder = target && target.ctrl && target.ctrl.el;
      const toolbar = (holder && typeof holder.querySelector === 'function') ? holder.querySelector('.kh-rt-toolbar') : null;
      if (!toolbar) { for (const it of list) bodyEl.appendChild(it.ctrl.el); continue; }
      const tail = toolbar.querySelector('.kh-rt-clear');
      toolbar.insertBefore(h('span', { class: 'kh-rt-sep' }), tail || null);
      for (const it of list) toolbar.insertBefore(it.ctrl.el, tail || null);
    }
    /* 上半排插到最前：`grow` 字段按字段表顺序总在最后（备注 / 笔记内容都是本卡末位） */
    if (host && host !== bodyEl) bodyEl.insertBefore(host, bodyEl.firstChild);
    return bodyEl;
  }

  /* `kv*` 三件套外露给单测：批量管理的解析/写回是纯函数，钉口径用，
   * 与 `KH.ImgOcr` 的 `scopedRaw / stripKvMarks / kvWords` 对账（见 tests/specs/imgkw-batch.test.js）。 */
  /**
   * 纯排序口径：把 fromIndex 的项插到 targetIndex 的前/后，返回新数组、不改入参。
   * 同位置或越界=未移动。移动前先删源项，再按 target 删除后的下标落位，避免相邻项错位。
   */
  function computeMoveOrder(list, fromIndex, targetIndex, before) {
    const out = Array.isArray(list) ? list.slice() : [];
    if (!Number.isInteger(fromIndex) || !Number.isInteger(targetIndex) ||
        fromIndex < 0 || targetIndex < 0 || fromIndex >= out.length || targetIndex >= out.length ||
        fromIndex === targetIndex) return out;
    const moved = out.splice(fromIndex, 1)[0];
    const ti = fromIndex < targetIndex ? targetIndex - 1 : targetIndex;
    out.splice(before ? ti : ti + 1, 0, moved);
    return out;
  }

  /* ==========================================================================
   * 单列「字段·修改」工作台（2026-12-18 正式接入）
   * --------------------------------------------------------------------------
   * 数据入口/出口仍只认既有契约：kvRows → kvPatch/kvApply、Fetch.parseLabelSpec
   * → Fields.suffixOf、Fetch.previewValue。这里只负责交互与结构化编辑，
   * 不落盘任何新格式，也不改抓取/OCR。
   * ========================================================================== */
  function openListWorkbench(ctx) {
    const h = D().h;
    const F = KH.Fetch || {};
    const spec = ctx.spec || {};
    const known = (ctx.known || []).filter(Boolean);
    const isKv = !!spec.kvBatch;
    const isTok = !!spec.token;
    const isFetchList = isTok && String(spec.key || '') === 'fetchLabels';
    const hasSuffix = isTok || (isKv && !!spec.suffixChip);
    const rowType = isTok ? 'tok' : (isKv ? 'kv' : 'plain');
    const rowTypeName = isTok ? '抓取字段' : (isKv ? '图片词' : '词条');
    const caps = {
      suffix: hasSuffix,
      point: isKv,
      inTable: isKv,
      compare: isKv || isFetchList,
      cmpTarget: isFetchList
    };
    const FETCH_CMP_RE = /(?:#|＃)\s*(?:比|cmp)\s*(?:=\s*([^|｜\s~@#!%^]+))?\s*$/i;
    const parseImgPick = (t) => {
      const out = [];
      String(t == null ? '' : t).split(/[,，、\s]+/).forEach((x) => {
        const n = parseInt(x, 10);
        if (Number.isInteger(n) && n > 0 && out.indexOf(n) < 0) out.push(n);
      });
      return out.sort((a, b) => a - b);
    };
    const fallbackSpec = () => ({
      label: '', simple: false, imgOnly: false, imgLimit: 0, imgPick: [], noImg: false,
      offset: '', offsetInvalid: false, stripSpace: false, anchor: '', anchorMode: '',
      anchorTo: '', sliceSpec: '', clip: false, clipChars: 0, ph: false, term: false,
      termLabels: [], link: false, linkTpl: '', cmpOn: false, cmpTarget: ''
    });
    const specOf = (raw) => {
      if (typeof F.parseLabelSpec === 'function') {
        try { return F.parseLabelSpec(raw); } catch (e) { /* 退回裸名 */ }
      }
      return Object.assign(fallbackSpec(), { label: String(raw == null ? '' : raw) });
    };
    const suffixOf = (s) => {
      if (typeof ui.Fields.suffixOf === 'function') return ui.Fields.suffixOf(s);
      if (typeof F.suffixTextOf === 'function') return F.suffixTextOf(s);
      return '';
    };
    const kvPatch = ui.Fields.kvPatch;
    const kvApply = ui.Fields.kvApply;
    const kvRows = ui.Fields.kvRows;
    const describe = (s) => {
      if (!s) return '默认右邻';
      try {
        if (typeof F.describeSuffix === 'function') return F.describeSuffix(s) || '默认右邻';
      } catch (e) { /* 旧内核无 describeSuffix 时退回落盘串 */ }
      return suffixOf(s) || '默认右邻';
    };
    const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
    let seq = 0;
    const nid = () => 'lr_' + (++seq) + '_' + Date.now();
    const origRaw = String(ctx.origRaw == null ? '' : ctx.origRaw);
    const origRaws = [];
    let origList = [];
    if (isKv) {
      origList = kvRows(origRaw, known);
    } else if (isTok) {
      const parts = (F.splitLabelTokens ? F.splitLabelTokens(origRaw) : String(origRaw).split(/[|｜]/));
      origList = parts.map((raw) => ({ raw: raw }));
    } else {
      const S = KH.Scope;
      const bits = (S && typeof S.splitTop === 'function')
        ? S.splitTop(origRaw, '|｜')
        : String(origRaw).split(/[|｜]/).map((s) => s.trim()).filter(Boolean);
      origList = bits.map((raw) => ({ raw: raw }));
    }
    const rows = [];
    for (let i = 0; i < origList.length; i++) {
      const o = origList[i];
      const raw = String(o.raw == null ? '' : o.raw);
      origRaws.push(raw);
      const row = { id: nid(), orig: i, isNew: false, dirty: false, name: '' };
      if (isKv) {
        row.name = String(o.name == null ? '' : o.name);
        row.scopes = (o.scopes || []).slice();
        row.mark = !!o.mark;
        row.cmp = !!o.cmp;
        row.origChip = raw;
        if (spec.suffixChip) {
          row.spec = specOf(row.name);
          row.name = row.spec.label;
        }
      } else if (isTok) {
        const rawTok = raw.trim();
        const fc = isFetchList ? FETCH_CMP_RE.exec(rawTok) : null;
        const bare = fc ? rawTok.slice(0, fc.index).trim() : rawTok;
        row.spec = specOf(bare);
        row.name = row.spec.label;
        row.cmp = !!fc;
        row.cmpTarget = fc ? String(fc[1] || '').trim() : '';
      } else {
        row.name = raw;
      }
      rows.push(row);
    }
    const selected = new Set();
    let activeId = null;
    let filterText = '';
    let dirty = false;
    let orderDirty = false;
    let undo = null;
    let move = null;
    let listModal = null;
    let addPos = 'end';
    let batchCfg = { suffix: null, point: null, inTable: null, compare: null, cmpTarget: '' };
    const flashIds = new Set();

    /* 行能力分型只由真实字段类型决定，不按页面/文案猜。 */
    const rowTitle = () => {
      if (caps.cmpTarget) return '取值与比对';
      if (caps.point) return '取值与指向';
      return '取值与比对';
    };
    const dialogHeadTitle = () => (caps.point && !caps.suffix) ? '指向与展示' : rowTitle();
    const isImgOnlySpec = (s) => !!(s && s.imgOnly);
    const pointCandidates = () => {
      const out = [];
      if (isTok) {
        rows.forEach((r) => {
          const name = String(r.name == null ? '' : r.name).trim();
          if (!name || !isImgOnlySpec(r.spec)) return;
          if (out.indexOf(name) < 0) out.push(name);
        });
        return out;
      }
      /* 图片命中词 / 图片动态词没有自己的抓取字段列表：读主表单「抓取后续字段」里
       * 已经解析出的真实规格，只收 imgOnly（#图/#图N/#图pick）；#N 会带文字，不当指向候选。 */
      if (!isKv) return out;
      (ctx.fetchFields || []).forEach((f) => {
        const name = String(f && f.name == null ? '' : f.name).trim();
        if (!name) return;
        const sp = fallbackSpec();
        sp.noImg = !!f.noImg; sp.imgOnly = !!f.imgOnly;
        sp.imgLimit = parseInt(f.imgLimit, 10) || 0;
        sp.imgPick = Array.isArray(f.imgPick) ? f.imgPick.slice() : [];
        if (!isImgOnlySpec(sp)) return;
        if (out.indexOf(name) < 0) out.push(name);
      });
      return out;
    };
    const compareCandidates = (excludeIds) => {
      if (!isFetchList) return [];
      const ex = excludeIds || new Set();
      const out = [];
      rows.forEach((r) => {
        if (ex.has(r.id)) return;
        const name = String(r.name == null ? '' : r.name).trim();
        if (!name || isImgOnlySpec(r.spec)) return;
        if (out.indexOf(name) < 0) out.push(name);
      });
      return out;
    };
    const rowSummary = (row) => {
      const bits = [];
      if (caps.suffix) bits.push('取值：' + describe(row.spec));
      if (caps.point) bits.push('指向：' + ((row.scopes && row.scopes.length) ? row.scopes.join('、') : '默认全部'));
      if (caps.inTable) bits.push('进表：' + (row.mark ? '是' : '否'));
      if (caps.compare) bits.push('比对：' + (row.cmp ? (caps.cmpTarget ? (row.cmpTarget || '未选目标') : '是') : '否'));
      return bits;
    };
    const liveIds = () => new Set(rows.map((r) => r.id));
    const pruneSelection = () => {
      const ok = liveIds();
      Array.from(selected).forEach((id) => { if (!ok.has(id)) selected.delete(id); });
      if (activeId && !ok.has(activeId)) activeId = null;
    };
    const matchesFilter = (row) => {
      const q = filterText.trim().toLowerCase();
      if (!q) return true;
      const text = [row.name, row.scopes ? row.scopes.join(' ') : '', row.cmpTarget || '',
        row.spec ? suffixOf(row.spec) : '', rowSummary(row).join(' ')].join(' ').toLowerCase();
      return text.indexOf(q) >= 0;
    };
    const snapshotRows = () => rows.map((r) => Object.assign({}, r, {
      scopes: r.scopes ? r.scopes.slice() : undefined,
      spec: r.spec ? clone(r.spec) : undefined
    }));

    /* ---------- 结构化后缀：模型 → 真实 parseLabelSpec 契约 ---------- */
    const TERM_SPLIT = /[,，、]/;
    const termLabelsOf = (raw) => String(raw == null ? '' : raw).split(TERM_SPLIT)
      .map((x) => x.trim()).filter(Boolean).slice(0, 6);
    const suffixDraft = (sp) => {
      const s = sp || fallbackSpec();
      const d = {
        posMode: 'right', offsetN: '2', rangeA: '1', rangeB: '3', customOffset: '',
        imgMode: 'none', imgLimit: '3', imgPick: '1,3', imgPickOnly: false,
        ph: !!s.ph, term: !!s.term, termRaw: (s.termLabels || []).join(', '),
        anchorMode: 'off', anchor: '', anchorTo: '',
        sliceMode: 'none', sliceA: '4', sliceB: '6',
        stripSpace: !!s.stripSpace, formatClip: !!s.clip,
        clipChars: s.clipChars ? String(s.clipChars) : '',
        formatLink: !!s.link, linkTpl: s.linkTpl || '',
        sample: '甲方公司：示例值 12345 ABC'
      };
      const off = String(s.offset || '');
      if (s.simple) d.posMode = 'single';
      if (off) {
        if (!s.offsetInvalid && /^\d+$/.test(off)) { d.posMode = 'nth'; d.offsetN = off; }
        else if (!s.offsetInvalid && /^\d+-\d+$/.test(off)) {
          d.posMode = 'range';
          d.rangeA = off.split('-')[0]; d.rangeB = off.split('-')[1];
        } else { d.posMode = 'custom'; d.customOffset = off; }
      }
      if (s.noImg) d.imgMode = '#0';
      else if (s.imgPick && s.imgPick.length) {
        d.imgMode = '#PICK'; d.imgPick = s.imgPick.join(','); d.imgPickOnly = !!s.imgOnly;
      } else if (s.imgOnly) {
        d.imgMode = s.imgLimit ? '#图N' : '#图'; d.imgLimit = String(s.imgLimit || 3);
      } else if (s.imgLimit) { d.imgMode = '#N'; d.imgLimit = String(s.imgLimit); }
      if (s.anchor) { d.anchorMode = s.anchorMode || 'before'; d.anchor = s.anchor; d.anchorTo = s.anchorTo || ''; }
      const sl = String(s.sliceSpec || '');
      if (/^\d+-\d+$/.test(sl)) {
        d.sliceMode = 'range'; d.sliceA = sl.split('-')[0]; d.sliceB = sl.split('-')[1];
      } else if (sl) { d.sliceMode = 'first'; d.sliceA = sl; }
      return d;
    };
    const freshSuffix = () => suffixDraft(fallbackSpec());
    const specFromDraft = (d, base, label) => {
      const s = Object.assign(fallbackSpec(), clone(base) || {});
      s.label = label == null ? '' : String(label);
      s.simple = false; s.noImg = false; s.imgOnly = false; s.imgLimit = 0; s.imgPick = [];
      s.offset = ''; s.offsetInvalid = false; s.stripSpace = false;
      s.anchor = ''; s.anchorMode = ''; s.anchorTo = '';
      s.sliceSpec = ''; s.clip = false; s.clipChars = 0;
      s.ph = false; s.term = false; s.termLabels = [];
      s.link = false; s.linkTpl = '';
      if (d.posMode === 'single') s.simple = true;
      else if (d.posMode === 'nth') s.offset = String(d.offsetN == null ? '' : d.offsetN).trim();
      else if (d.posMode === 'range') s.offset = String(d.rangeA).trim() + '-' + String(d.rangeB).trim();
      else if (d.posMode === 'custom') s.offset = String(d.customOffset || '').trim();
      if (d.imgMode === '#0') s.noImg = true;
      else if (d.imgMode === '#图') s.imgOnly = true;
      else if (d.imgMode === '#图N') {
        s.imgOnly = true;
        s.imgLimit = Math.max(1, parseInt(d.imgLimit, 10) || 1);
      } else if (d.imgMode === '#N') {
        s.imgLimit = Math.max(0, parseInt(d.imgLimit, 10) || 0);
      } else if (d.imgMode === '#PICK') {
        s.imgPick = parseImgPick(d.imgPick);
        s.imgOnly = s.imgPick.length ? !!d.imgPickOnly : false;
      }
      /* #0 是纯文字、没有图片：占位/授权期限控件此时隐藏，也不能把隐藏值写回。 */
      s.ph = d.imgMode !== '#0' && !!d.ph;
      s.term = d.imgMode !== '#0' && !!d.term;
      s.termLabels = s.term ? termLabelsOf(d.termRaw) : [];
      s.stripSpace = !!d.stripSpace;
      if (d.anchorMode && d.anchorMode !== 'off' && String(d.anchor || '').trim()) {
        s.anchor = String(d.anchor).trim();
        s.anchorMode = d.anchorMode;
        if (d.anchorMode === 'between') s.anchorTo = String(d.anchorTo || '').trim();
      }
      if (d.sliceMode === 'first' && String(d.sliceA || '').trim()) s.sliceSpec = String(d.sliceA).trim();
      else if (d.sliceMode === 'range' && String(d.sliceA || '').trim() && String(d.sliceB || '').trim()) {
        s.sliceSpec = String(d.sliceA).trim() + '-' + String(d.sliceB).trim();
      }
      s.clip = !!d.formatClip;
      s.clipChars = s.clip ? Math.max(0, Math.min(200, parseInt(d.clipChars, 10) || 0)) : 0;
      s.link = !!d.formatLink;
      s.linkTpl = s.link ? String(d.linkTpl || '').trim() : '';
      s.cmpOn = false; s.cmpTarget = '';
      /* `@abc` 这类非法位置的真实判据仍在 Fetch/Cells 里：往返解析一次，带回 offsetInvalid。 */
      if (s.offset && typeof F.parseLabelSpec === 'function') {
        try { s.offsetInvalid = !!specOf('__kh__ ' + suffixOf(s)).offsetInvalid; } catch (e) { /* 保留 false */ }
      }
      return s;
    };

    const serialize = (row) => {
      const name = String(row.name == null ? '' : row.name).trim();
      if (!name) return '';
      if (isKv) {
        const full = name + (row.spec ? suffixOf(row.spec) : '');
        const t = kvPatch({ name: full, scopes: row.scopes || [], mark: row.mark, cmp: row.cmp },
          { scopes: row.scopes || [], mark: row.mark, cmp: row.cmp });
        return t == null ? '' : t;
      }
      if (isTok) {
        const tail = isFetchList && row.cmp ? ('#比' + (row.cmpTarget ? '=' + row.cmpTarget : '')) : '';
        return name + suffixOf(row.spec || fallbackSpec()) + tail;
      }
      return name;
    };
    const rawOut = (row) => {
      if (row.isNew || row.dirty) return serialize(row);
      if (row.orig >= 0 && origRaws[row.orig] != null) return origRaws[row.orig];
      return serialize(row);
    };

    /* ---------- 持久控件（不随行渲染重建，保证输入不丢焦点） ---------- */
    const addInp = h('input', {
      class: 'kh-list-addinp kh-list-add', type: 'text', placeholder: '输入后按回车添加；用 | 分隔多项',
      'aria-label': '添加条目'
    });
    const addBtn = h('button', { class: 'kh-btn kh-btn-primary kh-list-addbtn', type: 'button', text: '添加' });
    const addPosSel = h('select', {
      class: 'kh-list-addpos', 'aria-label': '添加位置',
      title: '新条目添加到哪个位置；选「选中行之前/之后」时先勾选一行（多选按整块位置计算）'
    }, [
      h('option', { value: 'end', text: '添加到：末尾', selected: true }),
      h('option', { value: 'start', text: '添加到：最前' }),
      h('option', { value: 'before', text: '添加到：选中行之前' }),
      h('option', { value: 'after', text: '添加到：选中行之后' })
    ]);
    addPosSel.addEventListener('change', () => { addPos = addPosSel.value || 'end'; });
    const futureBtn = h('button', {
      class: 'kh-mini-btn kh-list-futurebtn', type: 'button', text: '新加时套用 · 0项',
      title: '为本次弹窗里接下来新加的条目设置默认值；不落盘、不改已有条目'
    });
    const filterInp = h('input', {
      class: 'kh-list-search', type: 'search', placeholder: '筛选名称、取值、指向…',
      'aria-label': '筛选条目'
    });
    const countEl = h('span', { class: 'kh-list-count' });
    const pickAllBtn = h('button', { class: 'kh-mini-btn', type: 'button', text: '全选', 'data-action': 'pick-visible' });
    const pickInvBtn = h('button', { class: 'kh-mini-btn', type: 'button', text: '反选', 'data-action': 'invert-visible' });
    const clearPickBtn = h('button', { class: 'kh-mini-btn', type: 'button', text: '取消全部', 'data-action': 'clear-pick' });
    const ctxBar = h('div', { class: 'kh-list-context', hidden: true });
    const moveHost = h('div', { class: 'kh-move-host', hidden: true });
    const listEl = h('div', { class: 'kh-list-rows' });
    const footEl = h('div', { class: 'kh-list-foot' });
    const kickerEl = h('div', { class: 'kh-list-kicker' }, [
      h('span', { class: 'kh-list-type', 'data-rowtype': rowType, text: rowTypeName }),
      h('span', { class: 'kh-list-kicker-t', text: rowType === 'plain'
        ? '每行一个词条；可排序、批量移动；保存时写回本次修改。'
        : (rowType === 'tok'
          ? '每行一个抓取字段；回车可连续添加，取值在配置弹窗里设，比对目标只能选还能抓文字的字段。'
          : '每行一条；指向只列只要图片的抓取字段；进表/比对按能力分型显示。') })
    ]);
    const topBar = h('div', { class: 'kh-list-addbar' }, caps.suffix || caps.point
      ? [addInp, addPosSel, futureBtn, addBtn] : [addInp, addPosSel, addBtn]);
    const toolbar = h('div', { class: 'kh-list-toolbar' }, [filterInp, pickAllBtn, pickInvBtn, clearPickBtn, countEl]);
    const issueEl = h('div', { class: 'kh-list-issues', role: 'status', hidden: true });
    const root = h('div', { class: 'kh-list-box kh-list-workbench', 'data-rowtype': rowType }, [
      kickerEl, topBar, toolbar, ctxBar, moveHost, listEl, footEl, issueEl
    ]);
    if (isTok) {
      try { root.appendChild(legendEl()); } catch (e) { /* 图例纯辅助 */ }
    }
    const flashNow = (id) => {
      flashIds.add(id);
      const rowEl = listEl.querySelector ? listEl.querySelector('[data-id="' + id + '"]') : null;
      if (rowEl) {
        rowEl.classList.add('kh-list-flash');
        try { if (typeof rowEl.scrollIntoView === 'function') rowEl.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 无布局忽略 */ }
        setTimeout(() => {
          flashIds.delete(id);
          if (rowEl && rowEl.classList) rowEl.classList.remove('kh-list-flash');
        }, 900);
      } else {
        flashIds.delete(id);
      }
    };

    /* ---------- 渲染：上下文条 / 行 / 空态 / 移动面板 ---------- */
    function paintTop() {
      const n = (batchCfg.suffix !== null ? 1 : 0) + (batchCfg.point !== null ? 1 : 0) +
        (batchCfg.inTable !== null ? 1 : 0) + (batchCfg.compare !== null ? 1 : 0);
      futureBtn.textContent = '新加时套用 · ' + n + '项';
      if (futureBtn.classList) futureBtn.classList.toggle('is-active', n > 0);
      const shown = rows.filter(matchesFilter).length;
      countEl.textContent = '共 ' + rows.length + ' 项'
        + (filterText.trim() ? ' · 筛中 ' + shown + ' 项' : '')
        + (selected.size ? ' · 已选 ' + selected.size : '');
    }
    function paintCtx() {
      while (ctxBar.childNodes[0]) ctxBar.removeChild(ctxBar.childNodes[0]);
      const any = (selected.size > 0) || !!undo;
      ctxBar.hidden = !any;
      if (!any) return;
      if (selected.size > 0) {
        ctxBar.appendChild(h('span', { class: 'kh-list-seln', text: '已选 ' + selected.size + ' 项' }));
        if (caps.suffix || caps.point) {
          const b = h('button', { class: 'kh-btn kh-btn-primary kh-list-selcfg', type: 'button', text: '配置已选…', 'data-action': 'cfg-selected' });
          b.addEventListener('click', () => openConfig('selection'));
          ctxBar.appendChild(b);
        }
        const mv = h('button', { class: 'kh-btn kh-list-selmove', type: 'button', text: '批量移动…', 'data-action': 'move-selected' });
        mv.addEventListener('click', () => startMove(Array.from(selected)));
        const cancel = h('button', { class: 'kh-mini-btn', type: 'button', text: '取消选择', 'data-action': 'clear-pick' });
        cancel.addEventListener('click', () => { selected.clear(); renderAll(true); });
        const del = h('button', { class: 'kh-mini-btn kh-list-seldel', type: 'button', text: '删除已选', 'data-action': 'delete-selected' });
        del.addEventListener('click', () => deleteRows(Array.from(selected)));
        ctxBar.appendChild(mv); ctxBar.appendChild(cancel); ctxBar.appendChild(del);
      }
      if (undo) {
        const ub = h('button', { class: 'kh-mini-btn kh-list-undo', type: 'button', text: '撤销删除：' + undo.label });
        ub.addEventListener('click', undoDelete);
        ctxBar.appendChild(ub);
      }
    }
    function rowElOf(row, index, visibleCount) {
      const pos = rows.indexOf(row);
      const isPicked = selected.has(row.id);
      const el = h('div', {
        class: 'kh-list-row' + (isPicked ? ' is-picked' : '') + (row.id === activeId ? ' is-current' : '') +
          (flashIds.has(row.id) ? ' kh-list-flash' : ''),
        'data-id': row.id, 'data-idx': String(pos), role: 'group'
      });
      const cb = h('input', {
        class: 'kh-list-pick kh-list-cb', type: 'checkbox', checked: isPicked ? true : null,
        'aria-label': '勾选 ' + row.name
      });
      if (move) cb.disabled = true;
      if (isPicked) cb.checked = true;
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(row.id); else selected.delete(row.id);
        renderAll(true);
      });
      el.appendChild(cb);
      el.appendChild(h('span', { class: 'kh-list-idx', text: String(pos + 1) }));
      let nameW = 0;
      String(row.name == null ? '' : row.name).split('').forEach((ch) => { nameW += ch.charCodeAt(0) > 255 ? 13 : 7.2; });
      const nameInp = h('input', {
        class: 'kh-list-name kh-list-val', type: 'text', value: row.name == null ? '' : row.name,
        style: 'width:' + Math.max(58, Math.min(232, Math.round(nameW + 14))) + 'px',
        'aria-label': '条目名称', readonly: move ? true : null
      });
      nameInp.addEventListener('input', () => {
        if (move) return;
        row.name = nameInp.value;
        if (row.spec) row.spec.label = String(row.name).trim();
        row.dirty = true; dirty = true; undo = null;
        paintTop(); paintCtx();
      });
      nameInp.addEventListener('keydown', (ev) => { if (ev && ev.key === 'Enter') { ev.preventDefault(); if (nameInp.blur) nameInp.blur(); } });
      el.appendChild(nameInp);
      const bits = rowSummary(row);
      if (bits.length) {
        const sm = h('div', { class: 'kh-list-summary' });
      bits.forEach((b) => {
        const bc = /^取值：/.test(b) ? ' is-suffix' : (/^指向：/.test(b) ? ' is-point' : (/^比对：/.test(b) ? (/(否|关闭)$/.test(b) ? ' is-off' : ' is-compare') : (/^进表：/.test(b) ? (/(否|关闭)$/.test(b) ? ' is-off' : ' is-intable') : '')));
        sm.appendChild(h('span', { class: 'kh-list-badge' + bc, text: b }));
      });
        el.appendChild(sm);
      }
      const tools = h('div', { class: 'kh-list-rowtools' });
      const sortBtn = (act, text, label, disabled) => {
        const b = h('button', { class: 'kh-mini-btn kh-list-sortbtn', type: 'button', text: text, title: label, 'aria-label': label, 'data-action': act });
        if (disabled || move) b.disabled = true;
        b.addEventListener('click', () => sortRow(row.id, act));
        return b;
      };
      tools.appendChild(sortBtn('top', '置顶', '置顶', pos === 0));
      tools.appendChild(sortBtn('up', '上移', '上移一位', pos === 0));
      tools.appendChild(sortBtn('down', '下移', '下移一位', pos === rows.length - 1));
      tools.appendChild(sortBtn('bottom', '置底', '置底', pos === rows.length - 1));
      if (!move) {
        const mv = h('button', { class: 'kh-mini-btn kh-list-movebtn', type: 'button', text: '移动…', title: '批量移动到指定字段之前/之后', 'data-action': 'move' });
        mv.addEventListener('click', () => {
          const ids = (selected.has(row.id) && selected.size > 0) ? Array.from(selected) : [row.id];
          startMove(ids);
        });
        tools.appendChild(mv);
      }
      if (caps.suffix || caps.point) {
        /* 按钮用清晰摘要，原始后缀写法留在 title 方便排障。 */
        const rawSuffix = caps.suffix ? (suffixOf(row.spec) || '') : '';
        const humanSuffix = caps.suffix ? (typeof F.describeSuffix === 'function' ? F.describeSuffix(row.spec) : describe(row.spec)) : '';
        const cfgBtn = h('button', { class: 'kh-mini-btn kh-list-configbtn', type: 'button', text: rowTitle() + '…', title: rowTitle() + (caps.suffix ? ' · 取值：' + humanSuffix + (rawSuffix ? '｜原始：' + rawSuffix : '') : ''), 'data-action': 'row-cfg' });
        cfgBtn.disabled = !!move;
        cfgBtn.addEventListener('click', () => openConfig('row', row.id));
        tools.appendChild(cfgBtn);
      }
      if (!move) {
        const del = h('button', { class: 'kh-row-del kh-list-del', type: 'button', text: '×', title: '删除 ' + row.name, 'aria-label': '删除 ' + row.name, 'data-action': 'del' });
        del.addEventListener('click', () => deleteRows([row.id]));
        tools.appendChild(del);
      }
      el.appendChild(tools);
      el.addEventListener('click', (ev) => {
        const tag = ev && ev.target && ev.target.tagName ? String(ev.target.tagName).toUpperCase() : '';
        if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'SELECT' || tag === 'LABEL' || tag === 'A') return;
        if (move) { setMoveTarget[row.id] && setMoveTarget[row.id](); return; }
        if (activeId !== row.id) { activeId = row.id; renderAll(true); }
      });
      return el;
    }
    const setMoveTarget = {};
    function renderRows() {
      while (listEl.childNodes[0]) listEl.removeChild(listEl.childNodes[0]);
      const visible = rows.filter(matchesFilter);
      visible.forEach((r, idx) => listEl.appendChild(rowElOf(r, idx, visible.length)));
      footEl.textContent = '';
      if (!rows.length) {
        footEl.appendChild(h('div', { class: 'kh-list-empty' }, [
          h('b', { text: '还没有条目' }),
          h('p', { text: '在上方输入名称，按回车或点「添加」。' })
        ]));
      } else if (!visible.length) {
        const no = h('div', { class: 'kh-list-nores' }, [
          h('span', { text: '没有符合筛选「' + filterText + '」的条目；勾选项仍然保留。' })
        ]);
        const clr = h('button', { class: 'kh-mini-btn kh-list-nores-btn', type: 'button', text: '清空筛选' });
        clr.addEventListener('click', () => { filterText = ''; filterInp.value = ''; renderAll(true); });
        no.appendChild(clr);
        footEl.appendChild(no);
      }
    }
    function renderMove() {
      while (moveHost.childNodes[0]) moveHost.removeChild(moveHost.childNodes[0]);
      moveHost.hidden = !move;
      if (!move) return;
      const info = computeMove();
      const panel = h('div', { class: 'kh-move-panel', role: 'region', 'aria-label': '批量移动' });
      const tray = h('div', { class: 'kh-move-tray' });
      tray.appendChild(h('span', { class: 'kh-move-title', text: '正在移动 ' + move.selected.length + ' 项' }));
      const chips = h('div', { class: 'kh-move-chips' });
      move.selected.forEach((id) => {
        const r = rows.find((x) => x.id === id);
        if (r) chips.appendChild(h('span', { class: 'kh-move-chip', text: r.name }));
      });
      tray.appendChild(chips);
      panel.appendChild(tray);
      const row2 = h('div', { class: 'kh-move-controls' });
      const whereSel = h('select', { class: 'kh-move-where', 'aria-label': '插入位置' }, [
        h('option', { value: 'before', text: '插到目标之前', selected: move.where === 'before' ? true : null }),
        h('option', { value: 'after', text: '插到目标之后', selected: move.where === 'after' ? true : null })
      ]);
      whereSel.addEventListener('change', () => { move.where = whereSel.value === 'after' ? 'after' : 'before'; renderMove(); });
      const search = h('input', {
        class: 'kh-move-search', type: 'search', value: move.search,
        placeholder: '搜索目标字段（不含已选）', 'aria-label': '搜索移动目标'
      });
      search.addEventListener('input', () => {
        move.search = search.value;
        renderMove();
        const si = moveHost.querySelector ? moveHost.querySelector('.kh-move-search') : null;
        if (si && si.focus) { try { si.focus(); if (typeof si.setSelectionRange === 'function') si.setSelectionRange(si.value.length, si.value.length); } catch (e) { /* ignore */ } }
      });
      const toTop = h('button', { class: 'kh-mini-btn', type: 'button', text: '放到最前' });
      toTop.addEventListener('click', () => { move.pinned = '__START__'; move.targetId = '__START__'; renderMove(); });
      const toEnd = h('button', { class: 'kh-mini-btn', type: 'button', text: '放到最后' });
      toEnd.addEventListener('click', () => { move.pinned = '__END__'; move.targetId = '__END__'; renderMove(); });
      row2.appendChild(whereSel); row2.appendChild(search); row2.appendChild(toTop); row2.appendChild(toEnd);
      panel.appendChild(row2);
      const pinned = h('div', { class: 'kh-move-pinned' });
      if (move.targetId === '__START__') pinned.appendChild(h('span', { class: 'kh-move-pin', text: '固定目标：列表最前' }));
      else if (move.targetId === '__END__') pinned.appendChild(h('span', { class: 'kh-move-pin', text: '固定目标：列表最后' }));
      else if (move.targetId) {
        const t = rows.find((r) => r.id === move.targetId);
        pinned.appendChild(h('span', { class: 'kh-move-pin', text: '固定目标：' + (t ? t.name : '（目标已失效）') + ' · ' + (move.where === 'after' ? '之后' : '之前') }));
      } else pinned.appendChild(h('span', { class: 'kh-move-pin is-empty', text: '尚未选择目标：在下方搜索并点一个字段，或放到最前/最后' }));
      panel.appendChild(pinned);
      const q = String(move.search || '').trim().toLowerCase();
      const cands = rows.filter((r) => move.selected.indexOf(r.id) < 0 && (!q || String(r.name).toLowerCase().indexOf(q) >= 0));
      const candBox = h('div', { class: 'kh-move-cands' });
      if (!cands.length) candBox.appendChild(h('span', { class: 'kh-move-empty', text: '没有匹配的目标字段' }));
      cands.slice(0, 80).forEach((r) => {
        const b = h('button', {
          class: 'kh-move-cand' + (move.targetId === r.id ? ' is-on' : ''), type: 'button',
          text: (move.targetId === r.id ? '● ' : '○ ') + r.name
        });
        b.addEventListener('click', () => { move.targetId = r.id; move.pinned = r.id; renderMove(); });
        candBox.appendChild(b);
      });
      panel.appendChild(candBox);
      const pv = h('div', { class: 'kh-move-preview' });
      if (!move.targetId) pv.appendChild(h('span', { class: 'kh-move-pv-empty', text: '先选一个落点；预览会显示移动后的相邻顺序。' }));
      else if (info.invalid) pv.appendChild(h('span', { class: 'kh-move-pv-empty', text: '当前目标无效，请重新选择未选中的字段。' }));
      else {
        const prev = info.idx > 0 ? info.remaining[info.idx - 1] : null;
        const next = info.idx < info.remaining.length ? info.remaining[info.idx] : null;
        pv.appendChild(h('div', { class: 'kh-move-pv-title', text: info.already
          ? '已经位于该位置' : '落点预览：移动后占第 ' + (info.idx + 1) + '–' + (info.idx + info.selectedRows.length) + ' 项（块内保持原相对顺序）' }));
        const flow = h('div', { class: 'kh-move-flow' });
        flow.appendChild(h('span', { class: 'kh-move-node', text: prev ? prev.name : '〔列表开头〕' }));
        flow.appendChild(h('span', { class: 'kh-move-arrow', text: ' → ' }));
        flow.appendChild(h('span', {
          class: 'kh-move-block',
          text: info.selectedRows.map((r) => r.name).join(' → ')
        }));
        flow.appendChild(h('span', { class: 'kh-move-arrow', text: ' → ' }));
        flow.appendChild(h('span', { class: 'kh-move-node', text: next ? next.name : '〔列表末尾〕' }));
        pv.appendChild(flow);
      }
      panel.appendChild(pv);
      const actions = h('div', { class: 'kh-move-actions' });
      const cancel = h('button', { class: 'kh-btn kh-move-cancel', type: 'button', text: '取消' });
      cancel.addEventListener('click', cancelMove);
      const ok = h('button', {
        class: 'kh-btn kh-btn-primary kh-move-confirm', type: 'button', text: '确认移动',
        'data-action': 'confirm-move'
      });
      if (!info || info.invalid || info.already) ok.disabled = true;
      ok.addEventListener('click', confirmMove);
      actions.appendChild(h('span', { class: 'kh-move-hint', text: move.targetId ? '确认后退出移动并保留勾选；取消/Esc 不改顺序' : '先固定目标' }));
      actions.appendChild(cancel); actions.appendChild(ok);
      panel.appendChild(actions);
      moveHost.appendChild(panel);
      setMoveTargetClear();
      rows.forEach((r) => {
        if (move.selected.indexOf(r.id) >= 0) return;
        setMoveTarget[r.id] = () => {
          if (move.pinned && (move.pinned === '__START__' || move.pinned === '__END__')) return;
          move.targetId = r.id; move.pinned = r.id; renderMove();
        };
      });
    }
    function setMoveTargetClear() { Object.keys(setMoveTarget).forEach((k) => delete setMoveTarget[k]); }
    /* 保留已有 @指向 诊断：只提示、不改写、不改变既有命中判定。 */
    function refreshIssues() {
      const scope = KH.Scope;
      if (!isKv || !scope || typeof scope.scopeIssues !== 'function') { issueEl.hidden = true; return; }
      const rawAll = rows.map((row) => {
        if (!row.dirty && row.origChip != null) return String(row.origChip);
        let one = String(row.name == null ? '' : row.name).trim();
        if (isTok) {
          if (row.spec) one += suffixOf(row.spec);
          if (row.cmp && row.cmpTarget) one += '#比=' + row.cmpTarget;
          return one;
        }
        for (const sc of (row.scopes || [])) one += '@' + sc;
        if (row.mark) one += ' #表';
        if (row.cmp) one += ' #比';
        return one;
      }).join('|');
      const opts = { needText: !!spec.suffixChip };
      const list = scope.scopeIssues(rawAll, known, opts) || [];
      while (issueEl.childNodes[0]) issueEl.removeChild(issueEl.childNodes[0]);
      if (!list.length) { issueEl.hidden = true; return; }
      issueEl.hidden = false;
      list.forEach((it) => {
        let text;
        if (it.kind === 'noText') {
          text = '「' + it.name + '」这条动态词自己' + (it.reason === 'image-only' ? '只取图片、不能抓文字' : '取不到文字') + '，拿来比对永远不会命中。';
        } else if (it.kind === 'suffix') {
          text = '「' + it.name + '」不是已配置的抓取字段；@后缀 不会生效。';
        } else {
          text = '指向字段「' + it.name + '」未配置' + (it.suggest ? '，是不是想写 @' + it.suggest + '？' : '。');
        }
        issueEl.appendChild(h('div', { class: 'kh-list-issue', text: text }));
      });
    }
    function renderAll(keepScroll) {
      const sc = listEl.scrollTop || 0;
      pruneSelection();
      paintTop();
      paintCtx();
      renderMove();
      renderRows();
      refreshIssues();
      if (keepScroll) listEl.scrollTop = sc;
    }
    function computeMove() {
      if (!move) return null;
      const selIds = new Set(move.selected);
      const selectedRows = rows.filter((r) => selIds.has(r.id));
      if (!selectedRows.length || !move.targetId) return { invalid: true };
      if (selIds.has(move.targetId)) return { invalid: true };
      const remaining = rows.filter((r) => !selIds.has(r.id));
      let idx;
      if (move.targetId === '__START__') idx = 0;
      else if (move.targetId === '__END__') idx = remaining.length;
      else {
        const ti = remaining.findIndex((r) => r.id === move.targetId);
        if (ti < 0) return { invalid: true };
        idx = ti + (move.where === 'after' ? 1 : 0);
      }
      const finalRows = [...remaining.slice(0, idx), ...selectedRows, ...remaining.slice(idx)];
      const already = finalRows.map((r) => r.id).join('|') === rows.map((r) => r.id).join('|');
      return { finalRows, remaining, idx, selectedRows, already };
    }
    function startMove(ids) {
      const live = new Set(rows.map((r) => r.id));
      const picked = ids.filter((id) => live.has(id))
        .sort((a, b) => rows.findIndex((r) => r.id === a) - rows.findIndex((r) => r.id === b));
      if (!picked.length) return;
      move = { selected: picked, targetId: null, pinned: null, where: 'before', search: '' };
      renderAll(true);
      const p = moveHost.querySelector ? moveHost.querySelector('.kh-move-search') : null;
      if (p && p.focus) { try { p.focus(); } catch (e) { /* ignore */ } }
    }
    function cancelMove() { if (!move) return; move = null; renderAll(true); }
    function confirmMove() {
      const info = computeMove();
      if (!info || info.invalid) return;
      const first = info.selectedRows[0] ? info.selectedRows[0].id : null;
      if (!info.already) {
        rows.length = 0;
        info.finalRows.forEach((r) => rows.push(r));
        orderDirty = true; dirty = true; undo = null;
      }
      move = null; activeId = first;
      renderAll(true);
      if (first) {
        info.selectedRows.forEach((r) => flashNow(r.id));
        const el = listEl.querySelector ? listEl.querySelector('[data-id="' + first + '"]') : null;
        if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ } }
      }
    }
    function undoDelete() {
      if (!undo || move) return;
      rows.length = 0;
      snapshotClone(undo.rows).forEach((r) => rows.push(r));
      selected.clear(); (undo.selected || []).forEach((id) => selected.add(id));
      activeId = undo.activeId || null;
      dirty = !!undo.dirtyBefore; orderDirty = !!undo.orderDirtyBefore;
      const label = undo.label; undo = null; move = null;
      renderAll(true);
      D().toast('已恢复：' + label);
    }
    const snapshotClone = (arr) => arr.map((r) => Object.assign({}, r, {
      scopes: r.scopes ? r.scopes.slice() : undefined, spec: r.spec ? clone(r.spec) : undefined
    }));
    function deleteRows(ids) {
      if (move) return;
      const bad = new Set(ids);
      const gone = rows.filter((r) => bad.has(r.id));
      if (!gone.length) return;
      const label = gone.length === 1 ? gone[0].name : (gone.length + ' 项');
      undo = {
        rows: snapshotRows(), selected: new Set(selected), activeId,
        dirtyBefore: dirty, orderDirtyBefore: orderDirty, label
      };
      for (let i = rows.length - 1; i >= 0; i--) if (bad.has(rows[i].id)) rows.splice(i, 1);
      gone.forEach((r) => selected.delete(r.id));
      if (activeId && bad.has(activeId)) activeId = null;
      dirty = true;
      renderAll(true);
      D().toast('已删除 ' + label + '，可点「撤销删除」恢复');
    }
    function sortRow(id, mode) {
      if (move) return;
      const from = rows.findIndex((r) => r.id === id);
      if (from < 0) return;
      let to = from;
      if (mode === 'top' || mode === '置顶') to = 0;
      else if (mode === 'up' || mode === '上移') to = Math.max(0, from - 1);
      else if (mode === 'down' || mode === '下移') to = Math.min(rows.length - 1, from + 1);
      else if (mode === 'bottom' || mode === '置底') to = rows.length - 1;
      if (to === from) return;
      const [row] = rows.splice(from, 1);
      rows.splice(to, 0, row);
      activeId = id; undo = null; orderDirty = true; dirty = true;
      renderAll(true);
      flashNow(id);
    }

    /* ---------- 删改保存 ---------- */
    const invalidRows = () => rows.filter((r) => isFetchList && r.cmp &&
      (!r.cmpTarget || compareCandidates(new Set([r.id])).indexOf(r.cmpTarget) < 0));
    const requestClose = () => {
      if (!dirty) { if (listModal) listModal.close(); return; }
      let c = null;
      const keep = h('button', { class: 'kh-btn', type: 'button', text: '继续编辑' });
      keep.addEventListener('click', () => { if (c) c.close(); });
      const drop = h('button', { class: 'kh-btn kh-btn-danger', type: 'button', text: '放弃修改' });
      drop.addEventListener('click', () => { if (c) c.close(); if (listModal) listModal.close(); });
      c = ui.Modal.open({
        title: '有未保存的修改', size: 'sm',
        body: h('div', { class: 'kh-confirm-body', text: '本次列表有未保存的修改，关闭后会丢失。' }),
        footer: [keep, drop]
      });
    };
    const commit = () => {
      if (!dirty) return true;
      /* 清空一行再保存 = 删掉该条（与旧列表弹窗口径一致）；新加空行不会污染存储。 */
      const beforeDrop = rows.length;
      const keptRows = rows.filter((r) => String(r.name == null ? '' : r.name).trim());
      rows.length = 0; rows.push.apply(rows, keptRows);
      if (beforeDrop && !rows.length) {
        selected.clear(); activeId = null;
        ctx.applyRaw('');
        return true;
      }
      const invalid = invalidRows();
      if (invalid.length) {
        D().toast('抓取字段「' + invalid[0].name + '」的比对目标已失效，请打开配置重选目标或关闭比对', 'error');
        activeId = invalid[0].id; renderAll(true); flashNow(invalid[0].id);
        return false;
      }
      let out;
      const hasNew = rows.some((r) => r.isNew);
      if (hasNew || orderDirty) {
        out = rows.map(rawOut).filter(Boolean).join('|');
      } else {
        const next = origRaws.map((raw, i) => {
          const found = rows.find((r) => r.orig === i);
          if (!found) return '';
          return found.dirty ? serialize(found) : null;
        });
        out = kvApply(origRaw, origList, next);
        if (/(^|[|｜])\s*([|｜]|$)/.test(out) && rows.length) out = rows.map(rawOut).filter(Boolean).join('|');
      }
      ctx.applyRaw(out);
      return true;
    };

    /* ---------- 添加新条目（临时默认仅本次弹窗） ---------- */
    function applyBatchToNew(row) {
      if (caps.suffix && batchCfg.suffix !== null) {
        const base = row.spec || fallbackSpec();
        row.spec = Object.assign({}, base, clone(batchCfg.suffix), { label: String(row.name).trim() });
      }
      if (caps.point && batchCfg.point !== null) row.scopes = batchCfg.point.slice();
      if (caps.inTable && batchCfg.inTable !== null) row.mark = !!batchCfg.inTable;
      if (caps.compare && batchCfg.compare !== null) row.cmp = !!batchCfg.compare;
      if (caps.cmpTarget && batchCfg.compare === true && batchCfg.cmpTarget) row.cmpTarget = batchCfg.cmpTarget;
    }
    function addFromInput() {
      if (move) return;
      const rawIn = String(addInp.value == null ? '' : addInp.value).trim();
      if (!rawIn) { D().toast('请先输入要添加的条目'); return; }
      if (caps.cmpTarget) {
        const cands = compareCandidates(new Set(selected));
        if (batchCfg.compare === true && (!batchCfg.cmpTarget || cands.indexOf(batchCfg.cmpTarget) < 0)) {
          D().toast('新加时套用的比对目标无效，请先修改「新加时套用」并重选目标或关闭比对', 'error');
          return;
        }
      }
      const fresh = [];
      /* 去重看完整结构，不只看名字：图片固定词/图片动态词允许同内容配不同后缀、指向或表格标记。 */
      const rowKey = (row) => {
        const nm = String(row.name == null ? '' : row.name).trim();
        if (!nm) return '';
        if (isKv || isTok) return serialize(row) || nm;
        return nm;
      };
      const existing = new Set(rows.map(rowKey).filter(Boolean));
      const push = (row) => {
        const nm = String(row.name == null ? '' : row.name).trim();
        if (!nm) return;
        row.name = nm;
        if (row.spec) row.spec.label = nm;
        applyBatchToNew(row);
        const key = rowKey(row);
        if (!key || existing.has(key)) return;
        existing.add(key);
        row.id = nid(); row.orig = -1; row.isNew = true; row.dirty = false;
        fresh.push(row);
      };
      if (isKv) {
        const add = kvRows(rawIn, known);
        add.forEach((o) => {
          const row = {
            name: String(o.name == null ? '' : o.name).trim(), scopes: (o.scopes || []).slice(),
            mark: !!o.mark, cmp: !!o.cmp, origChip: String(o.raw || '')
          };
          if (spec.suffixChip) {
            row.spec = specOf(o.name);
            row.name = row.spec.label;
          }
          push(row);
        });
      } else if (isTok) {
        const bits = (F.splitLabelTokens ? F.splitLabelTokens(rawIn) : String(rawIn).split(/[|｜]/));
        bits.forEach((rawOne) => {
          const one = String(rawOne == null ? '' : rawOne).trim();
          if (!one) return;
          const fc = isFetchList ? FETCH_CMP_RE.exec(one) : null;
          const bare = fc ? one.slice(0, fc.index).trim() : one;
          const sp = specOf(bare);
          const row = { name: sp.label, spec: sp, cmp: !!fc, cmpTarget: fc ? String(fc[1] || '').trim() : '' };
          /* 若本次输入自己带了后缀，临时默认明确覆盖的字段仍以临时默认优先；未启用则保留输入。 */
          push(row);
        });
      } else {
        const S = KH.Scope;
        const bits = (S && typeof S.splitTop === 'function')
          ? S.splitTop(rawIn, '|｜\n')
          : String(rawIn).split(/[|\n｜]/).map((s) => s.trim()).filter(Boolean);
        bits.forEach((name) => push({ name }));
      }
      if (!fresh.length) { D().toast('没有新增条目（名称为空或已存在）'); return; }
      let insertAt = rows.length;
      if (addPos === 'start') insertAt = 0;
      else if (addPos === 'before' || addPos === 'after') {
        const picked = rows.filter((r) => selected.has(r.id));
        if (!picked.length) {
          D().toast('添加位置选了「' + (addPos === 'before' ? '选中行之前' : '选中行之后') + '」，请先勾选作为位置的条目，或把添加位置改为末尾', 'error');
          return;
        }
        insertAt = addPos === 'before'
          ? rows.indexOf(picked[0])
          : rows.indexOf(picked[picked.length - 1]) + 1;
      }
      rows.splice.apply(rows, [insertAt, 0].concat(fresh));
      addInp.value = '';
      if (filterText) { filterText = ''; filterInp.value = ''; }
      dirty = true; undo = null;
      renderAll(true);
      const last = fresh[fresh.length - 1];
      activeId = last.id;
      fresh.forEach((r) => flashIds.add(r.id));
      renderAll(true);
      fresh.forEach((r) => { flashIds.delete(r.id); flashNow(r.id); });
      try { if (addInp.focus) addInp.focus(); } catch (e) { /* ignore */ }
      D().toast('已添加 ' + fresh.length + ' 项');
    }
    addBtn.addEventListener('click', addFromInput);
    addInp.addEventListener('keydown', (ev) => {
      if (!ev || ev.key !== 'Enter') return;
      if (ev.preventDefault) ev.preventDefault();
      addFromInput();
    });
    async function addFromInputAsync() { addFromInput(); }
    const _unusedAdd = addFromInputAsync;
    void _unusedAdd;
    filterInp.addEventListener('input', () => { filterText = String(filterInp.value || ''); renderAll(true); });
    pickAllBtn.addEventListener('click', () => {
      meh();
      rows.filter(matchesFilter).forEach((r) => selected.add(r.id));
      renderAll(true);
    });
    pickInvBtn.addEventListener('click', () => {
      rows.filter(matchesFilter).forEach((r) => { if (selected.has(r.id)) selected.delete(r.id); else selected.add(r.id); });
      renderAll(true);
    });
    clearPickBtn.addEventListener('click', () => { selected.clear(); renderAll(true); });
    function meh() { /* 全选只加不减：过滤/清空筛选都不隐式丢选中 */ }

    futureBtn.addEventListener('click', () => {
      if (!caps.suffix && !caps.point) return;
      openConfig('future');
    });

    /* ======================================================================
     * 唯一配置弹窗：新加时默认 / 当前行 / 已选多项共用本函数与同一套渲染
     * ====================================================================== */
    let cfgOpen = 0;
    function openConfig(scope, rowId) {
      if (move) return;
      const mode = scope === 'row' ? 'row' : scope;
      const row0 = mode === 'row' ? rows.find((r) => r.id === rowId) : null;
      if (mode === 'row' && !row0) return;
      const isRow = mode === 'row';
      const isFuture = mode === 'future';
      const excluded = new Set();
      if (isRow) excluded.add(row0.id);
      else selected.forEach((id) => excluded.add(id));
      const pCands = pointCandidates().filter((name) => {
        if (!isRow) return true;
        return name !== row0.name;
      });
      const cCands = compareCandidates(excluded);
      const d = isRow ? {
        scope: mode, rowId,
        suffixOn: !!caps.suffix, suffix: suffixDraft(row0.spec || fallbackSpec()),
        pointOn: !!caps.point, pointPicked: new Set(row0.scopes || []),
        inTable: row0.mark ? 'on' : 'off',
        compare: caps.compare ? (row0.cmp ? 'on' : 'off') : 'keep',
        cmpTarget: row0.cmpTarget || '',
        sample: '甲方公司：示例值 12345 ABC'
      } : {
        scope: mode, rowId: null,
        suffixOn: caps.suffix && batchCfg.suffix !== null,
        suffixMode: caps.suffix ? (batchCfg.suffix !== null ? 'on' : 'keep') : 'keep',
        suffix: caps.suffix && batchCfg.suffix !== null ? suffixDraft(batchCfg.suffix) : freshSuffix(),
        pointOn: caps.point && batchCfg.point !== null,
        pointMode: caps.point ? (batchCfg.point !== null ? 'on' : 'keep') : 'keep',
        pointPicked: new Set(caps.point && batchCfg.point ? batchCfg.point : []),
        inTable: caps.inTable && batchCfg.inTable !== null ? (batchCfg.inTable ? 'on' : 'off') : 'keep',
        compare: caps.compare && batchCfg.compare !== null ? (batchCfg.compare ? 'on' : 'off') : 'keep',
        cmpTarget: caps.cmpTarget ? (batchCfg.cmpTarget || '') : '',
        sample: '甲方公司：示例值 12345 ABC'
      };
      if (!isRow) {
        if (!caps.suffix) d.suffixOn = false;
        if (!caps.point) d.pointOn = false;
        if (!caps.inTable) d.inTable = 'keep';
        if (!caps.compare) d.compare = 'keep';
      }
      const labelOf = isRow ? String(row0.name || '').trim() : '';
      const baseSpec = isRow && row0.spec ? row0.spec : fallbackSpec();
      const eff = () => {
        const out = {};
        if (caps.suffix) {
          if (isRow || isFuture) out.suffix = d.suffixOn ? specFromDraft(d.suffix, baseSpec, labelOf) : null;
          else out.suffix = d.suffixMode === 'on' ? specFromDraft(d.suffix, baseSpec, labelOf)
            : (d.suffixMode === 'off' ? { clear: true } : null);
        }
        if (caps.point) {
          if (isRow) out.point = Array.from(d.pointPicked);
          else if (isFuture) out.point = d.pointOn ? Array.from(d.pointPicked) : null;
          else out.point = d.pointMode === 'on' ? Array.from(d.pointPicked)
            : (d.pointMode === 'off' ? [] : null);
        }
        if (caps.inTable) out.inTable = d.inTable === 'keep' ? null : d.inTable === 'on';
        if (caps.compare) out.compare = d.compare === 'keep' ? null : d.compare === 'on';
        out.cmpTarget = (caps.cmpTarget && out.compare === true) ? String(d.cmpTarget || '').trim() : '';
        return out;
      };
      const initial = JSON.stringify(eff());
      const suffixKeepsText = () => !(d.suffix.imgMode === '#图' || d.suffix.imgMode === '#图N'
        || (d.suffix.imgMode === '#PICK' && d.suffix.imgPickOnly));
      let exp = null;
      let confirmBtn = null;
      let errEl = null;
      let hintEl = null;
      let footNote = null;
      let headPill = null;
      let targetBlock = null;
      const scopeNoun = isFetchList ? '抓取字段' : (isKv ? (caps.suffix ? '图片字段' : '图片词') : '词条');
      let suffixEditor = null;
      let suffixDetails = null;
      const vis = [];
      const pointChips = [];
      let defaultChip = null;
      let pointBox = null;
      let pointTray = null;
      let pointMeta = null;
      let pointEmpty = null;
      let pointSearch = null;
      let paintPointFilter = null;
      const targetChips = [];
      let targetBox = null;
      let targetTray = null;
      let targetMeta = null;
      let targetEmpty = null;
      let targetSearch = null;
      let paintTargetFilter = null;
      const dlgScroll = () => (exp && exp.el && exp.el.querySelector) ? exp.el.querySelector('.kh-modal-body') : null;

      const showIf = (el2, fn) => { vis.push({ el: el2, show: fn }); return el2; };
      const bind = (el2, key) => {
        const upd = () => {
          const isCheck = el2.tagName === 'INPUT' && (el2.type === 'checkbox' || (el2.getAttribute && el2.getAttribute('type') === 'checkbox'));
          const val = isCheck ? !!el2.checked : el2.value;
          if (key === 'sample' || (d.suffix && Object.prototype.hasOwnProperty.call(d.suffix, key))) d.suffix[key] = val;
          else d[key] = val;
          changed();
        };
        el2.addEventListener('input', upd);
        el2.addEventListener('change', upd);
        return el2;
      };
      const txt = (key, attrs) => bind(h('input', Object.assign({ type: 'text', 'data-kh': key }, attrs || {})), key);
      const check = (key, label, attrs) => {
        /* 取值后缀的勾选项存放在 d.suffix（bind 的写入端也在这里分流）；
           读取端必须走同一个来源，否则打开既有配置时 #占 / #期 / 去空白 / 单行 / 超链接 / 仅所选图片 会被误画成未勾选。 */
        const inSuffix = !!(d.suffix && Object.prototype.hasOwnProperty.call(d.suffix, key));
        const checkedNow = inSuffix ? d.suffix[key] : d[key];
        const cb = bind(h('input', Object.assign({
          type: 'checkbox', class: 'kh-cfg-cb', 'data-kh': key, checked: checkedNow ? true : null
        }, attrs || {})), key);
        return h('label', { class: 'kh-cfg-check' }, [cb, h('span', { text: label })]);
      };
      const select = (key, opts, attrs) => {
        const cur = (d.suffix && Object.prototype.hasOwnProperty.call(d.suffix, key)) ? d.suffix[key] : d[key];
        const s = bind(h('select', Object.assign({ class: 'kh-cfg-select', 'data-kh': key }, attrs || {}),
          opts.map((o) => h('option', { value: o[0], text: o[1], selected: String(cur) === String(o[0]) ? true : null }))), key);
        s.value = String(cur == null ? '' : cur);
        /* 原生 select 负责数据与单测兼容；视觉上短选项用分段按钮，长菜单保持原生下拉。 */
        const nativeKeys = { posMode: 1, imgMode: 1 };
        if (nativeKeys[key]) return s;
        const seg = h('div', { class: 'kh-cfg-seg kh-cfg-seg-' + key, 'data-kh-seg': key, role: 'group' });
        const btns = opts.map((o) => h('button', {
          class: 'kh-cfg-segbtn' + (String(cur) === String(o[0]) ? ' is-on' : ''),
          type: 'button', 'data-val': String(o[0]), text: o[1]
        }));
        const sync = () => {
          btns.forEach((b) => { if (b.classList) b.classList.toggle('is-on', b.getAttribute('data-val') === String(s.value)); });
        };
        btns.forEach((b) => b.addEventListener('click', () => {
          if (s.value === b.getAttribute('data-val')) return;
          s.value = b.getAttribute('data-val');
          s.dispatchEvent(new Event('change', { bubbles: true }));
        }));
        s.addEventListener('change', sync);
        btns.forEach((b) => seg.appendChild(b));
        seg.appendChild(s);
        s.hidden = true;
        return seg;
      };
      const field = (label, ctrl, cls) => h('label', { class: 'kh-cfg-field ' + (cls || '') }, [h('span', { class: 'kh-cfg-fg', text: label }), ctrl]);
      const group = (title, children, cls) => {
        const sec = h('section', { class: 'kh-cfg-group ' + (cls || '') }, [h('div', { class: 'kh-cfg-gt', text: title })].concat(children));
        return sec;
      };
      const groupMaster = (label, key) => check(key, label);
      function changed() {
        const host = dlgScroll();
        const st = host ? host.scrollTop : 0;
        const pst = pointBox ? pointBox.scrollTop : 0;
        const tst = targetBox ? targetBox.scrollTop : 0;
        paint();
        if (host) host.scrollTop = st;
        if (pointBox) pointBox.scrollTop = pst;
        if (targetBox) targetBox.scrollTop = tst;
      }
      function validate() {
        const e = eff();
        if (caps.cmpTarget && e.compare === true) {
          const t = String(e.cmpTarget || '').trim();
          if (!t) return '开启比对必须选择一个比对目标。';
          if (cCands.indexOf(t) < 0) return '原比对目标「' + t + '」已失效（被删除、改名，或该字段只取图片不能抓文字），请重选目标或关闭比对。';
        }
        if (caps.cmpTarget && e.compare === null && isFuture && batchCfg.compare === true) {
          return '当前默认比对目标已失效，请重选目标或关闭比对。';
        }
        return '';
      }
      const isDirty = () => JSON.stringify(eff()) !== initial;

      /* --- 取值后缀编辑器（所有 scope 共用同一组节点，切换只显隐不重建） --- */
      const suffixNodes = [];
      let paintSuffixPreview = null;
      if (caps.suffix) {
        const ae = h('div', { class: 'kh-sfx-edit' });
        let details = ae;
        if (!isRow) {
          if (isFuture) {
            ae.appendChild(groupMaster('为后续新增条目启用取值后缀', 'suffixOn'));
          } else {
            ae.appendChild(field('取值后缀', select('suffixMode', [
              ['keep', '不改'], ['on', '统一设为...'], ['off', '清除后缀']
            ]), 'kh-cfg-inline'));
          }
          details = h('div', { class: 'kh-sfx-details' });
          ae.appendChild(details);
        }
        suffixDetails = details;
        const posNth = h('span', { class: 'kh-cfg-inline' }, [h('span', { text: '第 ' }), txt('offsetN', { value: d.suffix.offsetN, class: 'kh-cfg-num', inputmode: 'numeric', 'aria-label': '第几格' }), h('span', { text: ' 格（右邻数）' })]);
        const posRange = h('span', { class: 'kh-cfg-inline' }, [h('span', { text: '第 ' }), txt('rangeA', { value: d.suffix.rangeA, class: 'kh-cfg-num', 'aria-label': '起始格' }), h('span', { text: ' 到 ' }), txt('rangeB', { value: d.suffix.rangeB, class: 'kh-cfg-num', 'aria-label': '结束格' }), h('span', { text: ' 格' })]);
        const posCustom = h('span', { class: 'kh-cfg-inline' }, [txt('customOffset', { value: d.suffix.customOffset, class: 'kh-cfg-text', placeholder: '@字段名 或表达式', 'aria-label': '自定义取值位置' })]);
        details.appendChild(field('取值位置', select('posMode', [
          ['right', '默认：右邻这一格'], ['single', '只读右邻一格（#1）'], ['nth', '右数第 N 格'], ['range', '1–3 范围（第 A 到 B 格）'], ['custom', '自定义位置 / 字段']
        ])));
        const pn = showIf(posNth, () => d.suffix.posMode === 'nth');
        const pr = showIf(posRange, () => d.suffix.posMode === 'range');
        const pc = showIf(posCustom, () => d.suffix.posMode === 'custom');
        details.appendChild(h('div', { class: 'kh-cfg-row' }, [pn, pr, pc]));

        const imgLimitBox = h('span', { class: 'kh-cfg-inline' }, [h('span', { text: '数量 ' }), txt('imgLimit', { value: d.suffix.imgLimit, class: 'kh-cfg-num', inputmode: 'numeric', 'aria-label': '图片数量上限' }), h('span', { text: ' 张' })]);
        const imgPickBox = h('div', { class: 'kh-cfg-row' }, [
          h('span', { class: 'kh-cfg-inline' }, [h('span', { text: '图片序号 ' }), txt('imgPick', { value: d.suffix.imgPick, class: 'kh-cfg-text', placeholder: '例如 1,3', 'aria-label': '指定图片序号' })]),
          check('imgPickOnly', '仅保留所选图片（#图1,3）；不勾＝文字与所选图片（#1,3）')
        ]);
        details.appendChild(field('图片模式', select('imgMode', [
          ['none', '文字与图片都保留（默认）'], ['#0', '#0 只保留文字，不要图片'], ['#图', '#图 只要图片（PDF 照留）'],
          ['#图N', '#图N 只要图片，最多 N 张'], ['#N', '#N 图上文字与图，最多 N 张'], ['#PICK', '#PICK 指定第几张图']
        ])));
        const imgModeHint = h('div', { class: 'kh-cfg-note kh-cfg-modehint' });
        details.appendChild(imgModeHint);
        details.appendChild(h('div', { class: 'kh-cfg-row' }, [
          showIf(imgLimitBox, () => d.suffix.imgMode === '#图N' || d.suffix.imgMode === '#N'),
          showIf(imgPickBox, () => d.suffix.imgMode === '#PICK')
        ]));
        /* 占位紧邻图片模式；#期是独立组，只被 #0 隐藏，纯 #图/#图N/#PICK 永不隐藏。 */
        const imgOccup = h('div', { class: 'kh-cfg-nearimg' }, [
          check('ph', '图片用占位符展示（#占）'),
          h('span', { class: 'kh-cfg-note', text: 'PDF 附件照常保留，不占图片名额；只有纯图模式跳过文字提取。' }),
          h('div', { class: 'kh-cfg-term' }, [
            check('term', '授权期限（从图片提取 · #期）'),
            h('div', { class: 'kh-cfg-note kh-cfg-termhelp', text: '属于图片提取，不是文字整理；选「只要图片」仍保留。' }),
            showIf(h('div', { class: 'kh-cfg-row' }, [
              h('span', { class: 'kh-cfg-inline' }, [h('span', { text: '期限别名（最多 6 个，逗号/顿号分隔） ' }),
                txt('termRaw', { value: d.suffix.termRaw, class: 'kh-cfg-text', placeholder: '例如：有效期, 截止日, 到期日', 'data-kh': 'termRaw', 'aria-label': '授权期限别名', maxlength: '160' })])
            ]), () => d.suffix.term && d.suffix.imgMode !== '#0')
          ])
        ]);
        showIf(imgOccup, () => d.suffix.imgMode !== '#0');
        details.appendChild(imgOccup);

        const anchorTxt = showIf(field('起始锚点', txt('anchor', { value: d.suffix.anchor, placeholder: '例如：/', 'aria-label': '锚点文本' })), () => d.suffix.anchorMode === 'before' || d.suffix.anchorMode === 'after' || d.suffix.anchorMode === 'between');
        const anchorTo = showIf(field('结束锚点（两锚点之间）', txt('anchorTo', { value: d.suffix.anchorTo, placeholder: '例如：复制', 'aria-label': '结束锚点' })), () => d.suffix.anchorMode === 'between');
        const sliceFirst = showIf(field('前 N 字', txt('sliceA', { value: d.suffix.sliceMode === 'first' ? d.suffix.sliceA : '4', class: 'kh-cfg-num', 'aria-label': '前 N 字' })), () => d.suffix.sliceMode === 'first');
        const sliceRange = showIf(h('div', { class: 'kh-cfg-row' }, [
          field('第 A 字', txt('sliceA', { value: d.suffix.sliceMode === 'range' ? d.suffix.sliceA : '1', class: 'kh-cfg-num', 'aria-label': '截取起始字' })),
          field('到第 B 字', txt('sliceB', { value: d.suffix.sliceB, class: 'kh-cfg-num', 'aria-label': '截取结束字' }))
        ]), () => d.suffix.sliceMode === 'range');
        const textGroups = h('div', { class: 'kh-sfx-text' }, [
          h('div', { class: 'kh-cfg-gt kh-cfg-subgt', text: '文字整理' }),
          h('div', { class: 'kh-cfg-stepnote', text: '按顺序处理：① 去空白 → ② 按锚点截取 → ③ 按字数截取。' }),
          check('stripSpace', '① 去掉全部空白（空格、换行等；处理包名时常用）'),
          h('div', { class: 'kh-cfg-step' }, [
            h('div', { class: 'kh-cfg-steplabel', text: '② 按锚点截取' }),
            select('anchorMode', [['off', '不按锚点截取'], ['before', '取锚点之前（^锚）'], ['after', '取锚点之后（>锚）'], ['between', '取两锚点之间（^甲>乙）']]),
            anchorTxt, anchorTo
          ]),
          h('div', { class: 'kh-cfg-row kh-cfg-step' }, [
            h('div', { class: 'kh-cfg-stepcol' }, [
              h('div', { class: 'kh-cfg-steplabel', text: '③ 按字数截取' }),
              select('sliceMode', [['none', '保留整段'], ['first', '取前 N 字（%N）'], ['range', '取第 A–B 字（%A-B）']])
            ]),
            sliceFirst, sliceRange
          ])
        ]);
        showIf(textGroups, suffixKeepsText);
        details.appendChild(textGroups);

        const fmtClip = showIf(h('label', { class: 'kh-cfg-field kh-cfg-inline' }, [
          h('span', { class: 'kh-cfg-fg', text: '上限' }), txt('clipChars', { value: d.suffix.clipChars, placeholder: '不填＝整行省略', class: 'kh-cfg-num', inputmode: 'numeric', 'aria-label': '单行显示最多字数' }), h('span', { text: ' 字（留空只省略一行）' })
        ]), () => d.suffix.formatClip);
        const fmtLink = showIf(field('链接模板', txt('linkTpl', { value: d.suffix.linkTpl, placeholder: '例如 https://example.com/?q={v}', 'aria-label': '链接模板' })), () => d.suffix.formatLink);
        const formatGroup = h('div', { class: 'kh-sfx-format' }, [
          h('div', { class: 'kh-cfg-gt kh-cfg-subgt', text: '文字展示' }),
          h('div', { class: 'kh-cfg-stepnote', text: '只改变文字在笔记中的显示方式，不改变取到的值。' }),
          check('formatClip', '单行显示，超出省略，悬停可看全文（~）'),
          fmtClip,
          check('formatLink', '做成可点击超链接（*），可带 {v} 模板'),
          fmtLink
        ]);
        showIf(formatGroup, suffixKeepsText);
        details.appendChild(formatGroup);

        const previewVal = h('code', { class: 'kh-cfg-pvval', 'data-kh-pv': 'value' });
        const previewRule = h('code', { class: 'kh-cfg-pvrule', 'data-kh-pv': 'rule' });
        const previewBox = h('div', { class: 'kh-cfg-preview' }, [
          h('div', { class: 'kh-cfg-preview-head' }, [
            h('b', { class: 'kh-cfg-pvtitle', text: '文字试算' }),
            h('span', { class: 'kh-cfg-note', text: '只试文字清理、锚点与截取，不模拟图片、#占 或 #期提取。' })
          ]),
          h('label', { class: 'kh-cfg-field kh-cfg-preview-input' }, [h('span', { class: 'kh-cfg-fg', text: '试一段原文' }),
            txt('sample', { value: d.suffix.sample, class: 'kh-cfg-text kh-cfg-sample', 'aria-label': '预览原文' })]),
          h('div', { class: 'kh-cfg-pvrow' }, [h('span', { text: '文字结果' }), previewVal]),
          h('div', { class: 'kh-cfg-pvrow kh-cfg-pvrule' }, [h('span', { text: '实际后缀' }), previewRule])
        ]);
        showIf(previewBox, suffixKeepsText);
        details.appendChild(previewBox);
        suffixEditor = h('div', { class: 'kh-cfg-suffix-editor' }, [ae]);
        paintSuffixPreview = () => {
          const sp = specFromDraft(d.suffix, baseSpec, labelOf || '字段');
          let v = '';
          try { v = typeof F.previewValue === 'function' ? String(F.previewValue(d.suffix.sample, sp)) : ''; } catch (e) { v = '（预览失败：' + ((e && e.message) || e) + '）'; }
          previewVal.textContent = v;
          previewRule.textContent = suffixOf(sp) || '（无后缀，默认右邻）';
          const mode = d.suffix.imgMode || 'none';
          imgModeHint.textContent = mode === '#0' ? '只保留文字，不要图片；不显示图片附加规则与 #期。'
            : (mode === '#图' ? '只要图片：不提取文字；PDF 附件照常保留，不占图片名额。'
              : (mode === '#图N' ? '只要图片，最多保留 N 张；PDF 附件照常保留，不占图片名额。'
                : (mode === '#PICK' ? (d.suffix.imgPickOnly ? '只保留指定序号的图片，不提取文字；PDF 照常保留。' : '保留文字与指定序号的图片；PDF 照常保留。')
                  : (mode === '#N' ? '图上文字与图片都保留，图片最多 N 张；PDF 不占图片名额。' : '文字与图片都保留（默认）。'))));
        };
      }
      /* --- 指向：默认状态卡 + 已选胶囊托盘 + 可搜索的复选清单（全不选＝默认全部指向） --- */
      let pointEditor = null;
      let pointInfo = null;
      if (caps.point) {
        const wrap = h('div', { class: 'kh-cfg-point' });
        defaultChip = h('button', {
          class: 'kh-cfg-point-default', type: 'button', 'data-point': '__all__',
          'aria-pressed': 'true'
        }, [
          h('span', { class: 'kh-cfg-point-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'kh-cfg-point-deftext' }, [
            h('b', { text: '默认全部指向' }),
            h('small', { text: '未指定具体字段：对所有含图片的抓取字段生效（含图文都留与 #N；#0 只取文字不计）。' })
          ]),
          h('span', { class: 'kh-cfg-point-state', text: '当前生效' })
        ]);
        defaultChip.title = '不选任何具体字段时，默认对所有含图片的抓取字段生效';
        defaultChip.addEventListener('click', () => { d.pointPicked.clear(); changed(); });
        wrap.appendChild(defaultChip);

        pointTray = h('div', { class: 'kh-cfg-point-tray', hidden: true });
        wrap.appendChild(pointTray);

        pointSearch = h('input', {
          class: 'kh-cfg-search kh-cfg-picksearch', type: 'search',
          placeholder: '筛选字段，例如：截图、图标、授权书…', 'aria-label': '筛选指向候选'
        });
        pointMeta = h('div', { class: 'kh-cfg-pickmeta' });
        wrap.appendChild(h('div', { class: 'kh-cfg-picktools' }, [pointSearch, pointMeta]));

        pointBox = h('div', { class: 'kh-cfg-pickbox', role: 'group', 'aria-label': '仅取图片的抓取字段，可多选' });
        pointEmpty = h('div', { class: 'kh-cfg-pickempty', hidden: true });
        pointBox.appendChild(pointEmpty);
        pCands.forEach((name) => {
          const b = h('button', {
            class: 'kh-cfg-pickrow', type: 'button', role: 'checkbox', 'aria-checked': 'false',
            'data-point': name, title: name + ' · 多选：点一下选中，再点取消'
          }, [
            h('span', { class: 'kh-cfg-pickmark', 'aria-hidden': 'true' }),
            h('span', { class: 'kh-cfg-pickname', text: name })
          ]);
          b.addEventListener('click', () => {
            if (d.pointPicked.has(name)) d.pointPicked.delete(name);
            else d.pointPicked.add(name);
            changed();
          });
          pointChips.push({ name, el: b });
          pointBox.appendChild(b);
        });
        wrap.appendChild(pointBox);
        paintPointFilter = () => {
          const q = String(pointSearch.value || '').trim();
          const ql = q.toLowerCase();
          let visible = 0;
          pointChips.forEach((x) => {
            const hit = !ql || x.name.toLowerCase().indexOf(ql) >= 0;
            x.el.hidden = !hit;
            if (hit) visible++;
          });
          if (pointMeta) pointMeta.textContent = q
            ? '找到 ' + visible + ' / 共 ' + pCands.length + ' 个候选'
            : '只列只要图片的抓取字段 · 共 ' + pCands.length + ' 个候选';
          if (pointEmpty) {
            if (!pCands.length) {
              pointEmpty.hidden = false;
              pointEmpty.textContent = '还没有配置为只要图片的抓取字段；保持默认全部指向即可。';
            } else if (q && !visible) {
              pointEmpty.hidden = false;
              pointEmpty.textContent = '没有名称包含「' + q + '」的仅取图片抓取字段；已选字段不会因此取消。';
            } else {
              pointEmpty.hidden = true;
              pointEmpty.textContent = '';
            }
          }
        };
        pointSearch.addEventListener('input', paintPointFilter);
        pointInfo = h('div', { class: 'kh-cfg-note kh-cfg-pointinfo' });
        wrap.appendChild(pointInfo);
        pointEditor = wrap;
      }

      /* --- 比对目标：单选搜索清单；没有默认全部，开启后必须选中一个能抓文字的字段 --- */
      let targetEditor = null;
      if (caps.cmpTarget) {
        const wrap = h('div', { class: 'kh-cfg-target' });
        wrap.appendChild(h('div', { class: 'kh-cfg-note kh-cfg-targethelp', text: '只能选一个能提取文字的抓取字段；没有默认值，开启比对后必须选择。' }));
        targetTray = h('div', { class: 'kh-cfg-target-tray' });
        wrap.appendChild(targetTray);
        targetSearch = h('input', {
          class: 'kh-cfg-search kh-cfg-picksearch', type: 'search',
          placeholder: '筛选可抓文字的字段，例如：应用名称、许可内容…', 'aria-label': '筛选比对目标'
        });
        targetMeta = h('div', { class: 'kh-cfg-pickmeta' });
        wrap.appendChild(h('div', { class: 'kh-cfg-picktools' }, [targetSearch, targetMeta]));
        targetBox = h('div', { class: 'kh-cfg-pickbox kh-cfg-targetbox', role: 'radiogroup', 'aria-label': '可抓取文字的抓取字段，单选' });
        targetEmpty = h('div', { class: 'kh-cfg-pickempty', hidden: true });
        targetBox.appendChild(targetEmpty);
        cCands.forEach((name) => {
          const b = h('button', {
            class: 'kh-cfg-pickrow kh-cfg-pickrow-radio', type: 'button', role: 'radio', 'aria-checked': 'false',
            'data-cmp': name, title: '点一下设为唯一比对目标'
          }, [
            h('span', { class: 'kh-cfg-pickmark', 'aria-hidden': 'true' }),
            h('span', { class: 'kh-cfg-pickname', text: name }),
            h('span', { class: 'kh-cfg-pickhint', text: '可抓文字' })
          ]);
          b.addEventListener('click', () => {
            if (d.cmpTarget === name) return;
            d.cmpTarget = name;
            changed();
          });
          targetChips.push({ name, el: b });
          targetBox.appendChild(b);
        });
        wrap.appendChild(targetBox);
        paintTargetFilter = () => {
          const q = String(targetSearch.value || '').trim();
          const ql = q.toLowerCase();
          let visible = 0;
          targetChips.forEach((x) => {
            const hit = !ql || x.name.toLowerCase().indexOf(ql) >= 0;
            x.el.hidden = !hit;
            if (hit) visible++;
          });
          if (targetMeta) targetMeta.textContent = q
            ? '找到 ' + visible + ' / 共 ' + cCands.length + ' 个可选'
            : '可抓文字的抓取字段 · 共 ' + cCands.length + ' 个可选';
          if (targetEmpty) {
            if (!cCands.length) {
              targetEmpty.hidden = false;
              targetEmpty.textContent = '当前没有可用的文字比对目标（只剩图片字段或已选行）；请先调整列表，或关闭比对。';
            } else if (q && !visible) {
              targetEmpty.hidden = false;
              targetEmpty.textContent = '没有名称包含「' + q + '」的可抓文字字段；已选目标不会因此取消。';
            } else {
              targetEmpty.hidden = true;
              targetEmpty.textContent = '';
            }
          }
        };
        targetSearch.addEventListener('input', paintTargetFilter);
        targetEditor = wrap;
      }

      /* --- 进表 / 比对开关 --- */
      let inTableSelect = null;
      if (caps.inTable) {
        inTableSelect = select('inTable', isRow ? [['on', '开启'], ['off', '关闭']] : [
          ['keep', '不改'], ['on', '开启'], ['off', '关闭']
        ]);
      }
      let compareSelect = null;
      if (caps.compare) {
        compareSelect = select('compare', isRow ? [['on', '开启'], ['off', '关闭']] : [
          ['keep', '不改'], ['on', '开启'], ['off', '关闭']
        ]);
      }

      const sections = [];
      if (caps.suffix) sections.push(group('取值后缀', [suffixEditor]));
      if (caps.point) {
        const pointMaster = isRow ? null
          : (isFuture ? groupMaster('让后续新增字段带上命中指向', 'pointOn')
            : field('修改字段指向', select('pointMode', [
              ['keep', '不改'], ['on', '统一指向'],
              ['off', '清除指向']
            ]), 'kh-cfg-inline'));
        sections.push(group('命中指向', [pointMaster, pointEditor].filter(Boolean), 'kh-cfg-group-point'));
      }
      const showParts = [];
      if (caps.inTable) showParts.push(field('进表', inTableSelect, 'kh-cfg-inline'));
      if (caps.compare) {
        showParts.push(field('比对', compareSelect, 'kh-cfg-inline'));
        if (caps.cmpTarget && targetEditor) {
          targetBlock = h('div', { class: 'kh-cfg-targetblock' }, [
            h('div', { class: 'kh-cfg-subgt', text: '比对目标（单选，只能和抓取到的文字比）' }),
            targetEditor
          ]);
          showParts.push(targetBlock);
        }
      }
      if (showParts.length) sections.push(group('展示与比对', showParts, 'kh-cfg-group-show'));

      errEl = h('div', { class: 'kh-cfg-error', role: 'alert', hidden: true });
      hintEl = h('div', { class: 'kh-cfg-hint' });
      const info = h('div', { class: 'kh-cfg-info' }, [
        h('b', { text: isFuture ? '接下来新增的字段' : (isRow ? '当前字段' : '已选 ' + selected.size + ' 项') }),
        h('span', { text: isFuture
          ? '仅套用到之后新增的条目；不改已有，关闭弹窗后失效，不保存为长期预设。'
          : (isRow ? '带入当前原值；保存到草稿后，还需在主窗口保存修改。' : '默认不改；只把统一设置的属性写回已勾选的 ' + selected.size + ' 项。未勾选与隐藏的未选字段保持原值。') })
      ]);
      const rootEl = h('div', { class: 'kh-cfg-root', 'data-scope': mode }, [info].concat(sections).concat([errEl, hintEl]));
      const cancelBtn = h('button', { class: 'kh-btn kh-cfg-cancel', type: 'button', text: '取消' });
      confirmBtn = h('button', { class: 'kh-btn kh-btn-primary kh-cfg-confirm', type: 'button', text: '确认应用', 'data-action': 'cfg-confirm' });
      confirmBtn.textContent = isFuture ? '用于后续新增' : (isRow ? '保存到草稿' : '应用到 ' + selected.size + ' 项');
      cancelBtn.addEventListener('click', () => { if (exp) exp.close(); });
      confirmBtn.addEventListener('click', () => {
        const msg = validate();
        if (msg) { D().toast(msg, 'error'); paint(); return; }
        if (!isDirty()) { D().toast('没有实际修改，无需应用'); return; }
        applyConfig(mode, rowId, eff(), cCands, pCands);
        if (exp) exp.close();
        renderAll(true);
      });
      function paint() {
        if (caps.suffix) {
          /* 主开关（新加时套用 / 批量统一设置）必须始终可见，折叠的只能是其下方的细节。 */
          suffixEditor.hidden = false;
          if (suffixDetails) suffixDetails.hidden = isRow ? false
            : (isFuture ? !d.suffixOn : d.suffixMode !== 'on');
          vis.forEach((v) => { v.el.hidden = !v.show(); });
          if (paintSuffixPreview) paintSuffixPreview();
        }
        if (caps.point && pointEditor) {
          if (!isRow) pointEditor.hidden = isFuture ? !d.pointOn : d.pointMode !== 'on';
          if (defaultChip) {
            const isDefault = d.pointPicked.size === 0;
            if (defaultChip.classList) defaultChip.classList.toggle('is-on', isDefault);
            if (defaultChip.setAttribute) defaultChip.setAttribute('aria-pressed', isDefault ? 'true' : 'false');
            const stateEl = defaultChip.querySelector ? defaultChip.querySelector('.kh-cfg-point-state') : null;
            if (stateEl) stateEl.textContent = isDefault ? '当前生效' : '点此恢复';
          }
          pointChips.forEach((x) => {
            const on = d.pointPicked.has(x.name);
            if (x.el.classList) x.el.classList.toggle('is-on', on);
            if (x.el.setAttribute) x.el.setAttribute('aria-checked', on ? 'true' : 'false');
          });
          if (pointTray) {
            pointTray.textContent = '';
            const picked = Array.from(d.pointPicked);
            pointTray.hidden = !picked.length;
            if (picked.length) {
              const clearPointBtn = h('button', { class: 'kh-cfg-linkbtn', type: 'button', text: '清空已选' });
              clearPointBtn.addEventListener('click', () => { d.pointPicked.clear(); changed(); });
              pointTray.appendChild(h('div', { class: 'kh-cfg-point-trayhead' }, [
                h('b', { text: '已选 ' + picked.length + ' 个具体字段' }),
                h('span', { class: 'kh-cfg-note', text: '搜索只筛下方候选，已选项始终保留。' }),
                clearPointBtn
              ]));
              const chipWrap = h('div', { class: 'kh-cfg-point-chips' });
              picked.forEach((name) => {
                const stale = pCands.indexOf(name) < 0;
                const chip = h('button', {
                  class: 'kh-cfg-point-chip' + (stale ? ' is-invalid' : ''), type: 'button',
                  title: stale ? '原指向字段已失效；点一下移除' : '点一下移除「' + name + '」'
                }, [
                  h('span', { text: name + (stale ? '（已失效）' : '') }),
                  h('span', { class: 'kh-cfg-chipx', 'aria-hidden': 'true', text: '×' })
                ]);
                chip.addEventListener('click', () => { d.pointPicked.delete(name); changed(); });
                chipWrap.appendChild(chip);
              });
              pointTray.appendChild(chipWrap);
            }
          }
          if (paintPointFilter) paintPointFilter();
          if (pointInfo) pointInfo.textContent = d.pointPicked.size === 0
            ? '当前：默认全部指向 —— 对所有含图片的抓取字段生效（含图文都留与 #N；#0 只取文字不计）。'
            : '仅指向所选 ' + d.pointPicked.size + ' 个字段。';
        }
        if (caps.cmpTarget && targetEditor) {
          targetEditor.hidden = d.compare !== 'on';
          if (targetBlock) targetBlock.hidden = d.compare !== 'on';
          const badTarget = !!d.cmpTarget && cCands.indexOf(d.cmpTarget) < 0;
          targetChips.forEach((x) => {
            const on = d.cmpTarget === x.name;
            if (x.el.classList) x.el.classList.toggle('is-on', on);
            if (x.el.setAttribute) x.el.setAttribute('aria-checked', on ? 'true' : 'false');
          });
          if (targetTray) {
            targetTray.textContent = '';
            if (targetTray.classList) {
              targetTray.classList.toggle('is-on', !!d.cmpTarget && !badTarget);
              targetTray.classList.toggle('is-invalid', badTarget);
            }
            targetTray.appendChild(h('span', { class: 'kh-cfg-target-label', text: d.cmpTarget ? (badTarget ? '原目标已失效' : '已选目标') : '尚未选择目标' }));
            if (d.cmpTarget) {
              targetTray.appendChild(h('span', { class: 'kh-cfg-target-chip' + (badTarget ? ' is-invalid' : ''), text: d.cmpTarget + (badTarget ? '（已失效）' : '') }));
            } else {
              targetTray.appendChild(h('span', { class: 'kh-cfg-note', text: '没有默认值，请从下方单选一个。' }));
            }
          }
          if (paintTargetFilter) paintTargetFilter();
        }
        if (inTableSelect) inTableSelect.hidden = false;
        const msg = validate();
        errEl.hidden = !msg;
        errEl.textContent = msg;
        const mod = isDirty();
        hintEl.textContent = mod ? '已有实际修改，确认后生效。' : '尚未有实际修改。';
        if (footNote) {
          footNote.textContent = !mod
            ? (isFuture ? '尚未设置任何新增默认；确认后，后续新增使用产品默认值。' : (isRow ? '尚未修改。' : '默认全部不改；勾选或设置至少一项后才可应用到 ' + selected.size + ' 项'))
            : (isFuture ? '确认后仅影响接下来新增的字段；不修改已有 ' + rows.length + ' 行，关闭配置或列表后失效。' : '确认后写回关键词草稿，还需要在主窗口点「保存修改」才生效。');
          if (footNote.classList) footNote.classList.toggle('is-ready', mod);
        }
        if (headPill) {
          const n = (caps.suffix && (isFuture ? d.suffixOn : (!isRow && d.suffixMode === 'on')) ? 1 : 0) + (caps.point && (isFuture ? d.pointOn : (!isRow && d.pointMode === 'on')) ? 1 : 0) + (caps.inTable && d.inTable !== 'keep' ? 1 : 0) + (caps.compare && d.compare === 'keep' && !caps.cmpTarget ? 0 : (caps.compare && d.compare !== 'keep' ? 1 : (caps.cmpTarget && d.compare === 'on' ? 1 : 0)));
          headPill.textContent = isFuture ? '新加时套用 · 已设 ' + n + ' 类' : (isRow ? '当前字段 · ' + row0.name : '已选 ' + selected.size + ' 项');
        }
        confirmBtn.disabled = !mod || !!msg;
        if (confirmBtn.classList) confirmBtn.classList.toggle('is-disabled', !mod || !!msg);
        if (targetEditor && targetEditor.classList) targetEditor.classList.toggle('is-invalid', !!msg);
      }
      paint();
      exp = ui.Modal.open({
        title: (isFuture ? '新加时套用' : (isRow ? '编辑字段：' + row0.name : '批量配置已选字段')) + ' · ' + rowTitle(),
        body: rootEl,
        size: 'lg',
        footer: [cancelBtn, confirmBtn],
        onEsc: () => { if (exp) exp.close(); return true; },
        onClose: () => {
          cfgOpen--;
          if (listModal && listModal.el && listModal.el.classList) listModal.el.classList.remove('kh-cfg-open');
          if (cfgOpen <= 0) {
            cfgOpen = 0;
            if (listModal && listModal.el && listModal.el.classList) listModal.el.classList.remove('kh-cfg-open');
          }
        }
      });
      if (exp && exp.el) {
        if (exp.el.classList) exp.el.classList.add('kh-cfg-dialog');
        const terms = OCR_TERMS();
        const typeLabel = spec.key === 'fetchLabels' ? '抓取后续字段'
          : (spec.key === 'imgOcrKeyword' ? terms.fixed
            : (spec.key === 'imgOcrNeed' ? terms.dynamic : '字段配置'));
        const titleEl = exp.el.querySelector ? exp.el.querySelector('.kh-modal-title') : null;
        if (titleEl) {
          titleEl.textContent = '';
          titleEl.appendChild(h('span', { class: 'kh-cfg-over', text: typeLabel + ' · 字段设置' }));
          headPill = h('span', { class: 'kh-cfg-pill ' + (isFuture ? 'is-warm' : (isRow ? 'is-blue' : 'is-green')), text: isFuture ? '新加时套用' : (isRow ? '当前字段 · ' + row0.name : '已选 ' + selected.size + ' 项') });
          titleEl.appendChild(h('span', { class: 'kh-cfg-headline' }, [h('b', { text: dialogHeadTitle() }), headPill]));
        }
        const noticeText = isFuture
          ? '作用对象：接下来新增的字段。仅套用到之后新增，不改已有 ' + rows.length + ' 行；关闭配置或列表后失效，不保存为长期预设。'
          : (isRow ? '作用对象：当前' + scopeNoun + '「' + row0.name + '」。原值已填好；保存后先写回关键词草稿，还需回主窗口保存修改。'
            : '作用对象：当前勾选的 ' + selected.size + ' 个字段（含被搜索过滤隐藏的已选项）。每组默认「不改」，只把设为统一值的属性写回这 ' + selected.size + ' 行；未勾选与隐藏的未选字段保持原值。');
        const headEl = titleEl ? titleEl.parentNode : null;
        if (headEl) {
          const oldNotice = headEl.querySelector ? headEl.querySelector('.kh-cfg-notice') : null;
          if (oldNotice) oldNotice.remove();
          const notice = h('div', { class: 'kh-cfg-notice ' + (isFuture ? 'is-warm' : 'is-cool'), text: noticeText });
          headEl.appendChild(notice);
        }
        const footEl = exp.el.querySelector ? exp.el.querySelector('.kh-modal-foot') : null;
        if (footEl) {
          footNote = h('span', { class: 'kh-cfg-footnote', text: '' });
          footEl.insertBefore(footNote, footEl.firstChild);
          footEl.scrollTop = 0;
          footEl.scrollLeft = 0;
        }
        paint();
        const bodyEl = exp.el.querySelector ? exp.el.querySelector('.kh-modal-body') : null;
        if (bodyEl) bodyEl.scrollTop = 0;
        cfgOpen++;
        if (listModal && listModal.el && listModal.el.classList) listModal.el.classList.add('kh-cfg-open');
      }
      return exp;
    }

    function applyConfig(mode, rowId, e, cCands, pCands) {
      if (mode === 'future') {
        batchCfg.suffix = (caps.suffix && e.suffix !== null) ? clone(e.suffix) : null;
        batchCfg.point = (caps.point && e.point !== null) ? e.point.slice() : null;
        batchCfg.inTable = caps.inTable ? e.inTable : null;
        batchCfg.compare = caps.compare ? e.compare : null;
        batchCfg.cmpTarget = caps.cmpTarget && e.compare === true ? String(e.cmpTarget || '') : '';
        const n = (batchCfg.suffix !== null ? 1 : 0) + (batchCfg.point !== null ? 1 : 0) + (batchCfg.inTable !== null ? 1 : 0) + (batchCfg.compare !== null ? 1 : 0);
        paintTop();
        D().toast('已设为仅本次新加时套用（' + n + ' 项），不改已有条目、不落盘');
        return;
      }
      const targets = mode === 'row' ? [rows.find((r) => r.id === rowId)].filter(Boolean)
        : rows.filter((r) => selected.has(r.id));
      let touched = 0;
      targets.forEach((row) => {
        let changedRow = false;
        if (caps.suffix && e.suffix !== null) {
          const base = row.spec || fallbackSpec();
          const before = suffixOf(base);
          const afterSpec = e.suffix && e.suffix.clear
            ? clearedSuffixSpec(base, String(row.name || '').trim())
            : Object.assign({}, base, clone(e.suffix), { label: String(row.name || '').trim() });
          if (suffixOf(afterSpec) !== before || isRowChangedSuffix(base, afterSpec)) {
            /* 再判一次真实语义：后缀不同才写；选项全默认时不把原值重新格式化。 */
            row.spec = afterSpec; changedRow = true;
          }
        }
        if (caps.point && e.point !== null) {
          const old = (row.scopes || []).slice();
          const same = old.length === e.point.length && old.every((x, i) => x === e.point[i]);
          if (!same) { row.scopes = e.point.slice(); changedRow = true; }
        }
        if (caps.inTable && e.inTable !== null) {
          if (!!row.mark !== !!e.inTable) { row.mark = !!e.inTable; changedRow = true; }
        }
        if (caps.compare && e.compare !== null) {
          if (!!row.cmp !== !!e.compare) { row.cmp = !!e.compare; changedRow = true; }
          if (caps.cmpTarget) {
            const nt = e.compare ? String(e.cmpTarget || '').trim() : (row.cmpTarget || '');
            if (nt !== (row.cmpTarget || '') && (e.compare || !row.cmp)) { row.cmpTarget = nt; changedRow = true; }
            if (e.compare === false && row.cmpTarget) { row.cmpTarget = ''; changedRow = true; }
            else if (e.compare && row.cmpTarget !== String(e.cmpTarget || '').trim()) { row.cmpTarget = String(e.cmpTarget || '').trim(); changedRow = true; }
          }
        }
        if (changedRow) { row.dirty = true; dirty = true; undo = null; touched++; }
      });
      if (mode === 'row') {
        D().toast(touched ? '已写入草稿，仍需点「保存修改」落盘' : '没有实际修改');
      } else {
        D().toast(touched ? '已更新草稿中的 ' + touched + ' 项，仍需点「保存修改」落盘' : '没有实际修改');
      }
    }
    function isRowChangedSuffix(base, spec2) {
      const keys = ['noImg', 'imgOnly', 'imgLimit', 'imgPick', 'simple', 'ph', 'term', 'termLabels', 'offset',
        'stripSpace', 'anchor', 'anchorMode', 'anchorTo', 'sliceSpec', 'clip', 'clipChars', 'link', 'linkTpl'];
      for (let i = 0; i < keys.length; i++) {
        if (JSON.stringify(base ? base[keys[i]] : undefined) !== JSON.stringify(spec2 ? spec2[keys[i]] : undefined)) return true;
      }
      return false;
    }
    function clearedSuffixSpec(base, label) {
      const out = clone(base || fallbackSpec()) || fallbackSpec();
      const fresh = fallbackSpec();
      const keys = ['noImg', 'imgOnly', 'imgLimit', 'imgPick', 'simple', 'ph', 'term', 'termLabels', 'offset',
        'offsetInvalid', 'stripSpace', 'anchor', 'anchorMode', 'anchorTo', 'sliceSpec', 'clip', 'clipChars', 'link', 'linkTpl'];
      keys.forEach((k) => { out[k] = clone(fresh[k]); });
      out.label = label;
      return out;
    }

    renderAll(false);
    listModal = ui.Modal.open({
      title: spec.label + ' · 修改',
      body: root,
      size: 'lg',
      saveLabel: '保存修改',
      onBeforeClose: () => {
        if (!dirty) return true;
        requestClose();
        return false;
      },
      onEsc: () => {
        if (move) { cancelMove(); return true; }
        return false;
      },
      onSave: commit
    });
    if (listModal && listModal.el) {
      if (listModal.el.classList) {
        listModal.el.classList.add('kh-lr-modal');
        if (!isTok && !isKv) listModal.el.classList.add('kh-lr-plain');
      }
      const titleEl = listModal.el.querySelector ? listModal.el.querySelector('.kh-modal-title') : null;
      if (titleEl) {
        const terms = OCR_TERMS();
        const listLabel = spec.key === 'fetchLabels' ? '抓取后续字段'
          : (spec.key === 'imgOcrKeyword' ? terms.fixed
            : (spec.key === 'imgOcrNeed' ? terms.dynamic : (spec.label || rowTypeName)));
        titleEl.textContent = '';
        titleEl.appendChild(h('span', { class: 'kh-lr-crumb' }, [
          h('span', { class: 'kh-lr-crumbroot', text: '编辑关键词' }),
          h('span', { class: 'kh-lr-sep', text: '›' }),
          h('b', { class: 'kh-lr-title', text: listLabel })
        ]));
        titleEl.appendChild(h('span', { class: 'kh-lr-count', text: rows.length + ' 项' }));
      }
      const footEl = listModal.el.querySelector ? listModal.el.querySelector('.kh-modal-foot') : null;
      if (footEl) {
        footEl.insertBefore(h('span', { class: 'kh-lr-footnote', text: '● 仅写回主窗口草稿，主窗口保存后才生效' }), footEl.firstChild);
      }
    }
    return listModal;
  }

  ui.Fields = { create, layout, labelChip, kvChips, kvRows, kvPatch, kvApply, suffixOf, computeMoveOrder };
})();
