const { spawn } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const READY_TIMEOUT_MS = 30000;
const isWindows = process.platform === 'win32';
const releasePage = 'https://github.com/cmimar01/claude-sessions/releases/latest';
const waitingScript = path.join(__dirname, 'install-process.js');

function notReplaceable(reason) {
  const message = `Das AppImage lässt sich nicht ersetzen (${reason}). Die neue Version liegt unter ${releasePage}`;
  return Object.assign(new Error(message), { code: 'not-replaceable' });
}

// Writes the new version beside the old one. `commit` replaces it in one step, `cancel` leaves everything as it was.
// The path stays, also if an older version is part of the name: menu entries lead there.
async function stageAppImage(file, appImage) {
  if (!appImage) throw notReplaceable('die App läuft nicht als AppImage');
  let beside;
  const cancel = () => fs.promises.rm(beside, { force: true }).catch(() => {});
  try {
    const target = await fs.promises.realpath(appImage);
    beside = `${target}.new`;
    await fs.promises.copyFile(file, beside);
    await fs.promises.chmod(beside, (await fs.promises.stat(target)).mode);
    const handle = await fs.promises.open(beside, 'r+');
    await handle.sync().finally(() => handle.close());
    // Without a pause, so that nothing can start between the last check and this.
    const commit = () => {
      try {
        fs.renameSync(beside, target);
      } catch (error) {
        throw notReplaceable(error.code);
      }
    };
    return { commit, cancel };
  } catch (error) {
    if (beside) await cancel();
    throw notReplaceable(error.code ?? error.message);
  }
}

// Before the download, so that nobody waits for a file that cannot be used.
async function checkReplaceable(appImage) {
  if (isWindows) return;
  if (!appImage) throw notReplaceable('die App läuft nicht als AppImage');
  try {
    await fs.promises.access(path.dirname(await fs.promises.realpath(appImage)), fs.constants.W_OK);
  } catch (error) {
    throw notReplaceable(error.code);
  }
}

// What starts once everything has gone, and what instead if that fails. Null if there is nothing to start.
function installCommand({ app, file, restart }) {
  if (!isWindows) return { command: restart ? { file: app.appImage, args: [] } : null, fallback: null };
  return {
    // Its window shows the progress, but without /S it also opens the app at the end, whatever else it is told.
    command: { file, args: ['--updated', restart ? '--force-run' : '/S'] },
    fallback: restart ? { file: app.programPath, args: [] } : null,
  };
}

// Starts the process that waits for the end of this one and of `pids`. It runs with a copy of Node.js, since the
// installer replaces the one of the app. Resolves once it waits: whatever could prevent that shows before anything ends.
async function startWaiting({ updatesDir, dataDir, pids, ...plan }) {
  await fs.promises.mkdir(updatesDir, { recursive: true, mode: 0o700 });
  const nodeCopy = path.join(updatesDir, isWindows ? 'node.exe' : 'node');
  await fs.promises.copyFile(process.execPath, nodeCopy);
  const all = JSON.stringify({ dataDir, updatesDir, pids: [process.pid, ...pids], ...plan });
  const child = spawn(nodeCopy, [waitingScript, all], {
    detached: true,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    cwd: os.homedir(),
  });
  child.stdin.on('error', () => {});
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const cancel = async () => {
    child.kill('SIGKILL');
    await exited;
  };
  try {
    // Rejects with the event `error`.
    await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(READY_TIMEOUT_MS) }),
      once(child, 'exit').then(([code]) => Promise.reject(new Error(`Exit-Code ${code}`))),
    ]);
  } catch (error) {
    child.kill('SIGKILL');
    throw new Error(`Die Installation liess sich nicht starten: ${error.message}`);
  }
  return { cancel };
}

// Everything that can be done while the sessions still run, without a change to the app. `commit` comes after the last
// check, the rest happens by itself with the end of this process, unless `cancel` is called before.
async function prepareInstall({ app, file, version, updatesDir, dataDir, pids, restart, ...own }) {
  const isOwnCommand = Boolean(own.command);
  const staged = !isWindows && !isOwnCommand ? await stageAppImage(file, app.appImage) : null;
  const { command, fallback } = isOwnCommand ? own : installCommand({ app, file, restart });
  try {
    const { waitMs } = own;
    const waiting = command && (await startWaiting({ updatesDir, dataDir, pids, version, command, fallback, waitMs }));
    return {
      commit: () => staged?.commit(),
      cancel: async () => {
        await waiting?.cancel();
        await staged?.cancel();
      },
    };
  } catch (error) {
    await staged?.cancel();
    throw error;
  }
}

module.exports = { checkReplaceable, installCommand, prepareInstall, releasePage, stageAppImage };
