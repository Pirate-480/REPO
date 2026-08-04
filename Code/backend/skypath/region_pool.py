"""RegionRuntime / RegionServicePool (KURESEL_OLCEK_PLAN.md §8).

Onceden uretilmis (prebuilt) bolge artifact'lerinden bir `PlannerService`
inse eder ve birden fazla bolgeyi ayni surecte, LRU sinirli acik tutar.

Kapsam kasitli olarak dar: `suru_cc-proto-1.1.0/kinematik/skypath_adapter.py#
_new_generic_region_service`'in aksine, eksik resident/terrain artifact'i
icin SQLite+lazy-DEM'e DUSMEZ (o dusus DEM_DIR/STORE_PATH gibi adapter-
katmani ortam degiskenlerine bagli ve tek-bolge/tek-surec varsayimiyla
yazilmis). Havuzda bir bolge ya HAZIR (prebuilt artifact'leri tam) ya da
acik hata ile reddedilir — "coklu bolge, coklu-CRS" baglaminda sessiz bir
lazy-DEM dususu, hangi bolgenin gercekte hangi veriyle calistigini
belirsizlestirir.
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, replace
from pathlib import Path

from pyproj import Transformer

from console_logging import log_event
from .alt_disk import DiskALT
from .config import PlannerConfig
from .errors import SkyPathError
from .region_catalog import RegionCatalog
from .region_manifest import RegionManifest
from .resident import ResidentTileProvider
from .service import PlannerService
from .terrain import make_canonical_terrain_fn


class RegionArtifactMissingError(SkyPathError):
    """Bolge icin gerekli prebuilt artifact (resident/terrain) eksik."""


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
    """Tek bir bolge icin acilmis, calisir durumdaki tum bilesenler.

    `RegionServicePool` tarafindan LRU ile yonetilir; `to_metric`/`to_wgs84`
    donusturuculeri bu bolgenin KENDI metrik CRS'ine gore kuruludur (bolgeler
    arasi farkli projeksiyon olabilir), bu yuzden baska bir bolgenin
    donusturucusuyle karistirilmamalidir.
    """

    manifest: RegionManifest
    cfg: PlannerConfig
    to_metric: Transformer
    to_wgs84: Transformer
    provider: ResidentTileProvider
    service: PlannerService


def region_artifact_paths(manifest: RegionManifest) -> dict[str, Path]:
    """`manifest.artifact_dir` altindaki her bilinen artifact adi icin mutlak yol dondurur."""
    return {
        name: manifest.artifact_dir / filename
        for name, filename in _REGION_ARTIFACT_FILENAMES.items()
    }


def missing_bundle_artifacts(manifest: RegionManifest) -> list[str]:
    """Bolge dizininde eksik olan (bilinen) tum artifact yollarinin listesi."""
    return [
        str(path)
        for path in region_artifact_paths(manifest).values()
        if not path.is_file()
    ]


def _region_cfg(
    manifest: RegionManifest, base_cfg: PlannerConfig | None = None
) -> PlannerConfig:
    """Bolgenin KENDI manifestinde donmus CRS/grid parametreleriyle bir
    PlannerConfig kurar (PlannerConfig.for_bbox_wgs84 ile YENIDEN turetmez —
    manifest zaten build-time'da secilmis, checksum'lanmis degerleri tasir)."""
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
    """`manifest.artifact_dir` altindaki prebuilt resident/terrain/ALT
    artifact'lerinden bir RegionRuntime insa eder.

    Metadata header'i icin bolgenin KENDI `store_v2.db`'si kullanilir (manifest
    `artifacts` sozlesmesinde zaten listelenir) — paylasilan tek bir global
    STORE_PATH DEGIL. Bu onemli: `skypath_adapter.py#_new_generic_region_service`
    hala paylasilan Turkiye STORE_PATH'ini kullaniyor, bu da o dosyanin
    format_version/alt_layers_m'i her bolgeyle uyusmuyorsa (ornegin farkli
    irtifa katman sayisi/degerleri) o tek-bolge yolunu sessizce yanlis grid
    meta'siyla calistirabilir ya da "format_version" hatasiyla reddedebilir.
    Havuz bu riski, her bolgenin kendi store_v2.db'sini okuyarak tasimaz.
    """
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
    """Bolge basina bir RegionRuntime, basit LRU ile sinirli acik tutulur.

    Aktif bir sorgunun kullandigi runtime'lar `acquire`/`release` ile
    referans-sayimli pinlenir ve evict'ten korunur (KURESEL_OLCEK_PLAN.md §8:
    "Aktif sorgunun kullandigi region evict edilmez"). Evict edilen ya da
    `close()` ile kapatilan her runtime'in `service.close()`'u cagrilir —
    aksi halde acik dosya tanitici/mmap'ler sizardi.
    """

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
        """Bolgeyi acar (yoksa `build_region_runtime` ile insa eder) ve pinler.

        Pinleme referans sayimlidir: ayni bolge birden fazla kez acquire
        edilirse, pin ancak esit sayida `release` cagrisindan sonra kalkar.
        """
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
        """Bolgenin pin sayacini bir azaltir; sifira inince LRU tarafindan evict edilebilir hale gelir."""
        count = self._pin_counts.get(region_id, 0)
        if count <= 1:
            self._pin_counts.pop(region_id, None)
        else:
            self._pin_counts[region_id] = count - 1
        self._evict_to_budget()

    def close(self) -> None:
        """Acik tum runtime'lari kapatir. Pinlenmis (aktif kullanimda) bolge varsa reddeder."""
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
        """Su an bellekte acik tutulan bolge id'lerinin listesi (gozlemlenebilirlik icin)."""
        return list(self._open)
