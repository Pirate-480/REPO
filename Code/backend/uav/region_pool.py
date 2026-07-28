"""LRU-bounded regional planner runtimes built from precomputed artifacts."""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, replace

from pyproj import Transformer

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


@dataclass
class RegionRuntime:
    manifest: RegionManifest
    cfg: PlannerConfig
    to_metric: Transformer
    to_wgs84: Transformer
    provider: ResidentTileProvider
    service: PlannerService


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
    region_dir = manifest.artifact_dir
    paths = {
        "resident_bin": region_dir / "resident.bin",
        "resident_manifest": region_dir / "resident.manifest.json",
        "resident_lower_bound": region_dir / "resident_c_shaped.json",
        "store": region_dir / "store_v2.db",
        "terrain_bin": region_dir / "canonical_terrain.bin",
        "terrain_manifest": region_dir / "canonical_terrain.manifest.json",
        "alt_table": region_dir / "alt_landmarks.npy",
        "alt_manifest": region_dir / "alt_landmarks.manifest.json",
    }
    required = (
        "resident_bin",
        "resident_manifest",
        "store",
        "terrain_bin",
        "terrain_manifest",
    )
    missing = [str(paths[name]) for name in required if not paths[name].is_file()]
    if missing:
        raise RegionArtifactMissingError(
            f"region {manifest.region_id!r}: prebuilt artifact eksik: {', '.join(missing)}"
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
            print(
                f"[UAV] region {manifest.region_id!r}: disk-ALT yuklenemedi "
                f"({type(exc).__name__}: {exc}); ALT'siz devam",
                flush=True,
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

    def acquire(self, region_id: str) -> RegionRuntime:
        runtime = self._open.get(region_id)
        if runtime is None:
            runtime = build_region_runtime(self.catalog.get(region_id), self.base_cfg)
            self._open[region_id] = runtime
        else:
            self._open.move_to_end(region_id)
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
        for runtime in self._open.values():
            runtime.service.close()
        self._open.clear()

    def _evict_to_budget(self) -> None:
        for region_id in list(self._open):
            if len(self._open) <= self.max_open:
                break
            if self._pin_counts.get(region_id, 0):
                continue
            runtime = self._open.pop(region_id)
            runtime.service.close()

    def open_region_ids(self) -> list[str]:
        return list(self._open)
