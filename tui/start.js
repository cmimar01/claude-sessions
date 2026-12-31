// The command `claude-sessions`. Runs the terminal UI and gives the terminal back if it has been killed or has crashed,
// which it cannot do itself. The shell goes on only after this process, so nothing gets in between.
const { spawn, spawnSync } = require('child_process');
const os = require('os');
const path = require('path');
const { answerTo, isForBackground } = require('./arguments');
const { connect } = require('../client/connection');
const { resetSequence } = require('./terminal');

const uiPath = path.join(__dirname, 'index.js');
// The UI itself never ends with these: Windows gives 1 to a killed process, Node.js 134 to one without memory.
const killedCodes = new Set([1, 134]);
const NATIVE_CRASH = 0xc0000000;

function endInputMode() {
  if (process.platform !== 'win32') {
    spawnSync('stty', ['sane'], { stdio: 'inherit' });
    return;
  }
  // The mode is not off for this process, so it has to be on first.
  process.stdin.setRawMode(true);
  process.stdin.setRawMode(false);
}

function start() {
  const reset = resetSequence();
  const ui = spawn(process.execPath, [uiPath, ...process.argv.slice(2)], { stdio: 'inherit' });
  // The terminal sends these to the UI too, and it needs time to give the terminal back.
  ['SIGINT', 'SIGHUP', 'SIGBREAK'].forEach((signal) => process.on(signal, () => {}));
  // Others send them to this process alone. On Windows nobody can, and there passing on SIGHUP would throw.
  if (process.platform !== 'win32') {
    ['SIGTERM', 'SIGHUP'].forEach((signal) => process.on(signal, () => ui.kill(signal)));
  }
  ui.on('exit', (code, signal) => {
    if (signal || killedCodes.has(code) || code >= NATIVE_CRASH) {
      process.stdout.write(reset);
      endInputMode();
    }
    process.exit(code ?? 128 + os.constants.signals[signal]);
  });
}

// Whoever needs the backend connects next, otherwise it soon ends by itself.
async function startBackend() {
  try {
    (await connect({ kind: 'program' })).close();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

const args = process.argv.slice(2);
const answer = answerTo(args);
if (answer) {
  (answer.exitCode ? process.stderr : process.stdout).write(`${answer.text}\n`);
  process.exitCode = answer.exitCode;
} else if (isForBackground(args)) startBackend();
else if (process.stdin.isTTY && process.stdout.isTTY) start();
else require('./index');
