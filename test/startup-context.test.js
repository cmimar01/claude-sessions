const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createStartupContext } = require('../backend/startup-context');
const { claudeSetup, until } = require('./claude-setup');

const projectDirName = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function openContext(t, { intervalMs = 60 * 60 * 1000 } = {}) {
  const setup = claudeSetup(t);
  const { dir, homeDir, workDir, projectsDir } = setup;
  const files = {
    cli: path.join(dir, 'claude.exe'),
    plugins: path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'),
    userMemory: path.join(homeDir, '.claude', 'CLAUDE.md'),
    userRule: path.join(homeDir, '.claude', 'rules', 'sub', 'a.md'),
    parentMemory: path.join(dir, 'CLAUDE.md'),
    localMemory: path.join(workDir, 'CLAUDE.local.md'),
    projectRule: path.join(workDir, '.claude', 'rules', 'b.md'),
    memory: path.join(projectsDir, projectDirName(workDir), 'memory', 'MEMORY.md'),
  };
  const writePlugins = (plugins) => write(files.plugins, JSON.stringify({ version: 2, plugins }));
  Object.values(files).forEach((file) => write(file, 'alt'));
  writePlugins({ 'a@m': [{ version: '1', installPath: '/x' }] });

  const running = new Set();
  const events = [];
  const lines = [];
  const context = createStartupContext({
    homeDir,
    claudeFile: files.cli,
    env: setup.env,
    runningIds: () => [...running],
    emit: (event, params) => events.push([event, params]),
    log: (line) => lines.push(line),
    intervalMs,
  });
  setup.cleanUp(context.stop);

  async function start(id, cwd = workDir) {
    running.add(id);
    await context.noteStart({ id, cwd });
  }

  async function outdated() {
    await context.check();
    return context.outdatedIds();
  }

  return { ...setup, files, writePlugins, running, events, lines, context, start, outdated };
}

const newContent = (name) => ({ files }) => write(files[name], 'neu');
const changes = {
  'the CLAUDE.md of the user': newContent('userMemory'),
  'a rule of the user in a sub-folder': newContent('userRule'),
  'a CLAUDE.md above the folder of the session': newContent('parentMemory'),
  'a CLAUDE.local.md': newContent('localMemory'),
  'a rule of the project': newContent('projectRule'),
  'the MEMORY.md of the project': newContent('memory'),
  'an additional rule': ({ files }) => write(path.join(path.dirname(files.userRule), 'c.md'), ''),
  'a deleted CLAUDE.md': ({ files }) => fs.rmSync(files.userMemory),
  'deleted rules': ({ files }) => fs.rmSync(path.join(path.dirname(files.projectRule)), { recursive: true }),
  'another claude': ({ files }) => fs.utimesSync(files.cli, 1, 1),
  'a plugin for all projects': ({ writePlugins }) => writePlugins({ 'a@m': [{ version: '2' }] }),
  'a plugin for a folder above': ({ writePlugins, dir }) =>
    writePlugins({ 'a@m': [{ version: '1' }], 'b@m': [{ version: '1', projectPath: dir }] }),
};
for (const [name, change] of Object.entries(changes)) {
  test(`outdated after a change: ${name}`, async (t) => {
    const context = openContext(t);
    await context.start('a');
    assert.deepEqual(await context.outdated(), []);
    change(context);
    assert.deepEqual(await context.outdated(), ['a']);
    assert.deepEqual(context.events, [['outdated-changed', { ids: ['a'] }]]);
    assert.deepEqual(context.lines, []);
  });
}

test('the same content with a new modification time is no change, the old content is none any more', async (t) => {
  const { files, start, outdated, events } = openContext(t);
  await start('a');
  for (const name of ['userMemory', 'userRule', 'projectRule', 'memory']) {
    write(files[name], 'alt');
    fs.utimesSync(files[name], 1, 1);
  }
  assert.deepEqual(await outdated(), []);
  write(files.userMemory, 'neu');
  assert.deepEqual(await outdated(), ['a']);
  write(files.userMemory, 'alt');
  fs.utimesSync(files.userMemory, 2, 2);
  assert.deepEqual(await outdated(), []);
  assert.deepEqual(events.map(([, { ids }]) => ids), [['a'], []]);
});

test('plugins, rules and memories of another project do not count', async (t) => {
  const { workDir, projectsDir, writePlugins, start, outdated } = openContext(t);
  await start('a');
  // Its name starts like that of the folder of the session.
  const other = `${workDir}-2`;
  const ofOther = { version: '7', projectPath: other };
  writePlugins({ 'a@m': [{ version: '1' }, ofOther], 'b@m': [ofOther] });
  write(path.join(other, 'CLAUDE.md'), 'neu');
  write(path.join(workDir, 'sub', 'CLAUDE.md'), 'neu');
  write(path.join(projectsDir, projectDirName(other), 'memory', 'MEMORY.md'), 'neu');
  assert.deepEqual(await outdated(), []);
});

test('only sessions that started before the change are outdated, a restart or the end takes the mark away', async (t) => {
  const { files, start, outdated, context, running, events } = openContext(t);
  await start('a');
  await start('b');
  write(files.userMemory, 'neu');
  await start('c');
  assert.deepEqual(await outdated(), ['a', 'b']);
  await start('a');
  context.noteRunning();
  assert.deepEqual(events.at(-1), ['outdated-changed', { ids: ['b'] }]);
  running.delete('b');
  context.noteRunning();
  assert.deepEqual(events.at(-1), ['outdated-changed', { ids: [] }]);
  assert.deepEqual(await outdated(), []);
});

test('a session in a worktree uses the memory of the main folder', async (t) => {
  const { dir, projectsDir, start, outdated } = openContext(t);
  const [main, tree] = [path.join(dir, 'main'), path.join(dir, 'tree')];
  const git = (...args) => execFileSync('git', args, { stdio: 'ignore', windowsHide: true });
  git('init', main);
  const settings = ['user.name=x', 'user.email=x@x', 'commit.gpgsign=false'].flatMap((setting) => ['-c', setting]);
  git('-C', main, ...settings, 'commit', '--allow-empty', '-m', 'x');
  git('-C', main, 'worktree', 'add', tree);
  await start('a', tree);
  write(path.join(projectsDir, projectDirName(tree), 'memory', 'MEMORY.md'), 'neu');
  assert.deepEqual(await outdated(), []);
  write(path.join(projectsDir, projectDirName(main), 'memory', 'MEMORY.md'), 'neu');
  assert.deepEqual(await outdated(), ['a']);
});

test('the folder of a long project path is found by its beginning', async (t) => {
  const { dir, projectsDir, start, outdated } = openContext(t);
  // Need not exist: it is only looked up by name. On Windows git cannot be started in a path of this length.
  const cwd = path.join(dir, 'x'.repeat(220));
  const folder = path.join(projectsDir, `${projectDirName(cwd).slice(0, 200)}-abc123`);
  fs.mkdirSync(folder, { recursive: true });
  await start('a', cwd);
  write(path.join(folder, 'memory', 'MEMORY.md'), 'neu');
  assert.deepEqual(await outdated(), ['a']);
});

test('a half-written list of plugins changes nothing', async (t) => {
  const { files, writePlugins, start, outdated, lines } = openContext(t);
  await start('a');
  write(files.plugins, '{"plugins": {"geheim');
  assert.deepEqual(await outdated(), []);
  writePlugins({ 'a@m': [{ version: '2' }] });
  assert.deepEqual(await outdated(), ['a']);
  assert.deepEqual(lines, []);
});

test('what cannot be read is logged once without its content and leaves the marks', async (t) => {
  const { files, writePlugins, start, outdated, lines } = openContext(t);
  await start('a');
  write(files.userMemory, 'neu');
  assert.deepEqual(await outdated(), ['a']);
  write(files.plugins, '{"geheim": 1}');
  assert.deepEqual(await outdated(), ['a']);
  assert.deepEqual(await outdated(), ['a']);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Startkontext nicht lesbar: TypeError at /);
  assert.doesNotMatch(lines[0], /geheim/);

  // Without a state to compare with, the next check that can read everything takes it.
  await start('a');
  assert.deepEqual(await outdated(), []);
  writePlugins({ 'a@m': [{ version: '3' }] });
  assert.deepEqual(await outdated(), []);
  writePlugins({ 'a@m': [{ version: '4' }] });
  assert.deepEqual(await outdated(), ['a']);
});

test('the check comes back by itself until it is stopped', async (t) => {
  const { files, start, context, events } = openContext(t, { intervalMs: 5 });
  await start('a');
  write(files.userMemory, 'neu');
  await until(() => events.length === 1);
  context.stop();
  write(files.userMemory, 'alt');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(events.length, 1);
});
