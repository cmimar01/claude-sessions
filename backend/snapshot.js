// Writes down the state of a terminal of @xterm/headless as output that puts another terminal into the same state.
// The serialize addon of xterm does not do: text that turns from dim to bold loses the bold, and links, kinds of
// underlines, scroll regions, saved cursors, the mouse encoding and the look of the cursor are missing.
// Not kept are the window title and protected characters.

const ESC = '\x1b';
const underlineFlag = 0x10000000;
const colorBits = 0xffffff;
const colorSpace = { palette16: 0x1000000, palette256: 0x2000000, rgb: 0x3000000 };
const mouseModes = { X10: 9, VT200: 1000, DRAG: 1002, ANY: 1003 };
const mouseEncodings = { SGR: 1006, SGR_PIXELS: 1016 };
const cursorStyles = { block: 1, underline: 3, bar: 5 };

// No reset covers changed colours, the blinking of the cursor and the line feed mode.
const RESET_REST = `${ESC}]104${ESC}\\${ESC}]110${ESC}\\${ESC}]111${ESC}\\${ESC}]112${ESC}\\${ESC}[?12h${ESC}[20l`;
const RESET = `${ESC}c${RESET_REST}`;
const SOFT_RESET = `${ESC}[!p`;
const TAB_WIDTH = 8;
const NO_STYLE = `${ESC}[0m`;

function colorParams(value, base) {
  // The upper bits of a palette colour can still hold those of an RGB colour that was there before.
  const color = value & ((value & colorSpace.rgb) === colorSpace.rgb ? colorBits : 0xff);
  switch (value & colorSpace.rgb) {
    case colorSpace.palette16:
      return color < 8 ? [base + color] : [base + 60 + color - 8];
    case colorSpace.palette256:
      return [base + 8, 5, color];
    case colorSpace.rgb:
      return [base + 8, 2, color >>> 16, (color >>> 8) & 0xff, color & 0xff];
    default:
      return [];
  }
}

function underlineColorParams({ extended }) {
  const color = colorParams(extended._ext, 50);
  // There is no short form for the colours of underlines.
  return color.length === 1 ? [58, 5, extended._ext & 0xff] : color;
}

function underlineParams(attributes) {
  if (!(attributes.fg & underlineFlag)) return [];
  if (!attributes.hasExtendedAttrs()) return [4];
  // Not the getter, which returns the look of links for all of them.
  const kind = (attributes.extended._ext >>> 26) & 7;
  return [kind > 1 ? `4:${kind}` : 4, ...underlineColorParams(attributes)];
}

function styleSequence(attributes) {
  const params = [
    0,
    ...(attributes.isBold() ? [1] : []),
    ...(attributes.isDim() ? [2] : []),
    ...(attributes.isItalic() ? [3] : []),
    ...underlineParams(attributes),
    ...(attributes.isBlink() ? [5] : []),
    ...(attributes.isInverse() ? [7] : []),
    ...(attributes.isInvisible() ? [8] : []),
    ...(attributes.isStrikethrough() ? [9] : []),
    ...(attributes.isOverline() ? [53] : []),
    ...colorParams(attributes.fg, 30),
    ...colorParams(attributes.bg, 40),
  ];
  return `${ESC}[${params.join(';')}m`;
}

const linkId = (attributes) => (attributes.hasExtendedAttrs() ? attributes.extended.urlId : 0);

function linkSequence(core, urlId) {
  const link = urlId && core._oscLinkService.getLinkData(urlId);
  return `${ESC}]8;${link?.id ? `id=${link.id}` : ''};${link ? link.uri : ''}${ESC}\\`;
}

// The pen can have a colour for underlines without underlining.
function penSequence(core, pen) {
  const isWithoutColor = pen.fg & underlineFlag && !pen.hasExtendedAttrs();
  const color = isWithoutColor ? [] : underlineColorParams(pen);
  return `${styleSequence(pen)}${color.length ? `${ESC}[${color.join(';')}m` : ''}${linkSequence(core, linkId(pen))}`;
}

const hasOnlyBackground = ({ fg, bg }) => fg === 0 && (bg & ~(colorBits | colorSpace.rgb)) === 0;
const isSameBlank = (cell, bg) => !cell.getChars() && cell.getWidth() === 1 && cell.fg === 0 && cell.bg === bg;

// The output for one row. It starts and ends without style at the first column, also if the next row continues it.
function writeRow(core, line, cols, isContinued, cell) {
  let output = '';
  let cursor = 0;
  let [fg, bg, extended, urlId] = [0, 0, 0, 0];

  function useStyle() {
    const wantedExtended = cell.hasExtendedAttrs() ? cell.extended._ext : 0;
    if (cell.fg !== fg || cell.bg !== bg || wantedExtended !== extended) {
      [fg, bg, extended] = [cell.fg, cell.bg, wantedExtended];
      output += styleSequence(cell);
    }
    if (linkId(cell) !== urlId) {
      urlId = linkId(cell);
      output += linkSequence(core, urlId);
    }
  }

  function moveTo(col) {
    if (col > cursor) output += `${ESC}[${col - cursor}C`;
    cursor = col;
  }

  for (let col = 0; col < cols; col++) {
    line.getCell(col, cell);
    const chars = cell.getChars();
    const width = cell.getWidth();
    // Without wrapping, a character can end up in the second half of a wide one. It is left out.
    const isSecondHalf = col < cursor || (!chars && width === 0);
    if (!isSecondHalf && chars && col + width <= cols) {
      moveTo(col);
      useStyle();
      // A combining character without a base must not join the character before it, which any sequence prevents.
      output += width === 0 ? `${ESC}[${col + 1}G${chars}` : chars;
      cursor = col + (width || 1);
    } else if (!isSecondHalf && (cell.fg || cell.bg) && !(isContinued && col === cols - 1)) {
      moveTo(col);
      useStyle();
      if (hasOnlyBackground(cell)) {
        const start = col;
        while (col + 1 < cols && isSameBlank(line.getCell(col + 1, cell), bg)) col++;
        output += `${ESC}[${col + 1 - start}X`;
      } else {
        output += ' ';
        cursor = col + 1;
      }
    }
  }

  if (isContinued) {
    // Only a character that does not fit marks the next row as a continuation. A wide one leaves the last column
    // empty if nothing is in it.
    if (cursor < cols) {
      moveTo(cols - 1);
      line.getCell(cols - 1, cell);
      useStyle();
    }
    output += '漢';
  }
  if (urlId) output += linkSequence(core, 0);
  if (fg || bg || extended) output += NO_STYLE;
  // The new row was filled with the background of that character.
  return isContinued ? `${output}\r${ESC}[${cols}X` : output;
}

// The newest rows that fit into `maxLength` characters, but at least the visible ones.
function writeRows(core, buffer, { cols, rows }, maxLength) {
  const cell = buffer.getNullCell();
  const written = [];
  let length = 0;
  for (let y = buffer.length - 1; y >= 0; y--) {
    const isLast = y === buffer.length - 1;
    const isContinued = !isLast && buffer.getLine(y + 1).isWrapped;
    const row = writeRow(core, buffer.getLine(y), cols, isContinued, cell);
    const output = isLast || isContinued ? row : `${row}\r\n`;
    length += output.length;
    if (length > maxLength && written.length >= rows) break;
    written.push(output);
  }
  // The first row can continue one that is gone. Where nothing more fits, one more row before it is dropped again.
  const isFull = internalBuffer(core, buffer).lines.isFull && written.length === buffer.length;
  if (isFull && buffer.getLine(0).isWrapped) written.push(`${ESC}[${cols - 1}C漢\r${ESC}[${cols}X`);
  return written.reverse().join('');
}

const position = (x, y) => `${ESC}[${y + 1};${x + 1}H`;
const internalBuffer = ({ buffers }, { type }) => (type === 'normal' ? buffers.normal : buffers.alt);
const isLineDrawing = (charset) => charset?.q === '─';

function regionSequence({ scrollTop, scrollBottom }, rows) {
  return scrollTop === 0 && scrollBottom === rows - 1 ? '' : `${ESC}[${scrollTop + 1};${scrollBottom + 1}r`;
}

// Prints the character before the cursor once more, which is the only way to a cursor behind the last column. It also
// lets a combining character or a repetition that follows find its base. The style is that of the character if none is
// given. `isInserting` tells whether that shifts the rest of the row, which then has to move the other way first.
function printUpTo(core, line, x, row, { isInserting = false, style } = {}) {
  const cell = line.getCell(x - 1);
  let col = x - 1;
  while (col > 0 && cell.getWidth() === 0 && !cell.getChars()) line.getCell(--col, cell);
  const usedStyle = style ?? `${styleSequence(cell)}${linkSequence(core, linkId(cell))}`;
  const makeRoom = isInserting ? `${ESC}[${x - col}P` : '';
  return `${position(col, row)}${makeRoom}${usedStyle}${cell.getChars() || ' '}`;
}

function savedCursorSequence(core, publicBuffer, { cols, rows }) {
  const { savedX, savedY, ybase, savedCurAttrData, savedCharset } = internalBuffer(core, publicBuffer);
  const y = Math.min(Math.max(savedY - ybase, 0), rows - 1);
  const line = publicBuffer.getLine(ybase + y);
  const place =
    savedX < cols ? position(savedX, y) : line ? printUpTo(core, line, cols, y) : `${position(cols - 1, y)} `;
  const save = isLineDrawing(savedCharset) ? `${ESC}(0${ESC}7${ESC}(B` : `${ESC}7`;
  // Of an open link only the mark is saved that there is one. Which one it is stays with the pen.
  const link = savedCurAttrData.hasExtendedAttrs() ? `${ESC}]8;;link:${ESC}\\` : linkSequence(core, 0);
  return `${place}${styleSequence(savedCurAttrData)}${link}${save}${linkSequence(core, 0)}${NO_STYLE}`;
}

function setTabStops(cols, isStop) {
  const stops = Array.from({ length: cols }, (_, col) => col).filter(isStop);
  return `${ESC}[3g${stops.map((col) => `${position(col, 0)}${ESC}H`).join('')}`;
}

const defaultTabStops = (cols) => setTabStops(cols, (col) => col % TAB_WIDTH === 0);

// Empty if a new terminal has the same ones.
function tabStopsSequence({ tabs }, cols) {
  const tabStops = setTabStops(cols, (col) => tabs[col]);
  return tabStops === defaultTabStops(cols) ? '' : tabStops;
}

// Tab stops and scroll region move the cursor, so they come before the cursors.
function bufferSequence(core, publicBuffer, size, maxLength) {
  return [
    writeRows(core, publicBuffer, size, maxLength),
    tabStopsSequence(internalBuffer(core, publicBuffer), size.cols),
    regionSequence(internalBuffer(core, publicBuffer), size.rows),
    savedCursorSequence(core, publicBuffer, size),
  ].join('');
}

function modesSequence({ coreService, coreMouseService, options }) {
  const { decPrivateModes: modes } = coreService;
  const set = (isSet, mode) => (isSet ? `${ESC}[${mode}h` : '');
  const mouseMode = mouseModes[coreMouseService.activeProtocol];
  const mouseEncoding = mouseEncodings[coreMouseService.activeEncoding];
  const cursorStyle = cursorStyles[modes.cursorStyle];
  return [
    set(modes.applicationCursorKeys, '?1'),
    set(modes.applicationKeypad, '?66'),
    set(modes.bracketedPasteMode, '?2004'),
    set(modes.sendFocus, '?1004'),
    set(modes.reverseWraparound, '?45'),
    set(modes.synchronizedOutput, '?2026'),
    set(modes.origin, '?6'),
    set(coreService.modes.insertMode, '4'),
    modes.wraparound ? '' : `${ESC}[?7l`,
    coreService.isCursorHidden ? `${ESC}[?25l` : '',
    set(mouseMode, `?${mouseMode}`),
    set(mouseEncoding, `?${mouseEncoding}`),
    cursorStyle ? `${ESC}[${cursorStyle + (modes.cursorBlink ? 0 : 1)} q` : '',
    options.cursorBlink ? '' : `${ESC}[?12l`,
    set(options.convertEol, '20'),
  ].join('');
}

// Going back to the saved cursor can bring a character set that is in none of the slots.
const hasSavedCharset = ({ _charsets, glevel, charset }) => isLineDrawing(charset) !== isLineDrawing(_charsets[glevel]);

function charsetSequence(charsetService) {
  const { _charsets: charsets, glevel } = charsetService;
  const designate = ['(', ')', '*', '+'].map((slot, g) => (isLineDrawing(charsets[g]) ? `${ESC}${slot}0` : ''));
  const shift = ['', '\x0e', `${ESC}n`, `${ESC}o`][glevel];
  return `${designate.join('')}${shift}${hasSavedCharset(charsetService) ? `${ESC}8` : ''}`;
}

function cursorSequence(core, publicBuffer, { cols }) {
  const { y, ybase, scrollTop } = core.buffers.active;
  const x = Math.min(core.buffers.active.x, cols);
  const { decPrivateModes, modes } = core.coreService;
  const row = decPrivateModes.origin ? Math.max(y - scrollTop, 0) : y;
  const style = penSequence(core, core._inputHandler._curAttrData);
  const charset = charsetSequence(core._charsetService);
  // Any sequence after the last character ends this state, so its style and character set are still the current ones.
  const canBeJoined = x > 0 && core._inputHandler._parser.precedingJoinState !== 0;
  if (x < cols && !canBeJoined) return `${charset}${position(x, row)}${style}`;

  const line = publicBuffer.getLine(ybase + y);
  // Only a combining character without a base, lost behind the last column, moves the cursor that far.
  const lost = core.buffers.active.x > cols ? `${style}\u0301` : '';
  const isStyleCurrent = canBeJoined && !lost;
  const options = { isInserting: modes.insertMode, ...(isStyleCurrent && { style }) };
  const printed = `${printUpTo(core, line, x, row, options)}${lost}`;
  if (canBeJoined) return `${charset}${printed}`;
  return hasSavedCharset(core._charsetService) ? `${charset}${printed}${style}` : `${printed}${style}${charset}`;
}

// The cursor saved in the alternate screen outlives leaving it.
function hiddenCursorSequence(core, alternate, size) {
  const { savedX, savedY, savedCurAttrData, savedCharset } = core.buffers.alt;
  const isSaved = savedX || savedY || savedCurAttrData.fg || savedCurAttrData.bg || savedCharset;
  return isSaved ? `${ESC}[?47h${savedCursorSequence(core, alternate, size)}${ESC}[?47l` : '';
}

// Starts with a reset, so that it does not matter what the other terminal has shown. That one needs the same size and at
// least as much scrollback.
function writeSnapshot(term, maxLength) {
  const core = term._core;
  const { normal, alternate, active } = term.buffer;
  const size = { cols: term.cols, rows: term.rows };
  return [
    RESET,
    bufferSequence(core, normal, size, maxLength),
    // Unlike 1049 this does not save the cursor, which would lose its style.
    active.type === 'alternate'
      ? `${ESC}[?47h${ESC}[H${bufferSequence(core, alternate, size, maxLength)}`
      : hiddenCursorSequence(core, alternate, size),
    modesSequence(core),
    cursorSequence(core, active, size),
  ].join('');
}

// Output that gives a new process an empty screen with everything at its default, in this terminal and in one that shows
// the same. What was visible moves up into the scrollback.
function writeFreshStart(term) {
  const { normal } = term.buffer;
  let usedRows = term.rows;
  while (usedRows > 0 && !normal.getLine(normal.baseY + usedRows - 1).translateToString(true)) usedRows--;
  return [
    // Ends a sequence that the old process has not finished.
    '\x18',
    // Each screen has a saved cursor of its own.
    `${ESC}[?47h${SOFT_RESET}${ESC}[?47l${SOFT_RESET}`,
    `${ESC}[?1000l${ESC}[?1006l${ESC}[?2026l${RESET_REST}`,
    `${position(0, term.rows - 1)}${'\n'.repeat(usedRows)}${position(0, 0)}${ESC}[J`,
    defaultTabStops(term.cols),
    position(0, 0),
  ].join('');
}

module.exports = { RESET, styleSequence, writeFreshStart, writeSnapshot };
