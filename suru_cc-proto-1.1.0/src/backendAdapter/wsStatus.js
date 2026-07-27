// backendAdapter/wsStatus.js
// Backend mission WS bağlantısının olabileceği durumlar — useHybridEngine.js'in
// tek gerçek tüketicisi (eskiden TelemetrySocket.js'in mock akışıyla paylaşılan
// bir enum'du, mock kaldırılınca buraya taşındı).
export const WS_STATUS = {
  IDLE: "IDLE",
  CONNECTING: "CONNECTING",
  OPEN: "OPEN",
  RECONNECTING: "RECONNECTING",
  CLOSED: "CLOSED",
  FAILED: "FAILED",
};
