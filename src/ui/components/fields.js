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
          const out = [];
          for (const one of str.split('|')) { const t = one.trim(); if (t.length) out.push(t); }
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
        } : !csvSplit ? plainSplit : (s) => plainSplit(String(s == null ? '' : s).replace(/[,，、;；]/g, '|'));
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
             * 【2.0.6.1 需求②】`suffixChip`（图上须有的字段值）：这框填的也是**抓取字段名**（可带
             * `!`/`^` 等修饰），后缀同样不参与命中 —— 画成徽标才看得见"名字是名字、修饰是修饰"，
             * 否则用户会以为 `开发者 ! ^高价` 整串都要在图里出现。 */
            const tok0 = (spec.token || spec.suffixChip || spec.kvSuffix)
              ? (labelSegs(list[i], { kv: spec.kvSuffix })[0] || { name: list[i], suffix: '' })
              : { name: list[i], suffix: '' };
            /* 【2.0.7.2 需求④】原先这里还有一条 `suffixHide`（图片动态关键词只显示名字、不画后缀徽标，
             * 因为 2.0.7.1 认定"后缀只用来认出字段名、不改取值"）。那个认定本轮被推翻：
             * 后缀在这一格**真生效**（`开发者^高价` 先裁出 `a公司` 再比），所以徽标必须画出来 ——
             * 一个"能改取值"的后缀却画成名字的一部分，用户没法判断自己到底配了什么。
             * 分支已删：现在只有"画徽标"一种口径，不再有第二个开关。 */
            const tok = tok0;
            /* 【2026-11-03 需求 m00625】图片命中词 / 图片动态词在「添加关键词」里**只显示词条名**：
             * `@指向字段` 与后缀都只在「修改」弹窗里看。`labelSegs` 的 kv 分支只剥 `#表`，
             * `一对一@应用名称` 这种会整串当名字 ⇒ 这里再把 `@字段` 与后缀剥掉，只留 label。 */
            const chipName = (spec.listEdit && spec.kvBatch) ? kvDisplayName(list[i]) : tok.name;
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
           * 【2.0.6.1 需求②】图片动态关键词（`suffixChip`）**不出这句**：它填的是抓取字段名，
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
          const F = KH.Fetch || {};
          const known = knownFields();
          const isKv = !!spec.kvBatch;
          const isTok = !!spec.token;
          /* 【2026-11-16】只有「抓取后续字段」这一格有「和谁比」：它自己的行就是候选来源。 */
          const isFetchList = isTok && String(spec.key || '') === 'fetchLabels';
          /* 图片动态关键词（`suffixChip`）的条目 = 字段名 + 取值后缀 + @指向 + #表：
           * 后缀也要结构化编辑，所以这里的行同时带「指向」与「后缀」两件。 */
          const hasSuffix = isTok || (isKv && !!spec.suffixChip);
          const specOf = (raw) => {
            if (typeof F.parseLabelSpec === 'function') {
              try { return F.parseLabelSpec(raw); } catch (e) { /* 退回裸名 */ }
            }
            return {
              label: String(raw == null ? '' : raw), simple: false, imgOnly: false, imgLimit: 0,
              noImg: false, offset: '', offsetInvalid: false, stripSpace: false, anchor: '', sliceSpec: '', clip: false
            };
          };
          const origRaw = String(st.raw == null ? '' : st.raw);
          const origRows = isKv ? kvRows(origRaw, known) : split(origRaw).map((raw) => ({ raw: raw }));
          const rows = [];
          /* 【2026-11-16】「和谁比」下拉的候选＝当前所有行的字段名，所以任何一处改名/增删都要重算。
           * 每一行把自己的重算函数登记进来，改名时统一刷（行被重建时列表会清空，不会攒野回调）。 */
          const cmpSels = [];
          const refreshCmpSels = () => {
            for (let i = 0; i < cmpSels.length; i++) {
              try { cmpSels[i](); } catch (e) { /* 关掉弹窗时行已拆，忽略 */ }
            }
          };
          for (let i = 0; i < origRows.length; i++) {
            const o = origRows[i];
            const row = { orig: i, gone: false, dirty: false, isNew: false, picked: false, el: null };
            if (isKv) {
              row.name = o.name;
              row.scopes = (o.scopes || []).slice();
              row.mark = !!o.mark;
              /* 【#比】比对标记和进表一样是逐词标记：不复制过来的话，重开弹窗时勾选态会全丢。 */
              row.cmp = !!o.cmp;
              /* 【#116】保留**原文那一段**：诊断要看用户到底写了什么。
               * 下面 `suffixChip` 的 `specOf` 会把后缀/`@` 吃进 spec，`row.name` 只剩裸词，
               * 若用拼回来的文字诊断，`@字段` 这一段就凭空消失了（正好是我们要抓的错）。 */
              row.origChip = String(o.raw == null ? '' : o.raw);
              if (spec.suffixChip) { row.spec = specOf(row.name); row.name = row.spec.label; }
            } else if (isTok) {
              /* 【2026-11-16】先剥 `#比=对象` 再交给 parseLabelSpec：标记在末尾，剥完字段名才干净。
               * 不复制过来就会像上一轮的 #比 一样 —— 重开弹窗时勾选态与对象全丢。 */
              const rawTok = String(o.raw == null ? '' : o.raw).trim();
              const fc = FETCH_CMP_RE.exec(rawTok);
              const bare = fc ? rawTok.slice(0, fc.index).trim() : rawTok;
              row.cmp = !!fc;
              row.cmpTarget = fc ? String(fc[1] || '').trim() : '';
              row.name = specOf(bare).label;
              row.spec = specOf(bare);
            }
            else row.name = String(o.raw == null ? '' : o.raw);
            rows.push(row);
          }
          let dirty = false;

          const listEl = h('div', { class: 'kh-list-rows' });
          /* 【2.0.13 批3】一条都没筛中时给个能点的话：否则只剩空列表，用户不知道该清筛选还是该加词。 */
          const noResT = h('span', { class: 'kh-list-nores-t' });
          const noResBtn = h('button', { class: 'kh-mini-btn kh-list-nores-btn', type: 'button', text: '清空筛选' });
          const noResEl = h('div', { class: 'kh-list-nores', hidden: true }, [noResT, noResBtn]);
          noResBtn.addEventListener('click', () => { filter.value = ''; applyFilter(); });
          /* 【#116】指向诊断条：写错的 `@字段名` 以前静默不生效，在这里当场列出来。 */
          const issueEl = h('div', { class: 'kh-issue-list', hidden: true });
          /* 【2.0.20 · 用户 m04287 方案 A】字段·修改改成「左列表 + 右详情」工作台：
           * 列表一行一个字段（只留 勾选/名字/取值摘要），点哪一行右边就显示那一行的取值设置；
           * 批量设置也在右边这块面板里做（底部条上的「批量设置…」）。行内不再展开详情。 */
          const detailBody = h('div', { class: 'kh-wb-detail-body' });
          const batchCount = h('span', { class: 'kh-wb-batchcount' });
          const batchTip = h('span', { class: 'kh-wb-batchtip' });
          /* 【2.0.8.21 缺陷③】`knownFields()` 读到的「抓取后续字段」原文，留给诊断去解析**值规格**：
           * 名字对得上不代表拿得到文字（`#图` 只取图片、`@0` 位置写坏），这种也要提示。 */
          const countEl = h('span', { class: 'kh-list-count' });
          const filter = h('input', {
            class: 'kh-input kh-list-filter', type: 'search',
            placeholder: isKv ? '按词、字段名或 #表 过滤' : '按词过滤'
          });
          const addInp = h('input', {
            class: 'kh-input kh-list-add', type: 'text',
            placeholder: isKv ? '输入新词，回车添加（后缀/指向可在「本批新增设置」里统一配）'
              : isTok ? '输入新字段名，回车添加（后缀可在「本批新增设置」里统一配）' : '输入后回车添加'
          });

          const alive = () => rows.filter((r) => !r.gone);
          const pickedRows = () => alive().filter((r) => r.picked);

          /* ---------- 【2026-12-17 需求③·重做】本批新增设置（不是预设） ----------
           * 每次添加前在界面上临时配好「这一批新词」统一的后缀/指向/进表/比对：
           * 只作用于这次弹窗里新加的条目（点保存后生效），不落盘、不改已有行，关掉弹窗就清空。 */
          let posSel = null, cfgBtn = null, cfgPanel = null, cfgScopeSlot = null;
          const batchCfg = (isKv || isTok) ? {
            name: '本批新增', spec: specOf(''),
            scopes: [], mark: false, cmp: false
          } : null;
          /* 把本批取值设置盖到某个新条目的 spec 上（label 保留词条自己的名字） */
          const CFG_SPEC_KEYS = ['noImg', 'imgOnly', 'imgLimit', 'imgPick', 'simple', 'offset', 'offsetInvalid',
            'stripSpace', 'anchor', 'anchorMode', 'anchorTo', 'sliceSpec', 'clip', 'clipChars', 'ph', 'term',
            'termLabels', 'link', 'linkTpl'];
          const applyCfgSpec = (sp, src) => {
            for (const k of CFG_SPEC_KEYS) {
              if (Object.prototype.hasOwnProperty.call(src, k)) {
                sp[k] = Array.isArray(src[k]) ? src[k].slice() : src[k];
              }
            }
            return sp;
          };
          const cfgSpecActive = () => {
            if (!batchCfg) return false;
            if (typeof F.suffixTextOf === 'function') {
              try { if (String(F.suffixTextOf(batchCfg.spec) || '')) return true; } catch (e) { /* 忽略 */ }
            }
            return CFG_SPEC_KEYS.some((k) => {
              const v = batchCfg.spec[k];
              if (v && typeof v === 'object') return Object.keys(v).length > 0;
              return v !== '' && v !== false && v !== 0 && v != null;
            });
          };
          /* 新词指向 = 输入里自带的 @字段 ∪ 本批设置的指向（本批为空＝不额外限定） */
          const mergeCfgScopes = (own) => {
            const out = (own || []).slice();
            const add = (batchCfg && batchCfg.scopes) || [];
            for (const sc of add) if (out.indexOf(sc) < 0) out.push(sc);
            return out;
          };

          /* 【2026-12-17 需求⑤】抓取字段快加时可指定插入位置（只给抓取字段列表） */
          if (isTok) {
            posSel = h('select', { class: 'kh-input kh-add-pos', title: '新加的字段放到哪里：默认接在列表末尾；选中某一行后可插到它前面/后面' });
            for (const o of [['end', '加到末尾'], ['after', '选中行之后'], ['before', '选中行之前'], ['front', '加到最前']]) {
              posSel.appendChild(h('option', { value: o[0], text: o[1] }));
            }
            posSel.value = 'end';
          }

          /* ---------- 【2026-12-17 需求⑤】批量移动勾选行（筛选找同类 → 全选 → 移到一起） ---------- */
          let movePanel = null;
          const moveMode = h('select', { class: 'kh-input kh-move-mode', title: '把勾选的条目移到哪里' });
          for (const o of [['front', '移到最前'], ['end', '移到最后'], ['before', '移到某字段之前'], ['after', '移到某字段之后'], ['index', '移到第 N 位']]) {
            moveMode.appendChild(h('option', { value: o[0], text: o[1] }));
          }
          moveMode.value = 'front';
          const moveAnchor = h('select', { class: 'kh-input kh-move-anchor', title: '贴到哪个字段旁边（候选不含已勾选的行）' });
          const moveIndex = h('input', { class: 'kh-input kh-move-index', type: 'number', min: '1', value: '1', title: '移到第几位（1 = 最前）' });
          const paintMoveMode = () => {
            const m = String(moveMode.value || 'front');
            moveAnchor.hidden = !(m === 'before' || m === 'after');
            moveIndex.hidden = m !== 'index';
          };
          const refreshMovePanel = () => {
            const sel = pickedRows();
            const rest = alive().filter((r) => sel.indexOf(r) < 0);
            moveAnchor.textContent = '';
            for (const r of rest) {
              const nm = String(r.name == null ? '' : r.name).trim() || '（没名字）';
              moveAnchor.appendChild(h('option', { value: String(rows.indexOf(r)), text: nm }));
            }
            const a = (activeRow && !activeRow.gone && sel.indexOf(activeRow) < 0) ? activeRow : null;
            moveAnchor.value = a ? String(rows.indexOf(a)) : (rest.length ? String(rows.indexOf(rest[0])) : '');
            const maxN = rest.length + 1;
            moveIndex.max = String(maxN);
            moveIndex.value = String(Math.max(1, Math.min(maxN, parseInt(moveIndex.value, 10) || 1)));
            paintMoveMode();
          };
          const doMovePicked = () => {
            const sel = pickedRows();
            if (!sel.length) { D().toast('先勾选要移动的条目'); return; }
            const modeV = String(moveMode.value || 'front');
            const rest = rows.filter((r) => sel.indexOf(r) < 0);
            const liveRest = rest.filter((r) => !r.gone);
            let out;
            if (modeV === 'front') out = sel.concat(rest);
            else if (modeV === 'end') out = rest.concat(sel);
            else if (modeV === 'before' || modeV === 'after') {
              const target = rows[parseInt(String(moveAnchor.value), 10)];
              if (!target || target.gone || sel.indexOf(target) >= 0) { D().toast('先选一个要贴到哪个字段旁边'); return; }
              const pos = rest.indexOf(target);
              out = modeV === 'before'
                ? rest.slice(0, pos).concat(sel, rest.slice(pos))
                : rest.slice(0, pos + 1).concat(sel, rest.slice(pos + 1));
            } else {
              const n = Math.max(1, Math.min(liveRest.length + 1, parseInt(String(moveIndex.value), 10) || 1));
              if (n - 1 < liveRest.length) {
                const pos = rest.indexOf(liveRest[n - 1]);
                out = rest.slice(0, pos).concat(sel, rest.slice(pos));
              } else if (liveRest.length) {
                const pos = rest.indexOf(liveRest[liveRest.length - 1]) + 1;
                out = rest.slice(0, pos).concat(sel, rest.slice(pos));
              } else out = rest.concat(sel);
            }
            rows.splice(0, rows.length, ...out);
            orderDirty = true;
            dirty = true;
            renderAll();
            refreshMovePanel();   /* 行序已变：锚点候选的 value 是 rows 下标，必须重建，否则二次移动会错位 */
            syncCount();
            D().toast('已移动 ' + sel.length + ' 条');
          };
          const moveOk = h('button', { class: 'kh-btn kh-move-ok', type: 'button', text: '移动' });
          const moveCancel = h('button', { class: 'kh-mini-btn kh-move-cancel', type: 'button', text: '收起' });
          moveOk.addEventListener('click', doMovePicked);
          moveCancel.addEventListener('click', () => { movePanel.hidden = true; });
          moveMode.addEventListener('change', paintMoveMode);
          movePanel = h('div', { class: 'kh-move-panel', hidden: true }, [
            h('div', { class: 'kh-move-row' }, [h('span', { class: 'kh-move-label', text: '把勾选的行' }), moveMode]),
            h('div', { class: 'kh-move-row' }, [moveAnchor, moveIndex]),
            h('div', { class: 'kh-move-foot' }, [
              moveOk, moveCancel,
              h('span', { class: 'kh-move-tip', text: '可先用筛选框找同类，再全选一起移动' })
            ])
          ]);
          movePanel.hidden = true;   /* 显式置一次：不依赖 hidden 属性的反射 */
          /* 【2.0.16.8 · m21101】「@指向」按钮的文字必须是**短摘要**。用户现场有十几个字的抓取字段名，
           * 这一行里同时挤着 词输入框 + 指向 + 进表 + 比对 + 取值，按钮一长，词就被压到看不清（原话：
           * 「指向字段太长的话现在会挤压，导致词看不清看不见」）。这里每个名字最多 8 个字，完整清单
           * 挂到 title（悬停可读回）；宽度上限另由 CSS 用 em 控制。 */
          const SCOPE_NAME_MAX = 8;
          const scopeCut = (s) => {
            const t = String(s == null ? '' : s);
            return t.length > SCOPE_NAME_MAX ? (t.slice(0, SCOPE_NAME_MAX) + '…') : t;
          };
          const scopeTitleOf = (row) => {
            const list = (row.scopes || []).join('、');
            return '这个词对哪些抓取字段的图生效（可多选）：' + (list || '全部字段');
          };
          const scopeLabel = (row) => {
            const n = (row.scopes || []).length;
            if (!n) return '全部字段';
            if (n === 1) return scopeCut(row.scopes[0]);
            if (n === 2) return scopeCut(row.scopes[0]) + '、' + scopeCut(row.scopes[1]);
            return scopeCut(row.scopes[0]) + ' 等 ' + n + ' 个';
          };
          /* 改完指向必须同时刷新文字与 title —— 只刷文字会让悬停永远停在旧字段上。 */
          const paintScopeBtn = (row) => {
            if (!row._scopeBtn) return;
            row._scopeBtn.textContent = scopeLabel(row);
            row._scopeBtn.title = scopeTitleOf(row);
          };
          const hiddenPicked = () => pickedRows().filter((r) => r.el && r.el.hidden);
          /* 【2026-11-14 批1】批量删除必须写明「有 N 条被筛选隐藏」。
           * 【2.0.11 批2】口径改成**只删看得见的勾选**：勾 A → 搜 B → 点删除，A 不会再跟着消失；
           * 警告条同时说清「哪几条没删」与「删掉几条」。 */
          const paintBulk = () => {
            const n = pickedRows().length;
            const hid = hiddenPicked().length;
            const vis = n - hid;
            delBtn.textContent = vis ? '删除选中（' + vis + ' 条）' : '删除选中';
            const warn = (n && hid)
              ? '⚠ 已选的 ' + n + ' 条里有 ' + hid + ' 条被当前筛选隐藏；删除只作用于可见的 ' + vis + ' 条，隐藏的会留下'
              : '';
            bulkWarn.textContent = warn;
            bulkWarn.hidden = !warn;
          };
          /* 【2.0.13 批3】搜索命中：名称在**输入框**里，没法逐字标亮 ⇒
           * ① 命中的行整行打 `is-hit`（左侧强调条）；
           * ② 命中来自 `@指向` / `取值后缀` 这类**看不见的地方**时，行尾补一句「筛中：…」
           *    并把命中的字用 <mark> 标出来 —— 否则用户会以为筛选坏了（只有名字命中就不重复一行）。
           * ③ 计数同时报「筛中 K 条」，不再只有一个总数。 */
          let filterQ = '';
          let filterHits = -1;
          const extraText = (row) => isKv
            ? ((row.scopes || []).join(' ') + ' ' + ((row.scopes && row.scopes.length) ? '' : '全部字段') + (row.mark ? ' #表' : '') + (row.cmp ? ' #比' : ''))
            : hasSuffix ? (row.spec && typeof F.suffixTextOf === 'function' ? F.suffixTextOf(row.spec) : '') : '';
          /* 行文字＝名称 + 附加部分；与旧实现逐字等价（改名/筛选口径一个字节都不许变） */
          const rowText = (row) => (isKv || hasSuffix) ? (row.name + ' ' + extraText(row)) : row.name;
          const matchInfo = (row, q) => {
            if (!q) return null;
            const name = String(row.name == null ? '' : row.name);
            const extra = String(extraText(row) || '');
            const inName = name.toLowerCase().indexOf(q) >= 0;
            const inExtra = extra.toLowerCase().indexOf(q) >= 0;
            if (!inName && !inExtra) return null;
            return { inName: inName, inExtra: inExtra, extra: extra };
          };
          const paintHit = (row, q, info) => {
            if (row.el && row.el.classList) row.el.classList.toggle('is-hit', !!info);
            const why = row._why;
            if (!why) return;
            if (!info || info.inName) { why.hidden = true; why.textContent = ''; return; }
            const src = String(info.extra || '');
            why.textContent = '';
            why.appendChild(h('span', { class: 'kh-list-why-t', text: '筛中：' }));
            const low = src.toLowerCase();
            /* 极少数字符小写化会改长度（如 `İ`）⇒ 位置对不上，就整段原样显示、不硬标 */
            if (low.length !== src.length) {
              why.appendChild(h('span', { text: src }));
              why.hidden = false;
              return;
            }
            let i = 0;
            while (i < src.length) {
              const at = low.indexOf(q, i);
              if (at < 0) { why.appendChild(h('span', { text: src.slice(i) })); break; }
              if (at > i) why.appendChild(h('span', { text: src.slice(i, at) }));
              why.appendChild(h('mark', { class: 'kh-list-hit', text: src.slice(at, at + q.length) }));
              i = at + q.length;
            }
            why.hidden = false;
          };
          const syncCount = () => {
            const mid = filterQ ? ('，筛中 ' + (filterHits < 0 ? 0 : filterHits) + ' 条') : '';
            countEl.textContent = '共 ' + alive().length + ' 条' + mid + '，已选 ' + pickedRows().length + ' 条';
            paintBulk();
            refreshIssues();
            /* 2.0.20 方案 A：底部批量条只在真勾了东西时说话 */
            const nSel = pickedRows().length;
            batchCount.textContent = nSel ? ('已勾选 ' + nSel + ' 条') : '';
            batchTip.textContent = nSel ? '只改点名的项，其余不动' : '勾左边任意行 → 批量改';
          };

          /* 【#116 需求】指向诊断：`@字段名` 写错时以前整条静默不生效（`splitScope` 只把配不上的
           * `@…` 当普通词处理，为的是老配置零影响）。用户口径：这种失败必须当场看得见。
           * 这里**只提示、不改判定** —— 判定仍是 `splitScope`，所以提醒一行都不影响已有配置的命中。
           * 每次行变化（增删改/过滤/重画）都重算：用户改对之后提醒自己就消失。 */
          const refreshIssues = () => {
            /* 【#116】诊断在 `src/core/scope.js`：设置页**不加载** `src/features/img-ocr.js`，
             * 从前写成 `KH.ImgOcr.scopeIssues` 时，用户最常编辑的地方永远看不到提醒。 */
            const scope = KH.Scope;
            if (!issueEl) return;
            if (!isKv || !scope || typeof scope.scopeIssues !== 'function') { issueEl.hidden = true; return; }
            /* 拼回「原样写法」再诊断：`rowText` 是给人看的（含「全部字段」这类说明），
             * 直接喂给解析器会让词尾多出几个字、`@` 不在末尾，永远查不出问题。 */
            const issueChip = (row) => {
              if (!isKv) return String(row.name || '');
              if (!row.dirty && row.origChip != null) return row.origChip;
              let one = String(row.name || '').trim();
              for (const sc of (row.scopes || [])) one += '@' + sc;
              if (row.mark) one += ' #表';
              if (row.cmp) one += ' #比';
              return one;
            };
            const rawAll = alive().map(issueChip).join('|');
            /* 只有「图上须有的字段值」（动态词）会被拿来比文字。判据是**条目自己**的取值方式：
             * `@指向` 只决定去哪张图的 OCR 文字里找，指向字段取图不取文字跟它无关
             * （用户 2026-11-12 纠正；旧实现拿指向字段的规格判，导致全是误报）。 */
            const opts = { needText: !!spec.suffixChip };
            const list = scope.scopeIssues(rawAll, known, opts) || [];
            issueEl.textContent = '';
            if (!list.length) { issueEl.hidden = true; return; }
            issueEl.hidden = false;
            for (let i = 0; i < list.length; i++) {
              const it = list[i];
              const text = it.kind === 'noText'
                ? '「' + it.name + '」这条动态词自己'
                  + (it.reason === 'image-only'
                    ? '配的是「只要图片」，取回的是图片占位符、没有文字，拿它当判据永远比不中 —— 请把它的「取什么内容」改成含文字'
                    : '的取值位置写坏了（取不到格子），拿它当判据永远比不中 —— 请重设它的「取哪一格」')
                : it.kind === 'suffix'
                  ? '「@' + it.name + '」把取值后缀写进了指向，这样永远配不上 —— 后缀请写在「抓取后续字段」里，'
                    + '这里只写字段名' + (it.suggest ? '（例如 @' + it.suggest + '）' : '')
                  : '「@' + it.name + '」不是已配的抓取字段，这条不会按字段生效'
                    + (it.suggest ? ' —— 是不是「' + it.suggest + '」？' : '');
              issueEl.appendChild(h('div', { class: 'kh-issue-row', text: '⚠ ' + text }));
            }
          };

          /* ---------- 指向面板：可搜索 + 多选；行里与「批量」共用这一份 ---------- */
          const scopePanel = h('div', { class: 'kh-scope-panel', hidden: true });
          const scopeTitle = h('span', { class: 'kh-scope-title' });
          const scopeClose = h('button', { class: 'kh-mini-btn kh-scope-close', type: 'button', text: '×', title: '收起' });
          const scopeSearch = h('input', {
            class: 'kh-input kh-scope-search', type: 'search',
            placeholder: '搜索抓取字段（没配置就去「抓取后续字段」里加）'
          });
          const scopeAll = h('input', { type: 'checkbox' });
          const scopeListEl = h('div', { class: 'kh-scope-list' });
          const scopeHint = h('span', { class: 'kh-scope-hint', text: '勾选即时生效' });
          const scopeOnlyImg = h('input', { class: 'kh-scope-onlyimg', type: 'checkbox' });
          scopeOnlyImg.checked = true;
          const scopeFilterNote = h('span', { class: 'kh-scope-hint kh-scope-filter-note', text: '' });
          const bulkReplace = h('button', { class: 'kh-btn kh-btn-primary kh-scope-op', type: 'button', text: '替换选中' });
          const bulkAppend = h('button', { class: 'kh-btn kh-scope-op', type: 'button', text: '追加到选中' });
          let scopeMode = 'single';        // single = 改某一行；bulk = 改勾选的所有行
          let scopeTarget = null;
          const scopeBoxes = [];
          /* 【2.0.16.8 · m21072】指向候选只列**会出图**的抓取字段。
           * 用户原话：「图片关键词、动态词的指向设置，只应该指向有图片的抓取字段，现在全都列出来了，
           * 选文本字段没有意义」。判据只看「抓取后续字段」里的值规格：显式写了 `#0`（不要图片）的
           * 字段一定不出图，默认折起来；**已勾选的字段永远显示**（否则用户看不见自己选了什么、
           * 也取消不掉）。没写图片后缀的字段仍可能留图（`parseFetchLabel()` 没写后缀时默认保留），所以不当成不出图。 */
          const imgDeadNames = () => {
            const dead = [];
            for (const sp of fetchSpecsSeen) if (sp.noImg && dead.indexOf(sp.name) < 0) dead.push(sp.name);
            return dead;
          };
          const paintScopeList = () => {
            const q = String(scopeSearch.value == null ? '' : scopeSearch.value).trim().toLowerCase();
            const dead = imgDeadNames();
            const onlyImg = !!scopeOnlyImg.checked;
            const picking = !scopeAll.checked;
            let hidden = 0;
            for (const b of scopeBoxes) {
              const hitQ = !q || b.name.toLowerCase().indexOf(q) >= 0;
              /* 【2.0.22.2 · 用户 m04343】原来只在「框没勾上」时才隐藏，可「全部字段」态所有框都是
               * 勾上的 ⇒ 勾这开关永远没反应（实测隐藏 0 行）。现在：不限定态一律隐藏写死 #0 的字段；
               * 挑字段态只保留**已勾选**的（否则用户看不见自己选了什么，也取消不掉）。 */
              const deadHide = onlyImg && dead.indexOf(b.name) >= 0 && !(picking && b.cb.checked);
              if (deadHide && hitQ) hidden += 1;
              b.el.hidden = !hitQ || deadHide;
            }
            if (scopeFilterNote) {
              scopeFilterNote.textContent = hidden
                ? ('已隐藏 ' + hidden + ' 个写了「#0 不要图片」的字段')
                : ((picking && !scopeChecked().length) ? '一个都不勾＝全部字段（不限定）' : '');
            }
          };
          const scopeChecked = () => scopeBoxes.filter((b) => b.cb.checked).map((b) => b.name);
          const scopeApply = (targets, mode2) => {
            let n = 0;
            for (const row of targets) {
              const next = scopeAll.checked ? [] : scopeChecked();
              if (mode2 === 'append') {
                const uniq = (row.scopes || []).slice();
                for (const v of next) if (uniq.indexOf(v) < 0) uniq.push(v);
                row.scopes = uniq;
              } else {
                row.scopes = next.slice();
              }
              if (row === batchCfg) {
                /* 本批新增设置：只是这一批新词要套用的指向，不动已有行，也不标脏 */
                if (typeof row._paint === 'function') row._paint();
              } else {
                row.dirty = true;
                paintScopeBtn(row);
                n += 1;
              }
            }
            if (n) dirty = true;
            syncCount();
            return n;
          };
          const refreshScopeBoxes = (cur) => {
            const all = !(cur && cur.length);
            scopeAll.checked = all;
            /* 【2.0.20.1 · 用户 m16325】「全部字段」= 每个字段都生效，所以各字段显示为**已勾选**；
             * 勾选框同时置灰（配置里没有「除了某个字段」这种表达），要挑字段就先取消「全部字段」。 */
            for (const b of scopeBoxes) {
              b.cb.checked = all ? true : (cur.indexOf(b.name) >= 0);
              b.cb.disabled = all;
            }
          };
          const openScope = (target) => {
            scopeMode = target === 'bulk' ? 'bulk' : 'single';
            scopeTarget = target;
            scopeTitle.textContent = scopeMode === 'bulk'
              ? ('指向 · 已选 ' + pickedRows().length + ' 条')
              : ('指向 · ' + (target.name || '（未命名）'));
            refreshScopeBoxes(scopeMode === 'bulk' ? [] : (target.scopes || []));
            scopeSearch.value = '';
            /* 每次打开都重读一遍「抓取后续字段」：用户可能刚改过后缀（#0 / #图），候选要跟着变 */
            knownFields();
            for (const b of scopeBoxes) b.el.hidden = false;
            paintScopeList();
            scopeHint.hidden = scopeMode === 'bulk';
            bulkReplace.hidden = scopeMode !== 'bulk';
            bulkAppend.hidden = scopeMode !== 'bulk';
            /* 【2026-12-17 需求③】给「本批新增」选指向时，面板就地嵌在设置区里，不跑去右栏 */
            if (target === batchCfg && cfgScopeSlot) {
              if (scopePanel.parentNode !== cfgScopeSlot) cfgScopeSlot.appendChild(scopePanel);
            } else if (detailCol && scopePanel.parentNode !== detailCol) {
              detailCol.appendChild(scopePanel);
            }
            scopePanel.hidden = false;
          };
          scopePanel.appendChild(h('div', { class: 'kh-scope-head' }, [scopeTitle, scopeClose]));
          scopePanel.appendChild(h('div', { class: 'kh-scope-tools' }, [scopeSearch,
            h('label', { class: 'kh-scope-opt kh-scope-all' }, [scopeAll, h('span', { text: '全部字段（不限定）' })]),
            h('label', { class: 'kh-scope-opt kh-scope-onlyimg-lab', title: '勾掉可以看见全部字段（含写了 #0「不要图片」的）' }, [scopeOnlyImg, h('span', { text: '只列会出图的字段' })])]));
          /* 【2.0.22.2】挑字段态下一个都不勾＝全部字段，这条提示常驻在面板里，不用用户猜。 */
          scopeHint.textContent = '勾选即时生效；一个都不勾＝全部字段（不限定）';
          scopePanel.appendChild(scopeListEl);
          scopePanel.appendChild(h('div', { class: 'kh-scope-foot' }, [scopeHint, scopeFilterNote, bulkReplace, bulkAppend]));
          for (const k of known) {
            const cb = h('input', { type: 'checkbox' });
            const lab = h('label', { class: 'kh-scope-opt' }, [cb, h('span', { text: k })]);
            cb.addEventListener('change', () => {
              /* 【2.0.22.2 · 用户 m04343】取消最后一个字段**不再弹回「全部字段」并全勾**（原来那一下
               * 让用户没法只留两三个：一取消到底就跳回去全选）。仍然不写分支上的花活：
               * 全都勾上时「全部字段」自动打勾（语义相同，以后新增字段仍自动生效），
               * 但各框保持可点，不置灰 —— 用户随时还能再取消一个。 */
              const picked = scopeChecked().length;
              const allPicked = scopeBoxes.length > 0 && picked === scopeBoxes.length;
              scopeAll.checked = allPicked;
              for (const b of scopeBoxes) b.cb.disabled = false;
              paintScopeList();
              if (scopeMode === 'single' && scopeTarget) scopeApply([scopeTarget], 'replace');
            });
            scopeBoxes.push({ cb: cb, name: k, el: lab });
            scopeListEl.appendChild(lab);
          }
          if (!known.length) {
            scopeListEl.appendChild(h('div', { class: 'kh-list-empty', text: '还没配置「抓取后续字段」，现在只能设为全部字段。' }));
          }
          scopeAll.addEventListener('change', () => {
            if (!scopeAll.checked) {
              /* 【2.0.22.2 · 用户 m04343】取消「全部字段」⇒ **从空白开始挑**，不再把各字段先勾满
               * （那正是「取消全选反而变全选」的手感来源：用户得一个个去取消）。
               * 此时不写盘：万一只是点错了，直接收起面板不会改动这一行。 */
              for (const b of scopeBoxes) { b.cb.disabled = false; b.cb.checked = false; }
              paintScopeList();
              return;
            }
            refreshScopeBoxes([]);
            paintScopeList();
            if (scopeMode === 'single' && scopeTarget) scopeApply([scopeTarget], 'replace');
          });
          scopeSearch.addEventListener('input', paintScopeList);
          scopeOnlyImg.addEventListener('change', paintScopeList);
          scopeClose.addEventListener('click', () => { scopePanel.hidden = true; });
          bulkReplace.addEventListener('click', () => {
            const list = pickedRows();
            if (!list.length) { D().toast('先勾选要改的条目'); return; }
            if (!scopeAll.checked && !scopeChecked().length) { D().toast('先勾选要改成的字段，或勾「全部字段」'); return; }
            scopeApply(list, 'replace');
            scopePanel.hidden = true;
          });
          bulkAppend.addEventListener('click', () => {
            const list = pickedRows();
            if (!list.length) { D().toast('先勾选要改的条目'); return; }
            if (!scopeAll.checked && !scopeChecked().length) { D().toast('先勾选要追加的字段，或勾「全部字段」'); return; }
            scopeApply(list, 'append');
            scopePanel.hidden = true;
          });

          /* 行上的「取值：…」按钮：compose 与「应用到选中」都走它，避免文案两处写 */
          const paintSuffixBtn = (row) => {
            if (!row || !row._suffixBtn) return;
            row._suffixBtn.textContent = (typeof F.describeSuffix === 'function')
              ? ('取值：' + (F.describeSuffix(row.spec) || '默认（右邻这一格）'))
              : ('后缀：' + ((typeof F.suffixTextOf === 'function' ? F.suffixTextOf(row.spec) : '') || '无'));
            row._suffixBtn.title = '当前写法：' + ((typeof F.suffixTextOf === 'function' ? F.suffixTextOf(row.spec) : '') || '无');
          };

          /* ---------- 抓取字段后缀：结构化编辑（不再手敲 #图3 / ^[复制] / %1-3） ---------- */
          const buildSuffix = (row, opt) => {
            /* 【2026-12-17 需求③】opt.batch=true 时只编辑本批新增配置：不标脏、不刷新列表行按钮 */
            const o = opt || {};
            const sp = row.spec;
            /* 2.0.20 方案 A：这块表单不再挂在行里，改成右侧详情面板的内容（点行才建） */
            const detail = h('div', { class: 'kh-wb-form' });
            /* 2.0.11 批2：位置与图片分成两组 —— 原来「取哪一格」里既放位置又放图片选项，
             * 「@2 值格」另起一组，说的其实是同一件事（从哪取），用户要自己猜两组谁优先。
             * 合并后：位置只看 offset（留空＝右邻），图片只看 imgModeSel；`#1` 收敛成位置组里的一个勾选。
             * 存储字段一个没少：simple/imgOnly/imgLimit/imgPick/noImg/offset 照旧。 */
            const imgModeSel = h('select', { class: 'kh-input kh-sfx-mode' }, [
              h('option', { value: 'none', text: '图与文字都留（默认）' }),
              h('option', { value: '#0', text: '不要图片（#0）' }),
              h('option', { value: '#图', text: '只要图片（#图，PDF 照留）' }),
              h('option', { value: '#PICK', text: '指定第几张图（#图1,3）' }),
              h('option', { value: '#图N', text: '图片，最多 N 张（#图N）' }),
              h('option', { value: '#N', text: '图上文字与图，最多 N 张（#N）' })
            ]);
            const simpleCb = h('input', { type: 'checkbox' });
            const imgN = h('input', { class: 'kh-input kh-sfx-num', type: 'number', min: '1', step: '1', value: String(sp.imgLimit || 2) });
            /* 【2.0.9.2】点名第几张图：1 起数、跨格累计，`1,3` = 第 1 张和第 3 张。 */
            const imgPickInp = h('input', { class: 'kh-input kh-sfx-num', type: 'text', value: (sp.imgPick || []).join(','), placeholder: '如 1,3' });
            const offsetInp = h('input', { class: 'kh-input kh-sfx-offset', type: 'text', value: String(sp.offset || ''), placeholder: '留空＝右邻；如 2 或 1-3' });
            /* 【2.0.19.25 · 用户 m12696】锚点三种方向以前只有「之前」一个输入框：语法（fetch.js 的
             * `^甲` / `>甲` / `^甲>乙`）早就支持，界面上却没地方配 —— 只加了功能没加交互点。
             * 现在：方向下拉 + 起始锚点 + 结束锚点（只在「之间」时出现），写回 anchor/anchorMode/anchorTo。 */
            const anchorInp = h('input', { class: 'kh-input kh-sfx-anchor', type: 'text', value: String(sp.anchor || ''), placeholder: '起始锚点，如 ： 或 [复制]' });
            const anchorModeSel = h('select', { class: 'kh-input kh-sfx-anchormode' }, [
              h('option', { value: 'before', text: '取它之前' }),
              h('option', { value: 'after', text: '取它之后' }),
              h('option', { value: 'between', text: '取两者之间' })
            ]);
            const anchorToInp = h('input', { class: 'kh-input kh-sfx-anchor2', type: 'text', value: String(sp.anchorTo || ''), placeholder: '结束锚点，如 截止日期' });
            const syncAnchor = () => { anchorToInp.hidden = String(anchorModeSel.value || 'before') !== 'between'; };
            syncAnchor();
            const sliceMode = h('select', { class: 'kh-input kh-sfx-slice' }, [
              h('option', { value: 'none', text: '不截取' }),
              h('option', { value: 'first', text: '取前 N 字' }),
              h('option', { value: 'range', text: '取第 a–b 字' })
            ]);
            const sliceA = h('input', { class: 'kh-input kh-sfx-num', type: 'number', min: '1', step: '1', value: '1' });
            const sliceB = h('input', { class: 'kh-input kh-sfx-num', type: 'number', min: '1', step: '1', value: '3' });
            const stripCb = h('input', { type: 'checkbox' });
            stripCb.checked = !!sp.stripSpace;
            /* 【2.0.8.8 需求④】内容格「不完整展示」：只影响卡片里的显示（折 3 行、悬停看全文），
             * 抓到的值一个字不改。存进字段串的 `~` 后缀里，老配置没有它 ⇒ 默认完整展示。 */
            const clipCb = h('input', { type: 'checkbox' });
            clipCb.checked = !!sp.clip;
            /* 【2.0.19.3 · m03229 ③】展示字数：只在勾了「只显示一行」时可用，存成字段串的 `~N`。 */
            const clipCharsInp = h('input', {
              class: 'kh-input kh-sfx-num', type: 'number', min: '1', max: '200', step: '1',
              value: sp.clipChars ? String(sp.clipChars) : '', placeholder: '字数，如 30'
            });
            clipCharsInp.hidden = !sp.clip;
            /* 【2.0.19.3 · m03229 ②】图片按占位展示：**这个字段**的图换成小牌（带文件名），存成 `#占`。 */
            const phCb = h('input', { type: 'checkbox' });
            phCb.checked = !!sp.ph;
            /* 【2.0.19.3 · m03229 ④】自动抓期限：**这个字段**从授权书/合作协议里收期限，存成 `#期`（可带别名）。 */
            const termCb = h('input', { type: 'checkbox' });
            termCb.checked = !!sp.term;
            const termAliasInp = h('input', {
              class: 'kh-input', type: 'text', value: (sp.termLabels || []).join(','),
              placeholder: '证书里还叫什么？如 授权期限,合作期限'
            });
            termAliasInp.hidden = !sp.term;
            /* 【2.0.8.12 需求①】内容格做成超链接：`*` 后缀。值本身是网址就直链；
             * 想拼成别的地址（例如包名 → 应用市场页）就在模板里写 `{v}`，值会被 URL 编码后填进去。 */
            const linkCb = h('input', { type: 'checkbox' });
            linkCb.checked = !!sp.link;
            const linkTplInp = h('input', {
              class: 'kh-input kh-sfx-link', type: 'text',
              value: String(sp.linkTpl || ''),
              placeholder: '可选：https://example.com/?q={v}'
            });
            linkTplInp.hidden = !sp.link;
            const sampleInp = h('input', { class: 'kh-input kh-sfx-sample', type: 'text', placeholder: '粘贴一格真实文字，试一下取到的是什么' });
            const previewOut = h('span', { class: 'kh-sfx-out is-empty', text: '取到的值会显示在这里' });
            /* 初始态：storage 里的后缀 → 表单控件 */
            const initFromSpec = () => {
              let mode = 'none';
              if (sp.noImg) mode = '#0';
              else if (sp.imgPick && sp.imgPick.length) mode = '#PICK';
              else if (sp.imgOnly) mode = sp.imgLimit ? '#图N' : '#图';
              else if (sp.imgLimit) mode = '#N';
              imgModeSel.value = mode;
              simpleCb.checked = !!sp.simple;
              offsetInp.value = String(sp.offset || '');
              imgN.value = String(sp.imgLimit || 2);
              imgPickInp.value = (sp.imgPick || []).join(',');
              anchorInp.value = String(sp.anchor || '');
              anchorModeSel.value = (sp.anchorMode === 'after' || sp.anchorMode === 'between') ? sp.anchorMode : 'before';
              anchorToInp.value = String(sp.anchorTo || '');
              syncAnchor();
              stripCb.checked = !!sp.stripSpace;
              clipCb.checked = !!sp.clip;
              clipCharsInp.value = sp.clipChars ? String(sp.clipChars) : '';
              clipCharsInp.hidden = !sp.clip;
              phCb.checked = !!sp.ph;
              termCb.checked = !!sp.term;
              termAliasInp.value = (sp.termLabels || []).join(',');
              termAliasInp.hidden = !sp.term;
              linkCb.checked = !!sp.link;
              linkTplInp.value = String(sp.linkTpl || '');
              const smA = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(String(sp.sliceSpec || ''));
              const sfA = /^\s*(\d+)\s*$/.exec(String(sp.sliceSpec || ''));
              if (smA) { sliceMode.value = 'range'; sliceA.value = smA[1]; sliceB.value = smA[2]; }
              else if (sfA) { sliceMode.value = 'first'; sliceA.value = sfA[1]; }
              else sliceMode.value = 'none';
              syncNums();
              paintPreview();
            };
            const sm = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(String(sp.sliceSpec || ''));
            const sf = /^\s*(\d+)\s*$/.exec(String(sp.sliceSpec || ''));
            if (sm) { sliceMode.value = 'range'; sliceA.value = sm[1]; sliceB.value = sm[2]; }
            else if (sf) { sliceMode.value = 'first'; sliceA.value = sf[1]; }
            const group = (label, kids) => h('div', { class: 'kh-sfx-group' }, [
              h('div', { class: 'kh-sfx-label', text: label })
            ].concat(kids));
            const paintPreview = () => {
              const sample = String(sampleInp.value == null ? '' : sampleInp.value);
              if (!sample) {
                previewOut.textContent = '取到的值会显示在这里';
                previewOut.className = 'kh-sfx-out is-empty';
                return;
              }
              const it = Object.assign({}, sp, { label: row.name });
              const val = (typeof F.previewValue === 'function') ? F.previewValue(sample, it) : sample;
              previewOut.textContent = '原文 → ' + (String(val) === '' ? '（空）' : String(val));
              previewOut.className = 'kh-sfx-out';
            };
            const syncNums = () => {
              const m = imgModeSel.value;
              imgN.hidden = !(m === '#图N' || m === '#N');
              imgPickInp.hidden = m !== '#PICK';
              /* 只读右邻一格跟「点名第几张 / 最多 N 张」互斥：解析侧不会同时产生，写回去也会丢一个 */
              simpleCb.disabled = (m === '#图N' || m === '#N' || m === '#PICK');
              if (simpleCb.disabled) simpleCb.checked = false;
              const sm2 = sliceMode.value;
              sliceA.hidden = sm2 === 'none';
              sliceB.hidden = sm2 !== 'range';
            };
            const compose = () => {
              const m = String(imgModeSel.value || 'none');
              sp.noImg = m === '#0';
              sp.imgOnly = (m === '#图' || m === '#图N' || m === '#PICK');
              sp.simple = !!simpleCb.checked && !(m === '#图N' || m === '#N' || m === '#PICK');
              const n = Math.max(0, parseInt(imgN.value, 10) || 0);
              sp.imgLimit = (m === '#图N' || m === '#N') ? n : 0;
              sp.imgPick = (m === '#PICK')
                ? String(imgPickInp.value == null ? '' : imgPickInp.value)
                  .split(/[,，\s]+/)
                  .map((x) => parseInt(x, 10))
                  .filter((x, i, arr) => x >= 1 && x <= 99 && arr.indexOf(x) === i)
                  .sort((a, b) => a - b)
                  .slice(0, 12)
                : [];
              sp.offset = String(offsetInp.value == null ? '' : offsetInp.value).replace(/\s+/g, '');
              sp.offsetInvalid = false;
              sp.stripSpace = !!stripCb.checked;
              sp.clip = !!clipCb.checked;
              const ccn = parseInt(clipCharsInp.value, 10);
              sp.clipChars = (sp.clip && ccn >= 1 && ccn <= 200) ? ccn : 0;
              clipCharsInp.hidden = !sp.clip;
              sp.ph = !!phCb.checked;
              sp.term = !!termCb.checked;
              sp.termLabels = String(termAliasInp.value == null ? '' : termAliasInp.value)
                .split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean).slice(0, 4);
              termAliasInp.hidden = !sp.term;
              sp.link = !!linkCb.checked;
              sp.linkTpl = String(linkTplInp.value == null ? '' : linkTplInp.value).trim();
              linkTplInp.hidden = !sp.link;
              sp.anchor = String(anchorInp.value == null ? '' : anchorInp.value).trim();
              /* 方向与结束锚点：没填起始锚点时把方向清空，避免留下「anchorMode=after 但 anchor 空」的半截状态。 */
              const am1 = String(anchorModeSel.value || 'before');
              const at1 = String(anchorToInp.value == null ? '' : anchorToInp.value).trim();
              sp.anchorTo = (sp.anchor && am1 === 'between') ? at1 : '';
              sp.anchorMode = sp.anchor ? ((am1 === 'between' && !at1) ? 'before' : am1) : '';
              syncAnchor();
              const sm3 = sliceMode.value;
              sp.sliceSpec = sm3 === 'none' ? '' : sm3 === 'first'
                ? String(sliceA.value == null ? '' : sliceA.value).trim()
                : (String(sliceA.value == null ? '' : sliceA.value).trim() + '-' + String(sliceB.value == null ? '' : sliceB.value).trim());
              syncNums();
              paintPreview();
              if (!o.batch) {
                row.dirty = true;
                dirty = true;
                paintSuffixBtn(row);
              }
              if (typeof o.onChange === 'function') o.onChange();
            };
            imgModeSel.addEventListener('change', compose);
            simpleCb.addEventListener('change', compose);
            imgN.addEventListener('input', compose);
            imgPickInp.addEventListener('input', compose);
            offsetInp.addEventListener('input', compose);
            anchorInp.addEventListener('input', compose);
            anchorModeSel.addEventListener('change', compose);
            anchorToInp.addEventListener('input', compose);
            sliceMode.addEventListener('change', compose);
            sliceA.addEventListener('input', compose);
            sliceB.addEventListener('input', compose);
            stripCb.addEventListener('change', compose);
            clipCb.addEventListener('change', compose);
            clipCharsInp.addEventListener('input', compose);
            phCb.addEventListener('change', compose);
            termCb.addEventListener('change', compose);
            termAliasInp.addEventListener('input', compose);
            linkCb.addEventListener('change', compose);
            linkTplInp.addEventListener('input', compose);
            sampleInp.addEventListener('input', paintPreview);
            initFromSpec();
            row._refreshSuffix = initFromSpec;
            /* 首屏先给样例与预览：先看「取到的是什么」，再决定要不要动下面的设置 */
            detail.appendChild(h('div', { class: 'kh-sfx-preview' }, [sampleInp, previewOut]));
            detail.appendChild(h('div', { class: 'kh-sfx-grid' }, [
              group('从哪取（位置）', [offsetInp,
                h('label', { class: 'kh-sfx-check' }, [simpleCb, h('span', { text: '只读右邻一格（#1）' })]),
                h('div', { class: 'kh-sfx-hint', text: '留空 = 右邻这一格；写 2 = 右邻第 2 格' })]),
              group('要哪种图', [imgModeSel, imgN, imgPickInp,
                h('label', { class: 'kh-sfx-check' }, [phCb, h('span', { text: '图片按占位展示（#占，带文件名，点开仍看大图）' })])]),
              group('取什么内容', [h('div', { class: 'kh-sfx-anchorline' }, [anchorModeSel, anchorInp, anchorToInp]),
                h('div', { class: 'kh-sfx-hint', text: '锚点填格子里原文。取「之前」= 保留锚点前面的字；取「之后」= 丢掉前面的字；「两者之间」再填结束锚点（取甲之后到乙之前）。' }),
                sliceMode, sliceA, sliceB,
                h('label', { class: 'kh-sfx-check' }, [clipCb, h('span', { text: '内容格只显示一行（悬停看全文）' })]),
                clipCharsInp,
                h('label', { class: 'kh-sfx-check' }, [linkCb, h('span', { text: '内容格做成超链接（值是网址就直链；也可在下面写模板）' })]),
                linkTplInp
              ]),
              group('怎么清理', [h('label', { class: 'kh-sfx-check' }, [stripCb, h('span', { text: '去掉内部空白（包名这类用）' })])]),
              group('期限（这个字段）', [h('label', { class: 'kh-sfx-check' }, [termCb, h('span', { text: '自动抓期限（#期，从授权书/合作协议里抽，进表写成「至 yyyy-mm-dd」）' })]),
                termAliasInp])
            ]));
            /* 2.0.11 批2 的「把这套取值应用到勾选」已并进底部批量条（2.0.20 方案 A），
             * 这里不再单独出一道按钮 —— 一处按钮只做一件事，列表行里也不再重复七份。 */
            return detail;
          };

          /* ---------- 右侧详情 / 批量设置（2.0.20 · m04287 方案 A） ---------- */
          /* 取值相关的可批量键：与 parseLabelSpec 的返回字段一一对应（新增后缀记号要同步加进来） */
          const SFX_KEYS = ['noImg', 'imgOnly', 'imgLimit', 'imgPick', 'simple', 'offset', 'offsetInvalid', 'stripSpace', 'anchor', 'anchorMode', 'anchorTo', 'sliceSpec', 'clip', 'clipChars', 'ph', 'term', 'termLabels', 'link', 'linkTpl'];
          let activeRow = null;
          /* 【2.0.19.13】工作台容器（收起/展开右栏时切 is-open） */
          let wbBodyEl = null;
          let batchMode = false;
          function paintActive() {
            for (const r of rows) {
              if (r.el && r.el.classList) r.el.classList.toggle('is-active', !batchMode && r === activeRow);
            }
            /* 【2.0.19.13 · 用户 m08114】右栏默认收起：选中某行 / 打开批量面板时才展开 */
            if (wbBodyEl) wbBodyEl.classList.toggle('is-open', !!activeRow || batchMode);
          }
          /* 【2.0.19.13】收起右栏，回到「只有列表」 */
          function closeDetail() {
            activeRow = null;
            batchMode = false;
            paintActive();
            paintDetail();
          }
          function paintDetailName(row) {
            if (!detailBody || !row) return;
            const el = detailBody.querySelector ? detailBody.querySelector('.kh-wb-detail-name') : null;
            if (el) el.textContent = String(row.name || '（没名字）');
          }
          function selectRow(row) {
            if (!row || row.gone) return;
            activeRow = row;
            batchMode = false;
            paintActive();
            paintDetail();
          }
          /* 【2.0.19.6 · 用户 m04768】图片命中词 / 图片动态词也走右栏：指向 · 进表 · 比对
           * 从行内搬进面板，行里只留一句摘要。五类列表弹窗因此是同一副骨架
           * （左列表 + 右详情 + 底部批量），逻辑与外观都不再分两套。
           * 行内旧控件的 DOM 只在非工作台时构造（见 buildRow 里的 workbench 判断），
           * 所以这里的小勾选框各管一行，状态仍写回 row.mark / row.cmp，存储口径不变。 */
          function wbGroup(title, kids) {
            return h('div', { class: 'kh-sfx-group' }, [h('div', { class: 'kh-sfx-group-t', text: title })].concat(kids.filter(Boolean)));
          }
          function buildKvPanel(row) {
            const wrap = h('div', { class: 'kh-wb-form' });
            const grid = h('div', { class: 'kh-sfx-grid' });
            const scopeBtn = h('button', { class: 'kh-btn kh-wb-scope', type: 'button', text: scopeLabel(row) });
            scopeBtn.title = scopeTitleOf(row);
            scopeBtn.addEventListener('click', () => openScope(row));
            row._scopeBtn2 = scopeBtn;
            const markCb = h('input', { type: 'checkbox' });
            markCb.checked = !!row.mark;
            const markRow = h('label', { class: 'kh-sfx-check' }, [markCb, h('span', { text: '进表：图里「这个词：值」并进抓取表' })]);
            markCb.addEventListener('change', () => {
              row.mark = !!markCb.checked;
              row.dirty = true;
              dirty = true;
              if (row._paintMark) row._paintMark();
              paintSummary(row);
            });
            const cmpCb = h('input', { type: 'checkbox' });
            cmpCb.checked = !!row.cmp;
            const cmpRow = h('label', { class: 'kh-sfx-check' }, [cmpCb, h('span', { text: '比对：这张图上必须有它（词本身，或字段抓到的值）' })]);
            cmpCb.addEventListener('change', () => {
              row.cmp = !!cmpCb.checked;
              row.dirty = true;
              dirty = true;
              if (row._paintCmp) row._paintCmp();
              paintSummary(row);
            });
            grid.appendChild(wbGroup('指向（命中在哪儿）', [scopeBtn]));
            grid.appendChild(wbGroup('进表 / 比对', [markRow, cmpRow]));
            wrap.appendChild(grid);
            return wrap;
          }
          /* 抓取字段的「和谁比」：必须指定对象，勾上就露出下拉（与行内旧控件同一份判据） */
          function buildCmpPanel(row) {
            const wrap = h('div', { class: 'kh-wb-form' });
            const cmpCb = h('input', { type: 'checkbox' });
            cmpCb.checked = !!row.cmp;
            const cmpRow = h('label', { class: 'kh-sfx-check' }, [cmpCb, h('span', { text: '比对：这一行的值要和另一行比（同名或同法人＝一致）' })]);
            const sel = h('select', { class: 'kh-input kh-wb-cmpsel' });
            sel.title = '和哪一行比？只能选这个关键词里已填的抓取字段';
            const paintSel = () => {
              const names = [];
              for (const r of rows) {
                if (r === row || r.gone) continue;
                const n = String(r.name == null ? '' : r.name).trim();
                if (n && names.indexOf(n) < 0) names.push(n);
              }
              sel.textContent = '';
              sel.appendChild(h('option', { value: '', text: row.cmpTarget ? '（重新选）' : '和谁比…' }));
              let has = false;
              for (const n of names) {
                const o = h('option', { value: n, text: n });
                if (n === row.cmpTarget) { o.selected = true; has = true; }
                sel.appendChild(o);
              }
              if (row.cmpTarget && !has) {
                const o = h('option', { value: row.cmpTarget, text: row.cmpTarget + '（已不在列表）' });
                o.selected = true;
                sel.appendChild(o);
              }
              sel.value = row.cmpTarget || '';
              sel.hidden = !row.cmp;
              sel.classList.toggle('is-warn', !!row.cmp && !row.cmpTarget);
              cmpCb.checked = !!row.cmp;
            };
            cmpCb.addEventListener('change', () => {
              row.cmp = !!cmpCb.checked;
              if (!row.cmp) row.cmpTarget = '';
              row.dirty = true;
              dirty = true;
              paintSel();
            });
            sel.addEventListener('change', () => {
              row.cmpTarget = String(sel.value == null ? '' : sel.value).trim();
              row.dirty = true;
              dirty = true;
              paintSel();
            });
            row._paintCmpSel = paintSel;
            cmpSels.push(paintSel);
            paintSel();
            wrap.appendChild(h('div', { class: 'kh-sfx-grid' }, [wbGroup('比对（这个字段）', [cmpRow, sel])]));
            return wrap;
          }
          /* 普通词条（标题关键词 / 核心关键词）只有名字，右栏就不再是空面板 */
          function buildWordPanel(row) {
            const wrap = h('div', { class: 'kh-wb-form' });
            const inp = h('input', { class: 'kh-input', type: 'text', value: String(row.name || '') });
            inp.placeholder = '这一条的名字';
            inp.addEventListener('input', () => {
              row.name = String(inp.value == null ? '' : inp.value);
              row.dirty = true;
              dirty = true;
              if (row._nameInp && row._nameInp !== inp) row._nameInp.value = row.name;
            });
            wrap.appendChild(h('div', { class: 'kh-sfx-grid' }, [wbGroup('名字', [inp,
              h('div', { class: 'kh-sfx-hint', text: '只改这一条；回车在列表里再加一条' })])]));
            return wrap;
          }
          function kvSummary(row) {
            const bits = [String(scopeLabel(row) || '全部')];
            if (row.mark) bits.push('进表');
            if (row.cmp) bits.push('比对');
            return bits.join(' · ');
          }
          function paintSummary(row) {
            if (row && row._fxBtn) row._fxBtn.textContent = kvSummary(row);
          }
          /* 【2026-12-17 需求⑤】抓取字段的右侧详情：上移/下移/置顶/置底快捷按钮，
           * 不用回到左侧长列表里拖。相对顺序只动这一行，其余行不动。 */
          function buildPosBar(row) {
            const bar = h('div', { class: 'kh-wb-posbar' }, [h('span', { class: 'kh-wb-postip', text: '排序' })]);
            const live = alive();
            const at = live.indexOf(row);
            const btn = (text, title, fn, off) => {
              const b = h('button', { class: 'kh-mini-btn kh-wb-posbtn' + (off ? ' is-off' : ''), type: 'button', text: text, title: title });
              if (!off) b.addEventListener('click', fn);
              bar.appendChild(b);
            };
            btn('置顶', '移到这一列的最前面', () => { const first = live[0]; if (first && first !== row) moveRow(row, first, true); }, at <= 0);
            btn('上移', '和上一条交换位置', () => { const prev = live[at - 1]; if (prev) moveRow(row, prev, true); }, at <= 0);
            btn('下移', '和下一条交换位置', () => { const next = live[at + 1]; if (next) moveRow(row, next, false); }, at < 0 || at >= live.length - 1);
            btn('置底', '移到这一列的最后面', () => { const last = live[live.length - 1]; if (last && last !== row) moveRow(row, last, false); }, at < 0 || at >= live.length - 1);
            return bar;
          }
          function paintDetail() {
            if (!detailBody) return;
            detailBody.textContent = '';
            if (batchMode) { detailBody.appendChild(buildBatch()); return; }
            if (!activeRow || activeRow.gone) {
              detailBody.appendChild(h('div', {
                class: 'kh-wb-empty',
                text: (hasSuffix || isKv) ? '点左边任意一行，在这里改它' : '点左边任意一行看它'
              }));
              return;
            }
            const closeB = h('button', { class: 'kh-mini-btn kh-wb-close', type: 'button', text: '收起' });
            closeB.title = '收起右侧详情，回到只有列表';
            closeB.addEventListener('click', closeDetail);
            detailBody.appendChild(h('div', { class: 'kh-wb-detail-head' }, [
              h('span', { class: 'kh-wb-detail-name', text: String(activeRow.name || '（没名字）') }),
              h('span', { class: 'kh-wb-detail-hint', text: '改这里只影响这一行；改多条：先勾选，再用列表上方的「批量设置…」' }),
              closeB
            ]));
            /* 按行型装配：图片词 = 指向/进表/比对（+ 有后缀时再叠取值）；
             * 抓取字段 = 取值 + 比对（和谁比）；普通词条 = 名字。 */
            if (isKv && !hasSuffix) detailBody.appendChild(buildKvPanel(activeRow));
            else if (isKv) {
              detailBody.appendChild(buildKvPanel(activeRow));
              const form = buildSuffix(activeRow);
              form.hidden = false;
              detailBody.appendChild(form);
            } else if (isFetchList) {
              detailBody.appendChild(buildPosBar(activeRow));
              const form = buildSuffix(activeRow);
              form.hidden = false;
              detailBody.appendChild(form);
              detailBody.appendChild(buildCmpPanel(activeRow));
            } else if (hasSuffix) {
              const form = buildSuffix(activeRow);
              form.hidden = false;
              detailBody.appendChild(form);
            } else {
              /* 普通词条只有名字，行内就能改：右栏不展开，这里只留一句兜底（用户 m08114） */
              detailBody.appendChild(h('div', { class: 'kh-wb-empty', text: '名字直接在左边那一行里改' }));
            }
          }
          function openBatch() {
            if (!pickedRows().length) { D().toast('先在左边勾选要一起改的行'); return; }
            batchMode = true;
            paintActive();
            paintDetail();
          }
          /* 一句话的批量：把勾选行统一成某一个常见状态（不打开批量面板） */
          function quickBatch(kind) {
            const targets = pickedRows();
            if (!targets.length) { D().toast('先在左边勾选要一起改的行'); return; }
            targets.forEach((r) => {
              if (!r.spec) return;
              if (kind === 'simple') { r.spec.simple = true; r.spec.offset = ''; r.spec.offsetInvalid = false; }
              else if (kind === 'noterm') { r.spec.term = false; }
              r.dirty = true;
              dirty = true;
              paintSuffixBtn(r);
            });
            if (activeRow && targets.indexOf(activeRow) >= 0) paintDetail();
            syncCount();
            D().toast('已改 ' + targets.length + ' 行');
          }
          /* 批量面板：每一项的第一档永远是「不改」。只有被改动过的项才写进每一行，
           * 其余原样 —— 这样「一次改多条」不会把别人辛苦配的细节一起覆盖掉。 */
          function buildBatch() {
            const form = h('div', { class: 'kh-wb-batch' });
            const appliers = [];
            const grid = h('div', { class: 'kh-sfx-grid' });
            const mkItem = (label, opts) => {
              const sel = h('select', { class: 'kh-input' });
              for (const o of opts) sel.appendChild(h('option', { value: o[0], text: o[1] }));
              sel.value = 'keep';
              const extra = h('div', { class: 'kh-wb-bextra' });
              grid.appendChild(h('div', { class: 'kh-sfx-group kh-wb-bgroup' }, [
                h('div', { class: 'kh-sfx-label', text: label }), sel, extra
              ]));
              return { sel: sel, extra: extra };
            };
            const onOff = [['keep', '不改'], ['on', '打开'], ['off', '关闭']];

            const pos = mkItem('从哪取（位置）', [['keep', '不改'], ['def', '右邻这一格（默认）'], ['one', '只读右邻一格（#1）'], ['off', '按偏移取']]);
            const posInp = h('input', { class: 'kh-input', type: 'text', placeholder: '如 2 或 1-3' });
            posInp.hidden = true;
            pos.extra.appendChild(posInp);
            pos.sel.addEventListener('change', () => { posInp.hidden = pos.sel.value !== 'off'; });
            appliers.push(() => {
              const v = pos.sel.value;
              if (v === 'keep') return null;
              if (v === 'def') return (r) => { r.spec.simple = false; r.spec.offset = ''; r.spec.offsetInvalid = false; };
              if (v === 'one') return (r) => { r.spec.simple = true; r.spec.offset = ''; r.spec.offsetInvalid = false; };
              const off = String(posInp.value == null ? '' : posInp.value).replace(/\s+/g, '');
              return (r) => { r.spec.simple = false; r.spec.offset = off; r.spec.offsetInvalid = false; };
            });

            const img = mkItem('要哪种图', [['keep', '不改'], ['both', '图与文字都留'], ['none', '不要图片（#0）'], ['only', '只要图片（#图）'], ['lim', '图片最多 N 张（#图N）'], ['n', '图上文字与图最多 N 张（#N）'], ['pick', '指定第几张（#图1,3）']]);
            const imgN = h('input', { class: 'kh-input kh-sfx-num', type: 'number', min: '1', step: '1', value: '2' });
            const imgPick = h('input', { class: 'kh-input', type: 'text', placeholder: '如 1,3' });
            imgN.hidden = true; imgPick.hidden = true;
            img.extra.appendChild(imgN); img.extra.appendChild(imgPick);
            img.sel.addEventListener('change', () => {
              const v = img.sel.value;
              imgN.hidden = !(v === 'lim' || v === 'n');
              imgPick.hidden = v !== 'pick';
            });
            appliers.push(() => {
              const v = img.sel.value;
              if (v === 'keep') return null;
              return (r) => {
                r.spec.noImg = v === 'none';
                r.spec.imgOnly = (v === 'only' || v === 'lim' || v === 'pick');
                r.spec.imgLimit = (v === 'lim' || v === 'n') ? Math.max(0, parseInt(imgN.value, 10) || 0) : 0;
                r.spec.imgPick = v === 'pick'
                  ? String(imgPick.value == null ? '' : imgPick.value).split(/[,，\s]+/).map((x) => parseInt(x, 10))
                    .filter((x, i, arr) => x >= 1 && x <= 99 && arr.indexOf(x) === i).sort((a, b) => a - b).slice(0, 12)
                  : [];
                if (v === 'none' || v === 'both') r.spec.imgLimit = 0;
              };
            });

            const clip = mkItem('内容格只显示一行', [['keep', '不改'], ['off', '关闭'], ['on', '打开（不限字数）'], ['lim', '打开并限字数']]);
            const clipN = h('input', { class: 'kh-input kh-sfx-num', type: 'number', min: '1', max: '200', step: '1', placeholder: '字数' });
            clipN.hidden = true;
            clip.extra.appendChild(clipN);
            clip.sel.addEventListener('change', () => { clipN.hidden = clip.sel.value !== 'lim'; });
            appliers.push(() => {
              const v = clip.sel.value;
              if (v === 'keep') return null;
              return (r) => {
                r.spec.clip = v !== 'off';
                const n = parseInt(clipN.value, 10);
                r.spec.clipChars = (v === 'lim' && n >= 1 && n <= 200) ? n : 0;
              };
            });

            const ph = mkItem('图片按占位展示（#占）', onOff);
            appliers.push(() => {
              const v = ph.sel.value;
              if (v === 'keep') return null;
              return (r) => { r.spec.ph = v === 'on'; };
            });

            const strip = mkItem('去掉内部空白', onOff);
            appliers.push(() => {
              const v = strip.sel.value;
              if (v === 'keep') return null;
              return (r) => { r.spec.stripSpace = v === 'on'; };
            });

            const term = mkItem('自动抓期限（#期）', onOff);
            const termAlias = h('input', { class: 'kh-input', type: 'text', placeholder: '证书里还叫什么？如 授权期限,合作期限' });
            termAlias.hidden = true;
            term.extra.appendChild(termAlias);
            term.sel.addEventListener('change', () => { termAlias.hidden = term.sel.value !== 'on'; });
            appliers.push(() => {
              const v = term.sel.value;
              if (v === 'keep') return null;
              return (r) => {
                r.spec.term = v === 'on';
                if (v === 'on') {
                  const a = String(termAlias.value == null ? '' : termAlias.value).split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean).slice(0, 4);
                  if (a.length) r.spec.termLabels = a;
                }
              };
            });

            const link = mkItem('内容格做成超链接', onOff);
            const linkTpl = h('input', { class: 'kh-input', type: 'text', placeholder: '可选：https://example.com/?q={v}' });
            linkTpl.hidden = true;
            link.extra.appendChild(linkTpl);
            link.sel.addEventListener('change', () => { linkTpl.hidden = link.sel.value !== 'on'; });
            appliers.push(() => {
              const v = link.sel.value;
              if (v === 'keep') return null;
              return (r) => {
                r.spec.link = v === 'on';
                r.spec.linkTpl = v === 'on' ? String(linkTpl.value == null ? '' : linkTpl.value).trim() : '';
              };
            });

            const anchor = mkItem('锚点截取（之前 / 之后 / 之间）', [['keep', '不改'], ['clear', '清空'], ['set', '设为指定词']]);
            const anchorMode = h('select', { class: 'kh-input' }, [
              h('option', { value: 'before', text: '取它之前' }),
              h('option', { value: 'after', text: '取它之后' }),
              h('option', { value: 'between', text: '取两者之间' })
            ]);
            const anchorInp = h('input', { class: 'kh-input', type: 'text', placeholder: '起始锚点，如 ： 或 [复制]' });
            const anchorTo = h('input', { class: 'kh-input', type: 'text', placeholder: '结束锚点，如 截止日期' });
            anchorMode.hidden = true;
            anchorInp.hidden = true;
            anchorTo.hidden = true;
            /* 方向下拉只在选「设为指定词」时才挂进 DOM：批量面板有一条约定的用例
             * 「每一项的第一档都必须是「不改」」，多一个 select 会让它误判。 */
            anchor.extra.appendChild(anchorInp);
            anchor.extra.appendChild(anchorTo);
            const syncBatchAnchor = () => {
              const set = anchor.sel.value === 'set';
              if (set && anchorMode.parentNode !== anchor.extra) anchor.extra.insertBefore(anchorMode, anchorInp);
              if (!set && anchorMode.parentNode) anchorMode.parentNode.removeChild(anchorMode);
              anchorMode.hidden = !set;
              anchorInp.hidden = !set;
              anchorTo.hidden = !set || anchorMode.value !== 'between';
            };
            anchor.sel.addEventListener('change', syncBatchAnchor);
            anchorMode.addEventListener('change', syncBatchAnchor);
            appliers.push(() => {
              const v = anchor.sel.value;
              if (v === 'keep') return null;
              return (r) => {
                const a1 = v === 'clear' ? '' : String(anchorInp.value == null ? '' : anchorInp.value).trim();
                const m1 = String(anchorMode.value || 'before');
                const t1 = String(anchorTo.value == null ? '' : anchorTo.value).trim();
                r.spec.anchor = a1;
                r.spec.anchorTo = (a1 && m1 === 'between') ? t1 : '';
                r.spec.anchorMode = a1 ? ((m1 === 'between' && !t1) ? 'before' : m1) : '';
              };
            });

            if (isFetchList) {
              const cmp = mkItem('比对（这张图上必须有）', onOff);
              appliers.push(() => {
                const v = cmp.sel.value;
                if (v === 'keep') return null;
                return (r) => { r.cmp = v === 'on'; if (!r.cmp) r.cmpTarget = ''; };
              });
            }
            let scopePick = null;   /* 【2.0.22.2】批量「指向」挑了哪些字段（应用前校验用） */
            if (isKv) {
              const mark = mkItem('进表', onOff);
              appliers.push(() => {
                const v = mark.sel.value;
                if (v === 'keep') return null;
                return (r) => { r.mark = v === 'on'; };
              });
              const cmpk = mkItem('比对（这张图上必须有）', onOff);
              appliers.push(() => {
                const v = cmpk.sel.value;
                if (v === 'keep') return null;
                return (r) => { r.cmp = v === 'on'; if (!r.cmp) r.cmpTarget = ''; };
              });
              /* 【2.0.22.2 · 用户 m04343】原来只有「不改 / 清空」两档，想一次把一批词指向同一个
               * 字段只能逐条点右栏。照本文件已有的「锚点截取」三段式补上「只指向勾选的字段」，
               * 勾选清单就地展开（与左栏批量条里的「指向…」是两条路：这里只设一个值，那里可替换/追加）。 */
              const scopeK = mkItem('指向', [['keep', '不改'], ['clear', '清空指向（＝全部字段）'], ['set', '只指向勾选的字段']]);
              const scChips = h('div', { class: 'kh-wb-bchips' });
              const scBoxes = [];
              const scNames = knownFields();
              if (!scNames.length) {
                scChips.appendChild(h('span', { class: 'kh-sfx-hint', text: '还没配置「抓取后续字段」，这里只能选「清空指向」。' }));
              }
              for (const nm of scNames) {
                const cb = h('input', { type: 'checkbox' });
                scBoxes.push({ cb: cb, name: nm });
                scChips.appendChild(h('label', { class: 'kh-scope-opt' }, [cb, h('span', { text: nm })]));
              }
              scChips.hidden = true;
              scopeK.extra.appendChild(scChips);
              scopeK.sel.addEventListener('change', () => { scChips.hidden = scopeK.sel.value !== 'set'; });
              scopePick = { sel: scopeK.sel, boxes: scBoxes };
              appliers.push(() => {
                const v = scopeK.sel.value;
                if (v === 'keep') return null;
                if (v === 'clear') return (r) => { r.scopes = []; };
                const picked = scBoxes.filter((b) => b.cb.checked).map((b) => b.name);
                if (!picked.length) return null;
                return (r) => { r.scopes = picked.slice(); };
              });
            }

            const cancelB = h('button', { class: 'kh-btn', type: 'button', text: '取消' });
            cancelB.addEventListener('click', () => { batchMode = false; paintActive(); paintDetail(); });
            const applyB = h('button', { class: 'kh-btn kh-btn-primary', type: 'button', text: '应用到勾选的行' });
            applyB.addEventListener('click', () => {
              const targets = pickedRows();
              if (!targets.length) { D().toast('先在左边勾选要一起改的行'); return; }
              /* 「只指向勾选的字段」但一个都没勾 ⇒ 拦下来，别把这一项当成「不改」静默跳过。 */
              if (scopePick && scopePick.sel.value === 'set' && !scopePick.boxes.some((b) => b.cb.checked)) {
                D().toast('「指向」选了「只指向勾选的字段」，但一个字段都没勾');
                return;
              }
              const fns = [];
              for (let i = 0; i < appliers.length; i++) {
                const fn = appliers[i]();
                if (fn) fns.push(fn);
              }
              if (!fns.length) { D().toast('上面还没有选任何要改的项'); return; }
              targets.forEach((r) => {
                /* 纯图片词（没有 @指向 后缀）也可能被勾选，取值项写进一个空 spec 不影响存储 */
                if (isKv && !r.spec) r.spec = {};
                if (!r.spec) return;
                fns.forEach((fn) => fn(r));
                r.dirty = true;
                dirty = true;
                paintSuffixBtn(r);
                if (r._fxBtn) paintSummary(r);
              });
              batchMode = false;
              paintActive();
              paintDetail();
              syncCount();
              D().toast('已改 ' + targets.length + ' 行');
            });
            form.appendChild(h('div', { class: 'kh-wb-bhead' }, [
              h('b', { text: '批量设置' }),
              h('span', { class: 'kh-wb-bhint', text: '只有你改动的项才写进去，其余保持原样；名称不在这里改' })
            ]));
            form.appendChild(grid);
            form.appendChild(h('div', { class: 'kh-wb-bfoot' }, [cancelB, applyB]));
            return form;
          }

          /* ---------- 行 ---------- */
          function buildRow(row) {
            const cb = h('input', { class: 'kh-list-cb', type: 'checkbox' });
            cb.checked = !!row.picked;
            cb.addEventListener('change', () => { row.picked = !!cb.checked; syncCount(); });
            row._cb = cb;
            const nameInp = h('input', {
              class: 'kh-input kh-list-val', type: 'text', value: row.name,
              placeholder: isTok ? '字段名' : '词条'
            });
            nameInp.addEventListener('input', () => {
              row.name = String(nameInp.value == null ? '' : nameInp.value);
              if (row.spec) row.spec.label = row.name;
              row.dirty = true;
              dirty = true;
              /* 【#116】改字的同时重算指向诊断：改对了提醒立刻消失，不用关掉再开 */
              refreshIssues();
              /* 【2026-11-16】字段一改名，别人「和谁比」的候选表就变了。 */
              if (isFetchList) refreshCmpSels();
            });
            nameInp.addEventListener('keydown', (ev) => {
              if (!ev) return;
              if (ev.key === 'Enter') {
                if (typeof ev.preventDefault === 'function') ev.preventDefault();
                addRow(null, row);
              } else if (ev.key === 'Backspace' && !nameInp.value) {
                /* 空行退格＝删掉这一行（表格控件的老手感，省得去够右边的 ✕） */
                if (typeof ev.preventDefault === 'function') ev.preventDefault();
                dropRow(row);
              }
            });
            row._nameInp = nameInp;
            const main = h('div', { class: 'kh-lrow-main' }, [cb, nameInp]);
            /* 【2.0.19.2 需求③】图片关键词 / 图片动态词这一族改成**两行**：第一行只放「名字 + ×」，
             * 指向 / 进表 / 比对 / 和谁比 全部下到第二行。用户原话：「因为有指向字段，导致元素有时候会
             * 挤压换行」。以前全挤一行，名字被压到看不清、窄一点就折行。 */
            const subParts = [];
            /* 【2.0.13 批3】命中说明行：只在「命中在名字以外」（@指向 / 取值后缀 / 进表）时出现 */
            const why = h('div', { class: 'kh-list-why', hidden: true });
            row._why = why;
            if (isKv && !workbench) {
              const scopeBtn = h('button', { class: 'kh-mini-btn kh-lrow-scope', type: 'button', text: scopeLabel(row) });
              scopeBtn.title = scopeTitleOf(row);
              scopeBtn.addEventListener('click', () => openScope(row));
              row._scopeBtn = scopeBtn;
              /* 【2.0.8.7 需求②】「进表」不再是一颗只在弹窗里的小 `#表` 按钮，改成明面上的勾选列：
               * 每行一个 `进表` 勾选框，勾没勾一眼可见、批量也走同一份状态（用户原话：
               * 「图片命中词、图片动态命中词，进表与否似乎不能修改（全部默认填的进表，而且不能修改）」）。
               * 存储口径不变：勾上 = 词尾写 `#表`，见 `kvPatch`。 */
              const markCb = h('input', { class: 'kh-lrow-mark-cb', type: 'checkbox' });
              markCb.checked = !!row.mark;
              const markLab = h('label', { class: 'kh-lrow-mark' + (row.mark ? ' is-on' : '') }, [
                markCb, h('span', { class: 'kh-lrow-mark-t', text: '进表' })
              ]);
              markLab.title = '勾上：图里「这个词：值」会并进重要笔记的抓取表；不勾：只做命中判定';
              const paintMark = () => {
                if (markCb.checked !== !!row.mark) markCb.checked = !!row.mark;
                markLab.classList.toggle('is-on', !!row.mark);
              };
              markCb.addEventListener('change', () => {
                row.mark = !!markCb.checked;
                row.dirty = true;
                dirty = true;
                paintMark();
              });
              row._markCb = markCb;
              row._markLab = markLab;
              row._paintMark = paintMark;
              /* 【2.0.11 需求】「比对」与「进表」并排：一件是「把它并进表」，一件是「拿它核对这张图」，
               * 都是逐词开关，所以同一行、同一副勾选框样式，不再另开一栏。 */
              const cmpCb = h('input', { class: 'kh-lrow-mark-cb', type: 'checkbox' });
              cmpCb.checked = !!row.cmp;
              const cmpLab = h('label', { class: 'kh-lrow-mark kh-lrow-cmp' + (row.cmp ? ' is-on' : '') }, [
                cmpCb, h('span', { class: 'kh-lrow-mark-t', text: '比对' })
              ]);
              cmpLab.title = '勾上：这张图上还要出现这一项（词本身，或字段抓到的值）；同一张图上勾了的项全在＝一致，缺哪个会点名';
              const paintCmp = () => {
                if (cmpCb.checked !== !!row.cmp) cmpCb.checked = !!row.cmp;
                cmpLab.classList.toggle('is-on', !!row.cmp);
              };
              cmpCb.addEventListener('change', () => {
                row.cmp = !!cmpCb.checked;
                row.dirty = true;
                dirty = true;
                paintCmp();
              });
              row._cmpCb = cmpCb;
              row._cmpLab = cmpLab;
              row._paintCmp = paintCmp;
              subParts.push(scopeBtn, markLab, cmpLab);
            }
            /* 【2.0.19.6】工作台下：行里只留一句摘要，点它＝选中这一行（控制在右栏） */
            if (isKv && workbench) {
              const fxBtn = h('button', {
                class: 'kh-mini-btn kh-lrow-fx', type: 'button',
                text: kvSummary(row), title: '在右侧改这一行的指向 / 进表 / 比对'
              });
              fxBtn.addEventListener('click', () => { selectRow(row); });
              row._fxBtn = fxBtn;
              main.appendChild(fxBtn);
            }
            let detail = null;
            if (hasSuffix) {
              const sfxBtn = h('button', {
                class: 'kh-mini-btn kh-lrow-suffix', type: 'button',
                text: (typeof F.describeSuffix === 'function' ? ('取值：' + (F.describeSuffix(row.spec) || '默认（右邻这一格）')) : ('后缀：' + ((typeof F.suffixTextOf === 'function' ? F.suffixTextOf(row.spec) : '') || '无'))),
                title: '在右侧改这一行的取值方式（当前写法：' + ((typeof F.suffixTextOf === 'function' ? F.suffixTextOf(row.spec) : '') || '无') + '）'
              });
              sfxBtn.title = '点这一行，在右边改取值方式（不用手敲 # 与 %）';
              row._suffixBtn = sfxBtn;
              /* 2.0.20 方案 A：点「取值」＝选中这一行，右侧面板显示它（不再就地展开） */
              sfxBtn.addEventListener('click', () => { selectRow(row); });
              main.appendChild(sfxBtn);
            }
            if (isFetchList && !workbench) {
              /* 【2026-11-16 用户拍板·方案 A】与图片词的「比对」同一套外观，区别只有一条：
               * 这里**必须指定对象**（用户原话「配置对比，必须指定对象」），所以勾上就露出下拉。
               * 没选对象时下拉标黄并写「和谁比…」——不判，也不假装一致。 */
              const cmpCb = h('input', { class: 'kh-lrow-mark-cb', type: 'checkbox' });
              cmpCb.checked = !!row.cmp;
              const cmpLab = h('label', { class: 'kh-lrow-mark kh-lrow-cmp' + (row.cmp ? ' is-on' : '') }, [
                cmpCb, h('span', { class: 'kh-lrow-mark-t', text: '比对' })
              ]);
              cmpLab.title = '勾上：这一行的值要和另一行比（同名或同法人＝一致）；勾了必须选「和谁比」';
              const sel = h('select', { class: 'kh-input kh-lrow-cmp-sel' });
              sel.title = '和哪一行比？只能选这个关键词里已填的抓取字段';
              const paintSel = () => {
                const names = [];
                for (const r of rows) {
                  if (r === row || r.gone) continue;
                  const n = String(r.name == null ? '' : r.name).trim();
                  if (n && names.indexOf(n) < 0) names.push(n);
                }
                sel.textContent = '';
                sel.appendChild(h('option', { value: '', text: row.cmpTarget ? '（重新选）' : '和谁比…' }));
                let has = false;
                for (const n of names) {
                  const o = h('option', { value: n, text: n });
                  if (n === row.cmpTarget) { o.selected = true; has = true; }
                  sel.appendChild(o);
                }
                /* 对手被改名或删掉了：仍显示它，但不能悄悄替用户换一个对象（换了就等于改了判据）。 */
                if (row.cmpTarget && !has) {
                  const o = h('option', { value: row.cmpTarget, text: row.cmpTarget + '（已不在列表）' });
                  o.selected = true;
                  sel.appendChild(o);
                }
                sel.value = row.cmpTarget || '';
                sel.hidden = !row.cmp;
                sel.classList.toggle('is-warn', !!row.cmp && !row.cmpTarget);
                cmpCb.checked = !!row.cmp;
                cmpLab.classList.toggle('is-on', !!row.cmp);
              };
              cmpCb.addEventListener('change', () => {
                row.cmp = !!cmpCb.checked;
                if (!row.cmp) row.cmpTarget = '';
                row.dirty = true;
                dirty = true;
                paintSel();
              });
              sel.addEventListener('change', () => {
                row.cmpTarget = String(sel.value == null ? '' : sel.value).trim();
                row.dirty = true;
                dirty = true;
                paintSel();
              });
              row._paintCmpSel = paintSel;
              cmpSels.push(paintSel);
              paintSel();
              subParts.push(cmpLab, sel);
            }
            const del = h('button', { class: 'kh-mini-btn kh-list-del', type: 'button', text: '×', title: '删掉这一条' });
            del.addEventListener('click', () => dropRow(row));
            main.appendChild(del);
            /* 【2.0.19.4 · 用户 m03704】一行一个字段，行内绝不换行：指向 / 进表 / 比对 / 和谁比
             * 全部并进 main 这一行（名字左边、操作右边），超长由 CSS 省略 —— 行高恒定，
             * 「模块有多长」都撑不开第二个行。原来单独一行的 sub 会随内容换行、把行高撑成 76px。 */
            const sub = subParts.length ? h('div', { class: 'kh-lrow-sub' }, subParts) : null;
            if (sub) main.insertBefore(sub, del);
            const shell = h('div', { class: 'kh-lrow' + (isTok ? ' kh-lrow-tok' : '') }, [main, why]);
            /* 2.0.20 方案 A：整行点一下＝在右侧改它。输入框/下拉/勾选框自己的点击不抢。 */
            shell.addEventListener('click', (ev) => {
              const t = ev && ev.target;
              if (!t) return;
              const tag = String(t.tagName || '').toLowerCase();
              if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'option') return;
              if (hasSuffix || isKv) selectRow(row);
            });
            /* 【2.0.10 需求②】拖动排序：把手只在左边缘（整行 draggable 会抢走输入框的选字手感）。
             * 落点用行高的一半判断插前/插后，松手时重排 `rows` 与 DOM 两处，写回走整串重排。 */
            const grip = h('span', { class: 'kh-lrow-grip', text: '⠿', title: '按住拖动，调整这一条的展示顺序' });
            grip.setAttribute('draggable', 'true');
            grip.addEventListener('dragstart', (ev) => {
              stopAutoScroll();
              dragRow = row;
              if (ev && ev.dataTransfer) {
                try { ev.dataTransfer.effectAllowed = 'move'; } catch (e) { /* 老内核 */ }
                try { ev.dataTransfer.setData('text/plain', String(row.name || '')); } catch (e) { /* 同上 */ }
              }
              if (row.el) row.el.classList.add('is-dragging');
            });
            grip.addEventListener('dragend', endDrag);
            main.insertBefore(grip, cb);
            shell.addEventListener('dragover', (ev) => {
              if (!dragRow || dragRow === row || !row.el) return;
              if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
              if (ev) ev.dataTransfer && (ev.dataTransfer.dropEffect = 'move');
              autoScrollNear(ev);
              let before = true;
              try {
                const rect = row.el.getBoundingClientRect();
                const y = (ev && typeof ev.clientY === 'number') ? ev.clientY : 0;
                before = !rect || !rect.height || (y - rect.top) < rect.height / 2;
              } catch (e) { before = true; }
              setDropMark(row, before);
            });
            shell.addEventListener('drop', (ev) => {
              if (!dragRow) return;
              if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
              const from = dragRow;
              const mark = dropMark;
              endDrag();
              if (mark && mark.row && mark.row !== from) moveRow(from, mark.row, mark.before);
            });
            return shell;
          }

          /** 拖拽状态（只在一次拖动内存活；松手/取消都要清干净，否则行会一直留高亮） */
          let dragRow = null;
          let dropMark = null;
          let orderDirty = false;
          /* 【2026-12-17 需求⑤】长列表拖动自动滚动：拖到左列（实际滚动容器）上/下边缘时持续滚动，
           * 一百条字段时不用反复松手滚轮再拖。滚速按离边缘的距离，最高 18px/40ms。 */
          let autoScrollTimer = 0;
          let autoScrollEl = null;
          let autoScrollDy = 0;
          function stopAutoScroll() {
            if (autoScrollTimer) { try { clearInterval(autoScrollTimer); } catch (e) { /* ignore */ } }
            autoScrollTimer = 0; autoScrollEl = null; autoScrollDy = 0;
          }
          function autoScrollNear(ev) {
            try {
              if (!listCol || !ev || typeof ev.clientY !== 'number') { stopAutoScroll(); return; }
              const rect = listCol.getBoundingClientRect ? listCol.getBoundingClientRect() : null;
              if (!rect || !rect.height) { stopAutoScroll(); return; }
              const edge = Math.min(72, rect.height / 4);
              let dy = 0;
              if (ev.clientY < rect.top + edge) dy = -Math.min(18, Math.ceil((rect.top + edge - ev.clientY) / 4));
              else if (ev.clientY > rect.bottom - edge) dy = Math.min(18, Math.ceil((ev.clientY - (rect.bottom - edge)) / 4));
              if (!dy) { stopAutoScroll(); return; }
              autoScrollEl = listCol; autoScrollDy = dy;
              if (autoScrollTimer) return;
              autoScrollTimer = setInterval(() => {
                try {
                  if (!autoScrollEl) { stopAutoScroll(); return; }
                  autoScrollEl.scrollTop = (autoScrollEl.scrollTop || 0) + autoScrollDy;
                } catch (e) { stopAutoScroll(); }
              }, 40);
            } catch (e) { /* 垫片没有真实布局时保持原样 */ }
          }
          function clearDropMarks() {
            for (const r of rows) {
              if (!r.el) continue;
              r.el.classList.remove('drop-before');
              r.el.classList.remove('drop-after');
              r.el.classList.remove('is-dragging');
            }
            dropMark = null;
          }
          function endDrag() {
            stopAutoScroll();
            clearDropMarks();
            dragRow = null;
          }
          function setDropMark(row, before) {
            if (dropMark && dropMark.row !== row) {
              if (dropMark.row.el) {
                dropMark.row.el.classList.remove('drop-before');
                dropMark.row.el.classList.remove('drop-after');
              }
            }
            dropMark = { row: row, before: !!before };
            if (row.el) {
              row.el.classList.toggle('drop-before', !!before);
              row.el.classList.toggle('drop-after', !before);
            }
          }
          /** 把 `row` 移到 `target` 前/后：`rows` 数组与 DOM 同步移动，保存时按新顺序整串重排 */
          function moveRow(row, target, before) {
            if (!row || !target || row === target) return false;
            const from = rows.indexOf(row);
            if (from < 0) return false;
            const ti = rows.indexOf(target);
            if (ti < 0) return false;
            rows.splice(0, rows.length, ...computeMoveOrder(rows, from, ti, before));
            if (row.el && target.el && target.el.parentNode === listEl) {
              listEl.insertBefore(row.el, before ? target.el : target.el.nextSibling);
            }
            orderDirty = true;
            dirty = true;
            syncCount();
            return true;
          }

          function renderAll() {
            listEl.textContent = '';
            cmpSels.length = 0;
            for (const row of rows) {
              if (row.gone) continue;
              row.el = buildRow(row);
              listEl.appendChild(row.el);
            }
            if (!alive().length) {
              listEl.appendChild(h('div', { class: 'kh-list-empty', text: '还没有条目，在上面的输入框里回车添加' }));
            }
            applyFilter();
            syncCount();
            /* 2.0.20 方案 A：行被重建后，选中高亮与右侧详情要跟着换成新的行元素 */
            paintActive();
            if (detailBody && detailBody.firstChild) paintDetail();
          }

          function addRow(data, afterRow, opts) {
            const row = Object.assign({
              orig: -1, gone: false, dirty: true, isNew: true, picked: false, el: null, name: ''
            }, data || {});
            if (isKv) {
              row.scopes = (row.scopes || []).slice();
              row.mark = !!row.mark;
              row.cmp = !!row.cmp;
              if (spec.suffixChip && !row.spec) row.spec = specOf(row.name || '');
            }
            if (isTok && !row.spec) row.spec = specOf(row.name || '');
            if (isFetchList) {
              row.cmp = !!row.cmp;
              row.cmpTarget = String(row.cmpTarget == null ? '' : row.cmpTarget).trim();
            }
            /* 【2026-12-17 需求⑤】新增支持三种落点：默认接在 afterRow 后面（等价旧行为）；
             * opts.before 指定插到某行之前；opts.front 插到最前。 */
            let at;
            let place = 'end';
            if (opts && opts.front) { at = -1; place = 'front'; }
            else if (opts && opts.before && rows.indexOf(opts.before) >= 0) {
              at = rows.indexOf(opts.before) - 1; place = 'before';
            } else at = afterRow ? rows.indexOf(afterRow) : rows.length - 1;
            rows.splice(at + 1, 0, row);
            row.el = buildRow(row);
            if (place === 'front' && listEl.firstElementChild) {
              listEl.insertBefore(row.el, listEl.firstElementChild);
            } else if (place === 'before' && opts.before.el && opts.before.el.parentNode) {
              opts.before.el.parentNode.insertBefore(row.el, opts.before.el);
            } else if (afterRow && afterRow.el && afterRow.el.parentNode) {
              afterRow.el.parentNode.insertBefore(row.el, afterRow.el.nextSibling);
            } else {
              listEl.appendChild(row.el);
            }
            const empty = listEl.querySelector ? listEl.querySelector('.kh-list-empty') : null;
            if (empty && empty.parentNode) empty.parentNode.removeChild(empty);
            dirty = true;
            applyFilter();
            syncCount();
            /* 【2026-11-14 批1】从顶部「快加」框加进来时**不抢焦点**：连续录 10 条不用反复点回输入框。
             * 行内回车（`addRow(null, row)`）仍然把焦点送进新行 —— 那是「接着这一条往下写」的场景。 */
            const keepFocus = !!(opts && opts.keepFocus);
            const focusInp = keepFocus ? null : (row.el.querySelector ? row.el.querySelector('.kh-list-val') : null);
            if (focusInp && typeof focusInp.focus === 'function') { try { focusInp.focus(); } catch (e) { /* 隐藏时忽略 */ } }
            return row;
          }

          function dropRow(row) {
            if (!row || row.gone) return;
            row.gone = true;
            row.dirty = true;
            dirty = true;
            if (row.el && row.el.parentNode) row.el.parentNode.removeChild(row.el);
            if (!alive().length) renderAll();
            syncCount();
          }

          function applyFilter() {
            const q = String(filter.value == null ? '' : filter.value).trim().toLowerCase();
            filterQ = q;
            let hits = 0;
            for (const row of rows) {
              if (!row.el) continue;
              const info = matchInfo(row, q);
              const hide = !!row.gone || (!!q && !info);
              row.el.hidden = hide;
              if (!hide) hits++;
              paintHit(row, q, info);
            }
            filterHits = q ? hits : -1;
            /* 一条都没筛中：说清「筛的是什么」并给一键清空，别让用户对着空列表猜。 */
            if (noResEl) {
              const show = !!q && hits === 0 && alive().length > 0;
              noResEl.hidden = !show;
              if (show) noResT.textContent = '没有筛中「' + String(filter.value == null ? '' : filter.value).trim() + '」的条目';
            }
            /* 筛选一变，「有几条勾选被隐藏」就会变 —— 警告条必须当场刷新。 */
            paintBulk();
            syncCount();
          }

          const pick = (mode2) => {
            for (const row of rows) {
              if (row.gone || (row.el && row.el.hidden)) continue;
              row.picked = mode2 === 'inv' ? !row.picked : true;
              if (row._cb) row._cb.checked = row.picked;
            }
            syncCount();
          };
          const mkBtn = (label, onClick, title) => {
            const b = h('button', { class: 'kh-mini-btn kh-list-op', type: 'button', text: label });
            if (title) b.title = title;
            b.addEventListener('click', onClick);
            return b;
          };
          const dropPicked = () => {
            const all = pickedRows();
            const list = all.filter((r) => !(r.el && r.el.hidden));
            if (!list.length) {
              D().toast(all.length ? '勾选的条目都被当前筛选隐藏了，先清掉筛选再删' : '先勾选要删的条目');
              return;
            }
            const hid = all.length - list.length;
            for (const row of list) { row.gone = true; row.dirty = true; }
            dirty = true;
            renderAll();
            if (!scopePanel.hidden) scopePanel.hidden = true;
            D().toast('已删除 ' + list.length + ' 条' + (hid ? '；另有 ' + hid + ' 条被筛选隐藏，已保留' : ''));
          };
          const forPicked = (fn) => {
            const list = pickedRows();
            if (!list.length) { D().toast('先勾选要改的条目'); return; }
            for (const row of list) fn(row);
            dirty = true;
            syncCount();
          };
          /* 【2026-11-14 批1】批量条分区：左边「批量改」（指向 / 进表），右边「危险区」（删除，
           * 带条数并在有隐藏勾选时单独提示）。一次误删是数据丢失，不能和改指向挤在同一排。 */
          const delBtn = mkBtn('删除选中', dropPicked, '只删勾选的条目；删的条数会写在按钮上');
          const ops = [];
          if (isKv) {
            ops.push(mkBtn('指向…', () => {
              if (!pickedRows().length) { D().toast('先勾选要改的条目'); return; }
              openScope('bulk');
            }, '给勾选的词设置 @指向：可搜索、可多选，也可以设为全部字段'));
            ops.push(mkBtn('设为全部字段', () => {
              forPicked((row) => {
                row.scopes = [];
                paintScopeBtn(row);
              });
            }, '去掉 @指向：这些词对抓到的所有图都算命中'));
            ops.push(mkBtn('取消进表', () => {
              forPicked((row) => { row.mark = false; if (row._paintMark) row._paintMark(); });
            }));
            ops.push(mkBtn('设为进表', () => {
              forPicked((row) => { row.mark = true; if (row._paintMark) row._paintMark(); });
            }, '勾上后：图里「这个词：值」会并进重要笔记的抓取表'));
            /* 【2.0.11 需求】比对标记也走同一份批量条：勾上＝这张图上必须有它 */
            ops.push(mkBtn('取消比对', () => {
              forPicked((row) => { row.cmp = false; if (row._paintCmp) row._paintCmp(); });
            }));
            ops.push(mkBtn('设为比对', () => {
              forPicked((row) => { row.cmp = true; if (row._paintCmp) row._paintCmp(); });
            }, '勾上后：同一张图上这些项都得在（词本身 / 字段抓到的值）——全在＝一致，缺哪个会点名'));
          }
          /* 【2.0.19.2 需求③】抓取字段这一族也要批量条：用户报的痛点是「改起来繁琐（尤其批量改）」。
           * 能一次清掉的就清掉（后缀是最常要统一改的东西）；「取值方式」是逐条不同的小表单（锚文本、
           * 截取长度、图张数各不相同），批量套一个值等于替用户改判据，所以不放进批量条。 */
          if (isTok) {
            ops.push(mkBtn('移动…', () => {
              if (!pickedRows().length) { D().toast('先勾选要移动的条目（可先用筛选框找同类，再全选）'); return; }
              const show = !!movePanel.hidden;
              movePanel.hidden = !show;
              if (show) refreshMovePanel();
            }, '把勾选的条目一次移到最前/最后/某个字段前后/第 N 位；配合筛选+全选可快速把同类排到一起'));
            ops.push(mkBtn('清空后缀', () => {
              const list = pickedRows();
              if (!list.length) { D().toast('先勾选要改的条目'); return; }
              for (const row of list) {
                if (row.gone) continue;
                row.spec = specOf(String(row.name == null ? '' : row.name));
                row.dirty = true;
              }
              dirty = true;
              renderAll();
              D().toast('已清空 ' + list.length + ' 条的取值后缀（只留字段名）');
            }, '把勾选行的取值后缀（#图3 / %4 / ^锚点 / ! / ~ / *）一次清掉，只留字段名'));
          }
          /* 【2.0.19.13 · 用户 m08114】批量设置入口从右栏底部搬到左侧批量条：
           * 右栏默认收起，入口留在里面就点不到了。
           * 批量语义不变：每一项默认「不改」，只把你点名的写进勾选行（不覆盖其余配置）。 */
          ops.push(mkBtn('批量设置…', () => openBatch(), '一次改多条：每一项都能选「不改」，只写你点名的'));
          if (hasSuffix) {
            ops.push(mkBtn('只读右邻一格', () => quickBatch('simple'), '把勾选的行都改成只读右邻这一格'));
            ops.push(mkBtn('关掉期限', () => quickBatch('noterm'), '把勾选的行都关掉自动抓期限'));
          }
          /* 左「批量改」/ 右「危险区」：删除永远在最后一格，且和改指向隔开至少一条分隔线。 */
          const opsBar = h('div', { class: 'kh-list-ops' }, [
            ops.length ? h('div', { class: 'kh-list-ops-grp', 'data-grp': 'bulk' }, ops) : null,
            h('div', { class: 'kh-list-ops-grp is-danger', 'data-grp': 'danger' }, [delBtn])
          ].filter(Boolean));
          const bulkWarn = h('div', { class: 'kh-list-warn', hidden: true });

          /* ---------- 【2026-12-17 需求③·重做】本批新增设置面板 ----------
           * 放在吸顶头下方（不占吸顶两行）。点「本批新增设置 ▾」展开：复用可视化后缀表单 + 指向面板，
           * 配的是「接下来这一批新词」统一套用的设置，只作用于本次新增、不落盘、不是预设。 */
          if (batchCfg) {
            const cfgHintText = isTok
              ? '接下来添加的每个抓取字段都套用下方「取值」设置（只作用于这次新加的字段，不改已有字段，关掉弹窗就失效）'
              : (spec.suffixChip
                ? '接下来添加的每个「图上须有的字段值」都套用下方取值、指向、进表/比对（只作用于这次新加的词，不改已有词，关掉弹窗就失效）'
                : '接下来添加的每个图片命中词都套用下方指向、进表/比对（只作用于这次新加的词，不改已有词，关掉弹窗就失效）');
            cfgBtn = h('button', { class: 'kh-mini-btn kh-add-cfgbtn', type: 'button', text: '本批新增设置 ▾',
              title: '为接下来新加的条目统一设置后缀/指向/进表/比对：只在这次弹窗里生效，不改已有条目，也不保存' });
            const cfgSum = h('span', { class: 'kh-addcfg-sum' });
            const cfgReset = h('button', { class: 'kh-mini-btn kh-addcfg-reset', type: 'button', text: '清空本批设置',
              title: '把本批新增设置清回默认（已经加进列表的行不受影响）' });
            const cfgHint = h('div', { class: 'kh-addcfg-hint', text: cfgHintText });
            const cfgBody = h('div', { class: 'kh-addcfg-body' });
            cfgScopeSlot = h('div', { class: 'kh-addcfg-scope' });
            const cfgDone = h('button', { class: 'kh-btn kh-addcfg-done', type: 'button', text: '收起设置' });
            const cfgFoot = h('div', { class: 'kh-addcfg-foot' }, [
              h('span', { class: 'kh-addcfg-tip', text: '配好后直接在下方快加框输入词条并回车，新条目就会按这里的设置生成。' }), cfgDone
            ]);
            cfgPanel = h('div', { class: 'kh-addcfg', hidden: true }, [
              h('div', { class: 'kh-addcfg-headrow' }, [h('span', { class: 'kh-addcfg-title', text: '本批新增设置' }), cfgSum, cfgReset]),
              cfgHint, cfgBody, cfgFoot
            ]);
            cfgPanel.hidden = true;
            let cfgMarkCb = null, cfgCmpCb = null;
            const cfgBits = () => {
              const bits = [];
              if (hasSuffix && cfgSpecActive()) {
                bits.push('取值：' + (typeof F.describeSuffix === 'function' ? (F.describeSuffix(batchCfg.spec) || '已自定义') : '已自定义'));
              }
              if (isKv) {
                if (batchCfg.scopes && batchCfg.scopes.length) bits.push('指向：' + batchCfg.scopes.join('、'));
                if (batchCfg.mark) bits.push('进表');
                if (batchCfg.cmp) bits.push('比对');
              }
              return bits;
            };
            function paintCfg() {
              const bits = cfgBits();
              cfgSum.textContent = bits.length ? ('本批新加条目将套用：' + bits.join(' · ')) : '本批新加条目：默认设置（不额外套用后缀/指向）';
              if (cfgBtn) {
                cfgBtn.textContent = '本批新增设置' + (bits.length ? ' •' : '') + (cfgPanel.hidden ? ' ▾' : ' ▴');
                if (cfgBtn.classList && typeof cfgBtn.classList.toggle === 'function') cfgBtn.classList.toggle('is-active', bits.length > 0);
              }
            }
            batchCfg._paint = paintCfg;
            if (hasSuffix) {
              cfgBody.appendChild(h('div', { class: 'kh-addcfg-sec' }, [
                h('div', { class: 'kh-addcfg-sectitle', text: '取值后缀（新加条目统一套用）' }),
                buildSuffix(batchCfg, { batch: true, onChange: paintCfg })
              ]));
            }
            if (isKv) {
              const scopeBtn = h('button', { class: 'kh-btn kh-addcfg-scope-btn', type: 'button', text: scopeLabel(batchCfg) });
              scopeBtn.title = scopeTitleOf(batchCfg);
              scopeBtn.addEventListener('click', () => openScope(batchCfg));
              batchCfg._scopeBtn = scopeBtn;
              cfgMarkCb = h('input', { type: 'checkbox' });
              cfgMarkCb.checked = !!batchCfg.mark;
              cfgMarkCb.addEventListener('change', () => { batchCfg.mark = !!cfgMarkCb.checked; paintCfg(); });
              cfgCmpCb = h('input', { type: 'checkbox' });
              cfgCmpCb.checked = !!batchCfg.cmp;
              cfgCmpCb.addEventListener('change', () => { batchCfg.cmp = !!cfgCmpCb.checked; paintCfg(); });
              cfgBody.appendChild(h('div', { class: 'kh-addcfg-sec' }, [
                h('div', { class: 'kh-addcfg-sectitle', text: '指向与进表（新加条目统一套用）' }),
                h('div', { class: 'kh-sfx-grid' }, [
                  wbGroup('指向（命中在哪儿）', [scopeBtn]),
                  wbGroup('进表 / 比对', [
                    h('label', { class: 'kh-sfx-check' }, [cfgMarkCb, h('span', { text: '进表：图里「这个词：值」并进抓取表' })]),
                    h('label', { class: 'kh-sfx-check' }, [cfgCmpCb, h('span', { text: '比对：这张图上必须有它（词本身，或字段抓到的值）' })])
                  ])
                ])
              ]));
              cfgBody.appendChild(cfgScopeSlot);
            }
            cfgReset.addEventListener('click', () => {
              if (hasSuffix) {
                const fresh = specOf('');
                for (const k of Object.keys(batchCfg.spec)) delete batchCfg.spec[k];
                applyCfgSpec(batchCfg.spec, fresh);
                if (typeof batchCfg._refreshSuffix === 'function') batchCfg._refreshSuffix();
              }
              if (isKv) {
                batchCfg.scopes = [];
                batchCfg.mark = false; batchCfg.cmp = false;
                if (cfgMarkCb) cfgMarkCb.checked = false;
                if (cfgCmpCb) cfgCmpCb.checked = false;
                paintScopeBtn(batchCfg);
                if (!scopePanel.hidden && scopeTarget === batchCfg) { refreshScopeBoxes([]); paintScopeList(); }
              }
              paintCfg();
            });
            cfgBtn.addEventListener('click', () => {
              cfgPanel.hidden = !cfgPanel.hidden;
              if (cfgPanel.hidden && scopePanel.parentNode === cfgScopeSlot) scopePanel.hidden = true;
              paintCfg();
            });
            cfgDone.addEventListener('click', () => { cfgPanel.hidden = true; paintCfg(); });
            paintCfg();
          }

          const addFromInput = () => {
            const rawIn = String(addInp.value == null ? '' : addInp.value).trim();
            if (!rawIn) { D().toast('先输入要添加的条目'); return; }
            /* 【2026-12-17 需求③·重做】本批设置只作用于这次新加的条目：先按各条自己的输入解析，再套用本批配置。 */
            const cfgMark = !!(batchCfg && batchCfg.mark);
            const cfgCmp = !!(batchCfg && batchCfg.cmp);
            const cfgSpecOn = !!(batchCfg && hasSuffix && cfgSpecActive());
            /* 【2026-12-17 需求⑤】插入落点：默认末尾；选中行后可插到它前/后，或加到最前。 */
            const posV = (posSel && String(posSel.value == null ? '' : posSel.value)) || 'end';
            const anchor = (activeRow && !activeRow.gone) ? activeRow : null;
            const place = (anchor && posV === 'after') ? 'after' : (anchor && posV === 'before') ? 'before' : (posV === 'front' ? 'front' : 'end');
            let lastNew = null;
            const put = (data) => {
              let opts;
              if (place === 'front') opts = lastNew ? { keepFocus: true, afterRow: lastNew } : { keepFocus: true, front: true };
              else if (place === 'after') opts = { keepFocus: true, afterRow: lastNew || anchor };
              else if (place === 'before') opts = { keepFocus: true, before: anchor };
              else opts = { keepFocus: true };
              lastNew = addRow(data, opts.afterRow || null, opts);
            };
            if (isKv) {
              const add = kvRows(rawIn, known);
              if (!add.length) { D().toast('这个词读不出名字'); return; }
              for (const o of add) {
                const scopes = mergeCfgScopes(o.scopes);
                if (spec.suffixChip) {
                  const sp = specOf(o.name);
                  if (cfgSpecOn) applyCfgSpec(sp, batchCfg.spec);
                  put({ name: sp.label, spec: sp, scopes: scopes, mark: !!o.mark || cfgMark, cmp: !!o.cmp || cfgCmp });
                } else {
                  put({ name: o.name, scopes: scopes, mark: !!o.mark || cfgMark, cmp: !!o.cmp || cfgCmp });
                }
              }
            } else if (isTok) {
              for (const one of split(rawIn)) {
                const rawOne = String(one == null ? '' : one).trim();
                const fc = isFetchList ? FETCH_CMP_RE.exec(rawOne) : null;
                const bare = fc ? rawOne.slice(0, fc.index).trim() : rawOne;
                const sp = specOf(bare);
                const label = sp.label;
                if (cfgSpecOn) { applyCfgSpec(sp, batchCfg.spec); sp.label = label; }
                put({ name: sp.label, spec: sp, cmp: !!fc, cmpTarget: fc ? String(fc[1] || '').trim() : '' });
              }
            } else {
              for (const one of split(rawIn)) put({ name: one });
            }
            addInp.value = '';
            try { addInp.focus(); } catch (e) { /* 垫片没有 focus */ }
          };
          addInp.addEventListener('keydown', (ev) => {
            if (!ev || ev.key !== 'Enter') return;
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            addFromInput();
          });
          filter.addEventListener('input', applyFilter);

          const addBtn2 = h('button', { class: 'kh-btn kh-list-addbtn', type: 'button', text: '添加' });
          addBtn2.addEventListener('click', addFromInput);

          const serialize = (row) => {
            const name = String(row.name == null ? '' : row.name).trim();
            if (!name) return '';
            if (isKv) {
              /* 存储顺序：字段名 + 取值后缀 + @指向 + #表（`splitScope` 先剥 #表、再从末尾剥 @，
               * 剩下的整段才交给 `parseLabelSpec` —— 写成别的顺序就读不回来）。 */
              const full = name + (row.spec ? suffixOf(row.spec) : '');
              const t = kvPatch({ name: full, scopes: row.scopes, mark: row.mark, cmp: row.cmp }, { scopes: row.scopes, mark: row.mark, cmp: row.cmp });
              return t == null ? '' : t;
            }
            if (isTok) {
              /* 【2026-11-16】`#比=对象` 必须收尾（`parseLabelSpec` 与 `FETCH_CMP_RE` 都是从末尾剥）。 */
              const tail = isFetchList && row.cmp ? ('#比' + (row.cmpTarget ? '=' + row.cmpTarget : '')) : '';
              return name + suffixOf(row.spec) + tail;
            }
            return name;
          };

          /** 原样写回一行：没动过的行直接取 `origRows` 里的**原文片段**（`|` 两侧空格、
           *  `｜`、后缀写法全保留），只有新增/改过的行才走 `serialize` 重新拼。 */
          const rawOut = (row) => {
            if (row.isNew || row.dirty) return serialize(row);
            if (row.orig >= 0 && origRows[row.orig]) {
              const o = origRows[row.orig];
              return String(o.raw == null ? '' : o.raw);
            }
            return serialize(row);
          };
          /* 【2026-11-14 批1】三类行型各说一句话：这一屏到底是「词条」「抓取字段」还是「图片词」，
           * 以前只能靠经验看后缀差别。副标题只讲**怎么录**，不重复图例（图例在底部可展开）。 */
          const rowType = isTok ? 'tok' : (isKv ? 'kv' : 'plain');
          const rowTypeName = isTok ? '抓取字段' : (isKv ? '图片词' : '词条');
          /* 【2.0.19.12 · UI 体检 A 档】底部那条说明并进这里：同一句「每行一条…」以前在最上面
           * 蓝条、列表空态、底部条各说一遍（用户实测「同一句说了三层」）。底部独有的信息
           * （`|` 连接、没改过原样保留）收到这一行里，底部条随之删掉。 */
          const rowTypeHint = isTok
            ? '每行一个字段；点一行在右侧改取值，回车添加下一条'
            : (isKv
              ? '每行一条；点一行在右侧改 @指向 / 进表 / 比对，回车添加下一条；没改过的条目保存时原样保留'
              : '每行一条；直接在行里改名字，回车添加下一条；保存时用 | 连接');
          const kickerEl = h('div', { class: 'kh-list-kicker' }, [
            h('span', { class: 'kh-list-type', 'data-rowtype': rowType, text: rowTypeName }),
            h('span', { class: 'kh-list-kicker-t', text: rowTypeHint })
          ]);
          /* 头两行整块吸顶：列表再长，「快加」框与筛选也不滚出视野（主路径是录词，addbar 在前）。 */
          const headEl2 = h('div', { class: 'kh-list-head' }, [
            h('div', { class: 'kh-list-addbar' + (batchCfg ? ' has-cfg' : '') + (isTok ? ' has-pos' : '') }, [addInp, cfgBtn, posSel, addBtn2].filter(Boolean)),
            h('div', { class: 'kh-list-toolbar' }, [
              filter,
              mkBtn('全选', () => pick('all')),
              mkBtn('反选', () => pick('inv')),
              countEl
            ])
          ]);
          /* 【2.0.20 · 用户 m04287 方案 A】抓取字段用两栏工作台：左列表一行一个字段，
           * 右边是这一行的取值设置 + 批量入口；行里不再就地展开详情。
           * 词条 / 图片词仍是原来的单栏（它们没有「取值」这一层，改了只会更麻烦）。 */
          const workbench = true;
          const listCol = h('div', { class: 'kh-wb-list' }, [opsBar, movePanel, bulkWarn, issueEl, listEl, noResEl]);
          const detailCol = h('div', { class: 'kh-wb-detail' }, [
            detailBody,
            /* 指向面板（可搜索 + 多选）跟着右栏走：点行里的「指向」就在表单下面展开，
             * 不再甩到弹窗最底下（那里要先滚一屏才看得见）。批量时也复用这一份。 */
            scopePanel
          ]);
          wbBodyEl = h('div', { class: 'kh-wb-body' }, [listCol, detailCol]);
          /* 【2026-12-17】后缀预设面板是临时编辑区，不进吸顶头（头保持「快加框 + 筛选」两行，
           * 展开面板时也不把大面板钉在顶上）；排在吸顶头之后的正文顶部，紧贴快加框下方。 */
          const body = h('div', { class: 'kh-list-box' + (workbench ? ' kh-list-wb' : ''), 'data-rowtype': rowType }, workbench
            ? [kickerEl, headEl2, cfgPanel, wbBodyEl, isTok ? legendEl() : null]
            : [kickerEl, headEl2, cfgPanel, scopePanel, opsBar, bulkWarn, issueEl, listEl, noResEl, isTok ? legendEl() : null]);
          renderAll();
          paintDetail();
          const commit = () => {
            if (!dirty) return true;                   // 没动过 ⇒ 不写回，原串一个字节都不碰
              const live = alive();
              const hasNew = live.some((r) => r.isNew);
              let out;
              if (hasNew || orderDirty) {
                /* 有新增行 **或拖动改过顺序** ⇒ kvApply 按原下标 patch 会把顺序又改回去，
                 * 只能整串重排；没动过的行用原文片段，一个字节都不归一。 */
                out = live.map(rawOut).filter(Boolean).join('|');
              } else {
                const next = rows.map((r) => {
                  if (r.orig < 0) return null;
                  if (r.gone) return '';
                  return r.dirty ? serialize(r) : null;
                });
                out = kvApply(origRaw, origRows, next);
                /* `kvApply` 找不到原片段时退回 `join('|')`：这里再兜一道，别把空段写进存储 */
                if (/(^|[|｜])\s*([|｜]|$)/.test(out) && live.length) out = live.map(rawOut).filter(Boolean).join('|');
              }
              st.raw = out;
              st.editIdx = -1;
              inp.value = '';
              draw();
              st.notify();
              return true;
          };
          /* 【2.0.11 批2】有未保存改动时，× / 取消 / Esc / 点遮罩都先问一句。
           * modal 的这三个关闭按钮是直连 close()、没有钩子，所以：× 与「取消」克隆替换成
           * 先确认版本，遮罩用 maskClose:false 自己接管，Esc 走 onEsc。 */
          const touchedCount = () => rows.filter((r) => r.isNew || r.gone || r.dirty).length;
          let asking = false;
          const requestClose = () => {
            if (!dirty) { if (listModal) listModal.close(); return; }
            if (asking) return;
            asking = true;
            const n = touchedCount();
            let confirmInst = null;
            const keepBtn = h('button', {
              class: 'kh-btn', type: 'button', text: '继续编辑',
              on: { click: () => { asking = false; if (confirmInst) confirmInst.close(); } }
            });
            const dropBtn = h('button', {
              class: 'kh-btn kh-btn-danger', type: 'button', text: '放弃修改',
              on: { click: () => { asking = false; if (confirmInst) confirmInst.close(); if (listModal) listModal.close(); } }
            });
            confirmInst = ui.Modal.open({
              title: '有未保存的修改',
              body: h('div', {
                class: 'kh-confirm-body',
                text: (n ? '这次改了 ' + n + ' 条' : '列表里的顺序改过了') + '，直接关掉就丢了。'
              }),
              size: 'sm',
              footer: [keepBtn, dropBtn],
              onClose: () => { asking = false; }
            });
          };
          listModal = ui.Modal.open({
            title: spec.label + ' · 修改',
            body,
            size: workbench ? 'lg' : 'md',
            /* 页面里的「快速添加」把编辑器挂在 ShadowRoot 上：列表弹窗必须跟着挂进去，
             * 否则会落到 document.body 上、拿不到组件样式（被页面样式冲掉）。 */
            mount: (() => {
              try {
                const r = (typeof box.getRootNode === 'function') ? box.getRootNode() : null;
                return (r && r !== document && r.host) ? r : null;
              } catch (e) { return null; }
            })(),
            saveLabel: '保存',
            /* × / 取消 / 遮罩 / Esc 都要先过这一关：有未保存改动就不关，弹一句确认。
             * 「放弃修改」走的是实例 close()（程序化关闭），不会再被拦。 */
            onBeforeClose: () => {
              if (!dirty) return true;
              requestClose();
              return false;
            },
            onSave: commit
          });
          return listModal;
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
  function kvDisplayName(raw) {
    let s = String(raw == null ? '' : raw).trim();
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
   * 【需求】「图片命中关键词 / 图片动态关键词」词条的**批量解析与写回**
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
    for (const seg of String(raw == null ? '' : raw).split(/[|｜]/)) {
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
      for (;;) {
        const at = KV_AT_RE.exec(name);
        if (!at) break;
        let hit = '';
        for (const k of ks) { if (kvSameField(k, at[1])) { hit = k; break; } }
        if (!hit) break;
        if (scopes.indexOf(hit) < 0) scopes.unshift(hit);
        name = name.slice(0, at.index).trim();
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
   * 按 `parseLabelSpec` 剥离顺序倒着写（`#` → `@` → `!` → `^` → `%` → `~` → `*`）：解析端从末尾逐个剥，
   * 所以这个顺序写出来能被原样读回。空串＝这个字段不写任何后缀。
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
    /* 【2.0.20.3 · 用户 m16794 ②】方向必须一起写回去：只写 ^anchor，等于把「取它之后」
     * 与「取两者之间」静默改回「取它之前」—— 解析端 parseLabelSpec 认 >x 与 ^x>y，
     * 与 suffixTextOf 的一一对应关系由单测钉住（两处必须同步，改一处就会复发）。 */
    if (it.anchor) {
      if (it.anchorMode === 'after') s += '>' + it.anchor;
      else if (it.anchorMode === 'between' && it.anchorTo) s += '^' + it.anchor + '>' + it.anchorTo;
      else s += '^' + it.anchor;
    }
    if (it.sliceSpec) s += '%' + it.sliceSpec;
    if (it.clip) s += it.clipChars ? ('~' + it.clipChars) : '~';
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

  ui.Fields = { create, layout, labelChip, kvChips, kvRows, kvPatch, kvApply, suffixOf, computeMoveOrder };
})();
