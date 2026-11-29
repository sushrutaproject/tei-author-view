const vscode = require('vscode');
const path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
exports.run = async function () {
  const file = vscode.Uri.file(path.join(__dirname, '..', 'sample.xml'));
  const doc = await vscode.workspace.openTextDocument(file);
  await vscode.window.showTextDocument(doc);
  await vscode.commands.executeCommand('teiAuthor.openToSide');
  const cmds = await vscode.commands.getCommands(true);
  for (const c of ['teiAuthor.openToSide', 'teiAuthor.showSource', 'teiAuthor.toggleTags']) if (!cmds.includes(c)) throw new Error('missing command ' + c);
  await sleep(3000);
  const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs);
  const custom = tabs.find(t => t.input instanceof vscode.TabInputCustom && t.input.viewType === 'teiAuthor.editor');
  if (!custom) throw new Error('author view tab not opened: ' + tabs.map(t => t.label).join(', '));
  if (process.env.SHOT) { await vscode.commands.executeCommand('workbench.action.closeSidebar'); await sleep(1500); require('child_process').execSync('import -window root ' + process.env.SHOT + '1.png'); }
  console.log('author view open in column', custom.group.viewColumn, '; dirty =', doc.isDirty);
  if (doc.isDirty) throw new Error('opening the view modified the document');
  // an external edit must not break anything
  const ed = vscode.window.visibleTextEditors.find(e => e.document === doc);
  await ed.edit(b => b.insert(doc.positionAt(doc.getText().indexOf('athātaḥ')), 'X'));
  await sleep(800);
  await vscode.commands.executeCommand('undo');
  await sleep(300);
  await vscode.commands.executeCommand('workbench.action.focusSecondEditorGroup');
  await vscode.commands.executeCommand('teiAuthor.toggleTags');
  if (process.env.SHOT) { await sleep(800); require('child_process').execSync('import -window root ' + process.env.SHOT + '2.png'); }
  await vscode.commands.executeCommand('teiAuthor.showSource');
  await sleep(500);
  console.log('INTEGRATION OK');
};
