const fs = require('fs');
const os = require('os');
const path = require('path');

const isWindows = process.platform === 'win32';
const cdCommands = new Set(['cd', 'chdir', 'pushd', 'set-location']);
const nameOptions = new Set(['-n', '--name']);
const pwshCmdlet = /^[A-Z][a-z]+-[A-Z][A-Za-z]+$/;

function tokenize(line) {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(([, double, single, plain]) => double ?? single ?? plain);
}

// stat fails with EACCES on the app execution aliases in WindowsApps (pwsh, winget), which run like files.
const isExecutionAlias = (error, file) => error.code === 'EACCES' && fs.lstatSync(file).isSymbolicLink();

function isFile(file) {
  try {
    return Boolean(fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  } catch (error) {
    if (isExecutionAlias(error, file)) return true;
    throw error;
  }
}

async function isFileAsync(file) {
  try {
    return (await fs.promises.stat(file)).isFile();
  } catch (error) {
    return isExecutionAlias(error, file);
  }
}

// Windows ignores the case of the names, but a copy of process.env does not.
function variable(env, name) {
  const key = isWindows ? Object.keys(env).find((candidate) => candidate.toUpperCase() === name) : name;
  return env[key];
}

const pathDirs = (env) => (variable(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean);
const extensionsOnPath = (env) =>
  isWindows ? ['', ...(variable(env, 'PATHEXT') ?? '.EXE;.CMD;.BAT').split(';')] : [''];

function isOnPath(name, env) {
  if (path.isAbsolute(name)) return isFile(name);
  if (name.includes('/') || name.includes('\\')) return false;
  const extensions = extensionsOnPath(env);
  return pathDirs(env).some((dir) => extensions.some((ext) => isFile(path.join(dir, name + ext))));
}

const fileKey = (name) => (isWindows ? name.toLowerCase() : name);

// The same as isOnPath for all first words of a selection, but read asynchronously and folder by folder: isOnPath
// needs more than 10 ms per word on Windows. Resolves to the function to pass to launchPlan.
async function findExecutables(selection, env = process.env) {
  const words = new Set(linesOf(selection).map((line) => tokenize(line)[0]));
  const names = [...words].filter((word) => !word.includes('/') && !word.includes('\\'));
  const extensions = extensionsOnPath(env);
  const keysOf = (name) => extensions.map((ext) => fileKey(name + ext));
  const wanted = new Set(names.flatMap(keysOf));
  const found = new Set();

  async function lookIn(dir) {
    const files = await fs.promises.readdir(dir).catch(() => []);
    for (const file of files) {
      const key = fileKey(file);
      if (wanted.has(key) && !found.has(key) && (await isFileAsync(path.join(dir, file)))) found.add(key);
    }
  }

  async function lookAt(file) {
    if (await isFileAsync(file)) found.add(file);
  }

  await Promise.all([...pathDirs(env).map(lookIn), ...[...words].filter((word) => path.isAbsolute(word)).map(lookAt)]);
  return (word) => found.has(word) || keysOf(word).some((key) => found.has(key));
}

const isClaude = (word) => /^claude(\.exe)?$/i.test(path.basename(word));
const isCd = (word) => cdCommands.has(word.toLowerCase());

// Selections mix prose with commands; a line counts as a command only if its first word is something the shell can run.
function isCommandLine(line, isExecutable) {
  const [first] = tokenize(line);
  return isCd(first) || isClaude(first) || pwshCmdlet.test(first) || isExecutable(first);
}

function cdTarget(args, homeDir) {
  const target = args.filter((arg) => !arg.startsWith('-') && arg.toLowerCase() !== '/d').at(-1);
  return target?.replace(/^~(?=$|[\\/])/, () => homeDir);
}

function splitName(args) {
  const index = args.findIndex((arg) => nameOptions.has(arg));
  if (index === -1 || index === args.length - 1) return { name: null, args };
  return { name: args[index + 1], args: args.filter((_arg, i) => i !== index && i !== index + 1) };
}

function linesOf(selection) {
  return selection
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function launchPlan(
  selection,
  startCwd,
  { homeDir = os.homedir(), env = process.env, isExecutable = (word) => isOnPath(word, env) } = {},
) {
  const commands = linesOf(selection).filter((line) => isCommandLine(line, isExecutable));
  const claudeIndex = commands.findLastIndex((line) => isClaude(tokenize(line)[0]));
  if (claudeIndex === -1) return null;
  const setup = commands.slice(0, claudeIndex);
  let cwd = startCwd;
  for (const line of setup) {
    const [command, ...args] = tokenize(line);
    const target = isCd(command) && cdTarget(args, homeDir);
    if (target) cwd = path.resolve(cwd, target);
  }
  const { name, args } = splitName(tokenize(commands[claudeIndex]).slice(1));
  const needsSetup = setup.some((line) => !isCd(tokenize(line)[0]));
  return { cwd, name, claudeArgs: args, setup: needsSetup ? setup : [], claudeLine: commands[claudeIndex] };
}

function setupShell(commands, env = process.env) {
  if (!isWindows) return ['sh', ['-c', ['set -e', ...commands].join('\n')]];
  // $? is false after a failing native command in both Windows PowerShell and pwsh, so this stops at the first failure.
  const script = commands.map((command) => `${command}\nif (-not $?) { exit 1 }`).join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const shell = isOnPath('pwsh', env) ? 'pwsh.exe' : 'powershell.exe';
  return [shell, ['-NoProfile', '-NoLogo', '-EncodedCommand', encoded]];
}

module.exports = { launchPlan, findExecutables, setupShell };
