// What the installer does to the PATH of the user, on a registry of the test, see fixtures/user-path-cases.ps1.
const { before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const folder = 'C:\\Users\\Zoë 名\\AppData\\Local\\Programs\\claude-sessions\\bin';
const long = Array.from({ length: 700 }, (_, index) => `%USERPROFILE%\\Werkzeuge\\Nr ${index}`).join(';');
const kinds = { expand: 'ExpandString', plain: 'String' };
const start = (value, more) => ({ name: 'Path', value, kind: kinds.expand, folder, actions: ['add'], ...more });

const cases = {
  usual: start('%USERPROFILE%\\bin;C:\\Tools'),
  'longer than any limit of NSIS': start(long),
  'without a value': start(null),
  empty: start(''),
  'with a semicolon at the end': start('C:\\Tools;'),
  'of the plain type': start('C:\\Tools', { kind: kinds.plain }),
  'with a name in capitals': start('C:\\Tools', { name: 'PATH' }),
  'with odd entries': start(';;"C:\\a;b";  C:\\x  ;%NOPE%;Ä\u200b;C:\\Tools;C:\\Tools'),
};
const present = {
  'the entry itself': `C:\\a;${folder};C:\\b`,
  'in other letters and with a backslash': `C:\\a;${folder.toUpperCase()}\\;C:\\b`,
  'in quotes': `"${folder}";C:\\b`,
  'with a variable': 'C:\\a;%TEST_PROGRAMS%\\claude-sessions\\bin',
};
const similar = `${folder}2;C:\\x${folder.slice(2)};${folder}\\sub;%TEST_PROGRAMS%\\claude-sessions\\bin`;
const refused = {
  'a list of texts': start(['a', 'b'], { kind: 'MultiString' }),
  'a folder that would become two entries': start('C:\\a', { folder: 'C:\\a;b\\bin' }),
  'more than an environment variable can hold': start('x'.repeat(32760)),
};

// The installer tells the open programs only after 0.
const exitCodes = {
  'after a change, and with nothing left to do': [start('C:\\Tools', { actions: ['add', 'add', 'remove', 'remove'] }), [0, 2, 0, 2]],
  'if the value is unusable': [start(['a', 'b'], { kind: 'MultiString' }), [1]],
  'for an unknown action': [start('C:\\Tools', { actions: ['nothing'] }), [1]],
  'without the key': [start('C:\\Tools', { isWithoutKey: true }), [1]],
};

describe('the PATH of the user', { skip: process.platform !== 'win32' }, () => {
  const all = [];
  // One process for all, as each takes a second.
  const wanted = (entry) => all.push(entry) - 1;
  const added = Object.entries(cases).map(([name, entry]) => [name, entry, wanted(entry)]);
  const both = Object.entries(cases).map(([name, entry]) => [name, entry, wanted({ ...entry, actions: ['add', 'add', 'remove'] })]);
  const kept = Object.entries(present).map(([name, value]) => [name, value, wanted(start(value))]);
  const left = wanted(start(`${similar};${folder};C:\\b;`, { actions: ['remove'] }));
  const gone = wanted(start(similar, { actions: ['remove', 'remove'] }));
  const never = Object.entries(refused).map(([name, entry]) => [name, entry, wanted(entry)]);
  const ended = Object.entries(exitCodes).map(([name, [entry, codes]]) => [name, codes, wanted({ ...entry, wantsExitCode: true })]);
  // Only this shows which key is edited: the others get theirs from the test.
  const edited = wanted(start('C:\\Tools', { wantsExitCode: true }));
  let results;

  before(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
    try {
      const [casesFile, resultsFile, hiveFile] = ['cases', 'results', 'hive'].map((name) => path.join(dir, name));
      fs.writeFileSync(casesFile, JSON.stringify(all));
      const script = path.join(__dirname, 'fixtures', 'user-path-cases.ps1');
      const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, casesFile, resultsFile, hiveFile];
      // Modules of a newer PowerShell do not load in this one.
      const { PSModulePath, ...others } = process.env;
      const env = { ...others, TEST_PROGRAMS: path.win32.join(folder, '..', '..') };
      const { status, stderr } = spawnSync('powershell.exe', args, { env, encoding: 'utf8', windowsHide: true });
      assert.equal(status, 0, stderr);
      results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  test('gets the folder at its end, everything else and the type stay', () => {
    for (const [name, { value, kind, name: valueName }, index] of added) {
      const end = value?.endsWith(';') ? `${folder};` : folder;
      const separator = value && !value.endsWith(';') ? ';' : '';
      const expected = { answers: ['changed'], names: [valueName], value: `${value ?? ''}${separator}${end}`, kind, other: 'stays' };
      assert.deepEqual(results[index], expected, name);
    }
  });

  test('gets it only once, and without it is as it was before', () => {
    for (const [name, { value, kind, name: valueName }, index] of both) {
      const { answers, ...after } = results[index];
      assert.deepEqual(answers, ['changed', 'unchanged', 'changed'], name);
      const expected = value ? { names: [valueName], value, kind } : { names: [], value: null, kind: null };
      assert.deepEqual(after, { ...expected, other: 'stays' }, name);
    }
  });

  test('is left alone if the folder is already there, however it is written', () => {
    for (const [name, value, index] of kept) {
      assert.deepEqual([results[index].answers, results[index].value], [['unchanged'], value], name);
    }
  });

  test('loses only the entry as the installer writes it', () => {
    assert.deepEqual([results[left].answers, results[left].value], [['changed'], `${similar};C:\\b;`]);
    assert.deepEqual([results[gone].answers, results[gone].value], [['unchanged', 'unchanged'], similar]);
  });

  test('is the one in the key for the environment', () => {
    assert.equal(results[edited].value, `C:\\Tools;${folder}`);
    const script = fs.readFileSync(path.join(__dirname, '..', 'build', 'user-path.ps1'), 'utf8');
    assert.match(script, /exit \(Edit-Environment \(\[Microsoft\.Win32\.Registry\]::CurrentUser\) \$Action \$Folder\)/);
  });

  test('decides the exit code', () => {
    for (const [name, codes, index] of ended) assert.deepEqual(results[index].answers, codes, name);
  });

  test('is not touched if that could break it', () => {
    for (const [name, { value, kind }, index] of never) {
      const { answers, value: after, kind: kindAfter } = results[index];
      assert.deepEqual([answers, after, kindAfter], [['refused'], value, kind], name);
    }
  });
});
