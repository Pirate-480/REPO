from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np
from pyproj import CRS, Transformer
from shapely.geometry import LineString, shape
from shapely.ops import transform as shapely_transform, unary_union
from shapely.prepared import prep


def geometry_from_geojson(path: str | Path, dst_crs) -> object | None:
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"Restricted-zone GeoJSON not found: {path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    source_crs = CRS.from_epsg(4326)
    crs_info = data.get("crs") if isinstance(data, dict) else None
    if isinstance(crs_info, dict):
        name = crs_info.get("properties", {}).get("name")
        if name:
            source_crs = CRS.from_user_input(name)
    if data.get("type") == "FeatureCollection":
        features = data.get("features", [])
    elif data.get("type") == "Feature":
        features = [data]
    else:
        features = [{"geometry": data}]
    geoms = []
    for feature in features:
        raw = feature.get("geometry")
        if raw:
            geom = shape(raw)
            if not geom.is_empty:
                geoms.append(geom)
    if not geoms:
        return None
    merged = unary_union(geoms)
    transformer = Transformer.from_crs(source_crs, dst_crs, always_xy=True)
    return shapely_transform(transformer.transform, merged)


class RuntimeRestrictedZoneManager:
    """Mission-scoped polygon registry and CSR edge-mask customizer."""

    def __init__(self):
        self.zones: dict[str, object] = {}

    def clear(self, graph=None) -> dict:
        previous = len(self.zones)
        self.zones.clear()
        if graph is not None and getattr(graph, "edge_restrict_refcount", None) is not None:
            graph.edge_restrict_refcount.fill(0)
            graph.edge_mask.fill(True)
            graph.restricted_zone_edge_indexes.clear()
        return {"zones": previous, "masked_directed_edges": 0}

    def add(self, zone_id: str, geometry, graph=None, buffer_m: float = 0.0) -> dict:
        if geometry is None or geometry.is_empty:
            raise ValueError("Restricted zone geometry must not be empty")
        zone_id = str(zone_id)
        buffer_m = float(buffer_m)
        if buffer_m < 0.0:
            raise ValueError("Restricted-zone buffer must be non-negative")
        effective_geometry = geometry.buffer(buffer_m) if buffer_m > 0.0 else geometry
        if zone_id in self.zones and graph is not None:
            self._remove_from_graph(zone_id, graph)
        self.zones[zone_id] = effective_geometry
        if graph is None:
            return {"zone_id": zone_id, "buffer_m": buffer_m, "masked_directed_edges": 0, "elapsed_ms": 0.0}
        result = self._apply_zone_to_graph(zone_id, effective_geometry, graph)
        result["buffer_m"] = buffer_m
        return result

    def remove(self, zone_id: str, graph=None) -> dict:
        zone_id = str(zone_id)
        existed = zone_id in self.zones
        self.zones.pop(zone_id, None)
        restored = 0
        if graph is not None:
            restored = self._remove_from_graph(zone_id, graph)
        return {"zone_id": zone_id, "existed": existed, "restored_directed_edges": restored}

    def apply_all(self, graph) -> dict:
        self._ensure_mask_arrays(graph)
        graph.edge_restrict_refcount.fill(0)
        graph.edge_mask.fill(True)
        graph.restricted_zone_edge_indexes.clear()
        t0 = time.perf_counter()
        rows = [self._apply_zone_to_graph(zone_id, geom, graph) for zone_id, geom in self.zones.items()]
        return {
            "zones": len(self.zones),
            "masked_directed_edges": int(np.count_nonzero(~graph.edge_mask)),
            "elapsed_ms": (time.perf_counter() - t0) * 1000.0,
            "zone_rows": rows,
        }

    def segment_intersects_active_zone(self, a, b) -> bool:
        if not self.zones:
            return False
        line = LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))])
        return any(line.intersects(geometry) for geometry in self.zones.values())

    def path_intersects_active_zone(self, points) -> bool:
        return any(self.segment_intersects_active_zone(a, b) for a, b in zip(points[:-1], points[1:]))

    def audit_broad_phase(self, geometry, graph, sample_count=25_000, seed=42) -> dict:
        """Cross-check a broad-phase sample with the exact segment predicate."""
        candidates = self._candidate_edge_indexes(geometry, graph)
        candidate_flags = np.zeros(len(graph.csr_targets), dtype=bool)
        candidate_flags[candidates] = True
        outside = np.flatnonzero(~candidate_flags)
        if len(outside) > int(sample_count):
            rng = np.random.default_rng(seed)
            outside = rng.choice(outside, size=int(sample_count), replace=False)
        prepared = prep(geometry)
        false_negatives = []
        for edge_index in outside:
            source = int(graph.csr_sources[int(edge_index)])
            target = int(graph.csr_targets[int(edge_index)])
            a = graph.coords[source]
            b = graph.coords[target]
            if prepared.intersects(LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))])):
                false_negatives.append(int(edge_index))
        return {
            "candidate_directed_edges": int(len(candidates)),
            "outside_edges_checked": int(len(outside)),
            "false_negative_count": int(len(false_negatives)),
            "false_negative_examples": false_negatives[:10],
        }

    def _ensure_mask_arrays(self, graph):
        edge_count = len(graph.csr_targets)
        if getattr(graph, "edge_mask", None) is None or len(graph.edge_mask) != edge_count:
            graph.edge_mask = np.ones(edge_count, dtype=bool)
            graph.edge_restrict_refcount = np.zeros(edge_count, dtype=np.uint16)
            graph.restricted_zone_edge_indexes = {}

    def _candidate_edge_indexes(self, geometry, graph) -> np.ndarray:
        minx, miny, maxx, maxy = geometry.bounds
        coords = graph.coords
        sources = graph.csr_sources
        targets = graph.csr_targets
        a = coords[sources, :2]
        b = coords[targets, :2]
        candidate = (
            (np.maximum(a[:, 0], b[:, 0]) >= minx)
            & (np.minimum(a[:, 0], b[:, 0]) <= maxx)
            & (np.maximum(a[:, 1], b[:, 1]) >= miny)
            & (np.minimum(a[:, 1], b[:, 1]) <= maxy)
        )
        # A source or target tile must intersect the polygon bbox. This is a
        # tile broad-phase only; segment bbox remains the correctness guard.
        active_tiles = []
        for index, bounds in enumerate(graph.tile_metric_bounds):
            west, south, east, north = bounds
            if east >= minx and west <= maxx and north >= miny and south <= maxy:
                active_tiles.append(index)
        if not active_tiles:
            return np.asarray([], dtype=np.int32)
        source_tiles = graph.node_tile_indices[sources]
        target_tiles = graph.node_tile_indices[targets]
        candidate &= np.isin(source_tiles, active_tiles) | np.isin(target_tiles, active_tiles)
        return np.flatnonzero(candidate).astype(np.int32, copy=False)

    def _apply_zone_to_graph(self, zone_id: str, geometry, graph) -> dict:
        self._ensure_mask_arrays(graph)
        t0 = time.perf_counter()
        candidate_indexes = self._candidate_edge_indexes(geometry, graph)
        prepared = prep(geometry)
        matched = []
        for edge_index in candidate_indexes:
            source = int(graph.csr_sources[int(edge_index)])
            target = int(graph.csr_targets[int(edge_index)])
            a = graph.coords[source]
            b = graph.coords[target]
            if prepared.intersects(LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))])):
                matched.append(int(edge_index))
        indexes = np.asarray(matched, dtype=np.int32)
        if len(indexes):
            graph.edge_restrict_refcount[indexes] += 1
            graph.edge_mask[indexes] = False
        graph.restricted_zone_edge_indexes[zone_id] = indexes
        return {
            "zone_id": zone_id,
            "candidate_directed_edges": int(len(candidate_indexes)),
            "masked_directed_edges": int(len(indexes)),
            "elapsed_ms": (time.perf_counter() - t0) * 1000.0,
        }

    def _remove_from_graph(self, zone_id: str, graph) -> int:
        indexes = getattr(graph, "restricted_zone_edge_indexes", {}).pop(zone_id, None)
        if indexes is None or not len(indexes):
            return 0
        before = graph.edge_restrict_refcount[indexes].copy()
        graph.edge_restrict_refcount[indexes] -= 1
        restored = indexes[(before == 1)]
        if len(restored):
            graph.edge_mask[restored] = True
        return int(len(restored))
