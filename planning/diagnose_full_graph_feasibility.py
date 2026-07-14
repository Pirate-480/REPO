from __future__ import annotations

import argparse
import json
import sqlite3
import struct
from pathlib import Path


def run(args):
    with sqlite3.connect(args.store) as conn:
        rows = conn.execute(
            "SELECT tile_id, length(tile_graph), substr(tile_graph, 1, 12) FROM tile_graphs ORDER BY tile_id"
        ).fetchall()

    nodes = edges = border_edges = blob_bytes = 0
    for _tile_id, length, header in rows:
        n, e, b = struct.unpack("<iii", header)
        nodes += n
        edges += e
        border_edges += b
        blob_bytes += length

    # Cache arrays plus merged CSR arrays; this intentionally excludes Python,
    # SQLite, KDTree, stitch, and allocator overhead, so it is a lower bound.
    cached_decoded_bytes = sum(
        4 * n + 12 * n + 8 * n + 8 * n + 4 * (n + 1) + 4 * e + 4 * e + 12 * b
        for _tile_id, _length, header in rows
        for n, e, b in [struct.unpack("<iii", header)]
    )
    merged_lower_bound = 4 * nodes + 12 * nodes + 8 * nodes + 8 * nodes + 4 * (nodes + 1) + 4 * edges + 4 * edges
    result = {
        "tiles": len(rows),
        "nodes": nodes,
        "directed_edges": edges,
        "border_edges": border_edges,
        "blob_gib": blob_bytes / 1024 ** 3,
        "decoded_cache_gib": cached_decoded_bytes / 1024 ** 3,
        "merged_csr_lower_bound_gib": merged_lower_bound / 1024 ** 3,
        "minimum_combined_gib": (cached_decoded_bytes + merged_lower_bound) / 1024 ** 3,
        "note": "Lower bound only; KDTree, stitch edges, masks, Python/SQLite buffers, and allocator overhead are excluded.",
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output", default="planning/benchmark_outputs/full_graph_feasibility.json")
    run(parser.parse_args())


if __name__ == "__main__":
    main()
