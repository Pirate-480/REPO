# SkyPath / Sürü GCS — Algoritmalar

Bu doküman sistemin kullandığı algoritmaların NE ve NEDEN'ini anlatır.
Modüllerin sistemdeki konumu için [`MIMARI.md`](MIMARI.md).

## 1. A* arama ve enerji tabanlı heuristic

Rota arama, 3B bir lattice (yatay grid × MSL irtifa katmanları,
`skypath/gridgraph.py`) üzerinde çalışan bir A*'tır (`skypath/search.py`,
`skypath/resident.py`). Maliyet fonksiyonu düz mesafe değil, sabit-kanat
uçuş için **enerji** (`skypath/energy.py`) — bu yüzden heuristic de
"kalan minimum enerji" için admissible (asla-fazla-tahmin-etmeyen) bir
alt sınırdır, yoksa A* optimalliği bozulur.

Varsayılan `epsilon=1.0` enerji-optimal arama yapar; `--fast`/`--epsilon>1`
ile ağırlıklı A* (weighted A*) kullanılır — optimallikten epsilon kadar
ödün verip aramayı ciddi şekilde hızlandırır (bkz. `docs/history/PROGRESS.md`'de
kayıtlı İstanbul→Hakkari 4.84sn→0.06sn kazanımı, weighted A* ile).

## 2. ALT landmark heuristic (irtifa ile ilgisi YOK)

**Adlandırma notu:** `alt_disk.py`/`landmark_alt.py`'deki "ALT" kısaltması
**A**\*, **L**andmarks, **T**riangle-inequality tekniğinin kısaltmasıdır —
uçuş irtifasıyla hiçbir ilgisi yoktur. Fikir: birkaç sabit "landmark"
düğümden graf üzerindeki her düğüme olan gerçek mesafe önceden (offline)
hesaplanır; üçgen eşitsizliği (`|d(L,a) - d(L,b)| ≤ d(a,b)`) kullanılarak
çalışma zamanında çok ucuz, admissible bir alt sınır elde edilir — bu da
A*'ın enerji alt sınırından daha sıkı bir heuristic sağlayıp aramayı
hızlandırır.

- `landmark_alt.py` (`LandmarkALT`) — RAM içi, küçük graf'lar için.
- `alt_disk.py` (`DiskALT`) — ülke ölçeğinde, disk-mmap'li, float32 veya
  (küçültülmüş, `scripts/convert_alt_table_uint16.py` ile üretilen)
  quantized uint16 kodlamalı landmark tablosu.

Varsayılan olarak kapalıdır (`--alt` bayrağıyla açılır) — hem `search.py`
hem `resident.py` bu heuristic'i opsiyonel olarak kullanır.

## 3. Resident tile-native hızlı arama yolu

`skypath/resident.py`, üretimde asıl kullanılan aramadır. Klasik yaklaşım
(`store.py`/`tileprovider.py`) sorgu bölgesindeki tile'ları SQLite'tan okuyup
**tek bir merged `GridGraph`'a** birleştirir, sonra bu graf üzerinde A*
çalıştırır. Resident/tile-native yaklaşım bunun yerine:

1. Bütün graf tile'larını tek bir büyük binary'de (`resident.bin`) mmap'ler
   — hiçbir merge/kopyalama yapılmaz.
2. A*'ın komşu genişletme adımı doğrudan tile-local indekslerle çalışır
   (`TileNativeKernelInputs`, `tile_native_kernel_inputs()`), tile'lar
   arası geçişler paketlenmiş "komşu-tile kodları" ile çözülür.
3. NFZ maskeleri de tile-local olarak, sorgu anında hesaplanır
   (`zone_masks_for_tile_native`, `zone_soft_penalties_for_tile_native`).
4. Numba ile derlenen `_tile_native_kernel` (`tile_native_search_compiled`)
   bu her şeyi tek bir sıkı döngüde çalıştırır; saf-Python referans
   implementasyonu (`TileNativeAStar`) testlerde doğruluk kıyaslaması
   için tutulur.

Sonuç: global graf hiç materialize edilmediği için hem bellek hem de
soğuk-başlangıç maliyeti çok daha düşük. `skypath/service.py`'nin
`SkyPath_SEARCH_MODE=tile_native` olduğunda kullandığı yol budur; herhangi
bir istisna durumunda (desteklenmeyen senaryo, hata) otomatik olarak
merged yola düşülür — yani bu bir "hızlı yol + kanıtlanmış yedek" tasarımı.

## 4. Contraction Hierarchies (CCH) — denendi, terk edildi

`skypath/cch.py`, klasik bir hız tekniği olan Contraction Hierarchies'i
resident grafa uygulama denemesidir. 300 düğümlük bir alt-grafta ölçülen
performans düz Dijkstra'dan **~5.3x daha yavaş** çıktı — doğru witness-search
ve nested-dissection contraction sıralaması olmadan CCH'nin teorik
avantajı gerçekleşmiyor. Bu yüzden hiçbir zaman production'a bağlanmadı;
kod tarihsel referans olarak duruyor (bkz. `docs/history/HIZLANDIRMA_HIYERARSI_PLANI.md`).

## 5. Terrain ve no-fly-zone (NFZ) maskeleme

- **Terrain takibi**: `skypath/terrain.py`, Copernicus GLO-90 DEM'den
  mmap'li, bilinear örneklemeli bir yükseklik yüzeyi sağlar; chunk+LRU
  cache ile örtüşen sorguların bit-bir-bit aynı sonucu vermesi garanti
  edilir (doğrulama determinizmi için kritik).
- **NFZ**: `skypath/zones.py`, 2B poligon + irtifa bandı olarak tanımlanan
  yasak bölgeleri araç güvenlik payıyla şişirir (`InflatedZone`), vektörize
  nokta/kenar engelleme testleri yapar.
- **Maskeleme**: `skypath/zonemask.py`'deki `ZoneMaskManager`, sabit bir
  `GridGraph` üzerinde **idempotent, refcounted** düğüm/kenar boolean
  maskeleri tutar — zone ekleme/çıkarma asla graf'ı yeniden ön-işlemeye
  veya CCH'yi yeniden tetiklemeye zorlamaz (bilinçli bir tasarım kısıtı).

## 6. Çoklu-bölge / makro hiyerarşi (shadow mode)

Büyük ölçekte (ülke/kıta) tüm graf'ı tek seferde aramak yerine, iki
seviyeli bir **koridor daraltma** fikri: önce kaba bir seviyede (10km
makro-hücreler veya tile-seviyeli portal graf) olası bir koridor
öner, sonra ince A*'ı sadece bu koridor içinde çalıştır.

- `skypath/macro_profile_graph.py`/`macro_guide.py` — makro-hücre seviyesi.
- `skypath/portal_graph.py`/`portal_profiles.py`/`portal_state_graph.py` —
  tile seviyesi; `portal_profiles.py` gerçek CSR kenarlarından tam
  giriş/çıkış maliyetleri hesaplar, `portal_graph.py`/`portal_state_graph.py`
  bu tile-graf üzerinde A*/Dijkstra ile koridor önerir.

**Şu an her ikisi de sadece "shadow mode"da** — test corpus'unda mevcut
sabit 25km düz-çizgi koridorundan daha dar bir koridor önermediler, yani
kod bağlı ama üretimde henüz aktif değil. Bölgeler arası (Türkiye sınırları
dışına taşan) rotalar için ayrıca `region_catalog.py`/`region_pool.py`
üzerinden bölge zincirleme yapılır — bu, koridor daraltmadan farklı bir
mekanizmadır (bkz. [`MIMARI.md`](MIMARI.md#24-çoklu-bölge--makro-hiyerarşi)).

## 7. Postprocess: shortcut + fillet

Ham A* yolu, grid çözünürlüğünden kaynaklanan gereksiz zigzag'lar
içerebilir. `skypath/postprocess.py` üç aşamalı düzeltme yapar:

1. **`raw_path_gate`** — ham yolu ilk güvenlik kontrolünden geçirir.
2. **`shortcut_multipass`** — çok geçişli görüş-hattı (line-of-sight)
   kısaltma: aradaki düğümler atlanabiliyorsa (engel yok, irtifa/eğim
   limitleri içinde) doğrudan bağlanır.
3. **`fillet_path`** — her köşeye bir yay (fillet arc) oturtarak yolu
   uçulabilir şekilde yumuşatır.

Her adım kendi ürettiği yeni geometriyi `skypath/validate.py`'deki aynı
`Validator` ile yeniden örnekleyip doğrular — yani kısaltma/yumuşatma asla
güvenlik garantisini bypass etmez.

## 8. Kinematik fizik modeli

`suru_cc-proto-1.1.0/kinematik/main.py` içindeki `CoordinatedUAVEngine`
(tek İHA) ve `SwarmEngine` (N-İHA orkestrasyon), planlanmış rotayı
gerçekçi bir uçuş fiziğiyle takip eder:

- **Rota takibi**: `_route_lookahead_target`, hıza göre ölçeklenen bir
  bakış-noktası ile rota üzerinde ilerler; rota geometrisinden
  `path_curvature_ahead` (rad/m) biriktirir.
- **Tırmanma/alçalma açısı (gamma)**: İHA, bir sonraki bakış noktasına
  olan açıyı hesaplar, `vz = speed * sin(gamma)` ile izler; `gamma`
  `±gamma_max=15°` ile kırpılır. Bağımsız bir irtifa kontrolcüsü DEĞİLDİR.
- **Hücum açısı (angle of attack, alpha)**: Mevcut drag-polar enerji
  modelindeki (`propulsion_power_w`) yük faktörü teriminden ince-kanat
  teorisiyle (`CL = CL_α · α`) çözülür, stall öncesi ±14°'de kırpılır.
  `pitch = gamma + alpha` — üçü de ayrı ayrı saklanır ve
  `/debug/missions/{id}/physics` üzerinden gözlemlenebilir. **Bilinçli
  sınırlama**: yarı-durağan (quasi-steady) bir modeldir, gerçek
  pitch-rate/atalet dinamiği veya gövdeye özgü CL₀/CL_α modellenmez.
- **Koordineli dönüş hız limiti**: `V = sqrt(g·tan(φ_max) / κ)` — eğrilik
  arttıkça izin verilen maksimum hız düşer (bir önceki, kendine-referanslı
  hatalı formülün yerine geçti, bkz. `kinematik/test_turn_speed.py`).
- **Güç/yakıt modeli** (`propulsion_power_w`): drag-polar güç
  `P = [D(V,φ)·V + W·max(vz,0)] / η_prop`, sürükleme
  `D = q·S·CD0 + k·(n·W)²/(q·S)`, yük faktörü `n = 1/cos(roll)`. Batarya
  ve yakıt **bağımsız kaynaklardır**: batarya sabit bir "hotel load" ile
  azalır, yakıt bu fizik modelinden türetilir. Motor arızası enjekte
  edilirse (`/debug/inject`) `glide_without_thrust` devreye girer (sabit
  planör açısı/hızı, itki=0, yakıt tüketimi=0).
- Simülasyon döngüsü 50Hz'de (`SIM_TICK_S=0.02`) çalışır, sim-zaman
  ölçeklenmesi ve yüksek hız çarpanlarında kararlılık için alt-adım
  kırpması (`SIM_MAX_SUBSTEP_S`) içerir.

## 9. Alarm kuralları

`suru_cc-proto-1.1.0/kinematik/alarms/rules.py`'deki 9 kural (batarya,
GPS, bağlantı, irtifa tavanı, aşırı hız, motor arızası, geofence, ayrım
mesafesi) merkezi eşik değerleriyle (`alarms/config.py`) her tick'te
değerlendirilir — tablo için [`API.md`](API.md#3-alarm-kuralları).
