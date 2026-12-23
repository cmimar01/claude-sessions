const { setImmediate: nextTurn, setTimeout: delay } = require('node:timers/promises');
const { createDisplays } = require('../backend/displays');
const { createServer } = require('../backend/server');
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
function setup(t, { cols = 120, rows = 32, running = ['a', 'b'], answers = {}, ...listed } = {}) {
  let isRunning = new Set(running);
  const direct = new Map();
  const written = [];
  const calls = [];
  const errors = [];
  const opened = [];
  const copied = [];
  let bells = 0;
  let passed = 0;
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
    'find-file': () => null,
    'pasted-image': () => null,
    'launch-plan': () => null,
    ...answers,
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
  const record = (name) => async (target) => {
    opened.push([name, target]);
    return '';
  };
  const controller = createController({
    client,
    size: () => size,
    onChange: () => {},
    onBell: () => bells++,
    leave: () => {},
    shell: {
      openPath: record('openPath'),
      showItemInFolder: record('showItemInFolder'),
      openExternal: record('openExternal'),
    },
    copy: (text) => copied.push(text),
    now: () => Date.now() + passed,
  });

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
    opened,
    copied,
    bells: () => bells,
    later: (ms) => (passed += ms),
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
    mouse: (action, x, y, { button = 0, ...modifiers } = {}) =>
      input({ type: 'mouse', action, button, x, y, ...none, ...modifiers }),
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

// Where the cells of claude are.
function paneOf({ size: { cols, rows }, controller }) {
  const { isFullScreen } = controller.model().view;
  const left = isFullScreen || cols < 100 ? 0 : 36 + Math.max(0, Math.min(8, Math.floor((cols - 120) / 10)));
  const footer = rows >= 24 || isFullScreen || cols < 100 ? 1 : 2;
  return { x: left + 1, y: 1, cols: cols - left - 2, rows: rows - footer - 2 };
}

module.exports = { PASTE_KEY, openSession, paneOf, sessions, setup };
