@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist node_modules (
    echo Installing dependencies...
    call npm install
    if errorlevel 1 (
        echo Dependency installation failed!
        pause
        exit /b 1
    )
)

echo Starting Wakfu Localization Studio...
start "" "http://localhost:3000"
call npm start

echo.
echo Server stopped.
pause
