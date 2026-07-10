from __future__ import annotations

import argparse
import json
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path


COMPACT_TABLES = ("metadata", "raster_tiles", "tile_adjacency", "tile_graphs")


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table,),
    ).fetchone()
    return row is not None


def _require_source_tables(conn: sqlite3.Connection) -> None:
    missing = [table for table in COMPACT_TABLES if not _table_exists(conn, table)]
    if missing:
        raise RuntimeError(f"Source store missing required compact table(s): {', '.join(missing)}")
    blob_count = conn.execute("SELECT COUNT(*) FROM tile_graphs").fetchone()[0]
    if int(blob_count) <= 0:
        raise RuntimeError("Source store has no CSR rows in tile_graphs.")


def _copy_schema_and_rows(src: sqlite3.Connection, dst: sqlite3.Connection, table: str) -> None:
    row = src.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table,),
    ).fetchone()
    if row is None or not row[0]:
        raise RuntimeError(f"Cannot read CREATE TABLE statement for {table}.")
    dst.execute(row[0])

    columns = [info[1] for info in src.execute(f"PRAGMA table_info({table})").fetchall()]
    if not columns:
        return
    column_sql = ", ".join(f'"{column}"' for column in columns)
    placeholders = ", ".join("?" for _ in columns)
    select_sql = f"SELECT {column_sql} FROM {table}"
    insert_sql = f"INSERT INTO {table} ({column_sql}) VALUES ({placeholders})"

    batch_limit = 1 if table == "tile_graphs" else 1000
    batch = []
    for source_row in src.execute(select_sql):
        batch.append(tuple(source_row))
        if len(batch) >= batch_limit:
            dst.executemany(insert_sql, batch)
            batch.clear()
    if batch:
        dst.executemany(insert_sql, batch)


def _create_compact_indexes(dst: sqlite3.Connection) -> None:
    dst.execute("CREATE INDEX IF NOT EXISTS idx_compact_raster_bounds ON raster_tiles(west, south, east, north)")
    dst.execute("CREATE INDEX IF NOT EXISTS idx_compact_tile_adj_a ON tile_adjacency(tile_a)")
    dst.execute("CREATE INDEX IF NOT EXISTS idx_compact_tile_adj_b ON tile_adjacency(tile_b)")


def _metadata_upsert(dst: sqlite3.Connection, **items) -> None:
    rows = [(key, json.dumps(value)) for key, value in items.items()]
    dst.executemany(
        "INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)",
        rows,
    )


def materialize_compact_csr_store(
    source_path: str | Path,
    compact_path: str | Path,
    *,
    overwrite: bool = False,
) -> dict:
    """Write a small runtime SQLite store containing only CSR-required tables."""

    source_path = Path(source_path)
    compact_path = Path(compact_path)
    source_resolved = source_path.resolve()
    compact_resolved = compact_path.resolve()
    if source_resolved == compact_resolved:
        raise ValueError("Compact output must be a different path than the source store.")
    if not source_path.exists():
        raise FileNotFoundError(f"Source store not found: {source_path}")
    if compact_path.exists() and not overwrite:
        raise FileExistsError(f"Compact store already exists: {compact_path}")

    compact_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = compact_path.with_name(compact_path.name + ".tmp")
    if tmp_path.exists():
        tmp_path.unlink()

    t0 = time.perf_counter()
    with closing(sqlite3.connect(source_path)) as src:
        _require_source_tables(src)
        with closing(sqlite3.connect(tmp_path)) as dst:
            dst.execute("PRAGMA journal_mode=OFF")
            dst.execute("PRAGMA synchronous=OFF")
            dst.execute("PRAGMA temp_store=MEMORY")
            for table in COMPACT_TABLES:
                _copy_schema_and_rows(src, dst, table)
            _metadata_upsert(
                dst,
                compact_csr_store=True,
                compact_source=str(source_resolved),
                compact_created_unix_s=time.time(),
            )
            _create_compact_indexes(dst)
            dst.commit()
            dst.execute("VACUUM")

    if compact_path.exists():
        compact_path.unlink()
    os.replace(tmp_path, compact_path)

    with closing(sqlite3.connect(compact_path)) as conn:
        tile_count = conn.execute("SELECT COUNT(*) FROM raster_tiles").fetchone()[0]
        built_tile_count = conn.execute(
            "SELECT COUNT(*) FROM raster_tiles WHERE status = 'built' AND node_count > 0"
        ).fetchone()[0]
        blob_count = conn.execute("SELECT COUNT(*) FROM tile_graphs").fetchone()[0]
        blob_bytes = conn.execute("SELECT COALESCE(SUM(LENGTH(tile_graph)), 0) FROM tile_graphs").fetchone()[0]
        adjacency_count = conn.execute("SELECT COUNT(*) FROM tile_adjacency").fetchone()[0]

    return {
        "source": str(source_resolved),
        "compact": str(compact_resolved),
        "tile_count": int(tile_count),
        "built_tile_count": int(built_tile_count),
        "tile_graph_count": int(blob_count),
        "tile_graph_bytes": int(blob_bytes),
        "adjacency_count": int(adjacency_count),
        "file_bytes": int(compact_path.stat().st_size),
        "duration_s": time.perf_counter() - t0,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Materialize a compact CSR-only runtime SQLite store.")
    parser.add_argument("--source", required=True, help="Full build SQLite store with tile_graphs")
    parser.add_argument("--output", required=True, help="Compact CSR SQLite output path")
    parser.add_argument("--overwrite", action="store_true", help="Replace existing compact output")
    args = parser.parse_args()

    result = materialize_compact_csr_store(args.source, args.output, overwrite=bool(args.overwrite))
    print(
        "[COMPACT CSR] complete | "
        f"tiles={result['tile_count']} built={result['built_tile_count']} "
        f"csr_tiles={result['tile_graph_count']} "
        f"csr_blob={result['tile_graph_bytes'] / (1024 ** 3):.3f} GiB "
        f"file={result['file_bytes'] / (1024 ** 3):.3f} GiB "
        f"duration={result['duration_s']:.1f}s"
    )
    print(f"[COMPACT CSR] output: {result['compact']}")


if __name__ == "__main__":
    main()
