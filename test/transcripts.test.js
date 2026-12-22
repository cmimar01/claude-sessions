const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../backend/store');
const { createTranscripts } = require('../backend/transcripts');
const { claudeSetup } = require('./claude-setup');

function openTranscripts(t) {
  const setup = claudeSetup(t);
  const { homeDir, workDir, imageDir, projectsDir } = setup;
  const store = createStore({ dataDir: setup.dataDir, homeDir, onChange: () => {} });
  const running = new Set();
  const removed = [];
  const lines = [];
  const transcripts = createTranscripts({
    store,
    sessions: { isRunning: (id) => running.has(id), removeAll: (ids) => removed.push(ids) },
    homeDir,
    imageDir,
    env: { WORK: workDir },
    log: (line) => lines.push(line),
  });
  const { id } = store.create({ name: 'Eins', cwd: workDir });
  store.update(id, { claudeSessionId: 'c1' });

  function writeTranscript(name, entries = []) {
    fs.mkdirSync(path.join(projectsDir, 'project'), { recursive: true });
    const text = entries.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry)) + '\n').join('');
    fs.writeFileSync(path.join(projectsDir, 'project', `${name}.jsonl`), text);
  }

  function writeHistory(entries) {
    fs.mkdirSync(path.join(homeDir, '.claude'));
    const text = entries.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry)) + '\n').join('');
    fs.writeFileSync(path.join(homeDir, '.claude', 'history.jsonl'), text);
  }

  return { ...setup, store, running, removed, lines, transcripts, id, writeTranscript, writeHistory };
}

test('prompts of the session come latest first, with their pasted text', async (t) => {
  const { transcripts, id, writeHistory, lines } = openTranscripts(t);
  const text = { type: 'text', content: 'Zeile 1\u2028ä\nZeile 2' };
  writeHistory([
    { sessionId: 'c1', display: 'erster' },
    { sessionId: 'c2', display: 'fremd, nennt aber c1' },
    '{"sessionId": "c1", "display": "geheim',
    {
      sessionId: 'c1',
      display: 'Sieh [Pasted text #1 +2 lines] und [Pasted text #2] [Image #3]',
      pastedContents: { 1: text, 3: { type: 'image' } },
    },
    // Longer than what is read at once.
    { sessionId: 'c1', display: 'ü'.repeat(200000) },
  ]);
  assert.deepEqual(await transcripts.promptHistory({ id }), [
    'ü'.repeat(200000),
    'Sieh Zeile 1\u2028ä\nZeile 2 und [Pasted text #2] [Image #3]',
    'erster',
  ]);
  assert.deepEqual(lines, ['Unlesbare Zeile in history.jsonl übersprungen']);
});

test('without a history there are no prompts', async (t) => {
  const { transcripts, id } = openTranscripts(t);
  assert.deepEqual(await transcripts.promptHistory({ id }), []);
});

const imageEntry = (imagePasteIds, ...contents) => ({
  imagePasteIds,
  message: {
    content: [
      { type: 'text', text: 'Sieh' },
      ...contents.map((content) => ({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(content).toString('base64') },
      })),
    ],
  },
});

test('the newest image with a number is written to a file', async (t) => {
  const { transcripts, id, imageDir, writeTranscript } = openTranscripts(t);
  writeTranscript('c1', [
    imageEntry([1], 'alt'),
    '{"imagePasteIds": [1',
    imageEntry([2, 1], 'zwei', 'neu'),
    imageEntry([3], 'x'.repeat(300000)),
  ]);
  const file = await transcripts.pastedImage({ id, number: 1 });
  assert.equal(file, path.join(imageDir, 'c1-1.jpg'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'neu');
  assert.equal(fs.readFileSync(await transcripts.pastedImage({ id, number: 3 }), 'utf8').length, 300000);
});

test('without a transcript, the number or its data there is no image', async (t) => {
  const { transcripts, id, imageDir, writeTranscript } = openTranscripts(t);
  assert.equal(await transcripts.pastedImage({ id, number: 1 }), null);
  const linked = { imagePasteIds: [2], message: { content: [{ type: 'image', source: { type: 'url' } }] } };
  writeTranscript('c1', [imageEntry([1], 'eins'), linked]);
  assert.equal(await transcripts.pastedImage({ id, number: 7 }), null);
  assert.equal(await transcripts.pastedImage({ id, number: 2 }), null);
  assert.equal(fs.existsSync(imageDir), false);
});

test('only images older than a day are removed', async (t) => {
  const { transcripts, imageDir, lines } = openTranscripts(t);
  await transcripts.removeOldImages();
  const hour = 60 * 60 * 1000;
  // A folder cannot be removed like a file; the others go nevertheless.
  fs.mkdirSync(path.join(imageDir, 'a-folder'), { recursive: true });
  for (const [name, age] of [['a-folder', 48], ['alt.png', 25], ['neu.png', 23]]) {
    const file = path.join(imageDir, name);
    if (name.endsWith('.png')) fs.writeFileSync(file, '');
    const time = new Date(Date.now() - age * hour);
    fs.utimesSync(file, time, time);
  }
  await transcripts.removeOldImages();
  assert.deepEqual(fs.readdirSync(imageDir).sort(), ['a-folder', 'neu.png']);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Altes Bild a-folder liess sich nicht löschen: /);
});

test('find-file resolves what a terminal shows and returns the first that exists', async (t) => {
  const { transcripts, id, homeDir, workDir } = openTranscripts(t);
  const [main, spaced, noted] = [
    path.join(workDir, 'main.js'),
    path.join(workDir, 'my folder', 'a b.txt'),
    path.join(homeDir, 'note.md'),
  ];
  fs.mkdirSync(path.dirname(spaced));
  [main, spaced, noted].forEach((file) => fs.writeFileSync(file, ''));
  const cases = {
    'main.js': main,
    'main.js:42': main,
    './main.js:42:7': main,
    [main]: main,
    [path.join('my folder', 'a b.txt')]: spaced,
    '~/note.md': noted,
    '~/note.md:3': noted,
    '%WORK%/main.js': main,
  };
  for (const [candidate, file] of Object.entries(cases)) {
    const found = await transcripts.findFile({ id, candidates: ['fehlt.js', candidate, main] });
    assert.deepEqual(found, { candidate, file, isDirectory: false });
  }
  const folder = await transcripts.findFile({ id, candidates: ['my folder'] });
  assert.deepEqual(folder, { candidate: 'my folder', file: path.dirname(spaced), isDirectory: true });
  const missing = ['fehlt.js', '%MISSING%/main.js', 'main.js\nx', 'a~/note.md', '\0'];
  assert.equal(await transcripts.findFile({ id, candidates: missing }), null);
  assert.equal(await transcripts.findFile({ id, candidates: [] }), null);
});

// Creates sessions that have had a prompt, each with its own name as the id in claude.
function createPrompted(store, ...names) {
  return names.map((name) => {
    const { id } = store.create({ name });
    store.update(id, { claudeSessionId: name, lastPromptAt: '2026-01-01T00:00:00.000Z' });
    return id;
  });
}

test('entries whose transcript is gone are removed, running ones and those without a prompt stay', async (t) => {
  const { transcripts, store, running, removed, writeTranscript, lines } = openTranscripts(t);
  const [gone, archived, , started] = createPrompted(store, 'Geheimer Prompt', 'archived', 'kept', 'started');
  store.update(archived, { archived: true });
  running.add(started);
  writeTranscript('kept');
  await transcripts.removeOrphans();
  assert.deepEqual(removed, [[gone, archived]]);
  assert.deepEqual(lines, [`Entferne Einträge ohne Claude-Transcript: ${gone}, ${archived}`]);
});

test('a session started while the transcripts are being read stays', async (t) => {
  const { transcripts, store, running, removed, writeTranscript } = openTranscripts(t);
  const [id] = createPrompted(store, 'gone');
  writeTranscript('other');
  const done = transcripts.removeOrphans();
  running.add(id);
  await done;
  assert.deepEqual(removed, []);
});

test('nothing is removed if the backend ends while the transcripts are being read', async (t) => {
  const { transcripts, store, removed, writeTranscript, lines } = openTranscripts(t);
  createPrompted(store, 'gone');
  writeTranscript('other');
  const stopping = new AbortController();
  const done = transcripts.removeOrphans({ signal: stopping.signal });
  stopping.abort();
  await done;
  assert.deepEqual([removed, lines], [[], []]);
});

test('nothing is removed without the folder of the projects or if one cannot be read', async (t) => {
  const { transcripts, store, removed, writeTranscript } = openTranscripts(t);
  createPrompted(store, 'gone');
  await transcripts.removeOrphans();
  writeTranscript('other');
  t.mock.method(fs.promises, 'readdir', async (dir, options) => {
    if (options) return [{ name: 'project', isDirectory: () => true }];
    throw Object.assign(new Error(), { code: 'EACCES' });
  });
  await assert.rejects(transcripts.removeOrphans(), { code: 'EACCES' });
  assert.deepEqual(removed, []);
});
