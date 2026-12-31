// What a terminal says by itself: focus, mouse and its answers to queries. All else comes from the user.
const reports = /^(?:\x1b\[[IO]|\x1b\[<[\d;]+[Mm]|\x1b\[[?>][\d;$]*[a-zA-Z]|\x1b\[[\d;]*[Rnt]|(?:\x1b\]|\x1bP)[^\x07\x1b]*(?:\x07|\x1b\\))+$/;
const submitted = new Set(['SessionStart', 'UserPromptSubmit']);

// Whether something may stand in the prompt box of a session. Nobody can ask claude, but every key goes through here,
// and its hooks tell what it has taken. In doubt the box is not empty.
function createPromptBoxes() {
  // `isReady` once claude has said that it has started. `input` is 'none', 'typed' or 'sent': ended by a return that
  // claude has not confirmed yet, as it can also have meant a menu.
  const boxes = new Map();
  const waiting = new Map();

  function noteInput(id, data) {
    const box = boxes.get(id);
    if (box && !reports.test(data)) box.input = data.endsWith('\r') ? 'sent' : 'typed';
  }

  function noteHook(id, name) {
    const box = boxes.get(id);
    if (!box || !submitted.has(name)) return;
    box.isReady = true;
    if (box.input === 'sent') box.input = 'none';
    if (name === 'UserPromptSubmit') waiting.get(id)?.(true);
  }

  // Resolves to whether claude takes a prompt in this time.
  function nextPrompt(id, timeoutMs) {
    return new Promise((resolve) => {
      const settle = (isTaken) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(isTaken);
      };
      const timer = setTimeout(() => settle(false), timeoutMs);
      waiting.set(id, settle);
    });
  }

  return {
    start: (id) => boxes.set(id, { isReady: false, input: 'none' }),
    noteInput,
    noteHook,
    nextPrompt,
    isReady: (id) => boxes.get(id)?.isReady ?? false,
    isEmpty: (id) => boxes.get(id)?.input === 'none',
    remove: (id) => boxes.delete(id),
  };
}

module.exports = { createPromptBoxes };
