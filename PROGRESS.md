# RouteCore Proje Durumu (handoff notu)

> Bu dosya, projeyi devralan bir mühendis/AI agent'ın hızla bağlam kazanması için tutulur.
> **Ana talimat belgesi:** [rota_planlayici_kurulum_promptu.md](rota_planlayici_kurulum_promptu.md) — güvenlik
> invariantları (§3) ve YASAKLAR (§12) ihlal edilemez. Kurulum sırası §13'ü takip ettik.

Son güncelleme: 2026-07-16 (sabah — çalıştırma/çökme düzeltmeleri, bkz. "2026-07-16 düzeltmeleri")

## DURUM: §13'ün tüm adımları TAMAM — 50/50 test geçiyor, gerçek DEM'de uçtan uca
## demo + benchmark koşuldu. RouteCore, `suru_cc-proto-1.1.0` GCS'ine backend olarak entegre edildi.

## Yol haritası uygulama günlüğü

- **2026-07-16 — Hızlandırma planı hazırlandı (ONAY BEKLİYOR):**
  [HIZLANDIRMA_PLANI.md](HIZLANDIRMA_PLANI.md) — mentör geri bildirimi ("1 sn
  üstü") üzerine. Kök neden: `ensure_corridor` yalnız BİREBİR aynı karo setinde
  yeniden kullanıyor; birleşik graf + DEM mozaiği + KDTree her sorguda yeniden
  kuruluyor (A* zaten 0.03–0.2 sn). Paketler: P0 ölçüm → P1 üst-küme yeniden
  kullanım → P2 arazi cache → P3 artımlı graf → P4 açılış ısıtma → P5 UI
  prefetch → (koşullu) P6 kaba-grid. Hedef: demo senaryosu <0.5 sn.

- **2026-07-16 — Ön koşul / sürüm kontrolü:** Mevcut Git deposu ve başlangıç commit'i
  (`1284a1b`, `ilk`) doğrulandı. `.gitignore` eklendi: SQLite store'ları, Copernicus
  DEM klasörü, Python/pytest önbellekleri, Node bağımlılıkları ve yerel rota arşivleri
  hariç tutuluyor. Çalışma alanındaki önceden var olan `route_core/config.py` ve `PROGRESS.md`
  değişiklikleri korunarak commit kapsamına alınmadı.

- **2026-07-16 — Paket 0 / adversaryal benchmark: TAMAM:**
  `scripts/benchmark_adversarial.py`, sabit `seed=20260716` ile Erciyes DEM/store
  üzerinde beş kritik rejimi çalıştırır: alçak irtifa engebeli arazi, dar NFZ koridoru,
  düşük katmanları kapatan zorunlu tırmanış duvarı, çok-waypoint kavşağı ve endpoint
  attachment geometrisi. Her rota için dönüş yarıçapı/açısı, endpoint ilk-son bacak
  açıları, dikey rampa sayacı ve B için koridor-genişletme sayacı JSON'a yazılır.
  Taban çıktısı: `artifacts/adversarial_baseline_2026-07-16.json`; tek-bacak vakalar
  4/4 READY, waypoint vakasının iki bacağı READY. Ölçülen en keskin waypoint kavşağı
  78.690°, zorunlu tırmanışta en büyük gamma 15.963° (sınır 20°), reverse-attachment
  vakasında minimum fillet yarıçapı 158.958 m oldu. Tekrar koşusunda rota metrikleri
  birebir deterministik kaldı.
  Grid doğrulaması: 500 m katman farkı için gereken yatay mesafe 1373.739 m; mevcut
  koprime offset seçimi 3.162 kolon / 1581.139 m kullanıyor. Yüklenen grafikte
  10,235,522 geçerli katman-geçiş kenarı bulundu ve maksimum gamma 17.548° — dikey
  geçişlerin rampalı olarak gerçekten üretildiği doğrulandı. `tests/test_benchmark_adversarial.py`
  3/3 geçiyor. Tam suite denemesinde 53 test geçti; kalanlar bu paketten bağımsız iki
  mevcut durum nedeniyle tamamlanamadı: çalışma ağacındaki `ceiling_m=2500` değişikliği
  eski testin 2700 m beklentisiyle çelişiyor ve `.pytest_tmp` erişim izni pytest temizliğini engelliyor.

- **2026-07-16 — Paket A / karo formatı v2: TAMAM:** `CSRStore`, v1 okumayı koruyarak
  `format_version=2` için zstd seviye 3 sıkıştırılmış bloblar ekledi. v2 edge hedefi,
  kaynak-tile'a göre `int32` yerel indeks ile imzalı komşu-tile deltası olarak saklanır;
  yerel indeks kaynak-node farkı biçiminde kodlandığı için sıkıştırma verimli kalır. Yeni
  build'ler v2 üretir; `scripts/migrate_store_v2.py` mevcut v1 store'u ayrı v2 dosyasına
  migrate eder, v1 bloblarını kaldırır ve `VACUUM` uygular. Erciyes gerçek ölçümü:
  238,587,904 B → 4,255,744 B (%98.216 küçülme; 15 MB hedefini geçer); aynı graf yükünde
  cold store-load medyanı 1.2733 s → 0.7645 s. Paket 0 v1/v2 karşılaştırmasında 4/4 tek
  bacak ve 2/2 waypoint bacağı READY; maliyetler ve rota metrikleri birebir aynı kaldı.
  Cross-tile node dizisi, v1/v2 round-trip ve zstd yerel-hedef blob testleri eklendi.
  Tüm test paketi: **72/72 geçti**. Ayrıntılı ölçüm:
  `artifacts/store_v2_validation_2026-07-16.json`.

- **2026-07-16 — Paket B / koridor + LRU: UYGULANDI, saha kabulü E öncesi bekliyor:**
  `SQLiteTileProvider` artık tile bloblarını RAM-bütçeli (varsayılan 2 GiB), kilitli LRU'da
  ayrı tutuyor; sorgu için sadece start→goal koridorunu (W=60 km, ardından 2W/4W) birleştiriyor.
  Her sonuçta `corridor_width_m`, `corridor_widening_count` ve tile-cache hit/miss metası var.
  Kısa görevlerde stabil tile zarfı sıcak yüklemeyi koruyor. GCS adapter'daki 300 km reddi ve
  uzak görevde servis sıfırlama kaldırıldı; lazy v1 store da aynı cache/koridor yüzeyini kullanır.
  LRU hit ve koridorun bbox'tan dar olduğunu doğrulayan test eklendi; mevcut tam suite 72/72 geçti.
  500+ km READY/RSS ve gerçek NFZ genişletme kabulü, Türkiye koridorundaki eksik lazy tile'ların
  ilk kez inşa edilmesini gerektiriyor; bu uzun saha koşusu Paket E ön-inşası öncesi ayrı ölçülecek.

- **2026-07-16 — Paket C / yön-farkındalıklı endpoint attachment: TAMAM:** Endpoint adayları
  artık KDTree mesafesine ek olarak görev yönünden sapma cezasıyla sıralanıyor ve sanal edge'in
  ilk statik devam kenarıyla `r_min` yarıçaplı dönüşe sığıp sığmadığı kontrol ediliyor. Yön veya
  fizibilite adaylarının tamamı elenirse eski, doğrulanmış mesafe-bağlantısına geri dönülür.
  Adversaryal sette READY 4/4 kaldı; tek-bacak endpoint açıları toplamı 85.575° → 84.167°.

- **2026-07-16 — Paket D / dönüş kalitesi: TAMAM:** Fillet artık yarıçapı `r/2` ile
  fiziksel olmayan değerlere indirmez; cruise yarıçapı sığmazsa yalnızca `v_min` tabanına
  kadar yavaşlama denenir. Düzlemsel bir köşe `r_min(v_min)` ile de sığmıyorsa
  `sharp_corner` planlama hatası olur. Bacak-bacak planlanan görevlerde waypoint kavşakları
  ayrıca fiziksel fillet ile uzlaştırılır ve kavşak açıları meta'ya eklenir. Tam suite: 73/73 geçti.

- **2026-07-16 — E öncesi grid parametresi dondurma: TAMAM (RouteCore resmî veri):** Uretici'ın
  RouteCore teknik verisine göre servis tavanı 10,000 ft → `ceiling_m=3048`, seyir hızı 70 KTAS →
  `v_cruise_mps=36.011`, operasyonel irtifa/tavanla uyumlu katmanlar
  `alt_layers_m=(1500, 2000, 2500, 3000)` olarak donduruldu. `grid_spacing_m=500` ve
  `tile_size_m=50,000` korundu. `mass_kg=800` RouteCore MTOW'a güncellendi. Stall hızı, maksimum
  yatış/tırmanış limiti ve aerodinamik katsayılar resmî sayfada bulunmadığından bunlar
  mühendislik varsayımıdır; enerji sonucu uçuş testi/üretici verisiyle kalibre edilmeden
  kesin performans iddiası olarak kullanılmayacak.

- **2026-07-16 (öğleden sonra) — Fullstack demo doğrulaması (Claude incelemesi):**
  `run_backend.bat`'a `ROUTE_CORE_STORE=..\route_core_turkey_v2.db` eklendi — **kritikti**: bat
  env vermediği için backend eski v1 `route_core_turkey_lazy.db`'ye (eski 1500–4500 m
  katmanlar, yeni `alt_layers=(1500..3000)`/`ceiling_m=3048` config'iyle çelişir)
  düşüyordu. Yeni store: v2 format, **840 karo, 302 MB**. Uçtan uca doğrulanan:
  route_core 58/58 + frontend 151/151 test; API'den kısa görev (35 km) **3.7 sn** READY,
  İstanbul→İzmir (~340 km, eski sınırda reddedilirdi) **21 sn** READY, lazy inşa
  logu YOK; backend RSS ~2.5 GB (LRU bütçesi dahilinde); headless tarayıcıda UI
  üzerinden görev→telemetri→uçuş→panel akışı hatasız. Bilinen sınır: uzun görevde
  21 sn'nin baskın maliyeti sorgu başına koridor birleştirme+KDTree; LRU tekrar
  isteği hızlandırmıyor (blob cache hit oluyor ama merge yeniden) — sonraki
  optimizasyon adayı. `route_core_turkey_staging.db` (25 GB, v1 staging) migration
  bitti; disk için silinebilir (kullanıcı onayıyla).

- **2026-07-16 — Rota haritası PNG özelliği:** Her görev READY olduğunda
  `kinematik/route_map.py` ayrı bir daemon thread'de (planning_lock'u bloklamaz,
  best-effort) 2D harita üretir: DEM'den örneklenen yükselti arka planı
  ('terrain' colormap + colorbar), üzerine uçuş irtifasına göre renklendirilmiş
  rota ('plasma' + ayrı colorbar), start/goal işaretleri, lat/lon başlık.
  Çıktı: `artifacts/route_maps/route_<mission_id>.png`. Kanca: main.py
  READY sonrası `render_route_map_async`. API'den gerçek görevle doğrulandı.

- **2026-07-16 — Paket E işletim hazırlığı:** `scripts/prebuild_turkey.py` Marmara→Ege→Türkiye
  sıralı, tile-bazlı checkpoint/ETA JSON'u ve `prebuild.stop` ile güvenli durdurma desteğiyle eklendi.
  İlk Marmara pilotu 3/3 tile'ı 7.1 saniyede tamamladı (ortalama 2.4 s/tile); staging store
  102.4 MB. Bu düz/az engebeli pilot, tüm Türkiye için iyimser alt sınırdır.
  Marmara–Ege öncelik kuyruğu checkpoint'ten tamamlandı: 185 tile, durum `COMPLETE`.

## GCS entegrasyonu (suru_cc-proto-1.1.0/)

Frontend (React 19 + Cesium) zaten görev-bazlı bir Python backend sözleşmesi
konuşuyor (`src/backendAdapter/backendMissionClient.js`): `POST /plan` →
`GET /plan/status/{id}` (READY'ye kadar poll) → `GET /plan/path-bytes/{id}`
(GPLN binary rota) → `ws://.../ws/telemetry/{id}` (MAVLink v2) + alarms +
telemetry-extra. **Frontend'e hiç dokunulmadı** — eski backend'in
(`kinematik/main.py`) EKSİK `planning/` paketine bağımlı planlama katmanı
RouteCore ile değiştirildi:

- `kinematik/route_adapter.py` (YENİ): RouteCore köprüsü.
  - `LazyDEMTileProvider`: istenen bbox'ın eksik CSR tile'larını Copernicus
    DEM'den ANINDA inşa edip `d:/pathplanning/route_core_turkey_lazy.db`'ye kalıcı
    yazar (origin SABİT (0,0); bölge başına bir kez ~7 s/tile, sonrası sıcak).
  - Görev-bazlı no-fly zone'lar: GeoJSON → metrik NoFlyZone; formasyon
    yarıçapı yatay tampon olarak eklenir; plan bitince zone kaldırılır.
  - Ara noktalar bacak bacak planlanır; ara nokta irtifası en yakın güvenli
    grid katmanına yükseltilir (yo-yo önlenir). Orbit ("Çember At") irtifası
    çember altındaki arazi maksimumuna göre önceden hesaplanır.
  - Uzak ardışık görevlerde (İstanbul→Adana) region zarfı sınırsız büyümesin
    diye servis tazelenir; tek görev bölgesi 300 km ile sınırlı.
  - Env: `ROUTE_CORE_ROOT`, `ROUTE_CORE_STORE`, `ROUTE_CORE_DEM_DIR`.
- `kinematik/main.py`: `pipeline_config/build_roadmap/fast_create_path/
  TerrainMap3D/GlobalTerrainMosaic` importları ve legacy yerel-planlayıcı dalı
  SİLİNDİ; `_run_route_planner` + sadeleşmiş `plan_mission_task` kaldı. Sürü
  simülasyonu (SwarmEngine/CoordinatedUAVEngine), MAVLink telemetri, alarmlar,
  debug endpoint'leri AYNEN korundu.
- **pack_keys düzeltmesi** (`route_core/store.py`): negatif lattice indeksleri (origin'in
  güneyi/batısı) bias'sız OR'lanınca farklı node'lar aynı anahtara eşleniyordu —
  Adana'da tüm edge hedefleri yanlıştı (A* 1403 node'da tıkanıyordu). `_KEY_BIAS
  = 2^22` eklendi; db formatı değişmedi (pack yalnız yüklemede kullanılıyor).
  Regresyon testi: `test_pack_keys_negative_indices_unique`.
- Doğrulanan akış (Adana bölgesi): NFZ + ara noktalı görev READY; ara nokta
  NFZ içindeyse net FAILED mesajı; orbit görevi READY (3+36 waypoint GPLN).
- Node.js v24.18.0 LTS **portable** olarak `D:\tools\node`'da (installer yok);
  `npm install` + 149/149 frontend testi geçti.
- Başlatma: `run_backend.bat` (port 8000) + `run_frontend.bat` (port 5173).
  Cesium Ion token GEREKMİYOR (uydu karoları Google template'i / yerel karolar).

## 2026-07-16 düzeltmeleri

- **Bat dosyaları çalışmıyordu** ("çift tıklayınca pencere anında kapanıyor"):
  `run_backend.bat` artık `py -3.14` kullanır (bağımlılıklar Python 3.14'te; düz
  `python` uvicorn'suz 3.11'e gidiyordu), `run_frontend.bat` portable Node'un
  YENİ yerini (`C:\Users\PC_9843\Desktop\node-v24.18.0-win-x64`) kullanır
  (D:\tools\node artık yok). İkisine de hata okunabilsin diye `pause` eklendi.
  Eksik `pymavlink` 3.14'e kuruldu.
- **Frontend çökmesi** ("yol planlanıp çizildikten sonra uçağa tıklayınca GCS
  unexpected error"): kök neden `UnitDetailsPanel.jsx#AircraftCard` —
  `ac.fuelRangeKm.toFixed(0)`; idle roster uçaklarında bu alan HİÇ YOK (sadece
  backend telemetry-extra anketi doldurur) → TypeError → ErrorBoundary'ye düşüş.
  Kart artık eksik alanları "—" gösterir. İkincil enkaz: boundary remount'unda
  React 19 unmount cleanup'ları destroy edilmiş Cesium viewer'ın `.scene`/
  `.entities`'ine dokunup zincirleme çöküyordu — 12 dosyada cleanup'lara
  `viewer.isDestroyed()` koruması eklendi. Regresyon testi:
  `src/components/UnitDetailsPanel.test.jsx` (artık 151 frontend testi).
- **SQLite thread hatası** (3. görevde "SQLite objects created in a thread..."):
  `route_adapter` global `_service` store bağlantısını ilk isteğin threadpool
  thread'inde açıp önbellekliyor; FastAPI sonraki görevi başka worker'da
  koşturunca patlıyordu. `route_core/store.py#CSRStore` bağlantısı artık
  `check_same_thread=False` (güvenli: tüm planlama `planning_lock` ile seri).
  Doğrulama: route_core testleri 50/50.

## Açık hedefler (kullanıcıyla konuşuldu, 2026-07-16)

> **Detaylı plan: [YOL_HARITASI.md](YOL_HARITASI.md)** — 5 iş paketi (format v2,
> koridor+LRU, attachment, fillet, ön-inşa), kabul kriterleri ve sırasıyla.
> Durum: kullanıcı onayı bekleniyor.

- **300 km üstü hedefler:** sınırın sebebi dikdörtgen bölge zarfı (500 km görev
  = 100 karo inşa + RAM). Plan: (1) Türkiye genelini offline ön-inşa (~416 karo,
  ~25 GB, bir defalık ~10-15 saat; karo başına ~61 MB ölçüldü), (2) zarf yerine
  start→goal KORİDOR yükleme (±50-60 km) → mesafe sınırsız, RAM sınırlı.
  Henüz onay/başlama yok.
- **Planlama süresi:** sıcak arama zaten 0.03-0.2 s (benchmark 2026-07-16);
  4 dk'lık vakalar tamamen ilk-ziyaret lazy karo inşası. Ön-inşa bunu çözer.

## Ortam (2026-07-16 itibarıyla güncel)

- Windows 11. **Backend Python 3.14** (`py -3.14`; AppData altında, tüm paketler
  burada: numpy, scipy, pyproj, rasterio, shapely, fastapi, uvicorn, pymavlink,
  pytest). 3.11 de kurulu ama paketsiz — düz `python` ona gidebilir, KULLANMA.
- Node.js v24.18.0 **portable**: `C:\Users\PC_9843\Desktop\node-v24.18.0-win-x64`
  (PATH'te değil; bat dosyası geçici ekler). Eski D:\tools\node yolu GEÇERSİZ.
- Proje yolu: `C:\Users\PC_9843\Desktop\newestPlan` (eski d:/pathplanning
  referansları geçersiz; `route_core_turkey_lazy.db` de proje kökünde, 3.5 GB / 57 karo).
- DEM verisi: `COP90_hh_subset_34N_43N_24E_45E/` — 193 adet Copernicus GLO-90 1×1° GeoTIFF
  (34–43N, 24–45E, ~889 MB, WGS84). Eksik tile = deniz (elevation 0).
- Git repo DEĞİL (henüz `git init` yapılmadı).

## Mimari kararlar (belgeye ek olarak alınanlar)

- **Metrik CRS:** Türkiye için özel Lambert Conformal Conic (`route_core/config.py` → `TURKEY_LCC`).
  Tüm planlama bu uzayda; WGS84'e dönüş yalnızca export'ta (`service.to_wgs84`).
- **Heuristic alt sınırı:** `2W·√(C_D0/(π·e·AR))` J/m — ρ'dan bağımsız, her irtifada geçerli.
  Potansiyel terim: `Δh>0 → W·Δh`, `Δh<0 → η·W·Δh`. Türetim `route_core/energy.py` docstring'inde;
  admissibility `test_energy.py` + `test_astar_optimal_vs_dijkstra` ile doğrulanır.
- **Negatif edge önlemi:** `edge_costs` maliyeti `max(E, 1e-3·L, 1e-9)` tabanına kırpar
  (kırpma maliyeti artırır → admissibility bozulmaz).
- Terrain heightmap satır sırası: `z[iy, ix]`, satır 0 = **ymin** (rasterio north-up'tan flip).
- Grid katmanları MSL cinsinden mutlak: 1500..4500 m, 500 m adım (`alt_layers_m`).
- **Endpoint attachment (2 kademeli sağlamlaştırma, gerçek-DEM benchmark'ında 3 FAILED sonrası):**
  1. KDTree z ekseni `1/tan(γ_max)` ile ölçekli (`attach._z_scale`) — "en yakın" aday
     erişilebilirlikle hizalanır; yoksa katman arasındaki endpoint'in dik üstündeki/altındaki
     (γ>20° → geçersiz) node'lar tüm aday listesini işgal ediyordu.
  2. İlk `attach_k` adaydan hiçbiri tutmazsa k kademeli büyür (4×, 16×, ... n'e kadar).
- **A* performansı (hot<1s hedefi için, ~10× hızlandırma):** goal'a göre TÜM node'ların
  heuristic'i sorgu başında tek vektörize geçişte ön-hesaplanır (`H` dizisi); expansion içi
  komşu relax'ı numpy ile vektörize. Bkz. `route_core/search.py`.

## Dosya haritası

```
route_core/
  errors.py       — NoPathError, NoSafeRawPathError, UnvalidatedStoreError, RegionTooLargeError
  config.py       — PlannerConfig (frozen): kinematik, tamponlar, enerji, grid; R_min, buffer property'leri
  terrain.py      — find_dem_tiles, load_terrain (merge+reproject → TerrainGrid), sample (bilinear, vektörize)
  zones.py        — NoFlyZone(polygon_xy, zmin, zmax), InflatedZone (buffer + prepared geom)
  validate.py     — Validator: point_ok, segment_ok, segments_ok (vektörize), path_ok, sampled_points_ok
  energy.py       — isa_density, p_level, e_min_per_m, edge_costs, edge_cost, heuristic (hepsi vektörize)
  gridgraph.py    — GridGraph (CSR: xyz, indptr, indices, weights), build_tile_graph (statik LoS/γ doğrulamalı)
  store.py        — CSRStore (SQLite, tile'lı, meta+validated bayrağı), merge_tiles
  offline.py      — build_store (bbox→tile'lar→store), make_dem_terrain_fn
  attach.py       — build_kdtree (z-ölçekli!), attach_endpoints (dinamik edge'ler validator'dan geçer)
  search.py       — astar (array tabanlı, H ön-hesaplı, vektörize relax; blocked/edge_blocked maskeleri)
  postprocess.py  — raw_path_gate, shortcut_multipass, fillet_path (ArcSeg/LineSeg), final_validate, route_length
  zonemask.py     — ZoneMaskManager (idempotent refcount; blocked_nodes/blocked_edges/active_zones)
  service.py      — PlannerService: ensure_region (cold/hot), add/remove_zone, plan (tam hat), to_wgs84
  tileprovider.py — TileProvider protokolü + SQLiteTileProvider
scripts/
  build_demo_store.py — Erciyes çevresi 100×100 km store inşası (29 s, 238 MB, ~258k node/14.5M edge)
  benchmark.py        — seed'li 15 sorgu, faz süreleri + route/direct + eşik kontrolü (§14)
  demo_e2e.py         — dağ sakınması + NFZ ekle/kaldır + WGS84 JSON export senaryosu
tests/            — 49 test: test_config, test_terrain, test_validate, test_energy, test_zones,
                    test_gridgraph, test_store_search, test_postprocess, test_zonemask, test_service
demo_erciyes.db   — inşa edilmiş demo store (yeniden üretmek: python scripts/build_demo_store.py)
```

## Benchmark sonuçları (2026-07-15, demo_erciyes.db, seed=42, 15 sorgu)

- READY 15/15; safety violation 0 (final validation garantisi).
- route/direct: median 1.000, p90 1.000 (bu irtifalarda düz hat çoğunlukla güvenli).
- Hot latency: median 0.114 s, p90 0.238 s, max 0.275 s (**hedef <1 s: OK**).
- Cold-load: 2–5 s (100×100 km bölge, KDTree dahil).
- Demo (Erciyes hattı 2000 m): dağ rotayı saptırıyor (ratio 1.139, fillet'li 9 segment);
  rota üstüne NFZ konunca planner dağın üzerinden tırmanmayı seçiyor (enerji-optimal davranış);
  zone kaldırılınca rota birebir geri geliyor (idempotency).

## §13 kurulum sırası — durum

- [x] 1. Temel katman (config/errors/terrain/zones/validate/energy) + unit testler
- [x] 2. Tek-tile 3B grid + statik LoS/γ doğrulama
- [x] 3. SQLite CSR store + array A* + admissibility testi (Dijkstra referanslı)
- [x] 4. Endpoint attachment (z-ölçekli KDTree + k-eskalasyon + dinamik edge doğrulama)
- [x] 5. Raw-path gate + final validation (smoothing'den ÖNCE ve SONRA)
- [x] 6. Köşe-bazlı fillet smoothing (+ çok-geçişli shortcut)
- [x] 7. No-fly zone maskesi (graph + endpoint birlikte, idempotent refcount)
- [x] 8. Cold-load + hot service + TileProvider
- [x] 9. Route-quality benchmark (gerçek DEM, Erciyes bölgesi)

## Açık uçlar / sonraki adımlar (öncelik sırasıyla)

1. `git init` + ilk commit yapılmadı (kullanıcıya sorulmalı; .gitignore'a *.db, .pytest_tmp,
   __pycache__, DEM klasörü girmeli).
2. Benchmark'ta ratio hep 1.000 çıkıyor çünkü sorgular yüksek irtifalı; alçak irtifalı /
   engebeli sorgu seti eklenirse smoothing kalitesi daha iyi ölçülür (demo_e2e bunu tekil gösteriyor).
3. Türkiye geneli store (tek seferlik offline inşa) denenmedi — bkz. yukarıdaki
   "Açık hedefler": ~416 karo / ~25 GB / ~10-15 saat (karo başına ~61 MB, lazy
   store ölçümünden). tile_size/grid_spacing ayarı gerekebilir.
4. ~~C: sürücüsü dolu~~ (2026-07-16: proje C:'de sorunsuz çalışıyor, 3.5 GB
   store C:'ye yazılabildi — güncel disk durumunu büyük inşadan önce kontrol et).

## 2026-07-16 - Türkiye ön-isleme / v2 paketleme

- Türkiye geneli ön-isleme checkpoint'ten tamamlandı: 840 karo.
- `route_core_turkey_staging.db`, v2 CSR + zstd biçimine dönüştürüldü.
- Doğrulama: `format_version=2`, `tiles_v2=840`, `compression=zstd`.
- Boyut: 26,199.4 MB -> 316.3 MB. Dönüşüm günlüğü: `artifacts/migrate_turkey_v2.out.log`.

### Paket E kabul testi durumu

- `scripts/validate_turkey_prebuild.py` eklendi: v2 store üzerinde 10 uzak hedefin
  ilk-istek süresini ve karo cache istatistiğini ölçer.
- İlk uzak koridor (`edirne-kars`) üç dakikada sonuç üretmedi; kabul testi güvenle
  durduruldu. Bu nedenle `<= 3 s` kabul kriteri **henüz sağlanmadı**.
- Kök neden: v2 birleştiricide her kaynak karo, tüm yüklü hedef karolarla eşleşme
  maskesi kuruyor; uzak koridorlarda maliyet karo sayısıyla karesel büyüyor.
