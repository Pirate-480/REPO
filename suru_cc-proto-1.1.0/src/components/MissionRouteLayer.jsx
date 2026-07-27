// components/MissionRouteLayer.jsx
// Backend'in mission planlarken (start→goal) hesapladığı TAM, smoothed rotayı
// sürü renginde, düz (kesiksiz) bir çizgi olarak çizer — AircraftLayer.jsx'in
// kesikli/soluk "son uçuş izi"nden (ac.trail) FARKLI, bir kez alınıp sabit
// kalan bir hat (bkz. useHybridEngine.js#missionRoutesRef).
//
// AircraftLayer.jsx'teki AYNI desen: engine'e doğrudan abone olunur (React
// prop reconcile YOK), Cesium entity'leri SADECE rota KÜMESİ gerçekten
// değiştiğinde (mission eklendi/bitti/rota geldi) yeniden kurulur —
// engine.notify() telemetriyle birlikte ~50Hz tetiklendiği için, her
// bildirimde tüm polyline'ları yeniden kurmak gereksiz Cesium maliyeti olurdu.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getSwarmColor } from "../engine/swarmColors.js";
import { AIRCRAFT_ALTITUDE_DISPLAY_SCALE } from "../engine/cesiumInteraction.js";

function routeSignature(routes) {
  // A mission can keep the same key while its planned centre line is replaced
  // by the modelled follower trace. Include the explicit geometry version so
  // Cesium rebuilds the polyline instead of retaining the sharp old entity.
  return routes.map(r => `${r.key}:${r.version ?? 0}`).sort().join(",");
}

export default function MissionRouteLayer({ viewer, engine }) {
  const entitiesRef = useRef([]);
  const lastSignatureRef = useRef("");

  useEffect(() => {
    // engine.missionRoutesRef sadece useHybridEngine'de var — SIM/plain WS
    // motorlarında bu katman sessizce hiçbir şey çizmez.
    if (!viewer || !engine?.missionRoutesRef) return;

    const rebuild = () => {
      const routes = engine.missionRoutesRef.current;
      const signature = routeSignature(routes);
      if (signature === lastSignatureRef.current) return;
      lastSignatureRef.current = signature;

      entitiesRef.current.forEach(e => viewer.entities.remove(e));
      // ÖNEMLİ: clampToGround:true (zemine yapışık) KULLANILMAZ — AircraftLayer.jsx
      // uçak billboard'larını aircraftDisplayHeight(ac) (= altitude * AIRCRAFT_
      // ALTITUDE_DISPLAY_SCALE) kadar YÜKSELTİLMİŞ render ediyor (bkz. o
      // fonksiyonun cesiumInteraction.js'teki yorumu). Rota çizgisi zemine
      // yapışık kalırsa, eğik kamerada uçağın ekranda GERÇEKTEN göründüğü
      // (yükseltilmiş) nokta ile zemindeki çizginin ucu arasında görünür bir
      // yatay kayma oluşuyordu ("hedef ve uçak arasında bir kayma var"
      // şikayeti). Her waypoint'in KENDİ irtifasını (backend'in path-bytes
      // paketinden gelen alt_msl, ac.altitude ile AYNI birim/ölçekle) aynı
      // faktörle yükselterek çizgi artık uçağın göründüğü irtifada akıyor.
      entitiesRef.current = routes.map(r => {
        const baseColor = Cesium.Color.fromCssColorString(getSwarmColor(r.swarmId));
        // Siyah sabit bir dış hat yerine AYNI rengin koyulaştırılmış (gölge)
        // tonu — kontrastı hâlâ sağlıyor ama sürünün kendi rengiyle uyumlu,
        // her sürü rengi için ayrı ayrı sert/keskin siyah bir çerçeve yerine.
        const material = new Cesium.PolylineOutlineMaterialProperty({
          color: baseColor,
          // 0.6 hâlâ neredeyse siyaha düşüyordu (kullanıcı geri bildirimi) —
          // 0.25, rengin kendi tonunda kalan, hafif koyulaştırılmış bir
          // "gölge" veriyor, siyaha yaklaşmadan.
          outlineColor: baseColor.darken(0.25, new Cesium.Color()),
          outlineWidth: 2,
        });
        return viewer.entities.add({
          id: `mission-route-${r.key}`,
          polyline: {
            positions: Cesium.Cartesian3.fromDegreesArrayHeights(
              r.waypoints.flatMap(([lat, lon, alt]) => [lon, lat, (alt || 0) * AIRCRAFT_ALTITUDE_DISPLAY_SCALE])
            ),
            width: 6,
            // Koyu bir dış hat (outline), rota hangi zemin/uydu dokusu üzerinden
            // geçerse geçsin (açık kum, koyu orman, su vb.) sürü renginin
            // görünürlüğünü garanti eder — sadece dolgu rengi kullanılsaydı
            // benzer tonlu bir zemin üzerinde rota neredeyse kaybolabilirdi.
            material,
            // ÖNEMLİ (asıl "çizgi hiç görünmüyor" hatası): cesiumProviders.js
            // gerçek arazi yüklendiğinde globe.depthTestAgainstTerrain=true
            // açıyor — ölçeklenmiş (AIRCRAFT_ALTITUDE_DISPLAY_SCALE) irtifa,
            // ellipsoid'e göre GERÇEK arazi yüzeyinin altında/çok yakınında
            // kalabiliyor, bu da polyline'ı TAMAMEN görünmez kılıyordu (sessizce,
            // hiçbir hata vermeden). AircraftLayer.jsx'in billboard'ları
            // disableDepthTestDistance ile bunu aşıyor — ama bu SADECE billboard/
            // point/label'da var, PolylineGraphics'te YOK. Polyline'ın kendi
            // eşdeğeri depthFailMaterial: derinlik testini "kaybettiğinde" (arazi
            // arkasında kaldığında) render'dan TAMAMEN düşürmek yerine AYNI
            // materyalle çizmeye devam eder.
            depthFailMaterial: material,
          },
        });
      });
    };

    const unsub = engine.subscribe(rebuild);
    rebuild();
    return () => {
      unsub();
      // Destroy edilmiş viewer'da .entities erişimi fırlatır (bkz.
      // useCameraTiltControl.js cleanup'ındaki aynı koruma).
      if (!viewer.isDestroyed()) entitiesRef.current.forEach(e => viewer.entities.remove(e));
      entitiesRef.current = [];
      lastSignatureRef.current = "";
    };
  }, [viewer, engine]);

  return null;
}
