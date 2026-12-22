const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSessionClient } = require('../client/session-client');
const { emptyState } = require('../client/session-list');
const { until } = require('./claude-setup');

const listed = { ...emptyState, running: ['a'] };
const { toolsProgress, ...listAnswer } = listed;
const failure = (code) => Object.assign(new Error(`Fehler ${code}`), { code });

// Like a connection of client/connection.js, with the backend in the hands of the test.
function fakeConnection({ occupiedBy = null, eventsBeforeList = [], list = listAnswer } = {}) {
  const handlers = new Map();
  const held = [];
  const connection = {
    occupiedBy,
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
  for (const code of ['protocol', 'proof', 'ENOENT']) {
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
  const { client } = openClient([failure('protocol')]);
  void client.start();
  await assert.rejects(client.call('create', {}), { code: 'closed' });
});

test('whether there is a connection is known once the list is there or all attempts have failed', async () => {
  const { client } = openClient([failure('unreachable'), fakeConnection()]);
  assert.equal(await client.isConnected(), false);
  void client.start();
  assert.equal(await client.isConnected(), true);
  assert.deepEqual(client.state.running, ['a']);
  const { client: failing } = openClient([failure('protocol')]);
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
