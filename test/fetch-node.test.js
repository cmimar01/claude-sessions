const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { archives, fetchNode, tarPath } = require('../scripts/fetch-node');

const key = `${process.platform}-x64`;
const { program } = archives[key];

// A server with an archive that is built like that of nodejs.org, and what `fetchNode` needs to load it.
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-test-'));
  const folder = path.join(dir, 'content', 'node-v0');
  fs.mkdirSync(path.dirname(path.join(folder, program)), { recursive: true });
  fs.writeFileSync(path.join(folder, program), 'the program');
  fs.writeFileSync(path.join(folder, 'LICENSE'), 'the license');
  fs.writeFileSync(path.join(folder, 'README.md'), 'not needed');
  const file = path.join(dir, archives[key].archive);
  execFileSync(tarPath, ['-a', '-cf', file, '-C', path.dirname(folder), 'node-v0'], { windowsHide: true });
  const content = fs.readFileSync(file);
  let requests = 0;
  const server = http.createServer((_req, res) => {
    requests++;
    res.end(content);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const targetDir = path.join(dir, 'target');
  const options = {
    platform: process.platform,
    arch: 'x64',
    targetDir,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    sha256: crypto.createHash('sha256').update(content).digest('hex'),
  };
  return { options, targetDir, requests: () => requests };
}

test('puts only the program and its license into the folder for the package, and loads the archive once', async (t) => {
  const { options, targetDir, requests } = await setup(t);
  const nodeDir = await fetchNode(options);
  assert.equal(nodeDir, path.join(targetDir, process.platform === 'win32' ? 'win-x64' : 'linux-x64'));
  const name = path.basename(program);
  assert.deepEqual(fs.readdirSync(nodeDir).sort(), ['LICENSE', name]);
  assert.equal(fs.readFileSync(path.join(nodeDir, name), 'utf8'), 'the program');
  await fetchNode(options);
  assert.equal(requests(), 1);
});

test('fails if the hash is another one, also for an archive that is already there, and leaves nothing', async (t) => {
  const { options, targetDir, requests } = await setup(t);
  const wrong = { ...options, sha256: '0'.repeat(64) };
  await assert.rejects(fetchNode(wrong), /SHA-256/);
  assert.deepEqual(fs.readdirSync(targetDir), []);
  await fetchNode(options);
  await assert.rejects(fetchNode(wrong), /SHA-256/);
  assert.equal(requests(), 3);
  assert.deepEqual(fs.readdirSync(targetDir), []);
});

test('fails for a platform without a hash in the script', async (t) => {
  const { options } = await setup(t);
  await assert.rejects(fetchNode({ ...options, arch: 'ia32' }), /ia32/);
});
