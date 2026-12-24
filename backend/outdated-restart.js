const { describeError } = require('./log');

// Restarts the sessions whose claude has started with an older state. Those that are working or waiting for a
// permission follow at the end of their reply.
function createOutdatedRestart({ startupContext, sessions, status, log }) {
  const afterReply = new Set();

  const isOutdated = (id) => startupContext.outdatedIds().includes(id);

  function restartOrWait(id) {
    if (status.isBusy(id) || status.hasPermission(id)) {
      afterReply.add(id);
      return;
    }
    try {
      sessions.restartInBackground(id);
    } catch (error) {
      log(`Neustart von Eintrag ${id} fehlgeschlagen: ${describeError(error)}`);
    }
  }

  // Resolves to the number of sessions that restart now or after their reply.
  async function restartAll() {
    await startupContext.check();
    const ids = startupContext.outdatedIds();
    for (const id of ids) {
      if (isOutdated(id)) restartOrWait(id);
      // Each start blocks for a moment. In between the other sessions get their turn, so the state can change.
      await new Promise(setImmediate);
    }
    return ids.length;
  }

  // Nobody waits for this, so it must not throw.
  async function onReplyEnd(id) {
    if (!afterReply.delete(id)) return;
    await startupContext.check();
    if (isOutdated(id)) restartOrWait(id);
  }

  return { restartAll, onReplyEnd };
}

module.exports = { createOutdatedRestart };
