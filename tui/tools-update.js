const messages = require('../client/messages');

const count = (number, one, several) => (number ? [`${number} ${number === 1 ? one : several}`] : []);

function summaryOf({ error, changes, failures, orphaned, outdatedCount }) {
  if (error) return error;
  const parts = [
    ...count(changes.length, 'neue Version', 'neue Versionen'),
    ...count(failures.length, 'Fehler', 'Fehler'),
    ...count(orphaned.length, 'Plugin nicht mehr im Marketplace', 'Plugins nicht mehr im Marketplace'),
    ...count(outdatedCount, 'veraltete Session', 'veraltete Sessions'),
  ];
  if (changes.length) return parts.join(', ');
  return [failures.length ? 'Nichts aktualisiert' : 'Alles war schon aktuell', ...parts].join(', ');
}

// The update of Claude Code and the plugins, which goes on while the user does something else. Its result waits above
// the list until the user wants to see it, as a dialog could appear while they type.
function createToolsUpdate({ client, ask, request, onChange }) {
  // From the key on, before the backend reports the first step.
  let isRequested = false;
  let result = null;

  const isRunning = () => isRequested || client.state.updatingTools;

  // The result comes with the event `update-tools-ended`.
  async function start() {
    isRequested = true;
    result = null;
    onChange();
    await request('update-tools');
    isRequested = false;
    onChange();
  }

  async function showResult() {
    const { title, lines, outdatedCount } = messages.updateResult(result);
    const buttons = messages.updateResultButtons(outdatedCount);
    const isYes = await ask({ message: title, detail: lines.join('\n'), ...buttons });
    const hasSeen = isYes !== null;
    if (hasSeen) result = null;
    if (isYes) await request('restart-outdated');
    onChange();
  }

  function notice() {
    if (isRunning()) {
      const { title, lines } = messages.updateStarted;
      return { title, detail: client.state.toolsProgress ?? lines[0] };
    }
    if (!result) return null;
    // Shorter than the title of the result, as every line here is taken from the list.
    const title = result.error ? messages.updateResult(result).title : 'Tools aktualisiert';
    return { title, detail: summaryOf(result), keyHint: 'P zeigt es', canClose: true };
  }

  return {
    // 'running', 'ended' while there is a result to see, or null.
    phase: () => (isRunning() ? 'running' : result && 'ended'),
    run: () => void (result ? showResult() : start()),
    notice,
    dismiss: () => (result = null),
    handleEvent(event, params) {
      if (event === 'update-tools-progress') result = null;
      if (event !== 'update-tools-ended') return;
      isRequested = false;
      ({ result } = params);
    },
  };
}

module.exports = { createToolsUpdate };
