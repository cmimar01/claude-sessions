const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { createNotify } = require('../backend/notify');
const { createStandby } = require('../backend/standby');

// Records what would be started. No test shows a toast or changes the power state.
function recorder() {
  const children = [];
  const fakeSpawn = (file, args, options) => {
    const child = Object.assign(new EventEmitter(), { file, args, options, written: '' });
    child.stdin = Object.assign(new EventEmitter(), {
      write: (text) => (child.written += text),
      end: () => (child.ended = true),
    });
    children.push(child);
    return child;
  };
  return { children, spawn: fakeSpawn };
}

function errorWithCode(code) {
  return Object.assign(new Error('mit geheimem Text'), { code, stack: undefined });
}

test('on Windows the toast gets its texts by environment variables only', () => {
  const { children, spawn } = recorder();
  const notify = createNotify({ platform: 'win32', spawn });
  notify({ title: 'Freigabe: $(calc)', body: "Bash: '; calc" });
  const [{ file, args, options }] = children;
  assert.equal(file, 'powershell.exe');
  assert.equal(options.windowsHide, true);
  assert.equal(options.env.CLAUDE_SESSIONS_TOAST_TITLE, 'Freigabe: $(calc)');
  assert.equal(options.env.CLAUDE_SESSIONS_TOAST_BODY, "Bash: '; calc");
  assert.doesNotMatch(args.join(' '), /calc/);
  assert.match(args.at(-1), /ToastNotificationManager/);
});

test('on Linux notify-send gets title and text, also if they look like options', () => {
  const { children, spawn } = recorder();
  createNotify({ platform: 'linux', spawn })({ title: '--help', body: 'Bash: ls' });
  assert.equal(children[0].file, 'notify-send');
  assert.deepEqual(children[0].args.slice(-3), ['--', '--help', 'Bash: ls']);
});

test('a very long text is cut, it would not fit into an environment variable', () => {
  const { children, spawn } = recorder();
  createNotify({ platform: 'win32', spawn })({ title: 'x', body: 'a'.repeat(100000) });
  assert.equal(children[0].options.env.CLAUDE_SESSIONS_TOAST_BODY, `${'a'.repeat(300)}…`);
});

test('a toast that fails is only logged, without its text', () => {
  const lines = [];
  const log = (line) => lines.push(line);
  const { children, spawn } = recorder();
  const notify = createNotify({ platform: 'win32', spawn, log });
  notify({ title: 'a', body: 'b' });
  children[0].emit('error', errorWithCode('ENOENT'));
  notify({ title: 'a', body: 'b' });
  children[1].emit('exit', 1);
  notify({ title: 'a', body: 'b' });
  children[2].emit('exit', 0);
  createNotify({
    platform: 'win32',
    log,
    spawn: () => {
      throw errorWithCode('ERR_INVALID_ARG_VALUE');
    },
  })({ title: 'a', body: 'b' });
  assert.deepEqual(lines, [
    'Benachrichtigung fehlgeschlagen: ENOENT',
    'Benachrichtigung fehlgeschlagen: Exit-Code 1',
    'Benachrichtigung fehlgeschlagen: ERR_INVALID_ARG_VALUE',
  ]);
});

test('on Windows one helper is started with the first work and told every change', () => {
  const { children, spawn } = recorder();
  const standby = createStandby({ platform: 'win32', spawn });
  standby.setActive(false);
  assert.equal(children.length, 0);
  standby.setActive(true);
  standby.setActive(false);
  standby.setActive(true);
  assert.equal(children.length, 1);
  const [{ file, args, options, written }] = children;
  assert.equal(file, 'powershell.exe');
  assert.equal(options.windowsHide, true);
  assert.equal(written, 'on\noff\non\n');
  assert.match(args.at(-1), /SetThreadExecutionState/);
});

test('on Linux systemd-inhibit runs only while there is work', () => {
  const { children, spawn } = recorder();
  const standby = createStandby({ platform: 'linux', spawn });
  standby.setActive(true);
  standby.setActive(true);
  assert.equal(children.length, 1);
  assert.equal(children[0].file, 'systemd-inhibit');
  // cat ends as soon as its input is closed, also because the backend has ended.
  assert.equal(children[0].args.at(-1), 'cat');
  standby.setActive(false);
  assert.equal(children[0].ended, true);
  standby.setActive(true);
  assert.equal(children.length, 2);
});

test('a helper that is missing or ends is logged and replaced with the next work', () => {
  const lines = [];
  const log = (line) => lines.push(line);
  for (const platform of ['win32', 'linux']) {
    const { children, spawn } = recorder();
    const standby = createStandby({ platform, spawn, log });
    standby.setActive(true);
    children[0].emit('error', errorWithCode('ENOENT'));
    children[0].stdin.emit('error', new Error('EPIPE'));
    standby.setActive(true);
    children[1].emit('exit', 1);
    standby.setActive(true);
    assert.equal(children.length, 3);
  }
  assert.deepEqual(lines.slice(0, 2), [
    'Standby lässt sich nicht verhindern: ENOENT',
    'Standby lässt sich nicht verhindern: Exit-Code 1',
  ]);
});

test('the Windows helper reads its input and ends with it', { skip: process.platform !== 'win32' }, async () => {
  const { children, spawn: record } = recorder();
  createStandby({ platform: 'win32', spawn: record }).setActive(true);
  const [{ file, args, options }] = children;
  // The same script, but the call that changes the power state is replaced by an output.
  const script = args.at(-1).replace(/\[void\]\$power::SetThreadExecutionState\((.+)\)/, 'Write-Output ($1)');
  assert.notEqual(script, args.at(-1));
  const helper = spawn(file, [...args.slice(0, -1), script], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    let output = '';
    [helper.stdout, helper.stderr].forEach((stream) => stream.on('data', (chunk) => (output += chunk)));
    helper.stdin.end('on\noff\n');
    const [code] = await once(helper, 'close');
    assert.equal(code, 0);
    assert.deepEqual(output.trim().split(/\s+/), ['2147483649', '2147483648']);
  } finally {
    helper.kill();
  }
});
