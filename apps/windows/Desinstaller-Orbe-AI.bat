@echo off
setlocal
title Desinstallation d'Orbe AI
powershell -NoProfile -ExecutionPolicy Bypass -Command "foreach ($p in @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Orbe AI.lnk'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Orbe AI.lnk'))) { if ($p -and (Test-Path $p)) { Remove-Item -Force $p } }"
rmdir /S /Q "%LOCALAPPDATA%\OrbeAI" 2>nul
echo Orbe AI a ete desinstalle.
pause
