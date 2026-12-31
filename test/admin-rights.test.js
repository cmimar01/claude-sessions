const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { allowsInline, canRunAsAdmin } = require('../backend/admin-rights');
const { createSessions } = require('../backend/sessions');
const { createStatus } = require('../backend/status');
const { createStore } = require('../backend/store');
const { claudeSetup, until } = require('./claude-setup');

const allowed = { setting: 3, policy: null, groups: '"S-1-5-32-544"' };
const adminCases = {
  'sudo inline for an administrator': [{}, true],
  'sudo in a new window': [{ setting: 1 }, false],
  'sudo never switched on': [{ setting: null }, false],
  'sudo forbidden by a policy': [{ policy: 0 }, false],
  'a user without the group': [{ groups: '"S-1-5-32-545"' }, false],
};
for (const [name, [changes, expected]] of Object.entries(adminCases)) {
  test(`administrator rights: ${name}`, () => assert.equal(allowsInline({ ...allowed, ...changes }), expected));
}

// Nobody could answer a question of Windows here.
async function whySkipped() {
  if (!(await canRunAsAdmin({ log: () => {} }))) return 'needs sudo of Windows';
  const key = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
  const answer = execFileSync('reg.exe', ['query', key, '/v', 'ConsentPromptBehaviorAdmin'], { encoding: 'utf8' });
  return /0x0\s/.test(answer) ? false : 'Windows would ask';
}

test('a session with administrator rights only restarts once its old claude is gone', async (t) => {
  const reason = await whySkipped();
  if (reason) return t.skip(reason);
  const setup = claudeSetup(t, { FAKE_CLAUDE_IGNORES_HANGUP: '1' });
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  const status = createStatus({ emit: () => {}, isRunning: () => true, onWorkingChange: () => {} });
  const sessions = createSessions({
    ...setup,
    store,
    status,
    hooks: { settingsFor: () => '{}' },
    emit: () => {},
    log: () => {},
    canRunAsAdmin: true,
  });
  setup.cleanUp(() => sessions.stopAll());
  store.setOptions({ runAsAdmin: true });
  const { id } = store.create({ name: 'Eins', cwd: setup.workDir });
  const starts = () => setup.claudeLog('start');
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => starts().length === 1);
  const { pid } = starts()[0];
  assert.throws(() => process.kill(pid, 'SIGKILL'), { code: 'EPERM' }, 'it has administrator rights');

  sessions.restart({ id });
  assert.deepEqual(sessions.runningIds(), [id]);
  await delay(1500);
  assert.equal(starts().length, 1, 'sudo has ended, but not claude');
  await until(() => starts().length === 2);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

  sessions.restart({ id });
  sessions.stop({ id });
  await delay(7000);
  assert.equal(starts().length, 2, 'stopped while it waited');
});
