const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createRepeater, createSingleRun } = require('./background');
const { describeError } = require('./log');
const { runFile } = require('./run-file');

const CHECK_INTERVAL_MS = 10 * 1000;
const GIT_TIMEOUT_MS = 10 * 1000;
const projectDirNameMaxLength = 200;
const projectFiles = ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md'), path.join('.claude', 'rules')];

function ancestorsOf(dir) {
  const parent = path.dirname(dir);
  return parent === dir ? [dir] : [dir, ...ancestorsOf(parent)];
}

function isSameOrInside(dir, parent) {
  const relative = path.relative(parent, dir);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function unlessMissing(promise, fallback) {
  try {
    return await promise;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    return fallback;
  }
}

// Claude Code reads some files only when it starts. Tells which running sessions have started with another content
// than there is now. Everything is read asynchronously: this happens all the time while other sessions are in use.
function createStartupContext({ homeDir, claudeFile, env, runningIds, emit, log, intervalMs = CHECK_INTERVAL_MS }) {
  const claudeHome = path.join(homeDir, '.claude');
  const projectsDir = path.join(claudeHome, 'projects');
  const installedPluginsPath = path.join(claudeHome, 'plugins', 'installed_plugins.json');
  // Per session what its running claude has started with. `state` is null until that has been read.
  const starts = new Map();
  const contentHashes = new Map();
  const loggedFailures = new Map();
  const stopping = new AbortController();
  let lastTools = null;
  let sentIds = '';

  // The check comes back every few seconds, the same failure is worth one line. `id` is null for what concerns all.
  function logFailure(id, error) {
    const text = describeError(error);
    if (stopping.signal.aborted || loggedFailures.get(id) === text) return;
    loggedFailures.set(id, text);
    log(`Startkontext${id ? ` von Eintrag ${id}` : ''} nicht lesbar: ${text}`);
  }

  async function memoryProjectRoot(cwd) {
    const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    const options = { cwd, env, timeout: GIT_TIMEOUT_MS, windowsHide: true, signal: stopping.signal };
    try {
      const { stdout } = await runFile('git', args, options);
      return path.dirname(stdout.trim());
    } catch (error) {
      const gitUnavailableOrNoRepo = typeof error.code === 'number' || error.code === 'ENOENT';
      if (!gitUnavailableOrNoRepo) throw error;
      return cwd;
    }
  }

  async function projectDirName(projectRoot) {
    const sanitized = projectRoot.replace(/[^a-zA-Z0-9]/g, '-');
    if (sanitized.length <= projectDirNameMaxLength) return sanitized;
    const truncatedPrefix = `${sanitized.slice(0, projectDirNameMaxLength)}-`;
    const candidates = await unlessMissing(fs.promises.readdir(projectsDir), []);
    const matches = candidates.filter((name) => name.startsWith(truncatedPrefix));
    return matches.length === 1 ? matches[0] : sanitized;
  }

  async function sessionStartFiles(cwd) {
    return [
      path.join(claudeHome, 'CLAUDE.md'),
      path.join(claudeHome, 'rules'),
      ...ancestorsOf(cwd).flatMap((dir) => projectFiles.map((name) => path.join(dir, name))),
      path.join(projectsDir, await projectDirName(await memoryProjectRoot(cwd)), 'memory', 'MEMORY.md'),
    ];
  }

  async function contentHash(file, mtimeMs) {
    const cached = contentHashes.get(file);
    if (cached?.mtimeMs === mtimeMs) return cached.hash;
    const hash = crypto.createHash('sha1').update(await fs.promises.readFile(file)).digest('hex');
    contentHashes.set(file, { mtimeMs, hash });
    return hash;
  }

  async function contentFingerprint(entryPath) {
    const stat = await unlessMissing(fs.promises.stat(entryPath), null);
    if (!stat) return null;
    if (!stat.isDirectory()) return unlessMissing(contentHash(entryPath, stat.mtimeMs), null);
    const entries = await unlessMissing(fs.promises.readdir(entryPath, { recursive: true, withFileTypes: true }), []);
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort();
    const fingerprints = [];
    for (const file of files) fingerprints.push([path.relative(entryPath, file), await contentFingerprint(file)]);
    return fingerprints;
  }

  async function cliChangeMs() {
    if (!path.isAbsolute(claudeFile)) return null;
    return (await unlessMissing(fs.promises.stat(claudeFile), null))?.mtimeMs ?? 0;
  }

  async function installedPlugins() {
    const text = await unlessMissing(fs.promises.readFile(installedPluginsPath, 'utf8'), null);
    if (text === null) return [];
    return Object.entries(JSON.parse(text).plugins).map(([id, installs]) => [
      id,
      installs.map(({ projectPath, version }) => ({ projectPath, version })),
    ]);
  }

  // installed_plugins.json can be read while Claude Code is still writing it; the next check reads it whole.
  async function readTools() {
    try {
      lastTools = { cli: await cliChangeMs(), plugins: await installedPlugins() };
    } catch (error) {
      if (!lastTools || !(error instanceof SyntaxError)) throw error;
    }
    return lastTools;
  }

  // `fingerprints` holds what this check has already read, as sessions share many files.
  async function stateOf({ cwd, startFiles }, tools, fingerprints = new Map()) {
    const appliesToSession = (install) => !install.projectPath || isSameOrInside(cwd, install.projectPath);
    const plugins = tools.plugins
      .map(([id, installs]) => [id, installs.filter(appliesToSession).map((install) => install.version)])
      .filter(([, versions]) => versions.length > 0);
    for (const file of startFiles) {
      if (!fingerprints.has(file)) fingerprints.set(file, await contentFingerprint(file));
    }
    return JSON.stringify({ ...tools, plugins, startFiles: startFiles.map((file) => fingerprints.get(file)) });
  }

  async function readStart(start) {
    start.isReading = true;
    try {
      start.startFiles ??= await sessionStartFiles(start.cwd);
      start.state = await stateOf(start, await readTools());
      loggedFailures.delete(start.id);
    } catch (error) {
      logFailure(start.id, error);
    } finally {
      start.isReading = false;
    }
  }

  // If it cannot be read now, the mark stays as it is.
  async function compare(start, tools, fingerprints) {
    try {
      start.isOutdated = start.state !== (await stateOf(start, tools, fingerprints));
      loggedFailures.delete(start.id);
    } catch (error) {
      logFailure(start.id, error);
    }
  }

  async function checkStarts() {
    // Later ones have been read after what this check is going to compare with.
    const known = [...starts.values()].filter(({ isReading }) => !isReading);
    if (known.length === 0) return;
    try {
      const tools = await readTools();
      const fingerprints = new Map();
      for (const start of known) {
        if (start.state === null) await readStart(start);
        else await compare(start, tools, fingerprints);
      }
      loggedFailures.delete(null);
    } catch (error) {
      logFailure(null, error);
    }
    sendIfChanged();
  }

  const check = createSingleRun(checkStarts);
  const repeater = createRepeater({ run: check, intervalMs, onError: (error) => logFailure(null, error) });

  // To be called as soon as claude runs, so that this reads the same as claude does.
  async function noteStart({ id, cwd }) {
    const start = { id, cwd, startFiles: null, state: null, isOutdated: false, isReading: false };
    starts.set(id, start);
    await readStart(start);
  }

  function outdatedIds() {
    return runningIds().filter((id) => starts.get(id)?.isOutdated);
  }

  function sendIfChanged() {
    const ids = outdatedIds();
    if (stopping.signal.aborted || ids.join() === sentIds) return;
    sentIds = ids.join();
    emit('outdated-changed', { ids });
  }

  // To be called whenever a process has started or ended.
  function noteRunning() {
    const running = new Set(runningIds());
    [...starts.keys()].filter((id) => !running.has(id)).forEach((id) => starts.delete(id));
    sendIfChanged();
  }

  function stop() {
    repeater.stop();
    stopping.abort();
  }

  return { noteStart, noteRunning, check, outdatedIds, stop };
}

module.exports = { createStartupContext };
