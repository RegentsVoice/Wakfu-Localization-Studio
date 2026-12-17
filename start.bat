@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules (
  echo Установка зависимостей...
  call npm install
  if errorlevel 1 pause & exit /b 1
)
start "Wakfu Localization Studio" http://localhost:3000
call npm start
pause
