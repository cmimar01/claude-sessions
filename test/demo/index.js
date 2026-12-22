// npm run tui:demo: the terminal UI with a backend, sessions and folders of its own. Nothing of the user is touched, and
// nothing is left behind.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pipeAddress } = require('../../backend/address');
const { isAlive, until } = require('../claude-setup');
const { isolatedEnv } = require('../isolated-env');
const { endOwnProcesses, recordedProcesses } = require('../own-processes');
const { called, typed } = require('../skill-entries');
const { conversationOf } = require('./conversations');
const { foldersIn, transcriptFile } = require('./folders');
const { otherFolders, samples } = require('./samples');

const PREFIX = 'claude-sessions-demo-';
const MINUTE_MS = 60000;
const uiPath = path.join(__dirname, '..', '..', 'tui', 'start.js');
const backendPath = path.join(__dirname, 'backend.js');
const guardPath = path.join(__dirname, 'guard.js').replaceAll('\\', '/');

const removeFolder = (dir) => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

// As Claude Code keeps it, for going back to older prompts.
function writeHistory(homeDir, sessions) {
  const prompts = sessions.flatMap(({ id, name }) =>
    conversationOf(name)
      .filter(([kind]) => kind === 'user')
      .map(([, display]) => JSON.stringify({ display, sessionId: id, pastedContents: {} })),
  );
  fs.mkdirSync(path.join(homeDir, '.claude'));
  fs.writeFileSync(path.join(homeDir, '.claude', 'history.jsonl'), `${prompts.join('\n')}\n`);
}

// Every session has one, as the backend takes a session without a transcript for deleted.
function writeTranscripts(folders, sessions) {
  sessions.forEach(({ id, name }, index) => {
    const skills = (samples[index].skills ?? []).map(([age, by, skill, args]) =>
      (by === 'user' ? typed : called)(new Date(Date.now() - age * MINUTE_MS).toISOString(), skill, args),
    );
    const lines = [{ type: 'custom-title', customTitle: name }, ...skills].map((entry) => `${JSON.stringify(entry)}\n`);
    const file = transcriptFile(folders, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join(''));
  });
}

function writeSessions(folders) {
  const { dataDir, sourceDir, homeDir } = folders;
  const sessions = samples.map(({ name, folder, tags, note, link, archived = false }, index) => {
    const id = crypto.randomUUID();
    const at = new Date(Date.now() - (index + 1) * 47 * MINUTE_MS).toISOString();
    const cwd = path.join(sourceDir, folder);
    fs.mkdirSync(cwd, { recursive: true });
    return { id, claudeSessionId: id, name, cwd, link, tags, note, archived, createdAt: at, lastPromptAt: at };
  });
  otherFolders.forEach((folder) => fs.mkdirSync(path.join(sourceDir, folder), { recursive: true }));
  writeHistory(homeDir, sessions);
  writeTranscripts(folders, sessions);
  fs.writeFileSync(path.join(sourceDir, 'infra', 'CLAUDE.md'), 'Vorsicht mit Staging.\n');
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ defaultCwd: sourceDir, sessions }));
}

function createFolder() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), PREFIX)));
  const folders = foldersIn(dir);
  const { dataDir, homeDir, tempDir, sourceDir, playDir } = folders;
  [dataDir, homeDir, tempDir, sourceDir, playDir].forEach((folder) => fs.mkdirSync(folder));
  writeSessions(folders);
  return dir;
}

function answers(address) {
  return new Promise((resolve) => {
    const stream = net.connect(address, () => resolve(true));
    stream.on('error', () => resolve(false));
    stream.on('connect', () => stream.destroy());
  });
}

// Usually the backend of the demo cleans up. This is for demos where that one was killed too.
async function removeOldDemos() {
  const parent = fs.realpathSync.native(os.tmpdir());
  for (const name of fs.readdirSync(parent).filter((entry) => entry.startsWith(PREFIX))) {
    const dir = path.join(parent, name);
    if (await answers(pipeAddress(dir))) continue;
    try {
      await endOwnProcesses(() => recordedProcesses(foldersIn(dir).dataDir));
      await removeFolder(dir);
    } catch {
      // Something is still in use. The next demo tries again.
    }
  }
}

// The backends of a demo connect to it and tell their PIDs. They end once the connection has gone.
async function listen(dir) {
  const connections = new Set();
  const pids = [];
  let received = '';
  const server = net.createServer((stream) => {
    connections.add(stream);
    stream.on('error', () => {});
    stream.on('data', (data) => {
      received += data;
      const lines = received.split('\n');
      received = lines.pop();
      pids.push(...lines.map(Number).filter(Boolean));
      if (lines.includes('ready')) server.emit('ready');
    });
  });
  server.listen(pipeAddress(dir));
  await once(server, 'listening');
  return {
    ready: () => once(server, 'ready'),
    async end() {
      connections.forEach((stream) => stream.destroy());
      server.close();
      await until(() => !pids.some(isAlive));
    },
  };
}

function demoEnv(dir) {
  const { homeDir, tempDir, dataDir } = foldersIn(dir);
  return isolatedEnv({
    homeDir,
    tempDir,
    dataDir,
    CLAUDE_SESSIONS_DEMO_DIR: dir,
    NODE_OPTIONS: `--require "${guardPath}"`,
  });
}

async function startBackend(env, ready) {
  const options = { env, detached: true, windowsHide: true, stdio: 'ignore' };
  const backend = spawn(process.execPath, [backendPath, 'play'], options);
  const failed = once(backend, 'exit').then(() => Promise.reject(new Error('Das Backend der Demo ist nicht gestartet.')));
  // It is only of interest until the sessions are there.
  failed.catch(() => {});
  await Promise.race([ready, failed]);
}

// What the UI says at the end is mostly about sessions that go on. Here they do not, so it is only shown after an error
// and before an update.
async function runUi(env) {
  const ui = spawn(process.execPath, [uiPath], { env, stdio: ['inherit', 'inherit', 'pipe'] });
  let errors = '';
  ui.stderr.on('data', (data) => (errors += data));
  const [code] = await once(ui, 'close');
  if (code || errors.includes('wird jetzt auf Version')) process.stderr.write(errors);
  return code;
}

async function main() {
  // These reach the UI too. The demo goes on until it has cleaned up.
  ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].forEach((signal) => process.on(signal, () => {}));
  process.stdout.write('Demo wird vorbereitet…\n');
  await removeOldDemos();
  const dir = createFolder();
  const { dataDir } = foldersIn(dir);
  let backends;
  try {
    backends = await listen(dir);
    const env = demoEnv(dir);
    await startBackend(env, backends.ready());
    process.exitCode = await runUi(env);
    process.stdout.write('Demo wird aufgeräumt…\n');
  } finally {
    await backends?.end();
    await endOwnProcesses(() => recordedProcesses(dataDir));
    await removeFolder(dir);
  }
  process.stdout.write('Die Demo ist beendet, es ist nichts zurückgeblieben.\n');
}

if (process.stdin.isTTY && process.stdout.isTTY) main();
else {
  process.stderr.write('Die Demo läuft nur in einem Terminal.\n');
  process.exitCode = 1;
}
