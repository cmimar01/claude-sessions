const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { installCommand, prepareInstall, stageAppImage } = require('../backend/installer');
const { until } = require('./claude-setup');
const { endOwnProcesses } = require('./own-processes');

const isWindows = process.platform === 'win32';
const fakeInstaller = path.join(__dirname, 'fixtures', 'fake-installer.js');

function testDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const recordFile = path.join(dir, 'record');
  const records = () =>
    fs.existsSync(recordFile) ? fs.readFileSync(recordFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  const children = [];
  t.after(async () => {
    children.forEach((child) => child.kill('SIGKILL'));
    await endOwnProcesses(() => records().map(({ pid, at }) => ({ pid, seenAt: at })));
    // The copy of Node.js in there runs until it has seen the end of the installer.
    await until(() => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    });
  });
  // Runs until the test ends it.
  function startProcess(script = 'setInterval(() => {}, 1000)', args = []) {
    const child = spawn(process.execPath, ['-e', script, '--', ...args], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    children.push(child);
    return child;
  }
  return { dir, recordFile, records, startProcess };
}

const command = (recordFile, pids, ...args) => ({
  file: process.execPath,
  args: [fakeInstaller, recordFile, JSON.stringify(pids), ...args],
});

// A process that prepares the installer as a backend does, tells when that is done and runs on.
function startBackend({ dir, startProcess }, params) {
  const script = `
    require(${JSON.stringify(path.join(__dirname, '..', 'backend', 'installer.js'))})
      .prepareInstall(JSON.parse(process.argv[1]))
      .then(() => console.log('prepared'));
    setInterval(() => {}, 1000);`;
  const all = { app: { appImage: null }, updatesDir: path.join(dir, 'updates'), dataDir: dir, restart: false, ...params };
  const child = startProcess(script, [JSON.stringify(all)]);
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  return { child, prepared: () => until(() => output.includes('prepared')) };
}

test('the installer starts only once the backend and the UI have gone', async (t) => {
  const setup = testDir(t);
  const { recordFile, records, startProcess } = setup;
  const ui = startProcess();
  const install = command(recordFile, [ui.pid], '--updated');
  const backend = startBackend(setup, { pids: [ui.pid], command: install });
  await backend.prepared();
  await delay(200);
  assert.deepEqual(records(), []);
  backend.child.kill('SIGKILL');
  await delay(300);
  assert.deepEqual(records(), [], 'the UI still runs');
  ui.kill('SIGKILL');
  await until(() => records().length);
  const [{ args, alive }] = records();
  assert.deepEqual([args, alive], [['--updated'], []]);
});

test('if the UI does not go, nothing is installed and the next start can say why', async (t) => {
  const setup = testDir(t);
  const { dir, recordFile, records, startProcess } = setup;
  const ui = startProcess();
  const install = command(recordFile, []);
  const backend = startBackend(setup, { pids: [ui.pid], command: install, version: '0.7.0', waitMs: 300 });
  await backend.prepared();
  backend.child.kill('SIGKILL');
  const failureFile = path.join(dir, 'updates', 'failed.json');
  await until(() => fs.existsSync(failureFile));
  assert.deepEqual(JSON.parse(fs.readFileSync(failureFile, 'utf8')), {
    version: '0.7.0',
    reason: 'Die App hat sich nicht beendet.',
  });
  assert.deepEqual(records(), []);
});

test('an installer that fails is logged, and the app that is still there starts again', async (t) => {
  const setup = testDir(t);
  const { dir, recordFile, records } = setup;
  const fallback = command(recordFile, [], 'the app');
  const backend = startBackend(setup, { pids: [], command: command(recordFile, [], 'fails'), fallback });
  await backend.prepared();
  backend.child.kill('SIGKILL');
  await until(() => records().length === 2);
  assert.deepEqual(records().map(({ args }) => args), [['fails'], ['the app']]);
  assert.match(fs.readFileSync(path.join(dir, 'backend.log'), 'utf8'), /Installation.*fehlgeschlagen/);
  assert.match(fs.readFileSync(path.join(dir, 'updates', 'failed.json'), 'utf8'), /Exit-Code 2/);
});

test('an installer that was taken back never starts', async (t) => {
  const { dir, recordFile, records } = testDir(t);
  const { cancel } = await prepareInstall({
    app: { appImage: null },
    updatesDir: path.join(dir, 'updates'),
    dataDir: dir,
    pids: [],
    restart: false,
    command: command(recordFile, []),
  });
  await cancel();
  await delay(200);
  assert.deepEqual(records(), []);
});

test('if the process that waits cannot run, that is known before anything ends', async (t) => {
  const { dir } = testDir(t);
  fs.writeFileSync(path.join(dir, 'updates'), 'a file instead of the folder');
  const params = { app: { appImage: null }, updatesDir: path.join(dir, 'updates'), dataDir: dir, pids: [], restart: true };
  await assert.rejects(prepareInstall({ ...params, command: command('', []) }));
});

test('Windows shows the installer if it opens the window afterwards, and starts the old app if that fails', { skip: !isWindows }, () => {
  const params = { app: { programPath: 'C:\\App\\Claude Sessions.exe', appImage: null }, file: 'C:\\u\\setup.exe' };
  assert.deepEqual(installCommand({ ...params, restart: true }), {
    command: { file: 'C:\\u\\setup.exe', args: ['--updated', '--force-run'] },
    fallback: { file: 'C:\\App\\Claude Sessions.exe', args: [] },
  });
  const { command: quiet, fallback } = installCommand({ ...params, restart: false });
  assert.deepEqual([quiet.args, fallback], [['--updated', '/S'], null]);
});

test('an AppImage is replaced in one step and can be run', async (t) => {
  const { dir } = testDir(t);
  const [file, appImage] = ['new', 'claude-sessions-0.6.44.AppImage'].map((name) => path.join(dir, name));
  fs.writeFileSync(file, 'new content');
  fs.writeFileSync(appImage, 'old content', { mode: 0o700 });
  // Like the running AppImage, which goes on with the old file. Windows would refuse to replace it.
  const running = isWindows ? null : fs.openSync(appImage, 'r');
  const taken = await stageAppImage(file, appImage);
  await taken.cancel();
  assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(appImage), 'new'].sort());
  const staged = await stageAppImage(file, appImage);
  assert.equal(fs.readFileSync(appImage, 'utf8'), 'old content', 'not before the last check');
  staged.commit();
  assert.equal(fs.readFileSync(appImage, 'utf8'), 'new content');
  if (running !== null) {
    assert.equal(fs.readFileSync(running, 'utf8'), 'old content');
    fs.closeSync(running);
    assert.equal(fs.statSync(appImage).mode & 0o777, 0o700);
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(appImage), 'new'].sort());
});

test('an AppImage that cannot be replaced stays, and the message names the page of the releases', async (t) => {
  const { dir } = testDir(t);
  const file = path.join(dir, 'new');
  fs.writeFileSync(file, 'new content');
  const missing = path.join(dir, 'missing', 'claude-sessions.AppImage');
  for (const appImage of [missing, null]) {
    await assert.rejects(stageAppImage(file, appImage), /https:\/\/github\.com\/cmimar01\/claude-sessions\/releases\/latest/);
  }
  assert.deepEqual(fs.readdirSync(dir), ['new']);
});
