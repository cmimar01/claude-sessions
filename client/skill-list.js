// The skills of the session that a UI shows, and how it names them.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  const noSkills = 'Noch kein Skill benutzt.';
  const origins = { user: 'Du', claude: 'Claude' };
  const longOrigins = { user: 'von dir getippt', claude: 'von Claude aufgerufen' };

  const skillHistoryTitle = (entries) => (entries ? `Skill-Verlauf (${entries.length})` : 'Skill-Verlauf');
  const twoDigits = (number) => String(number).padStart(2, '0');
  const clockTime = (date) => `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  const dayOf = (date) => `${twoDigits(date.getDate())}.${twoDigits(date.getMonth() + 1)}.`;

  function skillTime(at, now = Date.now()) {
    const date = new Date(at);
    const isToday = date.toDateString() === new Date(now).toDateString();
    return isToday ? clockTime(date) : dayOf(date);
  }

  function skillDetails({ at, by }) {
    const date = new Date(at);
    return `${dayOf(date)}${date.getFullYear()}, ${clockTime(date)} · ${longOrigins[by]}`;
  }

  const firstLine = (text) => text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';

  // `load(id)` resolves to the skills of a session, the oldest first, or to undefined if that has failed. With `delayMs`
  // it waits that long after a change of the session, for a UI in which the user can move through all of them.
  function createSkillList({ load, onChange, delayMs = 0 }) {
    let shownId = null;
    let entries = null;
    // The question that is still open for the shown session, as { isOutdated }.
    let loading = null;
    let timer = null;

    async function refresh() {
      if (loading) {
        loading.isOutdated = true;
        return;
      }
      const current = { isOutdated: false };
      loading = current;
      const loaded = await load(shownId);
      if (loading !== current) return;
      loading = null;
      if (loaded) {
        entries = loaded;
        onChange();
      }
      if (current.isOutdated) void refresh();
    }

    // Null for none.
    function show(id) {
      if (id === shownId) return;
      const wasShown = shownId !== null;
      shownId = id;
      entries = null;
      loading = null;
      clearTimeout(timer);
      if (id === null) return;
      if (delayMs && wasShown) timer = setTimeout(refresh, delayMs);
      else void refresh();
    }

    function handleEvent(event, params) {
      const isNew = event === 'skill-history-changed' && params.id === shownId;
      // A backend that is new to this UI does not report what happens before it was asked.
      const isReconnected = event === 'state' && shownId !== null;
      if (isNew || isReconnected) void refresh();
    }

    return { show, handleEvent, entries: () => entries };
  }

  const skillList = { createSkillList, firstLine, noSkills, origins, skillDetails, skillHistoryTitle, skillTime };
  if (typeof module === 'object') module.exports = skillList;
  else globalThis.skillList = skillList;
})();
