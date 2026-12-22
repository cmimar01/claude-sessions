// What the backend of the demo answers differently from a real one: a new version of the app that is only played, and
// folders of the demo alone.
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { version: installed } = require('../../package.json');

const FOUND_MS = 60000;
const CHECK_MS = 1500;
const DOWNLOAD_STEPS = 20;
const STEP_MS = 200;
const version = '0.7.0';

function createAppUpdate(emit) {
  let update = { state: 'idle', installed };

  function set(next) {
    update = { installed, ...next };
    emit('app-update-changed', update);
  }

  async function check() {
    if (!['idle', 'current', 'failed'].includes(update.state)) return;
    set({ state: 'checking' });
    await delay(CHECK_MS);
    set({ state: 'available', version });
  }

  async function install() {
    for (let step = 0; step <= DOWNLOAD_STEPS; step++) {
      set({ state: 'downloading', version, percent: Math.round((step / DOWNLOAD_STEPS) * 100) });
      await delay(STEP_MS);
    }
    set({ state: 'installing', version });
  }

  return { current: () => update, check, install };
}

// Has to be called before the backend is loaded.
function installStandIns(dir) {
  const serverModule = require('../../backend/server');
  const methodsModule = require('../../backend/methods');
  const { createServer } = serverModule;
  const { createMethods } = methodsModule;
  let server;
  const appUpdate = createAppUpdate((event, params) => server.emit(event, params));
  const isInDemo = (folder) => {
    const relative = path.relative(dir, folder);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
  };

  serverModule.createServer = (options) => (server = createServer(options));
  methodsModule.createMethods = (services) => {
    const methods = createMethods(services);
    return {
      ...methods,
      list: () => ({ ...methods.list(), appUpdate: appUpdate.current() }),
      'list-dir': (params) => (isInDemo(params.path) ? methods['list-dir'](params) : []),
      'check-app-update': () => void appUpdate.check(),
      'install-app-update': () => void appUpdate.install(),
    };
  };
  // As if the backend had looked for itself.
  setTimeout(appUpdate.check, FOUND_MS).unref();
}

module.exports = { installStandIns };
