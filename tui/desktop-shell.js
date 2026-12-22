const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const isWindowsPlatform = process.platform === 'win32';

// Opens things on this computer, for `createDesktop` of client/desktop.js. No shell is involved, so no name can be a
// command. What opens it goes on when this process ends.
function createDesktopShell({ start = spawn, isWindows = isWindowsPlatform } = {}) {
  // Resolves to a text if it cannot even be started. The Explorer reports a failure in any case.
  function launch(file, args, options) {
    return new Promise((resolve) => {
      const child = start(file, args, { detached: true, stdio: 'ignore', ...options });
      child.on('error', ({ code }) => resolve(code === 'ENOENT' ? `${file} ist nicht installiert` : code));
      child.on('spawn', () => {
        child.unref();
        resolve('');
      });
    });
  }

  // As Electron does it, resolves to a text if it has failed.
  async function openPath(target) {
    const isThere = path.isAbsolute(target) && fs.existsSync(target);
    if (!isThere) return 'nicht gefunden';
    if (!isWindows) return launch('xdg-open', [target]);
    // The Explorer reads the line itself and takes a comma for the end of a name without quotes.
    return launch('explorer.exe', [`"${path.resolve(target)}"`], { windowsVerbatimArguments: true });
  }

  // Only for addresses that were checked.
  async function openExternal(url) {
    const { href } = new URL(url);
    const problem = isWindows
      ? await launch('rundll32.exe', ['url.dll,FileProtocolHandler', href])
      : await launch('xdg-open', [href]);
    if (problem) throw new Error(`${href} liess sich nicht öffnen: ${problem}`);
  }

  return { openPath, openExternal };
}

module.exports = { createDesktopShell };
