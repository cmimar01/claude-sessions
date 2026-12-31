const { describeError } = require('./log');
const { createScreen } = require('./screens');
const { RESET } = require('./snapshot');

// Whoever asks its terminal waits only briefly. Later the answer would arrive as if the user had typed it.
const REPLY_TIMEOUT_MS = 5000;

// Answers to the same query look alike, only the numbers differ.
const kindOfReply = (data) => data.replace(/rgb:.*/, '').replace(/\d+/g, '');

// The screens of the sessions and what of them goes to the connected UI: output and end of a session only after the
// answer to its `attach`, and then all of it. The UI also answers the queries in that output. For sessions that it has
// not attached, and as long as there is no UI, the screen answers through `input`.
function createDisplays({ emit, input, colors, log, openScreen = createScreen }) {
  const screens = new Map();
  // The sessions the connected UI has attached. `held` is what has to wait for the answer to `attach`.
  const viewers = new Map();

  function open(id, { cols, rows }) {
    if (screens.has(id)) screens.get(id).resize(cols, rows);
    else screens.set(id, openScreen({ cols, rows, colors, onReply: (data) => reply(id, data) }));
  }

  function resize(id, { cols, rows }) {
    screens.get(id)?.resize(cols, rows);
  }

  function reply(id, data) {
    const viewer = viewers.get(id);
    if (viewer) viewer.unanswered.push({ data, at: Date.now() });
    else input(id, data);
  }

  // The UI has gone before it could answer.
  function answerFor(id, { unanswered }) {
    unanswered.filter(({ at }) => Date.now() - at < REPLY_TIMEOUT_MS).forEach(({ data }) => input(id, data));
  }

  function send(id, event, params) {
    const viewer = viewers.get(id);
    if (!viewer) return;
    if (viewer.held) viewer.held.push([event, params]);
    else emit(event, params);
  }

  function print(id, data) {
    try {
      screens.get(id).write(data);
    } catch (error) {
      log(`Ausgabe von Eintrag ${id} nicht ganz gelesen: ${describeError(error)}`);
    }
    const viewer = viewers.get(id);
    if (viewer) viewer.unanswered = viewer.unanswered.filter(({ at }) => Date.now() - at < REPLY_TIMEOUT_MS);
    send(id, 'pty-data', { id, data });
  }

  function reportExit(id) {
    send(id, 'pty-exit', { id });
  }

  // Input from the UI, which can be its answer to a query.
  function noteInput(id, data) {
    const unanswered = viewers.get(id)?.unanswered ?? [];
    const index = unanswered.findIndex((entry) => kindOfReply(entry.data) === kindOfReply(data));
    if (index !== -1) unanswered.splice(index, 1);
  }

  // Without a snapshot the UI starts with an empty terminal and still gets everything that follows.
  async function snapshotOf(id) {
    try {
      return await screens.get(id).snapshot();
    } catch (error) {
      log(`Bildschirm von Eintrag ${id} nicht lesbar: ${describeError(error)}`);
      return RESET;
    }
  }

  // Resolves to the snapshot. What the session prints from this call on follows after the answer: that one is written
  // before the event loop goes on, `setImmediate` comes later.
  async function attach(id) {
    const previous = viewers.get(id);
    // Attached twice at once: the UI never gets what was held for the first time.
    if (previous?.held) answerFor(id, previous);
    const viewer = { held: [], unanswered: previous && !previous.held ? previous.unanswered : [] };
    viewers.set(id, viewer);
    const snapshot = await snapshotOf(id);
    setImmediate(() => {
      if (viewers.get(id) !== viewer) return;
      const { held } = viewer;
      viewer.held = null;
      held.forEach(([event, params]) => emit(event, params));
    });
    return snapshot;
  }

  function detachAll() {
    const left = [...viewers];
    viewers.clear();
    left.forEach(([id, viewer]) => answerFor(id, viewer));
  }

  // Before a new process starts where another one has ended. What that one has shown stays in the scrollback. A UI that
  // has attached gets the same output.
  function startOver(id) {
    if (!screens.has(id)) return;
    print(id, screens.get(id).freshStart());
    const viewer = viewers.get(id);
    if (viewer) viewer.unanswered = [];
  }

  function remove(id) {
    screens.get(id)?.dispose();
    screens.delete(id);
    viewers.delete(id);
  }

  const takesPaste = (id) => screens.get(id)?.takesPaste() ?? false;

  return { open, takesPaste, resize, print, reportExit, noteInput, attach, detachAll, startOver, remove };
}

module.exports = { createDisplays };
