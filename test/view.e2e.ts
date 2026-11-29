// @ts-nocheck
// Drives media/view.js in Chrome with a fake VS Code host that applies the
// edits to the XML text exactly as the extension does.
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import * as X from '../src/xmltree';
const req = createRequire(__filename);
const { chromium } = req(process.env.PW || 'playwright');

const root = path.join(__dirname, '..');
const typeable = new Set(['l', 'p', 'head', 'trailer', 'note', 'label']);
let src = fs.readFileSync(path.join(__dirname, 'sample.xml'), 'utf8');
let fails = 0;
const ok = (c: unknown, m: string) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

function renderMsg(caret?: number) {
  const d = X.parse(src, { typeable });
  return { type: 'render', tree: X.toWire(d.root!), raws: d.segs.map(s => src.slice(s.s, s.e)), sc: d.segs.map(s => s.sc !== undefined), ...X.offsets(d), caret };
}

(async () => {
  const html = fs.readFileSync(path.join(root, 'src', 'extension.ts'), 'utf8');
  const body = html.slice(html.indexOf('<xa-bar'), html.indexOf('<script nonce'));
  const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${fs.readFileSync(path.join(root, 'media/view.css'), 'utf8')}</style>
<style>${fs.readFileSync(path.join(root, 'media/tei-default.css'), 'utf8')}</style></head><body>${body}
<script>window.__posted=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.__posted.push(m)});</script>
<script>${fs.readFileSync(path.join(root, 'media/view.js'), 'utf8')}</script></body></html>`;
  fs.writeFileSync('/tmp/xa.html', page);
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  const pg = await browser.newPage({ viewport: { width: 900, height: 900 } });
  pg.on('console', (m: any) => console.log('  [page]', m.text()));
  pg.on('pageerror', (e: any) => { fails++; console.log('  [pageerror]', e.message); });
  await pg.goto('file:///tmp/xa.html');
  await pg.evaluate((m: any) => window.postMessage(m, '*'), renderMsg());
  await pg.waitForTimeout(100);

  // fake host: apply queued edits
  async function pump() {
    const posted: any[] = await pg.evaluate(() => (window as any).__posted.splice(0));
    for (const m of posted) {
      if (process.env.DBG) console.log('  posted', JSON.stringify(m));
      if (m.type === 'edit') {
        const d = X.parse(src, { typeable });
        const se = X.toSourceEdit(src, d, m.edit);
        if (!se) { console.log('  host: stale edit → re-render'); await pg.evaluate((r: any) => window.postMessage(r, '*'), renderMsg()); continue; }
        src = X.applySourceEdit(src, se);
        const nd = X.parse(src, { typeable });
        if (nd.segs.length !== d.segs.length) await pg.evaluate((r: any) => window.postMessage(r, '*'), renderMsg(se.caret));
        else await pg.evaluate((o: any) => window.postMessage(o, '*'), { type: 'offsets', ...X.offsets(nd) });
      } else if (m.type === 'resync') {
        console.log('  host: resync');
        await pg.evaluate((r: any) => window.postMessage(r, '*'), renderMsg(m.caret));
      }
    }
    await pg.waitForTimeout(30);
  }
  async function clickText(text: string, at: 'start' | 'end' | number = 'end') {
    await pg.evaluate(([text, at]: any) => {
      const w = document.createTreeWalker(document.getElementById('xa-doc')!, NodeFilter.SHOW_TEXT);
      let n: any; while ((n = w.nextNode())) { const k = n.data.indexOf(text); if (k >= 0) {
        const off = at === 'start' ? k : at === 'end' ? k + text.length : k + at;
        const r = document.createRange(); r.setStart(n, off); r.collapse(true);
        getSelection()!.removeAllRanges(); getSelection()!.addRange(r); (document.getElementById('xa-doc') as any).focus(); return; } }
      throw new Error('text not found: ' + text);
    }, [text, at]);
  }

  // 1. type inside a verse
  await clickText('rakṣaṇaṃ', 'end');
  await pg.keyboard.type(' XY');
  await pump();
  ok(src.includes('tasya tad rakṣaṇaṃ XY vatsa'), 'typing inside a verse writes to the source');
  for (let k = 0; k < 3; k++) await pg.keyboard.press('Backspace');
  await pump();
  ok(src.includes('tasya tad rakṣaṇaṃ vatsa'), 'backspace removes it again');

  // 2. backspace at the start of a text run must not eat the <caesura/>
  const before = src;
  await clickText(' teṣu teṣu', 'start');
  await pg.keyboard.press('Backspace');
  await pump();
  ok(src === before, 'backspace against a tag is refused');
  ok(/text only/.test((await pg.textContent('#xa-msg')) || ''), 'user is told why');

  // 3. type into the empty <l/>
  await pg.click('.xa-ph');
  await pg.keyboard.type('vāyuḥ');
  await pump();
  await pg.keyboard.type(' pittam');
  await pump();
  ok(/<lg xml:id="SS\.6\.64\.2">\s*<l>vāyuḥ pittam<\/l>/.test(src), '<l/> became <l>vāyuḥ pittam</l>');

  // 4. entity text: type '&' and '<'
  await clickText('& co.', 'start');
  await pg.keyboard.type('<x> ');
  await pump();
  ok(src.includes('vijānatā &lt;x&gt; &amp; co.'), 'special characters are escaped, entity kept');

  // 5. selection across a tag + delete is refused
  const b5 = src;
  await pg.evaluate(() => {
    const w = document.createTreeWalker(document.getElementById('xa-doc')!, NodeFilter.SHOW_TEXT);
    let n: any, a: any, b: any;
    while ((n = w.nextNode())) { if (n.data.includes('dehinām |')) a = n; if (n.data.includes(' teṣu teṣu')) b = n; }
    const r = document.createRange(); r.setStart(a, a.data.length - 3); r.setEnd(b, 5);
    getSelection()!.removeAllRanges(); getSelection()!.addRange(r);
  });
  await pg.keyboard.press('Delete');
  await pump();
  ok(src === b5, 'delete across a tag is refused');
  const caesuras = await pg.evaluate(() => document.querySelectorAll('caesura').length);
  ok(caesuras === 2, 'caesura still in the view');

  // 6. Enter is refused
  const b6 = src;
  await clickText('hitam', 'end');
  await pg.keyboard.press('Enter');
  await pump();
  ok(src === b6, 'Enter does not change the source');

  // 7. external change → re-render keeps working
  src = src.replace('Svastharakṣaṇīyādhyāyaḥ', 'Svastharakṣaṇīya adhyāya');
  await pg.evaluate((r: any) => window.postMessage(r, '*'), renderMsg());
  await pg.waitForTimeout(50);
  await clickText('adhyāya', 'end');
  await pg.keyboard.type('ḥ');
  await pump();
  ok(src.includes('<head>Svastharakṣaṇīya adhyāyaḥ</head>'), 'edits after an external change land correctly');

  // 8. the path bar / popup
  await clickText('samadoṣaḥ', 'start');
  await pg.waitForTimeout(150);
  const crumbs = await pg.textContent('#xa-path');
  ok(/TEI › text › body › div#SS\.6\.64 › lg#SS\.6\.64\.1\.add › l/.test(crumbs || ''), 'path bar: ' + crumbs);
  const sel = (await pg.evaluate(() => (window as any).__posted.filter((m: any) => m.type === 'select').pop())) as any;
  ok(sel && src.slice(sel.offset, sel.offset + 9) === 'samadoṣaḥ', 'select message gives the source offset');

  // 9. footnote numbering
  const fn = await pg.evaluate(() => document.querySelector('anchor')!.getAttribute('data-xa-fn'));
  ok(fn === '1', 'footnote anchor numbered');

  // 10. edit the note text
  await clickText('borrowed', 'end');
  await pg.keyboard.type(' verbatim');
  await pump();
  ok(src.includes('This verse is borrowed verbatim from Sū. 15.41.'), 'note text editable');

  // 11. delete all text of an inline run then type again (structure change → re-render)
  await clickText('cf. 1938 ed. 6.64.4', 'end');
  for (let k = 0; k < 19; k++) await pg.keyboard.press('Backspace');
  await pump();
  ok(src.includes('<label xml:lang="en"></label>'), 'label emptied');
  await pg.keyboard.type('new');
  await pump();
  ok(src.includes('<label xml:lang="en">new</label>'), 'typing into the emptied label');

  await pg.click('#xa-tags');
  await pg.evaluate(() => document.querySelector('lg[xml\\:id="SS.6.64.1.add"]')!.scrollIntoView());
  await pg.screenshot({ path: '/tmp/xa-tags.png' });
  await pg.click('#xa-tags');
  await pg.evaluate(() => window.scrollTo(0, 0));
  await clickText('samadoṣaḥ', 4);
  await pg.mouse.click(300, 10); // ensure no crash on toolbar area
  const box = await pg.evaluate(() => { const w = document.createTreeWalker(document.getElementById('xa-doc')!, NodeFilter.SHOW_TEXT); let n: any; while ((n = w.nextNode())) if (n.data.includes('samadoṣaḥ')) { const r = document.createRange(); r.setStart(n, n.data.indexOf('samadoṣaḥ') + 3); r.setEnd(n, n.data.indexOf('samadoṣaḥ') + 4); const b = r.getBoundingClientRect(); return { x: b.x, y: b.y + b.height / 2 }; } });
  await pg.mouse.click(box!.x, box!.y);
  await pg.waitForTimeout(150);
  await pg.screenshot({ path: '/tmp/xa.png' });
  fs.writeFileSync('/tmp/xa-result.xml', src);
  await browser.close();
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
