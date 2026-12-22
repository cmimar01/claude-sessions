const { drawCockpit } = require('./cockpit');
const { createGrid } = require('./grid');

const LEFT = 0;
const DOUBLE_CLICK_MS = 500;
const DIALOG_WHEEL_ROWS = 3;
// By their names in the footer. Of two keys in one name each character stands for one.
const hintKeys = {
  Enter: ['enter'],
  Esc: ['escape'],
  Tab: ['tab'],
  F2: ['f2'],
  F3: ['f3'],
  F4: ['f4'],
  F5: ['f5'],
  '↑↓': ['up', 'down'],
  '←→': ['left', 'right'],
};

const isSame = (one, other) => one?.kind === other?.kind && one.value === other.value;

function isWithin(area, { x, y }) {
  return Boolean(area) && x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;
}

const relativeTo = (area, event) => ({ ...event, x: event.x - area.x, y: event.y - area.y });

// Takes the events of the mouse apart: what begins in the pane of claude goes to claude-mouse.js until the button is let
// go. Everything else is a click if it is let go where it was pressed. From the controller:
// - `size()`, `model()` for finding out what stands at a place, `isBlocked()` if nothing may be clicked now
// - `dialog()` the open one or null, `scrollRoom()` how far it can be scrolled
// - `claudeArea()` the cells of claude, null if they are not visible. `selectedId()`, `focusClaude()`
// - `listArea()` that of the sessions, `scrollList(step)`
// - `cockpit` what a click does: `toList`, `select(id)`, `open`, `toggleArchive`, `filterBy(tag)`, `startFilter`,
//   `endFilter`, `pressLetter(letter)`, `pressKey(name)`
function createClicks({
  size,
  model,
  isBlocked,
  dialog,
  scrollRoom,
  claudeArea,
  selectedId,
  focusClaude,
  listArea,
  scrollList,
  cockpit,
  claudeMouse,
  now,
}) {
  // The target under the held button as { target, dialog, isDouble }, null if there is none.
  let pressed = null;
  let lastClick = null;
  // Where the pane was when a button was pressed in there, null without one.
  let heldArea = null;

  function targetAt({ x, y }) {
    const { cols, rows } = size();
    const grid = createGrid(cols, rows);
    drawCockpit(grid, model());
    return grid.targetAt(x, y);
  }

  const actions = {
    list: () => {},
    session(id, { isDouble }) {
      cockpit.select(id);
      if (isDouble) cockpit.open();
    },
    archive: () => cockpit.toggleArchive(),
    permission(id) {
      cockpit.select(id);
      cockpit.open();
    },
    tag: (tag) => cockpit.filterBy(tag),
    filter: () => cockpit.startFilter(),
    action: (key) => cockpit.pressLetter(key),
  };

  function pressHint(hint, column) {
    const names = hintKeys[hint];
    if (names) cockpit.pressKey(names[Math.min(column, names.length - 1)]);
    else cockpit.pressLetter(hint.toLowerCase());
  }

  function run(target, isDouble) {
    const { kind, value, column } = target;
    if (kind === 'hint') pressHint(value, column);
    else if (dialog()) {
      if (kind === 'control') dialog().click(value, target);
    } else if (Object.hasOwn(actions, kind)) {
      cockpit.toList();
      cockpit.endFilter();
      actions[kind](value, { isDouble });
    }
  }

  function press(event) {
    pressed = null;
    claudeMouse.release();
    heldArea = null;
    if (isBlocked()) return;
    const area = claudeArea();
    const target = targetAt(event);
    if (target?.kind === 'claude') {
      lastClick = null;
      if (!focusClaude() || !isWithin(area, event)) return;
      heldArea = area;
      claudeMouse.press(selectedId(), relativeTo(area, event));
    } else if (target && event.button === LEFT) {
      const isSoon = lastClick && now() - lastClick.at <= DOUBLE_CLICK_MS;
      pressed = { target, dialog: dialog(), isDouble: Boolean(isSoon) && isSame(lastClick.target, target), at: now() };
    }
  }

  function release(event) {
    if (heldArea) {
      claudeMouse.release(relativeTo(claudeArea() ?? heldArea, event));
      return;
    }
    if (!pressed || event.button !== LEFT) return;
    const { target: before, dialog: dialogBefore, isDouble, at } = pressed;
    pressed = null;
    const target = targetAt(event);
    // Something else can have come under the mouse meanwhile.
    if (!isSame(before, target) || dialog() !== dialogBefore) return;
    lastClick = isDouble ? null : { target, at };
    run(target, isDouble);
  }

  function turnWheel(event) {
    if (isBlocked()) return;
    const step = event.action === 'wheel-up' ? -1 : 1;
    const area = claudeArea();
    if (dialog()) {
      const name = step < 0 ? 'up' : 'down';
      if (!dialog().view().scrollHint || scrollRoom().mostScroll <= 0) return;
      for (let i = 0; i < DIALOG_WHEEL_ROWS; i++) dialog().pressKey({ name }, scrollRoom());
    } else if (isWithin(area, event)) claudeMouse.turnWheel(selectedId(), relativeTo(area, event));
    else if (isWithin(listArea(), event)) scrollList(step);
  }

  // Tells whether something can have changed.
  function handle(event) {
    const { action } = event;
    if (action === 'move') {
      const area = claudeArea();
      if (isWithin(area, event) && !isBlocked()) claudeMouse.move(selectedId(), relativeTo(area, event));
      return false;
    }
    if (action === 'down') press(event);
    else if (action === 'up') release(event);
    else if (action !== 'drag') turnWheel(event);
    else if (heldArea) claudeMouse.drag(relativeTo(claudeArea() ?? heldArea, event));
    else return false;
    return true;
  }

  return { handle };
}

module.exports = { createClicks };
