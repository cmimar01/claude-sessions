const { runFile } = require('./run-file');
const { sessionEnv } = require('./sessions');

const COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
const cliLabel = 'Claude Code';

class VersionsUnreadableError extends Error {}

function versionChanges(before, after) {
  return [...after]
    .filter(([name, version]) => before.get(name) !== version)
    .map(([name, version]) => `${name}: ${before.get(name) ?? 'neu'} → ${version}`);
}

// Updates Claude Code and its plugins, one command after the other.
function createToolsUpdate({
  claude,
  env,
  homeDir,
  emit,
  startupContext,
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
}) {
  let running = null;
  // Nobody can end the backend meanwhile. The check of the sessions afterwards does not count: it has no time limit.
  let areCommandsRunning = false;
  let progress = null;
  let isStopped = false;

  async function runClaude(args) {
    if (isStopped) throw new Error('Das Backend wird beendet.');
    try {
      const options = {
        cwd: homeDir,
        env: sessionEnv(env),
        timeout: commandTimeoutMs,
        // On Linux a program can ignore the default signal and would then run for ever.
        killSignal: 'SIGKILL',
        windowsHide: true,
      };
      const { stdout } = await runFile(claude.file, [...claude.args, ...args], options);
      return { ok: true, output: stdout.trim() };
    } catch (error) {
      const isCommandFailure = 'code' in error;
      if (!isCommandFailure) throw error;
      const isTimeout = error.killed && error.signal === 'SIGKILL';
      if (isTimeout) return { ok: false, output: 'Dauerte zu lange und wurde abgebrochen.' };
      return { ok: false, output: (error.stderr || error.message).trim() };
    }
  }

  async function installedVersions() {
    const [cli, plugins] = await Promise.all([runClaude(['--version']), runClaude(['plugin', 'list', '--json'])]);
    if (!cli.ok) throw new VersionsUnreadableError(`claude --version: ${cli.output}`);
    if (!plugins.ok) throw new VersionsUnreadableError(`claude plugin list: ${plugins.output}`);
    const pluginVersions = JSON.parse(plugins.output).map((plugin) => [plugin.id, plugin.version]);
    return new Map([[cliLabel, cli.output.split(' ')[0]], ...pluginVersions]);
  }

  async function marketplacePluginIds(names) {
    const marketplaces = await runClaude(['plugin', 'marketplace', 'list', '--json']);
    if (!marketplaces.ok) throw new VersionsUnreadableError(`claude plugin marketplace list: ${marketplaces.output}`);
    const marketplaceNames = new Set(JSON.parse(marketplaces.output).map((marketplace) => marketplace.name));
    return names.filter((name) => marketplaceNames.has(name.split('@').pop()));
  }

  async function updateTools() {
    const before = await installedVersions();
    const pluginIds = await marketplacePluginIds([...before.keys()]);
    const steps = [
      [cliLabel, ['update']],
      ['Marketplaces', ['plugin', 'marketplace', 'update']],
      ...pluginIds.map((pluginId) => [pluginId, ['plugin', 'update', pluginId]]),
    ];
    const failures = [];
    for (const [index, [label, args]] of steps.entries()) {
      progress = `${index + 1}/${steps.length} ${label}`;
      sendProgress();
      const result = await runClaude(args);
      if (!result.ok) failures.push(`${label}: ${result.output}`);
    }
    const changes = versionChanges(before, await installedVersions());
    progress = null;
    areCommandsRunning = false;
    await startupContext.check();
    return { changes, failures, outdatedCount: startupContext.outdatedIds().length };
  }

  async function updateReportingUnreadableVersions() {
    try {
      return await updateTools();
    } catch (error) {
      if (!(error instanceof VersionsUnreadableError)) throw error;
      return { error: `Versionen nicht lesbar: ${error.message}` };
    }
  }

  // The result also goes out as an event, for a UI that has connected during the update.
  async function updateReportingEnd() {
    let result;
    try {
      result = await updateReportingUnreadableVersions();
      return result;
    } catch (error) {
      result = { error: error.message };
      throw error;
    } finally {
      areCommandsRunning = false;
      running = null;
      progress = null;
      emit('update-tools-ended', { result });
    }
  }

  // An update goes on when its UI leaves. Another one that asks meanwhile gets the result of the same update.
  function update() {
    if (!running) {
      areCommandsRunning = true;
      running = updateReportingEnd();
    }
    return running;
  }

  // For a UI that connects during an update.
  function sendProgress() {
    if (progress) emit('update-tools-progress', { text: progress });
  }

  // For good: no command starts any more. One that is running must be waited for first. On Windows it would end
  // together with the backend and could leave a broken installation behind.
  function stop() {
    isStopped = true;
  }

  return { update, sendProgress, isRunning: () => areCommandsRunning, stop };
}

module.exports = { createToolsUpdate };
