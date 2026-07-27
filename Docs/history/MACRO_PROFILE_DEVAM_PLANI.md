# Macro-Profile Hiyerarşisi — Devam Planı

## Amaç

Yeni ve uzun görevlerde (özellikle İstanbul–Hakkâri) 3B A*'ın baktığı alanı
güvenli biçimde daraltmak. Hedef, macro rehberin rota üretmesi değil; gerçek
CSR/3B A* için iyi bir koridor önermesidir. Nihai rota her zaman mevcut arazi,
MSL tavanı, gamma, NFZ ve final doğrulama kapılarından geçer.

## Mevcut durum

- `artifacts/turkey_macro_10km_v1.json` üretildi: 20.999 hücre, 165.566 yönlü geçiş.
- Bu artifact hücre merkezi mesafesi + sınır kenarı yaklaşımı kullanıyor.
- Runtime denemesinde İstanbul–Hakkâri hız/enerji kabulünü geçmedi; bu nedenle
  varsayılan kullanıcı rotasına bağlı değildir.
- Sürekli açık konsol tekrar/yakın rotalarda cache ile hızlıdır; yeni uzun rota
  için yeterli değildir.

## Uygulama durumu — 2026-07-23

- `scripts/build_macro_profiles.py` eklendi: resident global lattice anahtarından
  10 km hücre üretir, yönlü giriş/çıkış profillerini gerçek CSR maliyetleriyle
  çıkarır ve atomik checkpoint/resume desteği sağlar.
- `skypath/macro_profile_graph.py` eklendi: eksik veya graph hash'i uyuşmayan
  artifact'i reddeder ve `(macro_cell, incoming_direction)` üzerinde A* çalıştırır.
- Runtime entegrasyonu `SkyPath_MACRO_PROFILE_ARTIFACT` ile opt-in'dir;
  `SkyPath_MACRO_MODE=shadow` varsayılandır. Active mod yalnız zone'suz ve
  `SkyPath_ASTAR_EPSILON > 1` görevlerde aday koridoru uygular.
- Bir hücrelik smoke build çalıştırıldı; kesilmiş artifact'in `complete: false`
  olması ve runtime tarafından reddedilmesi güvence altındadır.
- Tam Türkiye offline build tamamlandı; ilk profile benchmark'ı çalıştırıldı.
  Active rollout kapısı performans/enerji bulguları nedeniyle kapalıdır.
- Legacy adjacency macro rehberi ile 5 senaryolu ilk benchmark çalıştırıldı:
  bütün rotalar READY/final validation geçti, ancak toplam süre ve enerji
  hedefleri karşılanmadı. Ölçüm: `artifacts/macro_hierarchy_benchmark_2026-07-23.json`.

## Build ve ilk benchmark bulguları — 2026-07-24

- Tam build tamamlandı: `turkey_macro_profiles_10km_v1.json` içinde 20.999
  hücre ve 1.105.176 yönlü giriş→çıkış enerji profili var. Artifact `complete:
  true`, graph hash uyumlu ve runtime yükleme doğrulamasını geçti.
- Profile query hızlıdır: İstanbul–Hakkâri için 132 hücrelik üst-seviye yol
  0,012 saniyede bulundu. Build veya macro-state A* darboğaz değildir.
- İlk active benchmark'ta dört statik rota READY/final validation geçti; ancak
  hızlandırma kapısı geçmedi. Sonuç:
  `artifacts/macro_profile_benchmark_2026-07-24.json`.
- Kök neden İstanbul–Hakkâri'de ölçüldü: baseline 65 tile / `astar_s=0,927 s`,
  macro 68 tile / `astar_s=5,625 s`. Bu sürenin 5,575 saniyesi macro yolun
  134 noktalı çizgi olarak `guide_corridor_node_mask` içinde işlenmesinden
  geliyor. Bu maske `node × segment` maliyetli olup kısa NFZ bypass rehberi
  için uygundur; uzun macro zinciri için uygun değildir.
- Sonuç: üretilen profile atlası geçerli ve yeniden build edilmemelidir;
  runtime koridor materializasyonu değişmeden active rollout yapılmayacaktır.

## Hücre-üyelik maskesi — TAMAMLANDI (2026-07-24)

- `skypath/resident.py#macro_cell_node_mask`: node → macro hücre kimliği
  `key // step` ile O(node) çıkarılıyor; path hücreleri + halo=1 küçük bir 2B
  izin-gridine vektörel test ediliyor. `guide_corridor_node_mask` (segment
  mesafesi) macro yolu için artık hiç çağrılmıyor — yalnız kısa NFZ bypass
  kılavuzlarında (≤birkaç nokta) kullanılıyor.
- `tile_native_search_compiled` yeni `macro_cell_ids`/`macro_cell_step`/
  `macro_cell_halo` parametreleriyle bu maskeyi opt-in kullanıyor;
  `service.py#_tile_native_points` macro-active olduğunda bunları geçiyor,
  aksi halde eski segment-mask yoluna dokunulmadı.
- Ölçüm (aynı 4 senaryo, `scripts/benchmark_macro_profiles.py`, cold
  astar_s): İstanbul-Konya 1,003→0,154 s, İstanbul-Hakkâri 5,892→0,732 s,
  Edirne-Kars 4,867→1,107 s, Antalya-Van 3,513→0,401 s. 4/4 senaryoda
  macro-active artık baseline'dan hızlı; hepsi READY + final validation
  geçti. Detay: PROGRESS.md 2026-07-24 girdisi.
- Açık nokta: Hakkâri'de enerji farkı ~%2,2 (hedef ≤%2'nin hafif üzeri) —
  aktifleştirme kapısından önce izlenmeli/nedeni araştırılmalı. Ayrıca cold
  wall_s'in astar_s'i aşan ~1,0-1,4 sn'lik sabit kısmı (servis/provider
  kurulumu) bu değişiklikle etkilenmedi, ayrı bir iş.
- Aşağıdaki "Kalan optimizasyon planı" madde 1 bu bölümle karşılanmış oldu;
  madde 2-4 hâlâ açık.

## Kalan optimizasyon planı

### Son uygulama durumu — 2026-07-24

- Madde 2 tamamlandı: macro hücreler + bir hücre halo resident tile koordinatlarına
  dönüştürülüyor ve yalnız macro kümesi baseline'dan küçükse active aramada
  kullanılıyor. Ölçülen tile daralmaları: İstanbul–Konya 29→21,
  İstanbul–Hakkâri 65→46, Edirne–Kars 64→34, Antalya–Van 54→31.
- Madde 3 tamamlandı: macro-mask araması `RuntimeError` ile yol bulamazsa aynı
  çağrıda masksiz, doğrudan 25 km baseline koridoruna yeniden giriyor. Telemetri
  `query_s`, baseline/macro tile sayısı, `narrower_tiles` ve fallback nedenini
  kaydediyor.
- Dynamic constraint bypass doğrulandı: mission tavanı veya aktif NFZ varken
  macro active kullanılmıyor; baseline tile-native rota READY ve final
  validation ile dönüyor.
- Statik dört rotanın tamamı READY/final validation geçti. Ancak İstanbul–Hakkâri
  macro enerjisi baseline'a göre yaklaşık %2,2 yüksek; hızlandırma artefact'i
  bu nedenle varsayılan shadow modda kalır ve active rollout kapısı henüz açık
  değildir.

1. ~~Macro hücre zincirini çizgi segmenti değil raster/cell üyeliği olarak
   materialize et.~~ TAMAMLANDI — yukarıya bakın.
   - Her resident node'un global lattice anahtarından macro hücre kimliğini
     O(node) maliyetle hesapla.
   - Profile yolundaki hücreler ve kontrollü hücre-halo dışındaki node'ları
     geçici maskele; `guide_corridor_node_mask` çağrısını macro yol için
     kullanma.
   - Macro hücre maskesi resident CSR'a yazılmayacak, sorguya özel kalacak.

2. ~~Tile kümesini gerçekten daralt.~~ TAMAMLANDI — yukarıya bakın.
   - 50 km resident tile'lar değişmeyecek; 10 km macro hücreler bunların
     içindeki node'ları daraltacak.
   - Tile kümesini macro hücrelerin kapladığı tile'lar + en küçük güvenlik
     halosundan üret; mevcut 25 km düz-koridor tile kümesiyle karşılaştır.
   - Dar küme daha küçük değilse macro'yu o sorgu için kullanma ve bunu shadow
     metriği olarak kaydet.

3. ~~Güvenli fallback ve ölçüm.~~ TAMAMLANDI — yukarıya bakın.
   - Maskeli dar arama yol bulamazsa aynı görevde mevcut 25 km baseline
     koridorunda yeniden dene.
   - Shadow modda baseline rota kullanıcıya döner; profile query süresi,
     maske süresi, tile/node sayısı, fallback ve enerji farkı kaydedilir.
   - Statik/zone'suz/`epsilon > 1` koşulu korunur. NFZ veya mission tavanı
     olan görevler macro active yoluna hiç girmez.

4. Yeniden kabul benchmark'ı / active karar.
   - İstanbul–Konya, İstanbul–Hakkâri, Edirne–Kars, Antalya–Van; ayrıca NFZ
     ve tavan senaryolarında bypass/fallback doğrulaması.
   - Fresh-process cold ölçümü ana performans kriteridir. Mevcut warm baseline
     ~30 ms'ye indiği ve profile query tek başına ~12 ms olduğu için warm'da
     %50 hızlanma kabul kriteri gerçekçi değildir.
   - İstanbul–Hakkâri enerji farkının nedenini incele; aktif kullanım ancak
     hızlı modda fark ≤%2 olduğunda değerlendirilebilir. Bu çözülmezse macro
     artifact shadow/araştırma çıktısı olarak kalır.

## Yapılacaklar

1. `scripts/build_macro_profiles.py` yazılacak.
   - 10 km hücre kimliği, resident global lattice anahtarından türetilecek.
   - Her hücrenin gerçek giriş/çıkış sınır kenarları çıkarılacak.
   - Her giriş yönü/grubu için hücre içindeki yönlü CSR'da multi-source Dijkstra
     çalıştırılacak.
   - Çıktı `(cell, incoming_direction, outgoing_direction, energy_cost)` olacak.

2. Build dayanıklılığı eklenecek.
   - Her belirli hücre sayısında atomik checkpoint.
   - `--resume`, `--cell-m`, `--max-cells` ve deterministic manifest/hash.
   - İptal sonrası eksik hücreler yeniden hesaplanacak; tamam hücreler korunacak.

3. Birim testleri yazılacak.
   - Yönlülük: tırmanış/iniş maliyetleri ters yönde eşit varsayılmayacak.
   - Profil maliyeti, aynı hücrede referans Dijkstra'dan düşük olmayacak.
   - Kesilmiş/eksik hücre artifact'i runtime tarafından reddedilecek.
   - Graph hash farklıysa artifact reddedilecek.

4. `skypath/macro_profile_graph.py` eklenecek.
   - State: `(macro_cell, incoming_direction)`.
   - Query, gerçek profil maliyetleriyle yönlü A* çalıştıracak.
   - Çıktı yalnız macro hücre dizisi ve debug metrikleri olacak.

5. Runtime entegrasyonu shadow-first yapılacak.
   - Sadece statik, zone'suz ve `epsilon > 1` hızlı görevlerde aday üretilecek.
   - Önce dar macro koridorunda mevcut tile-native A* çalışacak.
   - Yol bulunamazsa aynı görev doğrudan mevcut 25 km geniş koridorda tekrar
     çalışacak.
   - Shadow modda kullanıcıya baseline rota verilecek; macro süre, hücre sayısı,
     fallback ve maliyet farkı kaydedilecek.

6. Kabul benchmarkı yapılacak.
   - İstanbul–Konya, İstanbul–Hakkâri, Edirne–Kars, Antalya–Van ve NFZ/tavan
     adversarial senaryoları.
   - Ölçümler: cold/warm toplam süre, A* süresi, expanded nodes, enerji, rota
     uzunluğu, fallback oranı ve final validation sonucu.

## Aktifleştirme kapısı

Macro rehber `active` moda ancak tümü sağlanırsa alınır:

- Her benchmark rotası final güvenlik doğrulamasından geçer.
- False-READY ve tavan/NFZ ihlali sıfırdır.
- İstanbul–Hakkâri fresh-process cold fine A* süresi baseline'a göre anlamlı
  azalır; hedef bant yeni raster-mask benchmark'ından sonra sayısallaştırılır.
- Nihai enerji farkı hızlı mod için en fazla %2, exact mod için %0 hedefidir.
- Başarısız dar koridor denemesi geniş fallback ile başarılı rota üretir.

## Çalıştırma sırası

1. Raster/cell üyelikli runtime maskesi ve tile daraltma.
2. Küçük profile + fallback smoke testleri.
3. Shadow telemetry ve fresh-process cold benchmark.
4. Kabul kapısı geçerse sınırlı active rollout; geçmezse macro artifact yalnız
   araştırma çıktısı olarak kalır.
