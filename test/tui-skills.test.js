const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { applyEvent, emptyState } = require('../client/session-list');
const { drawCockpit } = require('../tui/cockpit');
const { createGrid } = require('../tui/grid');
const { until } = require('./claude-setup');
const { asked, sessions, setup } = require('./controller-setup');

const entry = (minute, skill, args = '', by = 'claude') => ({
  at: new Date(2026, 11, 22, 9, minute).toISOString(),
  skill,
  args,
  by,
});
const history = [
  entry(1, 'demo:review', 'ABC-1\nund genau hinsehen', 'user'),
  entry(2, 'plan'),
  entry(3, 'demo:brainstorming', 'Login'),
];
const store = (shown) => ({ defaultCwd: '', sessions, ...(shown !== undefined && { skillHistoryShown: { tui: shown } }) });

// The controller with the histories of the sessions by id.
async function open({ histories = { a: history }, shown, ...options } = {}) {
  const loaded = { ...histories };
  const answers = { 'skill-history': ({ id }) => loaded[id] ?? [], ...options.answers };
  const ui = setup({ ...options, answers, state: { store: store(shown), ...options.state } });
  await tick();
  const { cols, rows } = options.size ?? { cols: 120, rows: 32 };
  function screen() {
    const grid = createGrid(cols, rows);
    drawCockpit(grid, ui.controller.model());
    return grid.cells.map((row) => row.map(({ text }) => text).join('').trimEnd());
  }
  return {
    ...ui,
    loaded,
    screen,
    sees: (text) => screen().some((line) => line.includes(text)),
    selected: () => screen().slice(18).find((line) => line.includes('▸')),
    footer: () => screen().at(-1),
    press: async (...names) => {
      names.forEach((name) => ui.key(name));
      await tick();
    },
    typeS: async () => {
      ui.later(700);
      ui.type('s');
      await tick();
    },
  };
}

describe('the history of the skills', { concurrency: true }, () => {
  test('S shows it instead of the actions, and once more brings them back', async () => {
    const { typeS, sees, calls, footer, selected } = await open();
    assert.ok(sees('Skill-Verlauf              [S]') && sees('─ Aktionen ─'));
    await typeS();
    assert.ok(sees('─ Skill-Verlauf (3) ─') && !sees('─ Aktionen ─'));
    assert.deepEqual(calls, [
      ['set-skill-history-shown', { ui: 'tui', shown: true }],
      ['skill-history', { id: 'a' }],
    ]);
    assert.match(selected(), /demo:brainstorming/, 'the latest one is at the top');
    assert.match(footer(), /↑↓ wählen {3}Enter ganz lesen {3}S Aktionen {3}Esc zur Liste/);
    calls.length = 0;
    await typeS();
    assert.ok(sees('─ Aktionen ─'));
    assert.deepEqual(calls, [['set-skill-history-shown', { ui: 'tui', shown: false }]]);
    assert.match(footer(), /Enter öffnen/);
  });

  test('it is there again at the next start, with the focus in the list', async () => {
    const { sees, view, key, footer, press, selected } = await open({ shown: true });
    assert.ok(sees('─ Skill-Verlauf (3) ─'));
    assert.match(footer(), /Enter öffnen {3}\/ filtern {3}S Aktionen {3}Tab Skills/);
    assert.equal(selected(), undefined);
    await press('tab');
    assert.ok(selected());
    key('tab');
    key('down');
    assert.equal(view().selectedId, 'b');
  });

  test('Enter shows the arguments in full, and closes them', async () => {
    const { typeS, press, model, later, selected } = await open();
    await typeS();
    await press('down', 'down', 'down');
    assert.match(selected(), /demo:review/);
    await press('enter');
    const { dialog } = model();
    assert.equal(dialog.title, 'demo:review');
    assert.equal(asked({ dialog }), '22.12.2026, 09:01 · von dir getippt\n\nABC-1\nund genau hinsehen');
    later(1000);
    await press('enter');
    assert.equal(model().dialog, null);
    assert.match(selected(), /demo:review/, 'the place is kept');
    later(1000);
    await press('up', 'enter');
    assert.match(asked(model()), /Ohne Argumente/);
  });

  test('Esc goes back to the list, where Enter opens the session again', async () => {
    const { typeS, press, view, sees, later } = await open();
    await typeS();
    await press('escape');
    assert.ok(sees('─ Skill-Verlauf (3) ─'));
    later(1000);
    await press('enter');
    assert.equal(view().focus, 'claude');
  });

  test('without a skill it says so, and the list keeps the keys', async () => {
    const { typeS, press, sees, view, footer } = await open({ histories: {} });
    await typeS();
    assert.ok(sees('Noch kein Skill benutzt.') && sees('─ Skill-Verlauf (0) ─'));
    assert.match(footer(), /Enter öffnen/);
    await press('tab', 'down');
    assert.equal(view().selectedId, 'b');
  });

  test('it follows the selected session and new skills, the place stays', async () => {
    const { press, sees, event, loaded, selected, calls } = await open({ shown: true, histories: { a: history, b: [entry(5, 'nur-b')] } });
    await press('tab', 'down');
    assert.match(selected(), /plan/);
    loaded.a = [...history, entry(4, 'neu')];
    event('skill-history-changed', { id: 'a' });
    await tick();
    assert.ok(sees('(4)') && sees('neu'));
    assert.match(selected(), /plan/);
    calls.length = 0;
    await press('escape', 'down');
    assert.ok(!sees('demo:review'), 'never the skills of another session');
    await until(() => sees('nur-b'));
    assert.deepEqual(calls, [['skill-history', { id: 'b' }]]);
  });

  test('S without a selected session leaves the keys with the list', async () => {
    const { key, typeS, sees, view, footer } = await open();
    key('end');
    assert.equal(view().selectedId, 'archive');
    await typeS();
    assert.ok(sees('─ Skill-Verlauf ─'));
    assert.doesNotMatch(footer(), /zur Liste/);
    key('up');
    assert.equal(view().selectedId, 'c');
  });

  test('S keeps the keys with the list until there are skills, also if loading fails', async () => {
    let answer;
    const load = () => new Promise((resolve, reject) => (answer = { resolve, reject }));
    const { typeS, key, view, footer, event, selected } = await open({ answers: { 'skill-history': load } });
    await typeS();
    assert.doesNotMatch(footer(), /zur Liste/);
    answer.reject(new Error('kaputt'));
    await tick();
    event('skill-history-changed', { id: 'a' });
    answer.resolve(history);
    await tick();
    assert.equal(selected(), undefined, 'too late to take the focus');
    key('down');
    assert.equal(view().selectedId, 'b');
  });

  test('the letters and / work in it as in the list', async () => {
    const { typeS, type, calls, press, view, later } = await open();
    await typeS();
    calls.length = 0;
    later(1000);
    type('r');
    await tick();
    assert.deepEqual(calls, [['restart', { id: 'a' }]]);
    type('/');
    type('Haus');
    await press('down');
    assert.equal(view().filter, 'Haus');
    assert.equal(view().selectedId, 'c');
  });

  test('all of a long history can be reached, with a mark for what is hidden', async () => {
    const long = Array.from({ length: 30 }, (_, index) => entry(index, `skill-${index}`));
    const { press, selected, sees } = await open({ shown: true, histories: { a: long } });
    assert.ok(sees(' ↓ 24 '));
    await press('tab', 'end');
    assert.match(selected(), /skill-0\b/);
    assert.ok(sees(' ↑ 24 '));
    await press('pageup');
    assert.match(selected(), /skill-6\b/);
    await press('home');
    assert.match(selected(), /skill-29\b/);
  });

  test('in a window without the panel S says why nothing happens', async () => {
    const { typeS, model, calls } = await open({ size: { cols: 120, rows: 23 } });
    await typeS();
    assert.equal(model().message, 'Für den Skill-Verlauf ist das Fenster zu niedrig');
    assert.deepEqual(calls, []);
  });

  test('a backend that is new to this UI is asked again', async () => {
    const { controller, client, calls } = await open({ shown: true });
    calls.length = 0;
    controller.handleEvent('state', client.state, client.state);
    await tick();
    assert.deepEqual(calls.filter(([method]) => method === 'skill-history'), [['skill-history', { id: 'a' }]]);
  });
});

test('the line of a low window does not offer what it has no room for', () => {
  const state = applyEvent(emptyState, 'list-changed', { store: store() });
  const view = { focus: 'list', selectedId: 'a', filter: '', isFiltering: false, scroll: 0, isArchiveOpen: false };
  const grid = createGrid(200, 23);
  drawCockpit(grid, { state, view, isLoaded: true, notice: null, dialog: null, message: null, now: Date.now(), skills: null });
  const line = grid.cells.at(-2).map(({ text }) => text).join('');
  assert.match(line, /M Mehr {2}P Tools/);
});

test('names and arguments cannot leave the panel', () => {
  const wild = [entry(1, 'a\x1b[2J日本語'.repeat(20), '\u202e\x07 '.repeat(50) + '日本語'.repeat(50)), entry(2, '', '\n\n')];
  const state = applyEvent(emptyState, 'list-changed', { store: store() });
  const view = { focus: 'list', selectedId: 'a', filter: '', isFiltering: false, scroll: 0, isArchiveOpen: false };
  for (const [cols, rows] of [[60, 24], [80, 24], [100, 24], [120, 32], [200, 60]]) {
    const grid = createGrid(cols, rows);
    const skills = { entries: wild, selected: 0, scroll: 0, isFocused: true };
    drawCockpit(grid, { state, view, isLoaded: true, notice: null, dialog: null, message: null, now: Date.now(), skills });
    const top = grid.cells.findIndex((row) => row.map(({ text }) => text).join('').includes('─ Skill-Verlauf (2) ─'));
    const right = grid.cells[top].findIndex(({ text }) => text === '╮');
    for (let y = top + 1; y < rows - 2; y++) assert.equal(grid.cells[y][right].text, '│', `${cols} x ${rows}`);
    assert.doesNotMatch(grid.cells.flat().map(({ text }) => text).join(''), /[\p{Cc}\u202e]/u);
  }
});

const long = Array.from({ length: 30 }, (_, index) => entry(index, `skill-${index}`, 'ABC'));

test('a click selects a skill and takes the keys, a second one soon after shows it in full', async () => {
  const { click, model, later, selected, footer, view, press } = await open({ shown: true });
  click('plan');
  assert.match(selected(), /plan/);
  assert.match(footer(), /Enter ganz lesen/);
  later(600);
  click('demo:review');
  assert.match(selected(), /demo:review/);
  assert.equal(model().dialog, null);
  click('Du · ABC-1');
  assert.equal(model().dialog.title, 'demo:review', 'on either of its lines');
  later(1000);
  await press('escape');
  later(1000);
  click('Name b  ');
  assert.equal(selected(), undefined);
  assert.equal(view().selectedId, 'b');
  await press('down');
  assert.equal(view().selectedId, 'c', 'the list has the keys again');
});

test('a click beside the skills gives them the keys and keeps the place, without skills the list keeps them', async () => {
  const { click, placeOf, selected, press } = await open({ shown: true });
  await press('tab', 'down');
  click('─ Skill-Verlauf');
  assert.match(selected(), /plan/);
  const { y } = placeOf('demo:review');
  click({ x: 3, y: y + 2 });
  assert.match(selected(), /plan/);
  const empty = await open({ shown: true, histories: {} });
  empty.click('Noch kein Skill');
  await empty.press('down');
  assert.equal(empty.view().selectedId, 'b');
});

test('a click on Tab in the footer and one in the terminal move the keys', async () => {
  const { click, selected, view } = await open({ shown: true });
  click('Tab Skills');
  assert.match(selected(), /demo:brainstorming/);
  click({ x: 60, y: 20 });
  assert.equal(view().focus, 'claude');
  assert.equal(selected(), undefined);
});

test('the wheel scrolls the skills and leaves the selection, until the next key', async () => {
  const { mouse, placeOf, sees, selected, press, view } = await open({ shown: true, histories: { a: long } });
  const { x, y } = placeOf('skill-29');
  const turn = (action, count) => Array.from({ length: count }, () => mouse(action, x, y, { button: null }));
  turn('wheel-down', 2);
  assert.ok(sees(' ↑ 2 ') && !sees('skill-29'));
  assert.equal(view().scroll, 0, 'the list stays');
  turn('wheel-down', 50);
  assert.ok(sees('skill-0 ') && sees(' ↑ 24 '));
  await press('tab');
  assert.equal(selected(), undefined);
  await press('down');
  assert.match(selected(), /skill-28/);
  turn('wheel-down', 50);
  turn('wheel-up', 50);
  assert.ok(sees('skill-29'));
});

test('the wheel also reaches the end if the oldest skill is selected', async () => {
  const { mouse, placeOf, sees, press } = await open({ shown: true, histories: { a: long } });
  await press('tab', 'end');
  const { x, y } = placeOf('skill-0 ');
  mouse('wheel-up', x, y, { button: null });
  assert.ok(sees(' ↑ 23 '));
});
