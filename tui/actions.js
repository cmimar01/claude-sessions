const { allowedActions, findSession } = require('../client/session-list');

// What the letters do, in the order of the panel. `action` is one of `allowedActions`, `short` is for the single line
// in a low window.
const definitions = [
  { key: 'n', name: 'new', label: 'Neue Session', short: 'Neu', isComing: true },
  { key: 'u', name: 'rename', label: 'Umbenennen', isComing: true },
  { key: 'o', name: 'note', label: 'Notiz und Tags', short: 'Notiz', isComing: true },
  { key: 'r', name: 'restart', label: 'Neu starten', short: 'Neustart', action: 'restart' },
  { key: 'f', name: 'fork', label: 'Forken', action: 'fork' },
  { key: 'a', name: 'archive', label: 'Archivieren', short: 'Archiv', action: 'archive' },
  { key: 'm', name: 'more', label: 'Mehr zur Session…', short: 'Mehr', isComing: true },
  { key: 'p', name: 'update-tools', label: 'Tools aktualisieren', short: 'Tools', isComing: true },
  { key: 'e', name: 'settings', label: 'Einstellungen', isComing: true },
  { key: 'x', name: 'close', label: 'TUI schliessen', short: 'Schliessen' },
  { key: 'q', name: 'end-everything', label: 'Alles beenden', short: 'Beenden' },
];
const restore = { key: 'a', name: 'restore', label: 'Wiederherstellen', short: 'Zurückholen', action: 'restore' };

// For the selected session, each with `isAllowed`.
function actionsFor(state, selectedId) {
  const allowed = allowedActions(state, selectedId);
  const isArchived = Boolean(findSession(state, selectedId)?.archived);
  return definitions
    .map((definition) => (definition.name === 'archive' && isArchived ? restore : definition))
    .map(({ short, ...rest }) => ({
      ...rest,
      short: short ?? rest.label,
      isAllowed: !rest.isComing && (!rest.action || allowed.has(rest.action)),
    }));
}

module.exports = { actionCount: definitions.length, actionsFor };
