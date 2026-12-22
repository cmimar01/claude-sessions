const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createScreen } = require('../backend/screens');
const { openTerminal, terminalState, writeTo } = require('./terminal-state');

const size = { cols: 20, rows: 6 };

async function terminalWith(data, { cols = size.cols, rows = size.rows } = {}) {
  const term = openTerminal({ cols, rows });
  await writeTo(term, data);
  return term;
}

async function screenWith(data, options) {
  const screen = createScreen({ ...size, ...options });
  screen.write(data);
  return screen;
}

// What a UI shows that attaches after `before` and then gets `after`.
async function attachedState(before, after, options) {
  const screen = await screenWith(before, options);
  const term = await terminalWith(await screen.snapshot(), options);
  await writeTo(term, after);
  return terminalState(term, options);
}

async function assertSameAsAlwaysAttached(before, after = '', options) {
  const expected = terminalState(await terminalWith(before + after, options), options);
  assert.deepEqual(await attachedState(before, after, options), expected, JSON.stringify([before, after]));
}

const contents = {
  'an empty screen': '',
  'text with the cursor in the middle': 'eins\r\nzwei\x1b[1;3H',
  'more lines than the screen has': Array.from({ length: 40 }, (_, i) => `Zeile ${i}`).join('\r\n'),
  'colours of all kinds': '\x1b[31ma\x1b[92mb\x1b[38;5;3mc\x1b[38;5;200md\x1b[38;2;1;2;3me\x1b[41mf\x1b[48;5;9mg\x1b[48;2;9;8;7mh\x1b[39;49mi',
  'palette colours after others':
    '\x1b[38;2;200;100;50mA\x1b[31mB\x1b[91mC\x1b[48;2;1;2;3mD\x1b[42mE\x1b[102mF\x1b[38;5;200mG\x1b[33mH\x1b[48;5;99mI\x1b[44m',
  'a pen with a palette colour after another': '\x1b[38;2;200;100;50m\x1b[31m\x1b[48;2;1;2;3m\x1b[102m',
  'all flags': '\x1b[1ma\x1b[2mb\x1b[22;2mc\x1b[22;1md\x1b[3me\x1b[4mf\x1b[5mg\x1b[7mh\x1b[8mi\x1b[9mj\x1b[53mk\x1b[0ml',
  'kinds and colours of underlines': '\x1b[4:3ma\x1b[58;2;1;2;3mb\x1b[4:2;58;5;9mc\x1b[24md',
  'the colour of underlines without one': '\x1b[58;2;1;2;3m',
  'the colour of underlines without one after text': '\x1b[58;5;7mab',
  links: '\x1b]8;;https://example.com/a;b\x1b\\link\x1b]8;;\x1b\\ \x1b[4m\x1b]8;id=x;https://example.com/2\x07zwei',
  'a coloured block and rest of a line': '\x1b[44mblau\x1b[K\r\n\x1b[3X\x1b[0mab\x1b[5Cc\x1b[42m\x1b[2X',
  'scrolling with a background colour': `\x1b[45m${'\r\n'.repeat(9)}x\x1b[0m\r\ny`,
  'wrapped lines': `${'x'.repeat(50)}\r\n\x1b[41m${'y'.repeat(45)}\x1b[0m`,
  'a wrapped line whose start was erased': `${'x'.repeat(25)}\x1b[A\x1b[2K\x1b[B`,
  'a wrapped line whose end was erased': `${'x'.repeat(45)}\x1b[A\x1b[15G\x1b[42m\x1b[K\x1b[B`,
  'wrapped wide characters': `a${'漢'.repeat(25)}\x1b[31ma${'字'.repeat(12)}`,
  'halves of wide characters': '漢字漢字\x1b[2Gx\x1b[5Gy',
  'emoji and combined characters': '⏳ e\u0301 ⚠\ufe0f 👩\u200d💻 fertig',
  'a combined character without a base': 'a\x1b[5G\u0301b',
  'the cursor behind the last column': 'x'.repeat(20),
  'a combining character behind the last column': `${'x'.repeat(20)}\x1b[0m\u0301`,
  'two combining characters behind the last column': `${'x'.repeat(20)}\x1b[0m\u0301\u0301`,
  'line drawing after a combining character behind the last column': `${'x'.repeat(20)}\x1b[0m\u0301\x1b(0`,
  'a saved cursor and a combining character behind the last column': `${'x'.repeat(20)}\x1b[0m\u0301\x1b7\x1b[H`,
  'the cursor behind a wide last character': `\x1b[1m${'漢'.repeat(10)}\x1b[0m`,
  'the cursor behind an erased last column': `${'x'.repeat(20)}\x1b[1;1H\x1b[K\x1b[20Gx`,
  'the alternate screen': 'vorher\x1b[31m\x1b[?1049h\x1b[2J\x1b[3;4H\x1b[42mTUI\x1b[0m',
  'a saved cursor': '\x1b[3;5H\x1b[35m\x1b7\x1b[0m\x1b[1;1Hx',
  'a cursor saved within a link': 'a\x1b]8;;https://example.com\x07b\x1b7c',
  'tab stops': '\x1b[3g\x1b[1;4H\x1bH\x1b[1;11H\x1bH\r\tx',
  'no tab stops at all': '\x1b[3g',
  'tab stops of the alternate screen': '\x1b[?1049h\x1b[1;9H\x1b[g\x1b[?1049l',
  'a scroll region': 'a\r\nb\r\nc\r\nd\x1b[2;4r\x1b[3;1H',
  'a scroll region with cursor positions relative to it': 'a\r\nb\r\nc\x1b[2;4r\x1b[?6h\x1b[2;2Hx',
  'line drawing': '\x1b(0lqk\x1b(B x \x1b)0\x0eqq',
  'line drawing in a saved cursor': '\x1b(0\x1b7\x1b(Bq\x1b8',
  'input modes': '\x1b[?1h\x1b=\x1b[?2004h\x1b[?1004h',
  'other modes': '\x1b[4h\x1b[20h\x1b[?7l\x1b[?45h\x1b[?2026hx',
  'mouse with clicks': '\x1b[?1000h',
  'mouse with movement as SGR': '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h',
  'mouse in pixels': '\x1b[?1002h\x1b[?1016h',
  'mouse as X10': '\x1b[?9h',
  'a hidden cursor': '\x1b[?25l',
  'a steady bar as cursor': '\x1b[6 q\x1b[?12l',
  'a blinking underline as cursor': '\x1b[3 q',
};

// Shows what is not visible in the state itself: where text, line feeds and the way back from the alternate screen lead.
const followUp = '\x1b[4bq\u0301漢z\r\nmehr\n\n\n\n\nx\ty\tz\x1b8s\x1b[4mu\x1b[?1049lnormal\x1b8t\x1b[?1049h\r\ta\tb';

for (const [name, data] of Object.entries(contents)) {
  test(`a snapshot restores ${name}`, async () => {
    await assertSameAsAlwaysAttached(data);
    await assertSameAsAlwaysAttached(data, followUp);
  });
}

test('attaching between any two characters shows the same as being attached all along', async () => {
  const data =
    'e\u0301 ⚠\ufe0f 👩\u200d💻 \x1b[1;38;2;200;100;50mfett\x1b[0m\r\n\x1b]0;Titel\x07\x1b]8;id=1;https://example.com\x1b\\L\x1b]8;;\x1b\\' +
    '\x1bP$qm\x1b\\\x1b_unbekannt\x1b\\\x1b(0q\x1b(B\x9b32mC1\x9d2;x\x9c\x1b[?1049h\x1b[2;5r\x1b[?1003;1006h\x1b[4;18Hübergang' +
    '\x1b[?2004h\x1b7\x1b[H\x1b[Kx\x1b[3b\x1b[?1049l\x1b[mEnde';
  const cuts = Array.from({ length: data.length + 1 }, (_, at) => [data.slice(0, at), data.slice(at)]);
  await Promise.all(cuts.map(([before, after]) => assertSameAsAlwaysAttached(before, after)));
});

function randomSource(seed) {
  let state = seed;
  return (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
}

const randomPieces = [
  (n) => 'abc def '.repeat(n(5)),
  (n) => 'x'.repeat(n(45)),
  (n) => '漢'.repeat(n(12)),
  () => '👩\u200d💻⚠\ufe0f',
  () => '\r\n',
  () => '\n\n',
  (n) => `\x1b[${n(9)};${n(25)}H`,
  (n) => `\x1b[${n(8)}${'ABCDGXPLMST@'[n(12)]}`,
  (n) => `\x1b[${['0K', '1K', '2K', '0J', '2J'][n(5)]}`,
  (n) => `\x1b[${[0, 1, 2, 3, 4, 7, 9, 22, 24, 27, 53][n(11)]}m`,
  (n) => `\x1b[${[30, 90, 40, 100][n(4)] + n(8)}m`,
  (n) => `\x1b[${[38, 48, 58][n(3)]};5;${n(256)}m`,
  (n) => `\x1b[${[38, 48, 58][n(3)]};2;${n(256)};${n(256)};${n(256)}m`,
  (n) => `\x1b[${[39, 49, 59][n(3)]}m`,
  (n) => `\x1b[4:${n(6)}m`,
  () => '\x1b[0m',
  () => '\x1b7',
  () => '\x1b8',
  () => '\u0301',
  (n) => `${'x'.repeat(20)}${['', '\x1b[0m'][n(2)]}\u0301`,
  () => '\t',
  () => '\x1bH',
  (n) => `\x1b[${[0, 0, 3][n(3)]}g`,
  (n) => `\x1b[${n(4)}${'IZ'[n(2)]}`,
  (n) => `\x1b]8;;https://example.com/${n(3)}\x07link${['', '\x1b7'][n(2)]}\x1b]8;;\x07`,
  (n) => ['\x1b(0', '\x1b(B', '\x1b)0', '\x0e', '\x0f'][n(5)],
  () => '\x1b[!p',
  (n) => `\x1b[${1 + n(3)};${4 + n(3)}r`,
  (n) => `\x1b[?${[6, 1049, 45][n(3)]}${'hl'[n(2)]}`,
  () => '\x1bM',
];

test('snapshots of random output are right', async () => {
  const outputs = Array.from({ length: 300 }, (_, seed) => {
    const random = randomSource(seed + 1);
    return () => Array.from({ length: 60 }, () => randomPieces[random(randomPieces.length)](random)).join('');
  });
  // xterm forgets the address of a link when the row scrolls away in which it began, even if the text stays.
  await Promise.all(outputs.map((output) => assertSameAsAlwaysAttached(output(), output(), { hasLinks: false })));
});

test('a snapshot replaces whatever the terminal has shown before', async () => {
  const data = 'neu\x1b[?2004h';
  const term = await terminalWith('alt\x1b[31m\x1b[?1049h\x1b[?1003h\x1b[4h\x1b[20h\x1b[?12l\x1b[2;3r\x1b]0;halb');
  await writeTo(term, await (await screenWith(data)).snapshot());
  assert.deepEqual(terminalState(term), terminalState(await terminalWith(data)));
});

test('a snapshot after a resize fits a terminal that was resized as well', async () => {
  const data = `${'lang '.repeat(30)}\r\n${'漢字'.repeat(14)}\r\nkurz\x1b7`;
  for (const other of [{ cols: 13, rows: 4 }, { cols: 47, rows: 12 }]) {
    const screen = await screenWith(data);
    const always = await terminalWith(data);
    screen.resize(other.cols, other.rows);
    always.resize(other.cols, other.rows);
    const attached = await terminalWith(await screen.snapshot(), other);
    assert.deepEqual(terminalState(attached), terminalState(always));
    // Lines are still known to belong together.
    always.resize(size.cols, size.rows);
    attached.resize(size.cols, size.rows);
    assert.deepEqual(terminalState(attached), terminalState(always));
  }
});

test('the scrollback holds 10000 lines, as in the window', async () => {
  const data = Array.from({ length: 10100 }, (_, i) => `Zeile ${i}`).join('\r\n');
  await assertSameAsAlwaysAttached(data);
  const { normal } = await attachedState(data, '');
  assert.equal(normal.rows.length, 10000 + size.rows);
});

test('a snapshot that would be too big loses its oldest lines', async () => {
  const line = (i) => `Zeile ${String(i).padStart(3)} `.padEnd(size.cols, 'x');
  const lines = Array.from({ length: 200 }, (_, i) => line(i));
  const data = lines.join('\r\n');
  const snapshot = await (await screenWith(data, { maxSnapshotLength: 1000 })).snapshot();
  assert.ok(snapshot.length < 2000, `${snapshot.length} characters`);
  const { rows } = terminalState(await terminalWith(snapshot)).normal;
  assert.ok(rows.length > size.rows && rows.length < 100);
  assert.deepEqual(rows, terminalState(await terminalWith(data)).normal.rows.slice(-rows.length));
});

test('an endless sequence does not fill the memory and still ends where it ends', async () => {
  const text = 'A'.repeat(300000);
  for (const [start, end] of [['\x1b]52;c;', '\x07'], ['\x1bP1$r', '\x1b\\']]) {
    const screen = await screenWith(start);
    for (let i = 0; i < 10; i++) screen.write(text);
    const snapshot = await screen.snapshot();
    assert.ok(snapshot.length < 2 ** 20 + 1000, `${snapshot.length} characters`);
    const term = await terminalWith(snapshot);
    await writeTo(term, `${text}${end}danach`);
    assert.match(terminalState(term).normal.rows[0], />danach *$/);
  }
});

// [query, answer] as xterm answers them in the window.
const queries = {
  'device attributes': ['\x1b[c', '\x1b[?1;2c'],
  'secondary device attributes': ['\x1b[>c', '\x1b[>0;276;0c'],
  'status': ['\x1b[5n', '\x1b[0n'],
  'cursor position': ['ab\x1b[6n', '\x1b[1;3R'],
  'a mode': ['\x1b[?2004h\x1b[?2004$p', '\x1b[?2004;1$y'],
  'a setting': ['\x1bP$qr\x1b\\', '\x1bP1$r1;6r\x1b\\'],
  'text colour': ['\x1b]10;?\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\'],
  'background colour': ['\x1b]11;?\x1b\\', '\x1b]11;rgb:0000/0000/0000\x1b\\'],
  'cursor colour': ['\x1b]12;?\x07', '\x1b]12;rgb:ffff/ffff/ffff\x1b\\'],
  'colours of the palette': [
    '\x1b]4;1;?;21;?;255;?\x07',
    '\x1b]4;1;rgb:cccc/0000/0000\x1b\\\x1b]4;21;rgb:0000/0000/ffff\x1b\\\x1b]4;255;rgb:eeee/eeee/eeee\x1b\\',
  ],
  'a colour set before': ['\x1b]11;#102030\x07\x1b]11;?\x07', '\x1b]11;rgb:1010/2020/3030\x1b\\'],
  'a colour set and reset': ['\x1b]4;1;#102030\x07\x1b]104\x07\x1b]4;1;?\x07', '\x1b]4;1;rgb:cccc/0000/0000\x1b\\'],
};

for (const [name, [query, answer]] of Object.entries(queries)) {
  test(`the query for ${name} is answered once and not contained in the snapshot`, async () => {
    const replies = [];
    const screen = await screenWith(query, { onReply: (reply) => replies.push(reply) });
    assert.equal(replies.join(''), answer);

    const term = openTerminal(size);
    const uiReplies = [];
    term.onData((reply) => uiReplies.push(reply));
    term._core._inputHandler.onColor((requests) => uiReplies.push(...requests.filter(({ type }) => type === 0)));
    await writeTo(term, await screen.snapshot());
    assert.deepEqual(uiReplies, []);
  });
}

test('the colours of the window are the ones given', async () => {
  const replies = [];
  const colors = () => ({ foreground: '#d4d4d4', background: '#1e1e1e', cursor: '#d4d4d4' });
  await screenWith('\x1b]10;?\x07\x1b]11;?\x07', { colors, onReply: (reply) => replies.push(reply) });
  assert.deepEqual(replies, ['\x1b]10;rgb:d4d4/d4d4/d4d4\x1b\\', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\']);
});

test('colours set by the program are part of the snapshot', async () => {
  const screen = await screenWith('\x1b]4;1;#102030;2;#405060\x07\x1b]11;#708090\x07\x1b]104;2\x07');
  const colors = new Map();
  const term = openTerminal(size);
  term._core._inputHandler.onColor((requests) => {
    requests.forEach(({ type, index, color }) => (type === 1 ? colors.set(index, color) : colors.delete(index)));
  });
  await writeTo(term, await screen.snapshot());
  assert.deepEqual([...colors], [[1, [0x10, 0x20, 0x30]], [257, [0x70, 0x80, 0x90]]]);
});

test('erasing up to the last cell of the screen works, unlike in xterm itself', async () => {
  for (const erase of ['\x1b[1J', '\x1b[?1J']) {
    const screen = await screenWith(`eins\r\nzwei\x1b[6;1H${'x'.repeat(20)}\x1b[6;20H\x1b[41m${erase}danach`);
    const { normal, cursor } = terminalState(await terminalWith(await screen.snapshot()));
    assert.match(normal.rows.at(-2), /d$/);
    assert.equal(normal.rows.length, 7);
    assert.match(normal.rows.join('\n').replace(/<[^>]*>/g, ''), /^\| {20}\n\| {20}\n/);
    assert.deepEqual(cursor, [5, 5]);
  }
});

test('an error in xterm does not stop the mirror', async () => {
  const screen = await screenWith('x');
  screen.write('\x1b[3');
  const failing = { get length() { throw new TypeError('broken'); } };
  assert.throws(() => screen.write(failing), TypeError);
  screen.write('\r\nweiter');
  const { normal } = terminalState(await terminalWith(await screen.snapshot()));
  assert.match(normal.rows[1], />weiter/);
});

test('huge counts do not block the backend', { timeout: 10000 }, async () => {
  const screen = await screenWith(`x${['b', 'I', 'Z', 'L', 'M', 'S', 'T'].map((final) => `\x1b[2147483647${final}`).join('')}danach`);
  assert.match(terminalState(await terminalWith(await screen.snapshot())).normal.rows.at(-1), />danach/);
});
