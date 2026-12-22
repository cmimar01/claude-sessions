// A process of its own that starts the installer once the backend and the UI have gone, see `startWaiting` in
// installer.js. By then the files of the app may be about to be replaced, so everything is loaded before that.
const { spawn } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');
const { createLog, describeError } = require('./log');
const { isAlive } = require('./processes');

const WAIT_MS = 60000;
const CHECK_MS = 50;
const isWindows = process.platform === 'win32';

// Resolves to whether all have gone. Windows can give a number away again, but hardly between two looks.
async function haveGone(pids, waitMs) {
  const deadline = Date.now() + waitMs;
  let left = pids;
  while ((left = left.filter(isAlive)).length) {
    if (Date.now() > deadline) return false;
    await delay(CHECK_MS);
  }
  return true;
}

async function run({ file, args }) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  await once(child, 'spawn');
  return child;
}

async function install({ dataDir, updatesDir, version, pids, waitMs = WAIT_MS, command, fallback }) {
  const log = createLog(dataDir);
  // The next backend tells the user, see `readFailure` in app-update.js.
  function reportFailure(reason) {
    log(`Installation des Updates fehlgeschlagen: ${reason}`);
    try {
      fs.writeFileSync(path.join(updatesDir, 'failed.json'), JSON.stringify({ version, reason }));
    } catch (error) {
      log(`Der Grund lässt sich nicht speichern: ${describeError(error)}`);
    }
  }

  if (!(await haveGone(pids, waitMs))) {
    reportFailure('Die App hat sich nicht beendet.');
    return;
  }
  try {
    const child = await run(command);
    // On Linux this is the new version of the app itself.
    if (!isWindows && !fallback) return;
    const [code] = await once(child, 'exit');
    if (code === 0) return;
    reportFailure(`Der Installer hat abgebrochen (Exit-Code ${code}).`);
  } catch (error) {
    reportFailure(`${describeError(error)}.`);
  }
  if (fallback) await run(fallback);
}

const plan = JSON.parse(process.argv[2]);
// The other end belongs to the backend alone: it closes when that ends, however that happens.
process.stdin.resume();
process.stdin.on('close', () => install(plan).then(() => process.exit(0), () => process.exit(1)));
process.stdout.on('error', () => {});
process.stdout.write('ready\n');
