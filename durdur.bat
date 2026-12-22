@echo off
chcp 65001 >nul
echo Ortak Izle sunucusu kapatiliyor...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3080 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess); if ($p.Name -eq 'node.exe') { taskkill /PID $p.ParentProcessId /T /F } }" >nul 2>&1
echo Tamamlandi.
pause
