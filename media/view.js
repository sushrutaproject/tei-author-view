// TEI Author View — webview side.
// Builds a styled DOM from the XML tree sent by the extension, lets the user
// edit text (never tags), and reports each edit as a small raw-text change.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const docEl = $('xa-doc'), pathEl = $('xa-path'), pop = $('xa-pop'), hl = $('xa-hl'), msgEl = $('xa-msg');
  const ZW = '​';
  const FOREIGN = new Set(['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML']);

  // segment state: raw text, its text node, start/end offsets in the source
  let segs = [];      // {raw, node, s, e, sc, ph}
  let els = [];       // {el, name, s, e}
  let showPopup = true;
  let composing = null;
  // Where our last edit left the caret. The browser cannot show a caret after
  // a collapsed (e.g. trailing) space and moves it back; we remember the truth.
  let logical = null;

  // ---------- entities (same rules as src/xmltree.ts) ----------
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  function decode(raw) {
    const map = []; let text = ''; let i = 0;
    while (i < raw.length) {
      if (raw[i] === '&') {
        const semi = raw.indexOf(';', i);
        if (semi > i && semi - i < 12) {
          const ent = raw.slice(i + 1, semi); let ch;
          if (ent[0] === '#') {
            const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
            if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) ch = String.fromCodePoint(cp);
          } else ch = NAMED[ent];
          if (ch !== undefined) { for (let k = 0; k < ch.length; k++) map.push(i); text += ch; i = semi + 1; continue; }
        }
      }
      map.push(i); text += raw[i++];
    }
    map.push(raw.length);
    return { text, map };
  }
  const escapeText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // ---------- building the DOM ----------
  function build(w, parent, scope, lone) {
    switch (w[0]) {
      case 0: {
        const [, name, attrs, children, index] = w;
        // namespaces in scope
        let sc = scope;
        for (const [a, v] of attrs) {
          if (a === 'xmlns' || a.startsWith('xmlns:')) { if (sc === scope) sc = Object.assign({}, scope); sc[a === 'xmlns' ? '' : a.slice(6)] = v; }
        }
        const c = name.indexOf(':');
        const local = c < 0 ? name : name.slice(c + 1);
        let ns = sc[c < 0 ? '' : name.slice(0, c)] || null;
        if (ns && FOREIGN.has(ns)) ns = 'urn:x-tei-author:' + ns; // never create live HTML/SVG
        let el;
        try { el = document.createElementNS(ns, local); } catch { el = document.createElementNS(null, 'x-bad-name'); }
        for (const [a, v] of attrs) { if (a.startsWith('xmlns')) continue; try { el.setAttribute(a, v); } catch { /* odd name */ } }
        el.setAttribute('data-xa-n', name);
        el.__xa = index;
        els[index] = { el, name };
        // a lone text run (or the slot of <l/>) is shown as a box you can type into
        const lone = children.length === 1 && children[0][0] === 1;
        for (const ch of children) build(ch, el, sc, lone);
        parent.appendChild(el);
        break;
      }
      case 1: {
        const seg = segs[w[1]];
        const d = decode(seg.raw).text;
        seg.slot = !!lone || seg.sc;
        const node = document.createTextNode(d || (seg.slot ? ZW : ''));
        node.__seg = w[1];
        seg.node = node; seg.ph = !d && seg.slot;
        if (seg.ph) {
          const span = document.createElement('span');
          span.className = 'xa-ph';
          span.appendChild(node);
          parent.appendChild(span);
        } else parent.appendChild(node);
        break;
      }
      case 2: {
        const span = document.createElement('span');
        span.className = 'xa-comment'; span.contentEditable = 'false';
        span.textContent = w[1].trim();
        parent.appendChild(span);
        break;
      }
      case 3: {
        const span = document.createElement('span');
        span.className = 'xa-cdata'; span.contentEditable = 'false';
        span.textContent = w[1];
        parent.appendChild(span);
        break;
      }
    }
  }

  function render(m) {
    const keep = m.caret === undefined ? caretSeg() : null;
    const top = document.scrollingElement.scrollTop;
    segs = m.raws.map((raw, i) => ({ raw, node: null, s: m.segS[i], e: m.segE[i], sc: m.sc[i], ph: false, slot: false }));
    els = [];
    logical = null;
    observer.disconnect();
    docEl.textContent = '';
    if (m.tree) build(m.tree, docEl, { xml: 'http://www.w3.org/XML/1998/namespace' });
    else docEl.textContent = '(no XML root element)';
    for (let i = 0; i < els.length; i++) { els[i].s = m.elS[i]; els[i].e = m.elE[i]; }
    numberNotes();
    document.scrollingElement.scrollTop = top;
    if (m.caret !== undefined) placeCaretAtRaw(m.caret);
    else if (keep && segs[keep.seg]) placeCaret(keep.seg, Math.min(keep.off, segs[keep.seg].node.data.length));
    observer.observe(docEl, { childList: true, characterData: true, subtree: true });
    hideHighlight();
  }

  // footnotes written by TEI Scholar: <anchor xml:id="X"/> … <note target="#X">
  function numberNotes() {
    const notes = new Map();
    for (const e of els) {
      if (!e || e.el.localName !== 'note') continue;
      const t = (e.el.getAttribute('target') || '').split(/\s+/)[0];
      if (t.startsWith('#')) notes.set(t.slice(1), e.el);
    }
    let n = 0;
    for (const e of els) {
      if (!e || e.el.localName !== 'anchor') continue;
      const id = e.el.getAttribute('xml:id');
      const note = id && notes.get(id);
      if (!note) continue;
      n++;
      e.el.setAttribute('data-xa-fn', String(n));
      note.setAttribute('data-xa-fn', String(n));
      e.el.__note = note; note.__anchor = e.el;
    }
  }

  // ---------- caret helpers ----------
  function segOfNode(node) { return node && node.nodeType === 3 && node.__seg !== undefined ? node.__seg : undefined; }

  // resolve a DOM boundary point to {seg, off} (display offset)
  function resolve(container, offset) {
    let i = segOfNode(container);
    if (i !== undefined) return { seg: i, off: segs[i].ph ? 0 : offset };
    if (container.nodeType === 1) {
      const before = container.childNodes[offset - 1], after = container.childNodes[offset];
      if ((i = segOfNode(before)) !== undefined) return { seg: i, off: segs[i].ph ? 0 : before.data.length };
      if ((i = segOfNode(after)) !== undefined) return { seg: i, off: 0 };
      // an empty-slot span
      const sp = (after && after.classList && after.classList.contains('xa-ph')) ? after : (before && before.classList && before.classList.contains('xa-ph')) ? before : null;
      if (sp && (i = segOfNode(sp.firstChild)) !== undefined) return { seg: i, off: 0 };
      if (container.classList && container.classList.contains('xa-ph') && (i = segOfNode(container.firstChild)) !== undefined) return { seg: i, off: 0 };
    }
    return undefined;
  }

  function caretSeg() {
    const sel = getSelection();
    if (!sel.rangeCount || !docEl.contains(sel.anchorNode)) return null;
    const r = resolve(sel.focusNode, sel.focusOffset);
    return r ? { seg: r.seg, off: r.off } : null;
  }

  function placeCaret(i, off) {
    const seg = segs[i]; if (!seg || !seg.node) return;
    const r = document.createRange();
    r.setStart(seg.node, seg.ph ? 0 : Math.min(off, seg.node.data.length));
    r.collapse(true);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  }

  function placeCaretAtRaw(raw) {
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (raw >= s.s && raw <= s.e) {
        const map = decode(s.raw).map;
        let k = 0; while (k < map.length - 1 && map[k] < raw - s.s) k++;
        placeCaret(i, k); docEl.focus(); return;
      }
    }
  }

  function rawOffsetOf(seg, off) {
    const s = segs[seg];
    if (s.ph) return s.s;
    return s.s + decode(s.raw).map[Math.min(off, decode(s.raw).text.length)];
  }

  // ---------- editing ----------
  let selfMutating = false;

  function flash(text) {
    msgEl.textContent = text;
    msgEl.classList.add('show');
    clearTimeout(flash.t);
    flash.t = setTimeout(() => msgEl.classList.remove('show'), 3500);
  }

  /** Replace display range [a,b) of segment i by text; update DOM, caret, notify. */
  function edit(i, a, b, text) {
    const seg = segs[i];
    const d = decode(seg.raw);
    if (seg.ph) { a = 0; b = 0; }
    if (seg.sc && !text) return;
    const from = d.map[a], to = d.map[b];
    const ins = escapeText(text);
    const oldRaw = seg.raw;
    seg.raw = oldRaw.slice(0, from) + ins + oldRaw.slice(to);
    vscode.postMessage({ type: 'edit', edit: { seg: i, oldRaw, from, to, text: ins } });
    const nd = decode(seg.raw).text;
    selfMutating = true;
    if (!nd && !seg.slot) {
      seg.node.data = '';
      placeCaret(i, 0);
    } else if (!nd) {
      seg.node.data = ZW; seg.ph = true;
      if (seg.node.parentNode && !seg.node.parentNode.classList?.contains('xa-ph')) {
        const span = document.createElement('span'); span.className = 'xa-ph';
        seg.node.parentNode.insertBefore(span, seg.node); span.appendChild(seg.node);
      }
      placeCaret(i, 0);
    } else {
      seg.node.data = nd;
      if (seg.ph) { seg.ph = false; seg.node.parentNode?.classList?.remove('xa-ph'); }
      placeCaret(i, a + text.length);
    }
    logical = { seg: i, off: seg.ph ? 0 : a + text.length };
    observer.takeRecords();
    selfMutating = false;
    if (seg.sc && text) seg.sc = false; // extension converts <x/> to <x>…</x> and re-renders
  }

  const BLOCKED = 'The Author view edits text only. Use the XML view (Ctrl+Alt+A) to add, remove or split tags.';

  docEl.addEventListener('beforeinput', ev => {
    const t = ev.inputType;
    if (t === 'insertCompositionText' || t === 'deleteCompositionText' || t === 'insertFromComposition') return; // handled at compositionend
    if (t === 'historyUndo' || t === 'historyRedo') { ev.preventDefault(); return; } // VS Code does undo on the document
    ev.preventDefault();
    let text = '';
    if (t === 'insertText' || t === 'insertReplacementText') text = ev.data ?? (ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '');
    else if (t === 'insertFromPaste') text = ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : (ev.data || '');
    else if (t.startsWith('delete')) text = '';
    else { flash(t === 'insertParagraph' || t === 'insertLineBreak' ? 'New lines and verses: use the XML view (Ctrl+Alt+A).' : BLOCKED); return; }
    if (t === 'deleteByDrag') return;
    if (t === 'insertFromPaste') text = text.replace(/\r\n?/g, '\n');

    const sel = getSelection();
    let a, b;
    const simple = t === 'insertText' || t === 'insertFromPaste' || t === 'deleteContentBackward' || t === 'deleteContentForward';
    if (sel.isCollapsed && simple && sel.rangeCount) {
      // Work from the caret ourselves: the browser's target ranges skip
      // collapsed spaces, which would delete or insert in the wrong place.
      const c = resolve(sel.focusNode, sel.focusOffset);
      if (!c) { flash(BLOCKED); return; }
      const seg = segs[c.seg];
      const data = seg.ph ? '' : seg.node.data;
      if (logical && logical.seg === c.seg && c.off !== logical.off && logical.off <= data.length &&
          /^\s*$/.test(data.slice(Math.min(c.off, logical.off), Math.max(c.off, logical.off)))) c.off = logical.off;
      a = { seg: c.seg, off: c.off }; b = { seg: c.seg, off: c.off };
      if (t === 'deleteContentBackward') {
        if (c.off === 0) { flash(BLOCKED); return; }
        const lo = data.charCodeAt(c.off - 1);
        a.off = c.off - (c.off >= 2 && lo >= 0xdc00 && lo <= 0xdfff ? 2 : 1);
      } else if (t === 'deleteContentForward') {
        if (c.off >= data.length) { flash(BLOCKED); return; }
        b.off = c.off + nextGraphemeLength(data, c.off);
      }
    } else {
      let range = ev.getTargetRanges()[0];
      if (!range) { if (!sel.rangeCount) return; range = sel.getRangeAt(0); }
      a = resolve(range.startContainer, range.startOffset);
      b = resolve(range.endContainer, range.endOffset);
      if (!a || !b || a.seg !== b.seg) { flash(BLOCKED); return; }
    }
    if (a.off === b.off && !text) return;
    edit(a.seg, a.off, b.off, text);
  });

  function nextGraphemeLength(str, i) {
    try {
      const it = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(str.slice(i));
      for (const g of it) return g.segment.length;
    } catch { /* old engine */ }
    const cp = str.codePointAt(i);
    return cp !== undefined && cp > 0xffff ? 2 : 1;
  }

  // IME / compose input: let the browser change the text node, then diff it
  docEl.addEventListener('compositionstart', () => {
    const c = caretSeg();
    composing = c ? { seg: c.seg } : null;
  });
  docEl.addEventListener('compositionend', () => {
    const c = composing; composing = null;
    if (!c) { requestResync(); return; }
    syncNodeFromDom(c.seg);
  });

  function syncNodeFromDom(i) {
    const seg = segs[i];
    if (!seg || !seg.node || !seg.node.isConnected) { requestResync(); return; }
    let now = seg.node.data;
    const before = seg.ph ? '' : decode(seg.raw).text;
    if (seg.ph) now = now.replace(ZW, '');
    if (now === before) return;
    let p = 0; while (p < now.length && p < before.length && now[p] === before[p]) p++;
    let q = 0; while (q < now.length - p && q < before.length - p && now[now.length - 1 - q] === before[before.length - 1 - q]) q++;
    // put the node back as it was, then apply the change our own way
    selfMutating = true; seg.node.data = before || ZW; observer.takeRecords(); selfMutating = false;
    edit(i, p, before.length - q, now.slice(p, now.length - q));
  }

  function requestResync() {
    const c = caretSeg();
    vscode.postMessage({ type: 'resync', caret: c ? rawOffsetOf(c.seg, c.off) : undefined });
  }

  // anything the browser changes behind our back is either synced or reverted
  const observer = new MutationObserver(records => {
    if (selfMutating || composing) return;
    const touched = new Set();
    for (const r of records) {
      if (r.type === 'characterData' && segOfNode(r.target) !== undefined) touched.add(segOfNode(r.target));
      else { requestResync(); return; }
    }
    for (const i of touched) syncNodeFromDom(i);
  });

  docEl.addEventListener('mousedown', () => { logical = null; });
  docEl.addEventListener('keydown', ev => { if (/^(Arrow|Home|End|Page)/.test(ev.key)) logical = null; });

  docEl.addEventListener('drop', ev => { ev.preventDefault(); flash(BLOCKED); });

  // ---------- where am I? ----------
  function elementAtSelection() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    let n = sel.focusNode;
    while (n && n !== docEl && n.__xa === undefined) n = n.parentNode;
    return n && n !== docEl ? n : null;
  }

  function describe(el) {
    const id = el.getAttribute('xml:id');
    return el.getAttribute('data-xa-n') + (id ? '#' + id : '');
  }

  function showPath(el) {
    pathEl.textContent = '';
    const chain = [];
    for (let n = el; n && n !== docEl; n = n.parentNode) if (n.__xa !== undefined) chain.unshift(n);
    chain.forEach((n, k) => {
      if (k) pathEl.appendChild(document.createTextNode(' › '));
      const b = document.createElement('span');
      b.className = 'xa-crumb' + (k === chain.length - 1 ? ' last' : '');
      b.textContent = describe(n);
      b.title = attrsText(n);
      b.addEventListener('mousedown', e => { e.preventDefault(); highlight(n); vscode.postMessage({ type: 'select', offset: els[n.__xa].s }); });
      pathEl.appendChild(b);
    });
    const attrs = attrsText(el);
    if (attrs) { const s = document.createElement('span'); s.className = 'xa-attrs'; s.textContent = '  ' + attrs; pathEl.appendChild(s); }
  }

  function attrsText(el) {
    const out = [];
    for (const a of el.attributes) if (!a.name.startsWith('data-xa')) out.push(`${a.name}="${a.value}"`);
    return out.join(' ');
  }

  function highlight(el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) { hideHighlight(); return; }
    Object.assign(hl.style, { left: (r.left + scrollX - 2) + 'px', top: (r.top + scrollY - 2) + 'px', width: (r.width + 4) + 'px', height: (r.height + 4) + 'px' });
    hl.hidden = false;
  }
  function hideHighlight() { hl.hidden = true; }

  function popup(text, x, y, ms = 1800) {
    pop.textContent = text;
    pop.hidden = false;
    const w = pop.offsetWidth;
    pop.style.left = Math.max(4, Math.min(x - w / 2, innerWidth - w - 8)) + scrollX + 'px';
    pop.style.top = (y + scrollY - pop.offsetHeight - 10) + 'px';
    clearTimeout(popup.t);
    if (ms) popup.t = setTimeout(() => { pop.hidden = true; }, ms);
  }

  let lastSel = 0;
  document.addEventListener('selectionchange', () => {
    clearTimeout(lastSel);
    lastSel = setTimeout(() => {
      const el = elementAtSelection();
      if (!el) return;
      showPath(el);
      highlight(el);
      const c = caretSeg();
      vscode.postMessage({ type: 'select', offset: c ? rawOffsetOf(c.seg, c.off) : els[el.__xa].s });
    }, 80);
  });

  docEl.addEventListener('click', ev => {
    // footnote number → the note, and back
    let n = ev.target;
    while (n && n !== docEl && n.__xa === undefined) n = n.parentNode;
    if (n && n.__note && ev.target === n) { n.__note.scrollIntoView({ block: 'center' }); highlight(n.__note); return; }
    if (n && n.__anchor && ev.target === n && ev.offsetX < 30) { n.__anchor.scrollIntoView({ block: 'center' }); highlight(n.__anchor); return; }
    if (showPopup && n && n !== docEl) popup(describe(n), ev.clientX, ev.clientY);
  });

  // hovering a footnote anchor shows the note text
  docEl.addEventListener('mouseover', ev => {
    const n = ev.target;
    if (n && n.__note) {
      const r = n.getBoundingClientRect();
      popup(n.__note.textContent.trim().replace(/\s+/g, ' '), r.left + r.width / 2, r.top, 0);
      pop.classList.add('note');
    }
  });
  docEl.addEventListener('mouseout', ev => { if (ev.target && ev.target.__note) { pop.hidden = true; pop.classList.remove('note'); } });

  // ---------- toolbar ----------
  function setTags(on) { document.body.classList.toggle('xa-tags', on); $('xa-tags').classList.toggle('on', on); }
  $('xa-tags').addEventListener('click', () => setTags(!document.body.classList.contains('xa-tags')));
  $('xa-src').addEventListener('click', () => {
    const c = caretSeg();
    vscode.postMessage({ type: 'showSource', offset: c ? rawOffsetOf(c.seg, c.off) : undefined });
  });
  addEventListener('scroll', () => { pop.hidden = true; const el = elementAtSelection(); if (el && !hl.hidden) highlight(el); });

  // ---------- messages from the extension ----------
  let userStyles = [];
  addEventListener('message', ev => {
    const m = ev.data;
    switch (m.type) {
      case 'render': render(m); break;
      case 'offsets':
        if (m.segS.length === segs.length) segs.forEach((s, i) => { s.s = m.segS[i]; s.e = m.segE[i]; });
        if (m.elS.length === els.length) els.forEach((e, i) => { if (e) { e.s = m.elS[i]; e.e = m.elE[i]; } });
        break;
      case 'styles': {
        userStyles.forEach(s => s.remove());
        userStyles = m.css.map(c => {
          const st = document.createElement('style');
          st.textContent = c.text; st.dataset.name = c.name;
          document.head.appendChild(st); return st;
        });
        const f = m.font || {};
        docEl.style.fontFamily = f.family || '';
        docEl.style.fontSize = (f.size || 17) + 'px';
        docEl.style.lineHeight = String(f.lineHeight || 1.6);
        showPopup = m.popup !== false;
        setTags(!!m.showTags);
        break;
      }
      case 'toggleTags': setTags(!document.body.classList.contains('xa-tags')); break;
      case 'cursor': {
        if (document.hasFocus()) break;
        // deepest element containing the offset
        let best = null;
        for (const e of els) if (e && e.s <= m.offset && m.offset < e.e) best = e;
        if (best) {
          const r = best.el.getBoundingClientRect();
          if (r.top < 40 || r.bottom > innerHeight - 30) best.el.scrollIntoView({ block: 'center' });
          highlight(best.el); showPath(best.el);
        }
        break;
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
