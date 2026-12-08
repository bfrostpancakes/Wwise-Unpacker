@echo off
title Wwise Audio Studio
cd /d "%~dp0ui"
if not exist "node_modules" (
  echo Installing dependencies for first launch...
  call npm install
  node node_modules\electron\install.js
  node node_modules\esbuild\install.js
)
if not exist "dist\index.html" (
  echo Building Wwise Audio Studio UI...
  call npm run build
)
start "" npx electron .
