const { actionLabel } = require('../client/messages');
const { allowedActions, findSession } = require('../client/session-list');

// What the letters do, in the order of the panel. `action` is one of `allowedActions`, `short` is for the single line
// in a low window.
const definitions = [
  { key: 'n', name: 'new', label: 'Neue Session', short: 'Neu' },
  { key: 'u', name: 'rename', label: 'Umbenennen', action: 'rename' },
  { key: 'o', name: 'note', label: 'Notiz und Tags', short: 'Notiz', action: 'note' },
  { key: 'r', name: 'restart', label: 'Neu starten', short: 'Neustart', action: 'restart' },
  { key: 'f', name: 'fork', label: 'Forken', action: 'fork' },
  { key: 'a', name: 'archive', label: 'Archivieren', short: 'Archiv', action: 'archive' },
  { key: 'm', name: 'more', label: 'Mehr zur Session…', short: 'Mehr', needsSession: true },
  { key: 's', name: 'skills', label: 'Skill-Verlauf', short: 'Skills' },
  { key: 'p', name: 'update-tools', label: 'Tools aktualisieren', short: 'Tools' },
  { key: 'e', name: 'settings', label: 'Einstellungen' },
  { key: 'x', name: 'close', label: 'TUI schliessen', short: 'Schliessen' },
  { key: 'q', name: 'end-everything', label: 'Alles beenden', short: 'Beenden' },
];
const restore = { key: 'a', name: 'restore', label: 'Wiederherstellen', short: 'Zurückholen', action: 'restore' };

const toolsResult = { key: 'p', name: 'update-tools', label: 'Update-Ergebnis zeigen', short: 'Ergebnis' };

// What the window offers in its context menu and has no letter in the panel.
const furtherActions = [
  { key: 'k', name: 'copy-resume' },
  { key: 'o', name: 'open-folder' },
  { key: 'l', name: 'open-link', isHiddenOtherwise: true },
  { key: 'b', name: 'stop' },
  { key: 'v', name: 'set-cwd' },
  { key: 'n', name: 'restart-outdated' },
  { key: 'e', name: 'remove' },
];

// For the selected session, each with `isAllowed`. `toolsPhase` is that of tools-update.js.
function actionsFor(state, selectedId, toolsPhase = null) {
  const session = findSession(state, selectedId);
  const allowed = allowedActions(state, selectedId);
  const replaced = {
    ...(session?.archived && { archive: restore }),
    ...(toolsPhase === 'ended' && { 'update-tools': toolsResult }),
  };
  const isAllowed = ({ name, action, needsSession }) => {
    if (name === 'update-tools') return toolsPhase !== 'running';
    if (needsSession) return Boolean(session);
    return !action || allowed.has(action);
  };
  return definitions
    .map((definition) => replaced[definition.name] ?? definition)
    .map((definition) => {
      const short = definition.short ?? definition.label;
      return { ...definition, short, isAllowed: isAllowed(definition) };
    });
}

// The entries of «Mehr zur Session…», under the same conditions as in the window.
function menuEntries(state, selectedId) {
  const allowed = allowedActions(state, selectedId);
  return furtherActions
    .filter(({ name, isHiddenOtherwise }) => !isHiddenOtherwise || allowed.has(name))
    .map(({ key, name }) => {
      const label = actionLabel(name, state.outdated.length);
      return { key, name, label, isAllowed: allowed.has(name) };
    });
}

module.exports = { actionCount: definitions.length, actionsFor, menuEntries };
