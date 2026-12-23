const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./claude-setup');
const { openShell } = require('./tui-shell');

const ENTER = '\r';
const F2 = '\x1bOQ';
// Longer than what is typed behind a dialog is ignored.
const PAUSE_MS = 650;

test('a session is created, renamed, tagged and removed through the dialogs', async (t) => {
  const shell = await openShell(t);
  const { proc, screen, dataDir, workDir } = shell;
  const stored = (name) => {
    const { sessions } = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'));
    return sessions.find((entry) => entry.name === name);
  };
  const sees = (text) =>
    until(() => screen().includes(text)).catch(() => assert.fail(`Did not see "${text}" on\n${screen()}`));
  // A dialog can close after the backend has already done what it was asked for.
  const closes = (title) => until(() => !screen().includes(`─ ${title} ─`));
  const press = async (...keys) => {
    for (const key of keys) {
      proc.write(key);
      await delay(20);
    }
  };
  fs.mkdirSync(path.join(workDir, 'webclient'));
  await shell.startTui();

  await press('n');
  await sees('─ Neue Session ─');
  await press('Zwei', '\t', 'Notiz', '\t', '\x7f'.repeat(200));
  await press(`\x1b[200~${workDir}${path.sep}we\x1b[201~`, '\t');
  await sees(`webclient${path.sep}`);
  await press(ENTER);
  await sees('fake claude bereit');
  const { cwd, note } = stored('Zwei');
  assert.deepEqual([cwd, note], [path.join(workDir, 'webclient'), 'Notiz']);
  assert.deepEqual(shell.claudeLog('input'), []);

  await delay(PAUSE_MS);
  await press(F2, 'u');
  await sees('─ Umbenennen ─');
  await press(' neu', ENTER);
  await until(() => stored('Zwei neu'));
  await closes('Umbenennen');
  await delay(PAUSE_MS);
  await press('o');
  await sees('─ Notiz und Tags ─');
  await press('\t', '#eins zwei', ENTER);
  await sees('#eins #zwei');
  await closes('Notiz und Tags');
  assert.deepEqual([stored('Zwei neu').tags, stored('Zwei neu').note], [['eins', 'zwei'], 'Notiz']);

  await delay(PAUSE_MS);
  await press('m', 'e');
  await sees('endgültig aus der Liste entfernen?');
  await press('j');
  await until(() => !stored('Zwei neu'));
  await sees('entfernt');
  const [{ pid }] = shell.claudeLog('start').filter(({ args }) => args.includes('Zwei'));
  await shell.claudesGone(pid);
  await delay(PAUSE_MS);
  await press('x');
  assert.equal(await shell.untilEnded(), '0');
});
