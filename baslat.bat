@echo off
chcp 65001 >nul
title Ortak Izle Sunucusu
cd /d "%~dp0"

echo Ortak Izle sunucusu baslatiliyor...
start "Ortak Izle Server" /MIN cmd /k "node server.js"

sc query Cloudflared | find /I "RUNNING" >nul
if errorlevel 1 net start Cloudflared >nul 2>&1

for /f "delims=" %%A in ('node -p "const c=require('./config.json'); c.publicUrl || 'http://localhost:' + (c.port || 3080)"') do set "ADRES=%%A"
timeout /t 3 /nobreak >nul
echo.
echo Hazir!
echo - Adres : %ADRES%
echo.
start "" "%ADRES%"
pause
