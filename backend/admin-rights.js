const path = require('path');
const { describeError } = require('./log');
const { runFile } = require('./run-file');

const TIMEOUT_MS = 5000;
const INLINE_MODE = 3;
const adminGroup = 'S-1-5-32-544';
const settingKey = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Sudo';
const policyKey = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Sudo';

const systemFile = (name) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);

async function outputOf(name, args) {
  return (await runFile(systemFile(name), args, { timeout: TIMEOUT_MS, windowsHide: true })).stdout;
}

// Null if the value is not there, which reg reports with the exit code 1.
async function sudoMode(key) {
  try {
    const found = (await outputOf('reg.exe', ['query', key, '/v', 'Enabled'])).match(/0x([0-9a-f]+)/i);
    return found && parseInt(found[1], 16);
  } catch (error) {
    if (error.code === 1) return null;
    throw error;
  }
}

const allowsInline = ({ setting, policy, groups }) =>
  setting === INLINE_MODE && (policy ?? INLINE_MODE) === INLINE_MODE && groups.includes(adminGroup);

// Whether sudo of Windows can start a program in the same terminal with administrator rights of this user. With those
// of another one, claude would not find its sign-in.
async function canRunAsAdmin({ log }) {
  if (process.platform !== 'win32') return false;
  try {
    const [setting, policy, groups] = await Promise.all([
      sudoMode(settingKey),
      sudoMode(policyKey),
      outputOf('whoami.exe', ['/groups', '/fo', 'csv', '/nh']),
    ]);
    return allowsInline({ setting, policy, groups });
  } catch (error) {
    log(`Administratorrechte nicht prüfbar, Sessions starten ohne: ${describeError(error)}`);
    return false;
  }
}

// The backend itself needs no administrator rights for that. Windows asks the user, depending on its settings.
const asAdmin = (file, args) => [systemFile('sudo.exe'), ['--inline', '--preserve-env', file, ...args]];

module.exports = { allowsInline, asAdmin, canRunAsAdmin };
