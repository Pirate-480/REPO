from __future__ import annotations

import argparse
import hashlib
import json
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra as scipy_dijkstra


INDEX_VERSION = 4


@dataclass(frozen=True)
class LandmarkIndex:
    node_ids: np.ndarray
    landmark_local_ids: np.ndarray
    distances: np.ndarray
    metadata: dict


def graph_fingerprint(graph) -> str:
    digest = hashlib.blake2b(digest_size=16)
    for values in (
        graph.node_ids,
        graph.csr_offsets,
        graph.csr_targets,
        graph.csr_weights,
    ):
        array = np.ascontiguousarray(values)
        digest.update(memoryview(array).cast("B"))
    return digest.hexdigest()


def choose_farthest_landmarks(coords, count: int, seed_local: int | None = None) -> np.ndarray:
    coords = np.asarray(coords, dtype=np.float64)
    if len(coords) == 0 or count <= 0:
        return np.asarray([], dtype=np.int32)
    count = min(int(count), len(coords))
    if seed_local is None:
        center = np.mean(coords[:, :2], axis=0)
        seed_local = int(np.argmax(np.sum((coords[:, :2] - center) ** 2, axis=1)))
    selected = [int(seed_local)]
    min_sq = np.sum((coords[:, :2] - coords[int(seed_local), :2]) ** 2, axis=1)
    while len(selected) < count:
        next_local = int(np.argmax(min_sq))
        if next_local in selected:
            break
        selected.append(next_local)
        candidate_sq = np.sum((coords[:, :2] - coords[next_local, :2]) ** 2, axis=1)
        min_sq = np.minimum(min_sq, candidate_sq)
    return np.asarray(selected, dtype=np.int32)


def graph_csr_matrix(graph) -> csr_matrix:
    node_count = len(graph.node_ids)
    return csr_matrix(
        (
            np.asarray(graph.csr_weights, dtype=np.float64),
            np.asarray(graph.csr_targets, dtype=np.int32),
            np.asarray(graph.csr_offsets, dtype=np.int32),
        ),
        shape=(node_count, node_count),
    )


def build_landmark_index(
    graph,
    output_dir: str | Path,
    landmark_count: int = 8,
    selected_tile_ids=None,
) -> LandmarkIndex:
    """Build a resumable ALT index for one exact merged CSR graph."""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = output_dir / "manifest.json"
    node_ids = np.asarray(graph.node_ids, dtype=np.int32)
    landmark_local_ids = choose_farthest_landmarks(graph.coords, landmark_count)
    graph_matrix = graph_csr_matrix(graph)
    graph_key = {
        "version": INDEX_VERSION,
        "node_count": int(len(node_ids)),
        "edge_count_directed": int(len(graph.csr_targets)),
        "landmark_local_ids": landmark_local_ids.tolist(),
        "selected_tile_ids": sorted(str(v) for v in (selected_tile_ids or [])),
        "graph_fingerprint": graph_fingerprint(graph),
    }
    if manifest_path.exists():
        existing = json.loads(manifest_path.read_text(encoding="utf-8"))
        comparable = {key: existing.get(key) for key in graph_key}
        if comparable != graph_key:
            raise ValueError("ALT checkpoint belongs to a different merged graph")
    else:
        manifest_path.write_text(json.dumps(graph_key, indent=2), encoding="utf-8")

    rows = []
    timings = []
    for order, local_id in enumerate(landmark_local_ids):
        row_path = output_dir / f"landmark_{order:03d}_forward.npy"
        if row_path.exists():
            row = np.load(row_path, mmap_mode="r")
            if row.shape != (len(node_ids),):
                raise ValueError(f"Invalid ALT checkpoint row: {row_path}")
            rows.append(np.asarray(row, dtype=np.float64))
            timings.append({"order": order, "local_id": int(local_id), "status": "resumed", "elapsed_s": 0.0})
            continue
        t0 = time.perf_counter()
        row = scipy_dijkstra(graph_matrix, directed=True, indices=int(local_id), return_predecessors=False)
        row = np.asarray(row, dtype=np.float64)
        np.save(row_path, row, allow_pickle=False)
        elapsed = time.perf_counter() - t0
        rows.append(row)
        timings.append({"order": order, "local_id": int(local_id), "status": "computed", "elapsed_s": elapsed})
        graph_key["timings"] = timings
        manifest_path.write_text(json.dumps(graph_key, indent=2), encoding="utf-8")

    distances = np.vstack(rows) if rows else np.empty((0, len(node_ids)), dtype=np.float64)
    graph_key["timings"] = timings
    graph_key["completed"] = True
    manifest_path.write_text(json.dumps(graph_key, indent=2), encoding="utf-8")
    return LandmarkIndex(node_ids, landmark_local_ids, distances, graph_key)


def load_landmark_index(output_dir: str | Path, graph, selected_tile_ids=None) -> LandmarkIndex:
    output_dir = Path(output_dir)
    manifest = json.loads((output_dir / "manifest.json").read_text(encoding="utf-8"))
    expected_tiles = sorted(str(v) for v in (selected_tile_ids or []))
    if int(manifest["node_count"]) != len(graph.node_ids):
        raise ValueError("ALT index node count does not match loaded graph")
    if int(manifest["edge_count_directed"]) != len(graph.csr_targets):
        raise ValueError("ALT index edge count does not match loaded graph")
    if manifest.get("selected_tile_ids", []) != expected_tiles:
        raise ValueError("ALT index tile set does not match loaded graph")
    if manifest.get("graph_fingerprint") != graph_fingerprint(graph):
        raise ValueError("ALT index fingerprint does not match loaded graph")
    landmark_ids = np.asarray(manifest["landmark_local_ids"], dtype=np.int32)
    rows = [np.load(output_dir / f"landmark_{idx:03d}_forward.npy", mmap_mode="r") for idx in range(len(landmark_ids))]
    distances = np.vstack(rows).astype(np.float64, copy=False)
    return LandmarkIndex(np.asarray(graph.node_ids), landmark_ids, distances, manifest)


def main():
    parser = argparse.ArgumentParser(description="Build/load helpers are intended to be called by benchmark runners.")
    parser.parse_args()
    print("Use build_landmark_index() with an exact loaded CSRCorridorGraph.")


if __name__ == "__main__":
    main()
