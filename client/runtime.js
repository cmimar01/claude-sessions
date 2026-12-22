const path = require('path');
const { envWithoutMount, findInstalledApp, nodeOptions } = require('../backend/installed');

const backendPath = path.join(__dirname, '..', 'backend', 'index.js');
const startInMount = "require(process.env.APPDIR + '/resources/app/backend/appimage-start.js')";

// How a UI starts the backend, as { file, args, env } for spawn.
function backendStart({
  dataDir,
  nodePath,
  app = findInstalledApp(),
  env = process.env,
  isElectron = Boolean(process.versions.electron),
}) {
  const dir = path.resolve(dataDir);
  if (nodePath) return { file: nodePath, args: [backendPath, dir], env };
  if (app?.appImage) {
    return {
      file: app.appImage,
      // Its start script adds --no-sandbox before all others if it is missing, where Node.js does not know it.
      args: ['-e', startInMount, '--', dir, '--no-sandbox'],
      env: { ...envWithoutMount(env), ELECTRON_RUN_AS_NODE: '1' },
    };
  }
  if (app) return { file: app.nodePath, args: [...nodeOptions, backendPath, dir], env };
  // From the source with the Node.js that has installed its modules.
  const sourceNode = isElectron ? env.npm_node_execpath || 'node' : process.execPath;
  return { file: sourceNode, args: [backendPath, dir], env };
}

module.exports = { backendStart };
