// Runs before electron-builder packs: loads the Node.js with which the installed app starts its backend. Not in git.
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const version = '24.24.0';
const downloadUrl = `https://nodejs.org/dist/v${version}`;
const nodeDir = path.join(__dirname, '..', 'build', 'node');
// The hashes are those of SHASUMS256.txt at `downloadUrl`. `folder` is the name that package.json uses.
const archives = {
  'win32-x64': {
    archive: `node-v${version}-win-x64.zip`,
    sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
    folder: 'win-x64',
    program: 'node.exe',
  },
  'linux-x64': {
    archive: `node-v${version}-linux-x64.tar.gz`,
    sha256: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
    folder: 'linux-x64',
    program: 'bin/node',
  },
};
// The one of Windows can unpack zip files. In a shell of Git another one comes first.
const tarPath = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';

const hashOf = (content) => crypto.createHash('sha256').update(content).digest('hex');

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function loadArchive(file, url, sha256) {
  if (fs.existsSync(file) && hashOf(fs.readFileSync(file)) === sha256) return;
  fs.rmSync(file, { force: true });
  const content = await download(url);
  const hash = hashOf(content);
  if (hash !== sha256) throw new Error(`${url} hat den SHA-256 ${hash}, erwartet ist ${sha256}`);
  fs.writeFileSync(file, content);
}

function unpack(file, { folder, program }, targetDir) {
  const unpackedDir = path.join(targetDir, 'unpacked');
  fs.mkdirSync(unpackedDir);
  try {
    execFileSync(tarPath, ['-xf', file, '-C', unpackedDir, '--strip-components', '1'], { windowsHide: true });
    const packageDir = path.join(targetDir, folder);
    fs.mkdirSync(packageDir);
    [program, 'LICENSE'].forEach((name) =>
      fs.copyFileSync(path.join(unpackedDir, name), path.join(packageDir, path.basename(name))),
    );
    return packageDir;
  } finally {
    fs.rmSync(unpackedDir, { recursive: true, force: true });
  }
}

// `baseUrl` and `sha256` differ only in the tests.
async function fetchNode({ platform, arch, targetDir = nodeDir, baseUrl = downloadUrl, sha256 }) {
  const wanted = archives[`${platform}-${arch}`];
  if (!wanted) throw new Error(`Kein Node.js für ${platform}-${arch} hinterlegt`);
  fs.mkdirSync(targetDir, { recursive: true });
  // First, so that a failed build cannot go on with an older one.
  ['unpacked', wanted.folder].forEach((name) => fs.rmSync(path.join(targetDir, name), { recursive: true, force: true }));
  const file = path.join(targetDir, wanted.archive);
  await loadArchive(file, `${baseUrl}/${wanted.archive}`, sha256 ?? wanted.sha256);
  return unpack(file, wanted, targetDir);
}

// The hook of electron-builder, which ends the build if this throws.
async function beforePack({ electronPlatformName, arch }) {
  const { Arch } = require('electron-builder');
  await fetchNode({ platform: electronPlatformName, arch: Arch[arch] });
}

module.exports = { archives, nodeVersion: version, beforePack, fetchNode, tarPath };
