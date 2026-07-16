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

// İz her tick'te (33ms) değil, uçak başına ~200ms'de bir güncellenir — bir iz
// çizgisinin göze çarpır şekilde her karede değişmesi gerekmiyor. YAYILMIŞ:
// TÜM uçaklar AYNI karede değil (frame % N === 0 olduğunda hepsi birden —
// 500 uçakta tek karede ~27.500 Cartesian3 tahsisi/güncellemesi demekti),
// her uçak `frame % N === ac.id % N` olduğunda KENDİ sırası geldiğinde
// güncellenir — aynı toplam iş 6 kareye eşit dağılır, tek bir karede yük
// zirvesi (spike) oluşmaz.
const TRAIL_UPDATE_EVERY_N_TICKS = 6;
const GUIDANCE_UPDATE_EVERY_N_TICKS = 3;

// Ekran-uzayı kümeleme — uzaklaşınca/yoğun bölgelerde çakışan billboard'ları
// TEK bir uçak ikonu + üzerinde sayı rozetiyle değiştirir (metin etiketi
// DEĞİL — "12 adet HA" yazısı yerine ikonun üzerine bindirilmiş "12" rozeti).
// Throttle edilir (~6/sn @33ms tick) — worldToWindowPx her uçak için matris
// dönüşümü gerektirir, her karede koşulsuz çağırmak gereksiz maliyet olurdu.
const CLUSTER_UPDATE_EVERY_N_TICKS = 5;
// Uçak ikonu boyutu (px) — büyük monitörlerde 34px çok küçük kalıyordu
// ("uçakların boyutu monitörüme küçük geldi" şikayeti). Hücre boyutu bu
// değere yakın tutulur — daha büyük bir hücre, ikonlar ekranda birbirine
// henüz DEĞMEDEN kümelemeyi tetikliyordu ("kümeleme çok erken oluyor"
// şikayeti). CLUSTER_MIN_COUNT de 3'ten 4'e çıkarıldı — 3 uçaklık küçük
// gruplar artık kümeye düşmeden kendi ikonlarıyla görünür kalır, kümeleme
// sadece gerçekten kalabalık noktalarda devreye girer.
const AIRCRAFT_ICON_SIZE_PX = 46;
const CLUSTER_CELL_PX = AIRCRAFT_ICON_SIZE_PX;
const CLUSTER_MIN_COUNT = 4; // 1-3'lük gruplar normal billboard olarak kalır
// Zaten kümeli bir uçak, ızgara hücre sınırında bir-iki komşusunu geçici
// kaybetse bile kümede KALIR (CLUSTER_MIN_COUNT'a değil bu daha düşük eşiğe
// bakılır) — Schmitt-trigger (giriş/çıkış eşiği farklı) deseni: tek bir sabit
// eşikte grup büyüklüğü sınırda 3↔4 arasında gidip geldikçe her ~166ms'de bir
// küme rozeti açılıp kapanıyordu ("yanıp sönme", özellikle uzaktan bakışta
// birçok uçağın birbirine yakın düştüğü durumda belirgindi).
const CLUSTER_MIN_COUNT_STICKY = CLUSTER_MIN_COUNT - 1;
const CLUSTER_BADGE_OFFSET = new Cesium.Cartesian2(19, -19); // ikonun sağ-üst köşesi (AIRCRAFT_ICON_SIZE_PX ile orantılı)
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
const SWARM_COLOR_OBJ_CACHE_MAX = 500;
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
const SELECTED_COLOR = Cesium.Color.fromCssColorString("#ffd166");

// Not: geofence/çarpışma alarmı artık uçağı/izini kırmızıya boyamıyor —
// bu durum Alarm sekmesi/istatistik kartından takip edilir.
function colorForState(ac) {
  if (ac.rtb) return RTB_COLOR;
  return swarmColorObj(ac.swarmId);
}

function colorForStateSelected(ac, isSelected) {
  if (ac.rtb) return RTB_COLOR;
  if (isSelected) return SELECTED_COLOR;
  return swarmColorObj(ac.swarmId);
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
  return Boolean(
    ac?.moving &&
    Array.isArray(ac.currentCoords) &&
    Array.isArray(ac.targetCoords) &&
    (Math.abs(ac.currentCoords[0] - ac.targetCoords[0]) > 1e-8 ||
      Math.abs(ac.currentCoords[1] - ac.targetCoords[1]) > 1e-8)
  );
}

function createClusterSlot(clusterBillboards, clusterBadges) {
  const billboard = clusterBillboards.add({
    position: Cesium.Cartesian3.ZERO,
    width: AIRCRAFT_ICON_SIZE_PX,
    height: AIRCRAFT_ICON_SIZE_PX,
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

  // İz noktaları ([lat, lon] çiftleri — bkz. telemetryReconciler.js#currentCoords)
  // kendi başlarına irtifa taşımaz, bu yüzden TÜM iz noktaları uçağın ŞU ANKİ
  // (görüntülenen) irtifasında çizilir — zemin yüksekliğine düşüp izin "yere
  // yapışması" yerine, önceki davranışla AYNI basit yaklaşıklık.
  const height = displayHeight(aircraft, viewer);
  const result = Array.from({ length: points.length });
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    result[i] = Cesium.Cartesian3.fromDegrees(point[1], point[0], height, undefined, pool[i]);
  }
  return result;
}

// Sürüler arası yer değiştirme (SwarmSwapModal.jsx) sırasında önizlemedeki
// iki uçağı BİRBİRİNDEN AYIRT EDİLEBİLİR şekilde vurgulamak için (kaynak ≠
// aday rengi — "hangisi hangisi" ayrımı olmadan iki uçak da aynı pembe olunca
// kafa karıştırıyordu) — idle/selected/rtb tint mantığını EZER (en yüksek
// öncelik), yeni bir ikon canvas'ı GEREKMEZ, sadece renk override.
const SWAP_SOURCE_COLOR = Cesium.Color.fromCssColorString("#ff2e88");
const SWAP_CANDIDATE_COLOR = Cesium.Color.fromCssColorString("#2effc7");

export default function AircraftLayer({
  viewer,
  engine,
  selection,
  swapPreviewSourceId,
  swapPreviewCandidateId,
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
  const swapPreviewSourceIdRef = useRef(swapPreviewSourceId); swapPreviewSourceIdRef.current = swapPreviewSourceId;
  const swapPreviewCandidateIdRef = useRef(swapPreviewCandidateId); swapPreviewCandidateIdRef.current = swapPreviewCandidateId;
  const showTrailsRef = useRef(showTrails); showTrailsRef.current = showTrails;
  const showRouteGuidanceRef = useRef(showRouteGuidance); showRouteGuidanceRef.current = showRouteGuidance;
  const showClustersRef = useRef(showClusters); showClustersRef.current = showClusters;
  const trailScratchPoolRef = useRef(new Map());
  const guidanceScratchPoolRef = useRef(new Map());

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

  // ── Billboard/polyline kurulumu — SADECE filo değiştiğinde (uçak sayısı/reset) ──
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

    engine.acRef.current.forEach(ac => {
      // Geç/eksik telemetri karesi — konumsuz bir uçak için billboard/iz
      // kurmaya çalışmak Cesium'u (ve dolayısıyla tüm haritayı) çökertir.
      if (!ac || !ac.currentCoords) return;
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
        width: AIRCRAFT_ICON_SIZE_PX, height: AIRCRAFT_ICON_SIZE_PX,
        rotation: screenHeadingRotation(viewer, ac.heading),
        alignedAxis: Cesium.Cartesian3.ZERO, // ekran-uzayı rotasyon (kuzey/heading tabanlı, dünya ekseni değil)
        disableDepthTestDistance: Number.POSITIVE_INFINITY, // zemin/bölge poligonlarının arkasında kaybolmasın
        id: ac.id,
      });
      const key = "idle";
      billboard.setImage(`aircraft-${key}`, AIRCRAFT_ICON_CANVASES[key]);
      stateKeyByIdRef.current.set(ac.id, key);
      billboardByIdRef.current.set(ac.id, billboard);
    });

    return () => {
      safeViewerCleanup(viewer, () => {
        viewer.scene.primitives.remove(billboards);
        viewer.scene.primitives.remove(polylines);
        viewer.scene.primitives.remove(clusterBillboards);
        viewer.scene.primitives.remove(clusterBadges);
      });
      clusterBillboardsRef.current = null;
      clusterBadgesRef.current = null;
      clusterSlotsRef.current = [];
    };
    // engine.fleetVersion: WS motorunda veri asenkron geldiğinden (mount anında
    // acRef boş olabilir), aircraftCount tek başına yeterli değil — filo BÜYÜKLÜĞÜ
    // gerçekten değiştiğinde (0→N ilk frame dahil) de yeniden kurulum gerekir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, engine, engine.fleetVersion]);

  // ── Her tick'te imperatif güncelleme — motora doğrudan abone, throttle YOK ──
  useEffect(() => {
    if (!viewer) return;
    let frame = 0;

    const applyFrame = () => {
      frame++;
      const doCluster = frame % CLUSTER_UPDATE_EVERY_N_TICKS === 0;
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

          const avgLat = g.reduce((s, m) => s + m.ac.currentCoords[0], 0) / g.length;
          const avgLng = g.reduce((s, m) => s + m.ac.currentCoords[1], 0) / g.length;
          // ÖNEMLİ (eski "yanıp sönme" bug'ı): bir kümenin billboard/rozeti
          // HER turda silinip sıfırdan yeniden oluşturuluyordu — Cesium
          // primitive'lerinin bu şekilde sürekli yok edilip yaratılması,
          // hiçbir şey görsel olarak DEĞİŞMESE bile periyodik bir çakışma/
          // titreme izlenimi veriyordu. Düzeltme: sabit boyutlu bir "slot"
          // havuzu (clusterSlotsRef) — her görünür küme kendi INDEX'indeki
          // slotu yeniden kullanır, billboard/rozet nesneleri hiçbir zaman
          // silinip yeniden oluşturulmaz, sadece konum/metin YERİNDE güncellenir.
          const avgHeight = g.reduce((sum, member) => sum + displayHeight(member.ac, viewer), 0) / g.length;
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
        // "idle" ikonu beyaz tabanlı çizildiği için sürü rengiyle tonlanır
        // (çarpımsal tint) — böylece her sürü ekranda farklı renkte görünür.
        // selected/rtb kendi baskılı rengini korur (tint uygulanmaz = beyaz çarpan).
        billboard.color = key === "idle" ? swarmColorObj(ac.swarmId) : Cesium.Color.WHITE;
        // Sürü-değiştirme önizlemesi (SwarmSwapModal.jsx) EN YÜKSEK öncelikle
        // yukarıdaki idle/selected/rtb tint'ini ezer — kaynak/aday FARKLI
        // renklerle (bkz. dosya başı yorumu), geçici, en fazla 2 uçak.
        const isSwapSource = ac.id === swapPreviewSourceIdRef.current;
        const isSwapCandidate = ac.id === swapPreviewCandidateIdRef.current;
        if (isSwapSource) billboard.color = SWAP_SOURCE_COLOR;
        else if (isSwapCandidate) billboard.color = SWAP_CANDIDATE_COLOR;
        billboard.scale = isSel || isSwapSource || isSwapCandidate ? 1.15 : 1;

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
              const scratch = guidanceScratchPoolRef.current.get(ac.id);
              const height = displayHeight(ac, viewer);
              Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], height, undefined, scratch[0]);
              const targetHeight = groundRenderHeightMeters(viewer, ac.targetCoords) ?? 0;
              Cesium.Cartesian3.fromDegrees(ac.targetCoords[1], ac.targetCoords[0], targetHeight, undefined, scratch[1]);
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
