// services/binaryTelemetryProtocol.js
// UAV↔GCS telemetri hattı için MAVLink v2 çerçeve yapısını taklit eden hafif
// bir binary protokol. Gerçek MAVLink'in mesaj sözlüğüyle (mavgen) BİREBİR
// AYNI DEĞİL — burada tek, sabit bir mesaj tipi (UAV_TELEMETRY) tanımlı — ama
// çerçeveleme/senkronizasyon deseni aynı: STX (senkron byte) + LEN + SEQ +
// SYS_ID + COMP_ID + MSG_ID + payload + CRC16/X.25. Bu, ileride gerçek bir
// MAVLink kütüphanesine geçişi (sadece mesaj sözlüğü değişir, çerçeveleme
// aynı kalır) ve akış-tabanlı (stream) bir taşıyıcıya (seri port, UDP) geçişi
// kolaylaştırır.
//
// Saf JS (DataView/Uint8Array) — hem tarayıcıda (services/TelemetrySocket.js,
// decode) hem Node'da (scripts/mockWsServer.mjs, encode) hiçbir ek bağımlılık
// olmadan çalışır.

export const STX = 0xfe;
export const MSG_ID_UAV_TELEMETRY = 0x01;

const HEADER_SIZE = 6; // STX + LEN + SEQ + SYS_ID + COMP_ID + MSG_ID
const CRC_SIZE = 2;
const UAV_TELEMETRY_PAYLOAD_SIZE = 24; // id:u16 + swarmId:i16 + lat/lon/alt/heading/speed:f32×5
export const UAV_TELEMETRY_FRAME_SIZE = HEADER_SIZE + UAV_TELEMETRY_PAYLOAD_SIZE + CRC_SIZE; // 32 bayt

// Gerçek MAVLink'te crc_extra, mesajın alan adı/tipinden mavgen ile otomatik
// üretilir (alıcı/gönderici aynı mesaj sözlüğünü kullanıyor mu diye ekstra bir
// doğrulama katmanı). Burada tek ve sabit bir mesaj tipimiz olduğundan elle
// seçilmiş sabit bir bayt yeterli — amaç aynı: payload düzeni uyuşmuyorsa CRC
// tutmaz.
const CRC_EXTRA_UAV_TELEMETRY = 0x42;

// swarmId=null (nötr sürü) için i16 içinde temsil edilebilecek bir sentinel —
// gerçek swarmId'ler her zaman >=1 olduğundan -1 hiçbir zaman çakışmaz.
const NULL_SWARM_ID = -1;

// ── CRC16/X.25 (MAVLink'in kullandığı algoritmanın aynısı) ──────────────────
function crcAccumulate(byte, crc) {
  let tmp = (byte ^ (crc & 0xff)) & 0xff;
  tmp = (tmp ^ (tmp << 4)) & 0xff;
  return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
}

function computeCrc(bytes, offset, length, crcExtra) {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) crc = crcAccumulate(bytes[offset + i], crc);
  crc = crcAccumulate(crcExtra, crc);
  return crc;
}

// ── Tek bir uçağın telemetrisini tek bir çerçeveye kodlar ───────────────────
// record: { id, swarmId, lat, lon, alt, heading, speed }
export function encodeUavTelemetryFrame(record, seq, sysId = 1, compId = 1) {
  const buf = new ArrayBuffer(UAV_TELEMETRY_FRAME_SIZE);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  view.setUint8(0, STX);
  view.setUint8(1, UAV_TELEMETRY_PAYLOAD_SIZE);
  view.setUint8(2, seq & 0xff);
  view.setUint8(3, sysId & 0xff);
  view.setUint8(4, compId & 0xff);
  view.setUint8(5, MSG_ID_UAV_TELEMETRY);

  let o = HEADER_SIZE;
  view.setUint16(o, record.id, true); o += 2;
  view.setInt16(o, record.swarmId == null ? NULL_SWARM_ID : record.swarmId, true); o += 2;
  view.setFloat32(o, record.lat, true); o += 4;
  view.setFloat32(o, record.lon, true); o += 4;
  view.setFloat32(o, record.alt, true); o += 4;
  view.setFloat32(o, record.heading, true); o += 4;
  view.setFloat32(o, record.speed, true); o += 4;

  // CRC, STX HARİÇ header+payload üzerinden hesaplanır (MAVLink konvansiyonu —
  // STX zaten senkronizasyon/resync için kullanılıyor, checksum'a dahil değil).
  const crc = computeCrc(bytes, 1, HEADER_SIZE - 1 + UAV_TELEMETRY_PAYLOAD_SIZE, CRC_EXTRA_UAV_TELEMETRY);
  view.setUint16(o, crc, true);

  return bytes;
}

// ── Bir filonun tamamını tek bir binary WS mesajına (ard arda çerçeveler) kodlar ──
// records: [{ id, swarmId, lat, lon, alt, heading, speed }, ...]
// startSeq: bu partideki ilk çerçevenin seq'i — çağıran taraf partiler arası
// sürekli bir sayaç tutar (bkz. mockWsServer.mjs).
export function encodeTelemetryBatch(records, startSeq) {
  const out = new Uint8Array(records.length * UAV_TELEMETRY_FRAME_SIZE);
  records.forEach((record, i) => {
    out.set(encodeUavTelemetryFrame(record, (startSeq + i) & 0xff), i * UAV_TELEMETRY_FRAME_SIZE);
  });
  return out;
}

// ── Ham bir binary WS mesajını [id, swarmId, lat, lon, alt, heading, speed]
// dizilerine (mevcut telemetryReconciler.mergeFrame'in beklediği "wire row"
// şekli — bkz. o dosyanın başlık yorumu) çözer.
//
// Akış-tabanlı protokollerin klasik dayanıklılık deseni uygulanır: STX aranır,
// LEN okunur, CRC doğrulanır — CRC tutmazsa (bozuk/eksik veri) o TEK byte
// atlanıp bir sonraki STX'ten yeniden senkronize olunur (frame'in tamamını
// atlamak, LEN'in kendisi bozuksa yanlış olurdu). Böylece tek bir bozuk
// çerçeve, ardındaki geçerli çerçeveleri kaybettirmez.
export function decodeTelemetryBatch(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rows = [];
  let i = 0;

  while (i < bytes.length) {
    if (bytes[i] !== STX) { i++; continue; }
    if (i + HEADER_SIZE > bytes.length) break; // header'ı bile okuyacak yer yok — akış eksik, dur

    const len = view.getUint8(i + 1);
    const frameSize = HEADER_SIZE + len + CRC_SIZE;
    if (i + frameSize > bytes.length) break; // bu çerçeve tam gelmemiş — dur (sonraki mesajda tamamlanır)

    const msgId = view.getUint8(i + 5);
    const crcOffset = i + HEADER_SIZE + len;
    const receivedCrc = view.getUint16(crcOffset, true);
    const crcExtra = msgId === MSG_ID_UAV_TELEMETRY ? CRC_EXTRA_UAV_TELEMETRY : 0;
    const computedCrc = computeCrc(bytes, i + 1, HEADER_SIZE - 1 + len, crcExtra);

    if (receivedCrc !== computedCrc || msgId !== MSG_ID_UAV_TELEMETRY || len !== UAV_TELEMETRY_PAYLOAD_SIZE) {
      console.warn(`Bozuk/tanınmayan telemetri çerçevesi atlandı (offset ${i}) — 1 bayt ilerleyip yeniden senkronize olunuyor.`);
      i++;
      continue;
    }

    let o = i + HEADER_SIZE;
    const id = view.getUint16(o, true); o += 2;
    const swarmIdRaw = view.getInt16(o, true); o += 2;
    const lat = view.getFloat32(o, true); o += 4;
    const lon = view.getFloat32(o, true); o += 4;
    const alt = view.getFloat32(o, true); o += 4;
    const heading = view.getFloat32(o, true); o += 4;
    const speed = view.getFloat32(o, true);

    rows.push([id, swarmIdRaw === NULL_SWARM_ID ? null : swarmIdRaw, lat, lon, alt, heading, speed]);
    i += frameSize;
  }

  return rows;
}
