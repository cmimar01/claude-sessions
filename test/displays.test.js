const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextRound } = require('node:timers/promises');
const { createDisplays } = require('../backend/displays');
const { standardColors } = require('../backend/screens');

const size = { cols: 40, rows: 5 };
const cursorQuery = '\x1b[6n';
const cursorAnswer = '\x1b[1;1R';

// One session `a`. `sent` is what the UI gets, `input` what the program gets from the backend.
function openDisplays() {
  const sent = [];
  const input = [];
  const logged = [];
  const displays = createDisplays({
    emit: (event, params) => sent.push([event, params.data]),
    input: (id, data) => input.push(data),
    colors: () => standardColors,
    log: (text) => logged.push(text),
  });
  displays.open('a', size);
  return { displays, sent, input, logged };
}

async function openAttached() {
  const context = openDisplays();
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
  const { displays, sent, logged } = await openAttached();
  const failing = '\x1b[5;40H\x1b[1J';
  displays.print('a', failing);
  displays.print('a', '\r\nweiter');
  assert.deepEqual(sent, [['pty-data', failing], ['pty-data', '\r\nweiter']]);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^Ausgabe von Eintrag a nicht ganz gelesen: TypeError/);
  assert.match(await displays.attach('a'), /weiter/);
});
