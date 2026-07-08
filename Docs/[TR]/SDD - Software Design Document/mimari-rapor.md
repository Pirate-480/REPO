# Sürü GCS — Veri Akışı ve Dosya Haritası

React/Cesium yer kontrol istasyonu ile terrain-aware rota planlaması yapan Python backend'i arasındaki tüm hatların,
hangi özelliğin hangi dosyada tasarlandığının ve hangi dosyanın hangi bilgiyi taşıdığının haritası.

## İçindekiler

1. [Genel Bakış](#1-genel-bakış)
2. [İki Motor, Tek Arayüz](#2-iki-motor-tek-arayüz)
3. [Veri Akışı — SIM Modu](#3-veri-akışı--simülasyon-sim-modu)
4. [Veri Akışı — Canlı (WS) Modu](#4-veri-akışı--canlı-ws-modu)
5. [Ne Nerede? Hızlı Başvuru](#5-ne-nerede-hızlı-başvuru)
6. [Dosya Referansı — Frontend](#6-dosya-referansı--frontend)
7. [Dosya Referansı — Backend](#7-dosya-referansı--backend)
8. [Notlar & Ölü Kod](#8-notlar--ölü-kod)

---

## 1. Genel Bakış

Proje iki ayrı süreç: tarayıcıda çalışan React/Cesium istemcisi ve ayrı bir Python (FastAPI) backend süreci. İstemci
kendi içinde katmanlı: saf mantık en altta, React en üstte.

```
engine/ (saf mantık) › services/ (veri & telemetri) › store/ (çizim state) › hooks/ (React köprüsü) › components/ (arayüz)
```

`engine/` ve `services/` Cesium'a veya React'e bağımlı değil — saf fonksiyonlar, doğrudan test edilebilir. `hooks/`
bunları React'in yaşam döngüsüne bağlar. `components/` sadece görüntüler; kendi mantığını neredeyse hiç taşımaz.

## 2. İki Motor, Tek Arayüz

`MapWindow.jsx` aynı anda iki motoru da kurar (`useSimulationEngine` ve `useHybridEngine`) ve veri kaynağı seçimine
göre (SIM / Canlı-WS) hangisini kullanacağını seçer. İkisi de **aynı** dış arayüzü döndürür —
`acRef, subscribe, sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, formSwarm, swapSwarmMembership,
blackboxRef, alertLogRef, missionsRef, weatherRef, fleetVersion` (+ `wsStatus`, sadece hibrit motorda) — bu yüzden
`AircraftLayer`, `useSelection`, tüm araç hook'ları hangi motorun aktif olduğunu hiç bilmeden çalışır.

| Motor | Ne yapar | Kullandığı asıl dosya |
|---|---|---|
| `useSimulationEngine.js` | Filoyu tamamen yerel olarak simüle eder — 33ms tick, fizik, çarpışma, RTB, batarya. | `engine/simulationEngine.js` |
| `useHybridEngine.js` | Bekleyen filo için **aynı** SIM motorunu sarar; dispatch anında gerçek backend'e görev yollar, MAVLink akışını çözüp mission uçaklarını idle filoyla birleştirir. | `services/backendMissionClient.js`, `services/mavlinkDecoder.js` |
| `useTelemetrySocket.js` | ⚠️ Artık kullanılmıyor — eski mock-WS motoru, aynı arayüzü sunar ama `MapWindow.jsx`'e bağlı değil. | `services/TelemetrySocket.js` |

## 3. Veri Akışı — Simülasyon (SIM) Modu

Tamamen istemci içinde döner; backend'e hiç gitmez. Filo başlangıcından render'a kadar tek hat:

```
TelemetryData.js  (generateInitialAircraftData — başlangıç filosu, üs koordinatları, formasyon ofsetleri)
  ↓
useSimulationEngine.js  (33ms'lik tick döngüsü — fleet ref'i kalıcı, her tick'te yerinde güncellenir)
  ↓
engine/simulationEngine.js — stepSimulation  (hareket, RTB hedefi, batarya/yakıt tüketimi, çarpışma işaretleme)
  ├─ RouteOptimizer.js → calcNextPosition, detectCollisions (spatialGrid.js destekli)
  └─ geometry.js → buildAvoidingRoute (bölge-kaçınmalı rota, dispatch anında)
  ↓
MapWindow.jsx  (acRef'i AircraftLayer'a ve panellere iletir)
  ↓
AircraftLayer.jsx  (Cesium billboard/cluster render — ~30fps, iconCache.js + swarmColors.js kullanır)
```

## 4. Veri Akışı — Canlı (WS) Modu

İki ayrı alt akış var: **görev planlama** (bir kerelik HTTP + arkaplan hesaplama) ve **telemetri akışı** (sürekli
MAVLink WebSocket). `[PY]` etiketli kutular Python backend dosyaları, kalanlar frontend dosyaları.

### 4.1 — Görev Planlama (dispatch → READY)

```
usePointerActions.js  (tek orta-tık → sendToTarget tetiklenir)
  ↓
useHybridEngine.js — dispatchToBackend  (seçili uçaklar "GÖREV PLANLANIYOR" etiketiyle haritada görünür kalır)
  ↓
backendMissionClient.js — planMission()  (POST /plan)
  ↓
main.py — plan_mission_task [PY]  (arkaplanda sırayla, planning_lock ile çalışır)
  ↓
TerrainMap3D.py  (terrain.tif yükle, UTM'e dönüştür, zemin yüksekliği + irtifa tavanı)
  ↓
build_roadmap.py  (PRM ağı + macro-grid'i SIFIRDAN kurar; kenar ağırlığı için ibitstar.py'nin enerji formülü)
  ↓
fast_create_path.py  (hierarchical_roadmap.py ile koridor daraltma + networkx A* araması)
  ↓
trajectory_planning.py  (fillet-arc yumuşatma → nihai 3D waypoint listesi)
  ↓
main.py — SwarmEngine oluşturulur  (status → READY)
  ↓
backendMissionClient.js — waitForMissionReady()  (1200ms'de bir /plan/status/{id} yoklar)
```

### 4.2 — Telemetri Akışı (READY sonrası, sürekli)

```
main.py — simulation_loop [PY, 50Hz]
  (WS gönderiminden BAĞIMSIZ, arkaplanda sürekli çalışır: SwarmEngine.update →
   CoordinatedUAVEngine.update (lider) + _fly_towards (takipçiler, formation.py ofsetleri))
  ↓
main.py — /ws/telemetry/{id} [PY, 20Hz]
  (pymavlink ile her UAV için HEARTBEAT (her 50. tick) + GLOBAL_POSITION_INT + ATTITUDE kodlanır,
   tek WS mesajında birleştirilir)
  ↓
mavlinkDecoder.js — decodeMavlinkBatch  (gerçek MAVLink v2 çerçeveleme + CRC doğrulama, mavlink-mappings sözlüğü)
  ↓
mavlinkDecoder.js — mavlinkMessagesToWireRows  (GLOBAL_POSITION_INT → [id, swarmId, lat, lon, alt, heading, speed])
  ↓
telemetryReconciler.js — mergeFrame  (dar wire-row'ları tam uçak şemasına yerinde birleştirir)
  ↓
useHybridEngine.js — handleMavlinkMessages  (mission uçaklarını idle filodan çıkarır, combinedAcRef'e birleştirir)
  ↓
MapWindow.jsx → AircraftLayer.jsx  (render)
```

## 5. Ne Nerede? Hızlı Başvuru

"Bu bilgiye/özelliğe hangi dosyadan ulaşırım" sorusuna doğrudan cevap — konuya göre gruplu.

### Uçuş, Fizik & Komutlar

| Soru | Dosya | Not |
|---|---|---|
| SIM uçağının hareketi/fiziği nerede hesaplanıyor? | `engine/simulationEngine.js` | stepSimulation — her tick |
| Üsse dönüş (RTB) hedefi nasıl belirleniyor? | `engine/simulationEngine.js` | computeRtbTarget |
| Çarpışma tespiti nerede? | `services/RouteOptimizer.js` | spatialGrid.js ile O(n) |
| Bölgeden kaçınan rota nasıl kuruluyor? | `engine/geometry.js` | buildAvoidingRoute |
| Backend'e gerçek mission dispatch nerede? | `hooks/useHybridEngine.js` | dispatchToBackend |
| Backend uçağının fiziği (formasyon takibi) nerede? | `simülasyon-backend/main.py` | SwarmEngine.update / _fly_towards, 50Hz |

### Sürü & Formasyon

| Soru | Dosya | Not |
|---|---|---|
| Frontend formasyon ofsetleri (SIM) | `services/TelemetryData.js` | getFormationOffsets |
| Frontend formasyon adı → backend adı eşlemesi | `engine/backendFormationMap.js` | toBackendFormationName |
| Backend'in gerçek formasyon geometrisi | `simülasyon-backend/formation.py` | right_echelon, line, v_formation, wall, turan |
| Sürü rengi nasıl atanıyor? | `engine/swarmColors.js` | swarmId'ye göre deterministik, önbellekli |
| Sürü merkezini (centroid) kim hesaplıyor? | `engine/swarmMath.js` | SwarmCentroidLayer.jsx tarafından kullanılır |

### Terrain & Rota Planlama (Backend)

| Soru | Dosya | Not |
|---|---|---|
| terrain.tif nerede yükleniyor, zemin yüksekliği nasıl okunuyor? | `TerrainMap3D.py` | get_height, is_colliding, line_of_sight_3d |
| İrtifa tavanı / güvenlik payı gibi sabitler nerede? | `pipeline_config.py` | CONFIG — absolute_altitude_ceiling_msl vb. |
| PRM (yol ağı) grafiği nerede kuruluyor? | `build_roadmap.py` | her mission'da SIFIRDAN kurulur, pickle'lanır |
| Kaba/koridor-bazlı ön arama nerede? | `hierarchical_roadmap.py` | macro_astar_path, hub-label alt sınır |
| Asıl A* araması nerede çalışıyor? | `fast_create_path.py` | networkx.astar_path — **ibitstar.py DEĞİL** |
| Rota yumuşatma (fillet/B-spline) nerede? | `trajectory_planning.py` | smooth_trajectory_fillet_arc |

### MAVLink & Telemetri

| Soru | Dosya | Not |
|---|---|---|
| MAVLink mesajları nerede kodlanıyor (backend)? | `simülasyon-backend/main.py` | websocket_telemetry — pymavlink |
| MAVLink mesajları nerede çözülüyor (frontend)? | `services/mavlinkDecoder.js` | decodeMavlinkBatch — CRC + resync |
| Dar telemetri satırı → tam uçak şeması nerede birleşiyor? | `services/telemetryReconciler.js` | mergeFrame |
| Backend'le HTTP/WS bağlantı sözleşmesi nerede? | `services/backendMissionClient.js` | planMission, createMissionSocket |

### Harita Etkileşimi (Mouse/Dokunma)

| Soru | Dosya | Not |
|---|---|---|
| Sol tık / kutu ile seçim nerede? | `hooks/useLeftClickTool.js` | sadece SELECT modunda aktif |
| Orta tık (hedefe gönder / menü) nerede? | `hooks/usePointerActions.js` | tekli=hedef, çiftli=menü, sürükle=pan |
| Bu iki hook'u kim birbirine bağlıyor? | `components/MapLasso.jsx` | useMapInteractions.js'ten gelen ref'leri iletir |

### Çizim, Görevler & Kayıt

| Soru | Dosya | Not |
|---|---|---|
| Bölge/rota/hedef/ölçüm state'i nerede tutuluyor? | `store/drawingStore.js` | tek gerçek kaynak, pub/sub |
| Kara kutu (uçuş kaydı) raporu nerede üretiliyor? | `hooks/useBlackboxReport.js` | components/BlackboxReport.jsx render eder |
| Çizimleri dosyaya kaydet/yükle nerede? | `hooks/useDrawingFileIO.js` | drawingStore JSON import/export |

## 6. Dosya Referansı — Frontend

Dizine göre tam liste. ⚠️ işaretli satırlar artık kullanılmayan (ölü) kod.

### src/engine/

| Dosya | Görev | Kullanan başlıca yer(ler) |
|---|---|---|
| `simulationEngine.js` | SIM'in tek tick adımı: hareket, RTB, batarya/yakıt, çarpışma | useSimulationEngine.js |
| `geometry.js` | Mesafe/alan/merkez/çokgen-içi/bölge-kaçınma matematiği | useSimulationEngine, MeasureLayer, RouteDetailsPanel… |
| `spatialGrid.js` | Çarpışma taraması için mekânsal hash grid | RouteOptimizer.js |
| `cesiumInteraction.js` | Cesium koordinat/piksel dönüşümü, kamera pan, entity sınıflandırma | ~15 dosya — ortak Cesium adaptörü |
| `cesiumProviders.js` | Yerel imagery/terrain sağlayıcıları kurar | useCesiumViewer.js |
| `iconCache.js` | Uçak durumuna göre önbelleklenmiş canvas ikonları | AircraftLayer, TargetPingLayer |
| `swarmColors.js` | swarmId → renk, deterministik ve önbellekli | AircraftLayer, ExpanderPanel, SwarmSummary… |
| `swarmMath.js` | Sürü merkez noktası hesaplama | SwarmCentroidLayer.jsx |
| `clustering.js` | Yoğun uçak render'ı için ekran-uzayı kümeleme | AircraftLayer.jsx |
| `formatters.js` | Mesafe/alan string biçimlendirme | MeasureLayer, RouteDetailsPanel, ZoneDetailsPanel |
| `egm96Placeholder.js` | Elipsoidal→ortometrik irtifa yaklaşıklığı | RouteDetailsPanel, TargetDetailsPanel |
| `divePrediction.js` | Dalış-çarpma noktası/zamanı tahmini | DivePredictionLayer.jsx |
| `backendFormationMap.js` | Yerel formasyon ID'si → backend formasyon adı | useHybridEngine.js |

### src/services/

| Dosya | Görev | Kullanan başlıca yer(ler) |
|---|---|---|
| `TelemetryData.js` | Sabitler + başlangıç filosu üretici (koordinatlar, formasyonlar, görev tipleri) | hemen hemen her yer |
| `RouteOptimizer.js` | Mesafe/yön/rüzgar/sonraki-konum/çarpışma yardımcıları | useSimulationEngine, simulationEngine.js |
| `config.js` | Statik uydu karo servisi ayarları | CameraFeed.jsx, cesiumProviders.js |
| `binaryTelemetryProtocol.js` | ⚠️ Ölü kod — eski özel binary çerçeve kodlayıcı/çözücü | TelemetrySocket.js (kullanılmıyor) |
| `TelemetrySocket.js` | ⚠️ Ölü kod — eski mock WS istemcisi | useTelemetrySocket.js (kullanılmıyor) |
| `mavlinkDecoder.js` | Gerçek MAVLink v2 çerçeve çözme + wire-row dönüşümü | useHybridEngine.js, backendMissionClient.js |
| `backendMissionClient.js` | Backend HTTP+WS istemcisi: planMission, waitForMissionReady, createMissionSocket | useHybridEngine.js |
| `telemetryReconciler.js` | Dar wire-row → geniş uçak şeması birleştirme (yerinde mutasyon) | useHybridEngine.js, useTelemetrySocket.js |

### src/store/ & src/hooks/

| Dosya | Görev |
|---|---|
| `store/drawingStore.js` | Haritadaki her şeyin (bölge, rota, hedef, ölçüm, işaretçi) tek gerçek kaynağı |
| `hooks/useSimulationEngine.js` | Saf yerel SIM veri kaynağı |
| `hooks/useHybridEngine.js` | Hibrit gerçek-backend veri kaynağı |
| `hooks/useTelemetrySocket.js` | ⚠️ Ölü kod — eski mock-WS veri kaynağı |
| `hooks/useSelection.js` | Seçili uçak id'lerinin Set'i |
| `hooks/useThrottledSnapshot.js` | Panel render'ları için ~5Hz React state anlık görüntüsü |
| `hooks/useDrawingStore.js` | drawingStore'un React bağlayıcısı |
| `hooks/useCesiumViewer.js` | Cesium Viewer kurulumu |
| `hooks/useInteractionMode.js` | Aktif araç modu (SELECT/NORMAL/DRAW_*) |
| `hooks/useZoneTool.js, useTargetTool.js, useRouteTool.js, useMeasureTool.js` | Her çizim tipi için araç mantığı |
| `hooks/useDrawingFileIO.js` | Çizimleri dosyaya kaydet/yükle |
| `hooks/useBlackboxReport.js` | Kara kutu raporu üretimi |
| `hooks/useScreenSpaceClickHandler.js` | Tüm çizim katmanlarının ortak tık işleyici fabrikası |
| `hooks/usePointerActions.js` | Mod-bağımsız işaretçi: sağ/orta tık |
| `hooks/useLeftClickTool.js` | Mod-bağımlı sol tık: seçim/kutu-seçim |
| `hooks/useMapInteractions.js` | MapWindow↔MapLasso arası paylaşılan ref/state'leri üretir |

### src/components/ (öne çıkanlar)

| Dosya | Görev |
|---|---|
| `MapWindow.jsx` | **Kök orkestratör** — tüm hook'ları ve ~20 alt bileşeni birbirine bağlar |
| `AircraftLayer.jsx` | Uçak billboard/cluster render — engine.acRef'ten ~30fps |
| `MapLasso.jsx` | usePointerActions + useLeftClickTool'u monte eder |
| `SidePanel.jsx` | Ana yan panel — birim listesi, alarm, sürü özeti, veri kaynağı seçici |
| `UnitDetailsPanel.jsx` | Tek uçak detay paneli |
| `FormationBar.jsx` | Formasyon modu seçici araç çubuğu |
| `MapCommandPanel.jsx / ContextActionMenu.jsx` | Orta-çift-tık bağlam menüsü |
| `ZoneDrawLayer / RouteDrawLayer / TargetLayer / MeasureLayer` | Çizim katmanları (her biri kendi detay panelini besler) |
| `BlackboxReport.jsx` | Uçuş kaydı raporu modalı |

## 7. Dosya Referansı — Backend

`simülasyon-backend/` altında 9 Python dosyası, alt paket yok. Bağımlılık yönü: yapraklar (bağımsız) → onlara bağımlı
olanlar → en üstte `main.py`.

| Dosya | Görev | Bağımlı olduğu dosyalar | Kullanıldığı yer |
|---|---|---|---|
| `main.py` | FastAPI uygulaması — REST orkestrasyon, 50Hz fizik döngüsü, MAVLink + JSON WS | formation, pipeline_config, build_roadmap, fast_create_path, TerrainMap3D | — (giriş noktası) |
| `TerrainMap3D.py` | terrain.tif yükleme, UTM dönüşümü, engel şişirme, zemin/çarpışma/görüş-hattı sorguları | yok | main.py, build_roadmap.py, fast_create_path.py |
| `pipeline_config.py` | Merkezi CONFIG — PRM örnekleme ve irtifa sabitleri | yok | main.py, build_roadmap.py, fast_create_path.py |
| `formation.py` | Formasyon ofset üreticileri + yaw döndürme | yok | main.py |
| `build_roadmap.py` | PRM ağı + macro-grid kurar, diske pickle'lar | TerrainMap3D, hierarchical_roadmap, ibitstar, pipeline_config | main.py |
| `hierarchical_roadmap.py` | Kaba macro-grid katmanı + hub-label ön hesaplama | yok | build_roadmap.py, fast_create_path.py |
| `ibitstar.py` | 3D IBIT* örnekleme planlayıcısı (RTree3D dahil) | yok | build_roadmap.py *(sadece enerji formülü için)* |
| `fast_create_path.py` | Çalışma-zamanı yol planlama: PRM yükle, A* çalıştır, kısalt | TerrainMap3D, hierarchical_roadmap, trajectory_planning, pipeline_config | main.py |
| `trajectory_planning.py` | Fillet-arc / B-spline rota yumuşatma | yok | fast_create_path.py |

## 8. Notlar & Ölü Kod

**Ölü Kod** — `TelemetrySocket.js` + `binaryTelemetryProtocol.js` + `useTelemetrySocket.js` üçlüsü artık
`MapWindow.jsx`'e bağlı değil. Aynı arayüzü sundukları için silinmeleri güvenli ama şu an sadece kendi testlerinde
yaşıyorlar.

**Kullanılmayan Yol** — `ibitstar.py`'nin asıl `IBITStar3D.plan()` arama algoritması canlı istekte HİÇ çağrılmıyor —
sadece `calculate_energy_between_coords` enerji formülü, `build_roadmap.py`'nin kenar ağırlıklandırmasında yeniden
kullanılıyor. Gerçek arama `fast_create_path.py`'de `networkx.astar_path` ile yapılıyor.

**Farklı Hızlar** — Backend'de fizik (`simulation_loop`, 50Hz) ve telemetri gönderimi (`websocket_telemetry`, 20Hz)
BİRBİRİNDEN BAĞIMSIZ döngüler — WS sadece o anki state'i okur, ilerletmez.

**Her Görev Yeniden Kurulur** — `build_roadmap.py` PRM ağını her mission için SIFIRDAN üretir (önbelleklenmiş/paylaşılan
bir graf yok) — bu yüzden görev planlama birkaç saniye ile birkaç on saniye sürebilir.

---

*Bu rapor, projenin `src/` ve `simülasyon-backend/` dizinlerinin doğrudan taranmasıyla üretildi.*
