// Writes down the state of a terminal of @xterm/headless as output that puts another terminal into the same state.
// The serialize addon of xterm does not do: text that turns from dim to bold loses the bold, and links, kinds of
// underlines, scroll regions, saved cursors, the mouse encoding and the look of the cursor are missing.
// Not kept are tab stops, the window title and protected characters.

const ESC = '\x1b';
const underlineFlag = 0x10000000;
const colorBits = 0xffffff;
const colorSpace = { palette16: 0x1000000, palette256: 0x2000000, rgb: 0x3000000 };
const mouseModes = { X10: 9, VT200: 1000, DRAG: 1002, ANY: 1003 };
const mouseEncodings = { SGR: 1006, SGR_PIXELS: 1016 };
const cursorStyles = { block: 1, underline: 3, bar: 5 };

// The reset itself leaves changed colours, the blinking of the cursor and the line feed mode alone.
const RESET = `${ESC}c${ESC}]104${ESC}\\${ESC}]110${ESC}\\${ESC}]111${ESC}\\${ESC}]112${ESC}\\${ESC}[?12h${ESC}[20l`;
const NO_STYLE = `${ESC}[0m`;

function colorParams(value, base) {
  const color = value & colorBits;
  switch (value & colorSpace.rgb) {
    case colorSpace.palette16:
      return color < 8 ? [base + color] : [base + 60 + color - 8];
    case colorSpace.palette256:
      return [base + 8, 5, color & 0xff];
    case colorSpace.rgb:
      return [base + 8, 2, color >>> 16, (color >>> 8) & 0xff, color & 0xff];
    default:
      return [];
  }
}

function underlineParams(attributes) {
  if (!(attributes.fg & underlineFlag)) return [];
  if (!attributes.hasExtendedAttrs()) return [4];
  // Not the getter, which returns the look of links for all of them.
  const extended = attributes.extended._ext;
  const kind = (extended >>> 26) & 7;
  const color = colorParams(extended, 50);
  // There is no short form for the colours of underlines.
  const longColor = color.length === 1 ? [58, 5, extended & 0xff] : color;
  return [kind > 1 ? `4:${kind}` : 4, ...longColor];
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
  return written.reverse().join('');
}

const position = (x, y) => `${ESC}[${y + 1};${x + 1}H`;
const internalBuffer = ({ buffers }, { type }) => (type === 'normal' ? buffers.normal : buffers.alt);
const isLineDrawing = (charset) => charset?.q === '─';

function regionSequence({ scrollTop, scrollBottom }, rows) {
  return scrollTop === 0 && scrollBottom === rows - 1 ? '' : `${ESC}[${scrollTop + 1};${scrollBottom + 1}r`;
}

// Prints the character before the cursor once more, which is the only way to a cursor behind the last column. It also
// lets a combining character or a repetition that follows find its base. The style is that of the character.
// `isInserting` tells whether that shifts the rest of the row, which then has to move the other way first.
function printUpTo(core, line, x, row, isInserting = false) {
  const cell = line.getCell(x - 1);
  let col = x - 1;
  while (col > 0 && cell.getWidth() === 0) line.getCell(--col, cell);
  const style = `${styleSequence(cell)}${linkSequence(core, linkId(cell))}`;
  const makeRoom = isInserting ? `${ESC}[${x - col}P` : '';
  return { style, output: `${position(col, row)}${makeRoom}${style}${cell.getChars() || ' '}` };
}

function savedCursorSequence(core, publicBuffer, { cols, rows }) {
  const { savedX, savedY, ybase, savedCurAttrData, savedCharset } = internalBuffer(core, publicBuffer);
  const y = Math.min(Math.max(savedY - ybase, 0), rows - 1);
  const line = publicBuffer.getLine(ybase + y);
  const place =
    savedX < cols ? position(savedX, y) : line ? printUpTo(core, line, cols, y).output : `${position(cols - 1, y)} `;
  const save = isLineDrawing(savedCharset) ? `${ESC}(0${ESC}7${ESC}(B` : `${ESC}7`;
  return `${place}${linkSequence(core, 0)}${styleSequence(savedCurAttrData)}${save}${NO_STYLE}`;
}

// The scroll region moves the cursor, so it comes before the cursors.
function bufferSequence(core, publicBuffer, size, maxLength) {
  return [
    writeRows(core, publicBuffer, size, maxLength),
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
  const { x, y, ybase, scrollTop } = core.buffers.active;
  const { decPrivateModes, modes } = core.coreService;
  const row = decPrivateModes.origin ? Math.max(y - scrollTop, 0) : y;
  const attributes = core._inputHandler._curAttrData;
  const style = `${styleSequence(attributes)}${linkSequence(core, linkId(attributes))}`;
  const charset = charsetSequence(core._charsetService);
  // Any sequence after the last character ends this state, so its style and character set are still the current ones.
  const canBeJoined = x > 0 && core._inputHandler._parser.precedingJoinState !== 0;
  if (x < cols && !canBeJoined) return `${charset}${position(x, row)}${style}`;
  const printed = printUpTo(core, publicBuffer.getLine(ybase + y), x, row, modes.insertMode);
  if (canBeJoined) return `${charset}${printed.output}${printed.style === style ? '' : style}`;
  return hasSavedCharset(core._charsetService)
    ? `${charset}${printed.output}${style}`
    : `${printed.output}${style}${charset}`;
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

module.exports = { RESET, writeSnapshot };
