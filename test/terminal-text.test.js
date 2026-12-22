const { test } = require('node:test');
const assert = require('node:assert/strict');
const { imageNumberAt, launchableText, linkAt, pathCandidatesAt } = require('../client/terminal-text');

// Rows of a terminal that wraps at `cols` by itself, padded with spaces as in the buffer.
function wrapped(text, cols) {
  return Array.from({ length: Math.ceil(text.length / cols) }, (_, i) => ({
    text: text.slice(i * cols, (i + 1) * cols).padEnd(cols),
    isWrapped: i > 0,
  }));
}

// Rows that a program has broken itself.
const broken = (...texts) => texts.map((text) => ({ text: text.padEnd(40), isWrapped: false }));

// The position of the first occurrence of `word` within one row.
function positionOf(rows, word) {
  const row = rows.findIndex(({ text }) => text.includes(word));
  return { row, index: rows[row].text.indexOf(word) };
}

const pathsAt = (rows, word) => pathCandidatesAt(rows, positionOf(rows, word)).map(({ text }) => text);

test('a path is found from any place in it, with its line number', () => {
  const rows = broken('Siehe src/app/main.js:42:7, Zeile 42.');
  ['src', 'app', 'main', ':42'].forEach((word) => assert.ok(pathsAt(rows, word).includes('src/app/main.js:42:7'), word));
});

test('the longest candidate comes first and each occurs once', () => {
  const paths = pathsAt(broken('C:\\Eigene Dateien\\Bericht 1.txt ist da'), 'Bericht');
  assert.equal(paths[0], 'C:\\Eigene Dateien\\Bericht 1.txt ist da');
  assert.ok(paths.includes('C:\\Eigene Dateien\\Bericht 1.txt'));
  assert.equal(new Set(paths).size, paths.length);
  assert.deepEqual(paths.map(({ length }) => length), paths.map(({ length }) => length).sort((a, b) => b - a));
});

test('quotes and brackets around a path and punctuation after it do not belong to it', () => {
  for (const text of ['"lib/a.js"', "'lib/a.js'", '`lib/a.js`', '(lib/a.js).', '[lib/a.js]!', '<lib/a.js>,']) {
    assert.deepEqual(pathsAt(broken(text), 'a.js'), ['lib/a.js'], text);
  }
});

test('paths can start with the home folder, a variable or a drive after other text', () => {
  assert.ok(pathsAt(broken('in ~/notes/a b.md'), 'b.md').includes('~/notes/a b.md'));
  assert.ok(pathsAt(broken('in %APPDATA%\\x y\\z.txt'), 'z.txt').includes('%APPDATA%\\x y\\z.txt'));
  assert.ok(pathsAt(broken('Datei=D:\\x y\\z.txt'), 'z.txt').includes('D:\\x y\\z.txt'));
});

test('words without a separator or dot, links and spaces are no paths', () => {
  assert.deepEqual(pathsAt(broken('nur Text'), 'Text'), []);
  assert.deepEqual(pathsAt(broken('https://a.b/c.js'), 'c.js'), []);
  assert.deepEqual(pathCandidatesAt(broken('a/b c/d'), { row: 0, index: 3 }), []);
});

test('a path that the program has broken goes on in the row before and after', () => {
  const rows = broken('  Datei C:\\Projekte\\claude-ses', '  sions\\main.js geändert');
  assert.ok(pathsAt(rows, 'Projekte').includes('C:\\Projekte\\claude-sessions\\main.js'));
  const found = pathCandidatesAt(rows, positionOf(rows, 'sions')).find(
    ({ text }) => text === 'C:\\Projekte\\claude-sessions\\main.js',
  );
  assert.ok(found.start < 0, 'it starts in the row before');
});

test('a path broken at a space keeps the space', () => {
  const rows = broken('C:\\Eigene', 'Dateien\\a.txt');
  assert.ok(pathsAt(rows, 'Dateien').includes('C:\\Eigene Dateien\\a.txt'));
});

test('a path the terminal has wrapped is found over any number of rows', () => {
  const path = 'C:\\Projekte\\claude sessions\\backend\\snapshot.js:12';
  const rows = wrapped(`Siehe ${path}`, 15);
  assert.ok(rows.length > 3);
  rows.forEach(({ text }, row) => {
    const index = text.search(/[a-z]{2}/);
    const found = pathCandidatesAt(rows, { row, index: row === 0 ? 7 : index }).find((c) => c.text === path);
    assert.ok(found, `row ${row}`);
    assert.equal(found.start, 6 - row * 15, `row ${row}`);
  });
});

test('a link is found from any place in it without the punctuation after it', () => {
  const rows = broken('Siehe (https://a.b/c?d=1#e), danach');
  assert.deepEqual(linkAt(rows, positionOf(rows, 'c?d')), { start: 7, text: 'https://a.b/c?d=1#e' });
  assert.equal(linkAt(rows, positionOf(rows, 'danach')), null);
  assert.equal(linkAt(broken('ftp://a.b/c'), { row: 0, index: 7 }), null);
});

test('a link the terminal has wrapped is found as a whole', () => {
  const link = 'https://example.org/eine/lange/adresse';
  const rows = wrapped(`Siehe ${link} dort`, 20);
  assert.deepEqual(linkAt(rows, { row: 0, index: 8 }), { start: 6, text: link });
  assert.deepEqual(linkAt(rows, { row: 1, index: 3 }), { start: -14, text: link });
});

test('rows the terminal has not wrapped are not joined to a link', () => {
  const rows = broken('https://a.b/c', 'danach');
  assert.equal(linkAt(rows, { row: 0, index: 3 }).text, 'https://a.b/c');
  assert.equal(linkAt(rows, { row: 1, index: 3 }), null);
});

test('the number of an image is found on its placeholder only, also a wrapped one', () => {
  const rows = broken('[Image #1] und [Image #12] da');
  assert.equal(imageNumberAt(rows, { row: 0, index: 0 }), 1);
  assert.equal(imageNumberAt(rows, positionOf(rows, '#12')), 12);
  assert.equal(imageNumberAt(rows, positionOf(rows, 'und')), null);
  const split = wrapped('Siehe [Image #34]', 10);
  assert.equal(imageNumberAt(split, { row: 0, index: 8 }), 34);
  assert.equal(imageNumberAt(split, { row: 1, index: 2 }), 34);
});

test('a place outside of the text finds nothing', () => {
  const rows = broken('a/b.js');
  assert.deepEqual(pathCandidatesAt(rows, { row: 0, index: 99 }), []);
  assert.equal(linkAt(rows, { row: 0, index: 99 }), null);
  assert.deepEqual(pathCandidatesAt([{ text: '', isWrapped: false }], { row: 0, index: undefined }), []);
});

test('only a selection with a line that starts with claude can be launched', () => {
  const text = 'cd x\n  claude -n A';
  assert.equal(launchableText(text), text);
  assert.equal(launchableText('CLAUDE.exe'), 'CLAUDE.exe');
  ['claudette', 'run claude', '', null].forEach((other) => assert.equal(launchableText(other), null));
});
