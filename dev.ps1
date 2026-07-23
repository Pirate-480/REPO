<#
.SYNOPSIS
    Starts the kinematik backend and the frontend dev server (and,
    optionally, the MAVLink gateway) each in its own terminal window.

.DESCRIPTION
    Every service here is a long-running dev process with its own live log
    output, so each one gets its own visible PowerShell window rather than
    being backgrounded/hidden - close a window (or Ctrl+C inside it) to stop
    that one service without affecting the others.

    Backend  (Code/backend/kinematik): FastAPI mission-planning/simulation
             service. No .env needed - main.py defaults UAV_STORE to the
             repo-relative database/graph_db.db automatically.
    Frontend (Code/frontend): the Vite/React/Cesium app.
    Gateway  (Code/gateway, -Gateway only): bridges the frontend's real
             MAVLink command channel to a real vehicle/SITL. Needs its own
             .env (auto-created from .env.example on first run if missing).
    FakeVehicle (Code/gateway/fake_vehicle.py, -FakeVehicle only): a real
             MAVLink v2 UDP peer standing in for hardware/SITL, for testing
             the gateway without either.

    Before each service starts, this script force-stops whatever process is
    already bound to that service's port (backend 8000, frontend 5173,
    gateway 8765/TCP + 14550/UDP) - a crashed window or a leftover process
    from a previous run otherwise fails the new one with a socket-in-use
    error (WinError 10013/10048) that gives no hint why.

.PARAMETER Gateway
    Also start the MAVLink gateway (ws://127.0.0.1:8765).

.PARAMETER FakeVehicle
    Also start a fake MAVLink vehicle for the gateway to talk to. Implies
    -Gateway.

.EXAMPLE
    .\dev.ps1
    Starts backend + frontend only (the default, mock telemetry engine).

.EXAMPLE
    .\dev.ps1 -Gateway -FakeVehicle
    Starts backend + frontend + gateway + a fake vehicle - set
    VITE_MAVLINK_COMMANDS_ENABLED=true in Code/frontend/.env.local to drive
    real MAVLink commands through it.

.NOTES
    If PowerShell blocks running this script (execution policy), invoke it
    with a per-call bypass instead of changing your system policy:
        powershell -ExecutionPolicy Bypass -File .\dev.ps1
#>
param(
    [switch]$Gateway,
    [switch]$FakeVehicle
)

$ErrorActionPreference = "Stop"
if ($FakeVehicle) { $Gateway = $true }

$root = $PSScriptRoot

function Start-DevWindow {
    param(
        [string]$Title,
        [string]$WorkingDirectory,
        [string]$Command
    )
    $inner = "`$host.ui.RawUI.WindowTitle = '$Title'; Set-Location -LiteralPath '$WorkingDirectory'; $Command"
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $inner) | Out-Null
}

# Kills whatever is already LISTENING on $Port before we start a service on
# it - a leftover process from a previous run (crashed window, a manual
# uvicorn/vite invocation, a debug session) otherwise fails the new one with
# a socket-in-use error (WinError 10013/10048) that gives no hint why.
#
# Uses taskkill /T (tree-kill), NOT Stop-Process -Force: the kinematik
# backend spawns a ProcessPoolExecutor worker pool as CHILD processes, and
# Stop-Process only terminates the single named PID - its children (the
# workers) survive as orphans (confirmed empirically: killing the main
# uvicorn PID via Stop-Process left two ~100-700MB python.exe workers
# running with no parent). taskkill /T correctly cascades to the whole
# process tree, so restarting the backend repeatedly during a dev session
# doesn't silently accumulate orphaned worker processes.
function Stop-ProcessOnPort {
    param([int]$Port)
    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    foreach ($ownerPid in ($conns | Select-Object -ExpandProperty OwningProcess -Unique)) {
        if ($ownerPid -eq $PID) { continue }
        try {
            $proc = Get-Process -Id $ownerPid -ErrorAction Stop
            Write-Host "  Port $Port is in use by $($proc.ProcessName) (PID $ownerPid) - stopping it (with its child processes)."
            taskkill /PID $ownerPid /F /T 2>&1 | Out-Null
        } catch {
            Write-Host "  Port $Port is in use by PID $ownerPid but it could not be stopped: $($_.Exception.Message)"
        }
    }
}

# UDP counterpart - the gateway's default GATEWAY_VEHICLES=udpin:127.0.0.1:14550
# binds a UDP socket, which a leftover gateway process (or a stray
# fake_vehicle.py test run) can hold onto the same way a TCP listener can.
function Stop-ProcessOnUdpPort {
    param([int]$Port)
    $conns = Get-NetUDPEndpoint -LocalPort $Port -ErrorAction SilentlyContinue
    foreach ($ownerPid in ($conns | Select-Object -ExpandProperty OwningProcess -Unique)) {
        if ($ownerPid -eq $PID) { continue }
        try {
            $proc = Get-Process -Id $ownerPid -ErrorAction Stop
            Write-Host "  UDP port $Port is in use by $($proc.ProcessName) (PID $ownerPid) - stopping it."
            Stop-Process -Id $ownerPid -Force -Confirm:$false -ErrorAction Stop
        } catch {
            Write-Host "  UDP port $Port is in use by PID $ownerPid but it could not be stopped: $($_.Exception.Message)"
        }
    }
}

# Preflight: fail fast with a clear fix rather than a confusing error in a
# spawned window the user has to go find.
$backendVenvPython = Join-Path $root "Code\backend\.venv\Scripts\python.exe"
if (-not (Test-Path $backendVenvPython)) {
    throw "Backend venv not found at $backendVenvPython`n  Fix: cd Code\backend; python -m venv .venv; .venv\Scripts\pip install -r kinematik\requirements.txt"
}

$frontendNodeModules = Join-Path $root "Code\frontend\node_modules"
if (-not (Test-Path $frontendNodeModules)) {
    throw "Frontend dependencies not installed.`n  Fix: cd Code\frontend; npm install"
}

if ($Gateway) {
    $gatewayVenvPython = Join-Path $root "Code\gateway\.venv\Scripts\python.exe"
    if (-not (Test-Path $gatewayVenvPython)) {
        throw "Gateway venv not found at $gatewayVenvPython`n  Fix: cd Code\gateway; python -m venv .venv; .venv\Scripts\pip install -r requirements-dev.txt"
    }
    $gatewayEnv = Join-Path $root "Code\gateway\.env"
    if (-not (Test-Path $gatewayEnv)) {
        Copy-Item (Join-Path $root "Code\gateway\.env.example") $gatewayEnv
        Write-Host "Created Code\gateway\.env from .env.example (defaults: ws://127.0.0.1:8765, udpin:127.0.0.1:14550)."
    }
}

Write-Host "Starting kinematik backend on http://127.0.0.1:8000 ..."
Stop-ProcessOnPort -Port 8000
Start-DevWindow -Title "kinematik backend" -WorkingDirectory (Join-Path $root "Code\backend\kinematik") `
    -Command "..\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8000"

Write-Host "Starting frontend dev server ..."
Stop-ProcessOnPort -Port 5173
Start-DevWindow -Title "frontend" -WorkingDirectory (Join-Path $root "Code\frontend") `
    -Command "npm run dev"

if ($Gateway) {
    Write-Host "Starting MAVLink gateway on ws://127.0.0.1:8765 ..."
    Stop-ProcessOnPort -Port 8765
    Stop-ProcessOnUdpPort -Port 14550
    Start-DevWindow -Title "mavlink gateway" -WorkingDirectory (Join-Path $root "Code\gateway") `
        -Command ".venv\Scripts\python.exe main.py"
}

if ($FakeVehicle) {
    Write-Host "Starting fake MAVLink vehicle ..."
    Start-DevWindow -Title "fake vehicle" -WorkingDirectory (Join-Path $root "Code\gateway") `
        -Command ".venv\Scripts\python.exe fake_vehicle.py"
}

Write-Host ""
Write-Host "All services started in separate windows - close a window (or Ctrl+C inside it) to stop that service."
Write-Host "  Backend:  http://127.0.0.1:8000/health"
Write-Host "  Frontend: http://localhost:5173"
if ($Gateway) { Write-Host "  Gateway:  http://127.0.0.1:8765/health" }
