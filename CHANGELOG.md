# Changelog

Bu proje, İHA (İnsansız Hava Aracı) sürülerini haritada görüntüleyip
yöneten bir Yer Kontrol İstasyonu (GCS) prototipidir. Üç ana parçadan
oluşur: **frontend** (`src/`, React + Cesium — harita, uçak ikonları,
komut paneli), **backend/kinematik** (`kinematik/main.py` — FastAPI, gerçek
zamanlı uçuş fiziği simülasyonu ve mission API'si) ve **planning**
(`planning/` — arazi/rota planlama motoru, terrain-aware yol bulma).
Frontend, backend'e HTTP (`POST /plan` ile görev planlar) ve WebSocket
(`/ws/telemetry/{mission_id}` ile canlı uçak konumlarını MAVLink v2
formatında alır) üzerinden bağlanır.

Bu dosya, projede yapılan HER değişikliği, konuşma geçmişine veya önceki
bir bağlama ihtiyaç duymadan (yani bu dosyayı ilk kez okuyan biri de
anlayabilecek şekilde) kaydeder. En yeni giriş en üstte.

---

## 2026-07-16 — Merge sonrası harita sayfası hiç yüklenmiyordu: `MapWindow.jsx`'te iki ayrı eksik referans

### Bulgu

`cdd9a11` ("Merge origin/proto-1.0.0 (ALTITUDE WORKS + UI/UX line) into
proto-1.1.0") merge'ünden sonra uygulama `<MapWindow>` içinde art arda iki
farklı `ReferenceError` ile çöküyordu — konflikt işaretçisi (`<<<<<<<`)
YOKTU, yani git otomatik (temiz) birleştirmişti ama iki taraf semantik
olarak birbiriyle uyumsuzdu:

1. `ReferenceError: AIRCRAFT_COUNT_OPTIONS is not defined`
   (`MapWindow.jsx:628`). "ALTITUDE WORKS" tarafı (`5ec5c08`) uçak-sayısı
   seçiciyi tamamen kaldırıp `useTelemetrySocket`'e geçmiş ve bu arada
   `AIRCRAFT_COUNT_OPTIONS` sabitini silmişti; ama merge, DİĞER tarafın
   (`useHybridEngine` + `aircraftCount` state'i tutan proto-1.0.0 hattı)
   `SidePanel`'e hâlâ `aircraftCountOptions={AIRCRAFT_COUNT_OPTIONS}` geçen
   kodunu korudu — sabit tanımsız kaldı.
2. `ReferenceError: onTargetGoToClickRef is not defined`
   (`MapWindow.jsx:812`, ilk düzeltmeden sonra ortaya çıktı). `<MapLasso>`
   çağrısında eski bir prop (`onTargetGoToClickRef`) hâlâ geçiliyordu —
   ama `MapLasso.jsx`/`useLeftClickTool.js` bu deseni çoktan hedef-hover
   tabanlı bir modele (`onTargetHoverRef`) refactor etmişti ve o prop'u hiç
   kabul etmiyordu. Aynı `<MapLasso>` çağrısında bu sefer TERSİ eksikti:
   gerçekte kullanılan `onTargetHoverRef` hiç geçilmiyordu — bu da
   `usePointerActions.js:172`'de `onTargetHoverRef.current(...)` çağrısında
   ikinci bir `TypeError: Cannot read properties of undefined (reading
   'current')` üretiyordu (React'in unmount/cleanup zincirlemesi yüzünden
   konsolda "scene"/"current" hataları art arda görünüyordu — kök neden bu
   ikisiydi, `UnitDetailsPanel`/`aircraftIds` vakasındaki gibi zincirleme
   bir sonuçtu).

### Ne değişti?

- `src/components/MapWindow.jsx`: `const AIRCRAFT_COUNT_OPTIONS = [25, 50,
  100, 150, 200, 250, 300, 500];` dosya başına (`isMarker`'ın hemen
  altına) geri eklendi.
- `<MapLasso>` çağrısındaki geçersiz `onTargetGoToClickRef={onTargetGoToClickRef}`
  satırı kaldırıldı, yerine gerçekten kullanılan `onTargetHoverRef={onTargetHoverRef}`
  eklendi.
- Ayrıca aynı merge'den kalma iki küçük ek düzeltme: `useOrbitTool`'a artık
  var olmayan `routeNotice.show` yerine `mapNotice.show` geçiliyordu (satır
  ~219); `useMapInteractions`'ın döndürdüğü `mouseCoord`/`mouseElevation`
  MapWindow'da hiç destructure edilmiyordu — HUD'daki CURSOR/GROUND
  okumaları ve `OrbitDrawLayer`'ın önizleme noktası bu ikisi olmadan
  çalışmıyordu, MapWindow'un `useMapInteractions()` çağrısına eklendi.

### Nasıl doğrulandı?

Playwright ile (`_verify_merge.mjs`, tek seferlik doğrulama scripti —
repoya commit edilmedi) `http://localhost:5173` açılıp konsol/page error'ları
toplandı: düzeltmeden önce yukarıdaki iki `ReferenceError` + zincirleme
`TypeError`'lar görülüyordu, düzeltmeden sonra **0 konsol hatası, 0 page
error** — harita/filo (Fleet: 25) normal render oluyor, "Select" aracı
tıklanabiliyor. `npx vitest run` — 160/160 yeşil (mevcut suite bu dosyaları
zaten kapsıyordu, regresyon yok). `npx vite build` temiz.

---

## [Reference note, added 2026-07-14] How the globe's western hemisphere was fixed (torn/warped mesh when zoomed out)

_Added as a lookup note per user request ("haritanın batısını nasıl geri getirmiştik onu da yazar mısın") — this describes a fix from earlier project history, not new work from this conversation._

**Symptom:** zooming the Cesium globe far enough out (so the camera needed
the level-0 terrain tile on the opposite side of the world from Turkey)
produced a torn/stretched mesh — a warped "comet-tail" shape instead of a
normal sphere.

**Root cause — file: `scripts/generate_turkey_terrain.py`.** This script
generates the real quantized-mesh DEM terrain tiles from Turkey elevation
data. At zoom level 0, Cesium's terrain quadtree scheme has exactly two
sibling tiles, `x=0` (western hemisphere) and `x=1` (eastern hemisphere,
where Turkey falls). The script hardcoded level 0 to only ever write
`x=1`:
```python
if z == 0:
    min_x = max_x = 1
    min_y = max_y = 0
```
There is no real DEM source for the Americas/western hemisphere in this
repo, so `x=0` was simply never written, at any zoom level. Cesium's
quadtree traversal expects both level-0 siblings to exist; with one
missing entirely, the LOD system breaks down once the camera needs that
tile — hence the torn mesh.

**Fix — file: `scripts/generate_western_hemisphere_placeholder.py`
(new script).** Rather than sourcing real elevation data for a region
this Turkey-focused app has no operational need for, it generates FLAT
(zero-elevation) placeholder quantized-mesh tiles for the `x=0` side:
- `build_flat_mesh_for_tile(tile_bounds)` builds a flat `GRID_SIZE=33`
  grid (same resolution convention as `generate_turkey_terrain.py`) with
  every height sample set to `0.0` — the same "no source raster → 0.0"
  convention `generate_turkey_terrain.py` already used for any query
  point outside its coverage.
- Only shallow zoom levels are generated (`MIN_Z=0` to `MAX_Z=4`) — there
  is no real detail to render for that side of the globe and no
  operational need to go deeper, this only exists so panning/zooming
  near that side renders a plain flat surface instead of an artifact.
- `main()` is resumable (skips any tile file already on disk) and
  updates `public/assets/terrain/layer.json`'s `available` array to
  include the newly-written `x=0` tile ranges alongside the existing
  `x=1` (Turkey) ranges, without touching or regenerating anything under
  `x=1`.

Net effect: the globe now has a complete (if visually blank/flat on the
far side) level-0..4 terrain quadtree in both hemispheres, so zooming out
renders a normal sphere instead of a warped mesh.

---

## 2026-07-14 — Paket İzleyici'ye paket boyutu (bayt) eklendi

Kullanıcı, "Paket İzleyici" bölümünde (bkz. aşağısı, "Backend'in
`/debug/missions` sayfasına 'Paket İzleyici' bölümü eklendi") her paketin
WS üzerinden GERÇEKTEN kaç bayt olarak gönderildiğinin de görünmesini
istedi.

### Ne değişti?

- `kinematik/main.py`'deki `@app.websocket("/ws/telemetry/{mission_id}")`
  handler'ı artık `encode_swarm_mavlink_batch(swarm)`'ın sonucunu önce
  bir değişkene (`batch`) alıyor, WS'e onu gönderiyor, SONRA
  `capture_swarm_packet_snapshot(mission_id, swarm, len(batch))` çağrısına
  bu GERÇEK bayt uzunluğunu iletiyor — paket boyutu MAVLink baytlarını
  tekrar kodlamadan (`encode_swarm_mavlink_batch`'i ikinci kez çağırmadan),
  zaten WS'e giden AYNI buffer'dan okunuyor.
- `capture_swarm_packet_snapshot(mission_id, swarm, packet_bytes=None)`
  artık bu değeri her paket kaydına (`log.append({"t":..., "bytes":...,
  "aircraft":...})`) ekliyor. `GET /debug/missions/{mission_id}/packets`
  endpoint'i bu alanı olduğu gibi döndürür.
- `/debug/missions` sayfasının Paket İzleyici JS'i (`pvRenderCurrent`),
  mevcut mission listesinin (`request_bytes`/`route_packet_bytes`) zaten
  kullandığı AYNI `formatBytes()` yardımcısıyla paket sayacının yanına
  `· 393 B` gibi bir etiket ekliyor.

### Nasıl doğrulandı?

`python -m py_compile main.py` temiz. Backend `netstat`/`taskkill`
deseniyle yeniden başlatıldı. Gerçek bir mission dispatch edilip WS ile
10 çerçeve alındıktan sonra `GET /debug/missions/{id}/packets` çıktısında
her paket kaydında GERÇEK bir `"bytes":393` alanı olduğu curl ile
doğrulandı; servis edilen `/debug/missions` HTML'inde `sizeLabel`/
`formatBytes(pkt.bytes)` satırlarının gerçekten yer aldığı grep ile teyit
edildi.

---

## 2026-07-14 — Bir uçak seçilince tüm harita çöküyordu: "Assigned Mission" bölümü `mission.aircraftIds`'in artık var olmadığını bilmiyordu

### Bulgu

Kullanıcı, haritada herhangi bir uçağı seçince "GCS encountered an unexpected error / Cannot read properties of undefined (reading 'scene')" hatasıyla tüm arayüzün çöktüğünü bildirdi. Tarayıcı konsolundaki TAM hata yığınını inceleyince asıl kök nedenin "scene" hatası OLMADIĞI ortaya çıktı — bu sadece bir ZİNCİRLEME SONUÇTU:

1. Gerçek/ilk hata `UnitDetailsPanel.jsx:79`'daydı: `AircraftCard` içinde
   `missions.find(m => m.status === "ACTIVE" && m.aircraftIds.includes(ac.id))`
   çağrılıyordu, ama `m.aircraftIds` **hiçbir zaman var olmayan bir alandı**
   — `TypeError: Cannot read properties of undefined (reading 'includes')`.
2. Bu render sırasında (bir uçak seçilip "Assigned Mission" bölümü
   render edilmeye çalışıldığında) atılan istisna React'in
   `ErrorBoundary`'sine ulaştı, boundary TÜM `MapWindow` alt ağacını
   (Cesium `viewer`'ı besleyen her katman dahil) SÖKTÜ.
3. React bu sökme sırasında her katmanın `useEffect` temizleme
   (cleanup) fonksiyonunu çalıştırdı — ama `viewer` nesnesi o ara zaten
   `destroy()` edilmiş durumdaydı, bu yüzden `viewer.scene`/
   `viewer.entities`'e erişen HER cleanup (`AircraftLayer.jsx:213`,
   `CesiumLabelOverlay.jsx:40`, `MissionRouteLayer.jsx:94`,
   `SwarmCentroidLayer.jsx:25`, `useCameraTiltControl.js:70` vb.) AYRI
   AYRI "Cannot read properties of undefined (reading 'scene'/'entities')"
   fırlattı — ekranda görünen onlarca "scene" hatası aslında TEK bir kök
   nedenin (adım 1) yan etkisiydi.

`m.aircraftIds`'in neden var olmadığı: bu oturumun önceki bir adımında
(bkz. yukarısı, "Fuel simülasyonu, risk skoru... backend'de hesaplanıyor")
`useHybridEngine.js`'teki mission özeti nesnesi SIM-sonrası yeniden
yazılırken sadece `aircraftCount` (sayı) alanı eklenmişti — `aircraftIds`
(gerçek id listesi) hiç taşınmamıştı, ama `UnitDetailsPanel.jsx` HÂLÂ eski
şekli (`aircraftIds` dizisi) bekliyordu. Bu uyumsuzluk, bir mission
ACTIVE durumuna geçip ilk kez `.find()` gerçek bir eşleşmeye
ulaşabildiği anda (yani pratikte İLK backend mission'ı dispatch edilip
uçan bir uçak seçildiğinde) ortaya çıkıyordu.

### Ne değişti?

`src/hooks/useHybridEngine.js`'teki mission özeti nesnesine (alarm/
telemetry-extra poll effect'i içinde, `missionSummaries` map'i) gerçek
`aircraftIds: [...meta.dispatchedIdSet]` alanı eklendi — `aircraftCount`
(sayı) alanı DA korundu, ikisi birbirini DIŞLAMIYOR (biri "kaç tane",
diğeri "hangi id'ler"). `UnitDetailsPanel.jsx`'e hiçbir değişiklik
GEREKMEDİ — zaten doğru alanı okuyordu, eksik olan onu üreten taraftı.

### Nasıl doğrulandı?

`src/hooks/useHybridEngine.test.js`'teki ilgili teste (satır ~445)
`expect(missions[0].aircraftIds).toEqual([targetId])` doğrulaması
eklendi. `npx vitest run` — 16/16 (bu dosya) ve 149/149 (TÜM suite) yeşil.

---

## 2026-07-14 — Backend'in `/debug/missions` sayfasına "Paket İzleyici" (Prev/Next) bölümü eklendi

### Bu değişiklikten önce durum neydi?

Bir mission uçarken WebSocket (`/ws/telemetry/{mission_id}`) üzerinden
GERÇEKTEN gönderilen MAVLink paketlerinin içeriğini tek tek incelemenin
tek yolu, frontend tarafında `useHybridEngine.js`'in dosya başı yorumunda
belgelenen `window.__downloadMissionDebugLog()` fonksiyonuyla TÜM debug
logunu bir JSON dosyası olarak indirip elle açmaktı — canlı, adım adım
("şu an tam olarak hangi paket gitti, hangi alanları içeriyordu")
inceleme imkanı yoktu. Kullanıcı, "simülasyonda gelen paket içeriklerini
tek tek izleyebileceğimiz farklı bir UI" istedi ve şu üç tercihi
belirtti: (1) backend'in zaten var olan `/debug/missions` sayfasına EK
bir bölüm olarak eklenmesi (yeni, ayrı bir sayfa değil), (2) İleri/Geri
(Prev/Next) düğmeleriyle adım adım gezinme (otomatik oynatma değil), (3)
hem HAM MAVLink alanlarının (konum, hız bileşenleri, pil/yakıt yüzdesi)
HEM DE bunlardan türetilen "wire row" (frontend'in
`mavlinkMessagesToWireRows`'unun ürettiğiyle AYNI 9 alanlı dizi:
`[aircraftId, formation, lat, lon, alt, hdg, speed_kmh, fuel%, battery%]`)
gösterilmesi.

### Ne değişti?

**`kinematik/main.py`:**

- Yeni bir modül-seviyesi durum: `MISSION_PACKET_LOG_MAX = 2000` (50Hz'de
  ~40 saniyelik geçmiş) ve `mission_packet_log: dict[str, deque]` — her
  mission_id için `deque(maxlen=2000)` (en eski kayıt otomatik atılır,
  sınırsız büyümez). Bu SADECE teşhis amaçlı bir bellek-içi tampon, hiçbir
  uçuş/telemetri/mission mantığını etkilemez, disk'e yazılmaz, backend
  yeniden başlatılınca sıfırlanır.
- Yeni fonksiyon `capture_swarm_packet_snapshot(mission_id, swarm)`: her
  İHA için `encode_swarm_mavlink_batch`'in AYNI TICK'TE gönderdiği ile
  matematiksel olarak aynı değerleri (MAVLink baytlarını tekrar ÇÖZMEDEN,
  swarm nesnesinden doğrudan) yeniden hesaplayıp hem "ham" alanlar
  (`lat, lon, alt_m, hdg_deg, vx_ms, vy_ms, battery_remaining_pct,
  fuel_remaining_pct`) hem "wireRow" olarak `mission_packet_log`'a ekler.
  `@app.websocket("/ws/telemetry/{mission_id}")` handler'ının `while True`
  döngüsüne, mevcut `encode_swarm_mavlink_batch(swarm)` çağrısının hemen
  ardından bu fonksiyonun çağrısı eklendi — yani gerçekten WS'e giden HER
  paket artık aynı zamanda bu tampona da yakalanıyor.
- Yeni endpoint `GET /debug/missions/{mission_id}/packets`: o mission için
  yakalanmış tüm paketleri (`{"mission_id", "packets": [...]}` şeklinde,
  paket yoksa boş liste) JSON olarak döndürür.
- `/debug/missions` sayfasının HTML/CSS/JS'ine yeni bir "Paket İzleyici"
  bölümü eklendi (mevcut, otomatik yenilenen mission listesinin ÜSTÜNDE,
  ayrı ve bağımsız bir kutu): bir mission seçme `<select>` (mevcut
  `refresh()` döngüsü artık aynı zamanda bu listeyi de günceller), bir
  "Yükle" düğmesi (yeni endpoint'i çağırıp paketleri belleğe alır, en
  yeni paketten başlar), ve Geri/İleri düğmeleri + bir sayaç (`Paket X /
  Y — saat:dakika:saniye`) ile paketler arasında adım adım gezinme. Her
  paket için, gemideki HER İHA ayrı bir kart olarak gösterilir; kartta
  iki sütun halinde ham alanlar ve wireRow JSON olarak yan yana basılır.

### Nasıl doğrulandı?

`python -m py_compile main.py` temiz geçti. Backend gerçek `venv`
(`kinematik/venv/Scripts/python.exe`) ile yeniden başlatıldı (Windows'ta
git-bash'in gördüğü PID'in gerçek dinleyen soketin PID'iyle
eşleşmediği bilinen bir durum olduğundan `netstat -ano | grep :8000 |
grep LISTENING` ile GERÇEK PID bulunup `taskkill //PID <id> //F //T` ile
temiz kapatıldı, sonra yeniden başlatıldı). Gerçek bir mission
(`POST /plan`, İstanbul yakınlarında geçerli DEM kapsamındaki
koordinatlarla) dispatch edilip `READY` durumuna geldiği doğrulandı,
ardından projenin kendi `ws` paketiyle gerçek bir Node script'i üzerinden
`/ws/telemetry/{mission_id}`'e bağlanılıp 20 çerçeve alındı. Bu sırada
`GET /debug/missions/{mission_id}/packets` çağrıldığında paketlerin GERÇEK
konum/pil/yakıt değerleriyle (ör. `battery_remaining_pct: 100.0`,
`wireRow: [1,"V",40.9769,28.8136,100.0,90.0,0.0,100.0,100.0]`) dolu
geldiği curl ile doğrulandı. `curl /debug/missions` çıktısında yeni
`pv-mission`/`pv-load`/`pv-prev`/`pv-next`/`pv-body` DOM elemanlarının ve
"Paket İzleyici" başlığının sayfada gerçekten yer aldığı grep ile teyit
edildi.

### Neden frontend'e değil backend'e eklendi?

Kullanıcı açıkça backend'in mevcut `/debug/missions` sayfasını istedi —
bu sayfa zaten "SADECE teşhis amaçlı, hiçbir planlama/uçuş mantığını
etkilemez" ilkesiyle çalışan, frontend'den bağımsız, bağımlılıksız
(offline SVG çizimi dahil) bir araç; paket izleme özelliği de aynı
felsefeye uyacak şekilde oraya eklendi, ayrı bir frontend rotası/sayfası
AÇILMADI.

---

## 2026-07-14 — Fuel simülasyonu, risk skoru, battery/fuel ETA'sı ve mission ilerlemesi ARTIK TAMAMEN backend'de hesaplanıyor

### Bu değişiklikten önce durum neydi?

Bir önceki değişiklikte backend'e GERÇEK bir pil (battery) verisi eklenmişti
(bkz. yukarısı, "Backend artık GERÇEK pil bilgisi gönderiyor"). Kullanıcı
bunun ardından, projede "genel bir ölü kod / artık çalışmayan fonksiyon"
taraması istedi ve bu tarama SIM motorunun (aylar önce kaldırılan, tamamen
istemci-tarafı sahte fizik motoru) kalıntısı olan DÖRT şeyi buldu:

1. Sağ paneldeki "Missions" listesi (ilerleme yüzdesi + ETA) hiçbir zaman
   dolmuyordu — onu besleyen `missionsRef` SIM kaldırılırken bilinçli olarak
   kalıcı boş bırakılmıştı, gerçek backend mission'larının ilerleme
   verisiyle hiç yeniden bağlanmamıştı.
2. `UnitDetailsPanel.jsx`'teki "Battery Life Left" (RTB eşiğine kalan
   dakika) tahmini, silinmiş SIM'in `TICK_MS`/`BATTERY_DRAIN_PER_TICK`
   sabitlerini kullanıyordu — bu sabitler, backend'in GERÇEK pil azalma
   hızından (saniyede %0.01) yaklaşık **12 KAT DAHA HIZLI** bir varsayılan
   hıza (saniyede %0.12) dayanıyordu. Yani gösterilen tahmin, gerçekte
   olduğundan ~12 kat daha kötümser/kısaydı.
3. Aynı panelin "Range" (menzil) göstergesi de AYNI yanlış sabitleri
   kullanıyordu — ÜSTELİK backend "fuel" (yakıt) diye ayrı bir kaynak HİÇ
   göndermiyordu, yani `ac.fuel` canlı bir uçak için SONSUZA DEK sabit
   %100'dü — "Range" göstergesi uçak ne kadar uçarsa uçsun HİÇ değişmiyordu.
4. Canlı (backend'e bağlı) uçakların "Risk Score" göstergesi HER ZAMAN
   `0 - "None"` gösteriyordu, çünkü onu besleyecek `riskScore` verisi
   backend'den hiç gelmiyordu (wire-row'daki ilgili alan hep boştu).

Kullanıcıya her biri için "backend'e gerçek bir hesap ekle" mi yoksa
"özelliği kaldır" mı diye soruldu — kullanıcı DÖRDÜ İÇİN DE "backend gerçek
veri hesaplayıp göndersin, frontend'de HİÇBİR ŞEY ÜRETİLMESİN" dedi (fuel
için de: "backend'e gerçek bir fuel simülasyonu ekle").

### Ne yapıldı? (Backend — `kinematik/main.py`)

- **Gerçek fuel simülasyonu**: `CoordinatedUAVEngine`'e battery'den TAMAMEN
  BAĞIMSIZ, ama AYNI gerçek hızda (`BATTERY_DRAIN_PER_SECOND = 0.01`, yani
  saniyede %1 — canlı testte doğrulanan GERÇEK backend hızı, artık isimli
  bir sabit) azalan `self.fuel = 100.0` alanı eklendi; hem liderin
  (`update()`) hem takipçilerin (`_fly_towards()`) HER hareket adımında
  battery ile birlikte azaltılıyor.
- **`encode_swarm_mavlink_batch()`**: artık her uçak için üçüncü bir MAVLink
  mesajı da gönderiyor — standart `BATTERY_STATUS` mesajı, `battery_remaining`
  alanında (burada "yakıt tankı" anlamında) `uav.fuel`'i taşıyor. (Bir
  önceki değişiklikte eklenen `SYS_STATUS`/battery mesajına ek olarak.)
- **`compute_risk_score(battery, fuel)`**: yeni bir modül-seviyesi fonksiyon
  — silinmiş SIM'in `computeFuelBatteryRisk`'iyle BİREBİR AYNI formül
  (hangisi eşiğe daha yakınsa o belirleyici), ama artık backend'in GERÇEK
  battery/fuel değerleriyle çalışıyor.
- **`SwarmEngine.get_derived_metrics()`**: yeni bir metod — her uçak için
  `riskScore`, `batteryMinutesRemaining` (RTB eşiğine kaç dakika kaldığını
  backend'in KENDİ gerçek azalma hızını bilerek hesaplar) ve `fuelRangeKm`
  (mevcut hızda kaç km daha gidilebileceği) döner; AYRICA mission (sürünün
  TAMAMI) için `progress` (liderin planlanan rota üzerindeki GERÇEK
  ilerleme yüzdesi) ve `etaSeconds` (liderin o anki konumundan rotanın
  sonuna kalan GERÇEK mesafe / o anki GERÇEK hızı) hesaplar. Orbit
  (çember) mission'ları asla "DONE" olmaz, sürekli "ACTIVE" kalır (rota
  sonsuza dek döndüğü için — gerçek davranışla tutarlı).
- Yeni uç nokta: **`GET /plan/telemetry-extra/{mission_id}`** — yukarıdaki
  metodun sonucunu JSON olarak döner, mission bulunamazsa 404.
- Küçük bir hata da bulunup düzeltildi: ETA hesabının ilk hâli, lider tam
  bir sonraki (son) waypoint'e giderken kendi o anki konumundan o waypoint'e
  olan KISMİ mesafeyi atlıyordu — bu da bazı durumlarda ETA'nın yanlışlıkla
  0 görünmesine yol açıyordu; düzeltildi.

### Ne yapıldı? (Frontend — `src/`)

- `src/backendAdapter/mavlinkDecoder.js`: `BatteryStatus` mesajı da
  çözülebilir hâle getirildi (dizi alanları — `voltages` — var ama SADECE
  ilgilendiğimiz skaler `battery_remaining` alanını etkilemiyor, kod
  değişikliği gerekmedi). `mavlinkMessagesToWireRows()` artık AYNI sysid'in
  ÜÇ mesajını (konum + battery + fuel) birleştiriyor; wire-row şekli
  `[id, swarmId, lat, lon, alt, heading, speed, fuel, battery]` (9 alan) —
  hiçbir zaman gerçekten dolmayan `riskScore` alanı TAMAMEN KALDIRILDI
  (risk skoru artık farklı, seyrek bir kanaldan geliyor, bkz. aşağısı).
- `src/backendAdapter/telemetryReconciler.js`: `fuel` artık GERÇEK backend
  verisi (eskiden hep placeholder'dı). `riskScore`/`riskLevel`/
  `batteryMinutesRemaining`/`fuelRangeKm` MAVLink'ten DEĞİL, aşağıdaki yeni
  REST anketinden geleceği için, burada sadece "henüz gelmedi" nötr bir
  başlangıç değeriyle kuruluyor.
- `src/backendAdapter/backendMissionClient.js`: yeni `fetchMissionTelemetryExtra()`
  — `fetchMissionAlarms()` ile AYNI desen.
- `src/hooks/useHybridEngine.js`: mevcut 2 saniyelik alarm anketi GENİŞLETİLDİ
  — artık AYNI pollingte `/plan/telemetry-extra/{mission_id}`'i de çekiyor:
  her uçağın GERÇEK riskScore/batteryMinutesRemaining/fuelRangeKm'ini canlı
  uçak nesnesine YERİNDE yazıyor (mergeFrame'in placeholder'ının üzerine),
  VE yeni `derivedMissionsRef`'i (artık "Missions" panelinin gerçekten
  gösterdiği veri) backend'in progress/etaSeconds/status'üyle dolduruyor.
  Eskiden hep boş kalan `missionsRef` dönüş alanı bu yeni ref'e bağlandı.
- `src/components/UnitDetailsPanel.jsx`: `estimateBatteryMinutes`/
  `estimateFuelRangeKm` fonksiyonları (ve onların kullandığı `TICK_MS`/
  `BATTERY_DRAIN_PER_TICK`/`FUEL_DRAIN_PER_TICK` importları) TAMAMEN
  SİLİNDİ — "Battery Life Left" ve "Range" artık doğrudan `ac.
  batteryMinutesRemaining`/`ac.fuelRangeKm`'i (backend'den gelen GERÇEK
  sayılar) gösteriyor.
- `src/hooks/useThrottledSnapshot.js`: artık `summarizeMissions` ÇAĞIRMIYOR
  — `engine.missionsRef.current`'ı (backend zaten hesaplamış) OLDUĞU GİBİ
  geçiyor.
- `src/engine/telemetryConstants.js`: `TICK_MS`, `BATTERY_DRAIN_PER_TICK`,
  `FUEL_DRAIN_PER_TICK`, `summarizeMissions`, `geoDist` — hepsi artık
  gerçekten kullanılmadığından TAMAMEN SİLİNDİ; sadece hâlâ gerçek
  tüketicisi olan `TRAIL_MAX` kaldı.

### Nasıl doğrulandı?

- **Backend**: `python -m py_compile main.py`; `SwarmEngine` API'nin
  dışında elle kurulup binlerce tick ileri sarıldı — `encode_swarm_
  mavlink_batch()`'in artık 3 mesaj/uçak ürettiği, `get_derived_metrics()`'in
  hem uçuş ORTASINDA (gerçekçi, sıfır olmayan `etaSeconds`/`fuelRangeKm`)
  hem rota TAMAMLANDIĞINDA (`progress=1.0`, `status="DONE"`) doğru sonuç
  verdiği canlı olarak teyit edildi.
- **Frontend testleri**: `mavlinkDecoder.test.js`'e BATTERY_STATUS decode +
  üç mesajın tek satırda birleşmesini doğrulayan testler eklendi.
  `telemetryReconciler.test.js`'e fuel/battery'nin doğru işlendiğini VE yeni
  uçakların riskScore/riskLevel/batteryMinutesRemaining/fuelRangeKm için
  doğru "henüz gelmedi" placeholder'ıyla kurulduğunu doğrulayan testler
  eklendi. `useHybridEngine.test.js`'e — GERÇEK 2 saniyelik anket
  aralığının dolmasını bekleyen (gerçek zamanlı, ~2sn süren) iki uçtan-uca
  test eklendi: biri backend'in döndürdüğü risk/ETA değerlerinin canlı uçak
  nesnesine yazıldığını, diğeri mission ilerlemesinin `engine.missionsRef`'e
  doğru yazıldığını doğruluyor. `useThrottledSnapshot.test.js`'e missions'ın
  artık hiçbir işlemden geçmeden OLDUĞU GİBİ geçtiğini doğrulayan bir test
  eklendi. Artık test edilecek bir şeyi kalmayan `telemetryConstants.test.js`
  tamamen silindi.
- **Canlı doğrulama**: Backend tamamen yeniden başlatıldı (hatasız); gerçek
  bir test mission'ı dispatch edilip birkaç saniye telemetri akıtıldıktan
  sonra `GET /plan/telemetry-extra/{id}` doğrudan sorgulandı — GERÇEK,
  sıfır olmayan `batteryMinutesRemaining` (141.6), `fuelRangeKm` (83.9),
  mission `progress` (0.5) ve `etaSeconds` (86.3) değerleri döndü.
- `npx vitest run` (149/149 geçti), `npx oxlint src/` (hatasız), `npm run
  build` (başarılı), `python -m unittest alarms.test_alarms` (15/15,
  fuel/derived-metrics eklemesinin alarm sistemini bozmadığı teyit edildi).

---

## 2026-07-14 — Backend artık GERÇEK pil (battery) bilgisi gönderiyor (yeni MAVLink SYS_STATUS mesajı)

### Bu değişiklikten önce durum neydi?

Bu proje, backend (`kinematik/main.py`) ile frontend (`src/`) arasında canlı
uçak konumunu GERÇEK MAVLink v2 protokolü (ikili/binary format, gerçek bir
İHA'nın kullandığı AYNI standart) üzerinden taşıyordu — ama sadece TEK bir
mesaj türü: `GLOBAL_POSITION_INT` (konum, irtifa, yön, hız). Bu mesaj türü,
MAVLink spesifikasyonunun kendisinde, pil bilgisi TAŞIMAZ — pil ayrı bir
mesaj türüyle (`SYS_STATUS` veya `BATTERY_STATUS`) gönderilir. Sonuç:
frontend'in `ac.battery` alanı (uçak detay panelindeki pil yüzdesi, düşük-pil
renk kodlaması, RTB eşiği kontrolü, ve bir önceki değişiklikte gerçek
veriyle beslenen Kara Kutu raporu için) backend'e bağlı (canlı) uçaklarda
DAİMA sabit bir placeholder (`%100`) gösteriyordu — `telemetryReconciler.js`
içinde açıkça "PLACEHOLDER: backend henüz göndermiyor" diye işaretliydi.
Oysa backend'in KENDİ uçuş fiziği motoru (`CoordinatedUAVEngine`), her uçak
için GERÇEK bir pil değerini (`uav.battery`, %100'den başlayıp uçuş süresince
gerçekten azalan) zaten hesaplıyordu — sadece bu bilgi frontend'e hiç
GÖNDERİLMİYORDU.

Kullanıcı "backend bana pil bilgisi göndermeli" dedi — yani var olan (uydurma
değil, backend'in zaten hesapladığı) bu veriyi telemetri akışına eklemek
istendi.

### Ne yapıldı?

**Backend (`kinematik/main.py`):** `encode_swarm_mavlink_batch()` fonksiyonu,
her uçak için (önceki GLOBAL_POSITION_INT'e EK olarak) standart bir
`SYS_STATUS` MAVLink mesajı da gönderiyor artık. Bu mesajın `battery_remaining`
alanı (%, 0-100), doğrudan `uav.battery`'den (yuvarlanıp 0-100 aralığına
sıkıştırılarak) dolduruluyor — GERÇEK, hesaplanmış bir değer. SYS_STATUS'un
ölçülmeyen/modellenmeyen diğer alanları (voltaj, akım, CPU yükü, sensör
durumu) MAVLink spesifikasyonunun KENDİ "bilinmiyor" sentinel değerleriyle
(`0xFFFF`, `-1`, `0`) dolduruluyor — sahte bir sayı UYDURULMADI, sadece
"bu alan bilinmiyor" açıkça işaretlendi. `SYS_STATUS` özellikle seçildi
çünkü (BATTERY_STATUS'un aksine) TAMAMEN skaler alanlardan oluşuyor — hiç
dizi (array) alanı yok, bu da frontend'in mevcut, sadece skaler tipleri
çözebilen ikili ayrıştırıcısına (`mavlinkDecoder.js`) HİÇBİR yeni
karmaşıklık eklemeden entegre olabilmesini sağladı.

**Frontend (`src/backendAdapter/mavlinkDecoder.js`):** `SysStatus` mesaj
sınıfı çözülebilir mesajlar listesine eklendi. `mavlinkMessagesToWireRows()`
YENİDEN TASARLANDI: artık AYNI sysid'e (uçağa) ait `GLOBAL_POSITION_INT` VE
`SYS_STATUS` mesajlarını (backend ikisini de AYNI batch'te, her tick'te
gönderdiği için) TEK bir satırda birleştiriyor. Wire-row şekli 7 alandan
10 alana çıktı: `[id, swarmId, lat, lon, alt, heading, speed, fuel, riskScore,
battery]` — `fuel`/`riskScore` (8./9. alan) backend HENÜZ göndermediği için
`undefined` bırakılıyor (zaten önceden de böyleydi), `battery` (10. alan)
ARTIK gerçekten dolduruluyor. `battery_remaining=-1` (MAVLink'in "bilinmiyor"
sentinel'i) gelirse `undefined` bırakılıyor.

**Frontend (`src/backendAdapter/telemetryReconciler.js`):** `mergeFrame()`,
10. alanı (`rawBattery`) okuyup `Number.isFinite` ile geçerliliğini kontrol
ediyor — geçerliyse hem YENİ hem MEVCUT uçak kayıtlarında `ac.battery`'yi
GERÇEK değere günceller (eskiden `battery: 100` sabit bir değerdi, hiç
güncellenmiyordu); geçersiz/eksikse (v1 kaynak, ya da SYS_STATUS bu karede
gelmediyse) mevcut placeholder davranışına (`%100`, ya da mevcut uçaksa son
bilinen değeri KORUMA) sorunsuzca düşüyor.

### Nasıl doğrulandı?

- **Backend:** `python -m py_compile main.py` (sözdizimi), ardından
  `SwarmEngine`'in API'nin dışında elle kurulup `encode_swarm_mavlink_batch()`
  çağrılması (hatasız, gerçek batch bytes üretti, `uav.battery` GERÇEKTEN
  o batch'e yazıldı).
- **Frontend testleri:** `mavlinkDecoder.test.js`'e SYS_STATUS decode'unu VE
  aynı sysid'in iki mesajının tek satırda birleşmesini (battery=10. alan,
  `battery_remaining=-1` durumunda `undefined` kalması, konumu olmayan bir
  sysid için satır oluşmaması) doğrulayan yeni testler eklendi.
  `telemetryReconciler.test.js`'e battery'nin yeni/mevcut kayıtlarda doğru
  işlendiğini VE bu karede gelmezse ÖNCEKİ değerin korunduğunu doğrulayan
  testler eklendi. `useHybridEngine.test.js`'in MAVLink encode yardımcısı
  (test-only) artık isteğe bağlı bir SYS_STATUS çerçevesi de üretebiliyor;
  üç yeni test gerçek uçtan-uca akışı (dispatch → WS mesajı → `ac.battery`)
  doğruluyor.
- **Canlı doğrulama:** Backend tamamen yeniden başlatıldı (hatasız); gerçek
  bir test mission'ı dispatch edilip `ws://127.0.0.1:8000/ws/telemetry/{id}`
  soketine bağımsız bir Node script'iyle bağlanıldı — gelen HAM baytlar
  projenin KENDİ `decodeMavlinkBatch`/`mavlinkMessagesToWireRows`
  fonksiyonlarıyla çözüldü: mesaj tipleri `['GlobalPositionInt', 'SysStatus']`
  olarak GERÇEKTEN ikisi de geldi, üretilen wire row'un 10. alanı (battery)
  gerçek bir sayı içeriyordu (placeholder/undefined DEĞİL).
- `npx vitest run` (146/146 geçti), `npx oxlint src/` (hatasız), `npm run
  build` (başarılı), `python -m unittest alarms.test_alarms` (15/15, backend
  değişikliğinin alarm sistemini bozmadığı teyit edildi).

### Bilinen sınırlama (bilinçli, kapsam dışı)

`fuel` ve `riskScore` (wire row'un 8./9. alanları) hâlâ backend'den
gelmiyor — bu değişiklik SADECE battery'yi ekledi (kullanıcının istediği
buydu). İleride bu ikisi de gerçek bir MAVLink mesajıyla eklenmek istenirse,
AYNI desen (yeni bir SYS_STATUS/BATTERY_STATUS benzeri mesaj, `mavlinkMessagesToWireRows`'un sysid-bazlı birleştirmesine yeni bir alan) tekrarlanabilir.

---

## 2026-07-14 — "Kara Kutu" (Black Box) raporu artık GERÇEK backend telemetrisiyle besleniyor

### Bu değişiklikten önce durum neydi?

Uygulamada "Kara Kutu Raporu" (Black Box Report) adında bir özellik var —
sağ paneldeki "Actions" menüsünden açılan, bir uçuş oturumunun özetini
gösteren bir pencere: (1) oturumun başlangıç/bitiş zamanı ve toplam kayıt
sayısı, (2) alarm özeti (kaç kritik/uyarı alarmı oldu), (3) her uçak için
"Battery:%X | Speed:Ykm/h | RTB:Zx" şeklinde bir özet satırı. Kullanıcı "sanırım
mock data içeriyor" diye şüphelenince incelendi ve şu bulundu: bu özellik
mock/sahte veri GÖSTERMİYORDU (yani uydurma sayılar üretilmiyordu), ama
`records` (ham telemetri örnekleri) ve `aircraftStats` (uçak başına
pil/hız/RTB özeti) alanlarını dolduran mekanizma, daha önceki bir
değişiklikte (SIM motorunun kaldırılması) SESSİZCE ORTADAN KALKMIŞTI:

- Eskiden bu iki alanı, silinen SIM motorunun (`simulationEngine.js`) HER
  TICK'TE (33ms'de bir) çalışan `onBlackboxSample` adlı bir callback'i
  dolduruyordu — sahte fizik motoru bir uçağın konumunu/hızını/pilini HER
  ADIMDA hesapladığı için, bu hesaplamalardan küçük bir örneklem "kara
  kutuya" düşüyordu.
- SIM motoru silinirken bu callback de onunla birlikte gitti — ama YERİNE
  gerçek backend telemetrisinden benzer bir örnekleme mekanizması
  KONMAMIŞTI. Sonuç: `blackboxRef.current.records` ve `.aircraftStats`
  SONSUZA DEK boş kaldı (`makeBlackbox()`'ın ilk değerinde ne varsa, hep o
  kaldı) — "Total Records" her zaman 0, "Aircraft Summary" bölümü her
  zaman boş görünüyordu. Sadece alarm özeti (`pushAlert`'ten beslenen
  `.alerts`) gerçekten çalışıyordu.

Ayrıca `finalBattery` alanı (rapordaki "Battery:%X") özellikle sorunluydu:
backend'in gerçek WebSocket telemetrisi (MAVLink v2 GLOBAL_POSITION_INT)
bir uçağın PİL DURUMUNU hiç taşımıyor — `mavlinkMessagesToWireRows`
(`backendAdapter/mavlinkDecoder.js`) sadece konum/irtifa/yön/hız üretiyor,
pil YOK. Yani bu alanı "gerçek veriyle besle" demek, olmayan bir sinyali
UYDURMAK anlamına gelirdi — bu YAPILMADI (bkz. aşağısı).

Kullanıcıya üç seçenek sunuldu: (a) çalışmayan bölümleri kaldır, (b) gerçek
backend verisiyle yeniden besle, (c) dokunma. Kullanıcı (b)'yi seçti.

### Ne yapıldı?

- `src/hooks/useHybridEngine.js`'e yeni bir `recordBlackboxSamples(blackboxRef,
  missionByIdRef, wireRows)` fonksiyonu eklendi — backend'den GERÇEKTEN gelen
  her telemetri karesinde (`handleMavlinkMessages` içinde, `mergeFrame`'den
  hemen sonra) çağrılır:
  - Her uçağın `aircraftStats[id]` toplamını (`speedSum`, `ticks`) HER karede
    günceller (ucuz — sadece iki sayı toplamı, örneklemeye gerek yok).
  - `records` listesine ise (eski SIM'in AYNI deseniyle, `BLACKBOX_SAMPLE_RATE
    = 0.033` olasılıkla) gerçek konum/hız/irtifa örnekleri ekler — 250 uçak
    @ ~50Hz'de HER kareyi kaydetmenin getireceği bellek/performans maliyetini
    önlemek için (eski SIM'deki AYNI gerekçe). `BLACKBOX_RECORD_MAX = 5000`
    üst sınırıyla en eski kayıtlar atılır.
  - `finalBattery` KASITLI OLARAK eklenmedi — backend bu veriyi göndermiyor,
    uydurmak yerine alan tamamen kaldırıldı (bkz. aşağısı).
- `sendRTB` fonksiyonunda (canlı/backend'e bağlı uçaklara gerçek bir RTB
  komutu dispatch edildiği an), her hedef uçağın `aircraftStats[id].rtbCount`'u
  artırılıyor — bu, telemetriden ÇIKARILAMAYACAK, ama GERÇEK bir olay
  ("bu uçağa fiilen kaç kez üsse dönüş komutu verildi") olduğundan, komutun
  VERİLDİĞİ anda sayılıyor.
- `src/components/BlackboxReport.jsx` — artık var olmayan `finalBattery`
  alanına yapılan referans (çökmeye yol açacaktı) kaldırıldı; uçak özeti
  satırı artık sadece `Avg Speed:Ykm/h | RTB:Zx` gösteriyor.
- `src/hooks/useHybridEngine.test.js`'e üç yeni test eklendi: (1) gerçek
  telemetri karelerinin `aircraftStats.speedSum/ticks`'i doğru güncellediğini
  (örnekleme oranından bağımsız, deterministik), (2) `Math.random` sıfıra
  sabitlenince gerçek konum/hızın `records`'a yazıldığını, (3) gerçek bir RTB
  komutunun `rtbCount`'u artırdığını doğrular.

### Bilinçli olarak yapılmayan

`finalBattery` (veya benzer bir pil göstergesi) kara kutuya EKLENMEDİ —
backend'in gerçek telemetrisi bu veriyi taşımıyor, eklemek uydurma bir sayı
göstermek olurdu. İleride backend pil/yakıt bilgisini gerçekten gönderirse
(MAVLink mesajına ek bir alan, ya da ayrı bir uç nokta), bu rapora GERÇEK
bir pil özeti eklenebilir.

### Nasıl doğrulandı?

`npx vitest run` — 135 test, hepsi geçti (3 yeni kara kutu testi dahil).
`npx oxlint src/` — hatasız. `npm run build` — üretim derlemesi başarıyla
tamamlandı.

---

## 2026-07-14 — `RouteOptimizer.js` tamamen kaldırıldı; bu arada "Missions" panelinin artık gerçek veriyle beslenmediği keşfedildi

### Bu değişiklikten önce durum neydi?

Bir önceki değişiklikte `src/services/RouteOptimizer.js` dosyası
`geoDist` (iki koordinat arası "kaç derece uzaklık var" hesaplayan basit
bir fonksiyon) dışındaki her şeyden temizlenmişti — çünkü o diğer
fonksiyonlar (`calcBearing`, `inGeofence`, `randomWind`, `calcNextPosition`)
silinen SIM motorunun kalıntısıydı. `geoDist`'in kendisi iki yerden
çağrılıyordu: (1) `telemetryReconciler.js`'teki `nearestOrigin()` — backend'den
GERÇEK zamanlı gelen bir uçağın hangi üsse (Atatürk/Adana) ait olduğunu
TAHMİN eden fonksiyon, (2) `telemetryConstants.js`'teki `summarizeMissions()`
— sağ paneldeki "Missions" listesinin ilerleme yüzdesini/ETA'sını
hesaplayan fonksiyon.

Kullanıcı "route optimizer gerçekten gerekli mi, zaten backend yolu bana
veriyor?" diye sorunca, bu iki kullanım yeri tek tek TAKİP EDİLDİ (sadece
"nerede çağrılıyor" değil, "çağrıldıktan SONRA sonucuna ne oluyor, gerçekten
kullanıcıya ULAŞIYOR mu" sorusu soruldu) ve ikisinin de PRATİKTE hiçbir
zaman gerçek bir etkisi olmadığı ortaya çıktı:

1. **`nearestOrigin()` sonucu HER ZAMAN anında üzerine yazılıyordu.**
   Backend'den yeni bir uçak telemetrisi geldiğinde `mergeFrame`
   (`telemetryReconciler.js`) önce `nearestOrigin(coords)` ile origin'i
   "tahmin ediyordu" — ama `useHybridEngine.js`'teki `handleMavlinkMessages`
   fonksiyonu, `mergeFrame` çağrısının HEMEN ardından (aynı senkron kod
   bloğunda, hiçbir render/kullanıcı bu ikisi arasındaki anı asla göremeden)
   `ac.origin = orig.origin;` satırıyla bu tahmini uçağın GERÇEK (dispatch
   edilmeden önce zaten roster'dan bilinen) origin bilgisiyle üzerine
   yazıyordu. Yani `nearestOrigin`'in ürettiği tahmin, üretildiği anda
   çöpe gidiyordu — hiçbir zaman ekrana yansımıyordu.

2. **`summarizeMissions()`'a giden veri HER ZAMAN boş bir diziydi.**
   Daha önceki bir değişiklikte (SIM motorunun kaldırılması sırasında),
   `useHybridEngine.js`'in dışarıya verdiği `missionsRef` alanı bilinçli
   olarak "geriye dönük uyumluluk için kalıcı boş dizi" (`legacyMissionsRef`,
   asla güncellenmeyen bir `useRef([])`) yapılmıştı — çünkü o zamanki SIM'in
   KENDİ mission takip mekanizması siliniyordu ve gerçek backend
   mission'larının ilerleme verisiyle YENİDEN BAĞLANMAMIŞTI (bu bir gözden
   kaçma değildi, ama sonradan tamamlanması gereken bir iş kalmıştı).
   Sonuç: `useThrottledSnapshot.js`'in her çağrısında `summarizeMissions([],
   ...)` — yani fonksiyonun içindeki döngü (ve dolayısıyla `geoDist` çağrısı)
   HİÇBİR ZAMAN çalışmıyordu. Bu, sağ paneldeki "Missions" sekmesinin
   (ilerleme çubuğu + ETA gösteren) artık HİÇBİR ZAMAN dolmadığı, her zaman
   boş göründüğü anlamına geliyordu — SIM kaldırma işinin FARK EDİLMEMİŞ bir
   yan etkisi.

Kullanıcıya üç seçenek sunuldu: (a) sadece `geoDist`'i/`RouteOptimizer.js`'i
sil ve "Missions" panelinin boş kalma sorununu AYRI bir konu olarak bırak,
(b) önce "Missions" panelini gerçek backend verisiyle onar (daha büyük bir
iş), (c) hiçbirine dokunma. Kullanıcı (a)'yı seçti: "sadece geoDist'i sil".

### Ne yapıldı?

- `src/backendAdapter/telemetryReconciler.js` — `nearestOrigin()`
  fonksiyonu ve `geoDist`/`ATATURK_COORDS`/`ADANA_COORDS` import'ları
  TAMAMEN kaldırıldı. Yeni bir uçak kaydı oluşturulurken `origin` alanı
  artık sabit bir başlangıç değeriyle (`"ATATÜRK"`) kuruluyor — bu değer,
  yukarıda açıklandığı gibi zaten HER ZAMAN hemen ardından gerçek değerle
  üzerine yazıldığından, bu değişiklik davranışta HİÇBİR FARK yaratmıyor
  (sadece artık bunu YAPMAK İÇİN gereksiz bir hesaplama çalıştırılmıyor).
- `src/engine/telemetryConstants.js` — `geoDist`'in KENDİSİ (fonksiyonun
  tanımı), ayrı bir dosyadan import etmek yerine, onu hâlâ (yapısal olarak,
  ileride "Missions" paneli onarılırsa) kullanan TEK yer olan bu dosyaya
  taşındı. Bu bir KOPYALAMA değil bir TAŞIMA — `RouteOptimizer.js` artık
  var olmadığından iki ayrı kopya OLUŞMUYOR.
- `src/services/RouteOptimizer.js` ve `src/services/RouteOptimizer.test.js`
  TAMAMEN SİLİNDİ.
- `src/components/UnitDetailsPanel.jsx` — artık silinmiş bir dosyaya
  (`RouteOptimizer.js`'in eskiden var olan `WIND_DIRS` sabitine) atıfta
  bulunan eskimiş bir yorum satırı düzeltildi.

### Bilinçli olarak YAPILMAYAN (kullanıcının seçimiyle kapsam dışı bırakılan)

"Missions" panelinin gerçek backend mission'larının ilerleme/ETA verisiyle
yeniden beslenmesi — bu, `useHybridEngine.js`'in gerçek `missionsRef`'ini
(Map<localKey, meta>) `summarizeMissions`'ın beklediği şekle çevirecek
daha büyük bir iş, kullanıcı şimdilik bunu istemedi. Panel şu an (ve bu
değişiklikten SONRA da) boş görünmeye devam edecek — bu bir REGRESYON
DEĞİL, zaten önceki bir değişiklikten beri var olan, ayrı ele alınmasına
karar verilmiş bir durum.

### Nasıl doğrulandı?

`npx vitest run` — test sayısı 137'den 132'ye düştü (silinen
`RouteOptimizer.test.js`'in 5 testi kadar), kalan 132 testin HEPSİ geçti.
`grep` ile `src/` ağacında `RouteOptimizer`'a kalan hiçbir GERÇEK (kırık)
referans olmadığı doğrulandı (sadece `telemetryConstants.js`'teki, artık
nereye taşındığını açıklayan tarihsel bir yorum kaldı). `npx oxlint src/`
— hatasız. `npm run build` — üretim derlemesi başarıyla tamamlandı.

---

## 2026-07-14 — SIM motorundan kalan ölü kod tamamen temizlendi (`geometry.js`, `TelemetryData.js`)

### Bu değişiklikten önce durum neydi?

Bir önceki değişiklikte `RouteOptimizer.js`'teki dört ölü fonksiyon
(`calcBearing`, `inGeofence`, `randomWind`, `calcNextPosition`) zaten
temizlenmişti. Kullanıcı bunun üzerine "genel analiz eder misin ölü
fonksiyon ya da aynı işi yapan fonksiyonlar var mı?" diye sorunca, TÜM
frontend'de (`src/`) her `export` edilen fonksiyon/sabit için gerçekten
BAŞKA bir dosyadan (ya da kendi dosyasının içinden) kullanılıp
kullanılmadığı sistematik olarak tarandı (grep ile "bu isim kaç yerde
geçiyor" sayımı + her şüpheli sonucun elle doğrulanması — bazı ilk
sonuçlar YANLIŞ ALARM'dı, çünkü bir fonksiyon kendi dosyasının İÇİNDE
başka bir fonksiyon tarafından çağrılıyor olabilir, bu da onu "dışarıdan
hiç kullanılmıyor" gibi gösterebiliyordu). Bu tarama şunu buldu: SIM
motoru (`useSimulationEngine.js`/`simulationEngine.js`) silinirken, o
motorun kullandığı bazı YARDIMCI kod parçaları BAŞKA dosyalarda kalmış ve
fark edilmemişti:

- `src/engine/geometry.js` içinde `buildAvoidingRoute` → `routeAroundZones`
  → `segmentIntersectsPolygon` → `pointInPolygon` diye birbirini çağıran
  BÜTÜN bir zincir (~150 satır, artı özel/dışa açılmayan yardımcıları
  `segmentsIntersect`, `dist`, `isSamePoint`, `boundingBoxCorners`,
  `rankedDetourCandidates`). Bu, eski SIM motorunun "kullanıcının çizdiği
  yasak bölgelerin etrafından dolanan bir rota hesapla" mantığıydı —
  SIM'in kendi dosyası silinince bu mantığı ÇAĞIRAN tek yer de gitmişti,
  ama mantığın KENDİSİ `geometry.js`'de unutulmuştu. Artık backend
  (`kinematik/main.py` + `planning/`) zaten kendi GERÇEK, arazi-farkında
  rota planlamasını yapıyor — bu istemci-tarafı zincire hiç ihtiyaç yok.
- `src/services/TelemetryData.js` içinde dört sabit/fonksiyon:
  `LOW_FUEL_THRESHOLD`, `LOW_BATTERY_RISK_THRESHOLD` (silinen SIM'in
  `computeFuelBatteryRisk` fonksiyonu tarafından kullanılıyordu),
  `degToCompass` (silinen SIM'in rüzgar yönü gösteriminde kullanılıyordu),
  `ORBIT_TASK` (silinen SIM'in "çember at" mantığında kullanılıyordu).
  Ayrıca bu temizliğin bir sonucu olarak `GEOFENCE_BOUNDS_BY_ORIGIN` adlı
  küçük bir yardımcı sabit de ölü kaldı (SADECE `RouteOptimizer.js`'teki,
  bir önceki değişiklikte zaten silinmiş olan `inGeofence()` tarafından
  kullanılıyordu).

Kullanıcı raporu inceleyip "sil gitsin" dedi.

### Ne yapıldı?

- `src/engine/geometry.js` — `pointInPolygon`, `segmentIntersectsPolygon`,
  `routeAroundZones`, `buildAvoidingRoute` fonksiyonları (ve onların özel
  yardımcıları) TAMAMEN silindi. Dosyada SADECE hâlâ gerçekten kullanılan
  fonksiyonlar kaldı: `haversineMeters`, `polylineLengthMeters`,
  `polygonAreaM2`, `circleAreaM2`, `centroid`, `destinationPoint`,
  `circlePolygon`, `rectanglePolygon` (bunlar cetvel/alan ölçümü ve
  çember/dikdörtgen bölge çizim araçları için hâlâ aktif olarak
  kullanılıyor — `MapCommandPanel.jsx`, `OrbitDrawLayer.jsx` bunları
  gerçekten import ediyor, doğrulandı).
- `src/engine/geometry.test.js` — silinen dört fonksiyonu test eden
  bloklar kaldırıldı; sadece kalan gerçek fonksiyonların testleri bırakıldı.
- `src/store/drawingStore.test.js` — `buildAvoidingRoute`'u import edip
  kullanan TEK test ("kaçınma algoritmasının çıktısı kaydedilen 'route'
  çizimine asla karışmaz") kaldırıldı — bu test, artık var olmayan bir
  özelliği (SIM'in dispatch anında istemci tarafında hesapladığı kaçınma
  rotası) doğruluyordu, test edilecek bir şey kalmadı.
- `src/services/TelemetryData.js` — `LOW_FUEL_THRESHOLD`,
  `LOW_BATTERY_RISK_THRESHOLD`, `degToCompass`, `ORBIT_TASK`,
  `GEOFENCE_BOUNDS_BY_ORIGIN` tamamen silindi. (Not: `TASK_TYPES` listesindeki
  `"CEMBER_ATILDI"`/"Orbiting" ETİKETİ bilinçli olarak DOKUNULMADAN
  bırakıldı — bu ayrı, daha ince bir konu: gerçek backend telemetrisi şu an
  `currentTask` alanını hiçbir zaman bu değere ayarlamıyor, yani bu etiket
  de fiilen ulaşılamaz durumda, ama bu bir "ölü fonksiyon" değil bir UI
  metin girdisi olduğundan ve kullanıcı özellikle bunu onaylamadığından
  bu değişikliğin kapsamı dışında bırakıldı.)

### Nasıl doğrulandı?

`npx vitest run` — test sayısı 155'ten 137'ye düştü (18 ölü test
kaldırıldığı için: `RouteOptimizer.test.js`'teki 10'un ardından
`geometry.test.js`'teki ~13 ve `drawingStore.test.js`'teki 1 arasından net
18), kalan 137 testin HEPSİ geçti. `grep` ile TÜM `src/` ağacında silinen
sembollerin (`buildAvoidingRoute`, `routeAroundZones`,
`segmentIntersectsPolygon`, `pointInPolygon`, `LOW_FUEL_THRESHOLD`,
`LOW_BATTERY_RISK_THRESHOLD`, `degToCompass`, `ORBIT_TASK`,
`GEOFENCE_BOUNDS_BY_ORIGIN`) hiçbir kalıntı referansı kalmadığı teyit
edildi. `npx oxlint src/` — hatasız. `npm run build` — üretim derlemesi
başarıyla tamamlandı.

---

## 2026-07-14 — SIM motorundan kalan, artık hiç kullanılmayan ölü kod temizlendi (`RouteOptimizer.js`)

### Bu değişiklikten önce durum neydi?

Daha önceki bir değişiklikte (bkz. aşağıdaki "SIM motorunun kaldırılması"
girdisi), frontend'in kendi başına ürettiği sahte uçuş fiziği motoru
(`useSimulationEngine.js`/`simulationEngine.js`) TAMAMEN silinmişti. Ama o
motorun kullandığı bazı YARDIMCI fonksiyonlar, `src/services/
RouteOptimizer.js` adında AYRI bir dosyada yaşıyordu ve o dosyanın
TAMAMI o zaman silinmemişti — çünkü içindeki `geoDist` (iki koordinat
arası mesafe hesabı) fonksiyonu HÂLÂ gerçekten kullanılıyordu (backend'den
gelen görevlerin ilerleme yüzdesini hesaplayan kodda). Ama AYNI dosyanın
içindeki DÖRT BAŞKA fonksiyon — `calcBearing` (yön açısı), `inGeofence`
(bir koordinatın üs sınırları içinde olup olmadığı), `randomWind` (rastgele
bir rüzgar yönü/hızı ÜRETEN, `Math.random()` kullanan bir fonksiyon) ve
`calcNextPosition` (rüzgara bağlı sahte sapma İÇEREN, bir sonraki adımı
hesaplayan fonksiyon) — SADECE o silinen SIM motoru tarafından
kullanılıyordu ve fark edilmeden dosyada KALMIŞTI. Yani proje, "hiçbir
uydurma veri üretilmesin" hedefine ulaşmış görünse de, kullanılmayan (ama
hâlâ `Math.random()` ile SAHTE rüzgar üretebilen) bir kod parçası hâlâ
dosya sisteminde duruyordu — sadece hiçbir yerden ÇAĞRILMIYORDU.

Kullanıcı "servicestaki telemetri data dosyaları gerekli mi?" diye sorunca
(hem `TelemetryData.js`'in hem `RouteOptimizer.js`'in GERÇEKTEN gerekli
olup olmadığı sorgulanınca) bu inceleme yapıldı ve yukarıdaki dört ölü
fonksiyon bulundu.

### Ne yapıldı?

- `src/services/TelemetryData.js` — kesinlikle GEREKLİ olduğu doğrulandı:
  proje genelinde 13 farklı dosya tarafından import ediliyor (uçak/formasyon
  sabitleri, görev tipleri, koordinatlar, uçak üretim fonksiyonları vb.).
  HİÇBİR DEĞİŞİKLİK yapılmadı — tek istisna: içindeki `GEOFENCE_BOUNDS_
  BY_ORIGIN` adlı küçük bir yardımcı sabit, SADECE şimdi silinen
  `inGeofence()` fonksiyonu tarafından kullanıldığından, o da artık ölü
  koddu — kaldırıldı. (`GEOFENCE_BOUNDS` ve `GEOFENCE_BOUNDS_ADANA`
  sabitleri ise haritada üs sınırlarını ÇİZEN gerçek bir özellik tarafından
  hâlâ kullanıldığı için OLDUĞU GİBİ bırakıldı.)
- `src/services/RouteOptimizer.js` — SADECE hâlâ gerçekten kullanılan
  `geoDist` fonksiyonu bırakıldı; `calcBearing`, `inGeofence`, `randomWind`,
  `calcNextPosition` fonksiyonları (ve bunların artık gereksiz kalan
  `TelemetryData.js` importu) TAMAMEN SİLİNDİ. Dosyanın başındaki, artık
  yanlış olan "Sahte rota planlama ve optimizasyon algoritmaları" açıklaması
  da güncellendi.
- `src/services/RouteOptimizer.test.js` — silinen dört fonksiyonu test eden
  10 test de (artık test edecek bir kod kalmadığı için) kaldırıldı; SADECE
  `geoDist`'i test eden 6 test kaldı.

### Nasıl doğrulandı?

`npx vitest run` — test sayısı (beklendiği gibi) 165'ten 155'e düştü (10
ölü test kaldırıldığı için), kalan 155 testin HEPSİ geçti. `npx oxlint src/`
— hatasız (kaldırılan fonksiyonlara hiçbir yerden kalan bir referans
olmadığı da bu şekilde teyit edildi — aksi hâlde "tanımsız değişken"
lint hatası verirdi). `npm run build` — üretim derlemesi başarıyla
tamamlandı.

---

## 2026-07-14 — Frontend'in backend'e bağlanan TÜM dosyaları tek klasörde toplandı: `src/backendAdapter/`

### Bu değişiklikten önce durum neydi?

Bu projenin frontend'i (`src/`), gerçek Python backend'iyle (`kinematik/
main.py`, FastAPI) konuşmak için birkaç farklı, ama HEPSİ tek bir amaca
hizmet eden dosyaya sahipti: backend'in HTTP/WebSocket protokolünü,
binary (MAVLink) veri formatını ve isimlendirme sözleşmelerini, frontend'in
kendi iç veri modeline çeviren dosyalar. Ama bu dosyalar proje içinde İKİ
FARKLI, birbiriyle doğrudan ilgisi olmayan genel klasöre (`src/services/`
ve `src/engine/`) DAĞILMIŞTI — hangi dosyanın "backend'le konuşma" işini
yaptığını anlamak için kullanıcının dosya isimlerini tek tek okuyup tahmin
etmesi gerekiyordu. Bu beş dosya (ve kendi testleri) şunlardı:

- `src/services/backendMissionClient.js` — backend'e `POST /plan`, `GET
  /plan/status/{id}`, `GET /alarms/{id}` gibi HTTP istekleri atan ve
  `ws://.../ws/telemetry/{id}` WebSocket'ine bağlanan asıl istemci kodu.
- `src/services/mavlinkDecoder.js` — backend'in WebSocket üzerinden yolladığı
  HAM MAVLink v2 (ikili/binary) baytlarını JavaScript nesnelerine çözen kod.
- `src/services/telemetryReconciler.js` — backend'in gönderdiği DAR
  ("wire") veri satırlarını (sadece 7 alan: uçak id, sürü id, enlem, boylam,
  irtifa, yön, hız) frontend'in beklediği GENİŞ uçak veri şemasına
  (~20 alan) birleştiren kod.
- `src/services/wsStatus.js` — backend WebSocket bağlantısının
  olabileceği durumları (IDLE/CONNECTING/OPEN/RECONNECTING/CLOSED/FAILED)
  tanımlayan küçük bir sabit/enum dosyası.
- `src/engine/backendFormationMap.js` — frontend'in kendi formasyon
  isimlerini (ör. "V", "WALL") backend'in Python tarafında beklediği
  formasyon isimlerine çeviren küçük bir eşleme tablosu.

Bu beş dosyanın da GERÇEKTE SADECE TEK bir yerden (`src/hooks/
useHybridEngine.js` — backend'e bağlı canlı uçakları yöneten ana React
hook'u) kullanıldığı, aralarındaki birbirine referansların (ör.
`backendMissionClient.js`'in `mavlinkDecoder.js`'i kullanması) zaten çok
sıkı olduğu doğrulandı — yani bunlar zaten FİİLEN bir bütün oluşturuyordu,
sadece dosya sisteminde bu bütünlük GÖRÜNMÜYORDU. Kullanıcı bunu fark edip
"adaptör dosyalarını tek klasörde toplamamız mümkün mü?" diye sordu (yani
frontend ile backend arasındaki bu "çeviri/köprü" katmanının hepsinin bir
arada, kendi klasöründe yaşamasını istedi).

(Not: Bu isteği yanlış anlayıp önce backend tarafında — `kinematik/
main.py`'nin kendi İÇ simülasyon fiziğini alarm sistemine bağlayan küçük
bir fonksiyonu için — ayrı bir `kinematik/adapters/` klasörü oluşturmuştum.
Kullanıcı bunun kastedilen şey OLMADIĞINI belirtti, o değişiklik hemen
GERİ ALINDI (main.py'ye eskisi gibi geri taşındı, hiçbir iz bırakmadı) ve
asıl istenen — aşağıdaki — frontend tarafı yapıldı.)

### Ne yapıldı?

Yeni bir klasör oluşturuldu: `src/backendAdapter/`. Yukarıda sayılan BEŞ
dosya (ve kendi test dosyaları — toplam 9 dosya: `backendMissionClient.js`
+ testi, `mavlinkDecoder.js` + testi, `telemetryReconciler.js` + testi,
`backendFormationMap.js` + testi, ve testi olmayan `wsStatus.js`) bu yeni
klasöre TAŞINDI (`src/services/` ve `src/engine/`'den kaldırıldı). Hiçbir
dosyanın İÇERİĞİ/DAVRANIŞI değişmedi — sadece "nerede yaşadıkları"
değişti. Bunun için:

- Bu dosyaların KENDİ ARALARINDAKİ import'ları (ör. `backendMissionClient.js`'in
  `mavlinkDecoder.js`'i içe aktarması) DOKUNULMADAN bırakıldı — ikisi de
  aynı yeni klasöre taşındığı için `./mavlinkDecoder.js` gibi göreli yollar
  zaten hâlâ doğru.
- `telemetryReconciler.js`'in, YENİ klasöre TAŞINMAYAN iki dosyaya
  (`src/services/RouteOptimizer.js` ve `src/services/TelemetryData.js`)
  olan import'ları güncellendi (`./RouteOptimizer.js` → `../services/
  RouteOptimizer.js`, `./TelemetryData.js` → `../services/TelemetryData.js`).
- Bu beş dosyayı kullanan TEK yer olan `src/hooks/useHybridEngine.js`'teki
  beş import satırı yeni klasör yolunu (`../backendAdapter/...`) gösterecek
  şekilde güncellendi.
- Taşınan dosyaların dosya-başı yorumlarındaki eski konum bilgisi
  (`// services/backendMissionClient.js` gibi) yeni konumu (`//
  backendAdapter/backendMissionClient.js`) yansıtacak şekilde güncellendi.

### Nasıl doğrulandı?

`npx vitest run` — TÜM frontend test paketi (165/165 test) geçti, yani
taşınan dosyaların hiçbiri arasındaki bağlantı KOPMADI. `npx oxlint src/`
— hatasız. `npm run build` — üretim derlemesi başarıyla tamamlandı (yani
Vite'ın modül çözümleyicisi de yeni yolların hepsini doğru buldu).

---

## 2026-07-14 — Backend'de kural-tabanlı, modüler bir alarm sistemi eklendi

### Bu değişiklikten önce durum neydi?

Sistemde "alarm" kavramı zaten kısmen vardı ama DAĞINIK ve İSTEMCİ
TARAFLIYDI: eskiden (bu projenin artık silinmiş olan "SIM" — yani tamamen
frontend'de JavaScript ile üretilen sahte fizik motorunda) uçağın pili
rastgele bir hızla azalır, düşük pilde otomatik "LOW BATTERY" uyarısı
frontend kodunda üretilirdi. Bu SIM motoru daha önceki bir değişiklikte
tamamen kaldırıldı (bkz. aşağıdaki "SIM motorunun kaldırılması" girdisi) —
o andan itibaren sistemde HİÇBİR alarm/uyarı üretim mekanizması kalmamıştı.
Kullanıcı, gerçek bir İHA operasyon senaryosuna uygun, backend-kaynaklı,
genişletilebilir bir alarm sistemi istedi ve şu net gereksinimleri verdi:

- Alarm ÜRETİMİ sadece backend'de olacak, frontend sadece SONUCU (aktif
  alarm listesini) gösterecek — kendi başına hiçbir eşik/kural hesaplamayacak.
- Sistem SEKİZ belirli alarm türünü desteklemeli: düşük pil (LOW_BATTERY,
  %20 altı), kritik pil (CRITICAL_BATTERY, %10 altı), GPS kaybı (GPS_LOST),
  bağlantı kaybı (CONNECTION_LOST, 3 saniyeden uzun süredir telemetri
  gelmiyorsa), irtifa limiti aşımı (ALTITUDE_LIMIT), hız limiti aşımı
  (OVER_SPEED), motor arızası (MOTOR_FAILURE), ve izin verilen operasyon
  alanının dışına çıkma (GEOFENCE_BREACH).
- Her alarmın bir severity'si (önem derecesi) olmalı: INFO, WARNING, ERROR,
  CRITICAL.
- Aynı alarm İKİ KEZ üretilmemeli (aktifken tekrar tetiklenirse sadece
  güncellenmeli, yeni bir kayıt açılmamalı); koşul ortadan kalkınca alarm
  OTOMATİK pasifleşmeli; pasif bir alarm yeniden tetiklenirse YENİ bir
  zaman damgası almalı.
- Kod SOLID prensiplerine uygun olmalı: enum kullanılmalı, "magic number"
  (kodun içine gömülü, isimsiz sabit sayı) OLMAMALI, eşikler tek bir yerden
  yapılandırılabilir olmalı, yeni bir alarm türü eklemek KOLAY olmalı
  (mevcut kodu değiştirmeden), ve sistem kolay test edilebilir olmalı.
- ÇOK ÖNEMLİ bir ek kısıtlama: bu kullanıcı, bu proje üzerindeki önceki bir
  konuşmada "fake alarm üretilmesini istemiyorum" demişti (yani sistemin
  hiçbir yerinde, gerçek bir veri/duruma dayanmayan uydurma bir alarm
  tetiklenmesini istemiyor). Bu, alarm sistemini TASARLARKEN ciddi bir
  kısıtlama getirdi — aşağıda "Alınan kararlar" bölümünde detaylandırılmıştır.

### Ne yapıldı? (Backend — `kinematik/alarms/` yeni Python paketi)

Backend tarafında `kinematik/alarms/` adında, main.py'nin geri kalanından
TAMAMEN BAĞIMSIZ, saf Python (hiçbir FastAPI/pydantic bağımlılığı olmayan)
küçük bir paket oluşturuldu. Bu paketin dosyaları ve sorumlulukları:

- **`models.py`** — `AlarmSeverity` (INFO/WARNING/ERROR/CRITICAL) ve
  `AlarmCode` (LOW_BATTERY, CRITICAL_BATTERY, GPS_LOST, CONNECTION_LOST,
  ALTITUDE_LIMIT, OVER_SPEED, MOTOR_FAILURE, GEOFENCE_BREACH) enum'larını,
  ve bir alarmın taşıdığı veriyi (`id`, `code`, `message`, `severity`,
  `timestamp`, `active`) tutan `Alarm` adında bir Python dataclass'ı
  tanımlar. `Alarm.to_dict()` metodu bunu frontend'e JSON olarak
  gönderilecek sözlüğe çevirir.
- **`config.py`** — TÜM sayısal eşikler (LOW_BATTERY_THRESHOLD_PCT=20,
  CRITICAL_BATTERY_THRESHOLD_PCT=10, CONNECTION_LOST_TIMEOUT_S=3,
  DEFAULT_MAX_ALTITUDE_M=3000, DEFAULT_MAX_SPEED_MPS=45) SADECE bu
  dosyada tanımlıdır — kodun başka hiçbir yerinde ham bir sayı (magic
  number) olarak tekrarlanmaz, değiştirmek isteyen biri sadece bu dosyaya
  bakar.
- **`telemetry.py`** — `TelemetrySnapshot` adında, alarm kurallarının
  girdi olarak beklediği JENERİK bir veri şekli (battery_pct, gps_fix,
  speed_mps, altitude_m, motor_rpm, motor_status, is_flying,
  seconds_since_last_update, inside_geofence). Bu şekil, VERİNİN NEREDEN
  GELDİĞİNİ (gerçek bir İHA'nın donanımından mı, bu projenin kendi uçuş
  simülasyonundan mı, ileride başka bir simülatörden mü) BİLMEZ — bu,
  kullanıcının "ileride gerçek telemetri veya simülasyon verileriyle
  çalışabilsin" isteğinin karşılığıdır: yarın gerçek bir İHA'dan veri
  gelmeye başlarsa, tek yapılması gereken bu şekli dolduran YENİ bir küçük
  fonksiyon yazmaktır — alarm kurallarının KENDİSİNE dokunmaya gerek kalmaz.
- **`rules.py`** — Soyut bir `AlarmRule` sınıfı (Python'da "abstract base
  class") ve bunu miras alan SEKİZ küçük, birbirinden bağımsız sınıf
  (`LowBatteryRule`, `CriticalBatteryRule`, `GpsLostRule`,
  `ConnectionLostRule`, `AltitudeLimitRule`, `OverSpeedRule`,
  `MotorFailureRule`, `GeofenceBreachRule`). Her sınıfın SADECE iki
  metodu vardır: `check(telemetry)` (koşul şu an geçerli mi?) ve
  `message(telemetry)` (aktifleşirse gösterilecek metin). Yeni bir alarm
  türü eklemek istenirse, bu ABC'den türeyen yeni bir sınıf yazılır ve
  dosyanın sonundaki `DEFAULT_RULES` listesine eklenir — mevcut hiçbir
  sınıfa veya `AlarmManager`'a dokunmaya GEREK YOKTUR (bu, "SOLID"
  isteğindeki "Open/Closed prensibi"nin karşılığıdır: sistem yeni
  özelliklere AÇIK, ama mevcut koda değişikliğe KAPALIdır).
- **`manager.py`** — `AlarmManager` sınıfı, TEK BİR uçağın alarm
  durumunu (hangi alarmlar şu an aktif, ne zaman aktifleşti, hangileri
  daha önce aktifti ama şimdi pasif) hafızada tutar. `evaluate(telemetry)`
  metodu her çağrıldığında SEKİZ kuralın hepsini sırayla kontrol eder ve
  iç durumu şu mantıkla günceller: bir kural tetiklenirse VE o alarm zaten
  aktif DEĞİLSE, yeni bir `Alarm` kaydı (yeni id, yeni zaman damgası)
  oluşturulur; zaten aktifse SADECE mesajı tazelenir (id/zaman damgası
  DEĞİŞMEZ — "aynı alarm iki kez oluşturulmasın" kuralı böyle sağlanır);
  kural artık tetiklenmiyorsa VE o alarm hâlâ aktif olarak işaretliyse,
  `active=False` yapılır ("koşul kalkınca otomatik pasif olsun" kuralı).
- **`test_alarms.py`** — Python'ın kendi standart kütüphanesindeki
  `unittest` modülüyle (harici bir test kütüphanesi — pytest gibi —
  KURULMASINA gerek kalmadan) yazılmış 15 test. Sahte bir saat
  (`FakeClock`) enjekte edilerek "alarm pasifleşip sonra tekrar
  tetiklenince yeni bir zaman damgası/id alıyor mu" gibi zamana bağlı
  davranışlar bile deterministik olarak test edilebiliyor. Testler
  `kinematik/` dizininden `python -m unittest alarms.test_alarms -v`
  komutuyla çalıştırılır; hepsi (15/15) geçti.

### Ne yapıldı? (Backend — mevcut `kinematik/main.py` dosyasına entegrasyon)

Bu projenin uçuş fiziği motoru `kinematik/main.py` içindeki iki sınıfta
yaşıyor: `CoordinatedUAVEngine` (TEK bir uçağın x/y/z konumunu, hızını,
pilini hesaplayan sınıf) ve `SwarmEngine` (bir mission'daki N adet uçağı
— bir "lider" + N "takipçi" mantığıyla — bir arada yöneten sınıf, her
50 milisaniyede bir `update(dt)` metoduyla ileri sarılır). Alarm sistemini
buraya bağlamak için şu küçük eklemeler yapıldı:

- `CoordinatedUAVEngine`'e `last_ok_update_ts` adında yeni bir alan
  eklendi — bu uçağın en son NE ZAMAN başarıyla güncellendiğini
  (`time.monotonic()` ile) tutar. `SwarmEngine`'in her uçağı hareket
  ettiren `_fly_towards()` fonksiyonu (ve liderin kendi `update()`
  metodu) artık bu alanı her çağrıldıklarında tazeler. CONNECTION_LOST
  alarmı, "şu andan bu zaman damgasına kadar geçen süre 3 saniyeyi
  aştı mı?" sorusuna bakar.
- Daha önce (bu projede daha önceki bir oturumda eklenmiş bir güvenlik
  önlemi olarak) bir takipçi uçağın güncellemesi hata verirse SADECE o
  uçak durduruluyordu ama durumu ("status") hiçbir yere işaretlenmiyordu
  — sadece konsola bir hata mesajı yazılıyordu. Şimdi bu durumda uçağın
  `status` alanı `"ERROR"` yapılıyor da — böylece MOTOR_FAILURE alarmı
  bunu GERÇEK bir sinyal olarak görebiliyor (aşağıdaki "alınan kararlar"
  bölümüne bakın, neden bunun önemli olduğu açıklanıyor).
- `SwarmEngine` artık her uçak için AYRI bir `AlarmManager` nesnesi tutuyor
  (`self.alarm_managers` listesi) — böylece bir uçağın alarmları başka bir
  uçağınkiyle karışmıyor. `SwarmEngine.update()`'in sonunda (yani bu
  tick'te TÜM uçakların yeni konumları hesaplandıktan sonra), yeni bir
  `_evaluate_alarms()` metodu her uçak için bir `TelemetrySnapshot`
  oluşturup (`_build_telemetry_snapshot()`) ilgili `AlarmManager`'a
  veriyor.
- Kullanıcının haritada çizdiği yasak-bölge (no-fly zone) bilgisi, mission
  planlanırken zaten `restricted_geometry` adında bir geometri nesnesine
  dönüştürülüyordu (bu KOD ZATEN VARDI, sadece rota planlamasında
  kullanılıyordu). Bu değişiklikle bu geometri artık `SwarmEngine`'e de
  aktarılıyor ve GEOFENCE_BREACH alarmı, uçağın o anki x/y konumunun bu
  GERÇEK (kullanıcının çizdiği) yasak bölge içinde olup olmadığını
  `shapely` kütüphanesiyle (point-in-polygon) kontrol ediyor.
- Yeni bir REST uç noktası eklendi: `GET /alarms/{mission_id}` — bu
  mission'daki tüm uçakların o anki AKTİF alarmlarını, hangi uçağa ait
  olduğunu belirten bir `aircraftId` alanıyla birlikte düz bir liste
  hâlinde döner. Mission bulunamazsa 404 döner.

### Ne yapıldı? (Frontend — `src/`)

- `src/services/backendMissionClient.js`'e `fetchMissionAlarms(missionId)`
  fonksiyonu eklendi — `GET /alarms/{mission_id}`'i çağırıp sonucu döner.
- `src/hooks/useHybridEngine.js` (bu projenin, backend'e bağlı canlı
  uçakları YÖNETEN ana React hook'u) içine, HER 2 saniyede bir, o an aktif
  olan TÜM mission'lar için `/alarms`'ı çeken bir arka plan görevi
  (polling `useEffect`) eklendi. Backend'in döndürdüğü `aircraftId` alanı
  (backend'in KENDİ, mission-içi 1'den başlayan sayımı) bu fonksiyon
  içinde GERÇEK frontend uçak kimliğine çevriliyor (backend'in "1., 2.,
  3. uçak" demesiyle frontend'in "UNIT-014" gibi kendi id'si aynı şey
  değil — bu çeviriyi zaten mevcut olan `meta.originalAircraft` listesi
  üzerinden yapıyoruz). Sonuç `alarmsRef` adlı bir React ref'inde tutulur.
- `src/components/SidePanel.jsx`'e yeni bir `BackendAlarmStrip` bileşeni
  eklendi — mevcut "ALERTS" sekmesinde, önceden var olan (komut/mission
  bildirimlerini gösteren, örn. "Mission planning failed") `AlertStrip`
  bileşeninin ÜSTÜNE, ayrı bir "Telemetry Alarms" başlığıyla render
  ediliyor. Böylece iki farklı kavram (backend'in ürettiği telemetri
  alarmları vs. frontend'in kendi komut bildirimleri) karışmıyor.
- `src/components/MapWindow.jsx`'teki sidebar'da gösterilen "alert"
  rozeti (kırmızı sayı), eskiden `geofenceAlert` adlı bir alandan
  sayılıyordu — ama bu alan, SIM motoru kaldırılalı beri HİÇBİR YERDE
  `true` olamayan, fiilen ölü bir alandı (her zaman sabit `false`
  değerindeydi). Bu değişiklikle bu rozet artık gerçek, backend'den gelen
  aktif alarm sayısını gösteriyor — yani bu rozet YENİDEN ANLAMLI hâle
  geldi.

### Alınan kararlar ve neden (özellikle "sahte alarm üretme" kısıtlaması ışığında)

Bu kullanıcı daha önce "fake alarm üretilmesini istemiyorum" dediği için,
sekiz alarm türünün HER BİRİNİN gerçekten anlamlı bir veriye dayanıp
dayanmadığı tek tek düşünüldü:

- **LOW_BATTERY / CRITICAL_BATTERY / OVER_SPEED / ALTITUDE_LIMIT**:
  bunlar zaten uçuş fiziği motorunun GERÇEKTEN hesapladığı pil/hız/irtifa
  değerlerine dayanıyor, sorun yok. Tek incelik: OVER_SPEED eşiği (45 m/s)
  bilinçli olarak, takipçi uçakların normal/beklenen bir manevra sırasında
  (formasyon toparlanırken lidere yetişmek için) ulaşabildiği en yüksek
  hızın (~33.75 m/s) BELİRGİN ÜSTÜNDE tutuldu — aksi hâlde tamamen NORMAL
  bir uçuş manevrası "aşırı hız" diye YANLIŞ alarm üretirdi.
- **CONNECTION_LOST**: bu simülasyonda uçaklar gerçek bir ağ bağlantısı
  üzerinden veri GÖNDERMİYOR (backend zaten fizik hesaplamasının kendisi)
  — ama "bir uçağın art arda birden fazla tick'te güncellenememesi" GERÇEK
  bir arıza durumudur (örneğin sayısal bir hata sürekli tekrarlanıyorsa),
  bu yüzden `last_ok_update_ts` (son BAŞARILI güncelleme zamanı) izlenerek
  bu alarm GERÇEK bir soruna bağlandı.
- **MOTOR_FAILURE**: burada iki alt-koşul var (motor_status=="FAILED"
  YA DA uçuş sırasında motor_rpm==0). Bu simülasyonda gerçek bir "motor
  RPM" değeri HİÇ HESAPLANMIYOR. Sahte bir RPM sayısı UYDURMAK yerine, bu
  alan `None` (bilinmiyor) bırakıldı ve kural kodu AÇIKÇA "None ise bu
  alt-koşulu atla" şeklinde yazıldı — yani `motor_rpm` bilinmediği için
  hiçbir zaman yanlışlıkla "RPM sıfır, motor arızalı" demiyor. Bunun
  yerine, motor arızası GERÇEK bir sinyale (uçağın `status` alanının,
  daha önce var olan hata-izolasyon mekanizması tarafından GERÇEKTEN
  `"ERROR"` yapılmasına) bağlandı — bu yüzden yukarıda bahsedilen küçük
  `main.py` değişikliği (takipçi hata verirse status=ERROR yapılsın)
  gerekli oldu.
- **GPS_LOST**: bu simülasyonda GPS sinyali kaybı diye bir kavram HİÇ
  MODELLENMİYOR. Sahte bir GPS-kaybı simülasyonu icat etmek yerine, bu
  alan her zaman "sağlıklı" (gps_fix=True) varsayıldı — yani GPS_LOST
  alarmı bu sürümde HİÇBİR ZAMAN tetiklenmeyecek. Bu KASITLI bir
  sınırlamadır (aşağıdaki bölüme bakın), uydurma bir alarm üretmemek
  için tercih edildi.
- **GEOFENCE_BREACH**: en dikkatli düşünülen alarm buydu, çünkü bu
  simülasyonda "operatörün izin verdiği operasyon alanı" diye ayrı bir
  kavram YOK. İki seçenek değerlendirildi: (1) uçuş planlaması sırasında
  kullanılan devasa arazi haritasının (tüm bir bölgeyi/ülkeyi kapsayan)
  sınırlarını kullanmak — ama bu o kadar geniş ki pratikte HİÇBİR ZAMAN
  aşılamaz, yani anlamsız/işe yaramaz bir kontrol olurdu; (2) kullanıcının
  HARİTADA GERÇEKTEN ÇİZDİĞİ yasak bölgeleri (no-fly zone) kullanmak — bu
  seçenek tercih edildi, çünkü bu veri zaten mission planlaması sırasında
  gerçek/somut olarak var oluyor. Yani GEOFENCE_BREACH, kullanıcının
  kendi çizdiği bir yasak bölgeye GERÇEKTEN girildiğinde tetiklenir;
  hiçbir bölge çizilmemişse bu alarm hiç tetiklenmez (uydurma bir "sınır"
  İCAT EDİLMEDİ).

### Bilinen/kasıtlı sınırlamalar

- `gpsFix` ve `motor_rpm` için bu sürümde GERÇEK bir sinyal YOK — GPS_LOST
  hiç tetiklenmez, motor arızası sadece dolaylı (status="ERROR") yoldan
  tetiklenir. İleride gerçek bir İHA'dan bu veriler gelmeye başlarsa,
  SADECE `kinematik/main.py`'deki `_build_telemetry_snapshot` fonksiyonu
  (ya da yeni bir adaptör) güncellenir — `alarms/` paketinin kendisi
  DEĞİŞMEZ.
- Backend'deki "legacy/yerel" (yani global rota-planlama veritabanı
  bulunamazsa devreye giren, ikinci sınıf/yedek) planlama yolunda
  `restricted_geometry` şu an aktarılmıyor (bu yol zaten bu prototipte
  neredeyse hiç kullanılmıyor, ana/aktif yol her zaman "global planlayıcı"
  yoludur) — istenirse ileride eklenebilir.

### Nasıl doğrulandı?

- `kinematik/` dizininden `python -m unittest alarms.test_alarms -v`
  çalıştırıldı — 15 testin 15'i de geçti (nominal/sağlıklı telemetride
  hiç alarm üretilmemesi, her alarmın doğru koşulda tetiklenmesi, aynı
  alarmın tekrar üretilmemesi, koşul kalkınca pasifleşmesi, yeniden
  tetiklenince yeni id/zaman damgası alması, `motor_rpm=None` iken sahte
  MOTOR_FAILURE üretilmemesi dahil).
- `kinematik/main.py` ve tüm `alarms/` dosyaları `python -m py_compile`
  ile sözdizimi hatası olmadığı doğrulandı.
- Backend süreci tamamen durdurulup (bu sırada Windows'ta, git-bash'in
  gördüğü PID ile gerçek Windows PID'inin ÖRTÜŞMEDİĞİ, eski bir
  "reloader" sürecinin arka planda hayatta kaldığı fark edildi — bu,
  `taskkill` ile gerçek Windows PID'leri bulunup temizlenerek çözüldü)
  tamamen temiz bir şekilde yeniden başlatıldı; `Application startup
  complete` mesajı hatasız görüldü.
- `GET /openapi.json` ile `/alarms/{mission_id}`'in gerçekten kayıtlı bir
  rota olduğu, `GET /alarms/olmayan-bir-id` ile de bizim özel 404
  mesajımızın (`"Mission bulunamadı veya henüz hazır değil."`) doğru
  döndüğü teyit edildi.
- Gerçek bir test mission'ı `POST /plan` ile dispatch edildi, `READY`
  olana kadar beklendi, birkaç saniye canlı telemetri akıtıldı (bu,
  `SwarmEngine.update()`'i — dolayısıyla yeni alarm değerlendirme kodunu
  — gerçek biçimde tetikledi), ardından `GET /alarms/{id}` sorgulandı:
  sonuç BOŞ LİSTE döndü (beklenen davranış — pil %100'den başlıyor, gerçek
  bir arıza/GPS kaybı/bölge ihlali yok, dolayısıyla HİÇBİR SAHTE ALARM
  üretilmedi) ve backend log'unda hiçbir hata/exception görülmedi.
- Frontend'de `npx vitest run` (165/165 test geçti), `npx oxlint src/`
  (hatasız), `npm run build` (başarıyla tamamlandı) çalıştırıldı.

---

## 2026-07-14 — SIM motorunun kaldırılması, statik (park hâlinde) uçak listesine geçiş

### Bu değişiklikten önce durum neydi?

Bu projede uzun süredir İKİ ayrı "motor" (veri kaynağı) bir arada
yaşıyordu: (1) "SIM" — tamamen frontend'de (tarayıcıda, JavaScript ile)
çalışan, uçakların konumunu/pilini/yakıtını/rüzgarını RASTGELE
sayılarla simüle eden bir motor; (2) gerçek Python backend'ine
(`kinematik/main.py`) bağlanan "WS" (WebSocket) motoru. Kullanıcı
arayüzünde bu ikisi arasında geçiş yapan bir "Data Source" (Veri Kaynağı)
düğmesi vardı. DAHA DA ÖNEMLİSİ: gerçek backend'e bağlı "WS" modu bile,
henüz bir göreve (mission) atanmamış — yani "bekleyen/park hâlindeki" —
uçakları göstermek için ARKA PLANDA hâlâ o sahte SIM motorunun bir
kopyasını çalıştırıyordu (çünkü backend'de "boşta bekleyen filo" diye bir
kavram yoktu, backend sadece bir mission planlandığında uçak üretiyordu).
Yani sistem artık gerçek backend'e bağlı olsa bile, kullanıcının hiç
görmediği bir yerde, hâlâ sürekli sahte rastgele veri (pil %80-100 arası
rastgele değer, rastgele rüzgar, vb.) üretiliyordu.

Backend (kinematik + planning) artık olgunlaşıp güvenilir çalışır hâle
geldiği için, kullanıcı sistemin SADECE frontend + kinematik + planning'den
oluşan, hiçbir "uydurma" veri İÇERMEYEN kompakt bir bütün olmasını istedi
ve bu temizliğin nasıl yapılacağının önce ANALİZ edilip adım adım bir plan
hâline getirilmesini, sonra da uygulanmasını istedi.

### Ne yapıldı?

- SIM motorunun kendisini oluşturan dosyalar TAMAMEN SİLİNDİ:
  `src/hooks/useSimulationEngine.js` (React hook — filo state'ini
  33 milisaniyede bir "tick" ile ilerleten ana SIM motoru) ve onun testi;
  `src/engine/simulationEngine.js` (SIM'in saf/React'tan bağımsız fizik
  adımı — hız/irtifa/pil jitter'ı, rota takibi, formasyon uçuşu, otomatik
  düşük-pil "üsse dönüş" mantığı) ve onun testi.
- SIM'in kullandığı, artık gereksiz kalan sahte-WebSocket altyapısı da
  silindi: `src/services/TelemetrySocket.js` (kendi başlık yorumunda bile
  "mock akış" olarak tanımlanan, gerçekte hiç çağrılmayan bir sahte
  WebSocket istemcisi) ve testi; `src/services/binaryTelemetryProtocol.js`
  (o sahte istemcinin kullandığı, MAVLink'i taklit eden özel bir binary
  format) ve testi; `scripts/mockWsServer.mjs` (yerel geliştirme sırasında
  sahte telemetri yayınlayan bir Node.js script'i) ve `package.json`'daki
  bunu çalıştıran `mock-ws` script'i ile `ws` npm bağımlılığı.
- Silinen dosyalardaki, ama HÂLÂ gerçek (SIM-dışı) tüketicileri olan birkaç
  parça yeni, küçük dosyalara TAŞINDI (kaybolmadılar): `TICK_MS`,
  `TRAIL_MAX` (bir uçağın ekranda bırakılan iz uzunluğu), `BATTERY_
  DRAIN_PER_TICK`/`FUEL_DRAIN_PER_TICK` (uçak detay panelindeki "tahmini
  menzil/pil ömrü" hesaplarında hâlâ kullanılan sabitler) ve
  `summarizeMissions` (görev ilerleme yüzdesini hesaplayan fonksiyon) yeni
  `src/engine/telemetryConstants.js` dosyasına taşındı; `WS_STATUS` enum'u
  (bağlantı durumu: IDLE/CONNECTING/OPEN/RECONNECTING/CLOSED/FAILED) yeni
  `src/services/wsStatus.js` dosyasına taşındı.
- `src/hooks/useHybridEngine.js` (backend'e bağlanan, gerçek görevleri
  yöneten ana React hook) YENİDEN YAZILDI: artık içeride SIM motorunun bir
  kopyasını ÇALIŞTIRMIYOR. Bunun yerine, "bekleyen/park hâlindeki" uçak
  listesini KENDİSİ, hiçbir "tick"/zamanlayıcı OLMADAN, doğrudan bir React
  ref'inde (bir JavaScript dizisi) tutuyor — buna "statik roster" (statik
  filo listesi) deniyor. Bu listedeki uçaklar üslerinde (İstanbul Atatürk
  / Adana) sabit, hareketsiz duruyor; hiçbir pil/yakıt/hız/rüzgar değeri
  KENDİLİĞİNDEN değişmiyor. Bir uçak seçilip bir hedefe gönderildiğinde
  (dispatch edildiğinde), bu statik listeden çıkarılıp gerçek backend
  mission'ının (WebSocket üzerinden gelen GERÇEK MAVLink konumlarının)
  yönettiği bir nesneye dönüşüyor — yani "uçuyor" görünen HER ŞEY artık
  gerçekten backend'in fizik motorundan geliyor, hiçbir zaman istemci
  tarafında uydurulmuyor.
- `src/services/TelemetryData.js`'teki uçak üretim fonksiyonları
  (`generateInitialAircraftData`, `makeAdditionalAircraft`) artık
  `Math.random()` ile rastgele hız/irtifa/eğim/yatış/pil/yakıt/yön/sinyal
  değeri ÜRETMİYOR — bunun yerine sabit, "parkta/hazır bekliyor" anlamına
  gelen değerler kullanıyor (hız/irtifa/eğim/yatış=0, pil/yakıt/sinyal=%100).
- Kullanıcı arayüzünde (`src/components/MapWindow.jsx` ve `SidePanel.jsx`)
  SIM/WS arasında geçiş yapan "Data Source" düğmesi TAMAMEN KALDIRILDI —
  artık tek bir veri kaynağı (gerçek backend) var, seçilecek bir şey yok.
  Backend bağlantı durumu göstergesi (Bağlı/Bağlanıyor/Başarısız), eskiden
  sadece "WS" modu seçiliyken görünürken, artık HER ZAMAN görünüyor.

### Alınan kararlar ve neden

- Kullanıcıya "bekleyen/park hâlindeki uçaklar nasıl gösterilsin?" diye
  soruldu, iki seçenek sunuldu: (a) hâlâ hafif bir simülasyon çalıştırıp
  görünüşte "canlı" ama sahte veri üretmeye devam etmek, (b) tamamen
  statik, sabit bir liste. Kullanıcı AÇIKÇA (b) "Statik roster"ı seçti —
  bu, "hiçbir uydurma veri" isteğiyle tam örtüşüyor.
- Kapsam netleştirilirken kullanıcı şunu da AÇIKÇA belirtti: "mock herhangi
  bir veri istemiyorum, kinematik telemetri verilerini zaten üretiyor" —
  yani temizlik SADECE frontend'in kendi ürettiği sahte veriyle sınırlı,
  backend'in KENDİ ürettiği gerçek telemetriye (`kinematik/main.py`'nin
  fizik motoruna) DOKUNULMAYACAK.
- Bu netleştirmeye dayanarak, `kinematik/main.py`'deki "legacy/yerel"
  (global rota-planlama veritabanı bulunamazsa devreye giren, bu
  prototipte neredeyse hiç kullanılmayan yedek) planlama kodu VE
  `planning/`'deki geliştirici-amaçlı (benchmark/diagnose/test) script'ler
  BİLİNÇLİ OLARAK kapsam dışı bırakıldı — bunlar "uydurma veri" değil,
  gerçek (şu an aktif kullanılmasa da) backend kodu.

### Nasıl doğrulandı?

`npx vitest run` ile TÜM frontend test paketi çalıştırıldı (165/165 test
geçti), `npx oxlint src/` ile lint kontrolü yapıldı (hatasız), `npm run
build` ile üretim derlemesi alındı (başarılı), backend (`uvicorn`) ve
frontend (`vite`) geliştirme sunucuları sıfırdan yeniden başlatılıp
tarayıcıda elle test edildi — "Data Source" düğmesinin kalktığı, uçak
sayısı seçicisinin her zaman aktif olduğu, üslerde hareketsiz/park hâlinde
uçakların göründüğü, seçilip gerçek bir backend görevine (Hedefe Git /
Rota / Çember At) gönderildiğinde her şeyin öncekiyle aynı şekilde
çalıştığı doğrulandı.
