const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSessionClient } = require('../client/session-client');
const { emptyState } = require('../client/session-list');
const { until } = require('./claude-setup');

const listed = { ...emptyState, running: ['a'] };
const { toolsProgress, ...listAnswer } = listed;
const failure = (code) => Object.assign(new Error(`Fehler ${code}`), { code });

// Like a connection of client/connection.js, with the backend in the hands of the test.
function fakeConnection({ occupiedBy = null, eventsBeforeList = [], list = listAnswer, backendVersion = '1' } = {}) {
  const handlers = new Map();
  const held = [];
  const connection = {
    occupiedBy,
    backendVersion,
    calls: [],
    isClosed: false,
    takeOver: async () => {
      connection.calls.push('takeOver');
      connection.occupiedBy = null;
    },
    on: (event, handler) => {
      handlers.set(event, handler);
      held.filter(([name]) => name === event).forEach(([, params]) => handler(params));
    },
    emit: (event, params) => (handlers.has(event) ? handlers.get(event)(params) : held.push([event, params])),
    close: () => (connection.isClosed = true),
    answers: { list },
    call: async (method, params, onAnswer) => {
      connection.calls.push(method);
      if (method === 'list') eventsBeforeList.forEach(([event, eventParams]) => connection.emit(event, eventParams));
      const answer = connection.answers[method];
      if (answer instanceof Error) throw answer;
      onAnswer?.(answer);
      return answer;
    },
  };
  return connection;
}

// `outcomes` are the results of the attempts to connect, one after the other.
function openClient(outcomes, options = {}) {
  const events = [];
  let attempts = 0;
  const client = createSessionClient({
    version: '1',
    endBackend: async () => assert.fail('nothing is to be ended'),
    confirmReplace: async () => assert.fail('nothing is to be asked'),
    connect: async () => {
      const outcome = outcomes[attempts++];
      if (outcome instanceof Error) throw outcome;
      assert.ok(outcome, 'one attempt too many');
      return outcome;
    },
    confirmTakeOver: async () => assert.fail('nobody else is connected'),
    onEvent: (event, params, before) => events.push({ event, params, before }),
    ...options,
  });
  const statuses = () =>
    events.filter(({ event }) => event === 'connection-changed').map(({ params }) => params.status);
  return { client, events, statuses, attempts: () => attempts };
}

test('after connecting the UI gets the state and then the events', async () => {
  const connection = fakeConnection();
  const { client, events, statuses } = openClient([connection]);
  assert.deepEqual(client.state, emptyState);
  await client.start();
  connection.emit('running-changed', { ids: ['a', 'b'] });
  assert.deepEqual(statuses(), ['connecting', 'connected']);
  assert.deepEqual(events.slice(2).map(({ event }) => event), ['state', 'running-changed']);
  assert.deepEqual(events[2].params, listed);
  assert.deepEqual(events[3].before.running, ['a']);
  assert.deepEqual(client.state.running, ['a', 'b']);
});

test('events from before the list are older than it, only the progress of an update is not in it', async () => {
  const eventsBeforeList = [
    ['running-changed', { ids: [] }],
    ['update-tools-progress', { text: '2/4 Marketplaces' }],
  ];
  const { client, events } = openClient([fakeConnection({ eventsBeforeList })]);
  await client.start();
  assert.deepEqual(client.state.running, ['a']);
  assert.equal(client.state.toolsProgress, '2/4 Marketplaces');
  assert.equal(events.filter(({ event }) => event === 'running-changed').length, 0);
});

test('the screen of a session comes before what follows the answer', async () => {
  const connection = fakeConnection();
  const { client, events } = openClient([connection]);
  await client.start();
  connection.answers.attach = { snapshot: 'S', cols: 80, rows: 24, running: true };
  const attached = client.attach({ id: 'a', cols: 80, rows: 24 });
  connection.emit('pty-data', { id: 'a', data: 'x' });
  await attached;
  assert.deepEqual(events.slice(-2).map(({ event }) => event), ['screen', 'pty-data']);
  assert.deepEqual(events.at(-2).params, { id: 'a', snapshot: 'S', cols: 80, rows: 24, running: true });
});

test('a UI that is asked and agrees takes over, another one stays out', async () => {
  const agreed = fakeConnection({ occupiedBy: 'tui' });
  const asked = [];
  const confirmTakeOver = async (kind) => {
    asked.push(kind);
    return asked.length === 1;
  };
  const first = openClient([agreed], { confirmTakeOver });
  await first.client.start();
  assert.deepEqual(agreed.calls, ['takeOver', 'list']);

  const declined = fakeConnection({ occupiedBy: 'tui' });
  const second = openClient([declined], { confirmTakeOver });
  await second.client.start();
  assert.deepEqual(asked, ['tui', 'tui']);
  assert.deepEqual([declined.calls, declined.isClosed], [[], true]);
  assert.equal(second.statuses().at(-1), 'declined');
});

test('if the backend goes, the sessions count as ended and a new one is started', async () => {
  const connection = fakeConnection();
  const { client, events, statuses } = openClient([connection, fakeConnection({ list: { ...listAnswer, running: [] } })]);
  await client.start();
  connection.emit('close');
  assert.deepEqual(client.state.running, []);
  await until(() => statuses().at(-1) === 'connected');
  assert.deepEqual(statuses(), ['connecting', 'connected', 'restarting', 'connected']);
  assert.equal(events.find(({ event }) => event === 'close').before.running[0], 'a');
  assert.equal(events.findLast(({ event }) => event === 'connection-changed').params.wasLost, true);
});

test('a close right after the list is not missed', async () => {
  const connection = fakeConnection();
  const { client, statuses } = openClient([connection, fakeConnection()]);
  const { call } = connection;
  connection.call = async (...args) => {
    const answer = await call(...args);
    connection.emit('close');
    return answer;
  };
  await client.start();
  await until(() => statuses().length === 4);
  assert.deepEqual(statuses(), ['connecting', 'connected', 'restarting', 'connected']);
});

test('after two failures in a row nothing is tried until the user asks for it', async () => {
  const { client, statuses, events, attempts } = openClient([
    failure('unreachable'),
    failure('unreachable'),
    fakeConnection(),
  ]);
  await client.start();
  assert.deepEqual([attempts(), statuses().at(-1)], [2, 'failed']);
  assert.deepEqual(events.at(-1).params.error, { code: 'unreachable', message: 'Fehler unreachable' });
  await client.start();
  assert.equal(statuses().at(-1), 'connected');
});

test('a backend that dies soon after each start does not go on for ever', async () => {
  const connections = [fakeConnection(), fakeConnection()];
  const { client, statuses, events, attempts } = openClient(connections);
  await client.start();
  connections[0].emit('close');
  await until(() => statuses().filter((status) => status === 'connected').length === 2);
  connections[1].emit('close');
  await until(() => statuses().at(-1) === 'failed');
  assert.equal(attempts(), 2);
  assert.match(events.at(-1).params.error.message, /crash\.log/);
});

test('a backend that has run for a while is no failure', async () => {
  const connections = Array.from({ length: 5 }, () => fakeConnection());
  const { client, statuses } = openClient(connections, { stableMs: 0 });
  await client.start();
  for (const [index, connection] of connections.slice(0, -1).entries()) {
    connection.emit('close');
    await until(() => statuses().filter((status) => status === 'connected').length === index + 2);
  }
});

test('what another attempt cannot change is not tried again', async () => {
  for (const code of ['proof', 'ENOENT']) {
    const { client, statuses, attempts } = openClient([failure(code)]);
    await client.start();
    assert.deepEqual([attempts(), statuses().at(-1)], [1, 'failed'], code);
  }
});

test('starting twice at once connects once', async () => {
  const { client, attempts } = openClient([fakeConnection()]);
  await Promise.all([client.start(), client.start()]);
  assert.equal(attempts(), 1);
});

test('a UI that was taken over does not come back', async () => {
  const connection = fakeConnection();
  const { client, statuses, attempts } = openClient([connection]);
  await client.start();
  connection.emit('taken-over', {});
  assert.deepEqual([statuses().at(-1), attempts()], ['taken-over', 1]);
  await assert.rejects(client.call('stop', { id: 'a' }), { code: 'closed' });
});

test('a UI that is taken over while it still loads the list does not come back', async () => {
  const connection = fakeConnection({ eventsBeforeList: [['taken-over', {}]], list: failure('closed') });
  const { client, statuses, attempts } = openClient([connection]);
  await client.start();
  assert.deepEqual([statuses().at(-1), attempts()], ['taken-over', 1]);
});

test('what is called while the connection is being opened waits for it, in order', async () => {
  const connection = fakeConnection();
  const { client } = openClient([failure('unreachable'), connection]);
  connection.answers.create = 'id';
  const started = client.start();
  const calls = [client.call('create', {}), client.call('view', {}), client.shutdown()];
  await started;
  assert.equal((await Promise.all(calls))[0], 'id');
  assert.deepEqual(connection.calls, ['list', 'create', 'view', 'shutdown']);
});

test('a call that waits for a connection in vain is refused', async () => {
  const { client } = openClient([failure('proof')]);
  void client.start();
  await assert.rejects(client.call('create', {}), { code: 'closed' });
});

test('whether there is a connection is known once the list is there or all attempts have failed', async () => {
  const { client } = openClient([failure('unreachable'), fakeConnection()]);
  assert.equal(await client.isConnected(), false);
  void client.start();
  assert.equal(await client.isConnected(), true);
  assert.deepEqual(client.state.running, ['a']);
  const { client: failing } = openClient([failure('proof')]);
  void failing.start();
  assert.equal(await failing.isConnected(), false);
});

test('without a connection a call is refused', async () => {
  const { client } = openClient([]);
  await assert.rejects(client.call('stop', { id: 'a' }), { code: 'closed' });
  await assert.rejects(client.shutdown(), { code: 'closed' });
});

test('after a shutdown the end of the backend is no loss', async () => {
  const connection = fakeConnection();
  const { client, statuses } = openClient([connection]);
  await client.start();
  connection.answers.shutdown = null;
  await client.shutdown();
  connection.emit('close');
  assert.deepEqual(statuses(), ['connecting', 'connected']);
});

test('a refused shutdown changes nothing, a later loss is noticed', async () => {
  const connection = fakeConnection();
  const { client, statuses } = openClient([connection, fakeConnection()]);
  await client.start();
  connection.answers.shutdown = failure('update-running');
  await assert.rejects(client.shutdown(), { code: 'update-running' });
  connection.emit('close');
  await until(() => statuses().length === 4);
});

test('a backend that goes during the shutdown has ended as wanted', async () => {
  const connection = fakeConnection();
  const { client } = openClient([connection]);
  await client.start();
  connection.answers.shutdown = failure('closed');
  await client.shutdown();
});

// `answers` are those of a backend to the wish to end it, one after the other. What was wished and asked is noted.
function otherBackend(answers, { agrees = true, takesOver = true } = {}) {
  const log = [];
  const confirm = (name, isAgreed) => async (params) => {
    log.push([name, params]);
    return isAgreed;
  };
  const options = {
    endBackend: async (wish) => {
      log.push(['end', wish]);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    confirmReplace: confirm('replace', agrees),
    confirmTakeOver: confirm('takeOver', takesOver),
  };
  return { options, log };
}

const idle = { version: '0', ended: true, running: 0, busy: 0, occupiedBy: null };
const withSessions = { version: '0', ended: false, running: 2, busy: 1, occupiedBy: null };
const otherProtocol = () => Object.assign(failure('protocol'), { version: '0' });

test('a backend of another version without sessions is replaced without a question', async () => {
  const old = fakeConnection({ backendVersion: '0' });
  const { options, log } = otherBackend([idle]);
  const { client, statuses, attempts } = openClient([old, fakeConnection()], options);
  await client.start();
  assert.deepEqual(log, [['end', { takeOver: true, endSessions: false }]]);
  assert.deepEqual([statuses(), attempts()], [['connecting', 'connected'], 2]);
  assert.deepEqual([old.isClosed, old.calls], [true, []]);
});

test('with sessions the user decides whether a backend of another version ends', async () => {
  const old = fakeConnection({ backendVersion: '0' });
  const { options, log } = otherBackend([withSessions, { ...withSessions, ended: true }]);
  const agreeing = openClient([old, fakeConnection()], options);
  await agreeing.client.start();
  assert.deepEqual(log, [
    ['end', { takeOver: true, endSessions: false }],
    ['replace', withSessions],
    ['end', { takeOver: true, endSessions: true }],
  ]);
  assert.equal(agreeing.attempts(), 2);

  const kept = fakeConnection({ backendVersion: '0' });
  const declining = openClient([kept], otherBackend([withSessions], { agrees: false }).options);
  await declining.client.start();
  assert.deepEqual([declining.statuses(), kept.calls], [['connecting', 'connected'], ['list']]);
  assert.deepEqual([kept.isClosed, declining.client.state.running], [false, ['a']]);
});

test('a UI that goes on with another version is not asked again', async () => {
  const connections = [fakeConnection({ backendVersion: '0' }), fakeConnection({ backendVersion: '0' })];
  const { options, log } = otherBackend([withSessions], { agrees: false });
  const { client, statuses } = openClient(connections, options);
  await client.start();
  connections[0].emit('close');
  await until(() => statuses().length === 4);
  assert.equal(log.length, 2);
});

test('with another protocol the UI goes if the sessions are to go on', async () => {
  const { options, log } = otherBackend([withSessions], { agrees: false });
  const declining = openClient([otherProtocol()], options);
  await declining.client.start();
  assert.deepEqual(declining.statuses(), ['connecting', 'declined']);
  assert.deepEqual(log, [['end', { takeOver: false, endSessions: false }], ['replace', withSessions]]);

  const ended = { ...withSessions, ended: true };
  const agreeing = openClient([otherProtocol(), fakeConnection()], otherBackend([withSessions, ended]).options);
  await agreeing.client.start();
  assert.deepEqual(agreeing.statuses(), ['connecting', 'connected']);
  const withoutSessions = openClient([otherProtocol(), fakeConnection()], otherBackend([idle]).options);
  await withoutSessions.client.start();
  assert.deepEqual(withoutSessions.statuses(), ['connecting', 'connected']);
});

test('with another protocol a UI that is open there is only taken over with consent', async () => {
  const occupied = { ...withSessions, running: 0, occupiedBy: 'tui' };
  const declining = otherBackend([occupied], { takesOver: false });
  const { client, statuses } = openClient([otherProtocol()], declining.options);
  await client.start();
  assert.equal(statuses().at(-1), 'declined');
  assert.deepEqual(declining.log.at(-1), ['takeOver', 'tui']);
  const agreeing = otherBackend([occupied, idle]);
  await openClient([otherProtocol(), fakeConnection()], agreeing.options).client.start();
  assert.deepEqual(agreeing.log.at(-1), ['end', { takeOver: true, endSessions: false }]);
});

test('while its tools are updated a backend of another version stays', async () => {
  const same = openClient([fakeConnection({ backendVersion: '0' })], otherBackend([failure('update-running')]).options);
  await same.client.start();
  assert.equal(same.statuses().at(-1), 'connected');
  const other = openClient([otherProtocol()], otherBackend([failure('update-running')]).options);
  await other.client.start();
  assert.deepEqual([other.statuses().at(-1), other.attempts()], ['failed', 1]);
  assert.equal(other.events.at(-1).params.error.message, 'Fehler update-running');
});

test('a backend that has gone by itself in the meantime needs no end, and a new one of another version stays', async () => {
  const { options, log } = otherBackend([null]);
  const old = () => fakeConnection({ backendVersion: '0' });
  const { client, statuses } = openClient([old(), old()], options);
  await client.start();
  assert.deepEqual([statuses().at(-1), log.length], ['connected', 1]);
});

test('without somebody to ask the sessions of another version go on', async () => {
  const { options } = otherBackend([withSessions]);
  const { client, statuses } = openClient([fakeConnection({ backendVersion: '0' })], { ...options, confirmReplace: undefined });
  await client.start();
  assert.equal(statuses().at(-1), 'connected');
});

// Asks nothing if `answers` is empty. The outcome of each call to install is one of `outcomes`.
async function openUpdate({ running = ['a'], outcomes = [null], answers = [] }) {
  const appUpdate = { state: 'available', installed: '1', version: '2' };
  const connection = fakeConnection({ list: { ...listAnswer, running, appUpdate } });
  const { client, statuses, events } = openClient([connection, fakeConnection()]);
  await client.start();
  const { call } = connection;
  const wishes = [];
  connection.call = async (method, params, onAnswer) => {
    if (method !== 'install-app-update') return call(method, params, onAnswer);
    wishes.push(params);
    const outcome = outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  let questions = 0;
  const confirm = async () => {
    assert.ok(questions < answers.length, 'one question too many');
    return answers[questions++];
  };
  const install = () => client.installAppUpdate({ pids: [7], restart: true, confirm });
  return { client, connection, install, wishes, statuses, events, questions: () => questions };
}

test('an update of the app asks only if sessions run', async () => {
  const idle = await openUpdate({ running: [] });
  assert.equal(await idle.install(), true);
  assert.deepEqual(idle.wishes, [{ pids: [7], restart: true, endSessions: false }]);
  const agreed = await openUpdate({ answers: [true] });
  await agreed.install();
  assert.deepEqual(agreed.wishes, [{ pids: [7], restart: true, endSessions: true }]);
  const declined = await openUpdate({ answers: [false] });
  assert.equal(await declined.install(), false);
  assert.deepEqual(declined.wishes, []);
});

test('if a session was started during the download, the update asks then', async () => {
  const running = () => failure('sessions-running');
  const agreed = await openUpdate({ running: [], outcomes: [running(), null], answers: [true] });
  assert.equal(await agreed.install(), true);
  assert.deepEqual(agreed.wishes.map(({ endSessions }) => endSessions), [false, true]);
  const declined = await openUpdate({ running: [], outcomes: [running()], answers: [false] });
  assert.equal(await declined.install(), false);
  const failed = await openUpdate({ running: [], outcomes: [failure('update-running')] });
  await assert.rejects(failed.install(), { code: 'update-running' });
});

test('the end of the backend for an update is no loss, the UI has to go', async () => {
  const { client, connection, install, statuses, events } = await openUpdate({ running: [], outcomes: [failure('closed')] });
  connection.emit('app-update-changed', { state: 'installing', installed: '1', version: '2' });
  assert.equal(await install(), true, 'the answer can get lost at the end');
  connection.emit('close');
  assert.deepEqual(statuses(), ['connecting', 'connected', 'updating']);
  assert.equal(events.at(-1).event, 'connection-changed');
  await assert.rejects(client.call('stop', { id: 'a' }), { code: 'closed' });
});

test('a backend that is lost during the download of an update is replaced as always', async () => {
  const { connection, statuses } = await openUpdate({});
  connection.emit('app-update-changed', { state: 'downloading', installed: '1', version: '2', percent: 3 });
  connection.emit('close');
  await until(() => statuses().at(-1) === 'connected' && statuses().length === 4);
});
