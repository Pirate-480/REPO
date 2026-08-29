import { TELEMETRY_CONFIG, FORMATION_CONFIG } from "../config/index.js";
import { THEME_COLORS } from "../engine/theme.js";

// Shared operational labels, thresholds, and formation geometry.
//
// COLLISION_DIST_DEG is legacy/dead code: a full-repo search confirms
// nothing in this codebase imports it (services/telemetryReconciler.js's
// own, LIVE collision-alert thresholds — COLLISION_HORIZONTAL_METERS/
// COLLISION_VERTICAL_METERS, see config/index.js's TELEMETRY_CONFIG.collision
// — are what applyOperationalDetection actually uses). Left in place
// as-is rather than centralized: moving dead code into the reviewable
// central config would misleadingly imply it's still an active value.
export const COLLISION_DIST_DEG   = 0.00045;   // ~50m
export const RTB_BATTERY_THRESHOLD = TELEMETRY_CONFIG.thresholds.rtbBatteryPercent;
export const LOW_SIGNAL_THRESHOLD  = TELEMETRY_CONFIG.thresholds.lowSignalRssi;
export const LOW_FUEL_THRESHOLD    = TELEMETRY_CONFIG.thresholds.lowFuelPercent;
export const LOW_BATTERY_RISK_THRESHOLD = TELEMETRY_CONFIG.thresholds.lowBatteryRiskPercent; // % — risk skoru için (RTB_BATTERY_THRESHOLD'dan ayrı)

// Risk score thresholds shared by telemetry alerts and UI presentation.
export const RISK_WARNING_SCORE = TELEMETRY_CONFIG.risk.warningScore;
export const RISK_ALARM_SCORE   = TELEMETRY_CONFIG.risk.alarmScore;
export const RISK_LEVELS = {
  NONE:     { label: "None",     color: "#00e676" },
  CAUTION:  { label: "Caution",  color: "#f5a623" },
  WARNING:  { label: "Warning",  color: "#ff8a3d" },
  CRITICAL: { label: "Critical", color: "#ff3b55" },
};

export function riskLevelFromScore(score) {
  if (score >= RISK_ALARM_SCORE) return "CRITICAL";
  if (score >= RISK_WARNING_SCORE) return "WARNING";
  if (score > 0) return "CAUTION";
  return "NONE";
}

const COMPASS_DIRS = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
export function degToCompass(deg) {
  const idx = Math.round(((deg % 360) + 360) % 360 / 22.5) % 16;
  return COMPASS_DIRS[idx];
}

// 5'li sürülerin uçabileceği formasyonlar — her biri getFormationOffsets'te
// kendi geometrisine sahip. Kasıtlı olarak "formasyonsuz" bir seçenek yok
// (bkz. MapWindow.jsx'in "NONE" varsayılan durumu — hiçbir buton seçili
// değilken getFormationOffsets'in switch'i sessizce ızgara dağılımına düşer).
export const FORMATION_MODES = [
  { id:"ECHELON_RIGHT", label:"Echelon Right", icon:"◢" },
  { id:"COLUMN",        label:"Column",        icon:"⋮" },
  { id:"V",             label:"V-Formation",   icon:"V" },
  { id:"CRESCENT",      label:"Crescent",      icon:"☾" },
  { id:"WALL",          label:"Wall",          icon:"≡" },
];

// Week 4 mission types — a UAV's current task (currentTask) takes its value
// from this set.
export const TASK_TYPES = [
  { id:"TAKSI",         label:"Taxi" },
  { id:"KALKIS",        label:"Takeoff" },
  { id:"TIRMAN",        label:"Climb" },
  { id:"ROTA_TAKIP",    label:"Route Following" },
  { id:"LOITER",         label:"Loiter Pattern" },
  { id:"SURUYE_KATIL",  label:"Joining Swarm" },
  { id:"SURUDEN_AYRIL", label:"Leaving Swarm" },
  { id:"NOKTAYA_GIT",   label:"Going to Point" },
  { id:"HEDEFE_GIT",    label:"Going to Target" },
  { id:"ISARETE_GIT",   label:"Going to Marker" },
  { id:"HEMEN_DAL",     label:"Diving Now" },
  { id:"PISTE_DON",     label:"Returning to Base" },
  { id:"GOREV_PLANLANIYOR", label:"Planning Mission" },
];
export const IDLE_TASK = "IDLE";

// "Target" tool — three priority levels, each with a default color (the user
// can change it from the Target Details screen). These colors flow into
// TargetLayer.jsx's getTargetIconCanvas(color) — a Canvas2D fillStyle, which
// (like Cesium) cannot resolve CSS custom properties — so Critical must stay
// a literal value; THEME_COLORS.danger keeps it byte-identical to
// index.css's --c-danger instead of an independently-typed near-duplicate.
export const TARGET_IMPORTANCE_LEVELS = [
  { id:"AZ_ONEMLI", label:"Low Priority",  color:"#7fa8c9" },
  { id:"ONEMLI",    label:"Important",     color:"#f5a623" },
  { id:"KRITIK",    label:"Critical",      color: THEME_COLORS.danger },
];

// Formasyon ofset dizisi → [lat, lng] çiftleri. Sabit yön kuralı: negatif dLat
// = geride (lider her zaman i=0, en önde/ofsetsiz), pozitif dLng = sağda.
// NOT: ofsetler mutlak lat/lng ekseninde uygulanır (uçağın o anki başlığına
// göre DÖNDÜRÜLMEZ) — mevcut basitleştirme, formasyonun görünen yönü haritada
// her zaman aynıdır.
export function getFormationOffsets(count, mode, spacing = FORMATION_CONFIG.defaultSpacingDeg) {
  return Array.from({ length: count }, (_, i) => {
    switch (mode) {
      case "ECHELON_RIGHT": {
        // Lider önde/ofsetsiz; her sonraki uçak bir öncekinin hem gerisinde
        // hem sağında — klasik sağa kademeli merdiven dizilişi. i===0 için
        // `-0 * spacing` gibi negatif-sıfır sonuçlarını önlemek üzere ayrı ele alınır.
        return i === 0 ? [0, 0] : [-i * spacing * 0.7, i * spacing];
      }
      case "COLUMN": {
        // Çizgi — tek sıra, burun-kuyruk: yanal ofset yok, sadece art arda.
        return [-i * spacing, 0];
      }
      case "V": {
        if (i === 0) return [0, 0];
        const side  = i % 2 === 1 ? -1 : 1;
        const depth = Math.ceil(i / 2);
        return [-depth * spacing * 0.8, side * depth * spacing];
      }
      case "CRESCENT": {
        // Turan (hilal) — merkezdeki uçak en önde, kenarlara doğru bir yay
        // (arc) çizerek hem yana hem geriye kavisli; dıştan bakıldığında
        // siluet ayın hilal şeklindeki dış kavisine benzer.
        const centerIdx = (count - 1) / 2;
        const half = centerIdx || 1; // count=1 için sıfıra bölmeyi önler
        const t = (i - centerIdx) / half; // -1..1, merkezde 0
        const ARC_SPAN_DEG = 140;
        const angle = ((t * ARC_SPAN_DEG) / 2) * (Math.PI / 180);
        const radius = spacing * Math.max(count - 1, 1) * 1.1;
        const dLat = (1 - Math.cos(angle)) * radius;
        return [dLat === 0 ? 0 : -dLat, Math.sin(angle) * radius];
      }
      case "WALL": {
        // Duvar — kanat kanada yan yana tek sıra (line abreast), hepsi aynı derinlikte.
        const half = (count - 1) / 2;
        return [0, (i - half) * spacing];
      }
      default: {
        // Hiçbir formasyon seçilmemişken (MapWindow'un "NONE" varsayılanı) ya
        // da tanınmayan bir mod verildiğinde ızgara dağılımına düşülür.
        const cols = Math.ceil(Math.sqrt(count));
        return [
          (Math.floor(i / cols) - Math.floor(cols / 2)) * spacing,
          ((i % cols)           - Math.floor(cols / 2)) * spacing,
        ];
      }
    }
  });
}

export function makeAircraftName(index) {
  const num = String(index + 1).padStart(3, '0');
  return `UNIT-${num}`;
}

// Kuyruk numarası — `name` alanından (üst gösterim/liste kimliği) AYRI,
// gerçek bir İHA kuyruk numarası konvansiyonuna ("UAV-01") daha yakın kısa kimlik.
export function makeTailNumber(index) {
  return `UAV-${String(index + 1).padStart(2, '0')}`;
}
