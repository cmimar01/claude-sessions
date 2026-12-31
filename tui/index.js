const os = require('os');
const { connect, endBackend } = require('../client/connection');
const { createSessionClient } = require('../client/session-client');
const { sessionIn } = require('./arguments');
const { drawCockpit } = require('./cockpit');
const { createController } = require('./controller');
const { createDesktopShell } = require('./desktop-shell');
const { createGrid, diff } = require('./grid');
const { createTerminal, defaultKeyMode } = require('./terminal');
const { version } = require('../package.json');

const NO_TERMINAL = 'Die Terminal-Oberfläche von Claude Sessions läuft nur in einem Terminal.';
// Such a Git Bash gives programs of Windows no terminal, only pipes.
const NO_PSEUDO_CONSOLE =
  'Fehlt Git Bash die Unterstützung für Pseudokonsolen, hilft «MSYS=enable_pcon claude-sessions» oder «winpty claude-sessions.cmd».';
const CRASHED = 'Die Terminal-Oberfläche hat sich wegen eines Fehlers beendet. Die Sessions laufen weiter.';

// Not 1: that is what a process that was killed ends with on Windows, see start.js.
const CRASH_EXIT_CODE = 70;
const PARENT_CHECK_MS = 500;
const DRAW_INTERVAL_MS = 16;
// The ages in the list are in minutes.
const AGE_INTERVAL_MS = 30000;
const BELL = '\x07';
// These terminals tell which key is held, so that two quick presses can both count.
const KNOWN_REPEAT_MS = 300;
const signalExitCode = (signal) => 128 + os.constants.signals[signal];

function start() {
  // What the terminal shows, null if that is not known.
  let shown = null;
  let shownTitle = null;
  let drawTimer = null;
  let nextDrawAt = 0;

  const client = createSessionClient({
    version,
    connect: () => connect({ kind: 'tui' }),
    endBackend,
    confirmTakeOver: (kind) => controller.confirmTakeOver(kind),
    confirmReplace: (answer) => controller.confirmReplace(answer),
    onEvent: (...event) => controller.handleEvent(...event),
  });
  const terminal = createTerminal({
    input: process.stdin,
    output: process.stdout,
    onInput: (event) => controller.handleInput(event),
    onResize: () => {
      shown = null;
      controller.handleResize();
    },
  });
  const controller = createController({
    client,
    size: terminal.size,
    onChange: requestDraw,
    startSession: sessionIn(process.argv.slice(2)),
    onBell: () => terminal.write(BELL),
    leave,
    shell: createDesktopShell({ say: (text) => controller.say(text) }),
    copy: terminal.copy,
    ...(defaultKeyMode() === 'win32' && { repeatMs: KNOWN_REPEAT_MS }),
  });

  // Every way out leads through here, except being killed, see start.js. The text is for the user.
  function leave(exitCode, text = '') {
    terminal.close();
    if (text) process.stderr.write(`${text}\n`);
    process.exit(exitCode);
  }

  const leaveClosedTerminal = () => leave(signalExitCode('SIGHUP'));

  // Also gets the rejections that nobody handles.
  process.on('uncaughtException', (error) => leave(CRASH_EXIT_CODE, `${CRASHED}\n${error?.stack ?? error}`));
  ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].forEach((signal) =>
    process.on(signal, () => leave(signalExitCode(signal))),
  );
  // A terminal that closes does not always send a signal.
  ['end', 'error', 'close'].forEach((event) => process.stdin.on(event, leaveClosedTerminal));
  process.stdout.on('error', leaveClosedTerminal);
  // On Linux this process outlives start.js. It would go on beside the shell, which has the terminal again.
  const { ppid } = process;
  setInterval(() => process.ppid !== ppid && leaveClosedTerminal(), PARENT_CHECK_MS);

  // Everything that happens within the interval becomes one drawing.
  function requestDraw() {
    drawTimer ??= setTimeout(draw, Math.max(0, nextDrawAt - performance.now()));
  }

  function draw() {
    drawTimer = null;
    const startedAt = performance.now();
    const { cols, rows } = terminal.size();
    const grid = createGrid(cols, rows);
    drawCockpit(grid, controller.model());
    const output = diff(shown, grid);
    if (output) terminal.write(output);
    shown = grid;
    showTitle(controller.title());
    terminal.trackMovement(controller.wantsMovement());
    // Also if a terminal takes long for it, at least half of the time is left for the keys and the output.
    const endedAt = performance.now();
    nextDrawAt = Math.max(startedAt + DRAW_INTERVAL_MS, endedAt + (endedAt - startedAt));
  }

  function showTitle(title) {
    if (title === shownTitle) return;
    shownTitle = title;
    terminal.setTitle(title);
  }

  draw();
  setInterval(requestDraw, AGE_INTERVAL_MS);
  void client.start();
}

if (process.stdin.isTTY && process.stdout.isTTY) start();
else {
  process.stderr.write(`${NO_TERMINAL}\n${process.env.MSYSTEM ? `${NO_PSEUDO_CONSOLE}\n` : ''}`);
  process.exitCode = 1;
}
