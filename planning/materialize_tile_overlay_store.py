from __future__ import annotations

"""Create a disposable CSR store with one isolated adaptive-tile overlay."""

import argparse
import json
import sqlite3
from pathlib import Path

import numpy as np

from global_corridor_loader import unpack_csr
from global_terrain import GlobalTerrainMosaic
from migrate_to_csr import pack_csr


def _build_offsets(node_count: int, edge_u: np.ndarray, edge_v: np.ndarray):
    directed_u = np.concatenate((edge_u, edge_v)).astype(np.int32)
    directed_v = np.concatenate((edge_v, edge_u)).astype(np.int32)
    order = np.lexsort((directed_v, directed_u))
    directed_u, directed_v = directed_u[order], directed_v[order]
    offsets = np.zeros(node_count + 1, dtype=np.int32)
    offsets[1:] = np.cumsum(np.bincount(directed_u, minlength=node_count))
    return offsets, directed_v


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--experiment", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    source, output = Path(args.source), Path(args.output)
    if output.exists():
        raise FileExistsError(f"Refusing to overwrite existing experiment store: {output}")
    experiment = Path(args.experiment)
    summary = json.loads((experiment / "summary.json").read_text(encoding="utf-8"))
    overlay = np.load(experiment / "overlay.npz")
    tile_id = summary["tile_id"]

    output.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(source) as source_conn, sqlite3.connect(output) as output_conn:
        source_conn.backup(output_conn)
        row = output_conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()
        if row is None:
            raise ValueError(f"tile not found: {tile_id}")
        _ids, _coords, _lons, _lats, _offsets, _targets, _weights, border_u, border_v, border_w = unpack_csr(row[0])
        node_ids = overlay["node_ids"].astype(np.int32)
        coords = overlay["coords"].astype(np.float32)
        edge_u = overlay["safe_edge_u"].astype(np.int32)
        edge_v = overlay["safe_edge_v"].astype(np.int32)
        terrain = GlobalTerrainMosaic(source, cache_size=1)
        lonlat = np.asarray([terrain._xy_to_lonlat(point[0], point[1]) for point in coords], dtype=float)
        offsets, targets = _build_offsets(len(coords), edge_u, edge_v)
        weights = np.linalg.norm(coords[edge_u] - coords[edge_v], axis=1).astype(np.float32)
        directed_weights = np.concatenate((weights, weights))
        order = np.lexsort((np.concatenate((edge_v, edge_u)), np.concatenate((edge_u, edge_v))))
        blob = pack_csr(node_ids, coords, lonlat[:, 0], lonlat[:, 1], offsets, targets, directed_weights[order], border_u, border_v, border_w)
        output_conn.execute("UPDATE tile_graphs SET tile_graph = ? WHERE tile_id = ?", (blob, tile_id))
        output_conn.execute("UPDATE raster_tiles SET node_count = ?, edge_count = ? WHERE tile_id = ?", (len(coords), len(edge_u), tile_id))
        output_conn.execute("INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)", ("adaptive_resample_experiment", json.dumps({"tile_id": tile_id, "source": str(source)})))
        output_conn.commit()
    print(json.dumps({"output": str(output), "tile_id": tile_id, "nodes": len(node_ids), "safe_local_edges": len(edge_u)}, indent=2))


if __name__ == "__main__":
    main()
