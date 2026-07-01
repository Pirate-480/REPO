// services/TelemetryData.js
// Uçak verisi üretimi, sabitler, formasyon algoritmaları

export const ATATURK_COORDS       = [40.9769, 28.8146];
export const ADANA_COORDS         = [37.0035, 35.3289];
export const COLLISION_DIST_DEG   = 0.00045;   // ~50m
export const RTB_BATTERY_THRESHOLD = 15;        // %
export const LOW_SIGNAL_THRESHOLD  = 30;        // RSSI

// Her üs kendi çevresinde ayrı bir güvenlik sınırına sahip — tek bir İstanbul
// kutusu kullanılırsa ADANA merkezli filo her zaman "sınır dışı" sayılırdı.
const GEOFENCE_DELTA = { north: 0.0211, south: -0.0219, west: -0.0296, east: 0.0304 };

export const GEOFENCE_BOUNDS = {
  north: ATATURK_COORDS[0] + GEOFENCE_DELTA.north,
  south: ATATURK_COORDS[0] + GEOFENCE_DELTA.south,
  west:  ATATURK_COORDS[1] + GEOFENCE_DELTA.west,
  east:  ATATURK_COORDS[1] + GEOFENCE_DELTA.east,
};

export const GEOFENCE_BOUNDS_ADANA = {
  north: ADANA_COORDS[0] + GEOFENCE_DELTA.north,
  south: ADANA_COORDS[0] + GEOFENCE_DELTA.south,
  west:  ADANA_COORDS[1] + GEOFENCE_DELTA.west,
  east:  ADANA_COORDS[1] + GEOFENCE_DELTA.east,
};

export const GEOFENCE_BOUNDS_BY_ORIGIN = {
  "ATATÜRK": GEOFENCE_BOUNDS,
  "ADANA":   GEOFENCE_BOUNDS_ADANA,
};

export const FORMATION_MODES = [
  { id:"FREE",  label:"Serbest",  icon:"◎" },
  { id:"LINE",  label:"Çizgisel", icon:"≡" },
  { id:"V",     label:"V-Dizili", icon:"V" },
  { id:"DENSE", label:"Yoğun",    icon:"⬡" },
];

// Formasyon ofset dizisi → [lat, lng] çiftleri
export function getFormationOffsets(count, mode, spacing = 0.0009) {
  return Array.from({ length: count }, (_, i) => {
    switch (mode) {
      case "LINE": {
        const half = (count - 1) / 2;
        return [0, (i - half) * spacing];
      }
      case "V": {
        if (i === 0) return [0, 0];
        const side  = i % 2 === 1 ? -1 : 1;
        const depth = Math.ceil(i / 2);
        return [-depth * spacing * 0.8, side * depth * spacing];
      }
      case "DENSE": {
        const cols = Math.ceil(Math.sqrt(count));
        return [
          (Math.floor(i / cols) - Math.floor(cols / 2)) * spacing * 0.6,
          ((i % cols)           - Math.floor(cols / 2)) * spacing * 0.6,
        ];
      }
      default: { // FREE
        const cols = Math.ceil(Math.sqrt(count));
        return [
          (Math.floor(i / cols) - Math.floor(cols / 2)) * spacing,
          ((i % cols)           - Math.floor(cols / 2)) * spacing,
        ];
      }
    }
  });
}

const GRID_OFFSET = 0.0010;

function makeAircraftName(index) {
  const num = String(index + 1).padStart(3, '0');
  return `SÜRÜ-${num}`;
}

function makeGridCoords(count) {
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const rowOffset = Math.floor((rows - 1) / 2);
  const colOffset = Math.floor((cols - 1) / 2);
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols) - rowOffset;
    const col = (i % cols) - colOffset;
    return [row, col];
  });
}

export function generateInitialAircraftData(count = 16) {
  const firstCount = Math.ceil(count / 2);
  const secondCount = count - firstCount;
  const firstGrid = makeGridCoords(firstCount);
  const secondGrid = makeGridCoords(secondCount);
  return Array.from({ length: count }, (_, i) => {
    const name = makeAircraftName(i);
    const isAdana = i >= firstCount;
    const [row, col] = isAdana ? secondGrid[i - firstCount] : firstGrid[i];
    const baseCoords = isAdana ? ADANA_COORDS : ATATURK_COORDS;
    const lat = baseCoords[0] + row * GRID_OFFSET;
    const lng = baseCoords[1] + col * GRID_OFFSET;
    return {
      origin:         isAdana ? "ADANA" : "ATATÜRK",
      id:             i + 1,
      name,
      currentCoords:  [lat, lng],
      targetCoords:   [lat, lng],
      waypoints:      [], // hedeften sonra sırayla gidilecek ek noktalar (rota/kaçınma)
      speed:          Math.round(120 + Math.random() * 80),
      altitude:       Math.round(1500 + Math.random() * 3500),
      battery:        Math.round(80 + Math.random() * 20),
      heading:        Math.round(Math.random() * 360),
      signalStrength: Math.round(55 + Math.random() * 45),
      selected:       false,
      moving:         false,
      rtb:            false,
      geofenceAlert:  false,
      collisionAlert: false,
      trail:          [[lat, lng]],
    };
  });
}