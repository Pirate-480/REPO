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

// 5'li sürülerin uçabileceği formasyonlar — her biri getFormationOffsets'te
// kendi geometrisine sahip. Kasıtlı olarak "formasyonsuz" bir seçenek yok
// (bkz. MapWindow.jsx'in "NONE" varsayılan durumu — hiçbir buton seçili
// değilken getFormationOffsets'in switch'i sessizce ızgara dağılımına düşer).
export const FORMATION_MODES = [
  { id:"ECHELON_RIGHT", label:"Sağ Kademe", icon:"◢" },
  { id:"COLUMN",        label:"Çizgi",      icon:"⋮" },
  { id:"V",             label:"V-Dizili",   icon:"V" },
  { id:"CRESCENT",      label:"Turan",      icon:"☾" },
  { id:"WALL",          label:"Duvar",      icon:"≡" },
];

// 4.Hafta görev tipleri — HA'ların anlık görev tanımı (currentTask) bu
// kümeden değer alır.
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

// "Hedef" aracı — üç önem seviyesi, her biri varsayılan bir renkle gelir
// (kullanıcı Hedef Detayları ekranından bu rengi değiştirebilir).
export const TARGET_IMPORTANCE_LEVELS = [
  { id:"AZ_ONEMLI", label:"Az Önemli", color:"#7fa8c9" },
  { id:"ONEMLI",    label:"Önemli",    color:"#f5a623" },
  { id:"KRITIK",    label:"Kritik",    color:"#ff3b55" },
];

// Formasyon ofset dizisi → [lat, lng] çiftleri. Sabit yön kuralı: negatif dLat
// = geride (lider her zaman i=0, en önde/ofsetsiz), pozitif dLng = sağda.
// NOT: ofsetler mutlak lat/lng ekseninde uygulanır (uçağın o anki başlığına
// göre DÖNDÜRÜLMEZ) — mevcut basitleştirme, formasyonun görünen yönü haritada
// her zaman aynıdır.
export function getFormationOffsets(count, mode, spacing = 0.0009) {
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

const GRID_OFFSET = 0.0010;

export function makeAircraftName(index) {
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

// Not: swarmId başlangıçta HERKES için null (nötr) — sürüler önceden
// belirlenmiş sabit gruplar değil, kullanıcının "Sürü Oluştur" eylemiyle
// dinamik olarak oluşturduğu/dağıttığı gruplardır (bkz. useSimulationEngine.js
// #formSwarm/#disbandSwarm). Renk ataması da buna bağlı: nötr uçaklar tek bir
// sabit renkte, bir sürüye atanan uçaklar o sürünün kendine özgü renginde.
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
      swarmId:        null,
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
    };
  });
}