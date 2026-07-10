import { describe, it, expect, vi, afterEach } from "vitest";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common, minimal } from "mavlink-mappings";
import { decodeMavlinkBatch, mavlinkMessagesToWireRows } from "./mavlinkDecoder.js";

const { GlobalPositionInt, Attitude } = common;
const { Heartbeat } = minimal;

// Gerçek node-mavlink serialize yolunu kullanır — bu yüzden test, bizim
// decoder'ımızın kendi encode'unu DEĞİL, backend'in de kullandığı GERÇEK
// MAVLink v2 çerçeveleme/CRC'sini doğruluyor.
function makeGlobalPositionInt(overrides = {}) {
  const msg = new GlobalPositionInt();
  Object.assign(msg, {
    timeBootMs: 1000, lat: 409769000, lon: 288146000, alt: 2500000,
    relativeAlt: 2500000, vx: 500, vy: 0, vz: 0, hdg: 9000,
    ...overrides,
  });
  return msg;
}

function encodeMessage(message, sysid, seq = 0) {
  const protocol = new MavLinkProtocolV2(sysid, 1);
  return protocol.serialize(message, seq);
}

function concatFrames(frames) {
  return Buffer.concat(frames.map(f => Buffer.from(f)));
}

describe("decodeMavlinkBatch — gerçek MAVLink v2 çerçeveleri çözer", () => {
  it("tek bir GLOBAL_POSITION_INT çerçevesini doğru çözer", () => {
    const frame = encodeMessage(makeGlobalPositionInt(), 1);
    const messages = decodeMavlinkBatch(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(1);
    expect(messages[0].message).toBeInstanceOf(GlobalPositionInt);
    expect(messages[0].message.lat).toBe(409769000);
    expect(messages[0].message.hdg).toBe(9000);
  });

  it("ATTITUDE çerçevesini de tanır (Kullanılmasa da CRC/çerçeveleme başarıyla doğrulanır)", () => {
    const msg = new Attitude();
    Object.assign(msg, { timeBootMs: 1000, roll: 0.1, pitch: -0.2, yaw: 1.5, rollspeed: 0, pitchspeed: 0, yawspeed: 0 });
    const frame = encodeMessage(msg, 2);
    const messages = decodeMavlinkBatch(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(2);
    expect(messages[0].message).toBeInstanceOf(Attitude);
    expect(messages[0].message.yaw).toBeCloseTo(1.5, 5);
  });

  it("HEARTBEAT gibi tanınan ama kullanılmayan mesajlar sessizce atlanır (senkronizasyon bozulmaz)", () => {
    const hb = new Heartbeat();
    Object.assign(hb, { type: 1, autopilot: 0, baseMode: 0, customMode: 0, systemStatus: 4, mavlinkVersion: 3 });
    const gps = makeGlobalPositionInt({ lat: 410010000 });
    const batch = concatFrames([encodeMessage(hb, 1, 0), encodeMessage(gps, 1, 1)]);

    const messages = decodeMavlinkBatch(batch);
    expect(messages).toHaveLength(1); // sadece GLOBAL_POSITION_INT listeye eklendi
    expect(messages[0].message).toBeInstanceOf(GlobalPositionInt);
    expect(messages[0].message.lat).toBe(410010000);
  });

  it("birden fazla sysid'in (UAV) çerçevelerini tek bir buffer'da sırayla doğru çözer", () => {
    const frames = [1, 2, 3].map(sysid => encodeMessage(makeGlobalPositionInt({ lat: 400000000 + sysid * 1000 }), sysid));
    const batch = concatFrames(frames);

    const messages = decodeMavlinkBatch(batch);
    expect(messages).toHaveLength(3);
    expect(messages.map(m => m.sysid)).toEqual([1, 2, 3]);
    expect(messages[1].message.lat).toBe(400002000);
  });
});

describe("decodeMavlinkBatch — bozulma dayanıklılığı (resync)", () => {
  let warnSpy;
  afterEach(() => warnSpy?.mockRestore());

  it("bir çerçevenin payload'ında bozulan tek bir bayt SADECE o çerçeveyi düşürür, diğerlerini etkilemez", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frames = [1, 2, 3].map(sysid => encodeMessage(makeGlobalPositionInt(), sysid));
    const batch = concatFrames(frames);

    // 2. çerçevenin payload'ında (header'ın hemen sonrasında) tek bir baytı boz.
    const frame0Size = frames[0].length;
    const corruptOffset = frame0Size + MavLinkProtocolV2.PAYLOAD_OFFSET + 2;
    batch[corruptOffset] ^= 0xff;

    const messages = decodeMavlinkBatch(batch);
    expect(messages).toHaveLength(2); // 2. çerçeve düşürüldü
    expect(messages.map(m => m.sysid)).toEqual([1, 3]);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("STX baytına hiç benzemeyen rastgele gürültüyle başlayan bir buffer'da bile geçerli çerçeveyi bulur", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frame = encodeMessage(makeGlobalPositionInt(), 1);
    const noise = Buffer.from([0x00, 0x11, 0x22, 0x33, 0x44]);
    const combined = Buffer.concat([noise, Buffer.from(frame)]);

    const messages = decodeMavlinkBatch(combined);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(1);
  });

  it("eksik/yarım kalan bir kuyruk çerçevesi (akış henüz tamamlanmamış) atlanır, hata fırlatmaz", () => {
    const frame = encodeMessage(makeGlobalPositionInt(), 1);
    const truncated = Buffer.from(frame).subarray(0, frame.length - 3);
    expect(() => decodeMavlinkBatch(truncated)).not.toThrow();
    expect(decodeMavlinkBatch(truncated)).toEqual([]);
  });

  it("boş bir buffer için boş dizi döner", () => {
    expect(decodeMavlinkBatch(new Uint8Array(0))).toEqual([]);
  });
});

describe("mavlinkMessagesToWireRows", () => {
  it("GLOBAL_POSITION_INT mesajlarını doğru birim dönüşümüyle wire row'a çevirir", () => {
    const messages = [{
      sysid: 1,
      message: makeGlobalPositionInt({ lat: 409769000, lon: 288146000, alt: 2500000, hdg: 9000, vx: 300, vy: 400 }),
    }];
    const sysidToAircraftId = new Map([[1, 42]]);

    const rows = mavlinkMessagesToWireRows(messages, sysidToAircraftId, 7);
    expect(rows).toHaveLength(1);
    const [id, swarmId, lat, lon, alt, heading, speed] = rows[0];
    expect(id).toBe(42);
    expect(swarmId).toBe(7);
    expect(lat).toBeCloseTo(40.9769, 6);
    expect(lon).toBeCloseTo(28.8146, 6);
    expect(alt).toBeCloseTo(8202.0997375, 6); // mm MSL -> meters -> feet
    expect(heading).toBeCloseTo(90, 6);
    expect(speed).toBeCloseTo(Math.hypot(300, 400) / 100 * 3.6, 6); // cm/s -> km/h
  });

  it("sysidToAircraftId'de karşılığı olmayan sysid'ler sessizce atlanır", () => {
    const messages = [{ sysid: 99, message: makeGlobalPositionInt() }];
    const rows = mavlinkMessagesToWireRows(messages, new Map([[1, 42]]), 7);
    expect(rows).toEqual([]);
  });

  it("ATTITUDE gibi GlobalPositionInt olmayan mesajları yok sayar", () => {
    const msg = new Attitude();
    Object.assign(msg, { timeBootMs: 0, roll: 0, pitch: 0, yaw: 0, rollspeed: 0, pitchspeed: 0, yawspeed: 0 });
    const rows = mavlinkMessagesToWireRows([{ sysid: 1, message: msg }], new Map([[1, 42]]), 7);
    expect(rows).toEqual([]);
  });
});
