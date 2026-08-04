$ErrorActionPreference = 'Stop'

$backendRoot = $PSScriptRoot
$env:UAV_ROOT = $backendRoot
$env:UAV_STORE = Join-Path $backendRoot 'skypath_turkey_canonical_v2.db'
$env:UAV_PROFILE = 'turkey'
$env:SkyPath_SEARCH_MODE = 'tile_native'
$env:SkyPath_ASTAR_EPSILON = '1.3'

& (Join-Path $PSScriptRoot '.venv\Scripts\python.exe') -m uvicorn main:app --app-dir (Join-Path $PSScriptRoot 'kinematik') --host 127.0.0.1 --port 8000