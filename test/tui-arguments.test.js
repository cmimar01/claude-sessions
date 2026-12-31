const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { answerTo, sessionIn } = require('../tui/arguments');
const { endBackend } = require('../client/connection');
const { version } = require('../package.json');
const { isolatedEnv } = require('./isolated-env');

const startPath = path.join(__dirname, '..', 'tui', 'start.js');

test('without arguments the terminal UI starts', () => {
  assert.equal(answerTo([]), null);
});

test('with the id of a session the terminal UI starts there', () => {
  assert.equal(answerTo(['--session', 'a-1']), null);
  assert.equal(sessionIn(['--session', 'a-1']), 'a-1');
  assert.equal(sessionIn([]), null);
  for (const args of [['--session'], ['--session', ''], ['--session', '--help']]) {
    const { text, exitCode } = answerTo(args);
    assert.equal(exitCode, 2);
    assert.match(text, /^Nach --session fehlt die Kennung/);
  }
  assert.deepEqual([answerTo(['--background']), answerTo(['--background', 'x']).exitCode], [null, 2]);
  assert.match(answerTo(['--session', 'a', 'b']).text, /^Unbekanntes Argument: b\n/);
});

test('version and help are only printed', () => {
  assert.deepEqual(answerTo(['--version']), { text: version, exitCode: 0 });
  const { text, exitCode } = answerTo(['--help']);
  assert.equal(exitCode, 0);
  assert.match(text, /^Aufruf: claude-sessions /m);
  ['--help', '--version', '--session', '--background'].forEach((option) => assert.ok(text.includes(option), option));
});

test('an unknown argument is an error with the help, also beside a known one', () => {
  for (const args of [['--versoin'], ['start'], [''], ['--version', '-x'], ['constructor']]) {
    const { text, exitCode } = answerTo(args);
    assert.equal(exitCode, 2);
    assert.ok(text.startsWith(`Unbekanntes Argument: ${args.at(-1)}\n`), text);
    assert.ok(text.endsWith(answerTo(['--help']).text));
  }
});

test('answers go to the output, errors to the one for errors, and neither needs a terminal', () => {
  const run = (...args) => spawnSync(process.execPath, [startPath, ...args], { encoding: 'utf8', windowsHide: true });
  const known = run('--version');
  assert.deepEqual([known.status, known.stdout, known.stderr], [0, `${version}\n`, '']);
  const unknown = run('--nein');
  assert.deepEqual([unknown.status, unknown.stdout], [2, '']);
  assert.match(unknown.stderr, /^Unbekanntes Argument: --nein\n/);
  const started = run();
  assert.equal(started.status, 1);
  assert.match(started.stderr, /läuft nur in einem Terminal/);
});

test('--background starts the backend and ends, also if it runs already', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const dataDir = path.join(dir, 'data');
  t.after(async () => {
    await endBackend({ dataDir, takeOver: true, endSessions: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const env = isolatedEnv({ homeDir: dir, tempDir: dir, dataDir });
  const run = () => spawnSync(process.execPath, [startPath, '--background'], { env, encoding: 'utf8', windowsHide: true });
  const pid = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'backend.json'), 'utf8')).pid;
  assert.deepEqual([run().status, run().stderr], [0, '']);
  const first = pid();
  assert.equal(run().status, 0);
  assert.equal(pid(), first);
});

// Plain Node.js is enough for that: Electron is only loaded for the window.
test('the program of the window starts the terminal UI with --tui and passes on what follows', () => {
  const mainPath = path.join(__dirname, '..', 'main.js');
  const run = (...args) => spawnSync(process.execPath, [mainPath, ...args], { encoding: 'utf8', windowsHide: true });
  const known = run('--no-sandbox', '--tui', '--version');
  assert.deepEqual([known.status, known.stdout, known.stderr], [0, `${version}\n`, '']);
  assert.equal(run('--tui', '--nein').status, 2);
  assert.match(run('--tui').stderr, /läuft nur in einem Terminal/);
});
