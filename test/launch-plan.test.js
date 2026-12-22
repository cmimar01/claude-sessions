const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findExecutables, launchPlan, setupShell } = require('../backend/launch-plan');

const isWindows = process.platform === 'win32';
const startCwd = path.resolve('project');
const plan = (...lines) => launchPlan(lines.join('\n'), startCwd);

test('a selection without a claude line has no plan', () => {
  assert.equal(plan('cd sub', 'git status'), null);
});

test('cd before claude sets the working directory without setup', () => {
  const { cwd, setup } = plan('cd sub', 'claude');
  assert.equal(cwd, path.resolve(startCwd, 'sub'));
  assert.deepEqual(setup, []);
});

test('worktree commands become setup and claude arguments keep the name apart', () => {
  const result = plan('git worktree add ../x', 'cd ../x', 'claude -n "My name" --plugin-dir p');
  assert.equal(result.name, 'My name');
  assert.deepEqual(result.claudeArgs, ['--plugin-dir', 'p']);
  assert.equal(result.cwd, path.resolve(startCwd, '../x'));
  assert.deepEqual(result.setup, ['git worktree add ../x', 'cd ../x']);
});

test('prose between commands is dropped', () => {
  const result = plan('Zuerst den Stand holen:', 'git fetch', '', 'Danach starten:', '  claude  ');
  assert.deepEqual(result.setup, ['git fetch']);
  assert.equal(result.claudeLine, 'claude');
});

test('lines after the last claude line are dropped', () => {
  const result = plan('git fetch', 'claude', 'cd elsewhere', 'git status');
  assert.equal(result.cwd, startCwd);
  assert.deepEqual(result.setup, ['git fetch']);
  assert.equal(result.claudeLine, 'claude');
});

test('looking up all commands at once finds the same as one by one', async () => {
  const node = isWindows ? 'NODE' : 'node';
  const lines = ['git fetch', `${node} -v`, `"${process.execPath}" -v`, 'nosuchcommand x', './git x', `${__dirname} x`];
  const selection = [...lines, 'claude'].join('\n');
  const { setup } = launchPlan(selection, startCwd, { isExecutable: await findExecutables(selection) });
  assert.deepEqual(setup, lines.slice(0, 3));
  assert.deepEqual(setup, launchPlan(selection, startCwd).setup);
});

test('commands and home folder are taken from the given environment', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, isWindows ? 'mytool.foo' : 'mytool'), '');
  fs.writeFileSync(path.join(dir, 'pwsh.exe'), '');
  // A copy of the environment of Windows has the name in this case.
  const env = isWindows ? { Path: dir, PathExt: '.FOO;.EXE' } : { PATH: dir };
  const selection = 'git x\nmytool x\ncd ~/sub\nclaude';
  const expected = { cwd: path.join(dir, 'sub'), setup: ['mytool x', 'cd ~/sub'] };
  for (const isExecutable of [undefined, await findExecutables(selection, env)]) {
    const { cwd, setup } = launchPlan(selection, startCwd, { env, homeDir: dir, isExecutable });
    assert.deepEqual({ cwd, setup }, expected);
  }
  if (!isWindows) return;
  assert.equal(setupShell(['x'], env)[0], 'pwsh.exe');
  assert.equal(setupShell(['x'], { Path: path.join(dir, 'missing') })[0], 'powershell.exe');
});

test('PowerShell setup stops after a failing command', { skip: !isWindows && 'PowerShell setup is Windows only' }, () => {
  const [shell, args] = setupShell(['git no-such-command', 'Write-Output reached']);
  assert.equal(args.at(-2), '-EncodedCommand');
  assert.equal(
    Buffer.from(args.at(-1), 'base64').toString('utf16le'),
    'git no-such-command\nif (-not $?) { exit 1 }\nWrite-Output reached\nif (-not $?) { exit 1 }',
  );
  const run = spawnSync(shell, args, { encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stdout, /reached/);
});

test('sh setup starts with set -e', { skip: isWindows && 'sh setup is used outside Windows only' }, () => {
  assert.deepEqual(setupShell(['git fetch', 'cd x']), ['sh', ['-c', 'set -e\ngit fetch\ncd x']]);
});
