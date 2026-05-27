@echo off
chcp 65001 >nul
title AgentPet Launcher

echo.
echo   ╔══════════════════════════════════════╗
echo   ║       AgentPet - 桌宠智能体          ║
echo   ║   Multi-modal Desktop Pet Agent     ║
echo   ╚══════════════════════════════════════╝
echo.

cd /d "%~dp0\.."

:: Check Node.js
where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Node.js not found. Please install Node.js 18+ first.
    echo          https://nodejs.org/
    pause
    exit /b 1
)

:: Display versions
for /f "tokens=*" %%v in ('node --version') do echo   Node.js : %%v
for /f "tokens=*" %%v in ('npm --version') do echo   npm     : %%v
echo.

:: Install dependencies if needed
if not exist "node_modules\" (
    echo [1/3] Installing dependencies...
    call npm install
    if %ERRORLEVEL% NEQ 0 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
) else (
    echo [1/3] Dependencies already installed.
)

:: Build TypeScript
echo [2/3] Building TypeScript...
call npm run build
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Build failed. Check TypeScript errors above.
    pause
    exit /b 1
)

:: Clear ELECTRON_RUN_AS_NODE to ensure full Electron mode
set ELECTRON_RUN_AS_NODE=

:: Launch
echo [3/3] Launching AgentPet...
echo.
echo   Right-click the tray icon to create pets.
echo   Double-click a pet to chat.
echo   Close this window to stop all pets.
echo.

start "" /B node_modules\electron\dist\electron.exe .

:: Keep window open briefly so user can read instructions
timeout /t 2 >nul
exit /b 0
