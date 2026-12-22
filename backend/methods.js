const fs = require('fs');
const path = require('path');
const { isFolder } = require('./files');
const { resumeCommand } = require('./sessions');

const imagePasteKey = process.platform === 'win32' ? '\x1bv' : '\x16';

function parseTags(text) {
  const tags = text.split(/[\s,]+/).map((token) => token.replace(/^#+/, '')).filter(Boolean);
  const byLowerCase = new Map(tags.map((tag) => [tag.toLowerCase(), tag]));
  return [...byLowerCase.values()];
}

async function folderNames(dir) {
  if (!path.isAbsolute(dir)) return [];
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const areFolders = await Promise.all(
    entries.map((entry) => entry.isDirectory() || (entry.isSymbolicLink() && isFolder(path.join(dir, entry.name)))),
  );
  return entries
    .filter((_entry, index) => areFolders[index])
    .map((entry) => entry.name)
    .sort();
}

const isText = (value) => typeof value === 'string';
const isOptionalText = (value) => value === undefined || isText(value);
const isTextList = (value) => Array.isArray(value) && value.every(isText);
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFlag = (value) => typeof value === 'boolean';
// Far more than any screen shows. The memory for the screen of a session grows with it.
const maxCols = 2000;
const maxRows = 1000;
const isLengthUpTo = (max) => (value) => Number.isInteger(value) && value >= 1 && value <= max;
const isImageNumber = (value) => Number.isInteger(value) && value >= 1;
const isUi = (value) => value === 'gui' || value === 'tui';
const isIdOrNull = (value) => value === null || isText(value);

const session = { id: isText };
const size = { cols: isLengthUpTo(maxCols), rows: isLengthUpTo(maxRows) };

function checkParams(name, checks, params) {
  const wrong = Object.keys(checks).find((key) => !checks[key](params[key]));
  if (wrong) throw Object.assign(new Error(`Ungültiger Parameter für ${name}: ${wrong}`), { code: 'bad-params' });
}

function createMethods({
  store,
  status,
  sessions,
  startupContext,
  outdatedRestart,
  toolsUpdate,
  transcripts,
  skillHistory,
  launches,
  shutdown,
}) {
  // For each method the checks of its params and what it does. An `id` always has to be that of an existing session.
  const definitions = {
    list: [
      {},
      () => ({
        store: store.state,
        running: sessions.runningIds(),
        ...status.snapshot(),
        outdated: startupContext.outdatedIds(),
        updatingTools: toolsUpdate.isRunning(),
        warning: store.warning,
      }),
    ],
    permissions: [{}, () => status.snapshot().permissions],
    'set-default-cwd': [{ cwd: isText }, ({ cwd }) => store.setOptions({ defaultCwd: cwd })],
    'set-bypass-permissions': [{ enabled: isFlag }, ({ enabled }) => store.setOptions({ bypassPermissions: enabled })],
    'set-soft-terminal': [{ enabled: isFlag }, ({ enabled }) => store.setOptions({ softTerminal: enabled })],
    create: [{ cwd: isText, name: isOptionalText, note: isOptionalText }, sessions.create],
    rename: [{ ...session, name: isText }, ({ id, name }) => store.update(id, { name, autoNamed: false })],
    'set-note': [{ ...session, note: isText }, ({ id, note }) => store.update(id, { note: note || undefined })],
    'set-tags': [{ ...session, text: isText }, ({ id, text }) => store.update(id, { tags: parseTags(text) })],
    attach: [{ ...session, ...size }, sessions.attach],
    'mark-waiting': [
      session,
      ({ id }) => {
        status.setBusy(id, false);
        status.clearPermission(id);
      },
    ],
    write: [{ ...session, data: isText }, sessions.write],
    'paste-image': [session, ({ id }) => sessions.write({ id, data: imagePasteKey })],
    resize: [{ ...session, ...size }, sessions.resize],
    view: [{ id: isIdOrNull, focused: isFlag }, status.setView],
    stop: [session, sessions.stop],
    restart: [session, sessions.restart],
    remove: [session, sessions.remove],
    'set-archived': [{ ...session, archived: isFlag }, sessions.archive],
    'set-cwd': [{ ...session, cwd: isText }, sessions.setCwd],
    fork: [session, sessions.fork],
    'resume-command': [session, ({ id }) => resumeCommand(store.get(id))],
    'restart-outdated': [{}, outdatedRestart.restartAll],
    'update-tools': [{}, toolsUpdate.update],
    'prompt-history': [session, transcripts.promptHistory],
    'pasted-image': [{ ...session, number: isImageNumber }, transcripts.pastedImage],
    'find-file': [{ ...session, candidates: isTextList }, transcripts.findFile],
    'skill-history': [session, skillHistory.list],
    'set-skill-history-shown': [
      { ui: isUi, shown: isFlag },
      ({ ui, shown }) => store.setOptions({ skillHistoryShown: { ...store.state.skillHistoryShown, [ui]: shown } }),
    ],
    'launch-plan': [{ ...session, text: isText }, launches.plan],
    launch: [{ ...session, plan: isObject }, launches.launch],
    'list-dir': [{ path: isText }, (params) => folderNames(params.path)],
    shutdown: [
      {},
      async () => {
        if (toolsUpdate.isRunning()) {
          const message = 'Claude Code und Plugins werden gerade aktualisiert. Bitte warte, bis das fertig ist.';
          throw Object.assign(new Error(message), { code: 'update-running' });
        }
        toolsUpdate.stop();
        await sessions.stopAll();
        shutdown();
      },
    ],
  };

  const checked = ([name, [checks, run]]) => [
    name,
    (params = {}) => {
      checkParams(name, checks, params);
      if (checks.id && params.id !== null) store.get(params.id);
      return run(params);
    },
  ];
  return Object.fromEntries(Object.entries(definitions).map(checked));
}

module.exports = { createMethods };
