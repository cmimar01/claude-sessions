const fs = require('fs');
const path = require('path');

const isWindows = process.platform === 'win32';
// Node.js brings its own certificates. The proxy of a company is often only known to the system.
const nodeOptions = ['--use-system-ca'];
const pathLists = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR'];

function isWithin(dir, file) {
  const relative = path.relative(dir, file);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

// Where the installed app has its parts, null if this runs from the source. `appImage` is null on Windows.
function findInstalledApp({ appDir = path.join(__dirname, '..'), env = process.env } = {}) {
  const resourcesDir = path.dirname(appDir);
  const nodePath = path.join(resourcesDir, 'node', isWindows ? 'node.exe' : 'node');
  if (path.basename(appDir) !== 'app' || !fs.existsSync(nodePath)) return null;
  // A terminal that is itself an AppImage passes these variables on to everything it starts.
  const isInAppImage = Boolean(env.APPIMAGE && env.APPDIR) && isWithin(env.APPDIR, appDir);
  return {
    nodePath,
    programPath: path.join(resourcesDir, '..', 'Claude Sessions.exe'),
    appImage: isInAppImage ? env.APPIMAGE : null,
  };
}

// The start script of an AppImage puts folders of its mount into these lists. Outside of it they mean nothing, and
// programs of the system would load the libraries in there.
function envWithoutMount(env, delimiter = path.delimiter) {
  if (!env.APPDIR) return env;
  const changed = { ...env };
  pathLists.filter((name) => env[name]).forEach((name) => {
    const left = env[name].split(delimiter).filter((dir) => dir && !isWithin(env.APPDIR, dir));
    if (left.length) changed[name] = left.join(delimiter);
    else delete changed[name];
  });
  return changed;
}

module.exports = { envWithoutMount, findInstalledApp, nodeOptions };
