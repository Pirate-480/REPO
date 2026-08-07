# Uçtan uca manuel test kontrol listesi — sistemdeki tüm özellikler

## Bağlam

Kullanıcı, bu GCS (UAV Ground Control Station) sistemindeki **tüm özelliklerin**
uçtan uca çalışıp çalışmadığını doğrulamak için elle yapması gereken testlerin
tam listesini istedi. Bu bir kod değişikliği değil, bir **QA kontrol listesi**
teslimatıdır — plan dosyasının kendisi nihai teslim edilecek belge.

Liste üç paralel araştırmayla derlendi:
1. Mevcut kod tabanı (backend `routes.py`/`timeline_store.py`/`flight_state.py`,
   frontend `SidePanel.jsx`/`MapWindow.jsx`/`MissionTimelineView.jsx`) — **güncel
   gerçek durum**.
2. `Code/docs/*.md` altındaki belgeler — bunların çoğu (`timeline-command-backend-spec.md`,
   `timeline-ui-interaction-contract.md`, `static-ground-operations.md`,
   `gcs-gercek-ozellik-envanteri.md`) **eski mimariyi** (`/commands`,
   `CommandService`, `/ground/*`) tarif ediyor — proto-1.0.0 migrasyonuyla bu
   uçlar `/timeline/tasks`, `/plan/*` ile değiştirildi. Doğruladım: `/ground/*`
   ve `/commands` artık kodda **yok**. Bu yüzden liste, doküman iddialarını değil
   **doğrudan okunan güncel kodu** esas alıyor; dokümanlarla çelişen noktalar
   "⚠️ doğrula" notuyla işaretlendi.
3. Bu oturumda bizzat üzerinde çalışılıp doğrulanmış üç özellik — sol sidebar
   daraltılmış buton boyutu, uçuş fazı/RTB görünürlüğü, uçak kümeleme — bunlar
   için ayrıntılı, adım adım test senaryoları eklendi (en yüksek regresyon
   riski, en taze kod).

`CHANGELOG.md` ve git log, Timeline/komut alt sisteminin yakın zamanda büyük
bir mimari göçten geçtiğini ("proto-1.0.0'ın mimarisine göç", ardından
"GO_TO_MARKER'ı geri yükle", "idempotency'i geri yükle", "REJECTED-vs-FAILED
ayrımını geri yükle" gibi bir dizi "restore" commit'i) gösteriyor — bu alan
listenin en ayrıntılı test edilmesi gereken bölümü.

## Ön koşul: çalışma modu

Normal test turu için **backend telemetri motoru** kullanılmalı (gerçekçi
uçuş fiziği + tüm komutlar çalışır, gateway/donanım gerekmez):

```
Code/frontend/.env.local:
VITE_TELEMETRY_ENGINE=backend
```

`powershell -ExecutionPolicy Bypass -File .\dev.ps1` ile başlatın (backend
:8000, frontend :5173). MAVLink gateway modu **ayrı bir test turu** olarak N
bölümünde ele alınıyor.

---

## A. Kurulum ve ortam

- [ ] `dev.ps1` preflight kontrolleri: venv/`node_modules` eksikken doğru hata
      mesajını veriyor mu?
- [ ] `.env.local` hiç yokken/`VITE_TELEMETRY_ENGINE` boşken: komutlar
      "disabled" görünüyor, hiçbir uçak hareket etmiyor (bilinen, belgelenmiş
      davranış — bug değil).
- [ ] `GET http://127.0.0.1:8000/health` — `route_core` bloğunda
      `regional_catalog`/`store` bilgisi, mission sayıları, worker pool,
      bellek istatistikleri dönüyor.
- [ ] `GET http://127.0.0.1:8000/debug/missions` canlı panel açılıyor,
      otomatik yenileniyor.
- [ ] `npm run test` (frontend), `pytest -q` (backend) mevcut haliyle
      hatasız geçiyor (bu oturumda 563/563 doğrulandı).

## B. Sol sidebar & HUD ayarları

- [ ] **Daraltılmış sidebar** (bu oturumda değiştirildi): sidebar'ı kapatın —
      Select/Ruler butonları, Zones/GCS/Routes/Targets/Measurements/Markers/
      Missions, Layers/Loiter, footer'daki HUD CFG butonu **50×50px**,
      ikonlar **22px**, ray genişliği **~70px** olmalı. Aktif bir butonda sol
      kenarda ince accent çubuğu görünmeli. Sağ sidebar'da (Swarm Monitor)
      aynı boyutlar geçerli mi kontrol edin.
- [ ] Sidebar'ı 1100px ve 680px altı pencere genişliğinde daraltıp
      genişletin — taşma/kırpılma olmamalı.
- [ ] Sol rayda: Assets (Zones/GCS/Routes/Targets/Measurements/Markers/
      Missions), Layers, Loiter, Alerts, Actions, Fleet kategorilerinin her
      biri açılıyor mu; her popup sürüklenebilir/yeniden boyutlandırılabilir
      mi; pozisyon/genişlik tarayıcı depolamasında kalıcı mı (sayfayı
      yenileyip kontrol edin)?
- [ ] **HUD CFG** panelini açın, her ayarı tek tek değiştirip etkisini
      gözlemleyin: Density (compact/comfortable), Accent (cyan/amber/green),
      Show Command/Bottom Hint, Show Map Orientation HUD, Edit Review Mode,
      Remember Popup Positions, Show Point Elevation, Alert Filter
      (info/warning/danger), Snap to Geometry, Drawing Geometry Mode,
      Enforce Drawing Boundary Rules, Pinpoint Camera Mode, Datum Mode
      (WGS84/EGM96/Combined), Map Mode (auto/online/offline), Prefer
      Regional Terrain, Terrain/Airport Region Filter, **Zoom Ceiling**
      (2-20 arası, slider+number senkron), **Aircraft Clustering** (cellPx
      16-120, minCount 2-10 — bu oturumda eklendi), Barometer (Auto/Manual
      QNH/STD).
  - [ ] Ayarları değiştirip sayfayı yenileyin — `localStorage`'da kalıcı mı?
- [ ] **Layers** popup'ı: her katmanı tek tek aç/kapat (zones, routes,
      targets, measurements, markers, gcs, gcsCoverage, airports, airspaces,
      coordinateGrid+labels, labels, trails, routeGuidance,
      aircraftClusters, swarmCentroids, fleetTrails) — haritada gerçekten
      gizlenip görünüyor mu? Planning/Ops/Clean preset'lerini deneyin.
- [ ] **Actions** popup: Select All, Select Alarmed, Select Low Battery, Open
      Report, Save/Load Drawings.
- [ ] **Fleet** hub: Aircraft/Swarms/GCS/Start Zones sekmeleri, sırala/filtrele/
      ara, çoklu seçim + toplu GCS/staging ataması + toplu enable/disable/
      delete, emniyet eşiği ayarları, doğrulama çatışma listesi, Recent
      Activity log.

## C. Harita çizim araçları

- [ ] **Rota çizimi**: ≥2 nokta, çift tık/Enter ile bitir, Backspace/Delete
      ile son noktayı geri al, Esc/sağ tık ile iptal. Yasak bölgeyle
      çakışan bir rota deneyin (kaçınma/planlama davranışı).
- [ ] **Bölge çizimi**: no-fly/restricted VE staging/ground-start; Enter/çift
      tıkla kapama, nokta geri alma, iptal, Terrain/Legacy sınır kuralı.
- [ ] **Hedef (Target) ve GCS yerleştirme**: haritaya tıkla, detay panelinde
      düzenle (ad/renk/önem/irtifa; GCS için kapsama halkası, callsign,
      comms range).
- [ ] **Ölçüm araçları**: Linear, Area, Circle — çiz, değeri (uzunluk/
      alan/yarıçap) kontrol et, sağ tık silme menüsü, uzak zoom'da
      persisted circle ölçümünün kenarının parçalanmadığını doğrula (bu
      oturumda düzeltildi).
- [ ] **Marker**: sadece orta-çift-tık bağlam menüsünden eklenir — ekleyip
      listede odaklan/sil.
- [ ] **Orta çift tık bağlam menüsü**: seçili uçakları noktaya gönder, yeni
      hedef/marker, daire/dikdörtgen/çokgen bölge, loiter-at-point
      (yarıçap/irtifa/AGL-MSL), iptal.
- [ ] **Düzenleme tutamaçları**: koordinat yazarak, pinpoint ile, sürükleyerek
      değiştir; sağ-tık-sürükle geri alır; snap-to-geometry açıkken mevcut
      geometriye hizalanıyor mu?
- [ ] **Edit Review Mode**: açıkken rota/bölge/ölçüm değişiklikleri taslakta
      tutuluyor mu; undo/redo, uygula/at/incelemeye devam et çalışıyor mu?
- [ ] Çizim dışa/içe aktarma: zone/route/target/marker/measurement JSON
      indir ve tekrar yükle — doğrulama hatalı dosyayı reddediyor mu?

## D. Seçim ve uçuş komutları

- [ ] Tekli tık seçim, Ctrl/Shift+tık ekle/çıkar, kutu (lasso) seçim.
- [ ] **FormationBar** komutları (seçim yapıp her birini deneyin): RTB, Edit
      Route, Hold/Loiter-in-place, Immediate Dive (onay modalı ile), Leave
      Swarm, Join Swarm, Create Swarm, Disband Swarm, formasyon modu
      değişimi (Echelon Right/Column/V/Crescent/Wall), Mission Ceiling
      (MSL) ayarı.
- [ ] Çift tık "Loiter Here" menüsü: circular/freeform/at-point loiter,
      Stop Loiter.
- [ ] Go To Target / Go To Point / Go To Marker butonları.
- [ ] **Dive prediction** butonu: SADECE görsel bir tahmin katmanı açar,
      gerçek `DIVE_NOW` komutu GÖNDERMEZ — açtığınızda uçağın rotasının
      DEĞİŞMEDİĞİNİ doğrulayın (yanlışlıkla dalış yaptırmadığını kontrol
      etmek kritik).
- [ ] TAXI/TAKEOFF/CLIMB: harita üzerinde çizerek (draw-path akışı) gönderin
      — uçak gerçekten taksi/kalkış/tırmanış hareketini yapıyor mu?
- [ ] Uçuş fazı sırası kısıtlarını test edin (bkz. F bölümü) — örn. havadaki
      bir uçağa TAXI/TAKEOFF göndermeyi deneyin, backend'in 409 ile
      reddettiğini doğrulayın.

## E. Uçuş fazı ve RTB görünürlüğü (bu oturumda eklendi)

- [ ] Bir mission başlatın, **Unit Details** panelinde "Flight Phase" ve
      "Active Command" satırlarının gerçek değerler gösterdiğini doğrulayın
      (GROUNDED/TAXIING/TAKING OFF/AIRBORNE/CLIMBING/LOITERING/DIVING).
- [ ] RTB gönderin — durum rozetinin "RETURNING TO BASE" gösterdiğini, harita
      ikon renginin RTB rengine döndüğünü, GCS panelindeki RTB sayacının
      arttığını doğrulayın.
- [ ] **GCS panelindeki "Airborne" sayısını** kontrol edin: yerde duran ama
      telemetrisi bağlı bir uçak artık yanlışlıkla "airborne" sayılmamalı;
      sadece gerçekten TAKING_OFF/AIRBORNE/CLIMBING/LOITERING/DIVING fazında
      olanlar sayılmalı.
- [ ] Timeline'dan LEAVE_SWARM/JOIN_SWARM gönderin (bkz. G) — backend "must
      be flying" gibi bir kısıtlama nedeniyle reddederse hata mesajının
      görev kaydına (`task.error`) ve harita bildirimine düştüğünü
      doğrulayın.
- [ ] Mock/MAVLink motorunda (bkz. N) aynı panel — `flightState` hiç
      gelmediği için eski `moving`/`rtb` sezgisine düşüp "Unavailable"
      göstermemeli, en azından EN ROUTE/IDLE/RETURNING TO BASE'e düşmeli.

## F. Uçak kümeleme (bu oturumda eklendi)

- [ ] 3+ uçağı ekranda sıkışık gösterecek şekilde uzaklaşın — küme ikonu
      (camgöbeği/gold uçak silueti) + sağ-üst köşesinde **yuvarlak beyaz
      baloncukta siyah sayı** görünmeli, sayı okunaklı olmalı.
- [ ] Küme ikonuna tıklayın — içindeki TÜM uçaklar seçilmeli (Unit Details
      çoklu seçim özeti açılmalı). Ctrl/Shift+tık ile ekle/çıkar.
- [ ] Bir rota üzerinde art arda dizilmiş 5-6 uçağı uzaklaştırıp tek bir dev
      kümeye DÖNÜŞMEDİĞİNİ (birden fazla küçük kümeye bölündüğünü)
      doğrulayın.
- [ ] Bir kümeyi 3 üyeden 2'ye düşürecek şekilde bir uçağı uzaklaştırın —
      kalan üyelerin çoğu aynıysa küme hemen dağılmamalı; tamamen farklı 2
      uçak yeni yakınlaşırsa küme OLUŞMAMALI.
- [ ] Kümedeki (seçili olmayan) bir uçağın iz/rota rehber çizgisinin
      gizlendiğini, seçince geri geldiğini doğrulayın.
- [ ] HUD CFG → Aircraft Clustering: cellPx ve minCount değerlerini
      değiştirip kümeleme davranışının canlı değiştiğini doğrulayın.
- [ ] Katmanlar popup'ından "aircraftClusters" kapatın — tüm tekil ikonlar
      anında geri gelmeli.
- [ ] (Mümkünse) 179°/-179° boylam yakınında iki uçak — rozet yanlış kıtaya
      düşmemeli.

## G. Komut Zaman Çizelgesi (Timeline) — **en yüksek regresyon riski**

- [ ] Timeline panelini açın; sürü/tekil-uçak satırlarını genişletin/
      daraltın; arama, durum filtre sekmeleri, zoom in/out/Fit.
- [ ] Her komut türünü **hem tekil uçak satırından hem sürü satırından** en
      az bir kez zamanlayın: TAXI, TAKEOFF, CLIMB, FOLLOW_ROUTE, LOITER,
      JOIN_SWARM, LEAVE_SWARM, GOTO_POINT, GOTO_TARGET, GOTO_MARKER,
      IMMEDIATE_DIVE, RTB, REFORM.
  - [ ] GOTO_TARGET/GOTO_MARKER için harita seçici (location picker) ile
        mevcut bir hedef/marker seçin VEYA "haritaya git" akışını deneyin.
  - [ ] LEAVE_SWARM için onay checkbox'ı işaretlenmeden "Queue" butonunun
        hata verdiğini doğrulayın.
- [ ] Görev yaşam döngüsünü izleyin: QUEUED → READY (zamanı gelince) →
      DISPATCHING (claim) → PLANNED/EXECUTING → COMPLETED/FAILED/REJECTED.
  - [ ] Aynı uçak/zaman dilimini çakıştıran ikinci bir görev zamanlayın —
        WAITING durumuna düşüp `wait_reason` gösterdiğini doğrulayın;
        çakışan görev bitince otomatik READY'e döndüğünü kontrol edin.
- [ ] Bir görevi sürükleyerek yeniden zamanlayın (sadece QUEUED/READY/
      WAITING iken düzenlenebilir olmalı) ve sağ tıkla iptal edin.
- [ ] Aynı komutu idempotency ile iki kez göndermeyi deneyin (varsa çift
      gönderim koruması).
- [ ] Timeline'ı kapatıp tekrar açın / sayfayı yenileyin — geçmiş görevler
      ve durumları kayboluyor mu yoksa kalıcı mı?

## H. Sürü (swarm) yönetimi

- [ ] ≥2 uçak seçip **Create Swarm** — backend kabulünden SONRA yerel Fleet
      aynasının güncellendiğini doğrulayın.
- [ ] Lider/backup lider seçimi, üye çıkarma, tüm sürüyü dağıtma.
- [ ] **SwarmSwapModal** (iki taraflı üye takası) — ⚠️ dokümanlara göre
      `swapSwarmMembership()` "not implemented" dönüyor olabilir; bunun hâlâ
      böyle olup olmadığını doğrulayın (hata mesajı/no-op bekleniyor).
- [ ] Tek yönlü üye taşıma (bir sürüden diğerine) — Timeline'daki JOIN_SWARM
      ile aynı sonucu mu veriyor kontrol edin.
- [ ] Swarm Roster ve Swarm Details panelleri, swarm centroid haritada
      doğru konumda mı?

## I. Backend API (curl/Postman ile veya `/debug/missions` üzerinden)

- [ ] `POST /plan` — yeni mission, `mission_id` dönüyor.
- [ ] `GET /plan/status/{id}` — READY/ACCEPTED/FAILED/REJECTED/EXPIRED/
      NOT_FOUND durumlarını gözlemleyin (bir mission'ı bitirip 300s+ bekleyip
      EXPIRED/eviction'ı test edin — `mission-memory-retention-implementation.md`'de
      tarif edilen davranış).
- [ ] `POST /plan/reform/{id}`, `POST /plan/dive/{id}`, `POST /plan/leave/{id}`,
      `POST /plan/join/{id}` — her biri için legal/illegal flight-state
      geçişini test edin (bkz. aşağıdaki tablo — yanlış fazdan denemek 409
      dönmeli).
- [ ] `GET /plan/telemetry-extra/{id}` — `flightState`/`activeCommandType`
      alanlarının doğru geldiğini doğrulayın (bu oturumda eklendi).
- [ ] `GET/POST /sim/time` — hız çarpanı (0.1x-50x) ve pause; pause iken hem
      fizik hem Timeline saatinin durduğunu doğrulayın.
- [ ] `/timeline/tasks` CRUD + `/claim` + `/complete` — G bölümündeki UI
      testleriyle örtüşür, ayrıca doğrudan API'den de deneyin.
- [ ] `GET /debug/missions`, `/debug/missions/{id}/packets`,
      `/debug/missions/{id}/physics`, `/debug/architecture`.
- [ ] Mission WebSocket'i (`/ws/telemetry/{id}`) kapatıp tekrar açın —
      bağlantı kesikken mission ilerlemesinin durduğunu (sadece açık bir
      telemetri istemcisi varken sim'in ilerlediğini) doğrulayın.

### Uçuş fazı geçiş tablosu (yanlış sıra testleri için)

| Komut | Geçerli kaynak faz | Yeni faz |
|---|---|---|
| TAXI | GROUNDED, TAXIING | TAXIING |
| TAKEOFF | GROUNDED, TAXIING | TAKING_OFF |
| CLIMB | AIRBORNE, LOITERING, CLIMBING | CLIMBING |
| FOLLOW_ROUTE/GOTO_*/RTB/REFORM/JOIN_SWARM | AIRBORNE, LOITERING, CLIMBING | AIRBORNE |
| LOITER/LEAVE_SWARM | AIRBORNE, LOITERING, CLIMBING | LOITERING |
| IMMEDIATE_DIVE | AIRBORNE, LOITERING, CLIMBING | DIVING |

TAKING_OFF/DIVING hiçbir komutun kaynağı olamaz — kendiliğinden tamamlanmalı.

## J. Detay panelleri (varlıklar)

- [ ] Zone/GCS/Route/Target/Measurement/Marker/Mission/Aircraft/Unit Details
      panellerinin her birini açıp TÜM alanları düzenleyin, kaydedin,
      sayfayı yenileyip kalıcı olduğunu doğrulayın.
- [ ] Aircraft Details: iki adımlı silme (yanlışlıkla tek tıkla silinmiyor
      mu?).
- [ ] Zone Details: grid/line/column/ring otomatik yerleşim desenlerinin
      her birini deneyin; staging zone'u statik ground staging'e bağlayın.
- [ ] Mission Route Edit paneli: aktif bir mission'ın rotasına nokta ekle/
      sil/sırala/koordinat değiştir — yeni bir backend dispatch tetikliyor
      mu?

## K. Alarmlar

- [ ] Backend'in 9 alarm kuralını `/debug/inject/{mission_id}` ile
      (MOTOR_FAILURE/GPS_LOSS/BATTERY_DROP) tetikleyin — Alerts popup'ında
      ve Actions menüsünde (Select Alarmed) göründüğünü doğrulayın.
- [ ] Alarmı `CLEAR` ile temizleyin — listeden kalkıyor mu?
- [ ] Geofence/collision/separation ihlali oluşturup uçak ikonunun/panelinin
      tepkisini gözlemleyin.

## L. Kayıt, rapor, dışa/içe aktarma

- [ ] Fleet workspace export/import (`gcs-fleet-workspace` JSON) — tam
      round-trip.
- [ ] Toplu aircraft JSON import (şablon indir → doldur → yükle).
- [ ] Black box raporu: modalda özet + JSON indirme.
- [ ] **Mission History/Replay paneli** — ⚠️ CHANGELOG bu özelliğin
      kaldırıldığını söylüyor ama kodda `MissionHistoryPanel.jsx` hâlâ
      mevcut görünüyor; **önce panelin gerçekten erişilebilir olup
      olmadığını doğrulayın**, varsa filtre/oynat-durdur/hız/zaman sürgüsünü
      test edin.
- [ ] **Live Camera kartı** — ⚠️ aynı şekilde kaldırıldığı iddia ediliyor;
      mevcutsa araç değiştirme (sağ tık/prev-next), çift tık tam ekranı test
      edin. Bunun gerçek video DEĞİL telemetri tabanlı bir kart olduğunu
      unutmayın.

## M. Görsel/HUD tutarlılık

- [ ] `sidebar-popup-visual-system.md`'e göre: teal SADECE seçili/odak/
      birincil, amber SADECE uyarı, kırmızı SADECE kritik/yıkıcı eylem
      için kullanılıyor mu (renk karışıklığı olmamalı)?
- [ ] Yıkıcı eylemler (sil, disband, cancel) onay istiyor mu?

## N. MAVLink gateway modu — ayrı test turu

`.env.local`'de `VITE_TELEMETRY_ENGINE` satırını kaldırın/yorum satırı yapın,
`VITE_MAVLINK_COMMANDS_ENABLED=true` ekleyin, `dev.ps1 -Gateway -FakeVehicle`
ile başlatın.

- [ ] Fake vehicle'dan gelen HEARTBEAT/GLOBAL_POSITION_INT ile uçak haritada
      görünüyor mu?
- [ ] Bu modda **RTB/Immediate Dive/Leave-Join Swarm/Taxi-Takeoff-Climb
      komutlarının devre dışı** olduğunu (backend motoruna özgü) doğrulayın
      — sadece Go to Target/Route/Loiter/RTB gerçek MAVLink komutu olarak
      gönderilmeli.
- [ ] Komut ACK/timeout/retry akışını gözlemleyin (DevTools/gateway logu).
- [ ] Gateway'i kapatıp yeniden başlatın — otomatik yeniden bağlanma
      (exponential backoff) çalışıyor mu?
- [ ] Birden fazla tarayıcı sekmesi açıp aynı gateway'e bağlanın — ikisi de
      aynı telemetriyi görüyor mu (broadcast)?

## O. Performans / kararlılık spot-check'leri

- [ ] `GET /debug/performance` — `sim_tick_wall_ms`, `telemetry_*_ms`
      alanları makul mü?
- [ ] Arka arkaya birden fazla `/plan` isteği gönderin — `timing.queue_wait_ms`
      sıraya girdiklerini gösteriyor mu (tek worker pool)?
- [ ] Backend'i yeni başlattıktan hemen sonraki ilk plan isteği ile ikinci
      (aynı bölge) istek arasındaki süre farkını karşılaştırın (soğuk/sıcak
      önbellek).
- [ ] Uzun süre (birkaç dakika) 5+ mission'ı paralel çalıştırıp bellek
      büyümesini `/health`'teki `mission_retention`/memory alanlarından izleyin.

---

## Notlar

- Bu liste tek bir oturumda uçtan uca koşulamayacak kadar büyük — bölümleri
  şu SIRAYLA takip edin (kurulumdan başlayıp en riskli/taze koda, oradan
  geniş kapsamlı mevcut özelliklere, en sonda ayrı-oturum gerektirenlere):
  1. **A** — Kurulum ve ortam (sistem ayakta mı, testler geçiyor mu)
  2. **E** — Uçuş fazı ve RTB (bu oturumda değişti, en kırılgan)
  3. **F** — Uçak kümeleme (bu oturumda değişti)
  4. **G** — Komut Zaman Çizelgesi/Timeline (en büyük, en yüksek regresyon riski)
  5. **D** — Seçim ve uçuş komutları (FormationBar — Timeline'dan bağımsız yol)
  6. **C** — Harita çizim araçları
  7. **B** — Sidebar & HUD ayarları
  8. **H** — Sürü (swarm) yönetimi
  9. **J** — Detay panelleri
  10. **I** — Backend API (curl ile, isteğe bağlı/geliştirici testi)
  11. **K** — Alarmlar
  12. **L** — Rapor/dışa-içe aktarma
  13. **M** — Görsel/HUD tutarlılık
  14. **N** — MAVLink gateway modu — **ayrı bir oturumda** yapın (`.env.local`
      değiştirip backend'i yeniden başlatmanız gerekiyor)
  15. **O** — Performans/kararlılık — en son, sistem bir süre çalıştıktan sonra
- ⚠️ işaretli maddeler doküman-kod çelişkisi taşıyor — test sırasında hangisi
  doğruysa not düşün, ileride dokümanı güncellemek gerekebilir.
