@echo off
chcp 65001 >nul
title Ortak Izle Sunucusu
cd /d "%~dp0"

echo Ortak Izle sunucusu baslatiliyor...
start "Ortak Izle Server" /MIN cmd /k "node server.js"

sc query Cloudflared | find /I "RUNNING" >nul
if errorlevel 1 net start Cloudflared >nul 2>&1

timeout /t 3 /nobreak >nul
echo.
echo Hazir!
echo - Kalici link : https://ortakizle.yasinemreturhan.com
echo - Bu PC       : http://localhost:3080
echo.
start "" "https://ortakizle.yasinemreturhan.com"
pause
