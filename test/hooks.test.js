const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHooks, handleHookEvent } = require('../backend/hooks');

const hookNames = [
  'SessionStart',
  'UserPromptSubmit',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'Notification',
];

// Records what the handler does to the status and the store, in order.
function handle(event, fields = {}, hasPermission = false) {
  const session = { id: 'a', claudeSessionId: 'c1', name: 'Ordner', ...fields };
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  const answer = handleHookEvent({
    session,
    event,
    status: {
      setBusy: record('setBusy'),
      setPermission: record('setPermission'),
      clearPermission: record('clearPermission'),
      noteToolEnd: record('noteToolEnd'),
      hasPermission: () => hasPermission,
    },
    store: { update: record('update') },
    onStop: record('onStop'),
    onProgress: record('onProgress'),
  });
  return { answer, calls };
}

function submitted(prompt, fields) {
  const { calls } = handle({ hook_event_name: 'UserPromptSubmit', prompt }, fields);
  const [, id, changes] = calls.find(([name]) => name === 'update');
  assert.equal(id, 'a');
  return changes;
}

test('SessionStart ends work and permission', () => {
  const { answer, calls } = handle({ hook_event_name: 'SessionStart', session_id: 'c1' });
  assert.equal(answer, undefined);
  assert.deepEqual(calls, [['setBusy', 'a', false], ['clearPermission', 'a']]);
});

test('SessionStart with a new session id, as after /clear, saves that id and remembers the earlier ones', () => {
  const event = { hook_event_name: 'SessionStart', session_id: 'c3', source: 'clear' };
  const changesOf = (fields) => handle(event, fields).calls.at(-1);
  assert.deepEqual(changesOf(), ['update', 'a', { claudeSessionId: 'c3', earlierClaudeSessionIds: ['c1'] }]);
  const later = { claudeSessionId: 'c2', earlierClaudeSessionIds: ['c1'] };
  assert.deepEqual(changesOf(later), ['update', 'a', { claudeSessionId: 'c3', earlierClaudeSessionIds: ['c1', 'c2'] }]);
  const back = { claudeSessionId: 'c2', earlierClaudeSessionIds: ['c3', 'c2', 'c1'] };
  assert.deepEqual(changesOf(back), ['update', 'a', { claudeSessionId: 'c3', earlierClaudeSessionIds: ['c2', 'c1'] }]);
});

test('a fork gets its first id and the time from which on it is on its own', () => {
  const event = { hook_event_name: 'SessionStart', session_id: 'c2', source: 'resume' };
  const { calls } = handle(event, { forkOf: 'c0', claudeSessionId: 'a' });
  const { forkTimes, ...changes } = calls.at(-1)[2];
  assert.deepEqual(changes, { claudeSessionId: 'c2' });
  assert.ok(Date.now() - Date.parse(forkTimes.c2) < 60000);
  const later = handle({ ...event, session_id: 'c3' }, { forkOf: 'c0', claudeSessionId: 'c2', forkTimes });
  assert.deepEqual(later.calls.at(-1)[2], { claudeSessionId: 'c3', earlierClaudeSessionIds: ['c2'] });
});

test('SessionStart answers with the link of the session as context', () => {
  const { answer } = handle({ hook_event_name: 'SessionStart' }, { link: 'https://example.com/ABC-1' });
  assert.deepEqual(JSON.parse(answer), {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: 'Diese Session gehört zu https://example.com/ABC-1',
    },
  });
});

test('UserPromptSubmit saves the time, clears the permission and starts work', () => {
  const { calls } = handle({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  assert.deepEqual(calls.map(([name]) => name), ['update', 'clearPermission', 'setBusy']);
  assert.ok(Date.now() - Date.parse(calls[0][2].lastPromptAt) < 60000);
  assert.deepEqual(calls[2], ['setBusy', 'a', true]);
});

test('the first prompt names a session without a name of its own', () => {
  const { name, autoNamed } = submitted('  Fix\n the   login ', { autoNamed: true });
  assert.deepEqual({ name, autoNamed }, { name: 'Fix the login', autoNamed: false });
});

test('a long prompt is cut after 40 characters', () => {
  const { name } = submitted(`${'a'.repeat(39)} ${'b'.repeat(20)}`, { autoNamed: true });
  assert.equal(name, `${'a'.repeat(39)}…`);
});

test('slash commands, empty prompts and named sessions keep the name', () => {
  for (const prompt of ['/clear', ' /model opus', '  ', undefined]) {
    assert.deepEqual(Object.keys(submitted(prompt, { autoNamed: true })), ['lastPromptAt']);
  }
  assert.deepEqual(Object.keys(submitted('Fix the login')), ['lastPromptAt']);
});

for (const name of ['PostToolUse', 'PostToolUseFailure']) {
  test(`${name} means the permission was answered and work goes on`, () => {
    const event = { hook_event_name: name, tool_name: 'Bash', agent_id: 'x1' };
    const noted = ['noteToolEnd', 'a', 'Bash', 'x1'];
    assert.deepEqual(handle(event).calls, [noted, ['setBusy', 'a', true], ['onProgress', 'a']]);
    assert.deepEqual(handle(event, {}, true).calls, [noted, ['onProgress', 'a']], 'another one is still open');
  });
}

test('PermissionRequest ends work and names tool and target', () => {
  const summaries = [
    [{ command: 'npm  run\n test' }, 'npm run test'],
    [{ file_path: '/a.js', content: 'x' }, '/a.js'],
    [{ notebook_path: '/n.ipynb' }, '/n.ipynb'],
    [{ url: 'https://example.com', prompt: 'x' }, 'https://example.com'],
    [{ pattern: 'foo', path: '/src' }, 'foo'],
    [{ path: '/src' }, '/src'],
    [{ other: 1 }, ''],
    [undefined, ''],
  ];
  for (const [input, summary] of summaries) {
    const { calls } = handle({ hook_event_name: 'PermissionRequest', tool_name: 'Tool', tool_input: input });
    assert.deepEqual(calls, [['setBusy', 'a', false], ['setPermission', 'a', 'Tool', summary, undefined]]);
  }
});

test('PermissionRequest without a tool name still shows something', () => {
  const { calls } = handle({ hook_event_name: 'PermissionRequest' });
  assert.deepEqual(calls.at(-1), ['setPermission', 'a', 'Werkzeug', '', undefined]);
  const ofAgent = handle({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', agent_id: 'x1' });
  assert.deepEqual(ofAgent.calls.at(-1), ['setPermission', 'a', 'Bash', '', 'x1']);
});

test('Notification about a permission only ends work, an elicitation asks', () => {
  const permission = handle({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'x' });
  assert.deepEqual(permission.calls, [['setBusy', 'a', false]]);
  const question = handle({ hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Wer?' });
  assert.deepEqual(question.calls, [['setBusy', 'a', false], ['setPermission', 'a', 'Rückfrage', 'Wer?', null]]);
});

test('Stop clears the permission, ends work and is passed on afterwards', () => {
  const { calls } = handle({ hook_event_name: 'Stop' });
  assert.deepEqual(calls, [['clearPermission', 'a'], ['setBusy', 'a', false], ['onProgress', 'a'], ['onStop', 'a']]);
});

test('an unknown event does nothing', () => {
  assert.deepEqual(handle({ hook_event_name: 'PreCompact' }), { answer: undefined, calls: [] });
});

async function startHooks(t, onEvent) {
  const lines = [];
  const hooks = createHooks({ onEvent, log: (line) => lines.push(line) });
  await hooks.start();
  t.after(() => hooks.stop());
  const forwarder = JSON.parse(hooks.settingsFor('a')).hooks.Stop[0].hooks[0];
  const post = async (body, url = forwarder.args.at(-1)) => (await fetch(url, { method: 'POST', body })).text();
  return { hooks, post, lines, url: forwarder.args.at(-1) };
}

test('the settings forward every hook with curl to the address of the session', async (t) => {
  const { hooks, url } = await startHooks(t, () => {});
  const settings = JSON.parse(hooks.settingsFor('a')).hooks;
  assert.deepEqual(Object.keys(settings), hookNames);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}\/a$/);
  for (const [name, [entry]] of Object.entries(settings)) {
    assert.equal(entry.matcher, name === 'Notification' ? 'permission_prompt|elicitation_dialog' : undefined);
    const [{ type, command, args }] = entry.hooks;
    assert.equal(type, 'command');
    assert.match(command, /curl(\.exe)?$/);
    assert.deepEqual(args, ['-s', '-H', 'Content-Type: application/json', '--data-binary', '@-', url]);
  }
});

test('a posted event reaches onEvent and is answered with its result', async (t) => {
  const events = [];
  const { post } = await startHooks(t, (id, event) => {
    events.push([id, event]);
    return event.hook_event_name === 'SessionStart' ? 'Antwort' : undefined;
  });
  assert.equal(await post('{"hook_event_name":"SessionStart"}'), 'Antwort');
  assert.equal(await post('{"hook_event_name":"Stop"}'), '');
  assert.deepEqual(events, [
    ['a', { hook_event_name: 'SessionStart' }],
    ['a', { hook_event_name: 'Stop' }],
  ]);
});

test('without the token in the address nothing is handled', async (t) => {
  const { post, url } = await startHooks(t, () => assert.fail('handled'));
  const { origin } = new URL(url);
  assert.equal(await post('{}', `${origin}/other/a`), '');
});

test('events that cannot be read or handled are logged and the next one still works', async (t) => {
  const { post, lines } = await startHooks(t, (_id, { fail }) => {
    if (fail) throw Object.assign(new Error('geheim'), { code: 'ENOSPC' });
    return 'ok';
  });
  for (const body of ['{"a":', 'null', '5']) assert.equal(await post(body), '');
  assert.equal(await post('{"fail":true}'), '');
  assert.equal(await post('{}'), 'ok');
  assert.deepEqual(lines.slice(0, 3), Array(3).fill('Hook mit ungültigem JSON für Eintrag a ignoriert'));
  assert.equal(lines.length, 4);
  assert.match(lines[3], /^Hook für Eintrag a fehlgeschlagen: ENOSPC at /);
  assert.doesNotMatch(lines[3], /geheim/);
});
