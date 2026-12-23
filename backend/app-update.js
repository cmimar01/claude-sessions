const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { createRepeater } = require('./background');
const realInstaller = require('./installer');
const { describeError } = require('./log');

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const SILENCE_MS = 60 * 1000;
const MAX_YML_BYTES = 64 * 1024;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const releasesUrl = 'https://github.com/cmimar01/claude-sessions/releases';
const [ymlName, extension] = process.platform === 'win32' ? ['latest.yml', 'exe'] : ['latest-linux.yml', 'AppImage'];
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

// GitHub keeps the files of a release on another host.
function isGithub({ protocol, host, username, password }) {
  if (protocol !== 'https:' || username || password) return false;
  return host === 'github.com' || host.endsWith('.githubusercontent.com');
}

function githubSource(env = process.env) {
  // Only for this agent: as an environment variable of Node.js it would also reach the sessions.
  const agent = new https.Agent({ proxyEnv: env });
  return { url: releasesUrl, get: https.get, agent, isTrusted: isGithub };
}

function errorWithCode(message, code) {
  return Object.assign(new Error(message), { code });
}

// Only what is needed of the file that electron-builder writes. Names and addresses in it are not used.
function parseLatest(text) {
  const valueOf = (key) => text.match(new RegExp(`^${key}: *['"]?([^'"\\s]+)['"]?\\s*$`, 'm'))?.[1] ?? '';
  const [version, sha512] = [valueOf('version'), valueOf('sha512')];
  if (!versionPattern.test(version) || !/^[A-Za-z0-9+/]{86}==$/.test(sha512)) {
    throw new Error('Die Angaben zur neusten Version sind nicht lesbar.');
  }
  return { version, sha512 };
}

// A pre-release is older than the release with the same numbers.
function isNewer(version, installed) {
  const [numbers, preRelease] = installed.split('-');
  const [wanted, own] = [version, numbers].map((text) => text.split('.').map(Number));
  const index = wanted.findIndex((number, position) => number !== own[position]);
  return index === -1 ? Boolean(preRelease) : wanted[index] > own[index];
}

// The way out for whoever cannot load here, such as behind a proxy that only Windows knows.
function withReleasePage(message) {
  const { releasePage } = realInstaller;
  if (message.includes(releasePage)) return message;
  return `${message.replace(/\.?$/, '.')} Die neuste Version liegt unter ${releasePage}`;
}

// Why the last update was not installed, as install-process.js has left it. Null if there is nothing to tell.
function readFailure(updatesDir, installed) {
  try {
    const { version, reason } = JSON.parse(fs.readFileSync(path.join(updatesDir, 'failed.json'), 'utf8'));
    if (!versionPattern.test(version) || !isNewer(version, installed)) return null;
    return withReleasePage(`Das Update auf ${version} wurde nicht installiert: ${reason}`);
  } catch {
    return null;
  }
}

async function hashOfFile(file) {
  const hash = crypto.createHash('sha512');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('base64');
}

// Finds new versions of this app and installs one when the user asks for it. States: `idle`, `checking`, `current`,
// `available`, `downloading`, `installing`, `failed`. `app` is null from the source, there is nothing to update then.
function createAppUpdate({
  version: installed,
  app,
  dataDir,
  emit,
  log,
  source = githubSource(),
  installer = realInstaller,
  intervalMs = CHECK_INTERVAL_MS,
  silenceMs = SILENCE_MS,
  maxBytes = MAX_INSTALLER_BYTES,
}) {
  const updatesDir = path.join(dataDir, 'updates');
  // Read before `start` empties the folder.
  const warning = readFailure(updatesDir, installed);
  let current = { state: 'idle', installed };
  let latest = null;
  let checking = null;
  // Aborted if the UI that wants to install has gone.
  let installing = null;
  let repeater = null;

  function setState(state, details) {
    current = { state, installed, ...details };
    emit('app-update-changed', current);
  }

  // Resolves to the response with the content.
  function open(url, signal, redirectsLeft = MAX_REDIRECTS) {
    return new Promise((resolve, reject) => {
      if (!source.isTrusted(url)) throw new Error(`Unerwartete Adresse: ${url.origin}`);
      const options = { agent: source.agent, signal, headers: { 'user-agent': 'claude-sessions' } };
      const request = source.get(url, options, (response) => {
        const { statusCode, headers } = response;
        const isRedirect = statusCode >= 300 && statusCode < 400 && headers.location;
        if (statusCode === 200) {
          resolve(response);
          return;
        }
        response.on('error', () => {});
        response.destroy();
        if (!isRedirect) reject(new Error(`GitHub antwortet mit ${statusCode}.`));
        else if (!redirectsLeft) reject(new Error('Zu viele Weiterleitungen.'));
        else resolve(open(new URL(headers.location, url), signal, redirectsLeft - 1));
      });
      request.setTimeout(silenceMs, () => request.destroy(new Error('GitHub antwortet nicht.')));
      request.on('error', reject);
    });
  }

  // Passes on at most `limit` bytes and tells after each part how many there were.
  function limited(limit, onBytes = () => {}) {
    let bytes = 0;
    return new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > limit) {
          done(new Error('Die Datei ist grösser als erwartet.'));
          return;
        }
        onBytes(bytes);
        done(null, chunk);
      },
    });
  }

  async function readLatest() {
    const response = await open(new URL(`${source.url}/latest/download/${ymlName}`));
    const chunks = [];
    await pipeline(response, limited(MAX_YML_BYTES), async (parts) => {
      for await (const chunk of parts) chunks.push(chunk);
    });
    return parseLatest(Buffer.concat(chunks).toString('utf8'));
  }

  async function checkOnce() {
    // A known update stays on offer meanwhile, and if this fails.
    const isKnown = () => current.state === 'available';
    if (!isKnown()) setState('checking');
    try {
      const found = await readLatest();
      if (installing) return;
      latest = isNewer(found.version, installed) ? found : null;
      if (!latest) setState('current');
      else if (!isKnown() || current.version !== latest.version) setState('available', { version: latest.version });
    } catch (error) {
      log(`Suche nach Updates fehlgeschlagen: ${describeError(error)}`);
      if (current.state === 'checking') setState('failed', { message: withReleasePage(error.message || error.code) });
    }
  }

  async function check() {
    if (!app) {
      setState('failed', { message: 'Aus dem Quellcode gestartet, prüft die App nicht auf Updates.' });
      return;
    }
    if (installing) return;
    checking ??= checkOnce().finally(() => (checking = null));
    await checking;
  }

  async function removeOldDownloads() {
    if (installing) return;
    const names = await fs.promises.readdir(updatesDir).catch(() => []);
    // What Windows still uses goes the next time.
    const remove = (name) => fs.promises.rm(path.join(updatesDir, name), { recursive: true, force: true }).catch(() => {});
    await Promise.all(names.map(remove));
  }

  // Resolves to the file once its hash is right. One of an earlier attempt is used again.
  async function download({ version, sha512 }, signal) {
    const name = `claude-sessions-${version}.${extension}`;
    const file = path.join(updatesDir, name);
    if (fs.existsSync(file) && (await hashOfFile(file)) === sha512) return file;
    let percent = 0;
    setState('downloading', { version, percent });
    try {
      await fs.promises.mkdir(updatesDir, { recursive: true, mode: 0o700 });
      const response = await open(new URL(`${source.url}/download/v${version}/${name}`), signal);
      const total = Number(response.headers['content-length']);
      const showProgress = (bytes) => {
        const reached = total ? Math.min(100, Math.floor((bytes / total) * 100)) : 0;
        if (reached === percent) return;
        percent = reached;
        setState('downloading', { version, percent });
      };
      await pipeline(response, limited(maxBytes, showProgress), fs.createWriteStream(file, { mode: 0o600 }), { signal });
      if ((await hashOfFile(file)) !== sha512) {
        throw new Error('Die geladene Datei stimmt nicht mit den Angaben des Releases überein. Sie wurde gelöscht.');
      }
      return file;
    } catch (error) {
      await fs.promises.rm(file, { force: true }).catch(() => {});
      throw error;
    }
  }

  // `check` throws if something may not end now, `end` ends sessions and backend. `pids` are the processes of the UI,
  // the installer waits for them and for this one. Until `end` nothing has changed for the sessions.
  async function install({ pids, restart, check: checkMayEnd, end }) {
    if (installing) throw errorWithCode('Das Update wird schon geladen.', 'app-update-running');
    if (!latest) throw errorWithCode('Es ist kein Update bekannt.', 'no-app-update');
    const wanted = latest;
    const { version } = wanted;
    let isRefused = false;
    const checkAgain = () => {
      signal.throwIfAborted();
      isRefused = true;
      checkMayEnd();
      isRefused = false;
    };
    installing = new AbortController();
    const { signal } = installing;
    try {
      checkAgain();
      await installer.checkReplaceable(app.appImage);
      const file = await download(wanted, signal);
      checkAgain();
      setState('installing', { version });
      const prepared = await installer.prepareInstall({ app, file, version, updatesDir, dataDir, pids, restart });
      try {
        checkAgain();
        prepared.commit();
        await end();
      } catch (error) {
        await prepared.cancel();
        throw error;
      }
    } catch (error) {
      installing = null;
      if (isRefused || signal.aborted) {
        setState('available', { version });
        throw error;
      }
      log(`Update auf ${version} fehlgeschlagen: ${describeError(error)}`);
      const message = withReleasePage(error.message || error.code);
      setState('failed', { version, message });
      throw errorWithCode(message, error.code);
    }
  }

  function start() {
    if (!app) return;
    const run = async () => {
      await removeOldDownloads();
      await check();
    };
    repeater = createRepeater({ run, intervalMs, onError: (error) => log(`Updates: ${describeError(error)}`) });
    void repeater.runNow();
  }

  function stop() {
    repeater?.stop();
  }

  return { state: () => current, warning: () => warning, start, stop, check, install, cancel: () => installing?.abort() };
}

module.exports = { createAppUpdate, githubSource, isGithub, parseLatest };
