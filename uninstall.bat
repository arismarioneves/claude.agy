@echo off
rem claude.agy - remove %USERPROFILE%\.claude.agy e o plugin do Antigravity (login do Claude e mantido).
rem Uso: uninstall.bat [--no-pause] [--yes]
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title claude.agy - desinstalador
set RC=0
where node >nul 2>nul || (echo [ERRO] Node.js nao encontrado. & set RC=1)
if %RC%==0 (node scripts\install.mjs --uninstall %* || set RC=1)
echo %* | find /i "--no-pause" >nul || pause
exit /b %RC%
