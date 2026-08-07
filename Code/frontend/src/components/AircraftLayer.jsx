// components/AircraftLayer.jsx
// Uçak billboard + iz (trail) katmanı — TAMAMEN imperatif Cesium API'si ile.
// React hiçbir zaman N tane <Entity> reconcile etmez; bu bileşen null render
// eder, bir BillboardCollection/PolylineCollection kurar ve her tick'te
// doğrudan billboard.position/rotation günceller. 500 uçak x 30fps'te
// React reconciliation'ı devre dışı bırakan asıl performans değişikliği
// burada (Leaflet sürümündeki aynı tasarımın Cesium karşılığı).

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getAircraftStateKey, AIRCRAFT_ICON_CANVASES, getClusterIconCanvas, getClusterCountBubbleCanvas } from "../engine/iconCache.js";
import { getSwarmColorCesium } from "../engine/swarmColorsCesium.js";
import { worldToWindowPx, pickGroundLatLng, aircraftDisplayHeight, groundRenderHeightMeters, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { groupByScreenGrid } from "../engine/clustering.js";
import { isMapVisibleAircraft } from "../engine/fleetReconciliation.js";
import { AIRCRAFT_LAYER_CONFIG } from "../config/index.js";

// İz her tick'te (33ms) değil, uçak başına ~200ms'de bir güncellenir — bir iz
// çizgisinin göze çarpır şekilde her karede değişmesi gerekmiyor. YAYILMIŞ:
// TÜM uçaklar AYNI karede değil (frame % N === 0 olduğunda hepsi birden —
// 500 uçakta tek karede ~27.500 Cartesian3 tahsisi/güncellemesi demekti),
// her uçak `frame % N === ac.id % N` olduğunda KENDİ sırası geldiğinde
// güncellenir — aynı toplam iş 6 kareye eşit dağılır, tek bir karede yük
// zirvesi (spike) oluşmaz.
const TRAIL_UPDATE_EVERY_N_TICKS = AIRCRAFT_LAYER_CONFIG.trailUpdateEveryNTicks;
const GUIDANCE_UPDATE_EVERY_N_TICKS = AIRCRAFT_LAYER_CONFIG.guidanceUpdateEveryNTicks;

// Ekran-uzayı kümeleme — uzaklaşınca/yoğun bölgelerde çakışan billboard'ları
// TEK bir uçak ikonu + üzerinde sayı rozetiyle değiştirir (metin etiketi
// DEĞİL — "12 adet HA" yazısı yerine ikonun üzerine bindirilmiş "12" rozeti).
// Throttle edilir (~6/sn @33ms tick) — worldToWindowPx her uçak için matris
// dönüşümü gerektirir, her karede koşulsuz çağırmak gereksiz maliyet olurdu.
const CLUSTER_UPDATE_EVERY_N_TICKS = AIRCRAFT_LAYER_CONFIG.clusterUpdateEveryNTicks;
// Hücre boyutu bir ara TAM OLARAK billboard genişliğine (34px) eşitti —
// ikonlar ekranda neredeyse tamamen üst üste binmeden kümelemeyi
// tetiklemiyordu, bu da normal (aşırı yakın olmayan) zoom seviyelerinde sıkı
// bir grubun temiz bir rozet yerine dağınık/çakışık bir yığın gibi
// görünmesine yol açıyordu ("sadece ekranı anlamlandırmak için ÇOK fazla
// zoom yapmam lazım" olarak bildirildi) — bkz. config/index.js'in
// clusterCellPx yorumu, 56px'e (ikon genişliğinin ~1.65 katı) genişletildi.
// CLUSTER_MIN_COUNT bir ara 3'ten 4'e çıkarılmıştı, ama bu fazla ileri gitti:
// 3 uçaklık bir grup (tek bir sürü/staging zone için yaygın bir büyüklük) ne
// kadar sıkışık dursa da HİÇBİR ZAMAN kümelenmiyordu ("clustering
// gerçekleşmiyor" olarak bildirildi) — geri 3'e alındı.
// Artık sabit değil — HUD CFG'den ayarlanabilir (config/hudConfig.js#
// DEFAULT_CLUSTER_CONFIG), bkz. bileşenin clusterCellPx/clusterMinCount
// prop'ları. Bu ikisi sadece o prop'lar hiç geçirilmezse (ör. testlerde)
// kullanılan varsayılan — CLUSTER_MIN_COUNT_STICKY'nin türetilme mantığı
// (bir eksik) aşağıda AYNI şekilde clusterMinCountRef üzerinden uygulanır.
const DEFAULT_CLUSTER_CELL_PX = AIRCRAFT_LAYER_CONFIG.clusterCellPx;
const DEFAULT_CLUSTER_MIN_COUNT = AIRCRAFT_LAYER_CONFIG.clusterMinCount; // 1-2'lik gruplar normal billboard olarak kalır
// Zaten kümeli bir uçak, ızgara hücre sınırında bir-iki komşusunu geçici
// kaybetse bile kümede KALIR (min count'a değil bu daha düşük eşiğe
// bakılır) — Schmitt-trigger (giriş/çıkış eşiği farklı) deseni: tek bir sabit
// eşikte grup büyüklüğü sınırda 3↔4 arasında gidip geldikçe her ~166ms'de bir
// küme rozeti açılıp kapanıyordu ("yanıp sönme", özellikle uzaktan bakışta
// birçok uçağın birbirine yakın düştüğü durumda belirgindi).
// Sticky eşiğin geçerli sayılması için, YENİ grubun ÖNCEKİ turdaki
// kümesiyle örtüşme oranı (retention) en az bu kadar olmalı — sadece "en az
// bir üye ortak" değil, "üyelerin ÇOĞU hâlâ aynı" (bkz. AircraftLayer.jsx'in
// kullanım yorumu: "yeni oluşan 2 uçaklık grup asla küme olmamalı").
const CLUSTER_RETENTION_RATIO = 0.5;
// Küme ikonu bir uçak ikonuyla AYNI silüeti kullanır (bkz.
// buildClusterIconCanvas, iconCache.js) ve AYNI boyutu (34px) — farklı bir
// boyut billboard'u orantısız gererdi. Sayı bu ikonun İÇİNE gömülü DEĞİL —
// okunaklılık için ayrı, YUVARLAK beyaz baloncuklu bir billboard (Label
// DEĞİL — Label'ın arkaplanı her zaman dikdörtgendir, bkz.
// getClusterCountBubbleCanvas, iconCache.js) ikonun köşesine bindirilir.
const CLUSTER_BADGE_SIZE = 34;
const CLUSTER_COUNT_BUBBLE_SIZE = 20;
const CLUSTER_BADGE_OFFSET = new Cesium.Cartesian2(15, -15); // ikonun sağ-üst köşesi

// Görüntülenen (ölçeklenmiş) irtifa artık engine/cesiumInteraction.js'te tek
// kaynak (aircraftDisplayHeight) — MapLasso.jsx'in hit-test'i de AYNI
// fonksiyonu kullanır, böylece "billboard nerede görünüyor" ile "hit-test
// neresini kontrol ediyor" birbirinden asla sapmaz.
const displayHeight = (aircraft, viewer) => aircraftDisplayHeight(aircraft, viewer) ?? 0;

// swarmId → Cesium.Color nesnesi önbelleği artık engine/swarmColorsCesium.js'te
// paylaşılan tek kaynak (getSwarmColorCesium) — billboard.color HER TICK'TE
// (33ms, throttle YOK) okunduğundan (bkz. kullanıcının "zoom/hareket titriyor"
// şikayeti) burada AYRICA bir CSS-string yeniden-parse'ından kaçınmak önemli,
// ama bu artık FleetTrailLayer.jsx/MissionRouteLayer.jsx ile PAYLAŞILAN aynı
// önbellek — üç ayrı kopya yerine tek bir kaynak.

// Sabit durum renkleri modül yüklenirken BİR KEZ parse edilir — RTB/seçili
// rengi hiçbir zaman değişmez, her çağrıda yeniden parse etmenin anlamı yok.
const RTB_COLOR = Cesium.Color.fromCssColorString("#f5a623");
// Matches iconCache.js's STATE_COLORS.selected — the trail of a selected
// aircraft should read the same gold as its icon, not a different color.
const SELECTED_COLOR = Cesium.Color.fromCssColorString("#ffd700");

// Not: geofence/çarpışma alarmı artık uçağı/izini kırmızıya boyamıyor —
// bu durum Alarm sekmesi/istatistik kartından takip edilir.
function colorForState(ac) {
  if (ac.rtb) return RTB_COLOR;
  return getSwarmColorCesium(ac.swarmId);
}

function colorForStateSelected(ac, isSelected) {
  if (ac.rtb) return RTB_COLOR;
  if (isSelected) return SELECTED_COLOR;
  return getSwarmColorCesium(ac.swarmId);
}

// ── Tahsis azaltma — Cesium scratch nesneleri ───────────────────────────────
// billboard.position/label.position setter'ları değeri KOPYALAR (bkz.
// Cesium kaynağı: `Cartesian3.clone(value, this._position)`) — bu yüzden
// TEK bir modül-seviyesi scratch Cartesian3'ü tüm uçaklar arasında sırayla
// paylaşmak güvenlidir: her `billboard.position = scratch` çağrısı anında
// kendi kopyasını alır, bir sonraki uçak için scratch'in üzerine yazılması
// önceki billboard'u ETKİLEMEZ. 250 uçak @ 30Hz'de bu, saniyede ~7500 yeni
// Cartesian3 tahsisini SIFIRA indirir.
const scratchBillboardPos = new Cesium.Cartesian3();
const scratchClusterPos = new Cesium.Cartesian3();

function updateSlot(id, modulo) {
  if (Number.isFinite(Number(id))) return Math.abs(Number(id)) % modulo;
  const text = String(id ?? "");
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = ((hash * 31) + text.charCodeAt(i)) | 0;
  return Math.abs(hash) % modulo;
}

function screenHeadingRotation(viewer, heading) {
  const cameraHeading = Number.isFinite(viewer?.camera?.heading) ? viewer.camera.heading : 0;
  return Cesium.Math.toRadians(-(Number(heading) || 0)) + cameraHeading;
}

function hasGuidanceTarget(ac) {
  const target = ac?.mission?.activeWaypoint?.coordinate;
  return Boolean(
    ac?.mission?.status === "ACTIVE" &&
    !ac?.telemetry?.stale &&
    Array.isArray(ac.currentCoords) &&
    Array.isArray(target) &&
    (Math.abs(ac.currentCoords[0] - target[0]) > 1e-8 ||
      Math.abs(ac.currentCoords[1] - target[1]) > 1e-8)
  );
}

// Uçak-şekilli billboard (bkz. iconCache.js#getClusterIconCanvas) + ayrı,
// köşeye bindirilmiş YUVARLAK beyaz sayı baloncuğu (kendi de bir billboard —
// bkz. iconCache.js#getClusterCountBubbleCanvas — bir Cesium Label'ın
// arkaplanı her zaman dikdörtgen olduğu için buna Label kullanılmıyor).
// `id` HER İKİSİNE de set edilir — scene.pick() ister ikonu ister sayı
// baloncuğunu vursun, aynı "aircraft-cluster" nesnesi döner. Slot yeniden
// kullanıldığında (bkz. çağıran döngü) memberIds/count güncellenir.
function createClusterSlot(clusterBillboards, clusterBadges, memberIds) {
  const id = { type: "aircraft-cluster", memberIds, count: memberIds.length };
  const billboard = clusterBillboards.add({
    position: Cesium.Cartesian3.ZERO,
    width: CLUSTER_BADGE_SIZE,
    height: CLUSTER_BADGE_SIZE,
    alignedAxis: Cesium.Cartesian3.ZERO,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    id,
    show: false,
  });
  const badge = clusterBadges.add({
    position: Cesium.Cartesian3.ZERO,
    width: CLUSTER_COUNT_BUBBLE_SIZE,
    height: CLUSTER_COUNT_BUBBLE_SIZE,
    pixelOffset: CLUSTER_BADGE_OFFSET,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    id,
    show: false,
  });
  return { billboard, badge, imageKey: null, badgeCount: null };
}

// trail bazen (WS bağlantısı henüz ilk kareyi tamamlamamışken/geç gelen
// telemetri) boş ya da undefined gelebilir — savunmacı kontrol olmadan
// .map çağrısı tüm katmanı çökertip haritayı beyaz ekrana düşürürdü.
//
// scratchPool: Map<aircraftId, Cartesian3[]> — her uçağın kendi kalıcı
// Cartesian3 havuzu, iz noktası başına BİR KEZ tahsis edilir ve sonraki her
// güncellemede fromDegrees'in result parametresiyle YERİNDE yeniden yazılır.
// DIŞ dizi (result) yine de HER ÇAĞRIDA taze oluşturulur — Cesium'un
// polyline.positions setter'ının aynı dizi REFERANSINI "değişmemiş" sayıp
// güncellemeyi sessizce atlama ihtimaline karşı ucuz ama güvenli bir önlem
// (asıl maliyetli kısım olan Cartesian3 nesneleri yine de paylaşılıp yeniden
// kullanılıyor — dizinin kendisi sadece birkaç referans, ucuz).
function trailPositions(trail, aircraft, viewer, scratchPool, aircraftId) {
  const points = trail || [];
  let pool = scratchPool.get(aircraftId);
  if (!pool) { pool = []; scratchPool.set(aircraftId, pool); }
  while (pool.length < points.length) pool.push(new Cesium.Cartesian3());

  const result = Array.from({ length: points.length });
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const height = aircraftDisplayHeight({
      currentCoords: point,
      altitudeMslFt: point[2],
      altitudeEllipsoidFt: point[3],
    }, viewer) ?? displayHeight(aircraft, viewer);
    result[i] = Cesium.Cartesian3.fromDegrees(point[1], point[0], height, undefined, pool[i]);
  }
  return result;
}

// Sürüler arası yer değiştirme (SwarmSwapModal.jsx) sırasında önizlemedeki
// iki uçağı vurgulamak için — idle/selected/rtb tint mantığını EZER (en
// yüksek öncelik), yeni bir ikon canvas'ı GEREKMEZ, sadece renk override.
const SWAP_PREVIEW_COLOR = Cesium.Color.fromCssColorString("#ff2e88");

export default function AircraftLayer({
  viewer,
  engine,
  selection,
  swapPreviewIds,
  showTrails = true,
  showRouteGuidance = true,
  showClusters = true,
  clusterCellPx = DEFAULT_CLUSTER_CELL_PX,
  clusterMinCount = DEFAULT_CLUSTER_MIN_COUNT,
}) {
  const billboardByIdRef = useRef(new Map());
  const polylineByIdRef  = useRef(new Map());
  const guidanceByIdRef = useRef(new Map());
  const stateKeyByIdRef  = useRef(new Map());
  const clusterCellPxRef = useRef(clusterCellPx); clusterCellPxRef.current = clusterCellPx;
  const clusterMinCountRef = useRef(clusterMinCount); clusterMinCountRef.current = clusterMinCount;
  const clusterBillboardsRef = useRef(null);
  const clusterBadgesRef = useRef(null);
  const clusterSlotsRef = useRef([]);
  const lastClusteredIdsRef = useRef(new Set());
  // id -> the Set of member ids it was clustered WITH last tick — used to
  // compute a retention ratio (Madde 5: "sadece aynı üyelerin çoğu
  // korunuyorsa" sticky eşiği geçerli olmalı, sadece "en az bir ortak üye"
  // değil). Every id in a given group shares the SAME Set object reference,
  // so a later lookup can tell two members came from the same prior group.
  const lastClusterGroupByIdRef = useRef(new Map());
  const swapPreviewIdsRef = useRef(swapPreviewIds); swapPreviewIdsRef.current = swapPreviewIds;
  const showTrailsRef = useRef(showTrails); showTrailsRef.current = showTrails;
  const showRouteGuidanceRef = useRef(showRouteGuidance); showRouteGuidanceRef.current = showRouteGuidance;
  const showClustersRef = useRef(showClusters); showClustersRef.current = showClusters;
  const trailScratchPoolRef = useRef(new Map());
  const guidanceScratchPoolRef = useRef(new Map());
  // aircraftId -> last successfully-sampled guidance-line target height
  // (meters). groundRenderHeightMeters (engine/cesiumInteraction.js) returns
  // null whenever the terrain tile under the target hasn't finished loading
  // yet at THIS sampling tick (documented on that function itself) — falling
  // back to a hard 0 in that case snaps the line's endpoint to ellipsoid sea
  // level, which can be meaningfully different from wherever the SAME
  // coordinate's Target/GCS/Marker/Airport billboard actually renders (those
  // all use Cesium's own continuously-updating HeightReference.CLAMP_TO_GROUND,
  // which doesn't have this one-shot-sample gap) — the reported "guidance
  // line doesn't reach the target, only when zoomed in" symptom. Falling
  // back to the last REAL sample for this aircraft instead of a hard 0 keeps
  // the line at approximately the right height through a brief tile-loading
  // gap instead of visibly snapping to sea level.
  const guidanceTargetHeightByIdRef = useRef(new Map());
  // Uçak billboard/polyline'larının YAŞADIĞI kalıcı koleksiyonlar — artık
  // SADECE viewer değişince kurulur/yıkılır (bkz. aşağıdaki kurulum effect'i).
  const billboardsCollectionRef = useRef(null);
  const polylinesCollectionRef = useRef(null);

  useEffect(() => {
    polylineByIdRef.current.forEach(line => { line.show = showTrails; });
  }, [showTrails]);

  useEffect(() => {
    if (!showRouteGuidance) guidanceByIdRef.current.forEach(line => { line.show = false; });
  }, [showRouteGuidance]);

  useEffect(() => {
    if (showClusters) return;
    lastClusteredIdsRef.current = new Set();
    lastClusterGroupByIdRef.current = new Map();
    clusterSlotsRef.current.forEach(({ billboard, badge }) => { billboard.show = false; badge.show = false; });
    billboardByIdRef.current.forEach(billboard => { billboard.show = true; });
  }, [showClusters]);

  // ── Koleksiyon kurulumu — SADECE viewer değişince (bkz. dosya başı roadmap
  // notu: "AircraftLayer.jsx'in fleetVersion-değişince-TAM-yeniden-kurulum
  // sorunu"). ESKİDEN bu effect `engine.fleetVersion`'a da bağımlıydı — filo
  // id KÜMESİ her değiştiğinde (yeni mission dispatch, redirect, stale-
  // eviction — normal operasyon sırasında sık sık olan şeyler, ÖZELLİKLE
  // yüzlerce uçaklık bir filoda) TÜM billboard/polyline/guidance koleksiyonu
  // yıkılıp SIFIRDAN kuruluyordu: N uçaklık bir filoda tek bir uçağın
  // gelmesi/gitmesi bile geri kalan N-1 uçağın da GPU tarafındaki texture/
  // buffer'larının atılıp yeniden tahsis edilmesi demekti. 500 uçaklık bir
  // filoda tekrarlayan mission dispatch'leri boyunca bu döngü, "mid of
  // missions" bildirilen bellek büyümesinin asıl kaynağıydı — artık bu
  // koleksiyonlar viewer'ın YAŞAM SÜRESİ boyunca sabit kalıyor, uçak başına
  // entity'ler aşağıdaki applyFrame içinde TEK TEK/artımlı olarak
  // ekleniyor/kaldırılıyor (bkz. ensureAircraftEntity/removeAircraftEntity).
  useEffect(() => {
    if (!viewer) return;

    const billboards = new Cesium.BillboardCollection({ scene: viewer.scene });
    const polylines = new Cesium.PolylineCollection();
    const clusterBillboards = new Cesium.BillboardCollection({ scene: viewer.scene });
    const clusterBadges = new Cesium.BillboardCollection({ scene: viewer.scene });
    viewer.scene.primitives.add(billboards);
    viewer.scene.primitives.add(polylines);
    viewer.scene.primitives.add(clusterBillboards);
    viewer.scene.primitives.add(clusterBadges);
    billboardsCollectionRef.current = billboards;
    polylinesCollectionRef.current = polylines;
    clusterBillboardsRef.current = clusterBillboards;
    clusterBadgesRef.current = clusterBadges;
    clusterSlotsRef.current = [];
    billboardByIdRef.current.clear();
    polylineByIdRef.current.clear();
    guidanceByIdRef.current.clear();
    stateKeyByIdRef.current.clear();
    lastClusteredIdsRef.current = new Set();
    lastClusterGroupByIdRef.current = new Map();
    trailScratchPoolRef.current = new Map();
    guidanceScratchPoolRef.current = new Map();
    guidanceTargetHeightByIdRef.current = new Map();

    return () => {
      safeViewerCleanup(viewer, () => {
        viewer.scene.primitives.remove(billboards);
        viewer.scene.primitives.remove(polylines);
        viewer.scene.primitives.remove(clusterBillboards);
        viewer.scene.primitives.remove(clusterBadges);
      });
      billboardsCollectionRef.current = null;
      polylinesCollectionRef.current = null;
      clusterBillboardsRef.current = null;
      clusterBadgesRef.current = null;
      clusterSlotsRef.current = [];
    };
  }, [viewer]);

  // ── Her tick'te imperatif güncelleme — motora doğrudan abone, throttle YOK ──
  useEffect(() => {
    if (!viewer) return;
    let frame = 0;

    // Tek bir uçak için billboard + iz + rehber çizgisi kurar — eskiden
    // yukarıdaki kurulum effect'inin TÜM filo için tek seferde yaptığı işin
    // AYNISI, artık yeni görülen HER uçak için tek tek (bkz. applyFrame'in
    // başındaki uzlaştırma döngüsü).
    const ensureAircraftEntity = (ac) => {
      const billboards = billboardsCollectionRef.current;
      const polylines = polylinesCollectionRef.current;
      if (!billboards || !polylines || billboardByIdRef.current.has(ac.id)) return;

      const line = polylines.add({
        positions: trailPositions(ac.trail, ac, viewer, trailScratchPoolRef.current, ac.id),
        width: 1.2,
        show: showTrailsRef.current,
        material: Cesium.Material.fromType(Cesium.Material.ColorType, {
          color: colorForState(ac).withAlpha(0.42),
        }),
      });
      polylineByIdRef.current.set(ac.id, line);

      const guidanceScratch = [new Cesium.Cartesian3(), new Cesium.Cartesian3()];
      guidanceScratchPoolRef.current.set(ac.id, guidanceScratch);
      const guidance = polylines.add({
        positions: [Cesium.Cartesian3.ZERO, Cesium.Cartesian3.ZERO],
        width: 1.5,
        show: showRouteGuidanceRef.current && hasGuidanceTarget(ac),
        material: Cesium.Material.fromType(Cesium.Material.PolylineDashType, {
          color: colorForState(ac).withAlpha(0.72),
          dashLength: 14,
        }),
      });
      guidanceByIdRef.current.set(ac.id, guidance);

      const billboard = billboards.add({
        position: Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac, viewer), undefined, scratchBillboardPos),
        width: 34, height: 34,
        rotation: screenHeadingRotation(viewer, ac.heading),
        alignedAxis: Cesium.Cartesian3.ZERO, // ekran-uzayı rotasyon (kuzey/heading tabanlı, dünya ekseni değil)
        disableDepthTestDistance: Number.POSITIVE_INFINITY, // zemin/bölge poligonlarının arkasında kaybolmasın
        id: ac.id,
      });
      const key = "idle";
      billboard.setImage(`aircraft-${key}`, AIRCRAFT_ICON_CANVASES[key]);
      stateKeyByIdRef.current.set(ac.id, key);
      billboardByIdRef.current.set(ac.id, billboard);
    };

    // Filodan düşmüş (redirect edilmiş/stale/mission bitmiş) bir uçağın
    // entity'lerini kaldırır — koleksiyonun KENDİSİNİ değil, sadece bu TEK
    // uçağın billboard/polyline/guidance'ını (BillboardCollection.remove/
    // PolylineCollection.remove tek bir öğeyi serbest bırakır, komşularına
    // dokunmaz).
    const removeAircraftEntity = (id) => {
      const billboards = billboardsCollectionRef.current;
      const polylines = polylinesCollectionRef.current;
      const billboard = billboardByIdRef.current.get(id);
      if (billboard) { if (billboards) billboards.remove(billboard); billboardByIdRef.current.delete(id); }
      const line = polylineByIdRef.current.get(id);
      if (line) { if (polylines) polylines.remove(line); polylineByIdRef.current.delete(id); }
      const guidance = guidanceByIdRef.current.get(id);
      if (guidance) { if (polylines) polylines.remove(guidance); guidanceByIdRef.current.delete(id); }
      stateKeyByIdRef.current.delete(id);
      trailScratchPoolRef.current.delete(id);
      guidanceScratchPoolRef.current.delete(id);
      guidanceTargetHeightByIdRef.current.delete(id);
    };

    const applyFrame = () => {
      frame++;

      // ── Artımlı uzlaştırma — bu tick'te GERÇEKTEN yeni görülen uçaklar
      // için entity kur, artık listede olmayanlar için kaldır. Aşağıdaki
      // ana güncelleme döngüsü zaten HER uçak için engine.acRef.current'ı
      // dolaşıyor — bu ayrı bir ek geçiş değil, sadece o döngüden ÖNCE
      // eksik/fazla entity'leri tamamlıyor.
      const currentIds = new Set();
      for (const ac of engine.acRef.current) {
        if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
        // Every fleetStatus renders here EXCEPT an explicitly disabled
        // airframe (see fleetReconciliation.js#isMapVisibleAircraft) —
        // CONFIGURED/AWAITING_TELEMETRY roster entries are shown parked at
        // their assigned start-zone/ground position so the operator can see
        // their staged fleet before any mission dispatches.
        if (!isMapVisibleAircraft(ac)) continue;
        currentIds.add(ac.id);
        if (!billboardByIdRef.current.has(ac.id)) ensureAircraftEntity(ac);
      }
      for (const id of billboardByIdRef.current.keys()) {
        if (!currentIds.has(id)) removeAircraftEntity(id);
      }

      const doCluster = frame % CLUSTER_UPDATE_EVERY_N_TICKS === 0;
      const selected = selection.selectedRef.current;

      // ── Ekran-uzayı kümeleme — throttled, O(n) grid bucketing. Uçak-şekilli
      // billboard + köşesine bindirilmiş beyaz sayı baloncuğu (Label) —
      // bkz. iconCache.js#getClusterIconCanvas ve createClusterSlot. ──
      if (showClustersRef.current && doCluster && clusterBillboardsRef.current && clusterBadgesRef.current) {
        const projected = [];
        for (const ac of engine.acRef.current) {
          if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
          if (!isMapVisibleAircraft(ac)) continue; // bkz. yukarıdaki uzlaştırma döngüsünün aynı kontrolü
          const p = worldToWindowPx(viewer, ac.currentCoords, displayHeight(ac, viewer));
          if (p) projected.push({ id: ac.id, x: p.x, y: p.y, ac });
        }
        // Artık gerçek piksel mesafesine göre kümeleniyor (bkz. clustering.js'in
        // kendi başlık yorumu) — kameranın pan/zoom'una göre değişmez, ayrıca
        // bir "sticky hücre" hatırlama mekanizmasına ihtiyaç duymaz. maxDiameterPx
        // varsayılanı (2×cellSizePx) uzun bir hat halinde dizilmiş uçakların
        // zincirleme birleşerek TEK dev kümeye dönüşmesini engeller.
        const groups = groupByScreenGrid(projected, clusterCellPxRef.current);
        const previousGroupById = lastClusterGroupByIdRef.current;

        // ÖNEMLİ (eski hâlin "yanıp sönme" bug'ı): önceki sürüm, hangi uçakların
        // "kümeli" sayılacağına histerezis'li ayrı bir set (nextClustered) ile
        // karar veriyor, ama rozet/küme-ikonu render döngüsünü HÂLÂ ham
        // `groups`'a göre çiziyordu. Bir uçağın grubu eşiğin altına düşünce
        // histerezis onu "kümeli" saymaya (individual billboard GİZLİ) devam
        // ediyordu, ama ham grup artık eşiği karşılamadığından o grup için HİÇBİR
        // rozet çizilmiyordu — uçak birkaç yeniden-hesaplama boyunca (~332ms)
        // NE tekil ikon NE rozet olarak görünüyordu (tamamen kayboluyordu),
        // özellikle uzaktan bakışta (çok uçak sınır eşiğine yakın kümelendiğinde)
        // bu tekrar tekrar olup "titreme/yanıp sönme" gibi algılanıyordu.
        // Düzeltme: kümeli sayılma kararı VE rozet render'ı AYNI döngüde, AYNI
        // veriden yapılır — ikisi hiçbir zaman birbirinden sapamaz.
        const rawClustered = new Set();
        const nextGroupById = new Map();
        let visibleClusterCount = 0;
        for (const g of groups) {
          // Schmitt-trigger: yeni bir küme CLUSTER_MIN_COUNT ister, ama
          // ÖNCEKİ turdaki kümesinin ÇOĞUNLUĞUNU (retention >= 0.5) hâlâ
          // taşıyan bir grup, sınırda bir üyesini kaybetse bile
          // CLUSTER_MIN_COUNT_STICKY ile kümeli kalır — sadece "en az bir
          // ortak üye" yeterli SAYILMAZ (bu, yeni oluşmuş bir 2'li grubun
          // yanlışlıkla sticky sayılmasını önler).
          let bestRetention = 0;
          const seenPrevGroups = new Set();
          for (const m of g) {
            const prevGroup = previousGroupById.get(m.id);
            if (!prevGroup || seenPrevGroups.has(prevGroup)) continue;
            seenPrevGroups.add(prevGroup);
            let overlap = 0;
            for (const mm of g) if (prevGroup.has(mm.id)) overlap += 1;
            bestRetention = Math.max(bestRetention, overlap / prevGroup.size);
          }
          const wasClustered = bestRetention >= CLUSTER_RETENTION_RATIO;
          const minCount = clusterMinCountRef.current;
          const isCluster = g.length >= minCount ||
            (wasClustered && g.length >= minCount - 1);
          if (!isCluster) continue;
          const memberIdSet = new Set(g.map(m => m.id));
          g.forEach(m => { rawClustered.add(m.id); nextGroupById.set(m.id, memberIdSet); });

          // Madde 6: enlem/boylam ORTALAMASI YOK (antimeridyen-güvensiz) —
          // grubun zaten hesaplanmış ekran-uzayı noktalarının merkezi
          // (avgX/avgY) alınıp pickGroundLatLng (engine/cesiumInteraction.js)
          // ile GERİ dünya koordinatına çevriliyor. Ekran-uzayı merkez asla
          // "yanlış kıtaya" düşmez çünkü boylam hiç ortalanmıyor.
          const screenTotals = g.reduce((acc, m) => {
            acc.x += m.x; acc.y += m.y; acc.height += displayHeight(m.ac, viewer);
            return acc;
          }, { x: 0, y: 0, height: 0 });
          const avgHeight = screenTotals.height / g.length;
          const ground = pickGroundLatLng(viewer, { x: screenTotals.x / g.length, y: screenTotals.y / g.length });
          let position;
          if (ground) {
            const [lat, lng] = ground;
            position = Cesium.Cartesian3.fromDegrees(lng, lat, avgHeight, undefined, scratchClusterPos);
          } else {
            // Nadir yedek yol (arazi/elipsoid kesişimi başarısız) — kaba bir
            // enlem/boylam ortalaması, hiç konum göstermemekten iyidir.
            const totals = g.reduce((acc, m) => {
              acc.lat += m.ac.currentCoords[0]; acc.lng += m.ac.currentCoords[1];
              return acc;
            }, { lat: 0, lng: 0 });
            position = Cesium.Cartesian3.fromDegrees(totals.lng / g.length, totals.lat / g.length, avgHeight, undefined, scratchClusterPos);
          }

          let slot = clusterSlotsRef.current[visibleClusterCount];
          if (!slot) {
            slot = createClusterSlot(clusterBillboardsRef.current, clusterBadgesRef.current, [...memberIdSet]);
            clusterSlotsRef.current[visibleClusterCount] = slot;
          }
          const id = { type: "aircraft-cluster", memberIds: [...memberIdSet], count: g.length };
          slot.billboard.id = id;
          slot.badge.id = id;
          const isSelectedCluster = g.some(m => selected.has(m.id));
          const imageKey = isSelectedCluster ? "sel" : "idle";
          if (slot.imageKey !== imageKey) {
            slot.billboard.setImage(`cluster-${imageKey}`, getClusterIconCanvas(isSelectedCluster));
            slot.imageKey = imageKey;
          }
          slot.billboard.position = position;
          slot.billboard.show = true;
          if (slot.badgeCount !== g.length) {
            slot.badge.setImage(`cluster-count-${g.length}`, getClusterCountBubbleCanvas(g.length));
            slot.badgeCount = g.length;
          }
          slot.badge.position = position;
          slot.badge.show = true;
          visibleClusterCount++;
        }
        lastClusterGroupByIdRef.current = nextGroupById;
        for (let i = visibleClusterCount; i < clusterSlotsRef.current.length; i++) {
          clusterSlotsRef.current[i].billboard.show = false;
          clusterSlotsRef.current[i].badge.show = false;
        }
        lastClusteredIdsRef.current = rawClustered;
      }
      const lastClustered = lastClusteredIdsRef.current;

      for (const ac of engine.acRef.current) {
        if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
        const billboard = billboardByIdRef.current.get(ac.id);
        if (!billboard) continue;

        billboard.show = !showClustersRef.current || !lastClustered.has(ac.id);
        billboard.position = Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac, viewer), undefined, scratchBillboardPos);
        billboard.rotation = screenHeadingRotation(viewer, ac.heading);

        const isSel = selected.has(ac.id);
        const key = getAircraftStateKey(isSel, ac.rtb);
        if (stateKeyByIdRef.current.get(ac.id) !== key) {
          billboard.setImage(`aircraft-${key}`, AIRCRAFT_ICON_CANVASES[key]);
          stateKeyByIdRef.current.set(ac.id, key);
        }
        // Icon tint now matches the same swarm color used for its trail/route
        // (colorForStateSelected — RTB/selected still take priority over
        // swarm color, exactly as the trail already did) — a swarm reads as
        // one consistent color across its icons, trail, and flight path.
        // "idle" state's own canvas fill is plain white (see iconCache.js's
        // STATE_COLORS.idle), so this tint IS the icon's entire visible
        // color; "selected"/"rtb" canvases are already drawn in
        // near-identical colors to SELECTED_COLOR/RTB_COLOR, so tinting them
        // too changes nothing visible for those two states.
        billboard.color = colorForStateSelected(ac, isSel);
        // Sürü-değiştirme önizlemesi (SwarmSwapModal.jsx) EN YÜKSEK öncelikle
        // yukarıdaki idle/selected/rtb tint'ini ezer — geçici, en fazla 2 uçak.
        if (swapPreviewIdsRef.current?.has(ac.id)) billboard.color = SWAP_PREVIEW_COLOR;
        billboard.scale = isSel || swapPreviewIdsRef.current?.has(ac.id) ? 1.15 : 1;

        // Uçak başına yayılmış iz güncellemesi — bkz. TRAIL_UPDATE_EVERY_N_TICKS yorumu.
        // Madde 8: kümedeki (ve seçili OLMAYAN) bir uçağın izi/rota rehberi
        // gizlenir — yoğun bölgelerde görsel karmaşayı azaltır. Seçili bir
        // üye kümeliyken bile kendi izini görmeye devam eder.
        const clusteredUnselected = showClustersRef.current && lastClustered.has(ac.id) && !isSel;
        if (frame % TRAIL_UPDATE_EVERY_N_TICKS === updateSlot(ac.id, TRAIL_UPDATE_EVERY_N_TICKS)) {
          const line = polylineByIdRef.current.get(ac.id);
          if (line) {
            line.show = showTrailsRef.current && !clusteredUnselected;
            if (showTrailsRef.current) {
              line.positions = trailPositions(ac.trail, ac, viewer, trailScratchPoolRef.current, ac.id);
              line.material.uniforms.color = colorForStateSelected(ac, isSel).withAlpha(0.42);
            }
          }
        }

        if (frame % GUIDANCE_UPDATE_EVERY_N_TICKS === updateSlot(ac.id, GUIDANCE_UPDATE_EVERY_N_TICKS)) {
          const guidance = guidanceByIdRef.current.get(ac.id);
          if (guidance) {
            const shouldShow = showRouteGuidanceRef.current && hasGuidanceTarget(ac) && !clusteredUnselected;
            guidance.show = shouldShow;
            if (shouldShow) {
              const target = ac.mission.activeWaypoint.coordinate;
              const scratch = guidanceScratchPoolRef.current.get(ac.id);
              const height = displayHeight(ac, viewer);
              Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], height, undefined, scratch[0]);
              const sampledHeight = groundRenderHeightMeters(viewer, target);
              const targetHeight = sampledHeight ?? guidanceTargetHeightByIdRef.current.get(ac.id) ?? 0;
              if (sampledHeight != null) guidanceTargetHeightByIdRef.current.set(ac.id, sampledHeight);
              Cesium.Cartesian3.fromDegrees(target[1], target[0], targetHeight, undefined, scratch[1]);
              guidance.positions = [scratch[0], scratch[1]];
              guidance.material.uniforms.color = colorForStateSelected(ac, isSel).withAlpha(0.72);
            }
          }
        }
      }
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return unsub;
  }, [viewer, engine, selection]);

  return null;
}
