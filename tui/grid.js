const { clustersOf, cut } = require('./cells');

const plain = Object.freeze({});
const blank = Object.freeze({ text: ' ', width: 1, style: plain });

// Terminals agree on the width of Latin, Greek and Cyrillic letters and of the lines of a box.
const agreedWidth = /^[\x20-\u02ff\u0370-\u0482\u048a-\u058f\u2500-\u257f]$/;
const isDisputed = ({ text }) => text !== '' && !agreedWidth.test(text);

const UPDATE_START = '\x1b[?2026h';
const UPDATE_END = '\x1b[?2026l';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const at = (x, y) => `\x1b[${y + 1};${x + 1}H`;

const rgb = (hex) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)).join(';');

function sgr({ sequence, fg, bg, bold }) {
  if (sequence) return sequence;
  return `\x1b[0${bold ? ';1' : ''}${fg ? `;38;2;${rgb(fg)}` : ''}${bg ? `;48;2;${rgb(bg)}` : ''}m`;
}

const isSameStyle = (a, b) =>
  a === b ||
  (a.sequence === b.sequence && a.fg === b.fg && a.bg === b.bg && Boolean(a.bold) === Boolean(b.bold));
const isSameCell = (a, b) => a === b || (a.text === b.text && a.width === b.width && isSameStyle(a.style, b.style));

// The cells of a screen. A cell is { text, width, style }; behind a character of two cells follows one without text and
// with the width 0. A style is { fg, bg, bold } with colours as `#rrggbb`, or { sequence } for one that a program has
// chosen. `targets` are the areas that can be clicked. `cursor` is { x, y, shape }, or null to hide it. The shape is the
// number for DECSCUSR, 0 is that of the user.
function createGrid(cols, rows) {
  const cells = Array.from({ length: rows }, () => Array(cols).fill(blank));

  // Whatever is written over one half of a wide character removes the other half too.
  function set(row, x, cell) {
    if (row[x].width === 0) row[x - 1] = { ...blank, style: row[x - 1].style };
    if (row[x].width === 2) row[x + 1] = { ...blank, style: row[x].style };
    row[x] = cell;
  }

  // Returns the column behind the text. What lies outside is left out.
  function put(x, y, text, style = plain) {
    let column = x;
    const row = cells[y];
    for (const { text: char, width } of clustersOf(text)) {
      const isWhole = column >= 0 && column + width <= cols;
      if (row && isWhole) {
        if (width === 2) set(row, column + 1, { text: '', width: 0, style });
        set(row, column, { text: char, width, style });
      } else if (row) {
        // Half of it would be visible.
        for (let i = Math.max(0, column); i < Math.min(cols, column + width); i++) set(row, i, { ...blank, style });
      }
      column += width;
    }
    return column;
  }

  function box(x, y, width, height, title = '', style = plain, titleStyle = style) {
    if (width < 2 || height < 2) return;
    const line = '─'.repeat(width - 2);
    put(x, y, `╭${line}╮`, style);
    for (let row = y + 1; row < y + height - 1; row++) {
      put(x, row, '│', style);
      put(x + width - 1, row, '│', style);
    }
    put(x, y + height - 1, `╰${line}╯`, style);
    const shown = cut(title, width - 6);
    if (shown) put(x + 2, y, ` ${shown} `, titleStyle);
  }

  // Draws ready rows of cells without measuring them again. What lies outside of the area is left out.
  function place({ x, y, width, height }, picture) {
    picture.slice(0, height).forEach((from, index) => {
      const to = cells[y + index];
      const count = Math.min(width, from.length);
      for (let i = 0; i < count; i++) to[x + i] = from[i];
      // Half of it would be visible.
      if (count && from[count - 1].width === 2) to[x + count - 1] = { ...blank, style: from[count - 1].style };
    });
  }

  function paint(x, y, width, style) {
    const row = cells[y];
    for (let i = Math.max(0, x); row && i < Math.min(cols, x + width); i++) row[i] = { ...row[i], style };
  }

  // The later one lies above the one before.
  const targets = [];
  const target = (area, kind, value, details) => targets.push({ area, kind, value, ...details });

  // With the column in it, or null.
  function targetAt(x, y) {
    const isThere = ({ area }) => x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;
    const found = targets.findLast(isThere);
    return found ? { ...found, column: x - found.area.x } : null;
  }

  return { cols, rows, cells, targets, cursor: null, put, place, box, paint, target, targetAt };
}

const shapeOf = (cursor) => cursor?.shape ?? 0;
const isSameCursor = (a, b) => a?.x === b?.x && a?.y === b?.y && shapeOf(a) === shapeOf(b);

// What to write to a terminal that shows `before` so that it shows `after`, empty if that is the same. Without a
// `before`, or if the size has changed, everything is drawn anew.
function diff(before, after) {
  const { cols, rows } = after;
  const isKnown = before?.cols === cols && before.rows === rows;
  const old = isKnown ? before : createGrid(cols, rows);
  let drawn = '';
  let style = null;
  // Where the terminal will write next, null if it is not certain.
  let position = null;

  function moveTo(x, y) {
    if (position?.x !== x || position.y !== y) drawn += at(x, y);
    position = { x, y };
  }

  function draw(x, y, cell) {
    moveTo(x, y);
    if (!style || !isSameStyle(style, cell.style)) drawn += sgr(cell.style);
    ({ style } = cell);
    if (!isDisputed(cell)) {
      drawn += cell.text;
      position.x += cell.width;
      return;
    }
    // If the terminal takes it for narrower, nothing old shows through behind it.
    if (cell.width === 2) drawn += `  ${at(x, y)}`;
    drawn += cell.text;
    position = null;
    if (x + cell.width < cols) moveTo(x + cell.width, y);
  }

  // Up to here a character may have been drawn wider than it is here. At the end of a row the terminal may have put it
  // into the next one.
  let damagedUntil = 0;
  for (let y = 0; y < rows; y++) {
    damagedUntil = Math.max(0, damagedUntil - cols);
    for (let x = 0; x < cols; x++) {
      const cell = after.cells[y][x];
      const oldCell = old.cells[y][x];
      const isChanged = !isSameCell(cell, oldCell);
      if (!isChanged && x >= damagedUntil) continue;
      [cell, oldCell].filter(isDisputed).forEach(({ text, width }) => {
        const mostCells = Math.max(width + 1, [...text].length * 2);
        damagedUntil = Math.max(damagedUntil, x + mostCells);
      });
      if (cell.width > 0) draw(x, y, cell);
    }
  }

  const isCursorChanged = !isKnown || !isSameCursor(before.cursor, after.cursor);
  if (!drawn && !isCursorChanged) return '';
  const { cursor } = after;
  const clear = isKnown ? '' : '\x1b[0m\x1b[2J';
  const hide = !isKnown || before.cursor ? HIDE_CURSOR : '';
  // As long as it is hidden, it is not known.
  const isShapeKnown = isKnown && before.cursor && shapeOf(before.cursor) === shapeOf(cursor);
  const shape = isShapeKnown ? '' : `\x1b[${shapeOf(cursor)} q`;
  const show = cursor ? `${at(cursor.x, cursor.y)}${shape}${SHOW_CURSOR}` : '';
  return `${UPDATE_START}${hide}${clear}${drawn}${drawn ? '\x1b[0m' : ''}${show}${UPDATE_END}`;
}

module.exports = { createGrid, diff };
