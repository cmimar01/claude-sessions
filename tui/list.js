const { visibleSessions } = require('../client/session-list');

// Stands for the line that opens and closes the archive. The ids of the sessions are UUIDs.
const ARCHIVE_ID = 'archive';
const SESSION_ROWS = 2;

// What the list consists of, as { id, rows, session } or { id, rows, archivedCount, isOpen }. As in the window a filter
// also shows what it finds in the archive.
function listItems(state, { filter, isArchiveOpen }) {
  const { active, archived } = visibleSessions(state, filter);
  const isOpen = isArchiveOpen || filter.trim() !== '';
  const item = (session) => ({ id: session.id, rows: SESSION_ROWS, session });
  const header = { id: ARCHIVE_ID, rows: active.length ? 2 : 1, archivedCount: archived.length, isOpen };
  return [
    ...active.map(item),
    ...(archived.length ? [header] : []),
    ...(archived.length && isOpen ? archived.map(item) : []),
  ];
}

const indexOf = (items, id) => items.findIndex((item) => item.id === id);

function countFitting(items, first, rows) {
  let used = 0;
  let count = 0;
  while (first + count < items.length && used + items[first + count].rows <= rows) {
    used += items[first + count].rows;
    count++;
  }
  return count;
}

// The items to show in so many rows, as { first, count }. It starts from `scroll`, the first one shown until now, and
// moves only as far as the selected one needs. With `scrolledFor` the user has scrolled away from that one.
function visibleRange(items, { selectedId, scroll, scrolledFor }, rows) {
  const isFree = scrolledFor !== null && scrolledFor === selectedId;
  const selected = Math.max(0, isFree ? Math.min(scroll, items.length - 1) : indexOf(items, selectedId));
  let first = Math.max(0, Math.min(scroll, selected));
  while (first < selected && first + countFitting(items, first, rows) <= selected) first++;
  // Nothing stays empty at the end while something is hidden at the beginning.
  while (first > 0 && first - 1 + countFitting(items, first - 1, rows) >= items.length) first--;
  return { first, count: countFitting(items, first, rows) };
}

// The id that is selected after a change of the list: the same one, or if it has gone the one that took its place.
function keepSelected(items, selectedId, itemsBefore) {
  if (items.length === 0) return null;
  if (indexOf(items, selectedId) !== -1) return selectedId;
  const index = Math.min(Math.max(0, indexOf(itemsBefore, selectedId)), items.length - 1);
  const isArchiveInstead = items[index].id === ARCHIVE_ID && index > 0;
  return items[isArchiveInstead ? index - 1 : index].id;
}

function movedBy(items, selectedId, step) {
  if (items.length === 0) return null;
  const index = indexOf(items, selectedId) + step;
  return items[Math.max(0, Math.min(index, items.length - 1))].id;
}

module.exports = { ARCHIVE_ID, keepSelected, listItems, movedBy, visibleRange };
