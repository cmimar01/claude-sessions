const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RENAME_ATTEMPTS = 50;
const RENAME_RETRY_MS = 10;
const isWindows = process.platform === 'win32';

// A reader sees the old or the new content, never a part of it.
function writeFileAtomically(file, text, { mode, renameAttempts = RENAME_ATTEMPTS } = {}) {
  const tempPath = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, text, { mode, flag: 'wx' });
    renameWithRetry(tempPath, file, renameAttempts);
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

// Windows refuses to replace a file while another process is just reading it.
function renameWithRetry(from, to, attempts) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (!isWindows || attempt === attempts) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_MS);
    }
  }
}

function isDirectory(dir) {
  return path.isAbsolute(dir) && Boolean(fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory());
}

module.exports = { writeFileAtomically, isDirectory };
