// components/MapLasso.jsx
// Sağ tık: SADECE pan — özel bir işlevle (hedef gönderme, context menu vb.)
// asla ele geçirilmez.
// Orta tık: seçili HA varken tıklanan noktaya hedefe gönderme komutu.
// Sol tık boş alan: seçimi temizle
// Sol tık marker: useSelection.toggleAircraft → Marker.eventHandlers (AircraftLayer)
// Sol basılı + üzerinden geç: sürüye ekle (hover multi-select)

import { useEffect } from "react";
import { useMap }    from "react-leaflet";

const HOVER_HIT_PX   = 20; // marker'a en yakın piksel eşiği

export default function MapLasso({ onTargetRef, onClearRef, onHoverSelectRef, acRef, setGcsClass, active = true }) {
  const map = useMap();

  useEffect(() => {
    if (!active) return; // Bölge/rota çizim modundayken normal fare davranışı devre dışı
    const container = map.getContainer();
    const s = { mode:"idle", panAnchor:null };
    let leftHeld = false; // sol tuş basılı mı — hover seçim modu

    // ── Sağ tık tarayıcı menüsünü engelle ─────────────────
    const noCtx = e => { if (container.contains(e.target)) e.preventDefault(); };
    document.addEventListener("contextmenu", noCtx, true);

    // Piksel noktasına en yakın uçağı bul (hover multi-select hit-test)
    const findAcAt = (cx, cy) => {
      const r  = container.getBoundingClientRect();
      const px = cx - r.left;
      const py = cy - r.top;
      let best = null, bestD = Infinity;
      acRef.current.forEach(ac => {
        const mp = map.latLngToContainerPoint([ac.currentCoords[0], ac.currentCoords[1]]);
        const d  = Math.hypot(mp.x - px, mp.y - py);
        if (d < HOVER_HIT_PX && d < bestD) { bestD = d; best = ac.id; }
      });
      return best;
    };

    // ── MOUSEDOWN ─────────────────────────────────────────
    const onDown = e => {
      if (!container.contains(e.target)) return;

      if (e.button === 0) {
        leftHeld = true;

        // Sol tık — marker mı, boş alan mı?
        // Marker'lar .leaflet-marker-icon sınıfına sahip
        // Marker mousedown → markerClickedRef zaten set edildi (Marker.eventHandlers)
        // Burada sadece boş alan tıklamasını yakala — 10ms gecikme ile flag kontrolü
        const target = e.target;
        const isEmptyMap =
          target.classList.contains("leaflet-container") ||
          target.classList.contains("leaflet-tile") ||
          target.tagName === "CANVAS";
        if (isEmptyMap) {
          setTimeout(() => onClearRef.current(), 10);
        }
      }

      if (e.button === 2) {
        // Sağ tık = doğrudan pan başlat. Başka hiçbir işlev sağ tıkı ele geçirmez.
        s.mode = "pan";
        const r = container.getBoundingClientRect();
        s.panAnchor = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]);
        setGcsClass("pan-active");
        e.preventDefault();
      }

      if (e.button === 1) {
        // Orta tık — tarayıcının otomatik kaydırma imlecini engelle (PDF: "Middle click…
        // hedef/yer işareti/rota noktasına tıklandığında HA oraya yönelir")
        e.preventDefault();
      }
    };

    // ── MOUSEMOVE ─────────────────────────────────────────
    const onMove = e => {
      // Sol basılıyken fare harita üzerinde hareket edince
      // altındaki uçağı seçime ekle
      if (leftHeld && container.contains(document.elementFromPoint(e.clientX, e.clientY))) {
        const id = findAcAt(e.clientX, e.clientY);
        if (id !== null) onHoverSelectRef.current(id);
      }

      if (s.mode === "pan") {
        const r   = container.getBoundingClientRect();
        const cur = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]);
        const c   = map.getCenter();
        map.panTo(
          [c.lat - (cur.lat - s.panAnchor.lat),
           c.lng - (cur.lng - s.panAnchor.lng)],
          { animate: false }
        );
        // Anchor sıfırla — birikim önleme
        s.panAnchor = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]);
      }
    };

    // ── MOUSEUP ───────────────────────────────────────────
    const onUp = e => {
      if (e.button === 0) leftHeld = false;

      if (e.button === 2) {
        s.mode = "idle";
        setGcsClass("");
        return;
      }

      if (e.button === 1) {
        // Orta tık kalkışı → tıklanan noktaya hedefe gönder
        const r  = container.getBoundingClientRect();
        const ll = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]);
        onTargetRef.current([ll.lat, ll.lng]);
      }
    };

    const onLeave = () => { s.mode = "idle"; leftHeld = false; setGcsClass(""); };

    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("mousemove",   onMove);
    window.addEventListener("mouseup",     onUp);
    window.addEventListener("mouseleave",  onLeave);

    return () => {
      document.removeEventListener("contextmenu", noCtx,  true);
      document.removeEventListener("mousedown",   onDown, true);
      window.removeEventListener("mousemove",  onMove);
      window.removeEventListener("mouseup",    onUp);
      window.removeEventListener("mouseleave", onLeave);
    };
  }, [map, setGcsClass, active]); // ref'ler bağımlılık gerektirmez

  return null;
}
