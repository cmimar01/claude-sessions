const messages = require('../client/messages');
const { countText, findSession, nextWaiting, waitingCounts } = require('../client/session-list');
const { actionsFor } = require('./actions');
const { clustersOf } = require('./cells');
const { createClaudePane } = require('./claude-pane');
const { areasOf, visibleList } = require('./cockpit');
const { ARCHIVE_ID, keepSelected, listItems, movedBy } = require('./list');

const TITLE = 'Claude Sessions';
const TAKEN_OVER = 'Eine andere Oberfläche von Claude Sessions hat übernommen. Die Sessions laufen weiter.';
const RESUME_HINT = 'Enter setzt eine Session fort.';
const END_HINT = 'Zum Beenden diese Oberfläche wieder öffnen und Q drücken.';
const LEAVE_AGAIN = 'Nochmals Strg+C schliesst diese Oberfläche. Die Sessions laufen weiter.';
const MESSAGE_MS = 3000;
// Where the terminal does not tell a held key, this has to be longer than the delay before the keyboard repeats it.
const REPEAT_MS = 600;
// What is typed behind an answer, like the rest of «ja», is meant for the question. So is what is typed for a session
// that has just gone, or before a question that has just appeared was seen.
const AFTER_ANSWER_MS = 600;
// Usually it takes only a moment.
const CONNECTING_NOTICE_DELAY_MS = 1000;

const waitingIds = ({ permissions, attention }) => new Set([...permissions.map(({ id }) => id), ...attention]);

// What the keys and the events of the backend do to the view, without any drawing. `client` is a session client,
// `size` gives the size of the terminal, `leave(exitCode, text)` ends the UI, `onChange` asks for a new drawing.
// A letter that comes again within `repeatMs` is taken for a held key.
function createController({ client, size, onChange, onBell, leave, now = Date.now, repeatMs = REPEAT_MS }) {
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
  // Between the answer of a backend with its state and the end of the connection.
  let isLinked = false;
  let isTerminalFocused = true;
  let isEnding = false;
  let reportedId = null;
  let failure = null;
  let question = null;
  let message = null;
  let leaveUntil = 0;
  let lastLetter = { key: null, at: 0 };
  let answeredUntil = 0;

  const pane = createClaudePane({ client, onChange, report: showFailure });

  const drawLater = (ms) => setTimeout(onChange, ms).unref();
  const selectedSession = () => findSession(client.state, view.selectedId);

  function showMessage(text, ms = MESSAGE_MS) {
    message = { text, until: now() + ms };
    drawLater(ms);
  }

  function showFailure(error) {
    failure = messages.failureNotice(error) ?? failure;
    onChange();
  }

  // Resolves to undefined if it has failed, which is then shown above the list.
  async function attempt(run) {
    try {
      return await run();
    } catch (error) {
      showFailure(error);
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
    if (isInClaude && isGone) {
      toList();
      answeredUntil = now() + AFTER_ANSWER_MS;
    }
    const { sessions } = currentAreas();
    if (sessions) view.scroll = visibleList({ state: client.state, view }, sessions).first;
    reportView();
    if (isLinked) showInPane();
  }

  function showInPane() {
    const session = selectedSession();
    const id = session && !session.archived ? session.id : null;
    pane.show(id, claudeSize(), view.focus === 'claude');
  }

  // The backend marks sessions that finish while nobody looks at them. Without it nobody needs to know.
  function reportView() {
    const id = view.focus === 'claude' && isTerminalFocused ? view.selectedId : null;
    pane.setFocus(id);
    if (id === reportedId || !isLinked) return;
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

  const currentAreas = () => areasOf(layoutModel(), size());

  // Null if there is no room for it.
  function claudeSize() {
    const { claude } = currentAreas();
    return claude ? { cols: claude.width - 2, rows: claude.height - 2 } : null;
  }

  function open() {
    const session = selectedSession();
    if (!session) return;
    if (session.archived) {
      showMessage('Die Session ist archiviert, A stellt sie wieder her');
      return;
    }
    view.focus = 'claude';
    view.isFiltering = false;
    // First, so that a session in view is not marked.
    reportView();
    pane.open(session.id, claudeSize());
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

  // Only selects the new session if the user has not gone on in the meantime.
  async function fork({ id, name }) {
    const place = () => [view.focus, view.selectedId, view.filter, view.isFiltering].join('\n');
    const placeBefore = place();
    const forkId = await request('fork', { id });
    if (!forkId) return;
    const isUnchanged = place() === placeBefore;
    if (isUnchanged) select(forkId);
    showMessage(isUnchanged ? `«${name}» geforkt, Enter startet die neue Session` : `«${name}» geforkt`);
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
        answeredUntil = now() + AFTER_ANSWER_MS;
        resolve(isYes);
        onChange();
      };
      question = { ...asked, answer };
      if (asked.isDialog) answeredUntil = now() + AFTER_ANSWER_MS;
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

  // One press acts once. Each repeat extends the time in which another one is ignored.
  function isStray(letter, isRepeat) {
    const isHeld = isRepeat || (letter === lastLetter.key && now() - lastLetter.at < repeatMs);
    lastLetter = { key: letter, at: now() };
    return isHeld || isBehindAnswer();
  }

  function isBehindAnswer() {
    if (now() >= answeredUntil) return false;
    answeredUntil = now() + AFTER_ANSWER_MS;
    return true;
  }

  function handleLetter(letter) {
    const action = actionsFor(client.state, view.selectedId).find(({ key }) => key === letter);
    if (!action) return;
    const session = selectedSession();
    if (action.isComing) showMessage(`«${action.label}» kommt noch`);
    else if (action.isAllowed) void run[action.name](session);
    else if (session?.archived) showMessage('Die Session ist archiviert, A stellt sie wieder her');
    else showMessage('Zuerst eine Session wählen');
  }

  function typeInList(char, isRepeat) {
    if (view.isFiltering) view.filter += char;
    else if (char === '/') view.isFiltering = !isBehindAnswer();
    else if (!isStray(char.toLowerCase(), isRepeat)) handleLetter(char.toLowerCase());
  }

  function typeAnswer(char) {
    if (isBehindAnswer()) return;
    if (char.toLowerCase() === 'j') question.answer(true);
    else if (char.toLowerCase() === 'n') question.answer(false);
  }

  // Several can come at once, and each can change what the next one means.
  function handleText({ text, raw, isRepeat = false }) {
    if (isClaudeTyping()) {
      pane.type(view.selectedId, raw);
      return;
    }
    clustersOf(text).forEach(({ text: char }) => {
      if (isTooSmall()) {
        const isLeaving = view.focus === 'list' && text.toLowerCase() === 'x' && !isStray('x', isRepeat);
        if (isLeaving) close();
        return;
      }
      if (isEnding) return;
      if (question) typeAnswer(char);
      else if (view.focus === 'list') typeInList(char, isRepeat);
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

  // Also in the pane of Claude, which cannot use the key without a backend.
  function reconnect() {
    if (connection.status !== 'failed') return false;
    view.isFiltering = false;
    void client.start();
    return true;
  }

  function handleEnter() {
    if (isBehindAnswer() || reconnect()) return;
    if (view.isFiltering) view.isFiltering = false;
    else if (view.selectedId === ARCHIVE_ID) view.isArchiveOpen = !view.isArchiveOpen;
    else open();
  }

  // Nobody sees then what a key does, so only leaving works.
  const isTooSmall = () => Boolean(currentAreas().isTooSmall);
  const isClaudeTyping = () => view.focus === 'claude' && !question && !isEnding && !isTooSmall();

  function pageLength() {
    const { sessions } = currentAreas();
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

  // The only keys that Claude does not get.
  const claudeKeys = {
    f2: toList,
    f3: openNextWaiting,
    f4: () => (view.isFullScreen = !view.isFullScreen),
  };

  function handleClaudeKey(event) {
    const { name, ctrl, alt, shift } = event;
    const isPlain = !ctrl && !alt && !shift;
    if (isPlain && Object.hasOwn(claudeKeys, name)) claudeKeys[name]();
    // Without a key mode the terminal sends the same with Shift.
    else if (ctrl && !alt && name === 'q') toList();
    else if (!(isPlain && name === 'enter' && reconnect())) pane.pressKey(view.selectedId, event);
  }

  function handleKey(event) {
    const { name, ctrl } = event;
    if (isClaudeTyping()) {
      handleClaudeKey(event);
      return;
    }
    if (ctrl && name === 'c') {
      if (now() < leaveUntil) {
        close();
        return;
      }
      leaveUntil = now() + MESSAGE_MS;
      showMessage(LEAVE_AGAIN);
      return;
    }
    if (isEnding || isTooSmall()) return;
    if (question) {
      if (name === 'escape' && !isBehindAnswer()) question.answer(false);
      return;
    }
    if (view.focus === 'list') listKeys[ctrl && name === 'q' ? 'f2' : name]?.();
  }

  function handlePaste({ text }) {
    if (isClaudeTyping()) pane.paste(view.selectedId, text);
    else if (view.isFiltering && !question && !isTooSmall()) {
      view.filter += clustersOf(text.replace(/\s+/g, ' ')).map((cluster) => cluster.text).join('');
    }
  }

  // Also while the list has the focus, as in the window.
  function handleWheel(event) {
    const { claude } = currentAreas();
    const session = selectedSession();
    if (!claude || !session || question) return;
    const [x, y] = [event.x - claude.x - 1, event.y - claude.y - 1];
    const isInside = x >= 0 && x < claude.width - 2 && y >= 0 && y < claude.height - 2;
    if (isInside) pane.turnWheel(session.id, { ...event, x, y });
  }

  const isWheel = ({ type, action }) => type === 'mouse' && action.startsWith('wheel');

  // Everything except pointing with the mouse, which has no meaning here yet.
  function handleInput(event) {
    const isPressed = event.type === 'text' || event.type === 'key';
    if (isPressed) message = null;
    if (isPressed && event.name !== 'c') leaveUntil = 0;
    if (event.type === 'text') handleText(event);
    else if (event.type === 'key') handleKey(event);
    else if (event.type === 'focus') isTerminalFocused = event.focused;
    else if (event.type === 'paste') handlePaste(event);
    else if (isWheel(event)) handleWheel(event);
    else return;
    changed();
  }

  function handleConnection(change) {
    connection = change;
    connectionSince = now();
    isConnectionNoticeClosed = false;
    isLinked = false;
    if (change.status !== 'connected') {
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
    pane.handleEvent(event, params, before);
    if (event === 'pty-data') {
      if (params.id === view.selectedId) onChange();
      return;
    }
    if (event === 'connection-changed') handleConnection(params);
    if (event === 'state') {
      isLoaded = true;
      isLinked = true;
      // A new backend, or one that has forgotten it with the last connection.
      reportedId = null;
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
    // In the pane of Claude, Esc belongs to Claude.
    const closeHint = view.focus === 'list' ? 'Esc schliesst den Hinweis' : 'F2 zur Liste, dort schliesst Esc';
    const shown = connectionNotice();
    if (shown) {
      const isFailed = connection.status === 'failed';
      return { ...shown, hint: isFailed ? 'Enter versucht es erneut' : shown.button ? closeHint : '' };
    }
    return failure && { ...failure, hint: closeHint };
  }

  // During a question only what a second Ctrl+C does.
  function shownMessage() {
    const text = message && now() < message.until ? message.text : null;
    if (text === LEAVE_AGAIN) return text;
    if (isEnding) return 'Alles wird beendet…';
    return question ? null : text;
  }

  // What the areas of the screen depend on.
  const layoutModel = () => ({ state: client.state, view, notice: notice() });

  function model() {
    const { selectedId } = view;
    return {
      ...layoutModel(),
      view: { ...view },
      isLoaded,
      question,
      message: shownMessage(),
      now: now(),
      picture: pane.pictureOf(selectedId),
      isStarting: pane.isStarting(selectedId),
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
