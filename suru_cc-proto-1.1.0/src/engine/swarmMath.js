// engine/swarmMath.js
// Bir sürünün "ağırlık merkezi" (centroid) — üye uçakların o anki
// konumlarının aritmetik ortalaması. Saf, React/Cesium'dan bağımsız (bkz.
// diğer engine/ modülleri) — SwarmCentroidLayer.jsx her tick'te bunu çağırıp
// haritada bir işaret olarak render eder.

export function computeSwarmCentroid(aircraftList, swarmId) {
  // swarmId=null (nötr/sürüsüz) uçaklar SwarmSummary.jsx'teki AYNI kuralla
  // "gerçek bir sürü değil" sayılır — burada da bir grup oluşturmazlar.
  if (swarmId == null) return null;
  const members = (aircraftList || []).filter(ac => ac?.swarmId === swarmId && ac.currentCoords);
  if (members.length === 0) return null;
  const lat = members.reduce((s, ac) => s + ac.currentCoords[0], 0) / members.length;
  const lng = members.reduce((s, ac) => s + ac.currentCoords[1], 0) / members.length;
  return [lat, lng];
}
