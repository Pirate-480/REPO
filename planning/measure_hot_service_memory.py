from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from final_portal_validation import setup_route


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--route", default="516km")
    parser.add_argument("--ready-file", default="planning/benchmark_outputs/hot_service_memory_ready.json")
    parser.add_argument("--sleep", type=int, default=300)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--radius", type=int, default=1)
    args = parser.parse_args()

    t0 = time.perf_counter()
    ctx = setup_route(args, args.route)
    ready = {
        "pid": os.getpid(),
        "route": args.route,
        "load_sec": time.perf_counter() - t0,
        "graph_nodes": ctx["graph"].number_of_nodes(),
        "graph_edges": ctx["graph"].number_of_edges(),
        "portal_adj_nodes": len(ctx["portal_adj"]),
        "portal_directed_edges": sum(len(v) for v in ctx["portal_adj"].values()),
    }
    path = Path(args.ready_file)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(ready, indent=2), encoding="utf-8")
    time.sleep(int(args.sleep))


if __name__ == "__main__":
    main()
