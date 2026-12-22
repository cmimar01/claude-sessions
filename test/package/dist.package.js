// What `npm run dist` has built, without installing it.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readBackendInfo } = require('../../backend/address');
const { parseLatest } = require('../../backend/app-update');
const { version } = require('../../package.json');
const { until } = require('../claude-setup');

const root = path.join(__dirname, '..', '..');
const distDir = path.join(root, 'dist');
const isWindows = process.platform === 'win32';
const [ymlName, extension, unpacked] = isWindows
  ? ['latest.yml', 'exe', 'win-unpacked']
  : ['latest-linux.yml', 'AppImage', 'linux-unpacked'];
const resourcesDir = path.join(distDir, unpacked, 'resources');
const nodeName = isWindows ? 'node.exe' : 'node';
// A pre-release has no file for the updates.
const isPreRelease = version.includes('-');

test('the app finds its installer with what electron-builder says of it', { skip: isPreRelease }, () => {
  const text = fs.readFileSync(path.join(distDir, ymlName), 'utf8');
  const latest = parseLatest(text);
  const file = path.join(distDir, `claude-sessions-${version}.${extension}`);
  const hash = crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
  assert.deepEqual(latest, { version, sha512: hash });
  // Up to 0.6.44 the app reads these lines.
  assert.ok(text.includes(`\npath: ${path.basename(file)}\n`));
  assert.ok(text.includes(`\n  - url: ${path.basename(file)}\n`));
});

test('the package has the Node.js of the script with its license, and that can open a terminal', () => {
  const { nodeVersion } = require('../../scripts/fetch-node');
  const nodePath = path.join(resourcesDir, 'node', nodeName);
  const run = (code) => execFileSync(nodePath, ['-p', code], { cwd: path.join(resourcesDir, 'app'), windowsHide: true });
  assert.equal(run('process.version').toString().trim(), `v${nodeVersion}`);
  assert.equal(run(`typeof require('node-pty').spawn`).toString().trim(), 'function');
  assert.match(fs.readFileSync(path.join(resourcesDir, 'node', 'LICENSE'), 'utf8'), /Node\.js is licensed/);
});

// The compiler that electron-builder has loaded to build the installer.
function findCompiler() {
  const cacheDir = process.env.ELECTRON_BUILDER_CACHE ?? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache');
  const isCompiler = ({ name, parentPath }) => name === 'makensis.exe' && path.basename(parentPath) !== 'Bin';
  const found = fs.readdirSync(cacheDir, { recursive: true, withFileTypes: true }).find(isCompiler);
  assert.ok(found, 'makensis.exe in the cache of electron-builder');
  return path.join(found.parentPath, found.name);
}

// An installer that does nothing but end what runs in a folder of the test, with real processes in there.
async function installerSetup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const [appDir, dataDir] = ['app', 'data'].map((name) => path.join(dir, name));
  const codeDir = path.join(appDir, 'resources', 'app');
  const nodePath = path.join(appDir, 'resources', 'node', nodeName);
  const windowPath = path.join(appDir, 'Claude Sessions.exe');
  fs.cpSync(path.join(resourcesDir, 'app'), codeDir, { recursive: true });
  fs.mkdirSync(path.dirname(nodePath));
  for (const file of [nodePath, windowPath]) fs.copyFileSync(path.join(resourcesDir, 'node', nodeName), file);
  const installer = path.join(dir, 'installer.exe');
  const defines = { INSTALLER_SCRIPT: path.join(root, 'build', 'installer.nsh'), OUT_FILE: installer, APP_DIR: appDir };
  const script = path.join(__dirname, '..', 'fixtures', 'installer-script.nsi');
  const args = Object.entries(defines).map(([name, value]) => `-D${name}=${value}`);
  execFileSync(findCompiler(), ['-WX', '-INPUTCHARSET', 'UTF8', ...args, script], { windowsHide: true });

  const env = { ...process.env, CLAUDE_SESSIONS_DATA_DIR: dataDir };
  const children = [];
  function start(file, args) {
    const child = spawn(file, args, { env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
    children.push(child);
    return child;
  }
  t.after(async () => {
    children.forEach((child) => child.kill('SIGKILL'));
    await until(() => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    });
  });
  return {
    start,
    startWindow: (ms) => start(windowPath, ['-e', `setTimeout(() => {}, ${ms})`]),
    startBackend: async (...mode) => {
      const fixture = path.join(__dirname, '..', 'fixtures', 'counted-backend.js');
      const child = start(nodePath, [fixture, path.join(codeDir, 'backend'), ...mode]);
      await until(() => readBackendInfo(dataDir));
      return child;
    },
    install: async () => (await once(start(installer, ['/S']), 'exit'))[0],
  };
}

describe('a silent installer', { skip: !isWindows, concurrency: 3 }, () => {
  test('lets the backend end itself and waits for the window', async (t) => {
    const { startBackend, startWindow, install } = await installerSetup(t);
    const backend = await startBackend();
    const window = startWindow(3000);
    assert.equal(await install(), 0);
    assert.deepEqual([backend.exitCode, window.exitCode], [0, 0], 'neither was killed');
  });

  test('asks a backend again that did not end the first time', async (t) => {
    const { startBackend, install } = await installerSetup(t);
    const backend = await startBackend('late');
    assert.equal(await install(), 0);
    assert.equal(backend.exitCode, 0);
  });

  test('gives up while the tools are being updated', async (t) => {
    const { startBackend, install } = await installerSetup(t);
    const backend = await startBackend('updating');
    assert.equal(await install(), 2);
    assert.equal(backend.exitCode ?? backend.signalCode, null);
  });

  test('gives up if the window stays, and does not kill it', async (t) => {
    const { startWindow, install } = await installerSetup(t);
    const window = startWindow(120000);
    assert.equal(await install(), 2);
    assert.equal(window.exitCode ?? window.signalCode, null);
  });
});
