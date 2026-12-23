const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createToolsUpdate } = require('../backend/tools-update');
const { claudeSetup, until } = require('./claude-setup');

const state = {
  cli: '1.0.0',
  newCli: '1.1.0',
  plugins: { 'a@m': '1', 'b@m': '5', 'c@synced': '3' },
  newPlugins: { 'a@m': '2' },
  marketplaces: ['m'],
};
const readCommands = ['--version', 'plugin list --json', 'plugin marketplace list --json'];

function openUpdate(t, changes, options) {
  const setup = claudeSetup(t);
  const file = path.join(setup.dir, 'tools.json');
  fs.writeFileSync(file, JSON.stringify({ ...state, ...changes }));
  const progress = [];
  const ended = [];
  let checks = 0;
  const toolsUpdate = createToolsUpdate({
    claude: setup.claude,
    env: { ...setup.env, FAKE_CLAUDE_TOOLS: file },
    homeDir: setup.homeDir,
    emit: (event, { text, result }) => {
      if (event === 'update-tools-ended') ended.push(result);
      else progress.push([event, text]);
    },
    startupContext: { check: async () => void checks++, outdatedIds: () => (checks ? ['x', 'y'] : []) },
    ...options,
  });
  const commands = () => setup.claudeLog('command').map(({ command }) => command);
  const updateCommands = () => commands().filter((command) => !readCommands.includes(command));
  return { ...setup, toolsUpdate, progress, ended, commands, updateCommands, file };
}

test('updates claude, the marketplaces and their plugins and returns what has changed', async (t) => {
  const { toolsUpdate, progress, commands, updateCommands, claudeLog, homeDir } = openUpdate(t);
  const result = await toolsUpdate.update();
  assert.deepEqual(result, { changes: ['Claude Code: 1.0.0 → 1.1.0', 'a@m: 1 → 2'], failures: [], outdatedCount: 2 });
  const updates = ['update', 'plugin marketplace update', 'plugin update a@m', 'plugin update b@m'];
  assert.deepEqual(updateCommands(), updates);
  assert.deepEqual(commands().slice(0, 3).sort(), [...readCommands].sort());
  assert.deepEqual(
    progress,
    ['1/4 Claude Code', '2/4 Marketplaces', '3/4 a@m', '4/4 b@m'].map((text) => ['update-tools-progress', text]),
  );
  const [{ cwd, childSession }] = claudeLog('command');
  assert.deepEqual([cwd, childSession], [homeDir, undefined]);
});

test('every end is reported with the result, also after a failure and for a second update', async (t) => {
  const { toolsUpdate, ended, file } = openUpdate(t, { plugins: {} });
  const first = await toolsUpdate.update();
  assert.deepEqual(ended, [first]);
  fs.writeFileSync(file, JSON.stringify({ ...state, failing: ['--version'] }));
  const second = await toolsUpdate.update();
  assert.match(second.error, /^Versionen nicht lesbar/);
  assert.deepEqual(ended, [first, second]);

  const startupContext = { check: () => Promise.reject(new Error('kaputt')) };
  const logged = [];
  const failing = openUpdate(t, { plugins: {} }, { startupContext, log: (text) => logged.push(text) });
  assert.deepEqual(await failing.toolsUpdate.update(), { error: 'kaputt' }, 'as an answer, so that it shows only once');
  assert.deepEqual(failing.ended, [{ error: 'kaputt' }]);
  assert.match(logged.join(), /^Aktualisierung fehlgeschlagen/);
});

test('a failing step is reported and the others still run', async (t) => {
  const { toolsUpdate, commands } = openUpdate(t, { failing: ['update', 'plugin update a@m'] });
  const { changes, failures } = await toolsUpdate.update();
  assert.deepEqual(changes, []);
  assert.deepEqual(failures, ['Claude Code: update geht nicht', 'a@m: plugin update a@m geht nicht']);
  assert.ok(commands().includes('plugin update b@m'));
});

test('a plugin that its marketplace no longer lists is removed instead of updated', async (t) => {
  const { toolsUpdate, commands } = openUpdate(t, { orphaned: ['b@m'] });
  const { changes, failures } = await toolsUpdate.update();
  assert.deepEqual([changes.at(-1), failures], ['b@m: 5 → entfernt', []]);
  assert.ok(commands().includes('plugin uninstall --scope user b@m'));
  assert.ok(!commands().includes('plugin update b@m'));
});

for (const [command, label] of [
  ['--version', 'claude --version'],
  ['plugin list --json', 'claude plugin list'],
  ['plugin marketplace list --json', 'claude plugin marketplace list'],
]) {
  test(`nothing is updated if this fails: ${command}`, async (t) => {
    const { toolsUpdate, updateCommands } = openUpdate(t, { failing: [command] });
    assert.deepEqual(await toolsUpdate.update(), { error: `Versionen nicht lesbar: ${label}: ${command} geht nicht` });
    assert.deepEqual(updateCommands(), []);
    assert.equal(toolsUpdate.isRunning(), false);
  });
}

test('who asks during an update gets the result of the same one', async (t) => {
  const { toolsUpdate, commands } = openUpdate(t, { plugins: {} });
  assert.equal(toolsUpdate.isRunning(), false);
  const both = [toolsUpdate.update(), toolsUpdate.update()];
  assert.equal(toolsUpdate.isRunning(), true);
  const [first, second] = await Promise.all(both);
  assert.equal(first, second);
  assert.equal(commands().filter((command) => command === 'update').length, 1);
  assert.equal(toolsUpdate.isRunning(), false);
});

test('a step that takes too long is ended and reported, the others still run', async (t) => {
  // Long enough for the other commands on a slow machine.
  const { toolsUpdate, commands, claudesGone } = openUpdate(t, { updateWaitsFor: 'never' }, { commandTimeoutMs: 5000 });
  const { changes, failures } = await toolsUpdate.update();
  assert.deepEqual(failures, ['Claude Code: Dauerte zu lange und wurde abgebrochen.']);
  assert.deepEqual(changes, ['a@m: 1 → 2']);
  assert.ok(commands().includes('plugin update b@m'));
  await claudesGone();
});

test('the step that is running can be sent again, before and after there is none', async (t) => {
  const { toolsUpdate, progress } = openUpdate(t, { plugins: {} });
  toolsUpdate.sendProgress();
  assert.deepEqual(progress, []);
  const update = toolsUpdate.update();
  await until(() => progress.length === 1);
  toolsUpdate.sendProgress();
  assert.deepEqual(progress[1], progress[0]);
  await update;
  const { length } = progress;
  toolsUpdate.sendProgress();
  assert.equal(progress.length, length);
});

test('the update no longer counts as running after its commands, even if the check hangs', async (t) => {
  let isChecking = false;
  const startupContext = {
    check: () => {
      isChecking = true;
      return new Promise(() => {});
    },
  };
  const { toolsUpdate } = openUpdate(t, { plugins: {} }, { startupContext });
  void toolsUpdate.update();
  await until(() => isChecking);
  assert.equal(toolsUpdate.isRunning(), false);
});

test('after the end of the backend no further command starts', async (t) => {
  const gate = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-')), 'gate');
  t.after(() => fs.rmSync(path.dirname(gate), { recursive: true, force: true }));
  const { toolsUpdate, progress, updateCommands, claudesGone } = openUpdate(t, { updateWaitsFor: gate });
  const update = toolsUpdate.update();
  await until(() => progress.length === 1);
  toolsUpdate.stop();
  fs.writeFileSync(gate, '');
  assert.match((await update).error, /beendet/);
  await claudesGone();
  assert.deepEqual(updateCommands(), ['update']);
});
