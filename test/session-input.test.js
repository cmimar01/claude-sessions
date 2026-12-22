const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSessionInput } = require('../client/session-input');

const killLine = /^(\x0b\x15)+$/;

// `sent` is what reaches the session, without the keys that empty its input line.
function setup(options = {}) {
  const sent = [];
  let history = 0;
  const input = createSessionInput({
    write: (data) => sent.push(data),
    start: () => sent.push('start'),
    markWaiting: () => sent.push('waiting'),
    pasteImage: () => sent.push('image'),
    promptHistory: async () => {
      history++;
      return ['zweiter', 'erster'];
    },
    takesInput: () => true,
    canRecall: () => true,
    hasBracketedPaste: () => true,
    ...options,
  });
  const lines = () => sent.filter((data) => !killLine.test(data));
  return { input, sent, lines, historyCalls: () => history };
}

test('what is typed goes on at once and unchanged, Esc and Ctrl+C also end the work', () => {
  const { input, sent } = setup();
  ['a', 'ü\r', '\x1b[A', '\x1b', '\x03'].forEach((data) => input.type(data));
  input.insertNewline();
  input.pasteImage();
  assert.deepEqual(sent, ['a', 'ü\r', '\x1b[A', 'waiting', '\x1b', 'waiting', '\x03', '\n', 'image']);
});

test('without a process Enter starts it', () => {
  let takesInput = false;
  const { input, sent } = setup({ takesInput: () => takesInput });
  input.type('\r');
  takesInput = true;
  input.type('\r');
  assert.deepEqual(sent, ['start', '\r']);
});

test('the search is opened in two steps, and what is typed meanwhile comes behind', async () => {
  const { input, sent } = setup();
  input.openSearch();
  input.type('x');
  assert.deepEqual(sent, ['\x0f']);
  await input.settled();
  assert.deepEqual(sent, ['\x0f', '/', 'x']);
});

test('older prompts replace the line, and typing starts again from the latest', async () => {
  const { input, sent, lines, historyCalls } = setup();
  input.recall(1);
  input.recall(1);
  input.recall(1);
  input.type('!');
  await input.settled();
  assert.match(sent[0], killLine);
  assert.deepEqual(lines(), ['\x1b[200~zweiter\x1b[201~', '\x1b[200~erster\x1b[201~', '!']);
  assert.equal(historyCalls(), 1);
  input.recall(1);
  input.recall(-1);
  await input.settled();
  assert.equal(historyCalls(), 2);
  assert.equal(lines().length, 4);
  assert.match(sent.at(-1), killLine);
});

test('while claude works nothing is recalled, and a failing history does not stop the keys', async () => {
  const working = setup({ canRecall: () => false });
  working.input.recall(1);
  await working.input.settled();
  assert.deepEqual(working.sent, []);

  const failing = setup({ promptHistory: async () => Promise.reject(new Error('weg')) });
  failing.input.recall(1);
  failing.input.type('a');
  await failing.input.settled();
  assert.deepEqual(failing.sent, ['a']);
});

test('everything waits for the session to be ready, and data that depends on its state is made then', async () => {
  let isReady;
  let mode = 'alt';
  const waiting = new Promise((resolve) => (isReady = resolve));
  let ready = waiting;
  const { input, sent } = setup({ ready: () => ready });
  input.type(() => mode);
  input.type('b');
  assert.deepEqual(sent, []);
  mode = 'neu';
  ready = null;
  isReady();
  await input.settled();
  assert.deepEqual(sent, ['neu', 'b']);
});
