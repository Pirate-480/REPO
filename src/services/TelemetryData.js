// services/TelemetryData.js
// Uçak verisi üretimi, sabitler, formasyon algoritmaları

export const ATATURK_COORDS       = [40.9769, 28.8146]; // İstanbul Atatürk Havalimanı
export const ADANA_COORDS         = [37.0035, 35.3289];  // Adana Havalimanı
export const RTB_BATTERY_THRESHOLD = 15;        // %
export const LOW_SIGNAL_THRESHOLD  = 30;        // RSSI
export const LOW_FUEL_THRESHOLD    = 20;        // %
export const LOW_BATTERY_RISK_THRESHOLD = 20;   // % — risk skoru için (RTB_BATTERY_THRESHOLD'dan ayrı)

// Risk eşiği alarm algoritması — backend'deki (kinematik/main.py#SwarmEngine.
// _compute_risk) ile AYNI skala (0-100) ve eşikler. SIM motoru da aynı
// eşiklere eşlenir ki UI hangi motorun aktif olduğundan bağımsız çalışsın.
export const RISK_WARNING_SCORE = 50;
export const RISK_ALARM_SCORE   = 80;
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

// Her üs kendi çevresinde ayrı bir güvenlik sınırına sahip — tek bir kutu
// kullanılırsa ADANA merkezli filo her zaman "sınır dışı" sayılırdı.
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
  { id:"SURUYE_KATIL",  label:"Joining Swarm" },
  { id:"SURUDEN_AYRIL", label:"Leaving Swarm" },
  { id:"NOKTAYA_GIT",   label:"Going to Point" },
  { id:"HEDEFE_GIT",    label:"Going to Target" },
  { id:"HEMEN_DAL",     label:"Diving Now" },
  { id:"PISTE_DON",     label:"Returning to Base" },
  // hooks/useHybridEngine.js — until a real backend mission POSTed to /plan
  // becomes "READY" (roadmap/route planning takes time), the aircraft is
  // still visible/parked but no longer "idle" either; this intermediate
  // state gets its own label (otherwise it would fall back to "Idle").
  { id:"GOREV_PLANLANIYOR", label:"Planning Mission" },
  // "Çember At" komutu — seçili grup önce çemberin kenar noktasına gider,
  // oraya varınca YENİ bir komut (Hedefe Git/Rota/Üsse Dönüş) verilene kadar
  // sonsuza dek o çemberde döner (bkz. engine/simulationEngine.js'in
  // ORBIT_TASK dalı, kinematik/main.py'nin orbit mission desteği).
  { id:"CEMBER_ATILDI", label:"Orbiting" },
];
export const IDLE_TASK = "IDLE";
export const ORBIT_TASK = "CEMBER_ATILDI";

// "Target" tool — three priority levels, each with a default color (the user
// can change it from the Target Details screen).
export const TARGET_IMPORTANCE_LEVELS = [
  { id:"AZ_ONEMLI", label:"Low Priority",  color:"#7fa8c9" },
  { id:"ONEMLI",    label:"Important",     color:"#f5a623" },
  { id:"KRITIK",    label:"Critical",      color:"#ff3b55" },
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
  return `UNIT-${num}`;
}

// Kuyruk numarası — `name` alanından (üst gösterim/liste kimliği) AYRI,
// gerçek bir İHA kuyruk numarası konvansiyonuna ("UAV-01") daha yakın kısa kimlik.
export function makeTailNumber(index) {
  return `UAV-${String(index + 1).padStart(2, '0')}`;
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
      tailNumber:     makeTailNumber(i),
      currentCoords:  [lat, lng],
      targetCoords:   [lat, lng],
      waypoints:      [], // hedeften sonra sırayla gidilecek ek noktalar (rota/kaçınma)
      speed:          Math.round(120 + Math.random() * 80),
      altitude:       Math.round(1500 + Math.random() * 3500),
      pitch:          Math.round((Math.random() - 0.5) * 6),
      roll:           Math.round((Math.random() - 0.5) * 10),
      battery:        Math.round(80 + Math.random() * 20),
      // Batarya (sistem/elektronik gücü) ile TAMAMEN bağımsız izlenen ayrı bir
      // kaynak — menzil hesabı (bkz. UnitDetailsPanel.jsx#estimateFuelRangeKm)
      // buna dayanır, RTB tetiklemez (sadece batarya eşiği tetikler).
      fuel:           Math.round(80 + Math.random() * 20),
      riskScore:      0,
      heading:        Math.round(Math.random() * 360),
      signalStrength: Math.round(55 + Math.random() * 45),
      selected:       false,
      moving:         false,
      rtb:            false,
      geofenceAlert:  false,
      trail:          [[lat, lng]],
      currentTask:    IDLE_TASK,
    };
  });
}

// Canlı uygulamada filo boyutu ARTIRILDIĞINDA (bkz. useSimulationEngine.js#
// adjustFleetSize) kullanılır — generateInitialAircraftData'nın ürettiği
// yarı-yarıya ATATÜRK/ADANA ızgara düzenini AYNEN kullanır (o fonksiyonu
// TEKRAR yazmak yerine `count` kadar taze uçak üretip id/isim/kuyruk
// numarasını `startId`'den devam edecek şekilde yeniden etiketler) — ama
// mevcut filoya dokunmaz, sadece EKLENEN kısmı döndürür.
export function makeAdditionalAircraft(count, startId) {
  return generateInitialAircraftData(count).map((ac, i) => {
    const id = startId + i;
    return { ...ac, id, name: makeAircraftName(id - 1), tailNumber: makeTailNumber(id - 1) };
  });
}