const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const internals = require('../tui/xterm-internals');
const { openTerminal, writeTo } = require('./terminal-state');

const HINT = 'xterm.js has changed inside, see tui/xterm-internals.js:';

async function terminalWith(t, output) {
  const term = openTerminal({ cols: 20, rows: 3 });
  t.after(() => term.dispose());
  await writeTo(term, output);
  return term;
}

function check(name, run) {
  try {
    run();
  } catch (error) {
    assert.fail(`${HINT} ${name}: ${error.message}`);
  }
}

test('the service for the mouse is still there', async (t) => {
  const term = await terminalWith(t, '\x1b[?1003h\x1b[?1006h');
  const sent = [];
  term.onData((data) => sent.push(data));
  check('mouseOf', () => {
    const mouse = internals.mouseOf(term);
    assert.deepEqual([mouse.activeProtocol, mouse.activeEncoding, mouse.areMouseEventsActive], ['ANY', 'SGR', true]);
    mouse.triggerMouseEvent({ col: 1, row: 2, x: 0, y: 0, button: 0, action: 1, ctrl: false, alt: false, shift: false });
    assert.deepEqual(sent, ['\x1b[<0;2;3M']);
  });
  await writeTo(term, '\x1b[?1016h');
  check('refusePixels', () => {
    assert.equal(internals.mouseOf(term).activeEncoding, 'SGR_PIXELS');
    internals.refusePixels(term);
    assert.equal(internals.mouseOf(term).activeEncoding, 'SGR');
  });
});

test('the modes and the cursor are still there', async (t) => {
  const term = await terminalWith(t, '');
  const names = ['applicationCursorKeys', 'bracketedPasteMode', 'sendFocus', 'synchronizedOutput'];
  const state = () => [...names.map((name) => internals.modesOf(term)[name]), internals.isCursorHidden(term)];
  check('modesOf, isCursorHidden', () => assert.deepEqual(state(), Array(5).fill(false)));
  await writeTo(term, '\x1b[?1h\x1b[?2004h\x1b[?1004h\x1b[?2026h\x1b[?25l');
  check('modesOf, isCursorHidden', () => assert.deepEqual(state(), Array(5).fill(true)));
});

test('the attributes of a cell are still one number', async (t) => {
  const term = await terminalWith(t, 'a\x1b[4:3mb\x1b[4:4mc');
  const [plain, curly, dotted] = [0, 1, 2].map((x) => internals.extendedOf(term.buffer.active.getLine(0).getCell(x)));
  check('extendedOf', () => {
    assert.equal(plain, 0);
    assert.equal(new Set([plain, curly, dotted]).size, 3);
    assert.ok([curly, dotted].every(Number.isInteger));
  });
});

test('the buffer still tells what leaves it, and the links are still there', async (t) => {
  const term = await terminalWith(t, '\x1b]8;;https://example.com/a\x1b\\hier\x1b]8;;\x1b\\');
  check('linkAddress', () => {
    const { urlId } = term.buffer.active.getLine(0).getCell(0).extended;
    assert.equal(internals.linkAddress(term, urlId), 'https://example.com/a');
    assert.equal(internals.linkAddress(term, urlId + 1), null);
  });
  const normal = internals.bufferOf(term);
  let trimmed = 0;
  check('bufferOf', () => {
    assert.equal(normal.lines.get(0).getWidth(0), 1);
    normal.lines.onTrim((count) => (trimmed += count));
  });
  term.options.scrollback = 2;
  trimmed = 0;
  await writeTo(term, '\r\n'.repeat(10));
  check('bufferOf, lines.onTrim', () => assert.equal(trimmed, 6));
  await writeTo(term, '\x1b[?1049h');
  check('bufferOf', () => assert.notEqual(internals.bufferOf(term), normal));
});

test('nothing else in the terminal UI reaches into xterm.js', () => {
  const dir = path.join(__dirname, '..', 'tui');
  const isReaching = (name) => /\._[a-z]/.test(fs.readFileSync(path.join(dir, name), 'utf8'));
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.js')).filter(isReaching), ['xterm-internals.js']);
});
