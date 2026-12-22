const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createSessions } = require('../backend/sessions');
const { createStore } = require('../backend/store');
const { claudeSetup, until } = require('./claude-setup');

const link = 'https://example.com/issue/ABC-123';

function openSessions(t, title) {
  const setup = claudeSetup(t, { FAKE_CLAUDE_TITLE: title });
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  const sessions = createSessions({ ...setup, store, status: {}, hooks: {}, emit: () => {} });
  setup.cleanUp(() => sessions.stopAll());
  return { ...setup, store, sessions };
}

test('a session keeps its name and note', (t) => {
  const { sessions, store, workDir } = openSessions(t);
  const { name, note, cwd, autoNamed } = store.find(sessions.create({ name: 'Eins', cwd: workDir, note: 'Merke' }));
  assert.deepEqual([name, note, cwd, autoNamed], ['Eins', 'Merke', workDir, undefined]);
});

test('without a name the session is called like its folder until the first prompt', (t) => {
  const { sessions, store, workDir } = openSessions(t);
  const session = store.find(sessions.create({ name: '', cwd: workDir, note: '' }));
  assert.deepEqual([session.name, session.autoNamed, 'note' in session], ['work', true, false]);
});

test('no session is created in a missing folder', (t) => {
  const { sessions, store, dir } = openSessions(t);
  assert.equal(sessions.create({ name: 'Eins', cwd: path.join(dir, 'missing') }), null);
  assert.deepEqual(store.state.sessions, []);
});

test('a link names and tags the session, the title of the page replaces that name', async (t) => {
  const { sessions, store, workDir, log } = openSessions(t, `  Login \n ${'x'.repeat(80)}`);
  const session = store.find(sessions.create({ name: link, cwd: workDir }));
  assert.deepEqual([session.name, session.tags, session.link], ['ABC-123', ['ABC'], link]);
  assert.equal(sessions.hasProcesses(), true);
  await until(() => !sessions.hasProcesses() && session.name !== 'ABC-123');
  assert.equal(session.name, `Login ${'x'.repeat(54)}…`);
  const [{ args, cwd, childSession }] = log('title');
  assert.ok(args[1].endsWith(`Link: ${link}`));
  assert.deepEqual(args.slice(2, 8), ['--model', 'haiku', '--permission-mode', 'plan', '--tools', 'WebFetch']);
  assert.equal(cwd, workDir);
  assert.equal(childSession, undefined);
});

test('the title does not replace a name given in the meantime', async (t) => {
  const { sessions, store, workDir } = openSessions(t, 'Titel');
  const id = sessions.create({ name: link, cwd: workDir });
  store.update(id, { name: 'Meiner' });
  await until(() => !sessions.hasProcesses());
  assert.equal(store.find(id).name, 'Meiner');
});

test('without a title the name from the link stays', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (text) => warnings.push(text));
  const { sessions, store, workDir } = openSessions(t, 'fail');
  const id = sessions.create({ name: link, cwd: workDir });
  await until(() => warnings.length);
  assert.equal(store.find(id).name, 'ABC-123');
  assert.deepEqual(warnings, [`Titel für ${link} nicht bestimmt: kein Zugriff`]);
});

test('stopAll also ends the search for a title', async (t) => {
  const { sessions, workDir, log, alivePids } = openSessions(t, 'hang');
  sessions.create({ name: link, cwd: workDir });
  await until(() => log('title').length);
  assert.equal(alivePids().length, 1);
  await sessions.stopAll();
  assert.deepEqual(alivePids(), []);
  assert.equal(sessions.hasProcesses(), false);
});
