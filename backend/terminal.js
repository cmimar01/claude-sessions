const childProcess = require('child_process');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');
const pty = require('node-pty');
const { describeError } = require('./log');
const { isAlive } = require('./processes');

const LIST_TIMEOUT_MS = 5000;
// Windows ends what is attached to a closed console after 5 s at the latest.
const CONSOLE_END_MS = 6000;
const END_CHECK_MS = 50;
const listHelperPath = path.join(path.dirname(require.resolve('node-pty')), 'conpty_console_list_agent.js');
const isWindows = process.platform === 'win32';

// The processes attached to the console of `pid`. The helper of node-pty fails if that console is already gone. Then
// only `pid` itself is left to be killed, but not once it has ended: another program may have its number by then.
function consoleProcesses(pid, { hasExited, log, listTimeoutMs }) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(hasExited() ? [] : [pid]), listTimeoutMs);
    timer.unref();
    const logFailure = (error) => log(`Prozesse der Konsole nicht lesbar: ${describeError(error)}`);
    try {
      // The backend has no console of its own, without `windowsHide` Windows would open a window for the helper.
      const options = { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true };
      const helper = childProcess.fork(listHelperPath, [String(pid)], options);
      helper.on('error', logFailure);
      helper.on('message', ({ consoleProcessList }) => {
        clearTimeout(timer);
        resolve(consoleProcessList);
      });
    } catch (error) {
      logFailure(error);
    }
  });
}

async function untilGone(pids) {
  const deadline = Date.now() + CONSOLE_END_MS;
  while (pids.some(isAlive) && Date.now() < deadline) await delay(END_CHECK_MS);
}

// node-pty does much of its work in callbacks of its own, where nobody can catch an error: it would end the backend and
// with it all sessions. There is no public way in, hence its private fields and the exact version in package.json.
function guardWindowsTerminal(proc, { log, listTimeoutMs, isAdmin }) {
  const agent = proc._agent;
  // node-pty learns of the end up to a second before it reports it.
  const hasExited = () => agent.exitCode !== undefined;
  let isClosed = false;

  // Input that is still pending when the console is closed fails, which is expected.
  agent.inSocket.on('error', (error) => {
    if (!isClosed && !hasExited()) log(`Eingabe ins Terminal abgebrochen: ${describeError(error)}`);
  });
  agent._conoutSocketWorker._worker.on('error', (error) => log(`Terminalausgabe abgebrochen: ${describeError(error)}`));

  // Until the first output node-pty puts off resize and kill and then runs them in the callback of its socket.
  const resize = agent.resize.bind(agent);
  agent.resize = (cols, rows) => {
    try {
      resize(cols, rows);
    } catch {
      // The process has just ended, which is reported a moment later.
    }
  };

  const kill = agent.kill.bind(agent);
  const close = () => {
    try {
      kill();
    } catch (error) {
      log(`Terminal nicht geschlossen: ${describeError(error)}`);
    }
  };
  // The backend may not end a process with administrator rights. That one only ends with its console, later than the
  // sudo that node-pty reports. Its number has to be read before the console is gone.
  async function closeAsAdmin() {
    const pids = await consoleProcesses(agent.innerPid, { hasExited, log, listTimeoutMs });
    close();
    const isListed = pids.some((pid) => pid !== agent.innerPid);
    await (isListed ? untilGone(pids) : delay(CONSOLE_END_MS));
  }
  agent.kill = () => {
    if (isClosed) return;
    isClosed = true;
    if (isAdmin && !hasExited()) proc.adminEnded = closeAsAdmin();
    else close();
  };

  agent._getConsoleProcessList = () =>
    hasExited() ? Promise.resolve([]) : consoleProcesses(agent.innerPid, { hasExited, log, listTimeoutMs });

  // After a kill node-pty soon stops reading and reports that as the exit, even if the process still runs. It would
  // then never be ended, and its session could be started a second time. So the report waits for the process.
  const emit = proc.emit.bind(proc);
  const noteEnd = agent._$onProcessExit.bind(agent);
  let isExitDue = false;
  proc.emit = (event, ...args) => {
    if (event !== 'exit' || hasExited()) return emit(event, ...args);
    isExitDue = true;
    return false;
  };
  agent._$onProcessExit = (exitCode) => {
    noteEnd(exitCode);
    if (isExitDue) emit('exit', exitCode);
  };

  // Without this node-pty keeps a thread and a conhost.exe for every process that ended by itself.
  proc.onExit(() => proc.kill());
}

// node-pty goes on writing pending input to the number of the file handle after it was closed. That number may by then
// belong to the terminal of another session or to a file.
function guardLinuxTerminal(proc) {
  const dropInput = () => {
    proc._writeStream.dispose();
    proc._writeStream._writeQueue.length = 0;
  };
  const kill = proc.kill.bind(proc);
  proc.kill = () => {
    dropInput();
    kill();
  };
  proc.on('error', (error) => {
    if (error.code !== 'EAGAIN') dropInput();
  });
  proc.on('close', dropInput);
}

// With `isAdmin` the file is sudo. After a kill `adminEnded` resolves once what it has started is gone too.
function spawnTerminal(file, args, { cwd, cols, rows, env, log, isAdmin = false, listTimeoutMs = LIST_TIMEOUT_MS }) {
  const proc = pty.spawn(file, args, { name: 'xterm-256color', cwd, cols, rows, env });
  // With a listener besides its own node-pty does not throw. Linux reports the regular end as EIO.
  proc.on('error', (error) => {
    if (!['EIO', 'EAGAIN'].includes(error.code)) log(`Fehler am Terminal: ${describeError(error)}`);
  });
  if (isWindows) guardWindowsTerminal(proc, { log, listTimeoutMs, isAdmin });
  else guardLinuxTerminal(proc);
  return proc;
}

module.exports = { spawnTerminal };
