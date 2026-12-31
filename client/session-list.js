// What a UI shows of the sessions and offers for them. `state` is the answer to `list`, kept current with `applyEvent`.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  const emptyState = {
    store: { defaultCwd: '', sessions: [] },
    running: [],
    busy: [],
    attention: [],
    permissions: [],
    outdated: [],
    updatingTools: false,
    toolsProgress: null,
    appUpdate: null,
    plugins: [],
    canRunAsAdmin: false,
    warning: null,
  };

  // `close` is not an event of the backend: the connection reports it when the backend has gone.
  const changes = {
    'list-changed': ({ store }) => ({ store }),
    'running-changed': ({ ids }) => ({ running: ids }),
    'busy-changed': ({ ids }) => ({ busy: ids }),
    'attention-changed': ({ ids }) => ({ attention: ids }),
    'permissions-changed': ({ entries }) => ({ permissions: entries }),
    'outdated-changed': ({ ids }) => ({ outdated: ids }),
    'update-tools-progress': ({ text }) => ({ updatingTools: true, toolsProgress: text }),
    'update-tools-ended': () => ({ updatingTools: false, toolsProgress: null }),
    'app-update-changed': (appUpdate) => ({ appUpdate }),
    'plugins-changed': ({ plugins }) => ({ plugins }),
    close: () => {
      const { store, plugins, canRunAsAdmin, warning, ...nothingRuns } = emptyState;
      return nothingRuns;
    },
  };

  function applyEvent(state, event, params) {
    return Object.hasOwn(changes, event) ? { ...state, ...changes[event](params) } : state;
  }

  const lastActivity = (session) => session.lastPromptAt ?? session.createdAt;
  const archivedSince = (session) => session.archivedAt ?? lastActivity(session);
  const latestFirst = (timeOf) => (a, b) => timeOf(b).localeCompare(timeOf(a));

  function matchesFilter(session, terms) {
    const tags = (session.tags ?? []).map((tag) => tag.toLowerCase());
    const text = [session.name, session.note ?? '', session.cwd, ...tags].join('\n').toLowerCase();
    return terms.every((term) =>
      term.startsWith('#') ? tags.some((tag) => tag.startsWith(term.slice(1))) : text.includes(term),
    );
  }

  function visibleSessions({ store }, filterText) {
    const terms = filterText.toLowerCase().split(/\s+/).filter(Boolean);
    const matching = store.sessions.filter((session) => matchesFilter(session, terms));
    return {
      active: matching.filter((session) => !session.archived).sort(latestFirst(lastActivity)),
      archived: matching.filter((session) => session.archived).sort(latestFirst(archivedSince)),
    };
  }

  function findSession({ store }, id) {
    return store.sessions.find((session) => session.id === id);
  }

  const isRunning = ({ running }, id) => running.includes(id);
  const hasPermission = ({ permissions }, id) => permissions.some((entry) => entry.id === id);

  // Null if the session has no process.
  function sessionState(state, id) {
    if (!isRunning(state, id)) return null;
    if (hasPermission(state, id)) return 'permission';
    if (state.busy.includes(id)) return 'busy';
    if (state.attention.includes(id)) return 'attention';
    return 'running';
  }

  function allowedActions(state, id) {
    const session = findSession(state, id);
    if (!session) return new Set();
    const isActive = !session.archived;
    const actions = {
      rename: true,
      note: true,
      tags: true,
      'copy-resume': true,
      'open-folder': true,
      'open-link': Boolean(session.link),
      restart: isActive,
      stop: isRunning(state, id),
      'set-cwd': true,
      fork: isActive,
      'restart-outdated': state.outdated.length > 0,
      archive: isActive,
      restore: !isActive,
      remove: true,
    };
    return new Set(Object.keys(actions).filter((action) => actions[action]));
  }

  function openPermissions(state) {
    return state.permissions.filter(({ id }) => findSession(state, id)).sort((a, b) => a.since - b.since);
  }

  // The session after `id` in the order in which they want an answer, null if there is no other one.
  function nextWaiting(state, id) {
    const withPermission = openPermissions(state).map((entry) => entry.id);
    const done = visibleSessions(state, '').active.map((session) => session.id);
    const waiting = [...withPermission, ...done.filter((other) => sessionState(state, other) === 'attention')];
    const next = waiting[(waiting.indexOf(id) + 1) % waiting.length];
    return next === undefined || next === id ? null : next;
  }

  function waitingCounts(state) {
    return {
      permissions: state.permissions.length,
      attention: state.attention.filter((id) => !hasPermission(state, id)).length,
    };
  }

  function countText({ permissions, attention }) {
    const parts = [];
    if (permissions) parts.push(`${permissions} ${permissions === 1 ? 'Freigabe' : 'Freigaben'}`);
    if (attention) parts.push(`${attention} neu`);
    return parts.join(' · ');
  }

  function waitingTime(since, now = Date.now()) {
    const minutes = Math.floor((now - since) / 60000);
    if (minutes < 1) return 'gerade eben';
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h`;
  }

  // Claude can ask again before the first question is answered. Only the first one is worth a notification.
  function newPermissions(before, after) {
    return after.permissions.filter(({ id }) => !hasPermission(before, id));
  }

  const sessionList = {
    allowedActions,
    applyEvent,
    countText,
    emptyState,
    findSession,
    isRunning,
    newPermissions,
    nextWaiting,
    openPermissions,
    sessionState,
    visibleSessions,
    waitingCounts,
    waitingTime,
  };
  if (typeof module === 'object') module.exports = sessionList;
  else globalThis.sessionList = sessionList;
})();
