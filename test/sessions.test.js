const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { claudeArgs, createSessions, resumeCommand, sessionEnv } = require('../backend/sessions');
const { createStatus } = require('../backend/status');
const { createStore } = require('../backend/store');
const { claudeSetup, until } = require('./claude-setup');
const { openTerminal, terminalState, writeTo } = require('./terminal-state');

const isWindows = process.platform === 'win32';
const session = { id: 'a', claudeSessionId: 'c1', name: 'Eins' };

function openSessions(t, env) {
  const setup = claudeSetup(t, env);
  const [jobs, noted, claudeStarts] = [new Map(), [], []];
  const events = [];
  const emit = (event, params) => events.push({ event, ...structuredClone(params) });
  const store = createStore({ dataDir: setup.dataDir, homeDir: setup.homeDir, onChange: () => {} });
  const status = createStatus({ emit, isRunning: (id) => sessions.isRunning(id), onWorkingChange: () => {} });
  const sessions = createSessions({
    store,
    status,
    hooks: { settingsFor: (id) => JSON.stringify({ for: id }) },
    emit,
    claude: setup.claude,
    env: setup.env,
    projectsDir: setup.projectsDir,
    findBackgroundJob: (claudeSessionId) => jobs.get(claudeSessionId) ?? null,
    jobCheckMs: 20,
    confirmMs: 3000,
    log: () => {},
    runningFile: {
      add: (entry) => {
        noted.push(entry);
        return () => {};
      },
      blockingPid: () => undefined,
    },
    onClaudeStart: ({ id }) => claudeStarts.push(id),
  });
  setup.cleanUp(() => sessions.stopAll());
  return {
    ...setup,
    jobs,
    noted,
    claudeStarts,
    sessions,
    store,
    status,
    events,
    eventsOf: (event) => events.filter((entry) => entry.event === event),
    output: (id) => events.filter((entry) => entry.event === 'pty-data' && entry.id === id).map(({ data }) => data).join(''),
  };
}

// A session whose fake claude runs in a terminal of 100 x 30.
async function openRunning(t, env) {
  const context = openSessions(t, env);
  const { id } = context.store.create({ name: 'Eins', cwd: context.workDir });
  context.sessions.attach({ id, cols: 100, rows: 30 });
  await until(() => context.output(id).includes('bereit'));
  return { ...context, id };
}

const argCases = {
  'a new session gets its id and name': [session, {}, ['--session-id', 'c1', '-n', 'Eins']],
  'a new session without a name of its own gets none': [{ ...session, autoNamed: true }, {}, ['--session-id', 'c1']],
  'a session with a transcript is resumed': [session, { hasTranscript: true }, ['--resume', 'c1']],
  'a fork without a transcript forks its source': [
    { ...session, forkOf: 'c0' },
    {},
    ['--resume', 'c0', '--fork-session'],
  ],
  'a fork with a transcript is resumed itself': [
    { ...session, forkOf: 'c0' },
    { hasTranscript: true },
    ['--resume', 'c1'],
  ],
  'skipped permissions and extra args follow in this order': [
    { ...session, extraArgs: ['--plugin-dir', '/p'] },
    { hasTranscript: true, bypassPermissions: true },
    ['--resume', 'c1', '--dangerously-skip-permissions', '--plugin-dir', '/p'],
  ],
};
test('the first prompt comes last, and not if the session is resumed', () => {
  // Behind `--`, as claude would take one that begins with a dash for an option.
  const fields = { ...session, extraArgs: ['--x'], firstPrompt: '- [ ] Punkt' };
  assert.deepEqual(claudeArgs(fields, { settings: '{}' }).slice(-5), ['--x', '--settings', '{}', '--', '- [ ] Punkt']);
  assert.equal(claudeArgs(fields, { settings: '{}', hasTranscript: true }).at(-1), '{}');
});

for (const [name, [fields, options, expected]] of Object.entries(argCases)) {
  test(name, () => {
    assert.deepEqual(claudeArgs(fields, { ...options, settings: '{}' }), [...expected, '--settings', '{}']);
  });
}

test('claude does not take itself for a child session', () => {
  const env = { PATH: '/bin', CLAUDE_CODE_CHILD_SESSION: '1' };
  assert.deepEqual(sessionEnv(env), { PATH: '/bin', CLAUDE_CODE_NO_FLICKER: '1' });
});

test('the resume command changes the folder and quotes args with spaces', () => {
  const command = resumeCommand({ ...session, cwd: '/my work', extraArgs: ['--plugin-dir', '/a b'] });
  const separator = isWindows ? ';' : ' &&';
  assert.equal(command, `cd "/my work"${separator} claude --resume c1 --plugin-dir "/a b"`);
});

test('attach starts claude in the folder and size of the session, its output arrives', async (t) => {
  const { id, sessions, claudeLog, workDir, eventsOf } = await openRunning(t);
  const [start] = claudeLog('start');
  assert.deepEqual(start.args, ['--session-id', id, '-n', 'Eins', '--settings', `{"for":"${id}"}`]);
  assert.equal(start.cwd, workDir);
  assert.deepEqual([start.cols, start.rows], [100, 30]);
  assert.equal(start.childSession, undefined);
  assert.equal(start.noFlicker, '1');
  assert.deepEqual(sessions.runningIds(), [id]);
  assert.deepEqual(eventsOf('running-changed'), [{ event: 'running-changed', ids: [id] }]);
  const { snapshot, ...rest } = await sessions.attach({ id, cols: 100, rows: 30 });
  assert.match(snapshot, /fake claude bereit/);
  assert.deepEqual(rest, { cols: 100, rows: 30, running: true });
  assert.equal(eventsOf('running-changed').length, 1, 'a second attach starts nothing');
});

test('a session with a transcript is resumed, skipped permissions apply', async (t) => {
  const { sessions, store, claudeLog, workDir, projectsDir } = openSessions(t);
  const { id } = store.create({ name: 'Eins', cwd: workDir });
  store.setOptions({ bypassPermissions: true });
  fs.mkdirSync(path.join(projectsDir, 'some-project'), { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'some-project', `${id}.jsonl`), '');
  sessions.attach({ id, cols: 80, rows: 24 });
  const [start] = await until(() => claudeLog('start').length && claudeLog('start'));
  assert.deepEqual(start.args.slice(0, 3), ['--resume', id, '--dangerously-skip-permissions']);
});

test('a session that claude holds in the background is attached there, and resumed once it is not', async (t) => {
  const { sessions, store, claudeLog, workDir, jobs, noted, claudeStarts } = openSessions(t);
  const { id } = store.create({ name: 'Eins', cwd: workDir });
  store.setOptions({ bypassPermissions: true });
  jobs.set(id, { id: 'bf035196', status: 'idle' });
  sessions.attach({ id, cols: 80, rows: 24 });
  const [start] = await until(() => claudeLog('start').length && claudeLog('start'));
  assert.deepEqual([start.args, start.cwd], [['attach', 'bf035196'], workDir]);
  assert.equal(noted[0].claudeId, null, 'after a crash only this process is ended, not the session');
  assert.deepEqual(claudeStarts, [], 'what claude has read at its start is not known');

  jobs.clear();
  sessions.restart({ id });
  await until(() => claudeLog('start').length === 2);
  assert.deepEqual(claudeLog('start')[1].args.slice(0, 2), ['--session-id', id]);
  assert.deepEqual([noted[1].claudeId, claudeStarts], [id, [id]]);
});

test('a session in the background shows what claude notes about it, also right after opening', async (t) => {
  const { sessions, store, status, workDir, jobs, eventsOf } = openSessions(t);
  const { id } = store.create({ name: 'Eins', cwd: workDir });
  const note = (value) => jobs.set(id, { id: 'bf035196', status: value });
  note('waiting');
  sessions.attach({ id, cols: 80, rows: 24 });
  assert.deepEqual([status.hasPermission(id), status.isBusy(id)], [true, false]);
  assert.equal(status.snapshot().permissions[0].tool, 'Rückfrage');

  note('busy');
  await until(() => status.isBusy(id));
  assert.equal(status.hasPermission(id), false);
  status.setPermission(id, 'Bash', 'ls');
  note('waiting');
  await until(() => !status.isBusy(id));
  assert.equal(status.snapshot().permissions[0].tool, 'Bash', 'a hook knows more and stays');
  note('idle');
  await until(() => !status.hasPermission(id));

  sessions.stop({ id });
  const sent = eventsOf('permissions-changed').length;
  note('waiting');
  await delay(100);
  assert.deepEqual([status.hasPermission(id), eventsOf('permissions-changed').length], [false, sent]);
});

test('input reaches claude and its own exit is reported', async (t) => {
  const { id, sessions, status, claudeLog, events } = await openRunning(t);
  status.setBusy(id, true);
  status.setPermission(id, 'Bash', 'ls');
  events.length = 0;
  sessions.write({ id, data: 'exit 3\r' });
  await until(() => events.some(({ event }) => event === 'pty-exit'));
  assert.equal(claudeLog('input')[0].line, 'exit 3');
  assert.deepEqual(events.filter(({ event }) => event !== 'pty-data'), [
    { event: 'busy-changed', ids: [] },
    { event: 'permissions-changed', entries: [] },
    { event: 'running-changed', ids: [] },
    { event: 'pty-exit', id },
  ]);
  assert.deepEqual(sessions.runningIds(), []);
});

test('a process that ended by itself leaves no thread behind', { skip: !isWindows }, async (t) => {
  const { id, sessions } = await openRunning(t);
  assert.ok(process.getActiveResourcesInfo().includes('MessagePort'));
  sessions.write({ id, data: 'exit 0\r' });
  await until(() => !process.getActiveResourcesInfo().includes('MessagePort'));
});

test('stop ends the process and reports the exit once', async (t) => {
  const { id, sessions, claudesGone, eventsOf } = await openRunning(t);
  sessions.stop({ id });
  sessions.stop({ id });
  assert.deepEqual(sessions.runningIds(), []);
  await claudesGone();
  await until(() => !sessions.hasProcesses());
  assert.deepEqual(eventsOf('pty-exit'), [{ event: 'pty-exit', id }]);
});

test('restart starts a new process in the size of the last resize without reporting an exit', async (t) => {
  const { id, sessions, claudeLog, claudesGone, eventsOf } = await openRunning(t);
  sessions.resize({ id, cols: 91, rows: 27 });
  await until(() => claudeLog('resize').some(({ cols, rows }) => cols === 91 && rows === 27));
  sessions.restart({ id });
  const [first, second] = await until(() => claudeLog('start').length === 2 && claudeLog('start'));
  assert.deepEqual([second.cols, second.rows], [91, 27]);
  await claudesGone(first.pid);
  assert.deepEqual(sessions.runningIds(), [id]);
  assert.deepEqual(eventsOf('pty-exit'), []);
});

// Only Windows reports the end that much later that something can happen in between.
test('a resize between the end of the process and its report does no harm', { skip: !isWindows }, async (t) => {
  const { id, sessions, claudesGone, eventsOf } = await openRunning(t);
  sessions.write({ id, data: 'exit 0\r' });
  await claudesGone();
  assert.deepEqual(eventsOf('pty-exit'), []);
  sessions.resize({ id, cols: 91, rows: 27 });
  await until(() => eventsOf('pty-exit').length);
});

for (const end of ['stop', 'restart']) {
  test(`${end} while a large input is pending leaves the other session alone`, async (t) => {
    // node-pty writes there when it goes on writing to a terminal that is closed.
    const errors = t.mock.method(console, 'error', () => {});
    const { id, sessions, store, workDir, claudeLog, output, claudesGone } = await openRunning(t);
    const [{ pid }] = claudeLog('start');
    const other = store.create({ name: 'Zwei', cwd: workDir });
    sessions.attach({ id: other.id, cols: 80, rows: 24 });
    await until(() => output(other.id).includes('bereit'));
    sessions.write({ id, data: 'x'.repeat(1024 * 1024) });
    sessions[end]({ id });
    await until(() => claudeLog('start').length === (end === 'restart' ? 3 : 2));
    sessions.write({ id: other.id, data: 'noch da\r' });
    await until(() => claudeLog('input').some(({ line }) => line === 'noch da'));
    assert.ok(sessions.runningIds().includes(other.id));
    await claudesGone(pid);
    await delay(100);
    assert.equal(errors.mock.callCount(), 0);
  });
}

test('the old process no longer writes into the terminal after a restart', async (t) => {
  const { id, sessions, claudeLog, events, output, claudesGone } = await openRunning(t);
  const [{ pid }] = claudeLog('start');
  sessions.write({ id, data: 'flood\r' });
  await until(() => output(id).includes(`flut-${pid}`));
  events.length = 0;
  sessions.restart({ id });
  await until(() => output(id).includes('bereit'));
  await claudesGone(pid);
  await delay(100);
  assert.equal(output(id).includes(`flut-${pid}`), false);
});

test('a session never shown restarts in the size of the last one shown', async (t) => {
  const { sessions, store, claudeLog, workDir } = await openRunning(t);
  const other = store.create({ name: 'Zwei', cwd: workDir });
  sessions.restart({ id: other.id });
  const [, second] = await until(() => claudeLog('start').length === 2 && claudeLog('start'));
  assert.deepEqual([second.cols, second.rows], [100, 30]);
});

test('a missing folder is reported in the terminal', async (t) => {
  const { sessions, store, dir, events } = openSessions(t);
  const cwd = path.join(dir, 'missing');
  const { id } = store.create({ name: 'Eins', cwd });
  const { snapshot, running } = await sessions.attach({ id, cols: 1000, rows: 24 });
  assert.ok(snapshot.includes(`Pfad nicht gefunden: ${cwd}`));
  assert.equal(running, false);
  await delay(0);
  assert.deepEqual(events, [{ event: 'running-changed', ids: [] }], 'the answer already tells the end');
});

test('a program that cannot be started is reported in the terminal', { skip: !isWindows }, async (t) => {
  const setup = claudeSetup(t);
  const events = [];
  const store = createStore({ ...setup, onChange: () => {} });
  const sessions = createSessions({
    ...setup,
    store,
    status: { end: () => {} },
    hooks: { settingsFor: () => '{}' },
    emit: (event, params) => events.push({ event, ...params }),
    claude: { file: path.join(setup.dir, 'missing.exe'), args: [] },
    log: () => {},
  });
  const { id } = store.create({ name: 'Eins', cwd: setup.workDir });
  const { snapshot, running } = await sessions.attach({ id, cols: 80, rows: 24 });
  assert.match(snapshot, /Start fehlgeschlagen: ./);
  assert.equal(running, false);
  sessions.restart({ id });
  await until(() => events.at(-1).event === 'pty-exit');
  assert.match(events.at(-2).data, /^\x1b\[31mStart fehlgeschlagen: .+\x1b\[0m\r\n$/);
  assert.equal(sessions.hasProcesses(), false);
});

test('attach to an unknown session fails', async (t) => {
  const { sessions } = openSessions(t);
  await assert.rejects(() => sessions.attach({ id: 'gone', cols: 80, rows: 24 }), { code: 'unknown-session' });
});

test('a changed folder is used at once by a running session, a missing one is refused', async (t) => {
  const { id, sessions, store, claudeLog, dir, homeDir, workDir } = await openRunning(t);
  assert.throws(() => sessions.setCwd({ id, cwd: path.join(dir, 'missing') }), /Pfad nicht gefunden/);
  assert.equal(store.find(id).cwd, workDir);
  sessions.setCwd({ id, cwd: homeDir });
  const [, second] = await until(() => claudeLog('start').length === 2 && claudeLog('start'));
  assert.equal(second.cwd, homeDir);
});

test('archive and remove end the process', async (t) => {
  const { id, sessions, store, claudesGone } = await openRunning(t);
  sessions.archive({ id, archived: true });
  assert.equal(store.find(id).archived, true);
  const { archivedAt } = store.find(id);
  assert.ok(Date.now() - Date.parse(archivedAt) < 60000);
  assert.deepEqual(sessions.runningIds(), []);
  await claudesGone();

  sessions.archive({ id, archived: false });
  assert.equal(store.find(id).archived, false);
  sessions.attach({ id, cols: 80, rows: 24 });
  sessions.remove({ id });
  assert.equal(store.find(id), undefined);
  assert.deepEqual(sessions.runningIds(), []);
});

test('fork creates a session that refers to its source', (t) => {
  const { sessions, store } = openSessions(t);
  const source = store.create({ name: 'Eins', cwd: '/work', extraArgs: ['--x'] });
  const { name, cwd, forkOf, extraArgs, claudeSessionId } = store.find(sessions.fork({ id: source.id }));
  assert.deepEqual([name, cwd, forkOf, extraArgs], ['Eins (Fork)', '/work', source.claudeSessionId, ['--x']]);
  assert.notEqual(claudeSessionId, source.claudeSessionId);
});

test('an archived session is neither restarted nor forked', (t) => {
  const { sessions, store, workDir } = openSessions(t);
  const { id } = store.create({ name: 'Eins', cwd: workDir });
  sessions.archive({ id, archived: true });
  for (const refused of [sessions.restart, sessions.fork]) {
    assert.throws(() => refused({ id }), { code: 'archived-session', message: 'Session ist archiviert.' });
  }
  assert.equal(store.state.sessions.length, 1);
  assert.deepEqual(sessions.runningIds(), []);
});

test('launch creates a session from a plan', (t) => {
  const { sessions, store } = openSessions(t);
  const launched = (plan) => store.find(sessions.launch({ setupCwd: '/work', ...plan }));
  const full = launched({ cwd: '/tree', name: 'Fix', claudeArgs: ['--x'], setup: ['git status'] });
  assert.deepEqual(
    [full.name, full.cwd, full.autoNamed, full.extraArgs, full.setup],
    ['Fix', '/tree', false, ['--x'], { cwd: '/work', commands: ['git status'] }],
  );
  const bare = launched({ cwd: '/tree', name: null, claudeArgs: [], setup: [] });
  assert.deepEqual([bare.name, bare.autoNamed], ['tree', true]);
  assert.equal('extraArgs' in bare || 'setup' in bare, false);
});

test('a session with a first prompt sends it once', async (t) => {
  const { sessions, store, claudeLog, claudesGone, workDir } = openSessions(t);
  const link = 'https://github.com/Demo/shop/pull/12';
  const id = sessions.createWithPrompt({ cwd: workDir, name: 'Review', link, prompt: '/review 12' });
  const { name, tags, link: kept } = store.find(id);
  assert.deepEqual([name, tags, kept], ['Review', ['shop'], link]);
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => claudeLog('start').length === 1);
  assert.equal(claudeLog('start')[0].args.at(-1), '/review 12');
  assert.equal('firstPrompt' in store.find(id), false);
  sessions.stop({ id });
  await claudesGone();
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => claudeLog('start').length === 2);
  assert.notEqual(claudeLog('start')[1].args.at(-1), '/review 12');
  assert.equal(sessions.createWithPrompt({ cwd: path.join(workDir, 'fehlt'), prompt: 'x' }), null);
  const bare = store.find(sessions.createWithPrompt({ cwd: workDir, name: null, link: null, prompt: null }));
  assert.deepEqual([bare.name, bare.autoNamed], [path.basename(workDir), true]);
});

// Elsewhere such a program starts and ends at once.
test('a first prompt is kept until claude could be started', { skip: !isWindows }, async (t) => {
  const { sessions, store, claude, claudeLog, workDir } = openSessions(t);
  const { file } = claude;
  claude.file = path.join(workDir, 'fehlt.exe');
  const id = sessions.createWithPrompt({ cwd: workDir, prompt: '/review 12' });
  await sessions.attach({ id, cols: 80, rows: 24 });
  assert.equal(sessions.isRunning(id), false);
  assert.equal(store.find(id).firstPrompt, '/review 12');
  claude.file = file;
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => claudeLog('start').length === 1);
  assert.equal(claudeLog('start')[0].args.at(-1), '/review 12');
  assert.equal('firstPrompt' in store.find(id), false);
});

test('setup runs once in its own folder, then claude starts in the same size', async (t) => {
  const { sessions, store, claudeLog, homeDir, workDir, eventsOf } = openSessions(t);
  const setup = { cwd: homeDir, commands: ['mkdir vorbereitet'] };
  const { id } = store.create({ name: 'Eins', cwd: workDir, setup });
  const { snapshot } = await sessions.attach({ id, cols: 101, rows: 31 });
  assert.equal(store.find(id).setup, undefined);
  assert.deepEqual(sessions.runningIds(), [id]);
  const [start] = await until(() => claudeLog('start').length && claudeLog('start'));
  assert.match(snapshot, /> mkdir vorbereitet/);
  assert.equal(fs.existsSync(path.join(homeDir, 'vorbereitet')), true);
  assert.deepEqual([start.cwd, start.cols, start.rows], [workDir, 101, 31]);
  assert.deepEqual(eventsOf('pty-exit'), []);
});

test('a failed setup does not start claude', async (t) => {
  const { sessions, store, claudeLog, output, workDir, eventsOf } = openSessions(t);
  const setup = { cwd: workDir, commands: ['git keinbefehl', 'mkdir danach'] };
  const { id } = store.create({ name: 'Eins', cwd: workDir, setup });
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => eventsOf('pty-exit').length);
  assert.match(output(id), /\x1b\[31mVorbereitung fehlgeschlagen \(Exit-Code \d+\)\x1b\[0m\r\n$/);
  assert.deepEqual(sessions.runningIds(), []);
  assert.deepEqual(claudeLog(), []);
  assert.equal(fs.existsSync(path.join(workDir, 'danach')), false);
});

const endsOfSetup = {
  stop: (sessions, id) => sessions.stop({ id }),
  remove: (sessions, id) => sessions.remove({ id }),
  archive: (sessions, id) => sessions.archive({ id, archived: true }),
};
for (const [name, end] of Object.entries(endsOfSetup)) {
  test(`${name} while the setup runs ends it, claude does not start`, async (t) => {
    const { sessions, store, claudeLog, output, workDir, events, eventsOf } = openSessions(t);
    const setup = { cwd: workDir, commands: ['mkdir begonnen', 'sleep 30', 'mkdir danach'] };
    const { id } = store.create({ name: 'Eins', cwd: workDir, setup });
    sessions.attach({ id, cols: 80, rows: 24 });
    await until(() => fs.existsSync(path.join(workDir, 'begonnen')));
    events.length = 0;
    end(sessions, id);
    assert.deepEqual(sessions.runningIds(), []);
    await until(() => !sessions.hasProcesses());
    assert.equal(eventsOf('pty-exit').length, name === 'stop' ? 1 : 0);
    assert.equal(output(id), '');
    assert.deepEqual(claudeLog(), []);
    assert.equal(fs.existsSync(path.join(workDir, 'danach')), false);
  });
}

test('a setup folder that is missing is reported', async (t) => {
  const { sessions, store, dir, workDir } = openSessions(t);
  const setup = { cwd: path.join(dir, 'missing'), commands: ['mkdir x'] };
  const { id } = store.create({ name: 'Eins', cwd: workDir, setup });
  const { snapshot } = await sessions.attach({ id, cols: 1000, rows: 24 });
  assert.ok(snapshot.includes(`Pfad nicht gefunden: ${setup.cwd}`));
});

test('stopAll leaves no process and nothing starts afterwards', async (t) => {
  const { id, sessions, store, workDir, claudeLog, alivePids, runningClaudes } = await openRunning(t);
  const other = store.create({ name: 'Zwei', cwd: workDir });
  sessions.attach({ id: other.id, cols: 80, rows: 24 });
  await until(() => claudeLog('start').length === 2);
  assert.equal(alivePids().length, 2);
  await sessions.stopAll();
  assert.deepEqual(await runningClaudes(), []);
  assert.equal(sessions.hasProcesses(), false);
  sessions.attach({ id, cols: 80, rows: 24 });
  assert.equal(sessions.hasProcesses(), false);
});

test('stopAll also ends a process that ignores the hangup', { skip: isWindows }, async (t) => {
  const { sessions, runningClaudes } = await openRunning(t, { FAKE_CLAUDE_IGNORES_HANGUP: '1' });
  await sessions.stopAll();
  assert.deepEqual(await runningClaudes(), []);
  assert.equal(sessions.hasProcesses(), false);
});

async function shownText({ snapshot, cols, rows }) {
  const term = openTerminal({ cols, rows });
  await writeTo(term, snapshot);
  return terminalState(term).normal.rows.join('\n').replace(/<[^>]*>/g, '');
}

test('attaching with another size resizes the process and the screen', async (t) => {
  const { id, sessions, claudeLog } = await openRunning(t);
  const { cols, rows } = await sessions.attach({ id, cols: 70, rows: 20 });
  assert.deepEqual([cols, rows], [70, 20]);
  const [resize] = await until(() => claudeLog('resize').length && claudeLog('resize'));
  assert.deepEqual([resize.cols, resize.rows], [70, 20]);
});

test('without a UI output is recorded but not sent', async (t) => {
  const { id, sessions, claudeLog, events } = await openRunning(t);
  sessions.detachAll();
  events.length = 0;
  sessions.write({ id, data: `print ${JSON.stringify('unbeobachtet')}\r` });
  await until(() => claudeLog('input').length);
  await until(async () => {
    const answer = await sessions.attach({ id, cols: 100, rows: 30 });
    sessions.detachAll();
    return (await shownText(answer)).includes('unbeobachtet');
  });
  assert.deepEqual(events, []);
});

async function scrollbackOf({ snapshot, cols, rows }) {
  const text = await shownText({ snapshot, cols, rows });
  return text.split('\n').slice(0, -rows).join('\n');
}

const waysToStartAgain = {
  'after a restart': (sessions, id) => sessions.restart({ id }),
  'after attaching to an ended session': async (sessions, id, eventsOf) => {
    sessions.write({ id, data: 'exit 0\r' });
    await until(() => eventsOf('pty-exit').length);
    await sessions.attach({ id, cols: 100, rows: 30 });
  },
};
for (const [name, startAgain] of Object.entries(waysToStartAgain)) {
  test(`${name} what the old process has shown is in the scrollback`, async (t) => {
    const { id, sessions, claudeLog, output, eventsOf } = await openRunning(t);
    sessions.write({ id, data: `print ${JSON.stringify('von vorher\r\n\x1b[31m\x1b[?2004h')}\r` });
    await until(() => output(id).includes('von vorher'));
    await startAgain(sessions, id, eventsOf);
    await until(() => claudeLog('start').length === 2);
    const size = { cols: 100, rows: 30 };
    const answer = await until(async () => {
      const current = await sessions.attach({ id, ...size });
      return (await shownText(current)).split('bereit').length === 3 && current;
    });
    assert.match(await scrollbackOf(answer), /bereit[^]*von vorher/);
    const term = openTerminal(size);
    await writeTo(term, answer.snapshot);
    assert.equal(terminalState(term).modes.bracketedPasteMode, false);
  });
}

test('a restart shows an attached UI the same as one that attaches afterwards', async (t) => {
  const { id, sessions, claudeLog, events } = await openRunning(t);
  const term = openTerminal({ cols: 100, rows: 30 });
  await writeTo(term, (await sessions.attach({ id, cols: 100, rows: 30 })).snapshot);
  events.length = 0;
  sessions.restart({ id });
  await until(() => claudeLog('start').length === 2);
  await until(() => events.some(({ data }) => data?.includes('bereit')));
  for (const { event, data } of events) if (event === 'pty-data') await writeTo(term, data);
  const { snapshot } = await sessions.attach({ id, cols: 100, rows: 30 });
  const other = openTerminal({ cols: 100, rows: 30 });
  await writeTo(other, snapshot);
  assert.deepEqual(terminalState(term), terminalState(other));
});

test('archive drops the old screen', async (t) => {
  const { id, sessions, output } = await openRunning(t);
  sessions.write({ id, data: `print ${JSON.stringify('von vorher')}\r` });
  await until(() => output(id).includes('von vorher'));
  sessions.archive({ id, archived: true });
  assert.doesNotMatch(await shownText(await sessions.attach({ id, cols: 100, rows: 30 })), /von vorher/);
});

test('a program starts a session that nobody has opened', async (t) => {
  const { sessions, store, claudeLog, workDir } = openSessions(t);
  const link = 'https://tickets.test/issue/ABC-12';
  const id = sessions.startNew({ cwd: workDir, name: 'Titel', link, tags: ['ABC-12'], prompt: '/tu-es ABC-12' });
  const { name, tags, link: kept } = store.find(id);
  assert.deepEqual([name, tags, kept], ['Titel', ['ABC-12'], link]);
  await until(() => claudeLog('start').length === 1);
  assert.equal(claudeLog('start')[0].args.at(-1), '/tu-es ABC-12');
  assert.throws(() => sessions.startNew({ cwd: path.join(workDir, 'fehlt') }), /Pfad nicht gefunden/);
  assert.equal(store.state.sessions.length, 1);
});

// The fake claude turns on what the real one does at its start.
async function openReady(t) {
  const context = await openRunning(t);
  const { sessions, id, output } = context;
  sessions.write({ id, data: `print ${JSON.stringify('\x1b[?2004hgeht')}\r` });
  await until(() => output(id).includes('geht'));
  sessions.noteHook(id, 'SessionStart');
  const typed = () => context.claudeLog('input').map(({ line }) => line).slice(1);
  return { ...context, typed };
}

test('a message is typed into a session that waits, and is sent once claude says so', async (t) => {
  const { sessions, id, typed } = await openReady(t);
  let isSent = false;
  const sending = sessions.sendMessage({ id, text: 'Zeile 1\x1b[201~\x07 Ende' }).then(() => (isSent = true));
  await until(() => typed().length === 1);
  assert.deepEqual(typed(), ['\x1b[200~Zeile 1[201~ Ende\x1b[201~']);
  assert.equal(isSent, false);
  sessions.noteHook(id, 'UserPromptSubmit');
  await sending;
});

test('a message that claude does not confirm has failed', async (t) => {
  const { sessions, id } = await openReady(t);
  await assert.rejects(sessions.sendMessage({ id, text: 'x' }), { code: 'unconfirmed' });
});

test('a message does not get in the way of claude or of what the user has typed', async (t) => {
  const { sessions, status, id, typed } = await openReady(t);
  const refused = (code) => assert.rejects(sessions.sendMessage({ id, text: 'x' }), { code });
  status.setBusy(id, true);
  await refused('session-busy');
  status.setBusy(id, false);
  status.setPermission(id, 'Bash', 'ls');
  await refused('session-asks');
  status.clearPermission(id);

  // What the terminal says by itself is not typed: focus, mouse, answers to queries.
  ['\x1b[I', '\x1b[<0;3;4M', '\x1b[?1;2c', '\x1b]11;rgb:0000/0000/0000\x1b\\'].forEach((data) => sessions.write({ id, data }));
  sessions.write({ id, data: 'angefangen' });
  await refused('input-unclear');
  sessions.noteHook(id, 'UserPromptSubmit');
  await refused('input-unclear');
  sessions.write({ id, data: '\r' });
  await refused('input-unclear');
  await until(() => typed().length === 1);
  sessions.noteHook(id, 'UserPromptSubmit');
  sessions.write({ id, data: '\x1b[O' });
  const sending = sessions.sendMessage({ id, text: 'y' });
  await until(() => typed().length === 2);
  sessions.noteHook(id, 'UserPromptSubmit');
  await sending;

  sessions.write({ id, data: 'k' });
  const forced = sessions.sendMessage({ id, text: 'z', isInputEmpty: true });
  await until(() => typed().length === 3);
  sessions.noteHook(id, 'UserPromptSubmit');
  await forced;
});

test('a session that is still starting takes no message', async (t) => {
  const { sessions, id } = await openRunning(t);
  await assert.rejects(sessions.sendMessage({ id, text: 'x' }), { code: 'not-ready' });
});

test('a message continues a session that has ended, once', async (t) => {
  const { sessions, store, claudeLog, claudesGone, projectsDir, workDir } = openSessions(t);
  const { id, claudeSessionId } = store.create({ name: 'Eins', cwd: workDir });
  fs.mkdirSync(path.join(projectsDir, 'p'), { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'p', `${claudeSessionId}.jsonl`), '');
  await sessions.sendMessage({ id, text: '- weiter' });
  await until(() => claudeLog('start').length === 1);
  const { args } = claudeLog('start')[0];
  assert.deepEqual([args.slice(0, 2), args.slice(-2)], [['--resume', claudeSessionId], ['--', '- weiter']]);
  sessions.stop({ id });
  await claudesGone();
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => claudeLog('start').length === 2);
  assert.notEqual(claudeLog('start')[1].args.at(-1), '- weiter');
});

test('a message that cannot start its session is not kept for later', async (t) => {
  const { sessions, store, claudeLog, jobs, workDir } = openSessions(t);
  const { id, claudeSessionId } = store.create({ name: 'Eins', cwd: path.join(workDir, 'fehlt') });
  await assert.rejects(sessions.sendMessage({ id, text: 'alt' }), { code: 'not-started' });
  store.update(id, { cwd: workDir });
  sessions.attach({ id, cols: 80, rows: 24 });
  await until(() => claudeLog('start').length === 1);
  assert.notEqual(claudeLog('start')[0].args.at(-1), 'alt');
  sessions.stop({ id });
  jobs.set(claudeSessionId, { id: 'job', status: 'idle' });
  await assert.rejects(sessions.sendMessage({ id, text: 'x' }), { code: 'in-background' });
});
