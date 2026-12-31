// The real app, hidden, with the fake claude. See wrapper.js and app.js.
const { after, before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('../../client/connection');
const { isAlive } = require('../claude-setup');
const { readJsonLines } = require('../json-lines');
const { untilGone } = require('../own-processes');
const { content, installerPath, startReleaseServer, yml, ymlPath } = require('../release-server');
const { called, prompted, typed } = require('../skill-entries');
const { buildFakeClaude, guiSetup, prepareApp, removeFolder, until } = require('./app');

const ended = '[Session beendet, Enter startet neu]';
const hook = (event) => `hook ${JSON.stringify(event)}`;
const prompt = hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Hallo' });
const permission = hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push' } });
const stop = hook({ hook_event_name: 'Stop' });
const print = (text) => `print ${JSON.stringify(text)}`;

const packagedNode = process.env.GUI_PACKAGED ? 'the packaged app has its own Node.js' : false;

let claudeDir;
let claudeFile;
let installed;

before(() => {
  claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-gui-claude-'));
  claudeFile = buildFakeClaude(claudeDir);
  installed = prepareApp(path.join(claudeDir, 'app'));
});
after(() => removeFolder(claudeDir));

const setupOf = (t) => guiSetup(t, claudeFile, installed);

function connectTui({ dataDir }) {
  return connect({ kind: 'tui', dataDir, nodePath: process.execPath, takeOver: true });
}

async function exitsWith({ child }, code) {
  await until(() => child.exitCode !== null);
  assert.equal(child.exitCode, code);
}

// The answers to the window come in the order of its questions, so an earlier one has been handled after this.
const clipboardRead = (app) => app.evaluate('window.api.readClipboard().then(() => {})');

describe('the app', { concurrency: 4 }, () => {
  test('a new session starts, takes input and shows its output', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir, 'Rabatt klären');
    await app.seesInList('Eins:running');
    await app.say(print('Grüsse ⏳ da'));
    await app.seesInTerminal('Grüsse ⏳ da');
    const [{ args, cwd, cols }] = setup.claudeLog('start');
    assert.ok(args.includes('Eins') && args.includes('--session-id'));
    assert.equal(cwd.toLowerCase(), setup.workDir.toLowerCase());
    assert.equal(cols, await app.evaluate('terminals.get(selectedId).term.cols'));

    await app.click('#new-session');
    await app.fill('#new-cwd', path.join(setup.dir, 'fehlt'));
    await app.click('#new-form [type=submit]');
    await until(() => app.evaluate(`document.querySelector('#new-cwd').validationMessage.startsWith('Ordner nicht gefunden')`));
    assert.ok(await app.isVisible('#new-form'));
    assert.equal((await app.list()).length, 1);
  });

  test('the packaged app runs its backend with its own Node.js', { skip: !packagedNode }, async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    assert.equal(setup.backendProgram(), fs.realpathSync.native(installed.node[0]));
  });

  test('sessions run on without the window and are there again with their screen', async (t) => {
    const setup = setupOf(t);
    const first = await setup.start();
    await first.createSession('Eins', setup.workDir);
    await first.say(print('vor dem Schliessen'));
    await first.seesInTerminal('vor dem Schliessen');
    const pids = setup.claudePids();
    await first.main('closeWindow');
    // Asked before the app is gone, which waits for the notification.
    await exitsWith(first, 0);
    assert.deepEqual(setup.claudePids().filter(isAlive), pids);

    const second = await setup.start();
    await second.seesInList('Eins:running');
    assert.equal(await second.evaluate('terminals.size'), 0, 'nothing is attached before it is selected');
    await second.select('Eins');
    await second.seesInTerminal('vor dem Schliessen');
    await second.say(print('danach'));
    await second.seesInTerminal('danach');
    assert.equal(setup.claudeLog('start').length, 1);
    const inputs = setup.claudeLog('input').map(({ line }) => line);
    assert.deepEqual(inputs, [print('vor dem Schliessen'), print('danach')], 'nothing is typed twice');
  });

  test('closing says how many sessions run on, and nothing if none does', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.close();
    const [[{ title, body }]] = setup.callsBeforeExit('notification');
    assert.equal(title, '1 Session(s) laufen weiter');
    assert.match(body, /«Alles beenden»/);

    const again = await setup.start();
    await again.clickMenu('Eins', 'Session beenden');
    await again.seesInList('Eins:stopped');
    await again.close();
    assert.deepEqual(setup.callsBeforeExit('notification'), []);
  });

  test('background output, marks, counts and the way they go away', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.createSession('Zwei', setup.workDir);
    await app.say(prompt);
    await app.seesInList('Zwei:busy', 'Eins:running');
    // Both are sent while the session is not in view.
    await app.evaluate(`window.api.write(${JSON.stringify(await app.idOf('Eins'))}, ${JSON.stringify(`${prompt}\r`)})`);
    await app.seesInList('Eins:busy', 'Zwei:busy');
    await app.evaluate(`window.api.write(${JSON.stringify(await app.idOf('Eins'))}, ${JSON.stringify(`${print('im Hintergrund')}\r${stop}\r`)})`);
    await app.say(stop);
    await app.seesInList('Eins:attention', 'Zwei:running');
    await until(async () => (await app.main('title')).startsWith('(1 neu)'));
    assert.deepEqual((await app.callsOf('setOverlayIcon')).at(-1), [true, '1 neu']);
    await app.select('Eins');
    await app.seesInTerminal('im Hintergrund');
    await app.seesInList('Eins:running', 'Zwei:running');
    await until(async () => (await app.main('title')).startsWith('Claude Sessions'));

    await app.setFocused(false);
    await app.evaluate(`window.api.write(selectedId, ${JSON.stringify(`${prompt}\r`)})`);
    await app.seesInList('Eins:busy', 'Zwei:running');
    await app.evaluate(`window.api.write(selectedId, ${JSON.stringify(`${stop}\r`)})`);
    await app.seesInList('Eins:attention', 'Zwei:running');
    await until(async () => (await app.callsOf('flashFrame')).some(([on]) => on));
    await app.setFocused(true);
    await app.seesInList('Eins:running', 'Zwei:running');
  });

  test('names, notes, tags, filter, archive and removal', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.createSession('Zwei', setup.workDir);
    const edit = async (name, label, text) => {
      await app.clickMenu(name, label);
      await until(() => app.evaluate('Boolean(editingId)'));
      await app.type(text);
      await app.press('Enter');
    };
    await edit('Eins', 'Umbenennen', 'Rechnung');
    await app.seesInList('Zwei:running', 'Rechnung:running');
    await edit('Rechnung', 'Notiz bearbeiten…', 'Rabatt klären');
    await until(async () => (await app.textOf('#sessions')).includes('Rabatt klären'));
    await edit('Rechnung', 'Tags bearbeiten…', '#refinement bdd');
    await until(async () => (await app.textOf('#sessions')).includes('#refinement#bdd'));

    await app.fill('#list-filter', 'rabatt');
    await app.seesInList('Rechnung:running');
    await app.fill('#list-filter', '#bd');
    await app.seesInList('Rechnung:running');
    await app.fill('#list-filter', '');
    await app.click('.tag');
    assert.equal(await app.evaluate(`document.querySelector('#list-filter').value`), '#refinement');
    await app.fill('#list-filter', '');

    await app.clickMenu('Rechnung', 'Archivieren');
    await app.seesInList('Zwei:running');
    await until(async () => (await app.list('#archived-sessions'))[0] === 'Rechnung:stopped');
    await app.evaluate(`document.querySelector('#archive').open = true`);
    await app.clickMenu('Rechnung', 'Wiederherstellen');
    await app.seesInList('Zwei:running', 'Rechnung:stopped');

    await app.clickMenu('Rechnung', 'Resume-Befehl kopieren');
    await until(async () => /claude --resume/.test((await app.callsOf('writeText'))[0]));
    await app.clickMenu('Rechnung', 'Ordner öffnen');
    await until(async () => (await app.callsOf('openPath')).length);
    assert.deepEqual(await app.callsOf('openPath'), [[setup.workDir]]);

    await app.clickMenu('Rechnung', 'Endgültig entfernen…');
    await app.answer('Abbrechen');
    await app.clickMenu('Rechnung', 'Endgültig entfernen…');
    await app.answer('Entfernen');
    await app.seesInList('Zwei:running');
  });

  test('a restart keeps the scrollback, an ended session goes on with Enter', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.say('count 200');
    await app.seesInTerminal('gezählt');
    await app.clickMenu('Eins', 'Neu starten');
    await until(() => setup.claudeLog('start').length === 2);
    await until(async () => (await app.terminal()).split('fake claude bereit').length === 3);
    assert.ok((await app.terminal()).includes('Zeile 0\n'));
    assert.ok(!(await app.terminal()).includes(ended));

    await app.say('exit 0');
    await app.seesInTerminal(ended);
    await app.seesInList('Eins:stopped');
    await app.type('verloren');
    await app.press('Enter');
    // Typed before the answer: belongs to the new process and arrives there once.
    await app.say('print "gleich danach"');
    await app.seesInTerminal('gleich danach');
    assert.equal(setup.claudeLog('start').length, 3);
    assert.deepEqual(setup.claudeLog('input').map(({ line }) => line), ['count 200', 'exit 0', 'print "gleich danach"']);
  });

  test('a permission shows until it is answered and is notified without the focus', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.createSession('Zwei', setup.workDir);
    await app.setFocused(false);
    const id = await app.idOf('Eins');
    await app.evaluate(`window.api.write('${id}', ${JSON.stringify(`${permission}\r`)})`);
    await app.seesInList('Zwei:running', 'Eins:permission');
    assert.equal(await app.textOf('#permissions-title'), 'Freigaben (1)');
    assert.match(await app.textOf('#permission-list'), /Eins · Bash\s+git push · gerade eben/);
    await until(async () => (await app.main('title')).startsWith('(1 Freigabe)'));
    assert.deepEqual(await app.callsOf('notification'), [[{ title: 'Freigabe: Eins', body: 'Bash: git push' }]]);
    await app.main('clickNotification');
    await until(async () => (await app.evaluate('selectedId')) === id);
    assert.equal((await app.callsOf('focus')).length, 1);

    await app.setFocused(true);
    await app.say(stop);
    await until(async () => !(await app.isVisible('#permissions')));
    await app.say(permission);
    await app.seesInList('Zwei:running', 'Eins:permission');
    await app.press('Escape');
    await app.seesInList('Zwei:running', 'Eins:running');
    assert.equal((await app.callsOf('notification')).length, 1, 'none with the focus');
  });

  test('ending everything asks, and then nothing is left', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.createSession('Zwei', setup.workDir);
    await app.say(prompt);
    await app.seesInList('Zwei:busy', 'Eins:running');
    const pids = [...setup.backendPids(), ...setup.claudePids()];
    const processes = pids.map((pid) => ({ pid, seenAt: Date.now() }));
    assert.equal(pids.filter(isAlive).length, 3);
    await app.click('#toggle-settings');
    await app.click('#end-everything');
    assert.match((await app.dialog()).options.detail, /^2 Session\(s\) laufen, 1 davon arbeiten\./);
    await app.answer('Abbrechen');
    await app.click('#end-everything');
    assert.equal(pids.filter(isAlive).length, 3);
    await app.answer('Alles beenden');
    await exitsWith(app, 0);
    await untilGone(processes);
    assert.deepEqual(setup.callsBeforeExit('notification'), []);
  });

  test('during an update of the tools nothing is ended, the window says why', async (t) => {
    const setup = setupOf(t);
    const [toolsFile, gate] = ['tools.json', 'gate'].map((name) => path.join(setup.dir, name));
    const tools = { cli: '1', newCli: '2', plugins: { 'a@m': '1' }, marketplaces: ['m'], updateWaitsFor: gate };
    fs.writeFileSync(toolsFile, JSON.stringify(tools));
    const app = await setup.start({ FAKE_CLAUDE_TOOLS: toolsFile });
    await app.createSession('Eins', setup.workDir);
    await app.click('#update-tools');
    await until(async () => (await app.textOf('#update-result-detail')) === '1/3 Claude Code');
    await app.click('#toggle-settings');
    await app.click('#end-everything');
    await app.answer('Alles beenden');
    await until(async () => (await app.textOf('#failure')).includes('werden gerade aktualisiert'));
    await app.seesInList('Eins:running');

    // The next window joins the update.
    await app.close();
    const next = await setup.start({ FAKE_CLAUDE_TOOLS: toolsFile });
    await until(async () => (await next.textOf('#update-result')).includes('1/3 Claude Code'));
    fs.writeFileSync(gate, '');
    await until(async () => (await next.textOf('#update-result')).includes('Claude Code: 1 → 2'));
    assert.equal(await next.evaluate(`document.querySelector('#update-tools').disabled || state.updatingTools`), false);

    // It has not asked for the first one, but for this one.
    await next.setFocused(false);
    fs.writeFileSync(toolsFile, JSON.stringify({ ...tools, cli: '2', newCli: '3' }));
    await next.click('#close-update-result');
    await next.click('#update-tools');
    await until(async () => (await next.textOf('#update-result')).includes('Claude Code: 2 → 3'));
    assert.equal(await next.evaluate(`document.querySelector('#update-tools').disabled || state.updatingTools`), false);
    assert.deepEqual(await next.callsOf('flashFrame'), [[true]]);
  });

  // With a new version on a server of the test and an installer that only notes how it was started.
  async function updateSetup(t) {
    const setup = setupOf(t);
    const releases = await startReleaseServer({ [ymlPath]: yml({ version: '9.9.9' }), [installerPath('9.9.9')]: content });
    t.after(releases.close);
    const recordFile = path.join(setup.dir, 'installer');
    const env = {
      GUI_BACKEND: path.join(__dirname, '..', 'fixtures', 'update-backend.js'),
      TEST_RELEASES_URL: releases.url,
      TEST_INSTALL_RECORD: recordFile,
    };
    const installs = () => readJsonLines(recordFile);
    const offered = 'Version 9.9.9 ist da. Client und Backend jetzt aktualisieren?';
    const seesOffer = (app) => until(async () => (await app.textOf('#app-update')) === offered);
    return { ...setup, releases, installs, seesOffer, start: () => setup.start(env) };
  }

  test('an update of the app is only offered, closing the window neither loads nor installs it', async (t) => {
    const { workDir, claudePids, releases, installs, seesOffer, start } = await updateSetup(t);
    const app = await start();
    await seesOffer(app);
    await app.createSession('Eins', workDir);
    await app.close();
    const next = await start();
    await seesOffer(next);
    await next.seesInList('Eins:running');
    assert.deepEqual([releases.requests.length, installs(), claudePids().filter(isAlive).length], [1, [], 1]);
  });

  test('installing an update asks first, then ends sessions, backend and window before the installer', async (t) => {
    const { workDir, claudePids, runningProcesses, releases, installs, seesOffer, start } = await updateSetup(t);
    const app = await start();
    await seesOffer(app);
    await app.createSession('Eins', workDir);
    await app.say(prompt);
    await app.seesInList('Eins:busy');
    await app.click('#app-update');
    assert.match((await app.dialog()).options.detail, /^1 Session\(s\) laufen, 1 davon arbeiten\./);
    await app.answer('Abbrechen');
    await app.click('#app-update');
    await app.dialog();
    assert.deepEqual([releases.requests.length, claudePids().filter(isAlive).length], [1, 1]);
    await app.answer('Aktualisieren');
    await exitsWith(app, 0);
    await until(() => installs().length);
    const [{ args, alive }] = installs();
    assert.deepEqual([args, alive], [process.platform === 'win32' ? ['--updated', '--force-run'] : [], []]);
    assert.deepEqual(await runningProcesses(), []);
  });

  test('if the download fails, the window says so and the session runs on', async (t) => {
    const { workDir, releases, installs, seesOffer, start } = await updateSetup(t);
    releases.answers[installerPath('9.9.9')] = 'something else';
    const app = await start();
    await seesOffer(app);
    await app.createSession('Eins', workDir);
    await app.click('#app-update');
    await app.answer('Aktualisieren');
    await until(async () => (await app.textOf('#failure')).includes('stimmt nicht mit den Angaben des Releases überein'));
    assert.equal(await app.textOf('#app-update'), 'Update auf 9.9.9 fehlgeschlagen');
    await app.seesInList('Eins:running');
    assert.deepEqual(installs(), []);
    // The next click looks again.
    await app.click('#app-update');
    await seesOffer(app);
  });

  test('without a backend there is nothing to end, to install or to create', { skip: packagedNode }, async (t) => {
    const setup = setupOf(t);
    const app = await setup.start({ npm_node_execpath: path.join(setup.dir, 'fehlt.exe') });
    await until(async () => (await app.textOf('#backend-notice')).includes('Node.js wurde nicht gefunden'));
    assert.equal(await app.evaluate(`document.querySelector('#new-session').disabled`), true);
    assert.equal(await app.evaluate(`document.querySelector('#app-update').disabled`), true);
    await app.click('#toggle-settings');
    await app.click('#end-everything');
    await exitsWith(app, 0);
  });

  test('ending everything before the list has arrived still asks for the sessions that run', async (t) => {
    const setup = setupOf(t);
    await setup.startBackend();
    const tui = await connectTui(setup);
    const id = await tui.call('create', { name: 'Eins', cwd: setup.workDir });
    await tui.call('attach', { id, cols: 80, rows: 24 });
    const app = await setup.start();
    await app.dialog();
    await app.click('#toggle-settings');
    await app.click('#end-everything');
    await app.answer('Wechseln');
    assert.match((await app.dialog()).options.detail, /^1 Session\(s\) laufen/);
    await app.answer('Abbrechen');
    await app.seesInList('Eins:running');
  });

  test('the window may only ask for what it needs', async (t) => {
    const app = await setupOf(t).start();
    for (const method of ['shutdown', 'remove', 'launch', 'attach']) {
      assert.match((await app.main('requestFromWindow', method, {})).refused ?? '', /Not for the window/, method);
    }
    assert.deepEqual(await app.main('requestFromWindow', 'set-soft-terminal', { enabled: true }), { answer: null });
  });

  test('a killed backend is reported and replaced, Enter goes on with the session', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    process.kill(setup.backendPids()[0], 'SIGKILL');
    await app.seesInTerminal(ended);
    await until(async () => (await app.textOf('#backend-notice')).includes('Das Backend wurde neu gestartet'));
    await app.seesInList('Eins:stopped');
    assert.equal(setup.backendPids().length, 2);
    await app.evaluate('terminals.get(selectedId).term.focus()');
    await app.press('Enter');
    await app.seesInList('Eins:running');
    await app.say(print('wieder da'));
    await app.seesInTerminal('wieder da');
    assert.equal(setup.claudeLog('start').length, 2);

    // Too soon after its start: no loop, but a button.
    process.kill(setup.backendPids()[1], 'SIGKILL');
    await until(async () => (await app.textOf('#backend-notice')).includes('Das Backend läuft nicht'));
    assert.equal(setup.backendPids().length, 2);
    await app.click('#new-session');
    await app.fill('#new-name', 'Zwei');
    await app.fill('#new-cwd', setup.workDir);
    await app.click('#new-form [type=submit]');
    await until(async () => (await app.textOf('#failure')).includes('Das Backend ist nicht verbunden'));
    assert.ok(await app.isVisible('#new-form'));
    await app.click('#backend-notice button');
    await app.click('#new-form [type=submit]');
    await app.seesInList('Zwei:running', 'Eins:stopped');
    assert.equal(setup.backendPids().length, 3);
  });

  test('if the terminal UI is open, the user decides who goes on', async (t) => {
    const setup = setupOf(t);
    await setup.startBackend();
    const tui = await connectTui(setup);
    const takenOver = new Promise((resolve) => tui.on('taken-over', resolve));
    const declining = await setup.start();
    const { options } = await declining.dialog();
    assert.equal(options.message, 'Die Terminal-Oberfläche ist offen. Hierher wechseln?');
    assert.deepEqual(options.buttons, ['Wechseln', 'Abbrechen']);
    await declining.answer('Abbrechen');
    await exitsWith(declining, 0);
    assert.ok(await tui.call('list'));

    const app = await setup.start();
    await app.answer('Wechseln');
    await takenOver;
    await app.createSession('Eins', setup.workDir);
  });

  test('a window that is taken over goes without a question', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    // A question that is still open does not hold it up.
    await app.clickMenu('Eins', 'Endgültig entfernen…');
    await app.dialog();
    const tui = await connectTui(setup);
    await exitsWith(app, 0);
    assert.equal((await tui.call('list')).running.length, 1);
    tui.close();
    assert.deepEqual(setup.callsBeforeExit('notification'), []);
  });

  test('selected commands become a session', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    fs.mkdirSync(path.join(setup.workDir, 'unter'));
    await app.createSession('Eins', setup.workDir);
    await app.say(print('\x1b[2J\x1b[Hcd unter\r\nDas ist nur Text\r\nclaude -n Gestartet --plugin-dir p\r\n'));
    await app.seesInTerminal('claude -n Gestartet');
    await app.evaluate('terminals.get(selectedId).term.selectAll()');
    await app.click('#launch-selection');
    const { detail } = (await app.dialog()).options;
    assert.match(detail, /^Arbeitsverzeichnis: .*unter\n\nclaude -n Gestartet --plugin-dir p$/);
    await app.answer('Starten');
    await app.seesInList('Gestartet:running', 'Eins:running');
    await until(() => setup.claudeLog('start').length === 2);
    const { args, cwd } = setup.claudeLog('start')[1];
    assert.ok(cwd.endsWith('unter') && args.includes('--plugin-dir'));
    assert.ok(args.includes('Gestartet'));
  });

  test('a second start brings the open window to the front', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    const second = setup.startProcess();
    const [code] = await once(second.child, 'exit');
    assert.equal(code, 0);
    await until(async () => (await app.callsOf('focus')).length === 1);
  });

  test('paths, links, images and a terminal that xterm alone would stop', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    const id = await app.createSession('Eins', setup.workDir);
    const file = path.join(setup.workDir, 'ein langer Ordnername', 'main.js');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, '');
    const cellOf = (text) =>
      app.evaluate(`(() => {
        const { term } = terminals.get(selectedId);
        const { active } = term.buffer;
        for (let row = 0; row < active.length; row++) {
          const col = active.getLine(row).translateToString().indexOf(${JSON.stringify(text)});
          if (col < 0) continue;
          const { x, y, width, height } = term.element.querySelector('.xterm-screen').getBoundingClientRect();
          return { x: x + (col + 1.5) * width / term.cols, y: y + (row - active.viewportY + 0.5) * height / term.rows };
        }
      })()`);
    const clickOn = async (text, options) => app.clickAt(await cellOf(text), options);
    const control = { control: true };

    await app.say(print(`\x1b[2J\x1b[H${file}:12 da\r\nweg/fehlt.txt\r\nhttps://a.b/c.\r\n[Image #1]\r\n`));
    await app.seesInTerminal('[Image #1]');
    await clickOn('main.js:12', control);
    await until(async () => (await app.callsOf('showItemInFolder')).length);
    assert.deepEqual(await app.callsOf('showItemInFolder'), [[file]]);
    await clickOn('weg/fehlt', control);
    await until(async () => (await app.callsOf('beep')).length === 1);
    await clickOn('[Image', control);
    await until(async () => (await app.callsOf('beep')).length === 2);
    await clickOn('https', { count: 2 });
    await until(async () => (await app.callsOf('writeText')).some(([text]) => text === 'https://a.b/c'));

    const projectDir = path.join(setup.homeDir, '.claude', 'projects', 'p');
    fs.mkdirSync(projectDir);
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
    const transcript = { imagePasteIds: [1], message: { content: [image] } };
    fs.writeFileSync(path.join(projectDir, `${id}.jsonl`), `${JSON.stringify(transcript)}\n`);
    await clickOn('[Image', control);
    await until(async () => (await app.callsOf('openPath')).length);
    const [[imageFile]] = await app.callsOf('openPath');
    assert.ok(imageFile.startsWith(path.join(setup.dir, 'temp', 'claude-sessions')) && fs.existsSync(imageFile));

    // Written to the terminal itself, as the pseudo console of Windows would replace the sequence.
    await app.evaluate(`terminals.get(selectedId).term.write('\\x1b[999;999H\\x1b[1J')`);
    await app.say(print('\x1b[2J\x1b[Hdanach'));
    await app.seesInTerminal('danach');

    await app.main('setClipboard', { text: 'print "eingefügt"' });
    await app.evaluate('terminals.get(selectedId).term.focus()');
    await app.press('v', 2);
    await clipboardRead(app);
    await app.press('Enter');
    await app.seesInTerminal('eingefügt');
  });

  test('keys that Claude Code would not get from xterm as they are meant', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    const id = await app.createSession('Eins', setup.workDir);
    const entry = (display, sessionId) => JSON.stringify({ display, sessionId, pastedContents: {} });
    const history = [entry('erster', id), entry('zweiter', id), entry('fremder', 'x')];
    fs.writeFileSync(path.join(setup.homeDir, '.claude', 'history.jsonl'), `${history.join('\n')}\n`);
    const inputs = () => setup.claudeLog('input').map(({ line }) => line);
    await app.evaluate('terminals.get(selectedId).term.focus()');

    await app.type('neue Zeile');
    await app.press('Enter', 2);
    await until(() => inputs().length === 1);
    assert.deepEqual(inputs(), ['neue Zeile']);

    await app.main('setClipboard', { hasImage: true });
    await app.press('v', 2);
    await clipboardRead(app);
    await app.press('Enter');
    await until(() => inputs().length === 2);
    assert.equal(inputs()[1], process.platform === 'win32' ? '\x1bv' : '\x16');

    await app.press('f', 2);
    await app.evaluate('terminals.get(selectedId).input.settled()');
    await app.press('Enter');
    await until(() => inputs().length === 3);
    assert.equal(inputs()[2], '\x0f/');

    // As Claude Code does it.
    await app.evaluate(`new Promise((resolve) => terminals.get(selectedId).term.write('\\x1b[?2004h', resolve))`);
    await app.press('ArrowUp', 1);
    await app.press('ArrowUp', 1);
    await app.evaluate('terminals.get(selectedId).input.settled()');
    await app.press('Enter');
    await until(() => inputs().length === 4);
    assert.match(inputs()[3], /zweiter.*erster/);
    assert.doesNotMatch(inputs()[3], /fremder/);
  });

  test('the skills of a session stand beside its terminal, which gets the room back', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await until(async () => !(await app.isVisible('#plugins')), () => 'no box without a session');
    const id = await app.createSession('Eins', setup.workDir);
    const cols = () => app.evaluate('terminals.get(selectedId).term.cols');
    const title = (text) => until(async () => (await app.textOf('.plugin-toggle')) === text, () => `the title ${text}`);
    const projectDir = path.join(setup.homeDir, '.claude', 'projects', 'work');
    fs.mkdirSync(projectDir);
    const write = (entry) => fs.appendFileSync(path.join(projectDir, `${id}.jsonl`), `${JSON.stringify(entry)}\n`);
    const today = new Date().toISOString();

    await title('Skill-Verlauf (0)');
    const wideCols = await cols();
    assert.equal(await app.isVisible('.plugin-rows'), false, 'closed at first');
    await app.click('.plugin-toggle');
    await until(() => app.isVisible('.plugin-empty'));
    assert.equal(await app.textOf('.plugin-empty'), 'Noch kein Skill benutzt.');
    await until(async () => (await cols()) < wideCols);
    await until(async () => setup.claudeLog('resize').at(-1)?.cols === (await cols()));

    // As a real click, which first takes the focus from the terminal.
    const pointAt = (selector) => app.evaluate(`document.querySelector('${selector}').focus()`);
    const isTyping = () => app.evaluate(`document.activeElement === terminals.get(selectedId).term.textarea`);
    for (const isOpen of [false, true]) {
      await pointAt('.plugin-toggle');
      await app.click('.plugin-toggle');
      await until(async () => (await app.isVisible('.plugin-empty')) === isOpen);
      assert.ok(await isTyping());
    }
    await app.type('weiter getippt');
    await app.press('Enter');
    await until(() => setup.claudeLog('input').some(({ line }) => line === 'weiter getippt'));

    write(typed('2026-01-02T09:00:00.000Z', 'demo:review', 'ABC-1 <b>prüfen</b>\nund genau hinsehen'));
    write(prompted(today, 'weiter'));
    write(called(today, 'plan'));
    await app.say(hook({ hook_event_name: 'PostToolUse', tool_name: 'Skill' }));
    await title('Skill-Verlauf (2)');
    const items = () => app.evaluate(`[...document.querySelectorAll('.plugin-rows li')].map((li) => li.innerText)`);
    const [first, latest] = await items();
    assert.match(latest, /^plan\n\d\d:\d\d · Claude$/);
    assert.equal(first, 'demo:review\n02.01. · Du\nABC-1 <b>prüfen</b>');
    await pointAt('.plugin-rows li:first-child');
    await app.click('.plugin-rows li:first-child');
    assert.match((await items())[0], /ABC-1 <b>prüfen<\/b>\nund genau hinsehen$/);
    assert.ok(await isTyping());
    await app.evaluate('terminals.get(selectedId).term.blur()');
    await app.click('.plugin-rows li:last-child');
    assert.ok(await isTyping(), 'also behind an entry without arguments');
    await app.evaluate(`document.querySelector('.plugin-rows li').wasThere = true`);
    await app.say(hook({ hook_event_name: 'UserPromptSubmit', prompt: 'weiter' }));
    await until(() => app.evaluate('Boolean(state.store.sessions[0].lastPromptAt)'));
    assert.ok(await app.evaluate(`document.querySelector('.plugin-rows li').wasThere`), 'nothing new, nothing drawn');
    write(called(today, 'test'));
    await app.say(stop);
    await title('Skill-Verlauf (3)');
    assert.match((await items())[0], /und genau hinsehen$/, 'it stays open');
    for (const isOpen of [false, true, false]) {
      await pointAt('.plugin-rows li:first-child');
      // Real keys take seconds in a hidden window.
      await app.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await until(async () => /genau/.test((await items())[0]) === isOpen);
      assert.ok(await app.evaluate(`document.activeElement.matches('.plugin-rows li:first-child')`), 'the keyboard stays there');
    }

    const showsEnd = () =>
      app.evaluate(`(({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight < 2)(
        document.querySelector('.plugin-rows'))`);
    const useSkills = async (count, total) => {
      for (let index = 0; index < count; index++) write(called(today, `skill-${index}`));
      await app.say(stop);
      await title(`Skill-Verlauf (${total})`);
    };
    await useSkills(40, 43);
    await until(showsEnd, () => 'it goes on to the new entries');
    // A hidden window draws no frames, and only with one of them the scrolling is reported.
    await app.evaluate(`(() => {
      const rows = document.querySelector('.plugin-rows');
      rows.scrollTop = 0;
      rows.dispatchEvent(new Event('scroll'));
    })()`);
    await useSkills(1, 44);
    assert.equal(await app.evaluate(`document.querySelector('.plugin-rows').scrollTop`), 0, 'whoever has scrolled up stays there');

    await app.createSession('Zwei', setup.workDir);
    await title('Skill-Verlauf (0)');
    await app.evaluate('location.reload()');
    await until(async () => (await app.evaluate(`typeof select === 'function' && selectedId === null`)) && (await app.list()).length);
    await app.select('Eins');
    await title('Skill-Verlauf (44)');
    assert.ok(await app.isVisible('.plugin-rows'), 'it is remembered');
    await until(showsEnd, () => 'it begins at the end');
    const { plugins } = JSON.parse(fs.readFileSync(path.join(setup.dataDir, 'sessions.json'), 'utf8'));
    assert.deepEqual(plugins, { 'skill-history': { open: { gui: true, tui: false } } });
    await app.click('.plugin-toggle');
    await until(async () => (await cols()) === wideCols);
    assert.equal(await app.isVisible('.plugin-rows'), false);
  });

  test('a plugin of the user gets a box of its own, once it is allowed to', async (t) => {
    const setup = setupOf(t);
    const dir = path.join(setup.dataDir, 'plugins', 'probe');
    fs.mkdirSync(dir, { recursive: true });
    const manifest = { api: 1, name: 'Probe', settings: [{ name: 'greeting', label: 'Gruss', default: 'Hallo' }, { name: 'other', label: 'Anderes' }] };
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(dir, 'backend.js'),
      `const removed = [];
      module.exports = () => ({
        load: ({ session, settings }) => ({ name: session?.name, settings, left: ['a', 'b'].filter((id) => !removed.includes(id)) }),
        actions: {
          remove: ({ value }) => (removed.push(value), { message: value + ' ist weg' }),
          wait: () => new Promise((resolve) => setTimeout(resolve, 300, { message: 'gewartet' })),
          late: ({ session }) => new Promise((resolve) => setTimeout(resolve, 1000, { newSession: { cwd: session.cwd, name: 'Spät' } })),
          start: ({ session }) => ({ newSession: { cwd: session.cwd, name: 'Review', prompt: '/review 7' } }),
          crash: () => process.exit(3),
        },
      });`,
    );
    fs.writeFileSync(
      path.join(dir, 'view.js'),
      `module.exports = ({ name, settings, left }, { panel, row, pill, button, action }) =>
        panel({ title: settings.greeting + ' ' + name, buttons: [button('Absturz', action('crash'), { key: 'x' }), button('Warten', action('wait')), button('Später', action('late'), { key: 'l' })] },
          left.map((id) => row({ id, title: '<i>' + id + '</i>' }, pill('offen', 'ok'),
            button('Starten', action('start'), { key: 's' }),
            button('Entfernen', action('remove', id), { key: 'd', confirm: id + ' entfernen?' }))));`,
    );
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    const box = '[data-plugin="probe"].plugin-box';
    const enabled = '#plugin-list [data-plugin="probe"] input';
    const isChecked = () => app.evaluate(`document.querySelector('${enabled}').checked`);
    const title = (text) => until(async () => (await app.isVisible(box)) && (await app.textOf(`${box} .plugin-toggle`)) === text);
    const rows = () => app.evaluate(`[...document.querySelectorAll('${box} li .name')].map((name) => name.innerText)`);
    // Real keys take seconds in a hidden window.
    const press = (key) =>
      app.evaluate(`['keydown', 'keyup'].forEach((type) =>
        document.activeElement.dispatchEvent(new KeyboardEvent(type, { key: '${key}', bubbles: true, cancelable: true })))`);
    const isOn = (selector) => app.evaluate(`document.activeElement.matches('${selector}')`);
    const isTyping = () => app.evaluate(`document.activeElement === terminals.get(selectedId).term.textarea`);

    await app.click('#toggle-settings');
    await until(() => app.isVisible(enabled));
    assert.equal(await isChecked(), false);
    await app.click(enabled);
    await app.answer('Abbrechen');
    await until(async () => !(await isChecked()));
    assert.equal(await app.isVisible(box), false);
    await app.click(enabled);
    await app.answer('Einschalten');
    await title('Hallo Eins');
    assert.deepEqual(await rows(), ['<i>a</i>', '<i>b</i>']);
    await app.evaluate(`(() => {
      const input = document.querySelector('[data-setting="greeting"]');
      input.value = 'Salü';
      input.dispatchEvent(new Event('change'));
      const other = document.querySelector('[data-setting="other"]');
      other.focus();
      other.value = 'halb getippt';
    })()`);
    await title('Salü Eins');
    assert.ok(await isOn('[data-setting="other"]'), 'the field where the user types on stays');
    assert.equal(await app.evaluate(`document.activeElement.value`), 'halb getippt');

    const wait = `${box} > .plugin-buttons button[data-label="Warten"]`;
    await app.evaluate(`document.querySelector('${wait}').focus()`);
    await app.click(wait);
    await until(() => isOn('[data-label="Warten"][aria-disabled="true"]'));
    await until(async () => (await app.textOf(`${box} .plugin-message`)) === 'gewartet');
    assert.ok(await isOn('[data-label="Warten"][aria-disabled="false"]'), 'the keyboard stays on the button');

    await app.evaluate('focusTerminal()');
    await press('F6');
    assert.ok(await isOn(`${box} li:first-child`));
    await press('ArrowDown');
    await press('d');
    await app.answer('Abbrechen');
    assert.equal((await rows()).length, 2);
    await until(() => app.evaluate(`document.querySelector('${box} li button').ariaDisabled === 'false'`));
    await press('d');
    await app.answer('Entfernen');
    await until(async () => (await rows()).length === 1);
    await until(async () => (await app.textOf(`${box} .plugin-message`)) === 'b ist weg');
    await press('Tab');
    assert.ok(await isOn('[data-plugin="skill-history"] .plugin-toggle'));
    await press('Escape');
    assert.ok(await isTyping());

    await press('F6');
    await press('x');
    await title('Probe (Fehler)');
    assert.match(await app.textOf(`${box} .plugin-empty`), /Exit-Code 3/);
    await press('Escape');
    await app.say('die Session lebt');
    await until(() => setup.claudeLog('input').some(({ line }) => line === 'die Session lebt'));
    await app.click(`${box} > .plugin-buttons button`);
    await title('Salü Eins');
    assert.equal((await rows()).length, 2, 'it has started anew');

    await press('F6');
    await press('s');
    await until(() => setup.claudeLog('start').length === 2);
    assert.equal(setup.claudeLog('start')[1].args.at(-1), '/review 7');
    await title('Salü Review');

    await press('F6');
    await press('l');
    await press('Escape');
    await app.say('weiter getippt');
    await until(async () => (await app.textOf('#failure')).includes('«Spät» steht in der Liste bereit'));
    assert.ok(await isTyping());
    assert.equal(await app.textOf(`${box} .plugin-toggle`), 'Salü Review', 'nobody is taken away while typing');
    assert.equal(setup.claudeLog('start').length, 2);
    await app.click(enabled);
    await until(async () => !(await app.isVisible(box)));
  });

  test('settings are kept and apply at once', async (t) => {
    const setup = setupOf(t);
    const app = await setup.start();
    await app.createSession('Eins', setup.workDir);
    await app.click('#toggle-settings');
    assert.equal(await app.isVisible('#run-as-admin-row'), await app.evaluate('state.canRunAsAdmin'));
    await app.click('#soft-terminal');
    await until(() => app.evaluate(`terminals.get(selectedId).term.options.theme.background === '#1e1e1e'`));
    await app.click('#bypass-permissions');
    await app.main('setFocused', true);
    await app.click('#pick-default');
    assert.equal((await app.dialog()).kind, 'folder');
    await app.main('answerDialog', { canceled: false, filePaths: [setup.workDir] });
    const stored = () => JSON.parse(fs.readFileSync(path.join(setup.dataDir, 'sessions.json'), 'utf8'));
    await until(() => stored().defaultCwd === setup.workDir);
    assert.deepEqual([stored().softTerminal, stored().bypassPermissions], [true, true]);
    await app.clickMenu('Eins', 'Arbeitsverzeichnis ändern…');
    await app.dialog();
    await app.main('answerDialog', { canceled: false, filePaths: [setup.homeDir] });
    await until(() => setup.claudeLog('start').length === 2);
    const { cwd, args } = setup.claudeLog('start')[1];
    assert.equal(cwd.toLowerCase(), setup.homeDir.toLowerCase());
    assert.ok(args.includes('--dangerously-skip-permissions'));
  });
});
