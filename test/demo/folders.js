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

// Where Claude Code would keep the transcript of a session.
const transcriptFile = ({ homeDir }, claudeSessionId) =>
  path.join(homeDir, '.claude', 'projects', 'demo', `${claudeSessionId}.jsonl`);

// Every session has one, as the backend takes a session without a transcript for deleted. It holds the name, the image
// that `[Image #1]` stands for, and `entries`.
function writeTranscript(folders, { id, name, entries = [] }) {
  const file = transcriptFile(folders, id);
  const source = { type: 'base64', media_type: 'image/png', data: PNG };
  const image = { imagePasteIds: [1], message: { content: [{ type: 'image', source }] } };
  const lines = [{ type: 'custom-title', customTitle: name }, image, ...entries];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
}

module.exports = { foldersIn, playFile, transcriptFile, writeTranscript };
