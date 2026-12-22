@echo off
chcp 65001 >nul
echo Jellyfin, Ortak Izle ve Cloudflare Tuneli kapatiliyor...
taskkill /IM jellyfin.exe /F >nul 2>&1
taskkill /IM cloudflared.exe /F >nul 2>&1
wmic process where "name='node.exe' and CommandLine like '%%ortakizle%%'" call terminate >nul 2>&1
echo Tamamlandi.
pause
