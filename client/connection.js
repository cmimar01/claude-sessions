const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter, once } = require('events');
const net = require('net');
const os = require('os');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');
const { defaultDataDir, readBackendInfo } = require('../backend/address');
const {
  PROTOCOL_VERSION,
  UNPROVEN_MAX_LINE_BYTES,
  backendProof,
  encodeMessage,
  endStream,
  isProof,
  readMessages,
  uiProof,
} = require('../backend/protocol');
const { backendStart } = require('./runtime');

const RETRY_INTERVAL_MS = 50;
const FIRST_START_INTERVAL_MS = 200;
const MAX_HELD_EVENTS = 1000;

function errorWith(message, details) {
  return Object.assign(new Error(message), details);
}

// Whoever connects can only call `on` after the first events may have arrived. Those are held back for the first
// handler of their name; beyond the limit the oldest are dropped.
function createEvents() {
  const emitter = new EventEmitter();
  const held = new Map();

  function emit(event, params) {
    if (emitter.listenerCount(event) > 0) {
      emitter.emit(event, params);
      return;
    }
    const waiting = held.get(event) ?? [];
    waiting.push(params);
    if (waiting.length > MAX_HELD_EVENTS) waiting.shift();
    held.set(event, waiting);
  }

  function on(event, handler) {
    emitter.on(event, handler);
    const waiting = held.get(event) ?? [];
    held.delete(event);
    waiting.forEach((params) => handler(params));
  }

  return { emit, on };
}

async function connectStream(stream, { kind, token, takeOver = false }) {
  const events = createEvents();
  const pending = new Map();
  let nextId = 1;
  let isLeaving = false;
  let backend = null;

  // `check` sees the answer before anything that follows it in the same chunk is handled, and may throw.
  function call(method, params = {}, check = () => {}) {
    return new Promise((resolve, reject) => {
      if (!stream.writable) {
        reject(closedError());
        return;
      }
      const id = nextId++;
      const line = encodeMessage({ id, method, params });
      pending.set(id, { resolve, reject, check });
      stream.write(line);
    });
  }

  function closedError() {
    return errorWith('Die Verbindung zum Backend ist geschlossen.', { code: 'closed' });
  }

  function handleMessage({ id, result, error, event, params }) {
    if (event) {
      if (!backend) return;
      if (event === 'taken-over') isLeaving = true;
      events.emit(event, params);
      return;
    }
    const answered = pending.get(id);
    if (!answered) return;
    pending.delete(id);
    try {
      answered.check(result, error);
    } catch (err) {
      answered.reject(err);
      return;
    }
    if (error) answered.reject(errorWith(error.message, error));
    else answered.resolve(result);
  }

  async function sayHello(withTakeOver) {
    const nonce = crypto.randomBytes(32).toString('hex');
    const hello = { nonce, proof: uiProof(token, nonce), protocol: PROTOCOL_VERSION, kind, takeOver: withTakeOver };
    await call('hello', hello, (result, error) => {
      if (!isProof((error ?? result)?.proof, backendProof(token, nonce))) {
        stream.destroy();
        throw errorWith('Die Gegenseite ist nicht das eigene Backend.', { code: 'proof' });
      }
      reader.setMaxLineBytes(Infinity);
      if (!error) backend = result;
    });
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
  const reader = readMessages(stream, handleMessage, { maxLineBytes: UNPROVEN_MAX_LINE_BYTES });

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
    // An event that follows the answer can be handled before the promise resolves. Whoever depends on the order, as
    // with the snapshot of `attach`, passes `onAnswer(result, error)`, which is called before.
    call: (method, params, onAnswer) => call(method, params, onAnswer),
    // `close` means that the backend has gone, not that this UI was taken over or has closed the connection itself.
    on: events.on,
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

function startBackendProcess(options) {
  const start = { exitCode: null, error: null };
  const { file, args, env } = backendStart(options);
  const child = spawn(file, args, { detached: true, windowsHide: true, stdio: 'ignore', cwd: os.homedir(), env });
  child.on('error', (err) => (start.error = err));
  child.on('exit', (code) => (start.exitCode = code ?? 1));
  child.unref();
  return start;
}

function unreachableError(dataDir, start) {
  const hint = start?.exitCode ? ` Es ist abgestürzt, siehe ${path.join(dataDir, 'crash.log')}` : '';
  return errorWith(`Das Backend antwortet nicht.${hint}`, { code: 'unreachable' });
}

// With `nodePath` the backend next to this file runs with that Node.js, otherwise with the one of the app.
async function connect({
  kind,
  takeOver = false,
  dataDir = defaultDataDir(),
  nodePath,
  startTimeoutMs = 10000,
}) {
  const deadline = Date.now() + startTimeoutMs;
  let start = null;
  let startInterval = FIRST_START_INTERVAL_MS;
  let nextStartAt = 0;
  while (Date.now() < deadline) {
    const connection = await tryConnect(dataDir, deadline - Date.now(), { kind, takeOver });
    if (connection) return connection;
    if (start?.error) throw start.error;
    // Code 0 without a backend to connect to: ours met one that was just ending, so another is needed. If that one
    // stays, more starts do not help, hence the growing interval.
    if ((!start || start.exitCode === 0) && Date.now() >= nextStartAt) {
      start = startBackendProcess({ dataDir, nodePath });
      nextStartAt = Date.now() + startInterval;
      startInterval *= 2;
    }
    await delay(RETRY_INTERVAL_MS);
  }
  throw unreachableError(dataDir, start);
}

module.exports = { connect, connectStream };
