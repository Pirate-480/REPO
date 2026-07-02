// engine/iconCache.js
// Uçak marker ikonlarını (L.divIcon) durum/heading bazında önbelleğe alır.
// Her tick'te SVG string + divIcon yeniden inşa etmek yerine — heading'i 5°'lik
// dilimlere yuvarlayıp durum başına (rtb/seçili/alarm/idle) tek bir instance paylaşılır.

import L from "leaflet";

const HEADING_BUCKET_DEG = 5; // 34x34px ikonda göze çarpmaz, 360 yön → 72 dilim
const cache = new Map();

export function getCachedIcon(heading, selected, rtb, geoAlert, collision) {
  const hBucket = Math.round(heading / HEADING_BUCKET_DEG) * HEADING_BUCKET_DEG % 360;
  const stateBucket = selected ? "sel" : rtb ? "rtb" : (geoAlert || collision) ? "alarm" : "idle";
  const key = `${hBucket}|${stateBucket}`;

  let icon = cache.get(key);
  if (!icon) {
    icon = buildIcon(hBucket, stateBucket);
    cache.set(key, icon);
  }
  return icon;
}

function buildIcon(heading, stateBucket) {
  const isAlarm  = stateBucket === "alarm";
  const rtb      = stateBucket === "rtb";
  const selected = stateBucket === "sel";

  const color = rtb      ? "#f5a623"
              : selected ? "#00c2ff"
              : isAlarm  ? "#ff3b55"
              :            "#556070";
  const ringColor = selected ? "rgba(0,194,255,0.55)"
                  : isAlarm  ? "rgba(255,59,85,0.55)"
                  : rtb      ? "rgba(245,166,35,0.45)"
                  :            "rgba(255,255,255,0.07)";
  const ringDash  = rtb && !selected ? "4 3" : "none";
  const ringWidth = selected || isAlarm || rtb ? "1.8" : "1";
  const anim = isAlarm && !selected
    ? `<animateTransform attributeName="transform" type="rotate"
         from="0 17 17" to="360 17 17" dur="1.8s"
         repeatCount="indefinite" additive="sum"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 34 34">
    <g transform="rotate(${heading},17,17)">
      <polygon points="17,3 22,27 17,22 12,27" fill="${color}" opacity="0.95"/>
      <polygon points="17,14 30,22 17,19 4,22"  fill="${color}" opacity="0.65"/>
      <polygon points="17,21 21,29 17,27 13,29" fill="${color}" opacity="0.5"/>
    </g>
    <circle cx="17" cy="17" r="9.5" fill="none" stroke="${ringColor}"
      stroke-width="${ringWidth}" stroke-dasharray="${ringDash}">${anim}</circle>
    <circle cx="17" cy="17" r="2.8" fill="${color}" opacity="0.9"/>
  </svg>`;
  return L.divIcon({ html: svg, className: "", iconSize: [34, 34], iconAnchor: [17, 17] });
}

export const TARGET_ICON = L.divIcon({
  html: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <circle cx="16" cy="16" r="12" fill="none" stroke="#f5a623" stroke-width="1.2" stroke-dasharray="4 3" opacity="0.8"/>
    <circle cx="16" cy="16" r="4" fill="#f5a623" opacity="0.9"/>
    <line x1="16" y1="2"  x2="16" y2="10" stroke="#f5a623" stroke-width="1.2" opacity="0.6"/>
    <line x1="16" y1="22" x2="16" y2="30" stroke="#f5a623" stroke-width="1.2" opacity="0.6"/>
    <line x1="2"  y1="16" x2="10" y2="16" stroke="#f5a623" stroke-width="1.2" opacity="0.6"/>
    <line x1="22" y1="16" x2="30" y2="16" stroke="#f5a623" stroke-width="1.2" opacity="0.6"/>
  </svg>`,
  className: "", iconSize: [32, 32], iconAnchor: [16, 16],
});
