const messages = require('../client/messages');
const { detailsOf } = require('../client/plugin-boxes');
const { createDesktop } = require('../client/desktop');
const { countText, findSession, nextWaiting, waitingCounts } = require('../client/session-list');
const { actionsFor } = require('./actions');
const { createAppUpdate } = require('./app-update');
const { clustersOf } = require('./cells');
const { createClaudeMouse } = require('./claude-mouse');
const { createClaudePane } = require('./claude-pane');
const { createClicks } = require('./clicks');
const { areasOf, dialogArea, visibleList } = require('./cockpit');
const { dialogLayout } = require('./dialog-box');
const { createQuestion } = require('./dialogs');
const { ARCHIVE_ID, keepSelected, listItems, movedBy } = require('./list');
const { createPluginPanel } = require('./plugin-panel');
const { createSessionDialogs } = require('./session-dialogs');
const { createToolsUpdate } = require('./tools-update');

const TITLE = 'Claude Sessions';
const TAKEN_OVER = 'Eine andere Oberfläche von Claude Sessions hat übernommen. Die Sessions laufen weiter.';
const RESUME_HINT = 'Enter setzt eine Session fort.';
const END_HINT = 'Zum Beenden diese Oberfläche wieder öffnen und Q drücken.';
const NOT_CONNECTED = 'Das Backend ist nicht verbunden.';
const DIALOG_CLOSED = 'Der Dialog davor wurde wegen dieser Frage geschlossen.';
const LEAVE_AGAIN = 'Nochmals Strg+C schliesst diese Oberfläche. Die Sessions laufen weiter.';
const MESSAGE_MS = 3000;
// Where the terminal does not tell a held key, this has to be longer than the delay before the keyboard repeats it.
const REPEAT_MS = 600;
// What is typed right after the keys have got another meaning was still meant for the old one: behind the answer to a
// dialog, for a session that has just gone, or before a dialog that has appeared by itself was seen.
const AFTER_CHANGE_MS = 600;
// Usually it takes only a moment.
const CONNECTING_NOTICE_DELAY_MS = 1000;

const waitingIds = ({ permissions, attention }) => new Set([...permissions.map(({ id }) => id), ...attention]);

// What the keys and the events of the backend do to the view, without any drawing. `client` is a session client,
// `size` gives the size of the terminal, `leave(exitCode, text)` ends the UI, `onChange` asks for a new drawing.
// `shell` opens things as in client/desktop.js, `copy(text)` puts a text into the clipboard.
// `startSession` is the id of a session to open as soon as there are any, null for none.
// A letter that comes again within `repeatMs` is taken for a held key.
function createController({
  client,
  size,
  onChange,
  onBell,
  leave,
  shell,
  copy,
  now = Date.now,
  repeatMs = REPEAT_MS,
  startSession = null,
}) {
  const view = {
    focus: 'list',
    // Where Esc leads from the plugins.
    focusBefore: 'list',
    selectedId: null,
    filter: '',
    isFiltering: false,
    scroll: 0,
    // The session that was selected when the wheel has scrolled the list, null if it has not.
    scrolledFor: null,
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
  let hasOpenedStart = false;
  let reportedId = null;
  let failure = null;
  // The open dialog as { dialog, sessionId, isAboutConnection, onDropped }: the session it belongs to, whether it does
  // without a backend, and what to do if it closes by itself.
  let current = null;
  // Those that have come by themselves while another one was open.
  let waiting = [];
  let message = null;
  // The one that was shown when a button of the mouse was pressed.
  let messageBefore = null;
  let leaveUntil = 0;
  let lastLetter = { key: null, at: 0 };
  let strayUntil = 0;
  // The last key that can open a dialog, and that same key as long as it may still be held in the dialog.
  let pressed = null;
  let opener = null;

  const pane = createClaudePane({
    client,
    onChange,
    report: showFailure,
    onCopy: (id, data) => !current && id === view.selectedId && claudeMouse.takeCopy(id, data),
    onTyped: (id) => claudeMouse.typed(id),
  });

  const drawLater = (ms) => setTimeout(onChange, ms).unref();
  const selectedSession = () => findSession(client.state, view.selectedId);

  function showMessage(text, ms = MESSAGE_MS) {
    message = { text, until: now() + ms };
    drawLater(ms);
  }

  function say(text) {
    showMessage(text);
    onChange();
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
    const isInPlugins = view.focus === 'plugins';
    const isInClaude = (isInPlugins ? view.focusBefore : view.focus) === 'claude';
    const isGone = view.selectedId !== selectedBefore || !selectedSession() || selectedSession().archived;
    if (isInClaude && isGone && isInPlugins) {
      view.focusBefore = 'list';
      view.isFullScreen = false;
    } else if (isInClaude && isGone) {
      toList();
      ignoreStray();
    }
    settlePlugins();
    const { sessions } = currentAreas();
    if (sessions) view.scroll = visibleList({ state: client.state, view }, sessions).first;
    reportView();
    if (isLinked) showInPane();
    claudeMouse.show(claudeArea() ? view.selectedId : null);
  }

  const enabledPlugins = () => (client.state.plugins ?? []).filter(({ isEnabled }) => isEnabled);

  // Which of them are open decides whether there is a column, and only in one they are loaded.
  function settlePlugins() {
    if (!isLinked) return;
    if (view.focus === 'plugins' && !enabledPlugins().length) leavePlugins();
    const sessionId = selectedSession()?.id ?? null;
    plugins.settle({ plugins: client.state.plugins ?? [], sessionId, area: currentAreas().plugins ?? null });
  }

  function toPlugins() {
    if (view.focus === 'plugins') return true;
    if (!enabledPlugins().length) {
      showMessage('Kein Plugin ist eingeschaltet. Das geht mit E in den Einstellungen');
      return false;
    }
    view.focusBefore = view.focus;
    view.focus = 'plugins';
    view.isFiltering = false;
    // Whoever goes there wants to see something.
    if (!enabledPlugins().some(({ isOpen }) => isOpen.tui)) {
      void request('set-plugin-open', { plugin: enabledPlugins()[0].id, ui: 'tui', open: true });
    }
    return true;
  }

  function leavePlugins() {
    view.focus = view.focusBefore;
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
    view.scrolledFor = null;
  }

  const currentAreas = () => areasOf(layoutModel(), size());

  // Null if there is no room for it.
  function claudeSize() {
    const { claude } = currentAreas();
    return claude ? { cols: claude.width - 2, rows: claude.height - 2 } : null;
  }

  // Null if they are not visible.
  function claudeArea() {
    const { claude } = currentAreas();
    return claude && !current ? { x: claude.x + 1, y: claude.y + 1, width: claude.width - 2, height: claude.height - 2 } : null;
  }

  // Starts nothing, as the user may only want to select some text. Tells whether claude has the focus now.
  function focusClaude() {
    const session = selectedSession();
    if (!session || session.archived) return false;
    view.focus = 'claude';
    view.isFiltering = false;
    reportView();
    return true;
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

  function openStartSession() {
    hasOpenedStart = true;
    if (!findSession(client.state, startSession)) {
      showMessage('Die gewünschte Session gibt es nicht mehr');
      return;
    }
    select(startSession);
    open();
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

  // Tells whether the user has gone on in the meantime.
  const place = () => [view.focus, view.selectedId, view.filter, view.isFiltering, Boolean(current)].join('\n');

  // Only selects the new session if the user has not gone on in the meantime.
  async function fork({ id, name }) {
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

  // `isUnexpected` says that it does not follow a key at once, so the user may still be typing something else.
  // Then it waits until the open one is closed, except if it is about the connection, without which nothing else works.
  function openDialog(dialog, { isUnexpected = false, isAboutConnection = false, ...options } = {}) {
    if (current && isUnexpected && !isAboutConnection) {
      waiting.push({ dialog, isUnexpected, ...options });
      return;
    }
    const hasClosedAnother = Boolean(current) && isAboutConnection;
    if (current) dropDialog();
    if (!isLinked && !isAboutConnection) {
      options.onDropped?.();
      showMessage(NOT_CONNECTED);
      return;
    }
    current = { dialog, isAboutConnection, hasClosedAnother, ...options };
    opener = isUnexpected ? null : pressed;
    strayUntil = isUnexpected ? now() + AFTER_CHANGE_MS : 0;
    onChange();
  }

  const isOpen = (dialog) => current?.dialog === dialog;

  function closeDialog(dialog) {
    if (!isOpen(dialog)) return;
    const { hasClosedAnother } = current;
    current = null;
    ignoreStray();
    // Behind the question nobody could see it.
    if (hasClosedAnother) showMessage(DIALOG_CLOSED);
    openWaitingLater();
    onChange();
  }

  // Later, as another dialog can follow the one that was just closed, for example the question behind an entry.
  function openWaitingLater() {
    setImmediate(() => {
      if (current || !waiting.length) return;
      const { dialog, ...options } = waiting.shift();
      openDialog(dialog, options);
    });
  }

  // What it is about has gone.
  function dropDialog(text) {
    const { onDropped } = current;
    current = null;
    ignoreStray();
    openWaitingLater();
    onDropped?.();
    if (text) showMessage(text);
    onChange();
  }

  // Resolves to null if the question went away without an answer.
  function ask(question, options) {
    return new Promise((resolve) => {
      const dialog = createQuestion({
        ...question,
        onAnswer(isYes) {
          closeDialog(dialog);
          resolve(isYes);
        },
      });
      openDialog(dialog, { ...options, onDropped: () => resolve(null) });
    });
  }

  // For what comes up by itself and is about the connection, so that it is asked without one too.
  const confirm = async (question) => Boolean(await ask(question, { isUnexpected: true, isAboutConnection: true }));

  const appUpdate = createAppUpdate({ client, ask, attempt, request });
  const tools = createToolsUpdate({ client, ask, request, onChange });
  const desktop = createDesktop({ call: client.call, shell: { ...shell, beep: onBell } });
  const claudeMouse = createClaudeMouse({
    pane,
    desktop,
    findFile: (id, candidates) => request('find-file', { id, candidates }),
    attempt,
    copy,
    say,
    bell: onBell,
    onChange,
    now,
  });
  function openSession(id) {
    select(id);
    open();
    changed();
  }

  const dialogs = createSessionDialogs({
    client,
    open: openDialog,
    close: closeDialog,
    isOpen,
    ask,
    request,
    attempt,
    say,
    openSession,
    onChange,
    desktop,
    copy,
    appUpdate,
  });

  const plugins = createPluginPanel({
    request,
    onChange: changed,
    onRun: (box, button) => void runPluginAction(box, button),
    onShow(row) {
      const details = { message: detailsOf(row), detail: row.expandable.trim() ? row.expandable : '' };
      void ask({ title: row.title, ...details, cancel: 'Schliessen', isWide: true });
    },
  });

  async function runPluginAction({ id: plugin, sessionId }, button) {
    if (button.confirm && !(await ask(messages.pluginActionQuestion(button)))) return;
    const { name, value } = button.action;
    showMessage(`${button.label}…`);
    const placeBefore = place();
    const result = await request('plugin-action', { plugin, id: sessionId, action: name, value });
    if (!result) return;
    await attempt(() => desktop.openResult(result));
    const session = findSession(client.state, result.openSession);
    // It can have taken minutes. Whoever has gone on must not end up typing into the other session.
    const isUnchanged = place() === placeBefore;
    if (session && isUnchanged) openSession(session.id);
    const news = [session && !isUnchanged && messages.sessionReady(session), result.message].filter(Boolean);
    if (news.length) say(news.join(' '));
  }

  async function endEverything() {
    // Without waiting, since the next letter must already be an answer.
    const isUnexpected = connection.status !== 'connected';
    if (isUnexpected && !(await client.isConnected())) {
      leave(0);
      return;
    }
    const { state } = client;
    if (state.running.length && !(await ask(messages.endEverythingQuestion(state), { isUnexpected }))) return;
    isEnding = true;
    onChange();
    const isEnded = await attempt(() => client.shutdown().then(() => true));
    isEnding = false;
    if (isEnded) leave(0);
  }

  const run = {
    new: dialogs.newSession,
    rename: dialogs.rename,
    note: dialogs.editNote,
    more: dialogs.showMenu,
    plugins: toPlugins,
    settings: dialogs.editSettings,
    'update-tools': tools.run,
    restart,
    fork,
    archive,
    restore,
    close,
    'end-everything': endEverything,
  };

  const ignoreStray = () => (strayUntil = now() + AFTER_CHANGE_MS);

  // Each one extends the time, it ends with a pause.
  function isStray() {
    if (now() >= strayUntil) return false;
    ignoreStray();
    return true;
  }

  // One press acts once. Each repeat extends the time in which another one is ignored.
  function isIgnoredLetter(letter, isRepeat) {
    const isHeld = isRepeat || (letter === lastLetter.key && now() - lastLetter.at < repeatMs);
    lastLetter = { key: letter, at: now() };
    return isStray() || isHeld;
  }

  // In a dialog the same key can be the first letter of a text.
  function isOpenerHeld(key, isRepeat) {
    if (opener?.key !== key) {
      opener = null;
      return false;
    }
    const isHeld = isRepeat || now() - opener.at < repeatMs;
    opener = isHeld ? { key, at: now() } : null;
    return isHeld;
  }

  function handleLetter(letter) {
    if (letter === 'v' && appUpdate.isAvailable()) {
      appUpdate.install();
      return;
    }
    const action = actionsFor(client.state, view.selectedId, tools.phase()).find(({ key }) => key === letter);
    if (!action) return;
    const session = selectedSession();
    if (action.isAllowed) void run[action.name](session);
    else if (action.name === 'update-tools') showMessage('Die Aktualisierung läuft noch');
    else if (session?.archived) showMessage('Die Session ist archiviert, A stellt sie wieder her');
    else showMessage('Zuerst eine Session wählen');
  }

  function typeInList(char, isRepeat) {
    const letter = char.toLowerCase();
    if (view.isFiltering) view.filter += char;
    else if (char === '/') view.isFiltering = !isStray();
    else if (!isIgnoredLetter(letter, isRepeat)) {
      pressed = { key: letter, at: now() };
      handleLetter(letter);
    }
  }

  function typeInDialog(text, isRepeat) {
    if (isTooSmall() || isStray() || isOpenerHeld(text.toLowerCase(), isRepeat)) return;
    pressed = { key: text.toLowerCase(), at: now() };
    current.dialog.type(text);
  }

  // Nobody sees then what a letter does, so only leaving works, and only with a single key from the list.
  function typeInTooSmall(text, isRepeat) {
    if (view.focus === 'list' && text.toLowerCase() === 'x' && !isIgnoredLetter('x', isRepeat)) close();
  }

  // Several can come at once, and each can change what the next one means.
  function handleText({ text, raw, isRepeat = false }) {
    if (isClaudeTyping()) {
      if (!isStray()) pane.type(view.selectedId, raw);
      return;
    }
    if (isEnding) return;
    if (isTooSmall()) {
      if (!current) typeInTooSmall(text, isRepeat);
      return;
    }
    const characters = clustersOf(text).map((cluster) => cluster.text);
    while (characters.length) {
      const isWhole = current?.dialog.takesText() && !opener;
      const next = isWhole ? characters.splice(0).join('') : characters.shift();
      if (current) typeInDialog(next, isRepeat);
      else if (view.focus === 'list') typeInList(next, isRepeat);
      else if (view.focus === 'plugins') typeInPlugins(next, isRepeat);
      settle();
    }
  }

  function clearFilter() {
    view.filter = '';
    view.isFiltering = false;
  }

  function closeNotice() {
    if (connectionNotice()) isConnectionNoticeClosed = true;
    else if (failure) failure = null;
    else if (tools.notice()?.canClose) tools.dismiss();
    else appUpdate.dismiss();
  }

  function handleEscape() {
    if (isStray()) return;
    if (view.isFiltering) clearFilter();
    else if (notice()?.canClose) closeNotice();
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
    if (isStray() || reconnect()) return;
    if (view.isFiltering) view.isFiltering = false;
    else if (view.selectedId === ARCHIVE_ID) toggleArchive();
    else open();
  }

  // Nobody sees then what a key does, so only leaving works.
  const isTooSmall = () => Boolean(currentAreas().isTooSmall);
  const isClaudeTyping = () => view.focus === 'claude' && !current && !isEnding && !isTooSmall();

  function pageLength() {
    const { sessions } = currentAreas();
    return sessions ? Math.max(1, visibleList({ state: client.state, view }, sessions).count) : 1;
  }

  function moveBy(step) {
    view.selectedId = movedBy(items, view.selectedId, step);
    view.scrolledFor = null;
  }

  const toggleArchive = () => (view.isArchiveOpen = !view.isArchiveOpen);

  // Tells whether there was something to start.
  function launchCopied() {
    const id = view.selectedId;
    if (!claudeMouse.canLaunch(id)) return false;
    ignoreStray();
    void dialogs.launchFromText(id, claudeMouse.takeLaunch());
    return true;
  }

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
    f6: toPlugins,
  };

  function typeInPlugins(char, isRepeat) {
    const letter = char.toLowerCase();
    if (isIgnoredLetter(letter, isRepeat)) return;
    pressed = { key: letter, at: now() };
    if (letter === ' ') plugins.keys.space();
    else plugins.pressLetter(letter);
  }

  function pressInPlugins(event) {
    const { name, ctrl, alt } = event;
    if (ctrl && name === 'q') toList();
    if (ctrl || alt) return;
    if (name === 'f2') toList();
    else if (name === 'f3') openNextWaiting();
    else if (name === 'f6') leavePlugins();
    else if (name === 'escape') isStray() || leavePlugins();
    else if (name === 'space') typeInPlugins(' ', event.isRepeat);
    else if (Object.hasOwn(plugins.keys, name)) {
      if (name === 'enter' && (event.isRepeat || isStray() || reconnect())) return;
      pressed = { key: name, at: now() };
      plugins.keys[name](event);
    }
  }

  // The only keys that Claude does not get.
  const claudeKeys = {
    f2: toList,
    f3: openNextWaiting,
    f4: () => (view.isFullScreen = !view.isFullScreen),
    f6: toPlugins,
  };

  function handleClaudeKey(event) {
    const { name, ctrl, alt, shift } = event;
    const isPlain = !ctrl && !alt && !shift;
    if (isPlain && Object.hasOwn(claudeKeys, name)) claudeKeys[name]();
    // Without a key mode the terminal sends the same with Shift.
    else if (ctrl && !alt && name === 'q') toList();
    else if (!isStray() && !(isPlain && name === 'enter' && reconnect())) pane.pressKey(view.selectedId, event);
  }

  function scrollRoom() {
    const { mostScroll, page } = dialogLayout(current.dialog.view(), dialogArea(currentAreas(), size()));
    return { mostScroll, page };
  }

  function pressInDialog(event) {
    const { name, ctrl, isRepeat = false } = event;
    if (isStray()) return;
    if (name === 'escape' || (ctrl && name === 'c')) current.dialog.cancel();
    else if (isTooSmall() || isOpenerHeld(name, isRepeat)) return;
    // Held it would run through one dialog after the other.
    else if (name !== 'enter') current.dialog.pressKey(event, scrollRoom());
    else if (!isRepeat) {
      pressed = { key: name, at: now() };
      current.dialog.pressKey(event, scrollRoom());
    }
  }

  function handleKey(event) {
    const { name, ctrl } = event;
    if (current) {
      pressInDialog(event);
      return;
    }
    const canLaunch = name === 'f5' && !ctrl && !event.alt && !event.shift && !isEnding && !isTooSmall();
    if (canLaunch && launchCopied()) return;
    if (isClaudeTyping()) {
      handleClaudeKey(event);
      return;
    }
    if (ctrl && name === 'c') {
      // Still held from the dialog that it has closed.
      if (isStray()) return;
      if (now() < leaveUntil) {
        close();
        return;
      }
      leaveUntil = now() + MESSAGE_MS;
      showMessage(LEAVE_AGAIN);
      return;
    }
    if (isEnding || isTooSmall()) return;
    if (view.focus === 'plugins') pressInPlugins(event);
    else if (view.focus === 'list') listKeys[ctrl && name === 'q' ? 'f2' : name]?.();
  }

  function handlePaste({ text }) {
    if (isEnding || isTooSmall()) return;
    if (current) {
      opener = null;
      if (!isStray()) current.dialog.paste(text);
    } else if (view.focus === 'claude') {
      if (!isStray()) pane.paste(view.selectedId, text);
    } else if (view.isFiltering) {
      view.filter += clustersOf(text.replace(/\s+/g, ' ')).map((cluster) => cluster.text).join('');
    }
  }

  const noModifiers = { ctrl: false, alt: false, shift: false };
  const clicks = createClicks({
    size,
    model,
    isBlocked: () => isEnding || isTooSmall() || now() < strayUntil,
    dialog: () => current?.dialog ?? null,
    scrollRoom,
    claudeArea,
    selectedId: () => view.selectedId,
    focusClaude,
    listArea: () => currentAreas().sessions,
    scrollList(step) {
      view.scroll = Math.max(0, view.scroll + step);
      view.scrolledFor = view.selectedId;
    },
    pluginArea: () => currentAreas().plugins ?? null,
    scrollPlugins: plugins.scrollAt,
    cockpit: {
      toList,
      select,
      open,
      toggleArchive() {
        select(ARCHIVE_ID);
        toggleArchive();
      },
      filterBy: (tag) => (view.filter = `#${tag}`),
      startFilter: () => (view.isFiltering = true),
      endFilter: () => (view.isFiltering = false),
      toPlugins,
      selectPluginRow: plugins.selectRow,
      openPluginRow: plugins.keys.enter,
      pressPluginButton: plugins.pressButton,
      focusPlugin(id) {
        plugins.focusBox(id);
        const isClosed = plugins.view().boxes.some((box) => box.id === id && !box.isOpen);
        if (isClosed) plugins.keys.space();
      },
      pressLetter: (letter) => (letter === '/' ? typeInList(letter) : handleLetter(letter)),
      pressKey: (name) => handleKey({ type: 'key', name, ...noModifiers, raw: '' }),
    },
    claudeMouse,
    now,
  });

  // Tells whether something can have changed. A message stays until the button is let go, as it can have moved what stands
  // in the footer. One that has come since then is new. A click that is ignored does not end it.
  function handleMouse(event) {
    if (event.action === 'down') {
      messageBefore = message;
      leaveUntil = 0;
    }
    const isHandled = clicks.handle(event);
    if (event.action === 'up' && isHandled && message === messageBefore) message = null;
    return isHandled;
  }

  function handleInput(event) {
    const isPressed = event.type === 'text' || event.type === 'key';
    // What is ignored has not been an answer to the message.
    if (isPressed && now() >= strayUntil) message = null;
    if (isPressed && event.name !== 'c') leaveUntil = 0;
    if (event.type === 'text') handleText(event);
    else if (event.type === 'key') handleKey(event);
    else if (event.type === 'focus') isTerminalFocused = event.focused;
    else if (event.type === 'paste') handlePaste(event);
    else if (event.type !== 'mouse' || !handleMouse(event)) return;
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
    // The installer waits for the end of this process.
    if (change.status === 'updating') leave(0, appUpdate.endText());
  }

  // Once for each session that waits, also if first its answer ends and then it asks for a permission.
  function ringIfWaiting(before) {
    const known = waitingIds(before);
    const isNew = (id) => !known.has(id) && !(view.focus === 'claude' && isTerminalFocused && id === view.selectedId);
    if ([...waitingIds(client.state)].some(isNew)) onBell();
  }

  // The open one, and those that wait, if what they are about has gone.
  function dropOldDialogs(event, before) {
    function reasonToDrop({ sessionId, isAboutConnection }) {
      if (event === 'close' && !isAboutConnection) return NOT_CONNECTED;
      if (!sessionId || findSession(client.state, sessionId)) return null;
      return `«${findSession(before ?? client.state, sessionId)?.name ?? 'Die Session'}» gibt es nicht mehr`;
    }
    const old = waiting.filter(reasonToDrop);
    waiting = waiting.filter((entry) => !old.includes(entry));
    old.forEach((entry) => {
      showMessage(reasonToDrop(entry));
      entry.onDropped?.();
    });
    const reason = current && reasonToDrop(current);
    if (reason) dropDialog(reason);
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
    }
    tools.handleEvent(event, params);
    plugins.handleEvent(event, params);
    appUpdate.handleEvent(event, params, before);
    dropOldDialogs(event, before);
    if (event === 'permissions-changed' || event === 'attention-changed') ringIfWaiting(before);
    changed();
    if (event === 'state' && startSession && !hasOpenedStart) {
      openStartSession();
      changed();
    }
  }

  function changed() {
    settle();
    onChange();
  }

  function connectionNotice() {
    // While it is asked whether to take over, it still connects.
    if (isConnectionNoticeClosed || current?.isAboutConnection) return null;
    const isQuick = connection.status === 'connecting' && now() - connectionSince < CONNECTING_NOTICE_DELAY_MS;
    return isQuick ? null : messages.backendNotice(connection, client.state.running.length, RESUME_HINT);
  }

  function notice() {
    // In the pane of Claude, Esc belongs to Claude.
    const isInList = view.focus === 'list';
    const closeHint = isInList ? 'Esc schliesst den Hinweis' : 'F2 zur Liste, dort schliesst Esc';
    const shown = connectionNotice();
    if (shown) {
      const isFailed = connection.status === 'failed';
      const hint = isFailed ? 'Enter versucht es erneut' : shown.button ? closeHint : '';
      return { ...shown, hint, canClose: true };
    }
    if (failure) return { ...failure, hint: closeHint, canClose: true };
    const news = tools.notice() ?? appUpdate.notice();
    if (!news) return null;
    const { keyHint, canClose } = news;
    const hint = isInList ? [keyHint, canClose && 'Esc schliesst'].filter(Boolean).join(', ') : 'F2 zur Liste';
    return { ...news, hint: keyHint || canClose ? hint : '', isNews: true };
  }

  // A dialog has its keys there.
  function shownMessage() {
    if (isEnding) return 'Alles wird beendet…';
    return !current && message && now() < message.until ? message.text : null;
  }

  // What the areas of the screen depend on.
  const layoutModel = () => ({ state: client.state, view, notice: notice(), plugins: plugins.view() });

  function model() {
    const { selectedId } = view;
    return {
      ...layoutModel(),
      view: { ...view },
      isLoaded,
      dialog: current?.dialog.view() ?? null,
      toolsPhase: tools.phase(),
      message: shownMessage(),
      now: now(),
      picture: pane.pictureOf(selectedId),
      selected: claudeMouse.selectedCells(selectedId),
      canLaunch: claudeMouse.canLaunch(selectedId),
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
    // Whoever names a session has already chosen to go on here.
    confirmTakeOver: async (kind) => Boolean(startSession) || confirm(messages.otherUiQuestion(kind)),
    confirmReplace: (answer) => confirm(messages.otherVersionQuestion(answer)),
    launchFromText: dialogs.launchFromText,
    say,
    // Whether the terminal has to tell every movement of the mouse, for a claude that wants to know.
    wantsMovement: () => Boolean(claudeArea()) && claudeMouse.wantsMovement(view.selectedId),
    model,
    title,
  };
}

module.exports = { createController };
