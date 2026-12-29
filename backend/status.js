// Claude can go on with other tools while its question is open.
const QUESTION_TOOL = 'AskUserQuestion';
const MAIN = 'main';

function createStatus({ emit, isRunning, onWorkingChange, onNewPermission = () => {} }) {
  const busyIds = new Set();
  const attentionIds = new Set();
  // For each session the open ones by who asks: MAIN, the id of an agent, or null if that is not known.
  const permissions = new Map();
  let idInView = null;

  function sendBusy() {
    emit('busy-changed', { ids: [...busyIds] });
  }

  // One for each session, the latest.
  const permissionEntries = () => [...permissions.values()].map((asked) => [...asked.values()].at(-1));

  function sendPermissions() {
    emit('permissions-changed', { entries: permissionEntries() });
  }

  function setAttention(id, needsAttention) {
    if (needsAttention === attentionIds.has(id)) return;
    if (needsAttention) attentionIds.add(id);
    else attentionIds.delete(id);
    emit('attention-changed', { ids: [...attentionIds] });
  }

  function changeBusy(id, busy) {
    const wasWorking = busyIds.size > 0;
    if (busy) busyIds.add(id);
    else busyIds.delete(id);
    const isWorking = busyIds.size > 0;
    if (isWorking !== wasWorking) onWorkingChange(isWorking);
    sendBusy();
  }

  // The hook of a process that was just ended can still arrive. Nothing would ever clear the state it sets.
  function setBusy(id, busy) {
    if (busy === busyIds.has(id) || (busy && !isRunning(id))) return;
    changeBusy(id, busy);
    setAttention(id, !busy && isRunning(id) && id !== idInView);
  }

  function setPermission(id, tool, summary, asker = MAIN) {
    if (!isRunning(id)) return;
    const asked = permissions.get(id) ?? new Map();
    const isNew = !asked.has(asker);
    const entry = { id, tool, summary, since: Date.now() };
    asked.delete(asker);
    asked.set(asker, entry);
    permissions.set(id, asked);
    sendPermissions();
    if (isNew) onNewPermission(entry);
  }

  function clearPermission(id) {
    if (permissions.delete(id)) sendPermissions();
  }

  // A tool has run, so what its user was asked before is answered. Agents work on in the background while claude or
  // another agent still waits.
  function noteToolEnd(id, tool, asker = MAIN) {
    const asked = permissions.get(id);
    if (!asked) return;
    const isOpen = asked.get(asker)?.tool === QUESTION_TOOL && tool !== QUESTION_TOOL;
    const isAnswered = !isOpen && asked.delete(asker);
    const wasUnknown = asked.delete(null);
    if (!isAnswered && !wasUnknown) return;
    if (asked.size === 0) permissions.delete(id);
    sendPermissions();
  }

  function setView({ id, focused }) {
    idInView = focused ? id : null;
    if (idInView) setAttention(idInView, false);
  }

  function end(id, { keepsAttention = false } = {}) {
    if (busyIds.has(id)) changeBusy(id, false);
    if (!keepsAttention) setAttention(id, false);
    clearPermission(id);
  }

  return {
    setBusy,
    setPermission,
    clearPermission,
    noteToolEnd,
    setView,
    end,
    isBusy: (id) => busyIds.has(id),
    hasPermission: (id) => permissions.has(id),
    snapshot: () => ({ busy: [...busyIds], attention: [...attentionIds], permissions: permissionEntries() }),
  };
}

module.exports = { createStatus };
