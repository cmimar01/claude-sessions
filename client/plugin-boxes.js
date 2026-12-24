// What the boxes of the plugins show, and how a UI names it. A panel is as backend/plugins/components.js checks it.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  const twoDigits = (number) => String(number).padStart(2, '0');
  const clockTime = (date) => `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  const dayOf = (date) => `${twoDigits(date.getDate())}.${twoDigits(date.getMonth() + 1)}.`;

  function shortTime(at, now = Date.now()) {
    const date = new Date(at);
    const isToday = date.toDateString() === new Date(now).toDateString();
    return isToday ? clockTime(date) : dayOf(date);
  }

  function fullTime(at) {
    const date = new Date(at);
    return `${dayOf(date)}${date.getFullYear()}, ${clockTime(date)}`;
  }

  const firstLine = (text) => text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';

  // The parts of a row as { text, tone }.
  function partsOf({ parts }, now) {
    return parts
      .map((part) => ({ text: part.type === 'time' ? shortTime(part.at, now) : part.text, tone: part.tone ?? null }))
      .filter(({ text }) => text);
  }

  // What there is no room for in the row itself.
  function detailsOf({ parts, hint }) {
    const times = parts.filter(({ type }) => type === 'time').map(({ at }) => fullTime(at));
    const texts = parts.filter(({ type }) => type !== 'time').map(({ text }) => text);
    return [...times, ...(hint ? [hint] : texts)].filter(Boolean).join(' · ');
  }

  // The button that a key presses: one of the row comes before one of the whole box.
  function buttonFor(panel, row, key) {
    return [...(row?.buttons ?? []), ...(panel?.buttons ?? [])].find((button) => button.key === key);
  }

  // `load(id)` resolves to the panel for a session, or to undefined if that has failed.
  function createLoader({ load, onChange, delayMs }) {
    // Undefined as long as nothing was shown.
    let shownId;
    // Undefined until it is known, null for no box.
    let panel;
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
      if (loaded !== undefined) {
        panel = loaded;
        onChange();
      }
      if (current.isOutdated) void refresh();
    }

    function show(id) {
      if (id === shownId) return;
      const wasShown = shownId !== undefined;
      shownId = id;
      panel = undefined;
      loading = null;
      clearTimeout(timer);
      if (delayMs && wasShown) timer = setTimeout(refresh, delayMs);
      else void refresh();
    }

    function stop() {
      loading = null;
      clearTimeout(timer);
    }

    return { show, refresh, stop, panel: () => panel, shownId: () => shownId };
  }

  // The boxes of the plugins that are on. `load(plugin, id)` asks for one. With `delayMs` it waits that long after a
  // change of the session, for a UI in which the user can move through all of them.
  function createPluginBoxes({ ui, load, onChange, delayMs = 0 }) {
    const loaders = new Map();
    let plugins = [];

    // `sessionId` is null for none.
    function show(allPlugins, sessionId) {
      plugins = allPlugins.filter(({ isEnabled }) => isEnabled);
      const ids = new Set(plugins.map(({ id }) => id));
      [...loaders.keys()].filter((id) => !ids.has(id)).forEach((id) => {
        loaders.get(id).stop();
        loaders.delete(id);
      });
      plugins.forEach(({ id, scope }) => {
        if (!loaders.has(id)) loaders.set(id, createLoader({ load: (shown) => load(id, shown), onChange, delayMs }));
        // One that is the same for all sessions is not loaded again with each of them.
        loaders.get(id).show(scope === 'session' ? sessionId : null);
      });
    }

    function handleEvent(event, params) {
      // A backend that is new to this UI does not report what happens before it was asked.
      if (event === 'state') loaders.forEach((loader) => void loader.refresh());
      if (event !== 'plugin-changed') return;
      const loader = loaders.get(params.plugin);
      if (loader && (params.id === null || params.id === loader.shownId())) void loader.refresh();
    }

    // As { id, name, title, isOpen, panel, sessionId }.
    function boxes() {
      return plugins
        .map(({ id, name, isOpen }) => {
          const loader = loaders.get(id);
          const panel = loader.panel();
          return { id, name, title: panel?.title || name, isOpen: isOpen[ui], panel, sessionId: loader.shownId() };
        })
        .filter(({ panel }) => panel !== null);
    }

    return { show, handleEvent, boxes };
  }

  const pluginBoxes = { buttonFor, createPluginBoxes, detailsOf, firstLine, partsOf };
  if (typeof module === 'object') module.exports = pluginBoxes;
  else globalThis.pluginBoxes = pluginBoxes;
})();
