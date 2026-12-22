const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defaultDataDir, pipeAddress, readBackendInfo, removeBackendInfo, writeBackendInfo } = require('../backend/address');

const isWindows = process.platform === 'win32';
const info = { address: 'somewhere', token: 'secret', pid: 42, version: '1.2.3' };

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setEnv(t, values) {
  const before = { ...process.env };
  t.after(() => Object.keys(values).forEach((name) => assignEnv(name, before[name])));
  Object.entries(values).forEach(([name, value]) => assignEnv(name, value));
}

function assignEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('the data folder is the one of the app', (t) => {
  const base = path.resolve('/base');
  setEnv(t, { CLAUDE_SESSIONS_DATA_DIR: undefined, APPDATA: base, XDG_CONFIG_HOME: base });
  assert.equal(defaultDataDir(), path.join(base, 'claude-sessions'));
});

test('without XDG_CONFIG_HOME the data folder is in ~/.config', { skip: isWindows }, (t) => {
  setEnv(t, { CLAUDE_SESSIONS_DATA_DIR: undefined, XDG_CONFIG_HOME: undefined });
  assert.equal(defaultDataDir(), path.join(os.homedir(), '.config', 'claude-sessions'));
});

test('CLAUDE_SESSIONS_DATA_DIR overrides the data folder', (t) => {
  const own = path.resolve('/own');
  setEnv(t, { CLAUDE_SESSIONS_DATA_DIR: own });
  assert.equal(defaultDataDir(), own);
});

test('on Windows the pipe is named after the hash of the lower-cased data folder', { skip: !isWindows }, () => {
  const hash = crypto.createHash('sha1').update('c:\\users\\me\\data').digest('hex').slice(0, 16);
  assert.equal(pipeAddress('C:\\Users\\Me\\Data'), `\\\\.\\pipe\\claude-sessions-${hash}`);
  assert.equal(pipeAddress('c:\\users\\me\\data\\'), pipeAddress('C:\\Users\\Me\\Data'));
});

test('on Linux the socket is in the data folder', { skip: isWindows }, () => {
  assert.equal(pipeAddress('/home/me/data'), '/home/me/data/backend.sock');
});

test('written backend info is read back and leaves no temp file', (t) => {
  const dataDir = tempDir(t);
  writeBackendInfo(dataDir, { ...info, pid: 1 });
  writeBackendInfo(dataDir, info);
  assert.deepEqual(readBackendInfo(dataDir), info);
  assert.deepEqual(fs.readdirSync(dataDir), ['backend.json']);
});

test('only the user can read the backend info', { skip: isWindows }, (t) => {
  const dataDir = tempDir(t);
  writeBackendInfo(dataDir, info);
  assert.equal(fs.statSync(path.join(dataDir, 'backend.json')).mode & 0o777, 0o600);
});

test('missing, broken or incomplete backend info reads as null', (t) => {
  const dataDir = tempDir(t);
  assert.equal(readBackendInfo(dataDir), null);
  for (const content of ['', '{"address":', 'null', '{"address":"somewhere"}']) {
    fs.writeFileSync(path.join(dataDir, 'backend.json'), content);
    assert.equal(readBackendInfo(dataDir), null);
  }
});

test('removing backend info that is already gone is no error', (t) => {
  const dataDir = tempDir(t);
  writeBackendInfo(dataDir, info);
  removeBackendInfo(dataDir);
  removeBackendInfo(dataDir);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});
