const childProcess = require('child_process');
const path = require('path');
const { pluginError } = require('./error');

const hostPath = path.join(__dirname, 'host-process.js');
const MAX_ERROR_CHARS = 4000;
// What it has said last can still be on its way. Something that it has started may keep the pipes open for ever.
const LAST_OUTPUT_MS = 300;

// The message of the exception that has ended it, or the last thing it said.
function reasonIn(output) {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.findLast((line) => /^(\w*Error|Uncaught)\b.*:/.test(line)) ?? '';
}

// An exception, an endless loop or an exit in a plugin must not reach the backend, which holds all sessions.
// `onExit(reason)` is not called after `stop`.
function createPluginProcess({ dir, env, cwd, onOutput, onRefresh, onExit, fork = childProcess.fork }) {
  const pending = new Map();
  let nextId = 1;
  let errorOutput = '';
  let isOver = false;

  // Not in the folder of the plugin, which Windows could then not delete.
  const child = fork(hostPath, [dir], { cwd, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });

  function end(reason) {
    if (isOver) return;
    isOver = true;
    pending.forEach(({ reject }) => reject(pluginError(reason)));
    pending.clear();
    onExit(reason);
  }

  child.stdout.setEncoding('utf8').on('data', onOutput);
  child.stderr.setEncoding('utf8').on('data', (text) => {
    errorOutput = (errorOutput + text).slice(-MAX_ERROR_CHARS);
    onOutput(text);
  });
  child.on('error', (error) => end(`Das Plugin liess sich nicht starten: ${error.message}`));
  child.on('exit', (code) => {
    const report = () => end(reasonIn(errorOutput) || `Das Plugin hat sich beendet (Exit-Code ${code}).`);
    child.on('close', report);
    setTimeout(report, LAST_OUTPUT_MS).unref();
  });
  child.on('message', (message) => {
    if (isOver) return;
    if (message?.event === 'refresh') onRefresh();
    const asked = pending.get(message?.id);
    if (!asked) return;
    pending.delete(message.id);
    if (message.error !== undefined) asked.reject(pluginError(message.error));
    else asked.resolve(message.result);
  });

  function call(method, params, timeoutMs) {
    if (isOver) return Promise.reject(pluginError('Das Plugin läuft nicht.'));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => settle(reject)(pluginError('Das Plugin antwortet nicht.')), timeoutMs);
      const settle = (done) => (value) => {
        clearTimeout(timer);
        pending.delete(id);
        done(value);
      };
      pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      // If it has just ended, `exit` follows.
      child.send({ id, method, params }, () => {});
    });
  }

  function stop() {
    if (isOver) return;
    isOver = true;
    pending.forEach(({ reject }) => reject(pluginError('Das Plugin wurde beendet.')));
    child.kill('SIGKILL');
  }

  return { call, stop, pid: child.pid };
}

module.exports = { createPluginProcess };
