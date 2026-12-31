const { describeError } = require('./log');
const {
  PROTOCOL_VERSION,
  UNPROVEN_MAX_LINE_BYTES,
  backendProof,
  endStream,
  isProof,
  readMessages,
  uiProof,
  writeMessage,
} = require('./protocol');

const HELLO_TIMEOUT_MS = 5000;
const MAX_WAITING_BYTES = 64 * 1024 * 1024;
const noncePattern = /^[0-9a-f]{64}$/;
const uiKinds = ['gui', 'tui'];
const stateEvents = [
  'list-changed',
  'running-changed',
  'busy-changed',
  'permissions-changed',
  'outdated-changed',
  'update-tools-progress',
  'update-tools-ended',
];
// They sit beside the UI: neither takes its place or keeps the backend alive. The tray icon shows how the backend is
// doing, a program of the user works with the sessions without showing them.
const companions = new Map([
  ['tray', { events: stateEvents, methods: ['list', 'update-tools', 'restart-outdated', 'shutdown'] }],
  [
    'program',
    { events: [...stateEvents, 'attention-changed'], methods: ['list', 'start-session', 'send-message', 'remove'] },
  ],
]);

function errorAnswer(error) {
  return { message: error?.message ?? String(error), code: error?.code };
}

function createServer({
  token,
  version,
  methods,
  countSessions = () => ({ running: 0, busy: 0 }),
  onConnectionChange = () => {},
  log = () => {},
  helloTimeoutMs = HELLO_TIMEOUT_MS,
  maxWaitingBytes = MAX_WAITING_BYTES,
}) {
  const connections = new Set();
  const beside = new Set();
  let connected = null;

  function knowsToken({ nonce, proof }) {
    return typeof nonce === 'string' && noncePattern.test(nonce) && isProof(proof, uiProof(token, nonce));
  }

  // A UI that does not read must not fill the memory of the backend. It can connect again.
  function send({ stream }, message) {
    writeMessage(stream, message);
    if (stream.writableLength > maxWaitingBytes) stream.destroy();
  }

  function setConnected(connection) {
    connected = connection;
    onConnectionChange(connectedKind());
  }

  function end(connection) {
    connection.state = 'ended';
    endStream(connection.stream);
  }

  function refuse(connection, id, error) {
    send(connection, { id, error });
    end(connection);
  }

  function leaveToOther(connection) {
    send(connection, { event: 'taken-over', params: {} });
    end(connection);
  }

  // Never change its form, neither the params nor the answer: with it every other version of a UI and the installer end
  // this backend. It only tells what is in the way unless `takeOver` and `endSessions` say that this may end too.
  async function handleEnd(connection, id, { takeOver, endSessions }, proof) {
    connection.state = 'ending';
    const occupiedBy = connectedKind();
    const { running, busy } = countSessions();
    const mayEnd = (!occupiedBy || takeOver === true) && (!running || endSessions === true);
    if (mayEnd) {
      try {
        await methods.shutdown();
      } catch (error) {
        refuse(connection, id, { ...errorAnswer(error), version, proof });
        return;
      }
      if (connected) leaveToOther(connected);
    }
    send(connection, { id, result: { version, ended: mayEnd, running, busy, occupiedBy, proof } });
    end(connection);
  }

  async function handleHello(connection, { id, params = {} }) {
    const { stream } = connection;
    if (!knowsToken(params)) {
      stream.destroy();
      return;
    }
    clearTimeout(connection.helloTimer);
    const proof = backendProof(token, params.nonce);
    if (params.end === true) {
      await handleEnd(connection, id, params, proof);
      return;
    }
    if (params.protocol !== PROTOCOL_VERSION) {
      const message = `Das laufende Backend hat die Version ${version} und spricht ein anderes Protokoll.`;
      refuse(connection, id, { message, code: 'protocol', version, proof });
      return;
    }
    if (companions.has(params.kind)) {
      connection.state = 'beside';
      connection.kind = params.kind;
      connection.reader.setMaxLineBytes(Infinity);
      beside.add(connection);
      send(connection, { id, result: { version, occupiedBy: connectedKind(), proof } });
      return;
    }
    if (!uiKinds.includes(params.kind)) {
      refuse(connection, id, { message: 'Unbekannte Art von Oberfläche.', code: 'kind', proof });
      return;
    }
    if (connected && params.takeOver !== true) {
      connection.state = 'waiting';
      send(connection, { id, result: { version, occupiedBy: connected.kind, proof } });
      return;
    }
    if (connected) leaveToOther(connected);
    connection.state = 'connected';
    connection.kind = params.kind;
    connection.reader.setMaxLineBytes(Infinity);
    send(connection, { id, result: { version, occupiedBy: null, proof } });
    setConnected(connection);
  }

  async function handleCall(connection, { id, method, params = {} }) {
    const isAllowed = connection.state !== 'beside' || companions.get(connection.kind).methods.includes(method);
    if (typeof method !== 'string' || !Object.hasOwn(methods, method) || !isAllowed) {
      const name = typeof method === 'string' ? method : JSON.stringify(method);
      send(connection, { id, error: { message: `Unbekannte Methode: ${name}`, code: 'unknown-method' } });
      return;
    }
    try {
      const result = await methods[method](params);
      send(connection, { id, result: result ?? null });
    } catch (error) {
      send(connection, { id, error: errorAnswer(error) });
    }
  }

  // Whatever a peer sends, it must not end the process and with it the sessions.
  async function handleSafely(connection, message) {
    try {
      await handleMessage(connection, message);
    } catch (error) {
      log(`Verbindung nach einem Fehler getrennt: ${describeError(error)}`);
      connection.stream.destroy();
    }
  }

  async function handleMessage(connection, message) {
    if (['ending', 'ended'].includes(connection.state)) return;
    if (['connected', 'beside'].includes(connection.state)) await handleCall(connection, message);
    else if (message.method === 'hello') await handleHello(connection, message);
    else if (connection.state === 'waiting') {
      const error = { message: 'Eine andere Oberfläche ist verbunden.', code: 'not-connected' };
      send(connection, { id: message.id, error });
    } else connection.stream.destroy();
  }

  function accept(stream) {
    const connection = { stream, kind: null, state: 'new' };
    connections.add(connection);
    connection.helloTimer = setTimeout(() => stream.destroy(), helloTimeoutMs);
    // Every error is followed by close, which does the cleaning up.
    stream.on('error', () => {});
    stream.on('end', () => stream.destroy());
    stream.on('close', () => {
      clearTimeout(connection.helloTimer);
      connections.delete(connection);
      beside.delete(connection);
      if (connected === connection) setConnected(null);
    });
    connection.reader = readMessages(stream, (message) => handleSafely(connection, message), {
      maxLineBytes: UNPROVEN_MAX_LINE_BYTES,
    });
  }

  function emit(event, params = {}) {
    if (connected) send(connected, { event, params });
    beside.forEach((one) => companions.get(one.kind).events.includes(event) && send(one, { event, params }));
  }

  function connectedKind() {
    return connected ? connected.kind : null;
  }

  function close() {
    connections.forEach(end);
  }

  return { accept, emit, connectedKind, close };
}

module.exports = { createServer };
