const { createSkillList } = require('../client/skill-list');
const { visibleRange } = require('./list');

// Whoever moves through the list does not want to load the history of every session on the way.
const LOAD_DELAY_MS = 120;
const ENTRY_ROWS = 2;

// The skills with the latest one first, as { items, first, count }. An id is the place counted from the oldest one, so
// that a new skill changes none of them.
function visibleSkills({ entries, selected, scroll, isScrolled = false }, rows) {
  const items = entries.map((entry, id) => ({ id, rows: ENTRY_ROWS, entry })).reverse();
  const place = { selectedId: selected, scroll, scrolledFor: isScrolled ? selected : null };
  return { items, ...visibleRange(items, place, rows) };
}

// The history of the skills, which can take the place of the actions. While it has the focus, the list does not.
// `request(method, params)` resolves to undefined if it has failed, `onEnter(entry)` shows one in full.
function createSkillPanel({ client, request, onChange, onEnter }) {
  let isShown = false;
  let isFocused = false;
  // The panel gets the focus as soon as there are skills. Until then the list keeps the keys.
  let wantsFocus = false;
  let sessionId = null;
  // Null is the latest one, whichever that will be.
  let selected = null;
  let scroll = 0;
  // Whether the wheel has moved it away from the selected one.
  let isScrolled = false;
  let rows = 0;
  const list = createSkillList({
    async load(id) {
      const entries = await request('skill-history', { id });
      if (!entries) wantsFocus = false;
      return entries;
    },
    delayMs: LOAD_DELAY_MS,
    onChange() {
      if (!list.entries().length) leave();
      else if (wantsFocus) [isFocused, wantsFocus] = [true, false];
      onChange();
    },
  });

  const lastIndex = () => (list.entries()?.length ?? 0) - 1;
  const selectedIndex = () => Math.min(selected ?? Infinity, lastIndex());

  function leave() {
    isFocused = false;
    wantsFocus = false;
    selected = null;
  }

  function toggle() {
    isShown = !isShown;
    isScrolled = false;
    leave();
    wantsFocus = isShown;
    void request('set-skill-history-shown', { ui: 'tui', shown: isShown });
  }

  function moveBy(step) {
    isScrolled = false;
    if (lastIndex() >= 0) selected = Math.max(0, Math.min(selectedIndex() - step, lastIndex()));
  }

  const pageLength = () => Math.max(1, Math.floor(rows / ENTRY_ROWS));

  // The keys that mean something else than in the list as long as the panel has the focus.
  const keys = {
    up: () => moveBy(-1),
    down: () => moveBy(1),
    pageup: () => moveBy(-pageLength()),
    pagedown: () => moveBy(pageLength()),
    home: () => moveBy(-Infinity),
    end: () => moveBy(Infinity),
    enter: () => lastIndex() >= 0 && onEnter(list.entries()[selectedIndex()]),
    escape: leave,
    tab: leave,
  };

  // To be called after every change of the view: with the selected session or null, whether its list takes the keys, and
  // the rows of the panel, 0 if it has no room.
  function settle({ id, isListActive, rows: newRows }) {
    if (id !== sessionId) {
      leave();
      sessionId = id;
      scroll = 0;
      isScrolled = false;
    }
    rows = newRows;
    if (id === null || !isListActive || !rows) leave();
    list.show(isShown ? id : null);
    if (list.entries() && rows) scroll = visibleSkills(view(), rows).first;
  }

  function view() {
    return { entries: list.entries(), selected: selectedIndex(), scroll, isScrolled, isFocused };
  }

  // Not without skills, then the list keeps the keys.
  const focus = () => (isFocused = isShown && rows > 0 && lastIndex() >= 0);

  return {
    keys,
    toggle,
    settle,
    isFocused: () => isFocused,
    focus,
    leave,
    select(id) {
      selected = id;
      isScrolled = false;
      focus();
    },
    // Leaves the selected one, the next key goes back to it.
    scrollBy(step) {
      scroll = Math.max(0, scroll + step);
      isScrolled = true;
    },
    handleEvent(event, params) {
      if (event === 'state') isShown = Boolean(client.state.store.skillHistoryShown?.tui);
      list.handleEvent(event, params);
    },
    // Null if the actions stand there.
    view: () => (isShown ? view() : null),
  };
}

module.exports = { createSkillPanel, visibleSkills };
