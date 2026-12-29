const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { applyEvent, emptyState } = require('../client/session-list');
const { drawCockpit } = require('../tui/cockpit');
const { createGrid } = require('../tui/grid');
const { until } = require('./claude-setup');
const { asked, sessions, setup } = require('./controller-setup');
const { panelOf, pluginOf, skillPanel } = require('./plugin-setup');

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
const long = Array.from({ length: 60 }, (_, index) => entry(index, `skill-${index}`, 'ABC'));
const skills = (fields) => pluginOf('skill-history', { name: 'Skill-Verlauf', isBuiltIn: true, ...fields });
const reviews = (fields) => pluginOf('reviews', { name: 'Reviews', scope: 'app', ...fields });
const reviewPanel = panelOf((c) =>
  c.panel(
    { title: 'Reviews (2)', buttons: [c.button('Neu', c.action('new'), { key: 'n' })] },
    ['eins', 'zwei'].map((name) =>
      c.row(
        { id: name, title: `PR ${name}`, onSelect: c.action('open', name) },
        c.pill('offen', 'ok'),
        c.button('Entfernen', c.action('remove', name), { key: 'd', confirm: `${name} entfernen?` }),
      ),
    ),
  ),
);

// The controller with the plugins in its state, `panels` are their boxes by id and session.
async function open({ plugins = [skills()], histories = { a: history }, size = { cols: 200, rows: 32 }, answers } = {}) {
  const loaded = { ...histories };
  let ui;
  const change = (id, changes) => {
    const changed = ui.client.state.plugins.map((one) => (one.id === id ? { ...one, ...changes(one) } : one));
    ui.event('plugins-changed', { plugins: changed });
  };
  ui = setup({
    size,
    state: { plugins },
    answers: {
      'plugin-view': ({ plugin, id }) => (plugin === 'reviews' ? reviewPanel : id && skillPanel(loaded[id] ?? [])),
      'set-plugin-open': ({ plugin, ui: name, open: isOpen }) =>
        void change(plugin, (one) => ({ isOpen: { ...one.isOpen, [name]: isOpen } })),
      'plugin-action': { message: 'Erledigt', openLink: null, openFolder: null },
      ...answers,
    },
  });
  await tick();
  function screen() {
    const grid = createGrid(size.cols, size.rows);
    drawCockpit(grid, ui.controller.model());
    return grid.cells.map((row) => row.map(({ text }) => text).join('').trimEnd());
  }
  const lines = () => screen().map((line) => line.slice(-48));
  return {
    ...ui,
    loaded,
    screen,
    sees: (text) => screen().some((line) => line.includes(text)),
    selected: () => lines().find((line) => line.includes('▸')),
    footer: () => screen().at(-1),
    press: async (...names) => {
      for (const name of names) {
        ui.later(1000);
        ui.key(name);
        await tick();
      }
    },
    typed: async (text) => {
      ui.later(1000);
      ui.type(text);
      await tick();
    },
  };
}

describe('the column of the plugins', { concurrency: true }, () => {
  test('stands beside claude in a wide window, without taking the keys', async () => {
    const { sees, key, view, selected, footer } = await open();
    assert.ok(sees('─ Skill-Verlauf (3) ─') && sees('─ Aktionen ─'));
    assert.match(footer(), /F6 Plugins/);
    assert.equal(selected(), undefined);
    key('down');
    assert.equal(view().selectedId, 'b');
  });

  test('F6 and S lead to it, F6 and Esc back to where the keys were', async () => {
    const { press, typed, view, selected, footer, client, event } = await open();
    await press('f6');
    assert.match(selected(), /demo:brainstorming/, 'the latest one is at the bottom');
    assert.match(footer(), /↑↓ wählen {3}Enter ganz lesen {3}Esc zur Liste {3}Leertaste zuklappen/);
    await press('f6');
    assert.equal(view().focus, 'list');
    await typed('s');
    assert.equal(view().focus, 'plugins');
    await press('escape');
    assert.equal(view().focus, 'list');
    event('running-changed', { ids: ['a'] });
    await press('enter');
    assert.equal(view().focus, 'claude', client.state.running.join());
    await press('f6');
    assert.match(footer(), /Esc zurück zu Claude/);
    await press('escape');
    assert.equal(view().focus, 'claude');
  });

  test('in a narrow window it only covers claude as long as it has the keys, also in full screen', async () => {
    for (const cols of [60, 80, 120]) {
      const { press, sees, calls } = await open({ size: { cols, rows: 32 } });
      assert.ok(!sees('Skill-Verlauf'));
      assert.deepEqual(calls, [], 'nor is it loaded');
      await press('f6');
      assert.ok(sees('─ Skill-Verlauf (3) ─'), `${cols}`);
      await press('escape');
      assert.ok(!sees('Skill-Verlauf'));
    }
  });

  test('if every box is closed, going there opens the first one', async () => {
    const { press, sees, calls } = await open({ plugins: [skills({ isOpen: false })] });
    assert.ok(!sees('Skill-Verlauf'));
    await press('f6');
    assert.deepEqual(calls[0], ['set-plugin-open', { plugin: 'skill-history', ui: 'tui', open: true }]);
    assert.ok(sees('─ Skill-Verlauf (3) ─'));
    await press('space');
    assert.ok(sees('▸ + Skill-Verlauf (3)'));
    await press('enter');
    assert.ok(sees('─ Skill-Verlauf (3) ─'));
  });

  test('a box that is closed with the focus does not cover claude in a wide window', async () => {
    const { press, screen, view } = await open();
    // The right border of claude, the only one behind the list.
    const claudeEnd = () => screen()[0].lastIndexOf('╮', 200 - 42);
    await press('f6');
    const before = claudeEnd();
    assert.ok(before > 100);
    await press('space');
    assert.ok(screen()[0].includes('▸ + Skill-Verlauf (3)'));
    assert.equal(claudeEnd(), before);
    await press('escape');
    assert.equal(view().focus, 'list');
    assert.equal(screen()[0].lastIndexOf('╮'), 199, 'without the focus claude has the room');
  });

  test('Tab goes through the boxes, of which only the one with the focus gets the letters', async () => {
    const { press, typed, selected, calls } = await open({ plugins: [skills(), reviews()] });
    await press('f6');
    calls.length = 0;
    await typed('n');
    assert.deepEqual(calls, []);
    await press('tab');
    assert.match(selected(), /PR eins/);
    await typed('n');
    assert.deepEqual(calls, [['plugin-action', { plugin: 'reviews', id: null, action: 'new', value: null }]]);
    await press('tab');
    assert.match(selected(), /demo:brainstorming/);
    await press('tab', 'down');
    assert.match(selected(), /PR zwei/);
  });

  test('a button asks before if the plugin wants that, Enter runs what a row does', async () => {
    const { press, typed, calls, model } = await open({ plugins: [reviews()] });
    await press('f6', 'down');
    calls.length = 0;
    await typed('d');
    assert.match(asked(model()), /zwei entfernen\?/);
    await press('escape');
    assert.deepEqual(calls, []);
    await typed('d');
    await typed('j');
    assert.deepEqual(calls, [['plugin-action', { plugin: 'reviews', id: null, action: 'remove', value: 'zwei' }]]);
    assert.equal(model().message, 'Erledigt');
    await press('enter');
    assert.deepEqual(calls.at(-1)[1], { plugin: 'reviews', id: null, action: 'open', value: 'zwei' });
  });

  test('the links and folders of an action are opened', async () => {
    const answers = { 'plugin-action': { message: null, openLink: 'https://example.com/1', openFolder: 'C:\\src' } };
    const { press, opened } = await open({ plugins: [reviews()], answers });
    await press('f6', 'enter');
    await until(() => opened.length === 2);
    assert.deepEqual(opened, ['https://example.com/1', 'C:\\src']);
  });

  test('the session that an action has started is opened', async () => {
    const answers = { 'plugin-action': { message: null, openLink: null, openFolder: null, openSession: 'b' } };
    const { press, view, calls } = await open({ plugins: [reviews()], answers });
    await press('f6', 'enter');
    assert.deepEqual([view().focus, view().selectedId], ['claude', 'b']);
    assert.ok(calls.some(([method, { id }]) => method === 'attach' && id === 'b'));
  });

  test('whoever has gone on meanwhile stays there, and is told of the session', async () => {
    let finish;
    const answers = { 'plugin-action': () => new Promise((resolve) => (finish = resolve)) };
    const { press, type, view, model, calls, event } = await open({ plugins: [reviews()], answers });
    event('running-changed', { ids: ['a', 'b'] });
    await press('f6', 'enter', 'escape', 'down', 'enter');
    assert.deepEqual([view().focus, view().selectedId], ['claude', 'b']);
    finish({ message: 'Erledigt', openLink: null, openFolder: null, openSession: 'c' });
    await until(() => /Name c.* steht in der Liste bereit.* Erledigt/.test(model().message));
    assert.deepEqual([view().focus, view().selectedId], ['claude', 'b']);
    type('x');
    await until(() => calls.some(([method]) => method === 'write'));
    assert.deepEqual(calls.filter(([method]) => method === 'write'), [['write', { id: 'b', data: 'x' }]]);
  });

  test('Enter shows a text in full, and the place is kept', async () => {
    const { press, model, selected } = await open();
    await press('f6', 'home', 'enter');
    const { dialog } = model();
    assert.equal(dialog.title, 'demo:review');
    assert.equal(asked({ dialog }), '22.12.2026, 09:01 · von dir getippt\n\nABC-1\nund genau hinsehen');
    await press('escape');
    assert.equal(model().dialog, null);
    assert.match(selected(), /demo:review/);
  });

  test('it follows the selected session and new entries, the place stays', async () => {
    const { press, sees, event, loaded, selected } = await open({ histories: { a: history, b: [entry(5, 'nur-b')] } });
    await press('f6', 'up');
    assert.match(selected(), /plan/);
    loaded.a = [...history, entry(4, 'neu')];
    event('plugin-changed', { plugin: 'skill-history', id: 'a' });
    await tick();
    assert.ok(sees('(4)') && sees('neu'));
    assert.match(selected(), /plan/);
    await press('escape', 'down');
    assert.ok(!sees('demo:review'), 'never the entries of another session');
    await until(() => sees('nur-b'));
  });

  test('all of a long list can be reached, with a mark for what is hidden', async () => {
    const { press, selected, sees } = await open({ histories: { a: long } });
    assert.ok(sees(' ↑ 46 '));
    await press('f6', 'home');
    assert.match(selected(), /skill-0\b/);
    assert.ok(sees(' ↓ 46 '));
    await press('pagedown');
    assert.match(selected(), /skill-14\b/);
    await press('end');
    assert.match(selected(), /skill-59\b/);
  });

  test('a history goes on with new entries as long as its end is shown', async () => {
    const { press, mouse, placeOf, sees, event, loaded, selected } = await open({ histories: { a: long } });
    const { x, y } = placeOf('skill-59');
    const turn = (action) => mouse(action, x, y, { button: null });
    const add = async (name) => {
      loaded.a = [...loaded.a, entry(59, name)];
      event('plugin-changed', { plugin: 'skill-history', id: 'a' });
      await tick();
    };
    await add('neu-1');
    assert.ok(sees('neu-1'));
    turn('wheel-up');
    await add('neu-2');
    assert.ok(!sees('neu-2'), 'whoever has scrolled up stays there');
    turn('wheel-down');
    turn('wheel-down');
    assert.ok(sees('neu-2'));
    await add('neu-3');
    assert.ok(sees('neu-3'));
    await press('f6');
    assert.match(selected(), /neu-3/);
    await press('up');
    await add('neu-4');
    assert.ok(sees('neu-4'));
    assert.match(selected(), /neu-2/, 'the selection stays');
  });

  test('without a plugin that is on it says where to switch one on', async () => {
    const { press, view, model, footer } = await open({ plugins: [reviews({ isEnabled: false })] });
    await press('f6');
    assert.equal(view().focus, 'list');
    assert.match(model().message, /Kein Plugin ist eingeschaltet/);
    assert.doesNotMatch(footer(), /F6/);
  });

  test('if the last plugin is switched off the list gets the keys', async () => {
    const { press, event, view } = await open();
    await press('f6');
    event('plugins-changed', { plugins: [] });
    assert.equal(view().focus, 'list');
  });

  test('a backend that knows no plugins is no problem', async () => {
    const { client, event, press, view } = await open();
    const { plugins, ...old } = client.state;
    client.state = old;
    event('state', old);
    await press('f6');
    assert.equal(view().focus, 'list');
  });

  test('a click selects and takes the keys, a second one soon after shows the entry', async () => {
    const { click, model, later, selected, press, view } = await open();
    click('demo:review');
    assert.match(selected(), /demo:review/);
    click('Du · ABC-1');
    assert.equal(model().dialog.title, 'demo:review', 'on either of its lines');
    await press('escape');
    later(1000);
    click('Name b  ');
    assert.equal(selected(), undefined);
    assert.deepEqual([view().focus, view().selectedId], ['list', 'b']);
  });

  test('a click on a button runs it, one on a closed box opens that', async () => {
    const { click, calls, later, press } = await open({ plugins: [skills({ isOpen: false }), reviews()] });
    await press('f6');
    calls.length = 0;
    click('Neu  ');
    await tick();
    assert.deepEqual(calls[0][1], { plugin: 'reviews', id: null, action: 'new', value: null });
    later(1000);
    click('+ Skill-Verlauf');
    assert.deepEqual(calls.at(-1), ['set-plugin-open', { plugin: 'skill-history', ui: 'tui', open: true }]);
  });

  test('the actions of the plugin with the focus have a box of their own, that a click only runs with the focus', async () => {
    const { sees, press, click, calls, model, view } = await open({ plugins: [skills(), reviews()] });
    assert.ok(!sees('Aktionen: '), 'the history has none');
    calls.length = 0;
    await press('f6', 'tab');
    assert.ok(sees('─ Aktionen: Reviews ─') && sees('Neu  '));
    await press('down');
    click('Entfernen');
    assert.match(asked(model()), /zwei entfernen/);
    await press('escape', 'escape');
    assert.equal(view().focus, 'list');
    assert.ok(sees('─ Aktionen: Reviews ─'), 'nothing moves');
    click('Entfernen');
    assert.equal(model().dialog, null, 'nobody saw before which row it is');
    assert.equal(view().focus, 'plugins');
    assert.deepEqual(calls, []);
  });

  test('the wheel scrolls the box below it and leaves the selection, until the next key', async () => {
    const { mouse, placeOf, sees, selected, press, view } = await open({ histories: { a: long } });
    const { x, y } = placeOf('skill-59');
    const turn = (action, count) => Array.from({ length: count }, () => mouse(action, x, y, { button: null }));
    turn('wheel-up', 2);
    assert.ok(sees(' ↓ 2 ') && !sees('skill-59'));
    assert.equal(view().scroll, 0, 'the list stays');
    turn('wheel-up', 80);
    assert.ok(sees('skill-0 ') && sees(' ↓ 46 '));
    await press('f6', 'up');
    assert.match(selected(), /skill-58/);
  });
});

test('names and texts cannot leave the box, in any size and with any number of them', () => {
  const wild = [entry(1, 'a\x1b[2J日本語'.repeat(20), '\u202e\x07 '.repeat(50) + '日本語'.repeat(50)), entry(2, '', '\n\n')];
  const listed = applyEvent(emptyState, 'list-changed', { store: { defaultCwd: '', sessions } });
  const state = { ...listed, plugins: [skills()] };
  const view = {
    focus: 'plugins', focusBefore: 'list', selectedId: 'a', filter: '', isFiltering: false, scroll: 0, isArchiveOpen: false,
  };
  const boxOf = (id) => ({ id, name: id, title: id, isOpen: true, panel: skillPanel(wild), selected: '1', scroll: 0, isScrolled: false });
  for (const [cols, rows] of [[60, 15], [80, 24], [120, 32], [200, 60]]) {
    for (const count of [1, 3, 20]) {
      const grid = createGrid(cols, rows);
      const boxes = Array.from({ length: count }, (_, index) => boxOf(`box-${index}`));
      const plugins = { boxes, focusedId: 'box-0' };
      drawCockpit(grid, { state, view, isLoaded: true, notice: null, dialog: null, message: null, now: Date.now(), plugins });
      assert.equal(grid.cells[0].at(-1).text, '╮', `${cols} x ${rows}, ${count}`);
      assert.equal(grid.cells[1].at(-1).text, '│', `${cols} x ${rows}, ${count}`);
      assert.doesNotMatch(grid.cells.flat().map(({ text }) => text).join(''), /[\p{Cc}\u202e]/u);
    }
  }
});
