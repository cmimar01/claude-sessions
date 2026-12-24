// The hook of electron-builder, which ends the build if this throws.
const { fetchNode } = require('./fetch-node');
const { buildTray } = require('./build-tray');

module.exports = async function beforePack({ electronPlatformName, arch }) {
  const { Arch } = require('electron-builder');
  const target = { platform: electronPlatformName, arch: Arch[arch] };
  await fetchNode(target);
  buildTray(target);
};
