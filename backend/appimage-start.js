// Runs in the mount of its own that an AppImage gets when a UI starts it for the backend, see client/runtime.js.
// The mount lasts as long as this process, so it stays until the backend has ended.
const { spawn } = require('child_process');
const path = require('path');
const { envWithoutMount, findInstalledApp, nodeOptions } = require('./installed');

const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
// With `-e` there is no script in between.
const [, dataDir] = process.argv;
const args = [...nodeOptions, path.join(__dirname, 'index.js'), dataDir];
const backend = spawn(findInstalledApp().nodePath, args, { stdio: 'ignore', env: envWithoutMount(env) });
backend.on('exit', (code) => process.exit(code ?? 1));
backend.on('error', () => process.exit(1));
