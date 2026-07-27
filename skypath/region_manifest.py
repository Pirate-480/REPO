"""Bolge/shard manifest modeli (KURESEL_OLCEK_PLAN.md §5.2/§5.3).

Mevcut `region.manifest.json` semasini (schema "skypath-region-v1") okur.
Bu modul salt veri katmanidir: dosya sistemi disinda hicbir bagimliligi
yoktur (resident.bin/canonical_terrain.bin acilmaz, checksum yalnizca talep
uzerine dogrulanir).
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

SUPPORTED_SCHEMA = "skypath-region-v1"


class RegionManifestError(Exception):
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


def _parse_shard(raw: dict) -> ShardManifest:
    bbox_metric = raw.get("bbox_metric")
    return ShardManifest(
        schema=raw.get("schema", ""),
        shard_id=raw["shard_id"],
        bbox_wgs84=tuple(raw["bbox_wgs84"]),
        artifacts=dict(raw.get("artifacts") or {}),
        checksums=dict(raw.get("checksums") or {}),
        bbox_metric=tuple(bbox_metric) if bbox_metric else None,
        tile_coords=tuple(tuple(tc) for tc in raw.get("tile_coords") or []),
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
            f"desteklenmeyen manifest semasi: {schema!r} (beklenen {SUPPORTED_SCHEMA!r}), {path}"
        )
    required = ("region_id", "bbox_wgs84", "metric_crs", "grid_spacing_m", "tile_size_m")
    missing = [k for k in required if k not in raw]
    if missing:
        raise RegionManifestError(f"manifest eksik alan(lar) {missing}: {path}")

    bbox = tuple(raw["bbox_wgs84"])
    if len(bbox) != 4 or not (bbox[0] < bbox[2] and bbox[1] < bbox[3]):
        raise RegionManifestError(f"gecersiz bbox_wgs84 {bbox}: {path}")

    try:
        shards = tuple(_parse_shard(s) for s in raw.get("shards") or [])
    except KeyError as exc:
        raise RegionManifestError(f"gecersiz shard girisi ({exc}): {path}") from exc

    return RegionManifest(
        schema=schema,
        region_id=raw["region_id"],
        bbox_wgs84=bbox,
        metric_crs=raw["metric_crs"],
        grid_spacing_m=float(raw["grid_spacing_m"]),
        tile_size_m=float(raw["tile_size_m"]),
        alt_layers_m=tuple(float(v) for v in raw.get("alt_layers_m") or ()),
        horizontal_overlap_m=float(raw.get("horizontal_overlap_m") or 0.0),
        dem_version=raw.get("dem_version"),
        energy_model_version=raw.get("energy_model_version"),
        graph_format_version=int(raw.get("graph_format_version") or 0),
        region_build_id=raw.get("region_build_id", ""),
        shards=shards,
        neighbors=tuple(raw.get("neighbors") or ()),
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
    with open(target, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest() == expected
