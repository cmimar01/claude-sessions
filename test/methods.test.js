const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMethods } = require('../backend/methods');
const { createStatus } = require('../backend/status');
const { createStore } = require('../backend/store');
const { claudeSetup } = require('./claude-setup');

// Valid params of every method that has any. Leaving one out or giving it another type has to be refused.
const validParams = {
  'set-default-cwd': { cwd: '/work' },
  'set-bypass-permissions': { enabled: true },
  'set-run-as-admin': { enabled: true },
  'set-soft-terminal': { enabled: true },
  create: { cwd: '/work' },
  rename: { id: '', name: 'Eins' },
  'set-note': { id: '', note: '' },
  'set-tags': { id: '', text: '' },
  attach: { id: '', cols: 80, rows: 24 },
  'mark-waiting': { id: '' },
  write: { id: '', data: 'x' },
  'paste-image': { id: '' },
  resize: { id: '', cols: 80, rows: 24 },
  view: { id: '', focused: true },
  stop: { id: '' },
  restart: { id: '' },
  remove: { id: '' },
  'set-archived': { id: '', archived: true },
  'set-cwd': { id: '', cwd: '/work' },
  fork: { id: '' },
  'resume-command': { id: '' },
  'prompt-history': { id: '' },
  'pasted-image': { id: '', number: 1 },
  'plugin-view': { plugin: 'eins', id: '' },
  'plugin-action': { plugin: 'eins', id: '', action: 'open', value: null },
  'set-plugin-enabled': { plugin: 'eins', enabled: true },
  'set-plugin-open': { plugin: 'eins', ui: 'tui', open: true },
  'set-plugin-setting': { plugin: 'eins', name: 'command', value: '' },
  'set-plugin-width': { width: 300 },
  'find-file': { id: '', candidates: ['main.js'] },
  'launch-plan': { id: '', text: 'claude' },
  launch: { id: '', plan: {} },
  'start-session': { cwd: '/work' },
  'send-message': { id: '', text: 'x' },
  'list-dir': { path: '/work' },
  'install-app-update': { pids: [1], restart: true, endSessions: false },
};
const withoutParams = ['scan-plugins', 'list', 'permissions', 'restart-outdated', 'update-tools', 'check-app-update', 'shutdown'];
const wrongValues = {
  candidates: [undefined, 5.5, {}, 'x', ['x', 5]],
  plan: [undefined, 5.5, null, 'x', ['x']],
  number: [undefined, 5.5, {}, '1', 0],
  pids: [undefined, 5.5, {}, 'x', ['1'], [0], [-1], Array(11).fill(1)],
  width: [undefined, 300.5, '300', 159, 1201],
  value: [undefined],
};

const methodNames = [
  'list', 'permissions', 'set-default-cwd', 'set-bypass-permissions', 'set-run-as-admin', 'set-soft-terminal', 'create', 'rename',
  'set-note', 'set-tags', 'attach', 'mark-waiting', 'write', 'paste-image', 'resize', 'view', 'stop', 'restart',
  'remove', 'set-archived', 'set-cwd', 'fork', 'resume-command', 'restart-outdated', 'update-tools',
  'prompt-history', 'pasted-image', 'find-file', 'plugin-view', 'plugin-action', 'set-plugin-enabled',
  'set-plugin-open', 'set-plugin-setting', 'set-plugin-width', 'scan-plugins', 'launch-plan', 'launch', 'start-session', 'send-message',
  'list-dir', 'check-app-update', 'install-app-update', 'shutdown',
];

// Real store and status; what the methods ask of the sessions is recorded.
function openMethods(t, { isUpdating = false, running = ['running'], appUpdate } = {}) {
  const setup = claudeSetup(t);
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  const status = createStatus({ emit: () => {}, isRunning: () => true, onWorkingChange: () => {} });
  const calls = [];
  const recorder = (own = {}) =>
    new Proxy(own, {
      get: (_own, name) => own[name] ?? ((params) => (calls.push([name, params]), `result of ${name}`)),
    });
  const methods = createMethods({
    store,
    status,
    sessions: recorder({ runningIds: () => running }),
    startupContext: { outdatedIds: () => ['outdated'] },
    outdatedRestart: recorder(),
    toolsUpdate: recorder({ isRunning: () => isUpdating }),
    transcripts: recorder(),
    plugins: recorder({ list: () => 'the plugins' }),
    launches: recorder(),
    appUpdate: appUpdate ?? recorder({ state: () => 'the update', warning: () => null }),
    canRunAsAdmin: true,
    shutdown: () => calls.push(['shutdown']),
  });
  const session = store.create({ name: 'work', cwd: setup.workDir, archived: false });
  return { ...setup, store, status, methods, calls, session };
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
    outdated: ['outdated'],
    updatingTools: false,
    canRunAsAdmin: true,
    appUpdate: 'the update',
    plugins: 'the plugins',
    warning: null,
  });
  assert.deepEqual(methods.permissions(), permissions);
});

test('list tells why the last update of the app failed', (t) => {
  const appUpdate = { state: () => null, warning: () => 'Update.' };
  assert.equal(openMethods(t, { appUpdate }).methods.list().warning, 'Update.');
});

test('settings are saved', (t) => {
  const { methods, store } = openMethods(t);
  methods['set-default-cwd']({ cwd: '/work' });
  methods['set-bypass-permissions']({ enabled: true });
  methods['set-run-as-admin']({ enabled: true });
  methods['set-soft-terminal']({ enabled: false });
  const { defaultCwd, bypassPermissions, runAsAdmin, softTerminal } = store.state;
  assert.deepEqual([defaultCwd, bypassPermissions, runAsAdmin, softTerminal], ['/work', true, true, false]);
});

test('the plugins are only opened for a UI that there is, and may be asked without a session', (t) => {
  const { methods, calls, store } = openMethods(t);
  assert.throws(() => methods['set-plugin-open']({ plugin: 'eins', ui: 'web', open: true }), { code: 'bad-params' });
  methods['plugin-view']({ plugin: 'eins', id: null });
  assert.deepEqual(calls, [['view', { plugin: 'eins', id: null }]]);
  methods['set-plugin-width']({ width: 300 });
  assert.equal(store.state.pluginWidth, 300);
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
  const { methods, status, session } = openMethods(t);
  const { id } = session;
  status.setBusy(id, true);
  status.setPermission(id, 'Bash', 'ls');
  methods['mark-waiting']({ id });
  assert.deepEqual(status.snapshot(), { busy: [], attention: [id], permissions: [] });
  methods.view({ id: null, focused: true });
  assert.deepEqual(status.snapshot().attention, [id]);
  methods.view({ id, focused: true });
  assert.deepEqual(status.snapshot().attention, []);
});

test('session methods pass their params on and return the result', (t) => {
  const { methods, calls, session } = openMethods(t);
  const names = {
    'set-archived': 'archive',
    'set-cwd': 'setCwd',
    'restart-outdated': 'restartAll',
    'update-tools': 'update',
    'prompt-history': 'promptHistory',
    'pasted-image': 'pastedImage',
    'find-file': 'findFile',
    'plugin-view': 'view',
    'plugin-action': 'run',
    'set-plugin-enabled': 'setEnabled',
    'set-plugin-open': 'setOpen',
    'set-plugin-setting': 'setSetting',
    'scan-plugins': 'scan',
    'launch-plan': 'plan',
  };
  const sameName = ['create', 'attach', 'write', 'resize', 'stop', 'restart', 'remove', 'fork', 'launch'];
  for (const name of [...sameName, ...Object.keys(names)]) {
    const params = { ...Object.assign({}, ...Object.values(validParams)), id: session.id };
    const called = names[name] ?? name;
    assert.equal(methods[name](params), `result of ${called}`);
    assert.deepEqual(calls.pop(), [called, params]);
  }
});

test('resume-command returns the command of the session', (t) => {
  const { methods, session } = openMethods(t);
  assert.match(methods['resume-command']({ id: session.id }), new RegExp(`claude --resume ${session.claudeSessionId}$`));
});

test('paste-image presses the key with which claude reads the clipboard', (t) => {
  const { methods, calls, session } = openMethods(t);
  methods['paste-image']({ id: session.id });
  const data = process.platform === 'win32' ? '\x1bv' : '\x16';
  assert.deepEqual(calls, [['write', { id: session.id, data }]]);
});

test('shutdown ends the backend after the sessions', async (t) => {
  const { methods, calls } = openMethods(t);
  await methods.shutdown();
  assert.deepEqual(calls.map(([name]) => name), ['stop', 'stopAll', 'shutdown']);
});

test('shutdown is refused during an update of the tools and ends nothing', async (t) => {
  const { methods, calls } = openMethods(t, { isUpdating: true });
  assert.equal(methods.list().updatingTools, true);
  await assert.rejects(methods.shutdown(), {
    code: 'update-running',
    message: 'Claude Code und Plugins werden gerade aktualisiert. Bitte warte, bis das fertig ist.',
  });
  assert.deepEqual(calls, []);
});

// Takes the place of the real update and tells what it may do.
function openInstall(t, options, params) {
  const asked = {};
  const appUpdate = { state: () => null, install: async (given) => void Object.assign(asked, given) };
  const opened = openMethods(t, { ...options, appUpdate });
  opened.methods['install-app-update']({ pids: [7], restart: true, endSessions: false, ...params });
  return { ...opened, asked };
}

test('an update of the app may end nothing that runs without consent, and never an update of the tools', (t) => {
  const idle = openInstall(t, { running: [] });
  assert.deepEqual([idle.asked.pids, idle.asked.restart], [[7], true]);
  assert.doesNotThrow(idle.asked.check);
  assert.throws(openInstall(t).asked.check, { code: 'sessions-running' });
  assert.doesNotThrow(openInstall(t, {}, { endSessions: true }).asked.check);
  const updating = openInstall(t, { running: [], isUpdating: true }, { endSessions: true });
  assert.throws(updating.asked.check, { code: 'update-running' });
});

test('an update of the app ends sessions and backend like a shutdown', async (t) => {
  const { asked, calls } = openInstall(t);
  await asked.end();
  assert.deepEqual(calls.map(([name]) => name), ['stop', 'stopAll', 'shutdown']);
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
  for (const unreadable of [path.join(workDir, 'missing'), path.join(workDir, 'file.txt'), '.', '']) {
    assert.deepEqual(await methods['list-dir']({ path: unreadable }), []);
  }
});

test('missing params and params of another type are refused and change nothing', (t) => {
  const { methods, store, calls, session } = openMethods(t);
  assert.deepEqual([...Object.keys(validParams), ...withoutParams].sort(), [...methodNames].sort());
  const before = structuredClone(store.state);
  for (const [name, params] of Object.entries(validParams)) {
    const valid = 'id' in params ? { ...params, id: session.id } : params;
    for (const key of Object.keys(valid)) {
      for (const wrong of wrongValues[key] ?? [undefined, 5.5, {}, ['x']]) {
        assert.throws(() => methods[name]({ ...valid, [key]: wrong }), { code: 'bad-params' }, `${name} ${key} ${wrong}`);
      }
    }
  }
  assert.deepEqual(store.state, before);
  assert.deepEqual(calls, []);
});

test('sizes that no terminal can have are refused', (t) => {
  const { methods, session } = openMethods(t);
  for (const name of ['attach', 'resize']) {
    for (const wrong of [0, -1, 80.5, 2001, NaN, Infinity, '80', null]) {
      assert.throws(() => methods[name]({ id: session.id, cols: wrong, rows: 24 }), { code: 'bad-params' });
      assert.throws(() => methods[name]({ id: session.id, cols: 80, rows: wrong }), { code: 'bad-params' });
    }
    assert.throws(() => methods[name]({ id: session.id, cols: 80, rows: 1001 }), { code: 'bad-params' });
    methods[name]({ id: session.id, cols: 2000, rows: 1000 });
    methods[name]({ id: session.id, cols: 1, rows: 1 });
  }
});

test('create takes name and note only as text, but both may be missing', (t) => {
  const { methods } = openMethods(t);
  for (const key of ['name', 'note']) {
    assert.throws(() => methods.create({ cwd: '/work', [key]: 5 }), { code: 'bad-params' });
  }
  assert.equal(methods.create({ cwd: '/work' }), 'result of create');
});

test('every method that takes a session refuses an unknown one', (t) => {
  const { methods, calls } = openMethods(t);
  for (const [name, params] of Object.entries(validParams).filter(([, { id }]) => id !== undefined)) {
    assert.throws(() => methods[name]({ ...params, id: 'gone' }), { code: 'unknown-session' }, name);
  }
  assert.deepEqual(calls, []);
});

test('what a program wants to start or send is checked, also what it may leave out', (t) => {
  const { methods, calls, session } = openMethods(t);
  const wrong = [{ link: 'file:///x' }, { link: 5 }, { tags: 'x' }, { prompt: 5 }, { name: 5 }];
  wrong.forEach((params) => assert.throws(() => methods['start-session']({ cwd: '/work', ...params }), { code: 'bad-params' }));
  for (const params of [{ text: ' \n' }, { text: 'x', isInputEmpty: 'ja' }]) {
    assert.throws(() => methods['send-message']({ id: session.id, ...params }), { code: 'bad-params' });
  }
  methods['start-session']({ cwd: '/work', tags: ['#A-1', 'a-1'] });
  assert.deepEqual(calls, [['startNew', { cwd: '/work', tags: ['a-1'] }]]);
});
