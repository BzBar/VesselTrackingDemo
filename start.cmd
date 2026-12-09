@echo off
rem Double-click to start Vessel Tracking (no Docker). See docs\windows-local.md.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\start.ps1"
if errorlevel 1 pause
