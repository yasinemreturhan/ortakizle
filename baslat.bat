@echo off
chcp 65001 >nul
title Ortak Izle + Jellyfin Baslatici

echo ==============================================================
echo   Jellyfin (D:\Jellyfin) + Ortak Izle Baslatiliyor
echo   Kalici Cloudflare Adresi: https://ortakizle.yasinemreturhan.com
echo ==============================================================

tasklist /FI "IMAGENAME eq jellyfin.exe" 2>nul | find /I "jellyfin.exe" >nul
if errorlevel 1 (
    echo [1/3] Jellyfin baslatiliyor (http://localhost:8096)...
    start "Jellyfin Server" /MIN "D:\Jellyfin\server\jellyfin.exe" --datadir "D:\Jellyfin\data" --configdir "D:\Jellyfin\config" --cachedir "D:\Jellyfin\cache" --logdir "D:\Jellyfin\log" --webdir "D:\Jellyfin\server\jellyfin-web" --ffmpeg "D:\Jellyfin\server\ffmpeg.exe"
) else (
    echo [1/3] Jellyfin zaten calisiyor.
)

echo [2/3] Ortak Izle sunucusu baslatiliyor (http://localhost:3080)...
start "Ortak Izle Server" /MIN cmd /k "cd /d C:\Users\hatic\.mux\state\projects\github.com\yasinemreturhan\ortakizle && node server.js"

echo [3/3] Cloudflared Windows servisi kontrol ediliyor...
sc query Cloudflared | find /I "RUNNING" >nul
if errorlevel 1 (
    net start Cloudflared >nul 2>&1
)

timeout /t 2 /nobreak >nul
echo.
echo Hazir!
echo - Kalici Cloudflare Linki : https://ortakizle.yasinemreturhan.com
echo - Yerel Adres             : http://localhost:3080
echo - Jellyfin Paneli         : http://localhost:8096
echo.
start "" "https://ortakizle.yasinemreturhan.com"
pause
