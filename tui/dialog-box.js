const { cut, widthOf, wrapExactly } = require('./cells');
const { styles } = require('./theme');

const COLS = 64;
// For what is better read in long lines, such as commands.
const WIDE_COLS = 100;
const MAX_NAMES = 8;
const BORDER_ROWS = 2;
// From the border to the text on each side.
const INDENT = 3;
// The box of a switch before its label.
const SWITCH_COLS = 5;
const textStyles = { name: styles.name, text: styles.text, secondary: styles.secondary, problem: styles.waiting };

const line = (parts = [], rest) => ({ parts, ...rest });

// In as many columns as have room, at most 8 and how many there are besides.
function nameLines(names, width) {
  const shown = names.slice(0, MAX_NAMES);
  const cellWidth = Math.min(width, Math.max(...shown.map(widthOf)) + 2);
  const columns = Math.max(1, Math.floor((width + 2) / cellWidth));
  const rowCount = Math.ceil(shown.length / columns);
  const lines = Array.from({ length: rowCount }, (_, row) =>
    line(
      shown
        .filter((_name, index) => index % rowCount === row)
        .map((name, column) => [column * cellWidth, cut(name, width), styles.text]),
    ),
  );
  const rest = names.length - shown.length;
  return rest ? [...lines, line([[0, `und ${rest} weitere`, styles.secondary]])] : lines;
}

const mark = (isFocused) => (isFocused ? [[-1, '▸', styles.focus]] : []);

// The lines of a row, each with parts as [column, text, style] counted from the text.
const linesOf = {
  gap: () => [line()],
  text: ({ text, style, indent = 0 }, width) =>
    wrapExactly(text, width - indent).map((part) => line([[indent, part, textStyles[style]]])),
  field: ({ label, field, isFocused }, width) => {
    const { text, cursor } = field.view(width);
    return [
      line([[0, label, isFocused ? styles.focus : styles.secondary]]),
      line([[0, ' '.repeat(width), styles.field], [0, text, styles.field]], { isText: true, ...(isFocused && { cursor }) }),
    ];
  },
  switch: ({ label, isChecked, isFocused }) => [
    line([...mark(isFocused), [1, `[${isChecked ? 'x' : ' '}]`, styles.hint], [SWITCH_COLS, label, styles.text]]),
  ],
  entry: ({ label, key, isAllowed, isFocused }, width) => {
    const keyText = key ? `[${key.toUpperCase()}]` : '';
    const [first, ...others] = wrapExactly(label, width - (key ? 6 : 1));
    const style = isAllowed ? styles.text : styles.secondary;
    const keyStyle = isAllowed ? styles.hint : styles.secondary;
    return [
      line([...mark(isFocused), [1, first, style], [width - 3, keyText, keyStyle]]),
      ...others.map((part) => line([[1, part, style]])),
    ];
  },
  names: ({ names }, width) => nameLines(names, width),
};

const rect = (x, y, width, height) => ({ x, y, width, height });

// Where a dialog stands in the middle of `area`, with its lines. `page` of them have room and `mostScroll` do not.
function dialogLayout({ rows, buttons, isWide, scroll = 0 }, area) {
  const width = Math.min(isWide ? WIDE_COLS : COLS, area.width - 4);
  const textWidth = width - 2 * INDENT;
  const lines = rows.flatMap((row) => {
    const { kind, isInFocus, control } = row;
    return linesOf[kind](row, textWidth).map((each) => ({ ...each, isInFocus, control }));
  });
  // The border, an empty line above and below the lines, and the buttons.
  const others = BORDER_ROWS + 2 + (buttons.length ? 1 : 0);
  const page = Math.max(1, Math.min(lines.length, area.height - others));
  const mostScroll = lines.length - page;
  const focusStart = lines.findIndex(({ isInFocus }) => isInFocus);
  const focusEnd = lines.findLastIndex(({ isInFocus }) => isInFocus);
  const first = focusStart === -1 ? Math.min(scroll, mostScroll) : Math.min(focusStart, Math.max(0, focusEnd - page + 1));
  const height = page + others;
  const x = area.x + Math.floor((area.width - width) / 2);
  const y = area.y + Math.max(0, Math.floor((area.height - height) / 2));
  return { box: rect(x, y, width, height), lines, first, page, mostScroll };
}

function drawHidden(grid, { x, width }, y, arrow, count) {
  if (count <= 0) return;
  const text = ` ${arrow} ${count} ${count === 1 ? 'Zeile' : 'Zeilen'} `;
  grid.put(x + width - 2 - widthOf(text), y, text, styles.hint);
}

function drawButtons(grid, x, y, buttons) {
  let column = x;
  buttons.forEach(({ label, key, isSelected, control }) => {
    const start = column;
    if (isSelected) grid.put(column, y, '▸', styles.focus);
    column += 2;
    if (key) column = grid.put(column, y, `${key.toUpperCase()} `, styles.hint);
    column = grid.put(column, y, label, isSelected ? styles.title : styles.text) + 2;
    grid.target({ x: start, y, width: column - start, height: 1 }, 'control', control);
  });
}

// `view` is that of dialogs.js. Its rows are
// - { kind: 'gap' } and { kind: 'text', text, style, indent }
// - { kind: 'field', label, field, isFocused } with a text field
// - { kind: 'switch', label, isChecked, isFocused } and { kind: 'entry', label, key, isAllowed, isFocused }
// - { kind: 'names', names } for what a path can become
// `control` of a row or a button is what its dialog calls it when it is clicked.
// If not all have room, those with `isInFocus` stay visible, or else what `scroll` says.
function drawDialog(grid, area, view) {
  const { box, lines, first, page } = dialogLayout(view, area);
  const { x, y, width, height } = box;
  for (let row = 0; row < height; row++) grid.put(x, y + row, ' '.repeat(width));
  grid.box(x, y, width, height, view.title, styles.focus);
  grid.cursor = null;
  lines.slice(first, first + page).forEach(({ parts, cursor, control, isText }, index) => {
    const lineY = y + 2 + index;
    const area = { x: x + INDENT, y: lineY, width: width - 2 * INDENT, height: 1 };
    if (control !== undefined) grid.target(area, 'control', control, { isText });
    parts.forEach(([column, text, style]) => grid.put(x + INDENT + column, lineY, text, style));
    if (cursor !== undefined) grid.cursor = { x: x + INDENT + cursor, y: lineY };
  });
  drawHidden(grid, box, y, '↑', first);
  drawHidden(grid, box, y + height - 1, '↓', lines.length - first - page);
  drawButtons(grid, x + INDENT - 1, y + height - 2, view.buttons);
}

// The dialog names its keys in the footer.
function dialogHints(view, area) {
  const { mostScroll } = dialogLayout(view, area);
  return mostScroll > 0 && view.scrollHint ? [view.scrollHint, ...view.hints] : view.hints;
}

module.exports = { SWITCH_COLS, dialogHints, dialogLayout, drawDialog };
