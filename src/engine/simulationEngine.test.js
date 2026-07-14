import { describe, it, expect, vi } from "vitest";
import { stepSimulation, computeRtbTarget, summarizeMissions } from "./simulationEngine.js";
import { ATATURK_COORDS, ADANA_COORDS, RTB_BATTERY_THRESHOLD, IDLE_TASK, ORBIT_TASK, GEOFENCE_BOUNDS } from "../services/TelemetryData.js";
import { haversineMeters } from "./geometry.js";

function makeAc(overrides = {}) {
  return {
    id: 1, name: "SÜRÜ-001", origin: "ATATÜRK", swarmId: null,
    currentCoords: [...ATATURK_COORDS], targetCoords: [...ATATURK_COORDS],
    waypoints: [], speed: 150, altitude: 2000, pitch: 0, roll: 0,
    battery: 80, fuel: 80, heading: 0, signalStrength: 90,
    selected: false, moving: false, rtb: false,
    geofenceAlert: false,
    trail: [[...ATATURK_COORDS]], currentTask: IDLE_TASK,
    ...overrides,
  };
}

const noop = () => {};

describe("stepSimulation — düşük batarya otomatik RTB", () => {
  it("batarya eşiğin altına düşünce rtb=true, waypoints temizlenir, hedef üsse ayarlanır", () => {
    const ac = makeAc({
      battery: RTB_BATTERY_THRESHOLD - 1,
      waypoints: [[41, 29], [42, 30]], // eski bir rotanın kalan noktaları
      moving: true, targetCoords: [50, 50],
    });
    const onAlert = vi.fn();
    const { aircraftList } = stepSimulation([ac], { speed: 10 }, { onAlert, onBlackboxSample: noop });
    const next = aircraftList[0];
    expect(next.rtb).toBe(true);
    expect(next.currentTask).toBe("PISTE_DON");
    expect(next.waypoints).toEqual([]); // kalan rota iptal edilmiş olmalı
    expect(next.targetCoords).toEqual(computeRtbTarget(ac.id, ac.origin));
    expect(onAlert).toHaveBeenCalledWith(expect.stringContaining("RTB:"), expect.any(String), "warning");
  });
});

describe("stepSimulation — yakıt tükenmesi (bataryadan bağımsız)", () => {
  // Tek tick'in düşüşü (0.004) sonuçtaki 1-ondalık yuvarlamanın altında kaldığından
  // (bkz. battery'nin de aynı hassasiyeti kullandığı mevcut kod) birkaç tick ilerletilir.
  function runTicks(ac, n) {
    let list = [ac];
    for (let i = 0; i < n; i++) {
      list = stepSimulation(list, { speed: 10 }, { onAlert: noop, onBlackboxSample: noop }).aircraftList;
    }
    return list[0];
  }

  it("bağımsız (takipçi olmayan) bir uçakta yakıt tick'ler ilerledikçe azalır, batarya ile bağımsız (paylaşılan bir alan değil)", () => {
    const ac = makeAc({ battery: 80, fuel: 80 });
    const after = runTicks(ac, 30); // ~30*0.004=0.12 → 1 ondalıkta görünür düşüş
    expect(after.fuel).toBeLessThan(80);
    expect(after.fuel).toBeCloseTo(80 - 30 * 0.004, 1);
    // Batarya da kendi tükenme hızıyla (aynı sabit değer ama AYRI alan) azalır.
    expect(after.battery).toBeCloseTo(80 - 30 * 0.004, 1);
  });

  it("yakıt 0'ın altına düşmez (clamp)", () => {
    const ac = makeAc({ fuel: 0.001 });
    const { aircraftList } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(aircraftList[0].fuel).toBe(0);
  });

  it("takipçi uçakta da yakıt kendi başına (liderden bağımsız) tükenir", () => {
    const leader = makeAc({ id: 1, moving: true, currentCoords: [40, 29], targetCoords: [41, 30], fuel: 90 });
    const follower = makeAc({
      id: 2, moving: true, formationLeaderId: 1, formationOffset: [0, 0.001],
      currentCoords: [40, 29.001], fuel: 50,
    });
    let list = [leader, follower];
    for (let i = 0; i < 30; i++) {
      list = stepSimulation(list, { speed: 10 }, { onAlert: noop, onBlackboxSample: noop }).aircraftList;
    }
    const newFollower = list.find(a => a.id === 2);
    expect(newFollower.fuel).toBeLessThan(50);
    expect(newFollower.fuel).toBeCloseTo(50 - 30 * 0.004, 1);
  });
});

describe("stepSimulation — varış ve waypoint ilerleme", () => {
  it("hedefe çok yakın ve waypoint yokken arrived=true, moving=false, currentTask=IDLE olur", () => {
    const ac = makeAc({ moving: true, currentCoords: [40, 29], targetCoords: [40, 29], waypoints: [] });
    const { aircraftList, arrivedIds } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(arrivedIds).toEqual([1]);
    expect(aircraftList[0].moving).toBe(false);
    expect(aircraftList[0].currentTask).toBe(IDLE_TASK);
  });

  it("hedefe varınca kalan waypoint varsa DURMADAN bir sonrakine geçer (arrived olmaz)", () => {
    const ac = makeAc({ moving: true, currentCoords: [40, 29], targetCoords: [40, 29], waypoints: [[41, 30]] });
    const { aircraftList, arrivedIds } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(arrivedIds).toEqual([]);
    expect(aircraftList[0].moving).toBe(true);
    expect(aircraftList[0].targetCoords).toEqual([41, 30]);
    expect(aircraftList[0].waypoints).toEqual([]);
  });

  it("RTB sırasında varınca rtb sıfırlanır ve swarmId nötrlenir", () => {
    const ac = makeAc({
      moving: true, rtb: true, swarmId: 3,
      currentCoords: [40, 29], targetCoords: [40, 29], waypoints: [],
    });
    const { aircraftList } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(aircraftList[0].rtb).toBe(false);
    expect(aircraftList[0].swarmId).toBeNull();
  });
});

describe("stepSimulation — çember (orbit) modu", () => {
  it("orbitEngaged=true olan bir uçak asla 'arrived' olmaz, çember üzerinde kalmaya devam eder", () => {
    const center = [40, 29];
    const radiusM = 500;
    // Çemberin kenarında (bearing=0, yani merkezin tam kuzeyinde) başlıyor.
    const ac = makeAc({
      moving: true, currentTask: ORBIT_TASK,
      orbitEngaged: true, orbitAngleDeg: 0,
      orbitCenter: center, orbitRadiusM: radiusM,
      currentCoords: [40.0045, 29], targetCoords: [40.0045, 29],
    });
    const { aircraftList, arrivedIds } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(arrivedIds).toHaveLength(0);
    const next = aircraftList[0];
    expect(next.moving).toBe(true);
    expect(next.currentTask).toBe(ORBIT_TASK);
    expect(next.orbitAngleDeg).toBeGreaterThan(0); // açı ilerlemiş
    // Merkeze olan mesafe (yaklaşık) hâlâ yarıçapa eşit — çemberden kopmamış.
    expect(haversineMeters(center, next.currentCoords)).toBeCloseTo(radiusM, 0);
  });

  it("çemberin kenar noktasına ULAŞAN (henüz orbitEngaged olmayan) bir uçak IDLE'a düşmez, orbitEngaged=true olur", () => {
    const center = [40, 29];
    const radiusM = 500;
    const edgePoint = [40.0045, 29]; // ~500m kuzey
    const ac = makeAc({
      moving: true, currentTask: ORBIT_TASK,
      orbitEngaged: false, orbitAngleDeg: 0,
      orbitCenter: center, orbitRadiusM: radiusM,
      currentCoords: edgePoint, targetCoords: edgePoint, // zaten kenarda — bu tick "arrived" tetikler
    });
    const { aircraftList, arrivedIds } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(arrivedIds).toHaveLength(0); // IDLE'a düşmedi
    const next = aircraftList[0];
    expect(next.moving).toBe(true);
    expect(next.currentTask).toBe(ORBIT_TASK);
    expect(next.orbitEngaged).toBe(true);
  });
});

describe("stepSimulation — geofence ve yasak bölge alarmları", () => {
  it("geofence dışına çıkan bir uçak için geofenceAlert=true ve GEO alarmı üretir", () => {
    const ac = makeAc({ currentCoords: [50, 50] }); // ATATÜRK geofence'in çok dışında
    const onAlert = vi.fn();
    const { aircraftList } = stepSimulation([ac], { speed: 10 }, { onAlert, onBlackboxSample: noop });
    expect(aircraftList[0].geofenceAlert).toBe(true);
    expect(onAlert).toHaveBeenCalledWith(expect.stringContaining("GEO:"), expect.any(String), "danger");
  });

  it("geofence içindeki bir uçak için geofenceAlert=false kalır", () => {
    expect(ATATURK_COORDS[0]).toBeLessThanOrEqual(GEOFENCE_BOUNDS.north); // sabit varsayım kontrolü
    const ac = makeAc({ currentCoords: [...ATATURK_COORDS] });
    const { aircraftList } = stepSimulation([ac], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(aircraftList[0].geofenceAlert).toBe(false);
  });

  it("kullanıcı tanımlı bir yasak bölgenin içindeki uçak için ZONE alarmı üretir", () => {
    const zone = { coordinates: [[39, 28], [39, 30], [41, 30], [41, 28]] };
    const ac = makeAc({ currentCoords: [40, 29] }); // zone'un içinde
    const onAlert = vi.fn();
    stepSimulation([ac], { speed: 10 }, { onAlert, onBlackboxSample: noop }, [zone]);
    expect(onAlert).toHaveBeenCalledWith(expect.stringContaining("ZONE:"), expect.any(String), "danger");
  });
});

describe("computeRtbTarget", () => {
  it("ATATÜRK kökenli bir uçak için ATATURK_COORDS civarında bir nokta döner", () => {
    const [lat, lng] = computeRtbTarget(1, "ATATÜRK");
    expect(Math.abs(lat - ATATURK_COORDS[0])).toBeLessThan(0.01);
    expect(Math.abs(lng - ATATURK_COORDS[1])).toBeLessThan(0.01);
  });

  it("ADANA kökenli bir uçak için ADANA_COORDS civarında bir nokta döner", () => {
    const [lat, lng] = computeRtbTarget(1, "ADANA");
    expect(Math.abs(lat - ADANA_COORDS[0])).toBeLessThan(0.01);
    expect(Math.abs(lng - ADANA_COORDS[1])).toBeLessThan(0.01);
  });

  it("farklı id'ler için farklı grid konumları üretir (çakışmasın diye)", () => {
    const a = computeRtbTarget(1, "ATATÜRK");
    const b = computeRtbTarget(2, "ATATÜRK");
    expect(a).not.toEqual(b);
  });
});

describe("summarizeMissions", () => {
  it("tüm üyeler varmışsa progress=1 ve status=DONE olur", () => {
    const mission = {
      id: 1, target: [40, 29], aircraftIds: [1, 2],
      initialDist: new Map([[1, 1], [2, 1]]),
      totalWaypoints: 1, arrivedIds: new Set([1, 2]), status: "DONE", createdAt: Date.now(),
    };
    const list = [makeAc({ id: 1 }), makeAc({ id: 2 })];
    const [summary] = summarizeMissions([mission], list);
    expect(summary.progress).toBe(1);
    expect(summary.status).toBe("DONE");
    expect(summary.etaSeconds).toBe(0);
  });

  it("hiç kimse varmamışsa progress 0 ile 1 arasında bir değer olur", () => {
    const mission = {
      id: 1, target: [50, 50], aircraftIds: [1],
      initialDist: new Map([[1, 10]]),
      totalWaypoints: 1, arrivedIds: new Set(), status: "ACTIVE", createdAt: Date.now(),
    };
    const list = [makeAc({ id: 1, currentCoords: [45, 45], targetCoords: [50, 50] })];
    const [summary] = summarizeMissions([mission], list);
    expect(summary.progress).toBeGreaterThanOrEqual(0);
    expect(summary.progress).toBeLessThanOrEqual(1);
  });
});

describe("stepSimulation — formasyon uçuşu (lider-takipçi)", () => {
  it("takipçi liderin AYNI TICK'teki yeni konumuna + göreli ofsete kilitlenir (bağımsız yakınsama DEĞİL)", () => {
    const leader = makeAc({
      id: 1, moving: true,
      currentCoords: [40, 29], targetCoords: [41, 30], waypoints: [],
    });
    const follower = makeAc({
      id: 2, moving: true, formationLeaderId: 1, formationOffset: [-0.001, 0.002],
      currentCoords: [40, 29], // lider ile aynı başlangıç noktasında değil bile olsa önemli değil — konumu SADECE lider+ofsetten gelir
    });
    const { aircraftList } = stepSimulation([leader, follower], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    const newLeader = aircraftList.find(a => a.id === 1);
    const newFollower = aircraftList.find(a => a.id === 2);
    // Lider bu tick'te hareket etmiş olmalı (başlangıç noktasından farklı)
    expect(newLeader.currentCoords).not.toEqual([40, 29]);
    // Takipçi, AYNI tick içinde liderin YENİ konumu + ofset olmalı — bir tick geride değil.
    expect(newFollower.currentCoords[0]).toBeCloseTo(newLeader.currentCoords[0] - 0.001, 10);
    expect(newFollower.currentCoords[1]).toBeCloseTo(newLeader.currentCoords[1] + 0.002, 10);
    expect(newFollower.heading).toBe(newLeader.heading);
  });

  it("lider varınca (moving=false) takipçi de AYNI tick'te arrived sayılır", () => {
    const leader = makeAc({
      id: 1, moving: true, currentCoords: [40, 29], targetCoords: [40, 29], waypoints: [],
    });
    const follower = makeAc({
      id: 2, moving: true, formationLeaderId: 1, formationOffset: [0.001, 0.001],
      currentCoords: [40.001, 29.001],
    });
    const { aircraftList, arrivedIds } = stepSimulation([leader, follower], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(arrivedIds.sort()).toEqual([1, 2]);
    const newFollower = aircraftList.find(a => a.id === 2);
    expect(newFollower.moving).toBe(false);
    expect(newFollower.currentTask).toBe(IDLE_TASK);
    // Formasyon bağı BİLEREK korunur (parkta bile lidere göreli konumda kalır)
    expect(newFollower.formationLeaderId).toBe(1);
  });

  it("takipçinin bataryası eşiğin altına düşünce formasyonu kırar (formationLeaderId null olur)", () => {
    const leader = makeAc({ id: 1, moving: true, currentCoords: [40, 29], targetCoords: [41, 30] });
    const follower = makeAc({
      id: 2, moving: true, formationLeaderId: 1, formationOffset: [0, 0.001],
      battery: RTB_BATTERY_THRESHOLD - 1, currentCoords: [40, 29.001],
    });
    const onAlert = vi.fn();
    const { aircraftList } = stepSimulation([leader, follower], { speed: 10 }, { onAlert, onBlackboxSample: noop });
    const newFollower = aircraftList.find(a => a.id === 2);
    expect(newFollower.formationLeaderId).toBeNull();
    expect(newFollower.rtb).toBe(true);
    expect(newFollower.targetCoords).toEqual(computeRtbTarget(2, "ATATÜRK"));
    expect(onAlert).toHaveBeenCalledWith(expect.stringContaining("RTB:2"), expect.any(String), "warning");
  });

  it("lider listede bulunamıyorsa takipçi olduğu yerde kalır, çökmez", () => {
    const orphanFollower = makeAc({
      id: 2, moving: true, formationLeaderId: 999, formationOffset: [0, 0.001],
      currentCoords: [40, 29],
    });
    expect(() => stepSimulation([orphanFollower], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop })).not.toThrow();
    const { aircraftList } = stepSimulation([orphanFollower], { speed: 10 }, { onAlert: noop, onBlackboxSample: noop });
    expect(aircraftList[0].currentCoords).toEqual([40, 29]);
  });
});

describe("stepSimulation — performans regresyonu", () => {
  it("500 uçaklık bir filoda 100 tick makul sürede tamamlanır", () => {
    let list = Array.from({ length: 500 }, (_, i) => makeAc({
      id: i + 1, moving: true,
      currentCoords: [ATATURK_COORDS[0] + Math.random() * 0.01, ATATURK_COORDS[1] + Math.random() * 0.01],
      targetCoords: [ATATURK_COORDS[0] + Math.random() * 0.01, ATATURK_COORDS[1] + Math.random() * 0.01],
    }));
    const start = performance.now();
    for (let t = 0; t < 100; t++) {
      list = stepSimulation(list, { speed: 10 }, { onAlert: noop, onBlackboxSample: noop }).aircraftList;
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(3000); // cömert regresyon bütçesi (33ms x 100 gerçek zamanlı beklenti değil, saf hesap süresi)
  });
});
