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
import { worldToWindowPx, aircraftDisplayHeight } from "../engine/cesiumInteraction.js";
import { groupByScreenGrid } from "../engine/clustering.js";

// İz her tick'te (33ms) değil, uçak başına ~200ms'de bir güncellenir — bir iz
// çizgisinin göze çarpır şekilde her karede değişmesi gerekmiyor. YAYILMIŞ:
// TÜM uçaklar AYNI karede değil (frame % N === 0 olduğunda hepsi birden —
// 500 uçakta tek karede ~27.500 Cartesian3 tahsisi/güncellemesi demekti),
// her uçak `frame % N === ac.id % N` olduğunda KENDİ sırası geldiğinde
// güncellenir — aynı toplam iş 6 kareye eşit dağılır, tek bir karede yük
// zirvesi (spike) oluşmaz.
const TRAIL_UPDATE_EVERY_N_TICKS = 6;

// Ekran-uzayı kümeleme — uzaklaşınca/yoğun bölgelerde çakışan billboard'ları
// TEK bir uçak ikonu + üzerinde sayı rozetiyle değiştirir (metin etiketi
// DEĞİL — "12 adet HA" yazısı yerine ikonun üzerine bindirilmiş "12" rozeti).
// Throttle edilir (~6/sn @33ms tick) — worldToWindowPx her uçak için matris
// dönüşümü gerektirir, her karede koşulsuz çağırmak gereksiz maliyet olurdu.
const CLUSTER_UPDATE_EVERY_N_TICKS = 5;
// Hücre boyutu billboard genişliğine (34px) yakın tutulur — daha büyük bir
// hücre, ikonlar ekranda birbirine henüz DEĞMEDEN kümelemeyi tetikliyordu
// ("kümeleme çok erken oluyor" şikayeti). CLUSTER_MIN_COUNT de 3'ten 4'e
// çıkarıldı — 3 uçaklık küçük gruplar artık kümeye düşmeden kendi
// ikonlarıyla görünür kalır, kümeleme sadece gerçekten kalabalık noktalarda devreye girer.
const CLUSTER_CELL_PX = 34;
const CLUSTER_MIN_COUNT = 4; // 1-3'lük gruplar normal billboard olarak kalır
const CLUSTER_BADGE_OFFSET = new Cesium.Cartesian2(14, -14); // ikonun sağ-üst köşesi
// Bir uçak, kümeden art arda kaç yeniden-hesaplamada (~166ms aralıklarla)
// çıkmış görünürse GERÇEKTEN kümeden ayrılmış sayılır — ızgara hücre sınırında
// gidip gelen bir uçağın billboard'unun her ~166ms'de bir görünüp kaybolması
// ("parlama") bu gecikmeyle önlenir.
const CLUSTER_EXIT_HYSTERESIS = 2;
// Küme rozeti/ikonu tek bir sabit "küme rengi" kullanır — içindeki uçaklar
// farklı sürülerden gelip farklı iz renklerine sahip olabildiği için (ekran-
// uzayı kümeleme sürüden bağımsız), karışık renkler yerine tutarlı tek renk.
const CLUSTER_COLOR = Cesium.Color.fromCssColorString("#000000");

// Görüntülenen (ölçeklenmiş) irtifa artık engine/cesiumInteraction.js'te tek
// kaynak (aircraftDisplayHeight) — MapLasso.jsx'in hit-test'i de AYNI
// fonksiyonu kullanır, böylece "billboard nerede görünüyor" ile "hit-test
// neresini kontrol ediyor" birbirinden asla sapmaz.
const displayHeight = aircraftDisplayHeight;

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
const SELECTED_COLOR = Cesium.Color.fromCssColorString("#00c2ff");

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
function trailPositions(trail, height, scratchPool, aircraftId) {
  const points = trail || [];
  let pool = scratchPool.get(aircraftId);
  if (!pool) { pool = []; scratchPool.set(aircraftId, pool); }
  while (pool.length < points.length) pool.push(new Cesium.Cartesian3());

  const result = Array.from({ length: points.length });
  for (let i = 0; i < points.length; i++) {
    result[i] = Cesium.Cartesian3.fromDegrees(points[i][1], points[i][0], height, undefined, pool[i]);
  }
  return result;
}

// Sürüler arası yer değiştirme (SwarmSwapModal.jsx) sırasında önizlemedeki
// iki uçağı vurgulamak için — idle/selected/rtb tint mantığını EZER (en
// yüksek öncelik), yeni bir ikon canvas'ı GEREKMEZ, sadece renk override.
const SWAP_PREVIEW_COLOR = Cesium.Color.fromCssColorString("#ff2e88");

export default function AircraftLayer({ viewer, engine, selection, aircraftCount, swapPreviewIds }) {
  const billboardByIdRef = useRef(new Map());
  const polylineByIdRef  = useRef(new Map());
  const stateKeyByIdRef  = useRef(new Map());
  const clusterBillboardsRef = useRef(null);
  const clusterBadgesRef = useRef(null);
  const lastClusteredIdsRef = useRef(new Set());
  const clusterMissStreakRef = useRef(new Map());
  const swapPreviewIdsRef = useRef(swapPreviewIds); swapPreviewIdsRef.current = swapPreviewIds;
  const trailScratchPoolRef = useRef(new Map());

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
    billboardByIdRef.current.clear();
    polylineByIdRef.current.clear();
    stateKeyByIdRef.current.clear();
    lastClusteredIdsRef.current = new Set();
    clusterMissStreakRef.current = new Map();
    trailScratchPoolRef.current = new Map();

    engine.acRef.current.forEach(ac => {
      // Geç/eksik telemetri karesi — konumsuz bir uçak için billboard/iz
      // kurmaya çalışmak Cesium'u (ve dolayısıyla tüm haritayı) çökertir.
      if (!ac || !ac.currentCoords) return;
      const line = polylines.add({
        positions: trailPositions(ac.trail, displayHeight(ac), trailScratchPoolRef.current, ac.id),
        width: 1.2,
        material: Cesium.Material.fromType(Cesium.Material.PolylineDashType, {
          color: colorForState(ac).withAlpha(0.3),
          dashLength: 8,
        }),
      });
      polylineByIdRef.current.set(ac.id, line);

      const billboard = billboards.add({
        position: Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac), undefined, scratchBillboardPos),
        width: 34, height: 34,
        rotation: Cesium.Math.toRadians(-ac.heading),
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
      viewer.scene.primitives.remove(billboards);
      viewer.scene.primitives.remove(polylines);
      viewer.scene.primitives.remove(clusterBillboards);
      viewer.scene.primitives.remove(clusterBadges);
      clusterBillboardsRef.current = null;
      clusterBadgesRef.current = null;
    };
    // engine.fleetVersion: WS motorunda veri asenkron geldiğinden (mount anında
    // acRef boş olabilir), aircraftCount tek başına yeterli değil — filo BÜYÜKLÜĞÜ
    // gerçekten değiştiğinde (0→N ilk frame dahil) de yeniden kurulum gerekir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, engine, aircraftCount, engine.fleetVersion]);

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
      if (doCluster && clusterBillboardsRef.current && clusterBadgesRef.current) {
        const projected = [];
        for (const ac of engine.acRef.current) {
          if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
          const p = worldToWindowPx(viewer, ac.currentCoords, displayHeight(ac));
          if (p) projected.push({ id: ac.id, x: p.x, y: p.y, ac });
        }
        const groups = groupByScreenGrid(projected, CLUSTER_CELL_PX);
        const rawClustered = new Set();
        for (const g of groups) {
          if (g.length >= CLUSTER_MIN_COUNT) g.forEach(m => rawClustered.add(m.id));
        }

        // Histerezis: bir uçak bu turda kümede değilse hemen "kümeden çıktı"
        // sayılmaz — art arda CLUSTER_EXIT_HYSTERESIS kez kümesiz görünmesi
        // gerekir. Izgara sınırında gidip gelen uçakların billboard'unun her
        // yeniden hesaplamada görünüp kaybolmasını (parlama) önler.
        const missStreak = clusterMissStreakRef.current;
        const nextClustered = new Set(rawClustered);
        for (const id of lastClusteredIdsRef.current) {
          if (rawClustered.has(id)) { missStreak.delete(id); continue; }
          const streak = (missStreak.get(id) || 0) + 1;
          if (streak < CLUSTER_EXIT_HYSTERESIS) {
            missStreak.set(id, streak);
            nextClustered.add(id); // henüz eşiği aşmadı — kümede kalmaya devam
          } else {
            missStreak.delete(id);
          }
        }

        clusterBillboardsRef.current.removeAll();
        clusterBadgesRef.current.removeAll();
        for (const g of groups) {
          if (g.length < CLUSTER_MIN_COUNT) continue;
          const avgLat = g.reduce((s, m) => s + m.ac.currentCoords[0], 0) / g.length;
          const avgLng = g.reduce((s, m) => s + m.ac.currentCoords[1], 0) / g.length;
          const position = Cesium.Cartesian3.fromDegrees(avgLng, avgLat, 0, undefined, scratchClusterPos);

          clusterBillboardsRef.current.add({
            position, width: 34, height: 34,
            image: AIRCRAFT_ICON_CANVASES.idle,
            color: CLUSTER_COLOR, // tek/tutarlı küme rengi — içindeki uçakların karışık sürü renkleri DEĞİL
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
          clusterBadgesRef.current.add({
            position,
            text: `${g.length}`,
            font: "700 12px monospace",
            pixelOffset: CLUSTER_BADGE_OFFSET,
            showBackground: true,
            backgroundColor: CLUSTER_COLOR.withAlpha(0.95),
            backgroundPadding: new Cesium.Cartesian2(4, 2),
            fillColor: Cesium.Color.WHITE,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
        }
        lastClusteredIdsRef.current = nextClustered;
      }
      const lastClustered = lastClusteredIdsRef.current;

      for (const ac of engine.acRef.current) {
        if (!ac || !ac.currentCoords) continue; // geç/eksik telemetri karesi
        const billboard = billboardByIdRef.current.get(ac.id);
        if (!billboard) continue;

        billboard.show = !lastClustered.has(ac.id);
        billboard.position = Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac), undefined, scratchBillboardPos);
        billboard.rotation = Cesium.Math.toRadians(-ac.heading);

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
        // yukarıdaki idle/selected/rtb tint'ini ezer — geçici, en fazla 2 uçak.
        if (swapPreviewIdsRef.current?.has(ac.id)) billboard.color = SWAP_PREVIEW_COLOR;
        billboard.scale = isSel || swapPreviewIdsRef.current?.has(ac.id) ? 1.15 : 1;

        // Uçak başına yayılmış iz güncellemesi — bkz. TRAIL_UPDATE_EVERY_N_TICKS yorumu.
        if (frame % TRAIL_UPDATE_EVERY_N_TICKS === ac.id % TRAIL_UPDATE_EVERY_N_TICKS) {
          const line = polylineByIdRef.current.get(ac.id);
          if (line) {
            line.positions = trailPositions(ac.trail, displayHeight(ac), trailScratchPoolRef.current, ac.id);
            line.material.uniforms.color = colorForStateSelected(ac, isSel).withAlpha(0.3);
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
