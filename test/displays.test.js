const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextRound } = require('node:timers/promises');
const { createDisplays } = require('../backend/displays');
const { createScreen } = require('../backend/screens');
const { standardColors } = require('../backend/terminal-model');
const { openTerminal, terminalState, writeTo } = require('./terminal-state');

const size = { cols: 40, rows: 5 };
const cursorQuery = '\x1b[6n';
const cursorAnswer = '\x1b[1;1R';

// One session `a`. `sent` is what the UI gets, `input` what the program gets from the backend.
function openDisplays(options) {
  const sent = [];
  const input = [];
  const logged = [];
  const displays = createDisplays({
    emit: (event, params) => sent.push([event, params.data]),
    input: (id, data) => input.push(data),
    colors: () => standardColors,
    log: (text) => logged.push(text),
    ...options,
  });
  displays.open('a', size);
  return { displays, sent, input, logged };
}

async function openAttached(options) {
  const context = openDisplays(options);
  await context.displays.attach('a');
  await nextRound();
  return context;
}

test('without a UI the screen answers once', () => {
  const { displays, sent, input } = openDisplays();
  displays.print('a', cursorQuery);
  assert.deepEqual([sent, input], [[], [cursorAnswer]]);
});

test('a UI that has attached gets the query and answers it itself', async () => {
  const { displays, sent, input } = await openAttached();
  displays.print('a', cursorQuery);
  displays.noteInput('a', cursorAnswer);
  displays.detachAll();
  assert.deepEqual([sent, input], [[['pty-data', cursorQuery]], []]);
});

test('a query the UI has not answered when it leaves is answered by the screen', async () => {
  const { displays, input } = await openAttached();
  displays.print('a', `${cursorQuery}\x1b[c`);
  displays.noteInput('a', 'x');
  displays.noteInput('a', cursorAnswer);
  displays.detachAll();
  assert.deepEqual(input, ['\x1b[?1;2c']);
  displays.detachAll();
  assert.equal(input.length, 1);
});

test('nobody waits any longer for the answer to an old query', async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['Date'], now: 0 });
  const { displays, input } = await openAttached();
  displays.print('a', cursorQuery);
  mock.timers.tick(5000);
  displays.detachAll();
  assert.deepEqual(input, []);
});

test('a query split by attaching and by leaving is answered once', async () => {
  const { displays, sent, input } = openDisplays();
  displays.print('a', '\x1b[');
  assert.ok((await displays.attach('a')).endsWith('\x1b['));
  await nextRound();
  displays.print('a', '6n\x1b[6');
  displays.noteInput('a', cursorAnswer);
  displays.detachAll();
  assert.deepEqual([sent, input], [[['pty-data', '6n\x1b[6']], []]);
  displays.print('a', 'n');
  assert.deepEqual(input, [cursorAnswer]);
});

test('output and end during attach wait for the answer', async () => {
  const { displays, sent } = openDisplays();
  displays.print('a', 'vorher');
  const answer = displays.attach('a').then((snapshot) => sent.push(['answer', snapshot]));
  displays.print('a', 'danach');
  displays.reportExit('a');
  await answer;
  await nextRound();
  assert.match(sent[0][1], /vorher/);
  assert.doesNotMatch(sent[0][1], /danach/);
  assert.deepEqual([sent[0][0], ...sent.slice(1)], ['answer', ['pty-data', 'danach'], ['pty-exit', undefined]]);
});

test('attaching twice at once sends nothing twice and leaves no query unanswered', async () => {
  const { displays, sent, input } = openDisplays();
  void displays.attach('a');
  displays.print('a', `eins${cursorQuery}`);
  assert.match(await displays.attach('a'), /eins/);
  displays.print('a', 'zwei');
  await nextRound();
  assert.deepEqual([sent, input], [[['pty-data', 'zwei']], ['\x1b[1;5R']]);
});

test('a UI that leaves before the answer gets nothing more', async () => {
  const { displays, sent, input } = openDisplays();
  const answer = displays.attach('a');
  displays.print('a', cursorQuery);
  displays.detachAll();
  await answer;
  await nextRound();
  assert.deepEqual([sent, input], [[], [cursorAnswer]]);
});

test('output that xterm fails on is logged and still sent', async () => {
  const failing = { write: () => { throw new TypeError('geheim'); } };
  const openScreen = (options) => ({ ...createScreen(options), ...failing });
  const { displays, sent, logged } = await openAttached({ openScreen });
  displays.print('a', 'x');
  assert.deepEqual(sent, [['pty-data', 'x']]);
  assert.match(logged.join(), /^Ausgabe von Eintrag a nicht ganz gelesen: TypeError at [^,]+$/);
  assert.doesNotMatch(logged[0], /geheim/);
});

test('without a snapshot the UI goes on with an empty terminal and live output', async () => {
  const fail = { sync: () => { throw new TypeError('geheim'); }, async: async () => { throw new TypeError('geheim'); } };
  for (const snapshot of Object.values(fail)) {
    const openScreen = (options) => ({ ...createScreen(options), snapshot });
    const { displays, sent, input, logged } = openDisplays({ openScreen });
    const answer = displays.attach('a');
    displays.print('a', 'zugleich');
    const term = openTerminal(size);
    await writeTo(term, 'alt\x1b[?1049h');
    await writeTo(term, await answer);
    assert.deepEqual(terminalState(term), terminalState(openTerminal(size)));
    await nextRound();
    displays.print('a', cursorQuery);
    displays.reportExit('a');
    assert.deepEqual(sent, [['pty-data', 'zugleich'], ['pty-data', cursorQuery], ['pty-exit', undefined]]);
    displays.detachAll();
    assert.deepEqual(input, ['\x1b[1;9R']);
    assert.match(logged.join(), /^Bildschirm von Eintrag a nicht lesbar: TypeError at [^,]+$/);
  }
});

// What an old process can leave behind, and the text that has to stay.
const leftovers = {
  'a full screen': ['eins\r\nzwei\r\ndrei\r\nvier\r\nfünf\r\nsechs', ['eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs']],
  'a half-filled screen': ['eins\r\nzwei', ['eins', 'zwei']],
  'the cursor above the text': ['eins\r\nzwei\x1b[1;1H', ['eins', 'zwei']],
  'all kinds of modes': [
    'eins\x1b[?1003;1006;1004;2004;2026;1;66;45h\x1b[?25;7l\x1b[?12l\x1b[20h\x1b[4h\x1b[4 q\x1b[2;3r\x1b[?6h\x1b[41;1;4m\x1b7',
    ['eins'],
  ],
  'charset, tab stops and link': ['eins\x1b[3g\x1b(0\x1b)0\x0e\x1b]8;;https://example.com\x07', ['eins']],
  'the alternate screen': ['eins\x1b[?1049h\x1b[2;4r\x1b[31m\x1b7TUI', ['eins']],
  'an unfinished sequence': ['eins\x1b]52;c;abc', ['eins']],
  'an unfinished query': ['eins\x1b[6', ['eins']],
};
for (const [name, [data, lines]] of Object.entries(leftovers)) {
  test(`a new process starts on a clean screen after ${name}, the text stays in the scrollback`, async () => {
    const { displays, sent, input } = openDisplays();
    const term = openTerminal(size);
    await writeTo(term, await displays.attach('a'));
    await nextRound();
    displays.print('a', data);
    displays.startOver('a');
    for (const [, output] of sent) await writeTo(term, output);

    const state = terminalState(term);
    const scrollback = state.normal.rows.length - size.rows;
    const text = state.normal.rows.map((row) => row.replace(/<[^>]*>|[|+]/g, '').trimEnd());
    assert.deepEqual(text.slice(0, scrollback), lines);
    const empty = terminalState(openTerminal(size));
    assert.deepEqual({ ...state, normal: { ...state.normal, rows: state.normal.rows.slice(scrollback) } }, empty);

    // Whoever attaches now sees the same.
    const other = openTerminal(size);
    await writeTo(other, await displays.attach('a'));
    assert.deepEqual(terminalState(other), state);
    assert.deepEqual(input, []);
  });
}

test('a new process gets no answers meant for the old one', async () => {
  const { displays, input } = await openAttached();
  displays.print('a', cursorQuery);
  displays.startOver('a');
  displays.detachAll();
  assert.deepEqual(input, []);
});

test('starting over again and again adds nothing to the scrollback', async () => {
  const { displays } = openDisplays();
  displays.print('a', 'eins');
  for (let i = 0; i < 3; i++) displays.startOver('a');
  const term = openTerminal(size);
  await writeTo(term, await displays.attach('a'));
  assert.equal(terminalState(term).normal.rows.length, size.rows + 1);
});
