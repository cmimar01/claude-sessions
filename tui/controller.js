const messages = require('../client/messages');
const { countText, findSession, isRunning, nextWaiting, waitingCounts } = require('../client/session-list');
const { actionsFor } = require('./actions');
const { clustersOf } = require('./cells');
const { areasOf, visibleList } = require('./cockpit');
const { ARCHIVE_ID, keepSelected, listItems, movedBy } = require('./list');

const TITLE = 'Claude Sessions';
const TAKEN_OVER = 'Eine andere Oberfläche von Claude Sessions hat übernommen. Die Sessions laufen weiter.';
const RESUME_HINT = 'Enter setzt eine Session fort.';
const END_HINT = 'Zum Beenden diese Oberfläche wieder öffnen und Q drücken.';
const LEAVE_AGAIN = 'Nochmals Strg+C schliesst diese Oberfläche. Die Sessions laufen weiter.';
const MESSAGE_MS = 3000;
// Usually it takes only a moment.
const CONNECTING_NOTICE_DELAY_MS = 1000;
const DEFAULT_SIZE = { cols: 80, rows: 24 };

const waitingIds = ({ permissions, attention }) => new Set([...permissions.map(({ id }) => id), ...attention]);

// What the keys and the events of the backend do to the view, without any drawing. `client` is a session client,
// `size` gives the size of the terminal, `leave(exitCode, text)` ends the UI, `onChange` asks for a new drawing.
function createController({ client, size, onChange, onBell, leave, now = Date.now }) {
  const view = {
    focus: 'list',
    selectedId: null,
    filter: '',
    isFiltering: false,
    scroll: 0,
    isArchiveOpen: false,
    isFullScreen: false,
  };
  let items = [];
  // A filter without hits selects nothing. With the next one this comes back.
  let lastSelectedId = null;
  let connection = { status: 'connecting', wasLost: false };
  let connectionSince = now();
  let isConnectionNoticeClosed = false;
  let isLoaded = false;
  let isTerminalFocused = true;
  let isEnding = false;
  let reportedId = null;
  let failure = null;
  let question = null;
  let message = null;
  let leaveUntil = 0;

  const drawLater = (ms) => setTimeout(onChange, ms).unref();
  const selectedSession = () => findSession(client.state, view.selectedId);

  function showMessage(text, ms = MESSAGE_MS) {
    message = { text, until: now() + ms };
    drawLater(ms);
  }

  // Resolves to undefined if it has failed, which is then shown above the list.
  async function attempt(run) {
    try {
      return await run();
    } catch (error) {
      failure = messages.failureNotice(error) ?? failure;
      onChange();
      return undefined;
    }
  }

  const request = (method, params) => attempt(() => client.call(method, params));

  // To be called after every change of the sessions or the view.
  function settle() {
    const itemsBefore = items;
    items = listItems(client.state, view);
    const selectedBefore = view.selectedId;
    view.selectedId = keepSelected(items, selectedBefore ?? lastSelectedId, itemsBefore);
    lastSelectedId = view.selectedId ?? lastSelectedId;
    const isInClaude = view.focus === 'claude';
    const isGone = view.selectedId !== selectedBefore || !selectedSession() || selectedSession().archived;
    if (isInClaude && isGone) toList();
    const { sessions } = areasOf(model(), size());
    if (sessions) view.scroll = visibleList({ state: client.state, view }, sessions).first;
    reportView();
  }

  // The backend marks sessions that finish while nobody looks at them. Without it nobody needs to know.
  function reportView() {
    const id = view.focus === 'claude' && isTerminalFocused ? view.selectedId : null;
    if (id === reportedId || !isLoaded) return;
    reportedId = id;
    client.call('view', { id, focused: id !== null }).catch(() => {});
  }

  function toList() {
    view.focus = 'list';
    view.isFullScreen = false;
  }

  function select(id) {
    if (!items.some((item) => item.id === id)) view.filter = '';
    items = listItems(client.state, view);
    view.selectedId = id;
  }

  function claudeSize() {
    const { claude } = areasOf(model(), size());
    return claude ? { cols: claude.width - 2, rows: claude.height - 2 } : DEFAULT_SIZE;
  }

  function startIfEnded() {
    const { selectedId: id } = view;
    if (!isRunning(client.state, id)) void attempt(() => client.attach({ id, ...claudeSize() }));
  }

  function open() {
    const session = selectedSession();
    if (!session) return;
    if (session.archived) {
      showMessage('Die Session ist archiviert, A stellt sie wieder her');
      return;
    }
    view.focus = 'claude';
    // First, so that a session in view is not marked.
    reportView();
    startIfEnded();
  }

  function openNextWaiting() {
    const id = nextWaiting(client.state, view.selectedId);
    if (!id) {
      showMessage('Keine andere Session wartet');
      return;
    }
    select(id);
    open();
  }

  async function restart({ id, name }) {
    showMessage(`«${name}» startet neu`);
    await request('restart', { id });
  }

  async function fork({ id, name }) {
    const forkId = await request('fork', { id });
    if (!forkId) return;
    select(forkId);
    showMessage(`«${name}» geforkt, Enter startet die neue Session`);
    changed();
  }

  // The next one is selected, so that several can be archived one after the other.
  function archive({ id, name }) {
    const index = items.findIndex((item) => item.id === id);
    const isActive = (item) => item?.session && !item.session.archived;
    const neighbour = [items[index + 1], items[index - 1]].find(isActive);
    if (neighbour) view.selectedId = neighbour.id;
    showMessage(`«${name}» archiviert`);
    void request('set-archived', { id, archived: true });
  }

  function restore({ id, name }) {
    showMessage(`«${name}» wiederhergestellt`);
    void request('set-archived', { id, archived: false });
  }

  function close() {
    const runningCount = client.state.running.length;
    const { title, body } = messages.sessionsGoOnNotice(runningCount, END_HINT);
    leave(0, runningCount ? `${title}. ${body}` : '');
  }

  function ask(asked) {
    question?.answer(false);
    return new Promise((resolve) => {
      const answer = (isYes) => {
        question = null;
        resolve(isYes);
        onChange();
      };
      question = { ...asked, answer };
      onChange();
    });
  }

  async function endEverything() {
    // Without waiting, since the next letter must already be an answer.
    if (connection.status !== 'connected' && !(await client.isConnected())) {
      leave(0);
      return;
    }
    const { state } = client;
    if (state.running.length && !(await ask(messages.endEverythingQuestion(state)))) return;
    isEnding = true;
    onChange();
    const isEnded = await attempt(() => client.shutdown().then(() => true));
    isEnding = false;
    if (isEnded) leave(0);
  }

  const run = {
    restart,
    fork,
    archive,
    restore,
    close,
    'end-everything': endEverything,
  };

  function handleLetter(letter) {
    const action = actionsFor(client.state, view.selectedId).find(({ key }) => key === letter);
    if (!action) return;
    const session = selectedSession();
    if (action.isComing) showMessage(`«${action.label}» kommt noch`);
    else if (action.isAllowed) void run[action.name](session);
    else if (session?.archived) showMessage('Die Session ist archiviert, A stellt sie wieder her');
    else showMessage('Zuerst eine Session wählen');
  }

  function typeInList(char) {
    if (view.isFiltering) view.filter += char;
    else if (char === '/') view.isFiltering = true;
    else handleLetter(char.toLowerCase());
  }

  function typeAnswer(char) {
    if (char.toLowerCase() === 'j') question.answer(true);
    else if (char.toLowerCase() === 'n') question.answer(false);
  }

  // Several can come at once, and each can change what the next one means.
  function handleText(text) {
    clustersOf(text).forEach(({ text: char }) => {
      if (isEnding) return;
      if (question) typeAnswer(char);
      else if (view.focus === 'list') typeInList(char);
      settle();
    });
  }

  function clearFilter() {
    view.filter = '';
    view.isFiltering = false;
  }

  function closeNotice() {
    if (connectionNotice()) isConnectionNoticeClosed = true;
    else failure = null;
  }

  function handleEscape() {
    if (view.isFiltering) clearFilter();
    else if (notice()) closeNotice();
    else clearFilter();
  }

  function handleEnter() {
    if (view.isFiltering) view.isFiltering = false;
    else if (connection.status === 'failed') void client.start();
    else if (view.selectedId === ARCHIVE_ID) view.isArchiveOpen = !view.isArchiveOpen;
    else open();
  }

  function pageLength() {
    const { sessions } = areasOf(model(), size());
    return sessions ? Math.max(1, visibleList({ state: client.state, view }, sessions).count) : 1;
  }

  const moveBy = (step) => (view.selectedId = movedBy(items, view.selectedId, step));

  const listKeys = {
    up: () => moveBy(-1),
    down: () => moveBy(1),
    pageup: () => moveBy(-pageLength()),
    pagedown: () => moveBy(pageLength()),
    home: () => moveBy(-items.length),
    end: () => moveBy(items.length),
    enter: handleEnter,
    escape: handleEscape,
    backspace: () => {
      if (view.isFiltering) view.filter = clustersOf(view.filter).slice(0, -1).map(({ text }) => text).join('');
    },
    space: () => typeInList(' '),
    f2: open,
    f3: openNextWaiting,
  };

  const claudeKeys = {
    f2: toList,
    f3: openNextWaiting,
    f4: () => (view.isFullScreen = !view.isFullScreen),
    enter: startIfEnded,
  };

  function handleKey({ name, ctrl }) {
    if (ctrl && name === 'c') {
      if (now() < leaveUntil) {
        close();
        return;
      }
      leaveUntil = now() + MESSAGE_MS;
      showMessage(LEAVE_AGAIN);
      return;
    }
    if (isEnding) return;
    if (question) {
      if (name === 'escape') question.answer(false);
      return;
    }
    const keys = view.focus === 'list' ? listKeys : claudeKeys;
    keys[ctrl && name === 'q' ? 'f2' : name]?.();
  }

  // Everything except pointing with the mouse, which has no meaning here yet.
  function handleInput(event) {
    const isPressed = event.type === 'text' || event.type === 'key';
    if (isPressed) message = null;
    if (isPressed && event.name !== 'c') leaveUntil = 0;
    if (event.type === 'text') handleText(event.text);
    else if (event.type === 'key') handleKey(event);
    else if (event.type === 'focus') isTerminalFocused = event.focused;
    else if (event.type === 'paste' && view.isFiltering && !question) {
      view.filter += clustersOf(event.text.replace(/\s+/g, ' ')).map(({ text }) => text).join('');
    } else return;
    changed();
  }

  function handleConnection(change) {
    connection = change;
    connectionSince = now();
    isConnectionNoticeClosed = false;
    if (change.status !== 'connected') {
      reportedId = null;
      isLoaded = isLoaded && change.wasLost;
    }
    if (change.status === 'connecting') drawLater(CONNECTING_NOTICE_DELAY_MS);
    if (change.status === 'declined') leave(0);
    if (change.status === 'taken-over') leave(0, TAKEN_OVER);
  }

  // Once for each session that waits, also if first its answer ends and then it asks for a permission.
  function ringIfWaiting(before) {
    const known = waitingIds(before);
    const isNew = (id) => !known.has(id) && !(view.focus === 'claude' && isTerminalFocused && id === view.selectedId);
    if ([...waitingIds(client.state)].some(isNew)) onBell();
  }

  function handleEvent(event, params, before) {
    // There is nothing to see of the output yet.
    if (event === 'pty-data') return;
    if (event === 'connection-changed') handleConnection(params);
    if (event === 'state') {
      isLoaded = true;
      if (client.state.warning) failure = { title: 'Hinweis', detail: client.state.warning };
    } else if (event === 'permissions-changed' || event === 'attention-changed') ringIfWaiting(before);
    changed();
  }

  function changed() {
    settle();
    onChange();
  }

  function connectionNotice() {
    // While it is asked whether to take over, it still connects.
    if (isConnectionNoticeClosed || question?.isDialog) return null;
    const isQuick = connection.status === 'connecting' && now() - connectionSince < CONNECTING_NOTICE_DELAY_MS;
    return isQuick ? null : messages.backendNotice(connection, client.state.running.length, RESUME_HINT);
  }

  function notice() {
    const shown = connectionNotice();
    if (shown) {
      const isFailed = connection.status === 'failed';
      const hint = isFailed ? 'Enter versucht es erneut' : shown.button ? 'Esc schliesst den Hinweis' : '';
      return { ...shown, hint };
    }
    return failure && { ...failure, hint: 'Esc schliesst den Hinweis' };
  }

  function model() {
    const text = message && now() < message.until ? message.text : null;
    return {
      state: client.state,
      view: { ...view },
      isLoaded,
      notice: notice(),
      question,
      message: isEnding ? 'Alles wird beendet…' : text,
      now: now(),
    };
  }

  function title() {
    const counts = countText(waitingCounts(client.state));
    return counts ? `(${counts}) ${TITLE}` : TITLE;
  }

  return {
    handleInput,
    handleEvent,
    handleResize: changed,
    confirmTakeOver: (kind) => ask({ ...messages.otherUiQuestion(kind), isDialog: true }),
    model,
    title,
  };
}

module.exports = { createController };
