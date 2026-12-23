const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { endProcesses, isAlive, readProcesses } = require('../backend/processes');

const TIMEOUT_MS = 30000;
// Linux tells the start of a process only in steps of 10 ms.
const ROUNDING_MS = 50;

// Those of `known`, a list of { pid, seenAt }, that still run. Windows gives a number away again within seconds, also to
// a program of the user. So a process is only ours if it was already there when ours was seen with this number.
async function runningOwnProcesses(known) {
  const alive = known.filter(({ pid }) => isAlive(pid));
  if (alive.length === 0) return [];
  const isOwn = (found) => alive.some(({ pid, seenAt }) => pid === found.pid && found.startedAt <= seenAt + ROUNDING_MS);
  const pids = alive.map(({ pid }) => pid);
  return (await readProcesses(pids, TIMEOUT_MS)).filter((found) => found.startedAt !== null && isOwn(found));
}

// Asking when a process was started takes long, so only for those that do not go at once. `describe` adds to the failure
// what may help to understand it.
async function untilGone(known, { sureAfterMs = 2000, timeoutMs = TIMEOUT_MS, describe = () => '' } = {}) {
  const startedAt = Date.now();
  while (known.some(({ pid }) => isAlive(pid))) {
    const waited = Date.now() - startedAt;
    if (waited >= sureAfterMs) {
      const own = await runningOwnProcesses(known);
      if (own.length === 0) return;
      const lines = own.map(({ pid, commandLine }) => `${pid} ${commandLine}`);
      assert.ok(waited < timeoutMs, `Still running: ${lines.join('\n')}\n${describe()}`);
    }
    await delay(20);
  }
}

// Until none is left. The list that `known` returns may still grow.
async function endOwnProcesses(known) {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const own = await runningOwnProcesses(known());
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

module.exports = { endOwnProcesses, recordedProcesses, runningOwnProcesses, untilGone };
