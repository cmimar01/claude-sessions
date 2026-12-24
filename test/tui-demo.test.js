const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { readBackendInfo } = require('../backend/address');
const { claudeSetup, until } = require('./claude-setup');
const { foldersIn } = require('./demo/folders');
const { openPty } = require('./open-pty');
const { withoutDisplay } = require('./isolated-env');
const { runningOwnProcesses, untilGone } = require('./own-processes');

const demoPath = path.join(__dirname, 'demo', 'index.js');
const guardPath = path.join(__dirname, 'demo', 'guard.js').replaceAll('\\', '/');
const realBackend = path.join(__dirname, '..', 'backend', 'index.js');

// The demo in a pseudo terminal, with its folder within that of the test.
async function openDemo(t) {
  const setup = claudeSetup(t);
  const tempDir = path.join(setup.dir, 'temp');
  fs.mkdirSync(tempDir);
  const env = { ...process.env, ...withoutDisplay, TEMP: tempDir, TMP: tempDir, TMPDIR: tempDir, WT_SESSION: 'test', TERM_PROGRAM: '' };
  const terminal = await openPty(setup, [demoPath], { env });
  const sees = async (text) => {
    try {
      await until(() => terminal.screen().includes(text));
    } catch {
      assert.fail(`Did not see "${text}" on\n${terminal.screen()}`);
    }
  };
  await sees('↑↓ wählen');
  const [name] = fs.readdirSync(tempDir).filter((entry) => entry.startsWith('claude-sessions-demo-'));
  const dir = path.join(tempDir, name);
  const { dataDir, logFile } = foldersIn(dir);
  const logLines = () => fs.readFileSync(logFile, 'utf8').split('\n').slice(0, -1);
  const claudes = () => logLines().map((line) => JSON.parse(line));
  // The backend and each claude, all of them still running.
  function processes() {
    const seen = new Map(claudes().map(({ pid, at }) => [pid, at]));
    const backendPid = readBackendInfo(dataDir)?.pid;
    if (backendPid) seen.set(backendPid, Date.now());
    return [...seen].map(([pid, seenAt]) => ({ pid, seenAt }));
  }
  return { ...terminal, dir, dataDir, sees, claudes, processes };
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
    const processes = demo.processes();
    assert.equal(processes.length, 7);
    demo.proc.write('x');
    await demo.sees('es ist nichts zurückgeblieben');
    assert.deepEqual(await runningOwnProcesses(processes), [], demo.screen());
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
    // Counted from 1, on the only screen that there is.
    const click = (text, modifiers = 0) => {
      const rows = demo.screen().split('\n');
      const y = rows.findIndex((row) => row.includes(text));
      const place = `${modifiers};${rows[y].indexOf(text) + 1};${y + 1}`;
      demo.proc.write(`\x1b[<${place}M\x1b[<${place}m`);
    };
    click('Doku überarbeiten');
    await demo.sees('F2 zurück zu Claude');
    // The first picture is as large as the session was before. Once its last row stands on the frame, nothing moves.
    await until(() => /https:\/\/example\.com\/anleitung[^]*«hilfe» zeigt[^\n]*\n[^\n]*╯$/m.test(demo.screen()));
    click('https://example.com', 16);
    await demo.sees('Demo, nicht geöffnet: https://example.com/anleitung?kapitel=3');
    click('[Image #1]', 16);
    await until(() => /nicht geöffnet: (?!https)/.test(demo.screen()));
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
    demo.proc.write('\x1b');
    await until(() => !demo.screen().includes('Skill-Verlauf (6)'));
    demo.proc.write('\x1b[B\x1b[17~');
    // On a slow machine that session has already used another one.
    await demo.sees('Claude · Artikelnu');
    await delay(650);
    demo.proc.write('\x1b');
    await until(() => !demo.screen().includes('Claude · Artikelnu'));
    demo.proc.write('\r');
    await demo.sees('F4 Vollbild');
    demo.proc.write('/review ABC-1\r');
    demo.proc.write('\x1b[17~');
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

    const processes = demo.processes();
    process.kill(demo.proc.pid, 'SIGKILL');
    await until(() => !fs.existsSync(demo.dir));
    await untilGone(processes, { describe: demo.screen });
  });
});
