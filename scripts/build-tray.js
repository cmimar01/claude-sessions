// Runs before electron-builder packs: builds the icon in the tray with the Go of the computer, see tray/. Not in git.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const sourceDir = path.join(root, 'tray');
const trayDir = path.join(root, 'build', 'tray');
const targets = {
  'win32-x64': { goos: 'windows', folder: 'win-x64', program: 'claude-sessions-tray.exe', ldflags: '-s -w -H=windowsgui' },
  'linux-x64': { goos: 'linux', folder: 'linux-x64', program: 'claude-sessions-tray', ldflags: '-s -w' },
};

const go = (args, env = process.env) => execFileSync('go', args, { cwd: sourceDir, env, encoding: 'utf8', windowsHide: true });

// The licenses of Go and of every module in the program, which the program has to come with.
function copyLicenses(goos, licensesDir) {
  fs.mkdirSync(licensesDir);
  const modules = go(['list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}}|{{.Dir}}{{end}}{{end}}', '.'], {
    ...process.env,
    GOOS: goos,
  });
  const goroot = go(['env', 'GOROOT']).trim();
  // Packages of Linux distributions keep it apart from the rest of Go.
  const goLicenseDir = [goroot, '/usr/share/licenses/go'].find((dir) => fs.existsSync(path.join(dir, 'LICENSE')));
  const dirs = new Map([['go', goLicenseDir ?? goroot], ...[...new Set(modules.split('\n').filter(Boolean))].map((line) => line.split('|'))]);
  for (const [name, dir] of dirs) {
    const license = fs.readdirSync(dir).find((file) => /^(LICENSE|COPYING)/i.test(file));
    if (!license) throw new Error(`${name} hat keine Lizenzdatei in ${dir}`);
    fs.copyFileSync(path.join(dir, license), path.join(licensesDir, `${name.replaceAll('/', '_')}.txt`));
  }
}

function buildTray({ platform, arch }) {
  const target = targets[`${platform}-${arch}`];
  if (!target) throw new Error(`Kein Tray-Icon für ${platform}-${arch} hinterlegt`);
  const targetDir = path.join(trayDir, target.folder);
  fs.rmSync(targetDir, { recursive: true, force: true });
  const env = { ...process.env, GOOS: target.goos, GOARCH: 'amd64', CGO_ENABLED: '0' };
  go(['build', '-trimpath', '-ldflags', target.ldflags, '-o', path.join(targetDir, target.program), '.'], env);
  copyLicenses(target.goos, path.join(targetDir, 'licenses'));
  return targetDir;
}

if (require.main === module) buildTray({ platform: process.platform, arch: process.arch });

module.exports = { buildTray };
