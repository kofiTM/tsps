@echo off
cd /d "%~dp0"
title TSPS Server
call yarn start
echo.
echo Server stopped. Press any key to close.
pause >nul
