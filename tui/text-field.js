const { clustersOf, printable } = require('./cells');

// Far more than a name, a path or a note needs. With each key the text is taken apart anew.
const MAX_LENGTH = 10000;
const wordCharacter = /[\p{L}\p{N}_]/u;

const textOf = (clusters) => clusters.map(({ text }) => text).join('');
const oneLine = (text) => printable(text.replace(/^[\r\n]+|[\r\n]+$/g, '').replace(/[\r\n]+/g, ' '));

// The text of one line that a user edits. `cursor` counts characters as a reader sees them.
function createTextField(initial = '') {
  let clusters = clustersOf(oneLine(initial));
  let cursor = clusters.length;
  // The first character that is shown.
  let first = 0;

  function insert(typed) {
    const others = textOf(clusters);
    const room = Math.max(0, MAX_LENGTH - others.length);
    const added = oneLine(typed.slice(0, MAX_LENGTH)).slice(0, room).toWellFormed();
    const before = textOf(clusters.slice(0, cursor)) + added;
    const after = textOf(clusters.slice(cursor));
    // An accent joins the letter before it, so both are only known together.
    clusters = clustersOf(before + after);
    let length = 0;
    cursor = 0;
    while (cursor < clusters.length && length < before.length) length += clusters[cursor++].text.length;
  }

  function wordStart() {
    const isWord = (index) => wordCharacter.test(clusters[index].text);
    let index = cursor;
    while (index > 0 && !isWord(index - 1)) index--;
    while (index > 0 && isWord(index - 1)) index--;
    return index;
  }

  function wordEnd() {
    const isWord = (index) => wordCharacter.test(clusters[index].text);
    let index = cursor;
    while (index < clusters.length && !isWord(index)) index++;
    while (index < clusters.length && isWord(index)) index++;
    return index;
  }

  function remove(from, to) {
    clusters = [...clusters.slice(0, from), ...clusters.slice(to)];
    cursor = from;
  }

  const moveTo = (index) => (cursor = Math.max(0, Math.min(index, clusters.length)));

  const keys = {
    left: (byWord) => moveTo(byWord ? wordStart() : cursor - 1),
    right: (byWord) => moveTo(byWord ? wordEnd() : cursor + 1),
    home: () => moveTo(0),
    end: () => moveTo(clusters.length),
    backspace: (byWord) => remove(byWord ? wordStart() : Math.max(0, cursor - 1), cursor),
    delete: (byWord) => remove(cursor, byWord ? wordEnd() : cursor + 1),
  };

  function pressKey({ name, ctrl, alt }) {
    if (name === 'space' && !ctrl && !alt) insert(' ');
    else if (Object.hasOwn(keys, name)) keys[name](ctrl || alt);
  }

  // To a column of what is visible.
  function moveToColumn(column) {
    let used = first > 0 ? 1 : 0;
    let index = first;
    while (index < clusters.length && used + clusters[index].width <= column) used += clusters[index++].width;
    cursor = index;
  }

  // From which character on everything before `end` has room, with a mark for what is hidden.
  function earliestFirst(end, room) {
    let used = 0;
    let index = end;
    while (index > 0) {
      const { width } = clusters[index - 1];
      const mark = index > 1 ? 1 : 0;
      if (used + width + mark > room) break;
      used += width;
      index--;
    }
    return index;
  }

  // What is visible in so many cells, and in which of them the cursor stands.
  function view(width) {
    const isBeforeLast = cursor < clusters.length - 1;
    const underCursor = (clusters[cursor]?.width ?? 1) + (isBeforeLast ? 1 : 0);
    // Nothing stays empty at the end while something is hidden at the beginning.
    const latest = earliestFirst(clusters.length, width - 1);
    first = Math.max(earliestFirst(cursor, width - underCursor), Math.min(first, cursor, latest));
    let text = first > 0 ? '…' : '';
    let used = first > 0 ? 1 : 0;
    let cursorAt = used;
    for (let index = first; index < clusters.length; index++) {
      const isLast = index === clusters.length - 1;
      if (index === cursor) cursorAt = used;
      if (used + clusters[index].width + (isLast ? 0 : 1) > width) return { text: `${text}…`, cursor: cursorAt };
      text += clusters[index].text;
      used += clusters[index].width;
    }
    return { text, cursor: cursor === clusters.length ? used : cursorAt };
  }

  return {
    get value() {
      return textOf(clusters);
    },
    get before() {
      return textOf(clusters.slice(0, cursor));
    },
    set(text) {
      clusters = clustersOf(oneLine(text));
      cursor = clusters.length;
    },
    insert,
    pressKey,
    moveToColumn,
    view,
  };
}

module.exports = { createTextField };
