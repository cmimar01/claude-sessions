const {
  findSession,
  isRunning,
  openPermissions,
  sessionState,
  waitingCounts,
  waitingTime,
} = require('../client/session-list');
const messages = require('../client/messages');
const { actionCount, actionsFor } = require('./actions');
const { cut, cutPath, cutStart, widthOf, wrap } = require('./cells');
const { dialogHints, drawDialog } = require('./dialog-box');
const { ARCHIVE_ID, listItems, visibleRange } = require('./list');
const { drawPlugins } = require('./plugin-column');
const { marks, onBar, outdatedMark, styles } = require('./theme');

const MIN_COLS = 60;
const MIN_ROWS = 15;
const TOO_SMALL = `Das Fenster ist zu klein. Nötig sind ${MIN_COLS} x ${MIN_ROWS} Zeichen.`;
// Below, either the list or Claude is shown.
const SPLIT_COLS = 100;
// Below, the actions are a single line.
const ACTION_PANEL_ROWS = 24;
const LIST_COLS = 36;
const MAX_LIST_COLS = 44;
const BORDER_ROWS = 2;
const PERMISSION_ROWS = 2;
// The filter and one session.
const MIN_SESSIONS_ROWS = BORDER_ROWS + 3;
const NARROW_ACTION_COLUMNS = 2;
const LABEL_COLS = 9;
const ACTION_GAP = 2;
const ACTIONS_BY_NEED = 'nmxqraoufeps';
// Below, Claude keeps his width, and the plugins stand above him as long as they have the focus.
const PLUGIN_SPLIT_COLS = 140;
const PLUGIN_COLS = 36;
const MAX_PLUGIN_COLS = 48;
// More than any window has room for.
const MAX_NOTICE_LINES = 100;

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const rect = (x, y, width, height) => ({ x, y, width, height });
const launchHint = ['F5', 'Als Session starten'];

const listCols = (cols) =>
  cols < SPLIT_COLS ? cols : clamp(LIST_COLS + Math.floor((cols - 120) / 10), LIST_COLS, MAX_LIST_COLS);

// The plugins leave everything else as it was before they got the focus.
const mainFocus = ({ focus, focusBefore }) => (focus === 'plugins' ? focusBefore : focus);
const isOnlyClaude = ({ cols, view }) => mainFocus(view) === 'claude' && (view.isFullScreen || cols < SPLIT_COLS);

// The column of the plugins as { width, isBeside }, null if it is not shown.
function pluginColumn({ cols, view, hasOpenPlugin }) {
  const isBeside = cols >= PLUGIN_SPLIT_COLS && !isOnlyClaude({ cols, view });
  const width = clamp(PLUGIN_COLS + Math.floor((cols - PLUGIN_SPLIT_COLS) / 10), PLUGIN_COLS, MAX_PLUGIN_COLS);
  if (isBeside && hasOpenPlugin) return { width, isBeside };
  return view.focus === 'plugins' ? { width, isBeside: false } : null;
}

// The areas of the screen, null for what is not shown. `isTooSmall` if nothing has room. The list and Claude have their
// borders within their areas. `noticeRows` is how many the notice needs, with its border.
function layout({ cols, rows, view, permissionCount = 0, noticeRows = 0, hasOpenPlugin = false }) {
  if (cols < MIN_COLS || rows < MIN_ROWS) return { isTooSmall: true };
  const footer = rect(0, rows - 1, cols, 1);
  const none = { notice: null, permissions: null, sessions: null, actions: null, actionLine: null, claude: null };
  const column = pluginColumn({ cols, view, hasOpenPlugin });
  const pluginArea = (height) => (column ? rect(cols - column.width, 0, column.width, height) : null);
  const isSplit = cols >= SPLIT_COLS;
  if (isOnlyClaude({ cols, view })) {
    const height = Math.min(noticeRows, Math.floor(rows / 2));
    const claude = rect(0, height, cols, rows - 1 - height);
    return { ...none, footer, claude, notice: height ? rect(0, 0, cols, height) : null, plugins: pluginArea(rows - 1) };
  }

  const width = listCols(cols);
  const hasPanel = rows >= ACTION_PANEL_ROWS;
  const contentRows = rows - (hasPanel ? 1 : 2);
  const actionRows = isSplit ? actionCount : Math.ceil(actionCount / NARROW_ACTION_COLUMNS);
  const upperRows = hasPanel ? contentRows - actionRows - BORDER_ROWS : contentRows;

  const noticeHeight = Math.min(noticeRows, upperRows - MIN_SESSIONS_ROWS);
  const freeRows = Math.min(Math.floor(upperRows / 2), upperRows - noticeHeight - MIN_SESSIONS_ROWS);
  const shownPermissions = clamp(Math.floor((freeRows - BORDER_ROWS) / PERMISSION_ROWS), 0, permissionCount);
  const permissionHeight = shownPermissions ? shownPermissions * PERMISSION_ROWS + BORDER_ROWS : 0;
  const sessionsTop = noticeHeight + permissionHeight;
  return {
    footer,
    notice: noticeHeight > BORDER_ROWS ? rect(0, 0, width, noticeHeight) : null,
    permissions: permissionHeight ? rect(0, noticeHeight, width, permissionHeight) : null,
    sessions: rect(0, sessionsTop, width, upperRows - sessionsTop),
    actions: hasPanel ? rect(0, upperRows, width, actionRows + BORDER_ROWS) : null,
    actionLine: hasPanel ? null : rect(0, rows - 2, cols, 1),
    claude: isSplit ? rect(width, 0, cols - width - (column?.isBeside ? column.width : 0), contentRows) : null,
    plugins: pluginArea(contentRows),
  };
}

function noticeLines({ title, detail, hint }, areaWidth) {
  const width = areaWidth - 4;
  const styled = (text, style) => wrap(text, width, MAX_NOTICE_LINES).map((line) => ({ text: line, style }));
  return {
    text: [...styled(title, styles.name), ...styled(detail, styles.text)],
    hint: hint ? styled(hint, styles.secondary) : [],
  };
}

function noticeRowsOf(notice, view, cols) {
  const isInWay = notice?.isNews && isOnlyClaude({ cols, view });
  if (!notice || isInWay) return 0;
  const { text, hint } = noticeLines(notice, isOnlyClaude({ cols, view }) ? cols : listCols(cols));
  return text.length + hint.length + BORDER_ROWS;
}

// What the state says, as the boxes are only loaded once they have an area.
const enabledPlugins = ({ plugins }) => (plugins ?? []).filter(({ isEnabled }) => isEnabled);

function areasOf({ state, view, notice }, { cols, rows }) {
  return layout({
    cols,
    rows,
    view,
    permissionCount: openPermissions(state).length,
    noticeRows: noticeRowsOf(notice, view, cols),
    hasOpenPlugin: enabledPlugins(state).some(({ isOpen }) => isOpen.tui),
  });
}

// Behind the line of the filter, and an empty one if there is room.
function itemRows({ height }) {
  const inner = height - BORDER_ROWS - 1;
  return { rows: inner > 5 ? inner - 1 : inner, offset: inner > 5 ? 2 : 1 };
}

// What the list shows as { items, first, count }.
function visibleList({ state, view }, sessionsArea) {
  const items = listItems(state, view);
  return { items, ...visibleRange(items, view, itemRows(sessionsArea).rows) };
}

// Draws parts as [text, style, key] one behind the other, a click on one with a `key` presses it. The last one that does
// not fit is cut.
function drawParts(grid, x, y, width, parts) {
  let column = x;
  parts.forEach(([text, style, key]) => {
    if (column >= x + width) return;
    const start = column;
    column = grid.put(column, y, cut(text, x + width - column), style);
    if (key) grid.target(rect(start, y, column - start, 1), 'hint', key);
  });
  return column;
}

// The end stays, the text before it is cut.
function drawWithEnd(grid, x, y, width, [text, style], [end, endStyle]) {
  const shownEnd = cut(end, Math.floor(width / 2));
  const column = grid.put(x, y, cut(text, width - widthOf(shownEnd)), style);
  grid.put(column, y, shownEnd, endStyle);
}

function drawBox(grid, { x, y, width, height }, title, { isFocused = false, border = styles.border } = {}) {
  grid.box(x, y, width, height, title, isFocused ? styles.focus : border, isFocused ? styles.focus : styles.text);
}

// In the border, so that it takes no line from the list.
function drawHiddenCount(grid, { x, width }, y, mark, count) {
  if (count === 0) return;
  const text = ` ${mark} ${count} `;
  grid.put(x + width - 2 - widthOf(text), y, text, styles.hint);
}

// If there is not enough room, the text is cut and never the hint.
function drawNotice(grid, area, notice) {
  const { text, hint } = noticeLines(notice, area.width);
  const room = Math.max(0, area.height - BORDER_ROWS - hint.length);
  const shown = text.slice(0, room);
  if (shown.length < text.length && shown.length) {
    const last = shown.pop();
    shown.push({ ...last, text: cut(`${last.text} …`, area.width - 4) });
  }
  drawBox(grid, area, 'Hinweis', { border: notice.isNews ? styles.border : styles.waiting });
  [...shown, ...hint].forEach(({ text: line, style }, index) => grid.put(area.x + 2, area.y + 1 + index, line, style));
}

function drawPermissions(grid, area, { state, now }) {
  const entries = openPermissions(state);
  const shown = entries.slice(0, (area.height - BORDER_ROWS) / PERMISSION_ROWS);
  const width = area.width - 6;
  drawBox(grid, area, `Freigaben (${entries.length})`);
  shown.forEach(({ id, tool, summary, since }, index) => {
    const y = area.y + 1 + index * PERMISSION_ROWS;
    grid.target(rect(area.x + 1, y, area.width - 2, PERMISSION_ROWS), 'permission', id);
    const { char, style } = marks.permission;
    grid.put(area.x + 2, y, char, style);
    drawWithEnd(grid, area.x + 4, y, width, [findSession(state, id).name, styles.name], [` · ${tool}`, styles.name]);
    const age = waitingTime(since, now);
    const detail = summary ? [summary, ` · ${age}`] : ['', age];
    drawWithEnd(grid, area.x + 4, y + 1, width, [detail[0], styles.secondary], [detail[1], styles.secondary]);
  });
  drawHiddenCount(grid, area, area.y + area.height - 1, '↓', entries.length - shown.length);
}

function drawFilter(grid, { x, y, width }, { filter, isFiltering }) {
  const text = filter || (isFiltering ? '' : 'filtern, #tag');
  grid.target(rect(x + 1, y + 1, width - 2, 1), 'filter');
  grid.put(x + 2, y + 1, '/', styles.hint);
  // One cell stays for the cursor.
  const column = grid.put(x + 4, y + 1, cutStart(text, width - 7), filter ? styles.name : styles.secondary);
  if (isFiltering) grid.cursor = { x: column, y: y + 1 };
}

function tagText({ tags }) {
  return (tags ?? []).map((tag) => `#${tag} `).join('');
}

// Only those that are shown whole.
function addTagTargets(grid, x, y, width, { tags }) {
  let column = x;
  (tags ?? []).forEach((tag) => {
    const tagWidth = widthOf(`#${tag}`);
    if (column + tagWidth <= x + width) grid.target(rect(column, y, tagWidth, 1), 'tag', tag);
    column += tagWidth + 1;
  });
}

function drawSession(grid, x, y, width, session, { state, isSelected }) {
  const mark = marks[sessionState(state, session.id)];
  if (mark) grid.put(x, y, mark.char, mark.style);
  const textWidth = width - 2;
  const nameStyle = isSelected ? styles.title : session.archived ? styles.text : styles.name;
  const end = state.outdated.includes(session.id) ? [` ${outdatedMark.char}`, outdatedMark.style] : ['', nameStyle];
  drawWithEnd(grid, x + 2, y, textWidth, [session.name, nameStyle], end);
  const tags = cut(tagText(session), textWidth);
  const rest = textWidth - widthOf(tags);
  const detail = session.note ? cut(session.note, rest) : cutPath(session.cwd, rest);
  drawParts(grid, x + 2, y + 1, textWidth, [[`${tags}${detail}`, styles.secondary]]);
  addTagTargets(grid, x + 2, y + 1, textWidth, session);
}

function emptyText({ state, view, isLoaded }) {
  if (!isLoaded) return '';
  return state.store.sessions.length && view.filter ? 'Keine Treffer' : 'Noch keine Sessions';
}

function drawSessions(grid, area, model) {
  const { state, view } = model;
  const { items, first, count } = visibleList(model, area);
  // An open dialog has the focus.
  const isFocused = view.focus === 'list' && !model.dialog;
  drawBox(grid, area, 'Sessions', { isFocused });
  drawFilter(grid, area, view);
  const x = area.x + 2;
  let y = area.y + 1 + itemRows(area).offset;
  if (items.length === 0) grid.put(x + 4, y, emptyText(model), styles.secondary);
  items.slice(first, first + count).forEach((item) => {
    const headRow = item.session ? y : y + item.rows - 1;
    const isSelected = item.id === view.selectedId;
    const [kind, rowCount] = item.session ? ['session', item.rows] : ['archive', 1];
    grid.target(rect(area.x + 1, headRow, area.width - 2, rowCount), kind, item.id);
    if (isSelected) grid.put(x, headRow, '▸', isFocused ? styles.focus : styles.text);
    if (item.session) drawSession(grid, x + 2, y, area.width - 6, item.session, { state, isSelected });
    else grid.put(x + 2, headRow, `${item.isOpen ? '-' : '+'} Archiv (${item.archivedCount})`, styles.secondary);
    y += item.rows;
  });
  const hidden = (list) => list.filter(({ session }) => session).length;
  drawHiddenCount(grid, area, area.y, '↑', hidden(items.slice(0, first)));
  drawHiddenCount(grid, area, area.y + area.height - 1, '↓', hidden(items.slice(first + count)));
}

function drawActions(grid, area, { state, view, toolsPhase }) {
  const rows = area.height - BORDER_ROWS;
  const columns = Math.ceil(actionCount / rows);
  const width = Math.floor((area.width - 2) / columns);
  drawBox(grid, area, 'Aktionen');
  actionsFor(state, view.selectedId, toolsPhase).forEach(({ key, label, isAllowed }, index) => {
    const x = area.x + 1 + Math.floor(index / rows) * width;
    const y = area.y + 1 + (index % rows);
    grid.target(rect(x, y, width, 1), 'action', key);
    grid.put(x + 2, y, label, isAllowed ? styles.text : styles.secondary);
    grid.put(x + width - 5, y, `[${key.toUpperCase()}]`, isAllowed ? styles.hint : styles.secondary);
  });
}

const hintWidth = (hint) => (Array.isArray(hint) ? widthOf(hint.join(' ')) : widthOf(hint));

// Hints as [key, what it does], or a text alone. As many as fit, none of them cut.
function drawHints(grid, { x, y, width }, hints) {
  let column = x + 1;
  hints.every((hint) => {
    if (column + hintWidth(hint) > x + width) return false;
    if (Array.isArray(hint)) {
      grid.target(rect(column, y, hintWidth(hint), 1), 'hint', hint[0]);
      column = grid.put(column, y, `${hint[0]} `, styles.hint);
      column = grid.put(column, y, hint[1], styles.text);
    } else column = grid.put(column, y, hint, styles.text);
    column += 3;
    return true;
  });
}

// If not all have room, those that would do nothing are left out, and then those that are needed least. Their letters
// still work.
function shownInLine(actions, width) {
  const widthIn = ({ short }) => widthOf(short) + 2 + ACTION_GAP;
  const rank = ({ key }) => ACTIONS_BY_NEED.indexOf(key);
  let room = width - 1 + ACTION_GAP;
  const total = actions.reduce((sum, action) => sum + widthIn(action), 0);
  if (total <= room) return actions;
  const shown = actions
    .filter(({ isAllowed }) => isAllowed)
    .sort((one, other) => rank(one) - rank(other))
    .filter((action) => {
      const hasRoom = widthIn(action) <= room;
      if (hasRoom) room -= widthIn(action);
      return hasRoom;
    });
  return actions.filter((action) => shown.includes(action));
}

function drawActionLine(grid, { x, y, width }, { state, view, toolsPhase }) {
  let column = x + 1;
  const actions = actionsFor(state, view.selectedId, toolsPhase);
  shownInLine(actions, width).forEach(({ key, short, isAllowed }) => {
    grid.target(rect(column, y, widthOf(short) + 2, 1), 'action', key);
    column = grid.put(column, y, `${key.toUpperCase()} `, isAllowed ? styles.hint : styles.secondary);
    column = grid.put(column, y, short, isAllowed ? styles.text : styles.secondary) + ACTION_GAP;
  });
}

// Lines as { text, style, label, mark }, as long as there is no screen of Claude.
function detailLines({ state, now, isStarting }, id, width, maxLines) {
  const session = findSession(state, id);
  const current = sessionState(state, id);
  const permission = state.permissions.find((entry) => entry.id === id);
  const label = session.archived ? 'Archiviert' : messages.stateLabels[current ?? 'stopped'];
  const field = (name, text) =>
    wrap(text, width - LABEL_COLS, maxLines).map((line, index) => ({
      label: index ? '' : name,
      text: line,
      style: styles.text,
    }));
  const asked = permission && [permission.tool, permission.summary].filter(Boolean).join(': ');
  const wantsStart = !session.archived && !isRunning(state, id);
  const wrapped = (text, style) => wrap(text, width, maxLines).map((line) => ({ text: line, style }));
  return [
    { mark: marks[current], text: label, style: marks[current]?.style ?? styles.secondary },
    ...(permission ? wrapped(`${asked} · ${waitingTime(permission.since, now)}`, styles.text) : []),
    ...(state.outdated.includes(id)
      ? wrap(`${outdatedMark.char} ${messages.outdatedHint}`, width).map((text) => ({ text, style: styles.secondary }))
      : []),
    { text: '' },
    ...field('Ordner', cutPath(session.cwd, width - LABEL_COLS)),
    ...field('Tags', tagText(session)),
    ...field('Notiz', session.note ?? ''),
    { text: '' },
    ...(isStarting ? [{ text: 'Die Session startet…', style: styles.secondary }] : []),
    ...(wantsStart && !isStarting ? [{ text: 'Enter startet die Session.', style: styles.secondary }] : []),
  ];
}

// While the pane changes its size, the picture still has the one from before.
function drawPicture(grid, area, { picture, selected = [] }, isFocused) {
  const inner = rect(area.x + 1, area.y + 1, area.width - 2, area.height - 2);
  grid.place(inner, picture.rows);
  selected
    .filter(({ y }) => y < inner.height)
    .forEach(({ y, from, to }) =>
      grid.paint(inner.x + from, inner.y + y, Math.min(to, inner.width) - from, styles.selection),
    );
  const { cursor, hiddenBelow } = picture;
  if (hiddenBelow) {
    const text = ` ↓ ${hiddenBelow} ${hiddenBelow === 1 ? 'Zeile' : 'Zeilen'} `;
    grid.put(area.x + area.width - 2 - widthOf(text), area.y + area.height - 1, text, styles.hint);
  }
  const isInside = cursor && cursor.x < inner.width && cursor.y < inner.height;
  if (isFocused && isInside) grid.cursor = { ...cursor, x: inner.x + cursor.x, y: inner.y + cursor.y };
}

function drawClaude(grid, area, model) {
  const { state, view, picture } = model;
  const session = findSession(state, view.selectedId);
  const isFocused = view.focus === 'claude' && !model.dialog;
  if (!view.isFullScreen) drawBox(grid, area, session?.name ?? '', { isFocused });
  if (!session || model.dialog) return;
  if (picture) {
    drawPicture(grid, area, model, isFocused && isRunning(state, session.id));
    return;
  }
  const width = area.width - 4;
  const maxLines = Math.max(0, area.height - BORDER_ROWS);
  detailLines(model, session.id, width, maxLines)
    .slice(0, maxLines)
    .forEach(({ text, style, label, mark }, index) => {
      const x = area.x + 2;
      const y = area.y + 1 + index;
      if (mark) grid.put(x, y, mark.char, mark.style);
      if (label !== undefined) grid.put(x, y, label, styles.secondary);
      const indent = label === undefined ? (mark ? 2 : 0) : LABEL_COLS;
      grid.put(x + indent, y, cut(text, width - indent), style);
    });
}

function pluginHints({ plugins, view }) {
  const box = plugins.boxes.find(({ id }) => id === plugins.focusedId);
  const row = box?.panel?.rows.find(({ id }) => id === box.selected);
  const enterHint = !box?.isOpen ? 'aufklappen' : row?.onSelect ? 'ausführen' : 'ganz lesen';
  return [
    ...(box?.isOpen && row ? [['↑↓', 'wählen']] : []),
    ...(box && (row || !box.isOpen) ? [['Enter', enterHint]] : []),
    ...(plugins.boxes.length > 1 ? [['Tab', 'nächste Box']] : []),
    ['Esc', view.focusBefore === 'claude' ? 'zurück zu Claude' : 'zur Liste'],
    ...(box?.isOpen ? [['Leertaste', 'zuklappen']] : []),
  ];
}

function listHints({ state, view, notice, canLaunch }) {
  if (view.isFiltering) return [['Enter', 'übernehmen'], ['Esc', 'löschen'], ['↑↓', 'wählen'], 'Text oder #tag'];
  const session = findSession(state, view.selectedId);
  const isActive = Boolean(session) && !session.archived;
  const isOnArchive = view.selectedId === ARCHIVE_ID;
  return [
    ...(canLaunch ? [launchHint] : []),
    ['↑↓', 'wählen'],
    ...(isActive ? [['Enter', 'öffnen']] : []),
    ...(isOnArchive ? [['Enter', view.isArchiveOpen ? 'Archiv schliessen' : 'Archiv öffnen']] : []),
    ...(session?.archived ? [['A', 'wiederherstellen']] : []),
    ['/', 'filtern'],
    ...(view.filter && !notice ? [['Esc', 'Filter löschen']] : []),
    ...(isActive ? [['F2', 'zurück zu Claude']] : []),
    ...(enabledPlugins(state).length ? [['F6', 'Plugins']] : []),
  ];
}

const claudeHints = [
  ['F2', 'zur Liste'],
  ['F3', 'nächste wartende Session'],
  ['F4', 'Vollbild'],
  ['F6', 'Plugins'],
  'alle anderen Tasten gehen an Claude',
];

function drawBar(grid, area, { state, view, canLaunch }) {
  const { x, y, width } = area;
  const text = onBar(styles.text);
  grid.put(x, y, ' '.repeat(width), text);
  const { permissions, attention } = waitingCounts(state);
  const counts = [
    ...(permissions ? [[marks.permission, `${permissions} ${permissions === 1 ? 'Freigabe' : 'Freigaben'}`]] : []),
    ...(attention ? [[marks.attention, `${attention} ${attention === 1 ? 'wartet' : 'warten'}`]] : []),
  ];
  const keys = [
    ...(canLaunch ? [[`${launchHint[0]} `, styles.hint, 'F5'], [`${launchHint[1]}   `, styles.text, 'F5']] : []),
    ['F2 ', styles.hint, 'F2'],
    ['Liste   ', styles.text, 'F2'],
    ['F4 ', styles.hint, 'F4'],
    ['zurück ', styles.text, 'F4'],
  ];
  const waiting = [
    ...counts.flatMap(([{ char, style }, label], index) => [
      ...(index ? [[' · ', styles.secondary]] : []),
      [`${char} `, style],
      [label, styles.text],
    ]),
    ...(counts.length ? [['   ', styles.text]] : []),
  ];
  const totalWidth = (list) => list.reduce((sum, [part]) => sum + widthOf(part), 0);
  // The keys come first if not everything has room.
  const parts = totalWidth([...waiting, ...keys]) <= width - 4 ? [...waiting, ...keys] : keys;
  const partsWidth = totalWidth(parts);
  const name = findSession(state, view.selectedId)?.name ?? '';
  grid.put(x + 1, y, cut(name, width - partsWidth - 4), onBar(styles.name));
  drawParts(grid, x + width - partsWidth, y, partsWidth, parts.map(([part, style, key]) => [part, onBar(style), key]));
}

// A dialog stands in the middle of the area of Claude, or of the screen if that is not shown.
const dialogArea = ({ claude }, { cols, rows }) => claude ?? rect(0, 0, cols, rows - 1);

function drawFooter(grid, areas, model) {
  const area = areas.footer;
  const { view, dialog, message, canLaunch } = model;
  if (message) {
    // What was just copied can be started at once, not only when the message has gone.
    const launchWidth = canLaunch ? hintWidth(launchHint) + 3 : 0;
    const end = grid.put(area.x + 1, area.y, cut(message, area.width - 2 - launchWidth), styles.hint);
    if (canLaunch) drawHints(grid, { ...area, x: end + 2, width: area.width - end - 2 }, [launchHint]);
  }
  else if (dialog) drawHints(grid, area, dialogHints(dialog, dialogArea(areas, grid)));
  else if (view.focus === 'plugins') drawHints(grid, area, pluginHints(model));
  else if (view.focus === 'claude' && view.isFullScreen) drawBar(grid, area, model);
  else if (view.focus === 'claude') drawHints(grid, area, canLaunch ? [launchHint, ...claudeHints] : claudeHints);
  else drawHints(grid, area, listHints(model));
}

// `model` is { state, view, isLoaded, notice, dialog, message, toolsPhase, now, picture, isStarting, plugins }:
// - `state` as in session-list.js, `isLoaded` says that it comes from the backend
// - `view` { focus: 'list', 'claude' or 'plugins', focusBefore: what had it before the plugins, selectedId, filter, isFiltering, scroll, isArchiveOpen, isFullScreen }
// - `notice` { title, detail, hint } at the top, null if there is none. With `isNews` it is not worth taking rows from
//   Claude if only he is shown
// - `message` a line in the footer, null if there is none
// - `picture` what the screen of the selected session shows, as in claude-picture.js, null if it is not known.
//   `isStarting` says that it will come soon
// - `dialog` what a dialog of dialogs.js gives as its `view()`, null if none is open
// - `toolsPhase` as in tools-update.js
// - `plugins` what plugin-panel.js gives as its `view()`
// - `selected` the selected cells of the picture as { y, from, to }, `canLaunch` whether they or a copy of claude can be
//   started as a session
// What can be clicked becomes a target of the grid: `session`, `permission` and `tag` with their id or text, `action` with
// its letter, `hint` with the key as the footer names it, `control` for a part of a dialog, what plugin-column.js names,
// `archive`, `filter`, and `list` and `claude` for the rest of the two sides.
function drawCockpit(grid, model) {
  const areas = areasOf(model, grid);
  if (areas.isTooSmall) {
    wrap(TOO_SMALL, grid.cols).forEach((line, y) => grid.put(0, y, line, styles.text));
    if (model.message) grid.put(0, grid.rows - 1, cut(model.message, grid.cols), styles.hint);
    return;
  }
  if (model.dialog && !areas.claude) {
    drawDialog(grid, dialogArea(areas, grid), model.dialog);
    drawFooter(grid, areas, model);
    return;
  }
  const isListShown = Boolean(areas.sessions);
  [areas.notice, areas.permissions, areas.sessions, areas.actions, areas.actionLine]
    .filter((area) => area && isListShown)
    .forEach((area) => grid.target(area, 'list'));
  if (areas.claude) grid.target(areas.claude, 'claude');
  if (areas.notice) drawNotice(grid, areas.notice, model.notice);
  if (areas.permissions) drawPermissions(grid, areas.permissions, model);
  if (areas.sessions) drawSessions(grid, areas.sessions, model);
  if (areas.actions) drawActions(grid, areas.actions, model);
  if (areas.actionLine) drawActionLine(grid, areas.actionLine, model);
  if (areas.claude) drawClaude(grid, areas.claude, model);
  if (areas.plugins && model.plugins) {
    const hasFocus = model.view.focus === 'plugins' && !model.dialog;
    drawPlugins(grid, areas.plugins, model.plugins, { hasFocus, now: model.now });
  }
  if (model.dialog) drawDialog(grid, dialogArea(areas, grid), model.dialog);
  drawFooter(grid, areas, model);
}

module.exports = { areasOf, dialogArea, drawCockpit, layout, visibleList };
