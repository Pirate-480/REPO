// CameraFeed.jsx — İHA Kamera / Uydu Görüntüsü
// Uçağın GERÇEK anlık koordinatına karşılık gelen açık kaynak uydu görüntü
// karosunu (Esri World Imagery, XYZ tile — API anahtarı gerektirmez) çeker.
// Önceki sürümdeki alakasız stok video klipleri yerine artık gerçek konum.
import { useState, useEffect, useRef, useCallback } from "react";
import { satelliteTileUrl } from "../services/config.js";
import Icon from "./icons/Icon.jsx";

const SAT_ZOOM = 17; // yakın plan İHA kamerası hissi
const MAX_TILE_RETRIES = 2; // toplam 3 deneme (ilk + 2 retry) — sonra canvas fallback'e düş

// Standart "slippy map" enlem/boylam → karo (x,y,z) dönüşümü
function latLngToTile(lat, lng, zoom) {
  const n = 2 ** zoom;
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return { x, y, z: zoom };
}

// Ana haritada da kullanılan aynı uydu karo kaynağı (bkz. services/config.js) —
// tutarlılık ve güvenilirlik için aynı sağlayıcı tekrar kullanılıyor.
function tileUrlForCoords(lat, lng) {
  const { x, y, z } = latLngToTile(lat, lng, SAT_ZOOM);
  return satelliteTileUrl(x, y, z);
}

export default function CameraFeed({ displayData, big = false, onSwap = () => {} }) {
  // Konumu bilinen HER uçak kamerada görünür (sadece uçuştakiler değil —
  // "her uçak için kamera görünümü") — ac.currentCoords olmadan devam etmek
  // aşağıdaki tileUrlForCoords/HudOverlay'i çökertip haritayı beyaz ekrana düşürürdü,
  // o yüzden guard kalıyor. Uçan uçaklar önce listelenir (en olası izlenecekler).
  const aircraft = (displayData || [])
    .filter(ac => ac?.currentCoords)
    .sort((a, b) => (b?.moving ? 1 : 0) - (a?.moving ? 1 : 0));

  const [visible,      setVisible]      = useState(true);
  const [currentIdx,   setCurrentIdx]   = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [imgError,     setImgError]     = useState(false);
  const [retryCount,   setRetryCount]   = useState(0);
  const dropdownRef = useRef(null);

  // Uçak listesi değişince index sınırı aş
  const safeIdx = aircraft.length > 0 ? currentIdx % aircraft.length : 0;
  const ac      = aircraft[safeIdx] ?? aircraft[0];
  const imgUrl  = ac ? tileUrlForCoords(ac.currentCoords[0], ac.currentCoords[1]) : null;
  // Retry denemelerinde tarayıcının aynı URL'i önbellekten sessizce
  // "başarılı" göstermesini önlemek için gerçek bir yeniden istek zorlanır.
  const displayUrl = retryCount > 0 && imgUrl ? `${imgUrl}&retry=${retryCount}` : imgUrl;

  // Görüntülenen karo değişince (uçak değişimi veya hareketle tile sınırı
  // aşımı) hata/retry durumunu sıfırla
  useEffect(() => { setImgError(false); setRetryCount(0); }, [imgUrl]);

  const handleImgError = useCallback(() => {
    setRetryCount(c => {
      if (c < MAX_TILE_RETRIES) return c + 1;
      setImgError(true);
      return c;
    });
  }, []);

  // Kamera "büyük" durumdayken gösterilecek uçuşan uçak kalmazsa (bu bileşen
  // null render eder) harita "mini" durumda takılı kalmasın — otomatik geri swap.
  useEffect(() => {
    if (big && aircraft.length === 0) onSwap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [big, aircraft.length]);

  const goNext = useCallback(() => {
    setCurrentIdx(i => (i + 1) % aircraft.length);
    setDropdownOpen(false);
  }, [aircraft.length]);

  const goPrev = useCallback(() => {
    setCurrentIdx(i => (i - 1 + aircraft.length) % aircraft.length);
    setDropdownOpen(false);
  }, [aircraft.length]);

  // Sağ tık → sonraki uçak
  const handleContextMenu = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    goNext();
  }, [goNext]);

  // Çift tık → tam ekran
  const handleDblClick = useCallback(() => {
    setIsFullscreen(f => !f);
  }, []);

  // ESC → tam ekrandan çık
  useEffect(() => {
    const onKey = e => { if (e.key === "Escape") setIsFullscreen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Aircraft-picker dropdown — previously only closed via an item click or
  // the prev/next buttons, unlike every other dropdown/menu in this app
  // (ContextActionMenu, MeasurementDeleteMenu both close on outside-click/Esc).
  useEffect(() => {
    if (!dropdownOpen) return;
    const onKey = e => { if (e.key === "Escape") setDropdownOpen(false); };
    const onDown = e => { if (dropdownRef.current && !dropdownRef.current.contains(e.target)) setDropdownOpen(false); };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [dropdownOpen]);

  // Uçuşta uçak yoksa görünmez
  if (aircraft.length === 0) return null;

  // ── Kapalıysa sadece küçük toggle butonu göster ──────────
  if (!visible) {
    return (
      <button
        onClick={() => setVisible(true)}
        aria-label="Open live camera"
        title="Open camera feed"
        className="camera-feed__launch"
        style={{
          position:    "fixed",
          bottom:      0,
          right:       10,
          zIndex:      801,
          width:       132,
          height:      "var(--status-bar-h)",
          padding:     "0 11px",
          borderRadius: 0,
          background:  "#06090c",
          border:      "0",
          color:       "var(--c-accent)",
          fontSize:    8.5,
          fontWeight:  700,
          cursor:      "pointer",
          display:     "flex",
          alignItems:  "center",
          justifyContent: "center",
          gap:         7,
        }}
      >
        <Icon name="camera" size={15}/><span>LIVE CAMERA</span>
      </button>
    );
  }

  // ── Container stili ───────────────────────────────────────
  // "big" (haritayla yer değiştirmiş) modda konumlandırma CSS sınıfında
  // (.camera-feed--big, sidebar/command-bar'ı hesaba katar) — inline style boş bırakılır.
  const wrapStyle = isFullscreen ? {
    position:       "fixed",
    inset:          0,
    zIndex:         2000,
    background:     "#000",
    display:        "flex",
    alignItems:     "center",
    justifyContent: "center",
  } : big ? {
    background: "var(--c-bg)",
  } : {
    position:     "fixed",
    bottom:       50,
    right:        10,
    width:        300,
    zIndex:       900,
    borderRadius: 7,
    overflow:     "hidden",
    border:       "1px solid color-mix(in srgb, var(--c-accent) 28%, transparent)",
    background:   "var(--c-bg)",
  };

  const innerStyle = isFullscreen ? {
    position:    "relative",
    width:       "min(92vw, 1280px)",
    aspectRatio: "16/9",
    background:  "#000",
  } : big ? {
    position: "relative",
    width:    "100%",
    height:   "100%",
  } : {
    position: "relative",
    width:    "100%",
    aspectRatio: "16/9",
  };

  return (
    <div
      className={big && !isFullscreen ? "camera-feed--big" : ""}
      style={wrapStyle}
      onContextMenu={handleContextMenu}
      onDoubleClick={handleDblClick}
    >
      <div style={innerStyle}>

        {/* ── Uydu Görüntüsü / Fallback ────────────────────── */}
        {!imgError ? (
          <img
            src={displayUrl}
            alt="Satellite imagery"
            onError={handleImgError}
            style={{
              width:      "100%",
              height:     "100%",
              objectFit:  "cover",
              display:    "block",
              filter:     "brightness(0.8) saturate(0.7) hue-rotate(90deg)",
            }}
          />
        ) : (
          // Görüntü yüklenemezse canvas fallback
          <FallbackCanvas aircraftId={ac.id} />
        )}

        {/* ── Gece görüş overlay ─────────────────────────── */}
        <div style={{
          position:   "absolute",
          inset:      0,
          background: "rgba(0,40,10,0.18)",
          mixBlendMode: "multiply",
          pointerEvents: "none",
        }}/>

        {/* ── HUD overlay ────────────────────────────────── */}
        <HudOverlay ac={ac} isFullscreen={isFullscreen} />

        {/* ── Sol üst: uçak dropdown ─────────────────────── */}
        <div ref={dropdownRef} style={{ position:"absolute", top:7, left:7, zIndex:10 }}>
          <button
            onClick={e => { e.stopPropagation(); setDropdownOpen(o => !o); }}
            style={dropBtnStyle}
          >
            <span style={liveDotStyle}/>
            {ac.name}
            <span style={{ opacity:.55, marginLeft:2, fontSize:9 }}>▾</span>
          </button>

          {dropdownOpen && (
            <div style={dropMenuStyle}>
              {aircraft.map((a, i) => (
                <div
                  key={a.id}
                  onClick={e => {
                    e.stopPropagation();
                    setCurrentIdx(i);
                    setDropdownOpen(false);
                  }}
                  style={{
                    ...dropItemBase,
                    color:      i === currentIdx ? "var(--c-accent)" : "color-mix(in srgb, var(--c-accent) 50%, transparent)",
                    background: i === currentIdx ? "color-mix(in srgb, var(--c-accent) 10%, transparent)" : "transparent",
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = "color-mix(in srgb, var(--c-accent) 7%, transparent)"}
                  onMouseLeave={e => e.currentTarget.style.background = i === currentIdx ? "color-mix(in srgb, var(--c-accent) 10%, transparent)" : "transparent"}
                >
                  {i === currentIdx ? "▶ " : "  "}{a.name}
                  <span style={{ opacity:.4, marginLeft:4, fontSize:8 }}>
                    {a.currentCoords[0].toFixed(3)}, {a.currentCoords[1].toFixed(3)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── Sağ üst: kontroller ────────────────────────── */}
        <div style={{ position:"absolute", top:7, right:7, display:"flex", gap:4, zIndex:10 }}>
          <CamBtn title="Previous" onClick={e => { e.stopPropagation(); goPrev(); }}>◀</CamBtn>
          <CamBtn title="Next" onClick={e => { e.stopPropagation(); goNext(); }}>▶</CamBtn>
          <CamBtn
            title={big ? "Swap with map" : "Swap with map (expand)"}
            onClick={e => { e.stopPropagation(); onSwap(); }}
          >
            <Icon name="swap" size={14}/>
          </CamBtn>
          <CamBtn
            title={isFullscreen ? "Exit fullscreen (ESC)" : "Fullscreen"}
            onClick={e => { e.stopPropagation(); setIsFullscreen(f => !f); }}
          >
            {isFullscreen ? "⊡" : "⊞"}
          </CamBtn>
          <CamBtn
            title="Close camera"
            onClick={e => { e.stopPropagation(); setIsFullscreen(false); setVisible(false); if (big) onSwap(); }}
          >
            <Icon name="close" size={14}/>
          </CamBtn>
        </div>

        {/* ── Bottom strip ──────────────────────────────────── */}
        <div style={bottomBarStyle}>
          <span>RIGHT-CLICK → next &nbsp;•&nbsp; DOUBLE-CLICK → fullscreen</span>
          <span style={{ opacity:.5 }}>{currentIdx+1}/{aircraft.length}</span>
        </div>
      </div>

      <style>{`@keyframes cam-dot{0%,100%{opacity:1}50%{opacity:.3}}`}</style>
    </div>
  );
}

// ── HUD Overlay ──────────────────────────────────────────────
function HudOverlay({ ac, isFullscreen }) {
  const [time, setTime] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const fs = isFullscreen ? 13 : 9;
  // Plain var(--c-accent), not color-mix() — this value doubles as an SVG
  // `stroke` attribute below (the reticle lines), and color-mix() support in
  // SVG presentation attributes (as opposed to a CSS `style` property) is
  // inconsistent; each shape already carries its own `opacity` attribute for
  // translucency, so no alpha needs to be baked into the color itself.
  const color = "var(--c-accent)";
  const s = { position:"absolute", fontFamily:"monospace", color, fontSize:fs, pointerEvents:"none", letterSpacing:"0.04em" };

  return (
    <>
      {/* Sol üst — telemetri */}
      <div style={{ ...s, top: isFullscreen?40:30, left:8 }}>
        <div>ALT: {Number.isFinite(ac.altitude) ? ac.altitude.toLocaleString() : "—"} FT</div>
        <div>SPD: {Number.isFinite(ac.speed) ? ac.speed : "—"} KM/H</div>
        <div>POS: {Number.isFinite(ac.currentCoords?.[0]) ? ac.currentCoords[0].toFixed(4) : "—"}, {Number.isFinite(ac.currentCoords?.[1]) ? ac.currentCoords[1].toFixed(4) : "—"}</div>
      </div>
      {/* Bottom right — clock */}
      <div style={{ ...s, bottom: isFullscreen?24:20, right:8, textAlign:"right" }}>
        <div>{time.toLocaleTimeString("en-GB", { hour12: false })}</div>
        <div style={{ opacity:.6 }}>{time.toLocaleDateString("en-GB")}</div>
      </div>
      {/* Merkez reticle */}
      <svg style={{ position:"absolute", inset:0, width:"100%", height:"100%", pointerEvents:"none" }}>
        <line x1="50%" y1="44%" x2="50%" y2="47%" stroke={color} strokeWidth="1" opacity=".5"/>
        <line x1="50%" y1="53%" x2="50%" y2="56%" stroke={color} strokeWidth="1" opacity=".5"/>
        <line x1="44%" y1="50%" x2="47%" y2="50%" stroke={color} strokeWidth="1" opacity=".5"/>
        <line x1="53%" y1="50%" x2="56%" y2="50%" stroke={color} strokeWidth="1" opacity=".5"/>
        <circle cx="50%" cy="50%" r="3%" fill="none" stroke={color} strokeWidth="1" opacity=".3"/>
      </svg>
    </>
  );
}

// ── Canvas Fallback (uydu görüntüsü yüklenemezse) ─────────────
function FallbackCanvas({ aircraftId }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const ctx = c.getContext("2d");
    // Canvas 2D fillStyle/strokeStyle can't take a CSS var() reference — has
    // to be a resolved color string, read once per mount from the live
    // computed style so this still tracks the current HUD CFG accent.
    const rootStyle = getComputedStyle(document.documentElement);
    const bg = (rootStyle.getPropertyValue("--c-bg") || "#0A0D10").trim();
    const accent = (rootStyle.getPropertyValue("--c-accent") || "#00CCE0").trim();
    let id;
    const draw = () => {
      const w = c.width, h = c.height;
      ctx.fillStyle = bg; ctx.fillRect(0,0,w,h);
      ctx.globalAlpha = 0.06; ctx.strokeStyle = accent; ctx.lineWidth = .5;
      for(let x=0;x<w;x+=20){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}
      for(let y=0;y<h;y+=20){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
      ctx.globalAlpha = 0.7; ctx.fillStyle = accent; ctx.font = "bold 9px monospace";
      ctx.fillText("SATELLITE IMAGERY UNAVAILABLE", w/2-70, h/2);
      ctx.globalAlpha = 1;
      id = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [aircraftId]);
  return <canvas ref={ref} width={320} height={180} style={{width:"100%",height:"100%"}}/>;
}

// ── Stil sabitleri ────────────────────────────────────────────
function CamBtn({ children, onClick, title }) {
  return (
    <button onClick={onClick} title={title} style={{
      width:22, height:22, display:"flex", alignItems:"center", justifyContent:"center",
      background:"rgba(0,0,0,0.72)", border:"1px solid color-mix(in srgb, var(--c-accent) 35%, transparent)",
      borderRadius:3, color:"var(--c-accent)", fontSize:11,
      cursor:"pointer", fontFamily:"monospace", padding:0,
    }}>
      {children}
    </button>
  );
}

const dropBtnStyle = {
  display:"flex", alignItems:"center", gap:5,
  padding:"3px 8px",
  background:"rgba(0,0,0,0.75)", border:"1px solid color-mix(in srgb, var(--c-accent) 40%, transparent)",
  borderRadius:4, color:"var(--c-accent)",
  fontSize:10, fontFamily:"monospace", cursor:"pointer", letterSpacing:"0.05em",
};
const liveDotStyle = {
  display:"inline-block", width:6, height:6,
  borderRadius:"50%", background:"var(--c-accent)",
  animation:"cam-dot 1.5s ease-in-out infinite",
};
const dropMenuStyle = {
  position:"absolute", top:"calc(100% + 3px)", left:0,
  background:"color-mix(in srgb, var(--c-bg) 97%, transparent)", border:"1px solid color-mix(in srgb, var(--c-accent) 28%, transparent)",
  borderRadius:4, minWidth:190, maxHeight:230, overflowY:"auto", zIndex:20,
};
const dropItemBase = {
  padding:"5px 10px", fontSize:10, fontFamily:"monospace",
  cursor:"pointer", letterSpacing:"0.04em",
  borderBottom:"1px solid color-mix(in srgb, var(--c-accent) 7%, transparent)",
  display:"flex", alignItems:"center",
};
const bottomBarStyle = {
  position:"absolute", bottom:0, left:0, right:0,
  background:"rgba(0,0,0,0.55)", padding:"3px 8px",
  display:"flex", justifyContent:"space-between", alignItems:"center",
  fontSize:8.5, fontFamily:"monospace", color:"color-mix(in srgb, var(--c-accent) 60%, transparent)", letterSpacing:"0.04em",
};