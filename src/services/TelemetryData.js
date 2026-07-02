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

// 4.Hafta görev tipleri — HA'ların anlık görev tanımı (currentTask) ve
// gelecekte komutlanacak görev kuyruğu (taskQueue) bu kümeden değer alır.
export const TASK_TYPES = [
  { id:"TAKSI",         label:"Taksi" },
  { id:"KALKIS",        label:"Kalkış" },
  { id:"TIRMAN",        label:"Tırman" },
  { id:"ROTA_TAKIP",    label:"Rota Takip" },
  { id:"SURUYE_KATIL",  label:"Sürüye Katıl" },
  { id:"SURUDEN_AYRIL", label:"Sürüden Ayrıl" },
  { id:"NOKTAYA_GIT",   label:"Noktaya Git" },
  { id:"HEDEFE_GIT",    label:"Hedefe Git" },
  { id:"HEMEN_DAL",     label:"Hemen Dal" },
  { id:"PISTE_DON",     label:"Piste Dön" },
];
export const IDLE_TASK = "BEKLEMEDE";

// Varsayılan sürü büyüklüğü — 1.Hafta'daki "5'li örnek uçuş" isterine göre
// filo bu boyuttaki gruplara bölünüp her gruba bir swarmId atanır.
export const DEFAULT_SWARM_SIZE = 5;

// "Hedef" aracı — üç önem seviyesi, her biri varsayılan bir renkle gelir
// (kullanıcı Hedef Detayları ekranından bu rengi değiştirebilir).
export const TARGET_IMPORTANCE_LEVELS = [
  { id:"AZ_ONEMLI", label:"Az Önemli", color:"#7fa8c9" },
  { id:"ONEMLI",    label:"Önemli",    color:"#f5a623" },
  { id:"KRITIK",    label:"Kritik",    color:"#ff3b55" },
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
  // Sürü numaralandırması üs sınırını AŞMAZ — swarmId'ler global indekse göre
  // hesaplanırsa 5'lik bir sürü iki farklı üsten (ATATÜRK/ADANA) uçak
  // içerebilirdi, bu da operasyonel olarak anlamsız olurdu.
  const swarmsInFirstHalf = Math.ceil(firstCount / DEFAULT_SWARM_SIZE);
  return Array.from({ length: count }, (_, i) => {
    const name = makeAircraftName(i);
    const isAdana = i >= firstCount;
    const [row, col] = isAdana ? secondGrid[i - firstCount] : firstGrid[i];
    const baseCoords = isAdana ? ADANA_COORDS : ATATURK_COORDS;
    const lat = baseCoords[0] + row * GRID_OFFSET;
    const lng = baseCoords[1] + col * GRID_OFFSET;
    const swarmId = isAdana
      ? swarmsInFirstHalf + Math.floor((i - firstCount) / DEFAULT_SWARM_SIZE) + 1
      : Math.floor(i / DEFAULT_SWARM_SIZE) + 1;
    return {
      origin:         isAdana ? "ADANA" : "ATATÜRK",
      id:             i + 1,
      swarmId,
      name,
      currentCoords:  [lat, lng],
      targetCoords:   [lat, lng],
      waypoints:      [], // hedeften sonra sırayla gidilecek ek noktalar (rota/kaçınma)
      speed:          Math.round(120 + Math.random() * 80),
      altitude:       Math.round(1500 + Math.random() * 3500),
      pitch:          Math.round((Math.random() - 0.5) * 6),
      roll:           Math.round((Math.random() - 0.5) * 10),
      battery:        Math.round(80 + Math.random() * 20),
      heading:        Math.round(Math.random() * 360),
      signalStrength: Math.round(55 + Math.random() * 45),
      selected:       false,
      moving:         false,
      rtb:            false,
      geofenceAlert:  false,
      collisionAlert: false,
      trail:          [[lat, lng]],
      currentTask:    IDLE_TASK,
      taskQueue:      [],
    };
  });
}