const path = require('node:path');

// Everything of a demo lies in one folder.
const foldersIn = (dir) => ({
  dataDir: path.join(dir, 'data'),
  homeDir: path.join(dir, 'home'),
  tempDir: path.join(dir, 'temp'),
  sourceDir: path.join(dir, 'src'),
  logFile: path.join(dir, 'fake-claude.log'),
});

module.exports = { foldersIn };
