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
import { worldToWindowPx } from "../engine/cesiumInteraction.js";
import { groupByScreenGrid } from "../engine/clustering.js";

// İz her tick'te (33ms) değil, ~200ms'de bir güncellenir — bir iz çizgisinin
// göze çarpır şekilde her karede değişmesi gerekmiyor, 500 uçak x 110 nokta
// için gereksiz maliyet.
const TRAIL_UPDATE_EVERY_N_TICKS = 6;

// Ekran-uzayı kümeleme — uzaklaşınca/yoğun bölgelerde çakışan billboard'ları
// TEK bir uçak ikonu + üzerinde sayı rozetiyle değiştirir (metin etiketi
// DEĞİL — "12 adet HA" yazısı yerine ikonun üzerine bindirilmiş "12" rozeti).
// Throttle edilir (~6/sn @33ms tick) — worldToWindowPx her uçak için matris
// dönüşümü gerektirir, her karede koşulsuz çağırmak gereksiz maliyet olurdu.
const CLUSTER_UPDATE_EVERY_N_TICKS = 5;
const CLUSTER_CELL_PX = 42;
const CLUSTER_MIN_COUNT = 3; // 1-2'lik gruplar normal billboard olarak kalır
const CLUSTER_BADGE_OFFSET = new Cesium.Cartesian2(14, -14); // ikonun sağ-üst köşesi
// Bir uçak, kümeden art arda kaç yeniden-hesaplamada (~166ms aralıklarla)
// çıkmış görünürse GERÇEKTEN kümeden ayrılmış sayılır — ızgara hücre sınırında
// gidip gelen bir uçağın billboard'unun her ~166ms'de bir görünüp kaybolması
// ("parlama") bu gecikmeyle önlenir.
const CLUSTER_EXIT_HYSTERESIS = 2;
// Küme rozeti/ikonu tek bir sabit "küme rengi" kullanır — içindeki uçaklar
// farklı sürülerden gelip farklı iz renklerine sahip olabildiği için (ekran-
// uzayı kümeleme sürüden bağımsız), karışık renkler yerine tutarlı tek renk.
const CLUSTER_COLOR = Cesium.Color.fromCssColorString("#7d8ea3");

// ac.altitude gerçek metre değeridir (300-15000) — 6km menzilden izlenen bu
// eğik kamerada ham değer uçakları çerçevenin çok üstüne fırlatır (irtifa,
// filonun birkaç yüz metrelik yatay yayılımına kıyasla orantısız büyük).
// Göreli irtifa farkını yine de görünür kılmak için ölçeklenerek kullanılır —
// simülasyon verisini değil sadece görüntülemeyi etkiler.
const ALTITUDE_DISPLAY_SCALE = 0.05;
function displayHeight(ac) { return ac.altitude * ALTITUDE_DISPLAY_SCALE; }

// Not: geofence/çarpışma alarmı artık uçağı/izini kırmızıya boyamıyor —
// bu durum Alarm sekmesi/istatistik kartından takip edilir.
function colorForState(ac) {
  if (ac.rtb) return Cesium.Color.fromCssColorString("#f5a623");
  return Cesium.Color.fromCssColorString(getSwarmColor(ac.swarmId));
}

function colorForStateSelected(ac, isSelected) {
  if (ac.rtb) return Cesium.Color.fromCssColorString("#f5a623");
  if (isSelected) return Cesium.Color.fromCssColorString("#00c2ff");
  return Cesium.Color.fromCssColorString(getSwarmColor(ac.swarmId));
}

function trailPositions(trail, height) {
  return trail.map(p => Cesium.Cartesian3.fromDegrees(p[1], p[0], height));
}

export default function AircraftLayer({ viewer, engine, selection, aircraftCount }) {
  const billboardByIdRef = useRef(new Map());
  const polylineByIdRef  = useRef(new Map());
  const stateKeyByIdRef  = useRef(new Map());
  const clusterBillboardsRef = useRef(null);
  const clusterBadgesRef = useRef(null);
  const lastClusteredIdsRef = useRef(new Set());
  const clusterMissStreakRef = useRef(new Map());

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

    engine.acRef.current.forEach(ac => {
      const line = polylines.add({
        positions: trailPositions(ac.trail, displayHeight(ac)),
        width: 1.2,
        material: Cesium.Material.fromType(Cesium.Material.PolylineDashType, {
          color: colorForState(ac).withAlpha(0.3),
          dashLength: 8,
        }),
      });
      polylineByIdRef.current.set(ac.id, line);

      const billboard = billboards.add({
        position: Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac)),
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
      const updateTrail = frame % TRAIL_UPDATE_EVERY_N_TICKS === 0;
      const doCluster = frame % CLUSTER_UPDATE_EVERY_N_TICKS === 0;
      const selected = selection.selectedRef.current;

      // ── Ekran-uzayı kümeleme — throttled, O(n) grid bucketing. Metin etiketi
      // DEĞİL: tek bir uçak ikonu + üzerine bindirilmiş sayı rozeti. ──
      if (doCluster && clusterBillboardsRef.current && clusterBadgesRef.current) {
        const projected = [];
        for (const ac of engine.acRef.current) {
          const p = worldToWindowPx(viewer, ac.currentCoords);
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
          const position = Cesium.Cartesian3.fromDegrees(avgLng, avgLat, 0);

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
        const billboard = billboardByIdRef.current.get(ac.id);
        if (!billboard) continue;

        billboard.show = !lastClustered.has(ac.id);
        billboard.position = Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac));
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
        billboard.color = key === "idle"
          ? Cesium.Color.fromCssColorString(getSwarmColor(ac.swarmId))
          : Cesium.Color.WHITE;
        billboard.scale = isSel ? 1.15 : 1;

        if (updateTrail) {
          const line = polylineByIdRef.current.get(ac.id);
          if (line) {
            line.positions = trailPositions(ac.trail, displayHeight(ac));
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
