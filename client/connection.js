const { spawn } = require('child_process');
const { EventEmitter, once } = require('events');
const net = require('net');
const os = require('os');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');
const { defaultDataDir, readBackendInfo } = require('../backend/address');
const { PROTOCOL_VERSION, readMessages, writeMessage, endStream } = require('../backend/protocol');

const RETRY_INTERVAL_MS = 50;
const backendPath = path.join(__dirname, '..', 'backend', 'index.js');

function errorWith(message, details) {
  return Object.assign(new Error(message), details);
}

async function connectStream(stream, { kind, token, takeOver = false }) {
  const events = new EventEmitter();
  const pending = new Map();
  let nextId = 1;
  let isLeaving = false;
  let backend;

  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!stream.writable) {
        reject(closedError());
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      writeMessage(stream, { id, method, params });
    });
  }

  function closedError() {
    return errorWith('Die Verbindung zum Backend ist geschlossen.', { code: 'closed' });
  }

  function handleMessage({ id, result, error, event, params }) {
    if (event) {
      if (event === 'taken-over') isLeaving = true;
      events.emit(event, params);
      return;
    }
    const answered = pending.get(id);
    pending.delete(id);
    if (error) answered?.reject(errorWith(error.message, error));
    else answered?.resolve(result);
  }

  async function sayHello(withTakeOver) {
    backend = await call('hello', { token, protocol: PROTOCOL_VERSION, kind, takeOver: withTakeOver });
  }

  function close() {
    isLeaving = true;
    endStream(stream);
  }

  // Every error is followed by close, which does the cleaning up.
  stream.on('error', () => {});
  stream.on('end', () => stream.destroy());
  stream.on('close', () => {
    pending.forEach(({ reject }) => reject(closedError()));
    pending.clear();
    if (!isLeaving) events.emit('close');
  });
  readMessages(stream, handleMessage);

  try {
    await sayHello(takeOver);
  } catch (err) {
    stream.destroy();
    throw err;
  }

  return {
    get backendVersion() {
      return backend.version;
    },
    get occupiedBy() {
      return backend.occupiedBy;
    },
    takeOver: () => sayHello(true),
    call,
    // `close` means that the backend has gone, not that this UI was taken over or has closed the connection itself.
    on: (event, handler) => void events.on(event, handler),
    close,
  };
}

// Resolves to null if no backend answers there, which may change with the next attempt.
async function tryConnect(dataDir, timeoutMs, options) {
  const info = readBackendInfo(dataDir);
  if (!info) return null;
  const stream = net.connect(info.address);
  const timer = setTimeout(() => stream.destroy(new Error('timeout')), timeoutMs);
  try {
    await once(stream, 'connect');
  } catch {
    clearTimeout(timer);
    return null;
  }
  try {
    return await connectStream(stream, { ...options, token: info.token });
  } catch (err) {
    // Also happens with the token of an older backend, until the new one has written its own.
    if (err.code === 'closed') return null;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function startBackendProcess(nodePath, dataDir) {
  const start = { exitCode: null, error: null };
  const child = spawn(nodePath, [backendPath, path.resolve(dataDir)], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    cwd: os.homedir(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  child.on('error', (err) => (start.error = err));
  child.on('exit', (code) => (start.exitCode = code ?? 1));
  child.unref();
  return start;
}

function unreachableError(dataDir, start) {
  const hint = start?.exitCode ? ` Es ist abgestürzt, siehe ${path.join(dataDir, 'crash.log')}` : '';
  return errorWith(`Das Backend antwortet nicht.${hint}`, { code: 'unreachable' });
}

async function connect({
  kind,
  takeOver = false,
  dataDir = defaultDataDir(),
  nodePath = process.execPath,
  startTimeoutMs = 10000,
}) {
  const deadline = Date.now() + startTimeoutMs;
  let start = null;
  while (Date.now() < deadline) {
    const connection = await tryConnect(dataDir, deadline - Date.now(), { kind, takeOver });
    if (connection) return connection;
    if (start?.error) throw start.error;
    // Code 0 without a backend to connect to: ours met one that was just ending, so another is needed.
    if (!start || start.exitCode === 0) start = startBackendProcess(nodePath, dataDir);
    await delay(RETRY_INTERVAL_MS);
  }
  throw unreachableError(dataDir, start);
}

module.exports = { connect, connectStream };
