import * as fs from 'fs';
import * as path from 'path';
import * as X from '../src/xmltree';

let fails = 0;
const ok = (c: unknown, m: string) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

const src = fs.readFileSync(path.join(__dirname, 'sample.xml'), 'utf8');
const typeable = new Set(['l', 'p', 'head', 'trailer', 'note']);
const d = X.parse(src, { typeable });

ok(d.root?.name === 'TEI', 'root is TEI');
ok(d.els.every(e => e.e > e.s), 'every element closed');
ok(d.segs.every(s => s.e >= s.s), 'segments well formed');
ok(X.cssStylesheetPIs(d).length === 0, 'no css PI in sample');

// <l/> gets an empty self-closing slot
const lEmpty = d.els.find(e => e.name === 'l' && e.selfClosing)!;
const slot = d.segs.findIndex(s => s.sc === lEmpty.i);
ok(slot >= 0, '<l/> has a typeable slot');
const caesura = d.els.find(e => e.name === 'caesura')!;
ok(!d.segs.some(s => s.sc === caesura.i), '<caesura/> has none');

// typing into <l/>
let e = X.toSourceEdit(src, d, { seg: slot, oldRaw: '', from: 0, to: 0, text: 'atha' })!;
let out = X.applySourceEdit(src, e);
ok(out.includes('<lg xml:id="SS.6.64.2">\n                    <l>atha</l>'), '<l/> became <l>atha</l>');
ok(out.slice(e.caret - 4, e.caret) === 'atha', 'caret after typed text');
// the segment index is stable after conversion
const d2 = X.parse(out, { typeable });
ok(d2.segs.length === d.segs.length && out.slice(d2.segs[slot].s, d2.segs[slot].e) === 'atha', 'segment index stable after <l/> conversion');

// editing a run with an entity
const amp = d.segs.findIndex(s => src.slice(s.s, s.e).includes('&amp;'));
const raw = src.slice(d.segs[amp].s, d.segs[amp].e);
const dec = X.decode(raw);
ok(dec.text.includes('vijānatā & co.'), 'entity decoded');
const k = dec.text.indexOf('&');
e = X.toSourceEdit(src, d, { seg: amp, oldRaw: raw, from: dec.map[k], to: dec.map[k + 1], text: X.escapeText('<and>') })!;
out = X.applySourceEdit(src, e);
ok(out.includes('vijānatā &lt;and&gt; co.'), 'replacing an entity, new text escaped');

// stale view is refused
ok(X.toSourceEdit(src, d, { seg: amp, oldRaw: raw + 'x', from: 0, to: 0, text: 'y' }) === undefined, 'stale edit refused');
ok(X.toSourceEdit(src, d, { seg: amp, oldRaw: raw, from: 0, to: 0, text: '<x/>' }) === undefined, 'markup in an edit refused');

// empty <hi></hi> keeps a slot, so deleting all text keeps indices stable
const t2 = '<TEI><p>a<hi>x</hi>b</p></TEI>';
const t3 = '<TEI><p>a<hi></hi>b</p></TEI>';
ok(X.parse(t2).segs.length === X.parse(t3).segs.length, 'emptied element keeps its slot');

// tolerant of half-typed markup
const bad = X.parse('<TEI><text><body><p>abc<hi>def</p></body>');
ok(bad.root?.name === 'TEI' && bad.els.length === 5, 'tolerates unclosed elements');

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
