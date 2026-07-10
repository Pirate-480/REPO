from __future__ import annotations

import argparse
import json
from pathlib import Path

from global_graph_store import init_global_graph_store, set_metadata, store_summary, upsert_raster_tiles
from global_offline_builder import build_inter_tile_edges, build_local_tiles
from global_tile_index import GlobalTileIndex
from materialize_compact_csr_store import materialize_compact_csr_store


def build_or_load_index(args) -> GlobalTileIndex:
    if args.index and Path(args.index).exists() and not args.rescan:
        return GlobalTileIndex.load(args.index)

    if not args.dem_dir:
        raise ValueError("--dem-dir is required when no existing --index is supplied")
    index = GlobalTileIndex.scan(args.dem_dir, recursive=not args.flat)
    if args.index:
        index.save(args.index)
    return index


def print_index_summary(index: GlobalTileIndex) -> None:
    summary = index.summary()
    print(f"[GLOBAL] DEM tile count: {summary['tile_count']}")
    print(f"[GLOBAL] DEM total size: {summary['total_size_bytes'] / (1024 ** 3):.3f} GiB")
    if summary["coverage_bounds"] is not None:
        west, south, east, north = summary["coverage_bounds"]
        print(
            "[GLOBAL] coverage lon/lat: "
            f"west={west:.6f}, south={south:.6f}, east={east:.6f}, north={north:.6f}"
        )


def write_manifest(index: GlobalTileIndex, path: str | Path) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    manifest = {
        "version": 1,
        "summary": index.summary(),
        "tiles": [
            {
                "tile_id": tile.tile_id,
                "path": tile.path,
                "bounds": [tile.west, tile.south, tile.east, tile.north],
                "shape": [tile.height, tile.width],
                "crs": tile.crs,
            }
            for tile in index.tiles
        ],
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, sort_keys=True)
    print(f"[GLOBAL] build manifest written: {path}")


def init_store(index: GlobalTileIndex, store_path: str | Path) -> None:
    init_global_graph_store(store_path)
    upsert_raster_tiles(store_path, index.tiles)
    set_metadata(store_path, tile_index_root=index.root, build_stage="indexed")
    summary = store_summary(store_path)
    print(
        f"[GLOBAL] graph store ready: {store_path} | "
        f"tiles={summary['tile_count']} nodes={summary['node_count']} edges={summary['edge_count']}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Prepare the offline global roadmap pipeline. This first stage indexes "
            "1x1 GeoTIFF DEM tiles and initializes the persistent graph database."
        )
    )
    parser.add_argument("--dem-dir", help="Directory containing .tif/.tiff DEM tiles")
    parser.add_argument("--index", default="global_tile_index.json", help="Tile index JSON path")
    parser.add_argument("--store", default="global_roadmap.sqlite", help="Global graph SQLite path")
    parser.add_argument("--manifest", default="global_build_manifest.json", help="Dry-run manifest path")
    parser.add_argument("--flat", action="store_true", help="Do not scan DEM subdirectories")
    parser.add_argument("--rescan", action="store_true", help="Force re-scan even if --index exists")
    parser.add_argument("--dry-run", action="store_true", help="Only write index/manifest; do not touch graph store")
    parser.add_argument("--build-local", action="store_true", help="Build and store tile-local PRM graphs")
    parser.add_argument("--limit", type=int, help="Build at most N DEM tiles")
    parser.add_argument("--tile-id", action="append", help="Build only this tile id; can be repeated")
    parser.add_argument("--overwrite", action="store_true", help="Clear existing graph rows for selected tiles before build")
    parser.add_argument("--num-samples", type=int, help="Override PRM sample count per raster tile")
    parser.add_argument("--roadmap-max-neighbors", type=int, help="Override PRM max neighbor attempts")
    parser.add_argument("--build-inter", action="store_true", help="Build offline inter-tile edges between built neighbor tiles")
    parser.add_argument("--inter-radius-m", type=float, default=40_000.0, help="Inter-tile candidate connection radius")
    parser.add_argument("--inter-max-source-nodes", type=int, default=128, help="Max source nodes checked per tile pair")
    parser.add_argument("--inter-max-edges-per-node", type=int, default=4, help="Max candidate edges per source node")
    parser.add_argument("--inter-limit-pairs", type=int, help="Build at most N neighbor tile pairs")
    parser.add_argument(
        "--compact-store",
        help="Write a compact CSR runtime SQLite after build; copies metadata, raster_tiles, tile_adjacency, tile_graphs only",
    )
    parser.add_argument("--overwrite-compact", action="store_true", help="Replace existing --compact-store output")
    args = parser.parse_args()

    index = build_or_load_index(args)
    print_index_summary(index)
    if args.index:
        index.save(args.index)
        print(f"[GLOBAL] tile index written: {args.index}")
    if args.manifest:
        write_manifest(index, args.manifest)
    if not args.dry_run:
        init_store(index, args.store)
    if args.build_local:
        results = build_local_tiles(
            index,
            args.store,
            limit=args.limit,
            tile_ids=set(args.tile_id) if args.tile_id else None,
            overwrite=args.overwrite,
            num_samples=args.num_samples,
            roadmap_max_neighbors=args.roadmap_max_neighbors,
        )
        summary = store_summary(args.store)
        print(
            f"[GLOBAL] local PRM stage complete | built_tiles={len(results)} "
            f"store_nodes={summary['node_count']} store_edges={summary['edge_count']}"
        )
    if args.build_inter:
        result = build_inter_tile_edges(
            index,
            args.store,
            connection_radius_m=args.inter_radius_m,
            max_source_nodes=args.inter_max_source_nodes,
            max_edges_per_node=args.inter_max_edges_per_node,
            overwrite=args.overwrite,
            limit_pairs=args.inter_limit_pairs,
        )
        summary = store_summary(args.store)
        print(
            f"[GLOBAL] inter-tile stage complete | pairs={result['pair_count']} "
            f"checked={result['checked_edges']} accepted={result['accepted_edges']} "
            f"store_edges={summary['edge_count']}"
        )
    if args.compact_store:
        result = materialize_compact_csr_store(
            args.store,
            args.compact_store,
            overwrite=bool(args.overwrite_compact),
        )
        print(
            f"[GLOBAL] compact CSR store complete | "
            f"csr_tiles={result['tile_graph_count']} "
            f"csr_blob={result['tile_graph_bytes'] / (1024 ** 3):.3f} GiB "
            f"file={result['file_bytes'] / (1024 ** 3):.3f} GiB "
            f"path={result['compact']}"
        )

    print("[GLOBAL] stage complete.")


if __name__ == "__main__":
    main()
