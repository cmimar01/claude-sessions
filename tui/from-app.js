const { spawnSync } = require('child_process');
const os = require('os');
const path = require('path');
const { envWithoutMount } = require('../backend/installed');
const { ownNode } = require('../client/runtime');

const startPath = path.join(__dirname, 'start.js');

// Runs the terminal UI from the program of the window and returns its exit code. Waits for it, as the mount of an
// AppImage lasts only as long as the program that was started.
function runTui(args) {
  const { status, signal, error } = spawnSync(ownNode(), [startPath, ...args], {
    stdio: 'inherit',
    env: envWithoutMount(process.env),
    windowsHide: true,
  });
  if (error) {
    process.stderr.write(`Die Terminal-Oberfläche liess sich nicht starten: ${error.message}\n`);
    return 1;
  }
  return status ?? 128 + os.constants.signals[signal];
}

module.exports = { runTui };
