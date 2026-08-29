"""Discover regional manifests and resolve points and region chains."""
from __future__ import annotations

from collections import deque
from pathlib import Path

from .errors import UAVError
from .region_manifest import RegionManifest, RegionManifestError, load_region_manifest

MANIFEST_NAME = "region.manifest.json"
MIN_NEIGHBOR_OVERLAP_DEG = 0.1


class RegionDataUnavailableError(UAVError):
    """No usable regional data covers a requested point or region id."""


class RegionCatalog:
    def __init__(self, regions_dir: str | Path):
        self.regions_dir = Path(regions_dir)
        self._regions: dict[str, RegionManifest] = {}
        self._load_errors: dict[str, str] = {}
        self._scan()

    def _scan(self) -> None:
        if not self.regions_dir.is_dir():
            return
        for manifest_path in sorted(self.regions_dir.glob(f"*/{MANIFEST_NAME}")):
            directory_name = manifest_path.parent.name
            try:
                manifest = load_region_manifest(manifest_path)
            except RegionManifestError as exc:
                self._load_errors[directory_name] = str(exc)
                continue
            if manifest.region_id in self._regions:
                self._load_errors[directory_name] = (
                    f"duplicate region_id {manifest.region_id!r}; "
                    f"already loaded from {self._regions[manifest.region_id].path}"
                )
                continue
            self._regions[manifest.region_id] = manifest

    def __len__(self) -> int:
        return len(self._regions)

    def __contains__(self, region_id: str) -> bool:
        return region_id in self._regions

    def get(self, region_id: str) -> RegionManifest:
        try:
            return self._regions[region_id]
        except KeyError:
            raise RegionDataUnavailableError(f"bilinmeyen region_id: {region_id!r}") from None

    def all_regions(self) -> list[RegionManifest]:
        return list(self._regions.values())

    def load_errors(self) -> dict[str, str]:
        return dict(self._load_errors)

    def regions_for_point(self, lon: float, lat: float) -> list[RegionManifest]:
        hits = [region for region in self._regions.values() if region.contains_point(lon, lat)]
        return sorted(hits, key=lambda region: region.edge_margin(lon, lat), reverse=True)

    def best_region_for_point(self, lon: float, lat: float) -> RegionManifest:
        hits = self.regions_for_point(lon, lat)
        if not hits:
            raise RegionDataUnavailableError(
                f"({lon:.4f}, {lat:.4f}) hicbir kayitli bolgenin bbox'ina dusmuyor"
            )
        return hits[0]

    @staticmethod
    def overlap_bbox(
        first: RegionManifest, second: RegionManifest
    ) -> tuple[float, float, float, float] | None:
        first_west, first_south, first_east, first_north = first.bbox_wgs84
        second_west, second_south, second_east, second_north = second.bbox_wgs84
        overlap = (
            max(first_west, second_west),
            max(first_south, second_south),
            min(first_east, second_east),
            min(first_north, second_north),
        )
        if overlap[0] >= overlap[2] or overlap[1] >= overlap[3]:
            return None
        return overlap

    def are_neighbors(self, first: RegionManifest, second: RegionManifest) -> bool:
        if first.region_id == second.region_id:
            return False
        overlap = self.overlap_bbox(first, second)
        if overlap is None:
            return False
        west, south, east, north = overlap
        return (
            east - west >= MIN_NEIGHBOR_OVERLAP_DEG
            and north - south >= MIN_NEIGHBOR_OVERLAP_DEG
        )

    def neighbor_graph(self) -> dict[str, set[str]]:
        regions = self.all_regions()
        graph = {region.region_id: set() for region in regions}
        for index, first in enumerate(regions):
            for second in regions[index + 1:]:
                if self.are_neighbors(first, second):
                    graph[first.region_id].add(second.region_id)
                    graph[second.region_id].add(first.region_id)
        return graph

    def shortest_region_path(
        self, start_id: str, goal_id: str, max_hops: int | None = None
    ) -> list[str] | None:
        if start_id == goal_id:
            return [start_id]
        if start_id not in self._regions or goal_id not in self._regions:
            return None
        graph = self.neighbor_graph()
        visited = {start_id}
        queue: deque[list[str]] = deque([[start_id]])
        while queue:
            path = queue.popleft()
            if max_hops is not None and len(path) - 1 >= max_hops:
                continue
            for neighbor in sorted(graph.get(path[-1], ())):
                if neighbor in visited:
                    continue
                next_path = [*path, neighbor]
                if neighbor == goal_id:
                    return next_path
                visited.add(neighbor)
                queue.append(next_path)
        return None
