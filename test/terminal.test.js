const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { spawnTerminal } = require('../backend/terminal');
const { until } = require('./claude-setup');

const onWindows = { skip: process.platform !== 'win32' };

// Replaces the helper of node-pty that lists the processes of a console, and records whom the backend would kill.
function spawnNode(t, script, answer, options) {
  const helpers = [];
  const killed = [];
  const lines = [];
  const kill = process.kill.bind(process);
  t.mock.method(childProcess, 'fork', (_file, [pid], forkOptions) => {
    const helper = Object.assign(new EventEmitter(), { kill: () => {}, forkOptions });
    helpers.push(helper);
    setImmediate(() => answer(helper, Number(pid)));
    return helper;
  });
  const proc = spawnTerminal(process.execPath, ['-e', script], {
    cols: 80,
    rows: 24,
    cwd: process.cwd(),
    env: process.env,
    log: (line) => lines.push(line),
    ...options,
  });
  t.mock.method(process, 'kill', (pid, signal) => {
    if (signal !== 0) killed.push(pid);
    return kill(pid, signal);
  });
  let hasExited = false;
  let output = '';
  proc.onExit(() => (hasExited = true));
  proc.onData((data) => (output += data));
  return { proc, helpers, killed, lines, hasExited: () => hasExited, isReady: () => output.includes('bereit') };
}

const listOf = (helper, pid) => helper.emit('message', { consoleProcessList: [pid] });
const isReleased = () => !process.getActiveResourcesInfo().includes('MessagePort');
const running = 'console.log("bereit"); setInterval(() => {}, 1000)';

test('nobody is killed after a process has ended by itself, but its console is released', onWindows, async (t) => {
  const { killed, helpers, hasExited } = spawnNode(t, 'console.log("bereit")', listOf);
  await until(hasExited);
  await until(isReleased);
  assert.deepEqual(killed, []);
  assert.equal(helpers.length, 0);
});

// node-pty learns of the end up to a second before it reports it, and the number of the process is free from then on.
test('a kill between the end of a process and its report looks for nobody', onWindows, async (t) => {
  const { proc, killed, helpers, hasExited } = spawnNode(t, 'console.log("bereit")', listOf);
  const agent = proc._agent;
  const noteEnd = agent._$onProcessExit;
  agent._$onProcessExit = (exitCode) => {
    noteEnd(exitCode);
    proc.kill();
  };
  await until(hasExited);
  assert.equal(helpers.length, 0);
  assert.deepEqual(killed, []);
});

// The backend has no console that the helper could share, so Windows would open one on the screen.
test('kill ends every process of the console, without showing a window', onWindows, async (t) => {
  const { proc, helpers, killed, isReady, hasExited } = spawnNode(t, running, (helper) =>
    helper.emit('message', { consoleProcessList: [proc.pid] }),
  );
  await until(isReady);
  proc.kill();
  await until(hasExited);
  assert.deepEqual(killed, [proc.pid]);
  assert.equal(helpers[0].forkOptions.windowsHide, true);
});

test('a helper that fails ends nothing, and nobody is killed once the process is gone', onWindows, async (t) => {
  const fail = (helper) => helper.emit('error', Object.assign(new Error('x'), { code: 'EMFILE', stack: undefined }));
  const { proc, killed, lines, isReady, hasExited } = spawnNode(t, running, fail, { listTimeoutMs: 1500 });
  await until(isReady);
  proc.kill();
  await until(hasExited);
  await new Promise((resolve) => setTimeout(resolve, 1600));
  assert.deepEqual(killed, []);
  assert.deepEqual(lines, ['Prozesse der Konsole nicht lesbar: EMFILE']);
});

// node-pty stops reading a second after the kill and reports that as the exit, also if the process still runs.
test('a process that outlives its console has only exited once it is gone, and is still ended', onWindows, async (t) => {
  const stubborn = `process.on('SIGHUP', () => {}); ${running}`;
  const { proc, killed, isReady } = spawnNode(t, stubborn, () => {}, { listTimeoutMs: 2000 });
  const exits = [];
  proc.onExit(({ exitCode }) => exits.push(exitCode));
  await until(isReady);
  proc.kill();
  await until(() => exits.length);
  assert.deepEqual(killed, [proc.pid]);
  await until(isReleased);
  assert.deepEqual(exits.map(Number.isInteger), [true]);
});

test('errors of the pipes and the thread of node-pty end nothing', onWindows, async (t) => {
  const { proc, lines, isReady, hasExited } = spawnNode(t, running, listOf);
  const agent = proc._agent;
  const broken = Object.assign(new Error('getippter Text'), { code: 'EPIPE', stack: undefined });
  agent.outSocket.emit('error', broken);
  await until(isReady);
  for (const source of [agent.inSocket, agent.outSocket, agent._conoutSocketWorker._worker]) source.emit('error', broken);
  assert.equal(lines.length, 4);
  assert.equal(lines[1], 'Eingabe ins Terminal abgebrochen: EPIPE');
  proc.kill();
  agent.inSocket.emit('error', broken);
  await until(hasExited);
  agent.inSocket.emit('error', broken);
  assert.equal(lines.length, 4, 'the input pipe breaks with every kill, which is not logged');
});

test('calls node-pty has put off until the first output cannot throw there', onWindows, async (t) => {
  const { proc, hasExited, lines } = spawnNode(t, running, listOf);
  t.mock.method(proc._agent._ptyNative, 'resize', () => {
    throw new Error('resize');
  });
  proc.resize(90, 30);
  proc.kill();
  await until(hasExited);
  assert.deepEqual(lines, []);
});
