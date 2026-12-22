const { Unicode11Addon } = require('@xterm/addon-unicode11');
const { Terminal } = require('@xterm/headless');
const { fixErasing } = require('./erase-fix');

const SCROLLBACK_LINES = 10000;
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

// A terminal without a window that shows what the window would: the screens of the backend and the pane of the terminal
// UI. `onReply` gets its answers to queries of the program, `colors` gives those it answers with.
// It reads the output at once and not in the background as `Terminal.write` does. So what it shows contains all output
// up to now, a resize applies exactly to what follows, and a program that writes faster than this can read is slowed
// down instead of filling the memory. There is no public way to do that, hence the exact version in package.json.
function createTerminalModel({ cols, rows, colors = () => standardColors, onReply = () => {} }) {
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

  fixErasing(term);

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
    } catch (error) {
      parser.reset();
      throw error;
    }
  }

  // Output that changes the same colours.
  function colorSequence() {
    return [...changedColors].map(([index, color]) => `\x1b]${colorCommand(index)};#${color.map(hex).join('')}\x1b\\`).join('');
  }

  return {
    term,
    write,
    resize: (newCols, newRows) => term.resize(newCols, newRows),
    parserState: () => parser.currentState,
    colorSequence,
    dispose: () => term.dispose(),
  };
}

module.exports = { createTerminalModel, softColors, standardColors };
