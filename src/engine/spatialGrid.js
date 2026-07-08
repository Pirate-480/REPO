// engine/spatialGrid.js
// Uniform grid tabanlı çarpışma tespiti — O(n²) yerine O(n) ortalama.
// Hücre boyutu = eşik mesafesi → eşik içindeki her çift aynı veya komşu hücrede yakalanır.

// RouteOptimizer.js'den import etmiyoruz — o modül bu dosyayı import ediyor,
// döngüsel bağımlılığı önlemek için basit mesafe hesabı burada tekrarlanır.
// ÖNEMLİ: RouteOptimizer.js#geoDist'teki AYNI cos(ortalama enlem) düzeltmesi
// burada da uygulanır — aksi halde grid hücre boyutu (aşağıdaki scaleLng) ile
// asıl mesafe testi (geoDist) farklı ölçeklerde çalışır, bu da 3x3 komşuluk
// taramasının eşik-altı bazı çiftleri (özellikle D-B ayrık, yüksek enlemde)
// kaçırmasına yol açardı.
function geoDist(a, b) {
  const meanLatRad = ((a[0] + b[0]) / 2) * (Math.PI / 180);
  const dl = a[0] - b[0];
  const dn = (a[1] - b[1]) * Math.cos(meanLatRad);
  return Math.sqrt(dl * dl + dn * dn);
}

// Boylamı KENDİ enlemiyle ölçekler — grid bucket'lamasında hem lat hem
// scaleLng(lat,lng) ekseni AYNI "izotropik sözde-derece" biriminde olur,
// geoDist'in kullandığı ölçekle tutarlı kalır. İki uçak eşik mesafesi
// içindeyken enlemleri neredeyse özdeş olacağından (~50m ≈ 0.00045°), her
// uçağın KENDİ enlemini kullanması pratikte güvenli/tutarlıdır.
function scaleLng(lat, lng) {
  return lng * Math.cos(lat * (Math.PI / 180));
}

export function buildGrid(aircraftList, cellSize) {
  const grid = new Map();
  for (const ac of aircraftList) {
    const [lat, lng] = ac.currentCoords;
    const cx = Math.floor(lat / cellSize);
    const cy = Math.floor(scaleLng(lat, lng) / cellSize);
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
    const [lat, lng] = ac.currentCoords;
    const cx = Math.floor(lat / thresholdDeg);
    const cy = Math.floor(scaleLng(lat, lng) / thresholdDeg);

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
