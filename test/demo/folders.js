const path = require('node:path');

// Everything of a demo lies in one folder.
const foldersIn = (dir) => ({
  dataDir: path.join(dir, 'data'),
  homeDir: path.join(dir, 'home'),
  tempDir: path.join(dir, 'temp'),
  sourceDir: path.join(dir, 'src'),
  playDir: path.join(dir, 'play'),
  logFile: path.join(dir, 'fake-claude.log'),
});

// Where the demo claude of a session reads what it has to do, one line each.
const playFile = ({ playDir }, claudeSessionId) => path.join(playDir, `${claudeSessionId}.jsonl`);

module.exports = { foldersIn, playFile };
