const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createDesktopShell } = require('../tui/desktop-shell');

// Nothing is really opened, it is only noted what would be started.
function setup({ isWindows, error }) {
  const started = [];
  const start = (file, args, options) => {
    started.push({ file, args, options });
    const child = Object.assign(new EventEmitter(), { unref: () => {} });
    process.nextTick(() => (error ? child.emit('error', error) : child.emit('spawn')));
    return child;
  };
  return { ...createDesktopShell({ start, isWindows }), started };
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
