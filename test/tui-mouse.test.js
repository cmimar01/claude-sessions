const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EOL } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { openSession, paneOf } = require('./claude-pane-setup');
const { until } = require('./claude-setup');

const osc52 = (text, kind = 'c') => `\x1b]52;${kind};${Buffer.from(text).toString('base64')}\x07`;

// With the mouse counted from the first cell of the pane, and what it shows on the screen of the user.
async function openPane(t, output, options) {
  const ui = await openSession(t, options);
  const place = () => paneOf(ui);
  const print = async (data) => {
    ui.print('a', data);
    await ui.settled();
  };
  const mouse = (action, x, y, modifiers) => ui.mouse(action, x + place().x, y + place().y, modifiers);
  const click = (x, y, modifiers) => ['down', 'up'].forEach((action) => mouse(action, x, y, modifiers));
  await print(output);
  return {
    ...ui,
    place,
    print,
    mouse,
    click,
    doubleClick: (x, y) => [1, 2].forEach(() => click(x, y)),
    select: (from, to) => {
      mouse('down', ...from);
      mouse('drag', ...to);
      mouse('up', ...to);
    },
    selected: () => ui.controller.model().selected,
    message: () => ui.controller.model().message,
    launch: () => ui.controller.model().canLaunch,
    sent: async () => {
      await ui.settled();
      return ui.written.splice(0).map(([, data]) => data);
    },
  };
}

const wantsMouse = '\x1b[?1002h\x1b[?1006h';

test('claude gets the mouse in the protocol and the form that it has asked for', async (t) => {
  const events = [
    ['down', 2, 3, { ctrl: true }],
    ['drag', 3, 3],
    ['drag', 3, 3],
    ['up', 3, 3],
    ['down', 5, 6, { button: 2 }],
    ['up', 5, 6, { button: 2 }],
    ['move', 7, 8, { button: null }],
  ];
  const right = ['\x1b[<2;6;7M', '\x1b[<2;6;7m'];
  const expected = {
    '\x1b[?1000h\x1b[?1006h': ['\x1b[<16;3;4M', '\x1b[<0;4;4m', ...right],
    '\x1b[?1002h\x1b[?1006h': ['\x1b[<16;3;4M', '\x1b[<32;4;4M', '\x1b[<0;4;4m', ...right],
    '\x1b[?1003h\x1b[?1006h': ['\x1b[<16;3;4M', '\x1b[<32;4;4M', '\x1b[<0;4;4m', ...right, '\x1b[<35;8;9M'],
    '\x1b[?1000h': ['\x1b[M0#$', '\x1b[M#$$', '\x1b[M"&\'', '\x1b[M#&\''],
    '\x1b[?9h\x1b[?1006h': ['\x1b[<0;3;4M', '\x1b[<2;6;7M'],
  };
  const pane = await openPane(t, '');
  for (const [modes, sent] of Object.entries(expected)) {
    await pane.print(`\x1bc${modes}`);
    assert.equal(pane.controller.wantsMovement(), modes.includes('1003'));
    events.forEach((event) => pane.mouse(...event));
    assert.deepEqual(await pane.sent(), sent, JSON.stringify(modes));
  }
  assert.deepEqual([pane.copied, pane.selected()], [[], []]);
});

test('what begins in the pane ends at its edge, what begins elsewhere never gets there', async (t) => {
  const pane = await openPane(t, wantsMouse);
  const { cols, rows } = pane.place();
  pane.mouse('down', 4, 5);
  pane.mouse('drag', -20, 7);
  pane.mouse('drag', 500, 500);
  pane.mouse('up', -3, 500);
  assert.deepEqual(await pane.sent(), ['\x1b[<0;5;6M', '\x1b[<32;1;8M', `\x1b[<32;${cols};${rows}M`, `\x1b[<0;1;${rows}m`]);
  for (const [x, y] of [[-10, 5], [-1, 5], [5, -1], [5, rows], [cols, 5]]) {
    pane.mouse('down', x, y);
    pane.mouse('drag', 5, 5);
    pane.mouse('up', 5, 5);
    pane.mouse('move', x, y, { button: null });
  }
  assert.deepEqual(await pane.sent(), []);
});

test('in the older form no cell is reported that it cannot name, but every press ends', async (t) => {
  const pane = await openPane(t, '\x1b[?1002h', { cols: 200 });
  pane.click(94, 0);
  assert.deepEqual(await pane.sent(), ['\x1b[M \x7f!', '\x1b[M#\x7f!']);
  pane.click(95, 0);
  assert.deepEqual(await pane.sent(), []);
  pane.mouse('down', 90, 0);
  pane.mouse('up', 150, 0);
  assert.deepEqual(await pane.sent(), ['\x1b[M {!', '\x1b[M#\x7f!']);
});

test('a button that is held ends if its pane goes, its end gets lost or the size changes', async (t) => {
  const pane = await openPane(t, wantsMouse, { cols: 90 });
  pane.mouse('down', 4, 5);
  pane.key('f2', '\x1bOQ');
  assert.deepEqual(await pane.sent(), ['\x1b[<0;5;6M', '\x1b[<0;5;6m']);
  pane.key('f2', '\x1bOQ');
  pane.mouse('drag', 6, 6);
  pane.mouse('up', 6, 6);
  assert.deepEqual(await pane.sent(), []);

  pane.mouse('down', 4, 5);
  pane.later(1000);
  pane.mouse('down', 8, 9);
  pane.mouse('up', 8, 9);
  assert.deepEqual(await pane.sent(), ['\x1b[<0;5;6M', '\x1b[<0;5;6m', '\x1b[<0;9;10M', '\x1b[<0;9;10m']);

  pane.later(1000);
  pane.mouse('down', 80, 5);
  pane.resize(70, 32);
  await delay(60);
  await pane.sent();
  pane.mouse('up', 80, 5);
  assert.deepEqual(await pane.sent(), ['\x1b[<0;68;6m']);

  pane.later(1000);
  pane.mouse('down', 4, 5);
  await pane.print('\x1b[?1002l');
  pane.mouse('up', 4, 5);
  assert.deepEqual(await pane.sent(), ['\x1b[<0;5;6M']);
});

test('dragging selects text of the pane over lines, and letting go copies it', async (t) => {
  const pane = await openPane(t, 'eins zwei\r\n日本 drei\r\nvier');
  pane.mouse('down', 5, 0);
  assert.deepEqual(pane.selected(), []);
  pane.mouse('drag', 1, 1);
  assert.deepEqual(pane.selected(), [{ y: 0, from: 5, to: 82 }, { y: 1, from: 0, to: 2 }]);
  assert.deepEqual(pane.copied, []);
  pane.mouse('drag', -30, 2);
  pane.mouse('up', -30, 2);
  assert.deepEqual(pane.copied, [`zwei${EOL}日本 drei${EOL}v`]);
  assert.match(pane.message(), /kopiert/);
  assert.deepEqual(await pane.sent(), []);
  await pane.draw();
  const { x, y } = pane.place();
  const line = pane.screen.buffer.active.getLine(y);
  assert.deepEqual([x + 4, x + 5].map((col) => line.getCell(col).getBgColor()), [0, 0x2f5f86].map((c) => (c ? c : -1)));
  pane.click(3, 0);
  assert.deepEqual(pane.selected(), [], 'a click ends it');
  assert.equal(pane.copied.length, 1);
});

test('a selection stays on its text while claude writes and the button is held', async (t) => {
  const lines = (from, to) => Array.from({ length: to - from }, (_, i) => `\r\nZeile ${from + i}`).join('');
  const pane = await openPane(t, lines(0, 100));
  const { rows } = pane.place();
  pane.mouse('down', 0, 10);
  pane.mouse('drag', 7, 11);
  const [first] = [100 - rows + 10];
  await pane.print(lines(100, 105));
  assert.deepEqual(pane.selected(), [{ y: 5, from: 0, to: 82 }, { y: 6, from: 0, to: 8 }]);
  pane.mouse('up', 7, 11);
  assert.deepEqual(pane.copied, [`Zeile ${first}${EOL}Zeile ${first + 1}`]);
});

test('dragging above the pane goes on into the history, and the wheel scrolls meanwhile', async (t) => {
  const pane = await openPane(t, Array.from({ length: 200 }, (_, i) => `Zeile ${i}`).join('\r\n'));
  const { rows } = pane.place();
  pane.mouse('down', 8, 2);
  pane.mouse('drag', 8, -1);
  await until(() => pane.controller.model().picture.hiddenBelow > 10);
  pane.mouse('drag', 0, 0);
  const { hiddenBelow } = pane.controller.model().picture;
  await delay(120);
  assert.equal(pane.controller.model().picture.hiddenBelow, hiddenBelow, 'only as long as the mouse is outside');
  pane.mouse('wheel-up', 0, 0, { button: null });
  pane.mouse('up', 0, 0);
  const copied = pane.copied[0].split(EOL);
  const top = 200 - rows - hiddenBelow - 3;
  assert.equal(copied[0], `Zeile ${top}`);
  assert.equal(copied.at(-1), `Zeile ${200 - rows + 2}`);
  assert.equal(copied.length, hiddenBelow + 6);
});

test('typing ends a selection, another screen too, and blanks are not copied', async (t) => {
  const pane = await openPane(t, 'eins');
  pane.select([0, 0], [3, 0]);
  assert.equal(pane.selected().length, 1);
  pane.text('x');
  assert.deepEqual(pane.selected(), []);
  pane.select([0, 0], [3, 0]);
  await pane.print('\x1b[?1049h');
  assert.deepEqual(pane.selected(), []);
  pane.mouse('down', 0, 0);
  pane.mouse('drag', 3, 0);
  await pane.print('\x1b[?1049l');
  pane.mouse('up', 3, 0);
  pane.select([10, 5], [20, 6]);
  assert.deepEqual(pane.copied, ['eins', 'eins']);
});

test('the right button copies a selection once more, and pastes nothing', async (t) => {
  const pane = await openPane(t, 'eins zwei');
  pane.select([0, 0], [3, 0]);
  pane.click(20, 5, { button: 2 });
  assert.deepEqual(pane.copied, ['eins', 'eins']);
  assert.deepEqual(pane.selected(), []);
  pane.click(20, 5, { button: 2 });
  assert.match(pane.message(), /Strg\+V fügt ein/);
  assert.equal(pane.copied.length, 2);
  assert.deepEqual(await pane.sent(), []);
});

const file = 'C:\\Eigene Dateien\\a.js:12';
const answers = {
  'find-file': ({ candidates }) =>
    candidates.includes(file) ? { candidate: file, file: 'C:\\Eigene Dateien\\a.js', isDirectory: false } : null,
  'pasted-image': ({ number }) => (number === 1 ? 'C:\\temp\\1.png' : null),
};
const marked = `Datei ${file} da\r\nhttps://example.com/x?a=1. [Image #1] [Image #2]\r\nlib/weg.js und\u3000日本/a.js`;

test('a double click marks and copies a whole path or address, also if claude has the mouse', async (t) => {
  for (const modes of ['', wantsMouse]) {
    const pane = await openPane(t, `${modes}${marked}`, { answers });
    pane.doubleClick(20, 0);
    await until(() => pane.copied.length === 1);
    assert.deepEqual(pane.selected(), [{ y: 0, from: 6, to: 6 + file.length }]);
    pane.later(1000);
    pane.doubleClick(3, 1);
    await until(() => pane.copied.length === 2);
    pane.later(1000);
    pane.doubleClick(4, 2);
    await until(() => pane.copied.length === 3);
    pane.later(1000);
    pane.doubleClick(17, 2);
    await until(() => pane.copied.length === 4);
    assert.deepEqual(pane.selected(), [{ y: 2, from: 16, to: 25 }]);
    assert.deepEqual(pane.copied, [file, 'https://example.com/x?a=1', 'lib/weg.js', '日本/a.js']);
    assert.deepEqual(pane.opened, []);
    const once = ['\x1b[<0;21;1M', '\x1b[<0;21;1m', '\x1b[<0;4;2M', '\x1b[<0;4;2m'];
    assert.deepEqual((await pane.sent()).slice(0, 4), modes ? once : [], 'claude gets the first click');
  }
});

test('a double click elsewhere marks a word, or belongs to claude', async (t) => {
  const pane = await openPane(t, 'eins (zwei) drei', { answers });
  pane.doubleClick(7, 0);
  assert.deepEqual(pane.copied, ['zwei']);
  pane.later(1000);
  pane.doubleClick(40, 5);
  assert.equal(pane.bells(), 1);
  pane.later(1000);
  await pane.print(wantsMouse);
  pane.doubleClick(7, 0);
  assert.equal((await pane.sent()).length, 4);
  assert.deepEqual(pane.copied, ['zwei']);
});

test('Ctrl and a click open an image, an address or a path, also if claude has the mouse', async (t) => {
  for (const modes of ['', wantsMouse]) {
    const pane = await openPane(t, `${modes}${marked}`, { answers });
    const ctrl = { ctrl: true };
    pane.click(20, 0, ctrl);
    await until(() => pane.opened.length === 1);
    pane.click(3, 1, ctrl);
    await until(() => pane.opened.length === 2);
    pane.click(30, 1, ctrl);
    await until(() => pane.opened.length === 3);
    assert.deepEqual(pane.opened, [
      ['showItemInFolder', 'C:\\Eigene Dateien\\a.js'],
      ['openExternal', 'https://example.com/x?a=1'],
      ['openPath', 'C:\\temp\\1.png'],
    ]);
    assert.equal(pane.bells(), 0);
    pane.click(40, 1, ctrl);
    await until(() => pane.bells() === 1);
    pane.click(4, 2, ctrl);
    await until(() => pane.bells() === 2);
    assert.deepEqual(await pane.sent(), []);
    pane.click(60, 8, ctrl);
    assert.equal(pane.bells(), modes ? 2 : 3);
    assert.equal((await pane.sent()).length, modes ? 2 : 0, 'where nothing is, the click is that of claude');
    assert.deepEqual([pane.opened.length, pane.copied], [3, []]);
  }
});

test('a link behind a text is opened only if it leads to the web, and only by the user', async (t) => {
  const link = (url, text) => `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\ `;
  const pane = await openPane(t, link('https://example.com/a', 'hier') + link('file:///C:/x.exe', 'dort'));
  pane.click(1, 0);
  pane.click(6, 0, { ctrl: true });
  assert.deepEqual([pane.opened, pane.bells()], [[], 1]);
  pane.click(1, 0, { ctrl: true });
  await until(() => pane.opened.length === 1);
  assert.deepEqual(pane.opened, [['openExternal', 'https://example.com/a']]);
});

test('an address or a path over several rows is found in each of them', async (t) => {
  const url = `https://example.com/${'lang/'.repeat(30)}ende`;
  const pane = await openPane(t, `${url}\r\n`);
  pane.click(10, 1, { ctrl: true });
  await until(() => pane.opened.length === 1);
  assert.deepEqual(pane.opened, [['openExternal', url]]);
  pane.doubleClick(3, 2);
  await until(() => pane.copied.length === 1);
  assert.deepEqual(pane.copied, [url]);
});

test('a copy of claude gets to the clipboard, clean and only from the visible session', async (t) => {
  const pane = await openPane(t, '');
  await pane.print(osc52('Grüsse 🌏\nzwei\t\x1b[201~\x07'));
  assert.deepEqual(pane.copied, ['Grüsse 🌏\nzwei\t[201~']);
  assert.match(pane.message(), /Von Claude kopiert/);
  for (const other of ['\x1b]52;c;?\x07', '\x1b]52;c;\x07', '\x1b]52;c;nicht so\x07']) await pane.print(other);
  assert.deepEqual(await pane.sent(), [], 'no answer');
  await pane.print(`${osc52('eins')}${osc52('zwei')}`);
  assert.equal(pane.copied.at(-1), 'zwei', 'the last one counts');
  await pane.print(osc52('x'.repeat(900000)));
  assert.equal(pane.copied.length, 2);
  assert.match(pane.message(), /zu viel/);

  pane.key('f2', '\x1bOQ');
  pane.text('m');
  await pane.print(osc52('hinter dem Dialog'));
  pane.key('escape', '\x1b');
  pane.later(1000);
  pane.key('down', '\x1b[B');
  await until(() => pane.calls.some(([name, { id }]) => name === 'attach' && id === 'b'));
  await pane.print(osc52('aus dem Hintergrund'));
  assert.equal(pane.copied.length, 2);
});

test('a copy of the selected session does not count while only the list is there', async (t) => {
  const pane = await openPane(t, osc52('eins'), { cols: 90 });
  assert.deepEqual(pane.copied, ['eins']);
  pane.key('f2', '\x1bOQ');
  await pane.print(osc52('zwei'));
  assert.deepEqual(pane.copied, ['eins']);
});

test('dragging from the frame of the pane selects nothing', async (t) => {
  const pane = await openPane(t, 'eins\r\nzwei');
  const { cols, rows } = pane.place();
  for (const from of [[-1, 0], [2, -1], [cols, 0], [2, rows]]) {
    pane.select(from, [3, 1]);
    assert.deepEqual([pane.selected(), pane.copied], [[], []], String(from));
  }
});

test('clicks that open a session below 100 columns do not get to its claude', async (t) => {
  const permissions = [{ id: 'a', tool: 'Bash', summary: 'npm test', since: '2026-01-05T10:00:00.000Z' }];
  for (const [text, clicks] of [['npm test', 1], ['Name a  ', 2]]) {
    const pane = await openPane(t, wantsMouse, { cols: 90, permissions });
    pane.key('f2', '\x1bOQ');
    pane.later(1000);
    await pane.draw();
    const lines = Array.from({ length: 32 }, (_, y) => pane.screen.buffer.active.getLine(y).translateToString());
    const y = lines.findIndex((line) => line.includes(text));
    const x = lines[y].indexOf(text);
    const clickAt = (toX, toY) => ['down', 'up'].forEach((action) => pane.controller.handleInput({
      type: 'mouse', action, button: 0, x: toX, y: toY, ctrl: false, alt: false, shift: false,
    }));
    for (let i = 0; i < clicks; i++) clickAt(x, y);
    assert.equal(pane.controller.model().view.focus, 'claude');
    await pane.sent();
    pane.later(200);
    clickAt(x, y);
    pane.later(200);
    clickAt(x + 6, y + 3);
    assert.deepEqual(await pane.sent(), [], text);
    pane.later(600);
    clickAt(x, y);
    assert.equal((await pane.sent()).length, 2, 'then the mouse is that of claude');
  }
});

test('a claude that asks for pixels gets cells, as nobody knows the size of a cell', async (t) => {
  const pane = await openPane(t, '\x1b[?1002h\x1b[?1006h\x1b[?1016h');
  pane.click(2, 3);
  pane.mouse('wheel-up', 2, 3, { button: null });
  assert.deepEqual(await pane.sent(), ['\x1b[<0;3;4M', '\x1b[<0;3;4m', '\x1b[<64;3;4M']);
  await pane.print('\x1b[?1016$p');
  assert.deepEqual(await pane.sent(), ['\x1b[?1016;2$y'], 'it is told so');
});

test('a copied claude line can be started as a session', async (t) => {
  const plan = { detail: 'claude -n Neu', claudeLine: 'claude -n Neu', setup: [], cwd: 'C:\\src' };
  const asked = [];
  const launching = { 'launch-plan': (params) => (asked.push(params), plan), launch: () => 'b' };
  const pane = await openPane(t, 'Text\r\n  claude -n Neu\r\nmehr', { answers: launching });
  pane.select([0, 0], [3, 0]);
  assert.equal(pane.launch(), false);
  pane.key('f5', '\x1b[15~');
  assert.deepEqual(await pane.sent(), ['\x1b[15~'], 'the key is that of claude');
  pane.select([0, 1], [20, 1]);
  assert.equal(pane.launch(), true);
  await pane.draw();
  const footer = () => pane.screen.buffer.active.getLine(31).translateToString();
  assert.match(footer(), /kopiert +F5 Als Session starten/);
  pane.later(5000);
  await pane.draw();
  assert.match(footer(), /^ F5 Als Session starten +F2 zur Liste/);
  pane.key('f5', '\x1b[15~');
  await until(() => pane.controller.model().dialog);
  assert.deepEqual(asked, [{ id: 'a', text: '  claude -n Neu' }]);
  assert.deepEqual([pane.launch(), await pane.sent()], [false, []]);
  pane.later(1000);
  pane.key('escape', '\x1b');
  pane.later(1000);

  await pane.print(`${wantsMouse}${osc52('claude --model x')}`);
  assert.equal(pane.launch(), true);
  pane.click(30, 9);
  assert.equal(pane.launch(), false, 'as in the window, until claude copies again');
  await pane.print(osc52('claude'));
  await pane.draw();
  const x = footer().indexOf('F5');
  assert.ok(x > 5, 'behind the message');
  const { place } = pane;
  ['down', 'up'].forEach((action) => pane.mouse(action, x - place().x, 31 - place().y));
  await until(() => asked.length === 2);
  assert.equal(asked[1].text, 'claude');
});

test('text of a claude that has ended can be selected, although it had asked for the mouse', async (t) => {
  const pane = await openPane(t, `${wantsMouse}Abschied`);
  pane.exit('a');
  await pane.settled();
  await until(() => !pane.controller.model().state.running.includes('a'));
  pane.select([0, 0], [7, 0]);
  assert.deepEqual(pane.copied, ['Abschied']);
  assert.equal(pane.calls.filter(([name]) => name === 'attach').length, 1, 'nothing is started');
});
