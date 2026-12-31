const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { startSessionBackend } = require('../backend/index');
const { readBackendInfo, writeBackendInfo } = require('../backend/address');
const { connect, endBackend } = require('../client/connection');
const { claudeSetup, until } = require('./claude-setup');
const { called, typed } = require('./skill-entries');
const { openTerminal, terminalState, writeTo } = require('./terminal-state');

const eventNames = [
  'pty-data', 'pty-exit', 'running-changed', 'list-changed', 'busy-changed', 'permissions-changed', 'attention-changed',
  'outdated-changed', 'update-tools-progress', 'update-tools-ended', 'plugins-changed', 'plugin-changed',
];

// The environment in which the fake claude answers the commands of an update. That waits for the file UPDATE_GATE.
function withTools({ dir, env }) {
  const [file, gate] = ['tools.json', 'gate'].map((name) => path.join(dir, name));
  fs.writeFileSync(file, JSON.stringify({ cli: '1', newCli: '2', plugins: {}, marketplaces: [], updateWaitsFor: gate }));
  return { ...env, FAKE_CLAUDE_TOOLS: file, UPDATE_GATE: gate };
}

// Until `goOn` is called no time passes for the backend. Otherwise it can end as idle on a busy computer before the
// first UI has got to it.
function stopClock(t) {
  const stoppedAt = Date.now();
  const { mock } = t.mock.method(Date, 'now', () => stoppedAt);
  return { goOn: () => mock.restore() };
}

async function openBackend(t, { useTools = false, ...options } = {}) {
  const setup = claudeSetup(t);
  if (useTools) setup.env = withTools(setup);
  const toasts = [];
  const standby = [];
  const backend = await startSessionBackend({
    ...setup,
    notify: (toast) => toasts.push(toast),
    standby: { setActive: (isActive) => standby.push(isActive) },
    ...options,
  });
  setup.cleanUp(async () => {
    backend.stop();
    await backend.ended;
  });

  async function openUi(kind = 'gui') {
    const ui = await connect({ kind, dataDir: setup.dataDir, takeOver: true });
    setup.cleanUp(() => ui.close());
    const events = [];
    eventNames.forEach((event) => ui.on(event, (params) => events.push({ event, ...params })));
    return { ...ui, events, last: (event) => events.findLast((entry) => entry.event === event) };
  }

  async function openSession(ui) {
    const id = await ui.call('create', { name: 'Eins', cwd: setup.workDir });
    setup.cleanUp(() => backend.sessions.stopAll());
    await ui.call('attach', { id, cols: 100, rows: 30 });
    await until(() => setup.claudeLog('start').length);
    const hook = async (event) => {
      const before = setup.claudeLog('hook').length;
      backend.sessions.write({ id, data: `hook ${JSON.stringify(event)}\r` });
      await until(() => setup.claudeLog('hook').length > before);
    };
    return { id, hook };
  }

  return { ...setup, backend, toasts, standby, openUi, openSession };
}

test('a program starts a session and continues it over the pipe, while no UI is there', async (t) => {
  const { workDir, claudeLog, backend, openUi } = await openBackend(t);
  const program = await openUi('program');
  const id = await program.call('start-session', { cwd: workDir, name: 'Eins', tags: ['A-1'], prompt: '/tu-es' });
  await until(() => claudeLog('start').length);
  assert.equal(claudeLog('start')[0].args.at(-1), '/tu-es');
  const { store, running } = await program.call('list');
  assert.deepEqual([store.sessions[0].tags, running], [['A-1'], [id]]);

  const type = (line) => backend.sessions.write({ id, data: `${line}\r` });
  type(`print ${JSON.stringify('\x1b[?2004h')}`);
  type(`hook ${JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'x' })}`);
  await until(() => program.last('busy-changed')?.ids.length);
  await assert.rejects(program.call('send-message', { id, text: 'weiter' }), { code: 'session-busy' });
  type(`hook ${JSON.stringify({ hook_event_name: 'Stop' })}`);
  await until(() => program.last('attention-changed')?.ids.length);
  // The keys of this test are still unconfirmed, as claude took no prompt since.
  await assert.rejects(program.call('send-message', { id, text: 'weiter' }), { code: 'input-unclear' });
  const sending = program.call('send-message', { id, text: 'weiter', isInputEmpty: true });
  await until(() => claudeLog('input').some(({ line }) => line.includes('weiter')));
  type(`hook ${JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'weiter' })}`);
  await sending;
  await program.call('remove', { id });
  assert.deepEqual((await program.call('list')).store.sessions, []);
});

test('a UI follows a session over the pipe from start to end', async (t) => {
  const { openUi, openSession, standby, toasts } = await openBackend(t);
  const ui = await openUi();
  const { id, hook } = await openSession(ui);
  await until(() => ui.events.some(({ event, data }) => event === 'pty-data' && data.includes('bereit')));
  assert.deepEqual(ui.last('running-changed').ids, [id]);
  assert.equal(ui.last('list-changed').store.sessions[0].id, id);

  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  assert.deepEqual((await ui.call('list')).busy, [id]);
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
  const { busy, attention, permissions } = await ui.call('list');
  assert.deepEqual([busy, attention], [[], [id]]);
  assert.deepEqual([permissions[0].id, permissions[0].tool, permissions[0].summary], [id, 'Bash', 'ls']);
  assert.deepEqual(standby, [true, false]);
  assert.deepEqual(toasts, [], 'a connected UI shows permissions itself');

  await ui.call('write', { id, data: 'exit 0\r' });
  await until(() => ui.last('pty-exit'));
  const ended = await ui.call('list');
  assert.deepEqual([ended.running, ended.attention, ended.permissions], [[], [], []]);
});

test('without a UI nothing is in view and a new permission is notified once', async (t) => {
  const { openUi, openSession, toasts } = await openBackend(t);
  const ui = await openUi();
  const { id, hook } = await openSession(ui);
  await ui.call('view', { id, focused: true });
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  await hook({ hook_event_name: 'Stop' });
  assert.deepEqual((await ui.call('list')).attention, [], 'in view');

  ui.close();
  // The backend notices the end of the connection a moment later; until then it leaves the permission to the UI.
  await until(async () => {
    await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
    return toasts.length || (await hook({ hook_event_name: 'Stop' }));
  });
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Edit' });
  assert.deepEqual(toasts, [{ title: 'Freigabe: Eins', body: 'Bash: ls' }]);
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Weiter' });
  await hook({ hook_event_name: 'Stop' });
  assert.deepEqual((await (await openUi()).call('list')).attention, [id]);
});

test('another UI starts without a session in view', async (t) => {
  const { openUi, openSession } = await openBackend(t);
  const gui = await openUi('gui');
  const { id, hook } = await openSession(gui);
  await gui.call('view', { id, focused: true });
  const tui = await openUi('tui');
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  await hook({ hook_event_name: 'Stop' });
  assert.deepEqual((await tui.call('list')).attention, [id]);
});

test('claude gets the link of the session as the answer to its hook', async (t) => {
  const { backend, openUi, openSession, claudeLog } = await openBackend(t);
  const { id, hook } = await openSession(await openUi());
  backend.store.update(id, { link: 'https://example.com/ABC-1' });
  await hook({ hook_event_name: 'SessionStart', session_id: 'neu' });
  assert.match(claudeLog('hook')[0].answer, /Diese Session gehört zu https:\/\/example\.com\/ABC-1/);
  assert.equal(backend.store.find(id).claudeSessionId, 'neu');
});

// What the history shows, the oldest first.
async function skillRows(ui, id) {
  const { rows } = await ui.call('plugin-view', { plugin: 'skill-history', id });
  return rows.map(({ title, parts }) => ({ skill: title, by: parts[1].text === 'Du' ? 'user' : 'claude' }));
}

test('a UI learns which skills run in a session, also over /clear and a restart', async (t) => {
  const { backend, openUi, openSession, projectsDir } = await openBackend(t);
  const ui = await openUi();
  const { id, hook } = await openSession(ui);
  const { claudeSessionId } = backend.store.find(id);
  fs.mkdirSync(path.join(projectsDir, 'work'), { recursive: true });
  const write = (name, entry) =>
    fs.appendFileSync(path.join(projectsDir, 'work', `${name}.jsonl`), `${JSON.stringify(entry)}\n`);
  const skills = async () => (await skillRows(ui, id)).map(({ by, skill }) => `${by} ${skill}`);
  const reports = () => ui.events.filter(({ event }) => event === 'plugin-changed').length;

  write(claudeSessionId, typed('2026-12-22T09:00:00.000Z', 'review'));
  assert.deepEqual(await skills(), ['user review']);
  write(claudeSessionId, called('2026-12-22T09:01:00.000Z', 'plan'));
  await hook({ hook_event_name: 'PostToolUse', tool_name: 'Skill' });
  await until(() => reports() === 1);
  assert.deepEqual(ui.last('plugin-changed'), { event: 'plugin-changed', plugin: 'skill-history', id });
  assert.deepEqual(await skills(), ['user review', 'claude plan']);

  await hook({ hook_event_name: 'SessionStart', session_id: 'neu', source: 'clear' });
  write('neu', called('2026-12-22T09:02:00.000Z', 'test'));
  await hook({ hook_event_name: 'Stop' });
  await until(() => reports() === 2);
  assert.deepEqual(await skills(), ['user review', 'claude plan', 'claude test']);
  await ui.call('restart', { id });
  assert.deepEqual(await skills(), ['user review', 'claude plan', 'claude test']);
});

test('a fork that is started again before its first prompt shows nothing of its source', async (t) => {
  const { backend, openUi, openSession, projectsDir, claudeLog } = await openBackend(t);
  const ui = await openUi();
  const source = await openSession(ui);
  fs.mkdirSync(path.join(projectsDir, 'work'), { recursive: true });
  const { claudeSessionId: sourceId } = backend.store.find(source.id);
  const write = (name, ...entries) =>
    fs.appendFileSync(path.join(projectsDir, 'work', `${name}.jsonl`), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  const ran = (skill) => called(new Date().toISOString(), skill);
  const copied = [ran('vorher')];
  write(sourceId, ...copied);

  const id = await ui.call('fork', { id: source.id });
  const skills = async () => (await skillRows(ui, id)).map(({ skill }) => skill);
  const forks = () => claudeLog('start').filter(({ args }) => args.includes('--fork-session'));
  const startAs = async (count, claudeSessionId) => {
    await until(() => forks().length === count);
    // After what the source has done, also in milliseconds.
    await delay(5);
    const event = { hook_event_name: 'SessionStart', session_id: claudeSessionId, source: 'resume' };
    await ui.call('write', { id, data: `hook ${JSON.stringify(event)}\r` });
    await until(() => backend.store.find(id).claudeSessionId === claudeSessionId);
  };
  await ui.call('attach', { id, cols: 80, rows: 24 });
  await startAs(1, 'unbenutzt');
  await delay(5);
  copied.push(ran('seither'));
  write(sourceId, copied[1]);
  await ui.call('restart', { id });
  await startAs(2, 'fork');
  assert.equal(backend.store.find(id).earlierClaudeSessionIds, undefined, 'the unused id is not kept');
  write('fork', ...copied, ran('eigener'));
  assert.deepEqual(await skills(), ['eigener']);

  // Without a prompt after /clear, claude forks the source once more.
  await ui.call('write', { id, data: `hook ${JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'leer', source: 'clear' })}\r` });
  await until(() => backend.store.find(id).claudeSessionId === 'leer');
  copied.push(ran('zuletzt'));
  write(sourceId, copied[2]);
  await ui.call('restart', { id });
  await startAs(3, 'nochmals');
  write('nochmals', ...copied, ran('neuer'));
  assert.deepEqual(await skills(), ['eigener', 'neuer']);
});

test('wrong params right after attach are refused and end nothing', async (t) => {
  const { openUi, workDir, claudeLog, cleanUp, backend } = await openBackend(t);
  const ui = await openUi();
  const id = await ui.call('create', { name: 'Eins', cwd: workDir });
  cleanUp(() => backend.sessions.stopAll());
  const answers = await Promise.allSettled([
    ui.call('attach', { id, cols: 100, rows: 30 }),
    ui.call('write', { id }),
    ui.call('resize', { id, cols: '80', rows: '24' }),
    ui.call('write', { id, data: 'noch da\r' }),
  ]);
  assert.deepEqual(answers.map(({ reason }) => reason?.code), [undefined, 'bad-params', 'bad-params', undefined]);
  await until(() => claudeLog('input').some(({ line }) => line === 'noch da'));
  await ui.call('restart', { id });
  const [, second] = await until(() => claudeLog('start').length === 2 && claudeLog('start'));
  assert.deepEqual([second.cols, second.rows], [100, 30], 'the refused size is not kept');
});

test('work reported late by the old process ends with the start of the new one', async (t) => {
  const { openUi, openSession, claudeLog } = await openBackend(t);
  const ui = await openUi();
  const { id, hook } = await openSession(ui);
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  await ui.call('restart', { id });
  assert.deepEqual((await ui.call('list')).busy, []);
  await until(() => claudeLog('start').length === 2);
  // Both processes report to the same address, so the new one can play the old one here.
  await hook({ hook_event_name: 'PostToolUse' });
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
  await hook({ hook_event_name: 'SessionStart' });
  const { busy, permissions, running } = await ui.call('list');
  assert.deepEqual([busy, permissions, running], [[], [], [id]]);
});

test('a UI that attaches while a program writes without pause shows the same as one attached all along', async (t) => {
  const { openUi, openSession } = await openBackend(t);
  const ui = await openUi();
  const size = { cols: 100, rows: 30 };
  // The first terminal gets all events of the connection, the other only a snapshot and what follows it. The first
  // starts with a snapshot as well, since the program may already have written something.
  const always = openTerminal(size);
  const { id } = await openSession(ui);
  let isAttached = false;
  let output = '';
  let latest = null;
  ui.on('pty-data', ({ data }) => {
    output += data;
    if (isAttached) always.write(data);
    latest?.write(data);
  });
  await ui.call('attach', { id, ...size }, ({ snapshot }) => {
    isAttached = true;
    always.write(snapshot);
  });

  let attachedWhileWriting = 0;
  // How often that fits into one count depends on the machine.
  while (attachedWhileWriting < 2) {
    output = '';
    await ui.call('write', { id, data: 'count 100000\r' });
    while (!output.includes('gezählt')) {
      const before = output.length;
      await ui.call('attach', { id, ...size }, ({ snapshot, running }) => {
        assert.equal(running, true);
        latest?.dispose();
        latest = openTerminal(size);
        latest.write(snapshot);
      });
      if (output.includes('gezählt')) break;
      await until(() => output.length > before);
      attachedWhileWriting++;
    }
  }
  t.diagnostic(`attached ${attachedWhileWriting} times`);
  await Promise.all([always, latest].map((term) => writeTo(term, '')));
  assert.match(terminalState(always).normal.rows.join(), /Zeile 99999/);
  assert.deepEqual(terminalState(latest), terminalState(always));
});

test('output of a session goes only to a UI that has attached it', async (t) => {
  const { openUi, openSession, backend, claudeLog } = await openBackend(t);
  const gui = await openUi('gui');
  const { id } = await openSession(gui);
  const tui = await openUi('tui');
  backend.sessions.write({ id, data: `print ${JSON.stringify('dazwischen')}\r` });
  await until(() => claudeLog('input').length);
  let snapshot = '';
  await until(async () => {
    ({ snapshot } = await backend.sessions.attach({ id, cols: 100, rows: 30 }));
    backend.sessions.detachAll();
    return snapshot.includes('dazwischen');
  });
  assert.equal(tui.last('pty-data'), undefined);

  assert.match((await tui.call('attach', { id, cols: 100, rows: 30 })).snapshot, /dazwischen/);
  await tui.call('write', { id, data: 'exit 0\r' });
  await until(() => tui.last('pty-exit'));
});

// Windows answers most queries in the pseudo console, so that they never get here. See displays.test.js for the rest.
test('a program gets exactly one answer, with a UI and without', { skip: process.platform === 'win32' }, async (t) => {
  const { openUi, openSession, backend, claudeLog } = await openBackend(t);
  const ui = await openUi();
  const { id } = await openSession(ui);
  const term = openTerminal({ cols: 100, rows: 30 });
  term.onData((data) => ui.call('write', { id, data }).catch(() => {}));
  ui.on('pty-data', ({ data }) => term.write(data));
  const ask = async (query) => {
    const printed = () => claudeLog('input').filter(({ line }) => line.startsWith('print')).length;
    const before = printed();
    backend.sessions.write({ id, data: `print ${JSON.stringify(query)}\r` });
    await until(() => printed() > before);
    // The answers have no end of line. The one to the last query comes last, the terminal answers in order.
    const answered = () => claudeLog('input').map(({ line }) => line).join('').split(JSON.stringify(query)).at(-1);
    await until(() => {
      backend.sessions.write({ id, data: '\r' });
      return answered().includes('$y');
    });
    return answered();
  };
  const query = '\x1b[5;7H\x1b[6n\x1b[?2004$p';
  const answer = '\x1b[5;7R\x1b[?2004;2$y';
  assert.equal(await ask(query), answer);
  // The backend may still take the UI for connected when the query arrives.
  ui.close();
  assert.equal(await ask(query), answer);
});

test('failures end up in backend.log, without what was in the hook', async (t) => {
  const { openUi, openSession, dataDir } = await openBackend(t);
  const { hook } = await openSession(await openUi());
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: null });
  const log = fs.readFileSync(path.join(dataDir, 'backend.log'), 'utf8');
  assert.match(log, /^\S+Z Hook für Eintrag \S+ fehlgeschlagen: TypeError at .+\n$/);
});

test('no test can start the real backend with the folders and the claude of the user', async (t) => {
  const { dataDir } = claudeSetup(t);
  await assert.rejects(connect({ kind: 'gui', dataDir }), { syscall: /^spawn/ });
});

test('the backend lives without a UI as long as a session runs', async (t) => {
  const clock = stopClock(t);
  const { backend, openUi, openSession } = await openBackend(t, { idleMs: 200 });
  let hasEnded = false;
  void backend.ended.then(() => (hasEnded = true));
  const ui = await openUi();
  clock.goOn();
  const { id } = await openSession(ui);
  ui.close();
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(hasEnded, false);
  backend.sessions.stop({ id });
  await backend.ended;
});

test('shutdown leaves no process of a session and ends the backend', async (t) => {
  const { backend, openUi, openSession, alivePids, runningClaudes, dataDir } = await openBackend(t);
  const ui = await openUi();
  await openSession(ui);
  await openSession(ui);
  await until(() => alivePids().length === 2);
  assert.equal(await ui.call('shutdown'), null);
  assert.deepEqual(await runningClaudes(), []);
  await backend.ended;
  assert.equal(readBackendInfo(dataDir), null);
});

test('a corrupt list is reported to the UI', async (t) => {
  const setup = claudeSetup(t);
  fs.mkdirSync(setup.dataDir);
  fs.writeFileSync(path.join(setup.dataDir, 'sessions.json'), '{');
  const backend = await startSessionBackend({ ...setup, notify: () => {}, standby: {} });
  setup.cleanUp(async () => {
    backend.stop();
    await backend.ended;
  });
  const ui = await connect({ kind: 'gui', dataDir: setup.dataDir });
  const { store, warning } = await ui.call('list');
  ui.close();
  assert.deepEqual(store.sessions, []);
  assert.match(warning, /sessions\.json\.corrupt-/);
});

test('it starts with a list that has the options of a version without plugins', async (t) => {
  const setup = claudeSetup(t);
  fs.mkdirSync(setup.dataDir, { recursive: true });
  const old = { sessions: [], skillHistoryShown: { gui: true, tui: false }, skillHistoryWidth: 400 };
  fs.writeFileSync(path.join(setup.dataDir, 'sessions.json'), JSON.stringify(old));
  const backend = await startSessionBackend({ ...setup, notify: () => {}, standby: {} });
  setup.cleanUp(async () => {
    backend.stop();
    await backend.ended;
  });
  const ui = await connect({ kind: 'gui', dataDir: setup.dataDir });
  const { store, plugins } = await ui.call('list');
  ui.close();
  assert.equal(store.pluginWidth, 400);
  assert.deepEqual(plugins[0].isOpen, { gui: true, tui: false });
});

test('a second backend for the same folder does not touch the list', async (t) => {
  const { dataDir, homeDir } = await openBackend(t);
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), '{');
  assert.equal(await startSessionBackend({ dataDir, homeDir }), null);
  assert.equal(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'), '{');
});

test('outdated sessions restart in the background and keep the mark that an answer is waiting', async (t) => {
  const { backend, openUi, openSession, homeDir, claudeLog, alivePids } = await openBackend(t, { startupCheckMs: 20 });
  const ui = await openUi();
  const { id, hook } = await openSession(ui);
  const changeMemory = async (content) => {
    // The state that claude has started with is read a moment after its start.
    await until(async () => {
      fs.writeFileSync(path.join(homeDir, '.claude', 'CLAUDE.md'), `${content}${Date.now()}`);
      return (await ui.call('list')).outdated.includes(id);
    });
  };
  fs.mkdirSync(path.join(homeDir, '.claude'));
  await changeMemory('eins');
  assert.deepEqual(ui.last('outdated-changed').ids, [id]);

  await ui.call('restart-outdated');
  await until(() => claudeLog('start').length === 2);
  await until(async () => (await ui.call('list')).outdated.length === 0);

  await changeMemory('zwei');
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  await ui.call('restart-outdated');
  assert.deepEqual((await ui.call('list')).busy, [id], 'a restart would have ended the work');
  assert.ok(alivePids().includes(claudeLog('start')[1].pid));
  // Its answer can come too late to be noted: the hook lets the restart begin, which ends this claude.
  backend.sessions.write({ id, data: `hook ${JSON.stringify({ hook_event_name: 'Stop' })}\r` });
  await until(() => claudeLog('start').length === 3);
  const { running, busy, attention } = await ui.call('list');
  assert.deepEqual([running, busy, attention], [[id], [], [id]]);
  assert.equal(ui.last('pty-exit'), undefined);
});

test('a plan is launched as a new session, but not after the UI has left', async (t) => {
  const { openUi, openSession, workDir, dir } = await openBackend(t);
  const ui = await openUi();
  const { id } = await openSession(ui);
  const text = `cd ${dir}\nclaude -n Neu --x`;
  const plan = await ui.call('launch-plan', { id, text });
  await assert.rejects(ui.call('launch', { id, plan: { ...plan, claudeArgs: [] } }), { code: 'unknown-plan' });
  const launched = await ui.call('launch', { id, plan });
  const { name, cwd, extraArgs } = (await ui.call('list')).store.sessions.find((session) => session.id === launched);
  assert.deepEqual([name, cwd, extraArgs], ['Neu', dir, ['--x']]);
  assert.equal(await ui.call('launch-plan', { id, text: 'nur Text' }), null);

  const left = await ui.call('launch-plan', { id, text });
  const tui = await openUi('tui');
  await assert.rejects(tui.call('launch', { id, plan: left }), { code: 'unknown-plan' });
  assert.equal((await tui.call('find-file', { id, candidates: ['.'] })).file, workDir);
});

test('at the start and again later entries without a transcript and old images go, errors end nothing', async (t) => {
  const setup = claudeSetup(t);
  const { dataDir, imageDir, projectsDir } = setup;
  const entry = (id) => ({ id, name: 'Geheimer Prompt', cwd: '/x', lastPromptAt: '2026-01-01T00:00:00.000Z' });
  const oldImage = path.join(imageDir, 'alt.png');
  const writeImage = () => {
    fs.writeFileSync(oldImage, '');
    fs.utimesSync(oldImage, 1, 1);
  };
  [dataDir, imageDir, path.join(projectsDir, 'project')].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(projectsDir, 'project', 'kept.jsonl'), '');
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ sessions: [entry('gone'), entry('kept')] }));
  writeImage();
  const backend = await startSessionBackend({ ...setup, notify: () => {}, standby: {}, cleanupMs: 20 });
  setup.cleanUp(async () => {
    backend.stop();
    await backend.ended;
  });
  const ids = () => backend.store.state.sessions.map(({ id }) => id);
  await until(() => ids().length === 1 && !fs.existsSync(oldImage));
  assert.deepEqual(ids(), ['kept']);

  const logged = () => fs.readFileSync(path.join(dataDir, 'backend.log'), 'utf8');
  const readdir = t.mock.method(fs.promises, 'readdir', () => Promise.reject(new Error('geheim')));
  await until(() => logged().includes('Aufräumen fehlgeschlagen: Error'));
  readdir.mock.restore();
  writeImage();
  fs.rmSync(path.join(projectsDir, 'project', 'kept.jsonl'));
  await until(() => ids().length === 0 && !fs.existsSync(oldImage));
  assert.doesNotMatch(logged(), /geheim/i);
});

test('the backend stays until an update of the tools is done', async (t) => {
  const setup = claudeSetup(t);
  const env = withTools(setup);
  const clock = stopClock(t);
  const backend = await startSessionBackend({ ...setup, env, notify: () => {}, standby: {}, idleMs: 20 });
  setup.cleanUp(async () => {
    backend.stop();
    await backend.ended;
  });
  const ui = await connect({ kind: 'gui', dataDir: setup.dataDir });
  clock.goOn();
  const left = assert.rejects(ui.call('update-tools'), { code: 'closed' });
  await new Promise((resolve) => ui.on('update-tools-progress', resolve));
  ui.close();
  await left;
  fs.writeFileSync(env.UPDATE_GATE, '');
  await backend.ended;
  assert.equal(setup.claudeLog('command').length, 9, 'also the versions after the update');
  assert.equal(JSON.parse(fs.readFileSync(env.FAKE_CLAUDE_TOOLS, 'utf8')).cli, '2');
});

test('an update goes on when another UI takes over, which sees it and can join it', async (t) => {
  const { openUi, env } = await openBackend(t, { useTools: true });
  const gui = await openUi('gui');
  assert.equal((await gui.call('list')).updatingTools, false);
  const left = assert.rejects(gui.call('update-tools'), { code: 'closed' });
  await until(() => gui.last('update-tools-progress'));
  const tui = await openUi('tui');
  await left;
  assert.equal((await tui.call('list')).updatingTools, true);
  assert.equal(tui.last('update-tools-progress').text, '1/2 Claude Code');
  const joined = tui.call('update-tools');
  fs.writeFileSync(env.UPDATE_GATE, '');
  const result = await joined;
  assert.deepEqual(result.changes, ['Claude Code: 1 → 2']);
  assert.deepEqual(tui.last('update-tools-ended').result, result, 'also without joining');
  assert.equal(tui.last('update-tools-progress').text, '2/2 Marketplaces');
  assert.equal((await tui.call('list')).updatingTools, false);
});

test('a backend process refuses to end during an update and ends after it', async (t) => {
  const setup = claudeSetup(t);
  const { dataDir, homeDir, imageDir, workDir, claude, claudeLog } = setup;
  const env = withTools(setup);
  const options = JSON.stringify({ dataDir, homeDir, imageDir, claude, env });
  const child = spawn(process.execPath, [path.join(__dirname, 'fixtures', 'backend-process.js'), options], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  setup.cleanUp(async () => {
    child.kill('SIGKILL');
    await exited;
  });
  await until(() => readBackendInfo(dataDir));
  const ui = await connect({ kind: 'gui', dataDir });
  const id = await ui.call('create', { name: 'Eins', cwd: workDir });
  await ui.call('attach', { id, cols: 80, rows: 24 });
  const update = ui.call('update-tools');
  await until(() => claudeLog('command').some(({ command }) => command === 'update'));
  await assert.rejects(ui.call('shutdown'), { code: 'update-running' });
  assert.deepEqual((await ui.call('list')).running, [id], 'the sessions go on');

  fs.writeFileSync(env.UPDATE_GATE, '');
  assert.deepEqual((await update).changes, ['Claude Code: 1 → 2']);
  assert.ok(claudeLog('command-end').some(({ command }) => command === 'update'));
  await ui.call('shutdown');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await setup.runningClaudes(), []);
});

test('once a shutdown has begun no update starts', async (t) => {
  const { openUi, openSession, claudeLog } = await openBackend(t, { useTools: true });
  const ui = await openUi();
  await openSession(ui);
  const down = ui.call('shutdown');
  assert.match((await ui.call('update-tools')).error, /beendet/);
  await down;
  assert.deepEqual(claudeLog('command'), []);
});

test('a cleanup that is still reading when the backend stops does not touch the list', async (t) => {
  const setup = claudeSetup(t);
  const { dataDir, projectsDir } = setup;
  const list = JSON.stringify({ sessions: [{ id: 'gone', name: 'Eins', lastPromptAt: '2026-01-01T00:00:00.000Z' }] });
  [dataDir, path.join(projectsDir, 'project')].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), list);
  const { readdir } = fs.promises;
  const reading = Promise.withResolvers();
  const goOn = Promise.withResolvers();
  t.mock.method(fs.promises, 'readdir', async (...args) => {
    reading.resolve();
    await goOn.promise;
    return readdir(...args);
  });
  const backend = await startSessionBackend({ ...setup, notify: () => {}, standby: {} });
  setup.cleanUp(async () => {
    backend.stop();
    await backend.ended;
  });
  // Another backend can already own the folder while this one still waits for its connections to end.
  await reading.promise;
  backend.stop();
  goOn.resolve();
  await backend.ended;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'), list);
});

test('the backend process serves the methods', async (t) => {
  const { dataDir, homeDir, dir, cleanUp } = claudeSetup(t);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'backend', 'index.js'), dataDir], {
    env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, TMPDIR: dir, TEMP: dir, TMP: dir },
    stdio: 'ignore',
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  cleanUp(async () => {
    child.kill('SIGKILL');
    await exited;
  });
  await until(() => readBackendInfo(dataDir));
  const ui = await connect({ kind: 'gui', dataDir });
  const { store, running, warning } = await ui.call('list');
  assert.deepEqual([store, running, warning], [{ defaultCwd: homeDir, sessions: [] }, [], null]);
  await ui.call('shutdown');
  assert.deepEqual(await exited, [0, null]);
});

test('ending a backend from outside tells what runs, and with consent ends the sessions and the UI too', async (t) => {
  const { backend, openUi, openSession, dataDir, runningClaudes } = await openBackend(t);
  const ui = await openUi();
  const { hook } = await openSession(ui);
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
  const { ended, running, busy, occupiedBy } = await endBackend({ dataDir, takeOver: true });
  assert.deepEqual([ended, running, busy, occupiedBy], [false, 1, 1, 'gui']);
  assert.equal((await runningClaudes()).length, 1);

  const takenOver = new Promise((resolve) => ui.on('taken-over', resolve));
  // Its process is that of this test, whose end nobody can wait for.
  const { pid } = spawnSync(process.execPath, ['--version'], { windowsHide: true });
  writeBackendInfo(dataDir, { ...readBackendInfo(dataDir), pid });
  const answer = await endBackend({ dataDir, takeOver: true, endSessions: true });
  assert.equal(answer.ended, true);
  await takenOver;
  await backend.ended;
  assert.deepEqual(await runningClaudes(), []);
});
