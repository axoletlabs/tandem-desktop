# Exercise the published executables and the live feed on a disposable Windows
# runner. UI Automation clicks the same Settings controls as a desktop user.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use the Windows upgrade check workflow.' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$from = $env:FROM_VERSION
if ($from -notmatch '^\d+\.\d+\.\d+$' -or $env:FROM_HASH -notmatch '^[0-9a-f]{64}$') {
  throw 'Expected a stable version and the SHA256 of the verified installer.'
}
$base = 'https://tandem.axolet.com/desktop'
$latest = (Invoke-RestMethod "$base/latest.json").version
if ([version]$latest -le [version]$from) { throw 'A newer published version is required.' }
$setup = Join-Path $env:RUNNER_TEMP 'previous.exe'
Invoke-WebRequest "$base/Tandem_${from}_x64-setup.exe" -OutFile $setup -UseBasicParsing
if ((Get-FileHash $setup).Hash -ne $env:FROM_HASH) { throw 'Installer digest mismatch.' }
$installer = Start-Process $setup -ArgumentList '/S' -Wait -PassThru
if ($installer.ExitCode) { throw 'Previous installer failed.' }
$exe = Join-Path $env:LOCALAPPDATA 'Tandem\tandem-desktop.exe'

function Assert-Version($expected) {
  $actual = (Get-Item $exe).VersionInfo.ProductVersion
  if ($actual -notin @($expected, "$expected.0")) { throw "Expected $expected, found $actual" }
  Write-Host "Installed per-user version $actual"
}

function Wait-Tandem($oldId) {
  for ($i=0; $i -lt 120; $i++) {
    $app = Get-Process -Name tandem-desktop -ErrorAction SilentlyContinue |
      Where-Object { $_.Id -ne $oldId -and $_.MainWindowHandle -ne 0 -and $_.Path -eq $exe } |
      Select-Object -First 1
    if ($app) { return $app }
    Start-Sleep -Milliseconds 500
  }
  throw 'Tandem did not show a new window.'
}

function Invoke-TandemControl($app, $name) {
  $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsInvokePatternAvailableProperty, $true)
  for ($i=0; $i -lt 120; $i++) {
    $window = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    $found = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)
    foreach ($item in $found) {
      $pattern = $null
      if ($item.Current.Name -like "$name*" -and $item.Current.IsEnabled -and $item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        Write-Host "Invoking $name"
        $pattern.Invoke()
        return
      }
    }
    Start-Sleep -Milliseconds 500
  }
  $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { $_.Current.Name } | Where-Object { $_ -match 'update|Tandem|Version|Settings' } | Select-Object -Unique
  throw "Missing $name"
}

Assert-Version $from
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
$env:TANDEM_TIMINGS = '1'
Start-Process $exe
$first = Wait-Tandem 0
try {
  Invoke-TandemControl $first 'Settings'
  Invoke-TandemControl $first 'Updates'
  Invoke-TandemControl $first 'Restart to update'
  if (!$first.WaitForExit(30000)) { throw 'The first process did not exit.' }
  $restarted = Wait-Tandem $first.Id
  Assert-Version $latest
  Invoke-TandemControl $restarted 'Settings'
  Write-Host "Verified restart with a new process running $latest"
} finally {
  $log = Join-Path $env:TEMP "tandem-timings-$($first.Id).log"
  if (Test-Path $log) { Get-Content $log | Where-Object { $_ -match 'telemetry-|discover$' } }
  Get-Process -Name tandem-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
}
