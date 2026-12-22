const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// node-pty lists the processes of a console it ends with a helper that writes an error if they are already gone.
const { fork } = childProcess;
childProcess.fork = (file, args) => fork(file, args, { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });

const fakeClaudePath = path.join(__dirname, 'fixtures', 'fake-claude.js');

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(condition) {
  const deadline = Date.now() + 10000;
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
  // The real path, as macOS and Windows may name the temp folder by a link or a short name.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-')));
  const [dataDir, homeDir, workDir] = ['data', 'home', 'work'].map((name) => path.join(dir, name));
  [homeDir, workDir].forEach((folder) => fs.mkdirSync(folder));
  const logFile = path.join(dir, 'fake-claude.log');
  const cleanups = [];

  function log(type) {
    if (!fs.existsSync(logFile)) return [];
    const entries = fs.readFileSync(logFile, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
    return type ? entries.filter((entry) => entry.type === type) : entries;
  }

  function alivePids() {
    return [...new Set(log().map(({ pid }) => pid))].filter(isAlive);
  }

  t.after(async () => {
    try {
      for (const cleanup of cleanups) await cleanup();
    } finally {
      alivePids().forEach((pid) => process.kill(pid, 'SIGKILL'));
      await until(() => alivePids().length === 0);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  return {
    dir,
    dataDir,
    homeDir,
    workDir,
    projectsDir: path.join(homeDir, '.claude', 'projects'),
    claude: { file: process.execPath, args: [fakeClaudePath] },
    env: { ...process.env, CLAUDE_CODE_CHILD_SESSION: '1', FAKE_CLAUDE_TITLE: '', FAKE_CLAUDE_LOG: logFile, ...env },
    log,
    alivePids,
    cleanUp: (cleanup) => cleanups.push(cleanup),
  };
}

module.exports = { claudeSetup, isAlive, until };
