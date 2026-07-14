from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import sqlite3
import time
from contextlib import closing
from dataclasses import asdict
from pathlib import Path
from typing import Any

import build_roadmap
import pipeline_config
from TerrainMap3D import TerrainMap3D
from build_global_roadmap import print_index_summary, write_manifest
from global_graph_store import (
    clear_tile_graph,
    init_global_graph_store,
    insert_tile_graph,
    set_metadata,
    set_tile_status,
    store_summary,
    upsert_raster_tiles,
)
from materialize_compact_csr_store import materialize_compact_csr_store
from global_offline_builder import (
    _lonlat_by_local_id,
    _terrain_kwargs,
    build_inter_tile_edges,
    make_global_build_config,
)
from global_tile_index import GlobalTileIndex, RasterTileMetadata
from pipeline_config import derive_roadmap_settings


CHECKPOINT_VERSION = 1


def _parse_bounds(values: list[float] | None) -> tuple[float, float, float, float] | None:
    if values is None:
        return None
    if len(values) != 4:
        raise ValueError("--bounds must be WEST SOUTH EAST NORTH")
    west, south, east, north = [float(value) for value in values]
    if not west < east or not south < north:
        raise ValueError("--bounds must satisfy WEST < EAST and SOUTH < NORTH")
    return west, south, east, north


def _select_index(index: GlobalTileIndex, bounds, tile_ids: set[str] | None, limit: int | None) -> GlobalTileIndex:
    tiles = index.tiles
    if bounds is not None:
        west, south, east, north = bounds
        tiles = [tile for tile in tiles if tile.intersects_bounds(west, south, east, north)]
    if tile_ids:
        tiles = [tile for tile in tiles if tile.tile_id in tile_ids]
    if limit is not None:
        tiles = tiles[: max(0, int(limit))]
    return GlobalTileIndex(tiles, root=index.root)


def _load_or_scan_index(args) -> GlobalTileIndex:
    if args.index and Path(args.index).exists() and not args.rescan:
        return GlobalTileIndex.load(args.index)
    if not args.dem_dir:
        raise ValueError("--dem-dir is required when --index is missing or --rescan is used")
    index = GlobalTileIndex.scan(args.dem_dir, recursive=not args.flat)
    if args.index:
        index.save(args.index)
    return index


def _load_checkpoint(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {
            "version": CHECKPOINT_VERSION,
            "stages": {},
            "tiles": {},
            "errors": [],
        }
    with path.open("r", encoding="utf-8") as f:
        data = json.load(f)
    data.setdefault("version", CHECKPOINT_VERSION)
    data.setdefault("stages", {})
    data.setdefault("tiles", {})
    data.setdefault("errors", [])
    return data


def _write_checkpoint(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
    tmp.replace(path)


def _store_tile_statuses(store_path: str | Path) -> dict[str, str]:
    if not Path(store_path).exists():
        return {}
    with closing(sqlite3.connect(store_path)) as conn:
        rows = conn.execute("SELECT tile_id, status FROM raster_tiles").fetchall()
    return {str(tile_id): str(status) for tile_id, status in rows}


def _init_store(selected: GlobalTileIndex, store_path: str | Path, checkpoint_path: Path, checkpoint: dict[str, Any]) -> None:
    stage_t0 = time.perf_counter()
    init_global_graph_store(store_path)
    upsert_raster_tiles(store_path, selected.tiles)
    set_metadata(
        store_path,
        tile_index_root=selected.root,
        build_stage="indexed",
        easy_preprocess_checkpoint=str(checkpoint_path),
    )
    checkpoint["stages"]["indexed"] = {
        "done": True,
        "time_s": time.time(),
        "duration_s": time.perf_counter() - stage_t0,
        "tile_count": len(selected.tiles),
    }
    _write_checkpoint(checkpoint_path, checkpoint)


def _worker_build_tile(
    index_root: str | None,
    tile_data: dict[str, Any],
    config_data: dict[str, Any],
) -> dict[str, Any]:
    build_t0 = time.perf_counter()
    tile = RasterTileMetadata(**tile_data)
    index = GlobalTileIndex([tile], root=index_root)
    raster_path = index.resolve_path(tile)
    config = make_global_build_config(
        num_samples=config_data.get("num_samples"),
        roadmap_max_neighbors=config_data.get("roadmap_max_neighbors"),
        roadmap_skip_los_validation=config_data.get("roadmap_skip_los_validation"),
    )
    pipeline_config.CONFIG = config
    build_roadmap.CONFIG = config

    if not raster_path.exists():
        raise FileNotFoundError(f"DEM tile not found: {raster_path}")

    terrain = TerrainMap3D(str(raster_path), **_terrain_kwargs(config))
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    settings = derive_roadmap_settings(terrain, config)
    terrain.safe_cruise_ceiling = settings["safe_cruise_ceiling"]
    seed = int(config.roadmap_seed) + sum((idx + 1) * ord(ch) for idx, ch in enumerate(tile.tile_id))
    nodes, graph = build_roadmap._build_prm_for_terrain(terrain, settings, seed=seed)
    lonlat = _lonlat_by_local_id(terrain, nodes)
    return {
        "tile_id": tile.tile_id,
        "nodes": nodes,
        "graph": graph,
        "lonlat_by_local_id": lonlat,
        "metric_crs": str(terrain.dst_crs),
        "settings": {
            "num_samples": int(settings["num_samples"]),
            "connection_radius": float(settings["connection_radius"]),
            "max_neighbors": int(settings["max_neighbors"]),
        },
        "duration_s": time.perf_counter() - build_t0,
    }


def _pending_tiles(selected: GlobalTileIndex, store_path: str | Path, checkpoint: dict[str, Any], overwrite: bool) -> list[RasterTileMetadata]:
    store_status = _store_tile_statuses(store_path)
    pending = []
    for tile in selected.tiles:
        tile_state = checkpoint.get("tiles", {}).get(tile.tile_id, {})
        checkpoint_done = tile_state.get("status") == "built"
        store_done = store_status.get(tile.tile_id) == "built"
        if not overwrite and (checkpoint_done or store_done):
            continue
        pending.append(tile)
    return pending


def _build_local_parallel(
    selected: GlobalTileIndex,
    store_path: str | Path,
    checkpoint_path: Path,
    checkpoint: dict[str, Any],
    workers: int,
    overwrite: bool,
    num_samples: int | None,
    roadmap_max_neighbors: int | None,
    roadmap_skip_los_validation: bool,
) -> None:
    stage_t0 = time.perf_counter()
    pending = _pending_tiles(selected, store_path, checkpoint, overwrite)
    if not pending:
        print("[PREPROCESS] local tile stage already complete; nothing to build.")
        checkpoint["stages"]["local_tiles"] = {
            "done": True,
            "time_s": time.time(),
            "duration_s": 0.0,
            "built_tile_count": len([t for t in checkpoint.get("tiles", {}).values() if t.get("status") == "built"]),
        }
        _write_checkpoint(checkpoint_path, checkpoint)
        return

    if overwrite:
        for tile in pending:
            clear_tile_graph(store_path, tile.tile_id)

    for tile in pending:
        set_tile_status(store_path, tile.tile_id, "queued")

    config_data = {
        "num_samples": num_samples,
        "roadmap_max_neighbors": roadmap_max_neighbors,
        "roadmap_skip_los_validation": bool(roadmap_skip_los_validation),
    }
    max_workers = max(1, int(workers))
    print(f"[PREPROCESS] local tile build starting | pending={len(pending)} workers={max_workers}")

    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as executor:
        future_to_tile = {}
        for tile in pending:
            set_tile_status(store_path, tile.tile_id, "building")
            future = executor.submit(
                _worker_build_tile,
                selected.root,
                asdict(tile),
                config_data,
            )
            future_to_tile[future] = tile

        completed = 0
        for future in concurrent.futures.as_completed(future_to_tile):
            tile = future_to_tile[future]
            completed += 1
            try:
                result = future.result()
                counts = insert_tile_graph(
                    store_path,
                    tile.tile_id,
                    result["nodes"],
                    result["graph"],
                    lonlat_by_local_id=result["lonlat_by_local_id"],
                    metric_crs=result["metric_crs"],
                )
                checkpoint.setdefault("tiles", {})[tile.tile_id] = {
                    "status": "built",
                    "node_count": counts["node_count"],
                    "edge_count": counts["edge_count"],
                    "settings": result["settings"],
                    "roadmap_skip_los_validation": bool(roadmap_skip_los_validation),
                    "duration_s": float(result.get("duration_s", 0.0)),
                    "time_s": time.time(),
                }
                print(
                    f"[PREPROCESS] tile {completed}/{len(pending)} built | "
                    f"{tile.tile_id} nodes={counts['node_count']} edges={counts['edge_count']} "
                    f"build={float(result.get('duration_s', 0.0)):.1f}s"
                )
            except Exception as exc:
                set_tile_status(store_path, tile.tile_id, "failed")
                checkpoint.setdefault("tiles", {})[tile.tile_id] = {
                    "status": "failed",
                    "error": repr(exc),
                    "time_s": time.time(),
                }
                checkpoint.setdefault("errors", []).append(
                    {
                        "stage": "local_tiles",
                        "tile_id": tile.tile_id,
                        "error": repr(exc),
                        "time_s": time.time(),
                    }
                )
                print(f"[PREPROCESS] tile {tile.tile_id} FAILED: {exc!r}")
            _write_checkpoint(checkpoint_path, checkpoint)

    failed = [tile_id for tile_id, state in checkpoint.get("tiles", {}).items() if state.get("status") == "failed"]
    if failed:
        raise RuntimeError(f"Local tile build failed for {len(failed)} tile(s): {failed[:10]}")

    checkpoint["stages"]["local_tiles"] = {
        "done": True,
        "time_s": time.time(),
        "duration_s": time.perf_counter() - stage_t0,
        "tile_duration_s_total": sum(
            float(state.get("duration_s", 0.0))
            for state in checkpoint.get("tiles", {}).values()
            if state.get("status") == "built"
        ),
        "built_tile_count": len([t for t in checkpoint.get("tiles", {}).values() if t.get("status") == "built"]),
    }
    _write_checkpoint(checkpoint_path, checkpoint)


def _build_inter_stage(args, selected: GlobalTileIndex, checkpoint_path: Path, checkpoint: dict[str, Any]) -> None:
    if checkpoint.get("stages", {}).get("inter_edges", {}).get("done") and not args.overwrite_inter:
        print("[PREPROCESS] inter-tile stage already complete; skipping.")
        return
    stage_t0 = time.perf_counter()
    result = build_inter_tile_edges(
        selected,
        args.store,
        connection_radius_m=float(args.inter_radius_m),
        max_source_nodes=int(args.inter_max_source_nodes),
        max_edges_per_node=int(args.inter_max_edges_per_node),
        overwrite=bool(args.overwrite_inter),
        limit_pairs=args.inter_limit_pairs,
        roadmap_skip_los_validation=bool(args.skip_los_validation),
    )
    checkpoint["stages"]["inter_edges"] = {
        "done": True,
        "time_s": time.time(),
        "duration_s": time.perf_counter() - stage_t0,
        **result,
    }
    _write_checkpoint(checkpoint_path, checkpoint)


def _write_summary(output_dir: Path, selected: GlobalTileIndex, store_path: str | Path, checkpoint: dict[str, Any]) -> None:
    tile_durations = sorted(
        float(state.get("duration_s", 0.0))
        for state in checkpoint.get("tiles", {}).values()
        if state.get("status") == "built" and float(state.get("duration_s", 0.0)) > 0.0
    )
    if tile_durations:
        mid = len(tile_durations) // 2
        median = (
            tile_durations[mid]
            if len(tile_durations) % 2
            else (tile_durations[mid - 1] + tile_durations[mid]) / 2.0
        )
        tile_duration_summary = {
            "min_s": tile_durations[0],
            "median_s": median,
            "max_s": tile_durations[-1],
            "sum_s": sum(tile_durations),
        }
    else:
        tile_duration_summary = {
            "min_s": 0.0,
            "median_s": 0.0,
            "max_s": 0.0,
            "sum_s": 0.0,
        }

    summary = {
        "selected": selected.summary(),
        "store": store_summary(store_path),
        "checkpoint": {
            "stages": checkpoint.get("stages", {}),
            "tile_status_counts": {},
            "error_count": len(checkpoint.get("errors", [])),
        },
        "timing": {
            "stage_duration_s": {
                name: float(data.get("duration_s", 0.0))
                for name, data in checkpoint.get("stages", {}).items()
            },
            "tile_build_duration_s": tile_duration_summary,
        },
    }
    for state in checkpoint.get("tiles", {}).values():
        status = state.get("status", "unknown")
        summary["checkpoint"]["tile_status_counts"][status] = summary["checkpoint"]["tile_status_counts"].get(status, 0) + 1
    path = output_dir / "preprocess_summary.json"
    with path.open("w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, sort_keys=True)
    print(f"[PREPROCESS] summary written: {path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Easy resumable global DEM preprocessing pipeline.")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--dem-dir", help="Directory containing GeoTIFF DEM tiles")
    source.add_argument("--index", help="Existing global tile index JSON")
    parser.add_argument("--store", default="global_preprocessed.sqlite")
    parser.add_argument("--output-dir", default="global_preprocess_build")
    parser.add_argument("--bounds", nargs=4, type=float, metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    parser.add_argument("--tile-id", action="append", help="Build only this tile id; can be repeated")
    parser.add_argument("--limit", type=int, help="Build at most N selected tiles")
    parser.add_argument("--flat", action="store_true", help="Do not scan DEM subdirectories")
    parser.add_argument("--rescan", action="store_true", help="Force DEM rescan when --dem-dir is used")
    parser.add_argument("--workers", type=int, default=1, help="Parallel tile build workers. Use 1 for lowest memory.")
    parser.add_argument("--num-samples", type=int, help="Override PRM samples per tile")
    parser.add_argument("--roadmap-max-neighbors", type=int, help="Override PRM max neighbor attempts")
    parser.add_argument(
        "--skip-los-validation",
        action="store_true",
        help="Unsafe benchmark mode: skip terrain line-of-sight validation during roadmap edge construction.",
    )
    parser.add_argument("--skip-local", action="store_true", help="Only index/init store; do not build tile-local PRMs")
    parser.add_argument("--skip-inter", action="store_true", help="Do not build inter-tile edges")
    parser.add_argument("--overwrite", action="store_true", help="Rebuild selected local tiles even if checkpoint/store says built")
    parser.add_argument("--overwrite-inter", action="store_true", help="Rebuild inter-tile edges")
    parser.add_argument("--inter-radius-m", type=float, default=40_000.0)
    parser.add_argument("--inter-max-source-nodes", type=int, default=128)
    parser.add_argument("--inter-max-edges-per-node", type=int, default=4)
    parser.add_argument("--inter-limit-pairs", type=int)
    parser.add_argument(
        "--compact-store",
        help="Write a compact CSR runtime SQLite after preprocessing; copies metadata, raster_tiles, tile_adjacency, tile_graphs only",
    )
    parser.add_argument("--overwrite-compact", action="store_true", help="Replace existing --compact-store output")
    args = parser.parse_args()

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    checkpoint_path = output_dir / "preprocess_checkpoint.json"
    checkpoint = _load_checkpoint(checkpoint_path)

    bounds = _parse_bounds(args.bounds)
    index = _load_or_scan_index(args)
    selected = _select_index(index, bounds, set(args.tile_id) if args.tile_id else None, args.limit)
    if not selected.tiles:
        raise RuntimeError("No DEM tile selected. Check --bounds, --tile-id, or --limit.")

    selected_index_path = output_dir / "selected_tile_index.json"
    manifest_path = output_dir / "selected_manifest.json"
    selected.save(selected_index_path)
    write_manifest(selected, manifest_path)
    print("[PREPROCESS] selected coverage")
    print_index_summary(selected)

    _init_store(selected, args.store, checkpoint_path, checkpoint)
    if not args.skip_local:
        _build_local_parallel(
            selected,
            args.store,
            checkpoint_path,
            checkpoint,
            workers=args.workers,
            overwrite=bool(args.overwrite),
            num_samples=args.num_samples,
            roadmap_max_neighbors=args.roadmap_max_neighbors,
            roadmap_skip_los_validation=bool(args.skip_los_validation),
        )
    if not args.skip_inter:
        _build_inter_stage(args, selected, checkpoint_path, checkpoint)
    if args.compact_store:
        t0 = time.perf_counter()
        result = materialize_compact_csr_store(
            args.store,
            args.compact_store,
            overwrite=bool(args.overwrite_compact),
        )
        checkpoint["stages"]["compact_csr_store"] = {
            "done": True,
            "time_s": time.time(),
            "duration_s": time.perf_counter() - t0,
            **result,
        }
        _write_checkpoint(checkpoint_path, checkpoint)
        print(
            f"[PREPROCESS] compact CSR store complete | "
            f"csr_tiles={result['tile_graph_count']} "
            f"csr_blob={result['tile_graph_bytes'] / (1024 ** 3):.3f} GiB "
            f"file={result['file_bytes'] / (1024 ** 3):.3f} GiB "
            f"path={result['compact']}"
        )

    _write_summary(output_dir, selected, args.store, checkpoint)
    summary = store_summary(args.store)
    print(
        f"[PREPROCESS] complete | tiles={summary['tile_count']} "
        f"nodes={summary['node_count']} edges={summary['edge_count']} "
        f"store={args.store}"
    )


if __name__ == "__main__":
    main()
