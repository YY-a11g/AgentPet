@echo off
chcp 65001 >nul
title AgentPet Dev Mode

cd /d "%~dp0\.."

where node >nul 2>&1 || (
    echo [ERROR] Node.js not found.
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo Installing dependencies...
    call npm install
)

set ELECTRON_RUN_AS_NODE=

echo.
echo   AgentPet - Development Mode
echo   TypeScript watch + Electron
echo   Press Ctrl+C to stop.
echo.

start "" /B node_modules\.bin\tsc.cmd --watch
timeout /t 3 /nobreak >nul
start "" /B node_modules\electron\dist\electron.exe .
