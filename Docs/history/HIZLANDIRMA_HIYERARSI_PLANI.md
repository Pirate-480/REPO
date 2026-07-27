# SkyPath Hiyerarşik Hızlandırma Planı

**Tarih:** 2026-07-23  
**Amaç:** Türkiye ölçeğindeki 3B, arazi/NFZ/gamma kısıtlı rota planlamasını hızlandırmak; güvenlik doğrulamasını ve hata durumunda açıklanabilirliği korumak.

Bu plan “Google Maps gibi kısayol” fikrini iki seviyeye ayırır:

```text
Görev isteği
  -> Seviye 0: güvenli 3B tile/CSR graph (mevcut doğruluk kaynağı)
  -> Seviye 1: tile/portal koridor hiyerarşisi (önce uygulanacak)
  -> Seviye 2: CCH shortcut graph (yalnız ölçüm gerekçelendirirse)
  -> lokal 3B A* + raw gate + shortcut/fillet + final validation
```

Kısayol hiçbir zaman arazi, irtifa tavanı, gamma veya NFZ kontrolünün yerine geçmez. Yalnızca aramanın bakacağı alanı veya düğüm sırasını azaltır.

## 1. Başlangıç durumu ve başarı ölçüsü

Elimizde iki farklı ölçüm yüzeyi var ve birbirine karıştırılmayacak:

| Yüzey | Bilinen gözlem | Not |
| --- | --- | --- |
| Üretim İstanbul-Hakkâri, sıcak tekrar | 454 ms uçtan uca; A* 45.6 ms | `artifacts/istanbul_hakkari_latency_bench_prod.json` |
| Manuel pipeline İstanbul-İzmir smoke | 1.229 s uçtan uca; A* 1.032 s | `manual_pipeline/run_pipeline.py` disk-ALT bağlamını henüz yüklemiyor olabilir; önce eşitlenmeli. |

Başarı tek bir “en iyi süre” değildir. Her faz şu metrikleri aynı rota korpusunda raporlar:

- `wall_s`, `cold_load_s`, `attach_s`, `astar_s`, `gate_s`, `shortcut_s`, `fillet_s`, `final_validation_s`
- genişletilen düğüm sayısı, seçilen tile sayısı ve maksimum RSS
- rota uzunluğu, enerji maliyeti ve `route_direct_ratio`
- `READY/FAILED` sonucu ve hata kategorisi
- aynı sorguda iki tekrarda rota/maliyet determinizmi

### Korpus

Korpus kısa (5–50 km), orta (50–150 km), uzun (150–450 km), çok uzun (450 km+), dağlık doğu, kıyı/batı, aktif NFZ, alçak görev tavanı, gamma sınırı ve `NoPath` vakalarını içerir. Her sınıfta en az 10 görev bulunur. Girdi/çıktı, sabit seed ve artefakt SHA ile saklanır.

### Genel kabul kapısı

1. Tüm `READY` rotaları mevcut `Validator`, raw gate ve final validation'dan geçer.
2. `epsilon=1.0` testinde referans A* ile maliyet farkı yoktur (`abs <= 1e-6`); aynı route mümkün olduğunda aynı düğüm dizisi döner.
3. NFZ, görev tavanı veya endpoint geçersizliği olan testler “hızlı” diye `READY` olamaz.
4. Yeni katman bulunamadığında veya doğrulanamadığında sistem güvenli mevcut tile-native/merged A* yoluna düşer; sessiz sonuç farklılaştırma yasaktır.
5. Hız iyileştirmesi, p50 yanında p90 ve cold/warm ayrımıyla raporlanır.

## 2. Mimari ilkeler

### Statik ve dinamik veriyi ayır

Offline graph içine gömülebilecekler: DEM'e göre LoS, statik arazi açıklığı, global araç zarfı, gamma, grid bağlantısı ve enerji modelinin statik sürümü. Görevde değişenler: NFZ, formation tamponu, mission ceiling, endpoint, incoming heading, geçici edge kapanması ve gerekirse rüzgâr/enerji çarpanları.

Shortcut yalnız statik katman için kesindir. Dinamik bir kısıt shortcut'ın içindeki alt kenarlardan birini etkilerse shortcut kullanılamaz ya da alt kenarlara açılıp yeniden doğrulanmalıdır.

### Unpacking zorunlu

Her üst-seviye kenar şu bilgiyi taşır:

```text
shortcut_id, from_portal, to_portal, static_cost,
child_edge_or_shortcut_ids, bbox, z_min, z_max, tile_set, graph_version
```

Son rota kullanıcıya veya simülatöre shortcut olarak verilmez; alt seviye gerçek 3B segment dizisine açılır. Açılmış rota üzerinde `raw_path_gate`, post-process ve `final_validate` aynen çalışır.

### Sürüm ve cache anahtarı

Her artefakt `graph_version`, DEM/terrain SHA, config SHA, enerji model SHA ve tile schema sürümünü taşır. Runtime cache anahtarında en az şunlar bulunur:

```text
graph_version + start/goal tile + mission_ceiling band + active_NFZ_hash + formation_buffer
```

Kısıt hash'i değişirse eski koridor/shortcut sonucu kullanılmaz.

## 3. Faz 0 — Ölçüm ve mevcut yolu eşitleme

**Hedef:** Yeni hiyerarşi yazmadan önce mevcut manuel pipeline ve backend'in aynı arama özellikleriyle ölçüldüğünü kanıtlamak.

### İşler

1. `manual_pipeline/run_pipeline.py` ile backend adapter'ındaki provider kurulumunu karşılaştır: disk-mmap ALT tablosu, seçilen 3 landmark, `SkyPath_SEARCH_MODE`, epsilon, canonical terrain ve c-shaped sidecar aynı mı?
2. `scripts/benchmark_v4_corpus.py` tarzında tek komutlu `benchmark_hierarchy_corpus.py` hazırla; her görev için cold ve warm tur, işlemci/RAM ve artefakt sürümünü kaydet.
3. `PlanCapture` benzeri gözlemle A* öncesi/sonrası tile sayısı, attach adayları, expanded nodes ve fallback nedenini JSON'a ekle.
4. 3 profil üret: optimal (`epsilon=1.0`), ürün ayarı (mevcut epsilon), ALT kapalı. Bunlar yeni yaklaşımın referans çizgisidir.

### Kabul

- Aynı hazır graph/config ile manuel CLI ve backend aynı girişte aynı safety sonucu üretir.
- Her benchmark bir `artifacts/hierarchy_baseline_<tarih>.json` dosyası üretir.
- Önce ALT'nin mevcut manual pipeline'da gerçekten takılı olup olmadığı netleşmeden CCH çalışmasına başlanmaz.

## 4. Faz 1 — Düşük risk: tile/portal üst graph

**Neden önce bu?** Global düğüm bazlı CCH, 3B graph için büyük disk/RAM ve karmaşık dinamik kısıt sorunu doğurur. Tile/portal graph ise mevcut tile-native yapıya uyar, küçük artefakt üretir ve hata hâlinde yalnızca koridor seçimini etkiler.

### 4.1 Offline portal üretimi

Her tile sınırında komşu tile'a geçebilen gerçek statik edge'lerden portal adayları çıkarılır. Aynı sınır ve irtifa bandında çok yakın portallar, maliyet/açıklık/gamma açısından baskın olmayanlar elenerek kümelenir.

Her portalda:

- tile koordinatı, yerel düğüm id'si, `x,y,z`, sınır yönü
- arazi clearance özeti ve irtifa bandı
- dış komşu tile/portal listesi
- graph/config sürümü

Sınırdaki bir portal, gerçek geçiş kenarına karşılık gelmelidir; “düz çizgiyle karşıya geçer” varsayımı yapılmaz.

### 4.2 Tile içi maliyet özeti

Bir tile içindeki portal çiftleri için yalnızca statik graph üzerinde en düşük maliyetli yol hesaplanır ve `portal_to_portal_cost` tablosu yazılır. Tam yolun kendisi ilk prototipte saklanmak zorunda değildir; düşük maliyetli uygulama önce yalnız maliyetle koridor seçer, sonra gerçek tile-native A* çözümünü çalıştırır.

Bu özet yönlü olmalıdır: tırmanış ve iniş enerji maliyeti farklıdır. Her özet kenarında aynı zamanda yolun kapsadığı tile/bbox ve irtifa min/max özeti tutulur.

### 4.3 Runtime koridor rehberi

1. Start/goal için güvenli attach adayları bulunur.
2. Start/goal tile + portal graph üzerinde ucuz bir üst-seviye A*/Dijkstra çalışır.
3. Sonuç, arama için tile dizisi ve buffer tile halkası üretir.
4. Mevcut compiled tile-native A* yalnız bu allowed tile setinde çalışır.
5. Sonuç yoksa veya final validation geçmezse mevcut `25/50/100/200 km` widening stratejisine geri dönülür.

Bu fazda portal sonucu rota değildir; yalnız koridor rehberidir. Bu nedenle dinamik NFZ/tavan yalnızca rehberin bir kısmını geçersiz kılar; runtime, o portal/tile'ı maskeler veya geniş koridora döner.

### Faz 1 testleri

- Portal kenarının temsil ettiği gerçek cross-tile edge vardır.
- Portal maliyeti, iç tile'daki Dijkstra maliyetinden düşük değildir.
- Rehberin dışındaki tile'larda daha iyi rota gerekiyorsa fallback mevcut genişletme ile `READY` rotayı bulur.
- NFZ bir portalı veya tile'ı kesince rehber o bölgeyi kullanmaz; maske çözülemezse fallback oluşur.
- Düşük mission ceiling, o bandın üstündeki portalı seçemez.

### Faz 1 hedefi

Uzun rota korpusunda p90 `expanded_nodes` en az %50, p90 `astar_s` en az %35 düşmelidir. Bu hedef güvenlik/başarı oranı bozulmadan sağlanamazsa faz kapatılır; CCH'ye geçilmez.

## 5. Faz 2 — Portal graph + ALT ve yönlendirilmiş cache

Faz 1 yeterli değilse portal graph üzerinde küçük, RAM'de kalan ALT landmark tablosu kurulur. Ülke genelindeki milyonlarca 3B düğüm yerine binlerce portal hedeflendiğinden disk/RAM maliyeti yönetilebilir.

### İşler

- Coğrafi yayılımlı 8–16 portal landmark için yönlü uzaklık tabloları üret.
- Start/goal için en güçlü 3 landmark'ı seç; mevcut disk ALT mantığıyla aynı admissibility kanıtını uygula.
- Sık kullanılan start/goal tile çiftlerinin rehber tile dizisini LRU cache'te sakla; cache yalnız statik graph sürümü ve dinamik kısıt hash'i eşleşirse kullanılabilir.
- Cache hit/miss, seçilen landmarklar, alt sınır gücü ve corridor inflation telemetry'sini ekle.

### Kabul

- ALT kapalı ve açık üst graph'ta seçilen koridor güvenlik/final sonuç bakımından eşdeğerdir.
- ALT açıldığında p90 portal genişletmesi kötüleşmez; ölçülebilir fayda yoksa kapalı kalır.
- Route cache, güncel NFZ/tavan ile doğrulama atlatmaz.

## 6. Faz 3 — CCH araştırma/prototip kapısı

Bu faz sadece Faz 1+2 sonrasında uzun rota p90 A* hâlâ ürün hedefinin üzerindeyse başlar.

### CCH tasarımı

1. Sadece statik 3B graph üzerinde düğüm sırası (nested dissection veya tile-aware sıralama) üret.
2. Contract edilen her düğüm için gerekli shortcut'ları oluştur; yönlü maliyeti koru.
3. Shortcut bağımlılık ağacını ve unpacking bilgisini disk-mmap formatına yaz.
4. Query, yukarı yönlü forward/backward arama ile aday maliyet verir.
5. En iyi aday shortcut zinciri gerçek alt edge'lere açılır.
6. Dinamik edge/node maskesi shortcut altındaki `tile_set`, bbox, irtifa bandı ve gerekirse child bitmap ile hızlı kontrol edilir.
7. Etkilenmiş shortcut varsa üç yol vardır: shortcut'ı kapat, lokal customisation yap veya portal/tile-native fallback kullan.

### Neden “tam CCH ile hemen başlamıyoruz?”

- Graph yönlü ve 3B; tırmanış/iniş maliyetleri asimetrik.
- NFZ ve mission ceiling, query anında çok sayıda shortcut'ı geçersiz kılabilir.
- Shortcut sayısı, preprocessing süresi ve unpacking verisi mevcut resident graphın RAM/disk bütçesini aşabilir.
- CCH'de yanlış bir dependency veya mask kontrolü emniyet açısından kabul edilemez; bu yüzden hızlı bir rota tek başına başarı değildir.

### Faz 3 karar metrikleri

| Karar | Eşik |
| --- | --- |
| Shortcut artefaktı | resident graph + CCH toplamı hedef cihaz disk/RAM bütçesine sığar |
| Offline build | kesintiden devam edebilir, sürüm/hash doğrulamalıdır |
| Unpack doğruluğu | korpusta referans static A* maliyetiyle eşit |
| Dinamik maske | NFZ/tavan adversarial testlerinde false-READY sıfır |
| Faydası | Faz 1+2'ye göre uzun rota p90 A* en az %40 daha düşük |

Bu eşiklerden biri karşılanmazsa CCH ürün yoluna alınmaz; portal hiyerarşisi korunur.

## 7. Faz 4 — Ürünleştirme, gözlemlenebilirlik ve rollout

### Çalışma modları

```text
baseline      : mevcut tile-native/merged davranış
portal_guide  : sadece Faz 1 tile rehberi
portal_alt    : portal rehberi + ALT
cch_shadow    : CCH sonucu ölçülür, gerçek rota baseline ile çıkar
cch_active    : CCH aday + unpack + tüm doğrulama, fallback açık
```

Yeni mod önce `shadow` çalışır: CCH/portalın maliyet, tile seti ve süre bilgisi kaydedilir; kullanıcıya verilen rota baseline'dır. Yeterli korpusta hata yoksa sınırlı `active` rollout yapılır.

### Debug yüzeyi

Her plan sonucuna aşağıdaki alanlar eklenir:

```json
{
  "hierarchy_mode": "portal_guide",
  "hierarchy_version": "...",
  "guide_tiles": 24,
  "fallback_reason": null,
  "portal_expanded": 81,
  "shortcut_considered": 0,
  "shortcut_rejected_dynamic_mask": 0,
  "unpack_s": 0.0
}
```

`fallback_reason` zorunludur: `no_portal_path`, `nfz_mask`, `ceiling_mask`, `unpack_validation`, `artifact_version`, `budget`, `disabled`. Böylece “hızlandı mı, niye fallback oldu?” sorusu ölçülebilir olur.

## 8. Dosya/artefakt önerisi

```text
skypath/portal_graph.py                 portal graph model, query ve validation
skypath/portal_build.py                 offline portal/özet üretimi
skypath/hierarchy_artifacts.py          manifest, SHA, sürüm kontrolü
skypath/cch.py                          yalnız Faz 3 sonrası
scripts/build_portal_graph.py           kesintiden devam eden offline build
scripts/benchmark_hierarchy_corpus.py   baseline/portal/CCH karşılaştırması
tests/test_portal_graph.py               birim ve yönlülük testleri
tests/test_hierarchy_adversarial.py      NFZ/tavan/fallback güvenlik testleri
artifacts/turkey_portal_v1.*             portal graph + manifest
artifacts/hierarchy_benchmark_*.json     tekrar üretilebilir ölçüm
```

Artefakt üretimi mevcut canonical graph sürümünden deterministik olmalı; kaynak graph veya config hash'i değişirse runtime artefaktı reddetmelidir.

## 9. Uygulama sırası ve durdurma noktaları

1. **Faz 0:** 1–2 gün — baseline ve manual/backend özellik eşitliği.
2. **Faz 1.1:** 2–4 gün — portal çıkarımı + manifest + birim testleri.
3. **Faz 1.2:** 2–4 gün — guide query, allowed tile seti ve fallback.
4. **Faz 1.3:** 1–2 gün — adversarial test + benchmark; hedef yoksa burada dur.
5. **Faz 2:** 2–3 gün — portal ALT/cache, yalnız Faz 1 faydalıysa.
6. **Faz 3:** araştırma spike'ı 3–5 gün; kaynak/RAM/fayda kapısını geçerse ürünleştirme planlanır.

“Önce CCH” yerine bu sıralama seçilir; çünkü portal rehberi mevcut tile mimarisinde daha küçük, geri alınabilir ve ölçülebilir bir değişikliktir.

## 10. Sunumda doğru ifade

Şimdiden söylenebilecek ifade: **“Statik 3B güvenlik graphı için hiyerarşik tile/portal indeks tasarlıyoruz. Bu indeks planlayıcının arama koridorunu daraltacak; gerçek rota ise yine arazi, tırmanış açısı, görev tavanı ve NFZ ile doğrulanacak.”**

CCH artefaktı, doğruluk testi ve benchmark yokken “Google Maps kısayollarını ekledik” denmez.

## Uygulama durumu — 2026-07-23

- [x] Faz 0 başlangıcı: manual pipeline'da disk-mmap ALT `--alt` ile bilinçli opt-in yapıldı; baseline/ALT aynı rota üzerinde ölçülebilir. İlk smoke'ta ALT'nin faydası otomatik varsayılmaması gerektiği görüldü; p50/p90 korpus kararı gerekir.
- [x] Faz 1.1 çekirdeği: `skypath/portal_graph.py` yönlü tile/portal rehberi, graph-version kontrolü ve halo genişletmesi eklendi.
- [x] Faz 1.1 offline araç: `scripts/build_portal_graph.py` gerçek resident CSR cross-tile edge'lerini tarayıp deterministic portal artefaktı üretir. Önce `--max-tiles` ile smoke çalıştırılabilir.
- [x] Faz 1.2 güvenli bağlama: `SkyPath_PORTAL_ARTIFACT=<artifact>` verilirse tile-native arama daha dar bir portal koridorunu dener; yalnız zone'suz statik görevde ve öneri mevcut koridordan daha darsa kullanır. Aksi durumda mevcut yol korunur.
- [x] Birim testleri: yönlülük, bağlantısız graph ve halo davranışı `tests/test_portal_graph.py` içindedir.
- [x] Faz 1.3 ilk ölçümü: tam Türkiye artefaktı ve 5 uzun/orta rota korpusu üretildi. Enerji optimumluğu kapısı geçmediği için portal rehberi varsayılan olarak etkin değildir; adversarial NFZ/tavan korpusu ve gerçek portal-içi maliyetler sıradadır.
- [ ] Faz 2/3: portal ALT cache ve CCH uygulanmadı; Faz 1 benchmark eşiğine bağlıdır.

Tam offline build komutu:

```powershell
py -3.14 scripts/build_portal_graph.py --output artifacts/turkey_portal_v1.json
$env:SkyPath_PORTAL_ARTIFACT = "artifacts/turkey_portal_v1.json"
```

### Faz 1.3 ilk korpus sonucu — 2026-07-23

`artifacts/portal_hierarchy_benchmark_2026-07-23.json` ile 5 rota ölçüldü. Sıfır-halo tile rehberi İstanbul–İzmir, Ankara–Sivas ve Kayseri–Hakkâri'de A* süresini düşürdü; ancak İstanbul–İzmir'de enerji yaklaşık %4.2, Kayseri–Hakkâri'de yaklaşık %1.8 yükseldi. Edirne–Kars ve Antalya–Van'da rehber daralmadı. Bu nedenle rehber varsayılan **shadow** modundadır; `SkyPath_PORTAL_MODE=active` yalnız benchmark/deney için gerekir. Sonraki iş: tile içi portal çiftleri için gerçek statik maliyet üretmek; mevcut tile-adjacency ağı rotayı fazla kaba kısıtlıyor.

### Portal maliyet birimi düzeltmesi — 2026-07-23

İlk artifact'ta tile-merkez mesafesi (metre) ile CSR cross-edge maliyeti (enerji) doğrudan toplanıyordu. Builder düzeltildi: merkez mesafesi artık resident `c_shaped_cost_per_m` alt sınırıyla enerji birimine çevrilerek toplanıyor; portal A* heuristic'i de aynı birimdedir. Yeniden üretilen full artifact sonrası İstanbul–İzmir enerji farkı yaklaşık %2'ye indi, fakat Faz 1 kabul eşiğinin üzerindedir. Bu yüzden shadow varsayılanı değişmedi.

### Faz 1.4 — gerçek giriş/çıkış portal profilleri — 2026-07-23

`skypath/portal_profiles.py` ve `scripts/build_portal_profiles.py` eklendi. Her tile için gerçek yönlü CSR'da, giriş sınırından çıkış sınırına multi-source Dijkstra maliyeti üretilir; bu maliyet tırmanış/iniş enerjisini içerir. Builder her 10 tile'da atomik checkpoint yazar ve `--resume` ile devam eder. 20 tile smoke ve birim testler geçti. Tam Türkiye profili `artifacts/turkey_portal_profiles_v1.json` olarak offline üretilmektedir; tamamlanınca portal state graph'a bağlanıp aynı korpus tekrar ölçülecektir.

Profil tüketicisi de paralel hazırlandı: `skypath/portal_state_graph.py`, state'i `(tile, giriş-yönü)` olarak tutar ve profile göre komşu tile'ın ters giriş yönüne geçer. Endpoint'ten ilk porta ve son porttan hedefe gerçek attach maliyetlerini bağlamak, profil build tamamlandıktan sonraki runtime entegrasyon adımıdır.

**Full build ve benchmark sonucu:** Full profile artefaktı tamamlandı: 840 tile, 48.722 yönlü giriş/çıkış maliyet satırı, yaklaşık 3.1 MB. State graph runtime shadow/active yoluna bağlandı ve aynı 5 rota korpusunda denendi. Profil state graph'ın enerji açısından seçtiği tile dizisi, mevcut 25 km doğrusal koridordan hiçbir senaryoda daha dar değildi; bu nedenle güvenlik/kalite kapısı 5/5 durumda `not_narrower` fallback verdi ve rota/maliyet korunmuş oldu. Karar: mevcut 50 km tile ölçeğinde portal state graph, rota-kısıtlama hızlandırıcısı olarak ürün kabulünü geçmedi. Bir sonraki araştırma adımı tile küçültmek değil, tile içinde daha sık macro-cell/portal partition veya CCH/MLD'dir; bunun için ayrı bellek ve build-time spike gerekir.

### Faz 3 başlangıcı — CCH doğruluk spike'ı — 2026-07-23

`skypath/cch.py` eklendi. Yönlü enerji graphında contraction, shortcut üretimi, upward forward/backward query ve shortcut'ın orijinal düğüm dizisine açılımını uygular. Witness search henüz kapalıdır: bu doğru maliyeti korur fakat shortcut sayısını büyütür; tam resident build'e geçmeden önce bellek/build-time spike ile ölçülecektir. Sabit yönlü örnek, erişilemeyen hedef ve 12 deterministik rastgele graph üzerinde tüm kaynak/hedef çiftleri normal Dijkstra ile maliyet eşdeğerliği verdi (`tests/test_cch.py`). Bu aşama production runtime'a bağlı değildir; NFZ/mission ceiling için shortcut dependency/mask tasarımı tamamlanmadan aktif edilmez.

**Resident mini-spike sonucu:** `demo_erciyes.db` içinden bağlı 300 düğümlü gerçek CSR alt-graph seçilerek `scripts/cch_resident_spike.py` çalıştırıldı. 9.130 giriş kenarı contraction sonrasında 57.612 son kenara ulaştı (yaklaşık 6,3 kat); işlem 3,58 saniye sürdü. Sekiz sorgunun tamamında CCH ve referans Dijkstra maliyeti eşitti; fakat ortalama sorgu süresi Dijkstra'da 1,51 ms iken CCH'de 8,06 ms oldu (yaklaşık 5,3 kat daha yavaş). Bu, CCH'nin yönlü maliyet/doğruluk çekirdeğinin çalıştığını; ancak mevcut sıralama ve witness-search'süz shortcut üretiminin resident graph için ürünleşmeye uygun olmadığını gösterir. Tam Türkiye build'i **bilinçli olarak başlatılmadı**: önce witness search, tile-aware/nested-dissection sıralaması ve artefakt büyüklüğü sınırı eklenmelidir. Ham ölçüm `artifacts/cch_resident_spike.json` dosyasındadır.

**Witness ve mekânsal sıralama denemesi:** Prototipe doğrudan baskın kenarı tanık sayan hızlı kontrol, isteğe bağlı bounded witness araması ve grid koordinatlarından üretilen deterministic spatial nested-dissection sırası eklendi. 300 düğümde spatial sıra 61.626 son kenar üretti; bir-düğümlük witness bütçesi shortcut sayısını azaltmadı ve build'i 13,12 saniyeye çıkardı. Sonuç maliyetleri yine referansla eşitti, fakat sorgular da daha hızlı olmadı. Karar: Python prototipinde daha derin witness aramasını büyütmek yerine, CCH ancak compiled/CSR-adjacency preprocessing, gerçek nested-dissection partitioner ve bellek bütçesi olan ayrı bir offline iş olarak tekrar ele alınmalıdır. Runtime'a CCH bağlanmadı; portal/fallback emniyet modeli korunuyor. `artifacts/cch_resident_spike_w1.json` bu ikinci ölçümün ham çıktısıdır.
