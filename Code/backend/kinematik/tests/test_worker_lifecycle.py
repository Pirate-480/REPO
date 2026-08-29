import os
from pathlib import Path
import signal
import subprocess
import sys
import time

import pytest

import worker_lifecycle


def _pid_exists(process_id: int) -> bool:
    if os.name != "nt":
        return worker_lifecycle._process_exists(process_id)
    import ctypes
    from ctypes import wintypes

    query_limited_information = 0x1000
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    handle = kernel32.OpenProcess(query_limited_information, False, process_id)
    if not handle:
        return False
    kernel32.CloseHandle(handle)
    return True


def test_parent_watch_rejects_invalid_parent_ids():
    with pytest.raises(ValueError):
        worker_lifecycle.install_parent_death_watch(0)
    with pytest.raises(ValueError):
        worker_lifecycle.install_parent_death_watch(os.getpid())


@pytest.mark.skipif(os.name != "nt", reason="Windows spawn-parent handle behavior")
def test_spawn_worker_exits_after_abnormal_parent_death():
    kinematik_root = Path(__file__).resolve().parent.parent
    script = """
import os
import time
from concurrent.futures import ProcessPoolExecutor
from worker_lifecycle import install_parent_death_watch

if __name__ == "__main__":
    pool = ProcessPoolExecutor(
        max_workers=1,
        initializer=install_parent_death_watch,
        initargs=(os.getpid(),),
    )
    print(pool.submit(os.getpid).result(timeout=30), flush=True)
    time.sleep(60)
"""
    parent = subprocess.Popen(
        [sys.executable, "-c", script],
        cwd=kinematik_root,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    worker_pid = None
    try:
        worker_pid = int(parent.stdout.readline().strip())
        assert _pid_exists(worker_pid)
        parent.kill()
        parent.wait(timeout=10)
        deadline = time.monotonic() + 10
        while _pid_exists(worker_pid) and time.monotonic() < deadline:
            time.sleep(0.1)
        assert not _pid_exists(worker_pid)
    finally:
        if parent.poll() is None:
            parent.kill()
        if worker_pid is not None and _pid_exists(worker_pid):
            os.kill(worker_pid, signal.SIGTERM)
