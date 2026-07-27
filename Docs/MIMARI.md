# SkyPath / Sürü GCS — Mimari

Bu doküman sistemin genel mimarisini, katmanlarını ve bu katmanların
birbirine nasıl bağlandığını anlatır. Modül modül algoritma detayları için
[`ALGORITMALAR.md`](ALGORITMALAR.md); API uç noktaları için
[`API.md`](API.md); kurulum/çalıştırma için [`KURULUM.md`](KURULUM.md)
dosyalarına bakın.

## 1. Sistemin üç katmanı

```
┌─────────────────────────────────────────────────────────────────┐
│  3) suru_cc-proto-1.1.0/kinematik/   — FastAPI Sürü Simülasyonu   │
│     (İHA fiziği, alarm kuralları, mission yaşam döngüsü, WS/REST) │
│              │  skypath_adapter.py üzerinden çağırır              │
├─────────────────────────────────────────────────────────────────┤
│  1) skypath/                          — Çekirdek Rota Planlama    │
│     (PlannerService.plan() — A*, terrain, NFZ, çoklu-bölge)       │
│              │  önceden üretilmiş artifact'ları mmap/SQLite ile    │
│              │  okur                                              │
├─────────────────────────────────────────────────────────────────┤
│  2) scripts/ (offline build pipeline) + manual_pipeline/          │
│     (DEM → terrain → resident graph → ALT → portal/macro)         │
│     artifacts/<region>/ altına üretir                             │
└─────────────────────────────────────────────────────────────────┘
```

Üç katman birbirinden net şekilde ayrılmıştır:

- **Offline build pipeline** (`scripts/`) hiçbir zaman runtime'da
  çalışmaz; bir bölge için bir kez çalıştırılır ve `artifacts/<region>/`
  altına ikili/SQLite dosyalar üretir.
- **Çekirdek motor** (`skypath/`) bu üretilmiş artifact'ları okuyup
  rota hesaplayan, kendi başına da (backend'siz) kullanılabilen saf bir
  kütüphanedir — `manual_pipeline/` bunu doğrudan çağırır.
- **Simülasyon/API backend'i** (`kinematik/`) çekirdek motoru sarmalayıp
  gerçek zamanlı bir sürü uçuş simülasyonu ve HTTP/WebSocket arayüzü sunar;
  `skypath/` içine hiçbir zaman doğrudan dokunmaz, her zaman
  `skypath_adapter.py` üzerinden konuşur.

Bu üç katman + frontend (`suru_cc-proto-1.1.0/src`, bu dokümantasyonun
kapsamı dışında) tam sistemi oluşturur.

## 2. Çekirdek motor (`skypath/`) — modül haritası

### 2.1 Arama çekirdeği

| Modül | Rol |
|---|---|
| `gridgraph.py` | Bir bbox için 3B (yatay grid × MSL irtifa katmanları) CSR lattice inşa eder (`build_grid`). Her statik kenar bir kez `Validator` ile doğrulanır. |
| `search.py` | A* arama (`astar()`). Numba-JIT'li, tek parça ("merged") bir `GridGraph` üzerinde çalışır. **Üretimdeki "yedek/eski" yol** — tile-native başarısız olursa buraya düşülür. |
| `cch.py` | Contraction Hierarchies denemesi. **Hiçbir zaman üretime bağlanmadı** — 300 düğümlük resident alt-grafta düz Dijkstra'dan ~5.3x daha yavaş çıktı (witness-search/nested-dissection eksikliği). Sadece tarihsel referans, bkz. `docs/history/HIZLANDIRMA_HIYERARSI_PLANI.md`. |

### 2.2 Resident tile-native hızlı yol (üretimde asıl kullanılan)

| Modül | Rol |
|---|---|
| `resident.py` | `ResidentTileProvider` — tek büyük binary'yi (`resident.bin`) mmap'ler, **global graph'ı hiç materialize etmeden** tile-tile A* çalıştırır (`_tile_native_kernel`, Numba-derlenmiş). `service.py`'nin `SkyPath_SEARCH_MODE=tile_native` olduğunda çağırdığı asıl yol. |
| `store.py` / `tileprovider.py` | `CSRStore` (SQLite CSR tile formatı, v1/v2) + `SQLiteTileProvider` (LRU RAM bütçeli, seçili tile'ları tek bir `GridGraph`'a merge eder) — "merged" yolun veri kaynağı. |
| `precomputed_csr.py` | Sabit bir koridor için önceden merge edilmiş, mmap'li tek bir `GridGraph` artifact'ı — merged'den tile-native'e geçiş sürecinde bir ara adım. |

`service.py.plan()` her zaman önce tile-native'i dener; herhangi bir
istisna veya desteklenmeyen bir senaryoda (ör. bölge/zone edge-case)
otomatik olarak merged yola düşer. İki yolun da aynı sonucu ürettiği
`tests/test_resident_tile_native.py` ve `tests/test_store_search.py` ile
doğrulanmıştır — yani bu "iki rakip implementasyon" değil, "hızlı yol +
güvenlik ağı" tasarımıdır.

### 2.3 Arazi & uçuşa yasak bölge (NFZ)

| Modül | Rol |
|---|---|
| `terrain.py` | `TerrainGrid`/`CanonicalTerrainGrid` — mmap'li DEM, bilinear örnekleme, chunk+LRU cache (deterministik sonuç için). |
| `zones.py` | `NoFlyZone`/`InflatedZone` — 2B poligon + irtifa bandı, araç güvenlik payıyla şişirilmiş, vektörize edilmiş nokta/kenar engelleme testleri. |
| `zonemask.py` | `ZoneMaskManager` — sabit bir `GridGraph` üzerinde idempotent, refcounted düğüm/kenar maskeleri. Zone ekleme/çıkarma asla yeniden ön-işleme veya CCH tetiklemez. |
| `alt_disk.py` / `landmark_alt.py` | **Dikkat: "ALT" irtifa değil, "A*, Landmarks, Triangle-inequality" heuristic hızlandırmasıdır.** `landmark_alt.py` RAM içi, `alt_disk.py` ülke ölçeği için disk-mmap'li landmark tablosu tutar; A* heuristic'ini enerji alt sınırının ötesinde sıkılaştırır. |

### 2.4 Çoklu-bölge / makro hiyerarşi

| Modül | Rol |
|---|---|
| `region_catalog.py` / `region_manifest.py` | `artifacts/<region>/region.manifest.json` dosyalarını tarayan katalog; nokta→bölge eşlemesi ve çakışan bölgeler arası BFS zincirleme. |
| `region_pool.py` | `RegionServicePool` — her bölge için kendi artifact'larından bir `PlannerService` inşa eder (LRU limitli, pin/unpin). Eksik artifact varsa sessiz fallback YOK, hata fırlatır. |
| `macro_profile_graph.py` / `macro_guide.py` | 10km'lik makro-hücre profil grafiği — sadece ince aramaya **koridor önerisi** sunar, kendisi asla bir rota değildir. |
| `portal_graph.py` / `portal_profiles.py` / `portal_state_graph.py` | Aynı fikir tile granülerliğinde — tile giriş/çıkış maliyetlerinden bir portal grafiği kurup tile koridoru önerir. |
| `attach.py` | Keyfi başlangıç/hedef noktalarını en yakın graph düğümlerine dinamik olarak doğrulanmış (LoS+gamma+zone) kenarlarla bağlar. |

**Önemli:** Makro/portal hiyerarşisi şu an **"shadow mode"**dadır —
test edilen corpus'ta varsayılan 25km düz-çizgi koridorundan daha dar bir
koridor önermedi, yani kodda bağlı ama üretimde henüz "aktif" değil
(bkz. `docs/history/HIZLANDIRMA_HIYERARSI_PLANI.md`).

### 2.5 Orkestrasyon katmanı

| Modül | Rol |
|---|---|
| `service.py` | `PlannerService` — tek giriş noktası. `ensure_region/ensure_corridor` → endpoint attach → A* (tile-native veya merged) → `raw_path_gate → shortcut_multipass → fillet_path → final_validate` → JSON sonuç. `NoPathError` durumunda otomatik koridor genişletme dener. |
| `config.py` | `PlannerConfig` — tüm kinematik/güvenlik/enerji/grid/runtime parametrelerinin **tek kaynağı** (immutable frozen dataclass). Kod içinde başka yerde sabit sayı yok. |
| `errors.py` | `SkyPathError` hiyerarşisi (`NoPathError`, `NoSafeRawPathError`, `UnvalidatedStoreError`, `RegionTooLargeError`). |
| `validate.py` | `Validator` — LoS/gamma/clearance/ceiling/zone kontrolünün **tek kaynağı**; offline build, dinamik attach kenarları ve postprocess gate'i aynı doğrulamayı kullanır. |
| `postprocess.py` | Ham yol güvenlik gate'i, çok geçişli görüş-hattı kısaltma (shortcut), köşe yumuşatma (fillet arc) — her adım kendi geometrisini yeniden örnekleyip doğrular. |
| `energy.py` | Sabit kanat güç/enerji maliyet modeli + A*'ın admissible heuristic alt sınırı. |
| `offline.py` | `build_store()` — bbox'ı tile'layıp her tile'ın grid'ini kurup `CSRStore`'a yazan offline batch job. Runtime bunu asla çağırmaz. |

## 3. Offline build pipeline (`scripts/` + `manual_pipeline/`)

Detaylı adım adım komutlar için [`KURULUM.md`](KURULUM.md#offline-veri-pipelinei).
Özet: ham Copernicus DEM verisinden başlayıp sırasıyla v2 CSR store →
canonical terrain mozaiği → resident binary → ALT landmark tablosu
üretilir; Türkiye'ye özel ek olarak portal graph → portal profilleri →
makro profiller inşa edilir. Hepsi `artifacts/<region_id>/` altında
`region.manifest.json` ile kataloglanır, `region_catalog.py` bunu okur.

`manual_pipeline/` bu pipeline'ın çıktısını backend olmadan, doğrudan
`PlannerService.plan()` çağırarak terminalden test etmek için bir CLI
aracıdır.

## 4. Simülasyon/API backend'i (`kinematik/`)

`suru_cc-proto-1.1.0/kinematik/main.py`, FastAPI ile bir "UAV Swarm
Orchestrator" sunar: mission kabul edip arka planda planlama yapan,
`CoordinatedUAVEngine`/`SwarmEngine` ile İHA kinematiğini 50Hz'de simüle
eden, alarm/telemetri/harita üreten bir servis. `skypath/` ile tek temas
noktası `skypath_adapter.py`'dir — bu adapter tek-bölge planlamayı
doğrudan `PlannerService` ile, çok-bölgeli (sınır ötesi) planlamayı ise
`global_route.GlobalRegionCoordinator` ile yapar. Detaylar için
[`API.md`](API.md) ve [`ALGORITMALAR.md`](ALGORITMALAR.md#kinematik-fizik-modeli).

## 5. Mimari kararların kısa gerekçeleri

- **Neden tile-native (resident) var, merged'i tamamen değiştirmedi?**
  Tile-native çok daha hızlı ama daha az test edilmiş bir koddu; production'ı
  riske atmamak için "hızlı yol dene, olmazsa kanıtlanmış yavaş yola düş"
  şeklinde tasarlandı. İkisinin eşdeğerliği testlerle kanıtlanana kadar
  (`tests/test_resident_tile_native.py`) bu güvenlik ağı zorunluydu.
- **Neden CCH terk edildi?** Ölçülen performans beklentinin tersineydi
  (daha yavaş) — doğru contraction ordering (witness search, nested
  dissection) olmadan CCH'nin teorik avantajı gerçekleşmiyor. Bu, "CCH
  kötü bir fikir" değil, "bu haliyle production'a değmez" kararıdır.
- **Neden makro/portal hiyerarşisi shadow mode'da?** Ölçümlerde mevcut
  sabit-genişlik koridor stratejisinden daha iyi çıkmadılar (henüz). Kod
  hazır ve test edilebilir durumda tutuluyor, aktif hale getirmek ayrı bir
  karar/iş.
- **Neden `PlannerConfig` tek bir frozen dataclass?** Kinematik/güvenlik
  parametrelerinin (irtifa tavanı, dönüş açısı limiti, güvenlik payı vb.)
  kodun farklı yerlerinde tutarsız kopyalarının oluşmasını engellemek —
  tek kaynak, tek doğruluk.
