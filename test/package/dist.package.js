// What `npm run dist` has built, without installing it.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readBackendInfo } = require('../../backend/address');
const { parseLatest } = require('../../backend/app-update');
const { endBackend } = require('../../client/connection');
const { version } = require('../../package.json');
const { claudeSetup, until } = require('../claude-setup');
const { isolatedEnv, pathWithoutClaude } = require('../isolated-env');
const { openPty } = require('../open-pty');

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

test('the package has the tray icon with its licenses, which only the backend can start', () => {
  const trayPath = path.join(resourcesDir, 'tray', isWindows ? 'claude-sessions-tray.exe' : 'claude-sessions-tray');
  const { status, stderr } = spawnSync(trayPath, [], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual([status, stderr.trim()], [2, 'Das Backend von Claude Sessions startet dieses Programm.']);
  const licenses = fs.readdirSync(path.join(resourcesDir, 'tray', 'licenses'));
  assert.ok(['go.txt', 'fyne.io_systray.txt'].every((name) => licenses.includes(name)), licenses.join());
});

// The compiler that electron-builder has loaded to build the installer.
function findCompiler() {
  const cacheDir = process.env.ELECTRON_BUILDER_CACHE ?? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache');
  const isCompiler = ({ name, parentPath }) => name === 'makensis.exe' && path.basename(parentPath) !== 'Bin';
  const found = fs.readdirSync(cacheDir, { recursive: true, withFileTypes: true }).find(isCompiler);
  assert.ok(found, 'makensis.exe in the cache of electron-builder');
  return path.join(found.parentPath, found.name);
}

// Fails on warnings, as the build does.
function compile(scriptName, defines) {
  const args = Object.entries(defines).map(([name, value]) => (value === null ? `-D${name}` : `-D${name}=${value}`));
  const script = path.join(__dirname, '..', 'fixtures', scriptName);
  execFileSync(findCompiler(), ['-WX', '-INPUTCHARSET', 'UTF8', ...args, script], { windowsHide: true });
}

const INSTALLER_SCRIPT = path.join(root, 'build', 'installer.nsh');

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
  compile('installer-script.nsi', { INSTALLER_SCRIPT, OUT_FILE: installer, APP_DIR: appDir });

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

// With a script in place of the one that changes the PATH: it only notes what it was told.
test('installer and uninstaller change the PATH, an update leaves it alone', { skip: !isWindows }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const [appDir, recordFile, exitCodeFile] = ['Prögramme 名', 'record', 'exit-code'].map((name) => path.join(dir, name));
  const note = `[IO.File]::AppendAllText('${recordFile}', ($args -join '|') + "\n")`;
  const standIn = `${note}; exit [IO.File]::ReadAllText('${exitCodeFile}')\n`;
  // With a byte order mark, without which PowerShell reads another character set.
  fs.writeFileSync(path.join(dir, 'user-path.ps1'), `\ufeff${standIn}`);
  const [installer, uninstaller] = ['install.exe', 'uninstall.exe'].map((name) => path.join(dir, name));
  const defines = { INSTALLER_SCRIPT, SCRIPT_DIR: dir, APP_DIR: appDir };
  compile('user-path-installer.nsi', { ...defines, OUT_FILE: installer });
  compile('user-path-installer.nsi', { ...defines, OUT_FILE: uninstaller, UNINSTALL: null });

  function changes(file, { hadCommand = false, args = [], exitCode = 0 } = {}) {
    fs.rmSync(recordFile, { force: true });
    fs.writeFileSync(exitCodeFile, String(exitCode));
    fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true });
    const command = path.join(appDir, 'bin', 'claude-sessions.cmd');
    if (hadCommand) fs.writeFileSync(command, '');
    else fs.rmSync(command, { force: true });
    assert.equal(spawnSync(file, args, { windowsHide: true }).status, 0);
    return fs.existsSync(recordFile) ? fs.readFileSync(recordFile, 'utf8') : '';
  }
  const binDir = path.join(appDir, 'bin');
  const update = ['--updated', '/S'];
  assert.equal(changes(installer), `add|${binDir}\n`, 'the first installation');
  assert.equal(changes(installer, { args: update }), `add|${binDir}\n`, 'an update from a version without the command');
  assert.equal(changes(installer, { args: update, hadCommand: true }), '', 'an update');
  assert.equal(changes(installer, { hadCommand: true }), `add|${binDir}\n`, 'by hand over an installed version');
  assert.equal(changes(uninstaller, { hadCommand: true }), `remove|${binDir}\n`);
  assert.equal(changes(uninstaller, { args: update, hadCommand: true }), '', 'the old uninstaller during an update');
  // If that fails, only the command is missing.
  assert.equal(changes(installer, { exitCode: 1 }), `add|${binDir}\n`, 'an installation that cannot change it');
  assert.equal(changes(uninstaller, { hadCommand: true, exitCode: 1 }), `remove|${binDir}\n`);
});

// The command as the installer puts it into the PATH, here only into that of the test.
const binDir = path.join(distDir, unpacked, 'bin');
const gitBash = path.join(process.env.ProgramFiles ?? '', 'Git', 'bin', 'bash.exe');
const shells = {
  cmd: ['cmd.exe', ['/d', '/c']],
  PowerShell: ['powershell.exe', ['-NoProfile', '-Command']],
  'Git Bash': [gitBash, ['-c']],
};
const exitCommand = { cmd: '', PowerShell: '; exit $LASTEXITCODE', 'Git Bash': '' };

describe('the command claude-sessions', { skip: !isWindows }, () => {
  function commandSetup(t) {
    const setup = claudeSetup(t);
    const { homeDir, dataDir, dir } = setup;
    const tempDir = path.join(dir, 'temp');
    fs.mkdirSync(tempDir);
    const env = isolatedEnv({
      homeDir,
      tempDir,
      dataDir,
      PATH: [binDir, pathWithoutClaude()].join(path.delimiter),
      // Nobody listens there. The packaged app looks for updates, but the tests do not depend on the network.
      HTTPS_PROXY: 'http://127.0.0.1:9',
    });
    return { ...setup, env };
  }

  for (const [name, [file, args]] of Object.entries(shells)) {
    const skip = name === 'Git Bash' && !fs.existsSync(gitBash);
    const line = (command) => [...args, `${command}${exitCommand[name]}`];

    test(`passes on arguments and the exit code in ${name}`, { skip }, (t) => {
      const { env } = commandSetup(t);
      // cmd does not know how Node.js escapes quotes.
      const options = { env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: name === 'cmd' };
      const run = (command) => spawnSync(file, line(command), options);
      const known = run('claude-sessions --version');
      assert.deepEqual([known.status, known.stdout.trim(), known.stderr], [0, version, '']);
      const unknown = run('claude-sessions "zwei Worte"');
      assert.equal(unknown.status, 2);
      assert.match(unknown.stderr, /Unbekanntes Argument: zwei Worte/);
    });

    test(`starts the terminal UI and its backend with the enclosed Node.js in ${name}`, { skip }, async (t) => {
      const setup = commandSetup(t);
      const { env, dataDir, cleanUp } = setup;
      cleanUp(() => endBackend({ dataDir, takeOver: true, endSessions: true }));
      const { proc, screen } = await openPty(setup, line('claude-sessions'), { file, env });
      const ended = new Promise((resolve) => proc.onExit(resolve));
      await until(() => readBackendInfo(dataDir) && screen().includes('Noch keine Session'));
      const info = readBackendInfo(dataDir);
      assert.equal(info.version, version);
      const readProgram = `(Get-Process -Id ${info.pid}).Path`;
      const program = execFileSync('powershell.exe', ['-NoProfile', '-Command', readProgram], { windowsHide: true });
      assert.equal(program.toString().trim(), path.join(resourcesDir, 'node', nodeName));
      proc.write('x');
      assert.equal((await ended).exitCode, 0);
    });
  }
});

// Electron does not even start without these libraries, which a computer without a desktop may not have.
function canRunElectron(program) {
  return isWindows || !execFileSync('ldd', [program], { encoding: 'utf8' }).includes('not found');
}

test('the program of the window runs the terminal UI with --tui', (t) => {
  const program = path.join(distDir, unpacked, isWindows ? 'Claude Sessions.exe' : 'claude-sessions');
  if (!canRunElectron(program)) {
    // A build that skips this would look as if it had been checked.
    assert.ok(!process.env.CI, 'libraries for Electron are missing');
    t.skip('libraries for Electron are missing');
    return;
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const { DISPLAY, WAYLAND_DISPLAY, ...others } = process.env;
  const env = { ...others, CLAUDE_SESSIONS_DATA_DIR: dataDir, HTTPS_PROXY: 'http://127.0.0.1:9' };
  const options = { env, encoding: 'utf8', windowsHide: true, timeout: 30000 };
  // If it does not know the argument, it would open a window. Node.js cannot open one.
  const nodePath = path.join(resourcesDir, 'node', nodeName);
  const checked = spawnSync(nodePath, [path.join(resourcesDir, 'app', 'main.js'), '--tui', '--version'], options);
  assert.deepEqual([checked.status, checked.stdout.trim()], [0, version], checked.stderr);
  // The start script of an AppImage adds the first one where Chromium cannot have its sandbox.
  const run = (...args) => spawnSync(program, ['--no-sandbox', '--tui', ...args], options);
  const known = run('--version');
  assert.deepEqual([known.status, known.stdout.trim()], [0, version]);
  const unknown = run('--nein');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unbekanntes Argument: --nein/);
  assert.match(run().stderr, /läuft nur in einem Terminal/);
  assert.deepEqual(fs.readdirSync(dataDir), [], 'neither window nor backend were started');
});
