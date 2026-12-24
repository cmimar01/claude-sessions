const { applyEvent, emptyState } = require('./session-list');

const MAX_FAILURES = 2;
// A backend that ends sooner after its start counts as a failed start. Otherwise it could be restarted for ever.
const STABLE_MS = 60000;
// Another attempt would end the same way: another version runs and cannot be ended now, or there is no Node.js.
const finalErrorCodes = new Set(['protocol', 'update-running', 'proof', 'ENOENT']);
const backendEvents = [
  'list-changed', 'running-changed', 'busy-changed', 'attention-changed', 'permissions-changed', 'outdated-changed',
  'update-tools-progress', 'update-tools-ended', 'app-update-changed', 'plugins-changed', 'plugin-changed', 'pty-data', 'pty-exit',
];

function notConnected() {
  return Object.assign(new Error('Das Backend ist nicht verbunden.'), { code: 'closed' });
}

// Keeps a UI connected to the backend and the state of the sessions current. `connect` opens a connection as in
// connection.js, `confirmTakeOver(kind)` asks the user whether to take over from another UI. `version` is that of the
// UI. A backend of another one is ended with `endBackend` of connection.js so that `connect` starts the right one;
// `confirmReplace(answer)` asks before that if sessions run there.
//
// `onEvent(event, params, before)` gets everything in the order in which it counts, `before` is the state until then:
// - the events of the backend
// - `connection-changed` { status, wasLost, error }: `connecting`, `connected`, `restarting` after a loss, `failed`
//   until `start` is called again, `declined`, `taken-over` and `updating` if this UI has to go
// - `state`: the whole state after each connect
// - `screen` { id, snapshot, cols, rows, running }: the answer to `attach`, before the `pty-data` that follows it
// - `close`: the backend has gone, nothing runs any more
function createSessionClient({
  version,
  connect,
  endBackend,
  confirmTakeOver,
  confirmReplace = async () => false,
  onEvent,
  stableMs = STABLE_MS,
}) {
  let connection = null;
  let state = emptyState;
  let status = null;
  let connectedAt = 0;
  let failures = 0;
  let lastError = null;
  let wasLost = false;
  let opening = null;
  let isEnding = false;
  // Once decided, for as long as this UI runs. Also keeps two versions from ending each other for ever.
  let isVersionSettled = false;

  function setStatus(newStatus, error) {
    status = newStatus;
    onEvent('connection-changed', { status, wasLost, error: error && { code: error.code, message: error.message } });
  }

  function handleEvent(event, params) {
    const before = state;
    state = applyEvent(state, event, params);
    onEvent(event, params, before);
  }

  async function load(opened) {
    let toolsProgress = null;
    // Events from before the answer to `list` are older than it. Only the progress of an update is not in there.
    const handle = (event) => (params) => {
      if (connection === opened) handleEvent(event, params);
      else if (event === 'update-tools-progress') toolsProgress = params.text;
    };
    backendEvents.forEach((event) => opened.on(event, handle(event)));
    opened.on('taken-over', () => {
      connection = null;
      setStatus('taken-over');
    });
    await opened.call('list', {}, (answer) => {
      if (!answer) return;
      connection = opened;
      connectedAt = Date.now();
      state = { ...answer, toolsProgress };
      setStatus('connected');
      onEvent('state', state);
    });
  }

  // Resolves to whether the backend has gone. The user may want it, or the UI that is open there, to stay.
  async function endOther({ takeOver }) {
    let endSessions = false;
    for (;;) {
      const answer = await endBackend({ takeOver, endSessions });
      if (!answer || answer.ended) return true;
      if (answer.occupiedBy && !takeOver) {
        if (!(await confirmTakeOver(answer.occupiedBy))) return false;
        takeOver = true;
      } else {
        if (!(await confirmReplace(answer))) return false;
        endSessions = true;
      }
    }
  }

  // Resolves to null if a backend that this UI cannot talk to has to stay.
  async function connectOrReplace() {
    try {
      return await connect();
    } catch (error) {
      if (error.code !== 'protocol' || isVersionSettled) throw error;
    }
    if (!(await endOther({ takeOver: false }))) return null;
    isVersionSettled = true;
    return connect();
  }

  // Resolves to the connection to go on with: with the same protocol the old backend will do.
  async function replaceOtherVersion(opened) {
    if (opened.backendVersion === version || isVersionSettled) return opened;
    isVersionSettled = true;
    try {
      if (!(await endOther({ takeOver: true }))) return opened;
    } catch (error) {
      if (error.code === 'update-running') return opened;
      throw error;
    }
    opened.close();
    return connect();
  }

  // Resolves to the connection, or to null if this UI has to go.
  async function openOnce() {
    let opened = await connectOrReplace();
    if (!opened) {
      setStatus('declined');
      return null;
    }
    const { occupiedBy } = opened;
    if (occupiedBy) {
      if (!(await confirmTakeOver(occupiedBy))) {
        opened.close();
        setStatus('declined');
        return null;
      }
      await opened.takeOver();
    }
    opened = await replaceOtherVersion(opened);
    try {
      await load(opened);
    } catch (error) {
      if (status === 'taken-over') return null;
      opened.close();
      throw error;
    }
    return connection;
  }

  async function connectRepeatedly() {
    let opened = null;
    while (failures < MAX_FAILURES) {
      setStatus(wasLost ? 'restarting' : 'connecting');
      try {
        opened = await openOnce();
        break;
      } catch (error) {
        lastError = error;
        failures = finalErrorCodes.has(error.code) ? MAX_FAILURES : failures + 1;
      }
    }
    if (failures >= MAX_FAILURES) setStatus('failed', lastError);
    return opened;
  }

  async function open() {
    if (opening) {
      await opening;
      return;
    }
    opening = connectRepeatedly();
    const opened = await opening;
    opening = null;
    // Last, since it can be that the connection has closed in the meantime.
    opened?.on('close', handleClose);
  }

  const isInstalling = () => state.appUpdate?.state === 'installing';

  function handleClose() {
    connection = null;
    if (isEnding) return;
    if (isInstalling()) {
      setStatus('updating');
      return;
    }
    wasLost = true;
    failures = Date.now() - connectedAt >= stableMs ? 0 : failures + 1;
    lastError = new Error('Es hat sich mehrmals hintereinander beendet. Der Grund steht in crash.log im Datenordner.');
    handleEvent('close');
    void open();
  }

  async function start() {
    if (!opening) failures = 0;
    await open();
  }

  // Waits while the connection is being opened. If this is true, `state` is that of the backend.
  async function isConnected() {
    if (!connection) await opening;
    return connection !== null;
  }

  // While the connection is being opened everything waits for it. With one, the calls go out in the order they are made.
  async function call(method, params, onAnswer) {
    if (!connection) await opening;
    if (!connection) throw notConnected();
    return connection.call(method, params, onAnswer);
  }

  function attach({ id, cols, rows }) {
    return call('attach', { id, cols, rows }, (answer) => answer && onEvent('screen', { id, ...answer }));
  }

  // Ends all sessions and the backend. Afterwards this UI has nothing to do any more.
  async function shutdown() {
    if (!(await isConnected())) throw notConnected();
    isEnding = true;
    try {
      await call('shutdown');
    } catch (error) {
      const hasGoneItself = error.code === 'closed';
      if (hasGoneItself) return;
      isEnding = false;
      throw error;
    }
  }

  // Resolves to false if the user does not want sessions to end. Otherwise the status `updating` follows, and the
  // installer waits until the processes `pids` of this UI have gone. `restart` opens the window afterwards. `confirm`
  // asks before sessions end; that can be after the download, for a session that was not there before.
  async function installAppUpdate({ pids, restart, confirm }) {
    let endSessions = false;
    let mustAsk = state.running.length > 0;
    for (;;) {
      if (mustAsk) {
        if (!(await confirm())) return false;
        endSessions = true;
      }
      try {
        await call('install-app-update', { pids, restart, endSessions });
        return true;
      } catch (error) {
        if (error.code === 'closed' && isInstalling()) return true;
        if (error.code !== 'sessions-running') throw error;
        mustAsk = true;
      }
    }
  }

  return {
    get state() {
      return state;
    },
    start,
    isConnected,
    call,
    attach,
    shutdown,
    installAppUpdate,
    close: () => connection?.close(),
  };
}

module.exports = { createSessionClient };
