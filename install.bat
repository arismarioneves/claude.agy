@echo off
rem claude.agy - instala ou atualiza o Claude Code no Antigravity (rode de novo para atualizar).
rem Uso: install.bat [--no-pause] [--yes]
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title claude.agy - instalador
set RC=0

where node >nul 2>nul || (echo [ERRO] Node.js nao encontrado. Instale o Node.js LTS ^(https://nodejs.org^) e rode de novo. & set RC=1)
if %RC%==0 (node -e "process.exit(+process.versions.node.split('.')[0]>=20?0:1)" || (echo [ERRO] Node.js 20 ou superior necessario. & set RC=1))

if %RC%==0 (echo == Preparando build & call npm install --no-audit --no-fund --loglevel=error || set RC=1)
if %RC%==0 (call npm run build --silent || set RC=1)
if %RC%==0 (node scripts\install.mjs %* || set RC=1)

if not %RC%==0 echo. & echo Instalacao falhou ^(codigo %RC%^).
echo %* | find /i "--no-pause" >nul || pause
exit /b %RC%
