import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as X from './xmltree';

const VIEW_TYPE = 'teiAuthor.editor';
const cfg = () => vscode.workspace.getConfiguration('teiAuthor');

let active: Session | undefined;
const sessions = new Set<Session>();

export function activate(ctx: vscode.ExtensionContext) {
  ctx.subscriptions.push(vscode.window.registerCustomEditorProvider(VIEW_TYPE, {
    resolveCustomTextEditor(doc, panel) { new Session(ctx, doc, panel); },
  }, { webviewOptions: { retainContextWhenHidden: true, enableFindWidget: true }, supportsMultipleEditorsPerDocument: true }));

  const cmd = (id: string, fn: (...a: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  cmd('teiAuthor.openToSide', (uri?: vscode.Uri) => openAuthor(uri, vscode.ViewColumn.Beside));
  cmd('teiAuthor.open', (uri?: vscode.Uri) => openAuthor(uri, vscode.ViewColumn.Active));
  cmd('teiAuthor.showSource', () => active?.showSource());
  cmd('teiAuthor.toggleTags', () => active?.post({ type: 'toggleTags' }));
  cmd('teiAuthor.reloadStyles', () => active?.sendStyles());

  // XML editor cursor → Author view
  let t: NodeJS.Timeout | undefined;
  ctx.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(e => {
    if (!cfg().get<boolean>('syncCursor', true)) return;
    if (e.kind === undefined || e.kind === vscode.TextEditorSelectionChangeKind.Command) return; // our own reveal
    clearTimeout(t);
    t = setTimeout(() => {
      const off = e.textEditor.document.offsetAt(e.selections[0].active);
      for (const s of sessions) if (s.doc === e.textEditor.document) s.post({ type: 'cursor', offset: off });
    }, 150);
  }));

  ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration('teiAuthor')) for (const s of sessions) { s.sendStyles(); s.render(); }
  }));
}

async function openAuthor(uri: vscode.Uri | undefined, column: vscode.ViewColumn) {
  uri = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!uri) { vscode.window.showInformationMessage('Open an XML file first.'); return; }
  await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, { viewColumn: column });
}

type FromView =
  | { type: 'ready' }
  | { type: 'edit'; edit: X.ViewEdit }
  | { type: 'select'; offset: number }
  | { type: 'resync'; caret?: number }
  | { type: 'showSource'; offset?: number }
  | { type: 'message'; text: string };

class Session {
  private parsed?: { version: number; text: string; doc: X.Doc };
  private expectText?: string;        // text produced by our own last edit
  private queue: Promise<void> = Promise.resolve();
  private renderTimer?: NodeJS.Timeout;
  private lastOffset = 0;

  constructor(private ctx: vscode.ExtensionContext, readonly doc: vscode.TextDocument, private panel: vscode.WebviewPanel) {
    sessions.add(this);
    const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
    panel.webview.options = { enableScripts: true, localResourceRoots: [media] };
    panel.webview.html = this.html();
    if (panel.active) active = this;

    const subs: vscode.Disposable[] = [];
    subs.push(panel.webview.onDidReceiveMessage((m: FromView) => this.onMessage(m)));
    subs.push(panel.onDidChangeViewState(() => { if (panel.active) active = this; }));
    subs.push(vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document !== doc || e.contentChanges.length === 0) return;
      if (this.expectText !== undefined && doc.getText() === this.expectText) {
        // our own edit: the view already shows it; just refresh offsets
        this.expectText = undefined;
        this.post({ type: 'offsets', ...X.offsets(this.parse()) });
        return;
      }
      this.expectText = undefined;
      clearTimeout(this.renderTimer);
      this.renderTimer = setTimeout(() => this.render(), 250);
    }));
    panel.onDidDispose(() => {
      sessions.delete(this);
      if (active === this) active = undefined;
      subs.forEach(d => d.dispose());
    });
  }

  post(m: unknown) { this.panel.webview.postMessage(m); }

  private parse(): X.Doc {
    const p = this.parsed;
    if (p && p.version === this.doc.version) return p.doc;
    const text = this.doc.getText();
    const typeable = new Set(cfg().get<string[]>('typeableEmptyElements') || []);
    const doc = X.parse(text, { typeable });
    this.parsed = { version: this.doc.version, text, doc };
    return doc;
  }

  render(caret?: number) {
    const d = this.parse();
    const text = this.parsed!.text;
    this.post({
      type: 'render',
      tree: d.root ? X.toWire(d.root) : null,
      raws: d.segs.map(s => text.slice(s.s, s.e)),
      sc: d.segs.map(s => s.sc !== undefined),
      ...X.offsets(d),
      caret,
    });
  }

  sendStyles() {
    const c = cfg();
    const css: { name: string; text: string }[] = [];
    const problems: string[] = [];
    if (c.get<boolean>('useDefaultStylesheet', true)) {
      css.push({ name: 'built-in TEI', text: fs.readFileSync(path.join(this.ctx.extensionPath, 'media', 'tei-default.css'), 'utf8') });
    }
    const dir = this.doc.uri.scheme === 'file' ? path.dirname(this.doc.uri.fsPath) : undefined;
    const load = (p: string) => {
      let f = p.replace(/^~(?=$|[\/\\])/, os.homedir());
      if (/^file:\/\//.test(f)) f = vscode.Uri.parse(f).fsPath;
      if (/^[a-z]+:\/\//i.test(f)) { problems.push(`${p} (only local files can be used)`); return; }
      if (!path.isAbsolute(f)) {
        if (!dir) return;
        f = path.join(dir, f);
      }
      try { css.push({ name: path.basename(f), text: fs.readFileSync(f, 'utf8') }); }
      catch { problems.push(p); }
    };
    for (const p of c.get<string[]>('stylesheets') || []) load(p);
    if (c.get<boolean>('useXmlStylesheetPI', true)) for (const p of X.cssStylesheetPIs(this.parse())) load(p);
    this.post({
      type: 'styles', css,
      font: {
        family: c.get<string>('fontFamily'), size: c.get<number>('fontSize', 17), lineHeight: c.get<number>('lineHeight', 1.6),
      },
      showTags: c.get<boolean>('showTags', false),
      popup: c.get<boolean>('popupOnClick', true),
    });
    if (problems.length) vscode.window.showWarningMessage(`TEI Author View: could not read stylesheet ${problems.join(', ')}`);
  }

  private onMessage(m: FromView) {
    switch (m.type) {
      case 'ready':
        this.sendStyles();
        this.render();
        break;
      case 'edit':
        this.queue = this.queue.then(() => this.applyEdit(m.edit)).catch(err => console.error(err));
        break;
      case 'resync':
        this.render(m.caret);
        break;
      case 'select':
        this.lastOffset = m.offset;
        if (cfg().get<boolean>('syncCursor', true)) this.revealInSource(m.offset, false);
        break;
      case 'showSource':
        this.showSource(m.offset);
        break;
      case 'message':
        vscode.window.setStatusBarMessage(m.text, 4000);
        break;
    }
  }

  private async applyEdit(ed: X.ViewEdit) {
    const d = this.parse();
    const text = this.parsed!.text;
    const se = X.toSourceEdit(text, d, ed);
    if (!se) { this.render(); return; }
    const after = X.applySourceEdit(text, se);
    this.expectText = after;
    const we = new vscode.WorkspaceEdit();
    we.replace(this.doc.uri, new vscode.Range(this.doc.positionAt(se.start), this.doc.positionAt(se.end)), se.text);
    const ok = await vscode.workspace.applyEdit(we);
    if (!ok) { this.expectText = undefined; this.render(); return; }
    // text edits (and <l/> → <l>…</l>) keep the segment and element lists
    // intact, so the view only needs new offsets; anything else: re-render
    const nd = this.parse();
    if (nd.segs.length !== d.segs.length || nd.els.length !== d.els.length) this.render(se.caret);
  }

  private revealInSource(offset: number, focus: boolean) {
    const ed = vscode.window.visibleTextEditors.find(e => e.document === this.doc);
    if (!ed) return false;
    const pos = this.doc.positionAt(offset);
    ed.selection = new vscode.Selection(pos, pos);
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    if (focus) vscode.window.showTextDocument(this.doc, { viewColumn: ed.viewColumn, preserveFocus: false });
    return true;
  }

  async showSource(offset = this.lastOffset) {
    if (this.revealInSource(offset, true)) return;
    const pos = this.doc.positionAt(offset);
    await vscode.window.showTextDocument(this.doc, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(pos, pos) });
  }

  private html() {
    const w = this.panel.webview;
    const u = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f));
    const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; font-src ${w.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${u('view.css')}">
</head><body>
<xa-bar id="xa-bar">
  <button id="xa-tags" title="Show or hide all tags">‹/› Tags</button>
  <button id="xa-src" title="Show this spot in the XML source (Ctrl+Alt+A)">XML</button>
  <span id="xa-msg"></span>
</xa-bar>
<xa-doc id="xa-doc" contenteditable="true" spellcheck="false"></xa-doc>
<xa-path id="xa-path"></xa-path>
<xa-pop id="xa-pop" hidden></xa-pop>
<xa-hl id="xa-hl" hidden></xa-hl>
<script nonce="${nonce}" src="${u('view.js')}"></script>
</body></html>`;
  }
}

export function deactivate() {}
