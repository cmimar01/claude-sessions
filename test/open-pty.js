const pty = require('node-pty');
const { isAlive } = require('../backend/processes');
const { untilGone } = require('./own-processes');
const { openTerminal, terminalState, writeTo } = require('./terminal-state');

const isWindows = process.platform === 'win32';

// A real pseudo terminal with a headless one showing it. `isOwnConsole` takes the console that comes with node-pty, as
// Windows Terminal brings its own one too. Otherwise it is the one of Windows.
function openPty({ cleanUp }, args, { file = process.execPath, env = process.env, isOwnConsole = true } = {}) {
  const size = { cols: 100, rows: 30 };
  const proc = pty.spawn(file, args, { ...size, name: 'xterm-256color', env, useConptyDll: isOwnConsole });
  const term = openTerminal(size);
  const modes = new Set([25]);
  const titles = [];
  let written = Promise.resolve();
  let output = '';
  // Also the modes that this terminal does not know itself.
  for (const [final, change] of [['h', 'add'], ['l', 'delete']]) {
    term.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
      params.forEach((mode) => modes[change](mode));
      return false;
    });
  }
  term.onTitleChange((title) => titles.push(title));
  term.onData((data) => proc.write(data));
  proc.onData((data) => {
    output += data;
    written = writeTo(term, data);
  });
  const seenAt = Date.now();
  let hasExited = false;
  proc.onExit(() => (hasExited = true));
  let hasEnded = false;
  // Its helper would write an error to the output of the test, see backend/terminal.js.
  if (isWindows) proc._agent._getConsoleProcessList = async () => [];
  async function end() {
    if (hasEnded) return;
    // After its end the number can already belong to another program.
    if (!hasExited && isAlive(proc.pid)) process.kill(proc.pid, 'SIGKILL');
    await untilGone([{ pid: proc.pid, seenAt }]);
    if (isWindows) closeWindow();
  }
  cleanUp(end);

  function screen() {
    const { active } = term.buffer;
    return Array.from({ length: active.length }, (_, y) => active.getLine(y).translateToString(true)).join('\n');
  }

  // Everything that a program can leave behind, but not what is written there.
  async function state() {
    await written;
    const { type, style, options, isCursorHidden, mouse, modes: known, charset } = terminalState(term);
    return { type, style, options, isCursorHidden, mouse, known, charset, modes: [...modes].sort((a, b) => a - b) };
  }

  // node-pty keeps the thread that reads from its own console if nothing more comes from there.
  function closeWindow() {
    hasEnded = true;
    proc.kill();
    if (isWindows) proc._agent._conoutSocketWorker.dispose();
  }

  return { proc, end, closeWindow, screen, state, title: () => titles.at(-1), output: () => output };
}

module.exports = { openPty };
