# Global Planning Status And Next Steps

Bu belge global UAV rota planlama tarafinda su ana kadar geldigimiz noktayi,
alinan mimari kararlari, son testlerden cikan sonucu ve bundan sonraki is
sirasini tek yerde toplar. Eski daginik roadmap/tasarim notlari yerine bu dosya
referans alinmalidir.

## Kisa Ozet

Global planner icin ana yon dogru gorunuyor: tile kavrami runtime'da graph
merge etmek icin degil, offline build ve hiyerarsik indeks uretmek icin
kullanilmali. Online query tarafinda hedef; hot graph/index, dinamik restricted
edge mask, macro corridor ve gerekirse staged fallback ile calismak.

Son 2D sanity kontrolleri olumlu geldi. Ornek diagnostic ciktisi:

```text
route = 758.8 km
direct = 689.7 km
ratio = 1.10x
```

Bu oran global olcekte saglikli. Rota buyuk olcekte biraz dalgali gorunse de
bu tek basina problem degil; PRM ornekleme, arazi sekilleri, climb-rate limiti
ve enerji bazli edge maliyeti route'u direkt cizgiden saptirabilir. Kritik
sinyal route/direct oranidir. Genel benchmark sonuclari da iyi geldigi icin
global preprocessing'e gecmeden once buyuk bir kirmizi bayrak gorunmuyor.

## Mevcut Mimari Kararlar

- Eski query-time tiled runtime ana yol olmamali.
- Tile'lar offline build/paralellestirme ve coarse indeks uretimi icin
  kullanilmali.
- Online query sirasinda surekli tile graph merge etmek pahali ve guvensiz.
- Runtime hedefi hot-service modeli:
  - startup'ta global graph/index yuklenir,
  - mission restricted alanlari edge mask'e cevrilir,
  - macro/hierarchy dynamic-aware hale getirilir,
  - query corridor icinde aranir,
  - full graph fallback sadece son care olur.
- Restricted/no-fly alanlar mission'dan mission'a degistigi icin saf statik CH
  tek basina yeterli degil. Uzun vadede CCH/customizable overlay veya benzeri
  metric-customization destekli mimari daha dogru.

## Son Eklenen Kontrol Araclari

### `global_mission_pipeline.py`

Tek komutla global mission planlama pipeline'ini calistirir. Simulasyon
backend'ine baglanmaya uygun olacak sekilde CLI yaninda `plan_mission(...)`
fonksiyonu da sunar; ancak backend veya simulasyon mantigina girmez.

Girdiler:

- baslangic lon/lat/opsiyonel altitude,
- hedef lon/lat/opsiyonel altitude,
- opsiyonel restricted/no-fly GeoJSON,
- opsiyonel initial speed ve heading.

Ciktilar:

- `waypoints.csv`: metric x/y/z ve WGS84 lon/lat/altitude birlikte,
- `parametric_segments.csv`: parca parca lineer segment denklemleri,
- `parametric_path.json`: backend tarafinda parse etmeye uygun parametrik yol,
- `mission_metadata.json`: request, runtime profile ve kalite metrikleri,
- `route_2d.png`: hizli sanity plot.

Ornek:

```powershell
python global_mission_pipeline.py `
  --store global_region_7x7.validated.sqlite `
  --start-lon 34.8906 `
  --start-lat 39.5391 `
  --goal-lon 35.8063 `
  --goal-lat 36.0709 `
  --output-dir mission_test_001
```

### `easy_global_preprocess.py`

Uzun suren global DEM/roadmap preprocessing islerini tek komutla, resume/checkpoint
destegiyle calistirir. Tile-local PRM build islemleri paralel worker'lara
dagitilir; SQLite yazimi parent process tarafindan kontrollu yapilir. Bu sayede
yarida kesilen build tekrar baslatildiginda tamamlanmis tile'lar atlanir.

Checkpoint ve ozet ciktilari:

```text
global_preprocess_build/preprocess_checkpoint.json
global_preprocess_build/preprocess_summary.json
global_preprocess_build/selected_tile_index.json
global_preprocess_build/selected_manifest.json
```

Ornek bolgesel build:

```powershell
python easy_global_preprocess.py `
  --dem-dir C:\path\to\dem_tiles `
  --store global_region.sqlite `
  --output-dir global_region_preprocess `
  --bounds 25 35 45 43 `
  --workers 4 `
  --num-samples 30000 `
  --roadmap-max-neighbors 56
```

Yarida kesilirse ayni komutu tekrar calistir. `--overwrite` verilmedikce
tamamlanmis tile'lar tekrar build edilmez.

Sadece index/store hazirlamak icin:

```powershell
python easy_global_preprocess.py `
  --dem-dir C:\path\to\dem_tiles `
  --store global_region.sqlite `
  --output-dir global_region_preprocess `
  --bounds 25 35 45 43 `
  --skip-local `
  --skip-inter
```

### `plot_global_route_diagnostics.py`

Tek rota icin 2D sanity plot uretir. Tile sinirlarini, sampled graph edge'lerini,
route'u ve direkt start-goal cizgisini ayni figürde gosterir.

Ornek:

```powershell
python plot_global_route_diagnostics.py `
  --store global_region_7x7.validated.sqlite `
  --output diagnostics_route_7x7.png `
  --edge-sample 30000
```

Belirli start/goal icin:

```powershell
python plot_global_route_diagnostics.py `
  --store global_region_7x7.validated.sqlite `
  --start-lon 34.8906 `
  --start-lat 39.5391 `
  --goal-lon 35.8063 `
  --goal-lat 36.0709 `
  --output diagnostics_route_specific.png `
  --edge-sample 30000
```

### `benchmark_route_diagnostics.py`

Birden fazla random mission icin route/direct ratio benchmark'i calistirir ve
en kotu rotalarin PNG'lerini uretir.

Ornek:

```powershell
python benchmark_route_diagnostics.py `
  --store global_region_7x7.validated.sqlite `
  --missions 20 `
  --min-distance-km 80 `
  --output-dir route_diag_20 `
  --edge-sample 30000 `
  --plot-worst 5
```

Ciktilar:

```text
route_diag_20/route_diagnostics_summary.csv
route_diag_20/plots/worst_*.png
```

Ratio yorum esikleri:

```text
median_ratio <= 1.20  iyi
p90_ratio <= 1.35     kabul edilebilir
max_ratio > 1.50      worst plot incelenmeli
```

## Performans Durumu

Full-loaded hot mode ile onceki iyi seviye yaklasik 300-600 ms bandindaydi.
Corridor-loading mode ile gorulen saniyelik query sureleri planner'in tamamen
bozuldugu anlamina gelmiyor; asil fark her mission icin SQLite corridor load,
macro-grid rebuild ve array graph rebuild maliyetinin query icine girmesi.

Bu ayrimi yaparken su iki modu ayri yorumlamak gerekir:

- Full-loaded hot mode:
  - startup pahali olabilir,
  - query daha hizli ve 300 ms civarina inebilir.
- Corridor-loading mode:
  - startup daha hafif,
  - her query farkli corridor yuklerse saniyelere cikabilir.

Karsilastirma yaparken ayni mode, ayni store ve benzer mission seti
kullanilmalidir.

## Rota Kalitesi Durumu

2D diagnostic ve route/direct ratio sonuclari genel olarak olumlu. Buyuk
olcekteki dalgalanmalar su nedenlerden kaynaklanabilir:

- PRM dugumleri seyrek/rastgele oldugu icin rota kirikli gorunur.
- Arazi ve climb-rate limitleri direkt cizgiden saptirir.
- Edge weight enerji bazli oldugu icin en kisa geometrik yol secilmeyebilir.
- Macro/tile gecisleri hafif zikzak ekleyebilir.

Problem sinyalleri:

- `ratio > 1.50x`
- ayni bolgede tekrar eden gereksiz loop
- route'un tile sinirlarinda ileri-geri ziplamasi
- path bulunamayan ama haritada bagli gorunen bolgeler

Bu durumlar icin worst plot'lar tek tek incelenmelidir.

## Kisa Vadeli Yapilacaklar

1. 20-50 mission'lik diagnostic benchmark'i farkli seed'lerle calistir.
2. `route_diagnostics_summary.csv` icinden `ratio > 1.50` olanlari ayikla.
3. Worst plot'larda sorunun arazi/restricted kaynakli mi, graph connectivity
   kaynakli mi oldugunu ayir.
4. Full-loaded hot benchmark ile corridor-loading benchmark'i ayri raporla.
5. Query profile'a corridor load, macro build ve array graph build surelerini
   ayri kolonlar olarak ekle.
6. Dynamic restricted benchmark'ta fallback nedenlerini daha acik raporla:
   - macro path missing,
   - corridor too sparse,
   - endpoint edge missing,
   - disabled-aware search failed,
   - full graph fallback.

## Orta Vadeli Yapilacaklar

1. Macro corridor secimini dynamic-aware hale getirmeye devam et.
2. Restricted polygon'un kestigi macro edge/cell'leri query oncesinde
   penalize/block et.
3. Corridor expansion'i sadece macro path etrafinda degil, restricted boundary
   etrafinda da genislet.
4. Runtime tile merge yerine offline uretilmis cok seviyeli overlay kullan.
5. Mentorluk fikrini su sekilde uygula:
   - coarse macro cell ile yol ara,
   - cell icinde micro path cikmazsa o bolgede daha kucuk sub-cell overlay'e in,
   - yine olmazsa corridor radius genislet,
   - full graph fallback son care olsun.
6. Edge/macro metadata'yi persist et:
   - physical edge id,
   - geometry/bbox,
   - macro edge id,
   - macro support count,
   - cell/node/portal metadata.

## Uzun Vadeli Hedef

Uzun vadede hedef world-scale hot routing servisi:

```text
Offline:
  DEM tiles
    -> safe PRM / airway graph
    -> edge spatial index
    -> macro + sub-cell hierarchy
    -> dynamic customization metadata
    -> persisted global store

Startup:
  load hot graph/index/hierarchy

Mission:
  restricted polygons
    -> disabled physical edges
    -> blocked/penalized macro edges

Query:
  endpoint connect
  dynamic-aware macro route
  corridor/sub-corridor search
  staged fallback
  final validation
```

Bu mimari query-time tile merge'e donmeden mentorlukta onerilen katmanli tile
fikrini kullanir.

## Global Preprocessing'e Gecis Kriteri

Global preprocessing'e gecmeden once su kriterler saglanmis olmali:

- Diagnostic benchmark'ta success rate yuksek olmali.
- Median route/direct ratio `<= 1.20`.
- P90 route/direct ratio `<= 1.35`.
- `ratio > 1.50` olan worst plot'lar aciklanabilir olmali.
- Full-loaded hot benchmark kabul edilebilir query suresinde kalmali.
- Corridor-loading mode'un yavasligi beklenen load/rebuild maliyeti olarak
  ayrica raporlanmali, A* regresyonu ile karistirilmamali.

Mevcut sonuclar bu kriterlere genel olarak yakin/uygun gorunuyor. Bir sonraki
mantikli adim, daha genis diagnostic benchmark ve ardindan global preprocessing
parametrelerini netlestirmektir.
