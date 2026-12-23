const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { isAlive } = require('../backend/processes');
const { endOwnProcesses, runningOwnProcesses, untilGone } = require('./own-processes');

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
  const ours = { pid: own, seenAt: Date.now() };
  await endOwnProcesses(() => [ours, { pid: foreign, seenAt: longAgo }]);
  assert.deepEqual(await runningOwnProcesses([ours]), []);
  assert.equal(isAlive(foreign), true);
});

test('a process counts as gone although its number belongs to another one by now', async (t) => {
  const [own, foreign] = await Promise.all([startProcess(t), startProcess(t)]);
  const reused = { pid: foreign, seenAt: Date.now() - 60000 };
  await untilGone([reused], { sureAfterMs: 0 });
  const ours = { pid: own, seenAt: Date.now() };
  const waiting = untilGone([ours, reused], { sureAfterMs: 0, timeoutMs: 100, describe: () => 'der Bildschirm' });
  await assert.rejects(waiting, (error) => {
    assert.match(error.message, new RegExp(`Still running: ${own} .*der Bildschirm`, 's'));
    return true;
  });
});
