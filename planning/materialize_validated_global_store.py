from __future__ import annotations

import argparse
import json
import math
import shutil
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import numpy as np

import pipeline_config
from global_terrain import GlobalTerrainMosaic


def _copy_sqlite(source: Path, output: Path, overwrite: bool) -> None:
    if output.exists():
        if not overwrite:
            raise FileExistsError(f"Output store zaten var: {output} (overwrite icin --overwrite)")
        output.unlink()
    output.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source)) as src, closing(sqlite3.connect(output)) as dst:
        src.backup(dst)


def _edge_key(u: int, v: int) -> tuple[int, int]:
    return (u, v) if u <= v else (v, u)


def _load_nodes(conn) -> dict[int, dict]:
    rows = conn.execute(
        """
        SELECT node_id, tile_id, lon, lat, z
        FROM nodes
        WHERE lon IS NOT NULL AND lat IS NOT NULL
        ORDER BY node_id
        """
    ).fetchall()
    return {
        int(node_id): {
            "tile_id": str(tile_id),
            "lon": float(lon),
            "lat": float(lat),
            "z": float(z),
        }
        for node_id, tile_id, lon, lat, z in rows
    }


def _coord_for_node(terrain: GlobalTerrainMosaic, node: dict) -> list[float]:
    x, y = terrain.transformer.transform(node["lon"], node["lat"])
    return [float(x), float(y), float(node["z"])]


def _update_counts(conn) -> None:
    conn.execute(
        """
        UPDATE raster_tiles
        SET node_count = (
            SELECT COUNT(*) FROM nodes WHERE nodes.tile_id = raster_tiles.tile_id
        )
        """
    )
    conn.execute(
        """
        UPDATE raster_tiles
        SET edge_count = (
            SELECT COUNT(*)
            FROM edges
            WHERE edges.tile_id = raster_tiles.tile_id
        )
        """
    )


def _set_metadata(conn, **items) -> None:
    conn.executemany(
        "INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)",
        [(key, json.dumps(value)) for key, value in items.items()],
    )


def _metadata_int(conn, key: str) -> int:
    row = conn.execute("SELECT value FROM metadata WHERE key = ?", (key,)).fetchone()
    return int(json.loads(row[0])) if row else 0


def _delete_edges(conn, edge_ids: list[int]) -> None:
    for start in range(0, len(edge_ids), 900):
        batch = edge_ids[start:start + 900]
        if not batch:
            continue
        placeholders = ",".join("?" for _ in batch)
        conn.execute(f"DELETE FROM edges WHERE edge_id IN ({placeholders})", batch)


def _delete_nodes_and_incident_edges(conn, node_ids: list[int]) -> None:
    for start in range(0, len(node_ids), 450):
        batch = node_ids[start:start + 450]
        if not batch:
            continue
        placeholders = ",".join("?" for _ in batch)
        conn.execute(
            f"DELETE FROM edges WHERE u IN ({placeholders}) OR v IN ({placeholders})",
            batch + batch,
        )
        conn.execute(f"DELETE FROM nodes WHERE node_id IN ({placeholders})", batch)


def materialize_validated_store(args) -> dict:
    source = Path(args.source)
    output = source if bool(getattr(args, "in_place", False)) else Path(args.output)
    if not source.exists():
        raise FileNotFoundError(f"Source store bulunamadi: {source}")

    t0 = time.perf_counter()
    resume = bool(args.resume)
    if bool(getattr(args, "in_place", False)):
        print(f"[VALIDATE STORE] validating in place: {output}")
    elif resume and output.exists():
        print(f"[VALIDATE STORE] resuming existing output: {output}")
    else:
        _copy_sqlite(source, output, overwrite=bool(args.overwrite))

    terrain = GlobalTerrainMosaic(
        output,
        clearance_margin=float(args.clearance_margin),
        gamma_max_deg=float(args.gamma_max_deg),
        horizontal_safety_distance=float(args.horizontal_safety_distance),
        restricted_geojson_path=args.restricted_geojson,
        restricted_area_height=(
            float(args.absolute_ceiling_msl) + float(args.restricted_area_height_buffer)
            if args.restricted_geojson and args.absolute_ceiling_msl is not None
            else None
        ),
        cache_size=int(args.terrain_cache_size),
    )
    terrain.altitude_ceiling = None if args.absolute_ceiling_msl is None else float(args.absolute_ceiling_msl)

    with closing(sqlite3.connect(output)) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        _set_metadata(
            conn,
            validated_static=False,
            validation_in_progress=True,
            csr_static_validated=False,
        )
        conn.commit()
        nodes = _load_nodes(conn)
        if not nodes:
            csr_tiles = conn.execute("SELECT COUNT(*) FROM tile_graphs").fetchone()[0]
            if int(csr_tiles) > 0:
                raise RuntimeError(
                    "This store is CSR-only: raw nodes/edges were removed after migration. "
                    "Use the CSR-native validation pipeline rather than materialize_validated_global_store.py."
                )
            raise RuntimeError("Store contains no raw nodes to validate.")

        invalid_nodes: set[int] = set()
        node_t0 = time.perf_counter()
        node_checkpoint = _metadata_int(conn, "validation_node_checkpoint")
        pending_nodes: list[int] = []
        last_node_id = node_checkpoint
        commit_every = max(1, int(args.commit_every))
        processed_nodes = 0
        for node_id, node in nodes.items():
            if node_id <= node_checkpoint:
                continue
            processed_nodes += 1
            last_node_id = node_id
            coord = _coord_for_node(terrain, node)
            if terrain.is_colliding(coord[0], coord[1], coord[2]):
                invalid_nodes.add(node_id)
                pending_nodes.append(node_id)
            if processed_nodes % commit_every == 0:
                _delete_nodes_and_incident_edges(conn, pending_nodes)
                pending_nodes.clear()
                _set_metadata(conn, validation_node_checkpoint=last_node_id)
                conn.commit()
            if args.progress_every and processed_nodes % int(args.progress_every) == 0:
                print(f"[VALIDATE STORE] nodes {processed_nodes} resumed_after={node_checkpoint} invalid={len(invalid_nodes)}")

        _delete_nodes_and_incident_edges(conn, pending_nodes)
        _set_metadata(conn, validation_node_checkpoint=last_node_id)
        conn.commit()

        # Reload after node deletion so every edge lookup uses the final node set.
        coords = {
            node_id: _coord_for_node(terrain, node)
            for node_id, node in _load_nodes(conn).items()
        }
        edge_checkpoint = _metadata_int(conn, "validation_edge_checkpoint")
        edge_cursor = conn.execute(
            """
            SELECT edge_id, u, v
            FROM edges
            WHERE disabled_static = 0 AND edge_id > ?
            ORDER BY edge_id
            """,
            (edge_checkpoint,),
        )
        edge_total = conn.execute(
            "SELECT COUNT(*) FROM edges WHERE disabled_static = 0 AND edge_id > ?",
            (edge_checkpoint,),
        ).fetchone()[0]
        invalid_edges: list[int] = []
        seen_edges: set[tuple[int, int]] = set()
        duplicate_edges: list[int] = []
        edge_t0 = time.perf_counter()
        pending_delete_ids: list[int] = []
        last_edge_id = edge_checkpoint
        for idx, (edge_id, u, v) in enumerate(edge_cursor, start=1):
            edge_id = int(edge_id)
            last_edge_id = edge_id
            u = int(u)
            v = int(v)
            key = _edge_key(u, v)
            if key in seen_edges:
                duplicate_edges.append(edge_id)
                pending_delete_ids.append(edge_id)
            else:
                seen_edges.add(key)
                a = coords.get(u)
                b = coords.get(v)
                if a is None or b is None:
                    invalid_edges.append(edge_id)
                    pending_delete_ids.append(edge_id)
                elif not terrain.check_climb_rate(a, b):
                    invalid_edges.append(edge_id)
                    pending_delete_ids.append(edge_id)
                elif not terrain.line_of_sight_3d(np.asarray(a, dtype=float), np.asarray(b, dtype=float)):
                    invalid_edges.append(edge_id)
                    pending_delete_ids.append(edge_id)
            if idx % commit_every == 0:
                _delete_edges(conn, pending_delete_ids)
                pending_delete_ids.clear()
                _set_metadata(conn, validation_edge_checkpoint=last_edge_id)
                conn.commit()
            if args.progress_every and idx % int(args.progress_every) == 0:
                print(
                    f"[VALIDATE STORE] edges {idx}/{edge_total} "
                    f"invalid={len(invalid_edges)} duplicate={len(duplicate_edges)}"
                )

        _delete_edges(conn, pending_delete_ids)

        _update_counts(conn)
        conn.execute("ANALYZE")
        _set_metadata(
            conn,
            validated_static=True,
            validation_in_progress=False,
            validated_source=str(source.resolve()),
            validated_at_unix=time.time(),
            validation_settings={
                "clearance_margin": float(args.clearance_margin),
                "gamma_max_deg": float(args.gamma_max_deg),
                "absolute_ceiling_msl": args.absolute_ceiling_msl,
                "horizontal_safety_distance": float(args.horizontal_safety_distance),
                "restricted_geojson": args.restricted_geojson,
            },
            validation_result={
                "invalid_nodes": len(invalid_nodes),
                "invalid_edges": len(invalid_edges),
                "duplicate_edges": len(duplicate_edges),
                "node_validation_s": time.perf_counter() - node_t0,
                "edge_validation_s": time.perf_counter() - edge_t0,
            },
            validation_edge_checkpoint=last_edge_id,
        )
        conn.commit()

        final_nodes = conn.execute("SELECT COUNT(*) FROM nodes").fetchone()[0]
        final_edges = conn.execute("SELECT COUNT(*) FROM edges").fetchone()[0]

    result = {
        "source": str(source),
        "output": str(output),
        "invalid_nodes": len(invalid_nodes),
        "invalid_edges": len(invalid_edges),
        "duplicate_edges": len(duplicate_edges),
        "final_nodes": int(final_nodes),
        "final_edges": int(final_edges),
        "elapsed_s": time.perf_counter() - t0,
    }
    print("[VALIDATE STORE] complete")
    print(json.dumps(result, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description="Create a statically terrain-validated global SQLite graph store.")
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", help="Validated output store; required unless --in-place is used.")
    parser.add_argument("--overwrite", action="store_true")
    parser.add_argument("--resume", action="store_true", help="Resume an interrupted validation output store.")
    parser.add_argument("--in-place", action="store_true", help="Validate the source store in place (for disposable expanded CSR copies).")
    parser.add_argument("--restricted-geojson", default=None)
    parser.add_argument("--clearance-margin", type=float, default=pipeline_config.CONFIG.clearance_margin)
    parser.add_argument("--gamma-max-deg", type=float, default=pipeline_config.CONFIG.gamma_max_deg)
    parser.add_argument("--absolute-ceiling-msl", type=float, default=pipeline_config.CONFIG.absolute_altitude_ceiling_msl)
    parser.add_argument("--horizontal-safety-distance", type=float, default=pipeline_config.CONFIG.horizontal_safety_distance)
    parser.add_argument("--restricted-area-height-buffer", type=float, default=pipeline_config.CONFIG.restricted_area_height_buffer)
    parser.add_argument("--terrain-cache-size", type=int, default=pipeline_config.CONFIG.global_terrain_cache_size)
    parser.add_argument("--progress-every", type=int, default=50000)
    parser.add_argument("--commit-every", type=int, default=10000)
    args = parser.parse_args()
    if not args.in_place and not args.output:
        parser.error("--output is required unless --in-place is used")
    materialize_validated_store(args)


if __name__ == "__main__":
    main()
