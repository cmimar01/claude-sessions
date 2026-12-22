const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLaunches } = require('../backend/launches');

const startCwd = path.resolve('project');
const refused = { code: 'unknown-plan' };

function openLaunches() {
  const cwds = { a: startCwd, b: startCwd };
  const created = [];
  const launches = createLaunches({
    store: { get: (id) => ({ cwd: cwds[id] }) },
    homeDir: path.resolve('home'),
    env: process.env,
    create: (plan) => `session ${created.push(plan)}`,
  });
  return { ...launches, created, cwds };
}

// What the UI sends back has been through JSON twice.
const overThePipe = (plan) => JSON.parse(JSON.stringify(plan));
const text = 'Zuerst:\ngit worktree add ../x\ncd ../x\nclaude --plugin-dir p';

test('a plan is returned with the text to confirm and starts nothing', async () => {
  const { plan, created } = openLaunches();
  const cwd = path.resolve(startCwd, '../x');
  assert.deepEqual(await plan({ id: 'a', text }), {
    cwd,
    name: null,
    claudeArgs: ['--plugin-dir', 'p'],
    setup: ['git worktree add ../x', 'cd ../x'],
    claudeLine: 'claude --plugin-dir p',
    setupCwd: startCwd,
    detail: [
      `Arbeitsverzeichnis: ${cwd}`,
      '',
      `Vorbereitung, einmalig in ${startCwd}:`,
      '  git worktree add ../x',
      '  cd ../x',
      '',
      'claude --plugin-dir p',
    ].join('\n'),
  });
  assert.equal((await plan({ id: 'a', text: 'claude' })).detail, `Arbeitsverzeichnis: ${startCwd}\n\nclaude`);
  assert.deepEqual(created, []);
});

test('~ is the home folder of the backend', async () => {
  const { plan } = openLaunches();
  assert.equal((await plan({ id: 'a', text: 'cd ~/sub\nclaude' })).cwd, path.resolve('home', 'sub'));
});

test('a returned plan can be launched once, also after the folder of the session has changed', async () => {
  const { plan, launch, created, cwds } = openLaunches();
  const offered = overThePipe(await plan({ id: 'a', text }));
  cwds.a = '/elsewhere';
  assert.equal(launch({ id: 'a', plan: offered }), 'session 1');
  assert.deepEqual(created, [offered]);
  assert.notEqual(created[0], offered, 'the copy of the backend is used');
  assert.throws(() => launch({ id: 'a', plan: offered }), refused);
});

test('a changed plan, that of another session and one of the UI are refused', async () => {
  const { plan, launch, created } = openLaunches();
  assert.throws(() => launch({ id: 'a', plan: { cwd: '/x', claudeArgs: [], setup: [] } }), refused);
  const offered = overThePipe(await plan({ id: 'a', text }));
  const changes = [
    { setup: ['rm -rf /'] }, { claudeArgs: [] }, { cwd: '/x' }, { name: 'x' }, { setupCwd: '/x' }, { extra: 1 },
  ];
  for (const change of changes) {
    assert.throws(() => launch({ id: 'a', plan: { ...offered, ...change } }), refused, JSON.stringify(change));
  }
  assert.throws(() => launch({ id: 'b', plan: offered }), refused);
  assert.deepEqual(created, []);
  launch({ id: 'a', plan: offered });
});

test('only the last plan counts, and one without a claude line takes it back', async () => {
  const { plan, launch } = openLaunches();
  const first = await plan({ id: 'a', text });
  const second = await plan({ id: 'a', text: 'claude' });
  assert.throws(() => launch({ id: 'a', plan: first }), refused);
  assert.equal(await plan({ id: 'a', text: 'git status' }), null);
  assert.throws(() => launch({ id: 'a', plan: second }), refused);
});

test('when the UI leaves its plans are forgotten, also those still being made', async () => {
  const { plan, launch, forget } = openLaunches();
  const ready = await plan({ id: 'a', text });
  const pending = plan({ id: 'b', text });
  forget();
  assert.throws(() => launch({ id: 'a', plan: ready }), refused);
  const late = await pending;
  assert.throws(() => launch({ id: 'b', plan: late }), refused);
});
