const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { readBackendInfo } = require('../backend/address');
const { connect } = require('../client/connection');
const { createTerminal, defaultKeyMode, resetSequence } = require('../tui/terminal');
const { claudeSetup, isAlive, until } = require('./claude-setup');
const { openPty } = require('./open-pty');
const { openTerminal, terminalState, writeTo } = require('./terminal-state');

const isWindows = process.platform === 'win32';
const tuiPath = path.join(__dirname, '..', 'tui', 'start.js');
const fixture = (name) => path.join(__dirname, 'fixtures', name);
const press = (vk, scan, char, state) =>
  [1, 0].map((isDown) => `\x1b[${vk};${scan};${char.charCodeAt(0)};${isDown};${state};1_`).join('');

function fakeStreams() {
  const written = [];
  const input = Object.assign(new EventEmitter(), {
    rawModes: [],
    setRawMode: (isRaw) => input.rawModes.push(isRaw),
    pause: () => {},
  });
  const output = Object.assign(new EventEmitter(), { columns: 100, rows: 30, write: (text) => written.push(text) });
  return { input, output, written };
}

test('after closing nothing is written, read or told any more', () => {
  const { input, output, written } = fakeStreams();
  const told = [];
  const terminal = createTerminal({ input, output, onInput: (e) => told.push(e), onResize: (size) => told.push(size) });
  assert.deepEqual(terminal.size(), { cols: 100, rows: 30 });
  output.emit('resize');
  input.emit('data', Buffer.from('a\x1b'));
  assert.deepEqual(told.splice(0), [{ cols: 100, rows: 30 }, { type: 'text', text: 'a', raw: 'a' }]);

  terminal.close();
  assert.equal(written.at(-1), resetSequence());
  assert.deepEqual(input.rawModes, [true, false]);
  const count = written.length;
  terminal.close();
  terminal.write('zu spät');
  terminal.setTitle('zu spät');
  output.emit('resize');
  input.emit('data', Buffer.from('b'));
  assert.equal(written.length, count);
  assert.deepEqual(told, []);
  assert.equal(process.listeners('exit').some((listener) => listener.name === 'close'), false);
});

test('a title cannot bring control characters into the terminal', (t) => {
  const { input, output, written } = fakeStreams();
  const terminal = createTerminal({ input, output, onInput: () => {}, onResize: () => {} });
  t.after(terminal.close);
  terminal.setTitle('(1 neu) a\x07\x1b[2Jb\x9cc\n');
  assert.equal(written.at(-1), '\x1b]0;(1 neu) a[2Jbc\x07');
});

test('the mouse can be given back to the terminal for a while', async (t) => {
  const { input, output, written } = fakeStreams();
  const terminal = createTerminal({ input, output, onInput: () => {}, onResize: () => {} });
  t.after(terminal.close);
  const term = openTerminal({ cols: 80, rows: 24 });
  const mouse = async () => {
    await writeTo(term, written.splice(0).join(''));
    return terminalState(term).mouse;
  };
  assert.deepEqual(await mouse(), ['DRAG', 'SGR']);
  terminal.suspendMouse(true);
  assert.deepEqual(await mouse(), ['NONE', 'SGR']);
  terminal.suspendMouse(false);
  assert.deepEqual(await mouse(), ['DRAG', 'SGR']);
});

test('the key mode depends on the terminal', () => {
  assert.equal(defaultKeyMode('linux', {}), 'kitty');
  assert.equal(defaultKeyMode('win32', { WT_SESSION: 'x' }), 'win32');
  assert.equal(defaultKeyMode('win32', {}), 'none');
  assert.equal(defaultKeyMode('win32', { WT_SESSION: 'x', TERM_PROGRAM: 'vscode' }), 'none');
});

test('closing switches off the key mode, that of Kitty while its screen is still shown', () => {
  const modes = [
    ['win32', '\x1b[?9001h', '\x1b[?9001l'],
    ['kitty', '\x1b[>5u', '\x1b[<u'],
  ];
  for (const [keyMode, on, off] of modes) {
    const { input, output, written } = fakeStreams();
    const terminal = createTerminal({ input, output, onInput: () => {}, onResize: () => {}, keyMode });
    assert.ok(written[0].indexOf(on) > written[0].indexOf('\x1b[?1049h'), keyMode);
    terminal.close();
    const offAt = written.at(-1).indexOf(off);
    assert.ok(offAt !== -1 && offAt < written.at(-1).indexOf('\x1b[?1049l'), keyMode);
  }
});

test('without a terminal it says so and starts nothing', (t) => {
  const { dataDir } = claudeSetup(t);
  const env = { ...process.env, CLAUDE_SESSIONS_DATA_DIR: dataDir };
  const { status, stdout, stderr } = spawnSync(process.execPath, [tuiPath], { env, encoding: 'utf8', windowsHide: true });
  assert.deepEqual([status, stdout], [1, '']);
  assert.equal(stderr, 'Die Terminal-Oberfläche von Claude Sessions läuft nur in einem Terminal.\n');
  assert.equal(fs.existsSync(dataDir), false);
});

function openKeyLog(setup, keyMode, options) {
  const file = path.join(setup.dir, `keys-${keyMode}-${options?.isOwnConsole}.log`);
  const terminal = openPty(setup, [fixture('key-log.js'), file, keyMode], options);
  const events = () => {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
  };
  const typed = () => events().filter(({ type }) => type === 'text').map(({ text }) => text).join('');
  return { ...terminal, events, typed };
}

const swiss = '@#[]{}|\\~€¦°§¬¢´äöüéàèçÄÖÜ$£<>^`¨"*%&/()=?!+-_.,;:\'';
const special = 'ê😀👩\u200d💻';
const altGrKeys = [
  [50, 3, '@'], [51, 4, '#'], [186, 26, '['], [192, 27, ']'], [220, 40, '{'], [223, 43, '}'], [226, 86, '\\'], [69, 18, '€'],
];
const altGrAsWindowsTerminal = altGrKeys.map((key) => press(...key, 9)).join('');
const asRecords = (text) => text.split('').map((char) => press(0, 0, char, 0)).join('');

function comparable(events) {
  return events
    .filter(({ type }) => type !== 'focus')
    .map(({ type, name, ctrl, alt, shift, raw, text, action }) => [type, name ?? action ?? text, { ctrl, alt, shift }, raw]);
}

async function assertKeys(setup, keyMode, options) {
  const terminal = openKeyLog(setup, keyMode, options);
  const label = `${keyMode} ${JSON.stringify(options)}`;
  await until(() => terminal.screen().includes('bereit'));
  terminal.proc.write(`${swiss}${special}`);
  await until(() => terminal.typed().length >= swiss.length + special.length);
  assert.equal(terminal.typed(), swiss + special, label);

  if (isWindows) {
    const before = terminal.typed().length;
    const expected = altGrKeys.map(([, , char]) => char).join('') + special;
    terminal.proc.write(altGrAsWindowsTerminal + asRecords(special));
    await until(() => terminal.typed().length >= before + expected.length);
    assert.equal(terminal.typed().slice(before), expected, label);
  }

  const count = terminal.events().length;
  const isTold = keyMode !== 'none';
  const enter = isWindows ? press(13, 28, '\r', 16) : isTold ? '\x1b[13;2u' : '\r';
  terminal.proc.write(`\x1bOQ\x1b[1;5A\x1bv\x03\r${enter}\x1b[<0;5;6M\x1b[200~a@\r😀\x1b[201~`);
  await until(() => terminal.events().at(-1).type === 'paste');
  const none = { ctrl: false, alt: false, shift: false };
  assert.deepEqual(
    comparable(terminal.events().slice(count)),
    [
      ['key', 'f2', none, '\x1bOQ'],
      ['key', 'up', { ...none, ctrl: true }, '\x1b[1;5A'],
      ['key', 'v', { ...none, alt: true }, '\x1bv'],
      ['key', 'c', { ...none, ctrl: true }, '\x03'],
      ['key', 'enter', none, '\r'],
      ['key', 'enter', { ...none, shift: isTold }, '\r'],
      ['mouse', 'down', none, undefined],
      ['paste', 'a@\r😀', { ctrl: undefined, alt: undefined, shift: undefined }, undefined],
    ],
    label,
  );
  terminal.proc.resize(90, 20);
  await until(() => terminal.events().at(-1).type === 'resize');
  assert.deepEqual(terminal.events().at(-1), { type: 'resize', cols: 90, rows: 20 });
  await terminal.end();
}

test('the characters of a Swiss keyboard and other keys arrive through a real terminal, with and without the key mode', async (t) => {
  const setup = claudeSetup(t);
  const consoles = isWindows ? [{ isOwnConsole: true }, { isOwnConsole: false }] : [{}];
  const keyModes = isWindows ? ['win32', 'none'] : ['kitty', 'none'];
  await Promise.all(consoles.flatMap((options) => keyModes.map((keyMode) => assertKeys(setup, keyMode, options))));
});

const question = 'Das Fenster von Claude Sessions ist offen.';

// A real backend with one session of the fake claude, and a shell in a pseudo terminal in which the UI is started.
async function openShell(t) {
  const setup = claudeSetup(t);
  const { dir, dataDir, homeDir, imageDir, workDir, claude, cleanUp } = setup;
  const args = [fixture('backend-process.js'), JSON.stringify({ dataDir, homeDir, imageDir, claude, env: setup.env })];
  const backend = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true });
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
  };
  const shell = openPty(setup, [fixture('line-shell.js')], { env });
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
    await until(() => {
      // The backend may not have noticed yet that the UI before has gone.
      if (text !== question && shell.screen().includes(question)) shell.proc.write('j');
      return shell.screen().includes(text);
    });
    return { before, ...JSON.parse(fs.readFileSync(processFile, 'utf8')) };
  }

  async function untilEnded() {
    const pattern = new RegExp(`beendet ${round} mit (\\w+)`);
    await until(() => pattern.test(shell.screen()));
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
    dataDir,
    startTui,
    nextInput,
    untilEnded,
    sessionsRunning,
    fault: (name) => fs.writeFileSync(path.join(dir, 'fault'), name),
  };
}

test('the terminal is as before after every way out, and the sessions go on, also without the terminal', async (t) => {
  const shell = await openShell(t);
  const signal = (name) => (pid) => (isWindows ? shell.fault(name) : process.kill(pid, name));
  const ways = [
    ['the key X', () => shell.proc.write('x'), '0', '1 Session(s) laufen weiter.'],
    ['Ctrl+C twice', () => shell.proc.write('\x03\x03'), '0', '1 Session(s) laufen weiter.'],
    ['process.exit', () => shell.fault('exit'), '7'],
    ['an exception', () => shell.fault('exception'), '70', 'Error: absichtlich'],
    ['a rejection', () => shell.fault('rejection'), '70', 'Error: absichtlich'],
    ['SIGINT', signal('SIGINT'), '130'],
    ['SIGTERM', signal('SIGTERM'), '143'],
    ['SIGHUP', signal('SIGHUP'), '129'],
    // Sent to the starter alone.
    ...(isWindows
      ? []
      : [
          ['SIGTERM to the starter', (_pid, ppid) => process.kill(ppid, 'SIGTERM'), '143'],
          ['SIGHUP to the starter', (_pid, ppid) => process.kill(ppid, 'SIGHUP'), '129'],
        ]),
    ['the end of the input', () => shell.fault('end of input'), '129'],
    ['being killed', (pid) => process.kill(pid, 'SIGKILL'), isWindows ? '1' : '137'],
    ['another UI', () => shell.sessionsRunning(), '0', 'Eine andere Oberfläche von Claude Sessions hat übernommen.'],
  ];
  for (const [name, leave, exitCode, text] of ways) {
    const { before, pid, ppid } = await shell.startTui();
    const during = await shell.state();
    assert.equal(during.type, 'alternate', name);
    assert.deepEqual(during.mouse, ['DRAG', 'SGR'], name);
    assert.equal(shell.title(), 'Claude Sessions', name);
    await leave(pid, ppid);
    assert.equal(await shell.untilEnded(), exitCode, name);
    assert.deepEqual(await shell.state(), before, name);
    if (isWindows) assert.notEqual(shell.title(), 'Claude Sessions', name);
    else assert.equal(shell.output().split('\x1b[23;0t').length, shell.output().split('\x1b[22;0t').length, name);
    if (text) assert.ok(shell.screen().replaceAll('\n', '').includes(text), name);
    // Once for the UI itself and once for the starter in its place.
    if (['the key X', 'being killed'].includes(name)) assert.equal(await shell.nextInput(), 'a', name);
  }

  const { pid } = await shell.startTui();
  shell.closeWindow();
  await until(() => !isAlive(pid));
  assert.equal(await shell.sessionsRunning(), 1);
});

// Windows ends both at once, and then nobody is left for the terminal.
test('the UI does not go on without the process that has started it', { skip: isWindows }, async (t) => {
  const shell = await openShell(t);
  const { before, pid, ppid } = await shell.startTui();
  process.kill(ppid, 'SIGKILL');
  await until(() => !isAlive(pid));
  assert.deepEqual(await shell.state(), before);
});

test('it asks before it takes over from the window', async (t) => {
  const shell = await openShell(t);
  const gui = await connect({ kind: 'gui', dataDir: shell.dataDir, takeOver: true });
  await shell.startTui(question);
  shell.proc.write('n');
  assert.equal(await shell.untilEnded(), '0');
  assert.equal((await gui.call('list')).running.length, 1);

  await shell.startTui(question);
  shell.proc.write('j');
  await until(() => shell.screen().includes('─ Eins ─'));
  await assert.rejects(gui.call('list'), { code: 'closed' });
  shell.proc.write('\x03\x03');
  assert.equal(await shell.untilEnded(), '0');
});

test('the keys work on the sessions of a real backend', async (t) => {
  const shell = await openShell(t);
  await shell.startTui();
  const sees = (text) => until(() => shell.screen().includes(text));
  const lacks = (text) => until(() => !shell.screen().includes(text));

  shell.proc.write('f');
  await sees('Eins (Fork)');
  await sees('Enter startet die Session.');
  shell.proc.write('\r');
  await sees('F4 Vollbild');
  await lacks('Nicht gestartet');
  shell.proc.write('\x1bOQ/eins (');
  await sees('/ eins (');
  shell.proc.write('\r');
  await sees('Filter löschen');
  shell.proc.write('a');
  await sees('- Archiv (1)');
  // Sooner it would count as a held key: up to 600 ms where the terminal does not tell a repeat.
  await delay(700);
  shell.proc.write('a');
  await lacks('Archiv (1)');
  shell.proc.write('\x1b');
  await sees('Eins (Fork) ─');

  shell.proc.resize(70, 16);
  await sees('Q Beenden');
  shell.proc.resize(40, 10);
  await sees('Das Fenster ist zu klein.');
  shell.proc.resize(100, 30);
  await sees('Alles beenden');

  shell.proc.write('q');
  await sees('Alle Sessions und das Backend beenden?');
  shell.proc.write('j');
  assert.equal(await shell.untilEnded(), '0');
  await until(() => !readBackendInfo(shell.dataDir));
});
