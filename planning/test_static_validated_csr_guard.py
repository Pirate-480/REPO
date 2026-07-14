from __future__ import annotations

import sqlite3
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

from global_corridor_loader import _require_validated_csr_store


def _make_store(path: Path, validated: bool, csr_validated: bool) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT)")
        conn.executemany(
            "INSERT INTO metadata(key, value) VALUES (?, ?)",
            [
                ("validated_static", "true" if validated else "false"),
                ("csr_static_validated", "true" if csr_validated else "false"),
            ],
        )


def main() -> None:
    config = SimpleNamespace(global_require_static_validated_csr=True)
    # SQLite can retain a read handle briefly on Windows; an ignored cleanup
    # error is preferable to making this behavioral regression test flaky.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir:
        unsafe = Path(temp_dir) / "unsafe.sqlite"
        _make_store(unsafe, validated=True, csr_validated=False)
        try:
            _require_validated_csr_store(unsafe, config)
        except RuntimeError:
            pass
        else:
            raise AssertionError("legacy CSR store should be rejected in production safety mode")

        safe = Path(temp_dir) / "safe.sqlite"
        _make_store(safe, validated=True, csr_validated=True)
        _require_validated_csr_store(safe, config)
        # Windows may retain SQLite's last file handle for a short moment.
        time.sleep(0.05)

    print("PASS: validated CSR production guard")


if __name__ == "__main__":
    main()
