// backendAdapter/backendFormationMap.js
// Bizim FORMATION_MODES id'lerimizi (bkz. services/TelemetryData.js) gerçek
// Python backend'inin (simülasyon-backend/formation.py#FORMATIONS) beklediği
// formasyon adlarına eşler — saf, React'tan bağımsız küçük bir tablo.

export const FORMATION_ID_TO_BACKEND_NAME = {
  ECHELON_RIGHT: "RIGHT_ECHELON",
  COLUMN: "LINE",
  V: "V",
  CRESCENT: "TURAN",
  WALL: "WALL",
};

// Kullanıcı hiçbir formasyon seçmeden ("NONE" — ızgara dağılımı) veya
// tanınmayan bir modla 2+ İHA dispatch ederse backend'in ZORUNLU (5 sabit
// isimden biri) formation alanı için düşülecek varsayılan.
export const DEFAULT_BACKEND_FORMATION = "V";

export function toBackendFormationName(formationModeId) {
  return FORMATION_ID_TO_BACKEND_NAME[formationModeId] ?? DEFAULT_BACKEND_FORMATION;
}
