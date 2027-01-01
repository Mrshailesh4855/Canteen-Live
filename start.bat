@echo off
title CanteenLive - Real-Time Canteen Order System
cd /d "%~dp0"
set NODE_ENV=production
echo.
echo  Starting CanteenLive (production)...
echo  Open in browser: http://localhost:3000
echo  First run: complete the one-time setup to create your staff PIN.
echo.
start "" http://localhost:3000
node server.js
pause
