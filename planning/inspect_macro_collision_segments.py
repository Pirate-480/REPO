from __future__ import annotations

import argparse
import json
import sqlite3
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection
from shapely.geometry import LineString, Point, box

from global_corridor_loader import unpack_csr
from global_terrain import GlobalTerrainMosaic


DEFAULT_INPUTS = {
    12: "planning/benchmark_outputs/macro_guided_40km_m12.json",
    28: "planning/benchmark_outputs/macro_guided_40km_m28.json",
    37: "planning/benchmark_outputs/macro_guided_40km_m37.json",
}


def failed_segments(result):
    """Use only the last failed leg: it is the corridor the session could not cross."""
    failures = [leg for leg in result["history"] if leg["status"] == "NoSafeRawPathError"]
    if not failures:
        return [], None
    failed = failures[-1]
    segments = []
    for example in failed["details"]["raw"]["examples"]:
        if example[0] == "segment":
            segments.append(np.asarray(example[2], dtype=float))
        elif example[0] == "point":
            point = np.asarray(example[2], dtype=float)
            segments.append(np.vstack((point, point)))
    return segments, failed


def zone_diagnosis(segments, zones, terrain):
    output = []
    for index, segment in enumerate(segments):
        line = LineString(segment[:, :2])
        samples = np.linspace(0.0, 1.0, 81)
        xy = segment[0, :2] + (segment[1, :2] - segment[0, :2]) * samples[:, None]
        flight_z = segment[0, 2] + (segment[1, 2] - segment[0, 2]) * samples
        ground_z = np.asarray([terrain.get_height(float(x), float(y)) for x, y in xy])
        hits = []
        for zone_id, zone in zones:
            hits.append({
                "zone_id": zone_id,
                "intersects": bool(line.intersects(zone)),
                "distance_m": float(line.distance(zone)),
            })
        def finite_or_none(value):
            return float(value) if np.isfinite(value) else None
        output.append({
            "segment_index": index,
            "coordinates_xyz": segment.tolist(),
            "length_m": float(line.length),
            "terrain_profile": {
                "max_ground_m": finite_or_none(np.max(ground_z)),
                "min_ground_m": finite_or_none(np.min(ground_z)),
                "min_raw_clearance_m": finite_or_none(np.min(flight_z - ground_z)),
                "max_raw_clearance_m": finite_or_none(np.max(flight_z - ground_z)),
            },
            "zone_hits": hits,
        })
    return output


def render(mission, segments, zones, terrain, conn, output):
    points = np.vstack(segments)
    pad = 6000.0
    xmin, ymin = points[:, :2].min(axis=0) - pad
    xmax, ymax = points[:, :2].max(axis=0) + pad
    extent = box(xmin, ymin, xmax, ymax)
    fig, ax = plt.subplots(figsize=(10, 8))
    tile_paths = {tile["tile_id"]: terrain._resolve_tile_path(tile) for tile in terrain.tiles}
    node_count = edge_count = 0
    for tile_id, _path, west, south, east, north in conn.execute(
        "SELECT tile_id,path,west,south,east,north FROM raster_tiles"
    ):
        tx0, ty0 = terrain.transformer.transform(west, south)
        tx1, ty1 = terrain.transformer.transform(east, north)
        if not extent.intersects(box(tx0, ty0, tx1, ty1)):
            continue
        import rasterio
        with rasterio.open(tile_paths[tile_id]) as dataset:
            dem = dataset.read(1, out_shape=(min(500, dataset.height), min(500, dataset.width)), masked=True)
        ax.imshow(dem, extent=(tx0, tx1, ty0, ty1), origin="upper", cmap="terrain", alpha=.86, zorder=0)
        blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id=?", (tile_id,)).fetchone()[0]
        _ids, coords, _lons, _lats, offsets, targets, *_rest = unpack_csr(blob)
        inside = (coords[:, 0] >= xmin) & (coords[:, 0] <= xmax) & (coords[:, 1] >= ymin) & (coords[:, 1] <= ymax)
        indices = np.flatnonzero(inside)
        node_count += len(indices)
        stride = max(1, len(indices) // 5000)
        ax.scatter(coords[indices[::stride], 0], coords[indices[::stride], 1], s=2, c="black", alpha=.28, zorder=2)
        edge_segments = []
        for source in indices[::max(1, len(indices) // 800)]:
            for target in targets[offsets[source]:offsets[source + 1]][:3]:
                edge_segments.append([coords[source, :2], coords[target, :2]])
        if edge_segments:
            ax.add_collection(LineCollection(edge_segments, colors="black", linewidths=.2, alpha=.16, zorder=1))
            edge_count += len(edge_segments)
    for zone_id, zone in zones:
        if zone.intersects(extent):
            x, y = zone.exterior.xy
            ax.fill(x, y, color="red", alpha=.18, zorder=3)
            anchor = zone.representative_point()
            ax.text(anchor.x, anchor.y, zone_id, fontsize=7, color="darkred", zorder=6)
    for index, segment in enumerate(segments):
        if np.allclose(segment[0, :2], segment[1, :2]):
            ax.scatter(segment[0, 0], segment[0, 1], s=70, c="magenta", marker="x", zorder=7)
        else:
            ax.plot(segment[:, 0], segment[:, 1], color="magenta", linewidth=3, zorder=7, label="raw collision" if index == 0 else None)
        midpoint = segment[:, :2].mean(axis=0)
        ax.text(midpoint[0], midpoint[1], f"S{index}", color="white", fontsize=9, weight="bold", zorder=8,
                bbox={"facecolor": "magenta", "alpha": .8, "pad": 1})
    ax.set(xlim=(xmin, xmax), ylim=(ymin, ymax), aspect="equal",
           title=f"Mission {mission}: raw-path terrain collision segments")
    ax.text(.01, .01, f"PRM nodes in view: {node_count}\nSampled local edges: {edge_count}\nMagenta: rejected raw segments",
            transform=ax.transAxes, fontsize=8, bbox={"facecolor": "white", "alpha": .85})
    if ax.images:
        fig.colorbar(ax.images[0], ax=ax, label="DEM elevation (m)")
    fig.savefig(output, dpi=180, bbox_inches="tight")
    plt.close(fig)
    return {"prm_nodes_in_view": node_count, "sampled_edges": edge_count, "image": str(output)}


def run(args):
    source = json.loads(Path(args.benchmark_input).read_text(encoding="utf-8"))
    store = source["configuration"]["store"]
    terrain = GlobalTerrainMosaic(store)
    terrain.altitude_ceiling = 2400.0
    zones = []
    for zone in source["zones"]:
        x, y = terrain.transformer.transform(*zone["center_lonlat"])
        zones.append((zone["zone_id"], Point(x, y).buffer(zone["radius_m"])))
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    findings = {"missions": {}}
    with sqlite3.connect(store) as conn:
        for mission, input_path in DEFAULT_INPUTS.items():
            data = json.loads(Path(input_path).read_text(encoding="utf-8"))
            result = data["results"][0]
            segments, failed = failed_segments(result)
            diagnosis = zone_diagnosis(segments, zones, terrain)
            any_zone_hit = any(hit["intersects"] for item in diagnosis for hit in item["zone_hits"])
            image = out / f"mission_{mission}_raw_collision_segments.png"
            visual = render(mission, segments, zones, terrain, conn, image) if segments else {}
            findings["missions"][str(mission)] = {
                "last_failed_waypoint_tile": failed.get("waypoint_tile") if failed else None,
                "raw_reason": failed.get("reason") if failed else None,
                "zone_intersects_failed_segments": any_zone_hit,
                "segments": diagnosis,
                "visual": visual,
            }
    (out / "findings.json").write_text(json.dumps(findings, indent=2), encoding="utf-8")
    lines = ["# Focused Raw-Collision Inspection", ""]
    for mission, item in findings["missions"].items():
        classification = "zone-intersecting collision" if item["zone_intersects_failed_segments"] else "zone-independent terrain collision"
        lines.extend([
            f"## Mission {mission}", "",
            f"- Classification: `{classification}`",
            f"- Failed waypoint tile: `{item['last_failed_waypoint_tile']}`",
            f"- Image: `{Path(item['visual'].get('image', '')).name}`",
            f"- PRM nodes in focused view: `{item['visual'].get('prm_nodes_in_view', 0)}`",
            "",
        ])
    (out / "index.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(findings, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--benchmark-input", default="planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/summary.json")
    parser.add_argument("--output", default="planning/benchmark_outputs/macro_collision_inspection")
    run(parser.parse_args())


if __name__ == "__main__":
    main()
