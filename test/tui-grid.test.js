const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clustersOf, cut, cutPath, cutStart, widthOf, wrap, wrapExactly } = require('../tui/cells');
const { createGrid, diff } = require('../tui/grid');
const { openTerminal, writeTo } = require('./terminal-state');

const rowText = (grid, y) => grid.cells[y].map(({ text }) => text).join('');
const red = { fg: '#e74856' };
const bold = { fg: '#f2f2f2', bold: true };
const onBar = { fg: '#cccccc', bg: '#2b2b2b' };

test('widths are those of the terminal, for whole characters', () => {
  const emoji = { '🚀': 2, '👩\u200d💻': 2, '☁\ufe0f': 2, '🇨🇭': 2, '🥲': 2 };
  const widths = { abc: 3, äöü: 3, 日本: 4, 'e\u0301': 1, '●■◆▸↻…': 6, ...emoji };
  Object.entries(widths).forEach(([text, width]) => assert.equal(widthOf(text), width, text));
  assert.deepEqual(clustersOf('a👩\u200d💻'), [{ text: 'a', width: 1 }, { text: '👩\u200d💻', width: 2 }]);
});

test('text that is too long is cut with a mark and never within a character', () => {
  assert.equal(cut('Haushalt', 8), 'Haushalt');
  assert.equal(cut('Haushalt', 7), 'Hausha…');
  assert.equal(cut('日本語', 5), '日本…');
  assert.equal(cut('日本語', 4), '日…');
  assert.equal(cut('日本語', 1), '…');
  assert.equal(cut('日本語', 0), '');
  assert.equal(cut('ab   cdef', 5), 'ab…');
  assert.equal(cutStart('C:\\src\\shop', 8), '…rc\\shop');
  assert.equal(cutStart('C:\\日本', 4), '…本');
  assert.equal(cutPath('C:\\src\\shop', 9), '…\\shop');
  assert.equal(cutPath('/home/ich/shop', 4), '…hop');
  assert.equal(cutPath('C:\\src', 6), 'C:\\src');
});

test('a text of any length is cut at the right place', () => {
  assert.equal(cut('ab👩\u200d💻'.repeat(1000), 6), 'ab👩\u200d💻a…');
  assert.equal(cutStart('ab👩\u200d💻'.repeat(1000), 6), '…ab👩\u200d💻');
  assert.equal(cutPath(`C:\\${'日本\\'.repeat(1000)}shop`, 11), '…\\日本\\shop');
  assert.deepEqual(wrap('ab cd '.repeat(1000), 5, 2), ['ab cd', 'ab cd']);
});

test('a text that has to be read exactly keeps every character', () => {
  const command = '  git commit  -m "zwei  Leerzeichen und ein langes Wort"\n\nC:\\Projekte\\日本語\\sehr-lang';
  for (const width of [2, 5, 9, 20, 200]) {
    const lines = wrapExactly(command, width);
    assert.equal(lines.join(''), command.replaceAll('\n', ''), width);
    assert.ok(lines.every((line) => widthOf(line) <= width));
  }
  assert.deepEqual(wrapExactly('npm test -- haushalt', 12), ['npm test -- ', 'haushalt']);
  assert.deepEqual(wrapExactly('a\u202eb\x1b[2J\u200bc', 80), ['a<U+202E>b<U+001B>[2J<U+200B>c']);
  assert.deepEqual(wrapExactly('', 5), ['']);
});

test('text is wrapped at words, and within one only if it is too long', () => {
  assert.deepEqual(wrap('Es wird neu gestartet…', 12), ['Es wird neu', 'gestartet…']);
  assert.deepEqual(wrap('abcdefgh ij', 5), ['abcde', 'fgh', 'ij']);
  assert.deepEqual(wrap('日本語', 3), ['日', '本', '語']);
  assert.deepEqual(wrap('', 5), []);
  assert.deepEqual(wrap('abc', 0), []);
});

test('text is clipped at every edge, and no control character gets into a cell', () => {
  const grid = createGrid(6, 2);
  grid.put(-2, 0, 'abcdefghij');
  grid.put(0, 1, 'a\x1b[2Jb\n');
  assert.equal(rowText(grid, 0), 'cdefgh');
  assert.equal(rowText(grid, 1), 'a [2Jb');
  grid.put(0, 1, 'x\u202ey\u200bz\ud800\u0085\u2028');
  assert.equal(rowText(grid, 1), 'xyz\ufffd  ');
  grid.put(0, 5, 'x');
  grid.put(0, -1, 'x');
});

test('no half of a wide character is ever left', () => {
  const grid = createGrid(5, 1);
  grid.put(0, 0, '日本語');
  assert.equal(rowText(grid, 0), '日本 ');
  grid.put(1, 0, 'x');
  assert.equal(rowText(grid, 0), ' x本 ');
  grid.put(2, 0, 'y');
  assert.equal(rowText(grid, 0), ' xy  ');
  grid.put(-1, 0, '日');
  assert.equal(rowText(grid, 0), ' xy  ');
});

test('a box has its title in the border and is left out if there is no room', () => {
  const grid = createGrid(12, 3);
  grid.box(0, 0, 12, 3, 'Sessions', red);
  const drawn = ['╭─ Sessi… ─╮', '│          │', '╰──────────╯'];
  assert.deepEqual([0, 1, 2].map((y) => rowText(grid, y)), drawn);
  const small = createGrid(3, 3);
  small.box(0, 0, 1, 3, 'x', red);
  assert.equal(rowText(small, 0), '   ');
});

// What the terminal shows, one entry per cell as in the grid.
function shown(term) {
  return Array.from({ length: term.rows }, (_, y) =>
    Array.from({ length: term.cols }, (_unused, x) => {
      const cell = term.buffer.active.getLine(y).getCell(x);
      const color = (isDefault, value) => (isDefault ? null : `#${value.toString(16).padStart(6, '0')}`);
      return [
        cell.getWidth() ? cell.getChars() || ' ' : '',
        color(cell.isFgDefault(), cell.getFgColor()),
        color(cell.isBgDefault(), cell.getBgColor()),
        cell.isBold() !== 0,
      ].join('|');
    }),
  );
}

const expected = ({ cells }) =>
  cells.map((row) =>
    row.map(({ text, style }) => [text, style.fg ?? null, style.bg ?? null, Boolean(style.bold)].join('|')),
  );

// Always the same numbers, so that a failure can be repeated.
function createRandom(seed) {
  let value = seed;
  return (max) => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return Math.floor((value / 2147483648) * max);
  };
}

const pieces = ['abc', '日本', '●', ' ', '🚀x', '…', 'Übung', 'e\u0301', '│─╯', '    ', '語'];
const styles = [undefined, red, bold, onBar];

// Grids of one size, each made from the one before or anew.
function randomGrids(random) {
  // The headless terminal has at least two columns.
  const [cols, rows] = [2 + random(30), 1 + random(8)];
  const grids = [];
  for (let step = 0; step < 8; step++) {
    const grid = createGrid(cols, rows);
    if (step && random(3)) grid.cells.forEach((row, y) => row.splice(0, cols, ...grids.at(-1).cells[y]));
    for (let i = random(12); i > 0; i--) {
      grid.put(random(cols + 4) - 2, random(rows), pieces[random(pieces.length)], styles[random(4)]);
    }
    if (random(2)) grid.cursor = { x: random(cols), y: random(rows) };
    grids.push(grid);
  }
  return grids;
}

async function assertDrawn(grids, label) {
  const term = openTerminal(grids[0]);
  let before = null;
  for (const [step, grid] of grids.entries()) {
    await writeTo(term, diff(before, grid));
    assert.deepEqual(shown(term), expected(grid), `${label}, step ${step}`);
    assert.equal(term._core.coreService.isCursorHidden, !grid.cursor);
    const { cursorX, cursorY } = term.buffer.active;
    if (grid.cursor) assert.deepEqual({ x: cursorX, y: cursorY }, grid.cursor);
    before = grid;
  }
}

test('what is written for a change makes the terminal equal to the grid', async () => {
  const random = createRandom(7);
  const rounds = Array.from({ length: 150 }, () => randomGrids(random));
  await Promise.all(rounds.map((grids, round) => assertDrawn(grids, `round ${round}`)));
});

test('only what has changed is written, in one synchronized update', () => {
  const grid = (text) => {
    const made = createGrid(20, 3);
    made.put(0, 1, text, red);
    return made;
  };
  assert.equal(diff(grid('gleich'), grid('gleich')), '');
  assert.equal(diff(grid('Haus'), grid('Maus')), '\x1b[?2026h\x1b[2;1H\x1b[0;38;2;231;72;86mM\x1b[0m\x1b[?2026l');
  const size = createGrid(10, 3);
  assert.match(diff(grid('x'), size), /\x1b\[2J/);
});

// The next cells are right even if the terminal takes the character for wider or narrower than it is here.
test('after a character that terminals disagree on the cursor is set again and its neighbour drawn', async () => {
  const before = createGrid(12, 1);
  before.put(0, 0, 'abcdefghijkl');
  for (const text of ['👩\u200d💻', '☁\ufe0f', '🥲', '⏳', '◆']) {
    const after = createGrid(12, 1);
    after.put(0, 0, 'abcdefghijkl');
    after.put(2, 0, text);
    const width = widthOf(text);
    const output = diff(before, after);
    assert.ok(output.includes(`${text}\x1b[1;${3 + width}H`), text);
    const term = openTerminal({ cols: 12, rows: 1 });
    await writeTo(term, diff(null, before) + output);
    const cells = shown(term)[0].map((cell) => cell.split('|')[0]);
    assert.deepEqual(cells.slice(2 + width), 'abcdefghijkl'.slice(2 + width).split(''), text);
    assert.deepEqual(cells.slice(0, 2), ['a', 'b']);
    await writeTo(term, diff(after, before));
    assert.equal(shown(term)[0].map((cell) => cell.split('|')[0]).join(''), 'abcdefghijkl', text);
  }
});
