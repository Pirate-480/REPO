// backendAdapter/MavlinkStreamParser.js
// Backend'in /ws/telemetry/{mission_id} uç noktası GERÇEK MAVLink v2
// çerçeveleri gönderiyor (bkz. kinematik/mavlink_codec.py) — bu sınıf o ham
// baytları çözer. Eski mavlinkDecoder.js'in (silindi, bkz. CHANGELOG.md)
// DOĞRULANMIŞ, testlerle desteklenmiş çekirdeği (CRC-16/MCRF4XX hesaplama,
// alan-tipi deserializasyonu, STX senkronizasyonu) BİREBİR taşındı — bunlar
// zaten doğru, yeniden icat edilmedi. Değişen/eklenen: durumlu (stateful)
// leftoverBuffer, tanınmayan-ama-CRC'si-geçerli mesajlar için
// RawMavlinkMessage, console.warn YERİNE yapılandırılmış errors listesi,
// msgid tabanlı dispatch (instanceof YOK).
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
// "mavlink-mappings"`) da kullanılmıyor.
//
// x25crc İSE mavlink-mappings'te YOK — standart MAVLink CRC-16/MCRF4XX
// (X.25) algoritması BURADA doğrudan uygulanıyor, mavlink-mappings-gen'in
// x25crc'siyle (dolayısıyla node-mavlink/pymavlink'in ürettiği GERÇEK
// CRC'yle) bit-bit aynı sonucu verdiği canlı bir round-trip testiyle
// doğrulandı.
import { MSG_ID_MAGIC_NUMBER } from "mavlink-mappings/dist/lib/magic-numbers.js";
import * as common from "mavlink-mappings/dist/lib/common.js";
import { MAVLINK_MSG_ID } from "./telemetryTypes.js";

const { GlobalPositionInt, Attitude, SysStatus, BatteryStatus, WindCov } = common;

// MAVLink'in standart CRC-16/MCRF4XX (X.25) algoritması.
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

// Şu an tüketilen mesaj tipleri.
const DECODABLE = new Map([
  [MAVLINK_MSG_ID.GLOBAL_POSITION_INT, GlobalPositionInt],
  [MAVLINK_MSG_ID.ATTITUDE, Attitude],
  [MAVLINK_MSG_ID.SYS_STATUS, SysStatus],
  [MAVLINK_MSG_ID.BATTERY_STATUS, BatteryStatus],
  [MAVLINK_MSG_ID.WIND_COV, WindCov],
]);

// node-mavlink'in serialization.js#DESERIALIZERS'ının DataView tabanlı,
// tarayıcı-güvenli karşılığı.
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

// MAVLink v2 gönderen taraf, payload'ın sonundaki sıfır baytları KIRPAR —
// çözerken payload, mesajın tam PAYLOAD_LENGTH'ine sıfırla doldurulmalı.
function decodeMessage(Clazz, bytes, payloadStart, payloadLen) {
  const paddedLen = Math.max(Clazz.PAYLOAD_LENGTH, payloadLen);
  const payload = new Uint8Array(paddedLen);
  payload.set(bytes.subarray(payloadStart, payloadStart + payloadLen));
  const view = new DataView(payload.buffer);

  const instance = new Clazz();
  for (const field of Clazz.FIELDS) {
    const deserialize = DESERIALIZERS[field.type];
    if (!deserialize) continue; // dizi alanları kapsam dışı (bu 4 mesajda yok)
    instance[field.name] = deserialize(view, field.offset);
  }
  return instance;
}

/**
 * Durumlu (stateful) MAVLink v2 stream parser'ı. Her WebSocket bağlantısı
 * için AYRI bir örnek kurulmalı (bkz. backendMissionClient.js#createMissionSocket)
 * — leftoverBuffer bağlantıya özeldir, global/paylaşılan OLMAMALI.
 *
 * NOT (leftoverBuffer neden pratikte hep boş kalır ama yine de var):
 * WebSocket mesaj sınırları asla bölünmez/birleşmez (RFC 6455 — bir
 * `onmessage` her zaman TEK bir `send()` çağrısının TAMAMINI taşır) ve bu
 * backend her tick'te TAM bir batch'i tek `send_bytes()` ile gönderiyor
 * (bkz. kinematik/mavlink_codec.py#encode_swarm_mavlink_batch). Yani BU
 * backend için parçalı frame teorik olarak oluşamaz. Yine de savunmacı
 * olarak uygulanıyor — WS proxy'leri/gelecekteki backend değişiklikleri
 * veya bu parser'ın ileride ham TCP/serial bir akışa bağlanması ihtimaline
 * karşı (klasik MAVLink parser pratiği, pymavlink/node-mavlink'in kendi
 * stream parser'larında da aynı desen var).
 */
export class MavlinkStreamParser {
  constructor() {
    this.leftoverBuffer = new Uint8Array(0);
  }

  /**
   * @param {ArrayBuffer|Uint8Array} arrayBuffer - Ham WS mesajı.
   * @returns {import("./telemetryTypes.js").ParseResult}
   */
  parse(arrayBuffer) {
    const incoming = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    let bytes;
    if (this.leftoverBuffer.length > 0) {
      bytes = new Uint8Array(this.leftoverBuffer.length + incoming.length);
      bytes.set(this.leftoverBuffer, 0);
      bytes.set(incoming, this.leftoverBuffer.length);
    } else {
      bytes = incoming;
    }

    const messages = [];
    const raw = [];
    const errors = [];
    let i = 0;

    while (i < bytes.length) {
      if (bytes[i] !== V2_START_BYTE) { i++; continue; }
      if (i + HEADER_SIZE + CRC_SIZE > bytes.length) break; // eksik kuyruk — leftoverBuffer'a devredilecek

      const len = bytes[i + 1];
      const frameSize = HEADER_SIZE + len + CRC_SIZE;
      if (i + frameSize > bytes.length) break; // eksik kuyruk — leftoverBuffer'a devredilecek

      const sysid = bytes[i + 5];
      const compid = bytes[i + 6];
      const msgid = bytes[i + 7] | (bytes[i + 8] << 8) | (bytes[i + 9] << 16);
      const magic = MSG_ID_MAGIC_NUMBER[msgid];

      const frame = bytes.subarray(i, i + frameSize);
      const frameView = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
      const receivedCrc = frameView.getUint16(HEADER_SIZE + len, true);

      if (magic == null) {
        // Spesifikasyon dışı/hiç bilinmeyen msgid — CRC hesaplanamaz (magic
        // sabiti yok), gerçek bozulma ihtimaline karşı emniyetli tarafta
        // kal: 1 bayt ilerleyip yeniden senkronize ol.
        errors.push({ offset: i, reason: "unknown_magic", timestamp: Date.now() });
        i++;
        continue;
      }

      const computedCrc = x25crc(frame, 1, CRC_SIZE, magic);
      if (receivedCrc !== computedCrc) {
        errors.push({ offset: i, reason: "crc_mismatch", timestamp: Date.now() });
        i++;
        continue;
      }

      const Clazz = DECODABLE.get(msgid);
      if (Clazz) {
        const message = decodeMessage(Clazz, bytes, i + HEADER_SIZE, len);
        messages.push({ sysid, msgid, message });
      } else {
        // Tanınan (CRC'si geçerli) ama bu decoder'ın DECODABLE haritasında
        // olmayan bir mesaj — sessizce ATILMAK yerine ham payload'ıyla
        // döndürülür.
        raw.push({ sysid, compid, msgid, payload: bytes.slice(i + HEADER_SIZE, i + HEADER_SIZE + len) });
      }

      i += frameSize; // CRC'si geçerli her frame TAM uzunluğu kadar ilerletir.
    }

    this.leftoverBuffer = i < bytes.length ? bytes.slice(i) : new Uint8Array(0);
    return { messages, raw, errors };
  }

  /** Bağlantı kapanınca çağrılır — birikmiş kısmi veriyi atar. */
  reset() {
    this.leftoverBuffer = new Uint8Array(0);
  }
}
