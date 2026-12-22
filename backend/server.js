const crypto = require('crypto');
const { PROTOCOL_VERSION, readMessages, writeMessage, endStream } = require('./protocol');

const HELLO_TIMEOUT_MS = 5000;
const HELLO_MAX_BYTES = 64 * 1024;
const uiKinds = ['gui', 'tui'];

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest();
}

function errorAnswer(error) {
  return { message: error?.message ?? String(error), code: error?.code };
}

function createServer({ token, version, methods, onConnectionChange = () => {}, helloTimeoutMs = HELLO_TIMEOUT_MS }) {
  const tokenHash = sha256(token);
  const connections = new Set();
  let connected = null;

  // Comparing hashes keeps the length of the token secret too, timingSafeEqual only takes equal lengths.
  function isToken(candidate) {
    return typeof candidate === 'string' && crypto.timingSafeEqual(sha256(candidate), tokenHash);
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
    writeMessage(connection.stream, { id, error });
    end(connection);
  }

  function handleHello(connection, { id, params = {} }) {
    const { stream } = connection;
    if (!isToken(params.token)) {
      stream.destroy();
      return;
    }
    clearTimeout(connection.helloTimer);
    if (params.protocol !== PROTOCOL_VERSION) {
      const message = `Das laufende Backend hat die Version ${version} und spricht ein anderes Protokoll.`;
      refuse(connection, id, { message, code: 'protocol', version });
      return;
    }
    if (!uiKinds.includes(params.kind)) {
      refuse(connection, id, { message: 'Unbekannte Art von Oberfläche.', code: 'kind' });
      return;
    }
    if (connected && params.takeOver !== true) {
      connection.state = 'waiting';
      writeMessage(stream, { id, result: { version, occupiedBy: connected.kind } });
      return;
    }
    if (connected) {
      writeMessage(connected.stream, { event: 'taken-over', params: {} });
      end(connected);
    }
    connection.state = 'connected';
    connection.kind = params.kind;
    connection.reader.setMaxLineBytes(Infinity);
    writeMessage(stream, { id, result: { version, occupiedBy: null } });
    setConnected(connection);
  }

  async function handleCall({ stream }, { id, method, params = {} }) {
    if (!Object.hasOwn(methods, method)) {
      writeMessage(stream, { id, error: { message: `Unbekannte Methode: ${method}`, code: 'unknown-method' } });
      return;
    }
    try {
      const result = await methods[method](params);
      writeMessage(stream, { id, result: result ?? null });
    } catch (error) {
      writeMessage(stream, { id, error: errorAnswer(error) });
    }
  }

  function handleMessage(connection, message) {
    if (connection.state === 'ended') return;
    if (connection.state === 'connected') handleCall(connection, message);
    else if (message.method === 'hello') handleHello(connection, message);
    else if (connection.state === 'waiting') {
      const error = { message: 'Eine andere Oberfläche ist verbunden.', code: 'not-connected' };
      writeMessage(connection.stream, { id: message.id, error });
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
      if (connected === connection) setConnected(null);
    });
    connection.reader = readMessages(stream, (message) => handleMessage(connection, message), {
      maxLineBytes: HELLO_MAX_BYTES,
    });
  }

  function emit(event, params = {}) {
    if (connected) writeMessage(connected.stream, { event, params });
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
