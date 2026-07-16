# RouteCore Hızlandırma Planı — "1 saniye altı" hedefi

> Tarih: 2026-07-16 · Durum: **ONAY BEKLİYOR**
> Bağlam: [PROGRESS.md](PROGRESS.md) · [YOL_HARITASI.md](YOL_HARITASI.md) (A–E tamamlandı)
> Güvenlik invariantları (§3) ve YASAKLAR (§12) hiçbir maddede gevşetilmez —
> validator/final validation arazi çözünürlüğü ve doğrulama zinciri DEĞİŞMEZ.

## 0. Sorunun kesin teşhisi (ölçülmüş + kod okuması)

Uçtan uca süreler (2026-07-16, v2 store, 840 karo ön-inşalı):

| Senaryo | Süre | Not |
|---|---|---|
| Kısa görev (35 km) | 3.7 sn | ilk istek |
| Uzun görev (İstanbul→İzmir ~340 km) | 21.1 sn | ilk istek |
| Uzun görev TEKRARI (start ~1 km kaymış) | 21.8 sn | **hiç hızlanmadı** |
| A* aramasının kendisi | 0.03–0.2 sn | benchmark, her rejimde |

**Neden tekrar bile yavaş?** [route_core/service.py#ensure_corridor](route_core/service.py#L96-L122):
yeniden kullanım şartı `tile_coords == self._corridor_tiles` — yani karo seti
**birebir aynı** olmalı. Start/goal 1 km kayınca set değişir ve ŞUNLARIN HEPSİ
sıfırdan koşar:

1. **CSR birleştirme** — koridor karolarından birleşik graf dikme (`get_tiles_for_corridor`):
   340 km koridorda ~30-40 karo, milyonlarca kenar; numpy concat + yeniden indeksleme.
2. **Arazi yükleme** — `terrain_fn(bbox)`: 340×150 km bbox için ~90 m çözünürlüklü
   mozaik = onlarca Copernicus GeoTIFF'in rasterio ile okunup birleştirilmesi.
   (Muhtemelen 21 sn'nin EN büyük kalemi — P0 ölçecek.)
3. **KDTree kurulumu** — `build_kdtree(graph)`: milyonlarca node üstünde cKDTree.
4. **Zone maskelerinin yeniden uygulanması** — küçük ama sıfırdan.

Kısa görevdeki 3.7 sn de aynı dört kalemin küçük bölge versiyonu.
**Sonuç:** yavaş olan yol bulma değil; sorgular arasında değişmeyen türetilmiş
yapıların her sorguda yeniden inşası. Strateji: **önbellekle, yeniden kullan, ısıt.**

## P0 — Enstrümantasyon (yarım gün; her şeyden önce)

Optimizasyona körlemesine girmemek için `plan()` meta'sına ve log satırına
faz kırılımı eklenir: `merge_s, terrain_s, kdtree_s, zones_s, attach_s, astar_s,
smooth_s, total_s` + karo sayısı + cache hit/miss.

- Üç referans senaryo (kısa / uzun ilk / uzun tekrar) bu kırılımla ölçülüp
  taban olarak `artifacts/speed_baseline_2026-07-16.json`'a yazılır.
- **Kabul:** üç senaryonun kırılımı JSON'da; hangi kalemin dominant olduğu kesinleşti.
- Sonraki paketlerin sırası bu ölçüme göre teyit edilir (aşağıdaki sıra,
  kod okumasına dayalı en olası sıradır; P0 aksini söylerse plan güncellenir).

## P1 — Üst-küme yeniden kullanımı (küçük değişiklik, en yüksek kazanç/emek oranı)

**Fikir:** Yüklü karo seti yeni koridorun **üst kümesiyse** hiçbir şey yeniden
kurulmaz. Grafın gereğinden geniş olması aramayı bozmaz (A* heuristic'i zaten
hedef-yönlü budar; benchmark'ta geniş bölge sıcak arama 0.03–0.2 sn).

**Tasarım (`ensure_corridor`):**
```
yeni_koridor ⊆ yüklü_karolar  →  no-op (bugün: birebir eşitlik isteniyor)
```
- Zone'lar mevcut grafta zaten maskeli; hiçbir yapı değişmez.
- Attach start/goal'u mevcut KDTree'yle bağlar — koridor dışı endpoint zaten
  bu dala giremez (üst-küme şartı sağlanmaz).

**Kabul:**
- [ ] Uzun görev tekrarı (start/goal ±5 km oynamış): ≤ 0.5 sn.
- [ ] Adversaryal + eski benchmark rotaları değişmedi (üst-küme grafta A* aynı
  sonucu bulur — maliyet eşitliği testi).
- **Tahmin:** ~2 saat.

## P2 — Arazi (TerrainGrid) önbelleği

**Fikir:** DEM mozaiği de türetilmiş yapıdır; karo-hizalı parçalar halinde
LRU'da tut (`terrain_fn` önüne cache katmanı), bbox isteğini parçalardan birleştir.

**Tasarım:**
- 50 km'lik karo ızgarasına hizalı TerrainGrid parçaları; `terrain_cache`
  (RAM bütçeli, kilitli — SQLite/LRU derslerinden: kendi RLock'u).
- Bbox gelince eksik parçalar diskten yüklenir, mevcutlar kopyasız dikilir
  (tek `np.block`/önceden ayrılmış dizi). Çözünürlük 90 m AYNEN kalır —
  güvenlik doğrulaması değişmez, sadece IO tekrarı kalkar.
- **Kabul:**
- [ ] Uzun ilk istekte `terrain_s` ≥ %70 azalır (P0 tabanına göre).
- [ ] Validator örneklemeleri bit-eşdeğer (rastgele 10k noktada eski/yeni fark = 0).
- **Tahmin:** ~0.5–1 gün.

## P3 — Artımlı graf büyütme + KDTree stratejisi

**Fikir:** Koridor yüklü setin üst kümesi DEĞİLSE (kısmen taşıyor), sıfırdan
kurmak yerine **sadece yeni karolar** birleşik grafa eklenir.

**Tasarım:**
- `GridGraph`'a append-dostu kurulum: node dizileri ve CSR blokları karo
  sırasına göre bitişik tutulur; yeni karo = dizilerin sonuna blok ekleme +
  yalnız SINIR kenarlarının (komşu-karo delta'lı hedefler) yeniden bağlanması.
  Cross-tile bütünlük testi (Paket A/B'dekiler) bu yolu da kapsar.
- **KDTree:** cKDTree artımlı büyütülemez. İki seçenek, P0 ölçümüne göre:
  (a) `kdtree_s` küçükse: sadece yeniden kur (C hızında, muhtemelen < 1-2 sn);
  (b) büyükse: **karo-başına KDTree** — attach sorgusu endpoint'in ±1 karo
  komşuluğundaki ağaçlara k-sorgu atıp adayları birleştirir (attach zaten
  k-aday mantıklı; sonuç birebir aynı, kurulum maliyeti karo başına bir kez).
- Zone maskeleri yalnız YENİ node/kenarlara uygulanır (refcount mantığı korunur).
- Büyüyen birleşik graf için RAM tavanı: bütçe aşılınca koridordan en uzak
  karolar düşürülür ve graf o setle yeniden dikilir (nadir yol; loglanır).
- **Kabul:**
- [ ] "Uzun görev, koridoru %50 örtüşen ikinci uzun görev" senaryosunda ikinci
  görev ≤ ilk görevin %40'ı.
- [ ] Cross-tile bütünlük + adversaryal rotalar birebir.
- **Tahmin:** ~1–1.5 gün (KDTree (b) dalı seçilirse +0.5 gün).

## P4 — Açılışta bölge ısıtma (demo kritik yolu)

**Fikir:** Backend başlarken filo üssü çevresini (vars. Marmara, `ROUTE_CORE_WARM_BBOX`
env ile ayarlanabilir) arka plan thread'inde yükleyip P1-P3 önbelleklerine koyar.

**Tasarım:**
- FastAPI startup event → daemon thread → `ensure_corridor`/bölge yükleme;
  `planning_lock` ALINMAZ (servis hazır olana kadar ilk görev zaten kilitle
  serileşir; ısıtma bittiyse ilk görev sıcak başlar).
- `/health` çıktısına `warm: {state, tiles, seconds}` eklenir — demoda
  "sistem hazır" göstergesi olarak da kullanılabilir.
- **Kabul:**
- [ ] Backend açılışından ~30 sn sonra, ısıtılan bölgedeki İLK görev ≤ 0.5 sn.
- **Tahmin:** ~2-3 saat.

## P5 — UI niyet ön-yüklemesi (prefetch)

**Fikir:** Kullanıcı uçak seçtiği anda frontend `POST /plan/prefetch {start}`
atar; kullanıcı hedef tıklayana kadarki 2-3 sn'de start çevresi ısınır.
Isıtılmış bölge dışına ilk uzak görevde algılanan süreyi düşürür.

**Tasarım:**
- Backend: kuyruklu, tekilleştirilmiş (aynı bölgeye üst üste prefetch no-op),
  `planning_lock`'tan BAĞIMSIZ ayrı hafif kilit; asıl planlamayla yarışırsa
  planlama önceliklidir (prefetch iptal edilebilir).
- Frontend: `useLeftClickTool`/selection değişiminde tek satırlık fire-and-forget
  fetch (frontend sözleşmesine EK, mevcut akışları değiştirmez).
- **Kabul:**
- [ ] Seçim→hedef tıklama arası ≥ 3 sn olan uzak görevde toplam süre ~yarıya iner.
- **Tahmin:** ~0.5 gün.

## P6 — (Koşullu) Kaba-grid "otoyol" katmanı

P1–P5 sonrası ölçüm hâlâ "soğuk uzak ilk istek > hedef" diyorsa: 2-2.5 km
aralıklı ikinci bir global katman + uçlarda ince grid'e iniş. **Bu planda
kapsam dışı** — ayrı tasarım dokümanı ister (arama iki katman arasında geçiş,
güvenlik doğrulaması ince grid'de kalır). Tahmin: ~1 hafta. Karar noktası:
P1–P5 kabul ölçümleri.

## Sıra, bağımlılık, beklenen sonuç

```
P0 (ölçüm) ─► P1 (üst-küme) ─► P2 (arazi cache) ─► P3 (artımlı graf) ─► P4 (ısıtma) ─► P5 (prefetch)
                                                                            │
                                          P6 karar noktası ◄── ölçüm ───────┘
```
P1 ve P4 demo-kritik ikili: ikisi bitince mentör senaryosu (aynı bölgede art
arda görevler) **ilk görev dahil <0.5 sn** olur.

| Aşama | Kısa görev | Uzun İLK istek | Uzun tekrar/yakın |
|---|---|---|---|
| Bugün | 3.7 sn | 21 sn | 21 sn |
| P1 sonrası | 3.7 sn (ilk) / **<0.5 sn** | 21 sn | **<0.5 sn** |
| +P2 | ~1.5-2 sn | ~8-12 sn | <0.5 sn |
| +P3 | ~1.5-2 sn | ~5-8 sn (örtüşmeli: ~2-3 sn) | <0.5 sn |
| +P4 (ısıtılmış bölgede) | **<0.5 sn** | — | <0.5 sn |
| +P5 | <0.5 sn | algılanan ~yarı | <0.5 sn |

(Sayılar P0 tabanına göre revize edilir; tablo kod okumasına dayalı beklentidir.)

## Riskler ve korkuluklar

- **Doğruluk:** her paketin kabulünde adversaryal + eski benchmark rota
  eşitliği var; cross-tile bütünlük testi P1/P3 yollarını kapsar. Üst-küme
  grafta A* sonucu değişmez (heuristic tutarlılığı) — yine de test edilir, varsayılmaz.
- **RAM:** birleşik graf + arazi + KDTree önbellekleri TEK toplam bütçeye
  bağlanır (`ROUTE_CORE_RAM_BUDGET`, vars. ~3 GB); aşımda en uzak/LRU düşürme. /health'te raporlanır.
- **Eşzamanlılık:** yeni her paylaşılan yapı kendi kilidiyle doğar (SQLite
  thread ve LRU dersleri); prefetch planlamayla asla kilit yarışına girmez.
- **Ölçüm dürüstlüğü:** her paket bitişinde üç referans senaryo P0 kırılımıyla
  yeniden koşulur ve PROGRESS.md'ye tablo olarak işlenir — "hızlandı" iddiası
  sayısız bırakılmaz.

## Kapsam dışı

- Frontend sözleşmesi değişmez (P5 yalnız EK endpoint + tek fetch).
- Arazi çözünürlüğü / doğrulama zinciri / grid parametreleri değişmez
  (grid dondurma kararı geçerli — store yeniden inşası YOK).
- SwarmEngine/telemetri katmanı değişmez.
