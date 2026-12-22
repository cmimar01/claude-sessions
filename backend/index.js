const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const {
  defaultDataDir,
  lockAddress,
  pipeAddress,
  readBackendInfo,
  removeBackendInfo,
  writeBackendInfo,
} = require('./address');
const { createServer } = require('./server');
const { version } = require('../package.json');

const CHECK_INTERVAL_MS = 1000;

// Resolves to false if another process already listens there.
function listen(server, address) {
  return new Promise((resolve, reject) => {
    const onError = (err) => (err.code === 'EADDRINUSE' ? resolve(false) : reject(err));
    server.once('error', onError);
    server.listen(address, () => {
      server.off('error', onError);
      resolve(true);
    });
  });
}

// On Windows the pipe itself is the lock: only one process can create it, and it vanishes with that process.
// A Linux socket file outlives a killed backend. Only the holder of the lock may remove it, so it is never
// that of a backend that has just started. The lock is held until the process ends.
async function listenAsOnly(pipe, dataDir) {
  const address = pipeAddress(dataDir);
  if (process.platform === 'win32') return listen(pipe, address);

  const lock = net.createServer((stream) => stream.destroy());
  if (!(await listen(lock, lockAddress(dataDir)))) return false;
  pipe.on('close', () => lock.close());
  fs.rmSync(address, { force: true });
  if (!(await listen(pipe, address))) throw new Error(`${address} ist belegt`);
  fs.chmodSync(address, 0o600);
  return true;
}

function onlyShutdown({ shutdown }) {
  return { shutdown: async () => shutdown() };
}

// Resolves to null if a backend already runs for this folder.
async function startBackend({ dataDir, idleMs = 60000, createMethods = onlyShutdown, isInUse = () => false }) {
  let server;
  let checkTimer;
  let lastUsedAt = Date.now();
  let isStopping = false;

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const pipe = net.createServer((stream) => server.accept(stream));
  const ended = new Promise((resolve) => pipe.on('close', resolve));
  if (!(await listenAsOnly(pipe, dataDir))) return null;

  function stop() {
    if (isStopping) return;
    isStopping = true;
    clearInterval(checkTimer);
    removeBackendInfo(dataDir);
    pipe.close();
    server.close();
  }

  function check() {
    if (isInUse() || server.connectedKind()) lastUsedAt = Date.now();
    if (Date.now() - lastUsedAt >= idleMs) stop();
    else if (!readBackendInfo(dataDir)) restoreInfo();
  }

  // Without backend.json no UI finds the token. That it cannot be written now is no reason to end running sessions.
  function restoreInfo() {
    try {
      writeInfo(1);
    } catch {
      // The next check tries again. Retrying here would block the event loop.
    }
  }

  function writeInfo(renameAttempts) {
    const info = { address: pipeAddress(dataDir), token, pid: process.pid, version };
    writeBackendInfo(dataDir, info, renameAttempts);
  }

  const token = crypto.randomBytes(32).toString('hex');
  const methods = createMethods({
    emit: (event, params) => server.emit(event, params),
    // Deferred, so that the method that calls this last is still answered.
    shutdown: () => void setImmediate(stop),
  });
  server = createServer({ token, version, methods, onConnectionChange: () => (lastUsedAt = Date.now()) });
  writeInfo();
  checkTimer = setInterval(check, Math.min(CHECK_INTERVAL_MS, idleMs / 4));
  return { stop, ended };
}

function logCrash(dataDir, error) {
  const text = String(error?.stack ?? error).replace(/\s*\n\s*/g, ' | ');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(path.join(dataDir, 'crash.log'), `${new Date().toISOString()} Backend abgestürzt: ${text}\n`);
}

async function main() {
  const dataDir = path.resolve(process.argv[2] ?? defaultDataDir());
  process.on('uncaughtException', (error) => {
    try {
      logCrash(dataDir, error);
    } finally {
      process.exit(1);
    }
  });
  // Set by the client for the case that the executable is Electron; programs started from here must not inherit it.
  delete process.env.ELECTRON_RUN_AS_NODE;

  const backend = await startBackend({ dataDir });
  await backend?.ended;
  process.exit(0);
}

if (require.main === module) main();

module.exports = { startBackend };
