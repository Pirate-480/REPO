@echo off
rem GCS frontend'i (Vite dev server, http://localhost:5173)
rem Node.js portable masaustunde — PATH'e gecici eklenir.
set "PATH=C:\Users\PC_9843\Desktop\node-v24.18.0-win-x64;%PATH%"
cd /d "%~dp0"
npm run dev
pause
