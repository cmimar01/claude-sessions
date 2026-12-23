const { test } = require('node:test');
const assert = require('node:assert/strict');
const messages = require('../client/messages');
const { allowedActions, emptyState } = require('../client/session-list');

test('the result of an update names changes, outdated sessions and failures', () => {
  const { title, lines, outdatedCount } = messages.updateResult({
    changes: ['Claude Code: 1 → 2'],
    failures: ['a@m: geht nicht'],
    orphaned: ['b@m'],
    outdatedCount: 2,
  });
  assert.equal(title, 'Claude Code und Plugins aktualisiert');
  assert.equal(outdatedCount, 2);
  assert.deepEqual(lines, [
    'Aktualisiert:',
    'Claude Code: 1 → 2',
    '',
    '2 laufende Sessions haben den alten Stand.',
    'Wartende starten sofort neu, arbeitende und solche mit offener Freigabe, sobald Claude die Antwort beendet hat.',
    '',
    'Fehlgeschlagen:',
    'a@m: geht nicht',
    '',
    'Nicht mehr im Marketplace, entfernen mit:',
    'claude plugin uninstall b@m',
  ]);
});

test('an update without changes and one that failed say so', () => {
  const unchanged = { changes: [], failures: [], orphaned: [], outdatedCount: 0 };
  assert.deepEqual(messages.updateResult(unchanged).lines, ['Alles war schon aktuell.']);
  const failed = { ...unchanged, failures: ['a@m: geht nicht'] };
  assert.equal(messages.updateResult(failed).lines[0], 'Nichts aktualisiert.');
  assert.deepEqual(messages.updateResult({ error: 'Versionen nicht lesbar' }), {
    title: 'Aktualisierung fehlgeschlagen',
    lines: ['Versionen nicht lesbar'],
    outdatedCount: 0,
  });
});

test('a restart is only offered after an update if a session needs it', () => {
  assert.deepEqual(messages.updateResultButtons(2), { confirm: 'Alle neu starten', cancel: 'Später' });
  assert.deepEqual(messages.updateResultButtons(0), { confirm: null, cancel: 'Schliessen' });
});

test('the question before removing names the session and the way back', () => {
  const question = messages.removeQuestion({ name: 'Eins', claudeSessionId: 'abc' });
  assert.equal(question.message, 'Session "Eins" endgültig aus der Liste entfernen?');
  assert.match(question.detail, /claude --resume abc/);
  assert.deepEqual([question.confirm, question.cancel], ['Entfernen', 'Abbrechen']);
});

test('the question before launching shows what the backend has read', () => {
  assert.equal(messages.launchQuestion({ detail: 'Arbeitsverzeichnis: C:\\' }).detail, 'Arbeitsverzeichnis: C:\\');
});

test('the question before ending everything counts running and working sessions', () => {
  const { detail } = messages.endEverythingQuestion({ ...emptyState, running: ['a', 'b', 'c'], busy: ['b'] });
  assert.match(detail, /^3 Session\(s\) laufen, 1 davon arbeiten\./);
});

test('the question before replacing another version names it and its sessions', () => {
  const { message, detail } = messages.otherVersionQuestion({ version: '0.7.0', running: 3, busy: 1 });
  assert.equal(message, 'Es läuft noch das Backend der Version 0.7.0 mit 3 Session(s). Beenden und neu starten?');
  assert.match(detail, /^1 davon arbeiten\./);
});

test('the version line offers a known update and says what goes on', () => {
  const update = { installed: '0.7.0', version: '0.8.0', percent: 12 };
  const labels = {
    idle: 'v0.7.0 · Nach Updates suchen',
    checking: 'v0.7.0 · Suche Update…',
    current: 'v0.7.0 · aktuell',
    available: 'Version 0.8.0 ist da. Client und Backend jetzt aktualisieren?',
    downloading: 'Version 0.8.0 wird geladen (12 %)',
    installing: 'Version 0.8.0 wird installiert…',
    failed: 'Update auf 0.8.0 fehlgeschlagen',
  };
  Object.entries(labels).forEach(([state, label]) => assert.equal(messages.appUpdateLabel({ ...update, state }), label));
  const failedCheck = { state: 'failed', installed: '0.7.0', message: 'kein Netz' };
  assert.equal(messages.appUpdateLabel(failedCheck), 'v0.7.0 · Update-Suche fehlgeschlagen');
});

test('the question before an update of the app counts running and working sessions', () => {
  const state = { ...emptyState, running: ['a', 'b'], busy: ['b'], appUpdate: { version: '0.8.0' } };
  const { message, detail } = messages.appUpdateQuestion(state);
  assert.equal(message, 'Auf Version 0.8.0 aktualisieren und alle Sessions beenden?');
  assert.match(detail, /^2 Session\(s\) laufen, 1 davon arbeiten\./);
});

test('a kind of UI that only a later version knows has no name', () => {
  assert.equal(messages.otherUiQuestion('web').message, 'Eine andere Oberfläche ist offen. Hierher wechseln?');
});

test('texts for both UIs leave it to the UI how something is done there', () => {
  const connection = { status: 'connected', wasLost: true };
  const texts = [
    messages.endEverythingQuestion(emptyState).detail,
    messages.sessionsGoOnNotice(2, '').body,
    messages.backendNotice(connection, 0, '').detail,
  ];
  texts.forEach((text) => assert.doesNotMatch(text, /Enter|Einstellungen|Terminal|Fenster/));
  assert.deepEqual(messages.sessionsGoOnNotice(2, 'Hinweis.'), { title: '2 Session(s) laufen weiter', body: 'Hinweis.' });
});

test('the question about the other UI names it', () => {
  const question = messages.otherUiQuestion('tui');
  assert.equal(question.message, 'Die Terminal-Oberfläche ist offen. Hierher wechseln?');
  assert.deepEqual([question.confirm, question.cancel], ['Wechseln', 'Abbrechen']);
  assert.match(messages.otherUiQuestion('gui').message, /^Das Fenster von Claude Sessions ist offen\./);
});

test('a permission is notified with tool and summary, if there is one', () => {
  const notice = (summary) => messages.permissionNotice('Eins', { tool: 'Bash', summary });
  assert.deepEqual(notice('ls'), { title: 'Freigabe: Eins', body: 'Bash: ls' });
  assert.equal(notice('').body, 'Bash');
});

test('every action has a label, the one for outdated sessions with their number', () => {
  const session = { id: 'a', link: 'https://a.b' };
  const all = [false, true].flatMap((archived) => [
    ...allowedActions(
      { ...emptyState, store: { sessions: [{ ...session, archived }] }, running: ['a'], outdated: ['a'] },
      'a',
    ),
  ]);
  all.forEach((action) => assert.ok(messages.actionLabel(action, 1), action));
  assert.equal(messages.actionLabel('restart-outdated', 3), 'Veraltete Sessions neu starten (3)');
});

test('the state of the backend is only mentioned if there is something to say', () => {
  const notice = (connection, running = 0) => messages.backendNotice(connection, running, 'Enter setzt fort.');
  assert.equal(notice({ status: 'connected', wasLost: false }), null);
  assert.equal(notice({ status: 'restarting' }).button, null);
  assert.match(notice({ status: 'connected', wasLost: true }).detail, / Enter setzt fort\.$/);
  assert.match(notice({ status: 'connected', wasLost: true }, 2).detail, /laufen weiter/);
  const failed = notice({ status: 'failed', error: { message: 'Es antwortet nicht.' } });
  assert.deepEqual([failed.detail, failed.button], ['Es antwortet nicht.', 'Erneut versuchen']);
});

test('a missing Node.js is named instead of the failed start', () => {
  const error = Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' });
  assert.match(messages.backendNotice({ status: 'failed', error }, 0).detail, /Node\.js/);
});

test('only a call for a session that is gone fails without a word', () => {
  assert.equal(messages.failureNotice({ code: 'unknown-session', message: 'x' }), null);
  assert.equal(messages.failureNotice({ code: 'update-running', message: 'Bitte warte.' }).detail, 'Bitte warte.');
});
