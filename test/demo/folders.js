const fs = require('node:fs');
const path = require('node:path');

// A single grey dot.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==';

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

// What Claude Code would keep of a session. The backend removes sessions without it, and finds the image in there that
// `[Image #1]` stands for.
function writeTranscript({ homeDir }, claudeSessionId) {
  const dir = path.join(homeDir, '.claude', 'projects', 'demo');
  const file = path.join(dir, `${claudeSessionId}.jsonl`);
  if (fs.existsSync(file)) return;
  const source = { type: 'base64', media_type: 'image/png', data: PNG };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ imagePasteIds: [1], message: { content: [{ type: 'image', source }] } })}\n`);
}

// A session that is resumed does not get its name as an argument.
function storedName({ dataDir }, claudeSessionId) {
  const { sessions } = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'));
  return sessions.find((session) => session.claudeSessionId === claudeSessionId)?.name ?? '';
}

module.exports = { foldersIn, playFile, storedName, writeTranscript };
