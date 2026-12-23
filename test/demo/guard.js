// Loaded by every Node.js of the demo. If the backend has gone, the terminal UI starts another one. That must be the one
// of the demo, as the real one would use the installed claude. And the UI must not outlive the demo.
const childProcess = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { pipeAddress } = require('../../backend/address');

const root = path.join(__dirname, '..', '..');
const realBackend = path.join(root, 'backend', 'index.js');
const demoBackend = path.join(__dirname, 'backend.js');
const isRunning = (file) => Boolean(process.argv[1]) && path.resolve(process.argv[1]) === file;

if (isRunning(realBackend)) throw new Error('The real backend must not run in the demo.');

const { spawn } = childProcess;
childProcess.spawn = (file, args, ...rest) => spawn(file, args?.[0] === realBackend ? [demoBackend] : args, ...rest);

if (isRunning(path.join(root, 'tui', 'index.js'))) {
  // Nothing of the user's computer is opened from here.
  const desktopShell = require('../../tui/desktop-shell');
  desktopShell.createDesktopShell = ({ say }) => {
    const tell = (what = '') => async (target) => {
      say(`Demo, nicht geöffnet: ${what}${target}`);
      return '';
    };
    return { openPath: tell(), showItemInFolder: tell('Ordner mit '), openExternal: tell() };
  };
  const demo = net.connect(pipeAddress(process.env.CLAUDE_SESSIONS_DEMO_DIR));
  demo.on('error', () => {});
  demo.on('close', () => process.emit('SIGTERM'));
}
