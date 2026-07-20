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


def materialize_validated_store(args) -> dict:
    source = Path(args.source)
    output = Path(args.output)
    if not source.exists():
        raise FileNotFoundError(f"Source store bulunamadi: {source}")

    t0 = time.perf_counter()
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
        nodes = _load_nodes(conn)

        invalid_nodes: set[int] = set()
        coords: dict[int, list[float]] = {}
        node_t0 = time.perf_counter()
        for idx, (node_id, node) in enumerate(nodes.items(), start=1):
            coord = _coord_for_node(terrain, node)
            coords[node_id] = coord
            if terrain.is_colliding(coord[0], coord[1], coord[2]):
                invalid_nodes.add(node_id)
            if args.progress_every and idx % int(args.progress_every) == 0:
                print(f"[VALIDATE STORE] nodes {idx}/{len(nodes)} invalid={len(invalid_nodes)}")

        if invalid_nodes:
            keys = sorted(invalid_nodes)
            placeholders = ",".join("?" for _ in keys)
            conn.execute(f"DELETE FROM edges WHERE u IN ({placeholders}) OR v IN ({placeholders})", keys + keys)
            conn.execute(f"DELETE FROM nodes WHERE node_id IN ({placeholders})", keys)
            conn.commit()

        edge_rows = conn.execute(
            """
            SELECT edge_id, u, v
            FROM edges
            WHERE disabled_static = 0
            ORDER BY edge_id
            """
        ).fetchall()
        invalid_edges: list[int] = []
        seen_edges: set[tuple[int, int]] = set()
        duplicate_edges: list[int] = []
        edge_t0 = time.perf_counter()
        for idx, (edge_id, u, v) in enumerate(edge_rows, start=1):
            edge_id = int(edge_id)
            u = int(u)
            v = int(v)
            key = _edge_key(u, v)
            if key in seen_edges:
                duplicate_edges.append(edge_id)
                continue
            seen_edges.add(key)

            a = coords.get(u)
            b = coords.get(v)
            if a is None or b is None:
                invalid_edges.append(edge_id)
                continue
            if not terrain.check_climb_rate(a, b):
                invalid_edges.append(edge_id)
                continue
            if not terrain.line_of_sight_3d(np.asarray(a, dtype=float), np.asarray(b, dtype=float)):
                invalid_edges.append(edge_id)
                continue
            if args.progress_every and idx % int(args.progress_every) == 0:
                print(
                    f"[VALIDATE STORE] edges {idx}/{len(edge_rows)} "
                    f"invalid={len(invalid_edges)} duplicate={len(duplicate_edges)}"
                )

        delete_edge_ids = sorted(set(invalid_edges + duplicate_edges))
        for start in range(0, len(delete_edge_ids), 900):
            batch = delete_edge_ids[start:start + 900]
            placeholders = ",".join("?" for _ in batch)
            conn.execute(f"DELETE FROM edges WHERE edge_id IN ({placeholders})", batch)

        _update_counts(conn)
        conn.execute("ANALYZE")
        _set_metadata(
            conn,
            validated_static=True,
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
    parser.add_argument("--output", required=True)
    parser.add_argument("--overwrite", action="store_true")
    parser.add_argument("--restricted-geojson", default=None)
    parser.add_argument("--clearance-margin", type=float, default=pipeline_config.CONFIG.clearance_margin)
    parser.add_argument("--gamma-max-deg", type=float, default=pipeline_config.CONFIG.gamma_max_deg)
    parser.add_argument("--absolute-ceiling-msl", type=float, default=pipeline_config.CONFIG.absolute_altitude_ceiling_msl)
    parser.add_argument("--horizontal-safety-distance", type=float, default=pipeline_config.CONFIG.horizontal_safety_distance)
    parser.add_argument("--restricted-area-height-buffer", type=float, default=pipeline_config.CONFIG.restricted_area_height_buffer)
    parser.add_argument("--terrain-cache-size", type=int, default=pipeline_config.CONFIG.global_terrain_cache_size)
    parser.add_argument("--progress-every", type=int, default=50000)
    materialize_validated_store(parser.parse_args())


if __name__ == "__main__":
    main()
