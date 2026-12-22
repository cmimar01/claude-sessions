const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createRunningFile, endLeftovers, findLeftovers } = require('../backend/leftovers');
const processes = require('../backend/processes');
const { isAlive } = require('../backend/processes');
const { until } = require('./claude-setup');

const claudeId = '0b7c1f5e-3c1d-4c39-9f0a-5a4d5d0e7a11';
const oldBackend = 900;
const recordedAt = 1_000_000;
const claudeEntry = { pid: 1000, backendPid: oldBackend, id: 'a', claudeId, startedAt: recordedAt };
const setupEntry = { ...claudeEntry, claudeId: null };
const claudeProcess = { pid: 1000, parentPid: 1, startedAt: 5, commandLine: `claude.exe --resume ${claudeId} --settings {}` };
const setupProcess = { pid: 1000, parentPid: oldBackend, startedAt: recordedAt + 1500, commandLine: 'powershell.exe' };

const pidsToEnd = (entry, table) => findLeftovers([entry], table, 1).toEnd.map(({ pid }) => pid);

const identityCases = {
  'claude with the recorded PID and its session id is ours': [claudeEntry, claudeProcess, [1000]],
  'another program with the PID of claude is not': [claudeEntry, { ...claudeProcess, commandLine: 'notepad.exe' }, []],
  'claude with another session is not': [
    claudeEntry,
    { ...claudeProcess, commandLine: 'claude.exe --resume 11111111-3c1d-4c39-9f0a-5a4d5d0e7a11' },
    [],
  ],
  'claude with the session but another PID is not': [claudeEntry, { ...claudeProcess, pid: 1001 }, []],
  'a command line that cannot be read proves nothing': [claudeEntry, { ...claudeProcess, commandLine: null }, []],
  'an id that is none proves nothing': [{ ...claudeEntry, claudeId: 'a' }, claudeProcess, []],
  'a setup of the old backend at the recorded time is ours': [setupEntry, setupProcess, [1000]],
  'one of another parent is not': [setupEntry, { ...setupProcess, parentPid: 901 }, []],
  'one from another time is not': [setupEntry, { ...setupProcess, startedAt: recordedAt + 2001 }, []],
};

for (const [name, [entry, found, expected]] of Object.entries(identityCases)) {
  test(name, () => assert.deepEqual(pidsToEnd(entry, [found]), expected));
}

test('children go too, but none that is older than its parent, and nothing this backend was started from', () => {
  const child = (pid, parentPid, startedAt = 10) => ({ pid, parentPid, startedAt, commandLine: null });
  const table = [
    claudeProcess,
    child(1001, 1000),
    child(1002, 1001),
    child(1003, 1000, 1),
    child(2000, 1000),
    child(2001, 2000),
    child(2002, 2000),
    child(3000, 1),
  ];
  const { toEnd } = findLeftovers([claudeEntry], table, 2001);
  assert.deepEqual(toEnd.map(({ pid }) => pid).sort(), [1000, 1001, 1002]);
});

test('only a claude that may be ours and cannot be proven keeps its session from starting', () => {
  const uncertain = (entry, found) => findLeftovers([entry], found ? [found] : [], 1).uncertain;
  assert.deepEqual(uncertain(claudeEntry, { ...claudeProcess, commandLine: null }), [claudeEntry]);
  assert.deepEqual(uncertain(claudeEntry, { ...claudeProcess, commandLine: 'notepad.exe' }), []);
  assert.deepEqual(uncertain(claudeEntry, null), []);
});

function openFolder(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const children = [];
  t.after(async () => {
    children.forEach((child) => child.kill('SIGKILL'));
    await until(() => children.every(({ exitCode, signalCode }) => exitCode !== null || signalCode !== null));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
  });
  const logged = [];
  const file = path.join(dataDir, 'running.json');
  // Stays until it is ended. With `args` in its command line, as claude has its session id.
  async function startProcess(code = 'setInterval(() => {}, 1000)', ...args) {
    const child = spawn(process.execPath, ['-e', `${code}; console.log('up')`, ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    children.push(child);
    await once(child.stdout, 'data');
    return child;
  }
  return {
    dataDir,
    file,
    logged,
    log: (text) => logged.push(text),
    startProcess,
    leave: (...entries) => fs.writeFileSync(file, JSON.stringify({ pid: oldBackend, processes: entries })),
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
  };
}

test('the file names the processes that run and is gone with the last one', (t) => {
  const { dataDir, file, log, read } = openFolder(t);
  const running = createRunningFile({ dataDir, log });
  const removeFirst = running.add({ pid: 11, id: 'a', claudeId });
  // Windows can give the number away again before the end of the first has been reported.
  const removeSecond = running.add({ pid: 11, id: 'b', claudeId: null });
  assert.equal(read().pid, process.pid);
  removeFirst();
  const [entry] = read().processes;
  assert.ok(Math.abs(entry.startedAt - Date.now()) < 5000);
  assert.deepEqual({ ...entry, startedAt: 0 }, { pid: 11, backendPid: process.pid, id: 'b', claudeId: null, startedAt: 0 });
  removeSecond();
  assert.deepEqual(fs.readdirSync(dataDir), []);
  assert.equal(fs.existsSync(file), false);
});

test('a file that cannot be written is logged and stops nothing', (t) => {
  const { dataDir, file, log, logged } = openFolder(t);
  fs.mkdirSync(path.join(file, 'x'), { recursive: true });
  createRunningFile({ dataDir, log }).add({ pid: 11, id: 'a', claudeId })();
  assert.ok(logged.length > 0);
});

test('without a file, or if all have ended, nothing is looked up', async (t) => {
  const { dataDir, file, log, leave, startProcess } = openFolder(t);
  const lookUp = { ...processes, readProcesses: () => assert.fail('looked up') };
  assert.deepEqual(await endLeftovers({ dataDir, log, processes: lookUp }), []);
  const child = await startProcess();
  child.kill('SIGKILL');
  await once(child, 'exit');
  leave({ ...claudeEntry, pid: child.pid });
  assert.deepEqual(await endLeftovers({ dataDir, log, processes: lookUp }), []);
  assert.equal(fs.existsSync(file), false);
});

test('a survivor is ended with its children, a foreign process with a recorded PID lives on', async (t) => {
  const { dataDir, leave, log, logged, startProcess } = openFolder(t);
  const withChild = `
    const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true });
    require('fs').writeFileSync(process.argv[1], String(child.pid));
    setInterval(() => {}, 1000)`;
  const pidFile = path.join(dataDir, 'child');
  const [ours, foreign] = await Promise.all([startProcess(withChild, pidFile, '--resume', claudeId), startProcess()]);
  const childPid = Number(fs.readFileSync(pidFile, 'utf8'));
  const otherId = crypto.randomUUID();
  leave({ ...claudeEntry, pid: ours.pid }, { ...claudeEntry, id: 'b', pid: foreign.pid, claudeId: otherId });

  assert.deepEqual(await endLeftovers({ dataDir, log, timeoutMs: 20000 }), []);
  assert.deepEqual([ours.pid, childPid, foreign.pid].map(isAlive), [false, false, true]);
  assert.ok(logged.some((text) => text.includes(String(ours.pid))));
});

test('a process whose time has changed since the lookup is not ended', async (t) => {
  const { startProcess } = openFolder(t);
  const { pid } = await startProcess();
  const [found] = (await processes.readProcesses([pid], 20000)).filter((entry) => entry.pid === pid);
  assert.match(found.commandLine, /setInterval/);
  assert.ok(Math.abs(found.startedAt - Date.now()) < 10000);
  assert.equal(found.parentPid, process.pid);
  // Linux compares the ticks from which the time is reckoned.
  const earlier = { ...found, startedAt: found.startedAt - 1000, startTicks: found.startTicks - 100 };
  await processes.endProcesses([earlier], 20000);
  await delay(100);
  assert.equal(isAlive(pid), true);
});

test('if the lookup fails nothing is ended and the session has to wait until the process is gone', async (t) => {
  const { dataDir, leave, log, logged, startProcess } = openFolder(t);
  const child = await startProcess(undefined, claudeId);
  const entry = { ...claudeEntry, pid: child.pid };
  leave(entry);
  const failing = { ...processes, readProcesses: async () => assert.fail('no access') };
  const blocked = await endLeftovers({ dataDir, log, processes: failing });
  assert.deepEqual(blocked, [entry]);
  assert.equal(isAlive(child.pid), true);
  assert.equal(logged.length, 2);

  const running = createRunningFile({ dataDir, log, blocked });
  assert.equal(running.blockingPid('a'), child.pid);
  assert.equal(running.blockingPid('b'), undefined);
  running.add({ pid: 11, id: 'b', claudeId })();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'running.json'))).processes, [entry], 'the next backend tries again');
  child.kill('SIGKILL');
  await until(() => !isAlive(child.pid));
  assert.equal(running.blockingPid('a'), undefined);
  assert.equal(fs.existsSync(path.join(dataDir, 'running.json')), false);
});

test('a survivor that cannot be ended in time keeps its session from starting', async (t) => {
  const { dataDir, leave, log, startProcess } = openFolder(t);
  const child = await startProcess(undefined, claudeId);
  leave({ ...claudeEntry, pid: child.pid });
  const powerless = {
    ...processes,
    readProcesses: async () => [{ ...claudeProcess, pid: child.pid }],
    endProcesses: async () => {},
  };
  const blocked = await endLeftovers({ dataDir, log, processes: powerless, timeoutMs: 200 });
  assert.deepEqual(blocked.map(({ pid }) => pid), [child.pid]);
});

test('ending a process that has just gone by itself is no failure', async (t) => {
  const { startProcess } = openFolder(t);
  const child = await startProcess();
  const table = await processes.readProcesses([], 20000);
  child.kill('SIGKILL');
  await once(child, 'exit');
  await processes.endProcesses(table.filter(({ pid }) => pid === child.pid), 20000);
});

test('a file that cannot be read is logged and dropped', async (t) => {
  for (const content of ['{ "pid"', 'null', '{"processes":[null,{"pid":"x"},{"pid":-1,"id":"a"},{"pid":0,"id":"a"}]}']) {
    const { dataDir, file, log, logged } = openFolder(t);
    fs.writeFileSync(file, content);
    const lookUp = { ...processes, readProcesses: () => assert.fail('looked up') };
    assert.deepEqual(await endLeftovers({ dataDir, log, processes: lookUp }), []);
    assert.equal(logged.length, 1, content);
    assert.equal(fs.existsSync(file), false);
  }
});
