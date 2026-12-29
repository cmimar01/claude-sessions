const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStatus } = require('../backend/status');

function openStatus({ running = ['a', 'b'] } = {}) {
  const events = [];
  const working = [];
  const newPermissions = [];
  const status = createStatus({
    emit: (event, params) => events.push([event, params]),
    isRunning: (id) => running.includes(id),
    onWorkingChange: (isWorking) => working.push(isWorking),
    onNewPermission: (entry) => newPermissions.push(entry),
  });
  return { status, events, working, newPermissions, attention: () => status.snapshot().attention };
}

test('only a change of the busy state is reported', () => {
  const { status, events } = openStatus();
  status.setBusy('a', true);
  status.setBusy('a', true);
  status.setBusy('b', false);
  assert.deepEqual(events, [['busy-changed', { ids: ['a'] }]]);
  assert.equal(status.isBusy('a'), true);
  assert.equal(status.isBusy('b'), false);
});

test('working changes with the first and the last busy session', () => {
  const { status, working } = openStatus();
  status.setBusy('a', true);
  status.setBusy('b', true);
  status.setBusy('a', false);
  assert.deepEqual(working, [true]);
  status.end('b');
  assert.deepEqual(working, [true, false]);
});

test('a session that finishes out of view gets the mark', () => {
  const { status, events, attention } = openStatus();
  status.setBusy('a', true);
  status.setBusy('a', false);
  assert.deepEqual(attention(), ['a']);
  assert.deepEqual(events.slice(1), [
    ['busy-changed', { ids: [] }],
    ['attention-changed', { ids: ['a'] }],
  ]);
});

test('a session that finishes in view gets no mark', () => {
  const { status, attention } = openStatus();
  status.setView({ id: 'a', focused: true });
  status.setBusy('a', true);
  status.setBusy('a', false);
  assert.deepEqual(attention(), []);
});

test('a session shown without focus or no longer shown is not in view', () => {
  for (const view of [{ id: 'a', focused: false }, { id: 'b', focused: true }, { id: null, focused: true }]) {
    const { status, attention } = openStatus();
    status.setView({ id: 'a', focused: true });
    status.setView(view);
    status.setBusy('a', true);
    status.setBusy('a', false);
    assert.deepEqual(attention(), ['a']);
  }
});

test('showing a session with focus clears its mark, without focus it stays', () => {
  const { status, attention, events } = openStatus();
  for (const id of ['a', 'b']) {
    status.setBusy(id, true);
    status.setBusy(id, false);
  }
  status.setView({ id: 'a', focused: false });
  assert.deepEqual(attention(), ['a', 'b']);
  status.setView({ id: 'a', focused: true });
  assert.deepEqual(attention(), ['b']);
  assert.deepEqual(events.at(-1), ['attention-changed', { ids: ['b'] }]);
});

test('new work clears the mark', () => {
  const { status, attention } = openStatus();
  status.setBusy('a', true);
  status.setBusy('a', false);
  status.setBusy('a', true);
  assert.deepEqual(attention(), []);
});

test('the end of a session clears everything without setting the mark', () => {
  const { status, events } = openStatus();
  status.setBusy('a', true);
  status.setBusy('a', false);
  status.end('a');
  assert.deepEqual(status.snapshot(), { busy: [], attention: [], permissions: [] });
  status.setBusy('b', true);
  status.setPermission('b', 'Bash', 'ls');
  events.length = 0;
  status.end('b');
  assert.deepEqual(status.snapshot(), { busy: [], attention: [], permissions: [] });
  assert.deepEqual(events, [
    ['busy-changed', { ids: [] }],
    ['permissions-changed', { entries: [] }],
  ]);
});

test('a session without a process is neither busy nor waiting for a permission', () => {
  const { status, events, newPermissions } = openStatus({ running: [] });
  status.setBusy('a', true);
  status.setPermission('a', 'Bash', 'ls');
  assert.deepEqual(events, []);
  assert.deepEqual(newPermissions, []);
});

test('a permission is reported as new once, a later one replaces it', () => {
  const { status, events, newPermissions } = openStatus();
  status.setPermission('a', 'Bash', 'ls');
  status.setPermission('a', 'Edit', 'x.js');
  const [entry] = status.snapshot().permissions;
  assert.ok(Date.now() - entry.since < 60000);
  assert.deepEqual(entry, { id: 'a', tool: 'Edit', summary: 'x.js', since: entry.since });
  assert.deepEqual(events.at(-1), ['permissions-changed', { entries: [entry] }]);
  assert.deepEqual(newPermissions.map(({ tool }) => tool), ['Bash']);
  assert.equal(status.hasPermission('a'), true);
});

test('only an existing permission is cleared with an event', () => {
  const { status, events } = openStatus();
  status.clearPermission('a');
  assert.deepEqual(events, []);
  status.setPermission('a', 'Bash', 'ls');
  status.clearPermission('a');
  assert.deepEqual(events.at(-1), ['permissions-changed', { entries: [] }]);
  assert.equal(status.hasPermission('a'), false);
});

test('only a tool of whoever has asked answers a permission', () => {
  const { status, newPermissions, events } = openStatus();
  const shown = () => status.snapshot().permissions.map(({ tool }) => tool);
  status.setPermission('a', 'AskUserQuestion', '');
  events.length = 0;
  status.noteToolEnd('a', 'Bash', 'agent');
  status.noteToolEnd('a', 'Agent');
  assert.deepEqual([shown(), events], [['AskUserQuestion'], []], 'claude can go on with others beside its question');
  status.setPermission('a', 'Bash', 'ls', 'agent');
  assert.deepEqual(shown(), ['Bash']);
  assert.deepEqual(newPermissions.map(({ tool }) => tool), ['AskUserQuestion', 'Bash']);
  status.noteToolEnd('a', 'Bash', 'agent');
  assert.deepEqual(shown(), ['AskUserQuestion']);
  status.noteToolEnd('a', 'AskUserQuestion');
  assert.deepEqual([shown(), status.hasPermission('a')], [[], false]);

  status.setPermission('a', 'Bash', 'ls');
  status.noteToolEnd('a', 'Read');
  assert.deepEqual(shown(), [], 'as after a refusal');
  status.setPermission('a', 'Rückfrage', 'Wer?', null);
  status.noteToolEnd('a', 'mcp__x', 'agent');
  assert.deepEqual(shown(), [], 'nobody knows who has asked');
});
