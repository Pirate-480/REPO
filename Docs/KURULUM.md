# SkyPath / Sürü GCS — Kurulum ve Çalıştırma

## 1. Gereksinimler

- **Python 3.14** — repo genelinde `py -3.14` ile çağrılıyor (Windows `py`
  launcher). Farklı bir Python sürümüyle test edilmedi.
- **Bağımlılıklar** — repoda `requirements.txt`/`pyproject.toml` **yok**
  (bilinçli bir boşluk, `PACKAGE_NOTES.txt`'e göre bu "source-light" bir
  paket; DEM/DB/artifact ikilileri de ayrı sağlanmak üzere hariç
  tutulmuş). Kod içindeki import'lardan çıkarılan gerekli paketler:
  - `numpy`, `scipy`, `pandas` — sayısal/graf işlemleri
  - `shapely`, `pyproj` — coğrafi geometri/projeksiyon
  - `matplotlib` — rapor/harita/profil PNG üretimi
  - `numba` — **opsiyonel ama şiddetle önerilir**; yoksa `search.py`/
    `resident.py` saf Python fallback'e düşer (çok daha yavaş), tile-native
    derlenmiş çekirdek ise Numba yoksa `RuntimeError("numba yok")` fırlatır
  - `fastapi`, `uvicorn` — `kinematik/` backend'i için
  - `sqlite3` — stdlib, v2 store formatı için
  - Node.js — sadece frontend için (bu dokümantasyonun kapsamı dışında),
    `run_frontend.bat` PATH'e portable bir Node ekliyor
- Bir sonraki adım olarak bir `requirements.txt` eklemek faydalı olur —
  bu doküman setinin kapsamı dışında tutuldu, istenirse ayrı bir iş olarak
  yapılabilir.

## 2. Backend'i çalıştırma

Kök: `suru_cc-proto-1.1.0/`. Dört `.bat` girişi var:

| Script | Ne yapar |
|---|---|
| `run_backend.bat` | Port 8000'i temizler, `SkyPath_PROFILE=global` (çok-bölgeli), `SkyPath_STORE=..\skypath_turkey_canonical_v2.db`, `SkyPath_SEARCH_MODE=tile_native`, `SkyPath_ASTAR_EPSILON=1.3` ile tam Türkiye/global profilini `py -3.14 -m uvicorn main:app --host 127.0.0.1 --port 8000` olarak başlatır. |
| `run_backend_resident_demo.bat` | `SkyPath_PROFILE=resident_demo`, `SkyPath_STORE=..\demo_erciyes.db` — küçük Erciyes demo bölgesiyle hızlı/hafif başlatma. Yeni özellikler önce burada denenir. |
| `run_frontend.bat` | Vite dev server (port 5173) — kapsam dışı. |
| `run_fullstack.bat` | Backend + frontend'i ayrı `cmd` pencerelerinde, 5sn arayla açar. |

Backend her zaman `127.0.0.1:8000`'de dinler. `/health` uç noktası
planlayıcının ısınma/store durumunu döner (bkz. `API.md`).

## 3. Testleri çalıştırma

```bash
# skypath çekirdeği (140 test)
py -3.14 -m pytest tests -q

# kinematik/simülasyon backend'i
py -3.14 -m pytest suru_cc-proto-1.1.0/kinematik -q
```

`pytest.ini` `tmp_path`'i `.pytest_tmp/` altına yönlendirir (C: sürücüsü
alan kısıtı notuyla) ve cache eklentisini kapatır.

## 4. `manual_pipeline/` ile backend'siz manuel rota deneme

Backend ayağa kaldırmadan, doğrudan `PlannerService.plan()` üzerinden
terminalden rota denemek için:

```bash
# Tek seferlik
py -3.14 manual_pipeline/run_pipeline.py \
  --start <lat> <lon> <msl> --goal <lat> <lon> <msl> --ceiling <m> \
  [--fast] [--macro] [--alt] [--epsilon <E>]

# Warm-cache interaktif konsol (Numba JIT + resident veri sıcak kalır)
py -3.14 manual_pipeline/realtime_console.py \
  --fast --ceiling 3000 [--macro] [--epsilon <E>]
```

Bayraklar:
- `--fast` — ağırlıklı A*, epsilon=1.05 (varsayılan epsilon=1.0, enerji-optimal)
- `--epsilon <E>` — özel ağırlık (≥1.0, `--fast` ile birlikte kullanılmaz)
- `--alt` — disk-mmap ALT heuristic'ini açar (varsayılan kapalı)
- `--macro` — 10km makro-profil koridor kısayolunu açar (şu an Türkiye'ye
  özel, statik, zone-free, epsilon>1 gerektirir)

**Dikkat:** `manual_pipeline` backend'in aksine irtifa=0 için otomatik
güvenli-irtifa yükseltmesi yapmaz — çağıran gerçekçi bir MSL irtifası
vermeli.

Çıktılar `manual_pipeline/outputs/<timestamp>/` altına yazılır: `route.csv`,
`route_map_turkiye_2d.png` (sadece rota tamamen `turkey-01` içindeyse),
`flight_profile.png`/`flight_profile_front.png`, `result.json`.

## 5. Offline veri pipeline'ı

Yeni bir bölge için (veya mevcut Türkiye verisini yeniden üretmek için)
çalıştırılması gereken adımlar, sırayla. Genel amaçlı orkestratör
`scripts/prebuild_area.py`'dir (aşağıdaki 1-5 arası aşamaları otomatik
çağırır); Türkiye'ye özel ek hızlandırma aşamaları (6-8) ayrı çalıştırılır.

| # | Script | Girdi | Çıktı |
|---|---|---|---|
| 1 | `scripts/offline.build_store` (`prebuild_area.py` çağırır) | Copernicus GLO-90 DEM GeoTIFF'leri + WGS84 bbox | `artifacts/<region>/store_v2.db` (SQLite CSR graph, v2) |
| 1' | *(Türkiye'ye özel alternatif)* `scripts/prebuild_turkey.py` | Aynı DEM verisi, tile-tile (Marmara→Ege→Türkiye sırasıyla) | `skypath_turkey_skypath_staging.db` (v1) → `scripts/migrate_store_v2.py` ile v2'ye taşınır |
| 2 | `scripts/build_canonical_terrain.py` | v2 store + DEM dizini | `canonical_terrain.bin` / `.manifest.json` (tek mozaik, 90m, resumable) |
| 3 | `scripts/build_resident.py` | v2 store | `resident.bin` / `resident.manifest.json` (mmap'lenebilir tek dosya) |
| 4 | `scripts/make_resident_sidecar_from_stats.py` (hızlı) veya `scripts/precompute_resident_lower_bound.py` (tam tarama, ~138sn) | resident binary + manifest | `resident_c_shaped.json` (admissible heuristic sidecar) |
| 5 | `scripts/build_alt_landmarks.py` (Türkiye'ye özel 8 landmark) veya `prebuild_area.py`'nin genel versiyonu | resident graph | `alt_landmarks.npy` / `.manifest.json` (opsiyonel: `scripts/convert_alt_table_uint16.py` ile küçültme) |
| 6 | `scripts/build_portal_graph.py` *(Türkiye'ye özel)* | resident binary | `artifacts/turkey_portal_v1.json` |
| 7 | `scripts/build_portal_profiles.py` *(Türkiye'ye özel, `--resume` destekli)* | portal graph | `artifacts/turkey_portal_profiles_v1.json` |
| 8 | `scripts/build_macro_profiles.py` *(Türkiye'ye özel, `--cell-m 10000`, `--resume`)* | resident binary | `artifacts/turkey_macro_profiles_10km_v1.json` |

Küçük/hızlı bir demo bölgesi için (ALT/resident aşamaları olmadan, sadece
DEM): `scripts/build_demo_store.py`.

Doğrulama araçları: `scripts/validate_canonical_terrain.py` (mozaik vs.
runtime DEM örneklemesi farkı), `scripts/validate_turkey_prebuild.py`
(10 uzun rota ile soğuk-başlangıç gecikmesi ölçümü).

Yeni bölge eklerken DEM verisi yoksa: `scripts/fetch_copernicus_dem.py`
(anonim S3 indirici).

Üretilen her bölge `artifacts/<region_id>/region.manifest.json` ile
kataloglanır (şema `skypath-region-v1`: `region_id`, `bbox_wgs84`,
`metric_crs`, `grid_spacing_m`, `tile_size_m`, `alt_layers_m`, `shards[]`,
`neighbors[]`). `skypath/region_catalog.py` başlangıçta `artifacts/*/region.manifest.json`
desenini tarar. Türkiye ayrıca eski/üst-seviye artifact adlarını da
(`artifacts/turkey_canonical_resident.bin`, `skypath_turkey_canonical_v2.db`
vb.) tutar — bazı eski benchmark ve portal/makro scriptleri hâlâ bunlara
doğrudan referans veriyor.

## 6. Benchmark ve rapor scriptleri

`scripts/benchmark_*.py` — kabul/gate testleri (rota kalitesi, adversarial
senaryolar, tile-native vs merged eşdeğerliği, portal/makro hiyerarşi
kıyaslaması, çok-bölgeli sınır-ötesi rota). `scripts/report_*.py` —
`results/` altına gidecek sunum çıktıları (gecikme, başarı/güvenlik oranı,
2B harita, CSR format kıyaslaması, parametre taramaları). Detaylı algoritma
açıklamaları için [`ALGORITMALAR.md`](ALGORITMALAR.md).
