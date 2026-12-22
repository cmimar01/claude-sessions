const fs = require('fs');
const os = require('os');
const { powershellCommand } = require('./powershell');
const { runFile } = require('./run-file');

const isWindows = process.platform === 'win32';
// Both ways to ask Windows for the start of a process round differently.
const START_TOLERANCE_MS = 2;
const LINUX_TICKS_PER_SECOND = 100;

// Command lines can hold secrets, so only those that are asked for leave PowerShell.
const listScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$asked = $env:CLAUDE_SESSIONS_PIDS -split ','
$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate, CommandLine
$found = foreach ($entry in $all) {
  if (-not $entry.CreationDate) { continue }
  @{
    pid = $entry.ProcessId
    parentPid = $entry.ParentProcessId
    startedAt = ([DateTimeOffset]$entry.CreationDate).ToUnixTimeMilliseconds()
    commandLine = if ($asked -contains $entry.ProcessId) { $entry.CommandLine } else { $null }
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

async function runPowershell(script, pids, timeout) {
  const env = { ...process.env, CLAUDE_SESSIONS_PIDS: pids.join() };
  const options = { env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
  return (await runFile(...powershellCommand(script), options)).stdout;
}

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

function readLinuxProcesses(askedPids) {
  const bootedAt = Date.now() - os.uptime() * 1000;
  return fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      const pid = Number(name);
      const stat = readLinuxStat(pid);
      if (!stat) return [];
      const startedAt = bootedAt + (stat.startTicks / LINUX_TICKS_PER_SECOND) * 1000;
      const commandLine = askedPids.includes(pid) ? readLinuxCommandLine(pid) : null;
      return [{ pid, ...stat, startedAt, commandLine }];
    });
}

function readLinuxCommandLine(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ') || null;
  } catch {
    return null;
  }
}

// Everything that runs, as { pid, parentPid, startedAt, commandLine }. The command line is null except for `askedPids`,
// and also there if it cannot be read.
async function readProcesses(askedPids, timeoutMs) {
  if (!isWindows) return readLinuxProcesses(askedPids);
  return JSON.parse(await runPowershell(listScript, askedPids, timeoutMs));
}

// Ends entries of `readProcesses`, but none whose number belongs to another process by now.
async function endProcesses(entries, timeoutMs) {
  if (isWindows) {
    await runPowershell(endScript, entries.map(({ pid, startedAt }) => `${pid}:${startedAt}`), timeoutMs);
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

// One of another user counts as gone: it cannot be one that this app has started.
function isAlive(pid) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return isWindows || readLinuxStat(pid) !== null;
}

module.exports = { endProcesses, isAlive, readProcesses };
