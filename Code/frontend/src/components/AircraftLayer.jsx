// components/AircraftLayer.jsx
// Uçak billboard + iz (trail) katmanı — TAMAMEN imperatif Cesium API'si ile.
// React hiçbir zaman N tane <Entity> reconcile etmez; bu bileşen null render
// eder, bir BillboardCollection/PolylineCollection kurar ve her tick'te
// doğrudan billboard.position/rotation günceller. 500 uçak x 30fps'te
// React reconciliation'ı devre dışı bırakan asıl performans değişikliği
// burada (Leaflet sürümündeki aynı tasarımın Cesium karşılığı).

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getAircraftStateKey, AIRCRAFT_ICON_CANVASES } from "../engine/iconCache.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import { worldToWindowPx, aircraftDisplayHeight, groundRenderHeightMeters, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { groupByScreenGrid } from "../engine/clustering.js";
import { AIRCRAFT_LAYER_CONFIG, SWARM_COLOR_CACHE_MAX } from "../config/index.js";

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
// Hücre boyutu billboard genişliğine (34px) yakın tutulur — daha büyük bir
// hücre, ikonlar ekranda birbirine henüz DEĞMEDEN kümelemeyi tetikliyordu
// ("kümeleme çok erken oluyor" şikayeti). CLUSTER_MIN_COUNT de 3'ten 4'e
// çıkarıldı — 3 uçaklık küçük gruplar artık kümeye düşmeden kendi
// ikonlarıyla görünür kalır, kümeleme sadece gerçekten kalabalık noktalarda devreye girer.
const CLUSTER_CELL_PX = AIRCRAFT_LAYER_CONFIG.clusterCellPx;
const CLUSTER_MIN_COUNT = AIRCRAFT_LAYER_CONFIG.clusterMinCount; // 1-3'lük gruplar normal billboard olarak kalır
// Zaten kümeli bir uçak, ızgara hücre sınırında bir-iki komşusunu geçici
// kaybetse bile kümede KALIR (CLUSTER_MIN_COUNT'a değil bu daha düşük eşiğe
// bakılır) — Schmitt-trigger (giriş/çıkış eşiği farklı) deseni: tek bir sabit
// eşikte grup büyüklüğü sınırda 3↔4 arasında gidip geldikçe her ~166ms'de bir
// küme rozeti açılıp kapanıyordu ("yanıp sönme", özellikle uzaktan bakışta
// birçok uçağın birbirine yakın düştüğü durumda belirgindi).
const CLUSTER_MIN_COUNT_STICKY = CLUSTER_MIN_COUNT - 1;
const CLUSTER_BADGE_OFFSET = new Cesium.Cartesian2(14, -14); // ikonun sağ-üst köşesi
// Küme rozeti/ikonu tek bir sabit "küme rengi" kullanır — içindeki uçaklar
// farklı sürülerden gelip farklı iz renklerine sahip olabildiği için (ekran-
// uzayı kümeleme sürüden bağımsız), karışık renkler yerine tutarlı tek renk.
const CLUSTER_COLOR = Cesium.Color.fromCssColorString("#000000");

// Görüntülenen (ölçeklenmiş) irtifa artık engine/cesiumInteraction.js'te tek
// kaynak (aircraftDisplayHeight) — MapLasso.jsx'in hit-test'i de AYNI
// fonksiyonu kullanır, böylece "billboard nerede görünüyor" ile "hit-test
// neresini kontrol ediyor" birbirinden asla sapmaz.
const displayHeight = (aircraft, viewer) => aircraftDisplayHeight(aircraft, viewer) ?? 0;

// swarmId → Cesium.Color nesnesi önbelleği — getSwarmColor zaten CSS string'i
// önbelliğe alıyordu, ama billboard.color HER TICK'TE (33ms, throttle YOK) o
// string'i Cesium.Color.fromCssColorString'e vererek YENİDEN PARSE ediyordu —
// 300+ uçaklı bir filoda bu, kamera render döngüsüyle rekabet eden gereksiz
// bir ana-thread maliyeti (bkz. kullanıcının "zoom/hareket titriyor" şikayeti,
// bu döngü render kare hızını düşüren adaylardan biriydi). Aynı swarmId için
// aynı Color NESNESİ paylaşılır — billboard.color sadece okunur/kopyalanır,
// mutasyona uğratılmaz, bu yüzden paylaşım güvenli.
// swarmId sayacı oturum boyunca hep artar (bkz. swarmColors.js'teki AYNI
// gerekçe) — sınırsız büyümeyi önlemek için aynı FIFO üst sınır burada da uygulanır.
// Shared verbatim with FleetTrailLayer.jsx's identical cache-size constant —
// see config/index.js's SWARM_COLOR_CACHE_MAX comment.
const SWARM_COLOR_OBJ_CACHE_MAX = SWARM_COLOR_CACHE_MAX;
const swarmColorObjCache = new Map();
function swarmColorObj(swarmId) {
  let color = swarmColorObjCache.get(swarmId);
  if (!color) {
    color = Cesium.Color.fromCssColorString(getSwarmColor(swarmId));
    if (swarmColorObjCache.size >= SWARM_COLOR_OBJ_CACHE_MAX) {
      swarmColorObjCache.delete(swarmColorObjCache.keys().next().value);
    }
    swarmColorObjCache.set(swarmId, color);
  }
  return color;
}

// Sabit durum renkleri modül yüklenirken BİR KEZ parse edilir — RTB/seçili
// rengi hiçbir zaman değişmez, her çağrıda yeniden parse etmenin anlamı yok.
const RTB_COLOR = Cesium.Color.fromCssColorString("#f5a623");
// Matches iconCache.js's STATE_COLORS.selected — the trail of a selected
// aircraft should read the same gold as its icon, not a different color.
const SELECTED_COLOR = Cesium.Color.fromCssColorString("#ffd700");
const OWN_UNIT_COLOR = Cesium.Color.fromCssColorString("#64b5ff");

// Not: geofence/çarpışma alarmı artık uçağı/izini kırmızıya boyamıyor —
// bu durum Alarm sekmesi/istatistik kartından takip edilir.
function colorForState(ac) {
  if (ac.rtb) return RTB_COLOR;
  return swarmColorObj(ac.backendSwarmId ?? ac.swarmId);
}

function colorForStateSelected(ac, isSelected) {
  if (ac.rtb) return RTB_COLOR;
  if (isSelected) return SELECTED_COLOR;
  return swarmColorObj(ac.backendSwarmId ?? ac.swarmId);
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

function dominantClusterHeading(group) {
  const withHeading = group.filter(member => Number.isFinite(Number(member.ac?.heading)));
  const moving = withHeading.filter(member => member.ac?.moving);
  const candidates = moving.length > 0 ? moving : withHeading;
  if (candidates.length === 0) return 0;

  const sectorFor = (heading) => Math.floor(((((heading % 360) + 360) % 360) + 22.5) % 360 / 45);
  const sectorCounts = Array(8).fill(0);
  candidates.forEach(member => {
    sectorCounts[sectorFor(Number(member.ac.heading))] += 1;
  });
  const dominantSector = sectorCounts.indexOf(Math.max(...sectorCounts));
  const dominantMembers = candidates.filter(member => sectorFor(Number(member.ac.heading)) === dominantSector);
  const vector = dominantMembers.reduce((sum, member) => {
    const radians = Cesium.Math.toRadians(Number(member.ac.heading));
    sum.x += Math.sin(radians);
    sum.y += Math.cos(radians);
    return sum;
  }, { x: 0, y: 0 });
  return (Cesium.Math.toDegrees(Math.atan2(vector.x, vector.y)) + 360) % 360;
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

function createClusterSlot(clusterBillboards, clusterBadges) {
  const billboard = clusterBillboards.add({
    position: Cesium.Cartesian3.ZERO,
    width: 34,
    height: 34,
    image: AIRCRAFT_ICON_CANVASES.idle,
    color: CLUSTER_COLOR,
    alignedAxis: Cesium.Cartesian3.ZERO,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    show: false,
  });
  const badge = clusterBadges.add({
    position: Cesium.Cartesian3.ZERO,
    text: "",
    font: "700 12px monospace",
    pixelOffset: CLUSTER_BADGE_OFFSET,
    showBackground: true,
    backgroundColor: CLUSTER_COLOR.withAlpha(0.95),
    backgroundPadding: new Cesium.Cartesian2(4, 2),
    fillColor: Cesium.Color.WHITE,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    show: false,
  });
  return { billboard, badge };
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
}) {
  const billboardByIdRef = useRef(new Map());
  const polylineByIdRef  = useRef(new Map());
  const guidanceByIdRef = useRef(new Map());
  const stateKeyByIdRef  = useRef(new Map());
  const clusterBillboardsRef = useRef(null);
  const clusterBadgesRef = useRef(null);
  const clusterSlotsRef = useRef([]);
  const lastClusteredIdsRef = useRef(new Set());
  const clusterStickyKeyRef = useRef(new Map()); // bkz. clustering.js'in stickyKeyById yorumu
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
    clusterSlotsRef.current.forEach(({ billboard, badge }) => {
      billboard.show = false;
      badge.show = false;
    });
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
    const clusterBadges = new Cesium.LabelCollection({ scene: viewer.scene });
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
    clusterStickyKeyRef.current = new Map();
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
      // Was missing (bkz. bu oturumun OOM denetimi): clustering.js'in
      // stickyKeyById'si bu Map'e her kumeleme gecisinde yazar ama hicbir
      // yerde silmiyordu — bu ucak filodan tamamen ayrilsa bile (redirect/
      // stale-eviction) burada sonsuza dek bir giris olarak kaliyordu.
      // MAVLink systemId alani (1-255) tarafindan zaten sinirlandigi icin tek
      // basina bir OOM nedeni degil, ama gercek bir sizinti — digerleriyle
      // AYNI temizlik disiplinine tabi olmali.
      clusterStickyKeyRef.current.delete(id);
    };

    // forceCluster: kamera moveEnd'ten tetiklendiğinde true — bkz. applyFrame
    // altındaki çağrı sitesi ve viewer.camera.moveEnd.addEventListener bloğu.
    // Kümeleme, worldToWindowPx ile EKRAN-UZAYI piksel konumlarına dayanır;
    // bu konumlar sadece uçağın telemetri konumu değişince değil, KAMERA
    // (zoom/pan/tilt) değişince de değişir. applyFrame eskiden SADECE
    // engine.subscribe (yeni telemetri karesi) ile tetikleniyordu — WS akışı
    // olmayan statik/"CONFIGURED" uçaklar (ör. Fleet Management'tan toplu
    // JSON import) için kamera hareket ettikçe hiçbir yeniden hesaplama
    // olmuyordu, küme rozeti/ikonu son hesaplandığı ekran konumunda donuk
    // kalıyordu (bkz. "101 uçaklık küme zoom'da bölünmüyor" şikayeti).
    const applyFrame = (forceCluster = false) => {
      frame++;

      // ── Artımlı uzlaştırma — bu tick'te GERÇEKTEN yeni görülen uçaklar
      // için entity kur, artık listede olmayanlar için kaldır. Aşağıdaki
      // ana güncelleme döngüsü zaten HER uçak için engine.acRef.current'ı
      // dolaşıyor — bu ayrı bir ek geçiş değil, sadece o döngüden ÖNCE
      // eksik/fazla entity'leri tamamlıyor.
      const currentIds = new Set();
      for (const ac of engine.acRef.current) {
        if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
        currentIds.add(ac.id);
        if (!billboardByIdRef.current.has(ac.id)) ensureAircraftEntity(ac);
      }
      for (const id of billboardByIdRef.current.keys()) {
        if (!currentIds.has(id)) removeAircraftEntity(id);
      }

      const doCluster = forceCluster || frame % CLUSTER_UPDATE_EVERY_N_TICKS === 0;
      const selected = selection.selectedRef.current;

      // ── Ekran-uzayı kümeleme — throttled, O(n) grid bucketing. Metin etiketi
      // DEĞİL: tek bir uçak ikonu + üzerine bindirilmiş sayı rozeti. ──
      if (showClustersRef.current && doCluster && clusterBillboardsRef.current && clusterBadgesRef.current) {
        const projected = [];
        for (const ac of engine.acRef.current) {
          if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
          const p = worldToWindowPx(viewer, ac.currentCoords, displayHeight(ac, viewer));
          if (p) projected.push({ id: ac.id, x: p.x, y: p.y, ac });
        }
        // marginPx: hücre sınırına yakın duran bir uçağın, kendisi hiç
        // hareket etmese bile kamera/render kaynaklı bir-iki piksellik
        // oynamayla farklı bir bucket'a atlayıp küme rozetinin konumunu
        // kaydırmasını önler (bkz. clustering.js'in stickyKeyById yorumu).
        const CLUSTER_STICKY_MARGIN_PX = 6;
        const groups = groupByScreenGrid(projected, CLUSTER_CELL_PX, {
          stickyKeyById: clusterStickyKeyRef.current,
          marginPx: CLUSTER_STICKY_MARGIN_PX,
        });
        const previouslyClustered = lastClusteredIdsRef.current;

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
        let visibleClusterCount = 0;
        for (const g of groups) {
          // Schmitt-trigger: yeni bir küme CLUSTER_MIN_COUNT ister, ama bir
          // önceki turda zaten kümeli olan üyeler içeren bir grup, sınırda bir
          // üyesini kaybetse bile CLUSTER_MIN_COUNT_STICKY ile kümeli kalır.
          const wasClustered = g.some(m => previouslyClustered.has(m.id));
          const isCluster = g.length >= CLUSTER_MIN_COUNT ||
            (wasClustered && g.length >= CLUSTER_MIN_COUNT_STICKY);
          if (!isCluster) continue;
          g.forEach(m => rawClustered.add(m.id));

          // Tek geçişte lat/lng/height toplamı — önceden 3 ayrı .reduce()
          // ile grubu 3 kez dolaşıyordu, tek pass ile aynı sonucu verir.
          const totals = g.reduce((acc, m) => {
            acc.lat += m.ac.currentCoords[0];
            acc.lng += m.ac.currentCoords[1];
            acc.height += displayHeight(m.ac, viewer);
            return acc;
          }, { lat: 0, lng: 0, height: 0 });
          const avgLat = totals.lat / g.length;
          const avgLng = totals.lng / g.length;
          const avgHeight = totals.height / g.length;
          const position = Cesium.Cartesian3.fromDegrees(avgLng, avgLat, avgHeight, undefined, scratchClusterPos);

          let slot = clusterSlotsRef.current[visibleClusterCount];
          if (!slot) {
            slot = createClusterSlot(clusterBillboardsRef.current, clusterBadgesRef.current);
            clusterSlotsRef.current[visibleClusterCount] = slot;
          }
          slot.billboard.position = position;
          slot.billboard.rotation = screenHeadingRotation(viewer, dominantClusterHeading(g));
          slot.billboard.show = true;
          slot.badge.position = position;
          slot.badge.text = `${g.length}`;
          slot.badge.show = true;
          visibleClusterCount++;
        }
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
        // A swarm is one operational object: its symbols, trails and route
        // use the same deterministic colour. Selection/RTB remain higher
        // priority visual states so urgent operator feedback is not hidden.
        billboard.color = colorForStateSelected(ac, isSel);
        // Sürü-değiştirme önizlemesi (SwarmSwapModal.jsx) EN YÜKSEK öncelikle
        // yukarıdaki idle/selected/rtb tint'ini ezer — geçici, en fazla 2 uçak.
        if (swapPreviewIdsRef.current?.has(ac.id)) billboard.color = SWAP_PREVIEW_COLOR;
        billboard.scale = isSel || swapPreviewIdsRef.current?.has(ac.id) ? 1.15 : 1;

        // Uçak başına yayılmış iz güncellemesi — bkz. TRAIL_UPDATE_EVERY_N_TICKS yorumu.
        if (frame % TRAIL_UPDATE_EVERY_N_TICKS === updateSlot(ac.id, TRAIL_UPDATE_EVERY_N_TICKS)) {
          const line = polylineByIdRef.current.get(ac.id);
          if (line) {
            line.show = showTrailsRef.current;
            if (showTrailsRef.current) {
              line.positions = trailPositions(ac.trail, ac, viewer, trailScratchPoolRef.current, ac.id);
              line.material.uniforms.color = colorForStateSelected(ac, isSel).withAlpha(0.42);
            }
          }
        }

        if (frame % GUIDANCE_UPDATE_EVERY_N_TICKS === updateSlot(ac.id, GUIDANCE_UPDATE_EVERY_N_TICKS)) {
          const guidance = guidanceByIdRef.current.get(ac.id);
          if (guidance) {
            const shouldShow = showRouteGuidanceRef.current && hasGuidanceTarget(ac);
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

    // Kamera zoom/pan/tilt bitince (moveEnd — AirspaceLayer.jsx:56-57'deki
    // AYNI desen) kümelemeyi ZORLA yeniden hesapla. moveEnd, bir sürükleme/
    // zoom hareketi SETTLE olunca tek sefer ateşlenir (camera.changed'in
    // sürekli-tetiklenen yüzde-eşik varyantı DEĞİL) — bu yüzden throttle'a
    // gerek yok, forceCluster=true ile CLUSTER_UPDATE_EVERY_N_TICKS
    // modülosunu (frame sayacı hizasız kalabileceğinden statik filolarda hiç
    // tutmayabilir) bu ÇAĞRIYA özel atlıyoruz. Billboard konum güncelleme
    // döngüsü (applyFrame'in alt kısmı) buna ihtiyaç duymaz — billboard'lar
    // zaten dünya-uzayı Cartesian3 konumunda tutulur, Cesium'un kendi render
    // döngüsü kamera değiştiğinde bunları otomatik yeniden projekte eder;
    // SADECE kümeleme bloğu kendi ekran-uzayı piksel hesaplamasını
    // (worldToWindowPx) kendi başına yapıyor, dolayısıyla SADECE o bloğun
    // kamera event'ine ihtiyacı var.
    const onCameraSettle = () => applyFrame(true);
    viewer.camera.moveEnd.addEventListener(onCameraSettle);

    return () => {
      safeViewerCleanup(viewer, () => viewer.camera.moveEnd.removeEventListener(onCameraSettle));
      unsub();
    };
  }, [viewer, engine, selection]);

  return null;
}
