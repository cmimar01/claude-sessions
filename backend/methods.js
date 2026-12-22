const fs = require('fs');
const path = require('path');

const imagePasteKey = process.platform === 'win32' ? '\x1bv' : '\x16';

function parseTags(text) {
  const tags = text.split(/[\s,]+/).map((token) => token.replace(/^#+/, '')).filter(Boolean);
  const byLowerCase = new Map(tags.map((tag) => [tag.toLowerCase(), tag]));
  return [...byLowerCase.values()];
}

// `stat` follows links, the entries of `readdir` do not.
async function isFolder(file) {
  try {
    return (await fs.promises.stat(file)).isDirectory();
  } catch {
    return false;
  }
}

async function folderNames(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return [];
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

function createMethods({ store, status, sessions, shutdown }) {
  return {
    list: () => ({ store: store.state, running: sessions.runningIds(), ...status.snapshot(), warning: store.warning }),
    permissions: () => status.snapshot().permissions,
    'set-default-cwd': ({ cwd }) => store.setOptions({ defaultCwd: cwd }),
    'set-bypass-permissions': ({ enabled }) => store.setOptions({ bypassPermissions: enabled }),
    'set-soft-terminal': ({ enabled }) => store.setOptions({ softTerminal: enabled }),
    create: (params) => sessions.create(params),
    rename: ({ id, name }) => store.update(id, { name, autoNamed: false }),
    'set-note': ({ id, note }) => store.update(id, { note: note || undefined }),
    'set-tags': ({ id, text }) => store.update(id, { tags: parseTags(text) }),
    attach: (params) => sessions.attach(params),
    'mark-waiting': ({ id }) => {
      status.setBusy(id, false);
      status.clearPermission(id);
    },
    write: (params) => sessions.write(params),
    'paste-image': ({ id }) => sessions.write({ id, data: imagePasteKey }),
    resize: (params) => sessions.resize(params),
    view: (params) => status.setView(params),
    stop: (params) => sessions.stop(params),
    restart: (params) => sessions.restart(params),
    remove: (params) => sessions.remove(params),
    'set-archived': (params) => sessions.archive(params),
    'set-cwd': (params) => sessions.setCwd(params),
    fork: (params) => sessions.fork(params),
    'list-dir': (params) => folderNames(params.path),
    shutdown: async () => {
      await sessions.stopAll();
      shutdown();
    },
  };
}

module.exports = { createMethods };
