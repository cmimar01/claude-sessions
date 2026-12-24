const { firstLine, partsOf } = require('../client/plugin-boxes');
const { cut, cutStart, widthOf, wrap } = require('./cells');
const { visibleRange } = require('./list');
const { styles } = require('./theme');

const BORDER_ROWS = 2;
const ENTRY_ROWS = 2;
const CLOSED_ROWS = 1;
// Its border, one entry and the line of the buttons.
const MIN_OPEN_ROWS = BORDER_ROWS + ENTRY_ROWS + 1;
const GAP = 3;
const MAX_BUTTON_ROWS = 2;

const rect = (x, y, width, height) => ({ x, y, width, height });
const labelOf = ({ key, label }) => (key ? `${key.toUpperCase()} ${label}` : label);

// The buttons one behind the other as { button, x, y }, in as many lines as they need.
function placeButtons(buttons, width) {
  let [x, y] = [0, 0];
  return buttons.map((button) => {
    const buttonWidth = widthOf(labelOf(button));
    if (x > 0 && x + buttonWidth > width) [x, y] = [0, y + 1];
    const place = { button, x, y };
    x += buttonWidth + GAP;
    return place;
  });
}

// The same for every row, so that nothing moves with the selection.
function buttonRows({ panel }, area) {
  const lines = [{ buttons: [] }, ...panel.rows].map(({ buttons }) => {
    const all = [...buttons, ...panel.buttons];
    return all.length ? placeButtons(all, area.width - 4).at(-1).y + 1 : 0;
  });
  return Math.min(MAX_BUTTON_ROWS, lines.reduce((most, count) => Math.max(most, count), 0));
}

// The area of each box. Those that are open share what the others leave. If not all of them have room, the last ones are
// closed, but never the one with the focus. In a very low window only those around it are there.
function boxAreas(allBoxes, area, focusedId) {
  const most = Math.max(1, area.height - MIN_OPEN_ROWS + 1);
  const focusedIndex = allBoxes.findIndex(({ id }) => id === focusedId);
  const first = Math.max(0, focusedIndex - most + 1);
  const boxes = allBoxes.slice(first, first + most);
  const wanted = boxes.filter(({ isOpen }) => isOpen);
  const roomFor = (count) => area.height - (boxes.length - count) * CLOSED_ROWS;
  let open = [...wanted];
  while (open.length > 1 && roomFor(open.length) < open.length * MIN_OPEN_ROWS) {
    const last = open.findLast(({ id }) => id !== focusedId);
    open = open.filter((box) => box !== last);
  }
  const room = roomFor(open.length);
  const share = Math.floor(room / Math.max(1, open.length));
  let y = area.y;
  let opened = 0;
  return boxes.map((box) => {
    const isOpen = open.includes(box);
    if (isOpen) opened++;
    const isLast = opened === open.length;
    const height = !isOpen ? CLOSED_ROWS : isLast ? room - share * (open.length - 1) : share;
    const place = { box, isOpen, area: rect(area.x, y, area.width, height) };
    y += height;
    return place;
  });
}

const entryRows = (box, area) => Math.max(0, area.height - BORDER_ROWS - buttonRows(box, area));

// The rows that a box shows, as { items, first, count }.
function visibleEntries({ panel, selected, scroll, isScrolled }, rows) {
  const items = panel.rows.map((row) => ({ id: row.id, rows: ENTRY_ROWS, row }));
  const place = { selectedId: selected, scroll, scrolledFor: isScrolled ? selected : null };
  return { items, ...visibleRange(items, place, rows) };
}

const toneStyles = {
  muted: styles.secondary,
  ok: styles.running,
  warn: styles.waiting,
  error: styles.permission,
  accent: styles.focus,
};

// Parts as [text, style], the last one that does not fit is cut.
function drawLine(grid, x, y, width, parts) {
  let column = x;
  parts.forEach(([text, style]) => {
    if (column < x + width) column = grid.put(column, y, cut(text, x + width - column), style);
  });
}

function drawEntry(grid, x, y, width, row, { isSelected, now }) {
  const title = row.keepEnd ? cutStart(row.title, width) : cut(row.title, width);
  grid.put(x, y, title, isSelected ? styles.title : styles.name);
  const parts = [
    ...partsOf(row, now).map(({ text, tone }) => [text, toneStyles[tone] ?? styles.secondary]),
    ...(firstLine(row.expandable) ? [[firstLine(row.expandable), styles.secondary]] : []),
  ];
  const separated = parts.flatMap((part, index) => (index ? [[' · ', styles.secondary], part] : [part]));
  drawLine(grid, x, y + 1, width, separated);
}

// First those of the selected row.
function buttonsOf({ panel, selected }) {
  const row = panel.rows.find(({ id }) => id === selected);
  return [...(row?.buttons ?? []), ...panel.buttons];
}

// Without the focus nobody sees which row is selected, so its buttons are not there either.
function drawButtons(grid, area, box, isFocused) {
  const buttons = isFocused ? buttonsOf(box) : box.panel.buttons;
  const rows = buttonRows(box, area);
  const [left, top] = [area.x + 2, area.y + area.height - 1 - rows];
  placeButtons(buttons, area.width - 4)
    .filter(({ y }) => y < rows)
    .forEach(({ button, x, y }) => {
      const width = Math.min(widthOf(labelOf(button)), area.width - 4);
      const index = buttonsOf(box).indexOf(button);
      grid.target(rect(left + x, top + y, width, 1), 'plugin-button', `${box.id}\n${index}`);
      const parts = [...(button.key ? [[`${button.key.toUpperCase()} `, styles.hint]] : []), [button.label, styles.text]];
      drawLine(grid, left + x, top + y, width, parts);
    });
}

function drawHidden(grid, { x, width }, y, mark, count) {
  if (count <= 0) return;
  const text = ` ${mark} ${count} `;
  grid.put(x + width - 2 - widthOf(text), y, text, styles.hint);
}

function drawOpen(grid, area, box, { isFocused, now }) {
  const [border, title] = isFocused ? [styles.focus, styles.focus] : [styles.border, styles.text];
  grid.box(area.x, area.y, area.width, area.height, cut(box.title, area.width - 6), border, title);
  const { panel, selected } = box;
  if (!panel) return;
  const x = area.x + 4;
  const width = area.width - 6;
  const { items, first, count } = visibleEntries(box, entryRows(box, area));
  if (items.length === 0) {
    wrap(panel.empty, width, entryRows(box, area)).forEach((line, index) =>
      grid.put(x, area.y + 1 + index, line, styles.secondary),
    );
  }
  items.slice(first, first + count).forEach(({ id, row }, index) => {
    const y = area.y + 1 + index * ENTRY_ROWS;
    const isSelected = isFocused && id === selected;
    grid.target(rect(area.x + 1, y, area.width - 2, ENTRY_ROWS), 'plugin-row', `${box.id}\n${id}`);
    if (isSelected) grid.put(x - 2, y, '▸', styles.focus);
    drawEntry(grid, x, y, width, row, { isSelected, now });
  });
  drawButtons(grid, area, box, isFocused);
  drawHidden(grid, area, area.y, '↑', first);
  drawHidden(grid, area, area.y + area.height - 1, '↓', items.length - first - count);
}

function drawClosed(grid, area, box, { isFocused }) {
  grid.put(area.x + 1, area.y, isFocused ? '▸' : ' ', styles.focus);
  grid.put(area.x + 3, area.y, cut(`+ ${box.title}`, area.width - 4), isFocused ? styles.focus : styles.secondary);
}

// `plugins` is what plugin-panel.js gives as its `view()`. What can be clicked are `plugin-row`, `plugin-button` and
// `plugin-box`, each with the id of the box in the first line of its value.
function drawPlugins(grid, area, plugins, { hasFocus, now }) {
  // It can stand above something else.
  for (let y = area.y; y < area.y + area.height; y++) grid.put(area.x, y, ' '.repeat(area.width), styles.text);
  if (!plugins.boxes.length) grid.put(area.x + 3, area.y, 'Hier gibt es nichts zu zeigen.', styles.secondary);
  boxAreas(plugins.boxes, area, plugins.focusedId).forEach(({ box, isOpen, area: boxArea }) => {
    const isFocused = hasFocus && box.id === plugins.focusedId;
    grid.target(boxArea, 'plugin-box', box.id);
    (isOpen ? drawOpen : drawClosed)(grid, boxArea, box, { isFocused, now });
  });
}

module.exports = { boxAreas, buttonsOf, drawPlugins, entryRows, visibleEntries };
