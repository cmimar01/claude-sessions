const { createKeyReader } = require('./keys');

const MOUSE_ON = '\x1b[?1000h\x1b[?1002h';
const MOUSE_OFF = '\x1b[?1003l\x1b[?1002l\x1b[?1000l';
// Every movement, not only with a button held. Without it the others have to be asked for again.
const MOVEMENT_ON = '\x1b[?1003h';
const MOVEMENT_OFF = `\x1b[?1003l${MOUSE_ON}`;
const isWindows = process.platform === 'win32';

// Modes in which the terminal tells Shift+Enter from Enter. Terminals that do not know theirs ignore it.
const keyModes = {
  win32: { on: '\x1b[?9001h', off: '\x1b[?9001l' },
  // 1 tells the keys apart, 4 adds the shifted character. Without it Alt+Shift+7 could not be sent on as Alt+/.
  kitty: { on: '\x1b[>5u', off: '\x1b[<u' },
  none: { on: '', off: '' },
};

// The console that Windows itself brings along takes almost 1 ms for each pasted character in this mode. Windows
// Terminal has its own one, and is the terminal that sends the keys this way. Visual Studio Code inherits its variable.
function defaultKeyMode(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'kitty';
  return env.WT_SESSION && env.TERM_PROGRAM !== 'vscode' ? 'win32' : 'none';
}

// Control characters would end the sequence and let the rest act as another one.
const titleSequence = (text) => `\x1b]0;${text.replace(/[\0-\x1f\x7f-\x9f]/g, '')}\x07`;

// Asks the terminal to put a text into the clipboard, also through SSH. Nothing is ever read from there.
const copySequence = (text) => `\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`;

// Windows knows the title that was there before. Elsewhere only the terminal does, if it can keep it.
const keepTitle = isWindows ? '' : '\x1b[22;0t';
const restoreTitle = () => (isWindows ? titleSequence(process.title) : '\x1b[23;0t');

// Gives the terminal back. To be made before the terminal is taken over, as it contains the title of that time.
// The Kitty protocol has a state of its own for each screen, so it is on only while the alternate one is shown. The end
// of a synchronized update comes first, since the process can have ended within one.
function resetSequence(keyMode = defaultKeyMode()) {
  return (
    `\x1b[?2026l${keyModes[keyMode].off}${MOUSE_OFF}\x1b[?1006l\x1b[?1004l\x1b[?2004l` +
    `\x1b[0m\x1b[0 q\x1b[?25h\x1b[?1049l${restoreTitle()}`
  );
}

// Takes over the terminal until `close`, and at the latest until the process ends in a way that it notices.
function createTerminal({ input, output, onInput, onResize, keyMode = defaultKeyMode() }) {
  const reset = resetSequence(keyMode);
  let isClosed = false;
  let isMovementOn = false;
  const reader = createKeyReader({
    onInput: (event) => !isClosed && onInput(event),
    hasWin32Input: keyMode === 'win32',
  });

  const size = () => ({ cols: output.columns || 80, rows: output.rows || 24 });
  const handleResize = () => onResize(size());
  // It is closed after the terminal has gone too. Then nobody is left to be told.
  const ignoreError = () => {};

  // Node.js writes to a terminal synchronously on every platform. So nothing is lost if the process ends right after.
  function write(text) {
    if (!isClosed) output.write(text);
  }

  function trackMovement(isOn) {
    if (isOn === isMovementOn) return;
    isMovementOn = isOn;
    write(isOn ? MOVEMENT_ON : MOVEMENT_OFF);
  }

  function close() {
    if (isClosed) return;
    output.write(reset);
    isClosed = true;
    process.off('exit', close);
    output.off('resize', handleResize);
    input.off('data', reader.write);
    reader.end();
    try {
      input.setRawMode(false);
    } catch {
      // The terminal has gone.
    }
    input.pause();
  }

  process.on('exit', close);
  input.on('error', ignoreError);
  output.on('error', ignoreError);
  output.on('resize', handleResize);
  input.setRawMode(true);
  input.on('data', reader.write);
  write(`${keepTitle}\x1b[?1049h${MOUSE_ON}\x1b[?1006h\x1b[?1004h\x1b[?2004h${keyModes[keyMode].on}`);

  return {
    size,
    write,
    setTitle: (text) => write(titleSequence(text)),
    copy: (text) => write(copySequence(text)),
    trackMovement,
    // Without the mouse the terminal itself can select text.
    suspendMouse: (isSuspended) => write(isSuspended ? MOUSE_OFF : MOUSE_ON),
    close,
  };
}

module.exports = { createTerminal, defaultKeyMode, resetSequence };
