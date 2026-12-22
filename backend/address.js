const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RENAME_ATTEMPTS = 50;
const RENAME_RETRY_MS = 10;
const isWindows = process.platform === 'win32';

function defaultDataDir() {
  if (process.env.CLAUDE_SESSIONS_DATA_DIR) return process.env.CLAUDE_SESSIONS_DATA_DIR;
  const base = isWindows
    ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'claude-sessions');
}

function shortHash(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

function pipeAddress(dataDir) {
  const dir = path.resolve(dataDir);
  if (isWindows) return `\\\\.\\pipe\\claude-sessions-${shortHash(dir.toLowerCase())}`;
  return path.join(dir, 'backend.sock');
}

// An abstract Linux socket: it has no file, and the kernel frees the name when its process ends, however that happens.
function lockAddress(dataDir) {
  return `\0claude-sessions-${shortHash(fs.realpathSync(dataDir))}`;
}

function infoPath(dataDir) {
  return path.join(dataDir, 'backend.json');
}

function readBackendInfo(dataDir) {
  try {
    const info = JSON.parse(fs.readFileSync(infoPath(dataDir), 'utf8'));
    return info?.address && info.token ? info : null;
  } catch {
    return null;
  }
}

function writeBackendInfo(dataDir, { address, token, pid, version }, renameAttempts = RENAME_ATTEMPTS) {
  const tempPath = `${infoPath(dataDir)}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify({ address, token, pid, version }), { mode: 0o600, flag: 'wx' });
  try {
    renameWithRetry(tempPath, infoPath(dataDir), renameAttempts);
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

// Windows refuses to replace a file while a client that waits for the backend is just reading it.
function renameWithRetry(from, to, attempts) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (!isWindows || attempt === attempts) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_MS);
    }
  }
}

function removeBackendInfo(dataDir) {
  try {
    fs.rmSync(infoPath(dataDir), { force: true });
  } catch {
    // A file that stays behind is harmless, clients notice that nobody answers at its address.
  }
}

module.exports = { defaultDataDir, pipeAddress, lockAddress, readBackendInfo, writeBackendInfo, removeBackendInfo };
