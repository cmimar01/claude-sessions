const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createServer } = require('../backend/server');
const { PROTOCOL_VERSION, backendProof, readMessages, uiProof, writeMessage } = require('../backend/protocol');
const { linkedPair } = require('./linked-pair');

const token = 'secret-token';
const nonce = 'ab'.repeat(32);
const proof = backendProof(token, nonce);
// Valid JSON that throws as soon as something converts it to a string or number.
const unconvertible = { toString: 1, valueOf: 1 };

function serve({ methods = {}, ...options } = {}) {
  const kinds = [];
  const server = createServer({
    token,
    version: '1.2.3',
    methods,
    onConnectionChange: (kind) => kinds.push(kind),
    ...options,
  });
  return { server, kinds };
}

// Speaks the protocol by hand, so that the tests can also send what the real client never would.
function openPeer(server) {
  const [local, remote] = linkedPair();
  const received = [];
  const waiting = [];
  readMessages(local, (message) => (waiting.length ? waiting.shift()(message) : received.push(message)));
  const closed = once(local, 'close');
  local.on('end', () => local.destroy());
  server.accept(remote);
  return {
    received,
    closed,
    stream: local,
    send: (message) => writeMessage(local, message),
    next: () => (received.length ? Promise.resolve(received.shift()) : new Promise((resolve) => waiting.push(resolve))),
  };
}

function hello(params) {
  return {
    id: 0,
    method: 'hello',
    params: { nonce, proof: uiProof(token, nonce), protocol: PROTOCOL_VERSION, kind: 'gui', takeOver: false, ...params },
  };
}

async function openConnected(server, params) {
  const peer = openPeer(server);
  peer.send(hello(params));
  assert.deepEqual(await peer.next(), { id: 0, result: { version: '1.2.3', occupiedBy: null, proof } });
  return peer;
}

test('hello with the right proof connects the UI and answers with version and own proof', async () => {
  const { server, kinds } = serve();
  assert.equal(server.connectedKind(), null);
  await openConnected(server, { kind: 'tui' });
  assert.equal(server.connectedKind(), 'tui');
  assert.deepEqual(kinds, ['tui']);
});

const wrongHellos = {
  'the proof of another token': { proof: uiProof('other', nonce) },
  'the proof for another nonce': { proof: uiProof(token, 'cd'.repeat(32)) },
  'the proof of the backend': { proof },
  'the token itself as proof': { proof: token },
  'no proof': { proof: undefined },
  'no nonce': { nonce: undefined, proof: uiProof(token, undefined) },
  'a nonce that cannot be converted to a string': { nonce: unconvertible, proof: 'x' },
  'the nonce in an array': { nonce: [nonce] },
  'a proof that cannot be converted to a string': { proof: unconvertible },
  'the proof in an array': { proof: [uiProof(token, nonce)] },
  'a short nonce': { nonce: 'ab', proof: uiProof(token, 'ab') },
  'a wrong proof and a wrong protocol': { proof: 'wrong', protocol: 99 },
};
for (const [name, params] of Object.entries(wrongHellos)) {
  test(`hello with ${name} gets no answer`, async () => {
    const { server, kinds } = serve();
    const peer = openPeer(server);
    peer.send(hello(params));
    await peer.closed;
    assert.deepEqual(peer.received, []);
    assert.deepEqual(kinds, []);
  });
}

const malformedFirstMessages = {
  'hello without params': { id: 0, method: 'hello' },
  'hello with null as params': { id: 0, method: 'hello', params: null },
  'hello with an array as params': { id: 0, method: 'hello', params: [nonce] },
  'hello with a text as params': { id: 0, method: 'hello', params: nonce },
  'a method that cannot be converted to a string': { ...hello(), method: unconvertible },
  'no method': { id: 0 },
};
for (const [name, message] of Object.entries(malformedFirstMessages)) {
  test(`${name} gets no answer`, async () => {
    const { server, kinds } = serve();
    const peer = openPeer(server);
    peer.send(message);
    await peer.closed;
    assert.deepEqual(peer.received, []);
    assert.deepEqual(kinds, []);
  });
}

for (const [name, code] of [['protocol', 'protocol'], ['kind', 'kind']]) {
  test(`a ${name} that cannot be converted to a string is refused`, async () => {
    const { server } = serve();
    const peer = openPeer(server);
    peer.send(hello({ [name]: unconvertible }));
    assert.equal((await peer.next()).error.code, code);
    await peer.closed;
  });
}

test('only true takes over, an id of any type comes back unchanged', async () => {
  const { server } = serve();
  await openConnected(server, { kind: 'gui' });
  const second = openPeer(server);
  second.send({ ...hello({ kind: 'tui', takeOver: unconvertible }), id: unconvertible });
  assert.deepEqual(await second.next(), { id: unconvertible, result: { version: '1.2.3', occupiedBy: 'gui', proof } });
  assert.equal(server.connectedKind(), 'gui');
});

test('an exception while handling a message only closes the stream of that peer', async () => {
  let isBroken = true;
  const { server } = serve({
    onConnectionChange: (kind) => {
      if (kind && isBroken) throw new Error('kaputt');
    },
  });
  const peer = openPeer(server);
  assert.doesNotThrow(() => peer.send(hello()));
  await peer.closed;
  isBroken = false;
  await openConnected(server);
});

test('an answer that cannot be built closes only the stream of that peer and is logged without its message', async () => {
  const lines = [];
  const methods = { fail: () => Promise.reject(Object.create(null)) };
  const { server } = serve({ methods, log: (line) => lines.push(line) });
  const peer = await openConnected(server);
  peer.send({ id: 1, method: 'fail', params: {} });
  await peer.closed;
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Verbindung nach einem Fehler getrennt: TypeError at /);
  assert.doesNotMatch(lines[0], /convert/);
  await openConnected(server);
});

test('a wrong protocol is answered with version and proof of the backend, then closed', async () => {
  const { server } = serve();
  const peer = openPeer(server);
  peer.send(hello({ protocol: 99 }));
  const { id, error } = await peer.next();
  assert.equal(id, 0);
  assert.equal(error.code, 'protocol');
  assert.equal(error.version, '1.2.3');
  assert.equal(error.proof, proof);
  assert.match(error.message, /1\.2\.3/);
  await peer.closed;
  assert.equal(server.connectedKind(), null);
});

test('an unknown kind of UI is refused', async () => {
  const { server } = serve();
  const peer = openPeer(server);
  peer.send(hello({ kind: 'web' }));
  assert.equal((await peer.next()).error.code, 'kind');
  await peer.closed;
  assert.equal(server.connectedKind(), null);
});

test('calls before hello are not executed and get no answer', async () => {
  let calls = 0;
  const { server } = serve({ methods: { count: async () => ++calls } });
  const peer = openPeer(server);
  peer.send({ id: 1, method: 'count', params: {} });
  peer.send(hello());
  peer.send({ id: 2, method: 'count', params: {} });
  await peer.closed;
  assert.equal(calls, 0);
  assert.deepEqual(peer.received, []);
  assert.equal(server.connectedKind(), null);
});

test('a first message over 64 KB is cut off without an answer', async () => {
  const { server } = serve();
  const peer = openPeer(server);
  peer.send(hello({ padding: 'x'.repeat(64 * 1024) }));
  await peer.closed;
  assert.deepEqual(peer.received, []);
  assert.equal(server.connectedKind(), null);
});

test('a connected UI may send more than 64 KB', async () => {
  const { server } = serve({ methods: { size: async ({ data }) => data.length } });
  const peer = await openConnected(server);
  peer.send({ id: 1, method: 'size', params: { data: 'x'.repeat(200 * 1024) } });
  assert.deepEqual(await peer.next(), { id: 1, result: 200 * 1024 });
});

test('without hello in time the stream is closed', async () => {
  const { server } = serve({ helloTimeoutMs: 20 });
  const peer = openPeer(server);
  peer.stream.write('{"id":0');
  await peer.closed;
  assert.deepEqual(peer.received, []);
});

test('after hello the time limit no longer applies', async () => {
  const { server } = serve({ helloTimeoutMs: 20 });
  const connected = await openConnected(server);
  const second = openPeer(server);
  second.send(hello({ kind: 'tui' }));
  await second.next();
  await delay(60);
  assert.equal(connected.stream.destroyed, false);
  assert.equal(second.stream.destroyed, false);
});

test('a second UI sees who is connected and can only say hello again', async () => {
  let calls = 0;
  const { server, kinds } = serve({ methods: { count: async () => ++calls } });
  await openConnected(server, { kind: 'gui' });
  const second = openPeer(server);
  second.send(hello({ kind: 'tui' }));
  assert.deepEqual(await second.next(), { id: 0, result: { version: '1.2.3', occupiedBy: 'gui', proof } });
  second.send({ id: 1, method: 'count', params: {} });
  assert.equal((await second.next()).error.code, 'not-connected');
  assert.equal(calls, 0);
  assert.equal(server.connectedKind(), 'gui');
  assert.deepEqual(kinds, ['gui']);
});

test('a second UI does not receive events', async () => {
  const { server } = serve();
  const first = await openConnected(server);
  const second = openPeer(server);
  second.send(hello({ kind: 'tui' }));
  await second.next();
  server.emit('busy-changed', { ids: ['a'] });
  assert.deepEqual(await first.next(), { event: 'busy-changed', params: { ids: ['a'] } });
  assert.deepEqual(second.received, []);
});

test('take over sends taken-over to the first UI, closes it and connects the second', async () => {
  let calls = 0;
  const { server, kinds } = serve({ methods: { count: async () => ++calls } });
  const first = await openConnected(server, { kind: 'gui' });
  const second = openPeer(server);
  second.send(hello({ kind: 'tui' }));
  await second.next();
  second.send({ ...hello({ kind: 'tui', takeOver: true }), id: 1 });
  assert.deepEqual(await second.next(), { id: 1, result: { version: '1.2.3', occupiedBy: null, proof } });
  assert.deepEqual(await first.next(), { event: 'taken-over', params: {} });
  first.send({ id: 5, method: 'count', params: {} });
  await first.closed;
  assert.equal(calls, 0);
  assert.equal(server.connectedKind(), 'tui');
  assert.deepEqual(kinds, ['gui', 'tui']);
  second.send({ id: 2, method: 'count', params: {} });
  assert.deepEqual(await second.next(), { id: 2, result: 1 });
});

test('after the UI has gone the next one connects without take over', async () => {
  const { server, kinds } = serve();
  const first = await openConnected(server, { kind: 'gui' });
  first.stream.end();
  await first.closed;
  await openConnected(server, { kind: 'tui' });
  assert.deepEqual(kinds, ['gui', null, 'tui']);
});

test('a method that throws answers with its message and the server lives on', async () => {
  const { server } = serve({
    methods: {
      fail: async () => {
        throw new Error('kaputt');
      },
      failAtOnce: () => {
        throw 'nur Text';
      },
      cyclic: async () => {
        const result = {};
        result.self = result;
        return result;
      },
      echo: async (params) => params,
    },
  });
  const peer = await openConnected(server);
  peer.send({ id: 1, method: 'fail', params: {} });
  assert.deepEqual(await peer.next(), { id: 1, error: { message: 'kaputt' } });
  peer.send({ id: 2, method: 'failAtOnce', params: {} });
  assert.deepEqual(await peer.next(), { id: 2, error: { message: 'nur Text' } });
  peer.send({ id: 3, method: 'cyclic', params: {} });
  assert.match((await peer.next()).error.message, /circular/i);
  peer.send({ id: 4, method: 'echo', params: { a: 1 } });
  assert.deepEqual(await peer.next(), { id: 4, result: { a: 1 } });
});

test('a method without a result is answered with null, missing params are an empty object', async () => {
  let seen;
  const { server } = serve({ methods: { note: async (params) => void (seen = params) } });
  const peer = await openConnected(server);
  peer.send({ id: 1, method: 'note' });
  assert.deepEqual(await peer.next(), { id: 1, result: null });
  assert.deepEqual(seen, {});
});

for (const name of ['nope', 'constructor', '__proto__', 'hello', undefined]) {
  test(`the method ${name} is unknown`, async () => {
    const { server } = serve();
    const peer = await openConnected(server);
    peer.send({ id: 1, method: name, params: {} });
    const { id, error } = await peer.next();
    assert.equal(id, 1);
    assert.equal(error.code, 'unknown-method');
  });
}

test('a method that cannot be converted to a string is unknown', async () => {
  const { server } = serve();
  const peer = await openConnected(server);
  peer.send({ id: 1, method: unconvertible, params: {} });
  assert.equal((await peer.next()).error.code, 'unknown-method');
});

test('an event without a connected UI is dropped', () => {
  const { server } = serve();
  assert.doesNotThrow(() => server.emit('busy-changed', {}));
});

test('a connected UI that does not read is cut off once too much output waits for it', async () => {
  const { server, kinds } = serve({ maxWaitingBytes: 100 * 1024 });
  const [local, remote] = linkedPair();
  const closed = once(remote, 'close');
  server.accept(remote);
  writeMessage(local, hello());
  await delay(0);
  assert.deepEqual(kinds, ['gui']);

  const data = 'x'.repeat(10 * 1024);
  for (let i = 0; i < 5; i++) server.emit('pty-data', { data });
  assert.equal(remote.destroyed, false);
  for (let i = 0; i < 20; i++) server.emit('pty-data', { data });
  assert.equal(remote.destroyed, true);
  await closed;
  assert.ok(remote.writableLength < 120 * 1024);
  await openConnected(server, { kind: 'tui' });
});

test('close ends every stream and runs no further calls', async () => {
  let calls = 0;
  const { server } = serve({ methods: { count: async () => ++calls } });
  const connected = await openConnected(server);
  const silent = openPeer(server);
  server.close();
  connected.send({ id: 1, method: 'count', params: {} });
  await Promise.all([connected.closed, silent.closed]);
  assert.equal(calls, 0);
});

// What every later version of a UI and of the installer sends to end this backend. Never change it.
function endHello(params) {
  return { id: 0, method: 'hello', params: { nonce, proof: uiProof(token, nonce), end: true, ...params } };
}

// A backend whose sessions `counts` tells, and what its shutdown does.
function serveSessions(counts, shutdown = async () => {}) {
  let shutdowns = 0;
  const served = serve({
    countSessions: () => counts,
    methods: {
      shutdown: () => {
        shutdowns++;
        return shutdown();
      },
    },
  });
  return { ...served, shutdowns: () => shutdowns };
}

test('hello with end ends a backend without sessions, whatever protocol and kind it names', async () => {
  for (const params of [{}, { protocol: 99, kind: 'web' }]) {
    const { server, kinds, shutdowns } = serveSessions({ running: 0, busy: 0 });
    const peer = openPeer(server);
    peer.send(endHello(params));
    const result = { version: '1.2.3', ended: true, running: 0, busy: 0, occupiedBy: null, proof };
    assert.deepEqual(await peer.next(), { id: 0, result });
    await peer.closed;
    assert.equal(shutdowns(), 1);
    assert.deepEqual(kinds, [], 'it does not count as a UI');
  }
});

test('hello with end only tells what runs until it may end that too', async () => {
  const { server, shutdowns } = serveSessions({ running: 3, busy: 1 });
  for (const endSessions of [undefined, false, 1, 'true', unconvertible]) {
    const peer = openPeer(server);
    peer.send(endHello({ endSessions }));
    const result = { version: '1.2.3', ended: false, running: 3, busy: 1, occupiedBy: null, proof };
    assert.deepEqual(await peer.next(), { id: 0, result });
    await peer.closed;
  }
  assert.equal(shutdowns(), 0);
  const peer = openPeer(server);
  peer.send(endHello({ endSessions: true }));
  assert.equal((await peer.next()).result.ended, true);
  assert.equal(shutdowns(), 1);
});

test('hello with end leaves a connected UI alone unless it takes over, then that UI has to go', async () => {
  const { server, shutdowns } = serveSessions({ running: 0, busy: 0 });
  const ui = await openConnected(server);
  const asking = openPeer(server);
  asking.send(endHello());
  const { ended, occupiedBy } = (await asking.next()).result;
  assert.deepEqual([ended, occupiedBy, shutdowns()], [false, 'gui', 0]);
  assert.equal(server.connectedKind(), 'gui');
  const ending = openPeer(server);
  ending.send(endHello({ takeOver: true }));
  assert.equal((await ending.next()).result.ended, true);
  assert.deepEqual(await ui.next(), { event: 'taken-over', params: {} });
  await ui.closed;
});

test('if the shutdown is refused, hello with end says why and changes nothing', async () => {
  const refusal = Object.assign(new Error('Bitte warte'), { code: 'update-running' });
  const { server } = serveSessions({ running: 0, busy: 0 }, () => Promise.reject(refusal));
  const ui = await openConnected(server);
  const peer = openPeer(server);
  peer.send(endHello({ takeOver: true }));
  const error = { message: 'Bitte warte', code: 'update-running', version: '1.2.3', proof };
  assert.deepEqual(await peer.next(), { id: 0, error });
  await peer.closed;
  assert.equal(server.connectedKind(), 'gui');
  assert.deepEqual(ui.received, []);
});

test('hello with end and a wrong proof ends nothing and gets no answer', async () => {
  const { server, shutdowns } = serveSessions({ running: 0, busy: 0 });
  const peer = openPeer(server);
  peer.send(endHello({ proof: 'wrong', endSessions: true, takeOver: true }));
  await peer.closed;
  assert.deepEqual([peer.received, shutdowns()], [[], 0]);
});

test('a tray sits beside the UI, gets only the events about the state and calls only its methods', async () => {
  const { server, kinds } = serve({ methods: { list: () => 'liste', write: () => 'geschrieben' } });
  const ui = await openConnected(server, { kind: 'gui' });
  const tray = openPeer(server);
  tray.send(hello({ kind: 'tray' }));
  assert.deepEqual(await tray.next(), { id: 0, result: { version: '1.2.3', occupiedBy: 'gui', proof } });
  assert.deepEqual([server.connectedKind(), kinds], ['gui', ['gui']]);

  server.emit('output', { data: 'x' });
  server.emit('busy-changed', { ids: ['a'] });
  assert.deepEqual(await tray.next(), { event: 'busy-changed', params: { ids: ['a'] } });
  tray.send({ id: 1, method: 'write' });
  assert.equal((await tray.next()).error.code, 'unknown-method');
  tray.send({ id: 2, method: 'list' });
  assert.deepEqual(await tray.next(), { id: 2, result: 'liste' });

  ui.stream.destroy();
  await ui.closed;
  assert.deepEqual([server.connectedKind(), kinds], [null, ['gui', null]]);
});

test('a program sits beside the UI like a tray, and may also start, message and remove sessions', async () => {
  const names = ['list', 'start-session', 'send-message', 'remove', 'write', 'shutdown'];
  const { server, kinds } = serve({ methods: Object.fromEntries(names.map((name) => [name, () => name])) });
  const program = openPeer(server);
  program.send(hello({ kind: 'program' }));
  assert.deepEqual(await program.next(), { id: 0, result: { version: '1.2.3', occupiedBy: null, proof } });
  assert.deepEqual([server.connectedKind(), kinds], [null, []]);
  server.emit('pty-data', { data: 'x' });
  server.emit('attention-changed', { ids: ['a'] });
  assert.deepEqual(await program.next(), { event: 'attention-changed', params: { ids: ['a'] } });
  const answers = [];
  for (const method of names) {
    program.send({ id: 1, method });
    const { result, error } = await program.next();
    answers.push(result ?? error.code);
  }
  assert.deepEqual(answers, ['list', 'start-session', 'send-message', 'remove', 'unknown-method', 'unknown-method']);
});
