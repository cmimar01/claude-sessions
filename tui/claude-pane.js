const { createSessionInput, bracketed } = require('../client/session-input');
const { findSession, isRunning } = require('../client/session-list');
const { sessionEnded } = require('../client/messages');
const { createTerminalModel, softColors, standardColors } = require('../backend/terminal-model');
const { createPicture } = require('./claude-picture');
const { modesOf: modesOfTerminal, mouseOf, refusePixels } = require('./xterm-internals');

const RESIZE_INTERVAL_MS = 50;
// Whoever moves through the list does not want to see, and resize, every session on the way.
const PREVIEW_DELAY_MS = 120;
const WHEEL_ROWS = 3;
// As xterm.js numbers them.
const WHEEL_BUTTON = 4;
const wheelActions = { 'wheel-up': 0, 'wheel-down': 1 };
// Before it is decoded.
const MAX_COPY_LENGTH = 1000000;
const cursorKey = /^\x1b\[([ABCDFH])$/;

const isSameSize = (a, b) => a.cols === b.cols && a.rows === b.rows;
const ignoreFailure = () => {};

// The sessions as the right pane shows them: a terminal model for each one that was attached, fed by its snapshot and
// the output that follows. It stays while another session is shown, as in the window. `report(error)` tells the user
// about a session that could not be attached, `onChange` asks for a new drawing. `onCopy(id, data)` gets what the visible
// claude writes into the clipboard, as it is in its OSC 52, and null if that is too long. `onTyped(id)` is called for
// everything that the user types or pastes.
function createClaudePane({ client, onChange, report, onCopy = () => {}, onTyped = () => {} }) {
  const entries = new Map();
  // The session in the pane as { id, size }, null if there is none.
  let shown = null;
  let focusedId = null;
  let previewTimer = null;
  let resizeTimer = null;
  let resizedAt = -Infinity;

  const colors = () => (client.state.store.softTerminal ? softColors : standardColors);

  // The order counts, not the answer. If the backend has gone, so has the session.
  function send(method, params) {
    client.call(method, params).catch(ignoreFailure);
  }

  function modesOf({ model }) {
    return model ? modesOfTerminal(model.term) : {};
  }

  // `attaching` is the open call. `isAttached` says from its answer until the connection ends that the output arrives
  // here. `size` is the one that the backend was last asked for. `model` and `picture` exist from the first answer on.
  function entryOf(id) {
    if (entries.has(id)) return entries.get(id);
    const entry = { id, model: null, picture: null, attaching: null, isAttached: false, size: null, toldFocus: null };
    entry.input = createSessionInput({
      write: (data) => send('write', { id, data }),
      start: () => attach(entry, shown?.id === id ? shown.size : entry.size),
      markWaiting: () => send('mark-waiting', { id }),
      pasteImage: () => send('paste-image', { id }),
      promptHistory: () => client.call('prompt-history', { id }),
      takesInput: () => isRunning(client.state, id) || Boolean(entry.attaching),
      canRecall: () => isRunning(client.state, id) && !client.state.busy.includes(id),
      hasBracketedPaste: () => modesOf(entry).bracketedPasteMode,
      // Before that it is not known what claude has asked for.
      ready: () => entry.attaching,
    });
    entries.set(id, entry);
    return entry;
  }

  // Starts the session if it is not running.
  function attach(entry, size) {
    if (entry.attaching) return;
    entry.size = size;
    const attaching = client
      .attach({ id: entry.id, ...size })
      .catch((error) => error.code !== 'closed' && report(error))
      .then(() => {
        entry.attaching = null;
        fit();
        onChange();
      });
    entry.attaching = attaching;
    onChange();
  }

  function needsAttach(id) {
    const entry = entries.get(id);
    return isRunning(client.state, id) && !entry?.isAttached && !entry?.attaching;
  }

  // The backend and the pseudo terminal change at one moment, and its answer comes at this place of the output. So here
  // the size changes exactly between what was written for the old and for the new one.
  function fit() {
    const entry = shown && entries.get(shown.id);
    if (!entry?.isAttached || entry.attaching || isSameSize(entry.size, shown.size)) return;
    const wait = resizedAt + RESIZE_INTERVAL_MS - performance.now();
    if (wait > 0) {
      resizeTimer ??= setTimeout(() => {
        resizeTimer = null;
        fit();
      }, wait);
      return;
    }
    resizedAt = performance.now();
    const { id, size } = shown;
    entry.size = size;
    const { model } = entry;
    const resizeModel = (_result, error) => {
      if (error || entry.model !== model) return;
      model.resize(size.cols, size.rows);
      entry.picture.renew();
      onChange();
    };
    client.call('resize', { id, ...size }, resizeModel).catch(ignoreFailure);
  }

  // Shows a session in this size, null for none. A session that runs is attached, `isOpen` says at once and not only
  // when the selection has come to rest.
  function show(id, size, isOpen) {
    if (id !== shown?.id) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    shown = id && size ? { id, size } : null;
    if (!shown) return;
    if (!needsAttach(id)) fit();
    else if (isOpen) attach(entryOf(id), size);
    else {
      previewTimer ??= setTimeout(() => {
        previewTimer = null;
        if (shown && needsAttach(shown.id)) attach(entryOf(shown.id), shown.size);
      }, PREVIEW_DELAY_MS).unref();
    }
  }

  // Starts it if it is not running.
  function open(id, size) {
    show(id, size, true);
    if (!isRunning(client.state, id)) attach(entryOf(id), size);
  }

  function print(entry, data) {
    try {
      entry.model.write(data);
    } catch {
      // The model goes on with the next output, and the backend has logged the same error.
    }
    refusePixels(entry.model.term);
    entry.picture.changed();
    tellFocus(entry);
  }

  const showEnd = (entry) => print(entry, `\r\n\x1b[33m${sessionEnded}\x1b[0m\r\n`);

  // Claude is told once after it has asked for it, and then each change.
  function tellFocus(entry) {
    if (!modesOf(entry).sendFocus) {
      entry.toldFocus = null;
      return;
    }
    const hasFocus = entry.id === focusedId;
    if (!entry.isAttached || entry.toldFocus === hasFocus) return;
    entry.toldFocus = hasFocus;
    send('write', { id: entry.id, data: hasFocus ? '\x1b[I' : '\x1b[O' });
  }

  function setFocus(id) {
    if (id === focusedId) return;
    focusedId = id;
    entries.forEach(tellFocus);
  }

  function createModel(entry, size) {
    const { id } = entry;
    entry.model = createTerminalModel({
      ...size,
      colors,
      // Each answer on its own, or the backend does not recognise it.
      onReply: (data) => send('write', { id, data }),
    });
    // The older form of the reports of the mouse.
    entry.model.term.onBinary((data) => send('write', { id, data }));
    // Whatever it is, it goes no further from here. A program that wants to read gets no answer.
    entry.model.term.parser.registerOscHandler(52, (data) => {
      entry.copied = data.length > MAX_COPY_LENGTH ? null : data;
      return true;
    });
    entry.picture = createPicture(entry.model, onChange);
  }

  // The snapshot only fits the size it was made at. It starts with a reset.
  function showScreen({ id, snapshot, cols, rows, running }) {
    const entry = entries.get(id);
    if (!entry) return;
    if (entry.model) entry.model.resize(cols, rows);
    else createModel(entry, { cols, rows });
    entry.isAttached = true;
    entry.toldFocus = null;
    print(entry, snapshot);
    entry.copied = undefined;
    entry.model.term.scrollToBottom();
    entry.picture.renew();
    if (!running) showEnd(entry);
  }

  // Only the last one of a piece of output.
  function passOnCopy(entry) {
    const { id, copied } = entry;
    entry.copied = undefined;
    if (copied !== undefined && shown?.id === id) onCopy(id, copied);
  }

  function printOutput({ id, data }) {
    const entry = entries.get(id);
    if (!entry?.isAttached) return;
    print(entry, data);
    passOnCopy(entry);
  }

  function dispose(entry) {
    entries.delete(entry.id);
    entry.picture?.dispose();
    entry.model?.dispose();
  }

  function removeOld() {
    const isActive = ({ id }) => {
      const session = findSession(client.state, id);
      return Boolean(session) && !session.archived;
    };
    [...entries.values()].filter((entry) => !isActive(entry)).forEach(dispose);
  }

  function showLoss(before) {
    entries.forEach((entry) => {
      if (entry.isAttached && isRunning(before, entry.id)) showEnd(entry);
      entry.isAttached = false;
    });
  }

  const handlers = {
    screen: showScreen,
    'pty-data': printOutput,
    'pty-exit': ({ id }) => entries.get(id)?.isAttached && showEnd(entries.get(id)),
    'list-changed': removeOld,
    state: removeOld,
    close: (_params, before) => showLoss(before),
  };

  // What is typed belongs to the end of the output.
  function toEnd({ id, model, picture }) {
    onTyped(id);
    const buffer = model?.term.buffer.active;
    if (!buffer || buffer.viewportY === buffer.baseY) return;
    model.term.scrollToBottom();
    picture.renew();
  }

  // `raw` is what a terminal sends as long as claude has not asked for the other form of the cursor keys.
  function type(id, raw) {
    const entry = entryOf(id);
    toEnd(entry);
    if (!cursorKey.test(raw)) entry.input.type(raw);
    else entry.input.type(() => (modesOf(entry).applicationCursorKeys ? raw.replace('[', 'O') : raw));
  }

  function pressKey(id, { name, ctrl, alt, shift, raw }) {
    // Nobody knows what it would do.
    if (name === 'unknown') return;
    const { input } = entryOf(id);
    const isOnly = (modifier) => modifier && [ctrl, alt, shift].filter(Boolean).length === 1;
    const historyStep = { up: 1, down: -1 }[name];
    if (name === 'enter' && (isOnly(ctrl) || isOnly(shift))) input.insertNewline();
    else if (historyStep && (isOnly(alt) || isOnly(ctrl))) input.recall(historyStep);
    else if (name === 'f' && isOnly(ctrl)) input.openSearch();
    else if (name === 'v' && isOnly(alt)) input.pasteImage();
    else {
      type(id, raw);
      return;
    }
    toEnd(entryOf(id));
  }

  // Windows Terminal pastes nothing if there is an image.
  function paste(id, text) {
    const entry = entryOf(id);
    toEnd(entry);
    if (!text) {
      entry.input.pasteImage();
      return;
    }
    // Line breaks as the key would send them. An escape character could end the paste, the rest would be keys.
    const typed = text.replace(/\r?\n/g, '\r').replaceAll('\x1b', '␛');
    entry.input.type(() => (modesOf(entry).bracketedPasteMode ? bracketed(typed) : typed));
  }

  // A claude that has ended leaves its modes behind.
  const wantsMouse = ({ id, model }) =>
    mouseOf(model.term).areMouseEventsActive && isRunning(client.state, id);

  // What the mouse needs of a session, null as long as nothing of it is known here. `takesMouse` says that claude wants
  // to have the mouse, and can get it.
  function terminalOf(id) {
    const entry = entries.get(id);
    if (!entry?.model) return null;
    const { model, picture, isAttached } = entry;
    return { term: model.term, renew: picture.renew, takesMouse: isAttached && wantsMouse(entry) };
  }

  // `x` and `y` count from the first cell of the pane.
  function turnWheel(id, { action, x, y, ctrl, alt, shift }) {
    const entry = entries.get(id);
    if (!entry?.model) return;
    const { model, picture, isAttached } = entry;
    const { term } = model;
    if (wantsMouse(entry)) {
      const place = { col: x, row: y, x: 0, y: 0 };
      if (isAttached) {
        mouseOf(term).triggerMouseEvent({ ...place, button: WHEEL_BUTTON, action: wheelActions[action], ctrl, alt, shift });
      }
    } else if (term.buffer.active.type === 'alternate') type(id, action === 'wheel-up' ? '\x1b[A' : '\x1b[B');
    else {
      term.scrollLines(action === 'wheel-up' ? -WHEEL_ROWS : WHEEL_ROWS);
      picture.renew();
    }
  }

  return {
    show,
    open,
    setFocus,
    handleEvent: (event, params, before) => handlers[event]?.(params, before),
    type,
    pressKey,
    paste,
    turnWheel,
    terminalOf,
    // Null as long as nothing of the session is known here.
    pictureOf: (id) => entries.get(id)?.picture?.current() ?? null,
    isStarting: (id) => Boolean(entries.get(id)?.attaching),
  };
}

module.exports = { createClaudePane };
