import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mergeFrame, STALE_TIMEOUT_MS } from "./telemetryReconciler.js";
import { TRAIL_MAX_AGE_MS, TRAIL_MAX_DISTANCE_M } from "../engine/telemetryConstants.js";

// DroneStateManager#ingest'in ürettiği DroneState şeklini taklit eden test
// yardımcısı (bkz. telemetryTypes.js#DroneState). altitude METRE cinsinden
// (DroneStateManager.js#message.alt/1000 ile aynı birim).
function makeDrone(overrides = {}) {
  return {
    aircraftId: 1, missionSwarmId: null, latitude: 40.9, longitude: 28.8,
    altitude: 2000, heading: 90, speed: 150, alarms: [], lastSeen: Date.now(),
    ...overrides,
  };
}

// telemetryReconciler.js'nin KENDİ sabitiyle AYNI değer — yeni pushlanan her
// iz noktasının 3. elemanı (altitudeMslFt) bu formülle hesaplanır (bkz. o
// dosyanın FEET_PER_METER yorumu).
const FEET_PER_METER = 3.280839895;
const ftAlt = (metres) => metres * FEET_PER_METER;

describe("mergeFrame — yeni ve mevcut uçak birleştirme", () => {
  it("daha önce görülmemiş bir id için yeni bir uçak kaydı oluşturur", () => {
    const drone = makeDrone({ aircraftId: 1 });
    const next = mergeFrame(new Map(), [drone]);
    const ac = next.get(1);
    expect(ac).toBeDefined();
    expect(ac.currentCoords).toEqual([40.9, 28.8]);
    expect(ac.altitude).toBe(2000);
    expect(ac.heading).toBe(90);
    expect(ac.speed).toBe(150);
    expect(ac.moving).toBe(true);
    // swarmId = Fleet-owned organizational grouping (bkz. aşağıdaki "swarmId
    // asla drone.missionSwarmId'den gelmez" testi) — yeni bir uçak henüz
    // hiçbir Fleet overlay'i görmediğinden nötr null'dan başlar, mission
    // dispatch'inin kendi bookkeeping id'sinden DEĞİL.
    expect(ac.swarmId).toBeNull();
  });

  it("mevcut bir uçağın origin/name/selected gibi alanlarını korur, dinamik alanları günceller", () => {
    const previous = new Map([[1, {
      id: 1, name: "SÜRÜ-001", origin: "ADANA", selected: true,
      currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    // 0.001° (~111m) — gerçekçi tek-tik hareket; TRAIL_MAX_DISTANCE_M (2km)
    // altında kalmalı, aksi halde trail penceresi bu eski noktayı ELER
    // (bu testin amacı DEĞİL — bkz. mesafe-tabanlı pencereleme testleri).
    const drone = makeDrone({ aircraftId: 1, latitude: 37.001, longitude: 35.001, altitude: 2500, heading: 45, speed: 200 });
    const next = mergeFrame(previous, [drone]);
    const ac = next.get(1);
    expect(ac.name).toBe("SÜRÜ-001");
    expect(ac.origin).toBe("ADANA");
    expect(ac.selected).toBe(true);
    expect(ac.currentCoords).toEqual([37.001, 35.001]);
    // İlk nokta [37,35] dış (reconciler-dışı) fixture'dan seed edilmiş — 2
    // elemanlı olarak kalır (seedTrailRing var olan düz diziyi OLDUĞU GİBİ
    // alır). Bu karede YENİ pushlanan nokta ise artık 3 elemanlı (bkz.
    // telemetryReconciler.js'nin trailPoint yorumu — altitudeMslFt de taşır).
    expect(ac.trail).toEqual([[37, 35], [37.001, 35.001, ftAlt(2500)]]);
  });

  it("REGRESYON: ac.swarmId hiçbir zaman drone.missionSwarmId'den gelmez — sürü grubunun sağ panelde açılıp kapanması bug'ı", () => {
    // Kök neden: missionSwarmId, bu mission DISPATCH'inin kendi bookkeeping
    // id'si (useBackendTelemetryEngine.js#MISSION_SWARM_ID_BASE tabanlı, HER
    // yeni komutta değişir) — operatörün Fleet'te kurduğu GERÇEK sürü
    // (ac.swarmId, bkz. engine/fleetReconciliation.js#applyFleetOverlay) İLE
    // AYNI ŞEY DEĞİLDİR. Eskiden mergeFrame ikisini AYNI alana yazıyordu; bu
    // uçağın Fleet'te GERÇEKTEN bir sürüsü olsun (3) ya da hiç olmasın
    // (null, "unassigned" bir uçak dispatch edildiğinde) fark etmeksizin,
    // her telemetri tick'i bu değeri fleetReconciliation'ın yazdığı GERÇEK
    // değerin üzerine EZİYORDU — aircraft fantom bir "SWARM-100047" grubuna
    // "otomatik atanmış" gibi görünüyordu.
    const previousAssigned = new Map([[1, {
      id: 1, name: "SÜRÜ-001", swarmId: 3, currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    const droneA = makeDrone({ aircraftId: 1, missionSwarmId: 100047, latitude: 37.1, longitude: 35.1 });
    const acAssigned = mergeFrame(previousAssigned, [droneA]).get(1);
    expect(acAssigned.swarmId).toBe(3); // Fleet'in GERÇEK sürüsü — mission dispatch id'siyle EZİLMEDİ

    const previousUnassigned = new Map([[2, {
      id: 2, name: "SÜRÜ-002", swarmId: null, currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    const droneB = makeDrone({ aircraftId: 2, missionSwarmId: 100048, latitude: 37.1, longitude: 35.1 });
    const acUnassigned = mergeFrame(previousUnassigned, [droneB]).get(2);
    expect(acUnassigned.swarmId).toBeNull(); // hâlâ atanmamış — fantom bir sürüye "otomatik katılmadı"
  });

  it("bu frame'de görünmeyen ama STALE_TIMEOUT_MS içinde olan bir uçağı korur", () => {
    const previous = new Map([[1, { id: 1, currentCoords: [40, 29], lastSeen: 1000 }]]);
    const next = mergeFrame(previous, [], 1000 + STALE_TIMEOUT_MS - 1);
    expect(next.has(1)).toBe(true);
  });

  it("STALE_TIMEOUT_MS aşılan bir uçağı filodan düşürür", () => {
    const previous = new Map([[1, { id: 1, currentCoords: [40, 29], lastSeen: 1000 }]]);
    const next = mergeFrame(previous, [], 1000 + STALE_TIMEOUT_MS + 1);
    expect(next.has(1)).toBe(false);
  });
});

describe("mergeFrame — yerinde mutasyon sözleşmesi (performans mimarisi)", () => {
  it("çağıranın Map'ini YENİDEN OLUŞTURMAZ — dönüş değeri AYNI referanstır", () => {
    const state = new Map();
    const result = mergeFrame(state, [makeDrone({ aircraftId: 1 })]);
    expect(result).toBe(state); // farklı bir Map DEĞİL, aynı referans
  });

  it("mevcut bir uçağın nesne REFERANSINI bozmaz (spread ile yeni nesne kurulmaz)", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1 })]);
    const acBefore = state.get(1);
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.91, longitude: 28.81, altitude: 2010, heading: 91, speed: 151 })]);
    const acAfter = state.get(1);
    expect(acAfter).toBe(acBefore); // AYNI nesne, yerinde güncellenmiş
    expect(acAfter.currentCoords).toEqual([40.91, 28.81]); // ama alanlar güncel
  });

  it("iz artık sabit bir NOKTA SAYISI değil, YAŞ ile sınırlanır — eski noktalar zaman geçince düşer", () => {
    const state = new Map();
    let now = 1_000_000;
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.0 })], now);
    now += 1000;
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.0001 })], now); // ~11m — mesafe sınırına takılmaz
    expect(state.get(1).trail.length).toBe(2);

    // TRAIL_MAX_AGE_MS'i geçecek kadar ileri sar — ilk nokta artık pencere
    // dışında kalmalı, sadece en yeni nokta görünür kalmalı.
    now += TRAIL_MAX_AGE_MS + 1000;
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.0002 })], now);
    const ac = state.get(1);
    expect(ac.trail.length).toBe(1);
    expect(ac.trail[0][0]).toBeCloseTo(40.0002, 10);
  });

  it("iz, BİRİKMİŞ gerçek mesafe TRAIL_MAX_DISTANCE_M'yi aşınca da eski uçtan kısalır (yaş dolmasa bile)", () => {
    const state = new Map();
    const now = 2_000_000; // tüm çağrılar AYNI an — sadece mesafe sınırını test eder, yaş sınırını değil
    // 0.001° ≈ 111m/adım — TRAIL_MAX_DISTANCE_M'yi (2000m) aşmak için yeterli
    // adım sayısı, ama her adım kendi başına küçük (TRAIL_RESET_JUMP_METERS'in
    // ALTINDA, ring'i sıfırlamaz).
    const steps = Math.ceil(TRAIL_MAX_DISTANCE_M / 111) + 5;
    for (let i = 0; i <= steps; i++) {
      mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40 + i * 0.001 })], now);
    }
    const ac = state.get(1);
    // Pencere büyümeye devam ETMEMELİ — en eski noktalar mesafe sınırı
    // aşıldığı için düşürülmüş olmalı, ring'in fiziksel kapasitesi kadar değil.
    expect(ac.trail.length).toBeLessThan(steps + 1);
    expect(ac.trail.length).toBeGreaterThan(1);
    // Son nokta hâlâ en YENİ eklenen olmalı (kronolojik sıra korunuyor).
    expect(ac.trail[ac.trail.length - 1][0]).toBeCloseTo(40 + steps * 0.001, 10);
  });

  it("useThrottledSnapshot'ın shallow-copy'si (render'a giden anlık görüntü) canlı mutasyondan yalıtılır", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40 })]);
    const live = state.get(1);

    // useThrottledSnapshot#mergeSelected'in yaptığının AYNISI — shallow copy.
    const snapshot = { ...live, selected: false };
    const snapshotTrailAtCaptureTime = snapshot.trail;
    expect(snapshotTrailAtCaptureTime).toEqual([[40, 28.8, ftAlt(2000)]]);

    // Canlı nesne birkaç tick daha ilerlesin (yeni konumlar iz'e eklensin) —
    // AYNI uçuşun devamı gibi görünecek kadar KÜÇÜK (TRAIL_RESET_JUMP_METERS
    // altı) adımlarla, aksi halde bu ardışık güncellemelerin kendisi bir
    // "farklı uçuş" sıçraması sayılıp ring'i sıfırlardı (bkz. o testin kendisi).
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.001 })]);
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.002 })]);

    // snapshot ANINDA alınmış düz bir dizi — canlı ring'in sonraki push'larından ETKİLENMEMELİ.
    expect(snapshot.trail).toEqual([[40, 28.8, ftAlt(2000)]]);
    expect(snapshot.trail).toBe(snapshotTrailAtCaptureTime); // aynı referans, mutasyona uğramamış
    // Canlı nesnenin KENDİSİ ise güncel iki yeni noktayı da içermeli.
    expect(live.trail).toEqual([
      [40, 28.8, ftAlt(2000)], [40.001, 28.8, ftAlt(2000)], [40.002, 28.8, ftAlt(2000)],
    ]);
  });

  it("_trailRing iç alanı enumerable değildir — shallow-copy'ye (spread) sızmaz", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1 })]);
    const snapshot = { ...state.get(1) };
    expect(Object.keys(snapshot)).not.toContain("_trailRing");
  });

  it("REGRESYON: aynı aircraft id çok uzak bir noktadan yeniden dispatch edilince eski ize sahte bir sıçrama çizgisi eklemez", () => {
    // Kök neden: bu aircraft id daha önce (uzakta) uçmuş, mission bitmiş,
    // sonra AYNI id (aynı fleet aircraft) staging/idle konumundan TAMAMEN
    // farklı bir mission'la yeniden dispatch edilmiş — canlı bir yeniden-
    // yönlendirmede böyle bir sıçrama HİÇ olmaz (yeni mission'ın "start"ı
    // zaten aracın o anki gerçek konumudur), sadece "eski uçuş bitti, id
    // yeniden kullanıldı" durumunda olur. Eski ring bu yeni konuma sessizce
    // uzatılırsa, haritada gerçekte hiç uçulmamış tek bir düz "iz" çizgisi
    // görünür (kullanıcının bildirdiği "izler haritaya bağlı değil/kopuk"
    // sorunu) — bu test ring'in bunun yerine SIFIRLANDIĞINI doğrular.
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.9, longitude: 28.8 })]);
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.901, longitude: 28.801 })]);
    expect(state.get(1).trail.length).toBe(2);

    // Aynı id, çok uzak (>3km) bir noktadan yeni bir "uçuş" — sıçramanın
    // KENDİSİ trail'e eski konumla birlikte GİRMEMELİ, ring sıfırlanmalı.
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 41.5, longitude: 29.5 })]);
    const ac = state.get(1);
    expect(ac.trail.length).toBe(1);
    expect(ac.trail[0]).toEqual([41.5, 29.5, ftAlt(2000)]);

    // Sıfırlamadan SONRA normal, yakın-mesafeli güncellemeler yine birikir.
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 41.501, longitude: 29.501 })]);
    expect(ac.trail.length).toBe(2);
  });

  it("REGRESYON: yeni pushlanan iz noktaları uçağın GERÇEK irtifasını (feet'e çevrilmiş) taşır, zemin yüksekliğine düşmez", () => {
    // Kök neden: trail noktaları eskiden çıplak [lat, lon] olarak pushlanıyordu
    // — AircraftLayer.jsx#trailPositions() üçüncü elemanı (point[2])
    // altitudeMslFt olarak okur ve o YOKSA zemin/terrain yüksekliğine düşer
    // (aircraftDisplayHeight() sadece HİÇ irtifa alanı yokken null döner, bir
    // zemin yüksekliği sayısı null DEĞİLDİR) — her iz noktası uçağın kendisi
    // gerçek irtifada uçarken zeminde render ediliyordu ("iz uçak gövdesine
    // bağlı değil" şikayeti, özellikle eğik kamerada belirgin). drone.altitude
    // burada METRE cinsinden (DroneStateManager.js'in birimi) — feet'e
    // çevrilmiş hali üçüncü eleman olarak beklenir.
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, altitude: 1500 })]);
    const ac = state.get(1);
    expect(ac.trail[0][2]).toBeCloseTo(ftAlt(1500), 6);

    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.901, altitude: 1800 })]);
    expect(ac.trail[1][2]).toBeCloseTo(ftAlt(1800), 6);
    // Daha ÖNCE pushlanmış noktanın irtifası, uçağın SONRAKİ irtifa
    // değişikliğinden ETKİLENMEMELİ — her nokta KENDİ push anındaki gerçek
    // irtifayı taşımalı, "şu anki irtifayı tüm geçmişe uygula" değil.
    expect(ac.trail[0][2]).toBeCloseTo(ftAlt(1500), 6);
  });

  it("küçük/normal mesafeli ardışık güncellemeler ring'i sıfırlamaz", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.9, longitude: 28.8 })]);
    for (let i = 1; i <= 5; i++) {
      mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.9 + i * 0.0005, longitude: 28.8 })]);
    }
    expect(state.get(1).trail.length).toBe(6);
  });

  it("reconciler DIŞINDA elle kurulmuş bir kayıt (düz trail dizili, ring'siz) sorunsuz devam eder", () => {
    // Bu, mevcut "mevcut bir uçağın origin/name/selected..." testindeki AYNI
    // fixture şeklini kullanır — mergeFrame'in reconciler-dışı nesnelere karşı
    // dayanıklılığını (ring'i sıfırdan tohumlamasını) AÇIKÇA doğrular.
    const state = new Map([[1, {
      id: 1, name: "SÜRÜ-001", origin: "ADANA", selected: true,
      currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    mergeFrame(state, [makeDrone({ aircraftId: 1, missionSwarmId: 5, latitude: 37.001, longitude: 35.001, altitude: 2500, heading: 45, speed: 200 })]);
    const ac = state.get(1);
    expect(ac.trail).toEqual([[37, 35], [37.001, 35.001, ftAlt(2500)]]);
    // Ring artık kurulu olduğundan bir SONRAKİ çağrı da doğru çalışmalı —
    // yine küçük bir adımla (bkz. TRAIL_RESET_JUMP_METERS testinin kendisi
    // büyük bir sıçramada ne olması gerektiğini ayrıca doğruluyor).
    mergeFrame(state, [makeDrone({ aircraftId: 1, missionSwarmId: 5, latitude: 37.002, longitude: 35.002, altitude: 2500, heading: 45, speed: 200 })]);
    expect(ac.trail).toEqual([[37, 35], [37.001, 35.001, ftAlt(2500)], [37.002, 35.002, ftAlt(2500)]]);
  });
});

describe("mergeFrame — geçersiz kayıt doğrulaması (veri kontrolleri)", () => {
  let warnSpy;
  beforeEach(() => { warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => { warnSpy.mockRestore(); });

  it("NaN koordinatlı bir kaydı atlar ve uyarır, diğerlerini etkilemez", () => {
    const badDrone = makeDrone({ aircraftId: 1, latitude: NaN });
    const goodDrone = makeDrone({ aircraftId: 2 });
    const next = mergeFrame(new Map(), [badDrone, goodDrone]);
    expect(next.has(1)).toBe(false);
    expect(next.has(2)).toBe(true);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("eksik alanlı (altitude/heading/speed tanımsız) bir kaydı atlar", () => {
    const drone = { aircraftId: 1, missionSwarmId: null, latitude: 40.9, longitude: 28.8, alarms: [], lastSeen: Date.now() };
    const next = mergeFrame(new Map(), [drone]);
    expect(next.size).toBe(0);
  });

  it("aircraftId'si null/undefined olan bir kaydı atlar", () => {
    const drone = makeDrone({ aircraftId: null });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.size).toBe(0);
  });

  it("string tipinde sayısal alan içeren bir kaydı atlar (tip doğrulaması)", () => {
    const drone = makeDrone({ aircraftId: 1, latitude: "40.9" });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.size).toBe(0);
  });

  it("missionSwarmId=null olması geçerli bir kaydı reddetmez (nötr sürü)", () => {
    const drone = makeDrone({ aircraftId: 1, missionSwarmId: null });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.has(1)).toBe(true);
  });
});

describe("mergeFrame — fuel/battery (DroneStateManager'ın SYS_STATUS/BATTERY_STATUS'tan doldurduğu alanlar)", () => {
  it("fuel/battery alanları verilmişse yeni kayıtta GERÇEK değerler kullanılır (placeholder DEĞİL)", () => {
    const drone = makeDrone({ aircraftId: 1, fuel: 42, battery: 37 });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.get(1).fuel).toBe(42);
    expect(next.get(1).battery).toBe(37);
  });

  it("fuel/battery alanları YOKSA (henüz hiç SYS_STATUS/BATTERY_STATUS gelmediyse) placeholder'a (%100) düşer", () => {
    const drone = makeDrone({ aircraftId: 1 });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.get(1).fuel).toBe(100);
    expect(next.get(1).battery).toBe(100);
  });

  it("mevcut bir uçağın fuel/battery'si SONRAKİ karelerde günceli yansıtır", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, fuel: 90, battery: 80 })]);
    expect(state.get(1).fuel).toBe(90);
    expect(state.get(1).battery).toBe(80);
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.91, longitude: 28.81, fuel: 89, battery: 79 })]);
    expect(state.get(1).fuel).toBe(89);
    expect(state.get(1).battery).toBe(79);
  });

  it("fuel/battery alanları bu karede YOKSA mevcut uçağın son bilinen değerleri KORUNUR (üzerine yazılmaz)", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, fuel: 60, battery: 55 })]);
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.91, longitude: 28.81 })]); // fuel/battery yok
    expect(state.get(1).fuel).toBe(60);
    expect(state.get(1).battery).toBe(55);
  });

  it("yeni bir uçak kaydında riskScore/riskLevel/batteryMinutesRemaining/fuelRangeKm 'henüz gelmedi' placeholder'ıyla kurulur", () => {
    // Bu alanlar mergeFrame'in DEĞİL, ayrı bir REST anketinin (bkz.
    // useHybridEngine.js#fetchMissionTelemetryExtra) sorumluluğunda —
    // mergeFrame sadece ilk render'ın çökmemesi için nötr bir başlangıç kurar.
    const drone = makeDrone({ aircraftId: 1 });
    const next = mergeFrame(new Map(), [drone]);
    const ac = next.get(1);
    expect(ac.riskScore).toBe(0);
    expect(ac.riskLevel).toBe("NONE");
    expect(ac.batteryMinutesRemaining).toBe(0);
    expect(ac.fuelRangeKm).toBe(0);
  });
});

describe("mergeFrame — roll/pitch (ATTITUDE, YENİ — eskiden hep placeholder 0'dı)", () => {
  it("roll/pitch verilmişse yeni kayıtta GERÇEK değerler kullanılır", () => {
    const drone = makeDrone({ aircraftId: 1, roll: 12.5, pitch: -3.2 });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.get(1).roll).toBeCloseTo(12.5);
    expect(next.get(1).pitch).toBeCloseTo(-3.2);
  });

  it("roll/pitch hiç gelmediyse (ATTITUDE henüz alınmadıysa) 0 placeholder'ına düşer", () => {
    const drone = makeDrone({ aircraftId: 1 });
    const next = mergeFrame(new Map(), [drone]);
    expect(next.get(1).roll).toBe(0);
    expect(next.get(1).pitch).toBe(0);
  });

  it("mevcut bir uçakta roll/pitch bu karede YOKSA son bilinen değer korunur", () => {
    const state = new Map();
    mergeFrame(state, [makeDrone({ aircraftId: 1, roll: 5, pitch: 6 })]);
    mergeFrame(state, [makeDrone({ aircraftId: 1, latitude: 40.91 })]); // roll/pitch yok
    expect(state.get(1).roll).toBe(5);
    expect(state.get(1).pitch).toBe(6);
  });
});
