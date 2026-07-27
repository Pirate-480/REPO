# SkyPath Küresel Ölçekli Rota Planlama Mimarisi

## 1. Belgenin amacı

Bu belge, mevcut Türkiye ölçekli SkyPath planlayıcısını dünya kara alanlarında
çalışabilecek çok bölgeli bir sisteme dönüştürmek için teknik uygulama planıdır.
Hedef, mevcut ayrıntılı uçuş modeli ve rota doğrulama davranışını korurken veri
boyutunu, projeksiyon bozulmasını ve sorgu maliyetini görev koridoruyla sınırlı
tutmaktır.

Bu çalışma mevcut planlayıcıyı yeniden yazmayı değil, onu iki seviyeli bir
mimaride bölgesel ayrıntılı planlayıcı olarak kullanmayı amaçlar.

Temel ilkeler:

- Dünya tek bir graph, projeksiyon veya resident dosyası olarak ele alınmaz.
- Diskte bulunabilen veri ile RAM'de sıcak tutulan veri birbirinden ayrılır.
- Bir sorgu yalnız başlangıç-hedef koridoruyla ilişkili shard'ları açar.
- Bölge sınırları rota davranışında görünür bir kırılma yaratmaz.
- Güvenlik kontrolleri, terrain clearance ve NFZ kuralları shard sınırlarında da
  aynen uygulanır.
- Kaba küresel plan yalnız arama koridorunu seçer; uçulacak nihai rota ayrıntılı
  planlayıcı ve doğrulayıcı tarafından üretilir.
- Tüm yeni yollar mevcut Türkiye profiliyle geriye uyumlu çalışır.

## 2. Mevcut durum ve ölçek sınırı

Mevcut sistemin önemli yapı taşları:

- `PlannerConfig`: uçuş zarfı, grid, karo ve koridor parametreleri.
- `scripts/prebuild_area.py`: bbox için uçtan uca bölgesel artifact üretimi.
- `ResidentTileProvider`: tile-local CSR verisini mmap üzerinden okur.
- Tile-native Numba A*: seçilmiş karolar üzerinde global CSR birleştirmeden arar.
- Canonical terrain: runtime GeoTIFF reprojection maliyetini kaldırır.
- Disk ALT: landmark tablosunu mmap üzerinden heuristic olarak kullanır.
- `PlannerService`: koridor seçimi, endpoint attachment, A*, widening,
  postprocess ve doğrulama akışını yönetir.
- `skypath_adapter.py`: backend isteklerini tek bir profil ve tek bir servisle
  planlayıcıya bağlar.

Türkiye artifact ölçümü:

| Bileşen | Boyut / davranış |
|---|---:|
| Resident graph | 14.072.571.099 byte, yaklaşık 13,11 GiB |
| Canonical terrain | 1.157.771.268 byte, yaklaşık 1,08 GiB |
| Karo sayısı | 840 |
| Graph karo boyutu | 50 km × 50 km |
| Yatay grid | 500 m |
| İrtifa katmanları | 1500, 2000, 2500, 3000 m |
| Tam resident page-touch | yaklaşık 11,73 saniye, 13,16 GiB RSS |

Dünya kara alanını aynı yoğunlukla tek artifact'e büyütmek yaklaşık birkaç TiB
resident graph üretir. Daha önemlisi, tek servis sorgu başına çok büyük diziler,
tek projeksiyonda kabul edilemez bozulma ve shard dışı gereksiz veri erişimi
yaratır. Bu nedenle ölçekleme bir dosya boyutu optimizasyonundan önce mimari
bölümlendirme problemidir.

## 3. Hedef sistem mimarisi

Sistem iki planlama seviyesine ayrılır:

```text
Mission request (WGS84)
          |
          v
GlobalRouteCoordinator
          |
          +--> Global coarse graph: aday bölge/shard koridoru
          |
          +--> RegionCatalog: artifact ve komşuluk çözümleme
          |
          v
RegionalPlanExecutor
          |
          +--> Gerekli shard servislerini aç
          +--> Portal/halo bağlantılarını ekle
          +--> Ayrıntılı tile-native A*
          +--> Gerekirse koridor widening / coarse re-route
          |
          v
Global postprocess + continuous validation
          |
          v
Tek, kesintisiz WGS84 uçuş rotası
```

### 3.1 Küresel kaba planlayıcı

Kaba graph'ın görevi, ayrıntılı rota çizmek değil sorgunun hangi bölge ve
shard'lardan geçeceğini belirlemektir.

Önerilen özellikler:

- 10–25 km yatay örnekleme veya hiyerarşik idari/coğrafi hücreler.
- Düğüm başına kaba terrain yüksekliği ve maksimum relief.
- Kara/deniz sınıfı.
- Büyük ölçekli kalıcı yasak alan maskeleri.
- Shard geçiş maliyeti ve portal bağlantıları.
- Uçuş menzili/yakıt için alt sınır maliyeti.
- Ayrıntılı graph'tan türetilmiş admissible minimum maliyet değerleri.

Kaba sonuç şu bilgileri üretmelidir:

```json
{
  "coarse_route_id": "...",
  "region_sequence": ["me-east", "anatolia", "balkans", "eu-central"],
  "shard_corridor": ["..."],
  "portal_candidates": ["..."],
  "corridor_width_m": 75000,
  "lower_bound_cost": 12345.0
}
```

Kaba graph kesin rota geçerliliği iddia etmez. Ayrıntılı plan başarısız olursa
kaba planlayıcı başarısız shard/portal kenarını geçici olarak pahalı veya kapalı
işaretleyip alternatif koridor üretir.

### 3.2 Bölgesel ayrıntılı planlayıcı

Mevcut `PlannerService` bu katmanın çekirdeğidir. Şu davranışlar korunur:

- 500 m graph çözünürlüğü.
- 50 km tile-local CSR.
- İrtifa katmanları.
- Endpoint attachment.
- Terrain ve LoS kontrolleri.
- NFZ hard mask ve soft guard.
- Enerji maliyeti.
- Minimum dönüş yarıçapına uygun postprocess.
- Nihai rota doğrulaması.

Değişiklik, tek `PlannerService` yerine bölge/shard kimliğiyle yönetilen servis
havuzu kullanılmasıdır.

## 4. Coğrafi bölümlendirme modeli

### 4.1 Region ve shard ayrımı

İki bölümleme seviyesi önerilir:

- **Region:** Ortak metrik CRS, konfigürasyon ve artifact sürümü kullanan
  operasyon bölgesi. Yaklaşık 500–1500 km genişlik.
- **Shard:** Region içinde bağımsız açılabilen resident/canonical-terrain dosya
  parçası. Yaklaşık 250–500 km genişlik.

Graph'ın temel 50 km karoları değişmez. Shard yalnız paketleme, indirme, mmap ve
cache yönetimi sınırıdır.

Örnek:

```text
region: eu-southeast-01
  crs: bölgesel LCC
  shard: eu-southeast-01-r0-c0
    graph tiles: 10 × 10 adet 50 km karo
  shard: eu-southeast-01-r0-c1
  ...
```

### 4.2 Region boyutu seçimi

Önerilen başlangıç değerleri:

| Alan türü | Region yaklaşık boyutu | Shard yaklaşık boyutu |
|---|---:|---:|
| Yoğun/dağlık/NFZ yoğun | 500 × 500 km | 250 × 250 km |
| Normal kara alanı | 1000 × 1000 km | 500 × 500 km |
| Seyrek kara alanı | 1500 × 1500 km | 500 × 500 km |
| Kutup bölgesi | projeksiyona göre özel | 250–500 km |

Region sınırları yalnız düzenli enlem-boylam ızgarasıyla seçilmemelidir.
Projeksiyon bozulması, tarih değiştirme çizgisi, kutuplar ve DEM kapsamı dikkate
alınmalıdır.

### 4.3 CRS politikası

- Orta enlemlerde bölgesel Lambert Conformal Conic kullanılabilir.
- Kuzey/güney kutup bölgelerinde polar stereographic kullanılmalıdır.
- Tarih değiştirme çizgisini geçen region'lar normalize edilmiş longitude
  aralığı kullanmalıdır.
- Bir region içindeki maksimum ölçek bozulması manifestte hesaplanmalı ve kabul
  eşiği örneğin `%0,5` olmalıdır.
- Region genişliği CRS bozulma eşiğini aşarsa otomatik bölünmelidir.
- WGS84 yalnız API, katalog ve nihai çıktı sözleşmesidir. Graph hesapları daima
  region'ın metrik CRS'inde yapılır.

## 5. Kimlik ve veri modeli

### 5.1 Global düğüm kimliği

Yerel integer node kimliği tek başına küresel ölçekte yeterli değildir.

Mantıksal kimlik:

```text
region_id / shard_id / tile_x / tile_y / local_node
```

Runtime için kompakt yapı:

```python
@dataclass(frozen=True)
class GlobalNodeRef:
    region_ord: int       # uint16 veya uint32
    shard_ord: int        # uint16
    tile_x: int           # int32
    tile_y: int           # int32
    local_node: int       # uint32
```

Wire/disk üzerinde sabit bit paketleme ancak gerçek maksimum değerler ölçülüp
sürüm 2 manifest sözleşmesi dondurulduktan sonra yapılmalıdır.

### 5.2 Region manifest

Her region aşağıdaki sözleşmeyi taşımalıdır:

```json
{
  "schema": "skypath-region-v1",
  "region_id": "eu-southeast-01",
  "bbox_wgs84": [18.0, 35.0, 31.0, 47.0],
  "metric_crs": "+proj=lcc ...",
  "grid_spacing_m": 500.0,
  "tile_size_m": 50000.0,
  "alt_layers_m": [1500, 2000, 2500, 3000],
  "horizontal_overlap_m": 50000.0,
  "dem_version": "...",
  "energy_model_version": "...",
  "graph_format_version": 2,
  "region_build_id": "...",
  "shards": ["..."],
  "neighbors": ["..."],
  "checksums": {"...": "..."}
}
```

### 5.3 Shard manifest

Her shard için:

- WGS84 ve metrik bbox.
- İçerdiği graph karo listesi.
- Resident dosya yolu, byte aralıkları ve checksum.
- Canonical terrain dosyası ve grid georeference bilgisi.
- Portal düğüm tablosu.
- Halo/overlap sahiplik kuralı.
- `c_shaped` alt sınırı.
- Opsiyonel ALT landmark tablosu.
- Üretim zamanı ve kaynak DEM checksum listesi.

## 6. Bölge sınırı ve portal tasarımı

### 6.1 Halo üretimi

Her region/shard komşusuna doğru en az bir graph karosu, tercihen normal koridor
yarı genişliği + yükleme payı kadar overlap üretmelidir.

Mevcut değerlerle başlangıç önerisi:

```text
corridor_half_width_m = 25 km
load_margin_m         = 20 km
minimum overlap       = 50 km
```

Overlap içindeki graph geometri ve ağırlıkları iki tarafta bit-eşdeğer olmalıdır.
Bunu sağlamak için sınır parçaları ayrı ayrı rasterize edilmemeli; ortak canonical
terrain kaynağı ve ortak global lattice anchor kullanılmalıdır.

### 6.2 Portal düğümleri

Portal, komşu region'larda aynı fiziksel konumu ve uçuş durumunu temsil eden
doğrulanmış graph bağlantısıdır.

Portal eşleştirme anahtarı:

```text
quantized WGS84/ECEF position + altitude layer + graph model version
```

Portal kabul koşulları:

- Yatay konum farkı tolerans altında.
- İrtifa katmanı uyumlu.
- İki tarafta terrain clearance geçerli.
- Geçiş kenarı max gamma/LoS kısıtlarını sağlıyor.
- Enerji ağırlığı iki yönde aynı üretim kuralından geliyor.
- Kalıcı NFZ verisi geçişi engellemiyor.

Sorgu sırasında portal kenarı yeniden kaba bir güvenlik kontrolünden geçirilir;
runtime NFZ varsa normal edge-mask mekanizması uygulanır.

### 6.3 Sınırda postprocess

Region bazında ayrı ayrı smoothing yapılıp sonuçlar birleştirilmemelidir. Bu,
sınırda keskin dönüş ve teğet süreksizliği oluşturabilir.

Doğru sıra:

1. Tüm bölgesel ham node zincirlerini portal noktalarıyla birleştir.
2. Tekrarlanan halo/portal düğümlerini canonical kimliğe göre kaldır.
3. Tüm birleşik polyline üzerinde tek postprocess çalıştır.
4. Yayların tamamını ilgili region terrain sağlayıcılarıyla örnekle.
5. Nihai WGS84 rotayı uçtan uca doğrula.

## 7. RegionCatalog

Yeni `skypath/region_catalog.py` modülü önerilir.

Sorumlulukları:

- Region ve shard manifestlerini yüklemek.
- WGS84 nokta/bbox/LineString için kesişen region'ları bulmak.
- Komşuluk graph'ını sağlamak.
- Artifact sürüm ve checksum uyumluluğunu doğrulamak.
- Tarih değiştirme çizgisi normalizasyonu yapmak.
- Eksik artifact'i açık hata veya uzaktan fetch isteğiyle bildirmek.

Katalog backend'i başlangıçta SQLite + RTree olabilir:

```sql
CREATE TABLE regions (
  region_ord INTEGER PRIMARY KEY,
  region_id TEXT UNIQUE NOT NULL,
  manifest_path TEXT NOT NULL,
  build_id TEXT NOT NULL,
  enabled INTEGER NOT NULL
);

CREATE VIRTUAL TABLE region_bounds USING rtree(
  region_ord,
  west, east,
  south, north
);

CREATE TABLE region_neighbors (
  source_region_ord INTEGER,
  target_region_ord INTEGER,
  portal_artifact_path TEXT,
  cost_lower_bound REAL,
  PRIMARY KEY(source_region_ord, target_region_ord)
);
```

## 8. RegionServicePool

Mevcut adapterdeki tek global `_service`, `CFG`, `_TO_METRIC` ve `_TO_WGS84`
küresel sistemde kaldırılmalı veya Türkiye-uyumluluk katmanına taşınmalıdır.

Önerilen yeni modül: `skypath/region_pool.py`.

```python
class RegionRuntime:
    manifest: RegionManifest
    cfg: PlannerConfig
    to_metric: Transformer
    to_wgs84: Transformer
    provider: ResidentTileProvider
    terrain: CanonicalTerrainGrid
    service: PlannerService

class RegionServicePool:
    def acquire(self, region_id: str) -> RegionRuntime: ...
    def release(self, region_id: str) -> None: ...
    def evict_to_budget(self) -> None: ...
```

Pool kuralları:

- Açık mmap dosyaları LRU ile sınırlandırılır.
- Aktif sorgunun kullandığı region evict edilmez.
- Derived cache bütçesi region başına değil toplam süreç bütçesinden yönetilir.
- Dosya-backed mmap RSS'i ile anonymous/geçici RSS ayrı ölçülür.
- Aynı artifact build ID için runtime paylaşılır.
- Farklı graph/config sürümleri aynı ayrıntılı rotada karıştırılmaz.

Başlangıç bütçesi, 32 GiB geliştirme makinesi için:

| Cache | Önerilen üst sınır |
|---|---:|
| Derived tile arrays | 1,0–1,5 GiB |
| Terrain chunk cache | 256–512 MiB |
| Zone mask cache | 256 MiB |
| Route result cache | 128 MiB |
| Açık region runtime | 4 adet başlangıç |
| Sorgu geçici headroom | en az 4–6 GiB |

OS page cache kesin RAM rezervasyonu sayılmamalıdır. Health endpoint hem process
RSS hem available system RAM hem de açık mmap byte miktarını raporlamalıdır.

## 9. GlobalRouteCoordinator

Yeni `skypath/global_service.py` önerilir.

Ana sözleşme:

```python
class GlobalPlannerService:
    def plan(self, request: GlobalPlanRequest) -> GlobalPlanResult:
        ...
```

Plan akışı:

1. Girdi koordinatlarını doğrula.
2. Start ve goal region adaylarını bul.
3. Aynı region içindeyse mevcut hızlı bölgesel yola git.
4. Farklı region'lardaysa kaba graph üzerinde aday region/shard koridoru bul.
5. İlgili runtime'ları pool'dan acquire et.
6. Start, portal dizisi ve goal arasında ayrıntılı segment planla.
7. Bir segment başarısızsa portal/region kenarını o sorgu için kapatıp kaba planı
   yeniden çalıştır.
8. Ham segmentleri canonical portal kimlikleriyle birleştir.
9. Global postprocess ve doğrulama çalıştır.
10. Runtime referanslarını bırak, metriği kaydet ve sonucu cache'e yaz.

Arama bütçeleri:

- `max_coarse_replans`: başlangıçta 3.
- `max_region_sequence`: görevin coğrafi mesafesine bağlı üst sınır.
- `max_loaded_shards`: RAM bütçesinden dinamik.
- Ayrıntılı A* `max_expanded`: segment bazında.
- İstek deadline'ı: API'den taşınmalı ve tüm aşamalar kalan süreyi paylaşmalı.

## 10. Veri üretim hattı

### 10.1 DEM kataloğu

Dünya DEM dizini her sorguda klasör taramasıyla kullanılmamalıdır.
`scripts/index_dem_catalog.py` üretilmelidir.

Önerilen tablo:

```sql
CREATE TABLE dem_sources (
  dem_id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  west REAL NOT NULL,
  south REAL NOT NULL,
  east REAL NOT NULL,
  north REAL NOT NULL,
  crs TEXT NOT NULL,
  resolution_x REAL NOT NULL,
  resolution_y REAL NOT NULL,
  nodata REAL,
  byte_size INTEGER NOT NULL,
  mtime_ns INTEGER NOT NULL,
  checksum TEXT
);
```

RTree indeksi bbox sorgusunu hızlandırmalıdır. Üretim sırasında kaynak DEM
checksum'ları region manifestine yazılmalıdır.

### 10.2 Otomatik region üretimi

`scripts/prebuild_area.py` korunur fakat world orchestrator tarafından shard
bazında çağrılacak biçimde genişletilir.

Yeni araçlar:

- `scripts/design_world_regions.py`: CRS bozulması ve kara kapsamına göre region
  tanımları üretir.
- `scripts/build_region.py`: region metadata ve shard görevlerini yönetir.
- `scripts/build_shard.py`: store, terrain ve resident shard üretir.
- `scripts/build_portals.py`: komşu region/shard portal tablolarını üretir.
- `scripts/build_global_coarse_graph.py`: kaba graph oluşturur.
- `scripts/validate_region_package.py`: tek paketin bütünlüğünü doğrular.
- `scripts/validate_world_catalog.py`: komşuluk ve sürüm tutarlılığını doğrular.

### 10.3 Checkpoint ve devam edebilme

Her üretim aşaması:

- Atomik geçici dosya + rename kullanmalı.
- Progress JSON yazmalı.
- Stop dosyasını güvenli noktalarda kontrol etmeli.
- Girdi checksum ve parametre hash'iyle idempotent olmalı.
- Eksik shard'dan devam edebilmeli.
- Başarılı artifact'i tekrar üretmemeli.

Önerilen durum makinesi:

```text
PENDING -> BUILDING_STORE -> BUILDING_TERRAIN -> BUILDING_RESIDENT
        -> BUILDING_LOWER_BOUND -> BUILDING_ALT -> BUILDING_PORTALS
        -> VALIDATING -> READY
```

## 11. Depolama ve artifact dağıtımı

Yerel geliştirmede dosya sistemi yeterlidir. Daha büyük kurulumda artifact'ler
content-addressed object storage üzerinde tutulmalıdır.

Örnek anahtar:

```text
artifacts/{schema_version}/{region_id}/{build_id}/{shard_id}/resident.bin
```

Runtime node davranışı:

1. Katalogdan gerekli artifact checksum'ını alır.
2. Yerel diskte varsa doğrular ve mmap açar.
3. Yoksa geçici dosyaya indirir.
4. Checksum doğrular.
5. Atomik olarak cache dizinine taşır.
6. Disk LRU bütçesini uygular.

Minimum yerel disk cache bütçesi görev profiline göre belirlenmelidir. Dünya
artifact'lerinin tamamının her backend node'unda bulunması gerekmez.

## 12. ALT ve heuristic stratejisi

Tek region için bbox köşe/kenar landmark'ları mevcut sistemde uygundur. Dünya
ölçeğinde üç katman önerilir:

1. **Global coarse ALT:** region/shard graph'ı üzerinde küçük tablo.
2. **Regional ALT:** region içindeki ayrıntılı tile-native arama için.
3. **Temel admissible heuristic:** ALT yoksa `c_shaped` alt sınırı.

Kurallar:

- Landmark tablosu graph build ID'ye bağlı olmalıdır.
- Farklı region ALT değerleri doğrudan tek heuristic ifadesinde karıştırılmaz.
- Portal segmentleri için alt sınır, portal graph maliyeti + bölgesel admissible
  alt sınırlardan oluşmalıdır.
- ALT tablosu eksikse doğruluk değişmemeli, yalnız performans düşmelidir.

## 13. NFZ ve dinamik veri

Kalıcı ve dinamik kısıtlar ayrılmalıdır:

- Kalıcı büyük yasak alanlar coarse graph ve region artifact üretimine dahil
  edilebilir.
- Geçici NFZ, hava durumu ve görev özel kısıtlar yalnız runtime overlay'dir.
- Runtime overlay hiçbir zaman resident statik ağırlık dizisini değiştirmez.
- NFZ birden fazla region'a taşıyorsa katalog bbox kesişimiyle bölgesel CRS'lere
  projekte edilir.
- Portal kenarları da aynı NFZ maskesinden geçer.
- Çok büyük dinamik alan coarse graph kenarlarını da geçici kapatmalıdır; aksi
  halde ayrıntılı plan sürekli aynı başarısız koridora yönlenebilir.

## 14. API değişiklikleri

Mevcut `/plan` sözleşmesi mümkün olduğunca korunmalıdır. Yeni opsiyonel alanlar:

```json
{
  "start": {"lat": 37.0, "lon": 35.3, "alt": 0},
  "goal": {"lat": 48.1, "lon": 11.6, "alt": 0},
  "planning_scope": "AUTO",
  "deadline_s": 30,
  "artifact_policy": "LOCAL_ONLY",
  "debug": false
}
```

Yanıt metadata'sı:

```json
{
  "planner_mode": "GLOBAL_MULTI_REGION",
  "regions": ["..."],
  "shards": ["..."],
  "coarse_replans": 0,
  "portal_count": 3,
  "cache_hits": {},
  "timings": {
    "catalog_s": 0.01,
    "coarse_s": 0.05,
    "artifact_open_s": 0.20,
    "regional_search_s": 1.80,
    "postprocess_s": 0.10,
    "validation_s": 0.20
  }
}
```

Yeni yönetim endpoint'leri:

- `GET /regions`: katalog ve readiness.
- `GET /regions/{id}`: artifact/build bilgisi.
- `POST /regions/prefetch`: bbox veya rota koridoru ısıtma.
- `GET /cache/status`: RAM, mmap, disk ve LRU durumu.
- `POST /cache/evict`: yalnız yönetim yetkisiyle hedefli, güvenli eviction.
- `GET /plan/{id}/diagnostics`: coarse/region faz metrikleri.

## 15. Warming ve prefetch politikası

Küresel sistem açılışta tüm dünyayı ısıtmamalıdır.

Başlangıçta:

- Numba çekirdeklerini sentetik graph ile JIT warm.
- Region kataloğunu ve coarse graph header/indexlerini yükle.
- Uçakların ilk geçerli telemetrisi geldiyse yalnız filo çevresindeki shard'ları
  prefetch et.

Görev niyeti oluştuğunda:

- Uçak seçimi: start çevresi 25–40 km prefetch.
- Hedef hover/seçimi: start-goal kaba koridorunun ilk shard'larını prefetch.
- NFZ çizimi: küçük NFZ kesişen shard ve zone-mask bağlamı prefetch.
- Aktif görevin önündeki bir sonraki 1–2 shard arka planda prefetch.

Prefetch kuralları:

- Planlama isteği her zaman prefetch'ten öncelikli.
- Prefetch lock alamazsa atlanabilir.
- Aynı shard/build için in-flight istekler tekilleştirilir.
- Sistem available RAM alt eşiğe düşerse prefetch durur.
- Prefetch hiçbir zaman güvenlik sonucu üretmez; normal plan tüm kontrolleri
  yeniden yapar.

## 16. Gözlemlenebilirlik

Her plan için faz zamanları ve kaynak kullanımı kaydedilmelidir:

- Catalog lookup süresi.
- Coarse search süresi ve expanded count.
- Region/shard sırası.
- Artifact local hit/download/mmap süreleri.
- Her bölgesel A* süresi ve expanded count.
- Portal alternatif/replan sayısı.
- Postprocess ve validation süresi.
- Process RSS, anonymous RSS, mapped bytes.
- Derived cache hit/miss/eviction.
- Terrain cache hit/miss.
- Route cache hit/miss.

Log korelasyonu `request_id`, `coarse_route_id`, `region_id`, `shard_id` ile
yapılmalıdır. Büyük paket veya yol verisi loglanmamalıdır.

## 17. Hata davranışı

| Hata | Beklenen davranış |
|---|---|
| Start bölgesi artifact'i eksik | Açık `REGION_DATA_UNAVAILABLE` |
| Ara shard eksik | Alternatif coarse koridor; yoksa açık hata |
| Checksum uyumsuz | Artifact açılmaz, cache karantinaya alınır |
| Portal sürüm uyumsuz | Komşuluk kenarı kullanılmaz |
| Bölgesel A* yol bulamaz | Portal/koridor replan, bütçe sonunda `NO_PATH` |
| RAM baskısı | Prefetch durur, boş runtime LRU evict edilir |
| Uzaktan artifact gecikmesi | Deadline'a uyar; kısmi/sahte rota döndürülmez |
| ALT yok | Temel admissible heuristic ile devam |
| Canonical terrain yok | Politika izin verirse lazy DEM; aksi halde açık hata |

Sistem hiçbir durumda eksik segmentleri düz çizgiyle birleştirip geçerli rota
olarak göstermemelidir.

## 18. Test stratejisi

### 18.1 Birim testleri

- Longitude normalizasyonu ve tarih değiştirme çizgisi.
- Region bbox ve RTree sorgusu.
- CRS roundtrip ve maksimum hata.
- Global node kimliği encode/decode.
- Manifest checksum ve sürüm uyumluluğu.
- Pool acquire/release/LRU/pin davranışı.
- Portal eşleştirme ve dedupe.
- Deadline/bütçe aktarımı.

### 18.2 Artifact testleri

- Komşu halo terrain değerleri bit-eşdeğer.
- Portal edge iki yönde bulunuyor.
- Sınır node'larında terrain clearance aynı.
- Resident manifest byte offsetleri dosya sınırında.
- Katalogdaki tüm komşuların artifact'i mevcut.
- Global coarse graph yalnız READY region'ları referanslıyor.

### 18.3 Entegrasyon testleri

Başlangıç korpusu:

1. Aynı shard içinde kısa rota.
2. Aynı region, iki shard.
3. İki region sınır geçişi.
4. Üç veya daha fazla region.
5. Sınır üzerinde start/goal.
6. Portalı kapatan runtime NFZ ve alternatif portal.
7. Eksik ara artifact.
8. Tarih değiştirme çizgisi.
9. Kutup CRS geçişi.
10. Aynı rotanın sıcak cache tekrarı.

Önerilen ilk gerçek rotalar:

- Adana → İstanbul.
- Adana → Atina.
- Adana → Münih.
- Atina → Roma.
- Sınır portalını zorlayan sentetik kısa rotalar.

### 18.4 Özellik tabanlı testler

- Çıktının tüm noktaları finite ve WGS84 aralığında.
- Segment uzunluğu ve gamma sınırları geçerli.
- Her yay kendi geometrisi boyunca terrain/NFZ doğrulamasından geçiyor.
- Portal eklemek toplam rotada koordinat sıçraması yaratmıyor.
- Aynı girdi/build deterministic rota veya eş maliyet sözleşmesini sağlıyor.

### 18.5 Performans testleri

Her ölçüm cold process, warm process ve warm route-cache olarak ayrılmalıdır.

İlk hedefler:

| Senaryo | Hedef |
|---|---:|
| Aynı shard sıcak | p95 ≤ 1 s |
| Aynı region sıcak | p95 ≤ 3 s |
| 2–3 region, artifact yerel | p95 ≤ 8 s |
| Sıcak aynı rota cache | p95 ≤ 150 ms |
| Catalog lookup | p95 ≤ 20 ms |
| Portal replan olmayan coarse search | p95 ≤ 200 ms |

Bu hedefler ölçüm korpusu ve donanımla birlikte sürümlenmelidir.

## 19. Güvenlik ve doğruluk değişmezleri

Aşağıdaki koşullar tüm fazlarda zorunludur:

1. Coarse plan geçerli uçuş rotası değildir.
2. Tüm ayrıntılı segmentler aynı uçuş modeli sürümünü kullanır.
3. Region sınırları terrain/NFZ kontrolünü atlayamaz.
4. Portal kenarları normal graph kenarları kadar doğrulanır.
5. Nihai birleşik rota uçtan uca yeniden doğrulanır.
6. Cache sonucu artifact build ID ve tüm istek kısıtlarına bağlıdır.
7. Eksik veri güvenli hata üretir; düz çizgi fallback üretmez.
8. Runtime overlay statik resident graph'ı mutate etmez.
9. Postprocess yalnız doğrulanmış segment/yay üretir.
10. Görselleştirilen takip izi ile uçuş modeline verilen rota sürümü eşleşir.

## 20. Uygulama fazları

### Faz 0 — Ölçüm ve sözleşme dondurma

Amaç: Türkiye davranışını referans kabul edip yeni mimari için karşılaştırma
tabanı oluşturmak.

İşler:

- Türkiye test korpusunu ve cold/warm metrikleri kaydet.
- Mevcut artifact manifest alanlarını belgeleyip build ID ekle.
- RSS/mmap/derived-cache telemetrisini health'e ekle.
- Region ve shard terminolojisini kod sözleşmesinde dondur.

Kabul:

- Türkiye rotaları mevcut maliyet/geometri toleransında değişmiyor.
- Her benchmark tekrar üretilebilir JSON artifact yazıyor.

### Faz 1 — Çoklu region runtime, henüz sınır geçişi yok

İşler:

- `RegionCatalog`.
- `RegionRuntime` ve `RegionServicePool`.
- Adapterde global `CFG/_service/Transformer` bağımlılığını region nesnesine taşı.
- `/regions` ve `/cache/status`.
- `prebuild_area.py` çıktısını region manifest v1'e yükselt.

Kabul:

- Backend restart etmeden Adana ve ayrı bir Avrupa region'ında bağımsız görevler
  planlanabiliyor.
- Aynı region hızlı yolu Türkiye performansını anlamlı biçimde bozmuyor.

### Faz 2 — Aynı CRS ailesinde shard geçişi

İşler:

- Resident ve terrain'i shard paketlerine böl.
- Shard catalog ve LRU.
- Halo üretimi.
- Aynı region içi shard portal bağlantıları.
- Birleşik postprocess.

Kabul:

- Shard sınırını geçen rotanın maliyeti monolitik referansla tolerans içinde.
- Sınırda keskinlik, konum sıçraması veya clearance boşluğu yok.

### Faz 3 — Farklı region/CRS geçişi

İşler:

- WGS84/ECEF tabanlı portal eşleştirme.
- Region komşuluk graph'ı.
- Çoklu CRS segment planlama.
- Global doğrulayıcı terrain-provider routing.

Kabul:

- Adana → Atina ve Adana → Münih tek istekle çalışıyor.
- Portal çevresindeki rotalar görsel ve sayısal olarak sürekli.

### Faz 4 — Küresel kaba graph

İşler:

- Coarse graph üretimi.
- Kaba A*/ALT.
- Ayrıntılı başarısızlıktan coarse replan.
- Deadline ve arama bütçeleri.

Kabul:

- Üçten fazla region görevinde yalnız ilgili koridor shard'ları açılıyor.
- Kapalı portal/NFZ durumunda alternatif region koridoru bulunuyor.

### Faz 5 — Artifact dağıtımı ve dinamik cache

İşler:

- Content-addressed artifact storage.
- Yerel disk cache ve checksum.
- In-flight indirme tekilleştirmesi.
- Prefetch scheduler ve RAM baskısı kontrolü.

Kabul:

- Artifact'i olmayan node gerekli shard'ı indirip planlayabiliyor.
- Yarım/bozuk indirme hiçbir zaman mmap açılmıyor.

### Faz 6 — Dünya kara alanı üretim otomasyonu

İşler:

- DEM catalog.
- Otomatik region tasarımı.
- Dağıtık/checkpoint'li shard build işleri.
- Portal ve world catalog doğrulama.
- Kapsama/boşluk haritası.

Kabul:

- Tüm READY region'lar katalog doğrulamasından geçiyor.
- Komşu kara region'ları arasında beklenmeyen portal boşluğu yok.
- Seçilmiş küresel korpus deterministik olarak planlanabiliyor.

## 21. Önerilen dosya değişiklikleri

Yeni modüller:

```text
skypath/
  region_manifest.py
  region_catalog.py
  region_pool.py
  global_coarse.py
  global_service.py
  portals.py
  global_validate.py
```

Yeni scriptler:

```text
scripts/
  index_dem_catalog.py
  design_world_regions.py
  build_region.py
  build_shard.py
  build_portals.py
  build_global_coarse_graph.py
  validate_region_package.py
  validate_world_catalog.py
  benchmark_global_routes.py
```

Değişecek ana dosyalar:

- `skypath/config.py`: region manifestten config üretme.
- `skypath/service.py`: dışarıdan sağlanan portal/segment bağlamı ve deadline.
- `skypath/resident.py`: shard-aware provider ve global node referansı.
- `skypath/terrain.py`: region/shard terrain router.
- `skypath/postprocess.py`: çok region birleşik rota desteği.
- `scripts/prebuild_area.py`: region/shard manifest ve checksum.
- `suru_cc-proto-1.1.0/kinematik/skypath_adapter.py`: tek profil globalinden
  `GlobalPlannerService` kullanımına geçiş.
- `suru_cc-proto-1.1.0/kinematik/main.py`: yeni metadata ve yönetim endpointleri.

## 22. İlk uygulanabilir dilim

İlk geliştirme dilimi dünya üretimi değildir. Çoklu region runtime'ın doğru
çalıştığını en düşük riskle kanıtlamalıdır.

Önerilen kapsam:

1. Adana/Doğu Akdeniz region artifact'i üret.
2. Ayrı Balkan region artifact'i üret.
3. `RegionCatalog` ve `RegionServicePool` ekle.
4. Tek backend içinde iki region'da bağımsız görev planla.
5. Ortak sınır halo ve portal artifact'i üret.
6. Adana → Atina sınır geçişli rotayı çalıştır.
7. Monolitik test bbox'ıyla maliyet/geometri karşılaştırması yap.

Bu dilim tamamlandığında dünya ölçeklemesinin en riskli üç konusu kanıtlanmış
olur: çoklu CRS, artifact seçimi ve kesintisiz sınır geçişi.

## 23. Tamamlanma tanımı

Küresel mimari aşağıdaki koşullar birlikte sağlandığında tamamlanmış kabul edilir:

- Başlangıç ve hedef farklı kıtasal region'larda seçilebiliyor.
- Kaba plan yalnız gerekli ayrıntılı shard koridorunu seçiyor.
- Artifact'ler bütçeli biçimde açılıyor/indiriliyor/evict ediliyor.
- Bölge sınırlarında rota sürekliliği ve güvenlik doğrulanıyor.
- Eksik veya bozuk veri güvenli ve açık hata üretiyor.
- Aynı-region Türkiye performansı korunuyor.
- Küresel test korpusu için süre, RAM ve doğruluk raporu otomatik üretiliyor.
- Çalışan uçuş modeli ile frontend'de gösterilen takip rotası aynı sürümlü
  backend çıktısını kullanıyor.

