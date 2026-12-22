const { isWebUrl } = require('../client/desktop');
const {
  columnsOf,
  copiedText,
  imageNumberAt,
  launchableText,
  linkAt,
  linkOrPathAt,
  pathCandidatesAt,
  rowText,
  textAround,
} = require('../client/terminal-text');
const { createSelection } = require('./selection');

const [LEFT, RIGHT] = [0, 2];
// As xterm.js numbers them.
const NO_BUTTON = 3;
const reportActions = { up: 0, down: 1, drag: 32, move: 32 };
// In the older form each number is one byte with 32 added. Only up to here it is the same in UTF-8.
const MAX_LEGACY_CELLS = 95;

const DOUBLE_CLICK_MS = 500;
const SCROLL_INTERVAL_MS = 50;
const MAX_SCROLL_ROWS = 10;
const MAX_COPY_LENGTH = 1000000;
// As in the window.
const wordSeparator = /[\s()[\]{}',"`]/;
// Pasted into a shell they could be more than text.
const controlCharacters = /(?![\t\r\n])\p{Cc}/gu;

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

// Sends an event to claude in the protocol and the form it has asked for, and tells whether it was one for it.
function reportMouse(term, { action, button, x, y, ctrl, alt, shift }) {
  const { coreMouseService } = term._core;
  const mostCells = coreMouseService.activeEncoding === 'DEFAULT' ? MAX_LEGACY_CELLS : Infinity;
  const lastCol = Math.min(term.cols, mostCells) - 1;
  const lastRow = Math.min(term.rows, mostCells) - 1;
  const isHeld = action === 'drag' || action === 'up';
  if (!isHeld && (x < 0 || y < 0 || x > lastCol || y > lastRow)) return false;
  const place = { col: clamp(x, 0, lastCol), row: clamp(y, 0, lastRow), x: 0, y: 0 };
  coreMouseService.triggerMouseEvent({
    ...place,
    button: button ?? NO_BUTTON,
    action: reportActions[action],
    ctrl,
    alt,
    shift,
  });
  return true;
}

// The address behind a text that a program has marked as a link, if it is one for the browser.
function hyperlinkAt(term, { col, row }) {
  const cell = term.buffer.active.getLine(row)?.getCell(col);
  const id = cell?.hasExtendedAttrs() ? cell.extended.urlId : 0;
  const uri = id ? term._core._oscLinkService.getLinkData(id)?.uri : null;
  return isWebUrl(uri) ? uri : null;
}

function wordAt(text, index) {
  if (!text[index] || wordSeparator.test(text[index])) return null;
  let start = index;
  while (start > 0 && !wordSeparator.test(text[start - 1])) start--;
  let end = index + 1;
  while (end < text.length && !wordSeparator.test(text[end])) end++;
  return { start, text: text.slice(start, end) };
}

// The mouse in the pane of claude. If claude has asked for the mouse, it is his, except for a click with Ctrl and a double
// click on a path, a link or an image. Otherwise it selects text. `x` and `y` of the events count from the first cell of
// the pane and lie outside if the button is held there.
// `pane` is that of claude-pane.js, `desktop` that of client/desktop.js, `findFile(id, candidates)` asks the backend.
// `attempt(run)` shows what fails, `copy(text)` puts a text into the clipboard, `say(text)` is for the footer.
function createClaudeMouse({ pane, desktop, findFile, attempt, copy, say, bell, onChange, now }) {
  // What a held button belongs to as { id, isClaude, event }, with the last event. Null if there is nothing to follow.
  let held = null;
  // As { id, area, text }: `area` see selection.js, `text` is null as long as the button is held, and nothing is
  // selected before `isShown`.
  let selected = null;
  // What can be started as a session, as { id, text, isSelected }.
  let offer = null;
  let lastPress = null;
  let scrollTimer = null;

  function clearSelection() {
    selected?.area.dispose();
    selected = null;
    if (offer?.isSelected) offer = null;
  }

  function select(id, term, cell) {
    clearSelection();
    selected = { id, area: createSelection(term, cell), text: null, isShown: false };
    return selected;
  }

  const isUsable = ({ id, area }) => pane.terminalOf(id)?.term === area.term && area.isValid();

  function copyText(id, text, message, isSelected) {
    if (text.length > MAX_COPY_LENGTH) {
      say('Das ist zu viel Text zum Kopieren');
      return;
    }
    copy(text);
    say(message);
    const launchable = launchableText(text);
    offer = launchable ? { id, text: launchable, isSelected } : null;
  }

  // From the first half of a wide character on, as its second one is no place in the text.
  function cellAt(term, { x, y }) {
    const row = term.buffer.active.viewportY + clamp(y, 0, term.rows - 1);
    const col = clamp(x, 0, term.cols - 1);
    const isSecondHalf = col > 0 && term.buffer.active.getLine(row)?.getCell(col).getWidth() === 0;
    return { col: isSecondHalf ? col - 1 : col, row };
  }

  // Tells whether there was something to open.
  function openAt(id, term, cell) {
    const { rows, position } = textAround(term, cell);
    const image = imageNumberAt(rows, position);
    const link = hyperlinkAt(term, cell) ?? linkAt(rows, position)?.text;
    const candidates = pathCandidatesAt(rows, position).map(({ text }) => text);
    if (image) void attempt(() => desktop.openImage(id, image));
    else if (link) void attempt(() => desktop.openLink(link));
    else if (candidates.length) void attempt(() => desktop.openFile(id, candidates));
    else return false;
    return true;
  }

  function finishMark(mark, found) {
    const { id, area } = mark;
    area.moveToColumns(columnsOf(area.term, area.startRow(), found));
    Object.assign(mark, { text: found.text, isShown: true });
    copyText(id, found.text, `Kopiert: ${found.text}`, true);
    onChange();
  }

  // Tells whether there was a path or a link.
  function markPathAt(id, term, cell) {
    const { rows, position } = textAround(term, cell);
    if (!linkAt(rows, position) && pathCandidatesAt(rows, position).length === 0) return false;
    const mark = select(id, term, cell);
    const find = (candidates) => findFile(id, candidates);
    void linkOrPathAt(rows, position, find).then((found) => {
      // The user has gone on meanwhile, or it has left the screen.
      if (selected !== mark) return;
      if (isUsable(mark)) finishMark(mark, found);
      else clearSelection();
    });
    return true;
  }

  function markWordAt(id, term, cell) {
    const { text, indexByCol } = rowText(term, cell.row);
    const found = wordAt(text, indexByCol[cell.col]);
    clearSelection();
    if (found) finishMark(select(id, term, cell), found);
    else bell();
  }

  function copySelection() {
    const { id, text } = selected ?? {};
    const isThere = Boolean(text) && isUsable(selected);
    clearSelection();
    if (!isThere) {
      say('Strg+V fügt ein');
      return;
    }
    copy(text);
    say('Markierung kopiert');
  }

  function isSecondPress(id, { button, x, y, ctrl }) {
    const before = lastPress;
    const isPlain = button === LEFT && !ctrl;
    lastPress = isPlain ? { id, x, y, at: now() } : null;
    const isSame = isPlain && before?.id === id && before.x === x && before.y === y;
    if (!isSame || now() - before.at > DOUBLE_CLICK_MS) return false;
    // A third press is the first one of the next double click.
    lastPress = null;
    return true;
  }

  function press(id, event) {
    release();
    const isDouble = isSecondPress(id, event);
    const terminal = pane.terminalOf(id);
    if (!terminal) return;
    const { term, takesMouse } = terminal;
    const { button, x, y, ctrl } = event;
    if (x >= term.cols || y >= term.rows) return;
    const cell = cellAt(term, event);
    offer = null;
    if (button === LEFT && ctrl) {
      if (openAt(id, term, cell)) return;
      if (!takesMouse) {
        bell();
        return;
      }
    }
    if (isDouble && markPathAt(id, term, cell)) return;
    if (takesMouse) {
      clearSelection();
      if (reportMouse(term, event)) held = { id, isClaude: true, event };
    } else if (button === RIGHT) copySelection();
    else if (button === LEFT && isDouble) markWordAt(id, term, cell);
    else if (button === LEFT) {
      select(id, term, cell);
      held = { id, isClaude: false, event };
    }
  }

  // Above and below the pane the whole row belongs to it.
  function extend() {
    const { term } = selected.area;
    const { x, y } = held.event;
    const col = y < 0 ? 0 : y >= term.rows ? term.cols - 1 : x;
    selected.area.moveTo(cellAt(term, { x: col, y }));
    selected.isShown = true;
  }

  function stopScrolling() {
    clearInterval(scrollTimer);
    scrollTimer = null;
  }

  function scroll() {
    if (!isUsable(selected)) {
      cancel();
      return;
    }
    const { term } = selected.area;
    const { y } = held.event;
    const distance = y < 0 ? y : y - term.rows + 1;
    term.scrollLines(clamp(distance * 2, -MAX_SCROLL_ROWS, MAX_SCROLL_ROWS));
    pane.terminalOf(selected.id).renew();
    extend();
    onChange();
  }

  function follow(event) {
    const isMoved = event.x !== held.event.x || event.y !== held.event.y;
    held.event = event;
    if (held.isClaude) return;
    if (!isUsable(selected)) {
      cancel();
      return;
    }
    // Without a movement it stays on the text that was visible under the mouse, also if there is another one now.
    if (isMoved) extend();
    const isOutside = event.y < 0 || event.y >= selected.area.term.rows;
    if (!isOutside) stopScrolling();
    else scrollTimer ??= setInterval(scroll, SCROLL_INTERVAL_MS).unref();
  }

  const reportHeld = () => {
    const terminal = pane.terminalOf(held.id);
    if (terminal?.takesMouse) reportMouse(terminal.term, held.event);
  };

  function drag(event) {
    if (held?.event.button !== event.button) return;
    follow(event);
    if (held?.isClaude) reportHeld();
  }

  // Ends what is held. Without an event it was not the user who has let go, then nothing is copied.
  function release(event) {
    if (!held || (event && held.event.button !== event.button)) return;
    follow({ ...(event ?? held.event), action: 'up' });
    stopScrolling();
    if (!held) return;
    const { id, isClaude } = held;
    if (isClaude) reportHeld();
    held = null;
    if (isClaude) return;
    const text = event && selected.isShown ? selected.area.text() : '';
    if (!text.trim()) {
      clearSelection();
      return;
    }
    selected.text = text;
    copyText(id, text, 'Markierung kopiert', true);
  }

  function cancel() {
    stopScrolling();
    held = null;
    clearSelection();
  }

  function takeCopy(id, data) {
    if (data === null) {
      say('Claude wollte zu viel Text kopieren');
      return;
    }
    const text = copiedText(data)?.replace(controlCharacters, '');
    if (text) copyText(id, text, 'Von Claude kopiert', false);
  }

  return {
    press,
    drag,
    release,
    // Every movement without a button, for a claude that wants to know.
    move(id, event) {
      const terminal = pane.terminalOf(id);
      if (terminal?.takesMouse) reportMouse(terminal.term, event);
    },
    turnWheel(id, event) {
      pane.turnWheel(id, event);
      if (held && !held.isClaude && isUsable(selected)) extend();
    },
    wantsMovement(id) {
      const terminal = pane.terminalOf(id);
      return Boolean(terminal?.takesMouse) && terminal.term._core.coreMouseService.activeProtocol === 'ANY';
    },
    // The one that is visible now, null for none. A button that is held somewhere else has no effect any more.
    show(id) {
      if (held && held.id !== id) release();
      if (selected && !isUsable(selected)) cancel();
    },
    // Typing ends a selection, as in the window.
    typed(id) {
      if (selected?.id === id && !held) clearSelection();
    },
    takeCopy,
    // The selected cells of the rows that are visible, as { y, from, to }.
    selectedCells(id) {
      if (selected?.id !== id || !selected.isShown || !isUsable(selected)) return [];
      const { term } = selected.area;
      return selected.area.cells(term.buffer.active.viewportY, term.rows);
    },
    canLaunch: (id) => offer?.id === id,
    // Gives the text that can be started as a session, once.
    takeLaunch() {
      const { text } = offer;
      offer = null;
      clearSelection();
      return text;
    },
  };
}

module.exports = { createClaudeMouse };
