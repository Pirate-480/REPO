// backendAdapter/mavlinkDecoder.js
// Backend'in /ws/telemetry/{mission_id} uç noktası artık GERÇEK MAVLink v2
// çerçeveleri gönderiyor (bkz. simülasyon-backend/main.py) — bu modül o ham
// baytları çözer.
//
// NEDEN node-mavlink DEĞİL, sadece mavlink-mappings (ve ONUN DA barrel'ı
// DEĞİL, alt yollardan): `node-mavlink` paketinin üst seviye sınıfları
// (MavLinkPacketSplitter, MavEsp8266 vb.) modül YÜKLENİR YÜKLENMEZ
// `stream.Transform`/`events.EventEmitter`'ı EXTENDS ediyor — Vite'ın dev-mode
// bağımlılık ön-derleyicisi Node yerleşik modüllerini gerçek polyfill'lemez,
// sadece boş bir stub'la "externalize" eder; bu yüzden `class X extends
// undefined` tarayıcıda uygulamayı DAHA YÜKLENİRKEN çökertiyordu (canlı
// testte doğrulandı: "events_1.EventEmitter is not a constructor"). Aynı
// nedenle `mavlink-mappings`'in KENDİ barrel'ı (`import ... from
// "mavlink-mappings"`) da kullanılmıyor — o da `mavlink-mappings-gen`'in
// TAMAMINI (xml2js'e bağımlı, sadece BUILD-TIME kod üretici bir CLI aracı)
// re-export ediyor. Bunun yerine `common`/`MSG_ID_MAGIC_NUMBER` DOĞRUDAN
// mavlink-mappings'in kendi (Node yerleşik modülüne bağımlı OLMAYAN,
// doğrulanmış) alt dosyalarından import ediliyor.
//
// x25crc İSE mavlink-mappings'te YOK — sadece onun (package.json'da
// DEKLARE EDİLMEMİŞ, transitive) `mavlink-mappings-gen` bağımlılığında var;
// oraya derinlemesine import etmek kırılgan olurdu. Bunun yerine, MAVLink
// spesifikasyonunun standart CRC-16/MCRF4XX (X.25) algoritması BURADA
// doğrudan uygulanıyor — standart CRC-16/MCRF4XX (crcAccumulate/computeCrc)
// aşağıdaki digest() ile birebir aynı matematik. mavlink-mappings-gen'in
// x25crc'siyle bit-bit aynı sonucu ürettiği canlı bir round-trip testiyle
// doğrulandı.
//
// Çerçeveleme (STX/LEN/SEQ/SYSID/COMPID/MSGID/CRC alan düzeni) MAVLink v2
// spesifikasyonunun kendisi — burada "çakma" bir şey İCAT EDİLMİYOR. Alan-tipi
// deserializasyonu (uint32_t, int32_t, float, ... → DataView.getXxx eşlemesi)
// node-mavlink'in KENDİ serialization.js'indeki AYNI eşlemenin tarayıcı-
// güvenli DataView karşılığı — gerçek mesaj sözlüğü (mavlink-mappings) ve
// gerçek CRC algoritması ÜZERİNE yazılıyor.
//
// Senkronizasyon/dayanıklılık deseni: STX (0xFD) aranır, CRC tutmazsa
// çerçevenin TAMAMI değil sadece 1 bayt atlanıp yeniden senkronize olunur —
// tek bozuk bir çerçeve, akıştaki diğer geçerli çerçeveleri kaybettirmez.

import { MSG_ID_MAGIC_NUMBER } from "mavlink-mappings/dist/lib/magic-numbers.js";
import * as common from "mavlink-mappings/dist/lib/common.js";

const { GlobalPositionInt, Attitude, SysStatus, BatteryStatus } = common;

// MAVLink'in standart CRC-16/MCRF4XX (X.25) algoritması — mavlink-mappings-gen'in
// x25crc'siyle (dolayısıyla node-mavlink/pymavlink'in ürettiği GERÇEK CRC'yle)
// bit-bit aynı sonucu verdiği doğrulandı.
function x25crc(bytes, start, trim, magic) {
  let crc = 0xffff;
  const digest = (byte) => {
    let tmp = (byte & 0xff) ^ (crc & 0xff);
    tmp = (tmp ^ (tmp << 4)) & 0xff;
    crc = (crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4);
    crc &= 0xffff;
  };
  for (let i = start; i < bytes.length - trim; i++) digest(bytes[i]);
  digest(magic);
  return crc;
}

const V2_START_BYTE = 0xfd;
// STX(1)+LEN(1)+INCOMPAT(1)+COMPAT(1)+SEQ(1)+SYSID(1)+COMPID(1)+MSGID(3) — MAVLink v2 spesifikasyonu.
const HEADER_SIZE = 10;
const CRC_SIZE = 2;

// Şu an tüketilen mesaj tipleri — HEARTBEAT gibi diğer tanınan (CRC'si geçerli)
// mesajlar başarıyla ayrıştırılıp akıştan doğru şekilde atlanır ama listeye
// eklenmez (kullanılmıyorlar).
const DECODABLE = new Map([
  [GlobalPositionInt.MSG_ID, GlobalPositionInt],
  [Attitude.MSG_ID, Attitude],
  [SysStatus.MSG_ID, SysStatus],
  [BatteryStatus.MSG_ID, BatteryStatus],
]);

// node-mavlink'in serialization.js#DESERIALIZERS'ının DataView tabanlı,
// tarayıcı-güvenli karşılığı. GLOBAL_POSITION_INT/ATTITUDE/SYS_STATUS'ta hiç
// dizi alan yok. BATTERY_STATUS'ta VAR (voltages/voltages_ext) — ama bunlar
// bizim TEK ilgilendiğimiz `battery_remaining` skaler alanını (kendi sabit
// `field.offset`'inden okunur, dizi alanların konumundan ETKİLENMEZ)
// etkilemiyor; tipleri (`uint16_t[]`) burada YOK, bu yüzden aşağıdaki
// deserialize() döngüsü onları sessizce atlar (instance'ta boş/varsayılan
// kalırlar) — TEK ihtiyacımız olan alan yine de doğru okunur.
const DESERIALIZERS = {
  int8_t: (v, o) => v.getInt8(o),
  uint8_t: (v, o) => v.getUint8(o),
  int16_t: (v, o) => v.getInt16(o, true),
  uint16_t: (v, o) => v.getUint16(o, true),
  int32_t: (v, o) => v.getInt32(o, true),
  uint32_t: (v, o) => v.getUint32(o, true),
  int64_t: (v, o) => v.getBigInt64(o, true),
  uint64_t: (v, o) => v.getBigUint64(o, true),
  float: (v, o) => v.getFloat32(o, true),
  double: (v, o) => v.getFloat64(o, true),
};

// MAVLink v2 gönderen taraf, payload'ın sonundaki sıfır baytları KIRPAR
// (bkz. mavlink.io/en/guide/serialization.html) — bu yüzden çözerken payload,
// mesajın tam PAYLOAD_LENGTH'ine sıfırla doldurulmalı (aksi halde son alanlar
// kırpılmışsa okuma sınırın dışına taşar).
function decodeMessage(Clazz, bytes, payloadStart, payloadLen) {
  const paddedLen = Math.max(Clazz.PAYLOAD_LENGTH, payloadLen);
  const payload = new Uint8Array(paddedLen);
  payload.set(bytes.subarray(payloadStart, payloadStart + payloadLen));
  const view = new DataView(payload.buffer);

  const instance = new Clazz();
  for (const field of Clazz.FIELDS) {
    const deserialize = DESERIALIZERS[field.type];
    if (!deserialize) continue; // dizi alanları (bu iki mesajda yok) kapsam dışı
    instance[field.name] = deserialize(view, field.offset);
  }
  return instance;
}

// Ham bir WS mesajını (ArrayBuffer) `{ sysid, message }` dizisine çözer.
export function decodeMavlinkBatch(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const messages = [];
  let i = 0;

  while (i < bytes.length) {
    if (bytes[i] !== V2_START_BYTE) { i++; continue; }
    if (i + HEADER_SIZE + CRC_SIZE > bytes.length) break; // akış eksik, bir sonraki mesajda tamamlanır

    const len = bytes[i + 1];
    const frameSize = HEADER_SIZE + len + CRC_SIZE;
    if (i + frameSize > bytes.length) break;

    const sysid = bytes[i + 5];
    const msgid = bytes[i + 7] | (bytes[i + 8] << 8) | (bytes[i + 9] << 16);
    const magic = MSG_ID_MAGIC_NUMBER[msgid];

    const frame = bytes.subarray(i, i + frameSize);
    const frameView = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const receivedCrc = frameView.getUint16(HEADER_SIZE + len, true);
    const computedCrc = magic != null ? x25crc(frame, 1, CRC_SIZE, magic) : null;

    if (magic == null || receivedCrc !== computedCrc) {
      console.warn(`Bozuk/tanınmayan MAVLink çerçevesi atlandı (offset ${i}) — 1 bayt ilerleyip yeniden senkronize olunuyor.`);
      i++;
      continue;
    }

    const Clazz = DECODABLE.get(msgid);
    if (Clazz) {
      const message = decodeMessage(Clazz, bytes, i + HEADER_SIZE, len);
      messages.push({ sysid, message });
    }

    i += frameSize;
  }

  return messages;
}

// `GlobalPositionInt` (konum), `SysStatus` (pil) ve `BatteryStatus` (yakıt)
// mesajlarını, AYNI sysid'e ait olanları BİRLEŞTİREREK mevcut iç "wire row"
// şekline ([aircraftId, swarmId, lat, lon, alt, heading, speed, fuel,
// battery] — bkz. telemetryReconciler.js#mergeFrame) çevirir. Backend her
// tick'te HER uçak için ÜÇÜNÜ de AYNI batch'te gönderiyor (bkz.
// main.py#encode_swarm_mavlink_batch), bu yüzden tek bir batch içinde
// gruplamak yeterli — mesajlar arası state SAKLANMAZ. Attitude gibi diğer
// çözülmüş mesajlar bu adaptörden geçmez (şu anki şema roll/pitch taşımıyor
// — bkz. mergeFrame'deki placeholder alanlar). Risk skoru, battery/fuel
// ETA'sı ve mission ilerlemesi ARTIK bu (yüksek frekanslı, 50Hz) MAVLink
// akışından DEĞİL, ayrı ve seyrek bir REST anketinden (bkz.
// backendMissionClient.js#fetchMissionTelemetryExtra) geliyor — bu yüzden
// wire row'da riskScore'a hiç yer YOK.
export function mavlinkMessagesToWireRows(messages, sysidToAircraftId, swarmId) {
  const bySysid = new Map(); // sysid -> { pos, battery, fuel }
  for (const { sysid, message } of messages) {
    let entry = bySysid.get(sysid);
    if (!entry) { entry = {}; bySysid.set(sysid, entry); }
    if (message instanceof GlobalPositionInt) entry.pos = message;
    else if (message instanceof SysStatus) entry.battery = message;
    else if (message instanceof BatteryStatus) entry.fuel = message;
  }

  const rows = [];
  for (const [sysid, { pos, battery, fuel }] of bySysid) {
    if (!pos) continue; // konum yoksa bu sysid için satır oluşturulamaz
    const aircraftId = sysidToAircraftId.get(sysid);
    if (aircraftId == null) continue;
    // battery_remaining: -1 = "bilinmiyor" (MAVLink sentinel'i) — bu durumda
    // undefined bırakılır, mergeFrame kendi placeholder'ına düşer.
    const batteryPct = battery && battery.batteryRemaining >= 0 ? battery.batteryRemaining : undefined;
    const fuelPct = fuel && fuel.batteryRemaining >= 0 ? fuel.batteryRemaining : undefined;
    rows.push([
      aircraftId,
      swarmId,
      pos.lat / 1e7,
      pos.lon / 1e7,
      pos.alt / 1000,
      pos.hdg / 100,
      Math.hypot(pos.vx, pos.vy) / 100 * 3.6,
      fuelPct,
      batteryPct,
    ]);
  }
  return rows;
}
