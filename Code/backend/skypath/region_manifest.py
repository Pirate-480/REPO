"""Bolge/shard manifest modeli (KURESEL_OLCEK_PLAN.md §5.2/§5.3).

Mevcut `region.manifest.json` semasini (schema "skypath-region-v1") okur.
Bu modul salt veri katmanidir: dosya sistemi disinda hicbir bagimliligi
yoktur (resident.bin/canonical_terrain.bin acilmaz, checksum yalnizca talep
uzerine dogrulanir).
"""
from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from pathlib import Path

from .errors import SkyPathError

SUPPORTED_SCHEMA = "skypath-region-v1"


class RegionManifestError(SkyPathError):
    """Manifest okunamadi ya da semaya uymuyor."""


@dataclass(frozen=True)
class ShardManifest:
    """Bir bolgenin tek bir shard'ina (alt-parcasina) ait artifact/checksum kaydi."""

    schema: str
    shard_id: str
    bbox_wgs84: tuple[float, float, float, float]
    artifacts: dict[str, str]
    checksums: dict[str, str]
    bbox_metric: tuple[float, float, float, float] | None = None
    tile_coords: tuple = ()
    c_shaped: dict | None = None
    portals_path: str | None = None


@dataclass(frozen=True)
class RegionManifest:
    """Bir `region.manifest.json` dosyasinin ayristirilmis, dogrulanmis hali.

    `region_catalog.py`'nin bolge kataloglamasinin temel veri birimidir; bu
    sinif sadece salt-veri katmanidir (dosya sistemi disinda bagimliligi
    yoktur), agir artifact dosyalarini (resident.bin vb.) hicbir zaman acmaz.
    """

    schema: str
    region_id: str
    bbox_wgs84: tuple[float, float, float, float]  # (west, south, east, north)
    metric_crs: str
    grid_spacing_m: float
    tile_size_m: float
    alt_layers_m: tuple[float, ...]
    horizontal_overlap_m: float
    dem_version: str | None
    energy_model_version: str | None
    graph_format_version: int
    region_build_id: str
    shards: tuple[ShardManifest, ...]
    neighbors: tuple[str, ...]
    checksums: dict[str, str]
    path: Path = field(compare=False)

    @property
    def artifact_dir(self) -> Path:
        """Manifest dosyasinin bulundugu dizin — diger artifact'lar buna gore cozulur."""
        return self.path.parent

    def contains_point(self, lon: float, lat: float) -> bool:
        """WGS84 (lon, lat) noktasi bu bolgenin bbox'i icinde mi (dahil sinirlar)."""
        west, south, east, north = self.bbox_wgs84
        return west <= lon <= east and south <= lat <= north

    def edge_margin(self, lon: float, lat: float) -> float:
        """Noktanin bbox kenarlarina en yakin uzakligi (derece).

        Buyuk deger = nokta bolgenin "daha ici"nde. Ortusen bolgeler
        arasinda hangisinin sahiplenecegini secmek icin kullanilir.
        """
        west, south, east, north = self.bbox_wgs84
        return min(lon - west, east - lon, lat - south, north - lat)


def _bbox(raw_bbox, label: str) -> tuple[float, float, float, float]:
    """`raw_bbox`'u dogrulanmis (west, south, east, north) demetine cevirir.

    Sayisal olmayan/eksik/dejenere (west>=east ya da south>=north) bbox'lari
    ayristirma anininda reddeder — aksi halde bozuk bir manifest sessizce
    yuklenip, hatasi ancak cok daha sonra bir nokta/rota sorgusunda ortaya
    cikardi.
    """
    try:
        bbox = tuple(float(value) for value in raw_bbox)
    except (TypeError, ValueError) as exc:
        raise RegionManifestError(f"{label} sayisal dort deger icermeli") from exc
    if (
        len(bbox) != 4
        or not all(math.isfinite(value) for value in bbox)
        or not (bbox[0] < bbox[2] and bbox[1] < bbox[3])
    ):
        raise RegionManifestError(f"gecersiz {label}: {bbox}")
    return bbox


def _positive(raw: dict, key: str) -> float:
    """`raw[key]`'i pozitif, sonlu bir float olarak dogrular."""
    try:
        value = float(raw[key])
    except (TypeError, ValueError) as exc:
        raise RegionManifestError(f"{key} sayisal olmali") from exc
    if not math.isfinite(value) or value <= 0.0:
        raise RegionManifestError(f"{key} pozitif ve sonlu olmali")
    return value


def _parse_shard(raw: dict) -> ShardManifest:
    bbox_metric = raw.get("bbox_metric")
    return ShardManifest(
        schema=str(raw.get("schema", "")),
        shard_id=str(raw["shard_id"]),
        bbox_wgs84=_bbox(raw["bbox_wgs84"], "shard bbox_wgs84"),
        artifacts=dict(raw.get("artifacts") or {}),
        checksums=dict(raw.get("checksums") or {}),
        bbox_metric=_bbox(bbox_metric, "shard bbox_metric") if bbox_metric else None,
        tile_coords=tuple(tuple(tile) for tile in raw.get("tile_coords") or []),
        c_shaped=raw.get("c_shaped"),
        portals_path=raw.get("portals_path"),
    )


def load_region_manifest(path: str | Path) -> RegionManifest:
    """`region.manifest.json` dosyasini okuyup dogrular.

    Yalnizca JSON semasini denetler; resident.bin/terrain.bin checksum'lari
    `verify_artifact_checksum` cagrilana kadar dogrulanmaz (buyuk dosyalari
    her yuklemede hashlemek pahalidir — mevcut runtime davranisiyla tutarli).
    """
    path = Path(path)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RegionManifestError(f"manifest okunamadi ({path}): {exc}") from exc

    schema = raw.get("schema")
    if schema != SUPPORTED_SCHEMA:
        raise RegionManifestError(
            f"desteklenmeyen manifest semasi: {schema!r} "
            f"(beklenen {SUPPORTED_SCHEMA!r}), {path}"
        )
    required = ("region_id", "bbox_wgs84", "metric_crs", "grid_spacing_m", "tile_size_m")
    missing = [key for key in required if key not in raw]
    if missing:
        raise RegionManifestError(f"manifest eksik alan(lar) {missing}: {path}")
    try:
        shards = tuple(_parse_shard(shard) for shard in raw.get("shards") or [])
        alt_layers = tuple(float(value) for value in raw.get("alt_layers_m") or ())
    except (KeyError, TypeError, ValueError) as exc:
        raise RegionManifestError(f"gecersiz manifest degeri ({exc}): {path}") from exc
    if any(not math.isfinite(value) or value <= 0.0 for value in alt_layers):
        raise RegionManifestError(f"alt_layers_m pozitif ve sonlu olmali: {path}")
    if any(first >= second for first, second in zip(alt_layers, alt_layers[1:])):
        raise RegionManifestError(f"alt_layers_m artan sirada olmali: {path}")
    region_id = str(raw["region_id"]).strip()
    metric_crs = str(raw["metric_crs"]).strip()
    if not region_id or not metric_crs:
        raise RegionManifestError(f"region_id ve metric_crs bos olamaz: {path}")

    return RegionManifest(
        schema=schema,
        region_id=region_id,
        bbox_wgs84=_bbox(raw["bbox_wgs84"], "bbox_wgs84"),
        metric_crs=metric_crs,
        grid_spacing_m=_positive(raw, "grid_spacing_m"),
        tile_size_m=_positive(raw, "tile_size_m"),
        alt_layers_m=alt_layers,
        horizontal_overlap_m=float(raw.get("horizontal_overlap_m") or 0.0),
        dem_version=raw.get("dem_version"),
        energy_model_version=raw.get("energy_model_version"),
        graph_format_version=int(raw.get("graph_format_version") or 0),
        region_build_id=str(raw.get("region_build_id", "")),
        shards=shards,
        neighbors=tuple(str(value) for value in raw.get("neighbors") or ()),
        checksums=dict(raw.get("checksums") or {}),
        path=path,
    )


def verify_artifact_checksum(manifest: RegionManifest, artifact_name: str) -> bool:
    """`manifest.checksums[artifact_name]` ile dosyanin gercek SHA256'sini karsilastirir.

    Buyuk (GB olcegi) dosyalar icin pahalidir — yalniz acikca istendiginde
    cagrilmalidir (ornegin yeni indirilen/tasinan bir artifact icin).
    """
    expected = manifest.checksums.get(artifact_name)
    if not expected:
        raise RegionManifestError(f"{artifact_name} icin checksum kaydi yok")
    target = manifest.artifact_dir / artifact_name
    digest = hashlib.sha256()
    try:
        with target.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
    except OSError as exc:
        raise RegionManifestError(f"artifact okunamadi ({target}): {exc}") from exc
    return digest.hexdigest() == expected
