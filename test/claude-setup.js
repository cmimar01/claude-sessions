const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { isAlive } = require('../backend/processes');
const { leaveHome } = require('./isolated-env');
const { endOwnProcesses, recordedProcesses, runningOwnProcesses, untilGone } = require('./own-processes');

const fakeClaudePath = path.join(__dirname, 'fixtures', 'fake-claude.js');
// Only a failure takes that long. On a busy computer starting a few processes can take many seconds.
const WAIT_MS = 60000;

async function until(condition) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const result = await condition();
    if (result) return result;
    assert.ok(Date.now() < deadline, `Timed out waiting for ${condition}`);
    await delay(20);
  }
}

// Folders, environment and command for sessions with the fake claude. Registers the only hook of the test: hooks run
// in the order of their registration, but the folder has to go last.
function claudeSetup(t, env = {}) {
  leaveHome();
  // The real path, as macOS and Windows may name the temp folder by a link or a short name.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-')));
  const [dataDir, homeDir, workDir] = ['data', 'home', 'work'].map((name) => path.join(dir, name));
  [homeDir, workDir].forEach((folder) => fs.mkdirSync(folder));
  const logFile = path.join(dir, 'fake-claude.log');
  const cleanups = [];

  function claudeLog(type) {
    if (!fs.existsSync(logFile)) return [];
    const entries = fs.readFileSync(logFile, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
    return type ? entries.filter((entry) => entry.type === type) : entries;
  }

  // Only to see that they run: whether one has gone, a number that is given away again cannot tell.
  function alivePids() {
    return [...new Set(claudeLog().map(({ pid }) => pid))].filter(isAlive);
  }

  const loggedClaudes = (pids) =>
    claudeLog()
      .filter(({ pid }) => !pids || pids.includes(pid))
      .map(({ pid, at }) => ({ pid, seenAt: at }));

  t.after(async () => {
    try {
      for (const cleanup of cleanups) await cleanup();
    } finally {
      await endOwnProcesses(() => [
        ...loggedClaudes(),
        ...recordedProcesses(dataDir),
      ]);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  return {
    dir,
    dataDir,
    homeDir,
    workDir,
    imageDir: path.join(dir, 'images'),
    projectsDir: path.join(homeDir, '.claude', 'projects'),
    claude: { file: process.execPath, args: [fakeClaudePath] },
    env: { ...process.env, CLAUDE_CODE_CHILD_SESSION: '1', FAKE_CLAUDE_TITLE: '', FAKE_CLAUDE_LOG: logFile, ...env },
    claudeLog,
    alivePids,
    runningClaudes: () => runningOwnProcesses(loggedClaudes()),
    // All, or those with these numbers.
    claudesGone: (...pids) => untilGone(loggedClaudes(pids.length ? pids : null)),
    cleanUp: (cleanup) => cleanups.push(cleanup),
  };
}

module.exports = { claudeSetup, isAlive, until };
