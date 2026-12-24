const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findBackgroundJob } = require('../backend/background-job');
const { claudeSetup } = require('./claude-setup');

const job = { pid: process.pid, sessionId: 'c1', kind: 'bg', jobId: 'bf035196', status: 'waiting' };
const found = { id: 'bf035196', status: 'waiting' };
const gonePid = spawnSync(process.execPath, ['--version'], { windowsHide: true }).pid;

const cases = {
  'a session in the background': [[JSON.stringify({ ...job, sessionId: 'other', jobId: 'aa' }), JSON.stringify(job)], found],
  'a session in a terminal': [[JSON.stringify({ ...job, kind: 'interactive' })], null],
  'a background process that has gone': [[JSON.stringify({ ...job, pid: gonePid })], null],
  'an entry that is half written': [['{"pid":', JSON.stringify(job)], found],
  'entries of another form': [['null', '[]', JSON.stringify({ ...job, jobId: undefined })], null],
  'an id that would be an option': [[JSON.stringify({ ...job, jobId: '--help' })], null],
  'no folder': [null, null],
};

for (const [name, [entries, expected]] of Object.entries(cases)) {
  test(name, (t) => {
    const { homeDir } = claudeSetup(t);
    const dir = path.join(homeDir, '.claude', 'sessions');
    if (entries) fs.mkdirSync(dir, { recursive: true });
    entries?.forEach((text, index) => fs.writeFileSync(path.join(dir, `${index}.json`), text));
    assert.deepEqual(findBackgroundJob({ homeDir, claudeSessionId: 'c1' }), expected);
  });
}
