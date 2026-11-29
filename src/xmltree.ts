// Error-tolerant XML parser for the Author view. Unlike a DOM parser it keeps
// the character offset of every element and every run of text, so that an
// edit made in the rendered view can be written back into the exact spot of
// the source file without re-serialising (indentation and line breaks stay).

export interface El {
  i: number;            // element index, document order
  name: string;
  attrs: [string, string][]; // decoded values
  s: number;            // offset of '<'
  tagEnd: number;       // offset just after '>' of the start tag
  e: number;            // offset just after the end tag (text length while unclosed)
  selfClosing: boolean;
  children: Node[];
}
export interface Text { seg: number }
export interface Comment { comment: string }
export interface Cdata { cdata: string }
export type Node = El | Text | Comment | Cdata;

/** A run of editable text. s..e is the raw (undecoded) range in the source. */
export interface Seg {
  s: number;
  e: number;
  /** element index, when this is the empty slot of a self-closing element like <l/> */
  sc?: number;
}

export interface Doc {
  root?: El;
  els: El[];
  segs: Seg[];
  pis: { target: string; data: string }[];
}

export interface ParseOptions {
  /** self-closing elements that get an (empty) typeable slot */
  typeable?: Set<string>;
}

const NAME = /[^\s=\/>"'<]+/y;
const ATTR = /\s*([^\s=\/>"'<]+)\s*=\s*("([^"]*)"|'([^']*)')/y;

export function localName(n: string) {
  const c = n.indexOf(':');
  return c < 0 ? n : n.slice(c + 1);
}

export function parse(text: string, opt: ParseOptions = {}): Doc {
  const typeable = opt.typeable ?? new Set<string>();
  const els: El[] = [];
  const segs: Seg[] = [];
  const pis: Doc['pis'] = [];
  // Every gap between two pieces of markup inside an element is a segment,
  // even when it is empty. So the number of segments never changes while
  // only text is edited, and a segment's index identifies it reliably.
  const stack: { el: El; pos: number }[] = [];
  let root: El | undefined;
  const n = text.length;
  let i = 0;

  const top = () => stack[stack.length - 1];
  const gap = (to: number) => {
    const t = top();
    if (!t) return;
    segs.push({ s: t.pos, e: to });
    t.el.children.push({ seg: segs.length - 1 });
  };
  const after = (pos: number) => { const t = top(); if (t) t.pos = pos; };
  const close = (el: El, endTagStart: number, end: number) => {
    gap(endTagStart);
    stack.pop();
    el.e = end;
    after(end);
  };

  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      const e = text.indexOf('-->', i + 4);
      const end = e < 0 ? n : e + 3;
      if (top()) { gap(i); top().el.children.push({ comment: text.slice(i + 4, e < 0 ? n : e) }); after(end); }
      i = end;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const e = text.indexOf(']]>', i + 9);
      const end = e < 0 ? n : e + 3;
      if (top()) { gap(i); top().el.children.push({ cdata: text.slice(i + 9, e < 0 ? n : e) }); after(end); }
      i = end;
      continue;
    }
    if (text.startsWith('<?', i)) {
      const e = text.indexOf('?>', i + 2);
      const end = e < 0 ? n : e + 2;
      const body = text.slice(i + 2, e < 0 ? n : e);
      const m = /^(\S+)\s*([\s\S]*)$/.exec(body);
      if (m) pis.push({ target: m[1], data: m[2] });
      if (top()) { gap(i); after(end); }
      i = end;
      continue;
    }
    if (text.startsWith('<!', i)) {
      let j = i + 2, depth = 0;
      while (j < n) {
        const c = text[j];
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
        j++;
      }
      i = j + 1;
      continue;
    }
    if (text[i + 1] === '/') {
      NAME.lastIndex = i + 2;
      const m = NAME.exec(text);
      const name = m ? m[0] : '';
      const gt = text.indexOf('>', i);
      const end = gt < 0 ? n : gt + 1;
      let k = stack.length - 1;
      while (k >= 0 && stack[k].el.name !== name) k--;
      if (k >= 0) {
        while (stack.length > k + 1) close(top().el, i, i); // unclosed children end here
        close(top().el, i, end);
      } else if (top()) { gap(i); after(end); } // stray end tag: skip it
      i = end;
      continue;
    }
    NAME.lastIndex = i + 1;
    const m = NAME.exec(text);
    if (!m) { i++; continue; }
    const el: El = { i: els.length, name: m[0], attrs: [], s: i, tagEnd: -1, e: n, selfClosing: false, children: [] };
    let j = i + 1 + m[0].length;
    for (;;) {
      ATTR.lastIndex = j;
      const a = ATTR.exec(text);
      if (!a) break;
      el.attrs.push([a[1], decode(a[3] !== undefined ? a[3] : a[4]).text]);
      j += a[0].length;
    }
    let gt = j;
    while (gt < n && text[gt] !== '>' && text[gt] !== '<') gt++;
    if (gt >= n || text[gt] === '<') { el.tagEnd = gt; el.selfClosing = true; }
    else { el.selfClosing = text[gt - 1] === '/'; el.tagEnd = gt + 1; }
    const parent = top();
    if (parent) { gap(i); parent.el.children.push(el); }
    else if (!root) root = el;
    else { i = el.tagEnd; continue; } // a second root element: ignore
    els.push(el);
    if (el.selfClosing) {
      el.e = el.tagEnd;
      after(el.tagEnd);
      if (typeable.has(localName(el.name))) {
        segs.push({ s: el.tagEnd, e: el.tagEnd, sc: el.i });
        el.children.push({ seg: segs.length - 1 });
      }
    } else stack.push({ el, pos: el.tagEnd });
    i = el.tagEnd;
  }
  while (stack.length) close(top().el, n, n); // unclosed elements run to the end
  return { root, els, segs, pis };
}

// ---------- entities ----------

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decode character references. map[k] = raw index of display char k; map[text.length] = raw.length. */
export function decode(raw: string): { text: string; map: number[] } {
  if (raw.indexOf('&') < 0) {
    const map = new Array(raw.length + 1);
    for (let k = 0; k <= raw.length; k++) map[k] = k;
    return { text: raw, map };
  }
  let text = '';
  const map: number[] = [];
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '&') {
      const semi = raw.indexOf(';', i);
      if (semi > i && semi - i < 12) {
        const ent = raw.slice(i + 1, semi);
        let ch: string | undefined;
        if (ent[0] === '#') {
          const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
          if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) ch = String.fromCodePoint(cp);
        } else ch = NAMED[ent];
        if (ch !== undefined) {
          for (let k = 0; k < ch.length; k++) map.push(i);
          text += ch;
          i = semi + 1;
          continue;
        }
      }
    }
    map.push(i);
    text += raw[i++];
  }
  map.push(raw.length);
  return { text, map };
}

export function escapeText(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------- applying an edit from the view ----------

export interface ViewEdit {
  seg: number;
  oldRaw: string;   // what the view believes the segment contains
  from: number;     // raw offsets inside the segment
  to: number;
  text: string;     // raw (already escaped) replacement
}

export interface SourceEdit { start: number; end: number; text: string; caret: number }

/** Translate a view edit into a source edit, or undefined if the view is out of date. */
export function toSourceEdit(src: string, doc: Doc, ed: ViewEdit): SourceEdit | undefined {
  const seg = doc.segs[ed.seg];
  if (!seg) return undefined;
  if (src.slice(seg.s, seg.e) !== ed.oldRaw) return undefined;
  if (ed.from < 0 || ed.to < ed.from || ed.to > ed.oldRaw.length) return undefined;
  if (/[<]/.test(ed.text)) return undefined;
  if (seg.sc !== undefined) {
    // <l .../>  →  <l ...>text</l>
    const el = doc.els[seg.sc];
    if (!ed.text) return undefined;
    const tag = src.slice(el.s, el.tagEnd).replace(/\s*\/>$/, '>');
    const text = tag + ed.text + '</' + el.name + '>';
    return { start: el.s, end: el.tagEnd, text, caret: el.s + tag.length + ed.text.length };
  }
  return { start: seg.s + ed.from, end: seg.s + ed.to, text: ed.text, caret: seg.s + ed.from + ed.text.length };
}

export function applySourceEdit(src: string, e: SourceEdit) {
  return src.slice(0, e.start) + e.text + src.slice(e.end);
}

// ---------- serialisation for the webview ----------

// Compact tree: element = [0, name, attrs, children, index]; text = [1, seg];
// comment = [2, text]; cdata = [3, text]
export type Wire = [0, string, [string, string][], Wire[], number] | [1, number] | [2, string] | [3, string];

export function toWire(el: El): Wire {
  return [0, el.name, el.attrs, el.children.map(c =>
    'seg' in c ? [1, c.seg] as Wire :
    'comment' in c ? [2, c.comment] as Wire :
    'cdata' in c ? [3, c.cdata] as Wire :
    toWire(c)), el.i];
}

export function offsets(doc: Doc) {
  return {
    segS: doc.segs.map(s => s.s), segE: doc.segs.map(s => s.e),
    elS: doc.els.map(e => e.s), elE: doc.els.map(e => e.e),
  };
}

/** href of <?xml-stylesheet type="text/css" href="…"?>, if any */
export function cssStylesheetPIs(doc: Doc): string[] {
  const out: string[] = [];
  for (const p of doc.pis) {
    if (p.target !== 'xml-stylesheet') continue;
    const type = /type\s*=\s*["']([^"']*)["']/.exec(p.data)?.[1];
    const href = /href\s*=\s*["']([^"']*)["']/.exec(p.data)?.[1];
    if (href && (type === 'text/css' || (!type && /\.css$/i.test(href)))) out.push(href);
  }
  return out;
}
