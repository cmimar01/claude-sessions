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

// The same path as before, also if an older version is part of the name: menu entries lead there.
async function replaceAppImage(file, appImage) {
  if (!appImage) throw notReplaceable('die App läuft nicht als AppImage');
  let beside;
  try {
    const target = await fs.promises.realpath(appImage);
    beside = `${target}.new`;
    await fs.promises.copyFile(file, beside);
    await fs.promises.chmod(beside, (await fs.promises.stat(target)).mode);
    const handle = await fs.promises.open(beside, 'r+');
    await handle.sync().finally(() => handle.close());
    await fs.promises.rename(beside, target);
  } catch (error) {
    if (beside) await fs.promises.rm(beside, { force: true }).catch(() => {});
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
    command: { file, args: ['--updated', '/S', ...(restart ? ['--force-run'] : [])] },
    fallback: restart ? { file: app.programPath, args: [] } : null,
  };
}

// Starts the process that waits for the end of this one and of `pids`. It runs with a copy of Node.js, since the
// installer replaces the one of the app. Resolves once it waits: whatever could prevent that shows before anything ends.
async function startWaiting({ updatesDir, dataDir, pids, command, fallback }) {
  await fs.promises.mkdir(updatesDir, { recursive: true, mode: 0o700 });
  const nodeCopy = path.join(updatesDir, isWindows ? 'node.exe' : 'node');
  await fs.promises.copyFile(process.execPath, nodeCopy);
  const plan = JSON.stringify({ dataDir, pids: [process.pid, ...pids], command, fallback });
  const child = spawn(nodeCopy, [waitingScript, plan], {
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

// Everything that can be done while the sessions still run. The rest happens by itself with the end of this process,
// unless `cancel` is called before.
async function prepareInstall({ app, file, updatesDir, dataDir, pids, restart, ...own }) {
  const isOwnCommand = Boolean(own.command);
  if (!isWindows && !isOwnCommand) await replaceAppImage(file, app.appImage);
  const { command, fallback } = isOwnCommand ? own : installCommand({ app, file, restart });
  if (!command) return { cancel: async () => {} };
  return startWaiting({ updatesDir, dataDir, pids, command, fallback });
}

module.exports = { checkReplaceable, installCommand, prepareInstall, replaceAppImage };
