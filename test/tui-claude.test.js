const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn, setTimeout: delay } = require('node:timers/promises');
const { createDisplays } = require('../backend/displays');
const { createServer } = require('../backend/server');
const { styleSequence } = require('../backend/snapshot');
const { standardColors } = require('../backend/terminal-model');
const { connectStream } = require('../client/connection');
const { createSessionClient } = require('../client/session-client');
const { emptyState } = require('../client/session-list');
const { drawCockpit } = require('../tui/cockpit');
const { createController } = require('../tui/controller');
const { createGrid, diff } = require('../tui/grid');
const { until } = require('./claude-setup');
const { linkedPair } = require('./linked-pair');
const { openTerminal, writeTo } = require('./terminal-state');

const TOKEN = 'geheim';
const PASTE_KEY = 'Bild';
const DEFAULT_SIZE = { cols: 80, rows: 24 };
const sessions = ['a', 'b', 'c'].map((id, index) => ({
  id,
  name: `Name ${id}`,
  cwd: 'C:\\src',
  archived: false,
  createdAt: `2026-01-0${5 - index}`,
}));

// The terminal UI without its process, connected to displays like those of the backend by the real protocol. Instead of
// the processes there is `direct` for each session: a terminal that gets the same output without anything in between.
function setup(t, { cols = 120, rows = 32, running = ['a', 'b'], ...listed } = {}) {
  let isRunning = new Set(running);
  const direct = new Map();
  const written = [];
  const calls = [];
  const errors = [];
  const size = { cols, rows };
  let server = null;

  const displays = createDisplays({
    emit: (event, params) => server.emit(event, params),
    input: (id, data) => written.push([id, data]),
    colors: () => standardColors,
    log: (text) => errors.push(text),
  });
  let store = { sessions };
  const list = () => ({ ...emptyState, store, running: [...isRunning], ...listed });

  function resize({ id, ...newSize }) {
    displays.resize(id, newSize);
    direct.get(id)?.resize(newSize.cols, newSize.rows);
  }

  // As the backend does it, but directly behind what was written before.
  function print(id, data) {
    if (!direct.has(id)) start(id, DEFAULT_SIZE);
    displays.print(id, data);
    direct.get(id)._core._inputHandler.parse(data);
  }

  function start(id, newSize) {
    displays.open(id, newSize);
    direct.set(id, openTerminal(newSize));
  }

  function setRunning(ids) {
    isRunning = new Set(ids);
    server.emit('running-changed', { ids });
  }

  const methods = {
    list,
    view: () => {},
    restart: () => {},
    'mark-waiting': () => {},
    'prompt-history': () => ['zweiter', 'erster'],
    'paste-image': ({ id }) => void written.push([id, PASTE_KEY]),
    write: ({ id, data }) => {
      displays.noteInput(id, data);
      if (isRunning.has(id)) written.push([id, data]);
    },
    resize,
    attach: async ({ id, ...newSize }) => {
      if (direct.has(id)) resize({ id, ...newSize });
      else start(id, newSize);
      if (!isRunning.has(id)) setRunning([...isRunning, id]);
      return { snapshot: await displays.attach(id), ...newSize, running: true };
    },
  };
  const noted = ([name, run]) => [name, (params) => {
    calls.push([name, params]);
    return run(params);
  }];

  let near = null;
  async function connect() {
    // Not at once, as a real one.
    await delay(near ? 100 : 0);
    server = createServer({
      token: TOKEN,
      version: '1',
      methods: { nothing: () => nextTurn(), ...Object.fromEntries(Object.entries(methods).map(noted)) },
      onConnectionChange: () => displays.detachAll(),
    });
    const [mine, other] = linkedPair();
    near = mine;
    server.accept(other);
    return connectStream(mine, { kind: 'tui', token: TOKEN });
  }

  const client = createSessionClient({
    version: '1',
    connect,
    confirmTakeOver: async () => true,
    onEvent: (...event) => controller.handleEvent(...event),
  });
  const controller = createController({ client, size: () => size, onChange: () => {}, onBell: () => {}, leave: () => {} });

  // What the user has in front of them.
  const screen = openTerminal(size);
  screen._core._inputHandler.parse('\x1b[?1049h');
  let before = null;
  async function draw() {
    const grid = createGrid(size.cols, size.rows);
    drawCockpit(grid, controller.model());
    const output = diff(before, grid);
    before = grid;
    await writeTo(screen, output);
    return output;
  }

  const input = (event) => controller.handleInput(event);
  const none = { ctrl: false, alt: false, shift: false };
  t.after(() => near?.destroy());

  const ui = {
    calls,
    controller,
    direct: (id) => direct.get(id),
    draw,
    errors,
    print,
    screen,
    setRunning,
    changeSessions(change) {
      store = { sessions: change(store.sessions) };
      server.emit('list-changed', { store });
    },
    size,
    written,
    writtenTo: (id) => written.filter(([to]) => to === id).map(([, data]) => data),
    exit: (id) => {
      setRunning([...isRunning].filter((other) => other !== id));
      displays.reportExit(id);
    },
    disconnect: () => near.destroy(),
    start: () => client.start(),
    input,
    key: (name, raw, modifiers) => input({ type: 'key', name, ...none, ...modifiers, raw }),
    text: (text) => input({ type: 'text', text, raw: text }),
    wheel: (action, x, y) => input({ type: 'mouse', action, button: null, x, y, ...none }),
    resize(newCols, newRows) {
      Object.assign(size, { cols: newCols, rows: newRows });
      screen.resize(newCols, newRows);
      before = null;
      controller.handleResize();
    },
    // Until everything that was called or printed so far has arrived. What was printed during an attach only leaves the
    // displays in the turn after its answer.
    settled: () => client.call('nothing'),
  };
  return ui;
}

// Opens a session and waits for its screen.
async function openSession(t, options) {
  const ui = setup(t, options);
  await ui.start();
  ui.key('enter', '\r');
  await until(() => ui.controller.model().picture);
  await ui.settled();
  return ui;
}

const cellsOf = (term, { x, y, cols, rows }, top) =>
  Array.from({ length: rows }, (_, row) => {
    const line = term.buffer.active.getLine(top + y + row);
    return Array.from({ length: cols }, (_unused, col) => {
      const cell = line.getCell(x + col);
      return `${cell.getChars() || (cell.getWidth() ? ' ' : '')} ${cell.getWidth()} ${styleSequence(cell).slice(2)}`;
    });
  });

// The pane on the screen of the user against the terminal without anything in between, with the cursor.
async function assertSame(ui, id, label) {
  await ui.settled();
  await ui.draw();
  const direct = ui.direct(id);
  const place = paneOf(ui);
  assert.deepEqual([direct.cols, direct.rows], [place.cols, place.rows], label);
  const { active } = direct.buffer;
  assert.deepEqual(cellsOf(ui.screen, place, 0), cellsOf(direct, { ...place, x: 0, y: 0 }, active.baseY), label);
  const isHidden = direct._core.coreService.isCursorHidden;
  assert.equal(ui.screen._core.coreService.isCursorHidden, isHidden, label);
  if (isHidden) return;
  const { cursorX, cursorY } = ui.screen.buffer.active;
  const expected = [place.x + Math.min(active.cursorX, place.cols - 1), place.y + active.cursorY];
  assert.deepEqual([cursorX, cursorY], expected, label);
}

// Where the cells of claude are.
function paneOf({ size: { cols, rows }, controller }) {
  const { isFullScreen } = controller.model().view;
  const left = isFullScreen || cols < 100 ? 0 : 36 + Math.max(0, Math.min(8, Math.floor((cols - 120) / 10)));
  const footer = rows >= 24 || isFullScreen || cols < 100 ? 1 : 2;
  return { x: left + 1, y: 1, cols: cols - left - 2, rows: rows - footer - 2 };
}

const everyStyle = [
  '1', '2', '3', '4', '4:3', '5', '7', '8', '9', '53', '1;2;3;4', '31', '97', '44', '103', '38;5;200', '48;5;17',
  '38;2;1;2;3', '48;2;250;250;250', '7;31;44', '4;58;5;9', '4:3;58;2;9;8;7',
];
const contents = {
  text: 'Grüezi, ä ö ü ß € ─ │ ╭╮\r\nzweite Zeile\tnach dem Tabulator',
  styles: everyStyle.map((style) => `\x1b[${style}mStil ${style}\x1b[0m und normal\r\n`).join(''),
  'coloured rows': '\x1b[48;5;24m\x1b[K blau bis zum Rand\x1b[0m\r\n\x1b[7m\x1b[2K invers\x1b[0m',
  'wide characters': '日本語 und 🚀\r\n👩\u200d💻 x\r\n☁\ufe0f Wolke ☁\ufe0f\r\n⏳⌛ e\u0301 🇨🇭 ende',
  'wide characters at the edge': `${'a'.repeat(81)}日本\r\n${'日'.repeat(60)}\r\n${'x'.repeat(81)}☁\ufe0fy`,
  'half a wide character': '日本語\x1b[2Dx\r\n日本語\r\x1b[1Cy\r\n日本\r\x1b[P',
  'alternate screen': 'vorher\x1b[?1049h\x1b[2J\x1b[5;10H\x1b[42m im anderen Bildschirm \x1b[0m',
  'back from it': 'vorher\x1b[?1049handers\x1b[?1049lnachher',
  'more than fits': Array.from({ length: 100 }, (_, i) => `\x1b[3${i % 8}mZeile ${i}\x1b[0m\r\n`).join(''),
  'scroll region': 'a\r\nb\r\nc\r\nd\x1b[2;3r\x1b[3;1H\n\nneu\x1b[r',
  'hidden cursor': 'ohne\x1b[?25l',
  'behind the last column': 'x'.repeat(82),
  'line drawing': '\x1b(0lqqk\x1b(B',
};

test('the pane shows what a terminal without anything in between shows', async (t) => {
  const ui = await openSession(t);
  for (const [name, output] of Object.entries(contents)) {
    ui.print('a', `\x1bc${output}`);
    await assertSame(ui, 'a', name);
  }
  assert.deepEqual(ui.errors, []);
});

test('it also does for a session that was there before, and in full screen and in a narrow window', async (t) => {
  for (const [name, output] of Object.entries(contents)) {
    const ui = setup(t);
    ui.print('a', output);
    await ui.start();
    ui.key('enter', '\r');
    await until(() => ui.controller.model().picture);
    await assertSame(ui, 'a', name);
    ui.key('f4', '\x1bOS');
    await until(() => ui.direct('a').cols === 118);
    await assertSame(ui, 'a', `${name}, full screen`);
    ui.resize(90, 20);
    await until(() => ui.direct('a').cols === 88);
    await assertSame(ui, 'a', `${name}, narrow`);
  }
});

test('nothing but cells gets to the terminal of the user', async (t) => {
  const ui = await openSession(t);
  await ui.draw();
  const harmful =
    '\x1b]0;Titel\x07\x1b]52;c;YQ==\x07\x1b]8;;https://a.b\x07Link\x1b]8;;\x07\x07\x1b[?1000l\x1b[?2004l' +
    'a\u202eb\u2066c\x1bPq#0\x1b\\\x1b[5n\x1b[c\x9b5n\u0085\x1b[8;10;10t';
  ui.print('a', harmful);
  await ui.settled();
  const output = await ui.draw();
  const rest = output.replace(/\x1b\[(\d+;\d+H|[\d;:]*m|\?2026[hl]|\?25[hl]|\d q)/g, '');
  assert.doesNotMatch(rest, /[\p{Cc}\p{Cf}]/u);
  assert.match(rest, /Linkabc/);
});

test('a cell with the default background stays without one', async (t) => {
  const ui = await openSession(t);
  ui.print('a', '\x1b[31mrot\x1b[0m und normal');
  await ui.settled();
  assert.doesNotMatch(await ui.draw(), /[[;]4[0-9][;m]/);
});

test('the size of all changes together, at most every 50 ms, and the last one always arrives', async (t) => {
  const ui = await openSession(t);
  ui.calls.length = 0;
  const startedAt = performance.now();
  let line = 0;
  for (let cols = 121; cols <= 160; cols++) {
    ui.resize(cols, 32 + (cols % 7));
    for (let i = 0; i < 5; i++) ui.print('a', `Zeile ${line++} ${'x'.repeat(line % 130)}\r\n`);
    await delay(5);
  }
  ui.resize(133, 40);
  await until(() => ui.direct('a').cols === paneOf(ui).cols && ui.direct('a').rows === paneOf(ui).rows);
  const count = ui.calls.filter(([method]) => method === 'resize').length;
  assert.ok(count <= (performance.now() - startedAt) / 50 + 1, `${count} times`);
  await assertSame(ui, 'a');
});

test('fast output is shown right at the end, and typing gets through meanwhile', async (t) => {
  const ui = await openSession(t);
  for (let i = 0; i < 40; i++) {
    const lines = Array.from({ length: 500 }, (_, k) => `\x1b[3${k % 8}m${i}/${k} ${'·x'.repeat(k % 60)}\x1b[0m\r\n`);
    ui.print('a', lines.join(''));
    if (i === 20) ui.text('x');
    await delay(0);
  }
  await assertSame(ui, 'a');
  assert.deepEqual(ui.writtenTo('a'), ['x']);
});

const plainKeys = {
  enter: '\r', escape: '\x1b', tab: '\t', backspace: '\x7f', up: '\x1b[A', home: '\x1b[H', delete: '\x1b[3~',
  f1: '\x1bOP', f5: '\x1b[15~', f12: '\x1b[24~', pageup: '\x1b[5~',
};

test('every key gets to claude as it is, except those of the cockpit', async (t) => {
  const ui = await openSession(t);
  const expected = [];
  const send = (name, raw, modifiers) => {
    ui.key(name, raw, modifiers);
    expected.push(raw);
  };
  Object.entries(plainKeys).forEach(([name, raw]) => send(name, raw));
  send('c', '\x03', { ctrl: true });
  send('c', '\x03', { ctrl: true });
  send('q', '\x1bq', { alt: true });
  send('f2', '\x1b[1;2Q', { shift: true });
  send('f4', '\x1b[1;5S', { ctrl: true });
  send('up', '\x1b[1;2A', { shift: true });
  send('space', '\0', { ctrl: true });
  for (const text of ['@#{}^', 'äöüéß', '日🚀', 'jnxqa/', '/']) {
    ui.text(text);
    expected.push(text);
  }
  ui.input({ type: 'text', text: 'e', raw: 'e', isRepeat: true });
  expected.push('e');
  ui.key('unknown', '\x1b[99;99~');
  await ui.settled();
  assert.deepEqual(ui.writtenTo('a'), expected);
  assert.equal(ui.controller.model().view.focus, 'claude');
  const interrupts = ui.calls.filter(([method]) => method === 'mark-waiting').length;
  assert.equal(interrupts, 3);

  ui.key('f4', '\x1bOS');
  ui.key('f4', '\x1bOS');
  ui.key('f3', '\x1bOR');
  ui.key('f2', '\x1bOQ');
  ui.key('f2', '\x1bOQ');
  ui.key('q', '\x11', { ctrl: true });
  await ui.settled();
  assert.equal(ui.controller.model().view.focus, 'list');
  assert.deepEqual(ui.writtenTo('a'), expected);
});

test('new lines, the history, the search and images are sent as claude understands them', async (t) => {
  const ui = await openSession(t);
  ui.print('a', '\x1b[?2004h');
  await ui.settled();
  const sent = async () => {
    // Behind everything that takes a while.
    ui.text('.');
    await until(() => ui.writtenTo('a').at(-1) === '.');
    return ui.written.splice(0).map(([, data]) => data).slice(0, -1).filter((data) => !/^(\x0b\x15)+$/.test(data));
  };
  ui.key('enter', '\n', { ctrl: true });
  ui.key('enter', '\r', { shift: true });
  assert.deepEqual(await sent(), ['\n', '\n']);
  ui.key('up', '\x1b[1;3A', { alt: true });
  ui.key('up', '\x1b[1;5A', { ctrl: true });
  ui.key('down', '\x1b[1;5B', { ctrl: true });
  const prompt = (text) => `\x1b[200~${text}\x1b[201~`;
  assert.deepEqual(await sent(), [prompt('zweiter'), prompt('erster'), prompt('zweiter')]);
  ui.key('f', '\x06', { ctrl: true });
  assert.deepEqual(await sent(), ['\x0f', '/']);
  ui.key('v', '\x1bv', { alt: true });
  ui.input({ type: 'paste', text: '' });
  assert.deepEqual(await sent(), [PASTE_KEY, PASTE_KEY]);
});

test('a paste is one piece if claude has asked for it, and cursor keys have the form it wants', async (t) => {
  const ui = await openSession(t);
  const text = 'eins\r\nzwei\nü'.repeat(3000);
  const typed = 'eins\rzwei\rü'.repeat(3000);
  ui.input({ type: 'paste', text });
  ui.print('a', '\x1b[?2004h\x1b[?1h');
  await ui.settled();
  ui.input({ type: 'paste', text });
  ui.key('up', '\x1b[A');
  ui.key('end', '\x1b[F');
  ui.key('left', '\x1b[1;2D', { shift: true });
  await ui.settled();
  assert.deepEqual(ui.writtenTo('a'), [typed, `\x1b[200~${typed}\x1b[201~`, '\x1bOA', '\x1bOF', '\x1b[1;2D']);
});

test('a paste cannot end itself and go on as keys', async (t) => {
  const ui = await openSession(t);
  ui.print('a', '\x1b[?2004h');
  await ui.settled();
  ui.input({ type: 'paste', text: 'eins\x1b[201~\x1b[A\nzwei' });
  await ui.settled();
  assert.deepEqual(ui.writtenTo('a'), ['\x1b[200~eins␛[201~␛[A\rzwei\x1b[201~']);
});

test('the model of a session that is archived or removed is released', async (t) => {
  for (const change of [(all) => all.slice(1), ([a, ...rest]) => [{ ...a, archived: true }, ...rest]]) {
    const ui = await openSession(t);
    ui.changeSessions(change);
    await ui.settled();
    ui.changeSessions(() => sessions);
    await ui.settled();
    ui.key('home', '');
    assert.equal(ui.controller.model().view.selectedId, 'a');
    // Only a new attach would bring one.
    assert.equal(ui.controller.model().picture, null);
  }
});

test('what is typed for a session that has just gone does nothing in the list', async (t) => {
  const ui = await openSession(t);
  ui.changeSessions((all) => all.slice(1));
  await ui.settled();
  assert.equal(ui.controller.model().view.focus, 'list');
  ui.calls.length = 0;
  ui.text('ar/f');
  ui.key('enter', '\r');
  await ui.settled();
  assert.equal(ui.controller.model().view.focus, 'list');
  assert.equal(ui.controller.model().view.isFiltering, false);
  assert.deepEqual(ui.calls.filter(([method]) => !['nothing', 'attach'].includes(method)), []);
  await delay(650);
  ui.text('r');
  await ui.settled();
  assert.deepEqual(ui.calls.find(([method]) => method === 'restart'), ['restart', { id: 'b' }]);
});

test('what is typed belongs to the session that was visible then', async (t) => {
  const ui = await openSession(t, { running: ['b'], attention: ['b'] });
  const [first] = ui.calls.filter(([method]) => method === 'attach');
  assert.equal(first[1].id, 'a');
  ui.setRunning(['b']);
  await ui.settled();
  // Starts it anew. The rest comes before the answer.
  ui.key('enter', '\r');
  ui.text('eins');
  ui.input({ type: 'paste', text: 'zwei' });
  ui.key('f3', '\x1bOR');
  assert.equal(ui.controller.model().view.selectedId, 'b');
  ui.text('drei');
  ui.key('up', '\x1b[1;5A', { ctrl: true });
  ui.text('vier');
  ui.key('f2', '\x1bOQ');
  await until(() => ui.writtenTo('b').includes('vier'));
  assert.deepEqual(ui.writtenTo('a'), ['eins', 'zwei']);
  assert.equal(ui.writtenTo('b')[0], 'drei');
  assert.equal(ui.writtenTo('b').at(-1), 'vier');
});

test('what is typed is not lost while the connection is made again', async (t) => {
  const ui = await openSession(t);
  ui.print('a', 'vor dem Abbruch');
  await ui.settled();
  ui.disconnect();
  await until(() => !ui.controller.model().state.running.length);
  ui.text('trotzdem');
  await until(() => ui.writtenTo('a').length);
  assert.deepEqual(ui.writtenTo('a'), ['trotzdem']);
  ui.print('a', ' und danach');
  await until(() => ui.calls.filter(([method]) => method === 'attach').length === 2);
  await assertSame(ui, 'a');
});

test('an ended session says so, and Enter starts it again', async (t) => {
  const ui = await openSession(t);
  ui.print('a', 'letzte Worte\r\n');
  ui.exit('a');
  await ui.settled();
  await ui.draw();
  const text = () => ui.screen.buffer.active.getLine(3).translateToString();
  assert.match(text(), /\[Session beendet, Enter startet neu\]/);
  assert.equal(ui.screen._core.coreService.isCursorHidden, true);
  ui.text('x');
  ui.key('enter', '\r');
  ui.text('y');
  await until(() => ui.writtenTo('a').length);
  assert.deepEqual(ui.writtenTo('a'), ['y']);
});

test('moving through the list attaches only the session where it stops, and never starts one', async (t) => {
  const ui = setup(t);
  await ui.start();
  ui.key('down', '');
  ui.key('down', '');
  ui.key('up', '');
  await until(() => ui.controller.model().picture);
  assert.deepEqual(ui.calls.filter(([method]) => method === 'attach').map(([, { id }]) => id), ['b']);
  ui.key('down', '');
  await delay(200);
  assert.equal(ui.calls.filter(([method]) => method === 'attach').length, 1);
  assert.equal(ui.controller.model().picture, null);
});

test('the cursor stands where that of claude stands, in its shape, and only with the focus', async (t) => {
  const ui = await openSession(t);
  ui.print('a', '\x1b[4;8H\x1b[5 q');
  await ui.settled();
  assert.match(await ui.draw(), /\x1b\[5;45H\x1b\[5 q\x1b\[\?25h/);
  ui.print('a', '\x1b[4 q');
  await ui.settled();
  assert.match(await ui.draw(), /\x1b\[4 q/);
  ui.key('f2', '\x1bOQ');
  await ui.draw();
  assert.equal(ui.screen._core.coreService.isCursorHidden, true);
  ui.text('/');
  assert.match(await ui.draw(), /\x1b\[0 q/);
});

test('claude is told about the focus if it wants to know', async (t) => {
  const ui = await openSession(t);
  ui.key('f2', '\x1bOQ');
  ui.key('f2', '\x1bOQ');
  ui.print('a', '\x1b[?1004h');
  await ui.settled();
  ui.print('a', 'Ausgabe');
  await ui.settled();
  ui.input({ type: 'focus', focused: false });
  ui.input({ type: 'focus', focused: true });
  ui.key('f2', '\x1bOQ');
  await ui.settled();
  assert.deepEqual(ui.writtenTo('a'), ['\x1b[I', '\x1b[O', '\x1b[I', '\x1b[O']);
  const views = ui.calls.filter(([method]) => method === 'view').map(([, { id }]) => id);
  assert.deepEqual(views.slice(-4), ['a', null, 'a', null]);
});

test('queries are answered exactly once, by the pane as long as it is there', async (t) => {
  const ui = setup(t);
  ui.print('a', '\x1b[6n');
  assert.deepEqual(ui.writtenTo('a'), ['\x1b[1;1R']);
  await ui.start();
  ui.key('enter', '\r');
  await until(() => ui.controller.model().picture);
  assert.equal(ui.written.length, 1);
  ui.print('a', 'ab\x1b[6n\x1b]11;?\x07');
  await until(() => ui.written.length === 3);
  await ui.settled();
  assert.deepEqual(ui.writtenTo('a').slice(1), ['\x1b[1;3R', '\x1b]11;rgb:0000/0000/0000\x1b\\']);
});

test('the wheel scrolls back, output does not move what is read, and typing goes to the end', async (t) => {
  const ui = await openSession(t);
  ui.print('a', Array.from({ length: 200 }, (_, i) => `Zeile ${i}\r\n`).join(''));
  await ui.settled();
  const top = async () => {
    await ui.draw();
    return ui.screen.buffer.active.getLine(1).translateToString().match(/Zeile (\d+)/)[1];
  };
  assert.equal(await top(), '172');
  ui.wheel('wheel-up', 50, 10);
  ui.wheel('wheel-up', 5, 10);
  assert.equal(await top(), '169');
  ui.print('a', 'mehr\r\nund mehr\r\n');
  await ui.settled();
  assert.equal(await top(), '169');
  assert.match(ui.screen.buffer.active.getLine(30).translateToString(), /↓ 5 Zeilen/);
  ui.text('x');
  assert.equal(await top(), '174');
  assert.deepEqual(ui.writtenTo('a'), ['x']);
});

test('the wheel goes to claude if it has asked for the mouse, counted from its first cell', async (t) => {
  const ui = await openSession(t);
  ui.print('a', '\x1b[?1000h\x1b[?1006h');
  await ui.settled();
  ui.wheel('wheel-up', 37, 1);
  ui.wheel('wheel-down', 118, 29);
  ui.wheel('wheel-down', 119, 29);
  ui.wheel('wheel-down', 118, 30);
  ui.print('a', '\x1b[?1000l\x1b[?1049h');
  await ui.settled();
  ui.wheel('wheel-up', 50, 5);
  await ui.settled();
  assert.deepEqual(ui.writtenTo('a'), ['\x1b[<64;1;1M', '\x1b[<65;82;29M', '\x1b[A']);
});

test('an update that claude has announced is only shown as a whole', async (t) => {
  const ui = await openSession(t);
  const first = () => ui.screen.buffer.active.getLine(1).translateToString().slice(37, 45).trim();
  const shows = async (output) => {
    ui.print('a', output);
    await ui.settled();
    await ui.draw();
    return first();
  };
  assert.equal(await shows('alt'), 'alt');
  assert.equal(await shows('\x1b[?2026h\x1b[2J\x1b[H'), 'alt');
  assert.equal(await shows('neu\x1b[?2026l'), 'neu');
  await delay(20);
  // The next one begins in the same piece.
  assert.equal(await shows('\x1b[?2026h\x1b[Hganz\x1b[?2026l\x1b[?2026h\x1b[2J'), 'ganz');
  await delay(1050);
  await ui.draw();
  assert.equal(first(), '');
});
