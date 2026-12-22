const { applyEvent, findSession, isRunning, sessionState, waitingCounts, waitingTime } = sessionList;
const { imageNumberAt, launchableText, linkAt, pathCandidatesAt } = terminalText;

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

function change(event, params) {
  state = applyEvent(state, event, params);
  renderList();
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

const isInView = (id) => id === selectedId && document.hasFocus();

function onBusyChanged(ids) {
  const finished = state.busy.filter((id) => !ids.includes(id) && isRunning(state, id) && !isInView(id));
  const attention = new Set([...state.attention, ...finished]);
  ids.forEach((id) => attention.delete(id));
  state = applyEvent(state, 'attention-changed', { ids: [...attention] });
  change('busy-changed', { ids });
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

function setRunning(id, runs) {
  const others = state.running.filter((other) => other !== id);
  state = applyEvent(state, 'running-changed', { ids: runs ? [...others, id] : others });
}

function clearAttention(id) {
  state = applyEvent(state, 'attention-changed', { ids: state.attention.filter((other) => other !== id) });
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

function startRename(id) {
  const name = document.querySelector(`li[data-id="${id}"] .name`);
  editInPlace(id, name, (newName) => {
    const session = findSession(state, id);
    if (newName && session && newName !== session.name) window.api.rename(id, newName);
  });
}

function startEditNote(id) {
  const note = document.querySelector(`li[data-id="${id}"] .note`);
  editInPlace(id, note, (text) => window.api.setNote(id, text));
}

function startEditTags(id) {
  const tags = document.querySelector(`li[data-id="${id}"] .tags`);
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
    else if (isNewline) insertNewline(id);
    else if (isFind) openTranscriptSearch(id);
    else queueRecall(id, historyStep);
    return false;
  });
  term.onData((data) => {
    Object.assign(terminals.get(id), { history: null, historyIndex: -1 });
    const isInterruptKey = data === '\x1b' || data === '\x03';
    if (isRunning(state, id) && isInterruptKey) window.api.markWaiting(id);
    if (isRunning(state, id)) window.api.write(id, data);
    else if (data === '\r') start(id);
  });
  term.onResize(({ cols, rows }) => window.api.resize(id, cols, rows));
  term.onSelectionChange(updateLaunchButton);
  const entry = { term, fit, host, history: null, historyIndex: -1, recall: Promise.resolve() };
  terminals.set(id, entry);
  return entry;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function queueRecall(id, step) {
  const entry = terminals.get(id);
  entry.recall = entry.recall.then(() => recallPrompt(id, step));
}

async function recallPrompt(id, step) {
  const canRecall = isRunning(state, id) && !state.busy.includes(id);
  if (!canRecall) return;
  const entry = terminals.get(id);
  entry.history ??= await window.api.promptHistory(id);
  const index = Math.max(-1, Math.min(entry.historyIndex + step, entry.history.length - 1));
  if (index === entry.historyIndex) return;
  entry.historyIndex = index;
  await replaceInput(id, entry.term, index === -1 ? '' : entry.history[index]);
}

const killLinePair = '\x0b\x15';
const killLinePairsPerChunk = 5;
const killChunks = 10;

async function replaceInput(id, term, text) {
  for (let chunk = 0; chunk < killChunks; chunk++) {
    window.api.write(id, killLinePair.repeat(killLinePairsPerChunk));
    await pause(15);
  }
  await pause(50);
  if (text && term.modes.bracketedPasteMode) window.api.write(id, `\x1b[200~${text}\x1b[201~`);
}

const transcriptModeKey = '\x0f';
const transcriptModeDelayMs = 100;

async function openTranscriptSearch(id) {
  if (!isRunning(state, id)) return;
  window.api.write(id, transcriptModeKey);
  await pause(transcriptModeDelayMs);
  window.api.write(id, '/');
}

// xterm.js sends a plain CR for Ctrl+Enter, which Claude Code treats as submit; LF (Ctrl+J) inserts a line break.
function insertNewline(id) {
  if (isRunning(state, id)) window.api.write(id, '\n');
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
  const existing = await window.api.findFile(id, candidates.map((c) => c.text));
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
  else if (hasImage) window.api.pasteImage(id);
}

function start(id) {
  const { term } = terminals.get(id);
  setRunning(id, true);
  window.api.attach(id, term.cols, term.rows);
  renderList();
}

function disposeTerminal(id) {
  const entry = terminals.get(id);
  if (!entry) return;
  entry.term.dispose();
  entry.host.remove();
  terminals.delete(id);
  setRunning(id, false);
  clearAttention(id);
}

function select(id) {
  selectedId = id;
  $('placeholder').hidden = true;
  const entry = terminals.get(id) ?? createTerminal(id);
  terminals.forEach((other) => (other.host.hidden = other !== entry));
  entry.fit.fit();
  entry.term.focus();
  clearAttention(id);
  if (!isRunning(state, id)) start(id);
  updateLaunchButton();
  renderList();
}

function deselect() {
  selectedId = null;
  $('placeholder').hidden = false;
  updateLaunchButton();
}

function onStoreChanged(store) {
  state = applyEvent(state, 'list-changed', { store });
  const visibleIds = new Set(store.sessions.filter((s) => !s.archived).map((s) => s.id));
  [...terminals.keys()].filter((id) => !visibleIds.has(id)).forEach(disposeTerminal);
  if (selectedId && !visibleIds.has(selectedId)) deselect();
  $('default-cwd').value = store.defaultCwd;
  $('bypass-permissions').checked = Boolean(store.bypassPermissions);
  $('soft-terminal').checked = Boolean(store.softTerminal);
  applyTerminalStyle();
  renderList();
}

async function pickInto(input) {
  const folder = await window.api.pickFolder(input.value);
  if (folder) input.value = folder;
  return folder;
}

window.api.onData((id, data) => terminals.get(id)?.term.write(data));
window.api.onExit((id) => {
  setRunning(id, false);
  clearAttention(id);
  terminals.get(id)?.term.write(`\r\n\x1b[33m${messages.sessionEnded}\x1b[0m\r\n`);
  renderList();
});
window.api.onListChanged(onStoreChanged);
window.api.onRenameRequested(startRename);
window.api.onEditNoteRequested(startEditNote);
window.api.onEditTagsRequested(startEditTags);
window.api.onSelectRequested(select);
window.api.onRestartRequested((id) => {
  setRunning(id, false);
  select(id);
});
window.api.onBusyChanged(onBusyChanged);
window.api.onPermissionsChanged((entries) => change('permissions-changed', { entries }));
setInterval(() => {
  if (state.permissions.length) renderPermissions();
}, 30000);
window.api.onBackgroundRestartRequested((id) => {
  setRunning(id, false);
  start(id);
});
window.api.onOutdatedChanged((ids) => change('outdated-changed', { ids }));
window.addEventListener('focus', () => {
  if (!state.attention.includes(selectedId)) return;
  clearAttention(selectedId);
  renderList();
});

$('list-filter').addEventListener('input', renderList);
$('default-cwd').addEventListener('change', (e) => window.api.setDefaultCwd(e.target.value.trim()));
$('pick-default').addEventListener('click', async () => {
  const folder = await pickInto($('default-cwd'));
  if (folder) window.api.setDefaultCwd(folder);
});

$('launch-selection').addEventListener('click', launchSelection);

function showUpdateResult({ title, lines, outdatedCount }) {
  $('update-result-title').textContent = title;
  $('update-result-detail').textContent = lines.join('\n');
  $('update-result-buttons').hidden = false;
  $('restart-outdated').hidden = !outdatedCount;
  $('close-update-result').textContent = outdatedCount ? 'Später' : 'Schliessen';
  $('update-result').hidden = false;
}

window.api.onUpdateToolsProgress((text) => {
  $('update-result-detail').textContent = text;
});

$('update-tools').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  showUpdateResult({ ...messages.updateStarted, outdatedCount: 0 });
  $('update-result-buttons').hidden = true;
  try {
    showUpdateResult(messages.updateResult(await window.api.updateTools()));
  } finally {
    button.disabled = false;
  }
});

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
window.api.onAppUpdateChanged(showAppUpdate);
window.api.appUpdate().then(showAppUpdate);

$('bypass-permissions').addEventListener('change', (e) => window.api.setBypassPermissions(e.target.checked));
$('soft-terminal').addEventListener('change', (e) => window.api.setSoftTerminal(e.target.checked));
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
  if (!id) {
    $('new-cwd').setCustomValidity(messages.folderMissing(cwd));
    $('new-cwd').reportValidity();
    return;
  }
  $('new-form').hidden = true;
  select(id);
});

const fitSelected = () => selectedId && terminals.get(selectedId)?.fit.fit();
new ResizeObserver(fitSelected).observe($('terminals'));
document.fonts.addEventListener('loadingdone', fitSelected);

window.api.list().then(async (initialStore) => {
  state = applyEvent(state, 'permissions-changed', { entries: await window.api.permissions() });
  onStoreChanged(initialStore);
});
