// engine/formatters.js
// Mesafe/alan birimlerini okunabilir metne çeviren saf fonksiyonlar —
// MeasureLayer.jsx'te yerel olarak tanımlıydı, RouteDetailsPanel.jsx ve
// ZoneDetailsPanel.jsx da ihtiyaç duyduğu için buraya taşındı (tek kaynak).
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";

export function formatDistanceMeters(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`;
}

export function formatAreaM2(m2) {
  return m2 >= 1e6 ? `${(m2 / 1e6).toFixed(2)} km²` : `${m2.toFixed(0)} m²`;
}

// Same WGS84/EGM96/Combined ternary the bottom bar's CURSOR/ALT readout
// already uses (see MapWindow.jsx's cursorAltitudeText) — one shared place
// so a point's altitude reads identically wherever it's shown (bottom bar,
// live draw label, PointCoordinateList) instead of each spot rolling its
// own datum-mode branching. `mslMeters`/`ellipsoidMeters` are `null` when
// that value isn't available yet (e.g. terrain tile not loaded) — returns
// `null` (not a fallback string) so callers decide their own "not ready" text.
export function formatDatumAltitude(mslMeters, ellipsoidMeters, datumMode) {
  if (datumMode === DATUM_DISPLAY_MODE.WGS84) {
    return ellipsoidMeters == null ? null : `${Math.round(ellipsoidMeters)} m WGS84`;
  }
  if (datumMode === DATUM_DISPLAY_MODE.EGM96) {
    return mslMeters == null ? null : `${Math.round(mslMeters)} m MSL`;
  }
  if (mslMeters == null || ellipsoidMeters == null) return null;
  return `${Math.round(mslMeters)} / ${Math.round(ellipsoidMeters)} m MSL/WGS84`;
}
