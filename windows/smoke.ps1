# Run only on a disposable Windows runner. Keep test state outside the package.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use the Windows desktop workflow.' }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$work = Join-Path $env:RUNNER_TEMP 'CollabCode test'
$env:CC_HOME = Join-Path $work 'test profile'
$env:CC_ACCOUNTS_URL = 'http://127.0.0.1:47999'
$origin = 'http://127.0.0.1:47831'
$folder = Join-Path $work 'CollabCode-Windows'
$exe = Join-Path $folder 'CollabCode.exe'
New-Item -ItemType Directory -Force $work | Out-Null
tar.exe -xf "release/$version/CollabCode-$version-Windows-x64.zip" -C $work
if ($LASTEXITCODE -ne 0) { throw 'Extraction failed' }
if (!(Test-Path "$folder\runtimes\win-x64\native\WebView2Loader.dll")) { throw 'Loader missing' }
$runtime = Get-ChildItem -Path 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients','HKCU:\Software\Microsoft\EdgeUpdate\Clients' -ErrorAction SilentlyContinue |
  Get-ItemProperty | Where-Object { $_.name -like '*WebView2*' }
if (!$runtime) {
  $installer = Join-Path $work 'WebView2Setup.exe'
  Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $installer
  $signature = Get-AuthenticodeSignature $installer
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation,') { throw 'Unknown Microsoft installer' }
  $setup = Start-Process $installer -ArgumentList '/silent /install' -Wait -PassThru
  Write-Host "WebView2 installer exited $($setup.ExitCode)"
}
function Wait-ForDesktop {
  for ($n=0; $n -lt 90; $n++) {
    Start-Sleep -Milliseconds 500
    $apps = @(Get-Process CollabCode -ErrorAction SilentlyContinue)
    if ($apps.Count -eq 1 -and $apps[0].MainWindowTitle -eq 'CollabCode') {
      if ((Invoke-RestMethod "$origin/version.json").version -ne $version) { throw 'Version mismatch' }
      if ((Invoke-WebRequest $origin).Content -notlike '*own window*') { throw 'Legacy tab reconnected' }
      $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($apps[0].Id)")
      if (@($children | Where-Object Name -eq 'node.exe').Count -ne 1) { throw 'Expected one service' }
      if ($children.Name -contains 'cmd.exe') { throw 'Unexpected command window' }
      return $apps[0]
    }
  }
  Get-Process CollabCode -ErrorAction SilentlyContinue | Select-Object Id, MainWindowTitle | Out-Host
  throw 'WebView2 did not report a ready workspace'
}
function Close-Desktop($app) {
  if (!$app.CloseMainWindow() -or !$app.WaitForExit(15000)) { throw 'Desktop did not close' }
  if ($app.ExitCode -ne 0) { throw 'Desktop did not shut down cleanly' }
  if (Get-NetTCPConnection -LocalPort 47831 -State Listen -ErrorAction SilentlyContinue) { throw 'Orphaned project service' }
}
Start-Process $exe
$first = Wait-ForDesktop
Write-Host 'The standalone workspace opened.'
$second = Start-Process $exe -PassThru
if (!$second.WaitForExit(5000) -or $second.ExitCode -ne 0) { throw 'Duplicate launch failed' }
if ((Wait-ForDesktop).Id -ne $first.Id) { throw 'Desktop was replaced' }
Close-Desktop $first
Write-Host 'Duplicate launch and clean shutdown passed.'
$legacy = Start-Process "$folder\node.exe" -WorkingDirectory $folder -ArgumentList 'server.cjs --updated' -PassThru
if (!$legacy.WaitForExit(10000) -or $legacy.ExitCode -ne 0) { throw 'Legacy updater handoff failed' }
$reopened = Wait-ForDesktop
Close-Desktop $reopened
Write-Host 'Legacy updater handoff passed.'
if ($env:CHECK_UPGRADE -eq 'true') {
  node windows/upgrade.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Update failed' }
  $updated = Wait-ForDesktop
  Close-Desktop $updated
  Write-Host 'Desktop restarted after the signed update.'
}
