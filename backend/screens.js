const { writeFreshStart, writeSnapshot } = require('./snapshot');
const { createTerminalModel } = require('./terminal-model');

// JSON makes at most a bit more than twice as much of it, which is well below what the server lets a UI leave unread.
const MAX_SNAPSHOT_LENGTH = 16 * 1024 * 1024;
const MAX_TAIL_LENGTH = 1024 * 1024;
const GROUND = 0;

// The start of a sequence that is not complete yet, or of a character. `[\x9b` and the like are the short forms of `ESC [`.
function unfinishedPart(before, data, parserState) {
  if (parserState === GROUND) return /[\ud800-\udbff]$/.exec(data)?.[0] ?? '';
  let start = data.length - 1;
  while (start >= 0 && !/[\x1b\x90\x98\x9b\x9d-\x9f]/.test(data[start])) start--;
  const tail = start >= 0 ? data.slice(start) : before + data;
  if (tail.length <= MAX_TAIL_LENGTH) return tail;
  // Unknown to every terminal: the rest is swallowed up to the end of the sequence. Only the first kind can end with BEL.
  return /^(\x1b\]|\x9d)/.test(tail) ? '\x1b]99999;' : '\x1b_';
}

// The screen of a session, which can be written down for a UI. The options are those of the terminal model.
function createScreen({ maxSnapshotLength = MAX_SNAPSHOT_LENGTH, ...options }) {
  const model = createTerminalModel(options);
  let tail = '';

  function write(data) {
    if (!data) return;
    try {
      model.write(data);
      tail = unfinishedPart(tail, data, model.parserState());
    } catch (error) {
      tail = '';
      throw error;
    }
  }

  return {
    write,
    resize: model.resize,
    // Contains the output up to the call.
    snapshot: async () => `${writeSnapshot(model.term, maxSnapshotLength)}${model.colorSequence()}${tail}`,
    // Output for this screen and for a UI that shows the same, see there.
    freshStart: () => writeFreshStart(model.term),
    // Whether the program tells a paste from typing.
    takesPaste: () => model.term.modes.bracketedPasteMode,
    dispose: model.dispose,
  };
}

module.exports = { createScreen };
