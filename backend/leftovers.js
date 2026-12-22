const fs = require('fs');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');
const { writeFileAtomically } = require('./files');
const { describeError } = require('./log');
const osProcesses = require('./processes');

// If the backend crashes, its claude processes mostly end with their terminals, but not all and not at once. A second
// claude on the same transcript would spoil it. So the backend notes what it has started, and the next one ends what
// is left of it. Many other claude processes can run on this computer: only what is certainly ours is ended.
const TIMEOUT_MS = 5000;
const WAIT_MS = 25;
const START_TOLERANCE_MS = 2000;
const RENAME_ATTEMPTS = 5;
const anyClaudeIdPattern = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const claudeIdPattern = new RegExp(`^${anyClaudeIdPattern.source}$`, 'i');

const filePath = (dataDir) => path.join(dataDir, 'running.json');

// An entry is { pid, backendPid, id, claudeId, startedAt }, without a claudeId it is a setup.
function readEntries(file) {
  if (!fs.existsSync(file)) return [];
  const { processes } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isUsable = (entry) => Number.isInteger(entry?.pid) && entry.pid > 0 && typeof entry.id === 'string';
  if (!processes.every(isUsable)) throw new TypeError('Unbrauchbarer Eintrag');
  return processes;
}

const isFromThatTime = ({ startedAt }, found) =>
  found.startedAt !== null && Math.abs(found.startedAt - startedAt) <= START_TOLERANCE_MS;

const namesSessionOf = ({ claudeId }, { commandLine }) =>
  claudeIdPattern.test(claudeId) && Boolean(commandLine?.includes(claudeId));

const isClaudeOf = (entry, found) => namesSessionOf(entry, found) && isFromThatTime(entry, found);

const isSetupOf = (entry, found) => found.parentPid === entry.backendPid && isFromThatTime(entry, found);

// The user may have resumed the session by hand and got the old PID. And on Linux a claude that sets its title erases
// its command line.
function mayBeClaudeOf(entry, found, bootedAt) {
  const { startedAt, commandLine } = found;
  // Whatever runs has started after the computer, so it cannot be a claude from before.
  if (startedAt === null) return !(bootedAt - entry.startedAt > START_TOLERANCE_MS);
  if (namesSessionOf(entry, found)) return true;
  return isFromThatTime(entry, found) && !anyClaudeIdPattern.test(commandLine ?? '');
}

// A launcher such as `claude.cmd` with the claude it has started. Whatever else a claude has opened, such as an editor
// or a server, belongs to the user.
function withLaunched(entry, claude, table) {
  const isLaunchedBy = (parent) => (found) =>
    found.parentPid === parent.pid && found.startedAt >= parent.startedAt && namesSessionOf(entry, found);
  const all = [claude];
  for (const parent of all) all.push(...table.filter(isLaunchedBy(parent)).filter((found) => !all.includes(found)));
  return all;
}

// From the entries of the last backend and the processes that run: those `toEnd`, and the entries that are `uncertain`.
function findLeftovers(entries, table, bootedAt) {
  const toEnd = [];
  const uncertain = [];
  entries.forEach((entry) => {
    const found = table.find(({ pid }) => pid === entry.pid);
    if (!found) return;
    if (!entry.claudeId) {
      if (isSetupOf(entry, found)) toEnd.push(found);
    } else if (isClaudeOf(entry, found)) toEnd.push(...withLaunched(entry, found, table));
    else if (mayBeClaudeOf(entry, found, bootedAt)) uncertain.push(entry);
  });
  return { toEnd, uncertain };
}

async function lookUp(entries, { log, readProcesses, bootedAt, timeoutMs }) {
  try {
    const pids = entries.map(({ pid }) => pid);
    const claudeIds = entries.map(({ claudeId }) => claudeId).filter((claudeId) => claudeIdPattern.test(claudeId));
    return findLeftovers(entries, await readProcesses(pids, timeoutMs, claudeIds), bootedAt());
  } catch (error) {
    log(`Übrig gebliebene Prozesse nicht geprüft, keiner wird beendet: ${describeError(error)}`);
    const unknown = entries.map(({ pid }) => ({ pid, parentPid: null, startedAt: null, commandLine: null }));
    return findLeftovers(entries, unknown, bootedAt());
  }
}

async function endAll(leftovers, { log, isAlive, endProcesses, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  const pids = leftovers.map(({ pid }) => pid);
  log(`Übrig gebliebene Prozesse werden beendet: ${pids.join(', ')}`);
  try {
    await endProcesses(leftovers, timeoutMs);
  } catch (error) {
    log(`Beenden fehlgeschlagen: ${describeError(error)}`);
  }
  while (pids.some(isAlive) && Date.now() < deadline) await delay(WAIT_MS);
}

// Ends what the last backend for this folder has left behind. Resolves to the entries of those that may still run.
// Their sessions must not start until they are gone, see `blockingPid`.
async function endLeftovers({ dataDir, log, processes = osProcesses, timeoutMs = TIMEOUT_MS }) {
  const { isAlive } = processes;
  const deadline = Date.now() + timeoutMs;
  const file = filePath(dataDir);
  let entries = [];
  try {
    entries = readEntries(file);
  } catch (error) {
    log(`running.json nicht lesbar, übrig gebliebene Prozesse werden nicht gesucht: ${describeError(error)}`);
  }
  const alive = entries.filter(({ pid }) => isAlive(pid));
  // Usually all have ended with their terminals. Asking Windows takes a second.
  const found = alive.length ? await lookUp(alive, { ...processes, log, timeoutMs }) : { toEnd: [], uncertain: [] };
  if (found.toEnd.length) {
    await endAll(found.toEnd, { ...processes, log, timeoutMs: Math.max(1, deadline - Date.now()) });
  }
  const isOurs = ({ pid }) => found.toEnd.some((leftover) => leftover.pid === pid);
  const blocked = alive.filter((entry) => isAlive(entry.pid) && (found.uncertain.includes(entry) || isOurs(entry)));
  if (blocked.length) log(`Läuft vielleicht noch: ${blocked.map(({ pid }) => pid).join(', ')}`);
  else removeFile(file, log);
  return blocked;
}

function removeFile(file, log) {
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    log(`running.json nicht gelöscht: ${describeError(error)}`);
  }
}

// Keeps running.json current: it names every process of a session and exists only while there is one.
// `blocked` is the result of `endLeftovers`.
function createRunningFile({ dataDir, log, blocked = [], isAlive = osProcesses.isAlive }) {
  const file = filePath(dataDir);
  const entries = new Set(blocked);

  // That the file cannot be written is no reason to do without the session.
  function save() {
    try {
      if (entries.size === 0) {
        fs.rmSync(file, { force: true });
        return;
      }
      writeFileAtomically(file, JSON.stringify({ pid: process.pid, processes: [...entries] }), {
        mode: 0o600,
        renameAttempts: RENAME_ATTEMPTS,
      });
    } catch (error) {
      log(`running.json nicht geschrieben: ${describeError(error)}`);
    }
  }

  // To be called right after the start, a crash in between would leave the process unknown. Returns what removes it.
  function add({ pid, id, claudeId }) {
    const entry = { pid, backendPid: process.pid, id, claudeId, startedAt: Date.now() };
    entries.add(entry);
    save();
    return () => {
      entries.delete(entry);
      save();
    };
  }

  // The number of an old process with which the session must not run at the same time.
  function blockingPid(id) {
    const old = blocked.filter((entry) => entry.id === id && entries.has(entry));
    const gone = old.filter(({ pid }) => !isAlive(pid));
    gone.forEach((entry) => entries.delete(entry));
    if (gone.length) save();
    return old.find((entry) => entries.has(entry))?.pid;
  }

  return { add, blockingPid };
}

module.exports = { createRunningFile, endLeftovers, findLeftovers };
