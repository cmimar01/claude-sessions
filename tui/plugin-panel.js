const { buttonFor, createPluginBoxes } = require('../client/plugin-boxes');
const { columnAreas, buttonsOf, entryRows, visibleEntries } = require('./plugin-column');

// Whoever moves through the list does not want to load the boxes for every session on the way.
const LOAD_DELAY_MS = 120;

// The boxes of the plugins: which one has the focus, and the place in each of them.
// `request(method, params)` resolves to undefined if it has failed, `onRun(box, button)` runs what a button does, and
// `onShow(row)` shows a row in full.
function createPluginPanel({ request, onChange, onRun, onShow }) {
  // By plugin as { sessionId, selected, index, scroll, isScrolled, endId }. `selected` is null for the first row, or the
  // last one with `followEnd`, whichever that will be, `index` where it was last, and `isScrolled` says that the box has
  // moved away from it. `endId` is the last row as long as the box shows it, else null.
  const places = new Map();
  let focusedId = null;
  let area = null;
  const loaded = createPluginBoxes({
    ui: 'tui',
    load: (plugin, id) => request('plugin-view', { plugin, id }),
    onChange,
    delayMs: LOAD_DELAY_MS,
  });

  const newPlace = (sessionId) => ({ sessionId, selected: null, index: 0, scroll: 0, isScrolled: false, endId: null });

  function placeOf({ id, sessionId }) {
    if (places.get(id)?.sessionId !== sessionId) places.set(id, newPlace(sessionId));
    return places.get(id);
  }

  // The row that is selected, or if it has gone the one that took its place.
  function settleSelection(box) {
    const place = placeOf(box);
    const rows = box.panel?.rows ?? [];
    if (place.selected === null || !rows.length) return;
    const index = rows.findIndex(({ id }) => id === place.selected);
    place.index = index === -1 ? Math.min(place.index, rows.length - 1) : index;
    place.selected = rows[place.index].id;
  }

  const lastRow = ({ panel }) => panel?.rows.at(-1);
  const defaultRow = (box) => (box.panel?.followEnd ? lastRow(box) : box.panel?.rows[0]);

  // A box that has shown its end goes on to the new one.
  function followEnd(box) {
    const place = placeOf(box);
    if (!box.panel?.followEnd || place.endId === null || place.endId === lastRow(box)?.id) return;
    place.scroll = Infinity;
    place.isScrolled = true;
  }

  function boxes() {
    return loaded.boxes().map((box) => {
      const { selected, scroll, isScrolled } = placeOf(box);
      return { ...box, selected: selected ?? defaultRow(box)?.id ?? null, scroll, isScrolled };
    });
  }

  const focused = () => boxes().find(({ id }) => id === focusedId);
  const rowOf = ({ panel, selected }) => panel?.rows.find(({ id }) => id === selected);
  const find = (id) => boxes().find((box) => box.id === id);

  // To be called after every change of the view, with the plugins of the state, the selected session or null, and the area
  // of the column, null if it is not shown. Without one nothing is loaded.
  function settle({ plugins, sessionId, area: newArea }) {
    area = newArea;
    if (area) loaded.show(plugins, sessionId);
    const all = loaded.boxes();
    all.forEach(settleSelection);
    if (!all.some(({ id }) => id === focusedId)) focusedId = (all.find(({ isOpen }) => isOpen) ?? all[0])?.id ?? null;
    if (!area) return;
    all.forEach(followEnd);
    columnAreas(boxes(), area, focusedId).places.forEach(({ box, isOpen, area: boxArea }) => {
      if (!isOpen || !box.panel) return;
      const { items, first, count } = visibleEntries(box, entryRows(boxArea));
      const place = placeOf(box);
      place.scroll = first;
      place.endId = first + count >= items.length ? (lastRow(box)?.id ?? null) : null;
    });
  }

  function select(box, index) {
    const place = placeOf(box);
    const rows = box.panel?.rows ?? [];
    if (!rows.length) return;
    place.index = Math.max(0, Math.min(index, rows.length - 1));
    const isFollowing = box.panel.followEnd && place.index === rows.length - 1;
    place.selected = isFollowing ? null : rows[place.index].id;
    place.isScrolled = false;
  }

  function moveBy(step) {
    const box = focused();
    if (!box?.isOpen) return;
    select(box, (box.panel?.rows ?? []).findIndex(({ id }) => id === box.selected) + step);
  }

  function pageLength() {
    const place = area && columnAreas(boxes(), area, focusedId).places.find(({ box }) => box.id === focusedId);
    if (!place?.isOpen || !place.box.panel) return 1;
    return Math.max(1, visibleEntries(place.box, entryRows(place.area)).count);
  }

  function setOpen({ id, isOpen }, open) {
    if (isOpen !== open) void request('set-plugin-open', { plugin: id, ui: 'tui', open });
  }

  function moveFocus(step) {
    const all = boxes();
    if (!all.length) return;
    const index = all.findIndex(({ id }) => id === focusedId);
    focusedId = all[(index + step + all.length) % all.length].id;
  }

  function activate() {
    const box = focused();
    if (!box) return;
    const row = rowOf(box);
    if (!box.isOpen) setOpen(box, true);
    else if (row?.onSelect) onRun(box, { label: row.title, confirm: null, action: row.onSelect });
    else if (row) onShow(row);
  }

  // The keys that belong to the app, not to a plugin.
  const keys = {
    up: () => moveBy(-1),
    down: () => moveBy(1),
    pageup: () => moveBy(-pageLength()),
    pagedown: () => moveBy(pageLength()),
    home: () => moveBy(-Infinity),
    end: () => moveBy(Infinity),
    enter: activate,
    space: () => focused() && setOpen(focused(), !focused().isOpen),
    tab: ({ shift = false } = {}) => moveFocus(shift ? -1 : 1),
  };

  // Those of the plugin with the focus.
  function pressLetter(letter) {
    const box = focused();
    const button = box?.isOpen && buttonFor(box.panel, rowOf(box), letter);
    if (button) onRun(box, button);
  }

  return {
    keys,
    settle,
    pressLetter,
    handleEvent: loaded.handleEvent,
    focusBox: (id) => (focusedId = id),
    selectRow(id, rowId) {
      focusedId = id;
      const box = find(id);
      if (box) select(box, (box.panel?.rows ?? []).findIndex((row) => row.id === rowId));
    },
    pressButton(id, index) {
      focusedId = id;
      const box = find(id);
      const button = box?.panel && buttonsOf(box)[index];
      if (button) onRun(box, button);
    },
    // Leaves the selected row, the next key goes back to it.
    scrollAt(y, step) {
      const isAt = ({ area: { y: top, height } }) => y >= top && y < top + height;
      const place = area && columnAreas(boxes(), area, focusedId).places.find(isAt);
      if (!place?.isOpen) return;
      const kept = placeOf(place.box);
      kept.scroll = Math.max(0, kept.scroll + step);
      kept.isScrolled = true;
      // The one it has been scrolled away from.
      if (!place.box.panel?.followEnd) kept.selected ??= place.box.selected;
    },
    view: () => ({ boxes: boxes(), focusedId }),
  };
}

module.exports = { createPluginPanel };
