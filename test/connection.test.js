const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// Recorded before the client loads spawn, so that every test can end what its connect calls have started.
const { spawn } = childProcess;
let started = [];
childProcess.spawn = (...args) => {
  const child = spawn(...args);
  started.push(child);
  return child;
};

const { connect, connectStream } = require('../client/connection');
const { startBackend } = require('../backend/index');
const { createServer } = require('../backend/server');
const { pipeAddress, readBackendInfo, writeBackendInfo } = require('../backend/address');
const { readMessages, writeMessage } = require('../backend/protocol');
const { linkedPair } = require('./linked-pair');
const { version } = require('../package.json');

const backendPath = path.join(__dirname, '..', 'backend', 'index.js');
const token = 'secret-token';

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null || child.pid === undefined;
}

async function exited(child) {
  child.ref();
  if (!hasExited(child)) await once(child, 'exit');
  return child.exitCode;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${condition}`);
    await delay(10);
  }
}

function testDataDir(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  started = [];
  t.after(async () => {
    started.filter((child) => !hasExited(child)).forEach((child) => child.kill('SIGKILL'));
    await Promise.all(started.map(exited));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
  });
  return dataDir;
}

function spawnBackends(dataDir, count) {
  return Array.from({ length: count }, () =>
    childProcess.spawn(process.execPath, [backendPath, dataDir], { stdio: 'ignore', windowsHide: true }),
  );
}

async function assertOneSurvives(dataDir, children) {
  await until(() => children.filter(hasExited).length === children.length - 1);
  const survivor = children.find((child) => !hasExited(child));
  await until(() => readBackendInfo(dataDir)?.pid === survivor.pid);
  assert.deepEqual(
    children.filter((child) => child !== survivor).map((child) => child.exitCode),
    Array(children.length - 1).fill(0),
  );
  const connection = await connect({ kind: 'gui', dataDir });
  connection.close();
  assert.equal(started.length, children.length, 'the survivor is reachable without another start');
  return survivor;
}

function serve(methods = {}) {
  const server = createServer({ token, version: '1.2.3', methods });
  const open = (options) => {
    const [local, remote] = linkedPair();
    server.accept(remote);
    return connectStream(local, { kind: 'gui', token, ...options });
  };
  return { server, open };
}

async function startTestBackend(t, options) {
  const backend = await startBackend(options);
  t.after(() => backend.stop());
  return backend;
}

test('a call resolves with the result and events reach their handlers', async () => {
  const { server, open } = serve({ add: async ({ a, b }) => a + b });
  const connection = await open();
  assert.equal(connection.backendVersion, '1.2.3');
  assert.equal(connection.occupiedBy, null);
  assert.equal(await connection.call('add', { a: 1, b: 2 }), 3);
  const received = new Promise((resolve) => connection.on('busy-changed', resolve));
  server.emit('busy-changed', { ids: ['a'] });
  assert.deepEqual(await received, { ids: ['a'] });
});

test('a failed call rejects with message and code', async () => {
  const { open } = serve();
  const connection = await open();
  await assert.rejects(connection.call('nope'), { code: 'unknown-method', message: 'Unbekannte Methode: nope' });
});

test('pending calls reject and close fires when the stream closes', async () => {
  const { server, open } = serve({ hang: () => new Promise(() => {}) });
  const connection = await open();
  const closed = new Promise((resolve) => connection.on('close', resolve));
  const pending = [connection.call('hang'), connection.call('hang')];
  server.close();
  for (const call of pending) await assert.rejects(call, { code: 'closed' });
  await closed;
  await assert.rejects(connection.call('hang'), { code: 'closed' });
});

test('closing the connection oneself rejects pending calls without the close event', async () => {
  const { server, open } = serve({ hang: () => new Promise(() => {}) });
  const connection = await open();
  let closeEvents = 0;
  connection.on('close', () => closeEvents++);
  const pending = connection.call('hang');
  connection.close();
  await assert.rejects(pending, { code: 'closed' });
  await until(() => server.connectedKind() === null);
  assert.equal(closeEvents, 0);
});

test('a second UI sees the first and can take over, the first is told and gets no close event', async () => {
  const { open } = serve({ echo: async (params) => params, hang: () => new Promise(() => {}) });
  const first = await open({ kind: 'gui' });
  const firstEvents = [];
  ['taken-over', 'close'].forEach((event) => first.on(event, () => firstEvents.push(event)));
  const pending = first.call('hang');

  const second = await open({ kind: 'tui' });
  assert.equal(second.occupiedBy, 'gui');
  await assert.rejects(second.call('echo'), { code: 'not-connected' });
  await second.takeOver();
  assert.equal(second.occupiedBy, null);
  assert.deepEqual(await second.call('echo', { a: 1 }), { a: 1 });
  await assert.rejects(pending, { code: 'closed' });
  assert.deepEqual(firstEvents, ['taken-over']);
});

test('takeOver on connecting takes over at once', async () => {
  const { server, open } = serve();
  await open({ kind: 'gui' });
  const second = await open({ kind: 'tui', takeOver: true });
  assert.equal(second.occupiedBy, null);
  assert.equal(server.connectedKind(), 'tui');
});

test('a wrong token rejects', async () => {
  const { open } = serve();
  await assert.rejects(open({ token: 'wrong' }), { code: 'closed' });
});

test('connect starts a backend, shutdown is answered and ends it', async (t) => {
  const dataDir = testDataDir(t);
  const connection = await connect({ kind: 'gui', dataDir });
  assert.equal(connection.backendVersion, version);
  assert.equal(connection.occupiedBy, null);
  assert.equal(readBackendInfo(dataDir).pid, started[0].pid);

  const closed = new Promise((resolve) => connection.on('close', resolve));
  assert.equal(await connection.call('shutdown'), null);
  await closed;
  assert.equal(await exited(started[0]), 0);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('the backend outlives the process that started it and holds none of its handles', async (t) => {
  const dataDir = testDataDir(t);
  t.after(() => {
    const info = readBackendInfo(dataDir);
    if (info && isAlive(info.pid)) process.kill(info.pid);
  });
  const script = `require(${JSON.stringify(path.join(__dirname, '..', 'client', 'connection.js'))})
    .connect({ kind: 'gui', dataDir: ${JSON.stringify(dataDir)} })
    .then((connection) => connection.close());`;
  const starter = childProcess.spawn(process.execPath, ['-e', script], { windowsHide: true });
  let errors = '';
  starter.stderr.on('data', (chunk) => (errors += chunk));
  // close comes only once nobody holds the other end of the output pipes any more.
  await once(starter, 'close');
  assert.equal(errors, '');

  const { pid } = readBackendInfo(dataDir);
  assert.equal(isAlive(pid), true);
  const connection = await connect({ kind: 'tui', dataDir });
  await connection.call('shutdown');
  await until(() => !isAlive(pid));
  assert.equal(started.length, 1, 'only the starter was started from here');
});

test('five parallel connect calls without a backend lead to one process', async (t) => {
  const dataDir = testDataDir(t);
  const connections = await Promise.all(Array.from({ length: 5 }, () => connect({ kind: 'gui', dataDir })));
  assert.equal(connections.filter((connection) => connection.occupiedBy === null).length, 1);
  assert.equal(connections.filter((connection) => connection.occupiedBy === 'gui').length, 4);
  await until(() => started.filter(hasExited).length === started.length - 1);
  const survivor = started.find((child) => !hasExited(child));
  assert.equal(readBackendInfo(dataDir).pid, survivor.pid);
  assert.ok(started.every((child) => child === survivor || child.exitCode === 0));
  connections.forEach((connection) => connection.close());
});

test('of eight backends started at once one survives, the others exit with code 0', async (t) => {
  const dataDir = testDataDir(t);
  await assertOneSurvives(dataDir, spawnBackends(dataDir, 8));
});

test('after a killed backend its leftovers do not stop the next start, again only one survives', async (t) => {
  const dataDir = testDataDir(t);
  const killed = await assertOneSurvives(dataDir, spawnBackends(dataDir, 1));
  killed.kill('SIGKILL');
  await exited(killed);
  assert.equal(readBackendInfo(dataDir).pid, killed.pid);

  started = [];
  await assertOneSurvives(dataDir, spawnBackends(dataDir, 8));
});

test('connect replaces a stale backend.json with a dead PID', async (t) => {
  const dataDir = testDataDir(t);
  const [dead] = spawnBackends(dataDir, 1);
  dead.kill('SIGKILL');
  await exited(dead);
  writeBackendInfo(dataDir, { address: pipeAddress(dataDir), token: 'old', pid: dead.pid, version });
  if (process.platform !== 'win32') fs.writeFileSync(pipeAddress(dataDir), '');

  const connection = await connect({ kind: 'gui', dataDir });
  assert.equal(connection.occupiedBy, null);
  assert.notEqual(readBackendInfo(dataDir).pid, dead.pid);
  connection.close();
});

test('connect waits out a backend that is just ending and starts the next one', async (t) => {
  const dataDir = testDataDir(t);
  const first = await connect({ kind: 'gui', dataDir });
  await first.call('shutdown');
  const second = await connect({ kind: 'gui', dataDir });
  assert.equal(second.occupiedBy, null);
  assert.equal(readBackendInfo(dataDir).pid, started.at(-1).pid);
  second.close();
});

test('a second backend for the same folder does not start and leaves the first alone', async (t) => {
  const dataDir = testDataDir(t);
  await startTestBackend(t, { dataDir });
  const before = readBackendInfo(dataDir);
  let created = 0;
  assert.equal(await startBackend({ dataDir, createMethods: () => ({ created: ++created }) }), null);
  assert.equal(created, 0);
  assert.deepEqual(readBackendInfo(dataDir), before);
  const connection = await connect({ kind: 'gui', dataDir });
  connection.close();
  assert.equal(started.length, 0);
});

test('the socket is open to the user only', { skip: process.platform === 'win32' }, async (t) => {
  const dataDir = testDataDir(t);
  await startTestBackend(t, { dataDir });
  assert.equal(fs.statSync(pipeAddress(dataDir)).mode & 0o777, 0o600);
});

test('methods can send events and shut the backend down', async (t) => {
  const dataDir = testDataDir(t);
  const backend = await startTestBackend(t, {
    dataDir,
    createMethods: ({ emit, shutdown }) => ({
      announce: async (params) => emit('announced', params),
      shutdown: async () => shutdown(),
    }),
  });
  const connection = await connect({ kind: 'gui', dataDir });
  const announced = new Promise((resolve) => connection.on('announced', resolve));
  await connection.call('announce', { text: 'ü' });
  assert.deepEqual(await announced, { text: 'ü' });
  await connection.call('shutdown');
  await backend.ended;
  assert.equal(readBackendInfo(dataDir), null);
});

test('the backend ends when idle and removes its backend.json', async (t) => {
  const dataDir = testDataDir(t);
  const backend = await startTestBackend(t, { dataDir, idleMs: 50 });
  assert.equal(readBackendInfo(dataDir).pid, process.pid);
  await backend.ended;
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('the backend does not end while it is in use', async (t) => {
  const dataDir = testDataDir(t);
  let inUse = true;
  let ended = false;
  const backend = await startTestBackend(t, { dataDir, idleMs: 50, isInUse: () => inUse });
  backend.ended.then(() => (ended = true));
  await delay(250);
  assert.equal(ended, false);
  inUse = false;
  await backend.ended;
});

test('the backend does not end while a UI is connected', async (t) => {
  const dataDir = testDataDir(t);
  let ended = false;
  const backend = await startTestBackend(t, { dataDir, idleMs: 200 });
  backend.ended.then(() => (ended = true));
  const connection = await connect({ kind: 'gui', dataDir });
  await delay(500);
  assert.equal(ended, false);
  connection.close();
  await backend.ended;
});

test('a crash appends one line to crash.log and exits with code 1', async (t) => {
  const dataDir = testDataDir(t);
  fs.mkdirSync(path.join(dataDir, 'backend.json'));
  const [child] = spawnBackends(dataDir, 1);
  assert.equal(await exited(child), 1);
  const log = fs.readFileSync(path.join(dataDir, 'crash.log'), 'utf8');
  assert.match(log, /^\d{4}-\d\d-\d\dT[\d:.]+Z Backend abgestürzt: Error: .*\n$/);
});

test('connect gives up after the timeout and names the log of a backend that crashes', async (t) => {
  const dataDir = testDataDir(t);
  fs.mkdirSync(path.join(dataDir, 'backend.json'));
  await assert.rejects(connect({ kind: 'gui', dataDir, startTimeoutMs: 1500 }), /crash\.log/);
  assert.equal(started.length, 1, 'a crashing backend is not started again and again');
});

test('connect reports an executable that cannot be started', async (t) => {
  const dataDir = testDataDir(t);
  await assert.rejects(connect({ kind: 'gui', dataDir, nodePath: path.join(dataDir, 'missing') }), { code: 'ENOENT' });
});

async function serveByHand(t, dataDir, onMessage) {
  const streams = [];
  const pipe = net.createServer((stream) => {
    streams.push(stream);
    stream.on('error', () => {});
    readMessages(stream, (message) => onMessage(stream, message));
  });
  pipe.listen(pipeAddress(dataDir));
  await once(pipe, 'listening');
  t.after(() => {
    streams.forEach((stream) => stream.destroy());
    pipe.close();
  });
  writeBackendInfo(dataDir, { address: pipeAddress(dataDir), token, pid: process.pid, version: '9.9.9' });
}

test('connect does not wait forever for a backend that never answers', async (t) => {
  const dataDir = testDataDir(t);
  await serveByHand(t, dataDir, () => {});
  await assert.rejects(connect({ kind: 'gui', dataDir, startTimeoutMs: 100 }), { code: 'unreachable' });
});

test('connect reports a backend with another protocol at once and starts no other', async (t) => {
  const dataDir = testDataDir(t);
  await serveByHand(t, dataDir, (stream, { id }) =>
    writeMessage(stream, { id, error: { message: 'anders', code: 'protocol', version: '9.9.9' } }),
  );
  await assert.rejects(connect({ kind: 'gui', dataDir }), { code: 'protocol', version: '9.9.9' });
  assert.equal(started.length, 0);
});
