from __future__ import annotations

import argparse
import json
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from pyproj import Transformer

from migrate_to_csr import build_tile_csr, pack_csr, unpack_csr


def _metadata(conn: sqlite3.Connection, key: str, default=None):
    row = conn.execute("SELECT value FROM metadata WHERE key = ?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def _set_metadata(conn: sqlite3.Connection, **items) -> None:
    conn.executemany(
        "INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)",
        [(key, json.dumps(value)) for key, value in items.items()],
    )


def _transformer(conn: sqlite3.Connection) -> Transformer:
    west, south, east, north = conn.execute(
        "SELECT MIN(west), MIN(south), MAX(east), MAX(north) FROM raster_tiles"
    ).fetchone()
    proj4 = (
        f"+proj=aeqd +lat_0={(float(south) + float(north)) / 2.0} "
        f"+lon_0={(float(west) + float(east)) / 2.0} +datum=WGS84 +units=m +no_defs"
    )
    return Transformer.from_crs("EPSG:4326", proj4, always_xy=True)


def rebuild(store_path: str | Path, *, resume: bool, verify: bool) -> dict:
    store_path = Path(store_path)
    if not store_path.exists():
        raise FileNotFoundError(f"Store bulunamadi: {store_path}")

    started = time.perf_counter()
    with closing(sqlite3.connect(store_path)) as conn:
        if not bool(_metadata(conn, "validated_static", False)):
            raise RuntimeError("CSR rebuild requires a fully completed static validation pass.")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        in_progress = bool(_metadata(conn, "csr_rebuild_in_progress", False))
        if not (resume and in_progress):
            conn.execute("DROP TABLE IF EXISTS tile_graphs")
            conn.execute(
                "CREATE TABLE tile_graphs (tile_id TEXT PRIMARY KEY, tile_graph BLOB NOT NULL)"
            )
            _set_metadata(conn, csr_static_validated=False, csr_rebuild_in_progress=True)
            conn.commit()

        transformer = _transformer(conn)
        tile_ids = [
            row[0]
            for row in conn.execute(
                "SELECT tile_id FROM raster_tiles WHERE status = 'built' AND node_count > 0 ORDER BY tile_id"
            )
        ]

    completed = 0
    for index, tile_id in enumerate(tile_ids, start=1):
        with closing(sqlite3.connect(store_path)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            existing = conn.execute(
                "SELECT 1 FROM tile_graphs WHERE tile_id = ?", (tile_id,)
            ).fetchone()
            if existing:
                completed += 1
                continue

            values = build_tile_csr(conn, tile_id, transformer)
            blob = pack_csr(*values)
            if verify:
                unpacked = unpack_csr(blob)
                for expected, actual in zip(values, unpacked):
                    if expected.shape != actual.shape or expected.tobytes() != actual.tobytes():
                        raise RuntimeError(f"CSR round-trip verification failed for {tile_id}")
            conn.execute(
                "INSERT INTO tile_graphs(tile_id, tile_graph) VALUES (?, ?)",
                (tile_id, blob),
            )
            conn.commit()
            completed += 1
            print(f"[CSR REBUILD] {index}/{len(tile_ids)} {tile_id} complete ({len(blob) / 1024.0:.1f} KiB)")

    with closing(sqlite3.connect(store_path)) as conn:
        blob_count = int(conn.execute("SELECT COUNT(*) FROM tile_graphs").fetchone()[0])
        if blob_count != len(tile_ids):
            raise RuntimeError(f"CSR rebuild incomplete: {blob_count}/{len(tile_ids)} tiles")
        _set_metadata(
            conn,
            csr_static_validated=True,
            csr_rebuild_in_progress=False,
            csr_rebuilt_at_unix=time.time(),
            csr_rebuild_source_validation=_metadata(conn, "validated_at_unix"),
        )
        conn.commit()

    return {
        "store": str(store_path.resolve()),
        "tiles": len(tile_ids),
        "completed": completed,
        "elapsed_s": time.perf_counter() - started,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Rebuild CSR blobs from a statically LoS-validated SQLite store.")
    parser.add_argument("--store", required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--no-verify", action="store_true")
    args = parser.parse_args()
    print(json.dumps(rebuild(args.store, resume=bool(args.resume), verify=not args.no_verify), indent=2))


if __name__ == "__main__":
    main()
