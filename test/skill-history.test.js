const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSkillHistory } = require('../backend/skill-history');
const { createStore } = require('../backend/store');
const { createTranscripts } = require('../backend/transcripts');
const { claudeSetup } = require('./claude-setup');
const { builtIn, called, instructions, prompted, requestBlob, resultOf, said, typed, used } = require('./skill-entries');

const at = (minute) => new Date(Date.UTC(2026, 11, 22, 9, minute)).toISOString();
const linesOf = (entries) =>
  entries.map((entry) => `${typeof entry === 'string' ? entry : JSON.stringify(entry)}\n`).join('');

function openHistory(t, fields = {}, now = Date.now) {
  const setup = claudeSetup(t);
  const { homeDir, projectsDir } = setup;
  const store = createStore({ dataDir: setup.dataDir, homeDir, onChange: () => {} });
  const events = [];
  const lines = [];
  const log = (line) => lines.push(line);
  const transcripts = createTranscripts({ store, sessions: {}, homeDir, imageDir: setup.imageDir, env: {}, log });
  const history = createSkillHistory({
    store,
    transcripts,
    now,
    emit: (event, params) => events.push([event, params]),
  });
  const { id } = store.create({ name: 'Eins', claudeSessionId: 'c1', createdAt: at(0), ...fields });
  const fileOf = (name, project = 'project') => path.join(projectsDir, project, `${name}.jsonl`);

  function append(name, ...entries) {
    fs.mkdirSync(path.dirname(fileOf(name)), { recursive: true });
    fs.appendFileSync(fileOf(name), linesOf(entries));
  }

  const names = async () => (await history.list({ id })).map(({ skill }) => skill);
  return { ...setup, store, history, events, lines, id, fileOf, append, names, list: () => history.list({ id }) };
}

test('skills typed by the user and called by claude come oldest first', async (t) => {
  const { append, list } = openHistory(t);
  const brainstorming = called(at(5), 'demo:brainstorming', 'Login ohne SSO\nund mit');
  append(
    'c1',
    typed(at(1), 'demo:review', 'ABC-1\nmit <b>Tags</b>'),
    instructions(at(1), 'review'),
    said(at(2), 'Ich sehe es mir an.'),
    used(at(3), 'Bash', { command: 'echo "Skill" <command-message>' }),
    brainstorming,
    resultOf(brainstorming),
    instructions(at(5), 'brainstorming'),
    requestBlob(brainstorming),
    called(at(4), 'plan'),
  );
  assert.deepEqual(await list(), [
    { at: at(1), skill: 'demo:review', args: 'ABC-1\nmit <b>Tags</b>', by: 'user' },
    { at: at(4), skill: 'plan', args: '', by: 'claude' },
    { at: at(5), skill: 'demo:brainstorming', args: 'Login ohne SSO\nund mit', by: 'claude' },
  ]);
});

test('built-in commands, prompts that only name a skill, and those of subagents do not count', async (t) => {
  const { append, list } = openHistory(t);
  append(
    'c1',
    builtIn(at(1), 'login'),
    prompted(at(2), 'Was macht <command-message>review</command-message><command-name>/review</command-name>?'),
    { ...called(at(3), 'von-subagent'), isSidechain: true },
    { ...typed(at(4), 'von-subagent'), isSidechain: true },
    { ...typed(at(5), 'nicht-getippt'), isMeta: true },
    typed(at(6), 'review'),
  );
  assert.deepEqual(await list(), [{ at: at(6), skill: 'review', args: '', by: 'user' }]);
});

test('a prompt in blocks counts as well', async (t) => {
  const { append, list } = openHistory(t);
  const { message, ...entry } = typed(at(1), 'review', 'Bild');
  append('c1', { ...entry, message: { ...message, content: [{ type: 'text', text: message.content }, { type: 'image' }] } });
  assert.deepEqual(await list(), [{ at: at(1), skill: 'review', args: 'Bild', by: 'user' }]);
});

test('unreadable lines and unknown shapes are skipped', async (t) => {
  const { append, names, lines } = openHistory(t);
  const shapes = [
    { type: 'assistant', timestamp: at(1) },
    { type: 'assistant', timestamp: at(1), message: { content: 'Skill' } },
    { type: 'assistant', timestamp: at(1), message: { content: [null, { type: 'tool_use', name: 'Skill' }] } },
    used(at(1), 'Skill', { skill: 5 }),
    used(at(1), 'Skill', { skill: '' }),
    { ...called(at(1), 'ohne-zeit'), timestamp: undefined },
    { ...called(at(1), 'falsche-zeit'), timestamp: 'gestern' },
    prompted(at(1), '<command-message>halb</command-message>'),
    prompted(at(1), '<command-message></command-message><command-name>/</command-name>'),
    { ...prompted(at(1), null) },
  ];
  append('c1', '{"type":"assistant","name":"Skill"', '"Skill"', 'null', '', ...shapes, called(at(2), 'plan', { ein: 'Objekt' }));
  assert.deepEqual(await names(), ['plan']);
  assert.deepEqual(lines, ['Unlesbare Zeile in Transcript übersprungen']);
});

test('a typed skill that claude then calls counts once, later calls count again', async (t) => {
  const { append, list } = openHistory(t);
  append(
    'c1',
    typed(at(1), 'demo:review', 'ABC-1'),
    called(at(2), 'plan'),
    called(at(3), 'demo:review', 'ABC-1'),
    called(at(4), 'demo:review', 'nochmals'),
    typed(at(5), 'demo:review'),
    prompted(at(6), 'Und jetzt?'),
    called(at(7), 'demo:review'),
  );
  assert.deepEqual(
    (await list()).map((entry) => [entry.at, entry.by]),
    [[at(1), 'user'], [at(2), 'claude'], [at(4), 'claude'], [at(5), 'user'], [at(7), 'claude']],
  );
});

test('the plugin before the name of a typed skill can be missing', async (t) => {
  const { append, names } = openHistory(t);
  append('c1', typed(at(1), 'review'), called(at(2), 'demo:review'), typed(at(3), 'eins:review'), called(at(4), 'zwei:review'));
  assert.deepEqual(await names(), ['review', 'eins:review', 'zwei:review']);
});

test('a call that has failed is not shown, also if that is read later', async (t) => {
  const { append, names } = openHistory(t);
  const failed = called(at(1), 'fehlt');
  append('c1', failed, called(at(2), 'plan'));
  assert.deepEqual(await names(), ['fehlt', 'plan']);
  append('c1', resultOf(failed, true));
  assert.deepEqual(await names(), ['plan']);
});

test('without a transcript or a skill the history is empty', async (t) => {
  const { append, list } = openHistory(t);
  assert.deepEqual(await list(), []);
  append('other', called(at(1), 'fremd'));
  assert.deepEqual(await list(), []);
  append('c1', said(at(1), 'Hallo'));
  assert.deepEqual(await list(), []);
});

test('the session keeps its skills over /clear, each once', async (t) => {
  const { append, list, store, id } = openHistory(t, { earlierClaudeSessionIds: ['c0', 'weg'], claudeSessionId: 'c1' });
  const first = called(at(1), 'eins');
  const second = typed(at(2), 'zwei');
  append('c0', first, second);
  // Some ways to go on copy what was there before.
  append('c1', first, second, called(at(3), 'drei'));
  assert.deepEqual((await list()).map(({ skill }) => skill), ['eins', 'zwei', 'drei']);
  store.update(id, { earlierClaudeSessionIds: ['c0', 'weg', 'c1'], claudeSessionId: 'c2' });
  append('c2', called(at(4), 'vier'));
  assert.deepEqual((await list()).map(({ skill }) => skill), ['eins', 'zwei', 'drei', 'vier']);
});

test('a fork starts with its own skills', async (t) => {
  const forked = openHistory(t, { forkOf: 'c0', createdAt: at(10), claudeSessionId: 'c1' });
  forked.append('c0', called(at(1), 'quelle'));
  forked.append('c1', called(at(1), 'quelle'), called(at(12), 'inzwischen'), called(at(20), 'eigener'));
  assert.deepEqual(await forked.names(), ['inzwischen', 'eigener']);
  forked.store.update(forked.id, { forkTimes: { c1: at(15) } });
  assert.deepEqual(await forked.names(), ['eigener']);
  // After /clear another id follows, which can begin with a copy too.
  forked.store.update(forked.id, { earlierClaudeSessionIds: ['c1'], claudeSessionId: 'c2' });
  forked.append('c2', called(at(12), 'inzwischen'), called(at(25), 'danach'));
  assert.deepEqual(await forked.names(), ['eigener', 'danach']);
});

// Counts what is read of the transcripts.
function countBytes(t) {
  let streams = [];
  const { createReadStream } = fs;
  t.mock.method(fs, 'createReadStream', (...args) => {
    const stream = createReadStream(...args);
    streams.push(stream);
    return stream;
  });
  return () => {
    const read = streams.reduce((sum, { bytesRead }) => sum + bytesRead, 0);
    streams = [];
    return read;
  };
}

test('of a growing transcript only what is new is read, also a line in two pieces', async (t) => {
  const { append, names, fileOf } = openHistory(t);
  append('c1', called(at(1), 'eins'), said(at(1), 'ü\u2028'.repeat(100000)));
  const bytesRead = countBytes(t);
  assert.deepEqual(await names(), ['eins']);
  assert.ok(bytesRead() > 500000);
  assert.deepEqual(await names(), ['eins']);
  assert.equal(bytesRead(), 0);

  const line = Buffer.from(linesOf([called(at(2), 'zwei', 'grüsse')]));
  const middle = line.indexOf('ü') + 1;
  fs.appendFileSync(fileOf('c1'), line.subarray(0, middle));
  assert.deepEqual(await names(), ['eins']);
  fs.appendFileSync(fileOf('c1'), line.subarray(middle));
  assert.deepEqual(await names(), ['eins', 'zwei']);
  assert.equal(bytesRead(), middle + line.length);
});

test('a transcript that was replaced or has moved to another project is read again', async (t) => {
  const { append, names, fileOf } = openHistory(t);
  append('c1', called(at(1), 'eins'), called(at(2), 'zwei'));
  assert.deepEqual(await names(), ['eins', 'zwei']);
  fs.writeFileSync(fileOf('c1'), linesOf([called(at(3), 'neu')]));
  assert.deepEqual(await names(), ['neu']);
  fs.mkdirSync(path.dirname(fileOf('c1', 'elsewhere')));
  fs.renameSync(fileOf('c1'), fileOf('c1', 'elsewhere'));
  assert.deepEqual(await names(), ['neu']);
  fs.rmSync(fileOf('c1', 'elsewhere'));
  assert.deepEqual(await names(), []);
});

test('an earlier transcript that is missing is only looked for now and then', async (t) => {
  let clock = 0;
  const { append, names } = openHistory(t, { earlierClaudeSessionIds: ['c0'] }, () => clock);
  append('c1', called(at(2), 'zwei'));
  const { readdir } = fs.promises;
  let searches = 0;
  t.mock.method(fs.promises, 'readdir', (...args) => (searches++, readdir(...args)));
  assert.deepEqual(await names(), ['zwei']);
  assert.equal(searches, 2);
  append('c0', called(at(1), 'eins'));
  assert.deepEqual(await names(), ['zwei']);
  assert.equal(searches, 2);
  clock += 5 * 60000;
  assert.deepEqual(await names(), ['eins', 'zwei']);
  assert.equal(searches, 3);
});

test('what was read for a removed session is dropped', async (t) => {
  const { append, names, history, store } = openHistory(t);
  append('c2', called(at(1), 'eins'));
  const readOther = async () => {
    const { id } = store.create({ claudeSessionId: 'c2' });
    assert.equal((await history.list({ id })).length, 1);
    store.remove(id);
  };
  await readOther();
  await names();
  const bytesRead = countBytes(t);
  await readOther();
  assert.ok(bytesRead() > 0);
});

test('questions at the same time give the same answer', async (t) => {
  const { append, list } = openHistory(t);
  append('c1', called(at(1), 'eins'), typed(at(2), 'zwei'));
  const [first, second] = await Promise.all([list(), list()]);
  assert.equal(first.length, 2);
  assert.deepEqual(first, second);
});

test('only a session whose history was asked for is reported', async (t) => {
  const { history, events, id, list } = openHistory(t);
  history.noteProgress(id);
  assert.deepEqual(events, []);
  await list();
  history.noteProgress(id);
  history.noteProgress('other');
  assert.deepEqual(events, [['skill-history-changed', { id }]]);
  history.forget();
  history.noteProgress(id);
  assert.equal(events.length, 1);
});
