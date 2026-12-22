const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../backend/store');

const homeDir = path.resolve('/home/me');

function openStore(t, content) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'sessions.json');
  if (content !== undefined) fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  const changes = [];
  const store = createStore({ dataDir, homeDir, onChange: (state) => changes.push(structuredClone(state)) });
  return { store, changes, dataDir, file, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('without a file the list is empty and nothing is written yet', (t) => {
  const { store, file } = openStore(t);
  assert.deepEqual(store.state, { defaultCwd: homeDir, sessions: [] });
  assert.equal(store.warning, null);
  assert.equal(fs.existsSync(file), false);
});

test('a created session is saved, reported and found', (t) => {
  const { store, changes, dataDir, saved } = openStore(t);
  const session = store.create({ name: 'Eins', cwd: '/work' });
  assert.equal(session.claudeSessionId, session.id);
  assert.equal(session.archived, false);
  assert.ok(Date.now() - Date.parse(session.createdAt) < 60000);
  assert.equal(store.find(session.id), session);
  assert.equal(store.find('other'), undefined);
  assert.deepEqual(saved().sessions, [session]);
  assert.deepEqual(changes, [saved()]);
  assert.deepEqual(fs.readdirSync(dataDir), ['sessions.json']);
});

test('update changes the session in place, undefined deletes the field', (t) => {
  const { store, changes, saved } = openStore(t);
  const session = store.create({ name: 'Eins', note: 'weg' });
  store.update(session.id, { name: 'Zwei', note: undefined });
  assert.equal(store.find(session.id), session);
  assert.equal(session.name, 'Zwei');
  assert.equal('note' in session, false);
  assert.deepEqual(saved().sessions, [session]);
  assert.equal(changes.length, 2);
});

test('changing an unknown session fails and saves nothing', (t) => {
  const { store, changes } = openStore(t);
  assert.throws(() => store.update('gone', { name: 'x' }), { code: 'unknown-session' });
  assert.throws(() => store.get('gone'), { code: 'unknown-session', message: 'Session nicht gefunden.' });
  assert.deepEqual(changes, []);
});

test('several sessions are removed with one save', (t) => {
  const { store, changes, saved } = openStore(t);
  const [first, second, third] = ['Eins', 'Zwei', 'Drei'].map((name) => store.create({ name }));
  changes.length = 0;
  store.remove(first.id, third.id);
  assert.deepEqual(saved().sessions, [second]);
  assert.equal(changes.length, 1);
});

test('remove deletes only that session', (t) => {
  const { store, changes, saved } = openStore(t);
  const [first, second] = [store.create({ name: 'Eins' }), store.create({ name: 'Zwei' })];
  store.remove(first.id);
  assert.deepEqual(saved().sessions, [second]);
  assert.deepEqual(changes.at(-1).sessions, [second]);
});

test('options are saved next to the sessions', (t) => {
  const { store, changes, saved } = openStore(t);
  store.setOptions({ defaultCwd: '/other', bypassPermissions: true });
  assert.deepEqual(saved(), { defaultCwd: '/other', sessions: [], bypassPermissions: true });
  assert.equal(changes.length, 1);
});

test('unknown fields survive a save', (t) => {
  const { store, saved } = openStore(t, {
    defaultCwd: '/work',
    future: { a: 1 },
    sessions: [{ id: 'a', claudeSessionId: 'b', name: 'Eins', later: [1, 2] }],
  });
  store.update('a', { name: 'Zwei' });
  assert.deepEqual(saved(), {
    defaultCwd: '/work',
    future: { a: 1 },
    sessions: [{ id: 'a', claudeSessionId: 'b', name: 'Zwei', later: [1, 2] }],
  });
});

test('a session from before claudeSessionId gets its own id as such', (t) => {
  const { store } = openStore(t, { sessions: [{ id: 'a', name: 'Eins' }] });
  assert.equal(store.find('a').claudeSessionId, 'a');
});

for (const content of ['', '{"sessions": [', 'null', '[]', '{"sessions": {}}', '{"sessions": [null]}']) {
  test(`an unreadable file (${content || 'empty'}) is moved aside and reported`, (t) => {
    const { store, dataDir, file } = openStore(t, content);
    assert.deepEqual(store.state, { defaultCwd: homeDir, sessions: [] });
    assert.equal(fs.existsSync(file), false);
    const [aside] = fs.readdirSync(dataDir);
    assert.match(aside, /^sessions\.json\.corrupt-\d{4}-\d\d-\d\dT[\d-]+Z$/);
    assert.equal(fs.readFileSync(path.join(dataDir, aside), 'utf8'), content);
    assert.ok(store.warning.includes(path.join(dataDir, aside)));
    store.create({ name: 'Neu' });
    assert.deepEqual(fs.readdirSync(dataDir).sort(), ['sessions.json', aside]);
  });
}

test('a save that fails leaves the old file and no temp file', (t) => {
  const { store, dataDir, saved } = openStore(t);
  store.create({ name: 'Eins' });
  t.mock.method(fs, 'renameSync', () => {
    throw new Error('Platte voll');
  });
  assert.throws(() => store.setOptions({ defaultCwd: '/other' }), /Platte voll/);
  assert.equal(saved().defaultCwd, homeDir);
  assert.deepEqual(fs.readdirSync(dataDir), ['sessions.json']);
});
