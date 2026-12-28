
(() => {
// How a formula reads in a quote. MathML has no plain text, so src/math.js writes the formula as the draft wrote it, delimiters included, in
// data-am-tex on the <math> element, and the Remark and Reply scripts read page text through this file. On a page without math there is no
// such element, so formulaOf is null and every text comes out as it did before.
// A plain ES module for tests; the page gets it with its `export` keyword dropped (src/runtime/compose.js).

const TEX = 'data-am-tex';

// The formula that holds a node, or null.
const formulaOf = (node) => node.parentElement?.closest(`[${TEX}]`) ?? null;

const firstText = (el) => {
  for (const child of el.childNodes) {
    const found = child.nodeType === 3 ? child : firstText(child);
    if (found) return found;
  }
  return null;
};

// What a text node adds to a quote: its data. The first text node of a formula adds the formula, and the others add nothing.
// (A formula in an error style is plain text with its delimiters, not a <math>, so it comes out once.)
function nodeText(node) {
  const math = formulaOf(node);
  if (!math) return node.data;
  return firstText(math) === node ? math.getAttribute(TEX) : '';
}

// The text of a node as textContent reads it, but with each formula as written.
const textWithMath = (node) => (node.nodeType === 3 ? nodeText(node) : [...node.childNodes].map(textWithMath).join(''));

(() => {
  const root = document.documentElement;
  // A host that serves this page inside its own document leaves the real root without the page's settings. The toolbar keeps a copy;
  // set back what the root lacks, before anything below reads the root. A root's own value, even an empty one, is kept, except a
  // theme or mode that no toolbar option names: that is the host's own setting (the Claude desktop app sets data-theme="dark"), and
  // keeping it would leave the page unstyled.
  const carrier = document.querySelector('.am-toolbar');
  const listFor = { 'data-theme': 'theme', 'data-mode': 'mode' };
  const foreign = (attr, value) => {
    const options = listFor[attr] && document.querySelector(`select[data-am="${listFor[attr]}"]`)?.options;
    return Boolean(value) && options != null && ![...options].some((o) => o.value === value);
  };
  for (const [attr, key] of [['lang', 'data-am-root-lang'], ['dir', 'data-am-root-dir'], ['data-theme', 'data-am-root-theme'], ['data-mode', 'data-am-root-mode'], ['data-style', 'data-am-root-style']]) {
    const own = root.getAttribute(attr);
    if ((own === null || foreign(attr, own)) && carrier?.getAttribute(key) != null) root.setAttribute(attr, carrier.getAttribute(key));
  }
  // Each toolbar list sets one root attribute; its options name the values, so the runtime names no theme or mode.
  for (const [name, attr] of [['theme', 'data-theme'], ['mode', 'data-mode']]) {
    const select = document.querySelector(`select[data-am="${name}"]`);
    if (!select) continue;
    select.value = root.getAttribute(attr);
    select.addEventListener('change', () => root.setAttribute(attr, select.value));
  }

  // ── Text size ─────────────────────────────
  // A− / A+ set --am-scale on the root; every page size and line (src/themes/type-scale.js) follows it, and the drawing boxes grow
  // with it while their viewBox keeps the units Node measured. The buttons carry the range from SCALE, so this script keeps no
  // second copy of the numbers. A reader's choice is remembered in this browser and wins over the page's own scale; where storage
  // is off (am serve, file://) it lasts for this tab, and the click still works.
  const scaleDown = document.querySelector('[data-am="scale-down"]');
  const scaleUp = document.querySelector('[data-am="scale-up"]');
  if (scaleDown && scaleUp) {
    const min = Number(scaleDown.dataset.min);
    const max = Number(scaleDown.dataset.max);
    const step = Number(scaleDown.dataset.step);
    const storeKey = 'am-scale';
    let value;

    const inRange = (n) => Number.isFinite(n) && n >= min && n <= max;
    const savedScale = () => {
      try {
        return Number(localStorage.getItem(storeKey));
      } catch {
        return NaN;
      }
    };
    const saveScale = (n) => {
      try {
        localStorage.setItem(storeKey, String(n));
      } catch {
        // Storage may be off (am serve, file://); the size then lasts until the tab closes.
      }
    };

    const updateButtons = () => {
      const setUnavailable = (btn, unavailable) => {
        if (unavailable) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
      };
      setUnavailable(scaleDown, value <= min);
      setUnavailable(scaleUp, value >= max);
    };

    // One step is a multiple of `step`: Math.round first, then two decimals, so 1.1500000000000001 becomes 1.15.
    const setScale = (next, remember = false) => {
      value = Math.min(max, Math.max(min, Number((Math.round(next / step) * step).toFixed(2))));
      root.style.setProperty('--am-scale', String(value));
      for (const svg of document.querySelectorAll('.am-diagram:not(.am-lightbox-canvas) > svg:is([role="img"], [role="group"])')) {
        const box = svg.viewBox?.baseVal;
        if (!box || !(box.width > 0) || !(box.height > 0)) continue;
        svg.setAttribute('width', String(Math.ceil(box.width * value)));
        svg.setAttribute('height', String(Math.ceil(box.height * value)));
      }
      updateButtons();
      if (remember) saveScale(value);
      window.dispatchEvent(new Event('am-scale'));
    };

    // A page with no stored choice is left exactly as it was rendered: no inline variable, no svg rewrite, no extra layout pass.
    value = parseFloat(getComputedStyle(root).getPropertyValue('--am-scale')) || 1;
    updateButtons();
    const saved = savedScale();
    if (inRange(saved) && saved !== value) setScale(saved);
    scaleDown.hidden = false;
    scaleUp.hidden = false;
    scaleDown.addEventListener('click', () => {
      if (scaleDown.getAttribute('aria-disabled') === 'true') return;
      setScale(value - step, true);
    });
    scaleUp.addEventListener('click', () => {
      if (scaleUp.getAttribute('aria-disabled') === 'true') return;
      setScale(value + step, true);
    });
  }

  // A phone cannot show the whole toolbar. Its end (Reply, Remark, Copy source) is what a phone showed before the text-size
  // buttons, so open at that end: Theme, Mode and A− / A+ are reached by scrolling toward the start. A reader scroll leaves the
  // position we set, so a later resize does not pull the toolbar back.
  if (carrier) {
    const rtl = getComputedStyle(carrier).direction === 'rtl';
    let lastProgrammatic = null;
    let readerScrolled = false;
    const scrollToEnd = () => {
      if (carrier.scrollWidth <= carrier.clientWidth) return;
      // Chrome keeps a right-to-left box's scrollLeft negative; the browser clamps either value to the real end.
      carrier.scrollTo({ left: rtl ? -carrier.scrollWidth : carrier.scrollWidth });
      lastProgrammatic = carrier.scrollLeft;
    };
    carrier.addEventListener('scroll', () => {
      if (Math.abs(carrier.scrollLeft - lastProgrammatic) > 1) readerScrolled = true;
    });
    scrollToEnd();
    addEventListener('resize', () => {
      if (!readerScrolled) scrollToEnd();
    });
  }

  // The toolbar floats over the top corner, and its width changes (the new-version button, a longer language, a phone). The header keeps
  // its first lines clear of it with a float of the toolbar's own size (base.css, .am-bar-fit .am-head::before): only the lines next to
  // the toolbar get shorter, and a title below it keeps the whole header. The size is measured here and set as --am-bar-w / --am-bar-h;
  // without this script the CSS keeps a fixed 300px reservation instead.
  const head = document.querySelector('.am-head');
  if (carrier && head) {
    const GAP = 12;
    const fit = () => {
      const bar = carrier.getBoundingClientRect();
      const box = head.getBoundingClientRect();
      const toward = getComputedStyle(head).direction === 'rtl' ? bar.right - box.left : box.right - bar.left;
      // The header's top in the page, not in the window, since the toolbar stays in the window while the page scrolls.
      const reach = bar.bottom + GAP / 2 - (box.top + scrollY);
      root.style.setProperty('--am-bar-w', `${toward > 0 && reach > 0 ? Math.ceil(toward + GAP) : 0}px`);
      root.style.setProperty('--am-bar-h', `${Math.max(0, Math.ceil(reach))}px`);
    };
    root.classList.add('am-bar-fit');
    fit();
    new ResizeObserver(fit).observe(carrier);
    addEventListener('am-reader-width', fit);
    addEventListener('resize', fit);
    document.fonts?.ready.then(fit);
  }

  // True when the text is on the clipboard, false when both paths failed. The async clipboard API is refused on some origins
  // (a page the browser treats as insecure), so the textarea and execCommand are the fallback, and execCommand reports whether
  // it copied anything. A button that says it copied when nothing did is worse than one that admits the copy failed: the reader
  // pastes whatever the clipboard already held.
  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      document.body.append(ta);
      try {
        ta.select();
        return document.execCommand?.('copy') === true;
      } catch {
        return false; // execCommand can throw instead of returning false: that copy failed too
      } finally {
        ta.remove();
      }
    }
  };
  // A button reads its label from data-done for a moment after a copy, then comes back to the label it started from. That label is
  // read once, here: a second click inside the moment would otherwise read the copied label off the button and restore that instead,
  // and the label would never come back. The moment starts again on each click: the timer of the previous one is left to fire and
  // does nothing (a token, so this needs no timer bookkeeping the page scripts do not already have). A failed copy reads data-failed
  // instead, in the page language.
  const flasher = (btn) => {
    const idle = btn.textContent;
    let clicks = 0;
    return (copied) => {
      btn.textContent = copied ? btn.dataset.done : btn.dataset.failed;
      const mine = ++clicks;
      setTimeout(() => { if (mine === clicks) btn.textContent = idle; }, 1400);
    };
  };

  const copyBtn = document.querySelector('[data-am="copy"]');
  if (copyBtn) {
    const flash = flasher(copyBtn);
    copyBtn.addEventListener('click', async () => {
      const nodes = document.querySelectorAll('#am-source');
      flash(await copyText(nodes[nodes.length - 1]?.value ?? ''));
    });
  }

  // Each code block copies its own lines, without the line numbers.
  for (const btn of document.querySelectorAll('[data-am="copy-code"]')) {
    const flash = flasher(btn);
    btn.addEventListener('click', async () => {
      const lines = btn.closest('.am-codeblock')?.querySelectorAll('.am-ln') ?? [];
      flash(await copyText([...lines].map((l) => l.textContent).join('\n')));
    });
  }

  // ── Sideways scroll cue ─────────────
  // Overlay scrollbars (macOS) show nothing until the reader scrolls, so a wide code block or diagram looked cut off. While a box
  // hides content past its left or right edge it carries am-more-left / am-more-right, and base.css fades that edge. The sides are
  // physical because a box can read in the other direction than the page (code stays left to right on a right-to-left page); there
  // scrollLeft counts down from 0, so the hidden amounts use its size.
  const scrollers = document.querySelectorAll('.am-diagram:not(.am-lightbox-canvas), .am-code, .am-annot-scroll');
  const markMore = (el) => {
    const hidden = el.scrollWidth - el.clientWidth;
    let left = false;
    let right = false;
    if (hidden > 1) {
      const atStart = Math.abs(el.scrollLeft);
      const rtl = getComputedStyle(el).direction === 'rtl';
      [left, right] = rtl ? [atStart < hidden - 1, atStart > 1] : [atStart > 1, atStart < hidden - 1];
    }
    el.classList.toggle('am-more-left', left);
    el.classList.toggle('am-more-right', right);
  };
  if (scrollers.length) {
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => entries.forEach((e) => markMore(e.target))) : null;
    for (const el of scrollers) {
      el.addEventListener('scroll', () => markMore(el), { passive: true });
      resized?.observe(el);
      markMore(el);
    }
  }

  // ── Diagram Lightbox & Pan-Zoom Viewer ─────────────
  const diagrams = document.querySelectorAll('.am-diagram:not(.am-lightbox-canvas)');
  const lb = document.querySelector('.am-lightbox');
  if (diagrams.length && lb) {
    const backdrop = lb.querySelector('.am-lightbox-backdrop');
    const titleText = lb.querySelector('.am-lightbox-title-text');
    const stage = lb.querySelector('.am-lightbox-stage');
    const canvas = lb.querySelector('.am-lightbox-canvas');
    const closeBtn = lb.querySelector('.am-lightbox-close');
    const expandLabel = lb.getAttribute('data-expand') || 'Expand diagram';

    let scale = 1, x = 0, y = 0, fitScale = 1, curVw = 800, curVh = 600;
    let isDragging = false, activePointerId = null, startX = 0, startY = 0, origX = 0, origY = 0;
    let lastTrigger = null;

    const apply = () => {
      canvas.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
    };

    const zoomTo = (newScale, pivotX, pivotY) => {
      newScale = Math.max(0.2, Math.min(6.0, newScale));
      if (Math.abs(newScale - scale) < 0.0001) return;
      const r = newScale / scale;
      x = pivotX - (pivotX - x) * r;
      y = pivotY - (pivotY - y) * r;
      scale = newScale;
      apply();
    };

    const open = (diag, trigger) => {
      const svg = [...diag.children].find((el) => el.tagName.toLowerCase() === 'svg');
      if (!svg) return;
      lastTrigger = trigger;

      const panel = diag.closest('.am-panel');
      const panelTitle = panel?.querySelector('.am-panel-head h2')?.textContent?.trim() || panel?.querySelector('h2')?.textContent?.trim() || lb.getAttribute('aria-label') || 'Diagram viewer';
      if (titleText) titleText.textContent = panelTitle;

      const clone = svg.cloneNode(true);
      // A linked diagram (a steps block) is a still picture here: its listeners live on its block, not on the viewer.
      clone.querySelectorAll('[data-link]').forEach((el) => {
        for (const attr of ['data-link', 'tabindex', 'role', 'aria-label']) el.removeAttribute(attr);
      });
      clone.querySelectorAll('[data-ends]').forEach((el) => el.removeAttribute('data-ends'));
      const defElements = clone.querySelectorAll('[id]');
      if (defElements.length) {
        const idMap = new Map();
        defElements.forEach((el, i) => {
          const oldId = el.id;
          const newId = `${oldId}-lb-${i}`;
          idMap.set(oldId, newId);
          el.id = newId;
        });
        const urlAttrs = ['marker-start', 'marker-mid', 'marker-end', 'fill', 'stroke', 'filter', 'clip-path', 'mask'];
        clone.querySelectorAll('*').forEach((el) => {
          for (const attr of urlAttrs) {
            const val = el.getAttribute(attr);
            if (val && val.startsWith('url(#')) {
              const id = val.slice(5, -1);
              if (idMap.has(id)) el.setAttribute(attr, `url(#${idMap.get(id)})`);
            }
          }
          const href = el.getAttribute('href') || el.getAttribute('xlink:href');
          if (href && href.startsWith('#')) {
            const id = href.slice(1);
            if (idMap.has(id)) {
              if (el.hasAttribute('href')) el.setAttribute('href', `#${idMap.get(id)}`);
              if (el.hasAttribute('xlink:href')) el.setAttribute('xlink:href', `#${idMap.get(id)}`);
            }
          }
        });
      }

      const vb = svg.viewBox?.baseVal;
      curVw = (vb && vb.width > 0) ? vb.width : (parseFloat(svg.getAttribute('width')) || svg.clientWidth || 800);
      curVh = (vb && vb.height > 0) ? vb.height : (parseFloat(svg.getAttribute('height')) || svg.clientHeight || 600);
      // The panel's svg carries the reading floor as min-width (layout-dom.js floorDiagrams); the viewer sizes the clone itself.
      clone.style.minWidth = '';
      clone.style.width = `${curVw}px`;
      clone.style.height = `${curVh}px`;
      canvas.innerHTML = '';
      canvas.append(clone);
      lb.removeAttribute('hidden');
      document.body.style.overflow = 'hidden';

      const rect = stage.getBoundingClientRect();
      const pad = 48;
      const availW = Math.max(100, rect.width - pad * 2);
      const availH = Math.max(100, rect.height - pad * 2);
      fitScale = Math.min(availW / curVw, availH / curVh, 1.0);
      scale = fitScale;
      x = (rect.width - curVw * scale) / 2;
      y = (rect.height - curVh * scale) / 2;
      apply();
      closeBtn.focus();
    };

    const close = () => {
      if (lb.hasAttribute('hidden')) return;
      lb.setAttribute('hidden', '');
      canvas.innerHTML = '';
      document.body.style.overflow = '';
      lastTrigger?.focus();
    };

    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : (e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY);
      const factor = Math.exp(-Math.max(-200, Math.min(200, dy)) * 0.0015);
      zoomTo(scale * factor, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || isDragging) return;
      isDragging = true;
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      origX = x;
      origY = y;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('am-panning');
    });

    stage.addEventListener('pointermove', (e) => {
      if (!isDragging || e.pointerId !== activePointerId) return;
      x = origX + (e.clientX - startX);
      y = origY + (e.clientY - startY);
      apply();
    });

    const endDrag = (e) => {
      if (!isDragging || e.pointerId !== activePointerId) return;
      isDragging = false;
      activePointerId = null;
      stage.classList.remove('am-panning');
      try { stage.releasePointerCapture(e.pointerId); } catch {}
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    stage.addEventListener('dblclick', () => {
      const rect = stage.getBoundingClientRect();
      scale = fitScale;
      x = (rect.width - curVw * scale) / 2;
      y = (rect.height - curVh * scale) / 2;
      apply();
    });

    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('click', close);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !lb.hasAttribute('hidden')) close();
    });

    lb.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const focusables = lb.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])');
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });

    const expandSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>';
    diagrams.forEach((diag) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'am-diagram-expand';
      btn.title = expandLabel;
      btn.setAttribute('aria-label', expandLabel);
      btn.innerHTML = expandSvg;
      btn.addEventListener('click', () => open(diag, btn));
      diag.prepend(btn);
    });
  }
})();
(() => {
// The reply a reader copies from the page: one Markdown text with the decisions, the panel comments and the block remarks.
// A plain ES module for tests; the page gets it with its `export` keyword dropped (src/runtime/compose.js).
// decisions: [{ panel, question, picked: [label], suggested: [label], touched }]; comments: [{ panel, title, text }];
// remarks: [{ panel, quote, kind, note }], where quote is the start of the marked block and kind is a key of ui.kinds.
// Comment and remark text is quoted line by line, so text the reader typed cannot pass as part of the structure.
// rtl: the page reads right to left, so the arrow before each answer points left, the way the text runs.
function replyText({ title, decisions, comments, remarks = [], ui, rtl = false }) {
  const arrow = rtl ? '←' : '→';
  const out = [`# Re: ${title}`];
  if (decisions.length) {
    out.push('', `## ${ui.decisions}`);
    decisions.forEach((d, i) => {
      const answer = d.picked.length ? d.picked.map((l) => `**${l}**`).join(', ') : '**—**';
      // Every option starts unselected, so an ask the reader never clicked has no answer: the reply names the suggestion
      // instead of passing it off as the reader's choice.
      const same = d.picked.length === d.suggested.length && d.picked.every((l) => d.suggested.includes(l));
      const suggested = d.suggested.join(', ') || '—';
      const why = !d.touched ? `${ui.untouched}: ${suggested}` : same ? ui.confirmed : `${ui.was}: ${suggested}`;
      out.push(`${i + 1}. [${d.panel}] ${d.question}`, `   ${arrow} ${answer} _(${why})_`);
    });
  }
  const written = comments.filter((c) => c.text.trim());
  const quoted = (text) => (text.trim() ? text.trim().split('\n').map((l) => `  > ${l}`) : []);
  if (written.length) {
    out.push('', `## ${ui.comments}`);
    for (const c of written) out.push(`- **${c.panel} · ${c.title}**`, ...quoted(c.text));
  }
  if (remarks.length) {
    out.push('', `## ${ui.remarks}`);
    for (const r of remarks) {
      const label = [r.panel, ui.kinds?.[r.kind] ?? r.kind].filter(Boolean).join(' · ');
      out.push(`- **${label}** "${r.quote}"`, ...quoted(r.note));
    }
  }
  if (written.length || remarks.some((r) => r.note.trim())) out.push('', `_${ui.typed}_`);
  return `${out.join('\n')}\n`;
}

// A letter of a right-to-left script. One definition for the page builder (src/bidi.js) and for the right-to-left page script
// (src/runtime/reply-view.js), so the two cannot drift apart. A plain ES module; the page script gets this file in front of
// reply-view.js, with its `export` keyword dropped and reply-view.js's import of it removed (src/runtime/compose.js).
const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}]/u;

// The reply as the reader sees it in the Reply sheet (src/runtime/reply.js): the Markdown that Copy copies, drawn as headings, bold answers
// and quoted comments instead of raw "# Re: ...", "1. [E] ..." and "- **A · ...**" lines. Each line gets its own direction, so a
// Hebrew reader sees Latin answers and paths in place; a line with no right-to-left letter reads left to right, as on any other page.
// The raw Markdown stays in the sheet under a fold, so the copied text does not change.
// A plain ES module for tests; the page gets it with its `export` keyword dropped and rtl-letter.js in front of it in place of the
// import (src/runtime/compose.js).

const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// A line with a right-to-left letter reads right to left; a line without one (an English comment, a path) reads left to right.
const dirOf = (s) => (RTL_LETTER.test(s) ? 'rtl' : 'ltr');

// The only inline Markdown src/runtime/reply-text.js writes: **answer**, _(note)_ and the "quote" of a remark. Each piece is isolated in its own direction,
// so a Latin answer inside a Hebrew line keeps its place, and "A · title" still starts with the panel letter.
const piece = (tag, text) => `<${tag}><bdi dir="${dirOf(text)}">${text}</bdi></${tag}>`;
function inline(s) {
  return escHtml(s)
    .replace(/\*\*(.+?)\*\*/g, (_, t) => piece('strong', t))
    .replace(/(^|\s)_(.+?)_(?=\s|$)/g, (_, pre, t) => pre + piece('em', t))
    // The quoted start of a marked block ("- **A · concern** "text""): isolated, so Latin text in a Hebrew line keeps its place.
    .replace(/&quot;(.+)&quot;$/, (_, t) => `&quot;<bdi dir="${dirOf(t)}">${t}</bdi>&quot;`);
}

// The reply text (src/runtime/reply-text.js) as HTML, one block per line.
function replyViewHtml(text) {
  return text
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => {
      const dir = dirOf(line);
      let m;
      if (!line.trim()) return '<div class="am-rv-gap"></div>';
      if ((m = line.match(/^(#{1,2}) (.*)$/))) return `<div class="am-rv-h${m[1].length}" dir="${dir}">${inline(m[2])}</div>`;
      if ((m = line.match(/^(\d+)\. \[([^\]]*)\] (.*)$/))) {
        return `<div class="am-rv-q" dir="${dir}"><bdi>${m[1]}.</bdi> <bdi class="am-rv-tag">${escHtml(m[2])}</bdi> ${inline(m[3])}</div>`;
      }
      if ((m = line.match(/^ {3}([←→]) (.*)$/))) return `<div class="am-rv-a" dir="${dir}">${m[1]} ${inline(m[2])}</div>`;
      if ((m = line.match(/^- (.*)$/))) return `<div class="am-rv-c" dir="${dir}">${inline(m[1])}</div>`;
      // A comment line is shown exactly as the reader typed it.
      if ((m = line.match(/^ {2}> ?(.*)$/))) return `<div class="am-rv-quote" dir="${dirOf(m[1])}">${escHtml(m[1]) || '&nbsp;'}</div>`;
      return `<div dir="${dir}">${inline(line)}</div>`;
    })
    .join('');
}

// Answer on the page: every panel gets a Comment box, and the Reply button collects the ask answers, the comments and the remarks
// into one Markdown reply (replyText) to copy back to the agent. Answers and comments stay in localStorage across reloads.
// The remark script (remark.js) adds the blocks the reader marked, through window.__amRemarkData, and tells this script about a change
// with an "am-remark-change" event on the document.
// The Reply sheet shows the reply drawn (replyViewHtml) with the Markdown that Copy copies under a fold. Once the reader has given any
// input, a bar at the bottom of the page shows the counts and copies the reply in one click, so there is no trip to the top-right button.
const replyBtn = document.querySelector('[data-am="reply"]');
const COMMENT_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>';
if (replyBtn) {
  const ui = JSON.parse(replyBtn.dataset.ui);
  const storeKey = `am-reply:${location.pathname}`;
  // A page served by `am serve` runs without localStorage and the phone may discard its tab, so it keeps the answers on the
  // server: data-am-save names the write route and data-am-state carries what the server already holds for this page version.
  const serve = (() => {
    const { amSave: save, amState: state } = document.body?.dataset ?? {};
    if (!save) return null;
    try {
      return { save, restored: state ? JSON.parse(state) : null };
    } catch {
      return { save, restored: null };
    }
  })();
  let saveTimer = null;
  let pendingPatch = null;
  const sendSave = (patch) => {
    fetch(serve.save, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch), keepalive: true })
      .catch(() => {}); // a page that cannot reach the server keeps its state until it closes, as before
  };
  // Typing must not put one request per keystroke on the server; localStorage is written at once, the network follows.
  const saveSoon = (patch) => {
    clearTimeout(saveTimer);
    pendingPatch = patch;
    saveTimer = setTimeout(() => {
      pendingPatch = null;
      sendSave(patch);
    }, 400);
  };
  // A hidden or closing page sends the change it still holds, before the timer can run.
  const flushSave = () => {
    if (!pendingPatch) return;
    clearTimeout(saveTimer);
    sendSave(pendingPatch);
    pendingPatch = null;
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });
  window.addEventListener('pagehide', flushSave);
  // A preview may draw a mock panel; it gets no comment box and cannot shadow the real panel's id.
  const panels = [...document.querySelectorAll('.am-panel')].filter((panel) => !panel.closest('.am-ask-preview'));
  // An ask inside a preview is part of the drawing, not a decision of the page.
  const asks = [...document.querySelectorAll('.am-ask')].filter((a) => !a.closest('.am-ask-preview'));
  // Answers are saved by question text, so they still match after am patch has renumbered the asks.
  // Page text without the word joiners a right-to-left page puts after a Hebrew prefix hyphen (src/bidi.js): the reply and the saved
  // answers hold the text as the draft wrote it, a formula too (src/runtime/math-text.js).
  const WJ = new RegExp(String.fromCharCode(0x2060), 'g');
  const textOf = (el) => el && textWithMath(el).replace(WJ, '').trim();
  const keyOf = (ask) => textOf(ask.querySelector('legend')) ?? ask.dataset.ask;
  const touched = new Set();
  const boxes = new Map();
  // The bar is built below with the sheet; the handlers that change the counts only call this.
  let refreshBar = () => {};
  // The textarea a failed copy keeps selected, so the reader can still use the keyboard shortcut.
  let stuck = null;

  const load = () => {
    if (serve?.restored?.reply) return serve.restored.reply;
    try {
      return JSON.parse(localStorage.getItem(storeKey)) || {};
    } catch {
      return {};
    }
  };
  const save = () => {
    const state = {
      asks: Object.fromEntries(asks.map((a) => [keyOf(a), { picked: picked(a), touched: touched.has(a) }])),
      comments: Object.fromEntries([...boxes].map(([id, box]) => [id, box.value]).filter(([, text]) => text.trim())),
    };
    try {
      localStorage.setItem(storeKey, JSON.stringify(state));
    } catch {
      // Storage may be off (private window, file:// policy); answers then last until the page closes.
    }
    if (serve) saveSoon({ reply: state });
  };
  // A preview can hold a mock form; those controls are a picture, not the reader's answer.
  const inputsOf = (ask) => [...ask.querySelectorAll('input')].filter((i) => !i.closest('.am-ask-preview'));
  const picked = (ask) => inputsOf(ask).filter((i) => i.checked).map((i) => i.value);
  const panelOf = (el) => {
    const panel = el.closest('.am-panel');
    return { id: panel?.id.replace(/^panel-/, '') ?? '', title: textOf(panel?.querySelector('.am-panel-head h2')) ?? '' };
  };

  const saved = load();
  for (const ask of asks) {
    const inputs = inputsOf(ask);
    const state = saved.asks?.[keyOf(ask)];
    // A saved answer applies only while every picked option still exists on the page, and only if the reader clicked: older versions started
    // with the suggestion selected and saved it untouched, and that state must come back unselected.
    if (state?.touched && Array.isArray(state.picked) && state.picked.every((v) => inputs.some((i) => i.value === v))) {
      for (const input of inputs) input.checked = state.picked.includes(input.value);
      touched.add(ask);
    }
    // A click counts even on the option that is already picked: the reader confirms the suggestion.
    const answer = (e) => {
      if (e?.target?.closest?.('.am-ask-preview')) return;
      touched.add(ask);
      save();
      refreshBar();
    };
    ask.addEventListener('change', answer);
    ask.addEventListener('click', (e) => { if (e.target.matches('input')) answer(e); });
    // In cards the whole card looks clickable, so a click on its preview picks the option too. A control in the drawing is not the answer; an image with the viewer opens the viewer instead.
    ask.addEventListener('click', (e) => {
      if (!ask.classList.contains('am-ask--cards')) return;
      if (!e.target.closest?.('.am-ask-preview') || e.target.closest('input, button, a, select, textarea, summary, label')) return;
      const input = e.target.closest('.am-ask-card')?.querySelector('input');
      if (!input) return;
      const wasPicked = input.checked;
      input.click();
      // A radio that is already on sends no change event, and the click still confirms the suggestion.
      if (wasPicked && input.type === 'radio') answer();
    });
  }

  for (const panel of panels) {
    const id = panel.id.replace(/^panel-/, '');
    // An icon only: narrow panels have no room for a word next to the title.
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'am-comment-btn', title: ui.comment, innerHTML: COMMENT_ICON });
    btn.setAttribute('aria-label', `${ui.comment} ${id}`);
    btn.setAttribute('aria-expanded', 'false');
    const wrap = Object.assign(document.createElement('div'), { className: 'am-comment', hidden: true });
    const box = Object.assign(document.createElement('textarea'), { rows: 3, placeholder: ui.commentHint, value: saved.comments?.[id] ?? '' });
    box.setAttribute('aria-label', `${ui.comment} ${id}`);
    wrap.append(box);
    const show = (open) => {
      wrap.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    };
    btn.addEventListener('click', () => {
      show(wrap.hidden);
      if (!wrap.hidden) box.focus();
    });
    box.addEventListener('input', () => {
      btn.classList.toggle('am-comment-btn--on', Boolean(box.value.trim()));
      save();
      refreshBar();
    });
    btn.classList.toggle('am-comment-btn--on', Boolean(box.value.trim()));
    if (ui.commentsOpen || box.value.trim()) show(true);
    (panel.querySelector('.am-panel-head') ?? panel).append(btn);
    panel.append(wrap);
    boxes.set(id, box);
  }

  const sheet = document.createElement('dialog');
  sheet.className = 'am-reply';
  sheet.setAttribute('aria-label', ui.title);
  sheet.innerHTML = '<div class="am-reply-head"><strong></strong><span></span></div><div class="am-reply-view" tabindex="0"></div><details class="am-reply-raw"><summary></summary><textarea readonly rows="10"></textarea></details><div class="am-reply-actions"><button type="button" class="am-btn" data-act="copy"></button><button type="button" class="am-btn" data-act="close"></button></div>';
  sheet.querySelector('strong').textContent = ui.title;
  sheet.querySelector('span').textContent = ui.hint;
  sheet.querySelector('summary').textContent = ui.raw;
  const view = sheet.querySelector('.am-reply-view');
  const raw = sheet.querySelector('details');
  const text = sheet.querySelector('textarea');
  const copy = sheet.querySelector('[data-act="copy"]');
  const close = sheet.querySelector('[data-act="close"]');
  copy.textContent = ui.copy;
  close.textContent = ui.close;
  document.body.append(sheet);

  const compose = () => {
    const decisions = asks.map((ask) => ({
      panel: panelOf(ask).id,
      question: textOf(ask.querySelector('legend')) ?? '',
      picked: picked(ask),
      suggested: inputsOf(ask).filter((i) => i.hasAttribute('data-suggested')).map((i) => i.value),
      touched: touched.has(ask),
    }));
    const comments = [...boxes].map(([id, box]) => ({ panel: id, title: panelOf(box).title, text: box.value }));
    const remarks = window.__amRemarkData?.() ?? [];
    const empty = !decisions.length && !comments.some((c) => c.text.trim()) && !remarks.length;
    const title = textOf(document.querySelector('.am-head h1')) ?? document.title;
    return empty ? '' : replyText({ title, decisions, comments, remarks, ui, rtl: document.documentElement.dir === 'rtl' });
  };

  // The text goes through the clipboard API; a page the browser treats as insecure (file://) falls back to selecting a temporary
  // textarea, because the sheet's own textarea can sit inside a closed fold, where it cannot be selected.
  // That fallback reports whether it worked. When it does not, the text stays selected (so Cmd/Ctrl+C still copies it) and the
  // button says what to do instead of showing the "Copied ✓" label the reader cannot trust.
  const copyText = async (str, btn) => {
    stuck?.remove();
    stuck = null;
    try {
      await navigator.clipboard.writeText(str);
      // The close_after_reply script (close-after-reply.js) closes the tab once the reply is on the clipboard.
      document.dispatchEvent(new Event('am-reply-copied'));
    } catch {
      const tmp = Object.assign(document.createElement('textarea'), { value: str });
      tmp.style.cssText = 'position:fixed;top:-100px;opacity:0';
      // Inside the sheet while it is open: while a modal dialog is open the rest of the document cannot take focus, so a textarea
      // in the body can be selected but not focused, and the keyboard shortcut the reader is told to press would copy nothing.
      // The bottom bar copies while the sheet is closed, and a closed dialog is not rendered, so there the textarea goes in the body.
      (sheet.open ? sheet : document.body).append(tmp);
      tmp.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      if (!copied) {
        stuck = tmp;
        btn.textContent = ui.copyFailed;
        setTimeout(() => { btn.textContent = ui.copy; }, 3000);
        return;
      }
      tmp.remove();
    }
    btn.textContent = ui.done;
    setTimeout(() => { btn.textContent = ui.copy; }, 1400);
  };

  const open = () => {
    const reply = compose();
    if (reply) view.innerHTML = replyViewHtml(reply);
    else view.textContent = ui.empty;
    view.scrollTop = 0;
    text.value = reply;
    raw.open = false;
    raw.hidden = !reply;
    copy.disabled = !reply;
    if (sheet.showModal) sheet.showModal();
    else sheet.setAttribute('open', '');
    (reply ? copy : close).focus();
  };
  replyBtn.addEventListener('click', open);
  close.addEventListener('click', () => (sheet.close ? sheet.close() : sheet.removeAttribute('open')));
  // A failed copy leaves the text selected for Cmd/Ctrl+C; closing the sheet drops that textarea.
  sheet.addEventListener('close', () => { stuck?.remove(); stuck = null; });
  copy.addEventListener('click', () => copyText(text.value, copy));

  const bar = Object.assign(document.createElement('div'), { className: 'am-reply-bar', hidden: true });
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', ui.title);
  const summary = Object.assign(document.createElement('span'), { className: 'am-reply-bar-count' });
  summary.setAttribute('aria-live', 'polite');
  const preview = Object.assign(document.createElement('button'), { type: 'button', className: 'am-btn', textContent: ui.preview });
  const barCopy = Object.assign(document.createElement('button'), { type: 'button', className: 'am-btn am-btn--reply', textContent: ui.copy });
  preview.addEventListener('click', open);
  barCopy.addEventListener('click', () => copyText(compose(), barCopy));
  bar.append(summary, preview, barCopy);
  document.body.append(bar);

  // The bar shows only the counts that are above zero, and only once there is any input at all.
  refreshBar = () => {
    const counts = {
      answered: touched.size,
      comments: [...boxes.values()].filter((box) => box.value.trim()).length,
      remarks: (window.__amRemarkData?.() ?? []).length,
    };
    const parts = Object.entries(counts).filter(([, n]) => n > 0).map(([kind, n]) => ui.count[kind].replace('{n}', n));
    summary.textContent = parts.join(' · ');
    bar.hidden = !parts.length;
    document.body.classList.toggle('am-has-reply-bar', parts.length > 0);
  };
  document.addEventListener('am-remark-change', () => refreshBar());
  // Saved remarks are restored by remark.js, which runs after this script in the same <script> element: its data is not there yet.
  // A microtask runs when that whole element has finished, so the first count includes them.
  queueMicrotask(() => refreshBar());
}
})();
(() => {
// Text helpers for remark mode (src/runtime/remark.js): how a marked block is named and quoted.
// A plain ES module for tests; the page gets it with its `export` keyword dropped (src/runtime/compose.js).
// A block keeps its mark across `am patch` because the key is its panel, its tag and the start of its text, not its position.

const collapse = (text) => String(text).replace(/\s+/g, ' ').trim();

// The start of a block's text with whitespace collapsed: the readable identity of the block.
function fingerprint(text, len = 80) {
  return collapse(text).slice(0, len);
}

// What the reply quotes of a block: the start of its text, with an ellipsis when it is cut.
function quote(text, len = 60) {
  const t = collapse(text);
  return t.length > len ? `${t.slice(0, len).trimEnd()}…` : t;
}

// Two blocks with the same text (two identical list items) get the same base key. The n-th one in the page gets "\t<n>" added;
// a tab cannot be in a fingerprint, which has its whitespace collapsed, so the new key never meets another base key.
function occurrenceKeys(bases) {
  const seen = new Map();
  return bases.map((base) => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}\t${n}` : base;
  });
}

// Remark mode: the reader turns it on, clicks a block, tags it (suggestion, keep, question, concern) and may add a note.
// A mark shows as a bar and a note chip inside the block, lives in localStorage like panel comments, and the Reply button carries it
// back to the agent: reply.js calls window.__amRemarkData, and replyText (reply-text.js) writes the Remarks section.
(() => {
  const btn = document.querySelector('[data-am="remark"]');
  if (!btn) return;
  const ui = JSON.parse(btn.dataset.ui);
  const KINDS = ['suggestion', 'keep', 'question', 'concern'];
  const storeKey = `am-remark:${location.pathname}`;
  // A page served by `am serve` has no localStorage and the phone may discard its tab; it keeps the marks on the server, in the
  // same record as the answers (reply.js), so a re-opened page finds them again.
  const serve = (() => {
    const { amSave: save, amState: state } = document.body?.dataset ?? {};
    if (!save) return null;
    try {
      return { save, restored: state ? JSON.parse(state) : null };
    } catch {
      return { save, restored: null };
    }
  })();
  let saveTimer = null;
  let pendingPatch = null;
  const sendSave = (patch) => {
    fetch(serve.save, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch), keepalive: true })
      .catch(() => {});
  };
  const saveSoon = (patch) => {
    clearTimeout(saveTimer);
    pendingPatch = patch;
    saveTimer = setTimeout(() => {
      pendingPatch = null;
      sendSave(patch);
    }, 400);
  };
  // A hidden or closing page sends the change it still holds, before the timer can run.
  const flushSave = () => {
    if (!pendingPatch) return;
    clearTimeout(saveTimer);
    sendSave(pendingPatch);
    pendingPatch = null;
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });
  window.addEventListener('pagehide', flushSave);
  // The one definition of a block a reader can mark: the content under <main>. The page and panel titles are left out, because the
  // reply reads them as text; a panel has its Comment button.
  // A $$ block on its own is a div; a $$ formula inside a sentence is a span of its paragraph.
  const BLOCK = 'main :is(h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,table,dd,dt,figure,div.am-math-block):not(.am-head *, .am-panel-head *, .am-toc *)';
  // A click on these does what it always did.
  const LIVE = '.am-remark-pop, .am-toolbar, a, button, input, textarea, select, label';
  const blockAt = (target) => (target.closest(LIVE) ? null : target.closest(BLOCK));

  const WJ = new RegExp(String.fromCharCode(0x2060), 'g'); // word joiners of a right-to-left page (src/bidi.js); not part of the draft's text
  // A narrow horizontal timeline shows its date and title inline (src/themes/base.css). They stay parts of their own, so a block key
  // does not change with the width of the window (#194).
  const OWN_BOX = '.am-timeline--h .am-tl-when, .am-timeline--h .am-tl-title';
  const inlineBox = new WeakMap();
  const isInline = (el) => {
    if (!inlineBox.has(el)) inlineBox.set(el, !el.matches(OWN_BOX) && getComputedStyle(el).display.startsWith('inline'));
    return inlineBox.get(el);
  };
  // The text of a block as the reader sees it: separate lines, cells and timeline parts are joined by a space (textContent would run
  // "2026" and "Ship" together), and the note chip is not part of it. A formula is one box and reads as the TeX the draft wrote
  // (src/runtime/math-text.js), not as the MathML tokens.
  const blockText = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = '';
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest('.am-mark-note')) continue;
      let box = formulaOf(node) ?? node.parentElement;
      while (box !== el && isInline(box)) box = box.parentElement;
      if (last && box !== last) text += ' ';
      text += nodeText(node).replace(WJ, '');
      last = box;
    }
    return text;
  };

  const panelOf = (el) => el.closest('.am-panel')?.id.replace(/^panel-/, '') ?? '';
  // Block keys, in page order. Built when first needed: a page nobody marked pays nothing.
  let keys = null;
  const keyMap = () => {
    if (!keys) {
      const blocks = [...document.querySelectorAll(BLOCK)];
      const ids = occurrenceKeys(blocks.map((el) => `${panelOf(el)}|${el.localName}|${fingerprint(blockText(el))}`));
      keys = new Map(blocks.map((el, i) => [el, ids[i]]));
    }
    return keys;
  };

  const load = () => {
    const restored = serve?.restored?.remark;
    if (Array.isArray(restored)) return restored.filter((m) => typeof m?.key === 'string' && KINDS.includes(m.kind));
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey));
      return Array.isArray(saved) ? saved.filter((m) => typeof m?.key === 'string' && KINDS.includes(m.kind)) : [];
    } catch {
      return [];
    }
  };
  // A mark whose block is gone from the page stays stored (it may return with `am patch`); it is neither painted nor sent.
  const marks = new Map(load().map((m) => [m.key, { key: m.key, kind: m.kind, note: String(m.note ?? '') }]));
  // Kind and note of a popover closed without Save, by block key, until the page reloads (see open below).
  const drafts = new Map();
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'am-btn am-btn--remark-clear';
  clearBtn.textContent = ui.clear;
  // Clear all drops saved marks and drafts, so it shows while either exists.
  const toClear = () => marks.size + drafts.size;
  const showClear = () => { clearBtn.hidden = toClear() === 0; };
  btn.insertAdjacentElement('afterend', clearBtn);
  let clearTimer = null;
  let clearArmed = false;
  const resetClear = () => {
    if (clearTimer !== null) clearTimeout(clearTimer);
    clearTimer = null;
    clearArmed = false;
    clearBtn.classList.remove('is-armed');
    clearBtn.textContent = ui.clear;
    showClear();
  };
  const armClear = () => {
    clearArmed = true;
    clearBtn.classList.add('is-armed');
    clearBtn.textContent = ui.clearConfirm.replace('{n}', toClear());
    clearTimer = setTimeout(resetClear, 4000);
  };
  clearBtn.addEventListener('click', () => {
    if (!clearArmed) {
      armClear();
      return;
    }
    for (const el of document.querySelectorAll('.am-mark')) unpaint(el);
    marks.clear();
    // A draft is a remark the reader has not saved yet; Clear all drops it too, so no block reopens with an old kind.
    drafts.clear();
    try {
      localStorage.removeItem(storeKey);
    } catch {
      // Storage may be off (private window, a sandboxed page); the in-memory marks still clear.
    }
    if (serve) saveSoon({ remark: [] });
    resetClear();
    document.dispatchEvent(new Event('am-remark-change'));
  });
  const save = () => {
    try {
      localStorage.setItem(storeKey, JSON.stringify([...marks.values()]));
    } catch {
      // Storage may be off (private window, a sandboxed page); marks then last until the page closes.
    }
    if (serve) saveSoon({ remark: [...marks.values()] });
    // The reply bar (reply.js) shows the number of marks.
    document.dispatchEvent(new Event('am-remark-change'));
    showClear();
  };

  const chip = (el, mark) => {
    const note = document.createElement(el.localName === 'table' ? 'caption' : 'span');
    note.className = 'am-mark-note';
    const kind = document.createElement('b');
    kind.textContent = ui.kinds[mark.kind];
    note.append(kind, mark.note ? ` ${mark.note}` : '');
    return note;
  };
  const clearChip = (el) => el.querySelector(':scope > .am-mark-note')?.remove();
  const paint = (el, mark) => {
    clearChip(el);
    el.classList.add('am-mark');
    el.dataset.kind = mark.kind;
    // Inside the block, so a list item stays a child of its list. A table takes it as its caption; a list item with a sub-list shows
    // it under its own text, before the sub-list.
    const sub = el.querySelector(':scope > ul, :scope > ol');
    if (el.localName === 'table') el.prepend(chip(el, mark));
    else if (sub) sub.before(chip(el, mark));
    else el.append(chip(el, mark));
  };
  const unpaint = (el) => {
    clearChip(el);
    el.classList.remove('am-mark');
    delete el.dataset.kind;
  };
  showClear();
  if (marks.size) for (const [el, key] of keyMap()) if (marks.has(key)) paint(el, marks.get(key));

  // The popover edits one block. Save stays off until a kind is picked, and a hint says so. 1–4 pick a kind from the keyboard and
  // move to the note; Ctrl / Cmd + Enter saves. A popover closed without Save keeps its kind and note as a draft for that block until the page reloads.
  const pop = document.createElement('div');
  pop.className = 'am-remark-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', ui.button);
  document.body.append(pop);
  let opener = null;
  let anchor = null;
  let keepDraft = null;
  const close = (restoreFocus) => {
    if (pop.hidden) return;
    keepDraft?.();
    keepDraft = null;
    pop.hidden = true;
    if (restoreFocus) (opener?.isConnected && opener !== document.body ? opener : btn).focus();
  };
  const place = () => {
    const rect = anchor.getBoundingClientRect();
    const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
    const x = rtl ? rect.right - pop.offsetWidth : rect.left;
    // Under the block; a block taller than the window gets the popover at the bottom of the window instead.
    const y = Math.min(rect.bottom + 6, window.innerHeight - pop.offsetHeight - 8);
    pop.style.left = `${window.scrollX + Math.min(Math.max(8, x), window.innerWidth - pop.offsetWidth - 8)}px`;
    pop.style.top = `${window.scrollY + Math.max(8, y)}px`;
  };
  const make = (tag, props) => Object.assign(document.createElement(tag), props);
  const open = (el) => {
    const key = keyMap().get(el);
    const mark = marks.get(key);
    const draft = drafts.get(key);
    let kind = draft?.kind ?? mark?.kind ?? '';
    opener = document.activeElement;
    anchor = el;

    const note = make('textarea', { rows: 2, placeholder: ui.hint, value: draft?.note ?? mark?.note ?? '' });
    note.setAttribute('aria-label', ui.hint);
    const keep = make('button', { type: 'button', className: 'am-btn', textContent: ui.save, disabled: !kind });
    const need = make('span', { className: 'am-remark-need', textContent: ui.need, hidden: Boolean(kind) });
    keepDraft = () => {
      if (kind || note.value.trim()) drafts.set(key, { kind, note: note.value });
      else drafts.delete(key);
      showClear();
    };
    const done = () => { drafts.delete(key); keepDraft = null; showClear(); };
    keep.addEventListener('click', () => {
      done();
      const saved = { key, kind, note: note.value.trim() };
      marks.set(key, saved);
      save();
      paint(el, saved);
      close(true);
    });
    const actions = make('div', { className: 'am-remark-actions' });
    actions.append(keep);
    if (mark) {
      const drop = make('button', { type: 'button', className: 'am-btn', textContent: ui.remove });
      drop.addEventListener('click', () => {
        done();
        marks.delete(key);
        save();
        unpaint(el);
        close(true);
      });
      actions.append(drop);
    }
    const choose = (k) => {
      kind = k;
      for (const other of kindBtns) other.setAttribute('aria-pressed', String(other.dataset.kind === k));
      keep.disabled = false;
      need.hidden = true;
    };
    const kindBtns = KINDS.map((k, i) => {
      const kb = make('button', { type: 'button', className: 'am-remark-kind', textContent: ui.kinds[k] });
      kb.dataset.kind = k;
      kb.dataset.n = i + 1;
      kb.setAttribute('aria-pressed', String(k === kind));
      kb.addEventListener('click', () => choose(k));
      return kb;
    });
    // Ctrl / Cmd + Enter presses Save (nothing while Save waits for a kind). A digit types into the note, so it picks a kind
    // only while the focus is outside the note.
    pop.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault();
        if (!keep.disabled) keep.click();
        return;
      }
      if (e.target === note || e.ctrlKey || e.metaKey || e.altKey || !/^[1-4]$/.test(e.key)) return;
      e.preventDefault();
      choose(KINDS[Number(e.key) - 1]);
      note.focus();
    };
    actions.append(need);
    pop.replaceChildren(make('div', { className: 'am-remark-kinds' }), note, actions);
    pop.firstChild.append(...kindBtns);
    pop.hidden = false;
    place();
    (kindBtns.find((b) => b.dataset.kind === kind) ?? kindBtns[0]).focus({ preventScroll: true });
  };

  // Picking works only while remark mode is on. A click on a marked block edits its mark, on a plain block starts one.
  // The block under the pointer gets an outline: the same blockAt decides what is outlined and what a click picks.
  let hover = null;
  const track = (e) => {
    const el = e.type === 'mouseout' && e.relatedTarget === null ? null : blockAt(e.target);
    if (el === hover) return;
    hover?.classList.remove('am-remark-hover');
    hover = el;
    hover?.classList.add('am-remark-hover');
  };
  const pick = (e) => {
    const el = blockAt(e.target);
    if (el) open(el);
  };
  // The keyboard picks too: while the mode is on, every block takes focus with Tab, and Enter or Space opens its popover. A block
  // that already had a tabindex keeps it; only the ones the mode added lose it again.
  const pickKey = (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.ctrlKey || e.metaKey || e.altKey || !e.target.hasAttribute?.('data-am-pick')) return;
    e.preventDefault();
    open(e.target);
  };
  const focusable = (on) => {
    if (!on && !keys) return; // the mode starts off: a page nobody marked builds no block keys
    for (const el of keyMap().keys()) {
      if (on && !el.hasAttribute('tabindex')) {
        el.tabIndex = 0;
        el.setAttribute('data-am-pick', '');
      } else if (!on && el.hasAttribute('data-am-pick')) {
        el.removeAttribute('tabindex');
        el.removeAttribute('data-am-pick');
      }
    }
  };
  const setMode = (on) => {
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', String(on));
    const toggle = on ? 'addEventListener' : 'removeEventListener';
    document.body[toggle]('click', pick);
    document.body[toggle]('mouseover', track);
    document.body[toggle]('mouseout', track);
    document.body[toggle]('keydown', pickKey);
    focusable(on);
    if (!on) {
      track({ type: 'mouseout', relatedTarget: null });
      close(false);
    }
  };
  btn.addEventListener('click', () => setMode(btn.getAttribute('aria-pressed') !== 'true'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close(true);
  });
  // A click outside the popover closes it; the same click may then start another mark.
  document.addEventListener('click', (e) => {
    if (!pop.hidden && !pop.contains(e.target)) close(false);
  }, true);
  setMode(false);

  // What the Reply button reads: the marked blocks that are on the page, in page order.
  window.__amRemarkData = () => {
    if (!marks.size) return [];
    const live = [];
    for (const [el, key] of keyMap()) {
      const mark = marks.get(key);
      if (mark) live.push({ panel: panelOf(el), quote: quote(blockText(el)), kind: mark.kind, note: mark.note });
    }
    return live;
  };
})();
})();
(() => {
// Pure planner for justified ("photo wall") rows on sheet pages. No DOM access.
//
// This file must stay inlinable into the page script: top-level declarations only, no imports, and the exports are
// `planLayout` and the constants the DOM adapter shares (STEP, MAX_SCALE, MIN_SCALE). The page build strips the `export ` keyword,
// and test/layout-plan.test.js checks that this still works.
//
// planLayout({ width, gap, cols, panels }) -> { rows: [{ columns: [{ panels: [index, ...], width }], height }] }
//
// Input (all lengths in px):
//   width   container width
//   gap     space between columns, and between two panels stacked in one column
//   cols    most columns in one row (the planner never uses more than MAX_COLUMNS, but spans stay shares of `cols`)
//   panels  one entry per panel, in reading order:
//     samples   [{ w, h }] panel height at sampled widths, ascending by w (heights between samples are interpolated)
//     minWidth  narrowest feasible width (clamped to `width`)
//     maxWidth  widest useful width; beyond it the panel only gains empty space (default: no limit)
//     natural   natural diagram width for a diagram-only panel (default: none)
//     pad       panel width not used by the diagram (padding and border; default 0)
//     span      the author's width hint in grid columns (default 1); span >= cols keeps the panel alone in its row
//
// Output: { rows, maxScale }. Rows are in reading order; a row is a list of columns (at most `cols`); a column holds one panel or two
// consecutive panels, stacked. For integer inputs the column widths plus the gaps between them equal `width`.
// Rows are chosen by dynamic programming over break points; widths by a search in STEP px steps. Cost per row:
//   H = tallest column; waste = sum((H - columnHeight) * columnWidth) + sum over diagrams wider than maxWidth of (w - maxWidth) * h
//   dev = sum(((w - preferred) / oneColumn)^2) + SCALE_WEIGHT * sum over diagrams of (ln(scale) / ln(MAX_SCALE))^2
//   cost = waste / 1000 + PREF_WEIGHT * dev * H
// Scale band: diagrams on one page stay at similar sizes. With the result's `maxScale` as the diagram size limit, a diagram is
// shown at scale min(maxScale, (width - pad) / natural). The planner tries a few bands [lo, lo * BAND_RATIO] (lo in BAND_LOS) and
// keeps the cheapest plan in which no diagram is narrower than scale lo and none is shown above the band's top, so the largest and
// smallest diagram scale on the page differ by at most BAND_RATIO. A panel wider than its diagram's top size keeps the diagram at
// that size, and the page script must set the diagram's max-width to natural * maxScale. The band starts no higher than the
// largest scale the page allows the least roomy diagram, so one wide diagram lowers the band for the others.
// If no band is feasible the plan is made without a band (maxScale = MAX_SCALE); if no plan fits (or the input is unusable) the
// result is a single column: one panel per row at the full width.

const STEP = 10;
const MAX_SCALE = 1.25;
const MIN_SCALE = 0.75; // the narrowest a diagram is shown, as a share of its natural width
const MAX_COLUMNS = 6; // rows with more columns are unreadable, and the search grows steeply with the column count
const BAND_RATIO = 1.25; // the largest and smallest diagram scale on a page differ by at most this
const BAND_LOS = [MIN_SCALE, 0.85, 0.95, 1]; // lower ends tried for the band; lo * BAND_RATIO is the upper end (1.25 means no upper limit)
const SCALE_WEIGHT = 3;
const PREF_WEIGHT = 0.15;

function heightAt(samples, w) {
  const i = samples.findIndex((s) => s.w >= w);
  if (i === -1) return samples[samples.length - 1].h;
  if (i === 0) return samples[0].h;
  const a = samples[i - 1];
  const b = samples[i];
  return a.h + ((b.h - a.h) * (w - a.w)) / (b.w - a.w);
}

// Every way to split `len` consecutive panels into columns of 1 or 2 panels, as lists of column sizes.
function splits(len) {
  if (len === 0) return [[]];
  return [1, 2].filter((k) => k <= len).flatMap((k) => splits(len - k).map((rest) => [k, ...rest]));
}

function singleColumn(width, panels) {
  return { rows: panels.map((_, i) => ({ columns: [{ panels: [i], width }], height: 0 })) };
}

function planLayout({ width, gap = 0, cols = 3, panels }) {
  const usable = Number.isFinite(width) && width > 0 && panels.every((p) => Array.isArray(p.samples) && p.samples.length > 0);
  if (!usable) return singleColumn(width, panels);

  // `cols` stays the unit of the author's spans; no row gets more than MAX_COLUMNS columns however large `cols` is.
  const maxColumns = Math.min(cols, MAX_COLUMNS);
  const oneColumn = Math.max(1, (width - gap * (cols - 1)) / cols);
  // Per-panel limits. With a band [lo, lo * BAND_RATIO], a diagram is no narrower than scale lo and shown at most at the top of the
  // band: a wider panel keeps it at that size and gains empty space, which the cost counts as waste.
  const prepare = (lo) => panels.map((p) => {
    const pad = p.pad ?? 0;
    const diagram = lo > 0 && p.natural > 0;
    const scaleCap = diagram ? Math.min(MAX_SCALE, lo * BAND_RATIO) : MAX_SCALE;
    return {
      ...p,
      minWidth: Math.min(width, Math.max(Math.ceil(p.minWidth || 0), diagram ? Math.ceil(p.natural * lo + pad) : 0)),
      maxWidth: Math.min(p.maxWidth ?? Infinity, diagram ? p.natural * scaleCap + pad : Infinity),
      scaleCap,
      pad,
      preferred: Math.min(width, (p.span ?? 1) * oneColumn + ((p.span ?? 1) - 1) * gap),
      alone: (p.span ?? 1) >= cols,
    };
  });
  let info = prepare(0);
  // Beyond its maxWidth a panel only gains empty space, so its height stops changing there (matters when a band lowers maxWidth).
  const heightOf = (p, w) => heightAt(p.samples, Math.min(w, p.maxWidth));
  const columnHeight = (col, w) => col.reduce((h, k) => h + heightOf(info[k], w), 0) + gap * (col.length - 1);

  function bestColumns(columns) {
    const avail = width - gap * (columns.length - 1);
    const mins = columns.map((c) => Math.max(...c.map((k) => info[k].minWidth)));
    const minsFrom = mins.map((_, n) => mins.slice(n).reduce((s, w) => s + w, 0));
    if (minsFrom[0] > avail) return null;
    let best = null;
    const evaluate = (ws) => {
      const hs = ws.map((w, n) => columnHeight(columns[n], w));
      const H = Math.max(...hs);
      let waste = 0;
      let dev = 0;
      ws.forEach((w, n) => {
        waste += (H - hs[n]) * w;
        for (const k of columns[n]) {
          const p = info[k];
          if (w > p.maxWidth) waste += (w - p.maxWidth) * heightOf(p, w);
          dev += ((w - p.preferred) / oneColumn) ** 2;
          if (p.natural > 0) {
            const scale = Math.min(p.scaleCap, Math.max(w - p.pad, 1) / p.natural);
            dev += SCALE_WEIGHT * (Math.log(scale) / Math.log(MAX_SCALE)) ** 2;
          }
        }
      });
      const cost = waste / 1000 + PREF_WEIGHT * dev * H;
      if (!best || cost < best.cost) best = { cost, ws, height: H, columns };
    };
    const choose = (n, used, ws) => {
      if (n === columns.length - 1) {
        const w = avail - used;
        if (w >= mins[n]) evaluate([...ws, w]);
        return;
      }
      for (let w = mins[n]; used + w + minsFrom[n + 1] <= avail; w += STEP) choose(n + 1, used + w, [...ws, w]);
    };
    choose(0, 0, []);
    return best;
  }

  // Best columns for one row of panels i..j.
  function bestRow(i, j) {
    if (j > i && info.slice(i, j + 1).some((p) => p.alone)) return null;
    let best = null;
    for (const split of splits(j - i + 1)) {
      if (split.length > maxColumns) continue;
      let next = i;
      const columns = split.map((size) => Array.from({ length: size }, () => next++));
      const r = bestColumns(columns);
      if (r && (!best || r.cost < best.cost)) best = r;
    }
    return best;
  }

  // Row breaks in reading order, for the band set up in `info`. A row holds at most 2 * maxColumns panels. Null if nothing fits.
  function solve() {
    const n = panels.length;
    const total = Array(n + 1).fill(Infinity);
    const from = Array(n + 1).fill(-1);
    const chosen = Array(n + 1).fill(null);
    total[0] = 0;
    for (let j = 1; j <= n; j++) {
      for (let i = Math.max(0, j - 2 * maxColumns); i < j; i++) {
        if (total[i] === Infinity) continue;
        const r = bestRow(i, j - 1);
        if (r && total[i] + r.cost < total[j]) {
          total[j] = total[i] + r.cost;
          from[j] = i;
          chosen[j] = r;
        }
      }
    }
    if (total[n] === Infinity) return null;
    const rows = [];
    for (let j = n; j > 0; j = from[j]) {
      const r = chosen[j];
      rows.unshift({ columns: r.columns.map((panelsInColumn, c) => ({ panels: panelsInColumn, width: r.ws[c] })), height: r.height });
    }
    return { rows, cost: total[n] };
  }

  let best = null;
  const diagrams = panels.filter((p) => p.natural > 0);
  if (diagrams.length > 1) {
    // No diagram can be shown larger than the page allows, so the band cannot start above the smallest of those limits.
    const reach = Math.min(...diagrams.map((p) => Math.min(MAX_SCALE, Math.max(width - (p.pad ?? 0), 1) / p.natural)));
    for (const lo of new Set([...BAND_LOS.filter((x) => x < reach), reach])) {
      info = prepare(lo);
      const r = solve();
      if (r && (!best || r.cost < best.cost)) best = { ...r, maxScale: Math.min(MAX_SCALE, lo * BAND_RATIO) };
    }
    info = prepare(0);
  }
  best ??= solve();
  return best ? { rows: best.rows, maxScale: best.maxScale ?? MAX_SCALE } : singleColumn(width, panels);
}

// DOM adapter for the sheet's justified ("photo wall") layout. Not a module: compose.js puts it after src/runtime/layout-plan.js
// (which defines planLayout and the shared STEP, MAX_SCALE, MIN_SCALE) inside one function scope of the page script.
//
// It measures every panel at sampled widths, asks planLayout for rows and column widths, and applies them with flexbox.
// The rendered HTML keeps the plain CSS grid: with JavaScript off, at the single-column breakpoint, or while printing, the grid is what
// shows (the planned widths belong to the screen width, so print never gets a mix of the two); after printing the layout comes back.

// A diagram is never drawn under MIN_SCALE of its natural width, the floor the planner keeps: below it the text is too small to read,
// so its figure scrolls sideways instead. This covers what the planner does not size: the plain grid, a phone, a one-panel page and a
// panel that holds more than the diagram. The svg width follows the reader's text size (page.js), so the floor follows am-scale;
// restore() puts it back after resetting the inline styles. Printing drops it (base.css).
const floorDiagrams = () => {
  for (const svg of document.querySelectorAll('.am-diagram:not(.am-lightbox-canvas) > svg')) {
    const width = Number(svg.getAttribute('width'));
    if (width > 0) svg.style.minWidth = `${Math.floor(width * MIN_SCALE)}px`;
  }
};
floorDiagrams();
addEventListener('am-scale', floorDiagrams);

const grid = document.querySelector('.am-grid');
const panels = grid ? [...grid.children].filter((el) => el.classList.contains('am-panel')) : [];

if (panels.length > 1) {
  const SINGLE_COLUMN = '(max-width: 760px)'; // the single-column breakpoint in src/themes/base.css
  const TWO_COLUMNS = '(max-width: 1100px)'; // below this the CSS grid has two columns
  const SAMPLE_STEP = 20; // width sampling step, px; the planner interpolates between samples
  // The width floors are text sizes (px at scale 1). They take the page scale on every pass, so a runtime change of --am-scale re-plans.
  const TEXT_MIN = 260; // text keeps at least about 16 CJK characters per line
  const TABLE_COL_MIN = 96; // per table column, px
  const TABLE_COL_COMFORT = 220; // a table column this wide reads three or four words per line
  const TABLE_WORD_MAX = 160; // a longer word (an id, a path) counts as this wide and may break inside its cell when room is short
  const KV_COL_MIN = 120; // per key-value column, px: a value of two short words stays on one line
  const DIAGRAM_MIN = 160;
  const RESIZE_DELAY = 150;
  const pageScale = () => {
    const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--am-scale'));
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  };
  const OVERFLOWING = '.am-table-wrap, .am-diagram, .am-annot-scroll, pre';

  // The first-row cells of each table carry the column widths fitTables() sets, so restore() resets them too.
  const tables = [...grid.querySelectorAll('.am-table-wrap > table')];
  const headCells = (table) => [...(table.rows[0]?.cells ?? [])];
  const original = new Map([grid, ...panels, ...grid.querySelectorAll('.am-diagram > svg'), ...tables.flatMap(headCells)].map((el) => [el, el.getAttribute('style')]));
  const restoreStyle = (el) => (original.get(el) === null ? el.removeAttribute('style') : el.setAttribute('style', original.get(el)));

  // Back to the plain grid markup and styles.
  const restore = () => {
    for (const box of grid.querySelectorAll(':scope > .am-col')) box.replaceWith(...box.children);
    for (const el of original.keys()) restoreStyle(el);
    for (const table of tables) table.classList.remove('am-table-fit');
    floorDiagrams();
  };

  // The author's width hint, rendered as data-span only when the author wrote one. The inline grid-column is the no-JavaScript fallback
  // and may hold spans the server added, so it is never read here.
  const spanHint = (el) => Number(el.dataset.span) || 1;
  const diagramOnly = (el) => {
    const body = el.querySelector(':scope > .am-panel-body');
    return body && body.children.length === 1 ? body.querySelector(':scope > .am-diagram > svg') : null;
  };
  const naturalWidth = (svg) => Number(svg.getAttribute('width')) || 0;

  // The width each column of a table reads well at: its natural width, but no wider than TABLE_COL_COMFORT unless its longest word
  // needs more. Below it the cells wrap one word per line, so a panel with a table is not planned narrower than the sum, and
  // fitTables() keeps each column at its share (the browser would otherwise give the room to the longest column).
  // A column's floor is its longest word, but no more than TABLE_WORD_MAX: a long id would otherwise hold its column at full width and
  // leave a prose column one word per line. fitTables() lets such a word break (am-table-fit) when the table is short of room.
  const columnWidths = new Map();
  function comfortableWidth(table, scale) {
    const saved = table.getAttribute('style');
    const columns = (width) => {
      table.style.width = width;
      return headCells(table).map((cell) => cell.getBoundingClientRect().width);
    };
    const most = columns('max-content');
    const unbroken = columns('min-content');
    const least = unbroken.map((w) => Math.min(w, TABLE_WORD_MAX * scale));
    if (saved === null) table.removeAttribute('style');
    else table.setAttribute('style', saved);
    // A max-content column comes out a fraction under its text in Chrome, enough to wrap the last word, so it gets one pixel more.
    const want = most.map((w, i) => Math.min(Math.ceil(w) + 1, Math.max(least[i], TABLE_COL_COMFORT * scale)));
    // unbroken: each column's longest word. A column the browser lays out is at least that wide, whatever its min-width, so
    // fitTables() turns am-table-fit on when the columns would not fit at those widths, even if the capped widths do.
    columnWidths.set(table, { least, want, unbroken });
    return want.reduce((sum, w) => sum + w, 0);
  }

  // After the layout: each column gets at least its comfortable width, scaled down toward its longest word when the panel came out
  // narrower than planned (a page narrower than the table), so a table scrolls sideways only when even its longest words do not fit.
  function fitTables() {
    for (const [table, { least, want, unbroken }] of columnWidths) {
      // Each width is rounded up to a whole pixel (a column a fraction too narrow wraps its last word), so keep a pixel per column spare.
      const room = table.parentElement.clientWidth - want.length;
      const low = least.reduce((s, w) => s + w, 0);
      const high = want.reduce((s, w) => s + w, 0);
      const k = high > room ? Math.max(0, (room - low) / (high - low || 1)) : 1;
      const widths = want.map((w, i) => Math.ceil(least[i] + (w - least[i]) * k));
      headCells(table).forEach((cell, i) => { cell.style.minWidth = `${widths[i]}px`; });
      // Without am-table-fit a column holds its longest word, so a long id can widen the table past the room the widths left.
      const whole = widths.reduce((s, w, i) => s + Math.max(w, unbroken[i]), 0);
      table.classList.toggle('am-table-fit', high > room || whole > room);
    }
  }

  // Height (and, for panels with tables or code, the narrowest width without sideways scrolling) at sampled widths.
  // Only one panel is displayed while it is measured, so each width change lays out that panel alone.
  function measure(width) {
    const scale = pageScale();
    grid.style.display = 'block';
    for (const el of panels) {
      el.style.display = 'none';
      el.style.boxSizing = 'border-box';
      for (const svg of el.querySelectorAll('.am-diagram > svg')) {
        svg.style.width = '100%';
        svg.style.maxWidth = `${naturalWidth(svg) * MAX_SCALE}px`;
      }
    }
    const info = panels.map((el) => {
      const svg = diagramOnly(el);
      const svgs = [...el.querySelectorAll('.am-diagram > svg')];
      const scrollers = el.querySelectorAll(OVERFLOWING);
      const tableCols = Math.max(0, ...[...el.querySelectorAll('table tr:first-child')].map((tr) => tr.children.length));
      el.style.display = '';
      el.style.width = `${width}px`;
      const pad = svg ? el.offsetWidth - svg.parentElement.clientWidth : 0;
      const natural = svg ? naturalWidth(svg) : 0;
      const shrunk = Math.max(0, ...svgs.map((s) => naturalWidth(s) * MIN_SCALE)) + (svg ? pad : 34);
      const tableFloors = [...el.querySelectorAll('.am-table-wrap > table')].map((t) => comfortableWidth(t, scale) + el.offsetWidth - t.parentElement.clientWidth);
      // A key-value grid gets the same care: the room a table gains must not squeeze a neighbouring grid to one word per line.
      const kvs = [...el.querySelectorAll('.am-kv')].map((kv) => (Number(kv.style.getPropertyValue('--kv-cols')) || 1) * KV_COL_MIN * scale + el.offsetWidth - kv.clientWidth);
      const floor = svg ? Math.max(DIAGRAM_MIN * scale, natural * MIN_SCALE + pad) : Math.max(TEXT_MIN * scale, shrunk, tableCols * TABLE_COL_MIN * scale + 34, ...tableFloors, ...kvs);
      const from = Math.min(width, Math.floor(floor / STEP) * STEP);
      const samples = [];
      let fits = null;
      for (let w = from; ; w += SAMPLE_STEP) {
        w = Math.min(w, width);
        el.style.width = `${w}px`;
        if (fits === null && !svg && scrollers.length && ![...scrollers].some((s) => s.scrollWidth > s.clientWidth + 1)) fits = w;
        samples.push({ w, h: el.offsetHeight });
        if (w === width) break;
      }
      el.style.display = 'none';
      return {
        samples,
        minWidth: svg ? floor : Math.max(floor, fits ?? (scrollers.length ? width : 0)),
        maxWidth: svg ? natural * MAX_SCALE + pad : Infinity,
        natural,
        pad,
        span: spanHint(el),
      };
    });
    for (const el of panels) {
      el.style.display = '';
      el.style.width = '';
    }
    return info;
  }

  // Each column gets a fixed width. A row adds up to the full width, so flex-wrap breaks rows by itself.
  // Stacked panels go into a column wrapper whose last panel absorbs the extra height.
  function apply(plan, gap) {
    grid.style.display = 'flex';
    grid.style.flexWrap = 'wrap';
    grid.style.alignItems = 'stretch';
    grid.style.gap = `${gap}px`;
    for (const el of panels) {
      el.style.gridColumn = '';
      el.style.gridRow = '';
      el.style.flex = '0 0 auto';
    }
    for (const row of plan.rows) {
      for (const col of row.columns) {
        const width = `${col.width}px`;
        if (col.panels.length === 1) {
          panels[col.panels[0]].style.width = width;
          continue;
        }
        const box = document.createElement('div');
        box.className = 'am-col';
        box.style.cssText = `width:${width};flex:0 0 auto;display:flex;flex-direction:column;gap:${gap}px`;
        panels[col.panels[0]].before(box);
        for (const k of col.panels) {
          panels[k].style.width = '';
          box.append(panels[k]);
        }
        panels[col.panels[col.panels.length - 1]].style.flex = '1 1 auto';
      }
    }
  }

  // Diagram-only panels show their diagram at most at the top of the page's scale band; a wider panel gains empty space instead.
  function capDiagrams(maxScale) {
    for (const el of panels) {
      const svg = diagramOnly(el);
      if (svg) svg.style.maxWidth = `${naturalWidth(svg) * maxScale}px`;
    }
  }

  const containerWidth = () => Math.floor(grid.getBoundingClientRect().width);

  function justify() {
    if (printing || printQuery.matches) return;
    try {
      // A vertical scrollbar can appear or vanish once the rows change height; plan again if the width moved.
      // A later pass plans for the width the previous layout left, not the grid's: restoring the grid first would bring back the
      // grid's scrollbar, so a page whose grid scrolls and whose rows do not (or the reverse) would never settle.
      let planned = -1;
      let laidOut = NaN;
      for (let pass = 0; pass < 3 && planned !== laidOut; pass++) {
        restore();
        if (matchMedia(SINGLE_COLUMN).matches) return;
        planned = pass === 0 ? containerWidth() : laidOut;
        const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
        const cols = Math.max(1, Number(getComputedStyle(grid).getPropertyValue('--cols')) || 3);
        const plan = planLayout({ width: planned, gap, cols: matchMedia(TWO_COLUMNS).matches ? Math.min(cols, 2) : cols, panels: measure(planned) });
        apply(plan, gap);
        capDiagrams(plan.maxScale);
        fitTables();
        laidOut = containerWidth();
      }
      // The width never settled: columns planned for another width would overflow or leave gaps, so show the plain grid.
      if (planned !== laidOut) restore();
    } catch {
      restore();
    }
  }

  // Printing: back to the plain grid (spans and all), and the layout again afterwards. Browsers disagree on which of the
  // `beforeprint` event and the print media query change fires first, or at all, so listen to both; both are idempotent.
  // While `printing` is set (beforeprint to afterprint) justify() does nothing, so a late resize cannot bring flex widths into the print layout.
  let printing = false;
  const printQuery = matchMedia('print');
  let timer = 0;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(justify, RESIZE_DELAY);
  };
  const toPrint = () => {
    clearTimeout(timer);
    restore();
  };
  justify();
  addEventListener('resize', later);
  let widthFrame = 0;
  addEventListener('am-reader-width', () => {
    if (widthFrame) return;
    clearTimeout(timer);
    widthFrame = requestAnimationFrame(() => {
      widthFrame = 0;
      justify();
    });
  });
  // A reader's text size changes every panel's text widths and heights, so the sheet is planned again like a resize.
  addEventListener('am-scale', later);
  addEventListener('beforeprint', () => {
    printing = true;
    toPrint();
  });
  addEventListener('afterprint', () => {
    printing = false;
    later();
  });
  printQuery.addEventListener('change', (e) => (e.matches ? toPrint() : later()));
  // Late changes to panel heights: web fonts arriving, and images inside the grid finishing their load (load does not bubble, so capture it).
  // Only images: a <style> or <iframe> fires load again each time the layout moves its panel into or out of a column, which would loop.
  document.fonts?.ready.then(later);
  grid.addEventListener('load', (e) => {
    if (e.target instanceof HTMLImageElement || e.target instanceof SVGImageElement) later();
  }, true);
  // Switching theme changes paddings and fonts, hence panel heights.
  document.querySelector('[data-am="theme"]')?.addEventListener('click', later);
}
})();
// The outline rail of a doc page (src/templates/doc.js): the markup already works without a script, <details> opens the list and the
// links jump. This adds the hover dwell, the open direction, the keys, the tap outside and the marking of the current section.
(() => {
  const nav = document.querySelector('nav.am-toc');
  const box = nav && nav.querySelector('details.am-outline');
  if (!box) return;
  const sum = box.querySelector('summary');
  const links = Array.from(box.querySelectorAll('.am-outline-list a'));
  const ticks = Array.from(box.querySelectorAll('.am-tick'));
  const LIST_W = 240; // keep in step with .am-outline-list in src/themes/base.css
  const EDGE = 10; // the 6px gap to the rail plus a margin to the viewport edge
  let current = '';
  let byHover = false;
  let dwell = 0;
  let leave = 0;

  // Open away from the body when the room outside the rail fits the list; otherwise over the body. Never past the viewport.
  const place = () => {
    const r = sum.getBoundingClientRect();
    const right = r.left + r.width / 2 > innerWidth / 2;
    const room = right ? innerWidth - r.right : r.left;
    nav.dataset.flow = room >= Math.min(LIST_W, innerWidth - 48) + EDGE ? 'out' : 'in';
  };
  const setOpen = (open) => {
    if (open) place();
    box.open = open;
    if (!open) byHover = false;
  };
  const peek = (tick) => ticks.forEach((t) => t.classList.toggle('is-peek', t === tick));
  const currentLink = () => links.find((a) => a.getAttribute('aria-current') === 'true') || links[0];

  const mark = (id) => {
    current = id;
    ticks.forEach((t) => t.classList.toggle('is-current', t.dataset.id === id));
    links.forEach((a) => {
      if (a.getAttribute('href') === `#panel-${id}`) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  };
  const sections = ticks.map((t) => document.getElementById(`panel-${t.dataset.id}`)).filter(Boolean);
  if (sections.length) mark(sections[0].id.slice(6));
  if (sections.length && 'IntersectionObserver' in window) {
    // A thin band a third of the way down the viewport: the section across it is the one being read.
    const seen = new Set();
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target)));
      const hit = sections.filter((s) => seen.has(s)).pop();
      if (hit && hit.id.slice(6) !== current) mark(hit.id.slice(6));
    }, { rootMargin: '-30% 0px -65% 0px' });
    sections.forEach((s) => io.observe(s));
  }

  place();
  addEventListener('resize', place);

  // Mouse: dwelling on the rail opens the list, leaving it closes a list opened that way. A tap or click opens it for good.
  box.addEventListener('pointerenter', (e) => {
    clearTimeout(leave);
    if (e.pointerType !== 'mouse' || box.open) return;
    dwell = setTimeout(() => { setOpen(true); byHover = true; }, 300);
  });
  box.addEventListener('pointerleave', () => {
    clearTimeout(dwell);
    // A link the keyboard moved into keeps the list open; focusout closes it once the focus leaves the nav.
    if (byHover) leave = setTimeout(() => { if (!nav.contains(document.activeElement)) setOpen(false); }, 250);
  });
  sum.addEventListener('click', (e) => {
    clearTimeout(dwell);
    if (box.open && byHover) { e.preventDefault(); byHover = false; return; }
    place();
  });
  box.addEventListener('toggle', () => { if (box.open) peek(null); });

  // Keyboard: the summary opens with Enter or Space (native); arrows move through the links; Esc closes and returns to the rail.
  sum.addEventListener('focus', () => {
    if (sum.matches(':focus-visible')) peek(ticks.find((t) => t.dataset.id === current));
  });
  sum.addEventListener('blur', () => peek(null));
  nav.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && box.open) {
      e.preventDefault();
      setOpen(false);
      sum.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const at = links.indexOf(document.activeElement);
    if (at < 0 && e.target !== sum) return;
    e.preventDefault();
    if (!box.open) setOpen(true);
    let next;
    if (e.key === 'Home') next = links[0];
    else if (e.key === 'End') next = links[links.length - 1];
    else if (at < 0) next = e.key === 'ArrowDown' ? currentLink() : links[links.length - 1];
    else next = links[Math.min(links.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    next.focus();
  });
  nav.addEventListener('focusout', (e) => {
    if (box.open && e.relatedTarget && !nav.contains(e.relatedTarget)) setOpen(false);
  });

  // Choosing a section or tapping outside closes the list.
  links.forEach((a) => a.addEventListener('click', () => setOpen(false)));
  document.addEventListener('pointerdown', (e) => { if (box.open && !nav.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box.open && !nav.contains(e.target)) setOpen(false); });
})();

// The toolbar's Export menu: Copy as image, Download PNG and Save as PDF. The menu is a native popover that src/render.js writes next to
// the toolbar (a click on the button, Esc and a click outside open and close it with no script); this script shows the button, moves
// focus with the arrow keys, says why an item cannot run, and does the work. A browser without popovers gets the same menu from a class
// toggle instead of losing it.
//
// Copy and Download share one rasterizer. An item that cannot run is marked aria-disabled and carries the reason as its muted second
// line (also its accessible description), never as the toolbar button's text: no rasterizer disables both; a preview frame whose feature
// policy forbids clipboard-write, or a missing async Clipboard API / secure context, disables only Copy. Chromium and Firefox (as of
// version 160) can rasterize the page; Safari and unknown browsers keep both items but carry a note that the effect is not guaranteed.
// A refused copy reports a failure and never falls back to downloading. Save as PDF is the browser's print dialog and always works
// (the page's print CSS hides the toolbar and the menu).
//
// Pipeline: clone the page body → inline every computed style (CSS variables are resolved there, so a clone keeps theme colours and
// sizes) and the ::before / ::after decorations → wrap it in an SVG foreignObject → draw that image on a canvas → toBlob('image/png')
// → navigator.clipboard.write(new ClipboardItem(...)), passing the blob as a promise so the write keeps the user's click activation,
// or a download through <a download>.
(() => {
  const XHTML = 'http://www.w3.org/1999/xhtml';
  const SVG = 'http://www.w3.org/2000/svg';
  const MAX_DIM = 16384;        // Chrome refuses a canvas wider or taller than this
  const MAX_AREA = 268435456;   // and one with more pixels than this (16384 * 16384)

  const btn = document.querySelector('[data-am="export"]');
  const menu = document.getElementById('am-export');
  if (!btn || !menu) return;
  const main = document.querySelector('main.am-sheet, main.am-doc');
  if (!main) return;
  const items = [...menu.querySelectorAll('[data-export]')];
  const item = (kind) => menu.querySelector(`[data-export="${kind}"]`);
  const [copyItem, downloadItem, pdfItem] = ['copy', 'download', 'pdf'].map(item);
  const note = (el) => document.getElementById(el.getAttribute('aria-describedby'));
  const text = menu.dataset;

  const canRasterize = typeof XMLSerializer !== 'undefined' && typeof document.createElement('canvas').getContext === 'function';
  const canCopy = window.isSecureContext && typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function';
  // Chromium (including an embedded Chromium without navigator.userAgentData, whose UA still names Chrome/) and Firefox can rasterize
  // the page. Safari and unknown browsers are not rejected outright: their items stay usable but carry a note that the effect is not
  // guaranteed.
  const brands = navigator.userAgentData?.brands;
  const chromium = brands ? brands.some((b) => /Chromium/.test(b.brand)) : /\bChrome\//.test(navigator.userAgent);
  const gecko = /\bFirefox\//.test(navigator.userAgent);
  const native = Object.hasOwn(HTMLElement.prototype, 'popover') && typeof menu.showPopover === 'function';
  btn.hidden = false;

  const idle = btn.textContent;
  // The button keeps its name ("Export") while its text shows progress, so a screen reader hears each result through a hidden live
  // region beside it. aria-live, not
  // role="status": the live-update notice owns role="status" (src/runtime/page.js), and the two must stay apart.
  const status = document.createElement('span');
  status.setAttribute('aria-live', 'polite');
  status.dataset.am = 'export-status';
  status.className = 'am-visually-hidden';
  btn.after(status);
  btn.setAttribute('aria-label', idle);
  // Short feedback on the button itself, restored after a moment; the live region carries the same words.
  const say = (message, restore) => {
    btn.textContent = message;
    status.textContent = message;
    clearTimeout(say.timer);
    if (restore) say.timer = setTimeout(() => { btn.textContent = idle; }, 1800);
  };

  // An item that can never run here (aria-disabled, reason as its second line), in the order of the conditions the page can act on.
  const unavailable = new Map();
  if (!canRasterize) {
    unavailable.set(copyItem, text.unavailableBrowser);
    unavailable.set(downloadItem, text.unavailableBrowser);
  } else {
    if (document.featurePolicy && document.featurePolicy.allowsFeature('clipboard-write') === false) unavailable.set(copyItem, text.unavailablePolicy);
    else if (!canCopy) unavailable.set(copyItem, text.unavailableClipboard);
    // Safari and unknown browsers can draw the page often enough to keep the items, but the result is not guaranteed.
    if (!chromium && !gecko) for (const el of [copyItem, downloadItem]) if (!unavailable.has(el)) note(el).textContent = text.unverifiedEffect;
  }
  for (const [el, reason] of unavailable) note(el).textContent = reason;

  // A running export blocks the next copy or download (a second full-page rasterization beside the first); Save as PDF stays free.
  let busy = false;
  const sync = () => {
    for (const el of items) {
      const off = unavailable.has(el) || (busy && el !== pdfItem);
      if (off) el.setAttribute('aria-disabled', 'true');
      else el.removeAttribute('aria-disabled');
    }
    if (busy) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
  };
  sync();

  // A stylesheet of only the local font declarations, so a font a theme embeds still draws inside the SVG.
  const fontFaceCss = () => {
    let css = '';
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; } // a cross-origin sheet has no readable rules; pages never carry one
      for (const rule of rules) {
        if (rule.type === 5 /* CSSRule.FONT_FACE_RULE */) css += `${rule.cssText}\n`;
      }
    }
    return css;
  };

  // Copy every computed declaration of src onto dst. The clone then needs no page stylesheet: var() is already resolved.
  const inlineStyle = (src, dst) => {
    const cs = getComputedStyle(src);
    let css = '';
    for (let i = 0; i < cs.length; i++) {
      const name = cs[i];
      const value = cs.getPropertyValue(name);
      if (value) css += `${name}:${value};`;
    }
    dst.style.cssText = css;
  };

  // A ::before / ::after box exists only while the rule applies, so copy its computed declarations into a rule of its own. Each element
  // that has one gets a data-cp marker; the marker keeps the rule from touching any other node in the picture.
  let cpSeq = 0;
  const pseudoRule = (src, dst, pseudo) => {
    // The header's spacer keeps text clear of the toolbar (base.css); a picture has no toolbar, so it has no spacer.
    if (pseudo === '::before' && src.classList.contains('am-head')) return '';
    const cs = getComputedStyle(src, pseudo);
    const content = cs.getPropertyValue('content');
    if (!content || content === 'none' || content === 'normal') return '';
    let css = '';
    for (let i = 0; i < cs.length; i++) {
      const name = cs[i];
      const value = cs.getPropertyValue(name);
      if (value) css += `${name}:${value};`;
    }
    if (!css) return '';
    const mark = dst.getAttribute('data-cp') ?? String(++cpSeq);
    dst.setAttribute('data-cp', mark);
    return `[data-cp="${mark}"]${pseudo}{${css}}\n`;
  };

  // The page's chrome means nothing in a picture: remove the controls and the navigational rail from the clone; a runtime-made control opts out with data-export-skip.
  const CHROME = '.am-width-handle, .am-code-copy, .am-diagram-expand, .am-table-controls, [class*="delta-switch"], .am-toc, .am-remark-hover, .am-mark-note, .am-comment-btn, .am-comment, [data-export-skip]';

  function buildSvg(width, height) {
    const clone = main.cloneNode(true);
    // The clone has the same node order as the original, so one index walks both trees.
    const srcNodes = [main, ...main.querySelectorAll('*')];
    const dstNodes = [clone, ...clone.querySelectorAll('*')];
    for (let i = 0; i < srcNodes.length; i++) {
      inlineStyle(srcNodes[i], dstNodes[i]);
    }
    let pseudoCss = '';
    for (let i = 0; i < srcNodes.length; i++) {
      pseudoCss += pseudoRule(srcNodes[i], dstNodes[i], '::before');
      pseudoCss += pseudoRule(srcNodes[i], dstNodes[i], '::after');
    }
    for (const node of clone.querySelectorAll(CHROME)) node.remove();
    // A rasterized image is a static snapshot, not a scrollable viewport. Inlined computed styles turn auto heights
    // into fixed fractional heights on scrolling containers (.am-table-wrap, .am-diagram, .am-annot-scroll, .am-math-block, pre),
    // and subpixel rounding inside the foreignObject can trigger unwanted scrollbars. Reset unconstrained containers to visible and auto.
    // For containers with an author-specified finite max-height, keep inlined height and max-height, and hide overflow.
    for (const scroller of clone.querySelectorAll('.am-table-wrap, .am-diagram, .am-annot-scroll, .am-math-block, pre')) {
      const maxH = parseFloat(scroller.style.maxHeight || scroller.style.getPropertyValue('max-height'));
      if (Number.isFinite(maxH) && maxH >= 0) {
        scroller.style.setProperty('overflow', 'hidden', 'important');
      } else {
        scroller.style.setProperty('overflow', 'visible', 'important');
        scroller.style.setProperty('height', 'auto', 'important');
        scroller.style.setProperty('max-height', 'none', 'important');
      }
    }
    clone.style.margin = '0';
    clone.style.width = `${width}px`;
    clone.style.maxWidth = 'none';

    const wrap = document.createElementNS(XHTML, 'div');
    wrap.setAttribute('xmlns', XHTML);
    const body = getComputedStyle(document.body);
    wrap.style.cssText = `width:${width}px;height:${height}px;margin:0;padding:0;box-sizing:border-box;color:${body.color};font-family:${body.fontFamily};font-size:${body.fontSize};line-height:${body.lineHeight};background-color:${body.backgroundColor};background-image:${body.backgroundImage};`;

    const style = document.createElementNS(XHTML, 'style');
    style.textContent = `${fontFaceCss()}\n${pseudoCss}`;
    wrap.append(style, clone);

    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('xmlns', SVG);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const foreign = document.createElementNS(SVG, 'foreignObject');
    foreign.setAttribute('x', '0');
    foreign.setAttribute('y', '0');
    foreign.setAttribute('width', String(width));
    foreign.setAttribute('height', String(height));
    foreign.append(wrap);
    svg.append(foreign);
    return new XMLSerializer().serializeToString(svg);
  }

  // A canvas may not exceed the browser's dimension or area limit: shrink the pixels rather than fail on a long page. No lower bound:
  // one would let a very long page exceed the limits again.
  const pixelScale = (width, height) => {
    const wanted = Math.min(2, window.devicePixelRatio || 1);
    return Math.min(wanted, MAX_DIM / width, MAX_DIM / height, Math.sqrt(MAX_AREA / (width * height)));
  };

  async function rasterize() {
    await document.fonts?.ready;
    const { scrollX: left, scrollY: top } = window;
    // A steps block that is live on screen shows its static look in a picture, not the reader's selection (src/export.js does the same
    // for image export); the page goes live again right after.
    const live = [...document.querySelectorAll('.am-steps--live')];
    for (const el of live) el.classList.remove('am-steps--live');
    // The comment boxes and buttons are print chrome too. Hidden on the live page while the picture is measured and cloned, they leave
    // no blank space: the inlined computed heights then match a page with no box open.
    const hideComments = document.createElement('style');
    hideComments.textContent = '.am-comment-btn, .am-comment, .am-width-handle { display: none !important; }';
    document.head.append(hideComments);
    let width;
    let height;
    let svg;
    const readerWidth = main.style.getPropertyValue('--am-reader-width');
    const fullWidth = main.hasAttribute('data-am-width-full');
    const settle = async () => {
      let previous = '', stable = 0;
      for (let frame = 0; frame < 60; frame++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const rect = main.getBoundingClientRect();
        const current = `${rect.width}:${rect.height}:${main.scrollWidth}:${main.scrollHeight}`;
        stable = current === previous ? stable + 1 : 0;
        if (stable >= 3) return;
        previous = current;
      }
      throw new Error('page layout did not settle for image export');
    };
    try {
      if (readerWidth || fullWidth) {
        main.style.removeProperty('--am-reader-width');
        main.removeAttribute('data-am-width-full');
        dispatchEvent(new Event('am-reader-width'));
        await settle();
      }
      const rect = main.getBoundingClientRect();
      width = Math.max(1, Math.ceil(Math.max(rect.width, main.scrollWidth)));
      height = Math.max(1, Math.ceil(Math.max(rect.height, main.scrollHeight)));
      svg = buildSvg(width, height);
    } finally {
      hideComments.remove();
      for (const el of live) el.classList.add('am-steps--live');
      if (readerWidth || fullWidth) {
        if (readerWidth) main.style.setProperty('--am-reader-width', readerWidth);
        main.toggleAttribute('data-am-width-full', fullWidth);
        dispatchEvent(new Event('am-reader-width'));
        await settle();
      }
      window.scrollTo({ left, top, behavior: 'instant' });
    }
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const image = new Image();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('the browser cannot draw the page as an SVG image'));
      image.src = url;
    });
    const scale = pixelScale(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('the browser could not encode the image');
    return blob;
  }

  // The PNG is saved under the page title (letters and digits of any script, joined by dashes).
  const fileName = () => {
    const slug = (document.title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40).replace(/^-+|-+$/g, '');
    return `${slug || 'page'}.png`;
  };
  const download = (blob) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName();
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
  };

  // Start rasterizing, then hand the pending blob to ClipboardItem and write within the same click task so the browser keeps the
  // user's activation. Awaiting the raster first would spend it, and the write would be rejected. The write can be refused at once
  // while the page is still being drawn; wait for both to settle, so a retry cannot start a second rasterization beside the first.
  const copy = async () => {
    const blobPromise = rasterize();
    const written = (async () => {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
    })();
    const [write] = await Promise.allSettled([written, blobPromise]);
    if (write.status === 'rejected') throw write.reason;
  };
  const save = async () => { download(await rasterize()); };

  async function run(work, done) {
    busy = true;
    sync();
    say(text.working, false);
    try {
      await work();
      say(done, true);
    } catch (e) {
      console.error('[am] export failed', e);
      say(text.failed, true);
    } finally {
      busy = false;
      sync();
    }
  }

  // The menu. Native: the popover opens and closes itself and tells us through toggle events. Fallback: the same menu toggled by a
  // class, with Esc and a click outside handled here.
  const isOpen = () => (native ? menu.matches(':popover-open') : menu.classList.contains('is-open'));
  // Under the button, aligned to its inline-end edge, and inside the viewport (the toolbar scrolls sideways on a phone, so the button
  // can sit near an edge). On a short viewport the menu is cut to the space below the button and scrolls, so every item stays reachable.
  const place = () => {
    const r = btn.getBoundingClientRect();
    // clientWidth, not 100vw: the viewport width in CSS includes a classic scrollbar, so a menu sized from it can stick out.
    const room = document.documentElement.clientWidth - 16;
    menu.style.maxWidth = `${room}px`;
    menu.style.minWidth = `${Math.min(200, room)}px`;
    const width = menu.offsetWidth;
    const rtl = getComputedStyle(btn).direction === 'rtl';
    const left = Math.max(8, Math.min(rtl ? r.left : r.right - width, document.documentElement.clientWidth - 8 - width));
    const top = r.bottom + 6;
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
    menu.style.maxHeight = `${Math.max(48, document.documentElement.clientHeight - 8 - top)}px`;
  };
  const firstEnabled = () => items.find((el) => el.getAttribute('aria-disabled') !== 'true');
  const opened = () => {
    btn.setAttribute('aria-expanded', 'true');
    place();
    menu.style.visibility = '';
    firstEnabled()?.focus();
  };
  const closed = (restoreFocus) => {
    btn.setAttribute('aria-expanded', 'false');
    if (restoreFocus || menu.contains(document.activeElement)) btn.focus();
  };
  const close = (restoreFocus = true) => {
    if (!isOpen()) return;
    if (native) menu.hidePopover();
    else { menu.classList.remove('is-open'); closed(restoreFocus); }
  };

  if (native) {
    // Place the box before it is first drawn, so it never flashes in the wrong spot.
    menu.addEventListener('beforetoggle', (e) => {
      btn.setAttribute('aria-expanded', String(e.newState === 'open'));
      if (e.newState === 'open') menu.style.visibility = 'hidden';
    });
    menu.addEventListener('toggle', (e) => { if (e.newState === 'open') opened(); else closed(false); });
  } else {
    // No popover: the browser must not half-handle the attributes, and the button toggles the class itself.
    menu.removeAttribute('popover');
    btn.removeAttribute('popovertarget');
    btn.addEventListener('click', () => {
      if (isOpen()) close();
      else { menu.classList.add('is-open'); opened(); }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.preventDefault(); close(); } });
    document.addEventListener('pointerdown', (e) => { if (isOpen() && !menu.contains(e.target) && !btn.contains(e.target)) close(false); });
  }
  window.addEventListener('resize', () => { if (isOpen()) place(); });

  menu.addEventListener('keydown', (e) => {
    const at = items.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      items[(to + items.length) % items.length].focus();
    } else if (e.key === 'Tab') {
      close(true); // focus goes back to the button and Tab then moves on from there
    }
  });

  menu.addEventListener('click', (e) => {
    const el = e.target.closest('[data-export]');
    if (!el || el.getAttribute('aria-disabled') === 'true') return;
    close();
    if (el === pdfItem) window.print();
    else if (el === copyItem) run(copy, text.copied);
    else run(save, text.saved);
  });
})();
})();
