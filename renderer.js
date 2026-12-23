const { applyEvent, findSession, isRunning, sessionState, waitingCounts, waitingTime } = sessionList;
const { imageNumberAt, launchableText, linkAt, pathCandidatesAt } = terminalText;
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

// More than any path or link needs.
const maxRowsAround = 50;

function rowText(term, row) {
  const line = term.buffer.active.getLine(row);
  if (!line) return { text: '', indexByCol: [] };
  let text = '';
  const indexByCol = [];
  for (let col = 0; col < term.cols; col++) {
    const cell = line.getCell(col);
    indexByCol[col] = text.length;
    if (cell.getWidth() > 0) text += cell.getChars() || ' ';
  }
  return { text, indexByCol };
}

function clickedCell(term, event) {
  const screen = term.element.querySelector('.xterm-screen').getBoundingClientRect();
  const col = Math.floor(((event.clientX - screen.left) / screen.width) * term.cols);
  const row = Math.floor(((event.clientY - screen.top) / screen.height) * term.rows);
  const isInsideScreen = col >= 0 && col < term.cols && row >= 0 && row < term.rows;
  return isInsideScreen ? { col, row: row + term.buffer.active.viewportY } : null;
}

// The rows around a cell with everything the terminal has wrapped, in the form that terminal-text.js reads.
function textAround(term, { col, row }) {
  const buffer = term.buffer.active;
  const isWrapped = (y) => Boolean(buffer.getLine(y)?.isWrapped);
  let first = row - 1;
  while (isWrapped(first) && first > row - maxRowsAround) first--;
  let last = row + 1;
  while (isWrapped(last + 1) && last < row + maxRowsAround) last++;
  const rows = [];
  for (let y = first; y <= last; y++) rows.push({ text: rowText(term, y).text, isWrapped: isWrapped(y) });
  return { rows, position: { row: row - first, index: rowText(term, row).indexByCol[col] } };
}

function selectAndCopy(term, row, found) {
  const { text, indexByCol } = rowText(term, row);
  const colOf = (index) => Math.max(0, indexByCol.findIndex((i) => i >= index));
  const startCol = colOf(found.start);
  const endIndex = Math.min(found.start + found.text.length, text.length);
  const endCol = endIndex >= text.length ? term.cols : colOf(endIndex);
  term.select(startCol, row, endCol - startCol);
  window.api.writeClipboard(found.text);
}

async function selectPathOrUrl(id, term, event) {
  const cell = clickedCell(term, event);
  if (!cell) return false;
  const { rows, position } = textAround(term, cell);
  const url = linkAt(rows, position);
  if (url) {
    selectAndCopy(term, cell.row, url);
    return true;
  }
  const candidates = pathCandidatesAt(rows, position);
  if (candidates.length === 0) return false;
  const existing = (await window.api.findFile(id, candidates.map((c) => c.text)))?.candidate;
  const token = candidates.reduce((shortest, c) => (c.text.length < shortest.text.length ? c : shortest));
  selectAndCopy(term, cell.row, candidates.find((c) => c.text === existing) ?? token);
  return true;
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
  const payload = data.slice(data.indexOf(';') + 1);
  const isBase64 = /^[A-Za-z0-9+/]+=*$/.test(payload);
  if (!isBase64) return true;
  const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
  window.api.writeClipboard(new TextDecoder().decode(bytes));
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
  showSkills();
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
  showSkills();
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
  showSkills();
  applyTerminalStyle();
}

function showSettings() {
  $('default-cwd').value = state.store.defaultCwd;
  $('bypass-permissions').checked = Boolean(state.store.bypassPermissions);
  $('soft-terminal').checked = Boolean(state.store.softTerminal);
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

const skills = skillList.createSkillList({ load: window.api.skillHistory, onChange: renderSkills });
const areSkillsOpen = () => Boolean(state.store.skillHistoryShown?.gui);
// The skills whose arguments are shown in full. They are counted from the oldest one, so that a new one changes nothing.
let openSkills = { id: null, indexes: new Set() };
let drawnSkills = '';

function showSkills() {
  if (openSkills.id !== selectedId) openSkills = { id: selectedId, indexes: new Set() };
  skills.show(selectedId);
  renderSkills();
}

// Drawing again takes away the selection of text, and clicks that have begun.
function renderSkills() {
  const entries = skills.entries();
  const isOpen = areSkillsOpen();
  const today = new Date().toDateString();
  const drawn = JSON.stringify([selectedId, isOpen, entries, [...openSkills.indexes], today]);
  if (drawn === drawnSkills) return;
  drawnSkills = drawn;
  $('skill-history').hidden = !selectedId;
  $('skill-history').classList.toggle('closed', !isOpen);
  $('toggle-skills').textContent = skillList.skillHistoryTitle(entries);
  $('toggle-skills').setAttribute('aria-expanded', String(isOpen));
  $('no-skills').textContent = entries?.length === 0 ? skillList.noSkills : '';
  const focusedIndex = document.activeElement.closest('#skill-list li')?.dataset.index;
  $('skill-list').replaceChildren(...(entries ?? []).map(skillItem).reverse());
  if (focusedIndex) $('skill-list').querySelector(`[data-index="${focusedIndex}"]`)?.focus();
}

function skillItem(entry, index) {
  const { at, skill, args, by } = entry;
  const li = document.createElement('li');
  li.title = skillList.skillDetails(entry);
  li.dataset.index = index;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = skill;
  const origin = document.createElement('small');
  origin.textContent = `${skillList.skillTime(at)} · ${skillList.origins[by]}`;
  li.append(name, origin);
  if (!args.trim()) return li;
  const isOpen = openSkills.indexes.has(index);
  const detail = document.createElement('small');
  detail.className = 'args';
  detail.textContent = isOpen ? args : skillList.firstLine(args);
  li.classList.add('has-args');
  li.classList.toggle('open', isOpen);
  li.append(detail);
  li.tabIndex = 0;
  li.setAttribute('role', 'button');
  li.setAttribute('aria-expanded', String(isOpen));
  li.addEventListener('click', () => {
    // Whoever selects some of the text does not want to close it.
    if (!getSelection().isCollapsed) return;
    toggleSkill(index);
    focusTerminal();
  });
  li.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    toggleSkill(index);
  });
  return li;
}

function toggleSkill(index) {
  const { indexes } = openSkills;
  if (!indexes.delete(index)) indexes.add(index);
  renderSkills();
}

const focusTerminal = () => terminals.get(selectedId)?.term.focus();

$('toggle-skills').addEventListener('click', (e) => {
  window.api.setSkillHistoryShown(!areSkillsOpen());
  // Whoever has pressed a key instead of the mouse goes on to the entries.
  if (e.detail > 0) focusTerminal();
});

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
  'update-tools-progress': ({ text }) => showToolsProgress(text),
  'update-tools-ended': ({ result }) => {
    showUpdateResult(messages.updateResult(result));
    showToolsButton();
  },
  'app-update-changed': showAppUpdate,
  failure: (notice) => showNotice($('failure'), notice),
  'select-requested': ({ id }) => findSession(state, id) && select(id),
  'rename-requested': ({ id }) => startRename(id),
  'edit-note-requested': ({ id }) => startEditNote(id),
  'edit-tags-requested': ({ id }) => startEditTags(id),
};

function handleEvent(event, params) {
  const before = state;
  state = applyEvent(state, event, params);
  eventHandlers[event]?.(params, before);
  skills.handleEvent(event, params);
  if (state !== before) renderList();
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

function showUpdateResult({ title, lines, outdatedCount }) {
  $('update-result-title').textContent = title;
  $('update-result-detail').textContent = lines.join('\n');
  $('update-result-buttons').hidden = false;
  const { confirm, cancel } = messages.updateResultButtons(outdatedCount);
  $('restart-outdated').hidden = !confirm;
  $('restart-outdated').textContent = confirm ?? '';
  $('close-update-result').textContent = cancel;
  $('update-result').hidden = false;
}

// From the click on, before the backend reports the first step.
let isToolsUpdateRequested = false;

function showToolsButton() {
  $('update-tools').disabled = isToolsUpdateRequested || state.updatingTools;
}

// Also in a window that was opened during the update.
function showToolsProgress(text) {
  showUpdateResult({ ...messages.updateStarted, outdatedCount: 0 });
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
$('restart-outdated').addEventListener('click', () => {
  window.api.restartOutdated();
  $('update-result').hidden = true;
});
$('close-update-result').addEventListener('click', () => {
  $('update-result').hidden = true;
});

const appUpdateLabels = {
  idle: (update) => `v${update.installed} · Nach Updates suchen`,
  checking: (update) => `v${update.installed} · Suche Update…`,
  downloading: (update) => `Update ${update.version} wird geladen (${update.percent} %)`,
  current: (update) => `v${update.installed} · aktuell`,
  downloaded: (update) => `Auf ${update.version} aktualisieren und neu starten`,
  failed: (update) => `v${update.installed} · Update-Suche fehlgeschlagen`,
};
let appUpdate;

function showAppUpdate(update) {
  appUpdate = update;
  const button = $('app-update');
  button.textContent = appUpdateLabels[update.state](update);
  button.title = update.message ?? 'Sucht bei GitHub nach einer neueren Version von Claude Sessions.';
  button.disabled = ['checking', 'downloading'].includes(update.state);
  button.classList.toggle('ready', update.state === 'downloaded');
}

$('app-update').addEventListener('click', () => {
  if (appUpdate.state === 'downloaded') window.api.installAppUpdate();
  else window.api.checkAppUpdate();
});

$('bypass-permissions').addEventListener('change', (e) => changeSetting(window.api.setBypassPermissions(e.target.checked)));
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
$('end-everything').addEventListener('click', () => window.api.endEverything());
$('toggle-settings').addEventListener('click', (e) => {
  const settings = $('settings');
  settings.hidden = !settings.hidden;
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
