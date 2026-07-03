// engine/formatters.js
// Mesafe/alan birimlerini okunabilir metne çeviren saf fonksiyonlar —
// MeasureLayer.jsx'te yerel olarak tanımlıydı, RouteDetailsPanel.jsx ve
// ZoneDetailsPanel.jsx da ihtiyaç duyduğu için buraya taşındı (tek kaynak).

export function formatDistanceMeters(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`;
}

export function formatAreaM2(m2) {
  return m2 >= 1e6 ? `${(m2 / 1e6).toFixed(2)} km²` : `${m2.toFixed(0)} m²`;
}
