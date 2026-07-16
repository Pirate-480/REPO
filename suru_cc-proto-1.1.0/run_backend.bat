@echo off
rem RouteCore planlayicili GCS backend'i (FastAPI, port 8000)
rem uvicorn/fastapi Python 3.14'te kurulu oldugu icin "py -3.14" kullanilir.
rem ROUTE_CORE_STORE: v2 formatli, on-inshali (840 karo) store — verilmezse backend
rem ESKI route_core_turkey_lazy.db'ye (v1, eski 4500m katmanlar) duser, yeni configle celisir.
set "ROUTE_CORE_STORE=%~dp0..\route_core_turkey_v2.db"
cd /d "%~dp0kinematik"
py -3.14 -m uvicorn main:app --host 127.0.0.1 --port 8000
pause
