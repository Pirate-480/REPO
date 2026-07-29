"""LRU-bounded regional planner runtimes built from precomputed artifacts."""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, replace
from pathlib import Path

from pyproj import Transformer

from console_logging import log_event
from .alt_disk import DiskALT
from .config import PlannerConfig
from .errors import UAVError
from .region_catalog import RegionCatalog
from .region_manifest import RegionManifest
from .resident import ResidentTileProvider
from .service import PlannerService
from .terrain import make_canonical_terrain_fn


class RegionArtifactMissingError(UAVError):
    """A region does not have the complete prebuilt runtime artifact set."""


_REGION_ARTIFACT_FILENAMES = {
    "resident_bin": "resident.bin",
    "resident_manifest": "resident.manifest.json",
    "resident_lower_bound": "resident_c_shaped.json",
    "store": "store_v2.db",
    "terrain_bin": "canonical_terrain.bin",
    "terrain_manifest": "canonical_terrain.manifest.json",
    "alt_table": "alt_landmarks.npy",
    "alt_manifest": "alt_landmarks.manifest.json",
}
_REQUIRED_RUNTIME_ARTIFACTS = (
    "resident_bin",
    "resident_manifest",
    "store",
    "terrain_bin",
    "terrain_manifest",
)


@dataclass
class RegionRuntime:
    manifest: RegionManifest
    cfg: PlannerConfig
    to_metric: Transformer
    to_wgs84: Transformer
    provider: ResidentTileProvider
    service: PlannerService


def region_artifact_paths(manifest: RegionManifest) -> dict[str, Path]:
    return {
        name: manifest.artifact_dir / filename
        for name, filename in _REGION_ARTIFACT_FILENAMES.items()
    }


def missing_bundle_artifacts(manifest: RegionManifest) -> list[str]:
    return [
        str(path)
        for path in region_artifact_paths(manifest).values()
        if not path.is_file()
    ]


def _region_cfg(
    manifest: RegionManifest, base_cfg: PlannerConfig | None = None
) -> PlannerConfig:
    overrides = {
        "metric_crs": manifest.metric_crs,
        "grid_spacing_m": manifest.grid_spacing_m,
        "tile_size_m": manifest.tile_size_m,
    }
    if manifest.alt_layers_m:
        overrides["alt_layers_m"] = manifest.alt_layers_m
    return replace(base_cfg or PlannerConfig(), **overrides)


def build_region_runtime(
    manifest: RegionManifest, base_cfg: PlannerConfig | None = None
) -> RegionRuntime:
    paths = region_artifact_paths(manifest)
    missing_required_paths = [
        str(paths[name])
        for name in _REQUIRED_RUNTIME_ARTIFACTS
        if not paths[name].is_file()
    ]
    if missing_required_paths:
        raise RegionArtifactMissingError(
            f"region {manifest.region_id!r}: prebuilt artifact eksik: "
            f"{', '.join(missing_required_paths)}"
        )

    cfg = _region_cfg(manifest, base_cfg)
    provider = ResidentTileProvider(
        paths["resident_bin"],
        paths["resident_manifest"],
        paths["store"],
        lower_bound=(
            paths["resident_lower_bound"]
            if paths["resident_lower_bound"].is_file()
            else None
        ),
    )
    if paths["alt_table"].is_file() and paths["alt_manifest"].is_file():
        try:
            provider.disk_alt = DiskALT(paths["alt_table"], paths["alt_manifest"])
        except (OSError, ValueError, KeyError) as exc:
            log_event(
                "WARNING",
                "routing",
                "alt_landmarks.load_failed",
                "Disk-backed ALT landmarks could not be loaded; routing continues without ALT acceleration.",
                region_id=manifest.region_id,
                landmark_table=paths["alt_table"],
                landmark_manifest=paths["alt_manifest"],
                error=exc,
            )
    terrain_fn = make_canonical_terrain_fn(
        paths["terrain_bin"], paths["terrain_manifest"]
    )
    return RegionRuntime(
        manifest=manifest,
        cfg=cfg,
        to_metric=Transformer.from_crs("EPSG:4326", cfg.metric_crs, always_xy=True),
        to_wgs84=Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True),
        provider=provider,
        service=PlannerService(provider, terrain_fn, cfg),
    )


class RegionServicePool:
    def __init__(
        self,
        catalog: RegionCatalog,
        max_open: int = 4,
        base_cfg: PlannerConfig | None = None,
    ):
        if max_open <= 0:
            raise ValueError("max_open pozitif olmali")
        self.catalog = catalog
        self.max_open = max_open
        self.base_cfg = base_cfg
        self._open: OrderedDict[str, RegionRuntime] = OrderedDict()
        self._pin_counts: dict[str, int] = {}

    def _log_runtime_event(
        self,
        event: str,
        region_id: str,
        runtime: RegionRuntime,
        **context,
    ) -> None:
        log_event(
            "INFO",
            "routing",
            event,
            "Regional resident routing runtime state changed.",
            region_id=region_id,
            metadata_database=runtime.manifest.artifact_dir / "store_v2.db",
            graph_source=runtime.manifest.artifact_dir / "resident.bin",
            **context,
        )

    def acquire(self, region_id: str) -> RegionRuntime:
        runtime = self._open.get(region_id)
        if runtime is None:
            runtime = build_region_runtime(self.catalog.get(region_id), self.base_cfg)
            self._open[region_id] = runtime
            self._log_runtime_event(
                "resident_runtime.activated",
                region_id,
                runtime,
                open_runtime_count=len(self._open),
                runtime_limit=self.max_open,
            )
        else:
            self._open.move_to_end(region_id)
            self._log_runtime_event(
                "resident_runtime.reused",
                region_id,
                runtime,
                open_runtime_count=len(self._open),
                runtime_limit=self.max_open,
            )
        self._pin_counts[region_id] = self._pin_counts.get(region_id, 0) + 1
        self._evict_to_budget()
        return runtime

    def release(self, region_id: str) -> None:
        count = self._pin_counts.get(region_id, 0)
        if count <= 1:
            self._pin_counts.pop(region_id, None)
        else:
            self._pin_counts[region_id] = count - 1
        self._evict_to_budget()

    def close(self) -> None:
        if self._pin_counts:
            raise RuntimeError("aktif region runtime'lari varken pool kapatilamaz")
        for region_id, runtime in self._open.items():
            runtime.service.close()
            self._log_runtime_event(
                "resident_runtime.deactivated",
                region_id,
                runtime,
                reason="pool_shutdown",
            )
        self._open.clear()

    def _evict_to_budget(self) -> None:
        for region_id in list(self._open):
            if len(self._open) <= self.max_open:
                break
            if self._pin_counts.get(region_id, 0):
                continue
            runtime = self._open.pop(region_id)
            runtime.service.close()
            self._log_runtime_event(
                "resident_runtime.deactivated",
                region_id,
                runtime,
                reason="lru_eviction",
                open_runtime_count=len(self._open),
                runtime_limit=self.max_open,
            )

    def open_region_ids(self) -> list[str]:
        return list(self._open)
