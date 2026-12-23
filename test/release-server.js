// The releases of GitHub on this computer.
const crypto = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');

const [ymlName, extension] = process.platform === 'win32' ? ['latest.yml', 'exe'] : ['latest-linux.yml', 'AppImage'];
const ymlPath = `/latest/download/${ymlName}`;
const fileName = (version) => `claude-sessions-${version}.${extension}`;
const installerPath = (version) => `/download/v${version}/${fileName(version)}`;
const content = Buffer.from('the new version'.repeat(1000));
const hashOf = (data) => crypto.createHash('sha512').update(data).digest('base64');
const newerThanApp = `${Number(require('../package.json').version.split('.')[0]) + 1}.0.0`;

// As electron-builder writes it.
function yml({ version = '0.7.0', sha512 = hashOf(content), file = fileName(version) } = {}) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${file}`,
    `    sha512: ${sha512}`,
    `    size: ${content.length}`,
    `path: ${file}`,
    `sha512: ${sha512}`,
    `releaseDate: '2026-12-21T10:11:37.870Z'`,
    '',
  ].join('\n');
}

// Offers 0.7.0 unless `answers` say otherwise: texts or functions of (request, response) by address.
async function startReleaseServer(answers = {}) {
  const requests = [];
  const all = { [ymlPath]: yml(), [installerPath('0.7.0')]: content, ...answers };
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const answer = all[req.url];
    if (typeof answer === 'function') answer(req, res);
    else if (answer === undefined) res.writeHead(404).end();
    else res.writeHead(200, { 'content-length': Buffer.byteLength(answer) }).end(answer);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  function close() {
    server.closeAllConnections();
    server.close();
  }
  return { url: `http://127.0.0.1:${server.address().port}`, requests, answers: all, close };
}

// For `createAppUpdate`, which otherwise trusts only GitHub.
const sourceOf = (url) => ({ url, get: http.get, isTrusted: ({ origin }) => origin === url });

// For a backend that reads its version from package.json.
const offerNewerThanApp = () =>
  startReleaseServer({ [ymlPath]: yml({ version: newerThanApp }), [installerPath(newerThanApp)]: content });

module.exports = { content, extension, installerPath, newerThanApp, offerNewerThanApp, sourceOf, startReleaseServer, yml, ymlPath };
