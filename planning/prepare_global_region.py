from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from types import SimpleNamespace

import pandas as pd

import global_hot_runner
from build_global_roadmap import init_store, print_index_summary, write_manifest
from global_graph_store import store_summary
from global_offline_builder import build_inter_tile_edges, build_local_tiles
from global_tile_index import GlobalTileIndex


def _parse_bounds(values: list[float] | None):
    if values is None:
        return None
    if len(values) != 4:
        raise ValueError("--bounds must be WEST SOUTH EAST NORTH")
    west, south, east, north = [float(value) for value in values]
    if not west < east or not south < north:
        raise ValueError("--bounds must satisfy WEST < EAST and SOUTH < NORTH")
    return west, south, east, north


def _select_tiles(index: GlobalTileIndex, bounds, tile_ids: set[str] | None) -> GlobalTileIndex:
    tiles = index.tiles
    if bounds is not None:
        west, south, east, north = bounds
        tiles = [tile for tile in tiles if tile.intersects_bounds(west, south, east, north)]
    if tile_ids:
        tiles = [tile for tile in tiles if tile.tile_id in tile_ids]
    return GlobalTileIndex(tiles, root=index.root)


def _coverage_area_deg2(bounds) -> float:
    if bounds is None:
        return 0.0
    west, south, east, north = bounds
    return max(0.0, east - west) * max(0.0, north - south)


def _estimate_build(selected: GlobalTileIndex, num_samples: int | None, max_neighbors: int | None) -> dict:
    tile_count = len(selected.tiles)
    samples_per_tile = int(num_samples) if num_samples is not None else None
    neighbors = int(max_neighbors) if max_neighbors is not None else None
    estimated_nodes = None if samples_per_tile is None else tile_count * samples_per_tile
    estimated_local_edges = None
    if estimated_nodes is not None and neighbors is not None:
        estimated_local_edges = int(estimated_nodes * neighbors / 2)
    return {
        "tile_count": tile_count,
        "coverage_area_deg2": _coverage_area_deg2(selected.coverage_bounds()),
        "samples_per_tile": samples_per_tile,
        "roadmap_max_neighbors": neighbors,
        "estimated_nodes": estimated_nodes,
        "estimated_local_edges": estimated_local_edges,
    }


def _write_plan(output_dir: Path, selected: GlobalTileIndex, args, estimate: dict) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    plan_path = output_dir / "global_region_plan.json"
    build_command = [
        "python",
        "-B",
        "prepare_global_region.py",
        "--index",
        str(args.index),
        "--store",
        str(args.store),
        "--output-dir",
        str(args.output_dir),
    ]
    if args.bounds:
        build_command += ["--bounds", *[str(value) for value in args.bounds]]
    for tile_id in args.tile_id or []:
        build_command += ["--tile-id", tile_id]
    if args.num_samples is not None:
        build_command += ["--num-samples", str(args.num_samples)]
    if args.roadmap_max_neighbors is not None:
        build_command += ["--roadmap-max-neighbors", str(args.roadmap_max_neighbors)]
    build_command += ["--build-local", "--build-inter", "--smoke"]

    plan = {
        "store": str(args.store),
        "selected_index": str(output_dir / "selected_tile_index.json"),
        "manifest": str(output_dir / "selected_manifest.json"),
        "bounds": selected.coverage_bounds(),
        "estimate": estimate,
        "tile_ids": [tile.tile_id for tile in selected.tiles],
        "recommended_command": build_command,
    }
    with open(plan_path, "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2, sort_keys=True)
    return plan_path


def _print_store_summary(store_path: str | Path) -> None:
    summary = store_summary(store_path)
    bounds = summary.get("coverage_bounds")
    bounds_text = "none" if bounds is None else f"{bounds[0]:.6f},{bounds[1]:.6f},{bounds[2]:.6f},{bounds[3]:.6f}"
    print(
        f"[REGION] store summary | tiles={summary['tile_count']} "
        f"nodes={summary['node_count']} edges={summary['edge_count']} bounds={bounds_text}"
    )


def _run_smoke(args) -> pd.DataFrame:
    smoke_dir = Path(args.output_dir) / "hot_smoke"
    smoke_args = SimpleNamespace(
        store=str(args.store),
        missions=int(args.smoke_missions),
        seed=int(args.seed),
        min_distance_km=float(args.min_distance_km),
        output_dir=str(smoke_dir),
        backend=str(args.backend),
    )
    print(
        f"[REGION] hot smoke basliyor | missions={smoke_args.missions} "
        f"backend={smoke_args.backend} output={smoke_dir}"
    )
    return global_hot_runner.run_hot_benchmark(smoke_args)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Select a regional subset of 1x1 DEM tiles, initialize/build a global SQLite roadmap, "
            "and optionally run a hot-service smoke test."
        )
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--dem-dir", help="Directory containing GeoTIFF DEM tiles")
    source.add_argument("--index", help="Existing global tile index JSON")
    parser.add_argument("--store", default="global_region.sqlite", help="Output regional roadmap SQLite")
    parser.add_argument("--output-dir", default="global_region_build", help="Plan, manifest, and smoke output directory")
    parser.add_argument("--bounds", nargs=4, type=float, metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    parser.add_argument("--tile-id", action="append", help="Keep only this tile id; can be repeated")
    parser.add_argument("--flat", action="store_true", help="Do not scan DEM subdirectories when using --dem-dir")
    parser.add_argument("--build-local", action="store_true", help="Build selected tile-local PRM graphs")
    parser.add_argument("--build-inter", action="store_true", help="Build inter-tile edges after local graphs")
    parser.add_argument("--overwrite", action="store_true", help="Clear existing selected graph rows before rebuild")
    parser.add_argument("--num-samples", type=int, help="Override PRM sample count per raster tile")
    parser.add_argument("--roadmap-max-neighbors", type=int, help="Override PRM max neighbor attempts")
    parser.add_argument("--inter-radius-m", type=float, default=40_000.0)
    parser.add_argument("--inter-max-source-nodes", type=int, default=128)
    parser.add_argument("--inter-max-edges-per-node", type=int, default=4)
    parser.add_argument("--inter-limit-pairs", type=int)
    parser.add_argument("--smoke", action="store_true", help="Run global_hot_runner after build")
    parser.add_argument("--smoke-missions", type=int, default=5)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--min-distance-km", type=float, default=80.0)
    parser.add_argument("--backend", choices=("array_astar", "array_dijkstra", "networkx_astar"), default="array_astar")
    args = parser.parse_args()

    bounds = _parse_bounds(args.bounds)
    if args.dem_dir:
        index = GlobalTileIndex.scan(args.dem_dir, recursive=not args.flat)
    else:
        index = GlobalTileIndex.load(args.index)

    selected = _select_tiles(index, bounds, set(args.tile_id) if args.tile_id else None)
    if not selected.tiles:
        raise RuntimeError("Secilen bolge icin DEM tile bulunamadi. --bounds veya --tile-id degerlerini kontrol edin.")

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    selected_index_path = output_dir / "selected_tile_index.json"
    manifest_path = output_dir / "selected_manifest.json"
    selected.save(selected_index_path)
    write_manifest(selected, manifest_path)

    print("[REGION] selected coverage")
    print_index_summary(selected)
    estimate = _estimate_build(selected, args.num_samples, args.roadmap_max_neighbors)
    plan_path = _write_plan(output_dir, selected, args, estimate)
    print(
        f"[REGION] estimate | tiles={estimate['tile_count']} "
        f"samples_per_tile={estimate['samples_per_tile']} "
        f"estimated_nodes={estimate['estimated_nodes']} "
        f"estimated_local_edges={estimate['estimated_local_edges']}"
    )
    print(f"[REGION] plan written: {plan_path}")

    init_store(selected, args.store)
    if args.build_local:
        build_local_tiles(
            selected,
            args.store,
            overwrite=args.overwrite,
            num_samples=args.num_samples,
            roadmap_max_neighbors=args.roadmap_max_neighbors,
        )
        _print_store_summary(args.store)
    if args.build_inter:
        result = build_inter_tile_edges(
            selected,
            args.store,
            connection_radius_m=args.inter_radius_m,
            max_source_nodes=args.inter_max_source_nodes,
            max_edges_per_node=args.inter_max_edges_per_node,
            overwrite=args.overwrite,
            limit_pairs=args.inter_limit_pairs,
        )
        print(
            f"[REGION] inter-tile done | pairs={result['pair_count']} "
            f"checked={result['checked_edges']} accepted={result['accepted_edges']}"
        )
        _print_store_summary(args.store)
    if args.smoke:
        if not args.build_local and store_summary(args.store)["node_count"] == 0:
            raise RuntimeError("--smoke icin store icinde node yok; once --build-local calistirin.")
        _run_smoke(args)

    print("[REGION] complete.")


if __name__ == "__main__":
    main()
