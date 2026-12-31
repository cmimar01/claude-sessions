const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  allowedActions,
  applyEvent,
  countText,
  emptyState,
  newPermissions,
  nextWaiting,
  openPermissions,
  sessionState,
  visibleSessions,
  waitingCounts,
  waitingTime,
} = require('../client/session-list');

const session = (id, fields = {}) => ({
  id,
  name: `Session ${id}`,
  cwd: `C:\\Projekte\\${id}`,
  createdAt: '2026-01-01T00:00:00.000Z',
  archived: false,
  ...fields,
});

function stateWith(sessions, fields = {}) {
  return { ...emptyState, store: { defaultCwd: '', sessions }, ...fields };
}

const permission = (id, since = 0) => ({ id, tool: 'Bash', summary: 'ls', since });
const idsOf = (sessions) => sessions.map(({ id }) => id);
const at = (day) => `2026-02-0${day}T00:00:00.000Z`;

test('active sessions are sorted by the last own message, without one by their creation', () => {
  const state = stateWith([
    session('old', { lastPromptAt: at(1) }),
    session('new', { lastPromptAt: at(3) }),
    session('created', { createdAt: at(2) }),
  ]);
  assert.deepEqual(idsOf(visibleSessions(state, '').active), ['new', 'created', 'old']);
});

test('the archive starts with the session archived last, those without a time count by their last activity', () => {
  const state = stateWith([
    session('first', { archived: true, archivedAt: at(1), lastPromptAt: at(1) }),
    session('last', { archived: true, archivedAt: at(4) }),
    session('before-0.6', { archived: true, lastPromptAt: at(3) }),
    session('active'),
  ]);
  const { active, archived } = visibleSessions(state, '');
  assert.deepEqual(idsOf(archived), ['last', 'before-0.6', 'first']);
  assert.deepEqual(idsOf(active), ['active']);
});

test('sorting leaves the list of the state as it is', () => {
  const state = stateWith([session('a', { createdAt: at(1) }), session('b', { createdAt: at(2) })]);
  visibleSessions(state, '');
  assert.deepEqual(idsOf(state.store.sessions), ['a', 'b']);
});

test('every word of the filter has to occur in name, note, folder or tags', () => {
  const state = stateWith([
    session('a', { name: 'Rechnung', note: 'Rabatt prüfen' }),
    session('b', { name: 'Rechnung', tags: ['Refinement'] }),
    session('c', { cwd: 'C:\\rechnung', archived: true, note: 'rabatt' }),
  ]);
  const found = (filter) => {
    const { active, archived } = visibleSessions(state, filter);
    return idsOf([...active, ...archived]);
  };
  assert.deepEqual(found('rechnung'), ['a', 'b', 'c']);
  assert.deepEqual(found('  RABATT   rech '), ['a', 'c']);
  assert.deepEqual(found('refine'), ['b']);
  assert.deepEqual(found('rechnung fehlt'), []);
});

test('a word with # only finds tags by their beginning', () => {
  const state = stateWith([
    session('a', { tags: ['Refinement', 'bdd'] }),
    session('b', { name: 'ref', note: '#ref', tags: ['href'] }),
  ]);
  assert.deepEqual(idsOf(visibleSessions(state, '#ref').active), ['a']);
  assert.deepEqual(idsOf(visibleSessions(state, '#ref #b').active), ['a']);
});

test('a session has the most urgent of its states, and none without a process', () => {
  const all = { busy: ['a'], attention: ['a'], permissions: [permission('a')] };
  const stateOf = (fields) => sessionState(stateWith([session('a')], fields), 'a');
  assert.equal(stateOf(all), null);
  assert.equal(stateOf({ running: ['a'] }), 'running');
  assert.equal(stateOf({ running: ['a'], ...all }), 'permission');
  assert.equal(stateOf({ running: ['a'], ...all, permissions: [] }), 'busy');
  assert.equal(stateOf({ running: ['a'], attention: ['a'] }), 'attention');
});

test('the actions depend on the session', () => {
  const actionsOf = (fields, stateFields) => [...allowedActions(stateWith([session('a', fields)], stateFields), 'a')].sort();
  const always = ['copy-resume', 'note', 'open-folder', 'remove', 'rename', 'set-cwd', 'tags'];
  const withAlways = (...actions) => [...always, ...actions].sort();
  assert.deepEqual(actionsOf({}), withAlways('archive', 'fork', 'restart'));
  assert.deepEqual(actionsOf({}, { running: ['a'] }), withAlways('archive', 'fork', 'restart', 'stop'));
  assert.deepEqual(actionsOf({ archived: true }), withAlways('restore'));
  assert.deepEqual(actionsOf({ link: 'https://a.b', archived: true }), withAlways('open-link', 'restore'));
  assert.deepEqual(
    actionsOf({}, { running: ['b'], outdated: ['b'] }),
    withAlways('archive', 'fork', 'restart', 'restart-outdated'),
  );
});

test('a session that is gone has no actions', () => {
  assert.equal(allowedActions(stateWith([]), 'a').size, 0);
});

test('open permissions come oldest first and only for sessions that still exist', () => {
  const state = stateWith([session('a'), session('b')], {
    permissions: [permission('a', 5), permission('gone', 1), permission('b', 2)],
  });
  assert.deepEqual(idsOf(openPermissions(state)), ['b', 'a']);
});

test('the next waiting session is one with a permission first, then those that are done, in turn', () => {
  const state = stateWith(
    [
      session('done-1', { lastPromptAt: at(3) }),
      session('done-2', { lastPromptAt: at(2) }),
      session('late', { lastPromptAt: at(1) }),
      session('early'),
      session('idle'),
    ],
    {
      running: ['done-1', 'done-2', 'late', 'early', 'idle'],
      attention: ['done-2', 'done-1', 'early'],
      permissions: [permission('late', 9), permission('early', 1)],
    },
  );
  const order = ['early', 'late', 'done-1', 'done-2'];
  assert.equal(nextWaiting(state, 'idle'), 'early');
  assert.equal(nextWaiting(state, null), 'early');
  order.forEach((id, index) => assert.equal(nextWaiting(state, id), order[(index + 1) % order.length]));
});

test('there is no next waiting session if only the selected one waits, or none', () => {
  const state = stateWith([session('a'), session('b')], { running: ['a', 'b'], attention: ['a'] });
  assert.equal(nextWaiting(state, 'a'), null);
  assert.equal(nextWaiting(state, 'b'), 'a');
  assert.equal(nextWaiting(stateWith([session('a')]), 'a'), null);
});

test('a session with a permission is not counted again as new', () => {
  const state = stateWith([session('a'), session('b')], { attention: ['a', 'b'], permissions: [permission('a')] });
  assert.deepEqual(waitingCounts(state), { permissions: 1, attention: 1 });
});

test('the text of the counts names only what there is', () => {
  assert.equal(countText({ permissions: 0, attention: 0 }), '');
  assert.equal(countText({ permissions: 1, attention: 0 }), '1 Freigabe');
  assert.equal(countText({ permissions: 2, attention: 3 }), '2 Freigaben · 3 neu');
});

test('the waiting time is rounded down to minutes and hours', () => {
  const after = (minutes) => waitingTime(0, minutes * 60000);
  assert.deepEqual([0.9, 1, 59.9, 60, 150].map(after), ['gerade eben', '1 min', '59 min', '1 h', '2 h']);
});

test('only a permission of a session that had none is new', () => {
  const before = stateWith([], { permissions: [permission('a', 1)] });
  const after = stateWith([], { permissions: [permission('a', 2), permission('b', 2)] });
  assert.deepEqual(idsOf(newPermissions(before, after)), ['b']);
});

test('events replace the part of the state they belong to', () => {
  const store = { defaultCwd: 'C:\\', sessions: [session('a')] };
  const state = [
    ['list-changed', { store }],
    ['running-changed', { ids: ['a'] }],
    ['busy-changed', { ids: ['b'] }],
    ['attention-changed', { ids: ['c'] }],
    ['permissions-changed', { entries: [permission('d')] }],
    ['outdated-changed', { ids: ['e'] }],
    ['update-tools-progress', { text: '1/4 Claude Code' }],
    ['app-update-changed', { state: 'current', installed: '0.7.0' }],
    ['plugins-changed', { plugins: ['eins'] }],
  ].reduce((current, [event, params]) => applyEvent(current, event, params), emptyState);
  assert.deepEqual(state, {
    store,
    running: ['a'],
    busy: ['b'],
    attention: ['c'],
    permissions: [permission('d')],
    outdated: ['e'],
    updatingTools: true,
    toolsProgress: '1/4 Claude Code',
    appUpdate: { state: 'current', installed: '0.7.0' },
    plugins: ['eins'],
    canRunAsAdmin: false,
    warning: null,
  });
});

test('an update of the tools is over with its end, a second one counts again', () => {
  const running = applyEvent(emptyState, 'update-tools-progress', { text: '4/4 a@m' });
  const ended = applyEvent(running, 'update-tools-ended', { result: { changes: [], failures: [], outdatedCount: 0 } });
  assert.deepEqual(ended, emptyState);
  const second = applyEvent(ended, 'update-tools-progress', { text: '1/4 Claude Code' });
  assert.deepEqual([second.updatingTools, second.toolsProgress], [true, '1/4 Claude Code']);
});

test('an event without a part in the state changes nothing', () => {
  const state = stateWith([session('a')]);
  assert.equal(applyEvent(state, 'pty-data', { id: 'a', data: 'x' }), state);
});

test('once the backend is gone nothing runs any more, the list stays', () => {
  const state = stateWith([session('a')], {
    running: ['a'],
    busy: ['a'],
    attention: ['a'],
    permissions: [permission('a')],
    outdated: ['a'],
    updatingTools: true,
    toolsProgress: '1/4 Claude Code',
    appUpdate: { state: 'downloading', installed: '0.7.0', version: '0.8.0', percent: 5 },
  });
  assert.deepEqual(applyEvent(state, 'close'), stateWith([session('a')]));
});
