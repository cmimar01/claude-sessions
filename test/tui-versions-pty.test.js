// The terminal UI with a real backend of another version, and with one that has found a new version of the app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { readBackendInfo } = require('../backend/address');
const { endBackend } = require('../client/connection');
const { version } = require('../package.json');
const { until } = require('./claude-setup');
const { endOwnProcesses } = require('./own-processes');
const { startReleaseServer } = require('./release-server');
const { ANSWERABLE_MS, fixture, openShell } = require('./tui-shell');

const isWindows = process.platform === 'win32';

async function answer({ proc, screen }, question, key) {
  await until(() => screen().includes(question));
  await delay(ANSWERABLE_MS);
  proc.write(key);
}

test('the terminal UI replaces a backend of another version only if the user agrees', async (t) => {
  const shell = await openShell(t, { version: '0.1.0' });
  const { proc, screen, dataDir } = shell;
  const question = 'Es läuft noch das Backend der Version 0.1.0 mit 1';
  shell.cleanUp(() => endBackend({ dataDir, takeOver: true, endSessions: true }));
  await shell.startTui(question);
  await answer(shell, question, 'n');
  await until(() => screen().includes('─ Eins ─'));
  assert.equal(readBackendInfo(dataDir).version, '0.1.0');
  assert.equal(shell.alivePids().length, 1);
  await delay(ANSWERABLE_MS);
  proc.write('x');
  assert.equal(await shell.untilEnded(), '0');

  await shell.startTui(question);
  await answer(shell, question, 'j');
  await until(() => readBackendInfo(dataDir)?.version === version && screen().includes('─ Eins ─'));
  await until(async () => (await shell.runningClaudes()).length === 0);
  await delay(ANSWERABLE_MS);
  proc.write('x');
  assert.equal(await shell.untilEnded(), '0');
});

test('the terminal UI updates the app: it asks, ends and leaves the rest to a silent installer', async (t) => {
  const releases = await startReleaseServer();
  t.after(releases.close);
  let recordFile;
  const records = () =>
    fs.existsSync(recordFile) ? fs.readFileSync(recordFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  function startBackend({ dir, dataDir, homeDir, claude, env, cleanUp }) {
    recordFile = path.join(dir, 'record');
    cleanUp(() => endOwnProcesses(() => records().map(({ pid, at }) => ({ pid, seenAt: at }))));
    return spawn(process.execPath, [fixture('update-backend.js'), dataDir], {
      env: {
        ...env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        TEST_RELEASES_URL: releases.url,
        TEST_INSTALL_RECORD: recordFile,
        TEST_CLAUDE: JSON.stringify(claude),
      },
      stdio: 'ignore',
      windowsHide: true,
    });
  }
  const shell = await openShell(t, { startBackend });
  const { pid, ppid } = await shell.startTui('Version 0.7.0 ist da');
  shell.proc.write('v');
  const question = 'Auf Version 0.7.0 aktualisieren und alle Sessions';
  await answer(shell, question, 'n');
  await until(() => !shell.screen().includes(question));
  assert.deepEqual([shell.alivePids().length, releases.requests.length], [1, 1]);
  await delay(ANSWERABLE_MS);
  shell.proc.write('v');
  await answer(shell, question, 'j');
  assert.equal(await shell.untilEnded(), '0');
  assert.match(shell.screen().replaceAll('\n', ''), /Claude Sessions wird jetzt auf Version 0\.7\.0 aktualisiert\./);
  await until(() => records().length);
  const [{ args, pids, alive }] = records();
  assert.deepEqual([args, alive], [isWindows ? ['--updated', '/S'] : [], []]);
  assert.deepEqual(pids.slice(1), [pid, ppid], 'also for the end of tui/start.js, by which the command starts');
  assert.deepEqual(await shell.runningClaudes(), []);
});
