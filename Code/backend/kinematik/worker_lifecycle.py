"""Planning-worker lifecycle guards.

`ProcessPoolExecutor` owns its workers during a graceful FastAPI shutdown, but
Windows spawn workers can otherwise survive a force-killed/crashed parent.  A
worker retains the full native planning stack and its caches, so an orphan is
not harmless.  The initializer below starts one daemon watcher in every worker
and exits that worker as soon as the parent process disappears.
"""

from __future__ import annotations

import os
import threading
import time

# NOTE: deliberately does NOT `from config import get_backend_config` here.
# This module is installed as a ProcessPoolExecutor `initializer` (see
# main.py's start_simulation()) and its function is invoked at the very
# start of a freshly spawned worker process, before mission_tasks.py's own
# `import gzip` (which must run first — see mission_tasks.py's header
# comment) or uav_adapter.py's sys.path.insert(0, UAV_ROOT) (which is what
# actually puts Code/backend, where config.py lives, on that fresh worker's
# sys.path) have had a chance to run. Importing config.py here would either
# ModuleNotFoundError (Code/backend isn't on sys.path yet in that process)
# or, if worked around, risk re-triggering the exact
# `Code/backend/compression/` vs stdlib `compression` shadowing bug that
# comment describes. The env var name/default below still matches
# config.py's PlanningPoolConfig.worker_parent_poll_seconds (see that
# field's docstring) so both places agree; it's just read directly instead
# of through the shared BackendConfig object.
PARENT_POLL_SECONDS = float(os.environ.get("PLANNING_WORKER_PARENT_POLL_SECONDS", "0.5"))


def install_parent_death_watch(parent_pid: int) -> None:
    """Install one daemon watcher for the process-pool worker."""
    if parent_pid <= 0 or parent_pid == os.getpid():
        raise ValueError("parent_pid must identify a different live process")
    watcher = threading.Thread(
        target=_wait_for_parent_exit,
        args=(parent_pid,),
        name="planning-parent-watch",
        daemon=True,
    )
    watcher.start()


def _wait_for_parent_exit(parent_pid: int) -> None:
    if os.name == "nt":
        _wait_for_windows_parent(parent_pid)
    else:
        _poll_posix_parent(parent_pid)


def _wait_for_windows_parent(parent_pid: int) -> None:
    import ctypes
    from ctypes import wintypes

    synchronize = 0x00100000
    infinite = 0xFFFFFFFF
    wait_object_0 = 0x00000000
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL

    handle = kernel32.OpenProcess(synchronize, False, parent_pid)
    if not handle:
        os._exit(0)
    try:
        if kernel32.WaitForSingleObject(handle, infinite) == wait_object_0:
            os._exit(0)
    finally:
        kernel32.CloseHandle(handle)


def _poll_posix_parent(parent_pid: int) -> None:
    while os.getppid() == parent_pid and _process_exists(parent_pid):
        time.sleep(PARENT_POLL_SECONDS)
    os._exit(0)


def _process_exists(process_id: int) -> bool:
    try:
        os.kill(process_id, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True
