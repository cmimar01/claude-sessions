const fs = require('node:fs');
const path = require('node:path');

const failingClaudeDir = path.join(__dirname, 'fixtures', 'no-claude');

// Should the fake one be missing, no real claude may start. On Linux it can be in /usr/bin, which curl needs too.
function pathWithoutClaude() {
  const dirs = process.env.PATH.split(path.delimiter).filter(Boolean);
  if (process.platform !== 'win32') return [failingClaudeDir, ...dirs].join(path.delimiter);
  const hasClaude = (dir) => ['claude.exe', 'claude.cmd', 'claude'].some((name) => fs.existsSync(path.join(dir, name)));
  return dirs.filter((dir) => !hasClaude(dir)).join(path.delimiter);
}

// The backends of the tests show no icon in the tray.
const withoutDisplay = { DISPLAY: '', WAYLAND_DISPLAY: '' };

// The environment for processes that must not find the folders of the user or the installed claude.
function isolatedEnv({ homeDir, tempDir, dataDir, ...others }) {
  const changed = {
    PATH: pathWithoutClaude(),
    HOME: homeDir,
    USERPROFILE: homeDir,
    APPDATA: path.join(homeDir, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(homeDir, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    TEMP: tempDir,
    TMP: tempDir,
    TMPDIR: tempDir,
    CLAUDE_SESSIONS_DATA_DIR: dataDir,
    ...withoutDisplay,
    ...others,
  };
  // Windows does not tell `Path` from `PATH`, but a copy of the environment would then have both.
  const isInherited = (name) => !Object.hasOwn(changed, name.toUpperCase()) && name !== 'ELECTRON_RUN_AS_NODE';
  const inherited = Object.entries(process.env).filter(([name]) => isInherited(name));
  return { ...Object.fromEntries(inherited), ...changed };
}

// For the process of the test itself. If its backend has ended too early, `connect` starts the real one, which would
// work with the claude and the folders of the user. Without a home folder it cannot start, and the test fails.
function leaveHome() {
  // Below a file nothing can create it. PowerShell would make a folder that is only missing.
  ['HOME', 'USERPROFILE'].forEach((name) => (process.env[name] = path.join(__filename, 'home')));
}

module.exports = { isolatedEnv, leaveHome, pathWithoutClaude, withoutDisplay };
