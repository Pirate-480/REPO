@echo off
setlocal
set "SkyPath_PROFILE=global"
set "SkyPath_SEARCH_MODE=tile_native"
set "SkyPath_ASTAR_EPSILON=1.3"
set "SkyPath_MACRO_MODE=active"
set "SkyPath_MACRO_PROFILE_ARTIFACT=%~dp0artifacts\turkey_macro_profiles_10km_v1.json"
cd /d "%~dp0suru_cc-proto-1.1.0\kinematik"
py -3.14 -m uvicorn main:app --host 127.0.0.1 --port 8000
pause
