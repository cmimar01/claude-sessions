const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMethods } = require('../backend/methods');
const { createStatus } = require('../backend/status');
const { createStore } = require('../backend/store');
const { claudeSetup } = require('./claude-setup');

const methodNames = [
  'list', 'permissions', 'set-default-cwd', 'set-bypass-permissions', 'set-soft-terminal', 'create', 'rename',
  'set-note', 'set-tags', 'attach', 'mark-waiting', 'write', 'paste-image', 'resize', 'view', 'stop', 'restart',
  'remove', 'set-archived', 'set-cwd', 'fork', 'list-dir', 'shutdown',
];

// Real store and status; what the methods ask of the sessions is recorded.
function openMethods(t) {
  const setup = claudeSetup(t);
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  const status = createStatus({ emit: () => {}, isRunning: () => true, onWorkingChange: () => {} });
  const calls = [];
  const sessions = new Proxy(
    { runningIds: () => ['running'] },
    { get: (own, name) => own[name] ?? ((params) => (calls.push([name, params]), `result of ${name}`)) },
  );
  const methods = createMethods({ store, status, sessions, shutdown: () => calls.push(['shutdown']) });
  return { ...setup, store, status, methods, calls };
}

test('the methods have the names of the protocol', (t) => {
  assert.deepEqual(Object.keys(openMethods(t).methods), methodNames);
});

test('list returns the whole state', (t) => {
  const { methods, store, status } = openMethods(t);
  status.setBusy('a', true);
  status.setBusy('b', true);
  status.setBusy('b', false);
  status.setPermission('b', 'Bash', 'ls');
  const { permissions } = status.snapshot();
  assert.deepEqual(methods.list(), {
    store: store.state,
    running: ['running'],
    busy: ['a'],
    attention: ['b'],
    permissions,
    warning: null,
  });
  assert.deepEqual(methods.permissions(), permissions);
});

test('settings are saved', (t) => {
  const { methods, store } = openMethods(t);
  methods['set-default-cwd']({ cwd: '/work' });
  methods['set-bypass-permissions']({ enabled: true });
  methods['set-soft-terminal']({ enabled: false });
  assert.deepEqual(store.state, { defaultCwd: '/work', sessions: [], bypassPermissions: true, softTerminal: false });
});

test('a renamed session is no longer named automatically', (t) => {
  const { methods, store } = openMethods(t);
  const session = store.create({ name: 'work', autoNamed: true });
  methods.rename({ id: session.id, name: 'Meiner' });
  assert.deepEqual([session.name, session.autoNamed], ['Meiner', false]);
});

test('an empty note removes the note', (t) => {
  const { methods, store } = openMethods(t);
  const session = store.create({ name: 'Eins' });
  methods['set-note']({ id: session.id, note: 'Merke' });
  assert.equal(session.note, 'Merke');
  methods['set-note']({ id: session.id, note: '' });
  assert.equal('note' in session, false);
});

test('tags are split, lose their # and are unique regardless of case', (t) => {
  const { methods, store } = openMethods(t);
  const session = store.create({ name: 'Eins' });
  methods['set-tags']({ id: session.id, text: ' #refinement, bdd  ##x BDD # ' });
  assert.deepEqual(session.tags, ['refinement', 'BDD', 'x']);
});

test('mark-waiting ends work and permission, view clears the mark', (t) => {
  const { methods, status } = openMethods(t);
  status.setBusy('a', true);
  status.setPermission('a', 'Bash', 'ls');
  methods['mark-waiting']({ id: 'a' });
  assert.deepEqual(status.snapshot(), { busy: [], attention: ['a'], permissions: [] });
  methods.view({ id: 'a', focused: true });
  assert.deepEqual(status.snapshot().attention, []);
});

test('session methods pass their params on and return the result', (t) => {
  const { methods, calls } = openMethods(t);
  const names = { 'set-archived': 'archive', 'set-cwd': 'setCwd' };
  for (const name of ['create', 'attach', 'write', 'resize', 'stop', 'restart', 'remove', 'set-archived', 'set-cwd', 'fork']) {
    const params = { id: name };
    const called = names[name] ?? name;
    assert.equal(methods[name](params), `result of ${called}`);
    assert.deepEqual(calls.pop(), [called, params]);
  }
});

test('paste-image presses the key with which claude reads the clipboard', (t) => {
  const { methods, calls } = openMethods(t);
  methods['paste-image']({ id: 'a' });
  const data = process.platform === 'win32' ? '\x1bv' : '\x16';
  assert.deepEqual(calls, [['write', { id: 'a', data }]]);
});

test('shutdown ends the backend after the sessions', async (t) => {
  const { methods, calls } = openMethods(t);
  await methods.shutdown();
  assert.deepEqual(calls.map(([name]) => name), ['stopAll', 'shutdown']);
});

test('list-dir returns the names of the sub-folders, also linked ones', async (t) => {
  const { methods, dir, workDir } = openMethods(t);
  ['b', 'a', '.git'].forEach((name) => fs.mkdirSync(path.join(workDir, name)));
  fs.writeFileSync(path.join(workDir, 'file.txt'), '');
  fs.symlinkSync(dir, path.join(workDir, 'linked'), 'junction');
  fs.symlinkSync(path.join(dir, 'missing'), path.join(workDir, 'dangling'), 'junction');
  assert.deepEqual(await methods['list-dir']({ path: workDir }), ['.git', 'a', 'b', 'linked']);
});

test('list-dir returns nothing for what is no readable folder', async (t) => {
  const { methods, workDir } = openMethods(t);
  fs.writeFileSync(path.join(workDir, 'file.txt'), '');
  for (const unreadable of [path.join(workDir, 'missing'), path.join(workDir, 'file.txt'), '.', '', undefined]) {
    assert.deepEqual(await methods['list-dir']({ path: unreadable }), []);
  }
});
