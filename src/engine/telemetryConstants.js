// engine/telemetryConstants.js
// Eskiden SIM tick fizik motoruyla (artık kaldırıldı) birlikte tutulan, ama
// motor kaldırıldıktan SONRA da hâlâ gerçek tüketicisi olan tek sabit —
// telemetryReconciler.js'in iz (trail) uzunluğu sınırı. TICK_MS/BATTERY_
// DRAIN_PER_TICK/FUEL_DRAIN_PER_TICK/summarizeMissions/geoDist buradan
// silindi — battery/fuel/risk-score ETA'sı VE mission ilerleme/ETA'sı artık
// TAMAMEN backend'de hesaplanıyor (bkz. kinematik/main.py#SwarmEngine.
// get_derived_metrics), istemci tarafında bu tahminleri üretecek hiçbir
// koda gerek kalmadı.
export const TRAIL_MAX = 110;
