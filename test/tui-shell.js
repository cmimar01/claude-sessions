const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { readBackendInfo } = require('../backend/address');
const { connect } = require('../client/connection');
const { claudeSetup, until } = require('./claude-setup');
const { pathWithoutClaude } = require('./isolated-env');
const { openPty } = require('./open-pty');

const isWindows = process.platform === 'win32';
const tuiPath = path.join(__dirname, '..', 'tui', 'start.js');
const fixture = (name) => path.join(__dirname, 'fixtures', name);
// A question that has just appeared does not take an answer yet.
const ANSWERABLE_MS = 700;
const question = 'Das Fenster von Claude Sessions ist offen.';
// As Windows Terminal sends a key.
const press = (vk, scan, char, state) =>
  [1, 0].map((isDown) => `\x1b[${vk};${scan};${char.charCodeAt(0)};${isDown};${state};1_`).join('');

// A real backend with one session of the fake claude, and a shell in a pseudo terminal in which the UI is started.
// `version` is that of the backend if it is to be another one. `startBackend(setup)` starts a different backend.
async function openShell(t, { version, startBackend } = {}) {
  const setup = claudeSetup(t);
  const { dir, dataDir, homeDir, imageDir, workDir, claude, cleanUp } = setup;
  const options = { dataDir, homeDir, imageDir, claude, env: setup.env };
  const args = [fixture('backend-process.js'), JSON.stringify(options), ...(version ? [version] : [])];
  const backend = startBackend?.(setup) ?? spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true });
  const ended = once(backend, 'exit');
  await until(() => readBackendInfo(dataDir));
  const gui = await connect({ kind: 'gui', dataDir });
  const id = await gui.call('create', { name: 'Eins', cwd: workDir });
  await gui.call('attach', { id, cols: 80, rows: 24 });
  gui.close();

  const env = {
    ...process.env,
    CLAUDE_SESSIONS_DATA_DIR: dataDir,
    TUI_FAULTS: dir,
    NODE_OPTIONS: `-r "${fixture('tui-faults.js').replaceAll('\\', '/')}"`,
    WT_SESSION: 'test',
    TERM_PROGRAM: '',
    HOME: homeDir,
    USERPROFILE: homeDir,
    // The UI may start a backend of its own, which must not find the installed claude.
    PATH: pathWithoutClaude(),
  };
  const shell = await openPty(setup, [fixture('line-shell.js')], { env });
  cleanUp(async () => {
    backend.kill('SIGKILL');
    await ended;
  });

  let round = 0;
  const processFile = path.join(dir, 'process.json');

  // Starts a program in the shell and gives the state of the terminal before.
  async function run(args) {
    round++;
    await until(() => shell.screen().includes(`bereit ${round}> `));
    const before = await shell.state();
    shell.proc.write(`${JSON.stringify(args)}\r`);
    return before;
  }

  // What another program gets for the key A as Windows Terminal sends it, or as other terminals do.
  async function nextInput() {
    await run([fixture('raw-input.js')]);
    const [heard, received] = ['lauscht', 'empfangen'].map((text) => () => shell.screen().split(text).length);
    await until(() => heard() === received() + 1);
    shell.proc.write(isWindows ? press(65, 30, 'a', 0) : 'a');
    await until(() => heard() === received());
    return JSON.parse(shell.screen().replaceAll('\n', '').match(/.*empfangen (".*?")/)[1]);
  }

  // Starts the UI and gives the state of the terminal before. Resolves once the UI shows `text`.
  async function startTui(text = '─ Eins ─') {
    fs.rmSync(processFile, { force: true });
    const before = await run([tuiPath]);
    await until(async () => {
      // The backend may not have noticed yet that the UI before has gone.
      if (text !== question && shell.screen().includes(question)) {
        await delay(ANSWERABLE_MS);
        shell.proc.write('j');
        await until(() => !shell.screen().includes(question));
      }
      return shell.screen().includes(text);
    }).catch(({ message }) => assert.fail(`${message}\n${shell.screen()}`));
    return { before, ...JSON.parse(fs.readFileSync(processFile, 'utf8')) };
  }

  async function untilEnded() {
    const pattern = new RegExp(`beendet ${round} mit (\\w+)`);
    await until(() => pattern.test(shell.screen())).catch(({ message }) => assert.fail(`${message}\n${shell.screen()}`));
    return shell.screen().match(pattern)[1];
  }

  async function sessionsRunning() {
    const ui = await connect({ kind: 'gui', dataDir, takeOver: true });
    const { running } = await ui.call('list');
    ui.close();
    return running.length;
  }

  return {
    ...shell,
    ...setup,
    id,
    startTui,
    nextInput,
    untilEnded,
    sessionsRunning,
    fault: (name) => fs.writeFileSync(path.join(dir, 'fault'), name),
  };
}

module.exports = { ANSWERABLE_MS, fixture, openShell, press, question, tuiPath };
