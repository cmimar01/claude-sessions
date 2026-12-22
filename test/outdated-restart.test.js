const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOutdatedRestart } = require('../backend/outdated-restart');
const { createStatus } = require('../backend/status');

function openRestart({ outdated = [], check = async () => {} } = {}) {
  const outdatedIds = new Set(outdated);
  const restarted = [];
  const lines = [];
  const status = createStatus({ emit: () => {}, isRunning: () => true, onWorkingChange: () => {} });
  const { restartAll, onReplyEnd } = createOutdatedRestart({
    startupContext: { check, outdatedIds: () => [...outdatedIds] },
    sessions: {
      restartInBackground: (id) => {
        if (id === 'kaputt') throw new Error('geheim');
        restarted.push(id);
        outdatedIds.delete(id);
      },
    },
    status,
    log: (line) => lines.push(line),
  });
  const endReply = async (id) => {
    status.clearPermission(id);
    status.setBusy(id, false);
    await onReplyEnd(id);
  };
  return { status, outdatedIds, restarted, lines, restartAll, endReply };
}

test('idle sessions restart at once, busy ones and those with a permission after their reply', async () => {
  const { status, restarted, restartAll, endReply } = openRestart({ outdated: ['idle', 'busy', 'permission'] });
  status.setBusy('busy', true);
  status.setPermission('permission', 'Bash', 'ls');
  await restartAll();
  assert.deepEqual(restarted, ['idle']);
  await endReply('busy');
  assert.deepEqual(restarted, ['idle', 'busy']);
  await endReply('permission');
  assert.deepEqual(restarted, ['idle', 'busy', 'permission']);
  await endReply('busy');
  assert.equal(restarted.length, 3);
});

test('the end of a reply restarts nothing that nobody asked for or that is up to date again', async () => {
  const { status, outdatedIds, restarted, restartAll, endReply } = openRestart({ outdated: ['a', 'b'] });
  await endReply('a');
  assert.deepEqual(restarted, []);
  status.setBusy('a', true);
  status.setBusy('b', true);
  await restartAll();
  outdatedIds.delete('a');
  await endReply('a');
  outdatedIds.add('a');
  await endReply('a');
  assert.deepEqual(restarted, []);
});

test('a session that works again before the check is done waits for the next reply', async () => {
  let duringCheck = () => {};
  const { status, restarted, restartAll, endReply } = openRestart({ outdated: ['a'], check: async () => duringCheck() });
  status.setBusy('a', true);
  await restartAll();
  duringCheck = () => status.setBusy('a', true);
  await endReply('a');
  assert.deepEqual(restarted, []);
  duringCheck = () => {};
  await endReply('a');
  assert.deepEqual(restarted, ['a']);
});

test('a session that ends while others restart is not started again', async () => {
  const { outdatedIds, restarted, restartAll } = openRestart({ outdated: ['a', 'b', 'c'] });
  const done = restartAll();
  setImmediate(() => outdatedIds.delete('b'));
  await done;
  assert.deepEqual(restarted, ['a', 'c']);
});

test('one that fails does not keep the others from restarting', async () => {
  const { restarted, lines, restartAll } = openRestart({ outdated: ['kaputt', 'a'] });
  await restartAll();
  assert.deepEqual(restarted, ['a']);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Neustart von Eintrag kaputt fehlgeschlagen: Error at /);
});
