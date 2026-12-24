const { drawCockpit } = require('./cockpit');
const { createGrid } = require('./grid');

const LEFT = 0;
const DOUBLE_CLICK_MS = 500;
const DIALOG_WHEEL_ROWS = 3;
const pluginTargets = ['plugin-row', 'plugin-button', 'plugin-box'];
// By their names in the footer. Of two keys in one name each character stands for one.
const hintKeys = {
  Enter: ['enter'],
  Esc: ['escape'],
  Tab: ['tab'],
  F2: ['f2'],
  F3: ['f3'],
  F4: ['f4'],
  F5: ['f5'],
  F6: ['f6'],
  Leertaste: ['space'],
  '↑↓': ['up', 'down'],
  '←→': ['left', 'right'],
};
// Those that are pressed several times to get on.
const repeatedHints = ['↑↓', '←→', 'Tab'];

const isSame = (one, other) => one?.kind === other?.kind && one.value === other.value;

function isWithin(area, { x, y }) {
  return Boolean(area) && x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;
}

const isNear = (one, other) => Math.abs(one.x - other.x) <= 1 && Math.abs(one.y - other.y) <= 1;

// Whether the click with this number in a row of quick ones on the same target has nothing left to do.
function isSpent({ kind, value }, count) {
  if (kind === 'session' || kind === 'plugin-row') return count > 2;
  return count > 1 && (kind === 'action' || kind === 'plugin-button' || (kind === 'hint' && !repeatedHints.includes(value)));
}

const relativeTo = (area, event) => ({ ...event, x: event.x - area.x, y: event.y - area.y });

// Takes the events of the mouse apart: what begins in the pane of claude goes to claude-mouse.js until the button is let
// go. Everything else is a click if it is let go where it was pressed. From the controller:
// - `size()`, `model()` for finding out what stands at a place, `isBlocked()` if nothing may be clicked now
// - `dialog()` the open one or null, `scrollRoom()` how far it can be scrolled
// - `claudeArea()` the cells of claude, null if they are not visible. `selectedId()`, `focusClaude()`
// - `listArea()` that of the sessions, `scrollList(step)`
// - `pluginArea()` that of the plugins, null if they are not shown, `scrollPlugins(y, step)` for the box at this line
// - `cockpit` what a click does: `toList`, `select(id)`, `open`, `toggleArchive`, `filterBy(tag)`, `startFilter`,
//   `endFilter`, `pressLetter(letter)`, `pressKey(name)`, and for the plugins `toPlugins`, `selectPluginRow(id, row)`,
//   `openPluginRow`, `pressPluginButton(id, index)` and `focusPlugin(id)`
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
  pluginArea,
  scrollPlugins,
  cockpit,
  claudeMouse,
  now,
}) {
  // The target under the held button as { target, dialog, count }, null if there is none.
  let pressed = null;
  // As { target, dialog, count, x, y, at, hasUncovered }. `dialog` is the one that was open then, `count` how many quick
  // clicks on this target there were, and `hasUncovered` says that the pane of claude was not visible before.
  let lastClick = null;
  // A press that was ignored, until the button is let go.
  let isIgnored = false;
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
    'plugin-row'(value, { isDouble }) {
      const [id, ...row] = value.split('\n');
      cockpit.selectPluginRow(id, row.join('\n'));
      if (isDouble) cockpit.openPluginRow();
    },
    'plugin-button'(value) {
      const lines = value.split('\n');
      cockpit.pressPluginButton(lines[0], Number(lines.at(-1)));
    },
    'plugin-box': (id) => cockpit.focusPlugin(id),
  };

  function pressHint(hint, column) {
    const names = hintKeys[hint];
    if (names) cockpit.pressKey(names[Math.min(column, names.length - 1)]);
    else cockpit.pressLetter(hint.toLowerCase());
  }

  function run(target, isDouble) {
    const { kind, value, column } = target;
    if (kind === 'hint') pressHint(value, column);
    else if (kind === 'control') dialog().click(value, target);
    else if (Object.hasOwn(actions, kind)) {
      if (pluginTargets.includes(kind)) cockpit.toPlugins();
      else cockpit.toList();
      cockpit.endFilter();
      actions[kind](value, { isDouble });
    }
  }

  const isRepeated = (target) => isSame(lastClick.target, target) && lastClick.dialog === dialog();

  // Whoever clicks twice means what was there at the first click, not what has come under the mouse with it.
  function isMeantForBefore(event, target) {
    if (lastClick.hasUncovered && target?.kind === 'claude') return true;
    return event.button === LEFT && isNear(lastClick, event) && !isRepeated(target);
  }

  function press(event) {
    pressed = null;
    isIgnored = false;
    claudeMouse.release();
    heldArea = null;
    if (isBlocked()) return;
    const area = claudeArea();
    const target = targetAt(event);
    if (lastClick && now() - lastClick.at > DOUBLE_CLICK_MS) lastClick = null;
    const count = lastClick && event.button === LEFT && isRepeated(target) ? lastClick.count + 1 : 1;
    if (lastClick && (isMeantForBefore(event, target) || isSpent(lastClick.target, count))) {
      isIgnored = true;
      lastClick.at = now();
      return;
    }
    // Behind a dialog nothing can be clicked.
    if (dialog() && !['control', 'hint'].includes(target?.kind)) return;
    if (target?.kind === 'claude') {
      lastClick = null;
      if (!focusClaude() || !isWithin(area, event)) return;
      heldArea = area;
      claudeMouse.press(selectedId(), relativeTo(area, event));
    } else if (target && event.button === LEFT) {
      pressed = { target, dialog: dialog(), count };
    }
  }

  function release(event) {
    if (heldArea) {
      claudeMouse.release(relativeTo(claudeArea() ?? heldArea, event));
      return;
    }
    if (!pressed || event.button !== LEFT) return;
    const { target: before, dialog: dialogBefore, count } = pressed;
    pressed = null;
    const target = targetAt(event);
    // Something else can have come under the mouse meanwhile.
    if (!isSame(before, target) || dialog() !== dialogBefore) return;
    const wasVisible = Boolean(claudeArea());
    run(target, count === 2);
    const hasUncovered = !wasVisible && Boolean(claudeArea());
    lastClick = { target, dialog: dialogBefore, count, x: event.x, y: event.y, at: now(), hasUncovered };
  }

  function turnWheel(event) {
    if (isBlocked()) return;
    const step = event.action === 'wheel-up' ? -1 : 1;
    const area = claudeArea();
    if (dialog()) {
      const name = step < 0 ? 'up' : 'down';
      if (!dialog().view().scrollHint || scrollRoom().mostScroll <= 0) return;
      for (let i = 0; i < DIALOG_WHEEL_ROWS; i++) dialog().pressKey({ name }, scrollRoom());
    } else if (isWithin(pluginArea(), event)) scrollPlugins(event.y, step);
    else if (isWithin(area, event)) claudeMouse.turnWheel(selectedId(), relativeTo(area, event));
    else if (isWithin(listArea(), event)) scrollList(step);
  }

  // Tells whether something can have changed.
  function handle(event) {
    const { action } = event;
    if (action === 'up' && isIgnored) return false;
    if (action === 'move') {
      const area = claudeArea();
      const isOnClaude = isWithin(area, event) && !isWithin(pluginArea(), event);
      if (isOnClaude && !isBlocked()) claudeMouse.move(selectedId(), relativeTo(area, event));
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
