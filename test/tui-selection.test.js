const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EOL } = require('node:os');
const { createTerminalModel } = require('../backend/terminal-model');
const { createSelection } = require('../tui/selection');

function open(t, output, size = { cols: 10, rows: 4 }) {
  const model = createTerminalModel(size);
  t.after(model.dispose);
  model.write(output);
  return model;
}

function select({ term }, [fromCol, fromRow], [toCol, toRow]) {
  const selection = createSelection(term, { col: fromCol, row: fromRow });
  selection.moveTo({ col: toCol, row: toRow });
  return selection;
}

test('it contains both ends, in either direction, and no blanks at the end of a line', (t) => {
  const model = open(t, 'eins   \r\n  zwei\r\ndrei');
  const text = `ns${EOL}  zwei${EOL}dr`;
  assert.equal(select(model, [2, 0], [1, 2]).text(), text);
  assert.equal(select(model, [1, 2], [2, 0]).text(), text);
  assert.equal(select(model, [1, 0], [1, 0]).text(), 'i');
  assert.deepEqual(select(model, [2, 0], [1, 2]).cells(0, 4), [
    { y: 0, from: 2, to: 10 },
    { y: 1, from: 0, to: 10 },
    { y: 2, from: 0, to: 2 },
  ]);
  assert.deepEqual(select(model, [2, 0], [1, 2]).cells(2, 4), [{ y: 0, from: 0, to: 2 }]);
});

test('lines that the terminal has wrapped are one', (t) => {
  assert.equal(select(open(t, 'aaaa bbbbb cccc'), [0, 0], [9, 1]).text(), 'aaaa bbbbb cccc');
  assert.equal(select(open(t, '123456789日本'), [0, 0], [9, 1]).text(), '123456789日本', 'no gap at the edge');
  assert.equal(select(open(t, '12345678  x'), [0, 0], [9, 1]).text(), '12345678  x', 'blanks at the edge stay');
});

test('a wide character is taken as a whole from either half', (t) => {
  const model = open(t, 'a日本b');
  assert.equal(select(model, [2, 0], [3, 0]).text(), '日本');
  assert.deepEqual(select(model, [2, 0], [3, 0]).cells(0, 1), [{ y: 0, from: 1, to: 5 }]);
  assert.equal(select(model, [3, 0], [2, 0]).text(), '日本');
});

test('it contains what was visible, with plain blanks', (t) => {
  assert.equal(select(open(t, 'a\u00a0b\u202ec\u200bd'), [0, 0], [9, 0]).text(), 'a bcd');
});

test('it stays on its text while more is written, also if the history is full', (t) => {
  const model = open(t, 'eins\r\nzwei\r\ndrei');
  const selection = select(model, [0, 1], [3, 2]);
  model.write('\r\nx'.repeat(9000));
  assert.equal(selection.text(), `zwei${EOL}drei`);
  assert.ok(selection.cells(0, 4).length === 2);
  model.write('\r\nx'.repeat(1003));
  assert.equal(selection.text(), 'drei', 'the first line has left the history');
  model.write('\r\nx');
  assert.equal(selection.isValid(), false);
  assert.deepEqual([selection.text(), selection.cells(0, 4)], ['', []]);
});

test('it is gone with another screen, another width and a reset', (t) => {
  for (const change of [
    ({ write }) => write('\x1b[?1049h'),
    ({ write }) => write('\x1bc'),
    ({ resize }) => resize(12, 4),
  ]) {
    const model = open(t, 'eins');
    const selection = select(model, [0, 0], [3, 0]);
    assert.equal(selection.isValid(), true);
    change(model);
    assert.equal(selection.isValid(), false);
    assert.equal(selection.text(), '');
  }
});
