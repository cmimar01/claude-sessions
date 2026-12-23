const childProcess = require('child_process');
const { describeError } = require('./log');
const { powershellCommand } = require('./powershell');

// on: ES_CONTINUOUS | ES_SYSTEM_REQUIRED, off: ES_CONTINUOUS. The state belongs to the thread and ends with it.
const windowsScript = `
$ErrorActionPreference = 'Stop'
$import = '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
$power = Add-Type -Namespace ClaudeSessions -Name Power -PassThru -MemberDefinition $import
$flags = @{ on = [uint32]2147483649; off = [uint32]2147483648 }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  [void]$power::SetThreadExecutionState($flags[$line])
}
`;
const linuxCommand = [
  'systemd-inhibit',
  ['--what=idle', '--who=Claude Sessions', '--why=Claude arbeitet', '--mode=block', 'cat'],
];

// The helper ends when its input is closed, which the system does when the backend ends in whatever way.
function createStandby({ platform = process.platform, spawn = childProcess.spawn, log }) {
  const logFailure = (reason) => log(`Standby lässt sich nicht verhindern: ${reason}`);
  let helper = null;

  function start([file, args]) {
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    const forget = () => {
      if (helper === child) helper = null;
    };
    child.on('error', (error) => {
      logFailure(describeError(error));
      forget();
    });
    child.on('exit', (code) => {
      if (code) logFailure(`Exit-Code ${code}`);
      forget();
    });
    // The end of the helper is handled above. Without a free file handle there is no stdin at all.
    child.stdin?.on('error', () => {});
    return child;
  }

  // Compiling the call takes PowerShell a second, so its helper stays and is told the changes.
  function setActiveOnWindows(isActive) {
    if (isActive) helper ??= start(powershellCommand(windowsScript));
    helper?.stdin?.write(isActive ? 'on\n' : 'off\n');
  }

  function setActiveOnLinux(isActive) {
    if (isActive) {
      helper ??= start(linuxCommand);
    } else {
      helper?.stdin?.end();
      helper = null;
    }
  }

  return { setActive: platform === 'win32' ? setActiveOnWindows : setActiveOnLinux };
}

module.exports = { createStandby };
