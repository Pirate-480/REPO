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
from dataclasses import dataclass
from pathlib import Path

from pyproj import Transformer

from .config import PlannerConfig
from .errors import SkyPathError
from .region_catalog import RegionCatalog, RegionDataUnavailableError
from .region_manifest import RegionManifest
from .resident import ResidentTileProvider
from .service import PlannerService
from .terrain import make_canonical_terrain_fn


class RegionArtifactMissingError(SkyPathError):
    """Bolge icin gerekli prebuilt artifact (resident/terrain) eksik."""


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


def _region_cfg(manifest: RegionManifest, base_cfg: PlannerConfig | None = None) -> PlannerConfig:
    """Bolgenin KENDI manifestinde donmus CRS/grid parametreleriyle bir
    PlannerConfig kurar (PlannerConfig.for_bbox_wgs84 ile YENIDEN turetmez —
    manifest zaten build-time'da secilmis, checksum'lanmis degerleri tasir)."""
    base = base_cfg or PlannerConfig()
    overrides = dict(
        metric_crs=manifest.metric_crs,
        grid_spacing_m=manifest.grid_spacing_m,
        tile_size_m=manifest.tile_size_m,
    )
    if manifest.alt_layers_m:
        overrides["alt_layers_m"] = manifest.alt_layers_m
    from dataclasses import replace
    return replace(base, **overrides)


def build_region_runtime(
    manifest: RegionManifest, base_cfg: PlannerConfig | None = None,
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
    region_dir = manifest.artifact_dir
    resident_bin = region_dir / "resident.bin"
    resident_man = region_dir / "resident.manifest.json"
    resident_lb = region_dir / "resident_c_shaped.json"
    store_db = region_dir / "store_v2.db"
    terrain_bin = region_dir / "canonical_terrain.bin"
    terrain_man = region_dir / "canonical_terrain.manifest.json"
    alt_tab = region_dir / "alt_landmarks.npy"
    alt_man = region_dir / "alt_landmarks.manifest.json"

    missing = [
        str(p) for p in (resident_bin, resident_man, store_db, terrain_bin, terrain_man)
        if not p.exists()
    ]
    if missing:
        raise RegionArtifactMissingError(
            f"region {manifest.region_id!r}: prebuilt artifact eksik: {', '.join(missing)}"
        )

    cfg = _region_cfg(manifest, base_cfg)
    to_metric = Transformer.from_crs("EPSG:4326", cfg.metric_crs, always_xy=True)
    to_wgs84 = Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True)

    provider = ResidentTileProvider(
        resident_bin, resident_man, store_db,
        lower_bound=resident_lb if resident_lb.exists() else None,
    )
    if alt_tab.exists() and alt_man.exists():
        from .alt_disk import DiskALT
        try:
            provider.disk_alt = DiskALT(alt_tab, alt_man)
        except Exception as exc:
            print(f"[SkyPath] region {manifest.region_id!r}: disk-ALT yuklenemedi ({exc}) — ALT'siz devam")

    terrain_fn = make_canonical_terrain_fn(terrain_bin, terrain_man)
    service = PlannerService(provider, terrain_fn, cfg)
    return RegionRuntime(
        manifest=manifest, cfg=cfg, to_metric=to_metric, to_wgs84=to_wgs84,
        provider=provider, service=service,
    )


class RegionServicePool:
    """Bolge basina bir RegionRuntime, basit LRU ile sinirli acik tutulur.

    Aktif bir sorgunun kullandigi runtime'lar `pin`/`unpin` ile evict'ten
    korunur (KURESEL_OLCEK_PLAN.md §8: "Aktif sorgunun kullandigi region
    evict edilmez").
    """

    def __init__(self, catalog: RegionCatalog, max_open: int = 4):
        self.catalog = catalog
        self.max_open = max_open
        self._open: OrderedDict[str, RegionRuntime] = OrderedDict()
        self._pinned: set[str] = set()

    def acquire(self, region_id: str) -> RegionRuntime:
        """Bolgeyi acar (yoksa `build_region_runtime` ile insa eder) ve pinler.

        Pinleme, dondurulen runtime kullanimda oldugu surece `release`
        cagrilana kadar LRU evict'inden korur.
        """
        if region_id in self._open:
            self._open.move_to_end(region_id)
            self._pinned.add(region_id)
            return self._open[region_id]
        manifest = self.catalog.get(region_id)
        runtime = build_region_runtime(manifest)
        self._open[region_id] = runtime
        self._pinned.add(region_id)
        self._evict_to_budget()
        return runtime

    def release(self, region_id: str) -> None:
        """Bolgenin pin'ini kaldirir; artik gerekirse LRU tarafindan evict edilebilir."""
        self._pinned.discard(region_id)
        self._evict_to_budget()

    def _evict_to_budget(self) -> None:
        if len(self._open) <= self.max_open:
            return
        for region_id in list(self._open.keys()):
            if len(self._open) <= self.max_open:
                break
            if region_id in self._pinned:
                continue
            del self._open[region_id]

    def open_region_ids(self) -> list[str]:
        """Su an bellekte acik tutulan bolge id'lerinin listesi (gozlemlenebilirlik icin)."""
        return list(self._open.keys())
