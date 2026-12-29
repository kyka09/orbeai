$url = "https://orbeai-pro.vercel.app/"
$profileDir = Join-Path $env:LOCALAPPDATA "OrbeAI\Profile"
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

$pf86 = ${env:ProgramFiles(x86)}
$pf64 = $env:ProgramFiles
$localApp = $env:LOCALAPPDATA

$candidates = @(
  $(if ($pf86) { Join-Path $pf86 "Microsoft\Edge\Application\msedge.exe" }),
  $(if ($pf64) { Join-Path $pf64 "Microsoft\Edge\Application\msedge.exe" }),
  $(if ($pf64) { Join-Path $pf64 "Google\Chrome\Application\chrome.exe" }),
  $(if ($pf86) { Join-Path $pf86 "Google\Chrome\Application\chrome.exe" }),
  $(if ($localApp) { Join-Path $localApp "Google\Chrome\Application\chrome.exe" }),
  $(if ($pf64) { Join-Path $pf64 "BraveSoftware\Brave-Browser\Application\brave.exe" })
) | Where-Object { $_ -and (Test-Path $_) }

$browser = $candidates | Select-Object -First 1
if ($browser) {
  Start-Process -FilePath $browser -ArgumentList "--app=$url", "--user-data-dir=`"$profileDir`"", "--window-size=1280,820"
} else {
  Start-Process $url
}
