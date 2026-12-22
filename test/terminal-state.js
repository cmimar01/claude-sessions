const { Terminal } = require('@xterm/headless');
const { Unicode11Addon } = require('@xterm/addon-unicode11');

// A terminal like the one of a UI, see createTerminal in renderer.js.
function openTerminal({ cols, rows }) {
  const term = new Terminal({ cols, rows, cursorBlink: true, scrollback: 10000, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  return term;
}

function writeTo(term, data) {
  return new Promise((resolve) => term.write(data, resolve));
}

function linkOf(term, cell) {
  const urlId = cell.hasExtendedAttrs() ? cell.extended.urlId : 0;
  return urlId ? term._core._oscLinkService.getLinkData(urlId).uri : '';
}

// The bits of the colours and flags, without the one that only says that there are extended attributes.
function styleOf(term, cell) {
  const extended = cell.hasExtendedAttrs() ? cell.extended._ext : 0;
  // xterm leaves parts of an older colour behind when it sets one of the palette.
  const underlineColor = extended & ((extended & 0x3000000) === 0x3000000 ? 0x3ffffff : 0x30000ff);
  const underline = cell.fg & 0x10000000 ? `${(extended >>> 26) & 7 || 1}/${underlineColor}` : '';
  return [cell.fg, cell.bg & ~0x10000000, underline, linkOf(term, cell)].join(' ');
}

// One entry per row, so that a failed comparison stays readable. The first row cannot be shown as the continuation of a
// row that is gone.
function rowsOf(term, buffer) {
  return Array.from({ length: buffer.length }, (_, y) => {
    const line = buffer.getLine(y);
    const cells = Array.from({ length: term.cols }, (_unused, x) => line.getCell(x));
    const runs = [];
    cells.forEach((cell) => {
      const style = styleOf(term, cell);
      const text = cell.getChars() || (cell.getWidth() ? ' ' : '');
      if (runs.at(-1)?.style === style) runs.at(-1).text += text;
      else runs.push({ style, text });
    });
    const isWrapped = y > 0 && line.isWrapped;
    return `${isWrapped ? '+' : '|'}${runs.map(({ style, text }) => `<${style}>${text}`).join('')}`;
  });
}

function bufferState(term, name) {
  const internal = term._core.buffers[name === 'normal' ? 'normal' : 'alt'];
  const { scrollTop, scrollBottom, savedX, savedCurAttrData } = internal;
  const savedRow = Math.min(Math.max(internal.savedY - internal.ybase, 0), term.rows - 1);
  return {
    rows: rowsOf(term, term.buffer[name]),
    scrollTop,
    scrollBottom,
    saved: [savedX, savedRow, savedCurAttrData.fg, savedCurAttrData.bg & ~0x10000000],
  };
}

// Everything a user or a program can tell two terminals apart by.
function terminalState(term) {
  const core = term._core;
  const { x, y } = core.buffers.active;
  const { type } = term.buffer.active;
  return {
    size: [term.cols, term.rows],
    type,
    normal: bufferState(term, 'normal'),
    alternate: type === 'alternate' && bufferState(term, 'alternate'),
    cursor: [x, y],
    style: styleOf(term, core._inputHandler._curAttrData),
    modes: { ...core.coreService.decPrivateModes, ...core.coreService.modes },
    options: [term.options.cursorBlink, term.options.convertEol],
    isCursorHidden: core.coreService.isCursorHidden,
    mouse: [core.coreMouseService.activeProtocol, core.coreMouseService.activeEncoding],
    charsets: [0, 1, 2, 3].map((g) => core._charsetService._charsets[g]?.q),
    charset: core._charsetService.charset?.q,
    parserState: core._inputHandler._parser.currentState,
  };
}

module.exports = { openTerminal, terminalState, writeTo };
