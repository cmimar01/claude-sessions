const fs = require('fs');
const path = require('path');
const { isFolder } = require('./files');
const { isWebUrl } = require('./link');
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
const isOptionalFlag = (value) => value === undefined || isFlag(value);
const isOptionalLink = (value) => value === undefined || (isText(value) && isWebUrl(value));
const isOptionalTextList = (value) => value === undefined || isTextList(value);
const isMessage = (value) => isText(value) && value.trim() !== '';
// Far more than any screen shows. The memory for the screen of a session grows with it.
const maxCols = 2000;
const maxRows = 1000;
const isLengthUpTo = (max) => (value) => Number.isInteger(value) && value >= 1 && value <= max;
const isImageNumber = (value) => Number.isInteger(value) && value >= 1;
const maxPids = 10;
const isPidList = (value) =>
  Array.isArray(value) && value.length <= maxPids && value.every((pid) => Number.isInteger(pid) && pid > 0);
// Null is a value too, but none may be missing.
const isGiven = (value) => value !== undefined;
const isSettingValue = (value) => isText(value) || isFlag(value);
const isUi = (value) => value === 'gui' || value === 'tui';
const isIdOrNull = (value) => value === null || isText(value);
const isPluginWidth = (value) => Number.isInteger(value) && value >= 160 && value <= 1200;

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
  plugins,
  launches,
  appUpdate,
  canRunAsAdmin,
  shutdown,
}) {
  function refuseDuringToolsUpdate() {
    if (!toolsUpdate.isRunning()) return;
    const message = 'Claude Code und Plugins werden gerade aktualisiert. Bitte warte, bis das fertig ist.';
    throw Object.assign(new Error(message), { code: 'update-running' });
  }

  async function endEverything() {
    refuseDuringToolsUpdate();
    toolsUpdate.stop();
    await sessions.stopAll();
    shutdown();
  }

  function installAppUpdate({ pids, restart, endSessions }) {
    const check = () => {
      refuseDuringToolsUpdate();
      if (endSessions || sessions.runningIds().length === 0) return;
      throw Object.assign(new Error('Es laufen noch Sessions.'), { code: 'sessions-running' });
    };
    return appUpdate.install({ pids, restart, check, end: endEverything });
  }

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
        appUpdate: appUpdate.state(),
        plugins: plugins.list(),
        canRunAsAdmin,
        warning: [store.warning, appUpdate.warning()].filter(Boolean).join(' ') || null,
      }),
    ],
    permissions: [{}, () => status.snapshot().permissions],
    'set-default-cwd': [{ cwd: isText }, ({ cwd }) => store.setOptions({ defaultCwd: cwd })],
    'set-bypass-permissions': [{ enabled: isFlag }, ({ enabled }) => store.setOptions({ bypassPermissions: enabled })],
    'set-run-as-admin': [{ enabled: isFlag }, ({ enabled }) => store.setOptions({ runAsAdmin: enabled })],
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
    // Here `id` is the session that the UI shows, null for none.
    'plugin-view': [{ plugin: isText, id: isIdOrNull }, plugins.view],
    'plugin-action': [{ plugin: isText, id: isIdOrNull, action: isText, value: isGiven }, plugins.run],
    'set-plugin-enabled': [{ plugin: isText, enabled: isFlag }, plugins.setEnabled],
    'set-plugin-open': [{ plugin: isText, ui: isUi, open: isFlag }, plugins.setOpen],
    'set-plugin-setting': [{ plugin: isText, name: isText, value: isSettingValue }, plugins.setSetting],
    'set-plugin-width': [{ width: isPluginWidth }, ({ width }) => store.setOptions({ pluginWidth: width })],
    'scan-plugins': [{}, plugins.scan],
    'launch-plan': [{ ...session, text: isText }, launches.plan],
    launch: [{ ...session, plan: isObject }, launches.launch],
    'start-session': [
      { cwd: isText, name: isOptionalText, link: isOptionalLink, tags: isOptionalTextList, prompt: isOptionalText },
      ({ tags = [], ...wanted }) => sessions.startNew({ ...wanted, tags: parseTags(tags.join(' ')) }),
    ],
    'send-message': [{ ...session, text: isMessage, isInputEmpty: isOptionalFlag }, sessions.sendMessage],
    'list-dir': [{ path: isText }, (params) => folderNames(params.path)],
    'check-app-update': [{}, () => appUpdate.check()],
    'install-app-update': [{ pids: isPidList, restart: isFlag, endSessions: isFlag }, installAppUpdate],
    shutdown: [{}, endEverything],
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
