const { EOL } = require('os');
const { printable } = require('./cells');

const isBefore = (a, b) => a.row < b.row || (a.row === b.row && a.col < b.col);

// A part of the text of `term`, the terminal of a terminal model, from one cell to another with both of them. The rows
// count from the beginning of the history, as in its buffer. The selection stays on its text while more is written. It
// ends to be valid when the terminal shows another screen or wraps its lines anew.
function createSelection(term, anchor) {
  const { cols } = term;
  // There is no public way to notice that the oldest lines leave the history.
  const { buffer } = term._core;
  let start = anchor;
  let end = anchor;
  const trimming = buffer.lines.onTrim((count) => {
    start = { ...start, row: start.row - count };
    end = { ...end, row: end.row - count };
  });

  const widthAt = (col, row) => buffer.lines.get(row)?.getWidth(col);
  const isValid = () => term._core.buffer === buffer && term.cols === cols && Math.max(start.row, end.row) >= 0;

  // With both halves of wide characters.
  function range() {
    let [first, last] = isBefore(end, start) ? [end, start] : [start, end];
    if (first.row < 0) first = { col: 0, row: 0 };
    const isSecondHalf = first.col > 0 && widthAt(first.col, first.row) === 0;
    const isFirstHalf = last.col < cols - 1 && widthAt(last.col, last.row) === 2;
    return {
      first: isSecondHalf ? { ...first, col: first.col - 1 } : first,
      last: isFirstHalf ? { ...last, col: last.col + 1 } : last,
    };
  }

  function columnsIn(row, { first, last }) {
    return { from: row === first.row ? first.col : 0, to: row === last.row ? last.col + 1 : cols };
  }

  function text() {
    if (!isValid()) return '';
    const { active } = term.buffer;
    const { first, last } = range();
    const lines = [];
    for (let row = first.row; row <= Math.min(last.row, active.length - 1); row++) {
      const { from, to } = columnsIn(row, { first, last });
      const line = active.getLine(row);
      const part = line.translateToString(true, from, to);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += part;
      else lines.push(part);
    }
    return lines.map((line) => printable(line).replaceAll('\u00a0', ' ').trimEnd()).join(EOL);
  }

  // Those of the `count` rows from `top` on that are selected, as { y, from, to } with `y` counted from there.
  function cells(top, count) {
    if (!isValid()) return [];
    const { first, last } = range();
    const rows = [];
    for (let row = Math.max(top, first.row); row <= Math.min(last.row, top + count - 1); row++) {
      rows.push({ y: row - top, ...columnsIn(row, { first, last }) });
    }
    return rows;
  }

  return {
    term,
    isValid,
    text,
    cells,
    moveTo: (cell) => (end = cell),
    // Where it was begun.
    startRow: () => start.row,
    // To the columns of a text in the row where it was begun, `to` is the one behind it. The second half of a wide
    // character can count as the beginning of what follows it.
    moveToColumns: ({ start: from, end: to }) => {
      start = { ...start, col: widthAt(from, start.row) === 0 ? from + 1 : from };
      end = { ...start, col: Math.max(from, to - 1) };
    },
    dispose: () => trimming.dispose(),
  };
}

module.exports = { createSelection };
