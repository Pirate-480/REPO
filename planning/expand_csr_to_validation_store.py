from __future__ import annotations

import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np

from migrate_to_csr import unpack_csr


def _copy_store(source: Path, output: Path, overwrite: bool) -> None:
    if output.exists():
        if not overwrite:
            raise FileExistsError(f"Output already exists: {output}")
        output.unlink()
    output.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source)) as src, closing(sqlite3.connect(output)) as dst:
        src.backup(dst)


def _metadata(conn: sqlite3.Connection, key: str, default):
    row = conn.execute("SELECT value FROM metadata WHERE key = ?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def _set_metadata(conn: sqlite3.Connection, **items) -> None:
    conn.executemany(
        "INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)",
        [(key, json.dumps(value)) for key, value in items.items()],
    )


def _node_rows(tile_id, node_ids, coords, lons, lats):
    for node_id, coord, lon, lat in zip(node_ids, coords, lons, lats):
        yield (int(node_id), str(tile_id), float(coord[0]), float(coord[1]), float(coord[2]), float(lon), float(lat), 0)


def _edge_row(u: int, v: int, weight: float, coords: np.ndarray, local_u: int, local_v: int, tile_id: str, edge_type: str):
    length = float(np.linalg.norm(coords[local_v].astype(float) - coords[local_u].astype(float)))
    return (u, v, float(weight), length, str(tile_id), edge_type, 0)


def expand(source_path: str | Path, output_path: str | Path, *, resume: bool, overwrite: bool) -> dict:
    source = Path(source_path)
    output = Path(output_path)
    if not source.exists():
        raise FileNotFoundError(f"Source store not found: {source}")
    if resume and output.exists():
        print(f"[CSR EXPAND] resuming {output}")
    else:
        _copy_store(source, output, overwrite=overwrite)

    with closing(sqlite3.connect(output)) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        if not resume or not bool(_metadata(conn, "csr_expansion_in_progress", False)):
            conn.execute("DELETE FROM nodes")
            conn.execute("DELETE FROM edges")
            _set_metadata(conn, csr_expansion_in_progress=True, csr_expanded_tiles=[])
            conn.commit()
        completed = set(str(tile_id) for tile_id in _metadata(conn, "csr_expanded_tiles", []))
        tile_ids = [
            str(row[0])
            for row in conn.execute(
                "SELECT tile_id FROM raster_tiles WHERE status = 'built' AND node_count > 0 ORDER BY tile_id"
            )
        ]

    for index, tile_id in enumerate(tile_ids, start=1):
        if tile_id in completed:
            continue
        with closing(sqlite3.connect(output)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()
            if not blob:
                raise RuntimeError(f"Missing CSR blob for tile {tile_id}")
            node_ids, coords, lons, lats, offsets, targets, weights, border_u, border_v, border_w = unpack_csr(blob[0])
            conn.executemany(
                "INSERT INTO nodes(node_id, tile_id, x, y, z, lon, lat, flags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                _node_rows(tile_id, node_ids, coords, lons, lats),
            )

            edge_rows = []
            for local_u in range(len(node_ids)):
                for edge_index in range(int(offsets[local_u]), int(offsets[local_u + 1])):
                    local_v = int(targets[edge_index])
                    if local_u >= local_v:
                        continue
                    edge_rows.append(
                        _edge_row(
                            int(node_ids[local_u]), int(node_ids[local_v]), float(weights[edge_index]),
                            coords, local_u, local_v, tile_id, "local",
                        )
                    )
            # Border endpoints have no local coordinate for the opposite tile;
            # length is not used by validation, so preserve a finite placeholder.
            for u, v, weight in zip(border_u, border_v, border_w):
                edge_rows.append((int(u), int(v), float(weight), 0.0, tile_id, "inter_tile", 0))
            conn.executemany(
                "INSERT INTO edges(u, v, weight, length_m, tile_id, edge_type, disabled_static) VALUES (?, ?, ?, ?, ?, ?, ?)",
                edge_rows,
            )
            completed.add(tile_id)
            _set_metadata(conn, csr_expansion_in_progress=True, csr_expanded_tiles=sorted(completed))
            conn.commit()
            print(f"[CSR EXPAND] {index}/{len(tile_ids)} {tile_id}: nodes={len(node_ids)} edges={len(edge_rows)}")

    with closing(sqlite3.connect(output)) as conn:
        conn.execute("UPDATE raster_tiles SET node_count = (SELECT COUNT(*) FROM nodes WHERE nodes.tile_id = raster_tiles.tile_id)")
        conn.execute("UPDATE raster_tiles SET edge_count = (SELECT COUNT(*) FROM edges WHERE edges.tile_id = raster_tiles.tile_id)")
        _set_metadata(conn, csr_expansion_in_progress=False, csr_expanded_from=str(source.resolve()))
        conn.commit()
        return {
            "source": str(source.resolve()),
            "output": str(output.resolve()),
            "nodes": int(conn.execute("SELECT COUNT(*) FROM nodes").fetchone()[0]),
            "edges": int(conn.execute("SELECT COUNT(*) FROM edges").fetchone()[0]),
        }


def main() -> None:
    parser = argparse.ArgumentParser(description="Expand a CSR-only planning store into checkpointed validation tables.")
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()
    print(json.dumps(expand(args.source, args.output, resume=bool(args.resume), overwrite=bool(args.overwrite)), indent=2))


if __name__ == "__main__":
    main()
