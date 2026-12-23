const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { claudeSetup } = require('./claude-setup');
const { createDesktopShell } = require('../tui/desktop-shell');

// Nothing is really opened, it is only noted what would be started.
function setup({ isWindows, error }) {
  const started = [];
  const said = [];
  const start = (file, args, options) => {
    started.push({ file, args, options });
    const child = Object.assign(new EventEmitter(), { unref: () => {} });
    process.nextTick(() => (error ? child.emit('error', error) : child.emit('spawn')));
    return child;
  };
  return { ...createDesktopShell({ start, isWindows, say: (text) => said.push(text) }), started, said };
}

test('a folder is opened without a shell, in quotes for the Explorer', async () => {
  const windows = setup({ isWindows: true });
  assert.equal(await windows.openPath(__dirname), '');
  const [{ file, args, options }] = windows.started;
  assert.deepEqual([file, args], ['explorer.exe', [`"${__dirname}"`]]);
  assert.equal(options.windowsVerbatimArguments, true);
  assert.equal(options.shell, undefined);
  const linux = setup({ isWindows: false });
  assert.equal(await linux.openPath(__dirname), '');
  assert.deepEqual(linux.started.map((entry) => [entry.file, entry.args]), [['xdg-open', [__dirname]]]);
});

test('a file is only shown in its folder, whatever its extension', async () => {
  const windows = setup({ isWindows: true });
  await windows.showItemInFolder(__filename);
  const [{ file, args, options }] = windows.started;
  assert.deepEqual([file, args], ['explorer.exe', [`/select,"${__filename}"`]]);
  assert.equal(options.windowsVerbatimArguments, true);
  assert.equal(options.shell, undefined);
  assert.equal(windows.said.length, 1);
  assert.ok(windows.said[0].includes(__filename));
  const linux = setup({ isWindows: false });
  await linux.showItemInFolder(__filename);
  assert.deepEqual(linux.started.map((entry) => [entry.file, entry.args]), [['xdg-open', [__dirname]]]);
  await assert.rejects(windows.showItemInFolder(`${__filename}" /root,x`), /nicht gefunden/);
  assert.equal(windows.started.length, 1);
});

test('of the files only images are opened, as a program could stand behind any other', async (t) => {
  const { cleanUp, dir } = claudeSetup(t);
  const { openPath, started } = setup({ isWindows: true });
  cleanUp(() => {});
  for (const name of ['1.png', '2.JPG', '3.bat', '4.lnk', 'ohne']) fs.writeFileSync(path.join(dir, name), '');
  assert.equal(await openPath(path.join(dir, '1.png')), '');
  assert.equal(await openPath(path.join(dir, '2.JPG')), '');
  for (const name of ['3.bat', '4.lnk', 'ohne']) assert.equal(await openPath(path.join(dir, name)), 'kein Bild');
  assert.equal(started.length, 2);
});

test('what does not exist, or without a program for it, gives a reason', async () => {
  const missing = setup({ isWindows: true });
  assert.equal(await missing.openPath(`${__dirname}-weg`), 'nicht gefunden');
  assert.equal(await missing.openPath('--help'), 'nicht gefunden');
  assert.deepEqual(missing.started, []);
  const error = Object.assign(new Error('spawn'), { code: 'ENOENT' });
  const without = setup({ isWindows: false, error });
  assert.equal(await without.openPath(__dirname), 'xdg-open ist nicht installiert');
  await assert.rejects(without.openExternal('https://a.example/'), /xdg-open ist nicht installiert/);
});

test('an address goes to the browser in its normal form', async () => {
  for (const isWindows of [true, false]) {
    const { openExternal, started } = setup({ isWindows });
    await openExternal('https://a.example/x y?a=1&b="c"');
    assert.equal(started[0].args.at(-1), 'https://a.example/x%20y?a=1&b=%22c%22');
    assert.equal(started[0].options.shell, undefined);
  }
});
