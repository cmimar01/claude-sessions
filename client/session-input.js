// What is typed into a session, for every UI. Loaded with `require` and as a script in the window, hence the function
// around everything.
(() => {
  // Claude Code submits on CR, also with Ctrl or Shift. LF (Ctrl+J) inserts a line break.
  const newline = '\n';
  const interruptKeys = ['\x1b', '\x03'];
  const transcriptModeKey = '\x0f';
  const transcriptModeDelayMs = 100;
  const killLinePair = '\x0b\x15';
  const killLinePairsPerChunk = 5;
  const killChunks = 10;
  const killPauseMs = 15;
  const pasteDelayMs = 50;

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const bracketed = (text) => `\x1b[200~${text}\x1b[201~`;

  // Everything goes out in the order in which it was typed, also behind keys that need some time. What the session is:
  // - `takesInput()`: it has a process or is about to get one. If not, Enter calls `start()`.
  // - `canRecall()`: claude is there and does not work
  // - `ready()`: a promise if its state is not known yet, otherwise null
  // - `hasBracketedPaste()`: claude has asked for it
  // `write`, `markWaiting`, `pasteImage` and `promptHistory` are the methods of the backend for this session.
  function createSessionInput({
    write,
    start,
    markWaiting,
    pasteImage,
    promptHistory,
    takesInput,
    canRecall,
    hasBracketedPaste,
    ready = () => null,
  }) {
    const steps = [];
    let isRunning = false;
    let lastRun = Promise.resolve();
    let history = null;
    let historyIndex = -1;

    async function runSteps() {
      isRunning = true;
      while (steps.length) {
        const step = steps.shift();
        try {
          const waiting = ready();
          if (waiting) await waiting;
          const result = step();
          if (result) await result;
        } catch {
          // The one who failed has told the user. The next keys do not depend on it.
        }
      }
      isRunning = false;
    }

    // Runs it before this returns if nothing is waiting.
    function inOrder(step) {
      steps.push(step);
      if (!isRunning) lastRun = runSteps();
    }

    function send(data) {
      history = null;
      historyIndex = -1;
      if (data === '\r' && !takesInput()) {
        start();
        return;
      }
      if (interruptKeys.includes(data) && takesInput()) markWaiting();
      write(data);
    }

    async function replaceLine(text) {
      for (let chunk = 0; chunk < killChunks; chunk++) {
        write(killLinePair.repeat(killLinePairsPerChunk));
        await pause(killPauseMs);
      }
      await pause(pasteDelayMs);
      if (text && hasBracketedPaste()) write(bracketed(text));
    }

    async function recall(step) {
      if (!canRecall()) return;
      history ??= await promptHistory();
      if (!history) return;
      const index = Math.max(-1, Math.min(historyIndex + step, history.length - 1));
      if (index === historyIndex) return;
      historyIndex = index;
      await replaceLine(index === -1 ? '' : history[index]);
    }

    async function openSearch() {
      if (!takesInput()) return;
      write(transcriptModeKey);
      await pause(transcriptModeDelayMs);
      write('/');
    }

    return {
      // `data` is what a terminal would send, or a function that gives it once it is its turn.
      type: (data) => inOrder(() => send(typeof data === 'function' ? data() : data)),
      insertNewline: () => inOrder(() => void write(newline)),
      pasteImage: () => inOrder(() => void pasteImage()),
      openSearch: () => inOrder(openSearch),
      // 1 for the prompt before, -1 for the one after.
      recall: (step) => inOrder(() => recall(step)),
      // Resolves when nothing is waiting any more.
      settled: () => lastRun,
    };
  }

  const sessionInput = { bracketed, createSessionInput };
  if (typeof module === 'object') module.exports = sessionInput;
  else globalThis.sessionInput = sessionInput;
})();
