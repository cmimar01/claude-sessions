const { Unicode11Addon } = require('@xterm/addon-unicode11');
const { Terminal } = require('@xterm/headless');
const { writeFreshStart, writeSnapshot } = require('./snapshot');

const SCROLLBACK_LINES = 10000;
// JSON makes at most a bit more than twice as much of it, which is well below what the server lets a UI leave unread.
const MAX_SNAPSHOT_LENGTH = 16 * 1024 * 1024;
const MAX_TAIL_LENGTH = 1024 * 1024;
const GROUND = 0;
const colorRequest = { report: 0, set: 1, restore: 2 };
const FOREGROUND = 256;
const colorNames = ['foreground', 'background', 'cursor'];
// As in renderer.js: the defaults of xterm, or those of the soft terminal.
const standardColors = { foreground: '#ffffff', background: '#000000', cursor: '#ffffff' };
const softColors = { foreground: '#d4d4d4', background: '#1e1e1e', cursor: '#d4d4d4' };
const firstPaletteColors = [
  0x2e3436, 0xcc0000, 0x4e9a06, 0xc4a000, 0x3465a4, 0x75507b, 0x06989a, 0xd3d7cf, 0x555753, 0xef2929, 0x8ae234, 0xfce94f,
  0x729fcf, 0xad7fa8, 0x34e2e2, 0xeeeeec,
];

const channels = (color) => [color >> 16, (color >> 8) & 0xff, color & 0xff];
const hex = (value) => value.toString(16).padStart(2, '0');

function paletteColor(index) {
  if (index < 16) return channels(firstPaletteColors[index]);
  if (index >= 232) return Array(3).fill(8 + (index - 232) * 10);
  const cube = index - 16;
  return [cube / 36, (cube / 6) % 6, cube % 6].map((step) => (step < 1 ? 0 : 55 + 40 * Math.floor(step)));
}

const colorCommand = (index) => (index < FOREGROUND ? `4;${index}` : `${10 + index - FOREGROUND}`);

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

// A terminal without a window that shows what the UI would. `onReply` gets its answers to queries of the program.
// It reads the output at once and not in the background as `Terminal.write` does. So a snapshot contains all output
// up to now, a resize applies exactly to what follows, and a program that writes faster than this can read is slowed
// down instead of filling the memory. There is no public way to do that, hence the exact version in package.json.
function createScreen({
  cols,
  rows,
  colors = () => standardColors,
  onReply = () => {},
  maxSnapshotLength = MAX_SNAPSHOT_LENGTH,
}) {
  const term = new Terminal({
    cols,
    rows,
    cursorBlink: true,
    scrollback: SCROLLBACK_LINES,
    allowProposedApi: true,
    logLevel: 'off',
  });
  // Same widths and same wrapping as in the window. That one does not set `windowsPty`, so neither does this one.
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.onData(onReply);
  const inputHandler = term._core._inputHandler;
  const parser = inputHandler._parser;
  const changedColors = new Map();
  let tail = '';

  // xterm takes any number at its word. Up to two thousand million rounds would stop all sessions for minutes.
  function limitCount(final, limit) {
    inputHandler.registerCsiHandler({ final }, (params) => {
      params.params[0] = Math.min(params.params[0], limit());
      return false;
    });
  }

  limitCount('b', () => term.cols * term.rows);
  ['I', 'Z'].forEach((final) => limitCount(final, () => term.cols));
  ['L', 'M', 'S', 'T'].forEach((final) => limitCount(final, () => term.rows));

  // Erasing up to the last cell of the screen makes xterm look for the row below, which may not exist. Then its
  // exception would drop the rest of the output. Erasing everything above and the whole row is the same.
  function eraseUpToLastCell(params, isSelective) {
    const { active } = term._core.buffers;
    const { x, y } = active;
    if (params.params[0] !== 1 || x < term.cols - 1 || y + 1 < active.lines.length) return false;
    active.x = 0;
    inputHandler.eraseInDisplay(params, isSelective);
    active.x = x;
    params.params[0] = 2;
    return inputHandler.eraseInLine(params, isSelective);
  }

  inputHandler.registerCsiHandler({ final: 'J' }, (params) => eraseUpToLastCell(params, false));
  inputHandler.registerCsiHandler({ prefix: '?', final: 'J' }, (params) => eraseUpToLastCell(params, true));

  function currentColor(index) {
    if (changedColors.has(index)) return changedColors.get(index);
    if (index < FOREGROUND) return paletteColor(index);
    return channels(parseInt(colors()[colorNames[index - FOREGROUND]].slice(1), 16));
  }

  inputHandler.onColor((requests) => {
    for (const { type, index, color } of requests) {
      if (type === colorRequest.set) changedColors.set(index, color);
      else if (type === colorRequest.report) {
        const [red, green, blue] = currentColor(index).map((channel) => hex(channel).repeat(2));
        onReply(`\x1b]${colorCommand(index)};rgb:${red}/${green}/${blue}\x1b\\`);
      } else if (index !== undefined) changedColors.delete(index);
      else [...changedColors.keys()].filter((key) => key < FOREGROUND).forEach((key) => changedColors.delete(key));
    }
  });

  function write(data) {
    if (!data) return;
    try {
      inputHandler.parse(data);
      tail = unfinishedPart(tail, data, parser.currentState);
    } catch (error) {
      parser.reset();
      tail = '';
      throw error;
    }
  }

  function colorSequence() {
    return [...changedColors].map(([index, color]) => `\x1b]${colorCommand(index)};#${color.map(hex).join('')}\x1b\\`).join('');
  }

  return {
    write,
    resize: (newCols, newRows) => term.resize(newCols, newRows),
    // Contains the output up to the call.
    snapshot: async () => `${writeSnapshot(term, maxSnapshotLength)}${colorSequence()}${tail}`,
    // Output for this screen and for a UI that shows the same, see there.
    freshStart: () => writeFreshStart(term),
    dispose: () => term.dispose(),
  };
}

module.exports = { createScreen, softColors, standardColors };
