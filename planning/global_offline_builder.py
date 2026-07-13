from __future__ import annotations

import sqlite3
from contextlib import closing
from dataclasses import replace
from pathlib import Path

import math
import numpy as np
from scipy.spatial import KDTree
from pyproj import CRS, Transformer

import build_roadmap
import pipeline_config
from TerrainMap3D import TerrainMap3D
from global_graph_store import (
    clear_inter_tile_edges,
    clear_tile_graph,
    insert_inter_tile_edges,
    insert_tile_graph,
    load_built_tile_rows,
    load_tile_nodes,
    set_tile_status,
)
from global_tile_index import GlobalTileIndex, RasterTileMetadata
from pipeline_config import CONFIG, derive_roadmap_settings


def make_global_build_config(
    num_samples: int | None = None,
    roadmap_max_neighbors: int | None = None,
    roadmap_skip_los_validation: bool | None = None,
):
    """Config for static global preprocessing.

    Mission-time restricted areas are intentionally excluded here; they are
    handled online by dynamic edge masking.
    """

    return replace(
        CONFIG,
        restricted_geojson_path=None,
        num_samples=num_samples if num_samples is not None else CONFIG.num_samples,
        roadmap_max_neighbors=(
            roadmap_max_neighbors
            if roadmap_max_neighbors is not None
            else CONFIG.roadmap_max_neighbors
        ),
        roadmap_skip_los_validation=(
            bool(roadmap_skip_los_validation)
            if roadmap_skip_los_validation is not None
            else bool(CONFIG.roadmap_skip_los_validation)
        ),
        tiled_planning_enabled=False,
        launch_visualizer=False,
    )


def _apply_config(config) -> None:
    pipeline_config.CONFIG = config
    build_roadmap.CONFIG = config


def _terrain_kwargs(config):
    return {
        "clearance_margin": config.clearance_margin,
        "gamma_max_deg": config.gamma_max_deg,
        "horizontal_safety_distance": config.effective_horizontal_safety_distance_m,
        "restricted_geojson_path": None,
        "restricted_area_height": None,
    }


def _lonlat_by_local_id(terrain: TerrainMap3D, nodes) -> dict[int, tuple[float, float]]:
    dst_crs = CRS.from_user_input(terrain.dst_crs)
    transformer = Transformer.from_crs(dst_crs, CRS.from_epsg(4326), always_xy=True)
    out = {}
    for local_id, coord in enumerate(nodes):
        lon, lat = transformer.transform(float(coord[0]), float(coord[1]))
        out[int(local_id)] = (float(lon), float(lat))
    return out


def build_one_raster_tile(
    index: GlobalTileIndex,
    tile: RasterTileMetadata,
    store_path: str | Path,
    config,
    overwrite: bool = False,
) -> dict:
    raster_path = index.resolve_path(tile)
    if not raster_path.exists():
        set_tile_status(store_path, tile.tile_id, "missing")
        raise FileNotFoundError(f"DEM tile not found: {raster_path}")

    if overwrite:
        clear_tile_graph(store_path, tile.tile_id)

    set_tile_status(store_path, tile.tile_id, "building")
    _apply_config(config)
    terrain = TerrainMap3D(str(raster_path), **_terrain_kwargs(config))
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    settings = derive_roadmap_settings(terrain, config)
    terrain.safe_cruise_ceiling = settings["safe_cruise_ceiling"]

    print(
        f"[GLOBAL TILE] {tile.tile_id} PRM build | "
        f"samples={settings['num_samples']} radius={settings['connection_radius']:.1f}m "
        f"max_neighbors={settings['max_neighbors']}"
    )
    seed = int(config.roadmap_seed) + sum((idx + 1) * ord(ch) for idx, ch in enumerate(tile.tile_id))
    nodes, graph = build_roadmap._build_prm_for_terrain(terrain, settings, seed=seed)
    lonlat = _lonlat_by_local_id(terrain, nodes)
    result = insert_tile_graph(
        store_path,
        tile.tile_id,
        nodes,
        graph,
        lonlat_by_local_id=lonlat,
        metric_crs=str(terrain.dst_crs),
    )
    print(
        f"[GLOBAL TILE] {tile.tile_id} stored | "
        f"nodes={result['node_count']} edges={result['edge_count']}"
    )
    return {
        "tile_id": tile.tile_id,
        "path": str(raster_path),
        **result,
    }


def build_local_tiles(
    index: GlobalTileIndex,
    store_path: str | Path,
    limit: int | None = None,
    tile_ids: set[str] | None = None,
    overwrite: bool = False,
    num_samples: int | None = None,
    roadmap_max_neighbors: int | None = None,
) -> list[dict]:
    config = make_global_build_config(
        num_samples=num_samples,
        roadmap_max_neighbors=roadmap_max_neighbors,
    )
    selected = [
        tile for tile in index.tiles
        if tile_ids is None or tile.tile_id in tile_ids
    ]
    if limit is not None:
        selected = selected[:max(0, int(limit))]

    existing_built = {
        row["tile_id"]: row
        for row in load_built_tile_rows(store_path)
    }
    results = []
    for idx, tile in enumerate(selected, start=1):
        if not overwrite and tile.tile_id in existing_built:
            row = existing_built[tile.tile_id]
            print(
                f"[GLOBAL TILE] {idx}/{len(selected)} {tile.tile_id} SKIP | "
                f"already built nodes={row['node_count']} edges={row['edge_count']} "
                "(use --overwrite to rebuild)"
            )
            results.append({
                "tile_id": tile.tile_id,
                "path": str(index.resolve_path(tile)),
                "node_count": row["node_count"],
                "edge_count": row["edge_count"],
                "skipped": True,
            })
            continue
        print(f"[GLOBAL TILE] {idx}/{len(selected)} {tile.tile_id}")
        results.append(build_one_raster_tile(index, tile, store_path, config, overwrite=overwrite))
    return results


def _pair_metric_crs(tile_a: dict, tile_b: dict) -> CRS:
    lon0 = (tile_a["west"] + tile_a["east"] + tile_b["west"] + tile_b["east"]) / 4.0
    lat0 = (tile_a["south"] + tile_a["north"] + tile_b["south"] + tile_b["north"]) / 4.0
    return CRS.from_proj4(f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +units=m +no_defs")


def _project_nodes(nodes: list[dict], transformer: Transformer) -> np.ndarray:
    points = []
    for node in nodes:
        if node["lon"] is None or node["lat"] is None:
            points.append((np.nan, np.nan))
            continue
        x, y = transformer.transform(node["lon"], node["lat"])
        points.append((float(x), float(y)))
    return np.asarray(points, dtype=float)


def _tile_rows_touch(tile_a: dict, tile_b: dict, eps: float = 1e-6) -> bool:
    horizontal_touch = (
        abs(tile_a["east"] - tile_b["west"]) <= eps
        or abs(tile_b["east"] - tile_a["west"]) <= eps
    ) and tile_a["south"] < tile_b["north"] - eps and tile_a["north"] > tile_b["south"] + eps
    vertical_touch = (
        abs(tile_a["north"] - tile_b["south"]) <= eps
        or abs(tile_b["north"] - tile_a["south"]) <= eps
    ) and tile_a["west"] < tile_b["east"] - eps and tile_a["east"] > tile_b["west"] + eps
    overlap_touch = (
        tile_a["west"] < tile_b["east"] - eps
        and tile_a["east"] > tile_b["west"] + eps
        and tile_a["south"] < tile_b["north"] - eps
        and tile_a["north"] > tile_b["south"] + eps
    )
    return horizontal_touch or vertical_touch or overlap_touch


def _terrain_for_tile(index: GlobalTileIndex, tile_row: dict, config, cache: dict[str, TerrainMap3D]) -> TerrainMap3D:
    tile_id = tile_row["tile_id"]
    if tile_id in cache:
        return cache[tile_id]
    tile_meta = index.by_id[tile_id]
    terrain = TerrainMap3D(str(index.resolve_path(tile_meta)), **_terrain_kwargs(config))
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    settings = derive_roadmap_settings(terrain, config)
    terrain.safe_cruise_ceiling = settings["safe_cruise_ceiling"]
    cache[tile_id] = terrain
    return terrain


def _height_at_lonlat(terrain: TerrainMap3D, lon: float, lat: float) -> float:
    transformer = getattr(terrain, "_global_builder_wgs84_transformer", None)
    if transformer is None:
        transformer = Transformer.from_crs(CRS.from_epsg(4326), CRS.from_user_input(terrain.dst_crs), always_xy=True)
        terrain._global_builder_wgs84_transformer = transformer
    x, y = transformer.transform(float(lon), float(lat))
    return float(terrain.get_height(x, y))


def _segment_is_valid_lonlat(
    node_a: dict,
    node_b: dict,
    terrain_a: TerrainMap3D,
    terrain_b: TerrainMap3D,
    config,
    horizontal_length_m: float,
) -> bool:
    dz = float(node_b["z"]) - float(node_a["z"])
    gamma = math.atan2(dz, max(horizontal_length_m, 1e-6))
    if abs(gamma) > math.radians(float(config.gamma_max_deg)):
        return False
    if config.absolute_altitude_ceiling_msl is not None:
        if node_a["z"] > config.absolute_altitude_ceiling_msl or node_b["z"] > config.absolute_altitude_ceiling_msl:
            return False

    if bool(getattr(config, "roadmap_skip_los_validation", False)):
        return True

    step_m = 250.0
    steps = max(1, int(horizontal_length_m / step_m))
    for i in range(steps + 1):
        t = i / steps
        lon = float(node_a["lon"]) + t * (float(node_b["lon"]) - float(node_a["lon"]))
        lat = float(node_a["lat"]) + t * (float(node_b["lat"]) - float(node_a["lat"]))
        z = float(node_a["z"]) + t * dz
        heights = []
        for terrain in (terrain_a, terrain_b):
            h = _height_at_lonlat(terrain, lon, lat)
            if math.isfinite(h):
                heights.append(h)
        if not heights:
            return False
        if z <= max(heights) + float(config.clearance_margin):
            return False
    return True


def _candidate_pairs_for_tiles(
    nodes_a: list[dict],
    nodes_b: list[dict],
    transformer: Transformer,
    connection_radius_m: float,
    max_source_nodes: int,
    max_edges_per_node: int,
) -> list[tuple[int, int, float]]:
    points_a = _project_nodes(nodes_a, transformer)
    points_b = _project_nodes(nodes_b, transformer)
    valid_a = np.isfinite(points_a).all(axis=1)
    valid_b = np.isfinite(points_b).all(axis=1)
    if not np.any(valid_a) or not np.any(valid_b):
        return []

    b_indices = np.flatnonzero(valid_b)
    b_points = points_b[b_indices]
    tree_b = KDTree(b_points)

    ranked_sources = []
    for local_idx in np.flatnonzero(valid_a):
        dist, _ = tree_b.query(points_a[local_idx], k=1)
        if float(dist) > float(connection_radius_m):
            continue
        ranked_sources.append((float(dist), int(local_idx)))
    ranked_sources.sort(key=lambda item: item[0])

    pairs = []
    for _, local_a in ranked_sources[:max_source_nodes]:
        nearby = tree_b.query_ball_point(points_a[local_a], r=float(connection_radius_m))
        nearby.sort(key=lambda idx: float(np.linalg.norm(b_points[idx] - points_a[local_a])))
        for idx in nearby[:max_edges_per_node]:
            local_b = int(b_indices[int(idx)])
            length_m = float(np.linalg.norm(points_b[local_b] - points_a[local_a]))
            pairs.append((local_a, local_b, length_m))
    return pairs


def _existing_inter_tile_edge_count(store_path: str | Path) -> int:
    with closing(sqlite3.connect(store_path)) as conn:
        row = conn.execute("SELECT COUNT(*) FROM edges WHERE edge_type = 'inter_tile'").fetchone()
    return int(row[0])


def _neighbor_tile_pairs(built_tiles: list[dict], eps: float = 1e-6) -> list[tuple[dict, dict]]:
    """Return physically adjacent tile pairs without scanning every pair.

    Sorting by west bound lets us stop once candidate tiles start strictly east
    of the active tile. The final `_tile_rows_touch` check preserves the exact
    adjacency rule used by inter-tile edge construction.
    """
    tiles = sorted(
        built_tiles,
        key=lambda tile: (float(tile["west"]), float(tile["south"]), str(tile["tile_id"])),
    )
    pair_rows = []
    for i, tile_a in enumerate(tiles):
        east_limit = float(tile_a["east"]) + eps
        for tile_b in tiles[i + 1:]:
            if float(tile_b["west"]) > east_limit:
                break
            if not _tile_rows_touch(tile_a, tile_b):
                continue
            pair_rows.append((tile_a, tile_b))
    return pair_rows


def build_inter_tile_edges(
    index: GlobalTileIndex,
    store_path: str | Path,
    connection_radius_m: float = 40_000.0,
    max_source_nodes: int = 128,
    max_edges_per_node: int = 4,
    overwrite: bool = False,
    limit_pairs: int | None = None,
    roadmap_skip_los_validation: bool | None = None,
) -> dict:
    config = make_global_build_config(roadmap_skip_los_validation=roadmap_skip_los_validation)
    _apply_config(config)
    built_tiles = load_built_tile_rows(store_path)
    if overwrite:
        clear_inter_tile_edges(store_path)
    else:
        existing_inter_edges = _existing_inter_tile_edge_count(store_path)
        if existing_inter_edges > 0:
            print(
                f"[GLOBAL INTER] SKIP | existing inter-tile edges={existing_inter_edges} "
                "(use --overwrite to rebuild)"
            )
            return {
                "pair_count": 0,
                "checked_edges": 0,
                "accepted_edges": 0,
                "inserted_edges": 0,
                "skipped_existing_edges": existing_inter_edges,
            }

    pair_rows = _neighbor_tile_pairs(built_tiles)
    if limit_pairs is not None:
        pair_rows = pair_rows[:max(0, int(limit_pairs))]

    terrain_cache = {}
    inserted_total = 0
    checked_total = 0
    accepted_total = 0
    for pair_index, (tile_a, tile_b) in enumerate(pair_rows, start=1):
        nodes_a = load_tile_nodes(store_path, tile_a["tile_id"])
        nodes_b = load_tile_nodes(store_path, tile_b["tile_id"])
        pair_crs = _pair_metric_crs(tile_a, tile_b)
        transformer = Transformer.from_crs(CRS.from_epsg(4326), pair_crs, always_xy=True)
        candidates = _candidate_pairs_for_tiles(
            nodes_a,
            nodes_b,
            transformer,
            connection_radius_m=connection_radius_m,
            max_source_nodes=max_source_nodes,
            max_edges_per_node=max_edges_per_node,
        )
        terrain_a = _terrain_for_tile(index, tile_a, config, terrain_cache)
        terrain_b = _terrain_for_tile(index, tile_b, config, terrain_cache)
        rows = []
        for local_a, local_b, horizontal_length_m in candidates:
            checked_total += 1
            node_a = nodes_a[local_a]
            node_b = nodes_b[local_b]
            if not _segment_is_valid_lonlat(node_a, node_b, terrain_a, terrain_b, config, horizontal_length_m):
                continue
            length_3d = math.sqrt(horizontal_length_m ** 2 + (float(node_b["z"]) - float(node_a["z"])) ** 2)
            weight = build_roadmap.compute_edge_energy_cost(
                [0.0, 0.0, float(node_a["z"])],
                [horizontal_length_m, 0.0, float(node_b["z"])],
                config.roadmap_energy_params,
                v_cruise=config.v_cruise,
            )
            rows.append((
                int(node_a["node_id"]),
                int(node_b["node_id"]),
                float(weight),
                float(length_3d),
                f"{tile_a['tile_id']}|{tile_b['tile_id']}",
            ))
        inserted = insert_inter_tile_edges(store_path, rows)
        inserted_total += inserted
        accepted_total += len(rows)
        print(
            f"[GLOBAL INTER] {pair_index}/{len(pair_rows)} "
            f"{tile_a['tile_id']} <-> {tile_b['tile_id']} | "
            f"checked={len(candidates)} accepted={len(rows)} inserted={inserted}"
        )

    return {
        "pair_count": len(pair_rows),
        "checked_edges": checked_total,
        "accepted_edges": accepted_total,
        "inserted_edges": inserted_total,
    }
