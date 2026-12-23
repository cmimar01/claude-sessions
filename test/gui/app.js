// Starts the app through wrapper.js in folders of its own, with the fake claude, and drives it over the DevTools
// protocol. With GUI_PACKAGED it is the packaged app in that folder instead of the source, such as dist/win-unpacked.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { readBackendInfo } = require('../../backend/address');
const { nodeOptions } = require('../../backend/installed');
const { isolatedEnv, leaveHome } = require('../isolated-env');
const { endOwnProcesses, recordedProcesses, runningOwnProcesses } = require('../own-processes');

// Only a failure takes that long.
const WAIT_MS = 60000;
const isWindows = process.platform === 'win32';
const fakeClaudePath = path.join(__dirname, '..', 'fixtures', 'fake-claude.js');
const wrapperPath = path.join(__dirname, 'wrapper.js');
const { GUI_PACKAGED } = process.env;
const claudeName = isWindows ? 'claude.exe' : 'claude';

async function until(condition, describe = () => String(condition)) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const result = await condition();
    if (result) return result;
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${await describe()}`);
    await delay(25);
  }
}

// The app finds it like the installed one: in ~/.local/bin of the home folder of the test.
function buildFakeClaude(dir) {
  const file = path.join(dir, claudeName);
  if (!isWindows) {
    fs.writeFileSync(file, '#!/bin/sh\nexec "$FAKE_CLAUDE_NODE" "$FAKE_CLAUDE_SCRIPT" "$@"\n', { mode: 0o755 });
    return file;
  }
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const args = ['/nologo', `/out:${file}`, path.join(__dirname, 'fake-claude.cs')];
  execFileSync(compiler, args, { stdio: 'pipe', windowsHide: true });
  return file;
}

// Links to the packaged app in `dir`, but it starts with wrapper.js: a packaged app takes no script as an argument.
function linkPackagedApp(dir) {
  const packagedDir = path.resolve(GUI_PACKAGED);
  const link = (source, target) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.linkSync(source, target);
  };
  const appFiles = fs.readdirSync(packagedDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  appFiles
    .map(({ parentPath, name }) => path.relative(packagedDir, path.join(parentPath, name)))
    .forEach((file) => link(path.join(packagedDir, file), path.join(dir, file)));
  const appDir = path.join(dir, 'resources', 'app');
  const packageFile = path.join(appDir, 'package.json');
  const info = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  // Not written into the file: it is the one of the packaged app.
  fs.rmSync(packageFile);
  fs.writeFileSync(packageFile, JSON.stringify({ ...info, main: 'gui-test.js' }));
  fs.writeFileSync(path.join(appDir, 'gui-test.js'), `require(${JSON.stringify(wrapperPath)});\n`);
  const nodePath = path.join(dir, 'resources', 'node', isWindows ? 'node.exe' : 'node');
  const file = path.join(dir, isWindows ? 'Claude Sessions.exe' : 'claude-sessions');
  return { file, args: [], appDir, node: [nodePath, ...nodeOptions] };
}

// What the tests start: `file` with `args` is the app, `node` runs its backend.
function prepareApp(dir) {
  if (GUI_PACKAGED) return linkPackagedApp(dir);
  const appDir = path.join(__dirname, '..', '..');
  return { file: require('electron'), args: [wrapperPath], appDir, node: [process.execPath] };
}

function guiEnv({ dir, homeDir, dataDir, logFile, appDir }) {
  const tempDir = path.join(dir, 'temp');
  fs.mkdirSync(tempDir);
  return isolatedEnv({
    homeDir,
    tempDir,
    dataDir,
    GUI_REPORT_DIR: dir,
    GUI_APP_DIR: appDir,
    // Nobody listens there. The packaged app looks for updates, but the tests do not depend on the network.
    HTTPS_PROXY: 'http://127.0.0.1:9',
    npm_node_execpath: process.execPath,
    FAKE_CLAUDE_NODE: process.execPath,
    FAKE_CLAUDE_SCRIPT: fakeClaudePath,
    FAKE_CLAUDE_LOG: logFile,
    FAKE_CLAUDE_TITLE: '',
  });
}

async function openDevTools(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  const pending = new Map();
  let nextId = 1;
  const problems = [];
  socket.addEventListener('message', ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (method === 'Runtime.exceptionThrown') problems.push(params.exceptionDetails.exception?.description);
    if (method === 'Runtime.consoleAPICalled') problems.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    if (method === 'Log.entryAdded' && params.entry.level === 'error') problems.push(params.entry.text);
    const { resolve, reject } = pending.get(id) ?? {};
    pending.delete(id);
    if (error) reject?.(new Error(error.message));
    else resolve?.(result);
  });
  socket.addEventListener('close', () => pending.forEach(({ reject }) => reject(new Error('The window has gone.'))));

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  for (const domain of ['Runtime', 'Log', 'Page']) await send(`${domain}.enable`);
  return { send, problems, close: () => socket.close() };
}

function startElectron({ file, args }, env) {
  const child = spawn(file, [...args, '--remote-debugging-port=0'], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  child.stderr.on('data', (data) => (output += data));
  return { child, output: () => output };
}

const keyCodes = { Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40 };

// One start of the app. `windowUrl` ends with the page of the window.
async function startApp({ child, output }) {
  const exited = once(child, 'exit').then(([code]) => code);
  const answers = new Map();
  let nextId = 1;
  child.on('message', ({ id, result }) => answers.get(id)(result));

  // Commands of wrapper.js.
  function main(command, ...args) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      answers.set(id, resolve);
      child.send({ id, command, args }, (error) => error && reject(error));
    });
  }

  const [, port] = await until(
    () => output().match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/),
    () => `the app to start: ${output()}`,
  );
  const page = await until(async () => {
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
    return pages.find(({ url }) => url.endsWith('index.html'));
  });
  const devTools = await openDevTools(page.webSocketDebuggerUrl);

  async function evaluate(expression) {
    const { result, exceptionDetails } = await devTools.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  // Like a window that has the focus, although it is hidden.
  async function setFocused(isFocused) {
    await devTools.send('Emulation.setFocusEmulationEnabled', { enabled: isFocused });
    await main('setFocused', isFocused);
    await until(async () => (await evaluate('document.hasFocus()')) === isFocused);
  }

  // As events of the page: those of the DevTools protocol can hang for half a minute in a hidden window. `find` is the
  // code that finds the element.
  function clickOn(find, { x = 0, y = 0, right = false, control = false, count = 1 } = {}) {
    const mouse = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, detail: count, ctrlKey: control };
    const options = JSON.stringify({ ...mouse, button: right ? 2 : 0, buttons: right ? 2 : 1 });
    const events = JSON.stringify(['mousedown', 'mouseup', right ? 'contextmenu' : 'click']);
    return evaluate(`(() => {
      const element = ${find};
      if (!element?.checkVisibility() || element.disabled) return false;
      ${events}.forEach((name) => element.dispatchEvent(new MouseEvent(name, ${options})));
      return true;
    })()`);
  }

  const clickAt = ({ x, y }, options) => clickOn(`document.elementFromPoint(${x}, ${y})`, { x, y, ...options });

  async function click(selector, options) {
    const find = `document.querySelector(${JSON.stringify(selector)})`;
    await until(() => clickOn(find, options), () => `${selector} to click`);
  }

  async function press(key, modifiers = 0) {
    const text = key === 'Enter' && !modifiers ? '\r' : undefined;
    const params = { key, code: key, windowsVirtualKeyCode: keyCodes[key] ?? key.toUpperCase().charCodeAt(0), modifiers };
    await devTools.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...params });
    await devTools.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  }

  const type = (text) => devTools.send('Input.insertText', { text });

  async function fill(selector, text) {
    await evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element.focus();
      element.value = '';
    })()`);
    if (text) await type(text);
    else await evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new Event('input'))`);
  }

  // The names in the list with the state of each, such as "Eins:running".
  function list(selector = '#sessions') {
    return evaluate(`[...document.querySelectorAll('${selector} li')].map((li) => {
      const state = ['permission', 'busy', 'attention', 'running'].find((name) => li.classList.contains(name));
      return li.querySelector('.name').textContent + ':' + (state ?? 'stopped');
    })`);
  }

  const idOf = (name) =>
    until(() =>
      evaluate(`[...document.querySelectorAll('li[data-id]')]
        .find((li) => li.querySelector('.name').textContent === ${JSON.stringify(name)})?.dataset.id`),
      () => `${name} in the list`,
    );

  const select = async (name) => click(`li[data-id="${await idOf(name)}"]`);
  const textOf = (selector) => evaluate(`document.querySelector('${selector}').innerText`);
  const isVisible = (selector) => evaluate(`Boolean(document.querySelector('${selector}')?.offsetParent)`);

  // Everything in the terminal of the selected session, with the scrollback.
  function terminal() {
    return evaluate(`(() => {
      const term = terminals.get(selectedId)?.term;
      if (!term) return '';
      const { active } = term.buffer;
      return Array.from({ length: active.length }, (_, y) => active.getLine(y).translateToString(true)).join('\\n');
    })()`);
  }

  const seesInTerminal = (text) => until(async () => (await terminal()).includes(text), async () => `"${text}" in ${await terminal()}`);
  const seesInList = (...entries) =>
    until(
      async () => JSON.stringify(await list()) === JSON.stringify(entries),
      async () => `${JSON.stringify(entries)}, the list is ${JSON.stringify(await list())}`,
    );

  // A line for the fake claude.
  async function say(line) {
    await evaluate('terminals.get(selectedId).term.focus()');
    await type(line);
    await press('Enter');
  }

  async function createSession(name, cwd, note = '') {
    await click('#new-session');
    await fill('#new-name', name);
    await fill('#new-note', note);
    await fill('#new-cwd', cwd);
    await click('#new-form [type=submit]');
    await seesInTerminal('fake claude bereit');
    return idOf(name);
  }

  async function clickMenu(name, label) {
    await click(`li[data-id="${await idOf(name)}"]`, { right: true });
    await until(async () => (await main('menu')).some((item) => item.label === label), () => `${label} in the menu`);
    await main('clickMenu', label);
  }

  const dialog = () => until(() => main('dialog'), () => 'a dialog');

  async function answer(button) {
    const { options } = await dialog();
    assert.ok(options.buttons.includes(button), `${button} in ${options.buttons}`);
    await main('answerDialog', { response: options.buttons.indexOf(button) });
  }

  const callsOf = async (name) => (await main('calls')).filter(([called]) => called === name).map(([, ...args]) => args);

  await setFocused(true);
  await until(() => evaluate(`document.readyState === 'complete' && typeof select === 'function'`));

  return {
    child,
    exited,
    output,
    problems: devTools.problems,
    main,
    evaluate,
    send: devTools.send,
    setFocused,
    click,
    clickAt,
    press,
    type,
    fill,
    list,
    idOf,
    select,
    textOf,
    isVisible,
    terminal,
    seesInTerminal,
    seesInList,
    say,
    createSession,
    clickMenu,
    dialog,
    answer,
    callsOf,
    close: async () => {
      await main('closeWindow');
      return exited;
    },
    disconnect: devTools.close,
  };
}

// Windows frees the folder of a process a moment after its end.
async function removeFolder(dir) {
  await until(async () => {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
      return false;
    }
  });
}

// The folders of one test. Whatever still runs at its end is ended by the PIDs it has told, never by a name.
function guiSetup(t, claudeFile, installed) {
  leaveHome();
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-gui-')));
  const [dataDir, homeDir, workDir] = ['data', 'home', 'work'].map((name) => path.join(dir, name));
  [dataDir, workDir, path.join(homeDir, '.claude', 'projects'), path.join(homeDir, '.local', 'bin')].forEach((folder) =>
    fs.mkdirSync(folder, { recursive: true }),
  );
  fs.copyFileSync(claudeFile, path.join(homeDir, '.local', 'bin', claudeName));
  const logFile = path.join(dir, 'fake-claude.log');
  const env = guiEnv({ dir, homeDir, dataDir, logFile, appDir: installed.appDir });
  const apps = [];
  const children = [];
  function claudeLog(type) {
    if (!fs.existsSync(logFile)) return [];
    const entries = fs.readFileSync(logFile, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
    return type ? entries.filter((entry) => entry.type === type) : entries;
  }

  const claudePids = () => [...new Set(claudeLog().map(({ pid }) => pid))];

  // All backends that this test and its apps have started, the latest last.
  function backends() {
    const file = path.join(dir, 'pids');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  }

  const backendProgram = () => backends().at(-1).file;
  const backendPids = () => backends().map(({ pid }) => pid);

  // The commands of wrapper.js show nothing more once the app has ended.
  function callsBeforeExit(name) {
    const calls = JSON.parse(fs.readFileSync(path.join(dir, 'calls.json'), 'utf8'));
    return calls.filter(([called]) => called === name).map(([, ...args]) => args);
  }

  // Read anew each time: a claude can log itself late, and the last backend can have started one just before its end.
  const ownProcesses = () => [
    ...[...backends(), ...claudeLog()].map(({ pid, at }) => ({ pid, seenAt: at })),
    ...recordedProcesses(dataDir),
  ];

  function startProcess(extraEnv = {}) {
    const started = startElectron(installed, { ...env, ...extraEnv });
    children.push(started.child);
    return started;
  }

  async function start(extraEnv) {
    const app = await startApp(startProcess(extraEnv));
    apps.push(app);
    return app;
  }

  t.after(async () => {
    try {
      apps.forEach(({ disconnect }) => disconnect());
      children.forEach((child) => child.kill('SIGKILL'));
      await until(() => children.every(({ exitCode, signalCode }) => exitCode !== null || signalCode !== null));
      await endOwnProcesses(ownProcesses);
    } finally {
      await removeFolder(dir);
    }
    apps.forEach(({ problems }) => assert.deepEqual(problems, [], 'errors in the window'));
  });

  // The backend as the app starts it, for a test in which another UI comes first.
  async function startBackend() {
    const [file, ...args] = installed.node;
    const backendPath = path.join(installed.appDir, 'backend', 'index.js');
    const child = spawn(file, [...args, backendPath, dataDir], { env, stdio: 'ignore', windowsHide: true });
    fs.appendFileSync(path.join(dir, 'pids'), `${JSON.stringify({ pid: child.pid, at: Date.now() })}\n`);
    await until(() => readBackendInfo(dataDir));
  }

  return {
    dir,
    dataDir,
    homeDir,
    workDir,
    claudeLog,
    claudePids,
    backendPids,
    runningProcesses: () => runningOwnProcesses(ownProcesses()),
    backendProgram,
    callsBeforeExit,
    start,
    startProcess,
    startBackend,
  };
}

module.exports = { buildFakeClaude, guiSetup, prepareApp, removeFolder, until };
