@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   Net Value Watch - LAN mode
echo   Keep this window open while using the app.
echo   Open the "Network:" URL below in iPhone Safari
echo   (iPhone and this PC must use the same Wi-Fi).
echo ============================================
call npm run dev:lan
pause
