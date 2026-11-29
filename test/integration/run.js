const path = require('path');
const { runTests } = require('@vscode/test-electron');
(async () => {
  const root = path.resolve(__dirname, '../..');
  await runTests({
    version: '1.95.3',
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(__dirname, 'suite.js'),
    launchArgs: [path.join(root, 'test'), '--disable-extensions', '--disable-gpu', '--no-sandbox'],
  });
})().catch(e => { console.error(e); process.exit(1); });
