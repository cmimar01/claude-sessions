const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;

// Callers must not pass prompts, pasted text, tokens or the content of hooks.
function createLog(dataDir, { fileName = 'backend.log', maxBytes = MAX_BYTES } = {}) {
  const file = path.join(dataDir, fileName);
  return function log(text) {
    const line = `${new Date().toISOString()} ${text.trim().replace(/\s*\n\s*/g, ' | ')}\n`;
    try {
      const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size > maxBytes) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch {
      // A log that cannot be written is no reason to disturb the sessions.
    }
  };
}

// Without the message, as it can quote prompts, links or commands.
function describeError(error) {
  const label = error?.code ?? error?.signal ?? error?.name;
  if (label === undefined) return 'unbekannter Fehler';
  const { stack = '', message = '' } = error;
  const messageStart = stack.indexOf(message);
  const frames = messageStart === -1 ? '' : stack.slice(messageStart + message.length);
  const [, place] = frames.match(/^\s+(at .+)$/m) ?? [];
  return place ? `${label} ${place}` : String(label);
}

module.exports = { createLog, describeError };
