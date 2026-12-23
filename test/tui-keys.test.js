const { test } = require('node:test');
const assert = require('node:assert/strict');
const consoleKeys = require('./fixtures/console-keys.json');
const { createKeyReader } = require('../tui/keys');

const none = { ctrl: false, alt: false, shift: false };
const key = (name, raw, modifiers) => ({ type: 'key', name, ...none, ...modifiers, raw });
const text = (value) => ({ type: 'text', text: value, raw: value });
const mouse = (action, button, x, y, modifiers) => ({ type: 'mouse', action, button, x, y, ...none, ...modifiers });
const record = (vk, scan, char, isDown, state, count = 1) =>
  `\x1b[${vk};${scan};${char.charCodeAt(0) || 0};${isDown ? 1 : 0};${state};${count}_`;
const press = (vk, scan, char, state) => record(vk, scan, char, true, state) + record(vk, scan, char, false, state);
// How the console of Windows 10 and 11 passes on what is no key: each character as a key of its own.
const characters = (value) => value.split('').map((char) => record(0, 0, char, true, 0)).join('');

const [CTRL, ALT, SHIFT] = [{ ctrl: true }, { alt: true }, { shift: true }];
const RIGHT_ALT = 1;
const LEFT_ALT = 2;
const LEFT_CTRL = 8;
const SHIFTED = 16;
const ALT_GR = RIGHT_ALT | LEFT_CTRL;

const plain = [
  ['a', text('a')],
  ['äöü€@#[{ ', text('äöü€@#[{ ')],
  ['😀👩\u200d💻', text('😀👩\u200d💻')],
  ['\r', key('enter', '\r')],
  ['\n', key('enter', '\n', CTRL)],
  ['\t', key('tab', '\t')],
  ['\x1b[Z', key('tab', '\x1b[Z', SHIFT)],
  ['\x7f', key('backspace', '\x7f')],
  ['\b', key('backspace', '\b', CTRL)],
  ['\0', key('space', '\0', CTRL)],
  ['\x03', key('c', '\x03', CTRL)],
  ['\x11', key('q', '\x11', CTRL)],
  ['\x1f', key('_', '\x1f', CTRL)],
  ['\x1bv', key('v', '\x1bv', ALT)],
  ['\x1bV', key('v', '\x1bV', { alt: true, shift: true })],
  ['\x1bü', key('ü', '\x1bü', ALT)],
  ['\x1b😀', key('😀', '\x1b😀', ALT)],
  ['\x1b\r', key('enter', '\x1b\r', ALT)],
  ['\x1b\x7f', key('backspace', '\x1b\x7f', ALT)],
  ['\x1bOP', key('f1', '\x1bOP')],
  ['\x1bOQ', key('f2', '\x1bOQ')],
  ['\x1bOR', key('f3', '\x1bOR')],
  ['\x1bOS', key('f4', '\x1bOS')],
  ['\x1b[12~', key('f2', '\x1b[12~')],
  ['\x1b[[B', key('f2', '\x1b[[B')],
  ['\x1b[15~', key('f5', '\x1b[15~')],
  ['\x1b[24;5~', key('f12', '\x1b[24;5~', CTRL)],
  ['\x1b[1;2Q', key('f2', '\x1b[1;2Q', SHIFT)],
  ['\x1b[A', key('up', '\x1b[A')],
  ['\x1bOB', key('down', '\x1bOB')],
  ['\x1b[1;3B', key('down', '\x1b[1;3B', ALT)],
  ['\x1b[1;5C', key('right', '\x1b[1;5C', CTRL)],
  ['\x1b[1;8D', key('left', '\x1b[1;8D', { ctrl: true, alt: true, shift: true })],
  ['\x1b[H', key('home', '\x1b[H')],
  ['\x1b[4~', key('end', '\x1b[4~')],
  ['\x1b[2~', key('insert', '\x1b[2~')],
  ['\x1b[3;5~', key('delete', '\x1b[3;5~', CTRL)],
  ['\x1b[5~', key('pageup', '\x1b[5~')],
  ['\x1b[6~', key('pagedown', '\x1b[6~')],
  ['\x1b[42~', key('unknown', '\x1b[42~')],
  ['\x1b[I', { type: 'focus', focused: true }],
  ['\x1b[O', { type: 'focus', focused: false }],
  ['\x1b[<0;1;1M', mouse('down', 0, 0, 0)],
  ['\x1b[<2;5;6m', mouse('up', 2, 4, 5)],
  ['\x1b[<32;120;32M', mouse('drag', 0, 119, 31)],
  ['\x1b[<35;3;4M', mouse('move', null, 2, 3)],
  ['\x1b[<20;300;7M', mouse('down', 0, 299, 6, { ctrl: true, shift: true })],
  ['\x1b[<64;3;4M', mouse('wheel-up', null, 2, 3)],
  ['\x1b[<73;3;4M', mouse('wheel-down', null, 2, 3, ALT)],
  ['\x1b[200~\x1b[201~', { type: 'paste', text: '' }],
  [
    '\x1b[200~a\r\nb\t\x03\x1b[A\x1b[20 😀\x1b\x1b[200~\x1b[201~',
    { type: 'paste', text: 'a\r\nb\t\x03\x1b[A\x1b[20 😀\x1b\x1b[200~' },
  ],
];

const kitty = [
  ['\x1b[13;2u', key('enter', '\r', SHIFT)],
  ['\x1b[13;5u', key('enter', '\r', CTRL)],
  ['\x1b[13;3u', key('enter', '\x1b\r', ALT)],
  ['\x1b[27u', key('escape', '\x1b')],
  ['\x1b[27;129u', key('escape', '\x1b')],
  ['\x1b[9;5u', key('tab', '\t', CTRL)],
  ['\x1b[9;2u', key('tab', '\x1b[Z', SHIFT)],
  ['\x1b[127;5u', key('backspace', '\b', CTRL)],
  ['\x1b[32;5u', key('space', '\0', CTRL)],
  ['\x1b[99;5u', key('c', '\x03', CTRL)],
  ['\x1b[99;69u', key('c', '\x03', CTRL)],
  ['\x1b[105;5u', key('i', '\t', CTRL)],
  ['\x1b[99:67;6u', key('c', '\x03', { ctrl: true, shift: true })],
  ['\x1b[118;3u', key('v', '\x1bv', ALT)],
  ['\x1b[118:86;4u', key('v', '\x1bV', { alt: true, shift: true })],
  ['\x1b[55:47;4u', key('7', '\x1b/', { alt: true, shift: true })],
  ['\x1b[97;7u', key('a', '\x1b\x01', { ctrl: true, alt: true })],
  ['\x1b[228;3u', key('ä', '\x1bä', ALT)],
  ['\x1b[P', key('f1', '\x1bOP')],
  ['\x1b[1;129Q', key('f2', '\x1bOQ')],
  ['\x1b[1;133A', key('up', '\x1b[1;5A', CTRL)],
  ['\x1b[5;129~', key('pageup', '\x1b[5~')],
  ['\x1b[57414u', key('enter', '\r')],
  ['\x1b[57400;5u', key('1', '1', CTRL)],
  ['\x1b[57419;2u', key('up', '\x1b[1;2A', SHIFT)],
];

const win32 = [
  [press(65, 30, 'a', 0), text('a')],
  [press(65, 30, 'A', SHIFTED), text('A')],
  [press(65, 30, 'A', 128), text('A')],
  [record(65, 30, 'a', true, 0, 3), text('aaa')],
  [press(32, 57, ' ', 0), text(' ')],
  [record(18, 56, '\0', true, ALT_GR | 256) + press(50, 3, '@', ALT_GR) + record(18, 56, '\0', false, 256), text('@')],
  [press(50, 3, '@', RIGHT_ALT), text('@')],
  [press(50, 3, '@', LEFT_CTRL | LEFT_ALT), text('@')],
  [press(0, 0, 'ê', 0), text('ê')],
  [press(221, 13, '\0', 0) + press(69, 18, 'ê', 0), text('ê')],
  [record(0, 0, '\ud83d', true, 0) + record(0, 0, '\ude00', true, 0), text('😀')],
  [record(18, 56, '\ud83d', false, 0) + record(18, 56, '\ude00', false, 0), text('😀')],
  [press(13, 28, '\r', 0), key('enter', '\r')],
  [press(13, 28, '\r', SHIFTED), key('enter', '\r', SHIFT)],
  [press(13, 28, '\n', LEFT_CTRL), key('enter', '\n', CTRL)],
  [press(27, 1, '\x1b', 0), key('escape', '\x1b')],
  [press(9, 15, '\t', SHIFTED), key('tab', '\x1b[Z', SHIFT)],
  [press(8, 14, '\b', 0), key('backspace', '\x7f')],
  [press(8, 14, '\x7f', LEFT_CTRL), key('backspace', '\b', CTRL)],
  [press(32, 57, ' ', LEFT_CTRL), key('space', '\0', CTRL)],
  [press(67, 46, '\x03', LEFT_CTRL), key('c', '\x03', CTRL)],
  [press(67, 46, 'c', LEFT_CTRL), key('c', '\x03', CTRL)],
  [press(73, 23, '\t', LEFT_CTRL), key('i', '\t', CTRL)],
  [press(73, 23, '\t', LEFT_CTRL | SHIFTED), key('i', '\t', { ctrl: true, shift: true })],
  [press(186, 26, '\x1b', LEFT_CTRL), key('[', '\x1b', CTRL)],
  [press(189, 53, '\0', LEFT_CTRL | SHIFTED), key('-', '\x1f', { ctrl: true, shift: true })],
  [press(86, 47, 'v', LEFT_ALT), key('v', '\x1bv', ALT)],
  [press(86, 47, 'v', RIGHT_ALT), key('v', '\x1bv', ALT)],
  [press(55, 8, '/', LEFT_ALT | SHIFTED), key('/', '\x1b/', ALT)],
  [press(38, 72, '\0', 256), key('up', '\x1b[A')],
  [press(40, 80, '\0', 256 | LEFT_ALT), key('down', '\x1b[1;3B', ALT)],
  [press(113, 60, '\0', 0), key('f2', '\x1bOQ')],
  [press(19, 69, '\0', 0), key('pause', '\x1a')],
  [press(38, 72, '\0', 0) + press(38, 72, '\0', 0), key('up', '\x1b[A'), key('up', '\x1b[A')],
  [record(38, 72, '\0', true, 0, 2), key('up', '\x1b[A'), key('up', '\x1b[A')],
  [characters('\x1b[<0;5;6M'), mouse('down', 0, 4, 5)],
  [characters('\x1b[1;5A'), key('up', '\x1b[1;5A', CTRL)],
  [characters('\x1bv'), key('v', '\x1bv', ALT)],
  [`${characters('\x1b[200~')}${press(72, 35, 'h', 0)}${press(13, 28, '\r', 0)}${press(50, 3, '@', ALT_GR)}${characters('\x1b[201~')}`, { type: 'paste', text: 'h\r@' }],
  [`\x1b[200~x${press(13, 28, '\r', 0)}${press(17, 29, '\0', LEFT_CTRL)}${press(13, 28, '\n', LEFT_CTRL)}y\x1b[201~`, { type: 'paste', text: 'x\r\ny' }],
];

const sequences = [...plain, ...kitty, ...win32];

// Pieces of text belong together, however the terminal has cut them.
function joinTexts(events) {
  return events.reduce((joined, event) => {
    const last = joined.at(-1);
    if (event.type !== 'text' || last?.type !== 'text') return [...joined, event];
    return [...joined.slice(0, -1), text(last.text + event.text)];
  }, []);
}

function read(t, chunks, options) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const reader = createKeyReader({ onInput: (event) => events.push(event), hasWin32Input: true, ...options });
  chunks.forEach((chunk) => reader.write(chunk));
  t.mock.timers.tick(50);
  reader.end();
  t.mock.timers.reset();
  return joinTexts(events);
}

function assertReads(t, chunks, expected, options) {
  assert.deepEqual(read(t, chunks, options), expected, JSON.stringify(chunks.map((chunk) => chunk.toString('latin1'))));
}

test('every sequence gives its events, wherever it is cut', (t) => {
  for (const [sequence, ...expected] of sequences) {
    const bytes = Buffer.from(sequence);
    assertReads(t, [sequence], expected);
    for (let at = 1; at < bytes.length; at++) assertReads(t, [bytes.subarray(0, at), bytes.subarray(at)], expected);
    assertReads(t, [...bytes].map((byte) => Buffer.from([byte])), expected);
  }
});

test('sequences in one piece are told apart, whatever comes before and after', (t) => {
  for (const [sequence, ...expected] of sequences) {
    assertReads(t, [`x${sequence}\x1b[B`], joinTexts([text('x'), ...expected, key('down', '\x1b[B')]));
  }
  assertReads(t, [sequences.map(([sequence]) => sequence).join('')], joinTexts(sequences.flatMap(([, ...events]) => events)));
});

test('raw gives the keys of a plain terminal again, byte for byte', (t) => {
  const input = plain.filter(([, { raw }]) => raw).map(([sequence]) => sequence).join('');
  assert.equal(read(t, [input], { hasWin32Input: false }).map(({ raw }) => raw).join(''), input);
});

test('Esc alone counts after a while, and at once if the console names it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const reader = createKeyReader({ onInput: (event) => events.push(event), escapeMs: 30 });
  const escape = key('escape', '\x1b');
  reader.write('\x1b');
  t.mock.timers.tick(29);
  assert.deepEqual(events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(events, [escape]);
  reader.write('[A');
  assert.deepEqual(events.splice(0), [escape, text('[A')]);

  reader.write('\x1b\x1b');
  t.mock.timers.tick(30);
  assert.deepEqual(events.splice(0), [escape, escape]);

  reader.write(press(27, 1, '\x1b', 0));
  assert.deepEqual(events.splice(0), [escape]);
});

test('Alt with [ and O waits like Esc, but the rest of a sequence may take longer', (t) => {
  assertReads(t, ['\x1b['], [key('[', '\x1b[', ALT)]);
  assertReads(t, ['\x1bO'], [key('o', '\x1bO', { alt: true, shift: true })]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const reader = createKeyReader({ onInput: (event) => events.push(event) });
  for (const chunk of ['\x1b[<0;1', '2;3M', '\x1b[13;28;1', '3;1;16;1_', 'x']) {
    reader.write(chunk);
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(events, [mouse('down', 0, 11, 2), key('enter', '\r', SHIFT), text('x')]);
});

test('what is no key gives nothing: answers of the terminal, broken sequences, keys without a character', (t) => {
  const silent = [
    '\x1b[?1;2c', '\x1b[?1u', '\x1b[24;80R', '\x1b[0n', '\x1b[?2026;2$y', '\x1b[<3;5;5M', '\x1b[<35;5;5m', '\x1b[<66;5;5M',
    '\x1b[57441;2u', '\x1b[201~', '\x1b[1;5', press(16, 42, '\0', SHIFTED), press(44, 0, '\0', 0), press(221, 13, '\0', 0),
  ];
  for (const sequence of silent) assertReads(t, [`${sequence}\x1b[B`], [key('down', '\x1b[B')]);
});

test('without the key mode of Windows its records are part of a paste too', (t) => {
  const content = press(65, 30, 'a', 0);
  assertReads(t, [`\x1b[200~${content}\x1b[201~`], [{ type: 'paste', text: content }], { hasWin32Input: false });
});

test('Ctrl+C ends a paste whose end never comes in the key mode of Windows, a pasted 0x03 does not', (t) => {
  const pasted = record(67, 0, '\x03', true, LEFT_CTRL) + record(67, 0, '\x03', false, LEFT_CTRL);
  assertReads(t, [`\x1b[200~a${pasted}b\x1b[201~`], [{ type: 'paste', text: 'a\x03b' }]);
  assertReads(t, ['\x1b[200~ab', press(67, 46, '\x03', LEFT_CTRL), 'x'], [key('c', '\x03', CTRL), text('x')]);
});

test('without that key mode a paste ends once nothing more has come for a while', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const reader = createKeyReader({ onInput: (event) => events.push(event), pasteMs: 3000 });
  for (const chunk of ['\x1b[200~a', 'b\x03', '\x1b[20']) {
    reader.write(chunk);
    t.mock.timers.tick(2999);
  }
  assert.deepEqual(events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(events.splice(0), [{ type: 'paste', text: 'ab\x03' }]);
  reader.write('\x03x');
  assert.deepEqual(events.splice(0), [key('c', '\x03', CTRL), text('x')]);

  reader.write('\x1b[200~c\x1b[201~');
  t.mock.timers.tick(3000);
  assert.deepEqual(events, [{ type: 'paste', text: 'c' }]);
});

test('a paste of several megabytes arrives whole and in reasonable time', (t) => {
  const content = 'Zeile mit ä, 😀 und \x1b[201 ohne Ende\r'.repeat(120000);
  const bytes = Buffer.from(`\x1b[200~${content}\x1b[201~`);
  const chunks = Array.from({ length: Math.ceil(bytes.length / 1024) }, (_, i) => bytes.subarray(i * 1024, (i + 1) * 1024));
  const startedAt = performance.now();
  const [paste, ...rest] = read(t, chunks);
  assert.ok(performance.now() - startedAt < 10000);
  assert.equal(paste.text === content, true);
  assert.deepEqual(rest, []);
});

// Recorded from the console that comes with node-pty: what it makes of each key of the Swiss keyboard, with each
// combination of modifiers, for a program that has not switched on the key mode.
test('raw is what the console itself sends without the key mode, for the whole Swiss keyboard', (t) => {
  let count = 0;
  const differing = [];
  for (const [vk, scan, states] of consoleKeys) {
    for (const [state, char, expected] of states) {
      // Windows keeps Esc with Ctrl or Alt for itself.
      if (vk === 27 && expected === '') continue;
      count++;
      const sent = `\x1b[${vk};${scan};${char};1;${state};1_\x1b[${vk};${scan};${char};0;${state};1_`;
      const raw = read(t, [sent]).map((event) => event.raw).join('');
      // Node.js loses the zero of the console.
      if (raw.replaceAll('\0', '') !== expected) differing.push({ vk, state, char, raw, expected });
    }
  }
  assert.ok(count > 1100);
  // With Ctrl the record of these has no character, and only the console knows the layout. They do nothing instead of
  // typing it.
  const wouldType = (expected) => /^\x1b?[^\0-\x1f\x7f]$/.test(expected);
  // Ctrl+Shift+' is Ctrl+? only on the Swiss keyboard, on others the same key is another one.
  const isQuestionMark = ({ vk, state, expected }) => vk === 219 && (state & SHIFTED) !== 0 && expected.endsWith('\x7f');
  const isKnownGap = (entry) => entry.raw === '' && entry.char === 0 && (wouldType(entry.expected) || isQuestionMark(entry));
  assert.deepEqual(differing.filter((entry) => !isKnownGap(entry)), []);
});

test('with the keys of Windows a held one is told from one that is pressed again', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const events = [];
  const reader = createKeyReader({ onInput: (event) => events.push(event), hasWin32Input: true });
  const repeats = () => events.splice(0).map(({ isRepeat }) => Boolean(isRepeat));
  const down = record(65, 30, 'a', true, 0);
  const up = record(65, 30, 'a', false, 0);
  reader.write(down);
  t.mock.timers.tick(500);
  reader.write(down + down);
  assert.deepEqual(repeats(), [false, true, true]);
  reader.write(up + down + up + press(66, 48, 'b', 0));
  assert.deepEqual(repeats(), [false, false]);
  // The end of a press can get lost with the focus.
  reader.write(down);
  t.mock.timers.tick(2000);
  reader.write(down + up);
  assert.deepEqual(repeats(), [false, false]);
  reader.write(characters('aa'));
  assert.deepEqual(repeats(), [false, false]);
});
