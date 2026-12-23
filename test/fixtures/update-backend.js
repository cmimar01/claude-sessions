// The backend of an installed app, but with the releases at TEST_RELEASES_URL and a fake installer that notes in
// TEST_INSTALL_RECORD how it was started. TEST_CLAUDE (JSON) replaces the installed claude. GUI_APP_DIR is the app if
// that is not this source.
const path = require('path');
const { sourceOf } = require('../release-server');

const { TEST_RELEASES_URL, TEST_INSTALL_RECORD, TEST_CLAUDE, GUI_APP_DIR } = process.env;
const backendDir = path.join(GUI_APP_DIR ?? path.join(__dirname, '..', '..'), 'backend');
const { startSessionBackend } = require(path.join(backendDir, 'index.js'));
const installer = require(path.join(backendDir, 'installer.js'));
const app = { appImage: null, programPath: 'not to be started' };

function prepareInstall(params) {
  // Null on Linux if the app is not to be opened again: there the new version is already in place.
  const { command } = installer.installCommand({ ...params, app: { ...app, appImage: 'app' } });
  const pids = JSON.stringify([process.pid, ...params.pids]);
  const args = [path.join(__dirname, 'fake-installer.js'), TEST_INSTALL_RECORD, pids, ...(command?.args ?? [])];
  return installer.prepareInstall({ ...params, command: { file: process.execPath, args } });
}

async function main() {
  const backend = await startSessionBackend({
    dataDir: process.argv[2],
    notify: () => {},
    ...(TEST_CLAUDE && { claude: JSON.parse(TEST_CLAUDE) }),
    appUpdate: { app, source: sourceOf(TEST_RELEASES_URL), installer: { checkReplaceable: async () => {}, prepareInstall } },
  });
  await backend?.ended;
  process.exit(0);
}

main();
