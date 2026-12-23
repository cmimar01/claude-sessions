const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLog, describeError } = require('../backend/log');

function openLog(t, maxBytes) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const read = (name) => fs.readFileSync(path.join(dataDir, name), 'utf8');
  return { dataDir, read, log: createLog(dataDir, { maxBytes }) };
}

test('every entry is one line with its time', (t) => {
  const { log, read } = openLog(t);
  log('eins');
  log('zwei\r\n  drei');
  const lines = read('backend.log').split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z eins$/);
  assert.match(lines[1], /Z zwei \| drei$/);
});

test('a log over the limit is moved aside and replaces the one moved before', (t) => {
  const { log, read, dataDir } = openLog(t, 60);
  ['eins', 'zwei', 'drei', 'vier', 'fünf'].forEach((text) => log(`${text} ${'x'.repeat(10)}`));
  assert.match(read('backend.log.1'), /^\S+ drei x+\n\S+ vier x+\n$/);
  assert.match(read('backend.log'), /^\S+ fünf x+\n$/);
  assert.deepEqual(fs.readdirSync(dataDir).sort(), ['backend.log', 'backend.log.1']);
});

test('another file name keeps the logs of two processes apart', (t) => {
  const { dataDir, read } = openLog(t);
  createLog(dataDir, { fileName: 'gui.log' })('eins');
  assert.match(read('gui.log'), /Z eins\n$/);
  assert.deepEqual(fs.readdirSync(dataDir), ['gui.log']);
});

test('a log that cannot be written is ignored', (t) => {
  const { log, dataDir } = openLog(t);
  fs.mkdirSync(path.join(dataDir, 'backend.log'));
  log('eins');
});

test('an error is described by code or name and place, never by its message', () => {
  const secret = Object.assign(new TypeError('Prompt\n    at geheim'), { code: 'ESECRET' });
  assert.match(describeError(secret), /^ESECRET at .*log\.test\.js/);
  assert.match(describeError(new TypeError('geheim')), /^TypeError at .*log\.test\.js/);
  assert.equal(describeError({ code: 1, message: 'geheim' }), '1');
  assert.equal(describeError(Object.assign(new Error('geheim'), { stack: 'geheim' })), 'Error');
  assert.equal(describeError(undefined), 'unbekannter Fehler');
});
