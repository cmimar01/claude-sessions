const { applyEvent, findSession, isRunning, sessionState, waitingCounts, waitingTime } = sessionList;
const { columnsOf, copiedText, imageNumberAt, launchableText, linkAt, linkOrPathAt, pathCandidatesAt, textAround } =
  terminalText;
const { createSessionInput } = sessionInput;

const terminals = new Map();
let state = sessionList.emptyState;
let selectedId = null;
let editingId = null;

const $ = (id) => document.getElementById(id);

function renderList() {
  // Rebuilding the list during an in-place edit would destroy the edited element and discard the input.
  if (editingId) return;
  const query = $('list-filter').value.trim();
  const { active, archived } = sessionList.visibleSessions(state, query);
  $('sessions').replaceChildren(...active.map(listItem));
  $('archived-sessions').replaceChildren(...archived.map(listItem));
  $('archive').hidden = archived.length === 0;
  if (query) $('archive').open = true;
  $('archive').querySelector('summary').textContent = `Archiv (${archived.length})`;
  renderPermissions();
  showAttentionCount();
}

function renderPermissions() {
  const entries = sessionList.openPermissions(state);
  $('permissions').hidden = entries.length === 0;
  $('permissions-title').textContent = `Freigaben (${entries.length})`;
  $('permission-list').replaceChildren(...entries.map(permissionItem));
}

function permissionItem({ id, tool, summary, since }) {
  const session = findSession(state, id);
  const li = document.createElement('li');
  li.classList.toggle('selected', id === selectedId);
  li.title = [session.name, tool, summary].filter(Boolean).join('\n');
  const head = document.createElement('span');
  head.className = 'name';
  head.textContent = `${session.name} · ${tool}`;
  const detail = document.createElement('small');
  detail.textContent = [summary, waitingTime(since)].filter(Boolean).join(' · ');
  li.append(head, detail);
  li.addEventListener('click', () => select(id));
  return li;
}

let shownCounts = '';

function showAttentionCount() {
  const counts = waitingCounts(state);
  const key = JSON.stringify(counts);
  if (key === shownCounts) return;
  shownCounts = key;
  const total = counts.permissions + counts.attention;
  window.api.setAttentionCount(counts, total ? badgeImage(total) : null);
}

function badgeImage(count) {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c4314b';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, 2 * Math.PI);
  ctx.fill();
  const label = count > 9 ? '9+' : String(count);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${label.length > 1 ? 17 : 22}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, size / 2, size / 2 + 1);
  return canvas.toDataURL();
}

function listItem(session) {
  const li = document.createElement('li');
  li.dataset.id = session.id;
  li.classList.toggle('selected', session.id === selectedId);
  const currentState = sessionState(state, session.id);
  if (currentState) li.classList.add(currentState);
  const isOutdated = state.outdated.includes(session.id);
  li.classList.toggle('outdated', isOutdated);
  const outdatedNote = isOutdated ? `\n${messages.outdatedHint}` : '';
  const status = session.archived ? '' : `\n${messages.stateLabels[currentState ?? 'stopped']}${outdatedNote}`;
  const noteLine = session.note ? `\n${session.note}` : '';
  li.title = `${session.name}${noteLine}${status}\n${session.cwd}`;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = session.name;
  const note = document.createElement('small');
  note.className = 'note';
  note.textContent = session.note ?? '';
  note.hidden = !session.note;
  const outdatedMark = document.createElement('span');
  outdatedMark.className = 'outdated-mark';
  outdatedMark.textContent = ' ↻';
  outdatedMark.hidden = !isOutdated;
  li.append(name, outdatedMark, note, tagLine(session.tags ?? []));
  const cwd = document.createElement('small');
  cwd.textContent = session.cwd;
  li.append(cwd);
  if (!session.archived) li.addEventListener('click', () => select(session.id));
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    window.api.showContextMenu(session.id);
  });
  return li;
}

function tagLine(tags) {
  const line = document.createElement('small');
  line.className = 'tags';
  line.hidden = tags.length === 0;
  line.append(...tags.map(tagChip));
  return line;
}

function tagChip(tag) {
  const chip = document.createElement('span');
  chip.className = 'tag';
  chip.textContent = `#${tag}`;
  chip.title = `Nach #${tag} filtern`;
  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    $('list-filter').value = `#${tag}`;
    renderList();
  });
  return chip;
}

function editInPlace(id, element, onSubmit) {
  const li = element.closest('li');
  editingId = id;
  li.classList.add('editing');
  element.hidden = false;
  element.contentEditable = 'plaintext-only';
  element.focus();
  getSelection().selectAllChildren(element);
  const finish = (submitted) => {
    if (editingId !== id) return;
    editingId = null;
    if (submitted) onSubmit(element.textContent.trim());
    renderList();
  };
  element.addEventListener('click', (e) => e.stopPropagation());
  element.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') finish(false);
    if (e.key !== 'Enter') return;
    e.preventDefault();
    finish(true);
  });
  element.addEventListener('blur', () => finish(false));
}

// Null if the session is gone or filtered out by now.
const partOf = (id, part) => document.querySelector(`li[data-id="${id}"] .${part}`);

function startRename(id) {
  const name = partOf(id, 'name');
  if (!name) return;
  editInPlace(id, name, (newName) => {
    const session = findSession(state, id);
    if (newName && session && newName !== session.name) window.api.rename(id, newName);
  });
}

function startEditNote(id) {
  const note = partOf(id, 'note');
  if (!note) return;
  editInPlace(id, note, (text) => window.api.setNote(id, text));
}

function startEditTags(id) {
  const tags = partOf(id, 'tags');
  if (!tags) return;
  tags.textContent = [...tags.children].map((chip) => chip.textContent).join(' ');
  editInPlace(id, tags, (text) => window.api.setTags(id, text));
}

const standardTerminalStyle = { lineHeight: 1, theme: {} };
const softTerminalStyle = {
  lineHeight: 1.2,
  theme: { background: '#1e1e1e', foreground: '#d4d4d4', cursor: '#d4d4d4', cursorAccent: '#1e1e1e' },
};
const terminalStyle = () => (state.store.softTerminal ? softTerminalStyle : standardTerminalStyle);

let appliedTerminalStyle = standardTerminalStyle;

function applyTerminalStyle() {
  const style = terminalStyle();
  if (style === appliedTerminalStyle) return;
  appliedTerminalStyle = style;
  terminals.forEach(({ term }) => Object.assign(term.options, style));
  fitSelected();
}

function fitSelected() {
  const entry = terminals.get(selectedId);
  if (entry && !entry.isRestoring) entry.fit.fit();
}

function createTerminal(id) {
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'Cascadia Mono, Consolas, monospace',
    fontSize: 13,
    scrollback: 10000,
    allowProposedApi: true,
    ...terminalStyle(),
  });
  const openLink = (event, url) => openLinkOnCtrlClick(term, event, url);
  term.options.linkHandler = { activate: openLink };
  // Claude Code lays out emoji such as ⏳ as two columns; xterm's default Unicode 6 table counts one, which shifts and overdraws its redraws.
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = '11';
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
  const host = document.createElement('div');
  host.className = 'terminal-host';
  // `attaching` is the open call. From the screen that answers it until the backend goes, `isAttached` says that the
  // output of the session arrives here. `isRestoring` while the terminal still reads that screen at its size.
  const entry = {
    term,
    fit,
    host,
    attaching: null,
    isAttached: false,
    isRestoring: false,
    input: inputFor(id, term),
  };
  $('terminals').append(host);
  term.open(host);
  eraseFix.fixErasing(term);
  host.addEventListener('contextmenu', (e) => e.preventDefault());
  host.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      copyOrPaste(id, term);
    },
    { capture: true },
  );
  host.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0) return;
      const cell = clickedCell(term, e);
      const isDoubleClick = e.detail === 2 && !e.ctrlKey;
      if (!cell || !(e.ctrlKey || isDoubleClick)) return;
      const { rows, position } = textAround(term, cell);
      const imageNumber = e.ctrlKey && imageNumberAt(rows, position);
      if (imageNumber) {
        e.preventDefault();
        e.stopPropagation();
        window.api.openImage(id, imageNumber);
        return;
      }
      const candidates = pathCandidatesAt(rows, position);
      const hitsUrl = isDoubleClick && linkAt(rows, position);
      if (candidates.length === 0 && !hitsUrl) return;
      e.preventDefault();
      e.stopPropagation();
      if (isDoubleClick) selectPathOrUrl(id, term, e);
      else window.api.openFile(id, candidates.map((c) => c.text));
    },
    { capture: true },
  );
  host.addEventListener('mousedown', (e) => {
    if (e.button === 0 && term.modes.mouseTrackingMode !== 'none') watchAppSelection(id);
  });
  term.parser.registerOscHandler(52, copyFromOsc52);
  term.attachCustomKeyEventHandler((e) => {
    const isPaste = e.ctrlKey && !e.shiftKey && !e.altKey && e.key === 'v';
    const historyStep = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    const isHistoryRecall = e.altKey && !e.ctrlKey && !e.shiftKey && historyStep !== undefined;
    const isNewline = e.ctrlKey !== e.shiftKey && !e.altKey && e.key === 'Enter';
    const isFind = e.ctrlKey && !e.shiftKey && !e.altKey && e.key === 'f';
    const isPluginFocus = e.key === 'F6' && !e.ctrlKey && !e.shiftKey && !e.altKey;
    // The window has this key, see below.
    if (isPluginFocus) return false;
    if (!isPaste && !isHistoryRecall && !isNewline && !isFind) return true;
    e.preventDefault();
    if (e.type !== 'keydown') return false;
    if (isPaste) paste(id, term);
    else if (isNewline) entry.input.insertNewline();
    else if (isFind) entry.input.openSearch();
    else entry.input.recall(historyStep);
    return false;
  });
  term.onData(entry.input.type);
  term.onResize(({ cols, rows }) => {
    const isShown = entry.isAttached || entry.attaching;
    if (isShown && !entry.isRestoring) window.api.resize(id, cols, rows);
  });
  term.onSelectionChange(updateLaunchButton);
  terminals.set(id, entry);
  return entry;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function inputFor(id, term) {
  return createSessionInput({
    write: (data) => window.api.write(id, data),
    start: () => attach(id),
    markWaiting: () => window.api.markWaiting(id),
    pasteImage: () => window.api.pasteImage(id),
    promptHistory: () => window.api.promptHistory(id),
    takesInput: () => takesInput(id),
    canRecall: () => isRunning(state, id) && !state.busy.includes(id),
    hasBracketedPaste: () => term.modes.bracketedPasteMode,
  });
}

function clickedCell(term, event) {
  const screen = term.element.querySelector('.xterm-screen').getBoundingClientRect();
  const col = Math.floor(((event.clientX - screen.left) / screen.width) * term.cols);
  const row = Math.floor(((event.clientY - screen.top) / screen.height) * term.rows);
  const isInsideScreen = col >= 0 && col < term.cols && row >= 0 && row < term.rows;
  return isInsideScreen ? { col, row: row + term.buffer.active.viewportY } : null;
}

async function selectPathOrUrl(id, term, event) {
  const cell = clickedCell(term, event);
  if (!cell) return;
  const { rows, position } = textAround(term, cell);
  const found = await linkOrPathAt(rows, position, (candidates) => window.api.findFile(id, candidates));
  if (!found) return;
  const { start, end } = columnsOf(term, cell.row, found);
  term.select(start, cell.row, end - start);
  window.api.writeClipboard(found.text);
}

function openLinkOnCtrlClick(term, event, url) {
  // With mouse tracking on, xterm also forwards the click and Claude Code opens the link itself, so opening here too gives a second tab.
  const claudeReceivesClicks = term.modes.mouseTrackingMode !== 'none';
  if (event.ctrlKey && !claudeReceivesClicks) window.api.openExternal(url);
}

let launchText = null;

function showLaunchButton(text) {
  launchText = launchableText(text);
  $('launch-selection').hidden = !launchText;
}

function updateLaunchButton() {
  const term = terminals.get(selectedId)?.term;
  showLaunchButton(term?.hasSelection() ? term.getSelection() : null);
}

// With mouse tracking on, Claude Code selects text itself and copies it on release; xterm never sees a selection.
async function watchAppSelection(id) {
  showLaunchButton(null);
  const released = new Promise((resolve) => window.addEventListener('mouseup', resolve, { once: true }));
  const { text: before } = await window.api.readClipboard();
  await released;
  await pause(300);
  const { text } = await window.api.readClipboard();
  if (id === selectedId && text !== before) showLaunchButton(text);
}

function copyFromOsc52(data) {
  const text = copiedText(data);
  if (text !== null) window.api.writeClipboard(text);
  return true;
}

function launchSelection() {
  window.api.launchFromSelection(selectedId, launchText);
  terminals.get(selectedId)?.term.clearSelection();
  showLaunchButton(null);
}

function copyOrPaste(id, term) {
  if (!term.hasSelection()) return paste(id, term);
  window.api.writeClipboard(term.getSelection());
  term.clearSelection();
}

async function paste(id, term) {
  const { text, hasImage } = await window.api.readClipboard();
  if (text) term.paste(text);
  else if (hasImage) terminals.get(id)?.input.pasteImage();
}

// What is typed while the session starts already belongs to it: the backend gets it after the call to attach.
function takesInput(id) {
  return isRunning(state, id) || Boolean(terminals.get(id).attaching);
}

// Shows the session and starts it if it is not running. The answer is the event `screen`.
async function attach(id) {
  const entry = terminals.get(id);
  const attaching = window.api.attach(id, entry.term.cols, entry.term.rows);
  entry.attaching = attaching;
  await attaching;
  if (entry.attaching === attaching) entry.attaching = null;
}

function attachUnlessShown(id) {
  const { isAttached, attaching } = terminals.get(id);
  const isShown = isAttached && isRunning(state, id);
  if (!isShown && !attaching) attach(id);
}

// The snapshot only fits the size it was made at. It starts with a reset, and the output that follows it comes later.
function showScreen({ id, snapshot, cols, rows, running }) {
  const entry = terminals.get(id);
  if (!entry) return;
  Object.assign(entry, { attaching: null, isAttached: true, isRestoring: true });
  entry.term.resize(cols, rows);
  entry.term.write(snapshot, () => {
    entry.isRestoring = false;
    fitSelected();
  });
  if (!running) showEnd(id);
}

function showEnd(id) {
  terminals.get(id)?.term.write(`\r\n\x1b[33m${messages.sessionEnded}\x1b[0m\r\n`);
}

function disposeTerminal(id) {
  const entry = terminals.get(id);
  if (!entry) return;
  entry.term.dispose();
  entry.host.remove();
  terminals.delete(id);
}

function select(id) {
  selectedId = id;
  // First, as the terminal gets the room that is left.
  showPlugins();
  $('placeholder').hidden = true;
  const entry = terminals.get(id) ?? createTerminal(id);
  terminals.forEach((other) => (other.host.hidden = other !== entry));
  fitSelected();
  entry.term.focus();
  attachUnlessShown(id);
  reportView();
  updateLaunchButton();
  renderList();
}

function deselect() {
  selectedId = null;
  showPlugins();
  $('placeholder').hidden = false;
  reportView();
  updateLaunchButton();
}

// The backend marks sessions that finish while nobody looks at them.
function reportView() {
  window.api.view(selectedId, document.hasFocus());
}

function showStore() {
  const visibleIds = new Set(state.store.sessions.filter((s) => !s.archived).map((s) => s.id));
  [...terminals.keys()].filter((id) => !visibleIds.has(id)).forEach(disposeTerminal);
  if (selectedId && !visibleIds.has(selectedId)) deselect();
  showSettings();
  showPlugins();
  applyTerminalStyle();
}

function showSettings() {
  $('default-cwd').value = state.store.defaultCwd;
  $('bypass-permissions').checked = Boolean(state.store.bypassPermissions);
  $('run-as-admin-row').hidden = !state.canRunAsAdmin;
  $('run-as-admin').checked = Boolean(state.store.runAsAdmin);
  $('soft-terminal').checked = Boolean(state.store.softTerminal);
  showPluginSettings();
}

let drawnPluginSettings = '';

// Drawing again would take the input from a field, so a new value alone only goes into the fields that are there.
function showPluginSettings() {
  const plugins = state.plugins ?? [];
  $('plugin-settings').hidden = !state.plugins;
  const withoutValue = ({ value, ...setting }) => setting;
  const drawn = JSON.stringify(
    plugins.map(({ isOpen, settings, ...shown }) => ({ ...shown, settings: settings.map(withoutValue) })),
  );
  if (drawn === drawnPluginSettings) {
    plugins.forEach(showPluginValues);
    return;
  }
  drawnPluginSettings = drawn;
  $('plugin-list').replaceChildren(...plugins.map(pluginEntry));
}

// Not in the field with the keyboard, where the user can have typed on.
function showPluginValues({ id, settings }) {
  const inputs = [...$('plugin-list').querySelectorAll(`[data-plugin="${id}"] [data-setting]`)];
  inputs.filter((input) => input !== document.activeElement).forEach((input) => {
    const { type, value } = settings.find(({ name }) => name === input.dataset.setting);
    if (type === 'checkbox') input.checked = value;
    else input.value = value;
  });
}

// If it did not become what was asked, the old state has to be visible again.
async function changePlugin(change) {
  if ((await change) !== undefined) return;
  drawnPluginSettings = '';
  showPluginSettings();
}

function labelled(text, input, title) {
  const label = document.createElement('label');
  label.title = title;
  const isCheckbox = input.type === 'checkbox';
  label.className = isCheckbox ? 'checkbox-row' : 'text-row';
  label.append(...(isCheckbox ? [input, text] : [text, input]));
  return label;
}

function pluginEntry(plugin) {
  const { id, name, description, isEnabled, problem, settings } = plugin;
  const li = document.createElement('li');
  li.dataset.plugin = id;
  const enabled = document.createElement('input');
  enabled.type = 'checkbox';
  enabled.checked = isEnabled;
  enabled.disabled = Boolean(problem);
  enabled.addEventListener('change', () => changePlugin(window.api.setPluginEnabled(plugin, enabled.checked)));
  li.append(labelled(name, enabled, description));
  if (problem) {
    const reason = document.createElement('small');
    reason.className = 'problem';
    reason.textContent = problem;
    li.append(reason);
  }
  if (isEnabled) li.append(...settings.map((setting) => pluginSetting(id, setting)));
  return li;
}

function pluginSetting(id, { name, label, hint, type, value }) {
  const input = document.createElement('input');
  input.type = type;
  input.dataset.setting = name;
  if (type === 'checkbox') input.checked = value;
  else input.value = value;
  const valueOf = () => (type === 'checkbox' ? input.checked : input.value.trim());
  input.addEventListener('change', () => changePlugin(window.api.setPluginSetting(id, name, valueOf())));
  return labelled(label, input, hint);
}

// After each connect. A backend that is new to this window sends no output until a session is attached again.
function showState(newState) {
  state = newState;
  showStore();
  if (selectedId && isRunning(state, selectedId)) attachUnlessShown(selectedId);
  if (state.updatingTools) showToolsProgress(state.toolsProgress);
  $('new-session').disabled = false;
  if (state.warning) showNotice($('failure'), { title: 'Hinweis', detail: state.warning });
  showBackendNotice();
  reportView();
}

function showLoss(before) {
  terminals.forEach((entry, id) => {
    if (entry.isAttached && isRunning(before, id)) showEnd(id);
    Object.assign(entry, { attaching: null, isAttached: false });
  });
  hideToolsProgress();
}

function showNotice(section, notice) {
  section.hidden = !notice;
  if (!notice) return;
  section.querySelector('h2').textContent = notice.title;
  section.querySelector('p').textContent = notice.detail;
}

const connectingNoticeDelayMs = 1000;
let connection = { status: 'connecting' };
let connectingTimer;

function showConnection(newConnection) {
  connection = newConnection;
  clearTimeout(connectingTimer);
  // Usually it takes only a moment.
  if (connection.status === 'connecting') connectingTimer = setTimeout(showBackendNotice, connectingNoticeDelayMs);
  else showBackendNotice();
}

function showBackendNotice() {
  const resumeHint = 'Enter im Terminal setzt eine Session fort.';
  const notice = messages.backendNotice(connection, state.running.length, resumeHint);
  const button = $('backend-notice').querySelector('button');
  showNotice($('backend-notice'), notice);
  button.hidden = !notice?.button;
  button.textContent = notice?.button ?? '';
}

// How often the user has pressed something in the window.
let inputCount = 0;
const countInput = (e) => {
  if (!e.repeat) inputCount++;
};
window.addEventListener('keydown', countInput, { capture: true });
window.addEventListener('mousedown', countInput, { capture: true });

const pluginColumn = createPluginColumn({
  column: $('plugins'),
  api: {
    ...window.api,
    runPluginAction: (plugin, id, button) => window.api.runPluginAction(plugin, id, button, inputCount),
  },
  leave: () => (selectedId ? focusTerminal() : document.activeElement.blur()),
});

function showPlugins() {
  pluginColumn.show({ plugins: state.plugins ?? [], sessionId: selectedId, width: state.store.pluginWidth });
}

// An action can take minutes. Whoever has gone on meanwhile must not end up typing into the other session.
function openFromPlugin({ id, inputCount: countBefore }) {
  const session = findSession(state, id);
  if (!session) return;
  if (inputCount === countBefore) select(id);
  else showNotice($('failure'), { title: 'Session', detail: messages.sessionReady(session) });
}

const focusTerminal = () => terminals.get(selectedId)?.term.focus();

async function pickInto(input) {
  const folder = await window.api.pickFolder(input.value);
  if (folder) input.value = folder;
  return folder;
}

const eventHandlers = {
  'connection-changed': showConnection,
  state: showState,
  close: (_params, before) => showLoss(before),
  screen: showScreen,
  'pty-data': ({ id, data }) => terminals.get(id)?.term.write(data),
  'pty-exit': ({ id }) => showEnd(id),
  'list-changed': showStore,
  'plugins-changed': () => {
    showPlugins();
    showPluginSettings();
  },
  'update-tools-progress': ({ text }) => showToolsProgress(text),
  'update-tools-ended': ({ result }) => {
    showUpdateResult(messages.updateResult(result));
    showToolsButton();
  },
  failure: (notice) => showNotice($('failure'), notice),
  'select-requested': ({ id }) => findSession(state, id) && select(id),
  'open-from-plugin-requested': openFromPlugin,
  'rename-requested': ({ id }) => startRename(id),
  'edit-note-requested': ({ id }) => startEditNote(id),
  'edit-tags-requested': ({ id }) => startEditTags(id),
};

function handleEvent(event, params) {
  const before = state;
  state = applyEvent(state, event, params);
  eventHandlers[event]?.(params, before);
  pluginColumn.handleEvent(event, params);
  if (state !== before) renderList();
  if (state.appUpdate !== before.appUpdate) showAppUpdate();
}

setInterval(() => {
  if (state.permissions.length) renderPermissions();
}, 30000);
window.addEventListener('focus', reportView);
window.addEventListener('blur', reportView);

$('list-filter').addEventListener('input', renderList);

$('default-cwd-label').textContent = messages.settings.defaultCwd.label;
$('bypass-permissions-row').append(messages.settings.bypassPermissions.label);
$('bypass-permissions-row').title = messages.settings.bypassPermissions.hint;
$('run-as-admin-row').append(messages.settings.runAsAdmin.label);
$('run-as-admin-row').title = messages.settings.runAsAdmin.hint;

// If the backend has not taken it, the setting must not look as if it had.
async function changeSetting(change) {
  if ((await change) === undefined) showSettings();
}

$('default-cwd').addEventListener('change', (e) => changeSetting(window.api.setDefaultCwd(e.target.value.trim())));
$('pick-default').addEventListener('click', async () => {
  const folder = await pickInto($('default-cwd'));
  if (folder) changeSetting(window.api.setDefaultCwd(folder));
});

$('launch-selection').addEventListener('click', launchSelection);

function showUpdateResult({ title, lines }) {
  $('update-result-title').textContent = title;
  $('update-result-detail').textContent = lines.join('\n');
  $('update-result-buttons').hidden = false;
  $('update-result').hidden = false;
}

// From the click on, before the backend reports the first step.
let isToolsUpdateRequested = false;

function showToolsButton() {
  $('update-tools').disabled = isToolsUpdateRequested || state.updatingTools;
}

// Also in a window that was opened during the update.
function showToolsProgress(text) {
  showUpdateResult(messages.updateStarted);
  if (text) $('update-result-detail').textContent = text;
  $('update-result-buttons').hidden = true;
  showToolsButton();
}

// A result stays.
function hideToolsProgress() {
  const showsProgress = $('update-result-buttons').hidden;
  if (showsProgress) $('update-result').hidden = true;
  showToolsButton();
}

// The result comes with the event `update-tools-ended`.
async function updateTools() {
  isToolsUpdateRequested = true;
  showToolsProgress();
  await window.api.updateTools();
  isToolsUpdateRequested = false;
  hideToolsProgress();
}

$('update-tools').addEventListener('click', updateTools);
$('close-update-result').addEventListener('click', () => {
  $('update-result').hidden = true;
});

// Without a backend nothing is known of updates.
function showAppUpdate() {
  const { appUpdate } = state;
  const button = $('app-update');
  button.textContent = appUpdate ? messages.appUpdateLabel(appUpdate) : '';
  button.title = appUpdate?.message ?? 'Sucht bei GitHub nach einer neueren Version von Claude Sessions.';
  button.disabled = !appUpdate || ['checking', 'downloading', 'installing'].includes(appUpdate.state);
  button.classList.toggle('ready', appUpdate?.state === 'available');
}

$('app-update').addEventListener('click', () => {
  if (state.appUpdate.state === 'available') window.api.installAppUpdate();
  else window.api.checkAppUpdate();
});

$('bypass-permissions').addEventListener('change', (e) => changeSetting(window.api.setBypassPermissions(e.target.checked)));
$('run-as-admin').addEventListener('change', (e) => changeSetting(window.api.setRunAsAdmin(e.target.checked)));
$('soft-terminal').addEventListener('change', (e) => changeSetting(window.api.setSoftTerminal(e.target.checked)));
$('failure')
  .querySelector('button')
  .addEventListener('click', () => ($('failure').hidden = true));
$('backend-notice')
  .querySelector('button')
  .addEventListener('click', () => {
    if (connection.status === 'failed') window.api.retryConnection();
    $('backend-notice').hidden = true;
  });
$('open-plugin-folder').addEventListener('click', () => window.api.openPluginFolder());
// To the plugins and back.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'F6' || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (pluginColumn.hasFocus()) pluginColumn.leave();
  else pluginColumn.focus();
});
$('end-everything').addEventListener('click', () => window.api.endEverything());
$('toggle-settings').addEventListener('click', (e) => {
  const settings = $('settings');
  settings.hidden = !settings.hidden;
  // One that was put into the folder meanwhile. A backend from before the plugins does not know them.
  if (!settings.hidden && state.plugins) window.api.scanPlugins();
  e.currentTarget.setAttribute('aria-expanded', String(!settings.hidden));
});

$('new-session').addEventListener('click', () => {
  $('new-form').hidden = false;
  $('new-name').value = '';
  $('new-note').value = '';
  $('new-cwd').value = state.store.defaultCwd;
  $('new-cwd').setCustomValidity('');
  $('new-name').focus();
});
$('pick-new').addEventListener('click', async () => {
  if (await pickInto($('new-cwd'))) $('new-cwd').setCustomValidity('');
});
$('new-cwd').addEventListener('input', () => $('new-cwd').setCustomValidity(''));
$('cancel-new').addEventListener('click', () => {
  $('new-cwd').setCustomValidity('');
  $('new-form').hidden = true;
});
$('new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const cwd = $('new-cwd').value.trim();
  const id = await window.api.create({ name: $('new-name').value.trim(), cwd, note: $('new-note').value.trim() });
  const hasFailed = id === undefined;
  if (hasFailed) return;
  if (!id) {
    $('new-cwd').setCustomValidity(messages.folderMissing(cwd));
    $('new-cwd').reportValidity();
    return;
  }
  $('new-form').hidden = true;
  select(id);
});

new ResizeObserver(fitSelected).observe($('terminals'));
document.fonts.addEventListener('loadingdone', fitSelected);

window.api.onEvent(handleEvent);
window.api.ready();
