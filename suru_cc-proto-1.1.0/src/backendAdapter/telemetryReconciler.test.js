import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mergeFrame, STALE_TIMEOUT_MS } from "./telemetryReconciler.js";
import { TRAIL_MAX } from "../engine/telemetryConstants.js";

describe("mergeFrame — yeni ve mevcut uçak birleştirme", () => {
  it("daha önce görülmemiş bir id için yeni bir uçak kaydı oluşturur", () => {
    const row = [1, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    const ac = next.get(1);
    expect(ac).toBeDefined();
    expect(ac.currentCoords).toEqual([40.9, 28.8]);
    expect(ac.altitude).toBe(2000);
    expect(ac.heading).toBe(90);
    expect(ac.speed).toBe(150);
    expect(ac.moving).toBe(true);
  });

  it("mevcut bir uçağın origin/name/selected gibi alanlarını korur, dinamik alanları günceller", () => {
    const previous = new Map([[1, {
      id: 1, name: "SÜRÜ-001", origin: "ADANA", selected: true,
      currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    const row = [1, 5, 37.1, 35.1, 2500, 45, 200];
    const next = mergeFrame(previous, [row], new Map());
    const ac = next.get(1);
    expect(ac.name).toBe("SÜRÜ-001");
    expect(ac.origin).toBe("ADANA");
    expect(ac.selected).toBe(true);
    expect(ac.swarmId).toBe(5);
    expect(ac.currentCoords).toEqual([37.1, 35.1]);
    expect(ac.trail).toEqual([[37, 35], [37.1, 35.1]]);
  });

  it("bu frame'de görünmeyen ama STALE_TIMEOUT_MS içinde olan bir uçağı korur", () => {
    const previous = new Map([[1, { id: 1, currentCoords: [40, 29] }]]);
    const lastSeenAt = new Map([[1, 1000]]);
    const next = mergeFrame(previous, [], lastSeenAt, 1000 + STALE_TIMEOUT_MS - 1);
    expect(next.has(1)).toBe(true);
  });

  it("STALE_TIMEOUT_MS aşılan bir uçağı filodan düşürür", () => {
    const previous = new Map([[1, { id: 1, currentCoords: [40, 29] }]]);
    const lastSeenAt = new Map([[1, 1000]]);
    const next = mergeFrame(previous, [], lastSeenAt, 1000 + STALE_TIMEOUT_MS + 1);
    expect(next.has(1)).toBe(false);
    expect(lastSeenAt.has(1)).toBe(false);
  });
});

describe("mergeFrame — yerinde mutasyon sözleşmesi (performans mimarisi)", () => {
  it("çağıranın Map'ini YENİDEN OLUŞTURMAZ — dönüş değeri AYNI referanstır", () => {
    const state = new Map();
    const result = mergeFrame(state, [[1, null, 40.9, 28.8, 2000, 90, 150]], new Map());
    expect(result).toBe(state); // farklı bir Map DEĞİL, aynı referans
  });

  it("mevcut bir uçağın nesne REFERANSINI bozmaz (spread ile yeni nesne kurulmaz)", () => {
    const state = new Map();
    mergeFrame(state, [[1, null, 40.9, 28.8, 2000, 90, 150]], new Map());
    const acBefore = state.get(1);
    mergeFrame(state, [[1, null, 40.91, 28.81, 2010, 91, 151]], new Map());
    const acAfter = state.get(1);
    expect(acAfter).toBe(acBefore); // AYNI nesne, yerinde güncellenmiş
    expect(acAfter.currentCoords).toEqual([40.91, 28.81]); // ama alanlar güncel
  });

  it("iz halka tamponu TRAIL_MAX'ı aştığında en eski noktaları düşürüp kronolojik sırayı korur", () => {
    const state = new Map();
    // TRAIL_MAX+5 kez art arda güncelle — her seferinde farklı bir enlem.
    for (let i = 0; i < TRAIL_MAX + 5; i++) {
      mergeFrame(state, [[1, null, 40 + i * 0.001, 28.8, 2000, 90, 150]], new Map());
    }
    const ac = state.get(1);
    expect(ac.trail.length).toBe(TRAIL_MAX); // sabit boyutta kalır, sınırsız büyümez
    // En eski 5 nokta düşürülmüş olmalı — kalan ilk nokta i=5'in enlemine karşılık gelmeli.
    expect(ac.trail[0][0]).toBeCloseTo(40 + 5 * 0.001, 10);
    // Son nokta en YENİ eklenen olmalı (kronolojik sıra korunuyor).
    expect(ac.trail[ac.trail.length - 1][0]).toBeCloseTo(40 + (TRAIL_MAX + 4) * 0.001, 10);
  });

  it("useThrottledSnapshot'ın shallow-copy'si (render'a giden anlık görüntü) canlı mutasyondan yalıtılır", () => {
    const state = new Map();
    mergeFrame(state, [[1, null, 40, 28.8, 2000, 90, 150]], new Map());
    const live = state.get(1);

    // useThrottledSnapshot#mergeSelected'in yaptığının AYNISI — shallow copy.
    const snapshot = { ...live, selected: false };
    const snapshotTrailAtCaptureTime = snapshot.trail;
    expect(snapshotTrailAtCaptureTime).toEqual([[40, 28.8]]);

    // Canlı nesne birkaç tick daha ilerlesin (yeni konumlar iz'e eklensin).
    mergeFrame(state, [[1, null, 41, 28.8, 2000, 90, 150]], new Map());
    mergeFrame(state, [[1, null, 42, 28.8, 2000, 90, 150]], new Map());

    // snapshot ANINDA alınmış düz bir dizi — canlı ring'in sonraki push'larından ETKİLENMEMELİ.
    expect(snapshot.trail).toEqual([[40, 28.8]]);
    expect(snapshot.trail).toBe(snapshotTrailAtCaptureTime); // aynı referans, mutasyona uğramamış
    // Canlı nesnenin KENDİSİ ise güncel iki yeni noktayı da içermeli.
    expect(live.trail).toEqual([[40, 28.8], [41, 28.8], [42, 28.8]]);
  });

  it("_trailRing iç alanı enumerable değildir — shallow-copy'ye (spread) sızmaz", () => {
    const state = new Map();
    mergeFrame(state, [[1, null, 40, 28.8, 2000, 90, 150]], new Map());
    const snapshot = { ...state.get(1) };
    expect(Object.keys(snapshot)).not.toContain("_trailRing");
  });

  it("reconciler DIŞINDA elle kurulmuş bir kayıt (düz trail dizili, ring'siz) sorunsuz devam eder", () => {
    // Bu, mevcut "mevcut bir uçağın origin/name/selected..." testindeki AYNI
    // fixture şeklini kullanır — mergeFrame'in reconciler-dışı nesnelere karşı
    // dayanıklılığını (ring'i sıfırdan tohumlamasını) AÇIKÇA doğrular.
    const state = new Map([[1, {
      id: 1, name: "SÜRÜ-001", origin: "ADANA", selected: true,
      currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    mergeFrame(state, [[1, 5, 37.1, 35.1, 2500, 45, 200]], new Map());
    const ac = state.get(1);
    expect(ac.trail).toEqual([[37, 35], [37.1, 35.1]]);
    // Ring artık kurulu olduğundan bir SONRAKİ çağrı da doğru çalışmalı.
    mergeFrame(state, [[1, 5, 37.2, 35.2, 2500, 45, 200]], new Map());
    expect(ac.trail).toEqual([[37, 35], [37.1, 35.1], [37.2, 35.2]]);
  });
});

describe("mergeFrame — geçersiz satır doğrulaması (veri kontrolleri)", () => {
  let warnSpy;
  beforeEach(() => { warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => { warnSpy.mockRestore(); });

  it("NaN koordinatlı bir satırı atlar ve uyarır, diğer satırları etkilemez", () => {
    const badRow = [1, null, NaN, 28.8, 2000, 90, 150];
    const goodRow = [2, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [badRow, goodRow], new Map());
    expect(next.has(1)).toBe(false);
    expect(next.has(2)).toBe(true);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("eksik alanlı (7'den kısa) bir satırı atlar", () => {
    const shortRow = [1, null, 40.9, 28.8];
    const next = mergeFrame(new Map(), [shortRow], new Map());
    expect(next.size).toBe(0);
  });

  it("id'si null/undefined olan bir satırı atlar", () => {
    const row = [null, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.size).toBe(0);
  });

  it("string tipinde sayısal alan içeren bir satırı atlar (tip doğrulaması)", () => {
    const row = [1, null, "40.9", 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.size).toBe(0);
  });

  it("swarmId=null olması geçerli bir satırı reddetmez (nötr sürü)", () => {
    const row = [1, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.has(1)).toBe(true);
  });
});

describe("mergeFrame — fuel/battery (8./9. alan, main.py#encode_swarm_mavlink_batch'in BATTERY_STATUS/SYS_STATUS'undan)", () => {
  it("fuel/battery alanları verilmişse yeni kayıtta GERÇEK değerler kullanılır (placeholder DEĞİL)", () => {
    const row = [1, null, 40.9, 28.8, 2000, 90, 150, 42, 37];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.get(1).fuel).toBe(42);
    expect(next.get(1).battery).toBe(37);
  });

  it("fuel/battery alanları YOKSA (eski/v1 wire satırı) placeholder'a (%100) düşer", () => {
    const row = [1, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.get(1).fuel).toBe(100);
    expect(next.get(1).battery).toBe(100);
  });

  it("mevcut bir uçağın fuel/battery'si SONRAKİ karelerde günceli yansıtır", () => {
    const state = new Map();
    mergeFrame(state, [[1, null, 40.9, 28.8, 2000, 90, 150, 90, 80]], new Map());
    expect(state.get(1).fuel).toBe(90);
    expect(state.get(1).battery).toBe(80);
    mergeFrame(state, [[1, null, 40.91, 28.81, 2000, 90, 150, 89, 79]], new Map());
    expect(state.get(1).fuel).toBe(89);
    expect(state.get(1).battery).toBe(79);
  });

  it("fuel/battery alanları bu karede YOKSA mevcut uçağın son bilinen değerleri KORUNUR (üzerine yazılmaz)", () => {
    const state = new Map();
    mergeFrame(state, [[1, null, 40.9, 28.8, 2000, 90, 150, 60, 55]], new Map());
    mergeFrame(state, [[1, null, 40.91, 28.81, 2000, 90, 150]], new Map()); // fuel/battery yok
    expect(state.get(1).fuel).toBe(60);
    expect(state.get(1).battery).toBe(55);
  });

  it("yeni bir uçak kaydında riskScore/riskLevel/batteryMinutesRemaining/fuelRangeKm 'henüz gelmedi' placeholder'ıyla kurulur", () => {
    // Bu alanlar mergeFrame'in DEĞİL, ayrı bir REST anketinin (bkz.
    // useHybridEngine.js#fetchMissionTelemetryExtra) sorumluluğunda —
    // mergeFrame sadece ilk render'ın çökmemesi için nötr bir başlangıç kurar.
    const row = [1, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    const ac = next.get(1);
    expect(ac.riskScore).toBe(0);
    expect(ac.riskLevel).toBe("NONE");
    expect(ac.batteryMinutesRemaining).toBe(0);
    expect(ac.fuelRangeKm).toBe(0);
  });
});
