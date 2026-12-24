const childProcess = require('child_process');
const path = require('path');
const fs = require('fs');
const { findInstalledApp } = require('./installed');
const { describeError } = require('./log');

const programName = process.platform === 'win32' ? 'claude-sessions-tray.exe' : 'claude-sessions-tray';
const platformFolder = process.platform === 'win32' ? 'win' : process.platform;

// In the installed app next to its Node.js, from the source where scripts/build-tray.js puts it.
function trayPath(app = findInstalledApp()) {
  const file = app
    ? path.join(path.dirname(app.nodePath), '..', 'tray', programName)
    : path.join(__dirname, '..', 'build', 'tray', `${platformFolder}-${process.arch}`, programName);
  return fs.existsSync(file) ? file : null;
}

// The icon in the tray that shows that the backend runs. It connects by itself and ends with the connection.
// Over SSH without a display there is nowhere to show it.
function startTray({ address, token, env, log, file = trayPath(), platform = process.platform, spawn = childProcess.spawn }) {
  const hasDisplay = platform === 'win32' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
  if (!file || !hasDisplay) return;
  const logFailure = (reason) => log(`Tray-Icon fehlgeschlagen: ${reason}`);
  const trayEnv = { ...env, CLAUDE_SESSIONS_TRAY_ADDRESS: address, CLAUDE_SESSIONS_TRAY_TOKEN: token };
  try {
    const child = spawn(file, [], { env: trayEnv, stdio: 'ignore', windowsHide: true });
    child.on('error', (error) => logFailure(describeError(error)));
    child.on('exit', (code) => {
      if (code) logFailure(`Exit-Code ${code}`);
    });
  } catch (error) {
    logFailure(describeError(error));
  }
}

module.exports = { startTray };
