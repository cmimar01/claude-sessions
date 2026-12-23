const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDesktop } = require('../client/desktop');

function openDesktop(answers = {}, shellAnswers = {}) {
  const calls = [];
  const shell = Object.fromEntries(
    ['showItemInFolder', 'openPath', 'openExternal', 'beep'].map((name) => [
      name,
      async (...args) => {
        calls.push([name, ...args]);
        return shellAnswers[name] ?? '';
      },
    ]),
  );
  const asked = [];
  const call = async (method, params) => {
    asked.push([method, params]);
    if (answers[method] instanceof Error) throw answers[method];
    return answers[method] ?? null;
  };
  return { ...createDesktop({ call, shell }), calls, asked };
}

test('a file is shown in its folder, a folder is opened', async () => {
  const found = { candidate: 'a.js:3', file: 'C:\\x\\a.js', isDirectory: false };
  const desktop = openDesktop({ 'find-file': found });
  await desktop.openFile('id', ['a.js:3 da', 'a.js:3']);
  assert.deepEqual(desktop.asked, [['find-file', { id: 'id', candidates: ['a.js:3 da', 'a.js:3'] }]]);
  assert.deepEqual(desktop.calls, [['showItemInFolder', 'C:\\x\\a.js']]);

  const folder = openDesktop({ 'find-file': { ...found, isDirectory: true } });
  await folder.openFile('id', ['x']);
  assert.deepEqual(folder.calls, [['openPath', 'C:\\x\\a.js']]);
});

test('an image is opened from the file the backend has written', async () => {
  const desktop = openDesktop({ 'pasted-image': 'C:\\temp\\1.png' });
  await desktop.openImage('id', 1);
  assert.deepEqual(desktop.asked, [['pasted-image', { id: 'id', number: 1 }]]);
  assert.deepEqual(desktop.calls, [['openPath', 'C:\\temp\\1.png']]);
});

test('a file or an image that does not exist beeps', async () => {
  const desktop = openDesktop();
  await desktop.openFile('id', ['x']);
  await desktop.openImage('id', 1);
  assert.deepEqual(desktop.calls, [['beep'], ['beep']]);
});

test('only web links are opened', async () => {
  const desktop = openDesktop();
  await desktop.openLink('https://a.b/c');
  for (const url of ['file:///C:/x.exe', 'javascript:alert(1)', 'kein Link', undefined]) await desktop.openLink(url);
  assert.deepEqual(desktop.calls, [['openExternal', 'https://a.b/c']]);
});

test('whoever asks learns that something could not be opened', async () => {
  const desktop = openDesktop({}, { openPath: 'Kein Programm dafür' });
  await assert.rejects(desktop.openFolder('C:\\weg'), /C:\\weg.*Kein Programm dafür/);
  const failing = openDesktop({ 'find-file': new Error('geschlossen') });
  await assert.rejects(failing.openFile('id', ['x']), /geschlossen/);
  assert.deepEqual(failing.calls, []);
});
