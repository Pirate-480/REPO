# GCS Gerçek Özellik Envanteri — Adım 0

**Durum:** Kod tabanından çıkarılmış envanter; akış/UML/use-case bölümleri henüz yazılmadı. Bu belge, Adım 0 onayından sonra aynı dosyada genişletilecektir.

## İnceleme yöntemi ve sınır

Bu envanter dokümanlardaki hedef mimariye göre değil, doğrudan React bileşenleri, hook'lar, store'lar, FastAPI endpoint'leri, komut yürütme döngüsü, proxy adaptörü ve gateway kaynak kodu okunarak hazırlanmıştır. "Uygulandı" ifadesi kodda kullanıcı tarafından erişilebilen bir yol bulunduğunu; "kısmi" ifadesi arayüz/sözleşme bulunduğu ancak yürütmenin eksik olduğunu belirtir.

**Ana kaynaklar:** `frontend/src/components/MapWindow.jsx:1-1877`, `frontend/src/components/SidePanel.jsx:1-2449`, `frontend/src/hooks/useTelemetrySocket.js:1-464`, `frontend/src/hooks/useBackendTelemetryEngine.js:1-924`, `backend/kinematik/main.py:2144-3204`, `backend/kinematik/command_service.py:21-430`.

## 0.1 Harita kabuğu, paneller ve genel etkileşim

- **[Uygulandı] Cesium 2.5D/3D harita ve React operatör kabuğu.** `MapWindow` tek Cesium viewer'ı kurar; uçak, çizim, GCS, hedef, hava sahası, havalimanı, katman ve detay panellerini aynı çalışma alanında orkestre eder. `useCesiumViewer`, `AircraftLayer`, `CesiumLabelOverlay` yüksek frekanslı harita çizimini React panel katmanından ayırır. Kaynak: `MapWindow.jsx:1-150,1271-1482`; `hooks/useCesiumViewer.js`; `components/AircraftLayer.jsx`; `components/CesiumLabelOverlay.jsx`.
- **[Uygulandı] Sol araç rayı ve açılır çalışma pencereleri.** Ray daraltılıp genişletilebilir; Assets, Layers, Loiter, History, Alerts, Actions ve Fleet ayrı sürüklenebilir/yeniden boyutlandırılabilir `SidebarPopup` pencereleri açar. Pencere konumları ve genişlikleri tarayıcı depolamasında saklanır. Kaynak: `SidePanel.jsx:80-94,174-250,503-1035`; `SidebarPopup.jsx`; `SidebarCollapseButton.jsx`.
- **[Uygulandı] Sağ Swarm Monitor.** Seçili sürüler/uçaklar için grup seçimi, birimi inceleme, sağ paneli daraltma, seçim temizleme ve ayrı detay popup'larını açma vardır. Kaynak: `MapWindow.jsx:1122-1268`; `SwarmRosterPanel.jsx`; `SwarmDetailsPanel.jsx`; `UnitDetailsPanel.jsx`.
- **[Uygulandı] Popup sabitleme/fokus/kapama.** Uçak ve sürü inceleme pencereleri sabitlenebilir; birden fazla inceleme penceresi arasında odak değiştirilebilir. Kaynak: `MapWindow.jsx:100-139,1191-1268`; `SidebarPopup.jsx`.
- **[Uygulandı] Bildirim ve hata toast'ları.** Çizim/fleet içe aktarma hataları, işlem sonuçları ve uygulama uyarıları kapatılabilir toast olarak gösterilir. Kaynak: `MapWindow.jsx:1816-1874`; `hooks/useNotice.js`.
- **[Uygulandı] Kamera görünümü.** Alt sağdaki Live Camera kontrolü kamera kartını açar; kartta araç seçimi, önceki/sonraki araç, harita-kamera görünümü değiştirme, sağ tıkla sonraki araç ve çift tıkla tam ekran bulunur. Bu görüntü telemetri temelli UI kartıdır; gerçek video akışı değildir. Kaynak: `components/CameraFeed.jsx:124-332`; `MapWindow.jsx:1810-1813`.

## 0.2 Seçim, harita araçları ve bağlam menüleri

- **[Uygulandı] Tekli/çoklu uçak seçimi.** Sol raydaki Select aracı, uçak simgesine tıklama, sürü satırından grup seçimi, seçime ekleme/çıkarma ve seçim temizleme desteklenir. Kaynak: `hooks/useSelection.js:7-55`; `MapLasso.jsx`; `MapWindow.jsx:1038-1054,1149-1176`.
- **[Uygulandı] Lasso/kutu seçimi.** Harita üzerinde sürükle seçimi uçak kümesini belirler. Kaynak: `components/MapLasso.jsx`; `hooks/useLeftClickTool.js`; `hooks/useMapInteractions.js:14-191`.
- **[Uygulandı] Rota çizimi.** En az iki waypoint ile rota oluşturulur; tıklama ile nokta ekleme, çift tık/Enter ile bitirme, Backspace/Delete ile son noktayı geri alma ve Esc/sağ tıkla iptal vardır. Kaydedilen rota yasak bölgelerle çakışmada önce frontend kaçınma, uygun olduğunda backend SkyPath planlaması kullanır. Kaynak: `components/RouteDrawLayer.jsx:19-326`; `hooks/useRouteTool.js:41-237`.
- **[Uygulandı] Bölge çizimi.** No-fly/restricted ve staging/ground-start bölgesi çizilebilir; Enter/çift tıkla kapatma, nokta geri alma, iptal, geometri doğrulama ve Terrain/Legacy sınır kuralı seçenekleri vardır. Kaynak: `components/ZoneDrawLayer.jsx:37-460`; `hooks/useZoneTool.js:20-101`; `config/zoneKinds.js`.
- **[Uygulandı] Hedef ve GCS yerleştirme.** Target veya GCS aracı etkinleştirilir, harita tıklamasıyla kayıt oluşur, sonra detay penceresinde düzenlenir. Kaynak: `components/TargetLayer.jsx:22-72`; `components/GcsLayer.jsx:52-120`; `hooks/useTargetTool.js:13-47`; `hooks/useGcsTool.js:12-50`.
- **[Uygulandı] Ölçüm araçları.** Linear, Area ve Circle ölçümü; çizim kontrolü, alan/uzunluk/yarıçap hesabı, nokta geri alma, klavye ile bitirme ve iptal bulunur. Ölçüme sağ tık silme menüsü açar. Kaynak: `SidePanel.jsx:49-51,555-583`; `components/MeasureLayer.jsx:139-650`; `MeasurementDeleteMenu.jsx:1-44`.
- **[Uygulandı] Orta çift tık harita bağlam menüsü.** Seçili uçakları noktaya gönderme, yeni hedef, marker, daire/dikdörtgen/çokgen bölge, konumda loiter ve iptal seçenekleri vardır. Loiter için yarıçap, irtifa ve AGL/MSL seçilir. Kaynak: `components/ContextActionMenu.jsx:23-220`; `components/MapCommandPanel.jsx:1-74`; `hooks/usePointerActions.js:31-125`.
- **[Uygulandı] Düzenleme tutamaçları ve pinpoint.** Açık route/zone/measurement noktasının koordinatı yazılarak, haritadan pinpoint ile veya sürüklenerek değiştirilir; sağ tık sürüklemeyi geri alır. Noktalar snapping etkinse mevcut geometriye hizalanabilir. Kaynak: `components/DrawingEditHandlesLayer.jsx:76-464`; `PinpointCaptureLayer.jsx:18-45`; `PointCoordinateList.jsx:18-260`; `engine/snapGeometry.js`.
- **[Uygulandı] Taslak inceleme/undo/redo.** Edit Review Mode açıkken rota, bölge ve ölçüm değişiklikleri taslakta tutulur; undo/redo, uygula/at/incelemeye devam et seçenekleri vardır. Kaynak: `hooks/useDraftEditSession.js:28-101`; `EditReviewControls.jsx`; `EditComparisonModal.jsx`; `MapWindow.jsx:1667-1784`.

## 0.3 Varlıklar ve detay pencereleri

- **[Uygulandı] Zones listesi ve Zone Details.** Bölge listesi konuma gitme/silme sağlar. Details: ad, ikon, renk, filled/hatched görünüm, kapasite/minimum ayrım/sınır marjı/footprint, kalkış yönü, öncelik, grid-line-column-ring yerleşim deseni, notlar, uçak/sürü atama ve otomatik yerleştirme sunar. Staging zone ayrıca backend statik ground staging bağlantısı seçebilir. Kaynak: `SidePanel.jsx:702-722`; `ZoneDetailsPanel.jsx:196-390`; `engine/startZonePlacement.js`; `components/GroundInfrastructureLayer.jsx`.
- **[Uygulandı] GCS listesi ve GCS Details.** GCS eklenir/düzenlenir/silinir, haritada odaklanır veya yeniden konumlandırılır; ad/callsign, operational state, designation, kapsama ve haberleşme menzili, notlar ile uçak/sürü atamaları düzenlenir. Haritada kapsama halkası gösterilebilir. Kaynak: `SidePanel.jsx:713-722`; `GcsDetailsPanel.jsx:81-240`; `GcsLayer.jsx:52-120`.
- **[Uygulandı] Routes listesi ve Route Details.** Rota adı, waypoint koordinat/irtifası, nokta ekleme-silme-sıralama, ters çevirme, preflight uyarıları, haritada odak, seçili uçaklara gönderme, kaydetme/silme sunulur. Kaynak: `SidePanel.jsx:723-746`; `RouteDetailsPanel.jsx:1-220`; `PointCoordinateList.jsx`.
- **[Uygulandı] Targets listesi ve Target Details.** Hedef ad, renk, önem seviyesi, irtifa/datum düzenlenir; hedefe odaklanma, seçili uçakları hedefe gönderme, kaydetme/silme vardır. Kaynak: `SidePanel.jsx:779-792`; `TargetDetailsPanel.jsx:90-160`; `TargetGoToButton.jsx`.
- **[Uygulandı] Measurements ve Markers.** Ölçüm listesi/odak/silme; detayda tür, hesaplanan değer, nokta ve circle yarıçapı düzenlenebilir. Marker'lar orta çift tık menüsünden eklenir, listede odaklanıp silinir. Kaynak: `SidePanel.jsx:793-810`; `MeasurementDetailsPanel.jsx:1-224`; `MarkerLayer.jsx`.
- **[Uygulandı] Missions listesi ve canlı rota düzenleme.** Aktif mission kartı hedef, uçak sayısı, ilerleme ve ETA gösterir. Seçim tek aktif mission'a aitse Route Edit paneli waypoint ekleme/silme/sıralama/koordinat değişimini yeni backend dispatch olarak uygular. Kaynak: `SidePanel.jsx:812-827`; `MissionRouteEditPanel.jsx:1-129`; `hooks/useBackendTelemetryEngine.js:827-906`.
- **[Uygulandı] Aircraft Details.** Yeni/düzenlenen uçakta isim, callsign, tip, MAVLink system ID, başlangıç konumu/başlık/irtifa, emniyet parametreleri, GCS/staging/sürü ataması, operational state, enabled ve notlar düzenlenir; konuma gitme ve iki adımlı silme vardır. Kaynak: `AircraftConfigPanel.jsx:133-326`.
- **[Uygulandı] Unit Details.** Birim telemetrisi, hedefe mesafe seçimi, aktif mission bilgisi, merkeze alma, takip, sürü değiştirme penceresi ve önceki/sonraki birim gezintisi gösterilir. Kaynak: `UnitDetailsPanel.jsx:286-455`; `SwarmSwapModal.jsx`.

## 0.4 Uçuş ve görev operasyonları

- **[Uygulandı, çalışma moduna bağlı] Hedefe gönderme.** Gerçek MAVLink modunda `MAV_CMD_DO_REPOSITION`; backend simülasyon modunda `POST /plan` ile yeni SkyPath mission dispatch edilir. Kaynak: `useTelemetrySocket.js:280-329`; `useBackendTelemetryEngine.js:496-747`.
- **[Uygulandı, çalışma moduna bağlı] Rota gönderme.** Gerçek MAVLink modunda waypoint mission upload + `MISSION_START`; backend modunda SkyPath planlama ve mission WebSocket telemetrisi. Kaynak: `useTelemetrySocket.js:331-366`; `useBackendTelemetryEngine.js:496-717`; `backend/kinematik/main.py:2216-2245`.
- **[Uygulandı, çalışma moduna bağlı] Circular ve freeform loiter; loiter durdurma.** Gerçek MAVLinkte `DO_ORBIT` veya kapalı rota upload; backend simülasyonda circular orbit veya bir kez kapalı rota dispatch edilir. Stop loiter mevcut konuma yönlendirir. Kaynak: `SidePanel.jsx:1567-1617`; `useTelemetrySocket.js:368-423`; `useBackendTelemetryEngine.js:751-792`.
- **[Uygulandı, çalışma moduna bağlı] RTB ve Hold Position.** MAVLinkte `NAV_RETURN_TO_LAUNCH`; backend modunda atanmış GCS konumuna yeni mission dispatch edilir. Hold Position backend modunda seçimin bulunduğu yerde küçük loiter oluşturur. Kaynak: `FormationBar.jsx:87-90`; `useTelemetrySocket.js:366-375`; `useBackendTelemetryEngine.js:794-906`.
- **[Uygulandı, yalnızca görsel] Dive prediction.** Üst komut çubuğu seçili birim için dalış etkisi tahmin katmanını açıp kapatır; bu, `DIVE_NOW` backend komutunu yürütmez. Kaynak: `FormationBar.jsx:80-86`; `DivePredictionLayer.jsx`; `engine/divePrediction.js`.
- **[Uygulandı] Formasyon seçimi.** Çoklu seçimde formasyon modları seçilir; backend simülasyonu kalkışta LINE, seyirde seçili formasyon ve terminal yaklaşımda tekrar LINE davranışı üretir. Kaynak: `FormationBar.jsx:49-64`; `backend/kinematik/formation.py`; `backend/kinematik/main.py:1382-1700`.
- **[Uygulandı] Yer operasyon altyapısı.** Backend statik staging apron, dört park slotu, taxi graph, hold-short ve runway sunar; frontend bunları haritada çizer ve staging zone ile eşleyebilir. Uçak staging'e alınabilir, TAXI ve TAKEOFF komutları işlemler ve faz olayları üretir. Kaynak: `ground_operations.py:20-330`; `main.py:2144-2160,3115-3178`; `GroundInfrastructureLayer.jsx`; `MapWindow.jsx`.

## 0.5 Command Timeline

- **[Uygulandı] Zaman çizelgesi arayüzü.** Expander paneli global backend command event akışını poll eder; zaman eksenini yatay kaydırır, sürü satırını açarak üyeleri gösterir, geçmiş eventleri gözlemletir. Kaynak: `ExpanderPanel.jsx:1-250`; `proxy/backendAdapter/backendMissionClient.js:298-343`.
- **[Uygulandı] Komut oluşturma, JSON parametreleri, sağ tıkla ekleme ve sürükle-bırak ile yeniden zamanlama.** Komut paleti, hedef lane üzerinde sağ tıkla açılır; JSON parametreleri doğrulanmak üzere `POST /commands` gönderilir. Zaman blokları sürüklenince `PATCH /commands/{id}` çağrılır; iptal endpoint'i de backendde vardır. Kaynak: `ExpanderPanel.jsx:11-245`; `command_service.py:160-430`; `main.py:2162-2215`.
- **[Uygulandı: sözleşme/kuyruk] On komut türü:** TAXI, TAKEOFF, CLIMB, FOLLOW_ROUTE, JOIN_SWARM, LEAVE_SWARM, GO_TO_POINT, GO_TO_TARGET, DIVE_NOW, RETURN_TO_RUNWAY. Her tip Pydantic parametre modeliyle doğrulanır; idempotency anahtarı, state version, schedule, cancel ve event log vardır. Kaynak: `command_service.py:21-195,250-430`.
- **[Kısmi — kritik fark] Komut yürütme kapsamı.** Simülasyon döngüsü `process_due()`dan sonra yalnızca `TAXI` ve `TAKEOFF` için `GroundOperationsService` çağırır. CLIMB, FOLLOW_ROUTE, JOIN_SWARM, LEAVE_SWARM, GO_TO_POINT, GO_TO_TARGET, DIVE_NOW ve RETURN_TO_RUNWAY `EXECUTING` durumuna geçebilir ancak bunları physics/SkyPath/swarm kayıtlarına bağlayan handler kodda yoktur. Kaynak: `main.py:3115-3145` ve `command_service.py:398-415`.

## 0.6 Fleet ve sürü yönetimi

- **[Uygulandı] Fleet Management hub.** Tablolu/tab'sız görünüm, isim/system ID/durum sıralama-filtre, arama, uçak-GCS-staging toplu ataması, toplu enable/disable/delete, emniyet eşikleri ve doğrulama conflict listesi vardır. Kaynak: `SidePanel.jsx:857-920,2137-2360`; `fleetStore.js:104-314`; `engine/fleetValidation.js`.
- **[Uygulandı] Sürü oluşturma ve yönetme.** En az iki seçili uçakla modal üzerinden backend `SwarmRegistry` kaydı oluşturulur; yerel Fleet aynası ancak backend kabulünden sonra güncellenir. Lider/backup leader seçme, üye çıkarma, tüm sürüyü dağıtma, isim/formasyon/GCS/staging/limit ayarları vardır. Kaynak: `SwarmCreateModal.jsx`; `SwarmDetailsPanel.jsx:50-225`; `useFleetAwareEngine.js:100-240`; `swarm_registry.py:18-250`; `main.py:2269-2352`.
- **[Kısmi] Sürü üyeliği transferi.** Bir üyeyi kaynak sürüden hedef sürüye atomik taşıyan backend endpoint ve `moveSwarmMember` vardır. Buna karşılık `swapSwarmMembership()` açıkça "not implemented" döndürür; SwarmSwapModal'ın çift taraflı takası tamamlanmış özellik değildir. Kaynak: `useFleetAwareEngine.js:171-202`; `main.py:2269-2278`; `swarm_registry.py`.
- **[Uygulandı] Başlangıç/staging yerleşimi.** Zone detayından otomatik grid/line/column/ring yerleştirme yapılır; statik ground link seçilmişse atanan uçaklar backend staging endpoint'ine de gönderilir. Kaynak: `ZoneDetailsPanel.jsx:276-390`; `MapWindow.jsx` içindeki `autoPlaceStartZone`; `ground_operations.py`.

## 0.7 Katmanlar, HUD ve coğrafi veri ayarları

- **[Uygulandı] Layer presets ve tekil katman görünürlüğü.** Planning/Ops/Clean presetleri ile zones, routes, targets, measurements, markers, GCS, coverage, fleet conflicts, center of mass, airports, airspace, grid, labels, trails, guidance ve traffic clusters açılıp kapatılır/izole edilir. Kaynak: `SidePanel.jsx:151-170,747-778,1830-1985`; `MapWindow.jsx:1312-1470`.
- **[Uygulandı] HUD CFG.** Display density, accent color, panel görünürlüğü, edit review, Terrain/Legacy geometri, boundary rule, pinpoint camera, point elevation, popup pozisyonu, WGS84/EGM96/combined datum, auto/online/offline harita, terrain bölge tercihi/zoom ceiling, QNH ve alert filtreleri ayarlanır ve saklanır. Kaynak: `SidePanel.jsx:1219-1510`; `config/hudConfig.js`; `hooks/useVerticalDatum.js`; `engine/regionFilter*.js`.
- **[Uygulandı] Havalimanı/hava sahası/grid katmanları.** Havalimanı verileri worker ile yüklenir, kamera ölçeğine göre işaret/etiket gösterilir ve tıklanınca tooltip açılır. Hava sahası poligonları, enlem-boylam gridi ve label katmanları görünürlük ayarına bağlıdır. Kaynak: `AirportLayer.jsx`; `AirspaceLayer.jsx`; `GraticuleLayer.jsx`; `engine/airportData.js`; `engine/airspaceData.js`.
- **[Uygulandı] Harita üstü operasyon katmanları.** AircraftLayer araç simgeleri, izler, seçim ve cluster görünümünü; MissionRouteLayer plan/izlenen mission hattını; FleetConflictLayer doğrulama çatışmalarını; SwarmCentroidLayer sürü merkezini; TargetPingLayer ve TargetGoToButton hedef/komut ipuçlarını; GroundInfrastructureLayer apron/taksi/runway'i render eder. Bunlar yeni işlev açmaz, yukarıdaki araçların harita temsilleridir. Kaynak: components/AircraftLayer.jsx, MissionRouteLayer.jsx, FleetConflictLayer.jsx, SwarmCentroidLayer.jsx, TargetPingLayer.jsx, TargetGoToButton.jsx, GroundInfrastructureLayer.jsx.; MapWindow.jsx:1329-1472.
- **[Uygulandı] Ortak form/panel yardımcıları.** ConfigSectionPager çoklu/tek sayfa ayar düzenini, DisclosureSection açılır ayar bölümlerini, DetailFormRow ve PointCoordinateList ayrıntı formlarını; ErrorBoundary render hatasını kullanıcıya gösterir. Kaynak: ConfigSectionPager.jsx; DisclosureSection.jsx; PointCoordinateList.jsx; ErrorBoundary.jsx.

## 0.8 Kayıt, dışa/içe aktarma ve raporlama

- **[Uygulandı] Çizim dışa/içe aktarma.** Zone/route/target/marker/measurement JSON olarak indirilir ve doğrulanarak yüklenir. Kaynak: `hooks/useDrawingFileIO.js:8-45`; `store/drawingStore.js:81-147`.
- **[Uygulandı] Fleet workspace dışa/içe aktarma.** Fleet, safety rule ve çizimleri tek `gcs-fleet-workspace` JSON dosyasında dışa aktarır; import önce tüm payload'ı doğrular, sonra uygular. Kaynak: `hooks/useFleetFileIO.js:4-128`; `store/fleetStore.js:274-314`.
- **[Uygulandı] Toplu aircraft JSON importu.** Şablon indirme, JSON veya `{aircraft:[...]}` doğrulama ve atomik çoklu kayıt oluşturma vardır; import yeni sürü oluşturmaz. Kaynak: `engine/aircraftImport.js:15-112`; `useFleetFileIO.js:21-63`.
- **[Uygulandı] Black box raporu.** Operasyon zaman aralığı, kayıt sayısı, alarm özeti, uçak özeti ve yakın alarmlar modalda gösterilir; JSON indirilebilir. Kaynak: `BlackboxReport.jsx:17-64`; `hooks/useBlackboxReport.js`; `useBackendTelemetryEngine.js:177-192`.
- **[Uygulandı] Mission history/replay.** Oturum içi mission snapshot'ları kaydedilir; mission/grup/uçak filtresi, oynat/durdur, zaman sürgüsü, hız, event kategori/severity/metin filtresi vardır. Kaynak: `MissionHistoryPanel.jsx:263-347`; `hooks/useMissionTimeline.js:138-476`; `services/missionHistoryStorage.js`.

## 0.9 Telemetri, MAVLink, gateway ve alarm

- **[Uygulandı] İki seçilebilir telemetri motoru.** `VITE_TELEMETRY_ENGINE=backend` SkyPath backend mission socketlerini kullanır; aksi yol `TelemetrySocket` ile varsayılan `ws://127.0.0.1:8765` MAVLink gateway'e bağlanır. Aynı UI arayüzünü sağlarlar fakat yetenekleri aynı değildir. Kaynak: `MapWindow.jsx:141-145`; `useTelemetrySocket.js:1-464`; `useBackendTelemetryEngine.js:1-924`.
- **[Uygulandı] MAVLink v2 decode/encode ve ACK tabanlı komut istemcisi.** Frontend telemetriden araç durumunu çözer; COMMAND_INT/LONG, mission upload/start, ACK/timeout/retry akışı uygular. Gerçek modda hedefe gitme, rota upload, RTB, circular/freeform loiter ve stop-loiter gönderilir. Kaynak: `services/mavlinkDecoder.js`; `mavlinkEncoder.js`; `mavlinkCommandClient.js`; `useTelemetrySocket.js:280-423`.
- **[Uygulandı] Gateway byte relay.** Gateway browser ile araçlar arasında ham MAVLink byte'larını çift yönlü taşır; birden çok browser istemcisine yayın yapar; outbound frame'leri araçlara fan-out eder. UDP-in/out, TCP ve serial transport tanımlıdır; stream reassembly/CRC resync testleri vardır. Kaynak: `gateway/main.py:1-92`; `hub.py`; `registry.py`; `vehicle.py`; `transports/*.py`; `gateway/tests/*`.
- **[Uygulandı, ancak backend-simden bağımsız] Gerçek cihaz/SITL bağlantısı.** Gateway `GATEWAY_VEHICLES` ile `udpin`, `udpout`, `tcp`, `serial` tanımlarını alır. Backend telemetry engine bu gateway'i kullanmaz; doğrudan kinematik mission WebSocket'ini kullanır ve kaynak yorumunda gerçek-donanım bağlantısının geleceğe ayrıldığı belirtilir. Kaynak: `gateway/config.py:1-77`; `useBackendTelemetryEngine.js:1-74`.
- **[Uygulandı] Dokuz backend alarm kuralı.** Low battery, critical battery, GPS lost, connection lost, altitude limit, overspeed, motor failure, geofence breach ve separation breach; mission başına/araç başına `AlarmManager` ile değerlendirilir. Backend modunda aktif alarmlar poll edilip Alerts listesine ve history'ye düşer; Actions menüsünde alarm/geofence/collision işaretli uçaklar seçilebilir. Kaynak: `backend/kinematik/alarms/config.py,models.py,rules.py,manager.py`; `main.py:1424-1797,2460-2468`; `useBackendTelemetryEngine.js:404-481`; `SidePanel.jsx:829-842`.

## 0.10 Debug ve geliştirici uçları

- **[Uygulandı] Sağlık ve operasyon endpoint'leri.** Kinematik `/health`, `/sim/time` (hız/pause), `/plan/status/{mission_id}`, `/plan/path-bytes/{mission_id}`, `/plan/followed-path-bytes/{mission_id}`, `/plan/telemetry-extra/{mission_id}`, `/alarms/{mission_id}` sunar. Kaynak: `main.py:2366-2379,2409-2479,2971-2991`.
- **[Uygulandı] Debug mission dashboard.** `/debug/missions` HTML sayfası mission seçimi, sim hız/pause, motor/GPS/battery arızası enjekte etme/temizleme, packet inceleme ve ileri-geri fizik görünümü sağlar. JSON/veri endpoint'leri `/debug/missions`, `/debug/missions/data`, `/debug/missions/{id}/packets`, `/debug/missions/{id}/physics`, `/debug/performance` şeklindedir. Bu geliştirici arayüzü React GCS paneli değildir. Kaynak: `main.py:2383-2408,2480-2991`.
- **[Uygulandı] Planner warmup/prefetch.** `/plan/prefetch-zones` ile point/restricted-area/route-corridor arazi/imagery ön-çekimi yapılır; frontend `prefetchPoint` ve RouteTool bunu çağırabilir. Kaynak: `main.py:2353-2365`; `backendMissionClient.js:70-108`; `useRouteTool.js:90-158`.

## Doküman-kod farkları

- **Timeline spesifikasyonu hedef durumun tamamını tarif eder; kod yalnızca kısmi yürütme içerir.** `timeline-command-backend-spec.md` Bölüm 4-8; tüm komutlar için flight state machine, SkyPath/command bağlama, emniyet gate'leri, persistence ve event WebSocket hedefini tanımlar. Gerçek kodda command REST/timeline event log vardır; fakat sim döngüsünde yalnız TAXI ve TAKEOFF handler'ı vardır, command eventleri için ayrı WebSocket yoktur, kalıcılık yoktur. Kaynak: `docs/timeline-command-backend-spec.md:151-625`; `main.py:2162-2215,3115-3178`; `command_service.py:250-430`.
- **Backend integration dokümanı iki çalışma yolunu tek işlev seti gibi okumaya elverişli olsa da eşdeğer değildir.** Gateway/MAVLink yolu gerçek komut ACK/upload uygular; backend sim yolu SkyPath mission planlama yapar ve gateway'e bağlı değildir. Kaynak: `docs/backend-integration.md:3-115`; `useTelemetrySocket.js:280-423`; `useBackendTelemetryEngine.js:1-74`.
- **Mission memory cleanup planı uygulama planı değil, geçmişteki sorunun plan belgesidir.** Kodda `_mark_mission_terminal` ve retention sınırları vardır; bu belge tek başına güncel runtime davranışının kaynağı sayılmamalıdır. Kaynak: `docs/mission-memory-cleanup-plan.md`; `main.py` içindeki mission retention/terminal cleanup kodu; `tests/test_mission_retention.py`.

## Onay bekleyen kapsam

Bu Adım 0 envanteri onaylanmadan belgenin Akış Şemaları, UML Diyagramları ve her özellik için Use Case bölümleri eklenmeyecektir.
# 1. Akış şemaları

Kaynaklar: `frontend/src/components/MapWindow.jsx`, `SidePanel.jsx`, çizim katmanları ve ilgili hook'lar; `backend/kinematik/main.py`, `command_service.py`, `ground_operations.py`, `alarms/*`, `gateway/*`. Oklar kodda gerçekten bulunan veri ve kontrol akışlarını gösterir.

## 1.1 Harita, telemetri ve operatör arayüzü

```mermaid
flowchart LR
  OP[Operatör] --> UI[React: MapWindow / SidePanel]
  UI --> SEL[useSelection]
  UI --> MAP[Cesium Viewer]
  TELEM[TelemetrySocket veya BackendTelemetryEngine] --> REF[Imperative ref güncellemesi]
  REF --> AC[AircraftLayer Billboard/Polyline]
  AC --> MAP
  TELEM --> SNAP[Throttled snapshot]
  SNAP --> UI
  UI --> POP[SidebarPopup ve detay panelleri]
```

## 1.2 Çizim, doğrulama ve rota/zone kullanımı

```mermaid
flowchart TD
  OP[Operatör] --> TOOL[Draw / Ruler / ContextActionMenu]
  TOOL --> DRAW[RouteDrawLayer / ZoneDrawLayer / MeasureLayer]
  DRAW --> EDIT[DrawingEditHandlesLayer ve snap]
  EDIT --> STORE[route, zone, measurement store]
  STORE --> CES[Cesium çizim katmanları]
  STORE --> DETAIL[Route/Zone/Measurement Details]
  DETAIL --> PLAN[backendMissionClient / plan isteği]
  PLAN --> SKY[SkyPath / FastAPI planlama]
```

## 1.3 Staging, taksi ve kalkış

```mermaid
flowchart LR
  G[GroundInfrastructureLayer / Staging Zone] --> API[POST /ground/aircraft/stage]
  API --> GO[GroundOperationsService]
  GO --> STATE[GroundAircraftState]
  TL[Timeline: TAXI / TAKEOFF] --> CMD[CommandService]
  CMD --> DUE[process_due]
  DUE --> GO
  GO --> EVT[Taxi/Takeoff olayları]
  EVT --> SIM[CoordinatedUAVEngine]
```

## 1.4 Timeline komutlarının gerçek yürütme sınırı

```mermaid
flowchart TD
  OP[Timeline / Context UI] --> REST[POST /commands]
  REST --> CS[CommandService]
  CS --> Q[Zamanlanmış komut kaydı ve event log]
  Q --> DUE[process_due]
  DUE --> TAXI{Tür TAXI mi?}
  TAXI -- Evet --> GO[GroundOperationsService.start_taxi]
  TAXI -- Hayır --> TAKE{Tür TAKEOFF mi?}
  TAKE -- Evet --> TO[GroundOperationsService.start_takeoff]
  TAKE -- Hayır --> PARTIAL[EXECUTING kaydı; fizik/SkyPath handler kodda yok]
  GO --> LOG[GET /commands/timeline]
  TO --> LOG
```

## 1.5 Sürü ve filo yönetimi

```mermaid
flowchart LR
  OP[Aircraft / Swarm panelleri] --> FA[useFleetAwareEngine]
  FA --> SR[SwarmRegistry / FastAPI swarm endpointleri]
  SR --> REC[SwarmRecord]
  REC --> UI[SwarmSummary / Roster / Details]
  FA --> MOVE[Üye taşıma: kaynak → hedef]
  MOVE --> SR
  SWAP[Swap üyelik] -. uygulanmadı .-> ERR[Backend transfer eksik hatası]
```

## 1.6 Alarm akışı

```mermaid
flowchart LR
  SIM[Mission telemetrisi] --> AM[AlarmManager]
  AM --> RULES[9 alarm kuralı]
  RULES --> AL[Alarm kayıtları]
  AL --> API[GET /alarms/id]
  API --> ENG[useBackendTelemetryEngine]
  ENG --> ALERTS[Alerts popup / history]
  ALERTS --> ACT[Actions: alarm/geofence/collision seçimi]
```

## 1.7 Dosya, rapor ve replay

```mermaid
flowchart LR
  OP[Operatör] --> IO[useFleetFileIO / useDrawingFileIO]
  IO --> VALID[Şema/doğrulama]
  VALID --> LS[local state / tarayıcı indirme-yükleme]
  ENG[Telemetry engine] --> HIST[Mission history / Blackbox kayıtları]
  HIST --> REP[BlackboxReport]
  HIST --> REPLAY[MissionHistoryPanel replay]
```

## 1.8 MAVLink gateway ve gerçek cihaz yolu

```mermaid
flowchart LR
  UI[React komutları] --> TS[useTelemetrySocket]
  TS --> ENC[MAVLink encoder / command client]
  ENC --> WS[WebSocket :8765]
  WS --> GW[Gateway hub]
  GW --> TR[UDP / TCP / Serial transport]
  TR --> VEH[Gerçek araç veya SITL]
  VEH --> GW --> DEC[MAVLink decoder] --> UI
```

## 1.9 Debug, simülasyon ve plan prefetch

```mermaid
flowchart LR
  DEV[Geliştirici] --> DASH[/debug/missions HTML]
  DASH --> SIM[Sim time / arıza enjeksiyonu]
  DEV --> HEALTH[/health /plan/status /debug/performance]
  UI[Route tool] --> PF[/plan/prefetch-zones]
  PF --> CACHE[Arazi/imagery önbelleği]
```

# 2. UML diyagramları

Kaynaklar: `backend/kinematik/main.py`, `command_service.py`, `ground_operations.py`, `swarms.py`, `alarms/*`, `dem/*`; frontend senaryoları için `MapWindow.jsx`, `useFleetAwareEngine.js`, `useFleetFileIO.js`, `useBackendTelemetryEngine.js`, `useTelemetrySocket.js`.

## 2.1 Çekirdek sınıf diyagramı

```mermaid
classDiagram
  class CoordinatedUAVEngine { +step() +telemetry() }
  class SwarmEngine { +plan_mission() +reform() }
  class AlarmManager { +evaluate() +active_alarms() }
  class AlarmRule { +evaluate(snapshot) }
  class TelemetrySnapshot
  class CommandService { +create() +process_due() +cancel() +timeline() }
  class CommandRecord
  class CommandEvent
  class CommandCreateRequest
  class GroundOperationsService { +stage_aircraft() +start_taxi() +start_takeoff() }
  class AirportGroundSite
  class GroundAircraftState
  class StaticRunway
  class SwarmRegistry { +create() +transfer_member() }
  class SwarmRecord
  class GlobalRegionCoordinator
  class LazyDEMTileProvider
  CoordinatedUAVEngine --> SwarmEngine
  CoordinatedUAVEngine --> AlarmManager
  AlarmManager --> AlarmRule
  AlarmRule --> TelemetrySnapshot
  CommandService --> CommandRecord
  CommandService --> CommandEvent
  CommandService ..> CommandCreateRequest
  GroundOperationsService --> AirportGroundSite
  GroundOperationsService --> GroundAircraftState
  AirportGroundSite --> StaticRunway
  SwarmRegistry --> SwarmRecord
  SwarmEngine --> GlobalRegionCoordinator
  SwarmEngine --> LazyDEMTileProvider
```

## 2.2 Rota planlama ve backend telemetry sıra diyagramı

```mermaid
sequenceDiagram
  participant O as Operatör
  participant R as React Route/Loiter UI
  participant E as useBackendTelemetryEngine
  participant A as FastAPI
  participant S as SwarmEngine/SkyPath
  participant C as Cesium
  O->>R: Rota seçer veya çizer
  R->>E: sendRoute / plan isteği
  E->>A: POST /plan
  A->>S: mission planla
  S-->>A: mission id ve rota
  A-->>E: plan sonucu
  E->>C: ref üzerinden rota/uçak güncelle
  E-->>R: seyrek snapshot ile panel durumu
```

## 2.3 MAVLink hedefe-git sıra diyagramı

```mermaid
sequenceDiagram
  participant O as Operatör
  participant UI as Target/Context UI
  participant T as useTelemetrySocket
  participant M as MAVLinkCommandClient
  participant G as Gateway
  participant V as Araç/SITL
  O->>UI: Send to target
  UI->>T: sendToTarget
  T->>M: DO_REPOSITION encode
  M->>G: WebSocket raw bytes
  G->>V: UDP/TCP/Serial bytes
  V-->>G: COMMAND_ACK + telemetry
  G-->>T: raw bytes
  T-->>UI: başarı/hata bildirimi
```

## 2.4 Timeline ve ground-operation sıra diyagramı

```mermaid
sequenceDiagram
  participant O as Operatör
  participant T as Timeline UI
  participant A as FastAPI
  participant C as CommandService
  participant G as GroundOperationsService
  participant E as CoordinatedUAVEngine
  O->>T: TAXI veya TAKEOFF zamanlar
  T->>A: POST /commands
  A->>C: create
  C-->>A: command id
  loop sim tick
    A->>C: process_due
    C-->>A: başlayan komut
    alt TAXI
      A->>G: start_taxi
    else TAKEOFF
      A->>G: start_takeoff
      G->>E: havaya geçiş olayı
    end
  end
  A-->>T: GET /commands/timeline
```
## 2.5 Sürü üyeliği ve alarm sıra diyagramları

```mermaid
sequenceDiagram
  participant O as Operatör
  participant P as Swarm Details
  participant F as useFleetAwareEngine
  participant A as FastAPI
  participant R as SwarmRegistry
  O->>P: Üyeyi başka sürüye taşı
  P->>F: moveSwarmMember
  F->>A: transfer endpoint
  A->>R: source→target atomik transfer
  R-->>A: güncel kayıtlar
  A-->>F: başarılı yanıt
  F-->>P: yerel aynayı güncelle
```

```mermaid
sequenceDiagram
  participant S as Sim telemetrisi
  participant M as AlarmManager
  participant A as FastAPI
  participant E as BackendTelemetryEngine
  participant U as Alerts/Actions UI
  S->>M: snapshot
  M->>M: 9 kuralı değerlendir
  M-->>A: aktif alarm kayıtları
  E->>A: GET /alarms/mission
  A-->>E: alarm listesi
  E-->>U: alert ve history snapshot
  U->>U: ilgili uçakları seç
```

## 2.6 Çizim, dosya importu, replay ve gateway sıra diyagramları

```mermaid
sequenceDiagram
  participant O as Operatör
  participant D as Zone/Route Draw Layer
  participant H as Edit Handles
  participant S as Drawing Store
  participant C as Cesium
  O->>D: Noktalara tıklar
  D->>S: taslak geometri
  S->>C: çizim güncelle
  O->>H: Noktayı sürükler/pinpoint eder
  H->>S: doğrulanmış koordinat
  O->>D: Enter/çift tık ile bitirir
```

```mermaid
sequenceDiagram
  participant O as Operatör
  participant I as useFleetFileIO
  participant V as Import doğrulayıcı
  participant S as Fleet/Drawing store
  O->>I: JSON dosyası seçer
  I->>V: tüm payload doğrulama
  alt geçerli
    V-->>I: onay
    I->>S: çalışma alanını yükle
  else geçersiz
    V-->>I: hata
    I-->>O: toast; state değişmez
  end
```

```mermaid
sequenceDiagram
  participant O as Operatör
  participant H as MissionHistoryPanel
  participant T as useMissionTimeline
  participant S as missionHistoryStorage
  O->>H: Mission/filtre seçer
  H->>T: replay denetimi
  T->>S: snapshot/event oku
  S-->>T: oturum içi geçmiş
  T-->>H: zaman, rota ve event görünümü
```

```mermaid
sequenceDiagram
  participant B as Browser
  participant G as Gateway Hub
  participant R as VehicleRegistry
  participant V as UDP/TCP/Serial araç
  B->>G: WebSocket frame
  G->>R: bağlı araçlara fan-out
  R->>V: raw MAVLink bytes
  V-->>R: telemetri bytes
  R-->>G: decoded olmayan frame
  G-->>B: browser'lara yayın
```

# 3. Kullanım senaryoları

Kaynaklar: Adım 0'daki her kaynak grubu; özellikle `MapWindow.jsx`, `SidePanel.jsx`, ilgili katman/panel/hook dosyaları; `main.py`, `command_service.py`, `ground_operations.py`, `swarm_registry.py`, `alarms/*`, `gateway/*`. Her senaryo gerçek kullanıcı yolu içindir; kısmi durumlar ayrıca yazılmıştır.

### UC-01 — Harita ve panel çalışma alanı

Aktör: Operatör. Amaç: Harita ile React panellerini birlikte kullanmak. Ön koşul: Uygulama yüklenmiştir. Ana akış: 1. `MapWindow` Cesium haritasını açar. 2. Operatör ray veya panelden aracı seçer. 3. İlgili popup harita üzerinde çalışır. Alternatif/hata: Render hatası `ErrorBoundary` ekranına düşer.

### UC-02 — Sol ray, popup ve sağ monitor

Aktör: Operatör. Amaç: Çalışma alanını düzenlemek. Ön koşul: Harita açıktır. Ana akış: 1. Ray daraltılır/genişletilir. 2. Assets/Layers/Loiter/History/Alerts/Actions/Fleet açılır. 3. Popup taşınır, boyutlandırılır veya sabitlenir; sağ monitorde seçili sürü izlenir. Alternatif/hata: Kayıtlı popup konumu yoksa varsayılan konum açılır.

### UC-03 — Kamera kartı

Aktör: Operatör. Amaç: Seçili telemetri aracını kamera kartında izlemek. Ön koşul: En az bir araç vardır. Ana akış: 1. Live Camera açılır. 2. Araç önceki/sonraki düğmeyle seçilir. 3. Kart görünümü değiştirilir veya çift tıklanarak tam ekran yapılır. Alternatif: Gerçek video yoktur; kart telemetri temellidir.

### UC-04 — Tekli/çoklu ve lasso seçimi

Aktör: Operatör. Amaç: Uçak kümesini seçmek. Ön koşul: Select aracı aktiftir. Ana akış: 1. Simgeler tıklanır veya kutu/lasso sürüklenir. 2. Seçime ekleme/çıkarma yapılır. 3. Seçim komut ve detay panellerine aktarılır. Alternatif: Boş harita seçimi temizler.

### UC-05 — Rota çizme

Aktör: Operatör. Amaç: Kaydedilmiş rota oluşturmak. Ön koşul: Draw > Route aktiftir. Ana akış: 1. En az iki waypoint tıklanır. 2. Enter/çift tıkla bitirilir. 3. Rota kaydedilir veya seçime gönderilir. Alternatif/hata: Backspace son noktayı siler; Esc/sağ tık iptal eder; yasak bölge uyarısı oluşabilir.

### UC-06 — No-fly/staging bölgesi çizme

Aktör: Operatör. Amaç: Kısıt veya başlangıç bölgesi tanımlamak. Ön koşul: Uygun Draw aracı aktiftir. Ana akış: 1. Sınır noktaları girilir. 2. Geometri kapatılır. 3. Zone Details'ta tür ve özellikler kaydedilir. Alternatif/hata: Geçersiz geometri kaydedilmez; Terrain/Legacy kuralları sonucu etkiler.

### UC-07 — Hedef, GCS ve marker yerleştirme

Aktör: Operatör. Amaç: Harita nesnesi eklemek. Ön koşul: İlgili araç seçilidir. Ana akış: 1. Haritaya tıklanır. 2. Nesne store'a eklenir. 3. Detay penceresinde bilgileri düzenlenir. Alternatif: Marker yalnız orta çift tık bağlam menüsünden eklenir.

### UC-08 — Ölçüm yapma

Aktör: Operatör. Amaç: Mesafe, alan veya yarıçap görmek. Ön koşul: Ruler türü seçilidir. Ana akış: 1. Noktalar veya merkez/çevre tıklanır. 2. Sonuç hesaplanır. 3. Ölçüm listeye kaydedilir. Alternatif: Sağ tık silme menüsünü açar; Esc iptal eder.

### UC-09 — Harita bağlam komutları

Aktör: Operatör. Amaç: Noktada hızlı işlem yapmak. Ön koşul: Orta çift tık yapılır. Ana akış: 1. Menü açılır. 2. Go to point, target, marker, zone veya loiter seçilir. 3. Parametreler doğrulanıp ilgili araca aktarılır. Alternatif: Go to point için seçim yoksa komut verilemez.

### UC-10 — Geometri düzenleme ve taslak inceleme

Aktör: Operatör. Amaç: Çizimi güvenle değiştirmek. Ön koşul: Bir çizim seçilidir. Ana akış: 1. Nokta sürüklenir/yazılır/pinpoint edilir. 2. Snap uygulanırsa komşu geometriye hizalanır. 3. Review Mode'da apply veya discard seçilir. Alternatif: Sağ tık sürüklemeyi geri alır; undo/redo kullanılabilir.

### UC-11 — Zone ayrıntıları ve otomatik yerleşim

Aktör: Operatör. Amaç: Bölge kapasitesi ve başlangıç yerleşimi yönetmek. Ön koşul: Zone vardır. Ana akış: 1. Görünüm/kapasite/ayrım/desen girilir. 2. Uçak veya sürü atanır. 3. Auto-place çalıştırılır; statik ground link varsa staging endpoint'i çağrılır. Alternatif: Kapasite veya geometri ihlali uyarı üretir.

### UC-12 — GCS ayrıntıları ve kapsama

Aktör: Operatör. Amaç: Yer kontrol istasyonu tanımlamak. Ön koşul: GCS vardır veya eklenir. Ana akış: 1. Kimlik ve operasyon değerleri girilir. 2. Kapsama/iletişim menzili ayarlanır. 3. Uçak/sürü atanır veya GCS yeniden konumlanır. Alternatif: Silme bağlı atamalarda etki yaratır.

### UC-13 — Route Details ve preflight

Aktör: Operatör. Amaç: Rotayı düzenlemek ve uçurmak. Ön koşul: Kaydedilmiş rota vardır. Ana akış: 1. Waypoint ekle/sil/sırala veya ters çevir. 2. Preflight uyarılarını incele. 3. Seçili uçaklara gönder. Alternatif: Geçersiz rota gönderilmez.

### UC-14 — Target Details ve hedefe gitme

Aktör: Operatör. Amaç: Hedefi tanımlamak ve seçimi yönlendirmek. Ön koşul: Target ve seçili araç vardır. Ana akış: 1. Ad/renk/önem/irtifa düzenlenir. 2. Haritada hedefe odaklanılır. 3. Send selected kullanılır. Alternatif: Engine moduna göre MAVLink veya backend planlama çalışır.

### UC-15 — Measurement/marker liste yönetimi

Aktör: Operatör. Amaç: Ölçüm veya marker kaydını yönetmek. Ön koşul: Kayıt vardır. Ana akış: 1. Listeden öğe seçilir. 2. Haritaya odaklanılır veya detay açılır. 3. Silinir. Alternatif: Marker için ayrı ayrıntı formu yoktur.
### UC-16 — Aktif mission ve canlı rota düzenleme

Aktör: Operatör. Amaç: Aktif görev ilerlemesini izlemek veya rotasını değiştirmek. Ön koşul: Backend mission vardır; rota düzenleme için seçim tek mission'a aittir. Ana akış: 1. Missions listesinde kart seçilir. 2. İlerleme/ETA izlenir. 3. Waypoint değişikliği Apply ile yeni dispatch'e gönderilir. Alternatif: Karışık mission seçimi düzenlemeyi engeller.

### UC-17 — Aircraft yapılandırma

Aktör: Operatör. Amaç: Uçak kaydı oluşturmak/düzenlemek. Ön koşul: Fleet yetkili UI açıktır. Ana akış: 1. Kimlik, MAVLink ID, konum ve emniyet değerleri girilir. 2. GCS/staging/sürü ataması seçilir. 3. Kayıt kaydedilir. Alternatif: İki adımlı silme onay ister; geçersiz form kaydedilmez.

### UC-18 — Unit Details: takip, merkezleme ve sürü değişimi

Aktör: Operatör. Amaç: Tek uçağı incelemek. Ön koşul: Uçak seçilidir. Ana akış: 1. Telemetri/mission bilgisi okunur. 2. Harita uçağa merkezlenir veya takip açılır. 3. Sürü değişimi penceresi açılır. Alternatif: Çift taraflı swap backendde uygulanmadığından hata döner.

### UC-19 — Hedefe gönderme

Aktör: Operatör. Amaç: Uçağı koordinata/hedefe yönlendirmek. Ön koşul: Araç seçili ve hedef geçerlidir. Ana akış: 1. Target veya context komutu seçilir. 2. Engine isteği yollar. 3. Durum toast/panelde görünür. Alternatif: MAVLink modunda DO_REPOSITION, backend modunda yeni plan; bağlantı hatası sonucu bildirir.

### UC-20 — Rota gönderme

Aktör: Operatör. Amaç: Seçilen araçlara rota yürütmek. Ön koşul: Rota ve seçim vardır. Ana akış: 1. Send selected basılır. 2. Mod uygun backend/MAVLink yolunu seçer. 3. Mission/ACK sonucu kaydedilir. Alternatif: Upload veya SkyPath planlama hatası bildirilir.

### UC-21 — Circular/freeform loiter ve durdurma

Aktör: Operatör. Amaç: Seçimi orbit veya kapalı rota üzerinde tutmak. Ön koşul: Seçili araç ve gerekli rota/yarıçap vardır. Ana akış: 1. Loiter türü ile parametre seçilir. 2. Start/Update gönderilir. 3. Stop Loiter ile mevcut konuma yönlendirme yapılır. Alternatif: Motor/engine moduna göre MAVLink orbit ya da backend mission kullanılır.

### UC-22 — RTB, hold ve dive prediction

Aktör: Operatör. Amaç: Güvenli dönüş/bekleme veya dalış etkisini görmek. Ön koşul: Seçim vardır. Ana akış: 1. FormationBar komutu seçilir. 2. RTB/Hold uygun engine'a gönderilir. 3. Dive prediction katmanı açılıp kapatılır. Alternatif: Dive yalnız görseldir; timeline `DIVE_NOW` yürütülmez.

### UC-23 — Formasyon seçimi

Aktör: Operatör. Amaç: Çoklu uçağın formasyon tercihini ayarlamak. Ön koşul: Çoklu seçim vardır. Ana akış: 1. Formasyon seçilir. 2. Backend planlama parametresine aktarılır. 3. Uçuş görünümü güncellenir. Alternatif: Mevcut kod kalkış/terminal yaklaşımda LINE davranışına döner.

### UC-24 — Staging, taksi ve kalkış

Aktör: Operatör. Amaç: Uçağı statik yer altyapısından uçuşa geçirmek. Ön koşul: Staging/ground site ve uçak ataması vardır. Ana akış: 1. Uçak stage edilir. 2. Timeline'da TAXI eklenir. 3. TAKEOFF zamanı geldiğinde ground service olay üretir. Alternatif: Staging bağlantısı yoksa operasyon başlatılamaz; diğer timeline komutları bu fizik akışına bağlı değildir.

### UC-25 — Timeline gözlemleme

Aktör: Operatör. Amaç: Komut geçmişini ve lane'leri izlemek. Ön koşul: Backend erişilebilirdir. Ana akış: 1. Expander açılır. 2. Global eventler poll edilir. 3. Zaman ekseni veya sürü üyeleri açılır. Alternatif: Eventler kalıcı değildir; backend yeniden başlarsa geçmiş kaybolur.

### UC-26 — Timeline komutu oluşturma/zamanlama/iptal

Aktör: Operatör. Amaç: Tipli komutu planlamak. Ön koşul: Geçerli JSON parametreleri vardır. Ana akış: 1. Palette veya sağ tıkla komut eklenir. 2. POST `/commands` yapılır. 3. Blok sürüklenerek PATCH edilir veya cancel edilir. Alternatif: Pydantic doğrulaması/idempotency/state-version hatası döner.

### UC-27 — TAXI ve TAKEOFF komut yürütme

Aktör: Operatör. Amaç: Zamanı gelen yer komutunu işletmek. Ön koşul: Komut schedule edilmiştir ve ground kayıtları uygundur. Ana akış: 1. `process_due()` komutu başlatır. 2. `GroundOperationsService` ilgili metodu çağırır. 3. Faz olayı/sim durumu güncellenir. Alternatif: Bu yürütme yalnız bu iki tür için vardır.

### UC-28 — Diğer sekiz Timeline komutu

Aktör: Operatör. Amaç: CLIMB, FOLLOW_ROUTE, JOIN_SWARM, LEAVE_SWARM, GO_TO_POINT, GO_TO_TARGET, DIVE_NOW veya RETURN_TO_RUNWAY planlamak. Ön koşul: Geçerli tip parametreleri vardır. Ana akış: 1. Komut oluşturulur. 2. Event log'a yazılır. 3. Zamanı gelince `EXECUTING` olur. Alternatif/kritik: Kodda SkyPath/physics/sürü handler'ı yoktur; operatör tamamlanmış uçuş etkisi varsaymamalıdır.

### UC-29 — Fleet hub ve toplu işlemler

Aktör: Operatör. Amaç: Filoyu filtrelemek ve toplu yönetmek. Ön koşul: Fleet paneli açıktır. Ana akış: 1. Arama/filtre/sıralama yapılır. 2. Uçaklar seçilir. 3. GCS/staging atama, enable/disable veya silme uygulanır. Alternatif: Conflict listesi emniyet uyarısı gösterebilir.

### UC-30 — Sürü oluşturma ve detay yönetimi

Aktör: Operatör. Amaç: Sürü oluşturmak/dağıtmak. Ön koşul: En az iki uçak seçilidir. Ana akış: 1. SwarmCreateModal ile ad/formasyon girilir. 2. Backend kayıt oluşturur. 3. Lider, backup, limitler ve üyeler düzenlenir. Alternatif: Backend reddederse yerel Fleet aynası güncellenmez.
### UC-31 — Sürü üyesini taşıma veya takas denemesi

Aktör: Operatör. Amaç: Uçağın sürü üyeliğini değiştirmek. Ön koşul: Kaynak/hedef sürüler vardır. Ana akış: 1. Birim/sürü detayından hedef seçilir. 2. `moveSwarmMember` backend transferi çağırır. 3. Başarılı yanıtla iki sürü güncellenir. Alternatif: Çift taraflı swap çağrısı kodda “not implemented” hatası verir.

### UC-32 — Başlangıç yerleşimi

Aktör: Operatör. Amaç: Atanmış uçakları zone içinde düzenlemek. Ön koşul: Staging zone ve uçak ataması vardır. Ana akış: 1. Grid/line/column/ring seçilir. 2. Auto-place çalışır. 3. Konumlar harita/store'a, statik link varsa backend staging'e yazılır. Alternatif: Kapasite veya ayrım kuralı ihlalinde uyarı oluşur.

### UC-33 — Layer preset ve tekil katman görünürlüğü

Aktör: Operatör. Amaç: Haritayı göreve göre sadeleştirmek. Ön koşul: Layers popup açıktır. Ana akış: 1. Planning/Ops/Clean preset seçilir. 2. Tekil layer açılıp kapatılır veya izole edilir. 3. Cesium katmanları görünürlükle güncellenir. Alternatif: Veri yoksa layer boş görünür.

### UC-34 — HUD CFG ve coğrafi ayarlar

Aktör: Operatör. Amaç: Arayüz/harita davranışını kişiselleştirmek. Ön koşul: HUD CFG açıktır. Ana akış: 1. Yoğunluk, accent, panel ve popup ayarı seçilir. 2. Datum, kaynak, terrain bölgesi, QNH ve alert filtreleri ayarlanır. 3. Tercihler saklanır. Alternatif: Online/offline harita verisi ağ durumuna bağlıdır.

### UC-35 — Airport, airspace ve grid inceleme

Aktör: Operatör. Amaç: Referans coğrafi katmanları kullanmak. Ön koşul: Layer görünürlüğü açıktır. Ana akış: 1. Airports/airspace/grid açılır. 2. Kamera ölçeğine uygun etiketler çizilir. 3. Havalimanı tıklanırsa tooltip görünür. Alternatif: Worker/veri yükleme gecikebilir.

### UC-36 — Çizim dosyası dışa/içe aktarma

Aktör: Operatör. Amaç: Çizimleri taşımak. Ön koşul: Çizimler veya JSON dosyası vardır. Ana akış: 1. Save Drawings JSON indirir. 2. Load Drawings dosyayı okur. 3. Doğrulanan çizimler store'a alınır. Alternatif: Geçersiz JSON toast üretir ve yükleme uygulanmaz.

### UC-37 — Fleet workspace ve aircraft JSON importu

Aktör: Operatör. Amaç: Filoyu taşımak veya toplu araç eklemek. Ön koşul: Uygun JSON vardır. Ana akış: 1. Workspace export/import veya template seçilir. 2. Tüm payload doğrulanır. 3. Kayıtlar atomik olarak uygulanır. Alternatif: Hatalı dosya state'i değiştirmez; aircraft import yeni sürü oluşturmaz.

### UC-38 — Blackbox raporu

Aktör: Operatör. Amaç: Operasyon özeti almak. Ön koşul: Oturum verisi vardır. Ana akış: 1. Actions'tan rapor açılır. 2. Zaman aralığı/kayıt/alarm özeti incelenir. 3. JSON indirilir. Alternatif: Kayıt yoksa rapor boş özet gösterir.

### UC-39 — Mission history/replay

Aktör: Operatör. Amaç: Geçmiş mission'ı oynatmak. Ön koşul: Oturum içinde snapshot kaydı vardır. Ana akış: 1. Mission/grup/uçak filtrelenir. 2. Play/pause, hız ve sürgü kullanılır. 3. Event filtreleri uygulanır. Alternatif: Bu kalıcı sunucu replay'i değil, oturum içi history'dir.

### UC-40 — Backend telemetry engine

Aktör: Operatör. Amaç: SkyPath simülasyonunu GCS'de işletmek. Ön koşul: `VITE_TELEMETRY_ENGINE=backend` ve FastAPI çalışır. Ana akış: 1. Frontend `/plan` çağırır. 2. Mission socket telemetrisi alınır. 3. Cesium refs hızlı, React snapshotları seyrek güncellenir. Alternatif: Gateway bu yola dahil değildir.

### UC-41 — MAVLink gateway ile gerçek araç/SITL

Aktör: Operatör. Amaç: MAVLink komut/telemetri kullanmak. Ön koşul: Gateway ve araç transportu yapılandırılmıştır. Ana akış: 1. Browser WS gateway'e bağlanır. 2. Frame encode/decode edilir. 3. Gateway UDP/TCP/serial üzerinden fan-out yapar ve ACK döner. Alternatif: Timeout/ACK hatası komut istemcisinde bildirilir.

### UC-42 — Alarm izleme ve Actions seçimi

Aktör: Operatör. Amaç: Kritik araçları ayırmak. Ön koşul: Backend mission ve alarm polling aktiftir. Ana akış: 1. Alarm kuralları telemetriden değerlendirilir. 2. Alerts popup aktif kayıtları gösterir. 3. Actions ile alarm, geofence veya collision işaretli uçaklar seçilir. Alternatif: Gateway modunda backend alarm polling yoluyla aynı alarm seti gelmez.

### UC-43 — Sağlık, sim zaman ve debug dashboard

Aktör: Geliştirici/operatör. Amaç: Kinematik runtime'ı teşhis etmek. Ön koşul: Backend erişilebilirdir. Ana akış: 1. `/health` veya `/plan/status` okunur. 2. `/debug/missions` ile mission seçilir. 3. Sim hızı/pause ve motor-GPS-batarya arızası uygulanır. Alternatif: Bu HTML dashboard React GCS popup'ı değildir.

### UC-44 — Path/telemetry debug verisi

Aktör: Geliştirici. Amaç: Plan ve fizik verisini incelemek. Ön koşul: Aktif mission vardır. Ana akış: 1. Path/followed-path/telemetry-extra veya packet/physics endpoint'i çağrılır. 2. Veri karşılaştırılır. 3. Performance endpoint'i gözlenir. Alternatif: Mission ID yoksa endpoint hata/boş yanıt döner.

### UC-45 — Planner prefetch/warmup

Aktör: Operatör veya geliştirici. Amaç: Plan öncesi terrain/imagery gecikmesini azaltmak. Ön koşul: Bölge, nokta veya route corridor vardır. Ana akış: 1. RouteTool/prefetch çağrısı alanı gönderir. 2. Backend ilgili veriyi ön-çeker. 3. Sonraki planlama önbellekten yararlanır. Alternatif: Ağ/veri kaynağı yoksa warmup sınırlı kalır.

## Sonuç ve gerçek durum özeti

Uygulamanın harita ve etrafındaki operasyon arayüzü zengin olsa da iki farklı çalışma yolu vardır: MAVLink gateway gerçek cihaz/SITL bytes'ını taşır; backend telemetry engine ise doğrudan SkyPath kinematik simülasyonuna bağlanır. Bunlar aynı UI sözleşmesini paylaşır, fakat birbirinin adapter'ı değildir. Timeline'ın tüm türleri oluşturma, doğrulama, zamanlama ve olay kaydı olarak vardır; gerçek simülasyon döngüsüne bağlanan türler yalnız TAXI ve TAKEOFF'tur. Bu nedenle `timeline-command-backend-spec.md` içindeki diğer komutların tam uçuş etkisi “planlandı, henüz uygulanmadı” kabul edilmelidir.