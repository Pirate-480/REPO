# RouteCore 3B İHA Rota Planlayıcı — Sıfırdan Kurulum Promptu (v1)

> Bu belge bir **yapım talimatıdır**. Onu okuyan mühendis/AI, aşağıdaki sistemi Python'da
> **sıfırdan** kuracak. Eski kod tabanından kopya çekilmeyecek. Aşağıdaki güvenlik sözleşmesi ve
> "YASAKLAR" bölümü ihlal edilemez; bunlar önceki nesil sistemin (S1 yavaşlık, S2 smoothing/collision,
> S3 zigzag) çıkmazlarını tekrar üretmemek için konulmuştur.

---

## 0. Ne inşa ediyoruz

Bilinen start+goal için, DTED (1×1°) arazi verisi üzerine kurulmuş, arazi-güvenli, tırmanış açısı
(gamma) ve dönüş yarıçapı (bank) kısıtlı, **enerji-maliyetli** 3B rota üreten bir servis.

Çalışma modeli iki fazlı:

- **Offline ön işleme:** araç kısıtlarına göre düzenli bir 3B grid graph üretilir, her edge enerji
  maliyeti alır, statik olarak (LoS+gamma+clearance+ceiling) doğrulanır ve **CSR formatında SQLite**
  içinde saklanır (depolama kazancı için — bu format korunacak).
- **Online:** start+goal verildiğinde uygulama, ikisini de içeren bounding box'ı **cold-load** eder
  (ilgili tile'ları RAM'e alıp tek bir birleşik grid kurar), sonra **hot service** olarak o bölgede
  çok sayıda sorguya yeniden yükleme yapmadan cevap verir.

**Prototip hedefi: Türkiye ölçeği.** Global (kıtalararası) hedef mimariden düşürülmedi ama şimdi
inşa edilmiyor; bkz. §1 "Ölçek ve genişleme".

---

## 1. Ölçek ve genişleme (kritik tasarım kararı)

Tek-grid cold-load, ancak start→goal bounding box'ı RAM'e sığdığında çalışır. Türkiye ölçeğinde
sığar. Bu yüzden:

- **TileProvider** adında bir arayüz tanımla. Loader yalnızca bu arayüzü bilir:
  `get_tiles(bbox) -> merged CSR grid`.
- **Prototip implementasyonu:** önceden inşa edilmiş Türkiye CSR SQLite store'undan bbox tile'larını
  okur.
- **Gelecekteki global implementasyonu (şimdi yazma, sadece arayüzü uygun bırak):** lazy per-region
  build + DEM lazy-fetch; ayrıca bir **RAM bütçesi** parametresi — bbox çok büyükse (a) daha kaba
  spacing'de üretir veya (b) koridorla sınırlı yükleme yapar.

Bu ayrım sayesinde global geçiş **yeniden yazım değil, TileProvider değişimidir.**

Tek-grid tasarımın yapısal faydası (bunu koru): tüm görev **tek graph + tek terrain context**
üzerinde çözüldüğü için, eski sistemin macro-guide kaynaklı iki büyük derdi tanımı gereği yok:
bacak-sınırı zigzag'ı (S3) ve pencereler arası terrain-context sızması (S2). Bu iki sorunu
**yeniden getirecek hiçbir mekanizma eklenmeyecek** (bkz. YASAKLAR).

---

## 2. Mimari akış

```text
OFFLINE (ön işleme, saatlerce sürebilir, runtime bunu üretmez sadece okur)
  DTED / DEM (GeoTIFF, 1×1°)
    -> metrik projeksiyona reprojekte (pyproj); mesafeler metrik uzayda
    -> düzenli 3B grid: (x,y) yatay lattice × mutlak (MSL) irtifa katmanları
    -> node varlık filtresi: terrain+clearance ≤ irtifa ≤ ceiling
    -> edge üretimi (any-angle komşuluk) + statik doğrulama (LoS+gamma+clearance+ceiling)
    -> her edge'e enerji maliyeti (§5)
    -> CSR (Compressed Sparse Row) -> SQLite blob store, tile'lara bölünmüş

ONLINE (cold-load + hot service)
  start, goal (metrik ya da WGS84->metrik)
    -> bbox(start, goal) + margin
    -> TileProvider.get_tiles(bbox) -> RAM'de tek birleşik CSR array graph  [COLD LOAD]
    -> (servis bu bölgeyi sıcak tutar; sonraki sorgular reload etmez)       [HOT SERVICE]
    -> endpoint attachment: start/goal en yakın node'lara dinamik edge ile bağlanır
       (her dinamik edge LoS+gamma+zone doğrulanır)
    -> aktif no-fly zone maskesi uygulanır (yalnızca node/edge maskeler)
    -> any-angle A* / Theta*  (admissible enerji heuristic)
    -> RAW-PATH GATE: güvenli değilse NoSafeRawPathError (smoothing ile gizlenemez)
    -> çok-geçişli visibility shortcut (fixed-point'e kadar)
    -> KÖŞE-BAZLI fillet-arc smoothing (§10)
    -> FINAL VALIDATION (arc'ın kendisi örneklenerek)
    -> waypoint / parametrik rota export (segment tipi: line | arc)
```

---

## 3. Değişmez güvenlik invariantları (maliyet/estetikten ÖNCE gelir)

Hiçbir hız/kalite iyileştirmesi bunları ihlal edemez. Bir değişiklik ancak bunları yeniden
doğruluyorsa kabul edilir.

1. **Statik edge:** CSR store'daki her kalıcı edge, build anında LoS+gamma+clearance+ceiling
   açısından güvenlidir.
2. **Runtime stitch/endpoint:** RAM'de birleştirme sırasında veya endpoint attachment'ta üretilen
   her dinamik edge, aynı validator'dan (LoS+gamma+zone) geçmelidir. "Yakınlık" yeterli değildir.
3. **Raw-path gate:** A* sonucu smoothing'e girmeden önce nokta/segment/gamma/ceiling/zone açısından
   denetlenir. Güvenli değilse `NoSafeRawPathError` yükseltilir — smoothing bunu maskeleyemez.
4. **Final-path:** shortcut/fillet sonrası tüm rota **tekrar** doğrulanır. Fillet doğrulaması yayın
   **kirişini değil, yayın kendisini** örnekler.
5. **Zone:** aktif no-fly zone yalnızca ilgili node/edge'leri maskeler; grid seçimini, KD-tree
   sırasını, tile yüklemesini gizlice değiştirmez.
6. **Mission-state sızıntısı yok:** `ceiling`, terrain-context gibi göreve özgü değerler paylaşılan
   cache üzerinden bir görevden diğerine sızamaz.

---

## 4. Araç kısıtları ve parametreler (config, immutable)

Merkezi bir `PlannerConfig` (dataclass, immutable) tut. Sabit gömme; hepsi buradan gelsin.

- `max_gamma_deg` — max tırmanış/iniş açısı (ör. 20°).
- `max_bank_deg` — max yatış açısı.
- `ceiling_m` — max seyir irtifası (MSL). Varsayılan seyir buna yakın.
- `v_cruise_mps` — seyir hızı (enerji modelinde ve R_min'de kullanılır).
- Yatay emniyet tamponu = `vehicle_radius_m + horizontal_safety_distance_m +
  position_uncertainty_m + zone_extra_safety_margin_m` (+ varsa `formation_radius_m`).
- Dikey clearance = `vertical_clearance_m` (node varlık filtresinde terrain'in üstüne eklenir).
- **Minimum dönüş yarıçapı:** `R_min = v_cruise² / (g · tan(max_bank))`. Fillet bununla başlar.

---

## 5. Enerji maliyet modeli (her edge'in cost'u)

Sabit kanatlı güç modeli. Katsayıları araç için modüler bırak (ihaverse değerlerini buraya
plug'la); formül iskeleti şu:

Seviye (level) uçuş gücü:
```
P_level(v, ρ) = ½·ρ·v³·S·C_D0            (parasitic, drag ∝ ρv³)
              + 2·W² / (ρ·v·S·π·e·AR)     (induced, ∝ W²/(ρv))
```
- `ρ = ρ(h)` ISA yoğunluk modeli (irtifa arttıkça düşer). Bu, yüksek seyri **fizik olarak** ucuz
  yapar (parasitic ∝ ρ) — "tavana yakın uç" mantığını enerji modeli destekler.
- `W` ağırlık, `S` kanat alanı, `AR` en-boy oranı, `e` Oswald verimi, `C_D0` sıfır-lift sürükleme.

Tırmanma/inme (potansiyel enerji):
```
E_climb = max(0, W · Δh)                  (tırmanışta tam maliyet)
E_descent_credit = η · min(0, W · Δh),  η ∈ [0, ~0.3]   (inişte kısıtlı/opsiyonel kredi; asla >0 net üretim)
```

Edge maliyeti:
```
t_edge = L_3D / v_cruise
E_edge = P_level(v_cruise, ρ_avg) · t_edge + E_climb + E_descent_credit
cost(edge) = E_edge
```

**A* için admissible heuristic (zorunlu — optimallik için asla fazla tahmin etmesin):**
```
h(n, goal) = e_min_per_m · dist_straight(n, goal)
e_min_per_m = min_v ( P_level(v, ρ_best) / v )     (en ucuz enerji/metre, alt sınır)
```
`e_min_per_m` gerçek bir alt sınır olmalı (en verimli hız ve en uygun yoğunlukta enerji/metre).
Alternatif olarak min-güç hız formu `2√(c_induced · c_parasitic)` kullanılabilir; hangisi seçilirse
seçilsin **admissibility test'le doğrulanmalı** (heuristic hiçbir örnekte gerçek maliyeti aşmamalı).

---

## 6. Ön işleme / graph yapısı (düzenli 3B grid)

**Yatay:** metrik uzayda sabit `grid_spacing_m` aralıklı düzenli lattice. `grid_spacing_m` tek
"yoğunluk" parametresidir (ideal yoğunluğu buradan ayarla; resampling = spacing değişimi).

**Dikey (irtifa):** **mutlak (MSL) katmanlar** — `alt_layers_m` listesi (ör. tabandan `ceiling_m`'e
`alt_step_m` aralıkla). Bir (x,y) kolonunda katman ancak
`terrain(x,y) + vertical_clearance_m ≤ layer ≤ ceiling_m` ise node olur; aksi halde **doğmaz.**
Böylece dağlar grid'i kendisi buduyor, terrain-avoidance bedava geliyor ve seyir doğal olarak
üst katmanlarda yoğunlaşıyor. Katman sayısını küçük tut (ör. 4–8) — seyir tavana yakın olduğu için
alt katmanlara çoğunlukla sadece start/goal rampası ve tepe etrafında ihtiyaç var.

**Komşuluk (any-angle):** düz 6/26-komşuluk zigzag üretir. Bunun yerine ya (a) LoS-doğrulanmış
geniş komşuluk (16–24 yatay yön) ya da (b) aramada Theta*/lazy-Theta* parent-shortcutting kullan.
Amaç: **zigzag'ı kaynağında kesmek**, sonradan smoothing'e yıkmamak.

**Edge doğrulama (offline, statik):** her edge için
- 3B LoS: segment terrain+clearance yüzeyini kesmesin (örnekleme ≤ ~250 m; dik yerlerde daha sık).
- gamma: `|asin(Δh / L_3D)| ≤ max_gamma`.
- ceiling: iki uç da `≤ ceiling_m`.
Geçmeyen edge store'a yazılmaz.

**Depolama:** node/edge'ler CSR (indptr + indices + weights) olarak SQLite blob'larında, tile'lara
bölünmüş. Metadata bayrakları: `validated_static=true`, `csr_static_validated=true`. Bu bayraklar
yoksa store production'da güvenli sayılmaz.

---

## 7. Runtime: cold-load + hot service

- `bbox = envelope(start, goal)` + `load_margin_m`.
- `TileProvider.get_tiles(bbox)` → tile'ları tek CSR array graph'a **merge** et (NumPy dizileri;
  NetworkX değil — hot-path array tabanlı olacak).
- **Hot service:** yüklü bölgeyi bellekte tut; aynı bölgedeki sonraki sorgular reload etmez. Yeni
  sorgu bbox'ı yüklü bölgeyi aşarsa bölgeyi genişlet/yeniden yükle (basit tut: prototipte tek aktif
  bölge yeterli).
- **Endpoint attachment:** KDTree ile aday node'lar; start/goal her biri için birkaç dinamik edge;
  her dinamik edge LoS+gamma+zone doğrulanır (invariant 2). Yeterli bağlantı bulununca early-exit;
  hiç yoksa `NoPath`.

---

## 8. Arama

- Array tabanlı A* / Theta* (any-angle), §5'teki admissible enerji heuristic ile.
- **Raw-path gate** (invariant 3): sonucu smoothing'e vermeden nokta/segment/gamma/ceiling/zone
  denetle. Geçmezse `NoSafeRawPathError`.
- (Opsiyonel) sınırlı **lazy-repair**: sorunlu edge'i geçici bloke edip A*'ı en fazla 2–3 kez tekrar
  dene; hâlâ güvensizse `NoSafeRawPathError`. Bunu istismar etme — asıl güvenlik statik build'de.

---

## 9. No-fly zones (runtime, yalnızca maske)

- Zone geometrisi mission footprint ile inflate edilir → yüklü graph'ta ilgili node/edge'ler
  maskelenir → endpoint edge'leri **aynı** maskeyle kontrol edilir.
- add/remove **idempotent** olmalı (refcount) — zone eklenip çıkınca graph eski haline dönmeli.
- Zone değişimi **asla** yeniden ön işleme tetiklemez. Statik graph + runtime mask yeterli.
- **Contraction Hierarchies KULLANMA:** vanilla CH per-mission zone değişimiyle uyumsuzdur (önceki
  nesilde doğrulandı). Statik graph + mask bunu tümüyle atlatır.

---

## 10. Post-process ve smoothing (S2/S3'ün kalbi — en dikkatli bölüm)

Sıra:

1. **Çok-geçişli visibility shortcut:** ara waypoint'ler LoS+gamma güvenliyse silinir. **Tek greedy
   geçiş yeterli değildir** — geçişsiz visibility ilişkisi yüzünden fixed-point'e (değişiklik
   kalmayana) kadar ya da yeterli sayıda geçiş tekrar et. Zigzag'ın büyük kısmı burada temizlenir.

2. **Dikey geçiş düzeltme:** kalkış/iniş çevresindeki dik geçişleri gamma sınırına göre yatayda
   yay; gamma aşan kısa segmentlere kontrollü yanlama. Güvenli çözüm bulunamazsa segment
   **geçersiz bırakılmaz** — raw-gate/`NoSafeRawPathError` devreye girer (eski sistemin "geçersiz
   dik segmenti koru" davranışını ASLA geri getirme).

3. **KÖŞE-BAZLI fillet-arc smoothing** (bu tam olarak S2'nin çözümüdür):

```text
for corner in corners:
    r = R_min
    for attempt in range(6):
        arc = build_fillet(corner, r)
        # arc'ın KENDİSİNİ örnekle (kirişini değil): 3B collision + gamma + komşu-segment kontrolü
        if arc_is_safe(arc):
            accept arc  # SADECE BU KÖŞE için
            break
        r /= 2
        if r < 0.05 * R_min:
            keep this corner SHARP (yaysız)   # sadece bu köşe keskin kalır
            break
    # KRİTİK: bir köşenin başarısız olması, DİĞER köşelerdeki kabul edilmiş yayları SİLMEZ.
```

   - Yay güvenlik kontrolü **yayın kendisini** örnekler (dışa bombeleşen kısım terrain'i kesebilir);
     kirişi kontrol etmek collision'ı kaçırır — bu S2'nin "collision veriyor" kısmının kök nedenidir.
   - **YASAK:** tek köşe başarısız oldu diye bütün rotayı düz-segment (pruned) fallback'ine düşürmek.
     Bu, S2'nin "smoothing yapmıyor" kısmının kök nedenidir. Fallback köşe-bazlı olacak.

4. **Final validation** (invariant 4): tüm rota (yaylar dahil, arc örneklenerek) yeniden doğrulanır.

---

## 11. Çıktı şeması

Waypoint dizisi + segment tipi. Frontend'e uygun JSON:

```json
{
  "mission_id": "...",
  "state": "READY|FAILED",
  "route": [
    {"type": "line", "from": [x,y,z], "to": [x,y,z]},
    {"type": "arc",  "center": [x,y], "radius": r, "start_angle": a0, "end_angle": a1, "z": z},
    ...
  ],
  "total_length_m": 0.0,
  "total_energy": 0.0,
  "route_direct_ratio": 0.0,
  "error_details": null
}
```
Koordinatlar metrik; frontend'e verirken WGS84'e reprojekte et (pyproj).

---

## 12. YASAKLAR (S1/S2/S3'ü yeniden üretmemek için)

- **YASAK:** tek köşe fillet hatasında bacak-geneli / rota-geneli pruned fallback. (→ S2 "yapmıyor")
- **YASAK:** fillet yayını kirişiyle doğrulamak. Yayın kendisini örnekle. (→ S2 "collision")
- **YASAK:** mission-scoped değeri (ceiling, terrain-context) paylaşılan cache'e yazmak. (→ S2-a)
- **YASAK:** Contraction Hierarchies (per-mission zone ile uyumsuz). Statik graph + mask kullan.
- **YASAK:** smoothing'in güvensiz raw path'i maskelemesi. Raw-gate + `NoSafeRawPathError` şart.
- **YASAK:** tek-greedy-geçiş shortcut. Fixed-point'e kadar çok geçiş.
- **YASAK:** runtime'da yakınlık-tabanlı (LoS/gamma'sız) stitch/endpoint edge.
- **YASAK:** varsayılan yer-hugging seyir. Varsayılan seyir tavana yakın; alçalma yalnızca gerektiğinde.
- **YASAK:** rotayı bacaklara bölüp sonradan append etmek. Tek grid, tek arama. (→ S3 kök nedeni)

---

## 13. Kurulum sırası (test-first)

1. DEM projeksiyon + collision + LoS + gamma + ceiling + zone geometri katmanını **unit-testlerle**
   bitir. (Her şeyin temeli budur.)
2. Küçük tek-tile 3B grid üret; her edge'i statik LoS/gamma ile doğrula.
3. Node/edge'leri SQLite CSR formatında kaydet; array A*/Theta* yaz + admissibility testi.
4. Endpoint attachment'ı runtime dinamik edge doğrulaması ile ekle.
5. **Raw-path gate + final validation olmadan smoothing EKLEME.**
6. Fillet smoothing'i **baştan köşe-bazlı retry/fallback** ile kur (§10). Sonradan eklemeye çalışmak
   S2'yi yeniden üretir.
7. No-fly zone maskesini graph-içi ve endpoint edge'lerine **birlikte** uygula; add/remove idempotent
   testi.
8. Cold-load + hot service + TileProvider arayüzünü ekle (prototip: Türkiye CSR store).
9. Route-quality benchmark: önce güvenlik (0 ihlal), sonra estetik/maliyet.

---

## 14. Kabul kriterleri / benchmark

Her sorgu için ölç ve raporla: cold-load / endpoint-attach / A* / shortcut / fillet / final-validation
süreleri ayrı ayrı; expanded node sayısı; path cost; **route/direct ratio**; final safety sonucu.

Eşikler:
- **Safety violation = 0** (zorunlu, tavizsiz).
- `median(route/direct) ≤ 1.20`, `p90 ≤ 1.35`; `max > 1.50` ise worst-case manuel incelenir.
- Latency hedefi: hot service sıcakken tek sorgu **< 1 sn** (prototip Türkiye ölçeği). Cold-load bir
  kez ödenir, sonraki sorgulara yansımaz — bunu ayrı raporla.
- **Determinizm:** seed'li benchmark aynı sonucu tekrar üretmeli.

Minimum regresyon seti:
1. Statik validated CSR metadata kontrolü.
2. Bilinçli geçersiz raw path'in gate tarafından reddi.
3. Ardışık sorgularda state-leak olmadığı (ceiling + terrain-context).
4. Endpoint edge'in aktif zone'u kesince reddi.
5. Runtime dinamik edge'in LoS/gamma'sız eklenmediği.
6. **Fillet corner-isolation:** bir köşe kasıtlı bozulunca diğer yayların korunduğu.
7. Zone add/remove idempotent (refcount) testi.
8. Any-angle shortcut'ın çok-geçişte ratio'yu düşürdüğü testi.
```
