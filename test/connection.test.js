const { after, test } = require('node:test');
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
let cleanups = [];
childProcess.spawn = (...args) => {
  const child = spawn(...args);
  started.push(child);
  return child;
};

// The backend processes started here inherit this environment. They clean up in the home and temp folder they find.
const tmpDir = os.tmpdir();
const backendHome = fs.mkdtempSync(path.join(tmpDir, 'claude-sessions-test-home-'));
['HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP'].forEach((name) => (process.env[name] = backendHome));
after(() => fs.rmSync(backendHome, { recursive: true, force: true, maxRetries: 10 }));

const { connect, connectStream, endBackend } = require('../client/connection');
const { startBackend } = require('../backend/index');
const { createServer } = require('../backend/server');
const { lockAddress, pipeAddress, readBackendInfo, writeBackendInfo } = require('../backend/address');
const { backendProof, readMessages, writeMessage } = require('../backend/protocol');
const { isAlive } = require('../backend/processes');
const { linkedPair } = require('./linked-pair');
const { endOwnProcesses, runningOwnProcesses, untilGone } = require('./own-processes');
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

async function until(condition) {
  const deadline = Date.now() + 60000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${condition}`);
    await delay(10);
  }
}

// The backend may have been started by a process of the test, then only its backend.json tells the PID.
async function endBackendOf(dataDir) {
  const pid = readBackendInfo(dataDir)?.pid;
  if (!pid || pid === process.pid || started.some((child) => child.pid === pid)) return;
  const seenAt = fs.statSync(path.join(dataDir, 'backend.json')).mtimeMs;
  await endOwnProcesses(() => [{ pid, seenAt }]);
}

// The only hook of a test: hooks run in the order of their registration, but the folder has to go last.
function testDataDir(t) {
  const dataDir = fs.mkdtempSync(path.join(tmpDir, 'claude-sessions-test-'));
  started = [];
  cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups) await cleanup();
    started.filter((child) => !hasExited(child)).forEach((child) => child.kill('SIGKILL'));
    await Promise.all(started.map(exited));
    await endBackendOf(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
  });
  return dataDir;
}

// As if the time that `connect` has for the start of a backend were over.
function letTimeRunOut(t) {
  const { now } = Date;
  t.mock.method(Date, 'now', () => now() + 60 * 60 * 1000);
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

async function startTestBackend(options) {
  const backend = await startBackend(options);
  cleanups.push(async () => {
    backend.stop();
    await backend.ended;
  });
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

// A backend played by the test: answers every hello with what `answer` returns, all in one chunk.
function openTo(answer) {
  const [local, remote] = linkedPair();
  readMessages(remote, ({ id, params }) => {
    const messages = answer({ id, params });
    remote.write(messages.map((message) => `${JSON.stringify(message)}\n`).join(''));
  });
  return { local, remote, opening: connectStream(local, { kind: 'gui', token }) };
}

function accepted({ id, params }) {
  return { id, result: { version: '1.2.3', occupiedBy: null, proof: backendProof(token, params.nonce) } };
}

test('events that come in one chunk with the hello answer wait for their handlers', async () => {
  const { opening, remote } = openTo((hello) => [
    accepted(hello),
    { event: 'busy-changed', params: { ids: ['a'] } },
    { event: 'busy-changed', params: { ids: ['b'] } },
    { event: 'taken-over', params: {} },
  ]);
  const connection = await opening;
  const events = [];
  connection.on('busy-changed', ({ ids }) => events.push(ids[0]));
  assert.deepEqual(events, ['a', 'b']);
  connection.on('taken-over', () => events.push('taken-over'));
  assert.deepEqual(events, ['a', 'b', 'taken-over']);
  connection.on('close', () => events.push('close'));
  remote.destroy();
  await assert.rejects(connection.call('list'), { code: 'closed' });
  assert.deepEqual(events, ['a', 'b', 'taken-over']);
});

test('a stream that closes right after the hello answer still reports close', async () => {
  const { local, opening, remote } = openTo((hello) => [accepted(hello)]);
  const connection = await opening;
  remote.destroy();
  if (!local.closed) await once(local, 'close');
  let closeEvents = 0;
  connection.on('close', () => closeEvents++);
  assert.equal(closeEvents, 1);
});

test('events nobody handles are held back up to a limit, the newest are kept', async () => {
  const { opening } = openTo((hello) => [
    accepted(hello),
    ...Array.from({ length: 1500 }, (_, number) => ({ event: 'counted', params: { number } })),
  ]);
  const connection = await opening;
  const numbers = [];
  connection.on('counted', ({ number }) => numbers.push(number));
  assert.equal(numbers.length, 1000);
  assert.equal(numbers[0], 500);
  assert.equal(numbers.at(-1), 1499);
});

const impostorAnswers = {
  'without a proof': ({ id }) => ({ id, result: { version: '1.2.3', occupiedBy: null } }),
  'with the proof of another token': ({ id, params }) => ({
    id,
    result: { version: '1.2.3', occupiedBy: null, proof: backendProof('other', params.nonce) },
  }),
  'with the proof of the UI': ({ id, params }) => ({
    id,
    result: { version: '1.2.3', occupiedBy: null, proof: params.proof },
  }),
  'with a text as result': ({ id }) => ({ id, result: 'ok' }),
  'with a proof that cannot be converted to a string': ({ id }) => ({
    id,
    result: { proof: { toString: 1, valueOf: 1 } },
  }),
  'with true as error': ({ id }) => ({ id, error: true }),
  'with null': ({ id }) => ({ id, result: null }),
  'with a protocol error without a proof': ({ id }) => ({
    id,
    error: { message: 'anders', code: 'protocol', version: '9.9.9' },
  }),
};
for (const [name, answer] of Object.entries(impostorAnswers)) {
  test(`an impostor that answers ${name} is rejected`, async () => {
    const { local, opening } = openTo((hello) => [answer(hello), { event: 'busy-changed', params: {} }]);
    await assert.rejects(opening, { code: 'proof' });
    assert.equal(local.destroyed, true);
  });
}

test('an impostor cannot fill the memory with an endless line', async () => {
  const [local, remote] = linkedPair();
  const opening = connectStream(local, { kind: 'gui', token });
  remote.write('x'.repeat(64 * 1024));
  await new Promise(setImmediate);
  assert.equal(local.destroyed, false);
  remote.write('x');
  await assert.rejects(opening, { code: 'closed' });
  assert.equal(local.destroyed, true);
});

test('a proven backend may send long lines, even in one chunk with its answer', async () => {
  const { opening } = openTo((hello) => [
    accepted(hello),
    { event: 'pty-data', params: { data: 'x'.repeat(200 * 1024) } },
  ]);
  const connection = await opening;
  let length = 0;
  connection.on('pty-data', ({ data }) => (length = data.length));
  assert.equal(length, 200 * 1024);
});

test('messages with values of any type before the proof do no harm', async () => {
  const unconvertible = { toString: 1, valueOf: 1 };
  const { opening } = openTo((hello) => [
    { event: unconvertible, params: {} },
    { id: unconvertible, result: null },
    { id: null, error: unconvertible },
    {},
    accepted(hello),
  ]);
  assert.equal((await opening).backendVersion, '1.2.3');
});

test('an impostor cannot slip in an event before its answer', async () => {
  const { opening } = openTo((hello) => [{ event: 'busy-changed', params: {} }, accepted(hello)]);
  const connection = await opening;
  connection.on('busy-changed', () => assert.fail('event of an unproven backend'));
});

test('an impostor answering the take over is rejected too', async () => {
  let hellos = 0;
  const { local, opening } = openTo((hello) => {
    const answer = accepted(hello);
    answer.result.occupiedBy = 'gui';
    if (++hellos === 2) answer.result.proof = 'wrong';
    return [answer];
  });
  const connection = await opening;
  await assert.rejects(connection.takeOver(), { code: 'proof' });
  assert.equal(local.destroyed, true);
});

test('the token never goes over the wire and every hello has a new nonce', async () => {
  const server = createServer({ token, version: '1.2.3', methods: {} });
  const sent = [];
  const open = (kind) => {
    const [local, remote] = linkedPair();
    for (const stream of [local, remote]) {
      const { write } = stream;
      stream.write = (chunk, ...rest) => {
        sent.push(String(chunk));
        return write.call(stream, chunk, ...rest);
      };
    }
    server.accept(remote);
    return connectStream(local, { kind, token });
  };
  await open('gui');
  const second = await open('tui');
  await second.takeOver();
  const nonces = sent.map((line) => JSON.parse(line).params?.nonce).filter(Boolean);
  assert.equal(nonces.length, 3);
  assert.equal(new Set(nonces).size, 3);
  nonces.forEach((nonce) => assert.match(nonce, /^[0-9a-f]{64}$/));
  assert.ok(!sent.join('').includes(token));
});

test('a call that cannot be serialised rejects and leaves the connection usable', async () => {
  const { open } = serve({ echo: async (params) => params });
  const connection = await open();
  const cyclic = {};
  cyclic.self = cyclic;
  await assert.rejects(connection.call('echo', cyclic), TypeError);
  assert.deepEqual(await connection.call('echo', { a: 1 }), { a: 1 });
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
  const seenAt = Date.now();
  await connection.call('shutdown');
  await untilGone([{ pid, seenAt }]);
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
  await startTestBackend({ dataDir });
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
  await startTestBackend({ dataDir });
  assert.equal(fs.statSync(pipeAddress(dataDir)).mode & 0o777, 0o600);
});

test('methods can send events and shut the backend down', async (t) => {
  const dataDir = testDataDir(t);
  const backend = await startTestBackend({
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
  const backend = await startTestBackend({ dataDir, idleMs: 50 });
  assert.equal(readBackendInfo(dataDir).pid, process.pid);
  await backend.ended;
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('the backend writes a missing backend.json again', async (t) => {
  const dataDir = testDataDir(t);
  await startTestBackend({ dataDir, idleMs: 40, isInUse: () => true });
  const before = readBackendInfo(dataDir);
  fs.rmSync(path.join(dataDir, 'backend.json'));
  await until(() => readBackendInfo(dataDir));
  assert.deepEqual(readBackendInfo(dataDir), before);
  const connection = await connect({ kind: 'gui', dataDir });
  connection.close();
  assert.equal(started.length, 0);
});

test('a backend that cannot write backend.json again lives on', async (t) => {
  const dataDir = testDataDir(t);
  let checks = 0;
  await startTestBackend({ dataDir, idleMs: 40, isInUse: () => ++checks > 0 });
  const connection = await connect({ kind: 'gui', dataDir });
  fs.rmSync(path.join(dataDir, 'backend.json'));
  fs.mkdirSync(path.join(dataDir, 'backend.json'));
  const before = checks;
  await until(() => checks > before + 1);
  await assert.rejects(connection.call('nope'), { code: 'unknown-method' });
  fs.rmdirSync(path.join(dataDir, 'backend.json'));
  await until(() => readBackendInfo(dataDir));
  connection.close();
});

// The checks run every idleMs / 4, so that many of them last several times idleMs on any machine.
const checksPerIdleTime = 4;

test('the backend does not end while it is in use', async (t) => {
  const dataDir = testDataDir(t);
  let inUse = true;
  let checks = 0;
  const isInUse = () => {
    checks++;
    return inUse;
  };
  const backend = await startTestBackend({ dataDir, idleMs: 40, isInUse });
  await until(() => checks > 4 * checksPerIdleTime);
  inUse = false;
  await backend.ended;
});

test('the backend does not end while a UI is connected', async (t) => {
  const dataDir = testDataDir(t);
  let isConnecting = true;
  let checks = 0;
  const isInUse = () => {
    checks++;
    return isConnecting;
  };
  const backend = await startTestBackend({ dataDir, idleMs: 40, isInUse });
  const connection = await connect({ kind: 'gui', dataDir });
  isConnecting = false;
  checks = 0;
  await until(() => checks > 4 * checksPerIdleTime);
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
  const failed = assert.rejects(connect({ kind: 'gui', dataDir, startTimeoutMs: 60000 }), /crash\.log/);
  await until(() => started.length);
  assert.equal(await exited(started[0]), 1);
  await delay(500);
  letTimeRunOut(t);
  await failed;
  assert.equal(started.length, 1, 'a crashing backend is not started again and again');
});

test('connect reports an executable that cannot be started', async (t) => {
  const dataDir = testDataDir(t);
  await assert.rejects(connect({ kind: 'gui', dataDir, nodePath: path.join(dataDir, 'missing') }), { code: 'ENOENT' });
});

async function serveByHand(dataDir, onMessage) {
  const streams = [];
  const pipe = net.createServer((stream) => {
    streams.push(stream);
    stream.on('error', () => {});
    readMessages(stream, (message) => onMessage(stream, message));
  });
  pipe.listen(pipeAddress(dataDir));
  await once(pipe, 'listening');
  cleanups.push(() => {
    streams.forEach((stream) => stream.destroy());
    pipe.close();
  });
  writeBackendInfo(dataDir, { address: pipeAddress(dataDir), token, pid: process.pid, version: '9.9.9' });
}

test('connect starts only a few processes while someone holds the place without a backend.json', async (t) => {
  const dataDir = testDataDir(t);
  const holder = net.createServer();
  holder.listen(process.platform === 'win32' ? pipeAddress(dataDir) : lockAddress(dataDir));
  await once(holder, 'listening');
  cleanups.push(() => holder.close());
  const startedAt = Date.now();
  const failed = assert.rejects(connect({ kind: 'gui', dataDir, startTimeoutMs: 60000 }), { code: 'unreachable' });
  await until(() => started.length > 2);
  // The first pause takes 200 ms, and each one twice as long as that before it.
  const mostStarts = Math.log2((Date.now() - startedAt) / 200 + 1) + 1;
  assert.ok(started.length <= mostStarts, `${started.length} starts`);
  letTimeRunOut(t);
  await failed;
});

test('connect does not wait forever for a backend that never answers', async (t) => {
  const dataDir = testDataDir(t);
  await serveByHand(dataDir, () => {});
  await assert.rejects(connect({ kind: 'gui', dataDir, startTimeoutMs: 100 }), { code: 'unreachable' });
});

test('connect reports a backend with another protocol at once and starts no other', async (t) => {
  const dataDir = testDataDir(t);
  await serveByHand(dataDir, (stream, { id, params }) =>
    writeMessage(stream, {
      id,
      error: { message: 'anders', code: 'protocol', version: '9.9.9', proof: backendProof(token, params.nonce) },
    }),
  );
  await assert.rejects(connect({ kind: 'gui', dataDir }), { code: 'protocol', version: '9.9.9' });
  assert.equal(started.length, 0);
});

test('endBackend ends an idle backend and resolves once its process has gone', async (t) => {
  const dataDir = testDataDir(t);
  assert.equal(await endBackend({ dataDir }), null, 'none runs');
  (await connect({ kind: 'gui', dataDir })).close();
  const { pid } = readBackendInfo(dataDir);
  const seenAt = Date.now();
  let answer;
  // The end of the connection reaches the backend a moment later.
  for (;;) {
    answer = await endBackend({ dataDir });
    if (!answer.occupiedBy) break;
    await delay(10);
  }
  assert.deepEqual([answer.ended, answer.version], [true, version]);
  assert.deepEqual(await runningOwnProcesses([{ pid, seenAt }]), []);
  assert.equal(await endBackend({ dataDir }), null);
});

test('endBackend passes on what it may end and what the backend answers, whatever its protocol', async (t) => {
  const dataDir = testDataDir(t);
  const hellos = [];
  await serveByHand(dataDir, (stream, { id, params }) => {
    hellos.push(params);
    const answer = { version: '9.9.9', running: 2, ended: false, proof: backendProof(token, params.nonce) };
    writeMessage(stream, params.takeOver ? { id, error: { ...answer, message: 'warte', code: 'update-running' } } : { id, result: answer });
  });
  const { running, ended } = await endBackend({ dataDir });
  assert.deepEqual([running, ended], [2, false]);
  await assert.rejects(endBackend({ dataDir, takeOver: true, endSessions: true }), { code: 'update-running' });
  const asked = hellos.map(({ end, takeOver, endSessions }) => [end, takeOver, endSessions]);
  assert.deepEqual(asked, [[true, false, false], [true, true, true]]);
});

test('endBackend believes no impostor and waits for none for ever', async (t) => {
  const dataDir = testDataDir(t);
  let answer = { ended: true, proof: 'wrong' };
  await serveByHand(dataDir, (stream, { id }) => answer && writeMessage(stream, { id, result: answer }));
  await assert.rejects(endBackend({ dataDir }), { code: 'proof' });
  answer = null;
  await assert.rejects(endBackend({ dataDir, timeoutMs: 50 }), { code: 'unreachable' });
});
