import { describe, it, expect, vi, afterEach } from "vitest";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common, minimal } from "mavlink-mappings";
import { MavlinkStreamParser } from "./MavlinkStreamParser.js";
import { MAVLINK_MSG_ID } from "./telemetryTypes.js";

const { GlobalPositionInt, Attitude, SysStatus, BatteryStatus, WindCov } = common;
const { Heartbeat } = minimal;

// Gerçek node-mavlink serialize yolunu kullanır — bu yüzden test, bizim
// parser'ımızın kendi encode'unu DEĞİL, backend'in de kullandığı GERÇEK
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

function makeSysStatus(overrides = {}) {
  const msg = new SysStatus();
  Object.assign(msg, {
    onboardControlSensorsPresent: 0, onboardControlSensorsEnabled: 0, onboardControlSensorsHealth: 0,
    load: 0, voltageBattery: 0xffff, currentBattery: -1,
    batteryRemaining: 80, dropRateComm: 0, errorsComm: 0,
    errorsCount1: 0, errorsCount2: 0, errorsCount3: 0, errorsCount4: 0,
    ...overrides,
  });
  return msg;
}

function makeBatteryStatus(overrides = {}) {
  const msg = new BatteryStatus();
  Object.assign(msg, {
    id: 0, batteryFunction: 0, type: 0, temperature: 32767,
    voltages: Array.from({ length: 10 }, () => 0xffff), currentBattery: -1,
    currentConsumed: -1, energyConsumed: -1,
    batteryRemaining: 90,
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

describe("MavlinkStreamParser#parse — gerçek MAVLink v2 çerçeveleri çözer", () => {
  it("tek bir GLOBAL_POSITION_INT çerçevesini doğru çözer, msgid'i de taşır", () => {
    const frame = encodeMessage(makeGlobalPositionInt(), 1);
    const { messages, raw, errors } = new MavlinkStreamParser().parse(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(1);
    expect(messages[0].msgid).toBe(MAVLINK_MSG_ID.GLOBAL_POSITION_INT);
    expect(messages[0].message).toBeInstanceOf(GlobalPositionInt);
    expect(messages[0].message.lat).toBe(409769000);
    expect(messages[0].message.hdg).toBe(9000);
    expect(raw).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("ATTITUDE çerçevesini msgid'iyle birlikte çözer", () => {
    const msg = new Attitude();
    Object.assign(msg, { timeBootMs: 1000, roll: 0.1, pitch: -0.2, yaw: 1.5, rollspeed: 0, pitchspeed: 0, yawspeed: 0 });
    const frame = encodeMessage(msg, 2);
    const { messages } = new MavlinkStreamParser().parse(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(2);
    expect(messages[0].msgid).toBe(MAVLINK_MSG_ID.ATTITUDE);
    expect(messages[0].message).toBeInstanceOf(Attitude);
    expect(messages[0].message.yaw).toBeCloseTo(1.5, 5);
  });

  it("HEARTBEAT gibi tanınan ama DECODABLE'da olmayan mesajlar messages'a değil raw'a düşer, senkronizasyon bozulmaz", () => {
    const hb = new Heartbeat();
    Object.assign(hb, { type: 1, autopilot: 0, baseMode: 0, customMode: 0, systemStatus: 4, mavlinkVersion: 3 });
    const gps = makeGlobalPositionInt({ lat: 410010000 });
    const batch = concatFrames([encodeMessage(hb, 1, 0), encodeMessage(gps, 1, 1)]);

    const { messages, raw, errors } = new MavlinkStreamParser().parse(batch);
    expect(messages).toHaveLength(1); // sadece GLOBAL_POSITION_INT messages'a eklendi
    expect(messages[0].message).toBeInstanceOf(GlobalPositionInt);
    expect(messages[0].message.lat).toBe(410010000);
    expect(raw).toHaveLength(1); // HEARTBEAT sessizce ATILMADI — RawMavlinkMessage olarak döndü
    expect(raw[0].sysid).toBe(1);
    expect(raw[0].msgid).toBe(Heartbeat.MSG_ID);
    expect(raw[0].payload).toBeInstanceOf(Uint8Array);
    expect(errors).toEqual([]); // bilinen-ama-DECODABLE-dışı bir mesaj HATA değildir
  });

  it("SYS_STATUS çerçevesini (pil bilgisi) doğru çözer", () => {
    const frame = encodeMessage(makeSysStatus({ batteryRemaining: 42 }), 1);
    const { messages } = new MavlinkStreamParser().parse(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].msgid).toBe(MAVLINK_MSG_ID.SYS_STATUS);
    expect(messages[0].message.batteryRemaining).toBe(42);
  });

  it("BATTERY_STATUS çerçevesini (yakıt bilgisi) doğru çözer — dizi alanları (voltages) sorun çıkarmaz", () => {
    const frame = encodeMessage(makeBatteryStatus({ batteryRemaining: 77 }), 1);
    const { messages } = new MavlinkStreamParser().parse(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].msgid).toBe(MAVLINK_MSG_ID.BATTERY_STATUS);
    expect(messages[0].message.batteryRemaining).toBe(77);
  });

  it("WIND_COV çerçevesini (mission-seviyeli rüzgar, srcSystem=0) doğru çözer — NaN sentinel alanları sorun çıkarmaz", () => {
    const msg = new WindCov();
    Object.assign(msg, {
      timeUsec: 1000n, windX: -8.445, windY: 3.722, windZ: 0,
      varHoriz: NaN, varVert: NaN, windAlt: NaN, horizAccuracy: NaN, vertAccuracy: NaN,
    });
    const frame = encodeMessage(msg, 0);
    const { messages } = new MavlinkStreamParser().parse(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(0);
    expect(messages[0].msgid).toBe(MAVLINK_MSG_ID.WIND_COV);
    expect(messages[0].message.windX).toBeCloseTo(-8.445, 3);
    expect(messages[0].message.windY).toBeCloseTo(3.722, 3);
  });

  it("birden fazla sysid'in (UAV) çerçevelerini tek bir buffer'da sırayla doğru çözer", () => {
    const frames = [1, 2, 3].map(sysid => encodeMessage(makeGlobalPositionInt({ lat: 400000000 + sysid * 1000 }), sysid));
    const batch = concatFrames(frames);

    const { messages } = new MavlinkStreamParser().parse(batch);
    expect(messages).toHaveLength(3);
    expect(messages.map(m => m.sysid)).toEqual([1, 2, 3]);
    expect(messages[1].message.lat).toBe(400002000);
  });
});

describe("MavlinkStreamParser#parse — bozulma dayanıklılığı (resync), hiçbir zaman console.warn kullanmaz", () => {
  let warnSpy;
  afterEach(() => warnSpy?.mockRestore());

  it("bir çerçevenin payload'ında bozulan tek bir bayt SADECE o çerçeveyi düşürür, errors[]'a crc_mismatch ekler, console.warn ÇAĞRILMAZ", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frames = [1, 2, 3].map(sysid => encodeMessage(makeGlobalPositionInt(), sysid));
    const batch = concatFrames(frames);

    const frame0Size = frames[0].length;
    const corruptOffset = frame0Size + MavLinkProtocolV2.PAYLOAD_OFFSET + 2;
    batch[corruptOffset] ^= 0xff;

    const { messages, errors } = new MavlinkStreamParser().parse(batch);
    expect(messages).toHaveLength(2); // 2. çerçeve düşürüldü
    expect(messages.map(m => m.sysid)).toEqual([1, 3]);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].reason).toBe("crc_mismatch");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("STX baytına hiç benzemeyen rastgele gürültüyle başlayan bir buffer'da bile geçerli çerçeveyi bulur", () => {
    const frame = encodeMessage(makeGlobalPositionInt(), 1);
    const noise = Buffer.from([0x00, 0x11, 0x22, 0x33, 0x44]);
    const combined = Buffer.concat([noise, Buffer.from(frame)]);

    const { messages } = new MavlinkStreamParser().parse(combined);
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(1);
  });

  it("hiçbir yerde console.warn/console.error çağrılmaz", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const parser = new MavlinkStreamParser();
    parser.parse(new Uint8Array([0xfd, 0xff, 0, 0, 0, 1, 1, 250, 0, 0, 0, 0]));
    parser.parse(concatFrames([1, 2].map(sysid => encodeMessage(makeGlobalPositionInt(), sysid))));
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });
});

describe("MavlinkStreamParser#parse — leftoverBuffer (parçalı frame birleştirme)", () => {
  it("bir frame'i iki parse() çağrısına bölmek — eksik kuyruk ilk çağrıda kaybolmaz, ikinci çağrı tamamlar", () => {
    const frame = Buffer.from(encodeMessage(makeGlobalPositionInt({ lat: 411000000 }), 1));
    const splitAt = Math.floor(frame.length / 2);
    const part1 = frame.subarray(0, splitAt);
    const part2 = frame.subarray(splitAt);

    const parser = new MavlinkStreamParser();
    const first = parser.parse(part1);
    expect(first.messages).toEqual([]); // henüz tam frame yok
    expect(parser.leftoverBuffer.length).toBe(part1.length); // eksik kuyruk saklandı, ATILMADI

    const second = parser.parse(part2);
    expect(second.messages).toHaveLength(1);
    expect(second.messages[0].message.lat).toBe(411000000);
    expect(parser.leftoverBuffer.length).toBe(0); // tamamlanınca leftoverBuffer boşaldı
  });

  it("bölünmüş bir frame'den SONRA gelen tam bir frame de aynı ikinci parse() çağrısında doğru çözülür", () => {
    const frameA = Buffer.from(encodeMessage(makeGlobalPositionInt({ lat: 411000000 }), 1));
    const frameB = Buffer.from(encodeMessage(makeGlobalPositionInt({ lat: 412000000 }), 2));
    const splitAt = Math.floor(frameA.length / 2);

    const parser = new MavlinkStreamParser();
    parser.parse(frameA.subarray(0, splitAt));
    const { messages } = parser.parse(Buffer.concat([frameA.subarray(splitAt), frameB]));
    expect(messages).toHaveLength(2);
    expect(messages[0].sysid).toBe(1);
    expect(messages[1].sysid).toBe(2);
  });

  it("eksik/yarım kalan bir kuyruk çerçevesi (akış henüz tamamlanmamış) hata fırlatmaz, boş messages döner", () => {
    const frame = encodeMessage(makeGlobalPositionInt(), 1);
    const truncated = Buffer.from(frame).subarray(0, frame.length - 3);
    const parser = new MavlinkStreamParser();
    expect(() => parser.parse(truncated)).not.toThrow();
    const { messages, errors } = parser.parse(new Uint8Array(0));
    expect(messages).toEqual([]);
    expect(errors).toEqual([]); // eksik kuyruk bir HATA değildir, sadece henüz tamamlanmamıştır
  });

  it("boş bir buffer için boş sonuç döner", () => {
    const { messages, raw, errors } = new MavlinkStreamParser().parse(new Uint8Array(0));
    expect(messages).toEqual([]);
    expect(raw).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("reset() birikmiş leftoverBuffer'ı atar", () => {
    const frame = Buffer.from(encodeMessage(makeGlobalPositionInt(), 1));
    const parser = new MavlinkStreamParser();
    parser.parse(frame.subarray(0, frame.length - 3));
    expect(parser.leftoverBuffer.length).toBeGreaterThan(0);
    parser.reset();
    expect(parser.leftoverBuffer.length).toBe(0);
  });
});
