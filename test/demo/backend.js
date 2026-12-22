// The backend of the demo, with a claude and folders of its own. It ends when the demo has gone, in whatever way
// that happened, and then removes everything. With the argument "play" it also brings the sessions into their states.
const fs = require('node:fs');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pipeAddress } = require('../../backend/address');
const { foldersIn } = require('./folders');
const { createPlay } = require('./play');
const { installStandIns } = require('./stand-ins');

installStandIns(process.env.CLAUDE_SESSIONS_DEMO_DIR);
const { startSessionBackend } = require('../../backend/index');

// Between two ends: node-pty can fail if many terminals end at the same moment.
const END_PAUSE_MS = 150;
const demoClaudePath = path.join(__dirname, 'claude-cli.js');

function openBackend(folders) {
  const { NODE_OPTIONS, ...env } = process.env;
  return startSessionBackend({
    dataDir: folders.dataDir,
    homeDir: folders.homeDir,
    imageDir: path.join(folders.tempDir, 'images'),
    claude: { file: process.execPath, args: [demoClaudePath] },
    env,
    notify: () => {},
    standby: { setActive: () => {} },
    startupCheckMs: 500,
  });
}

async function endSessions({ sessions }) {
  for (const id of sessions.runningIds()) {
    sessions.stop({ id });
    await delay(END_PAUSE_MS);
  }
  await sessions.stopAll();
}

async function main() {
  const dir = process.env.CLAUDE_SESSIONS_DEMO_DIR;
  const folders = foldersIn(dir);
  const demo = net.connect(pipeAddress(dir));
  demo.on('error', () => {});
  const demoHasGone = once(demo, 'close');
  demo.write(`${process.pid}\n`);

  const backend = await openBackend(folders);
  if (!backend) process.exit(0);
  void backend.ended.then(() => process.exit(0));
  void demoHasGone.then(async () => {
    await endSessions(backend);
    // It cannot be removed as long as a process is in there.
    process.chdir(path.dirname(dir));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    process.exit(0);
  });
  if (process.argv[2] !== 'play') return;
  const play = createPlay(backend, folders);
  await play.setUp();
  demo.write('ready\n');
  void play.run();
}

main();
