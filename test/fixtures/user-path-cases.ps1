# Runs build/user-path.ps1 on a registry of its own: a file that only this process has open. It never becomes a part of
# the registry of the user. Reads the cases as JSON from the file in the first argument and writes what has become of
# them into the second.
param([string] $CasesFile, [string] $ResultsFile, [string] $HiveFile)
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot '..\..\build\user-path.ps1')

Add-Type -Namespace Test -Name Hive -MemberDefinition @'
[DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
public static extern int RegLoadAppKeyW(string file, out Microsoft.Win32.SafeHandles.SafeRegistryHandle key, int access, int options, int reserved);
'@

$handle = $null
$KEY_ALL_ACCESS = 0xF003F
$code = [Test.Hive]::RegLoadAppKeyW($HiveFile, [ref] $handle, $KEY_ALL_ACCESS, 0, 0)
if ($code -ne 0) { throw "RegLoadAppKey: $code" }
$hive = [Microsoft.Win32.RegistryKey]::FromHandle($handle)

$cases = [IO.File]::ReadAllText($CasesFile) | ConvertFrom-Json
$index = 0
$results = foreach ($case in $cases) {
  # Stands in for the registry of the user.
  $root = $hive.CreateSubKey("case$index")
  $key = $root.CreateSubKey('Environment')
  $index++
  if ($null -ne $case.value) {
    if ($case.kind -eq 'MultiString') { $key.SetValue($case.name, [string[]] $case.value, $case.kind) }
    else { $key.SetValue($case.name, $case.value, $case.kind) }
  }
  $key.SetValue('Other', 'stays', 'String')
  if ($case.isWithoutKey) { $root = $hive.CreateSubKey("without$index") }
  $answers = foreach ($action in $case.actions) {
    if ($case.wantsExitCode) { Edit-Environment $root $action $case.folder }
    else { try { Edit-UserPath $key $action $case.folder } catch { 'refused' } }
  }
  $names = @($key.GetValueNames() | Where-Object { $_ -ne 'Other' })
  $left = if ($names.Count) { $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames') } else { $null }
  $kind = if ($names.Count) { [string] $key.GetValueKind('Path') } else { $null }
  [pscustomobject] @{
    answers = @($answers); names = $names; value = $left; kind = $kind; other = $key.GetValue('Other')
  }
  $key.Dispose()
  $root.Dispose()
}
$hive.Dispose()
[IO.File]::WriteAllText($ResultsFile, (ConvertTo-Json @($results) -Depth 5))
