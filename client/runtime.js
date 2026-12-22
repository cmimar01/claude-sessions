const path = require('path');
const { envWithoutMount, findInstalledApp, nodeOptions } = require('../backend/installed');

const backendPath = path.join(__dirname, '..', 'backend', 'index.js');
const startInMount = "require(process.env.APPDIR + '/resources/app/backend/appimage-start.js')";

// The Node.js of the app. From the source the one that has installed its modules.
function ownNode({ app = findInstalledApp(), env = process.env, isElectron = Boolean(process.versions.electron) } = {}) {
  if (app) return app.nodePath;
  return isElectron ? env.npm_node_execpath || 'node' : process.execPath;
}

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
  return { file: ownNode({ app, env, isElectron }), args: [backendPath, dir], env };
}

module.exports = { backendStart, ownNode };
