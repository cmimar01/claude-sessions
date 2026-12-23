const fs = require('fs');
const os = require('os');
const { powershellCommand } = require('./powershell');
const { runFile } = require('./run-file');

const isWindows = process.platform === 'win32';
// Both ways to ask Windows for the start of a process round differently.
const START_TOLERANCE_MS = 2;
const LINUX_TICKS_PER_SECOND = 100;
// What claude sets as its title. Many others set one too, such as npm.
const CLAUDE_TITLE = 'claude';

// Command lines can hold secrets, so only those that are asked for leave PowerShell, by PID or by a text in them.
const listScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$asked = $env:CLAUDE_SESSIONS_PIDS -split ','
$texts = @($env:CLAUDE_SESSIONS_TEXTS -split ',' | Where-Object { $_ })
$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate, CommandLine
$found = foreach ($entry in $all) {
  $line = $entry.CommandLine
  $isAsked = $asked -contains $entry.ProcessId
  foreach ($text in $texts) { if ($line -and $line.Contains($text)) { $isAsked = $true } }
  @{
    pid = $entry.ProcessId
    parentPid = $entry.ParentProcessId
    startedAt = if ($entry.CreationDate) { ([DateTimeOffset]$entry.CreationDate).ToUnixTimeMilliseconds() } else { $null }
    commandLine = if ($isAsked) { $line } else { $null }
  }
}
ConvertTo-Json -Compress @($found)
`;

// An open handle keeps Windows from giving the number to another program between the check and the end. Without the
// last line it would be a failure if a process has ended by itself.
const endScript = `
foreach ($entry in $env:CLAUDE_SESSIONS_PIDS -split ',') {
  $id, $startedAt = $entry -split ':'
  try {
    $process = [Diagnostics.Process]::GetProcessById([int]$id)
    [void]$process.Handle
    $difference = ([DateTimeOffset]$process.StartTime).ToUnixTimeMilliseconds() - [long]$startedAt
    if ([Math]::Abs($difference) -le ${START_TOLERANCE_MS}) { $process.Kill() }
  } catch { }
}
exit 0
`;

async function runPowershell(script, timeout, pids, texts = []) {
  const env = { ...process.env, CLAUDE_SESSIONS_PIDS: pids.join(), CLAUDE_SESSIONS_TEXTS: texts.join() };
  const options = { env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
  return (await runFile(...powershellCommand(script), options)).stdout;
}

const bootedAt = () => Date.now() - os.uptime() * 1000;

// Null if the process has ended or is only left as an entry for its parent.
function readLinuxStat(pid) {
  let stat;
  try {
    stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return null;
  }
  // The name in the second field can itself hold blanks and brackets.
  const [state, parentPid, ...rest] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return state === 'Z' || state === 'X' ? null : { parentPid: Number(parentPid), startTicks: Number(rest[17]) };
}

function readLinuxProcesses(askedPids, texts) {
  const bootTime = bootedAt();
  return fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      const pid = Number(name);
      const stat = readLinuxStat(pid);
      if (!stat) return [];
      const startedAt = bootTime + (stat.startTicks / LINUX_TICKS_PER_SECOND) * 1000;
      const line = askedPids.includes(pid) || texts.length ? readLinuxCommandLine(pid) : null;
      const title = line === null ? null : erasedTitle(line);
      const isAsked = askedPids.includes(pid) || texts.some((text) => line?.includes(text));
      let commandLine = null;
      if (title === '' || title === CLAUDE_TITLE || (title !== null && isAsked)) commandLine = '';
      else if (isAsked) commandLine = line.replaceAll('\0', ' ');
      return [{ pid, ...stat, startedAt, commandLine }];
    });
}

function readLinuxCommandLine(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return null;
  }
}

// A process that sets its title writes it over its command line and fills the rest with zeros. Null if the command line
// is still there.
const erasedTitle = (line) => (line === '' ? '' : (line.match(/^([^\0]*)\0{2,}$/)?.[1] ?? null));

// Everything that runs, as { pid, parentPid, startedAt, commandLine }. The command line is null except for `askedPids`
// and those that contain one of the `texts`. What cannot be read is null too. On Linux it is empty if one of
// `askedPids` or a claude has erased it, the latter only with `texts`.
async function readProcesses(askedPids, timeoutMs, texts = []) {
  if (!isWindows) return readLinuxProcesses(askedPids, texts);
  return JSON.parse(await runPowershell(listScript, timeoutMs, askedPids, texts));
}

// Ends entries of `readProcesses`, but none whose number belongs to another process by now.
async function endProcesses(entries, timeoutMs) {
  if (isWindows) {
    await runPowershell(endScript, timeoutMs, entries.map(({ pid, startedAt }) => `${pid}:${startedAt}`));
    return;
  }
  entries.forEach(({ pid, startTicks }) => {
    if (startTicks === undefined || readLinuxStat(pid)?.startTicks !== startTicks) return;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It has ended in the meantime.
    }
  });
}

// Windows can refuse access to a process of the same user too, for example to one with administrator rights. On Linux
// that means another user, so it is none that this app has started.
function isAlive(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return isWindows && error.code === 'EPERM';
  }
  return isWindows || readLinuxStat(pid) !== null;
}

module.exports = { bootedAt, endProcesses, isAlive, readProcesses };
