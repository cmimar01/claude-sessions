const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { isAlive } = require('../backend/processes');
const { endOwnProcesses } = require('./own-processes');

async function startProcess(t) {
  const child = spawn(process.execPath, ['-e', `console.log('up'); setInterval(() => {}, 1000)`], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  return child.pid;
}

test('the cleanup of the tests ends its own process, but not one that has got the number of an old one', async (t) => {
  const [own, foreign] = await Promise.all([startProcess(t), startProcess(t)]);
  const longAgo = Date.now() - 60000;
  await endOwnProcesses(() => [{ pid: own, seenAt: Date.now() }, { pid: foreign, seenAt: longAgo }]);
  assert.deepEqual([own, foreign].map(isAlive), [false, true]);
});
