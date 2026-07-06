// scripts/mockWsServer.mjs
// Bağımsız mock WebSocket telemetri sunucusu — kasıtlı olarak src/'in geri
// kalanını import etmez (kendi basit pozisyon/hız modeli), sadece istemci
// mimarisini gerçek simülasyon backend'i gelene kadar test etmek için.
// Wire protokolü: MAVLink v2 çerçeve yapısını taklit eden binary bir format
// (bkz. src/services/binaryTelemetryProtocol.js — tek kaynak, hem burada
// encode hem istemcide decode için kullanılıyor), her tick'te filodaki her
// İHA için ard arda dizilmiş çerçeveler içeren TEK bir binary WS mesajı, ~30Hz.

import { WebSocketServer } from "ws";
import { encodeTelemetryBatch } from "../src/services/binaryTelemetryProtocol.js";

const args = Object.fromEntries(
  process.argv.slice(2).map(arg => arg.replace(/^--/, "").split("="))
);

const COUNT = Math.min(250, Math.max(20, parseInt(args.count ?? "25", 10)));
const PORT = parseInt(args.port ?? "8765", 10);
const TICK_MS = 33; // ~30Hz — gerçek protokolle aynı hız

const ATATURK_COORDS = [40.9769, 28.8146];
const ADANA_COORDS = [37.0035, 35.3289];
const DEFAULT_SWARM_SIZE = 5;
const MOVE_DEG_PER_TICK = 0.00013;
// Grid yerleşimi — TelemetryData.js'in generateInitialAircraftData'sındaki
// GRID_OFFSET ile aynı büyüklük. Saf rastgele saçılma (küçük bir kutu içinde
// uniform dağılım) İHA'ları COLLISION_DIST_DEG (~50m) içine sıkıştırıp sürekli
// sahte çarpışma alarmı tetikliyordu — grid, gerçek simülasyon motorunun kaçındığı
// bu sorunu mock sunucuda da önler.
const GRID_OFFSET = 0.0015;

function makeGridCoords(count) {
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const rowOffset = Math.floor((rows - 1) / 2);
  const colOffset = Math.floor((cols - 1) / 2);
  return Array.from({ length: count }, (_, i) => [
    Math.floor(i / cols) - rowOffset,
    (i % cols) - colOffset,
  ]);
}

function createFleet(count) {
  const firstCount = Math.ceil(count / 2);
  const secondCount = count - firstCount;
  const firstGrid = makeGridCoords(firstCount);
  const secondGrid = makeGridCoords(secondCount);
  return Array.from({ length: count }, (_, i) => {
    const isAdana = i >= firstCount;
    const base = isAdana ? ADANA_COORDS : ATATURK_COORDS;
    const [row, col] = isAdana ? secondGrid[i - firstCount] : firstGrid[i];
    return {
      id: i + 1,
      swarmId: Math.floor(i / DEFAULT_SWARM_SIZE) + 1,
      base,
      lat: base[0] + row * GRID_OFFSET,
      lon: base[1] + col * GRID_OFFSET,
      alt: Math.round(1500 + Math.random() * 3500),
      heading: Math.round(Math.random() * 360),
      speed: Math.round(120 + Math.random() * 80),
    };
  });
}

const fleet = createFleet(COUNT);

// Serbest rastgele-yürüyüş başlık, geofence sınırının (TelemetryData.js'teki
// ~0.02-0.03°'lik kutu) çok içinde kalan bir bölgede uçakları tutar — aksi halde
// tüm filo birkaç saniye içinde üsten uzaklaşıp sürekli "sınır ihlali" alarmı
// tetikler (gerçekçi değil, sadece mock'un test edilebilirliğini bozar).
const LEASH_DEG = 0.010;

function bearingTo(from, to) {
  return ((Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI + 360) % 360;
}

function tick() {
  for (const uav of fleet) {
    const distFromBase = Math.hypot(uav.lat - uav.base[0], uav.lon - uav.base[1]);

    if (distFromBase > LEASH_DEG) {
      // Üsse geri dön eğilimi — sert bir düzeltme değil, mevcut başlıkla harmanlanmış
      const homeBearing = bearingTo([uav.lat, uav.lon], uav.base);
      uav.heading = (uav.heading * 0.5 + homeBearing * 0.5 + (Math.random() - 0.5) * 4 + 360) % 360;
    } else {
      uav.heading = (uav.heading + (Math.random() - 0.5) * 6 + 360) % 360;
    }

    const rad = (uav.heading * Math.PI) / 180;
    uav.lat += Math.cos(rad) * MOVE_DEG_PER_TICK;
    uav.lon += Math.sin(rad) * MOVE_DEG_PER_TICK;
    uav.alt = Math.max(300, Math.min(15000, uav.alt + (Math.random() - 0.5) * 20));
    uav.speed = Math.max(60, Math.min(350, uav.speed + (Math.random() - 0.5) * 4));
  }
}

const wss = new WebSocketServer({ port: PORT });
console.log(`[mock-ws] ${COUNT} İHA ile dinleniyor: ws://localhost:${PORT}`);

wss.on("connection", (ws) => {
  console.log(`[mock-ws] istemci bağlandı (aktif: ${wss.clients.size})`);
  ws.on("close", () => console.log(`[mock-ws] istemci ayrıldı (aktif: ${wss.clients.size - 1})`));
});

// Çerçeve SEQ'i tick'ler arasında sürekli artar (tek bir tick'in N çerçevesi
// startSeq..startSeq+N-1 alır) — bayt sınırını (0-255) sarma işini
// encodeTelemetryBatch zaten her çerçeve için ayrı ayrı yapıyor.
let seqCounter = 0;

setInterval(() => {
  tick();
  if (wss.clients.size === 0) return;
  const batch = encodeTelemetryBatch(
    fleet.map(u => ({ id: u.id, swarmId: u.swarmId, lat: u.lat, lon: u.lon, alt: u.alt, heading: Math.round(u.heading), speed: Math.round(u.speed) })),
    seqCounter
  );
  seqCounter += fleet.length;
  wss.clients.forEach(client => {
    if (client.readyState === client.OPEN) client.send(batch);
  });
}, TICK_MS);
