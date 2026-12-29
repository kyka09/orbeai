@echo off
setlocal
title Installation d'Orbe AI pour Windows
echo.
echo  =========================================
echo    Installation d'Orbe AI (Windows 10/11)
echo  =========================================
echo.
set "INSTALL_DIR=%LOCALAPPDATA%\OrbeAI"
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
copy /Y "%~dp0OrbeAI.ico" "%INSTALL_DIR%\OrbeAI.ico" >nul
copy /Y "%~dp0Launch-Orbe.ps1" "%INSTALL_DIR%\Launch-Orbe.ps1" >nul
copy /Y "%~dp0Desinstaller-Orbe-AI.bat" "%INSTALL_DIR%\Desinstaller-Orbe-AI.bat" >nul

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $dir = $env:INSTALL_DIR; $ico = Join-Path $dir 'OrbeAI.ico'; $ps1 = Join-Path $dir 'Launch-Orbe.ps1'; $q = [char]34; foreach ($dest in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))) { if ($dest -and (Test-Path $dest)) { $sc = $ws.CreateShortcut((Join-Path $dest 'Orbe AI.lnk')); $sc.TargetPath = 'powershell.exe'; $sc.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ' + $q + $ps1 + $q; $sc.WorkingDirectory = $dir; $sc.IconLocation = $ico; $sc.Description = 'Orbe AI - Assistant IA natif'; $sc.Save(); } }"

if errorlevel 1 (
  echo  [ERREUR] Impossible de creer les raccourcis Windows.
  pause
  exit /b 1
)

echo  [OK] Orbe AI installe sur le Bureau et dans le Menu Demarrer !
echo  Lancement d'Orbe AI...
powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%INSTALL_DIR%\Launch-Orbe.ps1"
timeout /t 2 >nul
exit /b 0
