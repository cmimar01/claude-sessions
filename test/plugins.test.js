const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkManifest } = require('../backend/plugins/manifest');
const { createPlugins } = require('../backend/plugins');
const { isAlive } = require('../backend/processes');
const { createStore } = require('../backend/store');
const { claudeSetup, until } = require('./claude-setup');
const { panelOf } = require('./plugin-setup');

const manifest = { api: 1, name: 'Probe' };
const simpleView = 'module.exports = (state, { panel }) => panel({ title: String(state) });';
const backendWith = (body) => `module.exports = ({ app }) => ({ ${body} });`;
const loading = (expression) => backendWith(`load: async (context) => ${expression}`);

const builtIn = {
  manifest: checkManifest('eigen', { ...manifest, name: 'Eigen' }),
  create: () => ({ backend: { load: () => 'da' }, view: (state, { panel }) => panel({ title: state }) }),
};

// The plugins of the user by id, as { manifest, backend, view }.
function openPlugins(t, { found = {}, builtIns = [], state = {}, ...options } = {}) {
  const setup = claudeSetup(t);
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  store.setOptions(state);
  const folder = path.join(setup.dataDir, 'plugins');
  function write(id, { manifest: own = manifest, backend = loading("'da'"), view = simpleView } = {}) {
    const dir = path.join(folder, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), typeof own === 'string' ? own : JSON.stringify(own));
    fs.writeFileSync(path.join(dir, 'backend.js'), backend);
    fs.writeFileSync(path.join(dir, 'view.js'), view);
  }
  Object.entries(found).forEach(([id, plugin]) => write(id, plugin));
  const events = [];
  const output = [];
  const open = () =>
    createPlugins({
      store,
      dataDir: setup.dataDir,
      homeDir: setup.homeDir,
      env: process.env,
      emit: (event, params) => events.push([event, params]),
      log: () => {},
      logOutput: (text) => output.push(text),
      builtIns,
      ...options,
    });
  const plugins = open();
  // Before the folder goes, in which they run.
  setup.cleanUp(plugins.stop);
  const enable = (plugin) => plugins.setEnabled({ plugin, enabled: true });
  const view = (plugin, id = null) => plugins.view({ plugin, id });
  const run = (plugin, action, value = null) => plugins.run({ plugin, id: null, action, value });
  const stateOf = (id) => plugins.list().find((one) => one.id === id);
  return { ...setup, store, plugins, events, output, write, enable, view, run, stateOf, open };
}

test('nothing of a plugin runs before it is switched on', async (t) => {
  const backend = `require('fs').writeFileSync(require('path').join(__dirname, 'ran'), '');\n${loading("'da'")}`;
  const { dataDir, enable, view, stateOf } = openPlugins(t, { found: { eins: { backend } } });
  const ran = () => fs.existsSync(path.join(dataDir, 'plugins', 'eins', 'ran'));
  assert.equal(stateOf('eins').isEnabled, false);
  await assert.rejects(view('eins'), { code: 'plugin', message: /ausgeschaltet/ });
  assert.equal(ran(), false);
  enable('eins');
  assert.equal((await view('eins')).title, 'da');
  assert.ok(ran());
});

test('a plugin gets the session, all sessions and its settings, but nothing else of them', async (t) => {
  const settings = [{ name: 'command', default: 'nvim' }, { name: 'all', type: 'checkbox' }];
  const { store, enable, view, plugins } = openPlugins(t, {
    found: { eins: { manifest: { ...manifest, settings }, backend: loading('JSON.stringify(context)') } },
  });
  const { id } = store.create({ name: 'Eins', cwd: '/work', claudeSessionId: 'geheim' });
  enable('eins');
  const session = { id, name: 'Eins', cwd: '/work', archived: false };
  const contextOf = async (shown) => JSON.parse((await view('eins', shown)).title);
  assert.deepEqual(await contextOf(id), { session, sessions: [session], settings: { command: 'nvim', all: false } });
  plugins.setSetting({ plugin: 'eins', name: 'all', value: true });
  assert.deepEqual((await contextOf(null)).settings, { command: 'nvim', all: true });
  assert.equal((await contextOf(null)).session, null);
  for (const [name, value] of [['all', 'ja'], ['fehlt', 'x']]) {
    assert.throws(() => plugins.setSetting({ plugin: 'eins', name, value }), { code: 'plugin' });
  }
});

test('an action gets its value, its result is checked, and the box is loaded again', async (t) => {
  const backend = backendWith(`
    load: () => 'da',
    actions: {
      open: ({ value }) => ({ message: 'Offen: ' + value.number, openLink: 5, anderes: true }),
      fail: () => { throw new Error('ging nicht'); },
    },`);
  const { enable, run, events } = openPlugins(t, { found: { eins: { backend } } });
  enable('eins');
  events.length = 0;
  assert.deepEqual(await run('eins', 'open', { number: 7 }), {
    message: 'Offen: 7',
    openLink: null,
    openFolder: null,
    openSession: null,
  });
  assert.deepEqual(events, [['plugin-changed', { plugin: 'eins', id: null }]]);
  await assert.rejects(run('eins', 'fail'), { code: 'plugin', message: 'Probe: ging nicht' });
  await assert.rejects(run('eins', 'toString'), { message: /kennt die Aktion «toString» nicht/ });
});

test('an action can start a session', async (t) => {
  const backend = backendWith("load: () => 'da', actions: { start: ({ value }) => ({ newSession: value }) }");
  const created = [];
  const createSession = (wanted) => (wanted.cwd === '/fehlt' ? null : `id-${created.push(wanted)}`);
  const { enable, run } = openPlugins(t, { found: { eins: { backend } }, createSession });
  enable('eins');
  const wanted = { cwd: '/work', name: 'Review', link: 'https://example.com/1', prompt: '/review 1' };
  assert.equal((await run('eins', 'start', { ...wanted, claudeArgs: ['--x'] })).openSession, 'id-1');
  assert.deepEqual(created, [wanted]);
  await assert.rejects(run('eins', 'start', { name: 'x' }), { code: 'plugin', message: /braucht cwd/ });
  await assert.rejects(run('eins', 'start', { cwd: '/fehlt' }), { message: /Ordner nicht gefunden: \/fehlt/ });
  await assert.rejects(run('eins', 'start', { ...wanted, link: 'file:///etc' }), { message: /keinen Link/ });
  assert.equal(created.length, 1);
});

test('an action can open a session that is there', async (t) => {
  const backend = backendWith("load: () => 'da', actions: { open: ({ value }) => ({ openSession: value }) }");
  const { store, enable, run } = openPlugins(t, { found: { eins: { backend } } });
  enable('eins');
  const { id } = store.create({ name: 'Review', cwd: '/work' });
  assert.equal((await run('eins', 'open', id)).openSession, id);
  assert.equal((await run('eins', 'open', 7)).openSession, null);
  store.update(id, { archived: true });
  await assert.rejects(run('eins', 'open', id), { code: 'plugin', message: 'Probe: «Review» ist archiviert.' });
  await assert.rejects(run('eins', 'open', 'weg'), { message: /gibt es nicht mehr/ });
});

test('a plugin that ends only shows that in its box, which starts it again', async (t) => {
  const backend = backendWith(`
    load: () => 'da',
    actions: { crash: () => new Promise(() => setImmediate(() => { throw new TypeError('kaputt'); })) },`);
  const { enable, run, view } = openPlugins(t, { found: { eins: { backend }, zwei: {} } });
  ['eins', 'zwei'].forEach(enable);
  await assert.rejects(run('eins', 'crash'), { message: 'Probe: TypeError: kaputt' });
  const broken = await view('eins');
  assert.deepEqual([broken.title, broken.empty], ['Probe (Fehler)', 'TypeError: kaputt']);
  assert.equal((await view('zwei')).title, 'da');
  await run('eins', broken.buttons[0].action.name);
  assert.equal((await view('eins')).title, 'da');
});

test('what is wrong with the code or the box is told in the box', async (t) => {
  const broken = {
    syntax: { backend: 'module.exports = (' },
    export: { backend: 'module.exports = {};' },
    load: { backend: loading('context.fehlt.name') },
    tree: { view: "module.exports = () => ({ type: 'div' });" },
    key: { view: "module.exports = (_s, c) => c.panel({ buttons: [c.button('Weg', c.action('x'), { key: 'Tab' })] });" },
  };
  const { enable, view } = openPlugins(t, { found: broken });
  Object.keys(broken).forEach(enable);
  const reasons = {
    syntax: /SyntaxError/,
    export: /backend\.js muss eine Funktion exportieren/,
    load: /Cannot read properties of undefined/,
    tree: /muss ein panel sein/,
    key: /Die Taste «Tab»/,
  };
  await Promise.all(Object.entries(reasons).map(async ([id, reason]) => assert.match((await view(id)).empty, reason, id)));
});

test('a plugin that hangs is given up, and ends with the backend', async (t) => {
  const backend = `console.log('pid', process.pid);\n${loading('{ for (;;); }')}`;
  const { enable, view, output, plugins } = openPlugins(t, { found: { eins: { backend } }, viewTimeoutMs: 1500 });
  enable('eins');
  assert.match((await view('eins')).empty, /antwortet nicht/);
  const pid = Number(output.join('').match(/^eins: pid (\d+)/)[1]);
  assert.ok(isAlive(pid));
  plugins.stop();
  await until(() => !isAlive(pid));
});

test('a plugin can ask for a new drawing by itself', async (t) => {
  const backend = `module.exports = ({ app }) => { setTimeout(app.refresh, 50); return { load: () => 'da' }; };`;
  const { enable, events } = openPlugins(t, { found: { eins: { backend } } });
  enable('eins');
  await until(() => events.some(([event, { plugin }]) => event === 'plugin-changed' && plugin === 'eins'));
});

test('a plugin for another version or with a broken manifest is listed with the reason and cannot be switched on', (t) => {
  const { stateOf, enable, plugins } = openPlugins(t, {
    found: {
      alt: { manifest: { api: 2 } },
      kaputt: { manifest: '{' },
      typ: { manifest: { ...manifest, settings: [{ name: 'x', type: 'farbe' }] } },
      'Falscher Name': {},
    },
    state: { plugins: { alt: { enabled: true } } },
  });
  assert.match(stateOf('alt').problem, /Schnittstelle 2, diese Version hat die 1/);
  assert.match(stateOf('kaputt').problem, /kein gültiges JSON/);
  assert.match(stateOf('typ').problem, /unbekannten Typ «farbe»/);
  assert.equal(stateOf('alt').isEnabled, false);
  assert.throws(() => enable('kaputt'), { code: 'plugin' });
  assert.equal(plugins.list().length, 3);
});

test('scanning finds new plugins and drops removed ones, also running ones', async (t) => {
  const { plugins, write, enable, view, dataDir, events } = openPlugins(t);
  assert.deepEqual(plugins.scan(), { folder: path.join(dataDir, 'plugins') });
  write('neu');
  plugins.scan();
  assert.deepEqual(events.at(-1), ['plugins-changed', { plugins: plugins.list() }]);
  enable('neu');
  await view('neu');
  // Its folder can be deleted although it runs.
  fs.rmSync(path.join(dataDir, 'plugins', 'neu'), { recursive: true });
  plugins.scan();
  assert.deepEqual(plugins.list(), []);
  await assert.rejects(view('neu'), { message: /gibt es nicht mehr/ });
});

test('one that comes with the app is on and closed at first, and cannot be replaced', async (t) => {
  const { view, stateOf, plugins, open } = openPlugins(t, { builtIns: [builtIn], found: { eigen: {}, eins: {} } });
  assert.deepEqual([stateOf('eigen').name, stateOf('eigen').isEnabled], ['Eigen', true]);
  assert.deepEqual([stateOf('eigen').isOpen, stateOf('eins').isOpen], [{ gui: false, tui: false }, { gui: true, tui: true }]);
  assert.equal((await view('eigen')).title, 'da');
  plugins.setOpen({ plugin: 'eigen', ui: 'tui', open: true });
  plugins.setEnabled({ plugin: 'eigen', enabled: false });
  const [again] = open().list();
  assert.deepEqual([again.isEnabled, again.isOpen], [false, { gui: false, tui: true }], 'it is kept');
});

test('what was chosen for the history of the skills before there were plugins is taken over', (t) => {
  const state = { skillHistoryShown: { gui: true }, skillHistoryWidth: 400 };
  const { store } = openPlugins(t, { state });
  assert.deepEqual(store.state.plugins, { 'skill-history': { open: { gui: true, tui: false } } });
  assert.equal(store.state.pluginWidth, 400);
  assert.equal('skillHistoryShown' in store.state || 'skillHistoryWidth' in store.state, false);
});

test('only plugins that want it are told what claude has done', (t) => {
  const eager = { ...builtIn, manifest: { ...builtIn.manifest, id: 'eifrig', refreshAfterTools: true } };
  const { plugins, events } = openPlugins(t, { builtIns: [builtIn, eager] });
  plugins.noteProgress('a');
  assert.deepEqual(events, [['plugin-changed', { plugin: 'eifrig', id: 'a' }]]);
});

test('the example in the docs works', async (t) => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'docs', 'plugins.md'), 'utf8');
  const blockOf = (start) => [...text.matchAll(/```(?:json|js)\r?\n([^]*?)```/g)].map(([, code]) => code).find((code) => code.startsWith(start));
  const todo = { manifest: blockOf('{'), backend: blockOf('const fs'), view: blockOf('module.exports = (state') };
  const { store, workDir, enable, view, plugins } = openPlugins(t, { found: { todo } });
  const file = path.join(workDir, 'TODO.md');
  fs.writeFileSync(file, '# Todo\n- [ ] Eins\n- [ ] Zwei\n');
  const { id } = store.create({ name: 'Eins', cwd: workDir });
  enable('todo');
  const { title, rows } = await view('todo', id);
  assert.deepEqual([title, rows.map((row) => row.title)], ['Todo (2)', ['Eins', 'Zwei']]);
  const { name, value } = rows[0].buttons[0].action;
  assert.equal((await plugins.run({ plugin: 'todo', id, action: name, value })).message, 'Erledigt');
  assert.equal(fs.readFileSync(file, 'utf8'), '# Todo\n- [x] Eins\n- [ ] Zwei\n');
  assert.equal((await view('todo', id)).title, 'Todo (1)');
  assert.equal(await view('todo'), null);
});

test('a panel is brought into one form', () => {
  const panel = panelOf((c) =>
    c.panel({ title: 'Eins' }, [
      c.row({ id: 1, title: 'a' }, null, false, c.pill('x', 'grell'), c.expandable('mehr')),
      [c.row({ id: 1, title: 'x'.repeat(30000) })],
    ]),
  );
  assert.deepEqual(panel.rows.map(({ id }) => id), ['1', '1:1'], 'no id twice');
  assert.deepEqual([panel.rows[0].parts, panel.rows[0].expandable], [[{ type: 'pill', text: 'x', tone: 'muted' }], 'mehr']);
  assert.equal(panel.rows[1].title.length, 20001);
  assert.equal(panelOf(() => null), null);
  assert.throws(() => panelOf((c) => c.panel({}, c.row({ title: 'a' }, c.time('gestern')))), { code: 'plugin' });
});

test('of too many rows a history keeps the latest, any other box the first', () => {
  const rowsWith = (props) => panelOf((c) => c.panel(props, Array.from({ length: 1001 }, (_, id) => c.row({ id })))).rows;
  assert.equal(rowsWith({ followEnd: true })[0].id, '1');
  assert.equal(rowsWith({})[0].id, '0');
});
