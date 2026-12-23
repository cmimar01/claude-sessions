# Adds a folder to the PATH of the user or removes it, see build/installer.nsh. Not done in NSIS: its strings end after
# 8,192 characters, and reading them loses the type of the value. The value is read and written as a whole here, without
# replacing the variables in it. Exit code: 0 if it was changed, 2 if there was nothing to do, 1 if it failed.
# Only the language and .NET, no cmdlets of modules: the variables of another PowerShell can keep those from loading.
param([string] $Action, [string] $Folder)
$ErrorActionPreference = 'Stop'

$MAX_LENGTH = 32767

function Test-SameFolder([string] $entry, [string] $folder) {
  $path = [Environment]::ExpandEnvironmentVariables($entry).Trim().Trim('"').TrimEnd('\')
  return [string]::Equals($path, $folder, 'OrdinalIgnoreCase')
}

function Add-Entry([string] $value, [string] $folder) {
  foreach ($entry in $value.Split(';')) {
    if (Test-SameFolder $entry $folder) { return $value }
  }
  if ($value -eq '') { return $folder }
  # So that removing it leaves exactly what was there before.
  if ($value.EndsWith(';')) { return "$value$folder;" }
  return "$value;$folder"
}

# Only what Add-Entry has written. Entries in another form are those of the user.
function Remove-Entry([string] $value, [string] $folder) {
  $left = [Collections.Generic.List[string]]::new()
  foreach ($entry in $value.Split(';')) {
    if (-not [string]::Equals($entry, $folder, 'OrdinalIgnoreCase')) { $left.Add($entry) }
  }
  return [string]::Join(';', $left)
}

# `$key` is the key `Environment` of the user, or one of a test.
function Edit-UserPath($key, [string] $action, [string] $folder) {
  if ($folder -eq '' -or $folder.Contains(';')) { throw "Unusable folder: $folder" }
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }
  if ($kind -ne 'ExpandString' -and $kind -ne 'String') { throw "Unusable type: $kind" }

  $value = [string] $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  if ($action -eq 'add') { $changed = Add-Entry $value $folder }
  elseif ($action -eq 'remove') { $changed = Remove-Entry $value $folder }
  else { throw "Unknown action: $action" }

  if ([string]::Equals($changed, $value)) { return 'unchanged' }
  if ($changed.Length -gt $MAX_LENGTH) { throw 'PATH would be too long' }
  if ($changed -eq '') { $key.DeleteValue('Path') }
  else { $key.SetValue('Path', $changed, $kind) }
  return 'changed'
}

# `$root` is the registry of the user, or that of a test. Returns the exit code.
function Edit-Environment($root, [string] $action, [string] $folder) {
  $key = $null
  try {
    $key = $root.OpenSubKey('Environment', $true)
    if ($null -eq $key) { throw 'No key for the environment' }
    if ((Edit-UserPath $key $action $folder) -eq 'changed') { return 0 }
    return 2
  } catch {
    [Console]::Error.WriteLine([string] $_)
    return 1
  } finally {
    if ($null -ne $key) { $key.Dispose() }
  }
}

# Without an action the functions are only loaded.
if ($Action) { exit (Edit-Environment ([Microsoft.Win32.Registry]::CurrentUser) $Action $Folder) }
