const os = require('os');
const { connect } = require('../client/connection');
const messages = require('../client/messages');
const { createSessionClient } = require('../client/session-client');
const { version } = require('../package.json');
const { createTerminal } = require('./terminal');

const NO_TERMINAL = 'Die Terminal-Oberfläche von Claude Sessions läuft nur in einem Terminal.';
const CRASHED = 'Die Terminal-Oberfläche hat sich wegen eines Fehlers beendet. Die Sessions laufen weiter.';
const TAKEN_OVER = 'Eine andere Oberfläche von Claude Sessions hat übernommen. Die Sessions laufen weiter.';
const LEAVE_HINT = 'Q oder Strg+C schliesst diese Oberfläche. Die Sessions laufen weiter.';
const RESUME_HINT = 'Sie lassen sich fortsetzen.';

// Not 1: that is what a process that was killed ends with on Windows, see start.js.
const CRASH_EXIT_CODE = 70;
const PARENT_CHECK_MS = 500;
const signalExitCode = (signal) => 128 + os.constants.signals[signal];

function start() {
  let connection = { status: 'connecting', wasLost: false };
  let question = null;

  const client = createSessionClient({
    connect: () => connect({ kind: 'tui' }),
    confirmTakeOver: (kind) => ask(messages.otherUiQuestion(kind)),
    onEvent: handleClientEvent,
  });
  const terminal = createTerminal({ input: process.stdin, output: process.stdout, onInput: handleInput, onResize: draw });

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

  function handleClientEvent(event, params) {
    if (event === 'connection-changed') {
      connection = params;
      if (params.status === 'declined') leave(0);
      if (params.status === 'taken-over') leave(0, TAKEN_OVER);
    }
    draw();
  }

  function ask(asked) {
    return new Promise((resolve) => {
      const answer = (isYes) => {
        question = null;
        draw();
        resolve(isYes);
      };
      question = { ...asked, answer };
      draw();
    });
  }

  function handleInput(event) {
    const pressed = event.type === 'text' ? event.text.toLowerCase() : null;
    if (event.name === 'c' && event.ctrl) leave(0);
    else if (question) {
      if (pressed === 'j') question.answer(true);
      if (pressed === 'n' || event.name === 'escape') question.answer(false);
    } else if (pressed === 'q') leave(0);
  }

  function content() {
    if (question) return [question.message, '', `J ${question.confirm}   N ${question.cancel}`];
    const { sessions } = client.state.store;
    const notice = messages.backendNotice(connection, client.state.running.length, RESUME_HINT);
    return [...(notice ? [notice.title, notice.detail, ''] : []), `${sessions.length} Session(s)`, '', LEAVE_HINT];
  }

  function draw() {
    const lines = [`Claude Sessions ${version}`, '', ...content()];
    terminal.write(`\x1b[?25l\x1b[2J${lines.map((line, y) => `\x1b[${y + 1};1H${line}`).join('')}`);
  }

  terminal.setTitle('Claude Sessions');
  draw();
  void client.start();
}

if (process.stdin.isTTY && process.stdout.isTTY) start();
else {
  process.stderr.write(`${NO_TERMINAL}\n`);
  process.exitCode = 1;
}
