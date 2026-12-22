const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const isWindowsPlatform = process.platform === 'win32';
// Those that Claude Code takes.
const imageFile = /\.(png|jpe?g|gif|webp)$/i;

const isThere = (target) => path.isAbsolute(target) && fs.existsSync(target);
const failure = (target, problem) => new Error(`${target} liess sich nicht öffnen: ${problem}`);

// Opens things on this computer, for `createDesktop` of client/desktop.js. No shell is involved, so no name can be a
// command. What opens it goes on when this process ends. `say(text)` tells the user what is opened.
function createDesktopShell({ start = spawn, isWindows = isWindowsPlatform, say = () => {} } = {}) {
  // Resolves to a text if it cannot even be started. The Explorer reports a failure in any case.
  function launch(target, file, args, options) {
    return new Promise((resolve) => {
      const child = start(file, args, { detached: true, stdio: 'ignore', ...options });
      child.on('error', ({ code }) => resolve(code === 'ENOENT' ? `${file} ist nicht installiert` : code));
      child.on('spawn', () => {
        child.unref();
        say(`Öffnet ${target}`);
        resolve('');
      });
    });
  }

  // As Electron does it, resolves to a text if it has failed.
  async function openPath(target) {
    if (!isThere(target)) return 'nicht gefunden';
    // Any other file could be a program, or start one.
    if (!fs.statSync(target).isDirectory() && !imageFile.test(target)) return 'kein Bild';
    if (!isWindows) return launch(target, 'xdg-open', [target]);
    // The Explorer reads the line itself and takes a comma for the end of a name without quotes.
    return launch(target, 'explorer.exe', [`"${path.resolve(target)}"`], { windowsVerbatimArguments: true });
  }

  // The file itself is never opened. Without the Explorer only its folder can be shown.
  async function showItemInFolder(file) {
    if (!isThere(file)) throw failure(file, 'nicht gefunden');
    const problem = isWindows
      ? await launch(file, 'explorer.exe', [`/select,"${path.resolve(file)}"`], { windowsVerbatimArguments: true })
      : await launch(file, 'xdg-open', [path.dirname(file)]);
    if (problem) throw failure(file, problem);
  }

  // Only for addresses that were checked.
  async function openExternal(url) {
    const { href } = new URL(url);
    const problem = isWindows
      ? await launch(href, 'rundll32.exe', ['url.dll,FileProtocolHandler', href])
      : await launch(href, 'xdg-open', [href]);
    if (problem) throw failure(href, problem);
  }

  return { openPath, showItemInFolder, openExternal };
}

module.exports = { createDesktopShell };
