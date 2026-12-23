const { test } = require('node:test');
const assert = require('node:assert/strict');
const { widthOf } = require('../tui/cells');
const { createTextField } = require('../tui/text-field');

// The text with | where the cursor stands.
const shown = (field) => {
  const { before, value } = field;
  return `${before}|${value.slice(before.length)}`;
};
const press = (field, ...names) =>
  names.forEach((name) => {
    const [, ctrl, plain] = name.match(/^(ctrl\+)?(.+)$/);
    field.pressKey({ name: plain, ctrl: Boolean(ctrl), alt: false, shift: false });
  });

test('typing goes in at the cursor, which moves by characters as a reader sees them', () => {
  const field = createTextField('ab');
  assert.equal(shown(field), 'ab|');
  press(field, 'left');
  field.insert('👩\u200d💻日');
  assert.equal(shown(field), 'a👩\u200d💻日|b');
  press(field, 'left', 'left');
  assert.equal(shown(field), 'a|👩\u200d💻日b');
  press(field, 'delete');
  assert.equal(shown(field), 'a|日b');
  press(field, 'end', 'right', 'backspace');
  assert.equal(shown(field), 'a日|');
  press(field, 'home', 'left', 'backspace');
  assert.equal(shown(field), '|a日');
});

test('an accent that comes on its own joins the letter before it', () => {
  const field = createTextField('caf');
  field.insert('e');
  field.insert('\u0301');
  field.insert('s');
  press(field, 'left', 'backspace');
  assert.equal(shown(field), 'caf|s');
});

test('with Ctrl the keys go by words, also in a path', () => {
  const field = createTextField('C:\\src\\web-client  neu');
  press(field, 'ctrl+left');
  assert.equal(shown(field), 'C:\\src\\web-client  |neu');
  press(field, 'ctrl+left', 'ctrl+left');
  assert.equal(shown(field), 'C:\\src\\|web-client  neu');
  press(field, 'ctrl+right');
  assert.equal(shown(field), 'C:\\src\\web|-client  neu');
  press(field, 'ctrl+backspace');
  assert.equal(shown(field), 'C:\\src\\|-client  neu');
  press(field, 'ctrl+backspace', 'ctrl+delete');
  assert.equal(shown(field), 'C:\\|  neu');
  press(field, 'ctrl+backspace', 'ctrl+backspace', 'ctrl+left');
  assert.equal(shown(field), '|  neu');
});

test('a paste becomes one line without control characters', () => {
  const field = createTextField();
  field.insert('\r\neins\r\n\nzwei\tdrei\x1b[31m\u202e\n');
  assert.equal(field.value, 'eins zwei drei [31m');
});

test('a huge paste neither takes long nor grows without end', () => {
  const field = createTextField();
  const startedAt = performance.now();
  field.insert('日本 ä'.repeat(1000000));
  for (let i = 0; i < 20; i++) field.insert('x');
  assert.ok(performance.now() - startedAt < 1000);
  assert.ok(field.value.length <= 10000);
});

test('a text longer than the field scrolls with the cursor and says what is hidden', () => {
  const field = createTextField('0123456789abcdef');
  assert.deepEqual(field.view(10), { text: '…89abcdef', cursor: 9 });
  press(field, 'left', 'left');
  assert.deepEqual(field.view(10), { text: '…89abcdef', cursor: 7 });
  press(field, 'home');
  assert.deepEqual(field.view(10), { text: '012345678…', cursor: 0 });
  press(field, ...Array(8).fill('right'));
  assert.deepEqual(field.view(10), { text: '012345678…', cursor: 8 });
  press(field, 'right');
  assert.deepEqual(field.view(10), { text: '…23456789…', cursor: 8 });
  assert.deepEqual(field.view(40), { text: '0123456789abcdef', cursor: 9 });
});

test('whatever is in the field, its picture and the cursor stay within the width', () => {
  const field = createTextField('日本語 ab 👩\u200d💻 C:\\Projekte\\日本 x');
  for (const width of [3, 4, 5, 8, 13, 20, 60]) {
    for (const step of ['left', 'right']) {
      for (let i = 0; i < 30; i++) {
        const { text, cursor } = field.view(width);
        assert.ok(widthOf(text) <= width, `${text} in ${width}`);
        assert.ok(cursor >= 0 && cursor < width);
        press(field, step);
      }
    }
  }
});
