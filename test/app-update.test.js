const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createAppUpdate, githubSource, isGithub } = require('../backend/app-update');
const { until } = require('./claude-setup');
const { content, extension, installerPath, sourceOf, startReleaseServer, yml, ymlPath } = require('./release-server');

const releasePage = /https:\/\/github\.com\/cmimar01\/claude-sessions\/releases\/latest/;

// The update with the installer in the hands of the test.
async function setup(t, { answers = {}, installed = '0.6.44', app = { appImage: null }, prepareInstall, checkReplaceable, files = {}, ...options } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const server = await startReleaseServer(answers);
  const events = [];
  const prepared = [];
  const ends = [];
  const commits = [];
  let cancelled = 0;
  const updatesDir = path.join(dataDir, 'updates');
  if (Object.keys(files).length) fs.mkdirSync(updatesDir);
  Object.entries(files).forEach(([name, text]) => fs.writeFileSync(path.join(updatesDir, name), text));
  const appUpdate = createAppUpdate({
    version: installed,
    app,
    dataDir,
    emit: (event, params) => events.push([event, params]),
    log: () => {},
    source: sourceOf(server.url),
    installer: {
      checkReplaceable: checkReplaceable ?? (async () => {}),
      prepareInstall:
        prepareInstall ??
        (async (params) => {
          prepared.push({ ...params, content: fs.readFileSync(params.file, 'utf8') });
          return { commit: () => commits.push(ends.length), cancel: () => cancelled++ };
        }),
    },
    ...options,
  });
  t.after(async () => {
    appUpdate.stop();
    server.close();
    await until(() => {
      fs.rmSync(dataDir, { recursive: true, force: true });
      return true;
    });
  });
  const install = (params) =>
    appUpdate.install({ pids: [1], restart: true, check: () => {}, end: async () => void ends.push('end'), ...params });
  return {
    appUpdate,
    answers: server.answers,
    requests: server.requests,
    events,
    prepared,
    ends,
    commits,
    cancelled: () => cancelled,
    install,
    updatesDir,
    states: () => events.map(([, { state }]) => state).filter((state, index, list) => state !== list[index - 1]),
    downloads: () => (fs.existsSync(updatesDir) ? fs.readdirSync(updatesDir) : []),
  };
}

test('a newer version is found, but nothing of it is loaded', async (t) => {
  const { appUpdate, events, requests, downloads } = await setup(t);
  assert.deepEqual(appUpdate.state(), { state: 'idle', installed: '0.6.44' });
  await appUpdate.check();
  assert.deepEqual(events, [
    ['app-update-changed', { state: 'checking', installed: '0.6.44' }],
    ['app-update-changed', { state: 'available', installed: '0.6.44', version: '0.7.0' }],
  ]);
  assert.deepEqual(appUpdate.state(), events[1][1]);
  assert.deepEqual([requests, downloads()], [[ymlPath], []]);
});

for (const [installed, version, state] of [
  ['0.6.44', '0.6.44', 'current'],
  ['0.7.0', '0.6.99', 'current'],
  ['0.10.0', '0.9.0', 'current'],
  ['0.9.0', '0.10.0', 'available'],
  ['0.7.0-pre.12', '0.7.0', 'available'],
  ['0.7.0-pre.12', '0.6.44', 'current'],
]) {
  test(`with ${installed} installed, ${version} means ${state}`, async (t) => {
    const { appUpdate } = await setup(t, { installed, answers: { [ymlPath]: yml({ version }) } });
    await appUpdate.check();
    assert.equal(appUpdate.state().state, state);
  });
}

for (const [name, text] of Object.entries({
  'an empty one': '',
  'a page instead': '<html>version: 0.7.0</html>',
  'a version with a path': yml({ version: '../../0.7.0' }),
  'no hash': yml().replace(/sha512: .*/g, ''),
  'a hash that is none': yml({ sha512: 'abc' }),
  'far too much': yml() + '#'.repeat(100 * 1024),
})) {
  test(`${name} as latest.yml is a failure`, async (t) => {
    const { appUpdate } = await setup(t, { answers: { [ymlPath]: text } });
    await appUpdate.check();
    const { state, message, version } = appUpdate.state();
    assert.deepEqual([state, version], ['failed', undefined]);
    assert.ok(message);
  });
}

test('without a network the check fails, the next one can succeed', async (t) => {
  const { appUpdate, answers } = await setup(t);
  const working = answers[ymlPath];
  answers[ymlPath] = (req) => req.socket.destroy();
  await appUpdate.check();
  assert.equal(appUpdate.state().state, 'failed');
  assert.match(appUpdate.state().message, releasePage);
  answers[ymlPath] = working;
  await appUpdate.check();
  assert.equal(appUpdate.state().state, 'available');
});

test('a server that says nothing more is given up', async (t) => {
  const { appUpdate } = await setup(t, { answers: { [ymlPath]: () => {} }, silenceMs: 50 });
  await appUpdate.check();
  assert.equal(appUpdate.state().state, 'failed');
});

test('a later check that fails does not make a known update forgotten', async (t) => {
  const { appUpdate, answers, states } = await setup(t);
  await appUpdate.check();
  delete answers[ymlPath];
  await appUpdate.check();
  assert.deepEqual(states(), ['checking', 'available']);
});

test('from the source nothing is checked or installed', async (t) => {
  const { appUpdate, requests, install } = await setup(t, { app: null });
  appUpdate.start();
  assert.equal(appUpdate.state().state, 'idle');
  await appUpdate.check();
  assert.match(appUpdate.state().message, /Quellcode/);
  await assert.rejects(install(), { code: 'no-app-update' });
  assert.deepEqual(requests, []);
});

test('the installed app checks at the start and after each interval, and removes old downloads', async (t) => {
  const { appUpdate, requests, updatesDir, downloads } = await setup(t, { intervalMs: 20 });
  fs.mkdirSync(updatesDir);
  fs.writeFileSync(path.join(updatesDir, 'claude-sessions-0.6.0.exe'), 'old');
  appUpdate.start();
  await until(() => requests.length >= 3 && downloads().length === 0);
});

test('installing loads the file with progress, compares it and then ends the backend', async (t) => {
  const { appUpdate, install, events, prepared, ends, requests, updatesDir, states } = await setup(t);
  await appUpdate.check();
  await install({ pids: [7, 8], restart: false });
  assert.deepEqual(states(), ['checking', 'available', 'downloading', 'installing']);
  assert.deepEqual(events.at(-2)[1], { state: 'downloading', installed: '0.6.44', version: '0.7.0', percent: 100 });
  const [{ file, pids, restart, content: loaded }] = prepared;
  assert.equal(file, path.join(updatesDir, `claude-sessions-0.7.0.${extension}`));
  assert.deepEqual([pids, restart, loaded], [[7, 8], false, content.toString()]);
  assert.deepEqual(ends, ['end']);
  assert.equal(requests.at(-1), installerPath('0.7.0'));
});

test('the address and the name of the file come from the version, not from latest.yml', async (t) => {
  const answers = { [ymlPath]: yml({ file: '../../../evil.exe' }) };
  const { appUpdate, install, prepared, requests, updatesDir } = await setup(t, { answers });
  await appUpdate.check();
  await install();
  assert.deepEqual(requests.slice(1), [installerPath('0.7.0')]);
  assert.equal(path.dirname(prepared[0].file), updatesDir);
});

const brokenDownloads = {
  'with a wrong hash': (_req, res) => res.end('something else'),
  'that breaks off': (_req, res) => {
    res.writeHead(200, { 'content-length': content.length });
    res.write(content.subarray(0, 100), () => res.destroy());
  },
  'that does not exist': (_req, res) => res.writeHead(404).end(),
  'that leads elsewhere': (_req, res) => res.writeHead(302, { location: 'http://localhost/evil.exe' }).end(),
  'that leads in a circle': (req, res) => res.writeHead(302, { location: req.url }).end(),
  'that is too large': (_req, res) => res.end(Buffer.alloc(200 * 1024)),
  'that stops': (_req, res) => res.write('the'),
};
for (const [name, answer] of Object.entries(brokenDownloads)) {
  test(`a download ${name} is deleted, reported and ends nothing`, async (t) => {
    const { appUpdate, install, prepared, ends, downloads, answers } = await setup(t, {
      answers: { [installerPath('0.7.0')]: answer },
      silenceMs: 200,
      maxBytes: 100 * 1024,
    });
    await appUpdate.check();
    await assert.rejects(install(), releasePage);
    const { state, version, message } = appUpdate.state();
    assert.deepEqual([state, version], ['failed', '0.7.0']);
    assert.match(message, releasePage);
    assert.deepEqual([prepared, ends, downloads()], [[], [], []]);

    answers[installerPath('0.7.0')] = content;
    await appUpdate.check();
    await install();
    assert.deepEqual(ends, ['end']);
  });
}

test('redirects within GitHub are followed', async (t) => {
  const { appUpdate, install, ends } = await setup(t, {
    answers: { [installerPath('0.7.0')]: (_req, res) => res.writeHead(302, { location: '/files/1' }).end(), '/files/1': content },
  });
  await appUpdate.check();
  await install();
  assert.deepEqual(ends, ['end']);
});

const refusal = (code) => Object.assign(new Error(code), { code });

test('what may not end is asked before the download, after it and right before the end', async (t) => {
  for (const [refusedAt, downloaded, preparations] of [[1, false, 0], [2, true, 0], [3, true, 1]]) {
    const { appUpdate, install, prepared, ends, commits, cancelled, requests } = await setup(t);
    await appUpdate.check();
    let checks = 0;
    const check = () => {
      if (++checks === refusedAt) throw refusal('sessions-running');
    };
    await assert.rejects(install({ check }), { code: 'sessions-running' });
    assert.deepEqual([appUpdate.state().state, ends, commits], ['available', [], []]);
    assert.deepEqual([requests.length === 2, prepared.length, cancelled()], [downloaded, preparations, preparations]);

    // With consent it goes on with the file that is already there.
    await install();
    assert.deepEqual([requests.length, ends, commits], [2, ['end'], [0]]);
  }
});

test('a download that was changed since a refusal is not used, but loaded again', async (t) => {
  const { appUpdate, install, prepared, updatesDir, requests } = await setup(t);
  await appUpdate.check();
  let checks = 0;
  const check = () => {
    if (++checks === 2) throw refusal('sessions-running');
  };
  await assert.rejects(install({ check }), { code: 'sessions-running' });
  fs.writeFileSync(path.join(updatesDir, `claude-sessions-0.7.0.${extension}`), 'something else');
  await install();
  assert.deepEqual([requests.length, prepared.map((params) => params.content)], [3, [content.toString()]]);
});

test('if the app cannot be replaced at last, nothing ends', async (t) => {
  let cancelled = 0;
  const commit = () => {
    throw new Error('nicht schreibbar');
  };
  const { appUpdate, install, ends } = await setup(t, { prepareInstall: async () => ({ commit, cancel: () => cancelled++ }) });
  await appUpdate.check();
  await assert.rejects(install(), /nicht schreibbar/);
  assert.deepEqual([appUpdate.state().state, ends, cancelled], ['failed', [], 1]);
});

test('why the last update was not installed is told by the next backend', async (t) => {
  const failure = { version: '0.7.0', reason: 'Die App hat sich nicht beendet.' };
  const files = { 'failed.json': JSON.stringify(failure) };
  const { appUpdate, downloads } = await setup(t, { files });
  assert.match(appUpdate.warning(), /^Das Update auf 0\.7\.0 wurde nicht installiert: Die App hat sich nicht beendet\./);
  assert.match(appUpdate.warning(), releasePage);
  appUpdate.start();
  await until(() => downloads().length === 0);
  assert.equal((await setup(t, { files, installed: '0.7.0' })).appUpdate.warning(), null, 'installed since then');
  assert.equal((await setup(t, { files: { 'failed.json': '{' } })).appUpdate.warning(), null);
  assert.equal((await setup(t)).appUpdate.warning(), null);
});

test('if the UI goes during the download, it stops and nothing ends', async (t) => {
  let respond;
  const answers = { [installerPath('0.7.0')]: (_req, res) => void (respond = res).write(content.subarray(0, 100)) };
  const { appUpdate, install, ends, prepared, downloads } = await setup(t, { answers });
  await appUpdate.check();
  const installing = install();
  await until(() => respond);
  await assert.rejects(install(), { code: 'app-update-running' });
  appUpdate.cancel();
  await assert.rejects(installing);
  assert.deepEqual([appUpdate.state().state, ends, prepared, downloads()], ['available', [], [], []]);
});

test('if the UI goes while the installer is prepared, that is taken back', async (t) => {
  let cancelled = 0;
  const { appUpdate, install, ends } = await setup(t, {
    prepareInstall: async () => {
      appUpdate.cancel();
      return { commit: () => {}, cancel: () => cancelled++ };
    },
  });
  await appUpdate.check();
  await assert.rejects(install());
  assert.deepEqual([appUpdate.state().state, ends, cancelled], ['available', [], 1]);
});

test('if the sessions cannot be ended, the installer does not come later', async (t) => {
  const { appUpdate, install, cancelled } = await setup(t);
  await appUpdate.check();
  await assert.rejects(install({ end: () => Promise.reject(new Error('läuft noch')) }), /läuft noch/);
  assert.deepEqual([appUpdate.state().state, cancelled()], ['failed', 1]);
});

test('if the installer cannot be prepared, that is reported and nothing ends', async (t) => {
  const prepareInstall = () => Promise.reject(new Error('nicht schreibbar'));
  const { appUpdate, install, ends } = await setup(t, { prepareInstall });
  await appUpdate.check();
  await assert.rejects(install(), /nicht schreibbar/);
  assert.deepEqual([appUpdate.state().state, ends], ['failed', []]);
  assert.match(appUpdate.state().message, /^nicht schreibbar\. /);
});

test('if the app cannot be replaced, nothing is loaded', async (t) => {
  const checkReplaceable = () => Promise.reject(new Error('nicht schreibbar'));
  const { appUpdate, install, requests } = await setup(t, { checkReplaceable });
  await appUpdate.check();
  await assert.rejects(install(), /nicht schreibbar/);
  assert.deepEqual([appUpdate.state().state, requests.length], ['failed', 1]);
});

test('only https and only GitHub is trusted', () => {
  const trusted = ['https://github.com/a', 'https://release-assets.githubusercontent.com/a?b=c'];
  const others = [
    'http://github.com/a',
    'https://github.com.evil.example/a',
    'https://evilgithubusercontent.com/a',
    'https://github.com:8443/a',
    'https://user@github.com/a',
    'https://127.0.0.1/a',
    'file:///c:/a',
  ];
  trusted.forEach((url) => assert.equal(isGithub(new URL(url)), true, url));
  others.forEach((url) => assert.equal(isGithub(new URL(url)), false, url));
});

test('the way to GitHub leads through the proxy of the environment', async (t) => {
  const wanted = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    wanted.push(req.url);
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}` };
  const { appUpdate } = await setup(t, { source: githubSource(env) });
  await appUpdate.check();
  assert.deepEqual(wanted, ['github.com:443']);
  assert.equal(appUpdate.state().state, 'failed');
});
