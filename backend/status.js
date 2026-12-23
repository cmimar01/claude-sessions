function createStatus({ emit, isRunning, onWorkingChange, onNewPermission = () => {} }) {
  const busyIds = new Set();
  const attentionIds = new Set();
  const permissions = new Map();
  let idInView = null;

  function sendBusy() {
    emit('busy-changed', { ids: [...busyIds] });
  }

  function sendPermissions() {
    emit('permissions-changed', { entries: [...permissions.values()] });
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

  function setPermission(id, tool, summary) {
    if (!isRunning(id)) return;
    const isNew = !permissions.has(id);
    const entry = { id, tool, summary, since: Date.now() };
    permissions.set(id, entry);
    sendPermissions();
    if (isNew) onNewPermission(entry);
  }

  function clearPermission(id) {
    if (permissions.delete(id)) sendPermissions();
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
    setView,
    end,
    isBusy: (id) => busyIds.has(id),
    hasPermission: (id) => permissions.has(id),
    snapshot: () => ({ busy: [...busyIds], attention: [...attentionIds], permissions: [...permissions.values()] }),
  };
}

module.exports = { createStatus };
