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
const { endOwnProcesses, runningOwnProcesses, untilGone } = require('./own-processes');

const claudeId = '0b7c1f5e-3c1d-4c39-9f0a-5a4d5d0e7a11';
const oldBackend = 900;
const recordedAt = 1_000_000;
const claudeEntry = { pid: 1000, backendPid: oldBackend, id: 'a', claudeId, startedAt: recordedAt };
const setupEntry = { ...claudeEntry, claudeId: null };
const claudeProcess = { pid: 1000, parentPid: 1, startedAt: recordedAt - 100, commandLine: `claude.exe --resume ${claudeId} --settings {}` };
const setupProcess = { pid: 1000, parentPid: oldBackend, startedAt: recordedAt + 1500, commandLine: 'powershell.exe' };

const pidsToEnd = (entry, table) => findLeftovers([entry], table, 0).toEnd.map(({ pid }) => pid);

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

test('a launcher goes with the claude it has started, everything else that was opened stays', () => {
  const child = (pid, parentPid, commandLine, startedAt = recordedAt + 10) => ({ pid, parentPid, startedAt, commandLine });
  const withId = `node cli.js --resume ${claudeId}`;
  const table = [
    claudeProcess,
    child(1001, 1000, withId),
    child(1002, 1001, withId),
    child(1003, 1000, withId, recordedAt - 5000),
    child(1004, 1000, 'notepad.exe'),
    child(1005, 1000, null),
    child(1006, 1004, withId),
    child(3000, 1, withId),
  ];
  assert.deepEqual(pidsToEnd(claudeEntry, table), [1000, 1001, 1002]);
});

// A launcher keeps the session id in its command line, a claude below it that sets its title erases its own.
const erased = { pid: 1001, parentPid: 1000, startedAt: claudeProcess.startedAt + 300, commandLine: '' };
const erasedCases = {
  'started with its launcher goes with it': [erased, [1000, 1001], false],
  'whose start cannot be read': [{ ...erased, startedAt: null }, [], true],
  // A slow launcher, or something that a claude with a command line has started.
  'started later': [{ ...erased, startedAt: claudeProcess.startedAt + 2001 }, [], true],
  'started before the launcher is not its own': [{ ...erased, startedAt: claudeProcess.startedAt - 10 }, [1000], false],
  'of another parent is not its own': [{ ...erased, parentPid: 1 }, [1000], false],
};

for (const [name, [child, ended, isUncertain]] of Object.entries(erasedCases)) {
  test(`a claude without a command line ${name}${isUncertain ? ' keeps the session from starting, nothing is ended' : ''}`, () => {
    const { toEnd, uncertain } = findLeftovers([claudeEntry], [claudeProcess, child], 0);
    assert.deepEqual(toEnd.map(({ pid }) => pid), ended);
    // The launcher can end by itself. Then the child still has to keep the session from starting.
    const childEntry = { ...claudeEntry, pid: child.pid, startedAt: child.startedAt ?? recordedAt };
    assert.deepEqual(uncertain, isUncertain ? [claudeEntry, childEntry] : []);
  });
}

test('of a setup only the shell goes', () => {
  const child = { pid: 1001, parentPid: 1000, startedAt: recordedAt + 1600, commandLine: 'npm install' };
  assert.deepEqual(pidsToEnd(setupEntry, [setupProcess, child]), [1000]);
});

const uncertainCases = {
  'if its command line cannot be read': [{ commandLine: null }, true],
  'but not if its command line cannot be read and it is from another time': [
    { commandLine: null, startedAt: recordedAt + 2001 },
    false,
  ],
  'if its command line fits and its time cannot be read': [{ startedAt: null }, true],
  'but not if nothing can be read and the computer was started later': [
    { commandLine: null, startedAt: null },
    false,
    recordedAt + 2001,
  ],
  'if the session was resumed by hand under the same PID': [{ startedAt: recordedAt + 60000 }, true],
  'if it has erased its command line': [{ commandLine: '' }, true],
  'but not if another program has got the PID at once': [{ commandLine: 'notepad.exe' }, false],
  'but not if it names another session': [{ commandLine: `claude --resume ${crypto.randomUUID()}` }, false],
  'but not if another program has got the PID later': [{ commandLine: 'notepad.exe', startedAt: recordedAt + 60000 }, false],
};

for (const [name, [differences, isUncertain, bootedAt = 0]] of Object.entries(uncertainCases)) {
  test(`a claude that may be ours is not ended, but keeps its session from starting, ${name}`, () => {
    const { toEnd, uncertain } = findLeftovers([claudeEntry], [{ ...claudeProcess, ...differences }], bootedAt);
    assert.deepEqual(toEnd, []);
    assert.deepEqual(uncertain, isUncertain ? [claudeEntry] : []);
  });
}

test('if nothing of the process can be read, the session waits for one start of the backend only', () => {
  const unknown = { ...claudeProcess, commandLine: null, startedAt: null };
  for (const entry of [claudeEntry, { ...claudeEntry, startedAt: undefined }]) {
    const { toEnd, uncertain } = findLeftovers([entry], [unknown], recordedAt);
    assert.deepEqual([toEnd, uncertain], [[], [{ ...entry, isUnknown: true }]]);
    const next = findLeftovers(uncertain, [unknown], recordedAt);
    assert.deepEqual(next, { toEnd: [], uncertain: [], givenUp: uncertain });
  }
  const seen = { ...claudeEntry, isUnknown: true };
  assert.deepEqual(findLeftovers([seen], [{ ...unknown, isUnchecked: true }], 0).uncertain, [seen], 'nobody has looked');
  assert.deepEqual(findLeftovers([seen], [{ ...claudeProcess, startedAt: null }], 0).uncertain, [seen], 'it names the session');
  assert.deepEqual(findLeftovers([seen], [claudeProcess], 0).toEnd.map(({ pid }) => pid), [1000]);
});

function openFolder(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const children = [];
  const startTimes = new Map();
  t.after(async () => {
    children.forEach((child) => child.kill('SIGKILL'));
    await until(() => children.every(({ exitCode, signalCode }) => exitCode !== null || signalCode !== null));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
  });
  const logged = [];
  const file = path.join(dataDir, 'running.json');
  // Stays until it is ended. With `args` in its command line, as claude has its session id.
  async function startProcess(code = 'setInterval(() => {}, 1000)', ...args) {
    const child = startProgram(process.execPath, ['-e', `${code}; console.log('up')`, '--', ...args]);
    await once(child.stdout, 'data');
    return child;
  }
  function startProgram(file, args) {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    children.push(child);
    startTimes.set(child, Date.now());
    return child;
  }
  return {
    dataDir,
    file,
    logged,
    log: (text) => logged.push(text),
    startProcess,
    startProgram,
    entryOf: (child) => ({ ...claudeEntry, pid: child.pid, startedAt: startTimes.get(child) }),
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

test('a survivor goes with what its launcher has started, other children and foreign processes live on', async (t) => {
  const { dataDir, leave, log, logged, startProcess, entryOf } = openFolder(t);
  // Windows ends the children of a Node process with it, unless they are detached.
  const withChildren = `
    const { spawn } = require('child_process');
    const options = { stdio: 'ignore', windowsHide: true, detached: true };
    const start = (...args) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', ...args], options).pid;
    require('fs').writeFileSync(process.argv[1], JSON.stringify([start('--resume', process.argv[3]), start()]));
    setInterval(() => {}, 1000)`;
  const pidFile = path.join(dataDir, 'children');
  const [ours, foreign] = await Promise.all([startProcess(withChildren, pidFile, '--resume', claudeId), startProcess()]);
  const [claudePid, editorPid] = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  const seenAt = Date.now();
  t.after(() => endOwnProcesses(() => [claudePid, editorPid].map((pid) => ({ pid, seenAt }))));
  const otherSession = { id: 'b', claudeId: crypto.randomUUID(), startedAt: 0 };
  leave(entryOf(ours), { ...entryOf(foreign), ...otherSession });

  assert.deepEqual(await endLeftovers({ dataDir, log, timeoutMs: 60000 }), []);
  assert.deepEqual(await runningOwnProcesses([ours.pid, claudePid].map((pid) => ({ pid, seenAt }))), []);
  assert.deepEqual([editorPid, foreign.pid].map(isAlive), [true, true]);
  assert.ok(logged.some((text) => text.includes(String(ours.pid))));
});

test('a session that was resumed by hand under the PID of the old claude is left alone', async (t) => {
  const { dataDir, leave, log, startProcess, entryOf } = openFolder(t);
  const child = await startProcess(undefined, '--resume', claudeId);
  const entry = { ...entryOf(child), startedAt: Date.now() - 60000 };
  leave(entry);
  assert.deepEqual(await endLeftovers({ dataDir, log, timeoutMs: 60000 }), [entry]);
  assert.equal(isAlive(child.pid), true);
});

const onLinux = { skip: process.platform !== 'linux' };

test('a claude that has erased its command line is left alone', onLinux, async (t) => {
  const { dataDir, leave, log, startProcess, entryOf } = openFolder(t);
  const child = await startProcess("process.title = 'claude'; setInterval(() => {}, 1000)", '--resume', claudeId);
  const entry = entryOf(child);
  leave(entry);
  assert.deepEqual(await endLeftovers({ dataDir, log }), [entry]);
  assert.equal(isAlive(child.pid), true);
});

// The launcher stays, as it does not `exec`.
async function startLauncher({ dataDir, startProgram }, t) {
  const script = path.join(dataDir, 'claude');
  const pidFile = path.join(dataDir, 'claude-pid');
  const code = `process.title = 'claude'; require('fs').writeFileSync('${pidFile}', String(process.pid)); setInterval(() => {}, 1000)`;
  fs.writeFileSync(script, `#!/bin/sh\n"${process.execPath}" -e "${code}" -- "$@"\necho ended\n`, { mode: 0o755 });
  const launcher = startProgram(script, ['--resume', claudeId]);
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '');
  const claude = { pid: Number(fs.readFileSync(pidFile, 'utf8')), seenAt: Date.now() };
  t.after(() => endOwnProcesses(() => [claude]));
  return { launcher, claudePid: claude.pid };
}

test('a claude that has erased its command line goes with its launcher', onLinux, async (t) => {
  const folder = openFolder(t);
  const { launcher, claudePid } = await startLauncher(folder, t);
  folder.leave(folder.entryOf(launcher));
  const seenAt = Date.now();
  assert.deepEqual(await endLeftovers(folder), []);
  assert.deepEqual(await runningOwnProcesses([launcher.pid, claudePid].map((pid) => ({ pid, seenAt }))), []);
});

test('the lookup tells which processes have erased their command line, and nothing else of them', onLinux, async (t) => {
  const { startProcess } = openFolder(t);
  const keepRunning = 'setInterval(() => {}, 1000)';
  const [claude, other, plain] = await Promise.all([
    startProcess(`process.title = 'claude'; ${keepRunning}`, claudeId),
    startProcess(`process.title = 'npm exec geheim'; ${keepRunning}`, claudeId),
    startProcess(keepRunning, 'geheim'),
  ]);
  const lineOf = async ({ pid }, asked = []) =>
    (await processes.readProcesses(asked, 20000, [claudeId])).find((found) => found.pid === pid).commandLine;
  assert.deepEqual(await Promise.all([claude, other, plain].map((child) => lineOf(child))), ['', null, null]);
  assert.equal(await lineOf(other, [other.pid]), '');
  assert.match(await lineOf(plain, [plain.pid]), / geheim $/);
});

test('after a restart of the computer a system process with an old PID blocks no session', { skip: process.platform !== 'win32' }, async (t) => {
  const { dataDir, file, leave, log } = openFolder(t);
  const systemPid = 4;
  leave({ ...claudeEntry, pid: systemPid, startedAt: processes.bootedAt() - 60000 });
  assert.deepEqual(await endLeftovers({ dataDir, log, timeoutMs: 60000 }), []);
  assert.equal(isAlive(systemPid), true);
  assert.equal(fs.existsSync(file), false);
});

test('a process of Windows that may not be opened is alive', { skip: process.platform !== 'win32' }, () => {
  const systemPid = 4;
  assert.equal(isAlive(systemPid), true);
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
  const { dataDir, leave, log, logged, read, startProcess, entryOf } = openFolder(t);
  const child = await startProcess(undefined, claudeId);
  const entry = entryOf(child);
  leave(entry, { ...entryOf(child), id: 'c', startedAt: processes.bootedAt() - 60000 });
  const failing = { ...processes, readProcesses: async () => assert.fail('no access') };
  const blocked = await endLeftovers({ dataDir, log, processes: failing });
  const waiting = { ...entry, isUnknown: true };
  assert.deepEqual(blocked, [waiting]);
  assert.equal(isAlive(child.pid), true);
  assert.equal(logged.length, 2);
  assert.deepEqual(read().processes, [waiting], 'the next backend knows it, also if this one starts nothing');

  const running = createRunningFile({ dataDir, log, blocked });
  assert.equal(running.blockingPid('a'), child.pid);
  assert.equal(running.blockingPid('b'), undefined);
  running.add({ pid: 11, id: 'b', claudeId })();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'running.json'))).processes, [waiting], 'the next backend tries again');
  const seenAt = Date.now();
  child.kill('SIGKILL');
  await untilGone([{ pid: child.pid, seenAt }]);
  assert.equal(running.blockingPid('a'), undefined);
  assert.equal(fs.existsSync(path.join(dataDir, 'running.json')), false);
});

test('a process that could not be checked twice is named in the log when its session gets free', async (t) => {
  const { dataDir, file, leave, log, logged, startProcess, entryOf } = openFolder(t);
  const child = await startProcess();
  leave(entryOf(child));
  const failing = { ...processes, readProcesses: async () => assert.fail('no access') };
  const isGivenUp = (text) => text === `Zweimal nicht prüfbar, gilt als fremd: ${child.pid}`;
  await endLeftovers({ dataDir, log, processes: failing });
  assert.equal(logged.filter(isGivenUp).length, 0);
  assert.deepEqual(await endLeftovers({ dataDir, log, processes: failing }), []);
  assert.equal(logged.filter(isGivenUp).length, 1);
  assert.equal(isAlive(child.pid), true);
  assert.equal(fs.existsSync(file), false);
});

test('a process that proves to be another program is not named as one that could not be checked', () => {
  const seen = { ...claudeEntry, isUnknown: true };
  const foreign = { ...claudeProcess, commandLine: 'notepad.exe' };
  assert.deepEqual(findLeftovers([seen], [foreign], 0).givenUp, []);
  const unknown = { ...claudeProcess, commandLine: null, startedAt: null };
  assert.deepEqual(findLeftovers([seen], [unknown], recordedAt + 2001).givenUp, [], 'the computer was started later');
});

test('a lookup that takes too long keeps the session waiting, however often', async (t) => {
  const { dataDir, leave, log, startProcess, entryOf } = openFolder(t);
  const entry = entryOf(await startProcess());
  leave(entry);
  const slow = { ...processes, readProcesses: async () => Promise.reject(Object.assign(new Error('timeout'), { killed: true })) };
  for (let start = 0; start < 3; start++) {
    assert.deepEqual(await endLeftovers({ dataDir, log, processes: slow }), [entry]);
  }
});

test('what a launcher has started keeps the session from starting too, if it cannot be ended in time', async (t) => {
  const { dataDir, leave, log, read, startProcess } = openFolder(t);
  const [launcher, claude] = await Promise.all([startProcess(), startProcess()]);
  const entry = { ...claudeEntry, pid: launcher.pid };
  leave(entry);
  const child = { ...claudeProcess, pid: claude.pid, parentPid: launcher.pid };
  const slow = {
    ...processes,
    readProcesses: async () => [{ ...claudeProcess, pid: launcher.pid }, child],
    endProcesses: async () => {
      launcher.kill('SIGKILL');
      await once(launcher, 'exit');
    },
  };
  const blocked = await endLeftovers({ dataDir, log, processes: slow, timeoutMs: 500 });
  assert.deepEqual(blocked, [{ ...entry, pid: claude.pid, startedAt: child.startedAt }]);
  assert.deepEqual(read().processes, blocked, 'the next backend knows it');
  assert.equal(createRunningFile({ dataDir, log, blocked }).blockingPid('a'), claude.pid);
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
