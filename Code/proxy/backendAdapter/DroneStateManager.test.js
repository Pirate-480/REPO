import { describe, it, expect } from "vitest";
import { DroneStateManager } from "./DroneStateManager.js";
import { MAVLINK_MSG_ID, STALE_TIMEOUT_MS } from "./telemetryTypes.js";

function gpsMessage(sysid, { lat = 40.9769, lon = 28.8146, alt = 2500, hdg = 90, vx = 0, vy = 0 } = {}) {
  return {
    sysid, msgid: MAVLINK_MSG_ID.GLOBAL_POSITION_INT,
    message: { lat: Math.round(lat * 1e7), lon: Math.round(lon * 1e7), alt: Math.round(alt * 1000), hdg: Math.round(hdg * 100), vx, vy },
  };
}
function attitudeMessage(sysid, { roll = 0, pitch = 0, yaw = 0 } = {}) {
  return { sysid, msgid: MAVLINK_MSG_ID.ATTITUDE, message: { roll, pitch, yaw } };
}
function sysStatusMessage(sysid, batteryRemaining) {
  return { sysid, msgid: MAVLINK_MSG_ID.SYS_STATUS, message: { batteryRemaining } };
}
function batteryStatusMessage(sysid, batteryRemaining) {
  return { sysid, msgid: MAVLINK_MSG_ID.BATTERY_STATUS, message: { batteryRemaining } };
}

describe("DroneStateManager#ingest — kısmi (per-msgid) güncelleme", () => {
  it("GLOBAL_POSITION_INT sadece konum alanlarını günceller, doğru birim dönüşümüyle", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    const [drone] = dsm.ingest([gpsMessage(1, { lat: 40.9769, lon: 28.8146, alt: 2500, hdg: 90, vx: 300, vy: 400 })], { sysidToAircraftId, missionSwarmId: 7 });

    expect(drone.aircraftId).toBe(42);
    expect(drone.sysid).toBe(1);
    expect(drone.missionSwarmId).toBe(7);
    expect(drone.latitude).toBeCloseTo(40.9769, 6);
    expect(drone.longitude).toBeCloseTo(28.8146, 6);
    expect(drone.altitude).toBeCloseTo(2500, 6);
    expect(drone.heading).toBeCloseTo(90, 6);
    expect(drone.speed).toBeCloseTo(Math.hypot(300, 400) / 100 * 3.6, 6); // cm/s -> km/h
    expect(drone.roll).toBeUndefined(); // ATTITUDE hiç gelmedi — dokunulmadı
  });

  it("ATTITUDE roll/pitch/yaw'ı radyandan dereceye çevirerek günceller, konum alanlarına DOKUNMAZ", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, { lat: 10, lon: 20 })], { sysidToAircraftId, missionSwarmId: null });
    const [drone] = dsm.ingest([attitudeMessage(1, { roll: Math.PI / 2, pitch: -Math.PI / 4, yaw: Math.PI })], { sysidToAircraftId, missionSwarmId: null });

    expect(drone.roll).toBeCloseTo(90, 5);
    expect(drone.pitch).toBeCloseTo(-45, 5);
    expect(drone.yaw).toBeCloseTo(180, 5);
    expect(drone.latitude).toBeCloseTo(10, 6); // önceki GPS güncellemesi korunuyor
  });

  it("SYS_STATUS sadece battery'yi, BATTERY_STATUS sadece fuel'ü günceller", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null });
    dsm.ingest([sysStatusMessage(1, 63)], { sysidToAircraftId, missionSwarmId: null });
    const [drone] = dsm.ingest([batteryStatusMessage(1, 55)], { sysidToAircraftId, missionSwarmId: null });

    expect(drone.battery).toBe(63);
    expect(drone.fuel).toBe(55);
  });

  it("battery_remaining=-1 (bilinmiyor sentinel'i) alanı DOKUNULMADAN bırakır (son bilinen değer korunur)", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {}), sysStatusMessage(1, 80)], { sysidToAircraftId, missionSwarmId: null });
    const [drone] = dsm.ingest([sysStatusMessage(1, -1)], { sysidToAircraftId, missionSwarmId: null });
    expect(drone.battery).toBe(80); // -1 geldi ama eski değer KORUNDU
  });

  it("sysidToAircraftId'de karşılığı olmayan sysid'ler sessizce atlanır", () => {
    const dsm = new DroneStateManager();
    const touched = dsm.ingest([gpsMessage(99, {})], { sysidToAircraftId: new Map([[1, 42]]), missionSwarmId: null });
    expect(touched).toEqual([]);
    expect(dsm.drones.size).toBe(0);
  });

  it("aynı aircraftId için nesne referansı korunur (yerinde güncelleme, GC-baskısı optimizasyonu)", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null });
    const before = dsm.get(42);
    dsm.ingest([gpsMessage(1, { lat: 11 })], { sysidToAircraftId, missionSwarmId: null });
    const after = dsm.get(42);
    expect(after).toBe(before); // AYNI nesne
    expect(after.latitude).toBeCloseTo(11, 6);
  });

  it("her mesajda lastSeen güncellenir", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    const [drone] = dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null, now: 1000 });
    expect(drone.lastSeen).toBe(1000);
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null, now: 2000 });
    expect(dsm.get(42).lastSeen).toBe(2000);
  });
});

describe("DroneStateManager#ingest — stale eviction (cache hijyeni, ALARM ÜRETİMİ DEĞİL)", () => {
  it("STALE_TIMEOUT_MS aşılan bir kaydı önbellekten düşürür", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null, now: 1000 });
    expect(dsm.get(42)).toBeDefined();
    // Başka bir sysid'in mesajıyla ingest çağrılır (42 bu tick'te GÖRÜNMEZ) — pruneStale tetiklenir.
    dsm.ingest([], { sysidToAircraftId, missionSwarmId: null, now: 1000 + STALE_TIMEOUT_MS + 1 });
    expect(dsm.get(42)).toBeUndefined();
  });

  it("STALE_TIMEOUT_MS içindeyse kaydı korur", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null, now: 1000 });
    dsm.ingest([], { sysidToAircraftId, missionSwarmId: null, now: 1000 + STALE_TIMEOUT_MS - 1 });
    expect(dsm.get(42)).toBeDefined();
  });
});

describe("DroneStateManager — HİÇBİR alarm/eşik hesabı yapmaz (kalıcı regresyon garantisi)", () => {
  // Backend (kinematik/alarms/rules.py) LOW_BATTERY VE CONNECTION_LOST dahil
  // TÜM alarmları zaten hesaplayıp /alarms/{mission_id} ile gönderiyor —
  // bu sınıf İSTEMCİ TARAFINDA asla eşik hesaplamamalı (bkz. CHANGELOG.md).
  it("düşük battery/fuel değerleriyle bile 'alarms' alanı her zaman boş kalır", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {}), sysStatusMessage(1, 1), batteryStatusMessage(1, 1)], { sysidToAircraftId, missionSwarmId: null });
    expect(dsm.get(42).alarms).toEqual([]);
  });

  it("5 saniyeden çok veri gelmeyen bir uçak SESSİZCE önbellekten silinir — 'CONNECTION_LOST' diye bir alarm ÜRETİLMEZ", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42]]);
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId, missionSwarmId: null, now: 0 });
    dsm.ingest([], { sysidToAircraftId, missionSwarmId: null, now: STALE_TIMEOUT_MS + 1 });
    expect(dsm.drones.size).toBe(0); // silindi, ama hiçbir "alarms" listesine bir şey EKLENMEDİ (o liste zaten hiç var olmadı)
  });
});

describe("DroneStateManager#getSnapshot / clear", () => {
  it("getSnapshot tüm kayıtları döner", () => {
    const dsm = new DroneStateManager();
    const sysidToAircraftId = new Map([[1, 42], [2, 43]]);
    dsm.ingest([gpsMessage(1, {}), gpsMessage(2, {})], { sysidToAircraftId, missionSwarmId: null });
    expect(Array.from(dsm.getSnapshot())).toHaveLength(2);
  });

  it("clear tüm kayıtları siler", () => {
    const dsm = new DroneStateManager();
    dsm.ingest([gpsMessage(1, {})], { sysidToAircraftId: new Map([[1, 42]]), missionSwarmId: null });
    dsm.clear();
    expect(dsm.drones.size).toBe(0);
  });
});
