@echo off
REM Dex installer wrapper (Windows CMD)
REM Usage:
REM   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://framework.dexx.systems/install.ps1 | iex"

if "%DEX_SITE_URL%"=="" set "DEX_SITE_URL=https://framework.dexx.systems"
set "URL=%DEX_SITE_URL%/install.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm %URL% | iex"
