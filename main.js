// An AppImage has only one program, so this one also starts the terminal UI. Before everything else: no window, no lock.
const tuiIndex = process.argv.indexOf('--tui');
if (tuiIndex !== -1) process.exit(require('./tui/from-app').runTui(process.argv.slice(tuiIndex + 1)));

const {
  app,
  BrowserWindow,
  crashReporter,
  ipcMain,
  dialog,
  Menu,
  Notification,
  clipboard,
  shell,
  nativeImage,
} = require('electron');
const { once } = require('events');
const fs = require('fs');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');
const { defaultDataDir } = require('./backend/address');
const { createLog, describeError } = require('./backend/log');
const { connect, endBackend } = require('./client/connection');
const { createDesktop } = require('./client/desktop');
const messages = require('./client/messages');
const { createSessionClient } = require('./client/session-client');
const { allowedActions, countText, findSession, isRunning, newPermissions } = require('./client/session-list');

const dataDir = path.resolve(defaultDataDir());
app.setPath('userData', dataDir);
const crashLogPath = path.join(dataDir, 'crash.log');
const log = createLog(dataDir, { fileName: 'gui.log' });
const NOTIFICATION_TIMEOUT_MS = 1000;
// They run while the user types or moves the window. That the backend has gone is already shown then.
const incidentalMethods = new Set(['write', 'resize', 'view', 'mark-waiting']);
// What the window may ask of the backend itself. Everything else goes through this process, which may ask the user.
const windowMethods = new Set([
  ...incidentalMethods,
  'set-default-cwd', 'set-bypass-permissions', 'set-run-as-admin', 'set-soft-terminal', 'create', 'rename', 'set-note', 'set-tags',
  'paste-image', 'prompt-history', 'find-file', 'restart-outdated', 'update-tools', 'check-app-update',
  'plugin-view', 'set-plugin-open', 'set-plugin-setting', 'set-plugin-width', 'scan-plugins',
]);
let win;
let isWindowReady = false;
let connectionState = { status: 'connecting', wasLost: false };
let isBackendEnded = false;
let leaving = null;
let isReadyToQuit = false;

const client = createSessionClient({
  version: app.getVersion(),
  connect: () => connect({ kind: 'gui', dataDir }),
  endBackend: (options) => endBackend({ dataDir, ...options }),
  confirmTakeOver: (kind) => isConfirmed('question', messages.otherUiQuestion(kind), { isDefault: true }),
  confirmReplace: (answer) => isConfirmed('warning', messages.otherVersionQuestion(answer)),
  onEvent: handleClientEvent,
});
const desktop = createDesktop({ call: client.call, shell });

// Everything the window learns goes over this one channel, so that it arrives in the order in which it was sent.
function send(event, params) {
  if (isWindowReady && !win.isDestroyed()) win.webContents.send('event', event, params);
}

function handleClientEvent(event, params, before) {
  if (event === 'connection-changed') handleConnectionChange(params);
  if (event === 'permissions-changed') newPermissions(before, client.state).forEach(notifyPermission);
  if (event === 'update-tools-ended' && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
  send(event, params);
}

function handleConnectionChange(change) {
  connectionState = change;
  const { status, error } = change;
  if (status === 'restarting') log('Das Backend hat sich beendet, ein neues wird gestartet');
  if (status === 'failed') log(`Backend nicht erreichbar: ${describeError(error)}`);
  if (['declined', 'taken-over', 'updating'].includes(status)) leaveAtOnce();
}

function reportFailure(name, error) {
  const notice = messages.failureNotice(error);
  const isIncidental = incidentalMethods.has(name);
  if (!notice || (isIncidental && error.code === 'closed')) return;
  log(`${name} fehlgeschlagen: ${describeError(error)}`);
  if (!isIncidental) send('failure', notice);
}

// Resolves to undefined if it has failed, which the window then shows. An answer of the backend is null at least.
async function attempt(name, run) {
  try {
    return await run();
  } catch (error) {
    reportFailure(name, error);
    return undefined;
  }
}

const request = (method, params) => attempt(method, () => client.call(method, params));

async function isConfirmed(type, { message, detail, confirm, cancel }, { isDefault = false } = {}) {
  const options = { type, message, detail, buttons: [confirm, cancel], defaultId: isDefault ? 0 : 1, cancelId: 1 };
  const { response } = await dialog.showMessageBox(win, options);
  return response === 0;
}

async function pickFolder(startPath) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    defaultPath: startPath,
    properties: ['openDirectory'],
  });
  return canceled ? null : filePaths[0];
}

function select(id) {
  send('select-requested', { id });
}

function bringToFront() {
  if (win.isMinimized()) win.restore();
  win.focus();
}

function notifyPermission(entry) {
  if (win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
  win.flashFrame(true);
  const name = findSession(client.state, entry.id)?.name ?? 'Session';
  const notification = new Notification(messages.permissionNotice(name, entry));
  notification.on('click', () => {
    bringToFront();
    select(entry.id);
  });
  notification.show();
}

async function launchFromSelection(id, text) {
  const plan = await request('launch-plan', { id, text });
  if (plan === undefined) return;
  if (!plan) {
    await dialog.showMessageBox(win, { type: 'info', ...messages.noClaudeLine });
    return;
  }
  if (!(await isConfirmed('question', messages.launchQuestion(plan)))) return;
  const launchedId = await request('launch', { id, plan });
  if (launchedId) select(launchedId);
}

async function changeWorkingDirectory({ id, cwd }) {
  const folder = await pickFolder(cwd);
  if (!folder) return;
  const wasRunning = isRunning(client.state, id);
  const isChanged = (await request('set-cwd', { id, cwd: folder })) !== undefined;
  if (isChanged && wasRunning) select(id);
}

async function restart(id) {
  const isRestarted = (await request('restart', { id })) !== undefined;
  if (isRestarted) select(id);
}

async function fork(id) {
  const forkId = await request('fork', { id });
  if (forkId) select(forkId);
}

async function copyResumeCommand(id) {
  const command = await request('resume-command', { id });
  if (command) clipboard.writeText(command);
}

async function remove(session) {
  if (await isConfirmed('warning', messages.removeQuestion(session))) await request('remove', { id: session.id });
}

// Resolves to what the plugin says about it, null if the user does not want it. The window gets its `inputCount` back
// with a session to open, to see whether the user has gone on meanwhile.
async function runPluginAction({ plugin, id, button, inputCount }) {
  if (button.confirm && !(await isConfirmed('warning', messages.pluginActionQuestion(button)))) return null;
  const { name, value } = button.action;
  const result = await request('plugin-action', { plugin, id, action: name, value });
  if (result) await attempt('plugin-action', () => desktop.openResult(result));
  if (result?.openSession) send('open-from-plugin-requested', { id: result.openSession, inputCount });
  return result?.message ?? null;
}

async function setPluginEnabled(plugin, enabled) {
  const mustAsk = enabled && !plugin.isBuiltIn;
  if (mustAsk && !(await isConfirmed('warning', messages.enablePluginQuestion(plugin)))) return undefined;
  return request('set-plugin-enabled', { plugin: plugin.id, enabled });
}

async function openPluginFolder() {
  const found = await request('scan-plugins');
  if (found) await attempt('open-folder', () => desktop.openFolder(found.folder));
}

function showContextMenu(id) {
  const { state } = client;
  const session = findSession(state, id);
  if (!session) return;
  const allowed = allowedActions(state, id);
  const item = (action, click) => ({
    label: messages.actionLabel(action, state.outdated.length),
    enabled: allowed.has(action),
    click,
  });
  const setArchived = (archived) => request('set-archived', { id, archived });
  const separator = { type: 'separator' };
  Menu.buildFromTemplate([
    item('rename', () => send('rename-requested', { id })),
    item('note', () => send('edit-note-requested', { id })),
    item('tags', () => send('edit-tags-requested', { id })),
    item('copy-resume', () => copyResumeCommand(id)),
    item('open-folder', () => attempt('open-folder', () => desktop.openFolder(session.cwd))),
    {
      ...item('open-link', () => attempt('open-link', () => desktop.openLink(session.link))),
      visible: allowed.has('open-link'),
    },
    separator,
    item('restart', () => restart(id)),
    item('stop', () => request('stop', { id })),
    item('set-cwd', () => changeWorkingDirectory(session)),
    item('fork', () => fork(id)),
    item('restart-outdated', () => request('restart-outdated')),
    separator,
    session.archived ? item('restore', () => setArchived(false)) : item('archive', () => setArchived(true)),
    separator,
    item('remove', () => remove(session)),
  ]).popup({ window: win });
}

ipcMain.on('ready', () => {
  isWindowReady = true;
  send('connection-changed', connectionState);
  // Otherwise it follows with the connection.
  const hasBeenConnected = connectionState.status === 'connected' || connectionState.wasLost;
  if (hasBeenConnected) send('state', client.state);
});
ipcMain.handle('request', (_e, method, params) => {
  if (!windowMethods.has(method)) throw new Error(`Not for the window: ${method}`);
  return request(method, params);
});
// The screen goes to the window as an event, see `send`.
ipcMain.handle('attach', (_e, params) => attempt('attach', () => client.attach(params).then(() => null)));
ipcMain.handle('read-clipboard', async () => ({
  text: await clipboard.readText(),
  hasImage: await clipboard.has('image/png'),
}));
ipcMain.handle('pick-folder', (_e, startPath) => pickFolder(startPath));
ipcMain.handle('plugin-action', (_e, params) => runPluginAction(params));
ipcMain.handle('set-plugin-enabled', (_e, plugin, enabled) => setPluginEnabled(plugin, enabled));
ipcMain.on('open-plugin-folder', openPluginFolder);
ipcMain.on('retry-connection', () => void client.start());
ipcMain.on('end-everything', endEverything);
ipcMain.on('install-app-update', installAppUpdate);
ipcMain.on('context-menu', (_e, id) => showContextMenu(id));
ipcMain.on('launch-from-selection', (_e, id, text) => launchFromSelection(id, text));
ipcMain.on('attention-count', (_e, counts, dataUrl) => showAttentionCount(counts, dataUrl));
ipcMain.on('write-clipboard', (_e, text) => clipboard.writeText(text));
ipcMain.on('open-external', (_e, url) => attempt('open-link', () => desktop.openLink(url)));
ipcMain.on('open-file', (_e, id, candidates) => attempt('open-file', () => desktop.openFile(id, candidates)));
ipcMain.on('open-image', (_e, id, number) => attempt('open-image', () => desktop.openImage(id, number)));

const baseTitle = () => `Claude Sessions ${app.getVersion()}`;
let attentionCount = 0;

function showAttentionCount(counts, dataUrl) {
  if (counts.attention > attentionCount && !win.isFocused()) win.flashFrame(true);
  attentionCount = counts.attention;
  const text = countText(counts);
  win.setTitle(text ? `(${text}) ${baseTitle()}` : baseTitle());
  showBadge(counts.permissions + counts.attention, text, dataUrl);
}

// Windows has no numeric taskbar badge API; the overlay icon is the only place a count can appear on the button.
function showBadge(count, text, dataUrl) {
  if (process.platform !== 'win32') {
    app.setBadgeCount(count);
    return;
  }
  const overlay = count ? nativeImage.createFromDataURL(dataUrl) : null;
  win.setOverlayIcon(overlay, text);
}

// Afterwards the backend and this process end, and the installer starts the new version.
async function installAppUpdate() {
  const confirm = () => isConfirmed('warning', messages.appUpdateQuestion(client.state));
  const wish = { pids: [process.pid], restart: true, confirm };
  await attempt('install-app-update', () => client.installAppUpdate(wish));
}

async function shutdownBackend() {
  isBackendEnded = (await attempt('shutdown', () => client.shutdown().then(() => true))) ?? false;
  return isBackendEnded;
}

async function endEverything() {
  if (!(await client.isConnected())) {
    app.quit();
    return;
  }
  const { state } = client;
  if (state.running.length && !(await isConfirmed('warning', messages.endEverythingQuestion(state)))) return;
  if (await shutdownBackend()) app.quit();
}

// The window may already be closed, so this must not take long.
async function leave() {
  const runningCount = isBackendEnded ? 0 : client.state.running.length;
  client.close();
  if (runningCount) {
    // From here on the app can be opened again.
    app.releaseSingleInstanceLock();
    await notifySessionsGoOn(runningCount);
  }
  isReadyToQuit = true;
  app.quit();
}

async function notifySessionsGoOn(count) {
  const endHint = 'Zum Beenden Claude Sessions öffnen und in den Einstellungen «Alles beenden» wählen.';
  if (!Notification.isSupported()) return;
  const notification = new Notification(messages.sessionsGoOnNotice(count, endHint));
  const isShown = once(notification, 'show');
  notification.show();
  await Promise.race([isShown, delay(NOTIFICATION_TIMEOUT_MS)]);
}

// Another UI goes on with the backend, or the installer waits. Nothing is asked or said any more, not even if a dialog
// is still open.
function leaveAtOnce() {
  logProcessEnd('Hauptprozess regulär beendet');
  app.exit(0);
}

crashReporter.start({ uploadToServer: false });

function logProcessEnd(text) {
  fs.mkdirSync(path.dirname(crashLogPath), { recursive: true });
  fs.appendFileSync(crashLogPath, `${new Date().toISOString()} ${text}\n`);
}

app.on('child-process-gone', (_e, details) =>
  logProcessEnd(`${details.type}-Prozess beendet: ${details.reason}, Exit-Code ${details.exitCode} ${details.name ?? ''}`.trim()),
);
app.on('render-process-gone', (_e, _webContents, details) =>
  logProcessEnd(`Renderer beendet: ${details.reason}, Exit-Code ${details.exitCode}`),
);
app.on('will-quit', () => logProcessEnd('Hauptprozess regulär beendet'));

if (!app.requestSingleInstanceLock()) app.exit(0);

// Without an AppUserModelID, Windows drops toast notifications of an app started via "npm start".
if (process.platform === 'win32') app.setAppUserModelId('com.github.cmimar01.claude-sessions');

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) bringToFront();
});

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: baseTitle(),
    backgroundColor: '#1e1e1e',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.on('page-title-updated', (event) => event.preventDefault());
  win.on('focus', () => win.flashFrame(false));
  win.loadFile('index.html');
  // Not before: while Chromium starts its own processes, the backend would inherit a handle of theirs on Windows, and
  // this process could not exit as long as the backend runs.
  win.webContents.once('did-finish-load', () => void client.start());
});

app.on('before-quit', (event) => {
  if (isReadyToQuit) return;
  event.preventDefault();
  leaving ??= leave();
});
app.on('window-all-closed', () => app.quit());
