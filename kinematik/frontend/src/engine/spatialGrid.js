// engine/spatialGrid.js
// Uniform grid tabanlı çarpışma tespiti — O(n²) yerine O(n) ortalama.
// Hücre boyutu = eşik mesafesi → eşik içindeki her çift aynı veya komşu hücrede yakalanır.

// RouteOptimizer.js'den import etmiyoruz — o modül bu dosyayı import ediyor,
// döngüsel bağımlılığı önlemek için basit mesafe hesabı burada tekrarlanır.
function geoDist(a, b) {
  const dl = a[0] - b[0], dn = a[1] - b[1];
  return Math.sqrt(dl * dl + dn * dn);
}

export function buildGrid(aircraftList, cellSize) {
  const grid = new Map();
  for (const ac of aircraftList) {
    const cx = Math.floor(ac.currentCoords[0] / cellSize);
    const cy = Math.floor(ac.currentCoords[1] / cellSize);
    const key = `${cx},${cy}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(ac);
  }
  return grid;
}

export function detectCollisionsGrid(aircraftList, thresholdDeg) {
  const grid = buildGrid(aircraftList, thresholdDeg);
  const collisions = [];
  const seenPairs = new Set();

  for (const ac of aircraftList) {
    const cx = Math.floor(ac.currentCoords[0] / thresholdDeg);
    const cy = Math.floor(ac.currentCoords[1] / thresholdDeg);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const neighbors = grid.get(`${cx + dx},${cy + dy}`);
        if (!neighbors) continue;

        for (const other of neighbors) {
          if (other.id === ac.id) continue;
          const pairKey = ac.id < other.id ? `${ac.id}-${other.id}` : `${other.id}-${ac.id}`;
          if (seenPairs.has(pairKey)) continue;

          if (geoDist(ac.currentCoords, other.currentCoords) < thresholdDeg) {
            seenPairs.add(pairKey);
            collisions.push([ac.id, other.id]);
          }
        }
      }
    }
  }

  return collisions;
}
