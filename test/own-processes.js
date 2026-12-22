const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { endProcesses, isAlive, readProcesses } = require('../backend/processes');

const TIMEOUT_MS = 30000;
// Linux tells the start of a process only in steps of 10 ms.
const ROUNDING_MS = 50;

// Ends the processes in `known()`, a list of { pid, seenAt } that may still grow, until none is left. Windows gives a
// number away again within seconds, also to a program of the user. So a process is only ours if it was already there
// when ours was seen with this number.
async function endOwnProcesses(known) {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const alive = known().filter(({ pid }) => isAlive(pid));
    if (alive.length === 0) return;
    const isOwn = (found) => alive.some(({ pid, seenAt }) => pid === found.pid && found.startedAt <= seenAt + ROUNDING_MS);
    const own = (await readProcesses([], TIMEOUT_MS)).filter(isOwn);
    if (own.length === 0) return;
    assert.ok(Date.now() < deadline, `Still running: ${own.map(({ pid }) => pid)}`);
    await endProcesses(own, TIMEOUT_MS);
  }
}

// What the backend of a folder has started, also a claude that has not logged anything yet.
function recordedProcesses(dataDir) {
  try {
    const { processes } = JSON.parse(fs.readFileSync(path.join(dataDir, 'running.json'), 'utf8'));
    return processes.map(({ pid, startedAt }) => ({ pid, seenAt: startedAt }));
  } catch {
    return [];
  }
}

module.exports = { endOwnProcesses, recordedProcesses };
