const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { readBackendInfo } = require('../backend/address');
const { claudeSetup, isAlive, until } = require('./claude-setup');
const { foldersIn } = require('./demo/folders');
const { openPty } = require('./open-pty');

const demoPath = path.join(__dirname, 'demo', 'index.js');
const guardPath = path.join(__dirname, 'demo', 'guard.js').replaceAll('\\', '/');
const realBackend = path.join(__dirname, '..', 'backend', 'index.js');

// The demo in a pseudo terminal, with its folder within that of the test.
async function openDemo(t) {
  const setup = claudeSetup(t);
  const tempDir = path.join(setup.dir, 'temp');
  fs.mkdirSync(tempDir);
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, TMPDIR: tempDir, WT_SESSION: 'test', TERM_PROGRAM: '' };
  const terminal = openPty(setup, [demoPath], { env });
  const sees = (text) => until(() => terminal.screen().includes(text));
  await sees('↑↓ wählen');
  const [name] = fs.readdirSync(tempDir).filter((entry) => entry.startsWith('claude-sessions-demo-'));
  const dir = path.join(tempDir, name);
  const { dataDir, logFile } = foldersIn(dir);
  const logLines = () => fs.readFileSync(logFile, 'utf8').split('\n').slice(0, -1);
  const claudes = () => logLines().map((line) => JSON.parse(line));
  const pids = () => [...new Set([readBackendInfo(dataDir)?.pid, ...claudes().map(({ pid }) => pid)])].filter(Boolean);
  return { ...terminal, dir, dataDir, sees, claudes, pids };
}

describe('the demo', { concurrency: true }, () => {
  test('shows sessions in every state and leaves nothing behind', async (t) => {
    const demo = await openDemo(t);
    await demo.sees('Freigaben (1)');
    const states = ['■ ABC-821 Haushalt lädt', '● shop#38 Suche', '◆ Doku überarbeiten'];
    for (const text of states) await demo.sees(text);
    assert.equal(demo.title(), '(1 Freigabe · 1 neu) Claude Sessions');
    // The list has no room for more at this height.
    demo.proc.write('\x1b[B\x1b[B\x1b[B');
    await demo.sees('● Terraform Staging ↻');
    const pids = demo.pids();
    assert.equal(pids.length, 7);
    demo.proc.write('x');
    await demo.sees('es ist nichts zurückgeblieben');
    assert.deepEqual(pids.filter(isAlive), []);
    assert.equal(fs.existsSync(demo.dir), false);
    assert.doesNotMatch(demo.screen(), /laufen weiter/);
  });

  test('has a claude to talk to, which says that it is none', async (t) => {
    const demo = await openDemo(t);
    await demo.sees('Freigaben (1)');
    demo.proc.write('\r');
    await demo.sees('Darf dieser Befehl laufen?');
    await demo.sees('DEMO-CLAUDE');
    demo.proc.write('3');
    await demo.sees('Was soll ich stattdessen tun?');
    demo.proc.write('Grüsse @#{}^\nzwei\x1b[200~\ndrei\x1b[201~');
    await demo.sees('> Grüsse @#{}^');
    await demo.sees('  drei');
    demo.proc.write('\r');
    await demo.sees('Angekommen ist: «Grüsse @#{}^ zwei drei»');
    demo.proc.write('\x1b[<64;60;5M');
    await demo.sees('Zeilen zurück');
    demo.proc.write('\x1bOQ');
    await demo.sees('F2 zurück zu Claude');
    demo.proc.write('x');
    await demo.sees('es ist nichts zurückgeblieben');
  });

  test('shows which skills ran, also those of a session that has just used one', async (t) => {
    const demo = await openDemo(t);
    await demo.sees('Freigaben (1)');
    demo.proc.write('s');
    await demo.sees('Skill-Verlauf (6)');
    await demo.sees('zuerst-der-test');
    demo.proc.write('\r');
    await demo.sees('von Claude aufgerufen');
    demo.proc.write('\x1b');
    await until(() => !demo.screen().includes('von Claude aufgerufen'));
    // Back to the list, once keys count again.
    await delay(650);
    demo.proc.write('\t\x1b[B');
    // On a slow machine that session has already used another one.
    await demo.sees('Claude · Artikelnummern');
    demo.proc.write('\r');
    await demo.sees('F4 Vollbild');
    demo.proc.write('/review ABC-1\r');
    await demo.sees('Du · ABC-1');
    demo.proc.write('\x1bOQ');
    await demo.sees('F2 zurück zu Claude');
    demo.proc.write('x');
    await demo.sees('es ist nichts zurückgeblieben');
  });

  test('leaves nothing behind if it is killed, and never starts the real backend', async (t) => {
    const demo = await openDemo(t);
    const env = {
      ...process.env,
      CLAUDE_SESSIONS_DATA_DIR: demo.dataDir,
      CLAUDE_SESSIONS_DEMO_DIR: demo.dir,
      NODE_OPTIONS: `--require "${guardPath}"`,
    };
    const { status, stderr } = spawnSync(process.execPath, [realBackend], { env, encoding: 'utf8', windowsHide: true });
    assert.equal(status, 1);
    assert.match(stderr, /must not run in the demo/);

    const { pid: firstBackend } = readBackendInfo(demo.dataDir);
    process.kill(firstBackend, 'SIGKILL');
    await demo.sees('Das Backend wurde neu gestartet');
    const before = demo.claudes().length;
    demo.proc.write('\r');
    await until(() => demo.claudes().slice(before).some(({ type }) => type === 'start'));

    const pids = demo.pids();
    process.kill(demo.proc.pid, 'SIGKILL');
    await until(() => !fs.existsSync(demo.dir));
    await until(() => !pids.some(isAlive));
  });
});
