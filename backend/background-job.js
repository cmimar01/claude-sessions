const fs = require('fs');
const path = require('path');
const { isAlive } = require('./processes');

const jobIdPattern = /^[0-9a-z]+$/i;

function readEntry(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Claude Code can be just writing or removing it.
    return null;
  }
}

// Claude Code can go on with a session in the background, for example after /background. It then belongs to a process
// of its own that outlives this app, and `claude --resume` refuses it. Returns the short id for `claude attach`
// and the status (busy, waiting or idle), or null if the session does not run there. Claude Code notes every process it runs in this folder. The format is not
// documented: if it changes, sessions are resumed as if there was no background.
function findBackgroundJob({ homeDir, claudeSessionId }) {
  const dir = path.join(homeDir, '.claude', 'sessions');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const job = names
    .filter((name) => name.endsWith('.json'))
    .map((name) => readEntry(path.join(dir, name)))
    .find((entry) => entry?.kind === 'bg' && entry.sessionId === claudeSessionId && isAlive(entry.pid));
  return jobIdPattern.test(job?.jobId ?? '') ? { id: job.jobId, status: job.status } : null;
}

module.exports = { findBackgroundJob };
