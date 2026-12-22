const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomically } = require('./files');

function parseState(text) {
  try {
    const state = JSON.parse(text);
    const isState = Array.isArray(state?.sessions) && state.sessions.every((session) => session?.id);
    return isState ? state : null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function moveAside(file) {
  // Windows allows no colons in file names.
  const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.renameSync(file, aside);
  return `Die Liste der Sessions war nicht lesbar und beginnt leer. Die alte Datei liegt unter ${aside}`;
}

function applyChanges(target, changes) {
  Object.assign(target, changes);
  Object.keys(changes)
    .filter((key) => changes[key] === undefined)
    .forEach((key) => delete target[key]);
}

function createStore({ dataDir, onChange, homeDir = os.homedir() }) {
  const file = path.join(dataDir, 'sessions.json');
  let state = { defaultCwd: homeDir, sessions: [] };
  let warning = null;

  // Any other error than an unreadable content ends the start: an empty list would later overwrite a good file.
  if (fs.existsSync(file)) {
    const loaded = parseState(fs.readFileSync(file, 'utf8'));
    if (loaded) state = loaded;
    else warning = moveAside(file);
  }
  state.sessions.forEach((session) => (session.claudeSessionId ??= session.id));

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    writeFileAtomically(file, JSON.stringify(state, null, 2));
    onChange(state);
  }

  function find(id) {
    return state.sessions.find((session) => session.id === id);
  }

  function get(id) {
    const session = find(id);
    if (!session) throw Object.assign(new Error('Session nicht gefunden.'), { code: 'unknown-session' });
    return session;
  }

  function create(fields) {
    const id = crypto.randomUUID();
    const session = { id, claudeSessionId: id, createdAt: new Date().toISOString(), archived: false, ...fields };
    state.sessions.push(session);
    save();
    return session;
  }

  function update(id, changes) {
    applyChanges(get(id), changes);
    save();
  }

  function remove(...ids) {
    state.sessions = state.sessions.filter((session) => !ids.includes(session.id));
    save();
  }

  function setOptions(changes) {
    applyChanges(state, changes);
    save();
  }

  return { state, warning, find, get, create, update, remove, setOptions };
}

module.exports = { createStore };
