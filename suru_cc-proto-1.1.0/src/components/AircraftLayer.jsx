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
// iki uçağı BİRBİRİNDEN AYIRT EDİLEBİLİR şekilde vurgulamak için (kaynak ≠
// aday rengi — "hangisi hangisi" ayrımı olmadan iki uçak da aynı pembe olunca
// kafa karıştırıyordu) — idle/selected/rtb tint mantığını EZER (en yüksek
// öncelik), yeni bir ikon canvas'ı GEREKMEZ, sadece renk override.
const SWAP_SOURCE_COLOR = Cesium.Color.fromCssColorString("#ff2e88");
const SWAP_CANDIDATE_COLOR = Cesium.Color.fromCssColorString("#2effc7");

export default function AircraftLayer({ viewer, engine, selection, aircraftCount, swapPreviewSourceId, swapPreviewCandidateId }) {
  const billboardByIdRef = useRef(new Map());
  const polylineByIdRef  = useRef(new Map());
  const stateKeyByIdRef  = useRef(new Map());
  const clusterBillboardsRef = useRef(null);
  const clusterBadgesRef = useRef(null);
  const lastClusteredIdsRef = useRef(new Set());
  const clusterStickyKeyRef = useRef(new Map()); // bkz. clustering.js'in stickyKeyById yorumu
  // Bir önceki turun küme imzaları (üye id kümesi) — bkz. applyFrame'in
  // "sameComposition" kontrolü: üyelik değişmediyse billboard/rozet
  // koleksiyonları SİLİNİP YENİDEN OLUŞTURULMAZ, sadece konumları güncellenir.
  const clusterGroupSignaturesRef = useRef([]);
  const swapPreviewSourceIdRef = useRef(swapPreviewSourceId); swapPreviewSourceIdRef.current = swapPreviewSourceId;
  const swapPreviewCandidateIdRef = useRef(swapPreviewCandidateId); swapPreviewCandidateIdRef.current = swapPreviewCandidateId;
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
    clusterStickyKeyRef.current = new Map();
    clusterGroupSignaturesRef.current = [];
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
        width: AIRCRAFT_ICON_SIZE_PX, height: AIRCRAFT_ICON_SIZE_PX,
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
      clusterBillboardsRef.current = null;
      clusterBadgesRef.current = null;
      // Destroy edilmiş viewer'da .scene erişimi fırlatır (bkz. useCameraTiltControl.js
      // cleanup'ındaki aynı koruma) — primitive'ler scene ile birlikte zaten yok edildi.
      if (viewer.isDestroyed()) return;
      viewer.scene.primitives.remove(billboards);
      viewer.scene.primitives.remove(polylines);
      viewer.scene.primitives.remove(clusterBillboards);
      viewer.scene.primitives.remove(clusterBadges);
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
        const clusterGroups = [];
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
          // signature: bu kümenin üye kimliği — bir SONRAKİ turda AYNI üye
          // kümesi tekrar oluşursa (bkz. aşağısı) hiçbir şey değişmemiş
          // sayılır ve mevcut billboard/rozet SADECE konumu güncellenerek
          // yeniden kullanılır.
          const signature = g.map(m => m.id).sort((a, b) => a - b).join(",");
          clusterGroups.push({ signature, avgLat, avgLng, count: g.length });
        }
        // İmzaya göre sırala — Map iterasyon sırası (groupByScreenGrid'in
        // döndürdüğü sıra) turdan tura değişebilir; sabit bir sıralama
        // olmadan AYNI üye kümesi bile "farklı" sayılıp gereksiz yeniden
        // oluşturmaya yol açardı.
        clusterGroups.sort((a, b) => a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : 0);

        const newSignatures = clusterGroups.map(c => c.signature);
        const prevSignatures = clusterGroupSignaturesRef.current;
        const sameComposition = newSignatures.length === prevSignatures.length &&
          newSignatures.every((s, i) => s === prevSignatures[i]);

        if (sameComposition) {
          // ÖNEMLİ (yeni "yanıp sönme" kaynağı): üyelik AYNI kalsa bile eski
          // kod her turda (~5 tick'te bir) TÜM küme billboard/rozetlerini
          // silip SIFIRDAN yeniden oluşturuyordu — Cesium primitive'lerinin
          // bu şekilde sürekli yok edilip yaratılması, hiçbir şey görsel
          // olarak DEĞİŞMESE bile periyodik bir çakışma/titreme izlenimi
          // veriyordu (özellikle sabit/birlikte hareket eden bir kümede,
          // saniyede 6-10 kez tekrarlanan bir "yok/var" döngüsü). Düzeltme:
          // üye kümesi (imzalar) aynıysa hiçbir şey silinip yeniden
          // oluşturulmaz, SADECE konumlar (ortalama kayabileceği için) yerinde güncellenir.
          clusterGroups.forEach((c, i) => {
            const position = Cesium.Cartesian3.fromDegrees(c.avgLng, c.avgLat, 0, undefined, scratchClusterPos);
            const bb = clusterBillboardsRef.current.get(i);
            const badge = clusterBadgesRef.current.get(i);
            if (bb) bb.position = position;
            if (badge) badge.position = position;
          });
        } else {
          clusterBillboardsRef.current.removeAll();
          clusterBadgesRef.current.removeAll();
          clusterGroups.forEach(c => {
            const position = Cesium.Cartesian3.fromDegrees(c.avgLng, c.avgLat, 0, undefined, scratchClusterPos);
            clusterBillboardsRef.current.add({
              position, width: AIRCRAFT_ICON_SIZE_PX, height: AIRCRAFT_ICON_SIZE_PX,
              image: AIRCRAFT_ICON_CANVASES.idle,
              color: CLUSTER_COLOR, // tek/tutarlı küme rengi — içindeki uçakların karışık sürü renkleri DEĞİL
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            });
            clusterBadgesRef.current.add({
              position,
              text: `${c.count}`,
              font: "700 12px monospace",
              pixelOffset: CLUSTER_BADGE_OFFSET,
              showBackground: true,
              backgroundColor: CLUSTER_COLOR.withAlpha(0.95),
              backgroundPadding: new Cesium.Cartesian2(4, 2),
              fillColor: Cesium.Color.WHITE,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            });
          });
          clusterGroupSignaturesRef.current = newSignatures;
        }
        lastClusteredIdsRef.current = rawClustered;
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
        // yukarıdaki idle/selected/rtb tint'ini ezer — kaynak/aday FARKLI
        // renklerle (bkz. dosya başı yorumu), geçici, en fazla 2 uçak.
        const isSwapSource = ac.id === swapPreviewSourceIdRef.current;
        const isSwapCandidate = ac.id === swapPreviewCandidateIdRef.current;
        if (isSwapSource) billboard.color = SWAP_SOURCE_COLOR;
        else if (isSwapCandidate) billboard.color = SWAP_CANDIDATE_COLOR;
        billboard.scale = isSel || isSwapSource || isSwapCandidate ? 1.15 : 1;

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
