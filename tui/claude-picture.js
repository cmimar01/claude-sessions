const { styleSequence } = require('../backend/snapshot');
const { printable } = require('./cells');

// As in xterm.js: a program that announces an update and does not finish it is shown nevertheless.
const UPDATE_TIMEOUT_MS = 1000;
// How often a picture is taken in the middle of the output, at the end of an update.
const PICTURE_INTERVAL_MS = 16;
const SYNCHRONIZED_UPDATE = 2026;
const MAX_CACHED = 5000;
// More than any real character with its accents has.
const MAX_CELL_LENGTH = 32;

const plain = Object.freeze({});
const blank = Object.freeze({ text: ' ', width: 1, style: plain });
const simple = /^[\x20-\x7e\u00a1-\u00ac\u00ae-\u02ff\u2500-\u25ff]$/;
const cursorShapes = { block: 1, underline: 3, bar: 5 };

// Remembers what `make` gives for a key. A program can use any number of colours, so it starts anew once in a while.
function cached(make) {
  const known = new Map();
  return (key, ...args) => {
    let value = known.get(key);
    if (value === undefined) {
      if (known.size >= MAX_CACHED) known.clear();
      value = make(key, ...args);
      known.set(key, value);
    }
    return value;
  };
}

const NO_STYLE = '\x1b[0m';
const styleOf = cached((_key, cell) => {
  const sequence = styleSequence(cell);
  return sequence === NO_STYLE ? plain : Object.freeze({ sequence });
});

// Characters that control the terminal or turn the direction of the text do not get out of here.
const safeText = cached((chars) => (simple.test(chars) ? chars : printable(chars.slice(0, MAX_CELL_LENGTH)) || ' '));

function shapeOf({ cursorStyle, cursorBlink }) {
  return cursorStyle ? cursorShapes[cursorStyle] + (cursorBlink ? 0 : 1) : 0;
}

// The cells of one row as the grid takes them. Halves of wide characters that programs leave behind become blanks.
function readRow(line, cols, cell) {
  const row = Array(cols).fill(blank);
  for (let x = 0; x < cols; x++) {
    line.getCell(x, cell);
    const { fg, bg } = cell;
    const chars = cell.getChars();
    const extended = cell.hasExtendedAttrs() ? cell.extended._ext : 0;
    if (!fg && !bg && !chars) continue;
    const style = fg || bg ? styleOf(`${fg} ${bg} ${extended}`, cell) : plain;
    const width = cell.getWidth();
    const text = chars && width ? safeText(chars) : ' ';
    const isWhole = width === 2 && x + 1 < cols && line.getCell(x + 1, cell).getWidth() === 0 && !cell.getChars();
    if (isWhole) {
      row[x] = { text, width: 2, style };
      x++;
      row[x] = { text: '', width: 0, style };
    } else if (width !== 2) row[x] = { text, width: 1, style };
    else row[x] = { ...blank, style };
  }
  return row;
}

function takePicture({ term }) {
  const { active } = term.buffer;
  const { isCursorHidden, decPrivateModes } = term._core.coreService;
  const cell = active.getNullCell();
  const hiddenBelow = active.baseY - active.viewportY;
  const rows = Array.from({ length: term.rows }, (_, y) => readRow(active.getLine(active.viewportY + y), term.cols, cell));
  const y = active.cursorY + hiddenBelow;
  // Behind the last column it waits for the next character.
  const x = Math.min(active.cursorX, term.cols - 1);
  const isVisible = !isCursorHidden && y < term.rows;
  return { rows, hiddenBelow, cursor: isVisible ? { x, y, shape: shapeOf(decPrivateModes) } : null };
}

// What a terminal model shows, as { rows, hiddenBelow, cursor }: rows of cells for the grid, how many rows there are below
// when it is scrolled back, and the cursor or null. Within a synchronized update it stays as it was before.
// `onChange` is called if the picture changes without new output.
function createPicture(model, onChange) {
  const { term } = model;
  let picture = null;
  let isCurrent = false;
  let takenAt = 0;
  let updateSince = 0;
  let timer = null;

  // A reset ends it too, and makes new modes.
  const isUpdateOpen = () => term._core.coreService.decPrivateModes.synchronizedOutput;

  function take() {
    picture = takePicture(model);
    isCurrent = true;
    takenAt = performance.now();
  }

  // The mode itself changes only after these two.
  function startUpdate() {
    if (isUpdateOpen()) return;
    updateSince = performance.now();
    clearTimeout(timer);
    timer = setTimeout(onChange, UPDATE_TIMEOUT_MS);
    timer.unref();
  }

  function finishUpdate() {
    if (!isUpdateOpen()) return;
    clearTimeout(timer);
    // The next update can begin in the same piece of output. Then nobody would ever see a whole one.
    if (performance.now() - takenAt >= PICTURE_INTERVAL_MS) take();
  }

  for (const [final, change] of [['h', startUpdate], ['l', finishUpdate]]) {
    term.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
      if (params.includes(SYNCHRONIZED_UPDATE)) change();
      return false;
    });
  }

  const isUpdating = () => isUpdateOpen() && performance.now() - updateSince < UPDATE_TIMEOUT_MS;

  return {
    changed: () => (isCurrent = false),
    // Also shows an update that is not finished: the old picture has another size, or the user has scrolled.
    renew: take,
    current() {
      if (!isCurrent && !(picture && isUpdating())) take();
      return picture;
    },
    dispose: () => clearTimeout(timer),
  };
}

module.exports = { createPicture };
