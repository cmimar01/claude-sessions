const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { asked, running, sessions, setup } = require('./controller-setup');
const { pluginOf } = require('./plugin-setup');

const BEHIND_MS = 1000;
const connected = { ...running, store: { defaultCwd: 'C:\\src', sessions } };

// The controller with an open list. `press` takes names of keys, and texts to type with a quote before them.
function setupDialogs({ state, folders = {}, ...options } = {}) {
  const answers = { 'list-dir': ({ path }) => folders[path] ?? [], ...options.answers };
  const ui = setup({ ...options, state: { ...connected, ...state }, answers });
  const changes = () => ui.calls.filter(([method]) => !['list-dir', 'view', 'attach'].includes(method));
  const fields = () => {
    const rows = ui.model().dialog.rows.filter(({ kind }) => kind === 'field');
    return Object.fromEntries(rows.map(({ label, field }) => [label, field.value]));
  };
  const focused = () => {
    const { rows, buttons } = ui.model().dialog;
    return (rows.find(({ isFocused }) => isFocused) ?? buttons.find(({ isSelected }) => isSelected))?.label;
  };
  const pressOne = (name) => {
    if (name.startsWith("'")) ui.type(name.slice(1));
    else ui.key(name.replace('shift+', ''), { shift: name.startsWith('shift+') });
  };
  const press = (...names) => names.forEach(pressOne);
  // What a call answers has arrived after some turns.
  const settled = async () => {
    for (let i = 0; i < 12; i++) await tick();
  };
  return { ...ui, changes, fields, focused, press, settled };
}

// Folders that are only listed once `answer` is called.
function slowFolders() {
  const waiting = [];
  return {
    listDir: () => new Promise((resolve) => waiting.push(resolve)),
    asked: () => waiting.length,
    answer: (names) => waiting.shift()(names),
  };
}

function setupSlow({ answers, ...options } = {}) {
  const slow = slowFolders();
  return { ...setupDialogs({ ...options, answers: { ...answers, 'list-dir': slow.listDir } }), slow };
}

const withSession = (id) => {
  const created = { id, name: id, createdAt: '2026-02-01', cwd: 'C:\\src' };
  return { store: { defaultCwd: 'C:\\src', sessions: [...sessions, created] } };
};

test('N makes a session of what is typed and opens it', async () => {
  const ui = setupDialogs({ answers: { create: 'neu' } });
  ui.press("'n");
  assert.equal(ui.model().dialog.title, 'Neue Session');
  assert.deepEqual(ui.fields(), { 'Name oder Link': '', 'Notiz (optional)': '', Arbeitsverzeichnis: 'C:\\src' });
  // Letters, also those that are a command in the list or an answer.
  ui.press("' https://tickets.example/ABC-901 ", 'tab', "'jq/xar n", ...Array(4).fill('shift+tab'));
  assert.equal(ui.focused(), 'Arbeitsverzeichnis');
  ui.press("'\\web", 'enter');
  ui.event('list-changed', withSession('neu'));
  await ui.settled();
  const [[method, params], ...others] = ui.changes();
  assert.deepEqual([method, others], ['create', []]);
  assert.deepEqual(params, { name: 'https://tickets.example/ABC-901', cwd: 'C:\\src\\web', note: 'jq/xar n' });
  assert.equal(ui.model().dialog, null);
  assert.deepEqual([ui.view().selectedId, ui.view().focus], ['neu', 'claude']);
  assert.ok(ui.calls.some(([called, { id } = {}]) => called === 'attach' && id === 'neu'));
});

test('a folder that is missing is named, and nothing typed is lost', async () => {
  const ui = setupDialogs();
  ui.press("'n", "'Eins", 'tab', 'tab', "'\\weg\\", 'shift+tab', 'enter');
  await ui.settled();
  assert.match(asked(ui.model()), /Ordner nicht gefunden: C:\\src\\weg$/m);
  assert.equal(ui.focused(), 'Arbeitsverzeichnis');
  assert.equal(ui.fields()['Name oder Link'], 'Eins');
  ui.press('backspace');
  assert.doesNotMatch(asked(ui.model()), /nicht gefunden/);
  assert.equal(ui.changes().length, 1);
});

test('what fails is said in the dialog, which stays open', async () => {
  const ui = setupDialogs({ answers: { create: new Error('Platte voll'), rename: new Error('Geht nicht') } });
  ui.press("'n", 'enter');
  await ui.settled();
  assert.match(asked(ui.model()), /Platte voll/);
  ui.press('escape');
  ui.later(BEHIND_MS);
  ui.press("'u", "'!", 'enter');
  await ui.settled();
  assert.match(asked(ui.model()), /Geht nicht/);
  assert.equal(ui.fields().Name, 'Name a!');
  assert.equal(ui.model().notice, null);
});

test('Esc and Ctrl+C close every dialog without a change', async () => {
  for (const letter of 'nuomeq') {
    for (const close of [(ui) => ui.press('escape'), (ui) => ui.ctrlC()]) {
      const ui = setupDialogs();
      ui.press(`'${letter}`);
      assert.notEqual(ui.model().dialog, null, letter);
      if ('nuoe'.includes(letter)) ui.press("'geändert", 'tab', "' ", "'mehr");
      close(ui);
      await ui.settled();
      assert.deepEqual([ui.model().dialog, ui.changes(), ui.left], [null, [], []], letter);
    }
  }
  const ui = setupDialogs();
  ui.press("'n", "'verworfen", 'escape');
  ui.later(BEHIND_MS);
  ui.press("'n");
  assert.equal(ui.fields()['Name oder Link'], '');
});

test('the function keys do nothing in a dialog', async () => {
  const ui = setupDialogs({ state: { attention: ['b'] } });
  ui.press("'u", 'f2', 'f3', 'f4');
  ui.key('q', { ctrl: true });
  await ui.settled();
  assert.deepEqual([ui.view().focus, ui.view().selectedId, ui.fields().Name], ['list', 'a', 'Name a']);
  assert.deepEqual(ui.calls, []);
});

test('U renames, but not to nothing and not without a change', async () => {
  const ui = setupDialogs();
  ui.press("'u", "' neu ", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), [['rename', { id: 'a', name: 'Name a neu' }]]);
  assert.equal(ui.model().dialog, null);
  ui.later(BEHIND_MS);
  ui.press("'u", 'enter');
  await ui.settled();
  assert.equal(ui.model().dialog, null);
  ui.later(BEHIND_MS);
  ui.press("'u", ...Array(10).fill('backspace'), 'enter');
  await ui.settled();
  assert.match(asked(ui.model()), /braucht einen Namen/);
  assert.equal(ui.changes().length, 1);
});

test('O sends only the field that has changed', async () => {
  const ui = setupDialogs();
  ui.press("'o");
  assert.deepEqual(ui.fields(), { Notiz: 'Haus', Tags: '' });
  ui.press('tab', "'#eins zwei", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes().splice(0), [['set-tags', { id: 'a', text: '#eins zwei' }]]);
  ui.calls.length = 0;
  ui.later(BEHIND_MS);
  ui.press("'o", "'boot", 'tab', "'x", 'backspace', 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), [['set-note', { id: 'a', note: 'Hausboot' }]]);
});

test('another tag can be typed right after those that are there', async () => {
  const [first, ...others] = sessions;
  const ui = setupDialogs({ state: { store: { sessions: [{ ...first, tags: ['eins', 'zwei'] }, ...others] } } });
  ui.press("'o", 'tab', "'#drei", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), [['set-tags', { id: 'a', text: '#eins #zwei #drei' }]]);
});

test('a paste goes into the field as one line and presses nothing', async () => {
  const ui = setupDialogs();
  ui.press("'u");
  ui.paste('eins\r\nzwei\n');
  assert.equal(ui.fields().Name, 'Name aeins zwei');
  ui.press('escape');
  ui.later(BEHIND_MS);
  ui.press("'q");
  ui.paste('j');
  await ui.settled();
  assert.notEqual(ui.model().dialog, null);
  assert.deepEqual(ui.changes(), []);
});

test('Tab completes a path, then names what is possible, then goes on', async () => {
  const folders = {
    'C:\\': ['src', 'Windows'],
    'C:\\src\\': ['shop', 'web-api', 'web-client'],
    'C:\\src\\shop\\': [],
  };
  const ui = setupDialogs({ folders });
  const names = () => ui.model().dialog.rows.find(({ kind }) => kind === 'names')?.names;
  const path = () => ui.fields().Arbeitsverzeichnis;
  const tab = async () => {
    ui.press('tab');
    await ui.settled();
  };
  ui.press("'n", 'tab', 'tab');
  await tab();
  assert.equal(path(), 'C:\\src\\');
  ui.press("'W");
  await tab();
  assert.equal(path(), 'C:\\src\\web-');
  assert.deepEqual(names(), ['web-api', 'web-client']);
  assert.equal(ui.focused(), 'Arbeitsverzeichnis');
  await tab();
  assert.equal(ui.focused(), 'Starten');
  ui.press('shift+tab', "'c");
  assert.equal(names(), undefined);
  await tab();
  assert.equal(path(), 'C:\\src\\web-client\\');
  await tab();
  assert.equal(ui.focused(), 'Starten');
  // Relative, so nobody knows from where.
  ui.press('shift+tab', ...Array(30).fill('backspace'), "'web");
  await tab();
  assert.equal(ui.focused(), 'Starten');
});

test('an answer for a path that has changed since is ignored, and Enter waits for the one it needs', async () => {
  const folders = { 'C:\\': ['src'], 'C:\\src\\': ['webclient'] };
  const ui = setupDialogs({ folders, answers: { create: 'neu' }, state: withSession('neu') });
  ui.press("'n", 'tab', 'tab', 'tab', "'\\w");
  await ui.settled();
  assert.equal(ui.fields().Arbeitsverzeichnis, 'C:\\src\\w');
  ui.press('tab', 'enter');
  await ui.settled();
  assert.equal(ui.changes()[0][1].cwd, 'C:\\src\\webclient');
});

test('the switch for administrator rights is only there where they can be had', async () => {
  const without = setupDialogs();
  without.press("'e");
  assert.doesNotMatch(asked(without.model()), /Als Administrator/);
  const ui = setupDialogs({ state: { canRunAsAdmin: true } });
  ui.press("'e", 'down', 'down', "' ", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), [['set-run-as-admin', { enabled: true }]]);
});

test('E changes the settings, the switch with the space bar', async () => {
  const ui = setupDialogs();
  ui.press("'e");
  assert.match(asked(ui.model()), /--dangerously-skip-permissions/);
  assert.doesNotMatch(asked(ui.model()), /Augenschonend/);
  ui.press('down', "' ", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), [['set-bypass-permissions', { enabled: true }]]);
  ui.later(BEHIND_MS);
  ui.press("'e", "'\\neu", 'down', "'  ", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes().slice(1), [['set-default-cwd', { cwd: 'C:\\src\\neu' }]]);
});

test('M offers what the context menu of the window does and has no letter yet, under the same conditions', () => {
  const ui = setupDialogs({ state: { running: ['b'], outdated: ['b', 'c'] } });
  const entries = () => ui.model().dialog.rows.map(({ label, isAllowed }) => [label, isAllowed]);
  ui.press("'m");
  assert.deepEqual(entries(), [
    ['Resume-Befehl kopieren', true],
    ['Ordner öffnen', true],
    ['Session beenden', false],
    ['Arbeitsverzeichnis ändern…', true],
    ['Veraltete Sessions neu starten (2)', true],
    ['Endgültig entfernen…', true],
  ]);
  const { name } = sessions[0];
  assert.equal(ui.model().dialog.title, name);
  // The arrows leave out what is not possible, and its letter does nothing.
  ui.press('down', 'down', "'b");
  assert.equal(ui.focused(), 'Arbeitsverzeichnis ändern…');
  ui.press('up', 'up', 'up');
  assert.equal(ui.focused(), 'Endgültig entfernen…');
  ui.event('running-changed', { ids: ['a'] });
  assert.deepEqual(entries()[2], ['Session beenden', true]);
});

test('the entries of the menu do what they say, by letter and with Enter', async () => {
  const linked = sessions.map((entry) => ({ ...entry, link: 'https://tickets.example/ABC-1' }));
  const state = { ...running, outdated: ['a'], store: { sessions: linked } };
  const choose = async (...keys) => {
    const ui = setupDialogs({ state, answers: { 'resume-command': 'claude --resume x' } });
    ui.press("'m", ...keys);
    await ui.settled();
    assert.equal(ui.model().dialog, null, keys.join());
    return ui;
  };
  const copying = await choose("'k");
  assert.deepEqual(copying.copied, ['claude --resume x']);
  assert.equal(copying.model().message, 'Resume-Befehl kopiert');
  assert.deepEqual((await choose('enter')).copied, ['claude --resume x']);
  assert.deepEqual((await choose("'O")).opened, ['C:\\src']);
  assert.deepEqual((await choose('down', 'down', 'enter')).opened, ['https://tickets.example/ABC-1']);
  assert.deepEqual((await choose("'b")).changes(), [['stop', { id: 'a' }]]);
  assert.deepEqual((await choose("'n")).changes(), [['restart-outdated', undefined]]);
});

test('a folder that cannot be opened is reported', async () => {
  const ui = setupDialogs({ answers: { openPath: 'nicht gefunden' } });
  ui.press("'m", "'o");
  await ui.settled();
  assert.match(ui.model().notice.detail, /C:\\src liess sich nicht öffnen: nicht gefunden/);
});

test('what an entry of the menu reports is drawn, also if nothing else changes after the answer', async () => {
  for (const [letter, answers, message] of [
    ["'e", {}, '«Name a» entfernt'],
    ["'k", { 'resume-command': 'claude --resume a' }, 'Resume-Befehl kopiert'],
  ]) {
    const ui = setupDialogs({ answers });
    ui.press("'m", letter);
    if (ui.model().dialog) ui.press("'j");
    await ui.settled();
    assert.equal(ui.drawnMessage(), message);
  }
});

test('removing is asked first, and only J or the choice of it removes', async () => {
  for (const keys of [["'n"], ['enter'], ['escape'], ['left', 'right', 'enter']]) {
    const ui = setupDialogs();
    ui.press("'m", "'e");
    assert.match(asked(ui.model()), /Session "Name a" endgültig aus der Liste entfernen\?/);
    assert.equal(ui.focused(), 'Abbrechen');
    ui.press(...keys);
    await ui.settled();
    assert.deepEqual([ui.changes(), ui.model().dialog], [[], null], keys.join());
  }
  for (const keys of [["'j"], ["'J"], ['left', 'enter'], ['tab', 'enter'], ['up', 'enter']]) {
    const ui = setupDialogs();
    ui.press("'m", "'e", ...keys);
    await ui.settled();
    assert.deepEqual(ui.changes(), [['remove', { id: 'a' }]], keys.join());
  }
});

test('the working directory changes only to another one', async () => {
  const wrong = new Error('Pfad nicht gefunden: C:\\src\\weg');
  const answers = { 'set-cwd': ({ cwd }) => (cwd.endsWith('weg') ? Promise.reject(wrong) : null) };
  const ui = setupDialogs({ answers });
  ui.press("'m", "'v", "'\\", 'enter');
  await ui.settled();
  assert.deepEqual([ui.changes(), ui.model().dialog], [[], null]);
  ui.later(BEHIND_MS);
  ui.press("'m", "'v", "'\\weg", 'enter');
  await ui.settled();
  assert.match(asked(ui.model()), /Pfad nicht gefunden: C:\\src\\weg/);
  ui.press(...Array(3).fill('backspace'), "'web", 'enter');
  await ui.settled();
  assert.deepEqual(ui.changes().at(-1), ['set-cwd', { id: 'a', cwd: 'C:\\src\\web' }]);
  assert.match(ui.model().message, /startet im neuen Arbeitsverzeichnis neu/);
});

test('a key that is held when its dialog opens types nothing into it and answers nothing', async () => {
  const ui = setupDialogs();
  ui.press("'n");
  ui.later(500);
  for (let i = 0; i < 20; i++) {
    ui.press("'n");
    ui.later(33);
  }
  assert.equal(ui.fields()['Name oder Link'], '');
  ui.press("'nna");
  ui.later(700);
  ui.press("'nn");
  assert.equal(ui.fields()['Name oder Link'], 'ann');

  const known = setupDialogs({ repeatMs: 300 });
  known.press("'n");
  known.later(400);
  known.controller.handleInput({ type: 'text', text: 'n', raw: 'n', isRepeat: true });
  known.later(400);
  known.press("'n");
  assert.equal(known.fields()['Name oder Link'], 'n');

  const menu = setupDialogs();
  menu.press("'m", 'end', 'up', 'enter');
  assert.match(asked(menu.model()), /entfernen/);
  menu.press('left');
  menu.controller.handleInput({ type: 'key', name: 'enter', isRepeat: true });
  await menu.settled();
  assert.deepEqual(menu.changes(), []);
  assert.notEqual(menu.model().dialog, null);
});

test('letters that come together with the one that opens a dialog go into it', () => {
  const ui = setupDialogs();
  ui.type('uxyz');
  assert.equal(ui.fields().Name, 'Name axyz');
});

test('what is typed behind a dialog reaches neither the list nor claude', async () => {
  const ui = setupDialogs({ answers: { create: 'neu' }, state: withSession('neu') });
  ui.press("'n", 'enter');
  ui.type('zu früh');
  await ui.settled();
  assert.equal(ui.view().focus, 'claude');
  ui.calls.length = 0;
  ui.press("'x", 'enter');
  ui.paste('Text');
  ui.later(300);
  ui.press("'y");
  await ui.settled();
  assert.deepEqual(ui.calls.filter(([method]) => method === 'write'), []);
  ui.press('f2');
  assert.equal(ui.view().focus, 'list');

  const list = setupDialogs();
  list.press("'u", 'escape', 'escape', "'ar/", 'enter');
  await list.settled();
  assert.deepEqual([list.changes(), list.view().focus, list.view().isFiltering], [[], 'list', false]);
});

test('if its session disappears, a dialog closes and says so', async () => {
  for (const letter of ["'u", "'o", "'m"]) {
    const ui = setupDialogs();
    ui.press(letter);
    ui.event('list-changed', { store: { sessions: sessions.slice(1) } });
    assert.equal(ui.model().dialog, null);
    assert.equal(ui.model().message, '«Name a» gibt es nicht mehr');
    ui.press("'a", 'enter');
    assert.equal(ui.model().message, '«Name a» gibt es nicht mehr');
    await ui.settled();
    assert.deepEqual(ui.changes(), []);
  }
  const asking = setupDialogs();
  asking.press("'m", "'e");
  asking.event('list-changed', { store: { sessions: sessions.slice(1) } });
  await asking.settled();
  assert.deepEqual([asking.model().dialog, asking.changes()], [null, []]);
  const other = setupDialogs();
  other.press("'n");
  other.event('list-changed', { store: { sessions: sessions.slice(1) } });
  assert.notEqual(other.model().dialog, null);
});

test('if the backend goes, a dialog closes, and what was typed for a new session stays', async () => {
  const ui = setupDialogs();
  ui.press("'n", "'Eins", 'tab', "'Zwei");
  ui.event('close');
  ui.event('connection-changed', { status: 'restarting', wasLost: true });
  assert.equal(ui.model().dialog, null);
  assert.match(ui.model().message, /nicht verbunden/);
  ui.later(BEHIND_MS);
  ui.press("'n");
  assert.equal(ui.model().dialog, null);
  ui.later(BEHIND_MS);
  ui.event('connection-changed', { status: 'connected', wasLost: true });
  ui.event('state', {});
  ui.press("'n");
  assert.deepEqual(Object.values(ui.fields()), ['Eins', 'Zwei', 'C:\\src']);
  ui.press('escape');
  ui.later(BEHIND_MS);
  ui.press("'n");
  assert.equal(ui.fields()['Name oder Link'], '');
});

test('the question before taking over survives the loss of a backend that it is about', () => {
  const ui = setupDialogs();
  void ui.controller.confirmTakeOver('gui');
  ui.event('connection-changed', { status: 'connecting', wasLost: true });
  assert.notEqual(ui.model().dialog, null);
});

test('the tools are updated while everything else goes on, and P shows the result', async () => {
  let end;
  const ui = setupDialogs({ answers: { 'update-tools': () => new Promise((resolve) => (end = resolve)) } });
  ui.press("'p");
  await ui.settled();
  assert.deepEqual([ui.model().notice.title, ui.model().notice.detail], ['Aktualisiere…', 'Versionen lesen']);
  ui.event('update-tools-progress', { text: '1/3 Claude Code' });
  assert.equal(ui.model().notice.detail, '1/3 Claude Code');
  ui.press('down', 'escape');
  ui.later(BEHIND_MS);
  ui.press("'p");
  assert.equal(ui.view().selectedId, 'b');
  assert.equal(ui.changes().length, 1);
  assert.match(ui.model().message, /läuft noch/);

  const result = { changes: ['Claude Code: 1 → 2'], failures: [], outdatedCount: 2 };
  ui.event('update-tools-ended', { result });
  end(result);
  await ui.settled();
  assert.equal(ui.model().dialog, null, 'nothing opens by itself');
  assert.equal(ui.model().notice.title, 'Tools aktualisiert');
  assert.match(ui.model().notice.detail, /^1 neue Version, 2 Sessions starten neu$/);
  ui.later(BEHIND_MS);
  ui.press("'p");
  assert.match(asked(ui.model()), /Claude Code: 1 → 2/);
  ui.press('enter');
  await ui.settled();
  assert.equal(ui.model().notice, null);
});

test('a result has nothing to answer, and Esc in the list drops one', async () => {
  const ui = setupDialogs();
  const result = { changes: [], failures: [], outdatedCount: 0 };
  ui.event('update-tools-ended', { result });
  ui.press("'p");
  assert.deepEqual(ui.model().dialog.buttons.map(({ label }) => label), ['Schliessen']);
  ui.press("'j");
  assert.notEqual(ui.model().dialog, null);
  ui.press('enter');
  await ui.settled();
  assert.deepEqual([ui.model().dialog, ui.model().notice, ui.changes()], [null, null, []]);
  ui.event('update-tools-ended', { result: { error: 'Versionen nicht lesbar' } });
  assert.equal(ui.model().notice.detail, 'Versionen nicht lesbar');
  ui.later(BEHIND_MS);
  ui.press('escape');
  assert.equal(ui.model().notice, null);
});

const plan = { cwd: 'C:\\src', setup: [], claudeLine: 'claude -c', detail: 'Arbeitsverzeichnis: C:\\src\n\nclaude -c' };

test('commands are started only after they were shown, and never by what is being typed', async () => {
  const answers = { 'launch-plan': plan, launch: 'neu' };
  const ui = setupDialogs({ answers, state: withSession('neu') });
  ui.press('enter');
  void ui.controller.launchFromText('a', 'claude -c');
  await ui.settled();
  assert.match(asked(ui.model()), /^Befehle als neue Session starten\?\n\nArbeitsverzeichnis/);
  assert.equal(ui.focused(), 'Abbrechen');
  ui.press("'ja", 'enter');
  assert.notEqual(ui.model().dialog, null);
  ui.later(BEHIND_MS);
  ui.press("'j");
  await ui.settled();
  assert.deepEqual(ui.changes(), [['launch-plan', { id: 'a', text: 'claude -c' }], ['launch', { id: 'a', plan }]]);
  assert.deepEqual([ui.view().selectedId, ui.view().focus], ['neu', 'claude']);
});

test('without a command there is only an explanation, and long ones scroll', async () => {
  const none = setupDialogs();
  void none.controller.launchFromText('a', 'nichts');
  await none.settled();
  assert.match(asked(none.model()), /Keine claude-Zeile/);

  const detail = Array.from({ length: 60 }, (_, index) => `Zeile ${index}`).join('\n');
  const ui = setupDialogs({ answers: { 'launch-plan': { ...plan, detail } } });
  void ui.controller.launchFromText('a', 'x');
  await ui.settled();
  ui.later(BEHIND_MS);
  ui.press('down', 'down', 'pagedown', 'up');
  assert.ok(ui.model().dialog.scroll > 10);
  ui.press('end', 'down');
  const last = ui.model().dialog.scroll;
  ui.press('home', 'up');
  assert.equal(ui.model().dialog.scroll, 0);
  assert.ok(last > 30 && last < 62);
  assert.equal(ui.focused(), 'Abbrechen');
});

const available = { state: 'available', installed: '1.0.0', version: '1.1.0' };
const downloading = { ...available, state: 'downloading', percent: 40 };
const installing = { ...available, state: 'installing' };
const pids = [process.pid, process.ppid];
const installCall = (endSessions) => ['install-app-update', { pids, restart: false, endSessions }];

test('a new version is offered in the list, V asks and then installs', async () => {
  const ui = setupDialogs({ state: { busy: ['a'], appUpdate: available } });
  assert.equal(ui.model().notice.title, 'Version 1.1.0 ist da');
  assert.match(ui.model().notice.hint, /^V aktualisiert/);
  ui.press("'v");
  assert.match(asked(ui.model()), /^Auf Version 1\.1\.0 aktualisieren und alle Sessions beenden\?/);
  assert.match(asked(ui.model()), /\n\n3 Session\(s\) laufen, 1 davon/);
  ui.press('enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), []);
  ui.later(BEHIND_MS);
  ui.press("'v", "'j");
  await ui.settled();
  assert.deepEqual(ui.changes(), [installCall(true)]);
  ui.event('app-update-changed', downloading);
  assert.equal(ui.model().notice.title, 'Version 1.1.0 wird geladen (40 %)');
});

test('the UI goes only when the backend has ended for the update, not before', () => {
  const ui = setupDialogs();
  ui.event('app-update-changed', installing);
  assert.equal(ui.model().notice.title, 'Version 1.1.0 wird installiert…');
  assert.deepEqual(ui.left, []);
  ui.event('connection-changed', { status: 'updating', wasLost: false });
  assert.equal(ui.left.length, 1);
  assert.equal(ui.left[0][0], 0);
  assert.match(ui.left[0][1], /wird jetzt auf Version 1\.1\.0 aktualisiert\. Danach/);
});

test('without running sessions the update is asked too, as one letter alone must not end the UI', async () => {
  const ui = setupDialogs({ state: { running: [] } });
  ui.event('app-update-changed', available);
  ui.press("'v");
  assert.equal(asked(ui.model()), 'Version 1.1.0 ist da. Client und Backend jetzt aktualisieren?');
  assert.equal(ui.focused(), 'Abbrechen');
  ui.press("'j");
  await ui.settled();
  assert.deepEqual(ui.changes(), [installCall(false)]);
});

test('a session that is new after the download is asked about, and typing is no answer to it', async () => {
  const refusal = Object.assign(new Error('Es laufen noch Sessions.'), { code: 'sessions-running' });
  const install = ({ endSessions }) => {
    if (endSessions) return null;
    ui.event('running-changed', { ids: ['a'] });
    throw refusal;
  };
  const ui = setupDialogs({ state: { running: [] }, answers: { 'install-app-update': install } });
  ui.event('app-update-changed', available);
  ui.press("'v", "'j");
  await ui.settled();
  assert.match(asked(ui.model()), /alle Sessions beenden\?\n\n1 Session/);
  ui.press("'j");
  await ui.settled();
  assert.equal(ui.changes().length, 1);
  ui.later(BEHIND_MS);
  ui.press("'j");
  await ui.settled();
  assert.deepEqual(ui.changes(), [installCall(false), installCall(true)]);
});

test('whatever is asked again after the first answer takes no answer from what is being typed', async () => {
  const ui = setupDialogs({ state: { appUpdate: available } });
  const answers = [];
  ui.client.installAppUpdate = async ({ confirm }) => {
    for (let i = 0; i < 2; i++) answers.push(await confirm());
  };
  ui.press("'v", "'j");
  await ui.settled();
  ui.press("'x", "'j");
  await ui.settled();
  assert.deepEqual(answers, [true]);
  ui.later(BEHIND_MS);
  ui.press("'n");
  await ui.settled();
  assert.deepEqual(answers, [true, false]);
});

test('an update that fails is told once, a check in the background that fails is not', async () => {
  const failed = { ...available, state: 'failed', message: 'Kein Netz' };
  let fail;
  const install = () => new Promise((_resolve, reject) => (fail = () => reject(new Error('Kein Netz'))));
  const ui = setupDialogs({ answers: { 'install-app-update': install } });
  ui.event('app-update-changed', { state: 'checking', installed: '1.0.0' });
  ui.event('app-update-changed', { state: 'failed', installed: '1.0.0', message: 'Kein Netz' });
  assert.equal(ui.model().notice, null);
  ui.event('app-update-changed', available);
  ui.press("'v", "'j");
  await ui.settled();
  ui.event('app-update-changed', failed);
  fail();
  await ui.settled();
  assert.equal(ui.model().notice.title, 'Update auf 1.1.0 fehlgeschlagen');
  assert.equal(ui.model().notice.detail, 'Kein Netz');
  ui.later(BEHIND_MS);
  ui.press('escape');
  assert.equal(ui.model().notice, null);
});

test('an update that is refused says why and stays on offer', async () => {
  const refusal = Object.assign(new Error('Plugins werden gerade aktualisiert.'), { code: 'update-running' });
  const ui = setupDialogs({ answers: { 'install-app-update': refusal } });
  ui.event('app-update-changed', available);
  ui.press("'v", "'j");
  await ui.settled();
  assert.equal(ui.model().notice.detail, 'Plugins werden gerade aktualisiert.');
  ui.later(BEHIND_MS);
  ui.press('escape');
  assert.equal(ui.model().notice.title, 'Version 1.1.0 ist da');
});

test('a backend of another version is only replaced after a question', async () => {
  const ui = setupDialogs();
  const answer = ui.controller.confirmReplace({ version: '0.9.0', running: 2, busy: 1 });
  assert.match(asked(ui.model()), /Backend der Version 0\.9\.0 mit 2 Session\(s\)/);
  assert.equal(ui.focused(), 'Abbrechen');
  ui.later(BEHIND_MS);
  ui.press("'j");
  assert.equal(await answer, true);
});

test('the settings look for a new version, and Esc in the list puts the notice away', async () => {
  const ui = setupDialogs();
  ui.event('app-update-changed', { state: 'current', installed: '1.0.0' });
  ui.press("'e", 'up', 'up', 'up');
  assert.equal(ui.focused(), 'v1.0.0 · aktuell');
  ui.press('enter');
  await ui.settled();
  assert.deepEqual(ui.changes(), [['check-app-update', undefined]]);
  ui.event('app-update-changed', { state: 'checking', installed: '1.0.0' });
  ui.press('enter');
  assert.equal(ui.changes().length, 1);
  ui.event('app-update-changed', available);
  ui.press('enter');
  assert.match(asked(ui.model()), /^Auf Version 1\.1\.0 aktualisieren/);
  ui.press('escape');
  ui.later(BEHIND_MS);
  ui.press('escape');
  assert.equal(ui.model().notice, null);
  ui.press("'v");
  assert.notEqual(ui.model().dialog, null);
});

test('without a word about updates from the backend nothing of them appears', () => {
  const ui = setupDialogs();
  ui.press("'v");
  assert.deepEqual([ui.model().dialog, ui.model().notice], [null, null]);
  ui.press("'e");
  assert.equal(ui.model().dialog.rows.some(({ kind }) => kind === 'entry'), false);
});

// Opens the plugin from the settings.
async function setupPlugin(fields) {
  const plugin = pluginOf('probe', { name: 'Probe', isEnabled: false, ...fields });
  const ui = setupDialogs({ state: { plugins: [plugin] }, answers: { 'scan-plugins': { folder: 'C:\\plugins' } } });
  ui.press("'e");
  const steps = ui.model().dialog.rows.filter(({ kind }) => kind !== 'gap' && kind !== 'text').length;
  for (let i = 0; i < steps && ui.focused() !== 'Plugins…'; i++) ui.press('down');
  assert.equal(ui.focused(), 'Plugins…');
  ui.press('enter');
  await ui.settled();
  return ui;
}

test('the settings lead to the plugins, whose folder can be opened there', async () => {
  const ui = await setupPlugin();
  assert.equal(ui.model().dialog.title, 'Plugins');
  ui.press("'o");
  await ui.settled();
  assert.deepEqual(ui.opened, ['C:\\plugins']);
});

test('switching on a plugin asks first, its other settings are saved with it', async () => {
  const settings = [{ name: 'command', label: 'Befehl', type: 'text', hint: '', default: '', value: 'nvim' }];
  for (const [answer, enabled] of [["'n", false], ["'j", true]]) {
    const ui = await setupPlugin({ settings });
    ui.press("'1");
    assert.deepEqual(ui.fields(), { Befehl: 'nvim' });
    ui.calls.length = 0;
    ui.press('space', 'enter');
    await ui.settled();
    assert.match(asked(ui.model()), /«Probe» einschalten\?[^]*mit deinen Rechten/);
    ui.press(answer);
    await ui.settled();
    assert.deepEqual(ui.changes(), enabled ? [['set-plugin-enabled', { plugin: 'probe', enabled: true }]] : []);
  }
});

test('a plugin that cannot run says why instead', async () => {
  const ui = await setupPlugin({ problem: 'plugin.json ist kein gültiges JSON' });
  ui.press("'1");
  assert.match(asked(ui.model()), /kein gültiges JSON/);
});

test('news take no rows from claude if only he is shown', () => {
  const size = { cols: 90, rows: 24 };
  const ui = setupDialogs({ size });
  ui.press('enter');
  ui.calls.length = 0;
  ui.event('app-update-changed', available);
  assert.deepEqual(ui.calls.filter(([method]) => method === 'resize'), []);
  assert.equal(ui.model().notice.isNews, true);
});

test('Esc also takes back an Enter that waits for the names of the folders', async () => {
  for (const close of [(ui) => ui.press('escape'), (ui) => ui.ctrlC(), (ui) => ui.event('close')]) {
    for (const keys of [["'n", 'tab', 'tab'], ["'m", "'v"]]) {
      const ui = setupSlow({ answers: { create: 'neu' } });
      ui.press(...keys, "'\\web", 'tab', 'enter');
      await ui.settled();
      assert.ok(ui.model().dialog.hints.some(([key, text]) => key === 'Enter' && text === 'wartet auf den Pfad…'));
      close(ui);
      ui.slow.answer(['webclient']);
      await ui.settled();
      assert.deepEqual([ui.model().dialog, ui.changes()], [null, []]);
    }
  }
});

test('Enter does not wait for names that nobody needs any more', async () => {
  const typedOn = setupSlow({ answers: { create: 'neu' } });
  typedOn.press("'n", 'tab', 'tab', 'tab', "'\\neu", 'enter');
  await typedOn.settled();
  assert.equal(typedOn.changes()[0][1].cwd, 'C:\\src\\neu');

  const left = setupSlow({ answers: { create: 'neu' } });
  left.press("'n", 'tab', 'tab', 'tab', 'up', 'enter');
  await left.settled();
  assert.equal(left.changes()[0][1].cwd, 'C:\\src');

  const again = setupSlow();
  again.press("'n", 'tab', 'tab', 'tab', "'\\w", 'tab');
  assert.equal(again.slow.asked(), 2);
  again.slow.answer(['src']);
  await again.settled();
  assert.equal(again.fields().Arbeitsverzeichnis, 'C:\\src\\w');
  again.slow.answer(['web']);
  await again.settled();
  assert.equal(again.fields().Arbeitsverzeichnis, 'C:\\src\\web\\');
});

test('N before there is a backend leaves nothing behind that hides the default folder', async () => {
  const ui = setupDialogs({ state: { store: { defaultCwd: '', sessions: [] } } });
  ui.event('connection-changed', { status: 'connecting', wasLost: false });
  ui.press("'n");
  assert.equal(ui.model().dialog, null);
  ui.later(BEHIND_MS);
  ui.event('connection-changed', { status: 'connected', wasLost: false });
  ui.event('list-changed', { store: connected.store });
  ui.event('state', ui.client.state);
  ui.press("'n");
  assert.equal(ui.fields().Arbeitsverzeichnis, 'C:\\src');
});

test('a draft survives being opened again without a change, also without a backend', async () => {
  const ui = setupDialogs();
  const reconnect = () => {
    ui.event('connection-changed', { status: 'connected', wasLost: true });
    ui.event('state', ui.client.state);
    ui.later(BEHIND_MS);
  };
  const lose = () => {
    ui.event('close');
    ui.event('connection-changed', { status: 'restarting', wasLost: true });
    ui.later(BEHIND_MS);
  };
  ui.press("'n", "'Eins");
  lose();
  ui.press("'n");
  reconnect();
  ui.press("'n");
  lose();
  reconnect();
  ui.press("'n");
  assert.equal(ui.fields()['Name oder Link'], 'Eins');
});

test('Enter twice creates one session', async () => {
  const ui = setupDialogs({ answers: { create: () => new Promise(() => {}) } });
  ui.press("'n", "'Eins", 'enter', 'enter', 'tab', "'x", 'enter');
  ui.press('up', 'enter');
  await ui.settled();
  assert.equal(ui.changes().length, 1);
  assert.deepEqual(Object.values(ui.fields()), ['Eins', '', 'C:\\src']);
});

test('a session that was already being created at Esc is not opened, but the user is told', async () => {
  let create;
  const answers = { create: () => new Promise((resolve) => (create = resolve)) };
  const ui = setupDialogs({ answers });
  ui.press("'n", "'Eins", 'enter');
  await ui.settled();
  ui.press('escape');
  assert.equal(ui.model().dialog, null);
  ui.event('list-changed', withSession('neu'));
  create('neu');
  await ui.settled();
  assert.equal(ui.model().message, '«neu» wurde noch angelegt');
  assert.deepEqual([ui.view().focus, ui.view().selectedId], ['list', 'a']);
});

test('a dialog that comes by itself waits for the open one, whose text stays', async () => {
  const ui = setupDialogs({ answers: { 'launch-plan': plan, launch: 'b' } });
  ui.press("'n", "'Eins");
  void ui.controller.launchFromText('a', 'x');
  await ui.settled();
  assert.equal(ui.model().dialog.title, 'Neue Session');
  assert.equal(ui.fields()['Name oder Link'], 'Eins');
  ui.later(BEHIND_MS);
  ui.press('escape');
  await ui.settled();
  assert.match(asked(ui.model()), /Befehle als neue Session/);
  ui.press("'j");
  await ui.settled();
  assert.equal(ui.changes().length, 1, 'typed before it was seen');
  ui.later(BEHIND_MS);
  ui.press("'j");
  await ui.settled();
  assert.equal(ui.changes().at(-1)[0], 'launch');
});

test('a dialog that waits comes after the question that follows the open one', async () => {
  const ui = setupDialogs({ answers: { 'launch-plan': plan } });
  ui.press("'m");
  void ui.controller.launchFromText('a', 'x');
  await ui.settled();
  ui.press("'e");
  await ui.settled();
  assert.match(asked(ui.model()), /endgültig/);
  ui.press("'n");
  await ui.settled();
  assert.match(asked(ui.model()), /Befehle als neue Session/);
});

test('a dialog about a session closes or no longer comes if the session or the backend goes', async () => {
  const gone = { store: { sessions: sessions.slice(1) } };
  for (const isWaiting of [false, true]) {
    for (const lose of [(ui) => ui.event('list-changed', gone), (ui) => ui.event('close')]) {
      const ui = setupDialogs({ answers: { 'launch-plan': plan } });
      if (isWaiting) ui.press("'n");
      let hasEnded = false;
      void ui.controller.launchFromText('a', 'x').then(() => (hasEnded = true));
      await ui.settled();
      lose(ui);
      await ui.settled();
      assert.ok(hasEnded);
      if (ui.model().dialog) ui.press('escape');
      await ui.settled();
      assert.deepEqual([ui.model().dialog, ui.changes().length], [null, 1]);
    }
  }
});

test('a take-over does not wait, and what it closes counts as not answered', async () => {
  const ui = setupDialogs();
  ui.press("'m", "'e");
  const takingOver = ui.controller.confirmTakeOver('gui');
  assert.match(asked(ui.model()), /Hierher wechseln/);
  ui.later(BEHIND_MS);
  ui.press("'j");
  assert.equal(await takingOver, true);
  await ui.settled();
  assert.deepEqual([ui.model().dialog, ui.changes()], [null, []]);

  const typing = setupDialogs();
  typing.press("'n", "'Eins");
  void typing.controller.confirmTakeOver('gui');
  typing.later(BEHIND_MS);
  typing.press("'n");
  assert.match(typing.model().message, /Dialog davor wurde .* geschlossen/);
  typing.later(BEHIND_MS);
  typing.press("'n");
  assert.equal(typing.fields()['Name oder Link'], 'Eins');
});

test('Ctrl+C that is held closes the dialog and not the UI behind it', () => {
  const ui = setupDialogs();
  ui.press("'n");
  for (let i = 0; i < 30; i++) {
    ui.ctrlC();
    ui.later(33);
  }
  assert.deepEqual([ui.model().dialog, ui.left], [null, []]);
  ui.later(BEHIND_MS);
  ui.ctrlC();
  assert.deepEqual(ui.left, []);
  ui.ctrlC();
  assert.equal(ui.left.length, 1);
});
