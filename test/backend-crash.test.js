// What becomes of the claude processes if the backend is killed. All processes here are started by the tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { readBackendInfo } = require('../backend/address');
const { isAlive } = require('../backend/processes');
const { connect } = require('../client/connection');
const { claudeSetup, until } = require('./claude-setup');
const { recordedProcesses, runningOwnProcesses, untilGone } = require('./own-processes');

const backendProcess = path.join(__dirname, 'fixtures', 'backend-process.js');

function openBackends(t, env) {
  const setup = claudeSetup(t, env);
  const { dataDir, homeDir, imageDir, claude } = setup;
  const file = path.join(dataDir, 'running.json');

  async function startBackend() {
    const before = readBackendInfo(dataDir)?.pid;
    const args = [backendProcess, JSON.stringify({ dataDir, homeDir, imageDir, claude, env: setup.env })];
    const child = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true });
    const exited = once(child, 'exit');
    const kill = async () => {
      child.kill('SIGKILL');
      await exited;
    };
    setup.cleanUp(kill);
    await until(() => (readBackendInfo(dataDir)?.pid ?? before) !== before);
    const ui = await connect({ kind: 'gui', dataDir });
    setup.cleanUp(() => ui.close());
    return { ui, kill, exited };
  }

  // Also those that have not logged anything yet.
  return { ...setup, file, startBackend, recorded: () => recordedProcesses(dataDir) };
}

const attach = (ui, id) => ui.call('attach', { id, cols: 80, rows: 24 });

test('no claude outlives a backend that is killed right after starting it, once the next one answers', async (t) => {
  const setup = openBackends(t);
  const { dataDir, workDir, file, startBackend, recorded } = setup;
  for (let round = 0; round < 3; round++) {
    const { ui, kill } = await startBackend();
    const ids = await Promise.all(Array.from({ length: 6 }, () => ui.call('create', { name: 'Eins', cwd: workDir })));
    await Promise.all(ids.map((id) => attach(ui, id)));
    const started = recorded();
    assert.equal(started.length, 6);
    await kill();
    const next = await startBackend();
    assert.deepEqual((await next.ui.call('list')).running, []);
    assert.deepEqual(await runningOwnProcesses(started), []);
    assert.equal(fs.existsSync(file), false);
    await next.ui.call('shutdown');
    // Until then it still holds the folder, and a new one would end at once. `connect` would start another.
    await next.exited;
  }
});

test('a claude that ignores the end of its terminal is gone before its session can start again', async (t) => {
  const setup = openBackends(t, { FAKE_CLAUDE_IGNORES_HANGUP: '1' });
  const first = await setup.startBackend();
  const id = await first.ui.call('create', { name: 'Eins', cwd: setup.workDir });
  await attach(first.ui, id);
  await until(() => setup.claudeLog('start').length === 1);
  const started = setup.recorded();
  await first.kill();
  // Windows itself ends it after some seconds, and asking who has the number can take as long.
  assert.equal(isAlive(started[0].pid), true, 'it does not end by itself at once');

  const next = await setup.startBackend();
  assert.deepEqual(await runningOwnProcesses(started), []);
  assert.equal((await attach(next.ui, id)).running, true);
  assert.ok(setup.recorded()[0].seenAt > started[0].seenAt);
  await next.ui.call('shutdown');
  assert.equal(fs.existsSync(setup.file), false);
});

test('a session whose old process may still run says so instead of starting a second one', async (t) => {
  const { dataDir, workDir, homeDir, imageDir, claude, env, cleanUp, claudeLog } = claudeSetup(t);
  const { startSessionBackend } = require('../backend/index');
  const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const id = crypto.randomUUID();
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ sessions: [{ id, name: 'Eins', cwd: workDir }] }));
  const entry = { pid: old.pid, backendPid: 1, id, claudeId: id, startedAt: 0 };
  const backend = await startSessionBackend({
    dataDir,
    homeDir,
    imageDir,
    claude,
    env,
    notify: () => {},
    standby: { setActive: () => {} },
    endLeftovers: async () => [entry],
  });
  cleanUp(async () => {
    old.kill('SIGKILL');
    await backend.sessions.stopAll();
    backend.stop();
    await backend.ended;
  });
  const answer = await backend.sessions.attach({ id, cols: 80, rows: 24 });
  assert.equal(answer.running, false);
  assert.match(answer.snapshot.replace(/\s+/g, ' '), new RegExp(`Prozess ${old.pid} .*Prüfe zuerst`));
  assert.deepEqual(claudeLog('start'), []);

  const seenAt = Date.now();
  old.kill('SIGKILL');
  await untilGone([{ pid: old.pid, seenAt }]);
  assert.equal((await backend.sessions.attach({ id, cols: 80, rows: 24 })).running, true);
});
