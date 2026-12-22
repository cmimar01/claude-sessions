const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { emptyState } = require('../client/session-list');
const { drawCockpit, layout } = require('../tui/cockpit');
const { drawDialog } = require('../tui/dialog-box');
const { createGrid } = require('../tui/grid');
const messages = require('../client/messages');
const { createForm, createMenu, createQuestion } = require('../tui/dialogs');
const { ARCHIVE_ID } = require('../tui/list');
const { samples } = require('./demo/samples');
const { menuEntries } = require('../tui/actions');

// The screens show times of the day.
process.env.TZ = 'Europe/Zurich';
const now = Date.parse('2026-12-22T15:00:00Z');
const minutes = (count) => count * 60000;
const isoBefore = (count) => new Date(now - minutes(count)).toISOString();

const session = ({ name, folder, tags, note, archived = false }, index) => ({
  id: `id-${index}`,
  name,
  cwd: `C:\\src\\${folder}`,
  tags,
  note,
  archived,
  createdAt: isoBefore(index),
});

// The state of a backend with these sessions.
function stateOf(entries) {
  const idsWith = (test) => entries.flatMap((entry, index) => (test(entry) ? [`id-${index}`] : []));
  return {
    ...emptyState,
    store: { defaultCwd: 'C:\\src', sessions: entries.map(session) },
    running: idsWith(({ state }) => state),
    busy: idsWith(({ state }) => state === 'busy'),
    attention: idsWith(({ state }) => state === 'attention'),
    outdated: idsWith(({ isOutdated }) => isOutdated),
    permissions: entries.flatMap(({ permission }, index) =>
      permission ? [{ id: `id-${index}`, since: now - minutes(2 + index), ...permission }] : [],
    ),
  };
}

const defaultView = {
  focus: 'list',
  selectedId: 'id-0',
  filter: '',
  isFiltering: false,
  scroll: 0,
  isArchiveOpen: false,
  isFullScreen: false,
};

function modelOf(entries, view, rest) {
  return {
    state: stateOf(entries),
    view: { ...defaultView, ...view },
    isLoaded: true,
    notice: null,
    dialog: null,
    message: null,
    now,
    ...rest,
  };
}

function draw(cols, rows, model) {
  const grid = createGrid(cols, rows);
  drawCockpit(grid, model);
  return grid;
}

const linesOf = ({ cells }) => cells.map((row) => row.map(({ text }) => text).join('').trimEnd());
const screen = (cols, rows, model) => linesOf(draw(cols, rows, model)).join('\n');

const many = Array.from({ length: 40 }, (_, index) => ({
  name: `Session ${index + 1}`,
  folder: `projekt-${index + 1}`,
  state: ['running', null, 'busy', 'attention'][index % 4],
}));
const fivePermissions = samples.map((sample, index) =>
  index < 5
    ? { ...sample, state: 'permission', permission: { tool: 'Bash', summary: `npm run schritt-${index + 1}` } }
    : sample,
);
const allEnded = samples.map((sample) => ({ ...sample, state: null, permission: null }));
const withoutPermission = samples.slice(1, 6);
const question = messages.endEverythingQuestion({ running: Array(6), busy: Array(2) });
const viewOf = (definition) => createQuestion(definition).view();
const notice = {
  title: 'Das Backend wurde neu gestartet',
  detail: 'Es hat sich unerwartet beendet, die Sessions ebenso. Enter setzt eine Session fort.',
  hint: 'Esc schliesst den Hinweis',
};
const claudeNotice = { ...notice, hint: 'F2 zur Liste, dort schliesst Esc' };

const longPath = `C:\\Projekte\\${'ein Ordner mit langem Namen\\'.repeat(6)}ende`;
const longCommand = `claude --append-system-prompt "${'Achte auf  doppelte Leerzeichen. '.repeat(12)}ende"`;
const longSetup = 'Vorbereitung, einmalig in C:\\src:\n  npm ci';
const launchDetail = `Arbeitsverzeichnis: ${longPath}\n\n${longSetup}\n\n${longCommand}`;

function form(definition, act = () => {}) {
  const dialog = createForm({ confirm: 'Speichern', confirmHint: 'speichern', onChange: () => {}, ...definition });
  act(dialog);
  return dialog.view();
}
const press = (dialog, ...names) => names.forEach((name) => dialog.pressKey({ name }));
const newForm = (cwd, rest, act) =>
  form(
    {
      title: 'Neue Session',
      fields: [
        { name: 'name', label: 'Name oder Link', value: 'https://tickets.example/ABC-901' },
        { name: 'note', label: 'Notiz (optional)', value: '' },
        { name: 'cwd', label: 'Arbeitsverzeichnis', value: cwd, isPath: true },
      ],
      confirm: 'Starten',
      confirmHint: 'starten',
      ...rest,
    },
    act,
  );

// Some of these only show after an answer of the backend, so they are made before.
async function createDialogs() {
  const folders = Array.from({ length: 11 }, (_, index) => `projekt-${index + 1}`);
  let completing;
  const names = createForm({
    title: 'Neue Session',
    fields: [
      { name: 'name', label: 'Name oder Link', value: '' },
      { name: 'note', label: 'Notiz (optional)', value: '' },
      { name: 'cwd', label: 'Arbeitsverzeichnis', value: 'C:\\src\\pro', isPath: true },
    ],
    confirm: 'Starten',
    confirmHint: 'starten',
    onChange: () => {},
    listFolders: () => (completing = Promise.resolve(folders)),
  });
  press(names, 'up', 'up', 'up', 'tab');
  await completing;
  await nextTurn();
  const missing = createForm({
    title: 'Neue Session',
    fields: [
      { name: 'name', label: 'Name oder Link', value: '' },
      { name: 'note', label: 'Notiz (optional)', value: '' },
      { name: 'cwd', label: 'Arbeitsverzeichnis', value: longPath, isPath: true },
    ],
    confirm: 'Starten',
    confirmHint: 'starten',
    onChange: () => {},
    onSubmit: async () => ({ text: messages.folderMissing(longPath), field: 'cwd' }),
  });
  press(missing, 'enter');
  await nextTurn();
  const { state, view } = modelOf(samples, { selectedId: 'id-3' });
  const result = messages.updateResult({
    changes: ['Claude Code: 2.1.0 → 2.2.0', 'review@beispiel: 1.4 → 1.5'],
    failures: ['doku@beispiel: Netzwerk nicht erreichbar'],
    outdatedCount: 3,
  });
  const removed = { name: samples[3].name, claudeSessionId: '0f8fad5b-d9cb-469f-a165-70867728950e' };
  const { defaultCwd, bypassPermissions } = messages.settings;
  return {
    new: newForm('C:\\src\\webclient'),
    'new-names': names.view(),
    'new-missing-folder': missing.view(),
    rename: form({ title: 'Umbenennen', fields: [{ name: 'name', label: 'Name', value: samples[4].name }] }),
    note: form({
      title: 'Notiz und Tags',
      fields: [
        { name: 'note', label: 'Notiz', value: samples[0].note },
        { name: 'tags', label: 'Tags', value: '#abc' },
      ],
    }),
    cwd: form({
      title: 'Arbeitsverzeichnis ändern',
      fields: [{ name: 'cwd', label: 'Arbeitsverzeichnis', value: 'C:\\src\\infra', isPath: true }],
      confirm: 'Ändern',
      confirmHint: 'ändern',
    }),
    'settings-new-version': form({
      title: 'Einstellungen',
      fields: [
        { name: 'defaultCwd', label: defaultCwd.label, value: 'C:\\src', isPath: true },
        {
          label: () => messages.appUpdateLabel({ state: 'available', version: '0.7.0' }),
          isAllowed: () => true,
          run: () => {},
        },
      ],
    }),
    settings: form(
      {
        title: 'Einstellungen',
        fields: [
          { name: 'defaultCwd', label: defaultCwd.label, value: 'C:\\src', isPath: true },
          { name: 'bypassPermissions', label: bypassPermissions.label, note: bypassPermissions.hint, isChecked: true },
          { label: () => 'v0.6.44 · Nach Updates suchen', isAllowed: () => true, run: () => {} },
        ],
      },
      (dialog) => press(dialog, 'down'),
    ),
    more: createMenu({ title: samples[3].name, entries: () => menuEntries(state, view.selectedId) }).view(),
    remove: viewOf(messages.removeQuestion(removed)),
    'end-everything': viewOf(question),
    'tools-result': viewOf({
      message: result.title,
      detail: result.lines.join('\n'),
      ...messages.updateResultButtons(result.outdatedCount),
    }),
    launch: viewOf({ ...messages.launchQuestion({ detail: launchDetail }), isWide: true }),
  };
}

const dialogSizes = [[80, 24], [120, 32], [200, 60]];

const usedSkills = [
  [60 * 30, 'user', 'plan-ticket', 'ABC-821'],
  [95, 'claude', 'demo:brainstorming', 'Wie soll die Seite ohne Daten aussehen?\nZwei Vorschläge.'],
  [47, 'claude', 'systematic-debugging', ''],
  [44, 'claude', 'devops-implement:relevante-repositories', 'ABC-821'],
  [30, 'claude', 'test-driven-development', 'Zuerst den Fehler nachstellen, dann die Abfrage ändern'],
  [12, 'user', 'review', 'ABC-821 --streng'],
  [2, 'claude', 'demo:übersetzen', '日本語 und Deutsch'],
].map(([age, by, skill, args]) => ({ at: isoBefore(age), by, skill, args }));
const withSkills = (view, skills) =>
  modelOf(samples, view, { skills: { entries: usedSkills, selected: usedSkills.length - 1, scroll: 0, isFocused: false, ...skills } });

// To store them anew after a wanted change: UPDATE_SCREENS=1 node --test test/tui-cockpit.test.js
const screens = {
  'list-120x32': [120, 32, modelOf(samples)],
  'claude-120x32': [120, 32, modelOf(samples, { focus: 'claude' })],
  'full-screen-120x32': [120, 32, modelOf(samples, { focus: 'claude', isFullScreen: true })],
  'archive-120x60': [120, 60, modelOf(samples, { isArchiveOpen: true, selectedId: 'id-8' })],
  'archive-header-120x32': [120, 32, modelOf(samples, { selectedId: ARCHIVE_ID })],
  'five-permissions-120x32': [120, 32, modelOf(fivePermissions)],
  'five-permissions-120x60': [120, 60, modelOf(fivePermissions)],
  'no-sessions-120x32': [120, 32, modelOf([], { selectedId: null })],
  'connecting-100x24': [100, 24, modelOf([], { selectedId: null }, { isLoaded: false })],
  'five-sessions-100x24': [100, 24, modelOf(withoutPermission)],
  'forty-sessions-100x32': [100, 32, modelOf(many, { selectedId: 'id-20', scroll: 18 })],
  'forty-sessions-200x60': [200, 60, modelOf(many, { selectedId: 'id-39' })],
  'samples-200x60': [200, 60, modelOf(samples, { selectedId: 'id-4' })],
  'list-80x24': [80, 24, modelOf(samples)],
  'list-80x60': [80, 60, modelOf(samples, { selectedId: 'id-5' })],
  'claude-80x24': [80, 24, modelOf(samples, { focus: 'claude' })],
  'one-line-of-actions-120x23': [120, 23, modelOf(samples)],
  'smallest-60x15': [60, 15, modelOf(samples)],
  'too-small-59x15': [59, 15, modelOf(samples)],
  'filtering-120x32': [120, 32, modelOf(samples, { filter: '#abc', isFiltering: true })],
  'filter-kept-120x32': [120, 32, modelOf(samples, { filter: '#abc' })],
  'filter-without-hits-120x32': [
    120,
    32,
    modelOf(samples, { filter: 'gibt es nicht', isFiltering: true, selectedId: null }),
  ],
  'take-over-120x32': [
    120,
    32,
    modelOf([], { selectedId: null }, {
      isLoaded: false,
      dialog: viewOf(messages.otherUiQuestion('gui')),
    }),
  ],
  'notice-120x32': [120, 32, modelOf(allEnded, {}, { notice })],
  'notice-100x24': [100, 24, modelOf(allEnded, {}, { notice })],
  'notice-claude-80x24': [80, 24, modelOf(allEnded, { focus: 'claude' }, { notice: claudeNotice })],
  'notice-full-screen-120x32': [
    120,
    32,
    modelOf(allEnded, { focus: 'claude', isFullScreen: true }, { notice: claudeNotice }),
  ],
  'skills-120x32': [120, 32, withSkills()],
  'skills-focus-120x32': [120, 32, withSkills({}, { selected: 1, scroll: 1, isFocused: true })],
  'skills-200x60': [200, 60, withSkills({ focus: 'claude' })],
  'skills-focus-80x24': [80, 24, withSkills({}, { isFocused: true })],
  'skills-none-120x32': [120, 32, withSkills({}, { entries: [], selected: -1 })],
  'message-120x32': [120, 32, modelOf(samples, {}, { message: 'Resume-Befehl kopiert' })],
};

function assertStored(name, cols, rows, model) {
  const file = path.join(__dirname, 'screens', `${name}.txt`);
  const drawn = `${screen(cols, rows, model)}\n`;
  if (process.env.UPDATE_SCREENS) fs.writeFileSync(file, drawn);
  assert.equal(drawn, fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), name);
}

Object.entries(screens).forEach(([name, [cols, rows, model]]) => {
  test(`the screen ${name} is as stored`, () => assertStored(name, cols, rows, model));
});

test('the screens with a dialog are as stored', async () => {
  for (const [name, dialog] of Object.entries(await createDialogs())) {
    for (const [cols, rows] of dialogSizes) {
      assertStored(`dialog-${name}-${cols}x${rows}`, cols, rows, modelOf(samples, { selectedId: 'id-3' }, { dialog }));
    }
  }
});

test('a dialog stays whole in every window, and what has the focus is visible', async () => {
  const dialogs = await createDialogs();
  for (const [cols, rows] of [[60, 15], [60, 24], [99, 16], [100, 15], [100, 24], [120, 23]]) {
    for (const [name, dialog] of Object.entries(dialogs)) {
      const label = `${name} ${cols}x${rows}`;
      const grid = draw(cols, rows, modelOf(samples, {}, { dialog }));
      const lines = linesOf(grid);
      const top = lines.findIndex((line) => line.includes(`╭─ ${dialog.title.slice(0, 12)}`));
      assert.notEqual(top, -1, label);
      dialog.buttons.forEach((button) => assert.ok(lines.some((line) => line.includes(button.label)), label));
      const hasField = dialog.rows.some(({ kind, isFocused }) => kind === 'field' && isFocused);
      assert.equal(grid.cursor !== null, hasField, label);
      assert.ok(lines.at(-1).trim().length > 0, label);
    }
  }
});

test('a long path and a long command can be read in full', async () => {
  const dialogs = await createDialogs();
  const textIn = (dialog, cols, rows) => {
    const shown = [];
    let hidden = Infinity;
    for (let scroll = 0; hidden > 0; scroll++) {
      const grid = createGrid(cols, rows);
      drawDialog(grid, { x: 0, y: 0, width: cols, height: rows }, { ...dialog, scroll });
      const lines = linesOf(grid);
      hidden = Number(lines.join('').match(/ ↓ (\d+) Zeilen? /)?.[1] ?? 0);
      // Without the empty line at the top, and the one above the buttons and these.
      const inside = lines.flatMap((line) => line.split('│')[1] ?? []).slice(1, -2);
      shown.push(...(scroll ? [inside.at(-1)] : inside));
    }
    return shown.join('');
  };
  const squeezed = (text) => text.replace(/\s+/g, '');
  for (const [cols, rows] of [[80, 24], [200, 60]]) {
    const launch = squeezed(textIn(dialogs.launch, cols, rows));
    assert.ok(launch.includes(squeezed(longCommand)), `${cols}`);
    assert.ok(launch.includes(squeezed(longPath)), `${cols}`);
    assert.ok(squeezed(textIn(dialogs['new-missing-folder'], cols, rows)).includes(squeezed(longPath)), `${cols}`);
  }
});

test('no size leads to an exception, and each has all its cells', () => {
  const models = [
    modelOf(fivePermissions, { isArchiveOpen: true, selectedId: 'id-9' }, { notice }),
    modelOf(many, { focus: 'claude' }, { dialog: viewOf({ ...question, detail: 'Zeile '.repeat(300) }) }),
    modelOf(samples, { focus: 'claude', isFullScreen: true }),
    modelOf(samples, { filter: 'x'.repeat(300), isFiltering: true, selectedId: null }),
  ];
  for (let cols = 1; cols <= 200; cols++) {
    // Every width with some heights and every height with some widths, the model changes from one to the next.
    for (let rows = 1; rows <= 60; rows += cols % 20 === 0 || cols < 5 ? 1 : 7) {
      const grid = draw(cols, rows, models[(cols + rows) % models.length]);
      const widths = grid.cells.map((row) => row.reduce((sum, { width }) => sum + width, 0));
      assert.ok(widths.every((width) => width === cols), `${cols} x ${rows}`);
    }
  }
});

test('the borders stay whole whatever a session is called', () => {
  const names = ['日本語'.repeat(30), 'a\x1b[2J\x07\r\nb', '👩\u200d💻'.repeat(40), '\u202eabc', '\ud800', ''];
  const permissionOf = (name) => ({ state: 'permission', permission: { tool: name, summary: name } });
  const entries = names.map((name) => ({ name, folder: name, note: name, tags: [name], ...permissionOf(name) }));
  for (const [cols, rows] of [[120, 32], [101, 60], [80, 24], [61, 15]]) {
    for (const selectedId of entries.map((_, index) => `id-${index}`)) {
      const grid = draw(cols, rows, modelOf(entries, { selectedId }));
      const areas = layout({ cols, rows, view: defaultView, permissionCount: entries.length });
      const { x, y, width, height } = areas.sessions;
      for (let row = y + 1; row < y + height - 1; row++) {
        assert.equal(grid.cells[row][x].text, '│');
        assert.equal(grid.cells[row][x + width - 1].text, '│');
      }
      const text = grid.cells.flat().map((cell) => cell.text).join('');
      assert.doesNotMatch(text, /[\p{Cc}\u202e]/u);
    }
  }
});

const cellAt = (grid, text) => {
  const y = linesOf(grid).findIndex((line) => line.includes(text));
  assert.notEqual(y, -1, text);
  const chars = [...text];
  const row = grid.cells[y];
  const x = row.findIndex((_, start) => chars.every((char, i) => row[start + i]?.text === char));
  return { x, y, style: row[x].style };
};
const colorOf = (grid, text) => cellAt(grid, text).style.fg;

test('the colours are those of the design', () => {
  const grid = draw(120, 32, modelOf(samples));
  assert.equal(colorOf(grid, '╭─ Sessions'), '#61d6d6');
  assert.equal(colorOf(grid, '╭─ Freigaben'), '#767676');
  assert.equal(colorOf(grid, '╭─ ABC-821'), '#767676');
  assert.equal(colorOf(grid, '■ ABC-821'), '#e74856');
  assert.equal(colorOf(grid, '● shop#38'), '#f9f1a5');
  assert.equal(colorOf(grid, '◆ Doku'), '#ff9d4d');
  assert.equal(colorOf(grid, '● Terraform'), '#16c60c');
  assert.equal(colorOf(grid, 'shop#38 Suche'), '#f2f2f2');
  assert.equal(colorOf(grid, '#shop'), '#767676');
  assert.equal(colorOf(grid, '[R]'), '#f9f1a5');
  assert.equal(colorOf(grid, 'Neu starten'), '#cccccc');
  assert.equal(colorOf(grid, '[N]'), '#f9f1a5');
  assert.equal(colorOf(grid, 'Neue Session'), '#cccccc');
  assert.equal(colorOf(grid, 'Enter öffnen'), '#f9f1a5');

  const claude = draw(120, 32, modelOf(samples, { focus: 'claude' }));
  assert.equal(colorOf(claude, '╭─ Sessions'), '#767676');
  assert.equal(colorOf(claude, '╭─ ABC-821'), '#61d6d6');
  const fullScreen = draw(120, 32, modelOf(samples, { focus: 'claude', isFullScreen: true }));
  assert.ok(fullScreen.cells[31].every(({ style }) => style.bg === '#2b2b2b'));
});

test('actions that are not possible for the selected session are greyed', () => {
  const archived = draw(120, 40, modelOf(samples, { isArchiveOpen: true, selectedId: 'id-8' }));
  assert.equal(colorOf(archived, 'Neu starten'), '#767676');
  assert.equal(colorOf(archived, 'Wiederherstellen'), '#cccccc');
  const none = draw(120, 32, modelOf([], { selectedId: null }));
  ['Umbenennen', 'Notiz und Tags', 'Neu starten', 'Forken', 'Archivieren', 'Mehr zur'].forEach((label) =>
    assert.equal(colorOf(none, label), '#767676', label),
  );
  ['TUI schliessen', 'Alles beenden'].forEach((label) => assert.equal(colorOf(none, label), '#cccccc', label));
});

test('the selected session is always visible, with a mark for what is hidden', () => {
  for (const selectedId of ['id-0', 'id-7', 'id-39']) {
    const lines = screen(120, 32, modelOf(many, { selectedId, scroll: 15 }));
    assert.match(lines, new RegExp(`▸ . Session ${Number(selectedId.slice(3)) + 1}\\b`));
  }
  const middle = screen(120, 32, modelOf(many, { selectedId: 'id-20', scroll: 18 }));
  const [, above] = middle.match(/↑ (\d+)/);
  const [, below] = middle.match(/↓ (\d+)/);
  const shown = middle.split('\n').filter((line) => /^│.{4,5}Session \d+/.test(line)).length;
  assert.equal(Number(above) + shown + Number(below), 40);
  assert.doesNotMatch(screen(120, 32, modelOf(many)), /↑ \d/);
});

test('the cursor stands behind what is being filtered for', () => {
  const grid = draw(120, 32, modelOf(samples, { filter: '#ab', isFiltering: true }));
  const { x, y } = cellAt(grid, '/ #ab');
  assert.deepEqual(grid.cursor, { x: x + 5, y });
  assert.equal(draw(120, 32, modelOf(samples, { filter: '#ab' })).cursor, null);
});

test('a notice is shown in every layout, and never without its hint', () => {
  const long = { ...notice, detail: 'Es hat sich mehrmals hintereinander beendet. '.repeat(20) };
  const views = [{}, { focus: 'claude' }, { focus: 'claude', isFullScreen: true }];
  for (const [cols, rows] of [[120, 32], [100, 24], [99, 24], [80, 24], [60, 15], [200, 60]]) {
    for (const view of views) {
      const text = screen(cols, rows, modelOf(fivePermissions, view, { notice: long }));
      const label = `${cols} x ${rows} ${JSON.stringify(view)}`;
      assert.ok(text.includes('─ Hinweis ─') && text.includes(notice.hint), label);
    }
  }
});

test('the hint of Ctrl+C is visible in a window that is too small', () => {
  assert.match(screen(50, 10, modelOf(samples, {}, { message: 'Nochmals Strg+C' })), /Nochmals Strg\+C/);
});

test('a long text is cut before it is taken apart', (t) => {
  const lengths = [];
  const { segment } = Intl.Segmenter.prototype;
  t.mock.method(Intl.Segmenter.prototype, 'segment', function (text) {
    lengths.push(text.length);
    return segment.call(this, text);
  });
  const text = 'Größe 日本 '.repeat(400);
  const fields = { name: text, note: text, tags: [text], permission: { tool: 'Bash', summary: text } };
  const entries = many.map((entry) => ({ ...entry, ...fields, state: 'permission' }));
  draw(120, 32, modelOf(entries));
  assert.ok(lengths.length > 0);
  // The right panel may show some lines of it.
  const total = lengths.reduce((sum, length) => sum + length, 0);
  assert.ok(total < 120000, `${total} characters`);
});
