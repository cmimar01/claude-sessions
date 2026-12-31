const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const {
  defaultDataDir,
  lockAddress,
  pipeAddress,
  readBackendInfo,
  removeBackendInfo,
  writeBackendInfo,
} = require('./address');
const { canRunAsAdmin } = require('./admin-rights');
const { createAppUpdate } = require('./app-update');
const { createRepeater } = require('./background');
const { findBackgroundJob } = require('./background-job');
const { createHooks, handleHookEvent } = require('./hooks');
const { findInstalledApp } = require('./installed');
const { createLaunches } = require('./launches');
const { createRunningFile, endLeftovers } = require('./leftovers');
const { createLog, describeError } = require('./log');
const { createMethods } = require('./methods');
const { createNotify } = require('./notify');
const { createOutdatedRestart } = require('./outdated-restart');
const { createPlugins } = require('./plugins');
const { createSkillHistoryPlugin } = require('./plugins/skill-history');
const { createServer } = require('./server');
const { createSessions } = require('./sessions');
const { createSkillHistory } = require('./skill-history');
const { createStandby } = require('./standby');
const { createStartupContext } = require('./startup-context');
const { createStatus } = require('./status');
const { createStore } = require('./store');
const { createToolsUpdate } = require('./tools-update');
const { createTranscripts } = require('./transcripts');
const { startTray } = require('./tray');
const { version } = require('../package.json');

const CHECK_INTERVAL_MS = 1000;
const CLEANUP_INTERVAL_MS = 4 * 60 * 60 * 1000;

// Resolves to false if another process already listens there.
function listen(server, address) {
  return new Promise((resolve, reject) => {
    const onError = (err) => (err.code === 'EADDRINUSE' ? resolve(false) : reject(err));
    server.once('error', onError);
    server.listen(address, () => {
      server.off('error', onError);
      resolve(true);
    });
  });
}

// On Windows the pipe itself is the lock: only one process can create it, and it vanishes with that process.
// A Linux socket file outlives a killed backend. Only the holder of the lock may remove it, so it is never
// that of a backend that has just started. The lock is held until the process ends.
async function listenAsOnly(pipe, dataDir) {
  const address = pipeAddress(dataDir);
  if (process.platform === 'win32') return listen(pipe, address);

  const lock = net.createServer((stream) => stream.destroy());
  if (!(await listen(lock, lockAddress(dataDir)))) return false;
  pipe.on('close', () => lock.close());
  fs.rmSync(address, { force: true });
  if (!(await listen(pipe, address))) throw new Error(`${address} ist belegt`);
  fs.chmodSync(address, 0o600);
  return true;
}

function onlyShutdown({ shutdown }) {
  return { shutdown: async () => shutdown() };
}

// Resolves to null if a backend already runs for this folder. `prepare` runs once this one has won it, until it is done
// nobody can connect. Nothing may be thrown in `isInUse`, `onStop` and `onConnectionChange`, it would end the process.
// `onStop` comes before another backend can take over the folder.
async function startBackend({
  dataDir,
  idleMs = 60000,
  prepare = async () => {},
  createMethods = onlyShutdown,
  isInUse = () => false,
  countSessions,
  onStop = () => {},
  onConnectionChange = () => {},
  log = createLog(dataDir),
}) {
  let server;
  let checkTimer;
  let lastUsedAt;
  let isStopping = false;

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The pipe is there before the server. Whoever comes too early tries again.
  const pipe = net.createServer((stream) => (server ? server.accept(stream) : stream.destroy()));
  const ended = new Promise((resolve) => pipe.on('close', resolve));
  if (!(await listenAsOnly(pipe, dataDir))) return null;
  await prepare();
  lastUsedAt = Date.now();

  function stop() {
    if (isStopping) return;
    isStopping = true;
    clearInterval(checkTimer);
    onStop();
    removeBackendInfo(dataDir);
    pipe.close();
    server.close();
  }

  function check() {
    if (isInUse() || server.connectedKind()) lastUsedAt = Date.now();
    if (Date.now() - lastUsedAt >= idleMs) stop();
    else if (!readBackendInfo(dataDir)) restoreInfo();
  }

  // Without backend.json no UI finds the token. That it cannot be written now is no reason to end running sessions.
  function restoreInfo() {
    try {
      writeInfo(1);
    } catch {
      // The next check tries again. Retrying here would block the event loop.
    }
  }

  function writeInfo(renameAttempts) {
    const info = { address: pipeAddress(dataDir), token, pid: process.pid, version };
    writeBackendInfo(dataDir, info, renameAttempts);
  }

  const token = crypto.randomBytes(32).toString('hex');
  const methods = createMethods({
    // Creating the methods can already change the list. Nobody is connected then, and whoever comes asks for all of it.
    emit: (event, params) => server?.emit(event, params),
    // Deferred, so that the method that calls this last is still answered.
    shutdown: () => void setImmediate(stop),
    connectedKind: () => server.connectedKind(),
  });
  server = createServer({
    token,
    version,
    methods,
    countSessions,
    onConnectionChange: () => {
      lastUsedAt = Date.now();
      onConnectionChange();
    },
    log,
  });
  writeInfo();
  checkTimer = setInterval(check, Math.min(CHECK_INTERVAL_MS, idleMs / 4));
  return { stop, ended, address: pipeAddress(dataDir), token };
}

function installedClaude(homeDir) {
  const executableName = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const nativeInstallPath = path.join(homeDir, '.local', 'bin', executableName);
  return { file: fs.existsSync(nativeInstallPath) ? nativeInstallPath : executableName, args: [] };
}

function createServices({
  emit,
  shutdown,
  connectedKind,
  dataDir,
  homeDir,
  imageDir,
  claude,
  env,
  hooks,
  notify,
  standby,
  startupCheckMs,
  runningFile,
  appUpdate,
  canRunAsAdmin,
  log,
}) {
  const store = createStore({ dataDir, homeDir, onChange: (state) => emit('list-changed', { store: state }) });
  const status = createStatus({
    emit,
    isRunning: (id) => sessions.isRunning(id),
    onWorkingChange: (isWorking) => standby.setActive(isWorking),
    onNewPermission: ({ id, tool, summary }) => {
      if (connectedKind()) return;
      notify({
        title: `Freigabe: ${store.find(id)?.name ?? 'Session'}`,
        body: summary ? `${tool}: ${summary}` : tool,
      });
    },
  });
  const projectsDir = path.join(homeDir, '.claude', 'projects');
  const startupContext = createStartupContext({
    homeDir,
    claudeFile: claude.file,
    env,
    runningIds: () => sessions.runningIds(),
    emit,
    log,
    intervalMs: startupCheckMs,
  });
  const sessions = createSessions({
    store,
    status,
    hooks,
    emit,
    claude,
    env,
    projectsDir,
    findBackgroundJob: (claudeSessionId) => findBackgroundJob({ homeDir, claudeSessionId }),
    log,
    canRunAsAdmin,
    runningFile,
    onClaudeStart: (session) => void startupContext.noteStart(session),
    onRunningChange: startupContext.noteRunning,
  });
  const transcripts = createTranscripts({ store, sessions, homeDir, imageDir, env, log });
  const plugins = createPlugins({
    store,
    dataDir,
    homeDir,
    env,
    emit,
    createSession: sessions.createWithPrompt,
    log,
    logOutput: createLog(dataDir, { fileName: 'plugins.log' }),
    builtIns: [createSkillHistoryPlugin(createSkillHistory({ store, transcripts }))],
  });
  const outdatedRestart = createOutdatedRestart({ startupContext, sessions, status, log });
  return {
    store,
    status,
    sessions,
    startupContext,
    outdatedRestart,
    toolsUpdate: createToolsUpdate({ claude, env, homeDir, emit, restartOutdated: outdatedRestart.restartAll, log }),
    transcripts,
    plugins,
    launches: createLaunches({ store, homeDir, env, create: sessions.launch }),
    appUpdate: createAppUpdate({ version, dataDir, emit, log, ...appUpdate }),
    canRunAsAdmin,
    shutdown,
  };
}

// Entries without a transcript and old images, now and again after each interval.
function startCleanups(transcripts, intervalMs, log) {
  const cleanups = [transcripts.removeOrphans, transcripts.removeOldImages].map((run) =>
    createRepeater({ run, intervalMs, onError: (error) => log(`Aufräumen fehlgeschlagen: ${describeError(error)}`) }),
  );
  cleanups.forEach(({ runNow }) => void runNow());
  return () => cleanups.forEach(({ stop }) => stop());
}

// Resolves to null if a backend already runs for this folder.
async function startSessionBackend({
  dataDir,
  idleMs,
  homeDir = os.homedir(),
  imageDir = path.join(os.tmpdir(), 'claude-sessions'),
  claude = installedClaude(homeDir),
  env = process.env,
  log = createLog(dataDir),
  notify = createNotify({ log }),
  standby = createStandby({ log }),
  startupCheckMs,
  cleanupMs = CLEANUP_INTERVAL_MS,
  endLeftovers: endOldProcesses = endLeftovers,
  appUpdate = { app: findInstalledApp() },
  checkAdminRights = canRunAsAdmin,
}) {
  let services;
  let hasAdminRights;
  let runningFile;
  let stopCleanups = () => {};
  const hooks = createHooks({
    onEvent: (id, event) => {
      const { store, status, sessions, outdatedRestart, plugins } = services;
      const session = store.find(id);
      sessions.noteHook(id, event.hook_event_name);
      const onStop = (sessionId) => void outdatedRestart.onReplyEnd(sessionId);
      return session && handleHookEvent({ session, event, status, store, onStop, onProgress: plugins.noteProgress });
    },
    log,
  });
  await hooks.start();
  const backend = await startBackend({
    dataDir,
    idleMs,
    prepare: async () => {
      const [blocked, isAllowed] = await Promise.all([endOldProcesses({ dataDir, log }), checkAdminRights({ log })]);
      runningFile = createRunningFile({ dataDir, log, blocked });
      hasAdminRights = isAllowed;
    },
    // Not before this process has won the folder: reading the list can move it aside.
    createMethods: (connection) => {
      services = createServices({
        ...connection,
        dataDir,
        homeDir,
        imageDir,
        claude,
        env,
        hooks,
        notify,
        standby,
        startupCheckMs,
        runningFile,
        appUpdate,
        canRunAsAdmin: hasAdminRights,
        log,
      });
      return createMethods(services);
    },
    isInUse: () => services.sessions.hasProcesses() || services.toolsUpdate.isRunning(),
    countSessions: () => ({
      running: services.sessions.runningIds().length,
      busy: services.status.snapshot().busy.length,
    }),
    onConnectionChange: () => {
      services.status.setView({ id: null, focused: false });
      services.sessions.detachAll();
      services.launches.forget();
      services.toolsUpdate.sendProgress();
      // Whoever wanted the update has gone. Sessions that run on for the next UI must not end for it.
      services.appUpdate.cancel();
    },
    onStop: () => {
      stopCleanups();
      services.plugins.stop();
      services.startupContext.stop();
      services.toolsUpdate.stop();
      services.appUpdate.stop();
    },
    log,
  });
  if (!backend) {
    hooks.stop();
    return null;
  }
  services.appUpdate.start();
  startTray({ address: backend.address, token: backend.token, env, log });
  stopCleanups = startCleanups(services.transcripts, cleanupMs, log);
  void backend.ended.then(hooks.stop);
  return { ...backend, store: services.store, sessions: services.sessions };
}

function logCrash(dataDir, error) {
  const text = String(error?.stack ?? error).replace(/\s*\n\s*/g, ' | ');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(path.join(dataDir, 'crash.log'), `${new Date().toISOString()} Backend abgestürzt: ${text}\n`);
}

async function main() {
  const dataDir = path.resolve(process.argv[2] ?? defaultDataDir());
  process.on('uncaughtException', (error) => {
    try {
      logCrash(dataDir, error);
    } finally {
      process.exit(1);
    }
  });

  const backend = await startSessionBackend({ dataDir });
  await backend?.ended;
  process.exit(0);
}

if (require.main === module) main();

module.exports = { startBackend, startSessionBackend };
