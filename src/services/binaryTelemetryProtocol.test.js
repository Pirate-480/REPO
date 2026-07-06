import { describe, it, expect, vi, afterEach } from "vitest";
import {
  encodeUavTelemetryFrame, encodeTelemetryBatch, decodeTelemetryBatch,
  STX, UAV_TELEMETRY_FRAME_SIZE,
} from "./binaryTelemetryProtocol.js";

function makeRecord(overrides = {}) {
  return { id: 1, swarmId: 3, lat: 40.9769, lon: 28.8146, alt: 2500, heading: 90, speed: 180, ...overrides };
}

describe("encodeUavTelemetryFrame / decodeTelemetryBatch — round-trip", () => {
  it("tek bir çerçeveyi kodlayıp doğru şekilde çözer", () => {
    const record = makeRecord();
    const frame = encodeUavTelemetryFrame(record, 0);
    expect(frame).toHaveLength(UAV_TELEMETRY_FRAME_SIZE);
    expect(frame[0]).toBe(STX);

    const [row] = decodeTelemetryBatch(frame);
    expect(row[0]).toBe(record.id);
    expect(row[1]).toBe(record.swarmId);
    expect(row[2]).toBeCloseTo(record.lat, 4); // float32 hassasiyeti — ~5 ondalık basamak garantili
    expect(row[3]).toBeCloseTo(record.lon, 4);
    expect(row[4]).toBeCloseTo(record.alt, 1);
    expect(row[5]).toBeCloseTo(record.heading, 2);
    expect(row[6]).toBeCloseTo(record.speed, 2);
  });

  it("swarmId=null'ı sentinel üzerinden doğru round-trip yapar", () => {
    const frame = encodeUavTelemetryFrame(makeRecord({ swarmId: null }), 0);
    const [row] = decodeTelemetryBatch(frame);
    expect(row[1]).toBeNull();
  });

  it("negatif (örn. batı boylamı) koordinatları doğru kodlar/çözer", () => {
    const frame = encodeUavTelemetryFrame(makeRecord({ lat: -33.45, lon: -70.66 }), 0);
    const [row] = decodeTelemetryBatch(frame);
    expect(row[2]).toBeCloseTo(-33.45, 3);
    expect(row[3]).toBeCloseTo(-70.66, 3);
  });
});

describe("encodeTelemetryBatch / decodeTelemetryBatch — çoklu çerçeve", () => {
  it("N uçaklık bir partiyi tek bir buffer'da kodlayıp hepsini sırayla çözer", () => {
    const records = Array.from({ length: 50 }, (_, i) => makeRecord({ id: i + 1, swarmId: (i % 5) + 1, lat: 40 + i * 0.001 }));
    const batch = encodeTelemetryBatch(records, 0);
    expect(batch).toHaveLength(records.length * UAV_TELEMETRY_FRAME_SIZE);

    const rows = decodeTelemetryBatch(batch);
    expect(rows).toHaveLength(records.length);
    rows.forEach((row, i) => {
      expect(row[0]).toBe(records[i].id);
      expect(row[1]).toBe(records[i].swarmId);
      expect(row[2]).toBeCloseTo(records[i].lat, 4);
    });
  });

  it("seq bayt sınırını (0-255) doğru şekilde sarar", () => {
    const records = [makeRecord({ id: 1 }), makeRecord({ id: 2 })];
    const batch = encodeTelemetryBatch(records, 254); // 254, 255 -> sonraki 256 & 0xff = 0
    expect(batch[2]).toBe(254); // 1. çerçevenin SEQ baytı
    expect(batch[UAV_TELEMETRY_FRAME_SIZE + 2]).toBe(255); // 2. çerçevenin SEQ baytı
  });
});

describe("decodeTelemetryBatch — bozulma dayanıklılığı (resync)", () => {
  let warnSpy;
  afterEach(() => warnSpy?.mockRestore());

  it("bir çerçevenin payload'ında bozulan tek bir bayt SADECE o çerçeveyi düşürür, diğerlerini etkilemez", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const records = [makeRecord({ id: 1 }), makeRecord({ id: 2 }), makeRecord({ id: 3 })];
    const batch = encodeTelemetryBatch(records, 0);

    // 2. çerçevenin payload'ında (id alanının hemen sonrasında) tek bir baytı boz.
    const corruptOffset = UAV_TELEMETRY_FRAME_SIZE + 10;
    batch[corruptOffset] ^= 0xff;

    const rows = decodeTelemetryBatch(batch);
    expect(rows).toHaveLength(2); // 2. çerçeve düşürüldü
    expect(rows.map(r => r[0])).toEqual([1, 3]); // 1. ve 3. çerçeveler sağlam kaldı
    expect(warnSpy).toHaveBeenCalled();
  });

  it("STX baytına hiç benzemeyen rastgele gürültüyle başlayan bir buffer'da bile geçerli çerçeveleri bulur", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const record = makeRecord();
    const frame = encodeUavTelemetryFrame(record, 0);
    const noise = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44]);
    const combined = new Uint8Array(noise.length + frame.length);
    combined.set(noise, 0);
    combined.set(frame, noise.length);

    const rows = decodeTelemetryBatch(combined);
    expect(rows).toHaveLength(1);
    expect(rows[0][0]).toBe(record.id);
  });

  it("eksik/yarım kalan bir kuyruk çerçevesi (akış henüz tamamlanmamış) atlanır, hata fırlatmaz", () => {
    const record = makeRecord();
    const frame = encodeUavTelemetryFrame(record, 0);
    const truncated = frame.slice(0, frame.length - 5); // son 5 baytı (CRC + son alan) eksik
    expect(() => decodeTelemetryBatch(truncated)).not.toThrow();
    expect(decodeTelemetryBatch(truncated)).toEqual([]);
  });

  it("boş bir buffer için boş dizi döner", () => {
    expect(decodeTelemetryBatch(new Uint8Array(0))).toEqual([]);
  });
});
