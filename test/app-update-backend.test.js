// An update of the app from the wish of the UI to the installer, with real processes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { readBackendInfo } = require('../backend/address');
const { connect } = require('../client/connection');
const { claudeSetup, isAlive, until } = require('./claude-setup');
const { endOwnProcesses } = require('./own-processes');
const { startReleaseServer } = require('./release-server');

const isWindows = process.platform === 'win32';

test('an update refused for running sessions leaves them alone, with consent the installer comes after them', async (t) => {
  const setup = claudeSetup(t);
  const { dir, dataDir, workDir, homeDir, claude, alivePids, runningClaudes } = setup;
  const recordFile = path.join(dir, 'record');
  const records = () =>
    fs.existsSync(recordFile) ? fs.readFileSync(recordFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  setup.cleanUp(() => endOwnProcesses(() => records().map(({ pid, at }) => ({ pid, seenAt: at }))));
  const releases = await startReleaseServer();
  setup.cleanUp(releases.close);
  const env = {
    ...setup.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    TEST_RELEASES_URL: releases.url,
    TEST_INSTALL_RECORD: recordFile,
    TEST_CLAUDE: JSON.stringify(claude),
  };
  // Stands for the process of the UI.
  const window = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  setup.cleanUp(() => window.kill('SIGKILL'));
  const script = path.join(__dirname, 'fixtures', 'update-backend.js');
  const backend = spawn(process.execPath, [script, dataDir], { env, stdio: 'ignore', windowsHide: true });
  setup.cleanUp(() => backend.kill('SIGKILL'));
  await until(() => readBackendInfo(dataDir));
  const ui = await connect({ kind: 'gui', dataDir });
  setup.cleanUp(() => ui.close());
  const states = [];
  ui.on('app-update-changed', ({ state }) => states.push(state));
  await until(async () => (await ui.call('list')).appUpdate.state === 'available');
  assert.equal(releases.requests.length, 1, 'nothing is loaded without the wish of the user');

  const id = await ui.call('create', { name: 'Eins', cwd: workDir });
  await ui.call('attach', { id, cols: 80, rows: 24 });
  await until(() => alivePids().length === 1);
  const wish = { pids: [window.pid], restart: true, endSessions: false };
  await assert.rejects(ui.call('install-app-update', wish), { code: 'sessions-running' });
  assert.deepEqual([alivePids().length, releases.requests.length], [1, 1]);

  await ui.call('install-app-update', { ...wish, endSessions: true });
  assert.deepEqual(states.slice(-2), ['downloading', 'installing']);
  if (backend.exitCode === null) await once(backend, 'exit');
  assert.equal(backend.exitCode, 0);
  assert.deepEqual([records(), isAlive(window.pid)], [[], true]);
  window.kill('SIGKILL');
  await until(() => records().length);
  const [{ args, alive }] = records();
  assert.deepEqual([args, alive], [isWindows ? ['--updated', '--force-run'] : [], []]);
  assert.deepEqual(await runningClaudes(), []);
});
