const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { envWithoutMount, findInstalledApp } = require('../backend/installed');
const { backendStart } = require('../client/runtime');

const isWindows = process.platform === 'win32';
const backendPath = path.join(__dirname, '..', 'backend', 'index.js');

// The folders of an installed app, only with what counts here.
function installedDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appDir = path.join(dir, 'resources', 'app');
  const nodePath = path.join(dir, 'resources', 'node', isWindows ? 'node.exe' : 'node');
  [appDir, path.dirname(nodePath)].forEach((folder) => fs.mkdirSync(folder, { recursive: true }));
  fs.writeFileSync(nodePath, '');
  return { dir, appDir, nodePath };
}

test('from the source there is no installed app, and the backend runs with the Node.js of the UI', () => {
  assert.equal(findInstalledApp(), null);
  const start = backendStart({ dataDir: '/data', app: null, env: { A: '1' } });
  assert.deepEqual(start, { file: process.execPath, args: [backendPath, path.resolve('/data')], env: { A: '1' } });
});

test('from the source Electron is not that Node.js', () => {
  const inElectron = { dataDir: '/data', app: null, isElectron: true };
  assert.equal(backendStart({ ...inElectron, env: { npm_node_execpath: '/bin/npm-node' } }).file, '/bin/npm-node');
  assert.equal(backendStart({ ...inElectron, env: {} }).file, 'node');
});

test('the installed app starts the backend with its own Node.js, which trusts what the system trusts', (t) => {
  const { dir, appDir, nodePath } = installedDir(t);
  const app = findInstalledApp({ appDir, env: { APPIMAGE: '/of/another.AppImage', APPDIR: '/tmp/.mount_other' } });
  assert.deepEqual(app, { nodePath, programPath: path.join(dir, 'Claude Sessions.exe'), appImage: null });
  const { file, args } = backendStart({ dataDir: '/data', app, env: {}, isElectron: true });
  assert.equal(file, nodePath);
  assert.deepEqual(args, ['--use-system-ca', backendPath, path.resolve('/data')]);
});

test('an AppImage starts itself once more, so that the backend does not need the mount of the UI', (t) => {
  const { dir, appDir } = installedDir(t);
  const env = { APPIMAGE: '/apps/sessions.AppImage', APPDIR: dir, PATH: [dir, path.join(dir, 'usr'), '/bin'].join(path.delimiter) };
  const app = findInstalledApp({ appDir, env });
  assert.equal(app.appImage, '/apps/sessions.AppImage');
  const start = backendStart({ dataDir: '/data', app, env });
  assert.equal(start.file, '/apps/sessions.AppImage');
  assert.equal(start.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(start.env.PATH, '/bin');
  // Its start script adds this option itself if it is missing, and then before all others, where Node.js refuses it.
  assert.equal(start.args.at(-1), '--no-sandbox');
});

test('the AppImage runs the script of its own mount with the data folder', (t) => {
  const { dir, appDir } = installedDir(t);
  fs.mkdirSync(path.join(appDir, 'backend'));
  fs.writeFileSync(path.join(appDir, 'backend', 'appimage-start.js'), 'console.log(process.argv[1])');
  const app = { appImage: process.execPath };
  const { file, args } = backendStart({ dataDir: '/data', app, env: {} });
  const { stdout } = spawnSync(file, args, { env: { ...process.env, APPDIR: dir }, encoding: 'utf8', windowsHide: true });
  assert.equal(stdout.trim(), path.resolve('/data'));
});

test('the environment without a mount keeps everything else', () => {
  const env = { APPDIR: '/tmp/.mount_a', PATH: '/tmp/.mount_a:/bin', LD_LIBRARY_PATH: '/tmp/.mount_a/usr/lib', HOME: '/home/u' };
  assert.deepEqual(envWithoutMount(env, ':'), { APPDIR: '/tmp/.mount_a', PATH: '/bin', HOME: '/home/u' });
  const plain = { PATH: '/tmp/.mount_a:/bin' };
  assert.deepEqual(envWithoutMount(plain, ':'), plain);
});
