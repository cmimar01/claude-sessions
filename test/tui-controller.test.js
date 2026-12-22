const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { applyEvent, emptyState } = require('../client/session-list');
const { createController } = require('../tui/controller');
const { ARCHIVE_ID } = require('../tui/list');

const session = (id, fields) => ({ id, name: `Name ${id}`, cwd: 'C:\\src', archived: false, ...fields });
const running = { running: ['a', 'b', 'c'] };
const sessions = [
  session('a', { createdAt: '2026-01-05', note: 'Haus' }),
  session('b', { createdAt: '2026-01-04' }),
  session('c', { createdAt: '2026-01-03', note: 'Haus' }),
  session('old', { createdAt: '2026-01-02', archived: true }),
];

// The controller with a client that notes the calls. `answers` are the results by method, an error is thrown.
function setup({ state = {}, answers = {}, size = { cols: 120, rows: 32 } } = {}) {
  const calls = [];
  const left = [];
  let bells = 0;
  let clock = 1000000;
  const answer = async (method, params) => {
    calls.push([method, params]);
    if (answers[method] instanceof Error) throw answers[method];
    return answers[method] ?? null;
  };
  const client = {
    state: { ...emptyState, store: { defaultCwd: '', sessions }, ...state },
    isConnected: async () => true,
    call: answer,
    attach: (params) => answer('attach', params),
    shutdown: () => answer('shutdown'),
    start: () => answer('start'),
  };
  const controller = createController({
    client,
    size: () => size,
    onChange: () => {},
    onBell: () => bells++,
    leave: (code, text) => left.push([code, text]),
    now: () => clock,
  });
  function event(name, params) {
    const before = client.state;
    client.state = applyEvent(client.state, name, params);
    controller.handleEvent(name, params, before);
  }
  const key = (name, modifiers) => controller.handleInput({ type: 'key', name, ...modifiers });
  const type = (text) => controller.handleInput({ type: 'text', text });
  event('connection-changed', { status: 'connected', wasLost: false });
  event('state', client.state);
  calls.length = 0;
  return {
    calls,
    left,
    client,
    controller,
    event,
    key,
    type,
    bells: () => bells,
    view: () => controller.model().view,
    model: () => controller.model(),
    later: (ms) => (clock += ms),
    ctrlC: () => key('c', { ctrl: true }),
  };
}

test('the arrows, Home, End and the page keys move the selection', () => {
  const { key, view } = setup();
  assert.equal(view().selectedId, 'a');
  const expected = [
    ['up', 'a'],
    ['down', 'b'],
    ['down', 'c'],
    ['down', ARCHIVE_ID],
    ['down', ARCHIVE_ID],
    ['home', 'a'],
    ['end', ARCHIVE_ID],
    ['pageup', 'a'],
    ['pagedown', ARCHIVE_ID],
  ];
  expected.forEach(([name, id]) => {
    key(name);
    assert.equal(view().selectedId, id, name);
  });
});

test('Enter opens a session and starts it if it is not running, F2 goes back', async () => {
  const { key, view, calls } = setup({ state: { running: ['b'] } });
  key('enter');
  assert.equal(view().focus, 'claude');
  await tick();
  assert.deepEqual(calls, [
    ['view', { id: 'a', focused: true }],
    ['attach', { id: 'a', cols: 82, rows: 29 }],
  ]);
  key('f2');
  assert.equal(view().focus, 'list');
  calls.length = 0;
  key('down');
  key('q', { ctrl: true });
  assert.equal(view().focus, 'claude');
  assert.deepEqual(calls, [['view', { id: 'b', focused: true }]]);
});

test('an archived session is not opened, only restored', async () => {
  const { key, type, view, calls, model } = setup();
  key('end');
  key('enter');
  assert.equal(view().isArchiveOpen, true);
  key('down');
  assert.equal(view().selectedId, 'old');
  for (const press of [() => key('enter'), () => key('f2'), () => type('r'), () => type('f')]) press();
  assert.equal(view().focus, 'list');
  assert.match(model().message, /archiviert/);
  type('a');
  await tick();
  assert.deepEqual(calls, [['set-archived', { id: 'old', archived: false }]]);
});

test('letters act on the selected session, in both cases', async () => {
  const { key, type, view, calls } = setup({ answers: { fork: 'c' } });
  key('down');
  type('R');
  await tick();
  assert.deepEqual(calls.splice(0), [['restart', { id: 'b' }]]);
  type('f');
  await tick();
  await tick();
  assert.deepEqual(calls.splice(0), [['fork', { id: 'b' }]]);
  assert.equal(view().selectedId, 'c');
});

test('after archiving the next session is selected', async () => {
  const { type, view, event, calls } = setup();
  type('a');
  assert.deepEqual(calls, [['set-archived', { id: 'a', archived: true }]]);
  const changed = sessions.map((entry) => (entry.id === 'a' ? { ...entry, archived: true } : entry));
  event('list-changed', { store: { sessions: changed } });
  assert.equal(view().selectedId, 'b');
});

test('letters whose dialog is still missing say so for a moment', () => {
  const { type, model, calls } = setup();
  for (const letter of 'nuompe') {
    type(letter);
    assert.match(model().message, /kommt noch$/, letter);
  }
  assert.deepEqual(calls, []);
});

test('the filter works while typing, Enter keeps it and Esc clears it', () => {
  const { controller, key, type, view, calls } = setup();
  key('down');
  type('/');
  assert.equal(view().isFiltering, true);
  // Also letters that would be a command, and several at once.
  type('hau');
  type('x');
  key('backspace');
  assert.equal(view().filter, 'hau');
  assert.equal(view().selectedId, 'c');
  key('enter');
  assert.deepEqual([view().filter, view().isFiltering, view().focus], ['hau', false, 'list']);
  key('escape');
  assert.deepEqual([view().filter, view().selectedId], ['', 'c']);
  type('/x👩\u200d💻');
  assert.equal(view().filter, 'x👩\u200d💻');
  key('backspace');
  assert.equal(view().filter, 'x');
  controller.handleInput({ type: 'paste', text: 'y\r\nz' });
  assert.equal(view().filter, 'xy z');
  key('escape');
  assert.deepEqual([view().filter, view().isFiltering], ['', false]);
  assert.deepEqual(calls, []);
});

test('the selection stays with the session when the order changes', () => {
  const { key, view, event } = setup();
  key('down');
  const changed = sessions.map((entry) => (entry.id === 'b' ? { ...entry, lastPromptAt: '2026-02-01' } : entry));
  event('list-changed', { store: { sessions: changed } });
  assert.equal(view().selectedId, 'b');
  event('list-changed', { store: { sessions: changed.filter(({ id }) => id !== 'b') } });
  assert.equal(view().selectedId, 'a');
  event('list-changed', { store: { sessions: [] } });
  assert.equal(view().selectedId, null);
});

test('F3 opens the next waiting session, F4 is only for Claude', () => {
  const { key, view, model } = setup({ state: { ...running, permissions: [{ id: 'c', since: 1 }], attention: ['b'] } });
  key('f4');
  assert.equal(view().isFullScreen, false);
  key('f3');
  assert.deepEqual([view().selectedId, view().focus], ['c', 'claude']);
  key('f4');
  assert.equal(view().isFullScreen, true);
  key('f3');
  assert.equal(view().selectedId, 'b');
  key('f2');
  assert.deepEqual([view().focus, view().isFullScreen], ['list', false]);
  assert.equal(model().message, null);
});

test('Ctrl+C asks for a second one, X leaves at once and says what goes on', () => {
  const { ctrlC, key, type, left, later, model } = setup({ state: running });
  ctrlC();
  assert.match(model().message, /Nochmals Strg\+C/);
  assert.deepEqual(left, []);
  later(60000);
  ctrlC();
  key('down');
  assert.equal(model().message, null);
  ctrlC();
  assert.deepEqual(left, []);
  ctrlC();
  assert.match(left.pop()[1], /3 Session\(s\) laufen weiter/);
  type('x');
  assert.equal(left.pop()[0], 0);
});

test('Q asks if sessions run, and ends everything only after J', async () => {
  const { type, key, model, calls, left } = setup({ state: running });
  type('q');
  assert.match(model().question.message, /Alle Sessions und das Backend beenden/);
  type('r');
  type('n');
  await tick();
  assert.equal(model().question, null);
  type('q');
  key('escape');
  await tick();
  assert.deepEqual(calls, []);
  type('q');
  type('j');
  await tick();
  await tick();
  assert.deepEqual(calls, [['shutdown', undefined]]);
  assert.equal(left[0][0], 0);
});

test('Q does not ask if nothing runs, and a refused end is shown', async () => {
  const refused = Object.assign(new Error('Wird gerade aktualisiert.'), { code: 'update-running' });
  const { type, model, calls, left, key } = setup({ answers: { shutdown: refused } });
  type('q');
  await tick();
  await tick();
  assert.deepEqual(calls, [['shutdown', undefined]]);
  assert.equal(model().notice.detail, 'Wird gerade aktualisiert.');
  assert.deepEqual(left, []);
  key('escape');
  assert.equal(model().notice, null);
});

test('a session that starts to wait rings once, unless it is in view', () => {
  const { event, bells, key, controller } = setup({ state: running });
  event('attention-changed', { ids: ['b'] });
  assert.equal(bells(), 1);
  event('permissions-changed', { entries: [{ id: 'b', tool: 'Bash', since: 1 }] });
  event('permissions-changed', { entries: [{ id: 'b', tool: 'Bash', since: 2 }] });
  assert.equal(bells(), 1);
  key('enter');
  event('permissions-changed', { entries: [{ id: 'b', since: 2 }, { id: 'a', since: 3 }] });
  assert.equal(bells(), 1);
  event('permissions-changed', { entries: [{ id: 'b', since: 2 }] });
  controller.handleInput({ type: 'focus', focused: false });
  event('permissions-changed', { entries: [{ id: 'b', since: 2 }, { id: 'a', since: 3 }] });
  assert.equal(bells(), 2);
});

test('the title counts what waits', () => {
  const { event, controller } = setup({ state: running });
  assert.equal(controller.title(), 'Claude Sessions');
  event('attention-changed', { ids: ['b', 'c'] });
  event('permissions-changed', { entries: [{ id: 'a', since: 1 }] });
  assert.equal(controller.title(), '(1 Freigabe · 2 neu) Claude Sessions');
});

test('a lost backend is reported at the top of the list until Esc', () => {
  const { event, key, model, calls } = setup({ state: running });
  event('close');
  event('connection-changed', { status: 'restarting', wasLost: true });
  assert.equal(model().notice.title, 'Das Backend hat sich beendet');
  event('connection-changed', { status: 'connected', wasLost: true });
  event('state', {});
  assert.match(model().notice.detail, /Enter setzt eine Session fort/);
  key('escape');
  assert.equal(model().notice, null);
  event('connection-changed', { status: 'failed', wasLost: true, error: { message: 'Weg' } });
  assert.equal(model().notice.detail, 'Weg');
  assert.match(model().notice.hint, /^Enter/);
  key('enter');
  assert.deepEqual(calls.at(-1), ['start', undefined]);
});

test('that it connects is only said if it takes long', () => {
  const { event, model, later } = setup();
  event('connection-changed', { status: 'connecting', wasLost: false });
  assert.equal(model().notice, null);
  later(1100);
  assert.equal(model().notice.title, 'Verbinde mit dem Backend…');
});

test('the question before taking over is answered with J or N', async () => {
  const { controller, type, model, event, later } = setup();
  event('connection-changed', { status: 'connecting', wasLost: false });
  const yes = controller.confirmTakeOver('gui');
  later(5000);
  assert.equal(model().question.isDialog, true);
  assert.equal(model().notice, null);
  type('J');
  assert.equal(await yes, true);
  const no = controller.confirmTakeOver('gui');
  type('n');
  assert.equal(await no, false);
});
