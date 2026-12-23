const { describeError } = require('./log');
const { runFile } = require('./run-file');
const { sessionEnv } = require('./sessions');

const COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
const cliLabel = 'Claude Code';

class VersionsUnreadableError extends Error {}

function versionChanges(before, after) {
  const changed = [...after]
    .filter(([name, version]) => before.get(name) !== version)
    .map(([name, version]) => `${name}: ${before.get(name) ?? 'neu'} → ${version}`);
  const removed = [...before]
    .filter(([name]) => !after.has(name))
    .map(([name, version]) => `${name}: ${version} → entfernt`);
  return [...changed, ...removed];
}

// Updates Claude Code and its plugins, one command after the other.
function createToolsUpdate({
  claude,
  env,
  homeDir,
  emit,
  startupContext,
  log = () => {},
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

  async function installedTools() {
    const [cli, plugins] = await Promise.all([runClaude(['--version']), runClaude(['plugin', 'list', '--json'])]);
    if (!cli.ok) throw new VersionsUnreadableError(`claude --version: ${cli.output}`);
    if (!plugins.ok) throw new VersionsUnreadableError(`claude plugin list: ${plugins.output}`);
    const installedPlugins = JSON.parse(plugins.output);
    const pluginVersions = installedPlugins.map((plugin) => [plugin.id, plugin.version]);
    const orphaned = installedPlugins.filter((plugin) =>
      plugin.errorDetails?.some((detail) => detail.type === 'plugin-not-found'),
    );
    return { versions: new Map([[cliLabel, cli.output.split(' ')[0]], ...pluginVersions]), orphaned };
  }

  async function marketplacePluginIds(names) {
    const marketplaces = await runClaude(['plugin', 'marketplace', 'list', '--json']);
    if (!marketplaces.ok) throw new VersionsUnreadableError(`claude plugin marketplace list: ${marketplaces.output}`);
    const marketplaceNames = new Set(JSON.parse(marketplaces.output).map((marketplace) => marketplace.name));
    return names.filter((name) => marketplaceNames.has(name.split('@').pop()));
  }

  // Removes plugins that their marketplace no longer lists, known only after the marketplaces are fresh.
  async function updateTools() {
    const { versions: before } = await installedTools();
    const pluginIds = await marketplacePluginIds([...before.keys()]);
    const stepCount = 2 + pluginIds.length;
    const failures = [];
    let stepNumber = 0;
    async function runStep(label, args) {
      stepNumber++;
      progress = `${stepNumber}/${stepCount} ${label}`;
      sendProgress();
      const result = await runClaude(args);
      if (!result.ok) failures.push(`${label}: ${result.output}`);
    }
    await runStep(cliLabel, ['update']);
    await runStep('Marketplaces', ['plugin', 'marketplace', 'update']);
    const { orphaned } = await installedTools();
    for (const pluginId of pluginIds) {
      const orphan = orphaned.find((plugin) => plugin.id === pluginId);
      const args = orphan ? ['plugin', 'uninstall', '--scope', orphan.scope, pluginId] : ['plugin', 'update', pluginId];
      await runStep(pluginId, args);
    }
    const changes = versionChanges(before, (await installedTools()).versions);
    progress = null;
    areCommandsRunning = false;
    await startupContext.check();
    return { changes, failures, outdatedCount: startupContext.outdatedIds().length };
  }

  function failureResult(error) {
    if (error instanceof VersionsUnreadableError) return { error: `Versionen nicht lesbar: ${error.message}` };
    log(`Aktualisierung fehlgeschlagen: ${describeError(error)}`);
    return { error: error.message };
  }

  // Never rejects: the result also goes out as an event, for a UI that has connected during the update, and a failed
  // call would show the same error a second time.
  async function updateReportingEnd() {
    const result = await updateTools().catch(failureResult);
    areCommandsRunning = false;
    running = null;
    progress = null;
    emit('update-tools-ended', { result });
    return result;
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
