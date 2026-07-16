# RouteCore Yol Haritası — Uzun Menzil, Dönüş Kalitesi, Hız, Depo Boyutu (rev. 2)

> Tarih: 2026-07-16 · rev. 2 (kullanıcı gözden geçirmesi işlendi) · Durum: **ONAY BEKLİYOR**
> Bağlam: [PROGRESS.md](PROGRESS.md) · Ana talimat: [rota_planlayici_kurulum_promptu.md](rota_planlayici_kurulum_promptu.md)
> Güvenlik invariantları (§3) ve YASAKLAR (§12) hiçbir maddede gevşetilmez;
> her pakette final validation (LoS + γ + zone) aynen kalır.
>
> **rev. 2 değişiklikleri (gözden geçirme sonucu):** Paket 0 (adversaryal benchmark)
> eklendi ve her şeyin önüne kondu; git init ön koşul oldu; A'da uint16 yerine
> önce float32; D'nin sharp_corner kaçışına r_min(v_min) sert tabanı — altı
> planlama HATASI; waypoint kavşakları D kapsamına alındı (üçüncü köşe sınıfı);
> A/B'ye cross-tile bütünlük testi + LRU kilidi; E'den önce grid parametreleri
> dondurulur; B'nin koridor genişletme sıklığı loglanıp kabul kriterine bağlandı.

## 0. Bugünkü durum (ölçülmüş)

| Metrik | Değer | Kaynak |
|---|---|---|
| Sıcak arama (bölge RAM'de) | 0.03–0.2 s | benchmark 2026-07-16, 5 sorgu |
| Soğuk yükleme (100×100 km) | 1–2.7 s | benchmark timings.cold_load_s |
| İlk-ziyaret karo inşası | dakikalar/karo (4 dk'lık vakaların tamamı) | kullanıcı deneyimi + tasarım |
| Karo boyutu (diskte) | ~61 MB (57 karo = 3.5 GB) | route_core_turkey_lazy.db ölçümü |
| Tek görev bölge sınırı | 300 km (dikdörtgen zarf) | route_adapter.MAX_REGION_SPAN_M |
| Kenar kaydı maliyeti | ~16 B/kenar (int64 hedef + float64 ağırlık) | route_core/store.py şema |
| Dönüş yarıçapı tabanı | r_min ≈ 159 m ama fillet sığmazsa r/2, r/4... (**uçulamaz yay üretir**) | route_core/postprocess.py#L169-196 |
| Endpoint bağlama kriteri | salt öklid mesafe (yön yok) | route_core/attach.py#connect |
| Mevcut benchmark'ın körlüğü | route/direct medyanı 1.000'de doygun — dönüş/dikey/boğaz rejimini HİÇ ölçmüyor | scripts/benchmark.py (yüksek irtifa sorguları) |

## Ön koşul — `git init` (her şeyden önce)

A–E'nin tamamı çekirdek dosyalara dokunuyor; versiyon kontrolsüz refactor risk.

- `git init` + `.gitignore` (*.db, COP90_* DEM klasörü, __pycache__, .pytest_tmp,
  node_modules, path_*.csv, *.7z) + ilk commit (mevcut çalışır durum).
- Her paket kendi commit'(ler)inde — geri dönüş noktaları net olsun.

## 1. Paket 0 — Adversaryal benchmark (ölçemediğini iyileştiremezsin)

**Amaç:** C/D/E'nin hedeflediği rejimleri gerçekten ölçen sorgu seti. Mevcut set
yüksek irtifalı olduğundan düz hat hep güvenli (ratio ≡ 1.000) — dönüş kalitesi,
endpoint geometrisi, dikey tırmanış ve dar boğaz regresyonları **görünmez**.

**Tasarım (`scripts/benchmark_adversarial.py` + sabit seed):**
- Sorgu sınıfları: (a) alçak irtifa + engebeli arazi (Erciyes etekleri; start/goal
  zemin+clearance hemen üstünde), (b) NFZ ile daraltılmış koridor/boğaz,
  (c) zorunlu tırmanış (alçak start → yüksek katman → alçak goal; 500 m katman
  merdiveni testi), (d) çok-waypoint'li rota (kavşak açıları ölçülür),
  (e) endpoint'i grid'e ters yönde bağlanmaya zorlayan vakalar.
- **Yeni metrikler** (plan meta'sından): min dönüş yarıçapı, maks dönüş açısı,
  endpoint ilk/son bacak açısı, waypoint kavşak açıları, dikey profil
  merdiven-sayacı (katman katman zıplama vs rampa), koridor genişletme sayısı (B için).
- **Grid parametre doğrulaması** (E'den önce dondurmak için): 500 m katman adımı +
  yatay spacing + γ_max=20° etkileşimi — bitişik kolon-bitişik katman kenarı
  ~26–45° çıkar (geçersiz); tırmanış kenarlarının katman başına ~3 kolon uzandığı,
  bu kenarların gerçekten üretildiği ve dikey profilin rampalaştığı burada test edilir.
- Kabul: [ ] set deterministik koşuyor, metrikler JSON'a yazılıyor, mevcut kod
  üzerinde **taban değerler** kaydedildi (C/D bu tabana karşı ölçülecek).

**Tahmin:** ~1 gün. **C, D ve E bu paketten önce BAŞLAMAZ.**

## 2. Paket A — Karo formatı v2 (küçültme)

**Amaç:** Karo ~61 MB → hedef ~12–15 MB; Türkiye ön-inşa ~25 GB yerine ~5–6 GB;
IO azaldığı için soğuk yükleme hızlanır.

**Tasarım:**
- Kenar hedefleri: global int64 packed key → **karo-yerel int32 indeks**
  (karolar arası kenarlar: komşu-karo kimliği + yerel indeks çifti). 8 B → 4 B.
- Ağırlıklar: float64 → **float32** (4 B; ~7 anlamlı hane, kayıp pratikte sıfır,
  admissibility jimnastiği YOK). ~~uint16 kuantizasyon~~ sadece boyut hedefi
  tutmazsa değerlendirilir (o zaman yukarı-yuvarlama kuralıyla) — önce lossless-e
  yakın yol.
- Bloblar zstd (level 3; Python 3.14 stdlib `compression.zstd`, ek bağımlılık yok).
- `meta.format_version = 2`; v1 okuma desteği kalır; `scripts/migrate_store_v2.py`.

**Kabul kriterleri:**
- [ ] Benchmark (eski + Paket 0) sorgu setinde v1/v2 rota maliyet farkı ≤ %0.01
  (float32 ile fiilen bit-uyumu beklenir), READY sayısı aynı.
- [ ] **Cross-tile kenar bütünlük testi:** karo sınırını kesmek ZORUNDA olan rota,
  tek büyük karolu (sınırsız) referans inşayla birebir aynı düğüm dizisini verir —
  pack_keys/Adana sınıfı indeks hatalarına açık regresyon kapısı.
- [ ] Karo boyutu ≤ 15 MB (Erciyes demo karolarında).
- [ ] Soğuk yükleme v1'e göre yavaşlamamış; 50+ route_core testi + format round-trip testleri geçer.

**Tahmin:** ~1 gün + migration koşusu.

## 3. Paket B — Koridor yükleme + RAM bütçeli LRU önbellek

**Amaç:** 300 km sınırını kaldırmak; RAM'i patlatmadan tüm Türkiye içi mesafeler.

**Tasarım:**
- Bbox zarfı yerine **koridor karo seçimi**: start→goal polyline'ına (waypoint'ler
  dahil) uzaklığı ≤ W karolar; W₀ = 60 km.
- NoPathError'da W büyür (2×, 4×; tavan RAM bütçesi). **Genişletme bir S1
  nüksü sinyalidir:** her genişletme mission log'una yazılır; kabul kriterinde
  "adversaryal sette genişletme oranı ≤ %10, tipik sette 0" eşiği var — sessizce
  sık tetikleniyorsa W₀/tasarım yeniden ele alınır.
- **LRU karo önbelleği** (TileProvider katmanı): karolar RAM'de ayrı tutulur,
  birleşik graf sorgu başına koridordan kurulur; bütçe (vars. ~2 GB) aşılınca
  LRU atılır. Ardışık uzak görevlerde ortak karolar RAM'de kalır; `_service_for`
  "komple tazele" davranışı kalkar.
- **LRU yeni paylaşılan durum → kendi kilidi altında** (SQLite thread hatası dersi);
  planlama zaten `planning_lock` ile seri ama cache'e status/health endpoint'leri de
  dokunabilir — kilitsiz erişim yok.
- Karo birleştirme/yeniden indeksleme = pack_keys ile aynı hata sınıfı →
  A'daki cross-tile bütünlük testi B'nin birleşik-graf kurulumunu da kapsar
  (koridorlu kurulum vs referans tek-parça inşa karşılaştırması).

**Kabul kriterleri:**
- [ ] 500+ km görev READY; backend RSS < bütçe + ~500 MB taban.
- [ ] Aynı bölgeye 2. görev karoları yeniden yüklemez (log doğrulaması).
- [ ] Kısa görevlerde gecikme regresyonu yok; cross-tile bütünlük testi koridor kurulumuyla geçer.
- [ ] Koridor genişletme: NFZ-kapama testinde devreye girer; adversaryal sette oran eşiği tutar.

**Tahmin:** ~1–1.5 gün. Paket A'dan sonra.

## 4. Paket C — Yön-farkındalıklı endpoint attachment

**Amaç:** Start/goal bağlantılarındaki "geriye gidip U dönüşü" geometrilerini kesmek.

**Tasarım (route_core/attach.py):** aday sıralaması `mesafe + λ·yön sapması`; sanal kenar ↔
devam kenarı dönüş fizibilite filtresi (r_min yayı sığmayan açı elenir); tüm adaylar
elenirse mevcut davranışa düş (bağlanabilirlik bugünden kötüleşmez).

**Kabul kriterleri:**
- [ ] Paket 0 endpoint-açısı metriği tabana göre iyileşir; kullanıcının "absürt dönüş"
  örnek senaryoları (1-2 gerçek start/goal alınacak) regresyon testine çevrilir ve düzelir.
- [ ] READY sayısı düşmez (eski + adversaryal set).

**Tahmin:** ~0.5–1 gün. **Paket 0'dan sonra** (ölçülebilir olsun).

## 5. Paket D — Dönüş kalitesi (fillet r_min tabanı + waypoint kavşakları)

**Amaç:** Rotadaki hiçbir dönüş uçağın fiziksel limitinden keskin olmasın —
**üç köşe sınıfının üçünde de**: (1) iç köşeler (kafes artefaktları),
(2) endpoint bacakları (C ile birlikte), (3) **waypoint kavşakları** (kullanıcı
ara noktaları — bacak bacak planlamada varış/kalkış heading'i bugün hiç
barıştırılmıyor; her ara nokta potansiyel U-dönüşü).

**Tasarım (route_core/postprocess.py + route_adapter bacak birleştirme):**
- `r /= 2` merdiveni kaldırılır (r < r_min = uçulamaz yay; "görsel düzeltme" tuzağı).
- Yay sığmazsa sırayla: köşe elemeli yeniden shortcut (p_prev→p_next validator'dan
  geçiyorsa köşeyi sil) → köşeyi ikiye bölüp ara nokta enjeksiyonu → **son çare
  sert tabanlı yavaşlama**: r_min(v) = v²/(g·tanφ) yalnız `v_min`'e kadar iner
  (`v_min` PlannerConfig'e eklenir, İHA stall/operasyon tabanı). Köşe
  **r_min(v_min) ile bile sığmıyorsa bu `sharp_corner` DEĞİL, PLANLAMA HATASIDIR**
  → raw-gate/re-plan (gerekirse NoSafeRawPathError). "Geçersiz segmenti işaretleyip
  geçme" anti-pattern'ine dönüş yok.
- Yavaşlama kullanılan köşeler meta'da raporlanır ve **açık sınırlama olarak
  belgelenir: yavaşlama enerji/süre modeline YANSIMIYOR** (maliyet modeli v_cruise
  varsayar) — bu bilinçli, kabul edilmiş bir yaklaşıklıktır; enerji modeli
  entegrasyonu ayrı bir gelecek maddesi.
- **Waypoint kavşakları:** bacak birleştirmede kavşak köşesi de fillet zincirine
  girer (yumuşak waypoint: r_min yayı waypoint'in yakın çevresinden geçebilir;
  "sert" waypoint semantiği istenirse yay waypoint'e temas edecek şekilde kurulur) —
  kullanıcı noktasından geçme garantisi bozulmadan heading sürekliliği sağlanır.
- Plan meta'sına `min_turn_radius_m`, `slow_corners`, kavşak açıları eklenir.

**Kabul kriterleri:**
- [ ] Paket 0 metrikleri: min dönüş yarıçapı ≥ r_min(v_cruise), yavaşlamalı köşelerde
  ≥ r_min(v_min); bunun altı HİÇ yok (hata verir).
- [ ] Waypoint kavşak açıları tabana göre iyileşir; çok-waypoint sorgularında U-dönüşü kalmaz.
- [ ] READY oranı düşmez; rota uzunluğu medyan artışı ≤ %2 (adversaryal sette ≤ %5).

**Tahmin:** ~1.5 gün (waypoint kavşakları eklendi). Paket 0 + C'den sonra.

## 6. Grid parametrelerini dondurma (E'den önceki kapı)

E, gigabaytları ve saatleri **mevcut grid parametrelerine göre** pişirir; sonradan
`grid_spacing`/`alt_layers` değişirse tüm inşa çöp. Bu yüzden:

- Paket 0'ın grid doğrulaması (γ-katman etkileşimi, tırmanış kenarları, merdiven→rampa)
  ve A/B sonrası boyut/hız ölçümleri değerlendirilir.
- `grid_spacing_m`, `alt_layers_m`, `tile_size_m` **açıkça dondurulur** (PROGRESS.md'ye
  karar notu) — ancak bundan sonra E koşulur.

## 7. Paket E — Türkiye geneli ön-inşa (gece koşusu)

**Tasarım:** `scripts/prebuild_turkey.py` — v2 formatında, kaldığı yerden devam
edebilen (idempotent INSERT OR REPLACE), `--workers N` paralel, ilerleme/ETA loglu.
Önce disk kontrolü + 2-3 karoluk pilotla gerçek süre/karo ölçümü; koşu gece bırakılır.
Deniz karoları için ileride `--bbox` daraltma opsiyonu.

**Kabul kriterleri:**
- [ ] Koşu sonrası rastgele 10 uzak-hedef görevde lazy inşa logu hiç görülmez.
- [ ] Uzak hedef ilk istek toplam süresi ≤ ~3 s (koridor yükleme + arama).

**Tahmin:** script ~0.5 gün + bir defalık gece koşusu (pilot ölçümüne göre).

## 8. Sıra ve bağımlılıklar (rev. 2)

```
git init ─► Paket 0 (adversaryal benchmark + grid doğrulama, taban ölçümleri)
                │
                ├─► A (format v2) ─► B (koridor + LRU) ─► grid DONDUR ─► E (gece ön-inşa)
                │
                └─► C (attachment) ─► D (fillet + waypoint kavşakları)
                        (C/D, A/B ile paralel yürüyebilir; ikisi de Paket 0 tabanına karşı ölçülür)
```

| Aşama bitince | Kullanıcı gözünden sonuç |
|---|---|
| 0 | Dönüş/dikey/boğaz kalitesi İLK KEZ ölçülüyor; taban kayıtlı |
| A+B | 300 km sınırı yok; RAM sabit; inşalı bölgede uzak hedef ~2-3 s |
| C+D | Dönüşler her üç köşe sınıfında fiziksel limitte; sığmayan köşe = dürüst hata |
| E | Türkiye'nin her yerine ilk istekte ~2-3 s; sıcakta <0.5 s |

**"1 sn altı" notu:** sıcak arama bugün 0.03–0.2 s; A+B+E sonrası uçtan uca 1-3 s
bandı beklenir (koridor IO'su baskın). Garantili <1 s ayrıca kaba-grid "otoyol"
katmanı ister (Paket F — kapsam dışı; A-E sonrası ölçüp karar).

## 9. Kapsam dışı / dokunulmayacaklar

- Frontend sözleşmesi (POST /plan → status → path-bytes → WS telemetri) değişmez.
- Güvenlik zinciri (statik LoS/γ + zone maskesi + raw-path gate + final validation) değişmez.
- SwarmEngine/telemetri/alarm katmanına (D'nin köşe-hız sinyali dışında) dokunulmaz.
- Enerji modelinin yavaşlamayı fiyatlaması: bilinçli sınırlama, gelecek maddesi (bkz. Paket D).
