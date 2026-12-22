const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSessions } = require('../backend/sessions');
const { createStore } = require('../backend/store');
const { claudeSetup, until } = require('./claude-setup');

const link = 'https://example.com/issue/ABC-123';

function openSessions(t, title) {
  const setup = claudeSetup(t, { FAKE_CLAUDE_TITLE: title });
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  const lines = [];
  const log = (line) => lines.push(line);
  const sessions = createSessions({ ...setup, store, status: {}, hooks: {}, emit: () => {}, log });
  setup.cleanUp(() => sessions.stopAll());
  return { ...setup, store, sessions, lines };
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
  const { sessions, store, workDir, claudeLog } = openSessions(t, `  Login \n ${'x'.repeat(80)}`);
  const session = store.find(sessions.create({ name: link, cwd: workDir }));
  assert.deepEqual([session.name, session.tags, session.link], ['ABC-123', ['ABC'], link]);
  assert.equal(sessions.hasProcesses(), true);
  await until(() => !sessions.hasProcesses() && session.name !== 'ABC-123');
  assert.equal(session.name, `Login ${'x'.repeat(54)}…`);
  const [{ args, cwd, childSession }] = claudeLog('title');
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
  const { sessions, store, workDir, lines } = openSessions(t, 'fail');
  const id = sessions.create({ name: link, cwd: workDir });
  await until(() => lines.length);
  assert.equal(store.find(id).name, 'ABC-123');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith(`Titel für Eintrag ${id} nicht bestimmt: 1`));
  assert.equal(lines[0].includes(link), false, 'a link can contain a token');
});

test('a folder in which Windows can start nothing does not end the backend', async (t) => {
  const { sessions, dir, lines } = openSessions(t, 'Titel');
  const cwd = path.join(dir, 'x'.repeat(100), 'y'.repeat(100), 'z'.repeat(100));
  fs.mkdirSync(cwd, { recursive: true });
  sessions.create({ name: link, cwd });
  await until(() => !sessions.hasProcesses());
  assert.equal(lines.length, process.platform === 'win32' ? 1 : 0);
});

test('stopAll also ends the search for a title', async (t) => {
  const { sessions, workDir, claudeLog, alivePids, runningClaudes } = openSessions(t, 'hang');
  sessions.create({ name: link, cwd: workDir });
  await until(() => claudeLog('title').length);
  assert.equal(alivePids().length, 1);
  await sessions.stopAll();
  assert.deepEqual(await runningClaudes(), []);
  assert.equal(sessions.hasProcesses(), false);
});
