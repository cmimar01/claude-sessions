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
const claudeIdPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const filePath = (dataDir) => path.join(dataDir, 'running.json');

// An entry is { pid, backendPid, id, claudeId, startedAt }, without a claudeId it is a setup. `isUnknown` says that a
// backend could not learn anything about the process.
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

// Whatever runs has started after the computer, so it cannot be a claude from before.
const isFromBeforeBoot = ({ startedAt }, bootedAt) => bootedAt - startedAt > START_TOLERANCE_MS;

// The user may have resumed the session by hand and got the old PID. And a claude can have no command line to read: on
// Linux one that sets its title erases it. One that can be read and does not name the session is another program.
function mayBeClaudeOf(entry, found, bootedAt) {
  if (found.startedAt !== null) {
    return namesSessionOf(entry, found) || (isFromThatTime(entry, found) && !found.commandLine);
  }
  if (isFromBeforeBoot(entry, bootedAt)) return false;
  // But after a shutdown with fast startup Windows still counts from the start before it, and a system process that
  // happens to have the PID would block the session for good. So if nothing can be learned about it twice, by two
  // backends, it counts as foreign. A lookup that took too long does not count, the next one can succeed.
  return namesSessionOf(entry, found) || !entry.isUnknown || Boolean(found.isUnchecked);
}

// An entry for another process of the same session.
const entryFor = (entry, { pid, startedAt }) =>
  pid === entry.pid ? entry : { ...entry, pid, startedAt: startedAt ?? entry.startedAt };

// A launcher such as `claude.cmd` with the claude it has started, as `certain`. Whatever else a claude has opened, such
// as an editor or a server, belongs to the user. A child without a command line is the claude if it has started with
// the launcher. Later it can be the claude of a slow launcher or something else, so it is `doubtful`.
function findLaunched(entry, claude, table) {
  const certain = [claude];
  const doubtful = [];
  for (const parent of certain) {
    const children = table.filter((found) => found.parentPid === parent.pid && !certain.includes(found));
    for (const child of children) {
      const age = child.startedAt === null ? null : child.startedAt - parent.startedAt;
      const isErased = child.commandLine === '';
      // The parent of an older one was another process with the same number.
      if ((age !== null && age < 0) || !(isErased || namesSessionOf(entry, child))) continue;
      if (age === null || (isErased && age > START_TOLERANCE_MS)) doubtful.push(child);
      else certain.push(child);
    }
  }
  return { certain, doubtful };
}

// From the entries of the last backend and the processes that run: those `toEnd`, each with its `entry`, the entries
// that are `uncertain`, and those `givenUp`, which count as foreign only because nothing could be learned about them.
function findLeftovers(entries, table, bootedAt) {
  const toEnd = [];
  const uncertain = [];
  const givenUp = [];
  const end = (entry, found) => toEnd.push({ ...found, entry: entryFor(entry, found) });
  entries.forEach((entry) => {
    const found = table.find(({ pid }) => pid === entry.pid);
    if (!found) return;
    if (!entry.claudeId) {
      if (isSetupOf(entry, found)) end(entry, found);
    } else if (isClaudeOf(entry, found)) {
      const { certain, doubtful } = findLaunched(entry, found, table);
      // Without its launcher a doubtful one would still run, but nobody could tell any more whose it is.
      if (doubtful.length) uncertain.push(...[...certain, ...doubtful].map((launched) => entryFor(entry, launched)));
      else certain.forEach((launched) => end(entry, launched));
    } else if (mayBeClaudeOf(entry, found, bootedAt)) {
      const isUnknown = found.startedAt === null && !found.isUnchecked && !namesSessionOf(entry, found);
      uncertain.push(isUnknown ? { ...entry, isUnknown } : entry);
    } else if (found.startedAt === null && !isFromBeforeBoot(entry, bootedAt)) givenUp.push(entry);
  });
  return { toEnd, uncertain, givenUp };
}

async function lookUp(entries, { log, readProcesses, bootedAt, timeoutMs }) {
  try {
    const pids = entries.map(({ pid }) => pid);
    const claudeIds = entries.map(({ claudeId }) => claudeId).filter((claudeId) => claudeIdPattern.test(claudeId));
    return findLeftovers(entries, await readProcesses(pids, timeoutMs, claudeIds), bootedAt());
  } catch (error) {
    log(`Übrig gebliebene Prozesse nicht geprüft, keiner wird beendet: ${describeError(error)}`);
    const isUnchecked = Boolean(error.killed);
    const unknown = entries.map(({ pid }) => ({ pid, parentPid: null, startedAt: null, commandLine: null, isUnchecked }));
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
  const found = alive.length ? await lookUp(alive, { ...processes, log, timeoutMs }) : findLeftovers([], [], 0);
  if (found.givenUp.length) {
    log(`Zweimal nicht prüfbar, gilt als fremd: ${found.givenUp.map(({ pid }) => pid).join(', ')}`);
  }
  if (found.toEnd.length) {
    await endAll(found.toEnd, { ...processes, log, timeoutMs: Math.max(1, deadline - Date.now()) });
  }
  // A process can be there twice: by its own entry and through its launcher.
  const isFirst = ({ pid, id }, index, all) => all.findIndex((other) => other.pid === pid && other.id === id) === index;
  const blocked = [...found.uncertain, ...found.toEnd.map(({ entry }) => entry)]
    .filter(({ pid }) => isAlive(pid))
    .filter(isFirst);
  if (blocked.length) log(`Läuft vielleicht noch: ${blocked.map(({ pid }) => pid).join(', ')}`);
  writeEntries(file, blocked, log);
  return blocked;
}

// The file exists only while there is an entry. That it cannot be written is no reason to do without the sessions.
function writeEntries(file, entries, log) {
  try {
    if (entries.length === 0) {
      fs.rmSync(file, { force: true });
      return;
    }
    writeFileAtomically(file, JSON.stringify({ pid: process.pid, processes: entries }), {
      mode: 0o600,
      renameAttempts: RENAME_ATTEMPTS,
    });
  } catch (error) {
    log(`running.json nicht geschrieben: ${describeError(error)}`);
  }
}

// Keeps running.json current: it names every process of a session and exists only while there is one.
// `blocked` is the result of `endLeftovers`.
function createRunningFile({ dataDir, log, blocked = [], isAlive = osProcesses.isAlive }) {
  const file = filePath(dataDir);
  const entries = new Set(blocked);
  const save = () => writeEntries(file, [...entries], log);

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
