@echo off
REM Dex installer wrapper (Windows CMD)
REM Usage:
REM   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://framework.dexx.systems/install.ps1 | iex"

set "URL=https://framework.dexx.systems/install.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm %URL% | iex"
