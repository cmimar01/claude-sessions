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
  return urlId ? term._core._oscLinkService.getLinkData(urlId)?.uri ?? '' : '';
}

// Colour and flags. xterm leaves parts of an older colour behind when it sets one of the palette, but never reads them.
function withoutRemains(value) {
  return value & ((value & 0x3000000) === 0x3000000 ? ~0 : ~0xffff00);
}

// The bits of the colours and flags, without the one that only says that there are extended attributes.
function styleOf(term, cell, hasLinks) {
  const extended = cell.hasExtendedAttrs() ? cell.extended._ext : 0;
  const underlineColor = withoutRemains(extended) & 0x3ffffff;
  const underline = cell.fg & 0x10000000 ? `${(extended >>> 26) & 7 || 1}/${underlineColor}` : '';
  return [withoutRemains(cell.fg), withoutRemains(cell.bg) & ~0x10000000, underline, hasLinks ? linkOf(term, cell) : ''].join(' ');
}

// One entry per row, so that a failed comparison stays readable. The first row cannot be shown as the continuation of a
// row that is gone.
function rowsOf(term, buffer, hasLinks) {
  return Array.from({ length: buffer.length }, (_, y) => {
    const line = buffer.getLine(y);
    const cells = Array.from({ length: term.cols }, (_unused, x) => line.getCell(x));
    const runs = [];
    cells.forEach((cell) => {
      const style = styleOf(term, cell, hasLinks);
      const text = cell.getChars() || (cell.getWidth() ? ' ' : '');
      if (runs.at(-1)?.style === style) runs.at(-1).text += text;
      else runs.push({ style, text });
    });
    const isWrapped = y > 0 && line.isWrapped;
    return `${isWrapped ? '+' : '|'}${runs.map(({ style, text }) => `<${style}>${text}`).join('')}`;
  });
}

function bufferState(term, name, hasLinks) {
  const internal = term._core.buffers[name === 'normal' ? 'normal' : 'alt'];
  const { scrollTop, scrollBottom, savedX, savedCurAttrData, tabs } = internal;
  const savedRow = Math.min(Math.max(internal.savedY - internal.ybase, 0), term.rows - 1);
  return {
    rows: rowsOf(term, term.buffer[name], hasLinks),
    scrollTop,
    scrollBottom,
    saved: [
      Math.min(savedX, term.cols),
      savedRow,
      withoutRemains(savedCurAttrData.fg),
      withoutRemains(savedCurAttrData.bg) & ~0x10000000,
    ],
    tabStops: Object.keys(tabs).filter((col) => tabs[col] && col < term.cols),
  };
}

// Everything a user or a program can tell two terminals apart by.
function terminalState(term, { hasLinks = true } = {}) {
  const core = term._core;
  const { x, y } = core.buffers.active;
  const pen = core._inputHandler._curAttrData;
  const { type } = term.buffer.active;
  return {
    size: [term.cols, term.rows],
    type,
    normal: bufferState(term, 'normal', hasLinks),
    alternate: type === 'alternate' && bufferState(term, 'alternate', hasLinks),
    cursor: [x, y],
    style: styleOf(term, pen, hasLinks),
    // Going back to a saved cursor can leave an underline that ignores the colour.
    underlineColor: pen.fg & 0x10000000 ? 0 : withoutRemains(pen.extended._ext) & 0x3ffffff,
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
