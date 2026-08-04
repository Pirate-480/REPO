"""RegionCatalog: bolge manifest'lerini kesfet, nokta/komsuluk sorgulari yap
(KURESEL_OLCEK_PLAN.md §7).

Bu olcekte (tek haneli/dusuk onlu sayida bolge) basit dogrusal tarama
yeterlidir; plan dokumaninin onerdigi SQLite+RTree, bolge sayisi buyuduginde
eklenecek bir performans optimizasyonudur, simdilik gereksiz karmasiklik olur.
"""
from __future__ import annotations

from collections import deque
from pathlib import Path

from .errors import SkyPathError
from .region_manifest import RegionManifest, RegionManifestError, load_region_manifest

MANIFEST_NAME = "region.manifest.json"

# Iki bolgenin "komsu" sayilmasi icin gereken en dusuk ortusme genisligi
# (derece). Yalniz kose/kenar temasi eden (pratik anlamda kullanilamayan)
# bolgeleri elemek icindir; gercek halo genisligi cok daha buyuktur (bkz.
# KURESEL_OLCEK_PLAN.md §6.1, minimum overlap 50 km).
_MIN_NEIGHBOR_OVERLAP_DEG = 0.1


class RegionDataUnavailableError(SkyPathError):
    """Istenen WGS84 nokta hicbir kayitli bolgenin bbox'ina dusmuyor."""


class RegionCatalog:
    """`artifacts/<region>/region.manifest.json` dosyalarini tarayan bolge kataloğu.

    Kurulusta bir kez dizini tarar (`_scan`), bozuk/uyumsuz manifest'leri
    sessizce atlamak yerine `load_errors()` ile raporlanabilir tutar. Nokta->
    bölge eşlemesi (`regions_for_point`/`best_region_for_point`) ve
    çakışan bölgeler arası BFS zincirleme (`shortest_region_path`) bu
    katalog üzerinden yapılır; `region_pool.py`'nin `RegionServicePool`'u
    hangi bölgeleri açacağına karar vermek için bunu kullanır.
    """

    def __init__(self, regions_dir: str | Path):
        self.regions_dir = Path(regions_dir)
        self._regions: dict[str, RegionManifest] = {}
        self._load_errors: dict[str, str] = {}
        self._scan()

    def _scan(self) -> None:
        if not self.regions_dir.is_dir():
            return
        for manifest_path in sorted(self.regions_dir.glob(f"*/{MANIFEST_NAME}")):
            region_dir_name = manifest_path.parent.name
            try:
                manifest = load_region_manifest(manifest_path)
            except RegionManifestError as exc:
                self._load_errors[region_dir_name] = str(exc)
                continue
            if manifest.region_id in self._regions:
                # Ayni region_id'yi tasiyan iki dizin varsa sessizce
                # birbirinin uzerine yazmak yerine reddedip raporlaniyor —
                # aksi halde hangi manifest'in yuklendigi dizin taramasinin
                # (sorted glob) sirasina bagli, sessiz ve kirilgan olurdu.
                self._load_errors[region_dir_name] = (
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
        """Id ile bolge manifestini doner; bilinmiyorsa `RegionDataUnavailableError`."""
        try:
            return self._regions[region_id]
        except KeyError:
            raise RegionDataUnavailableError(f"bilinmeyen region_id: {region_id!r}") from None

    def all_regions(self) -> list[RegionManifest]:
        """Basariyla yuklenmis tum bolge manifestlerinin listesi."""
        return list(self._regions.values())

    def load_errors(self) -> dict[str, str]:
        """Taranan ama reddedilen manifest'ler: {dizin_adi: hata_metni}."""
        return dict(self._load_errors)

    def regions_for_point(self, lon: float, lat: float) -> list[RegionManifest]:
        """`lon,lat` (WGS84) noktasini iceren tum bolgeler, en-derinden en-yuzeysele siralanmis."""
        hits = [r for r in self._regions.values() if r.contains_point(lon, lat)]
        hits.sort(key=lambda r: r.edge_margin(lon, lat), reverse=True)
        return hits

    def best_region_for_point(self, lon: float, lat: float) -> RegionManifest:
        """Noktayi iceren, bbox kenarlarina en uzak (en 'ic') bolge.

        Birden fazla bolge ortusuyorsa (halo bolgesi) bu, sinirdan uzak,
        marjinal olmayan bolgeyi secer. Hicbir bolge eslesmezse
        RegionDataUnavailableError.
        """
        hits = self.regions_for_point(lon, lat)
        if not hits:
            raise RegionDataUnavailableError(
                f"({lon:.4f}, {lat:.4f}) hicbir kayitli bolgenin bbox'ina dusmuyor"
            )
        return hits[0]

    @staticmethod
    def overlap_bbox(
        a: RegionManifest, b: RegionManifest
    ) -> tuple[float, float, float, float] | None:
        """Iki bolgenin WGS84 bbox kesisimi (west, south, east, north), yoksa None.

        Tarih degistirme cizgisi bu fonksiyonda ele alinmiyor (mevcut
        bolgelerin hicbiri onu gecmiyor) — KURESEL_OLCEK_PLAN.md §4.3'un
        normalize edilmis longitude gereksinimi ileri bir asama.
        """
        aw, asouth, ae, an = a.bbox_wgs84
        bw, bs, be, bn = b.bbox_wgs84
        west, south = max(aw, bw), max(asouth, bs)
        east, north = min(ae, be), min(an, bn)
        if west >= east or south >= north:
            return None
        return (west, south, east, north)

    def are_neighbors(self, a: RegionManifest, b: RegionManifest) -> bool:
        """Iki bolge, `_MIN_NEIGHBOR_OVERLAP_DEG`'i asan gercek bir bbox ortusmesine sahip mi.

        Sadece kose/kenar temasi eden (pratikte gecis icin kullanilamayan)
        bolgeleri komsu saymamak icin bir minimum ortusme esigi kullanilir.
        """
        if a.region_id == b.region_id:
            return False
        ov = self.overlap_bbox(a, b)
        if ov is None:
            return False
        west, south, east, north = ov
        return (east - west) >= _MIN_NEIGHBOR_OVERLAP_DEG and (north - south) >= _MIN_NEIGHBOR_OVERLAP_DEG

    def neighbor_graph(self) -> dict[str, set[str]]:
        """Tum bolgeler arasi komsuluk komsu-listesi (O(n^2) bbox karsilastirmasi
        — bu olcekte, region_catalog.py'nin tepesindeki not gibi, yeterli)."""
        regions = self.all_regions()
        graph: dict[str, set[str]] = {r.region_id: set() for r in regions}
        for i, a in enumerate(regions):
            for b in regions[i + 1:]:
                if self.are_neighbors(a, b):
                    graph[a.region_id].add(b.region_id)
                    graph[b.region_id].add(a.region_id)
        return graph

    def shortest_region_path(
        self, start_id: str, goal_id: str, max_hops: int | None = None,
    ) -> list[str] | None:
        """`start_id`'den `goal_id`'ye komsuluk grafinde EN KISA bolge zinciri
        (kendisi dahil, ornegin ['balkans-01','europe-central-01',
        'europe-west-01']). Yol yoksa ya da `max_hops`'u asiyorsa None.

        `max_hops`, zincirdeki KENAR (sinir gecisi) sayisinin ust siniridir —
        verilmezse sinirsizdir (yine de bolge sayisi sonlu oldugu icin BFS
        sonlanir).
        """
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
            for nxt in sorted(graph.get(path[-1], ())):
                if nxt in visited:
                    continue
                new_path = path + [nxt]
                if nxt == goal_id:
                    return new_path
                visited.add(nxt)
                queue.append(new_path)
        return None
