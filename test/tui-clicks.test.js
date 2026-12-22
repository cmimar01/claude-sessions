const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { sessions, setup } = require('./controller-setup');

const permissions = [{ id: 'b', tool: 'Bash', summary: 'npm test', since: '2026-01-05T10:00:00.000Z' }];
const tagged = sessions.map((entry) => (entry.id === 'c' ? { ...entry, tags: ['abc', 'tests'] } : entry));
const store = { defaultCwd: '', sessions: tagged };
const many = Array.from({ length: 30 }, (_, i) => ({
  ...sessions[0],
  id: `s${i}`,
  name: `Nummer ${i + 10}`,
  createdAt: `2026-01-05T10:${59 - i}`,
}));

test('a click selects a session, a second one soon after opens it', () => {
  const ui = setup();
  ui.click('Name b  ');
  assert.deepEqual([ui.view().selectedId, ui.view().focus], ['b', 'list']);
  ui.later(600);
  ui.click('Name b  ');
  assert.equal(ui.view().focus, 'list', 'too late for a double click');
  ui.later(100);
  ui.click('Name b  ');
  assert.equal(ui.view().focus, 'claude');
});

test('two quick clicks on different sessions open none', () => {
  const ui = setup();
  ui.click('Name b  ');
  ui.click('Name c  ');
  assert.deepEqual([ui.view().selectedId, ui.view().focus], ['c', 'list']);
});

test('nothing happens if the button is let go elsewhere, or if something else has come there', () => {
  const ui = setup();
  const [b, c] = ['Name b  ', 'Name c  '].map(ui.placeOf);
  ui.mouse('down', b.x, b.y);
  ui.mouse('drag', c.x, c.y);
  ui.mouse('up', c.x, c.y);
  assert.equal(ui.view().selectedId, 'a');
  ui.mouse('down', b.x, b.y);
  ui.event('list-changed', { store: { defaultCwd: '', sessions: sessions.filter(({ id }) => id !== 'b') } });
  ui.mouse('up', b.x, b.y);
  assert.equal(ui.view().selectedId, 'a');
});

test('a click on a tag filters by it, one on the filter types there, one elsewhere keeps it', () => {
  const ui = setup({ state: { store } });
  ui.click('#tests');
  assert.deepEqual([ui.view().filter, ui.view().isFiltering, ui.view().selectedId], ['#tests', false, 'c']);
  ui.click('/ #tests');
  ui.type('x');
  assert.deepEqual([ui.view().filter, ui.view().isFiltering], ['#testsx', true]);
  ui.key('backspace');
  ui.click('Name c  ');
  assert.deepEqual([ui.view().filter, ui.view().isFiltering], ['#tests', false]);
});

test('a click on a permission goes to its session, one on the archive opens and closes it', () => {
  const ui = setup({ state: { permissions } });
  ui.click('npm test');
  assert.deepEqual([ui.view().selectedId, ui.view().focus], ['b', 'claude']);
  ui.click('Archiv (1)');
  assert.deepEqual([ui.view().focus, ui.view().isArchiveOpen], ['list', true]);
  ui.click('Archiv (1)');
  assert.equal(ui.view().isArchiveOpen, false);
});

test('a click on an action runs it, in the panel and in the single line', async () => {
  for (const size of [{ cols: 120, rows: 32 }, { cols: 120, rows: 20 }]) {
    const ui = setup({ size });
    ui.click(size.rows === 32 ? 'Archivieren' : 'A Archiv');
    await tick();
    assert.deepEqual(ui.calls.filter(([name]) => name === 'set-archived'), [['set-archived', { id: 'a', archived: true }]]);
    ui.click(size.rows === 32 ? '[N]' : 'N Neu');
    assert.equal(ui.model().dialog.title, 'Neue Session');
  }
});

test('a click on a key in the footer presses it, also on one of two', () => {
  const ui = setup();
  const { x, y } = ui.placeOf('↑↓ wählen');
  ui.click({ x: x + 1, y });
  assert.equal(ui.view().selectedId, 'b');
  ui.click({ x, y });
  assert.equal(ui.view().selectedId, 'a');
  ui.click('/ filtern   ');
  assert.equal(ui.view().isFiltering, true);
  ui.click('Esc löschen');
  assert.equal(ui.view().isFiltering, false);
  ui.click('F2 zurück zu Claude');
  assert.equal(ui.view().focus, 'claude');
  ui.click('F4 Vollbild');
  assert.equal(ui.view().isFullScreen, true);
  ui.click('F4 zurück');
  ui.click('F2 zur Liste');
  assert.deepEqual([ui.view().isFullScreen, ui.view().focus], [false, 'list']);
});

test('a click on the other side moves the focus, and starts nothing', async () => {
  const ui = setup();
  ui.click({ x: 60, y: 20 });
  assert.equal(ui.view().focus, 'claude');
  await tick();
  assert.equal(ui.calls.some(([name]) => name === 'attach'), false);
  ui.click('─ Aktionen');
  assert.equal(ui.view().focus, 'list');
  ui.key('end');
  ui.key('enter');
  ui.key('down');
  ui.click({ x: 60, y: 20 });
  assert.deepEqual([ui.view().selectedId, ui.view().focus], ['old', 'list'], 'not that of an archived session');
});

test('the wheel scrolls the list and leaves the selection, until the next key', () => {
  const ui = setup({ state: { store: { defaultCwd: '', sessions: many } } });
  for (let i = 0; i < 4; i++) ui.mouse('wheel-down', 5, 8, { button: null });
  assert.deepEqual([ui.view().scroll, ui.view().selectedId], [4, 's0']);
  ui.placeOf('Nummer 14');
  assert.throws(() => ui.placeOf('▸'));
  for (let i = 0; i < 50; i++) ui.mouse('wheel-down', 5, 8, { button: null });
  ui.placeOf('Nummer 39');
  ui.mouse('wheel-up', 5, 8, { button: null });
  assert.throws(() => ui.placeOf('Nummer 39'));
  ui.click('Nummer 35');
  assert.equal(ui.view().selectedId, 's25');
  ui.placeOf('▸');
  for (let i = 0; i < 50; i++) ui.mouse('wheel-up', 5, 8, { button: null });
  assert.equal(ui.view().scroll, 0);
  ui.key('down');
  assert.equal(ui.view().selectedId, 's26');
  ui.placeOf('▸');
});

test('fields, switches and buttons of a dialog can be clicked, and nothing behind it', async () => {
  const ui = setup({ answers: { create: 'b' } });
  const behind = ui.placeOf('Name c  ');
  ui.type('n');
  ui.later(700);
  ui.type('abcd');
  ui.click('Notiz (optional)');
  ui.type('Haus');
  const { x, y } = ui.placeOf('abcd');
  ui.click({ x: x + 2, y });
  ui.type('-');
  ui.click({ x: x + 30, y });
  ui.type('!');
  ui.click(behind);
  ui.placeOf('ab-cd!');
  ui.placeOf('Haus');
  ui.click('Arbeitsverzeichnis');
  ui.type('C:\\x');
  ui.click('Starten');
  await tick();
  assert.deepEqual(ui.calls.find(([name]) => name === 'create')[1], { name: 'ab-cd!', cwd: 'C:\\x', note: 'Haus' });

  const settings = setup();
  settings.type('e');
  settings.click('[ ]');
  settings.placeOf('[x]');
  settings.click('Abbrechen');
  assert.equal(settings.model().dialog, null);
});

test('questions and menus take clicks, the footer of a dialog too', async () => {
  const ui = setup({ state: { running: ['a'] } });
  ui.type('m');
  ui.click('Endgültig entfernen');
  await tick();
  assert.match(ui.model().dialog.rows[0].text, /entfernen\?/);
  ui.click('Abbrechen');
  await tick();
  assert.equal(ui.calls.some(([name]) => name === 'remove'), false);
  ui.later(700);
  ui.type('q');
  assert.ok(ui.model().dialog);
  ui.click('Esc abbrechen');
  assert.equal(ui.model().dialog, null);
});

test('a click that was meant for something else does nothing', async () => {
  const ui = setup({ state: { running: ['a'] } });
  void ui.controller.confirmTakeOver('gui');
  ui.click('Abbrechen');
  assert.ok(ui.model().dialog, 'the question has only just come');
  ui.later(700);
  const { x, y } = ui.placeOf('Abbrechen');
  ui.mouse('down', x, y);
  ui.key('escape');
  ui.mouse('up', x, y);
  assert.equal(ui.view().focus, 'list');
  ui.click('Name b  ');
  assert.equal(ui.view().selectedId, 'a', 'right after the dialog');
  ui.later(700);
  ui.click('Name b  ', { button: 2 });
  assert.equal(ui.view().selectedId, 'a', 'only the left button');
  ui.click('Name b  ');
  assert.equal(ui.view().selectedId, 'b');
});

test('in a window that is too small the mouse does nothing', () => {
  const ui = setup({ size: { cols: 50, rows: 10 } });
  ui.click({ x: 5, y: 5 });
  ui.mouse('wheel-down', 5, 5, { button: null });
  assert.equal(ui.view().selectedId, 'a');
});
