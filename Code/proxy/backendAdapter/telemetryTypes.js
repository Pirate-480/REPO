// backendAdapter/telemetryTypes.js
// Ortak tip tanımları (JSDoc) + MAVLink mesaj-ID sabitleri — proje %100 JS
// (TypeScript kurulu değil, bkz. CHANGELOG.md), bu yüzden tip güvenliği
// derleyici yerine JSDoc @typedef ile sağlanıyor (VSCode/tsserver editörde
// yine de tip kontrolü/otomatik tamamlama yapar). Sıfır runtime mantık —
// sadece tipler + msgid sabitleri.

import { STALE_TIMEOUT_MS } from "./proxyConfig.js";

// mavlink-mappings/dist/lib/common.js'teki GERÇEK MSG_ID sabitleri (bkz.
// GlobalPositionInt.MSG_ID vb.) — downstream kod (DroneStateManager) bu
// sabitlerle switch/Map-dispatch yapar, `instanceof` KULLANMAZ (500 İHA ×
// 50Hz'de her mesaj için instanceof zinciri yerine tek bir Map.get O(1)).
export const MAVLINK_MSG_ID = Object.freeze({
  SYS_STATUS: 1,
  ATTITUDE: 30,
  GLOBAL_POSITION_INT: 33,
  BATTERY_STATUS: 147,
  // Mission-seviyeli rüzgar telemetrisi (srcSystem=0, uçağa özel DEĞİL) —
  // bkz. kinematik/mavlink_codec.py#encode_swarm_mavlink_batch'in WIND_COV
  // frame'i. DroneStateManager BUNU İŞLEMEZ (aircraftId'ye bağlanmıyor) —
  // useHybridEngine.js#handleMavlinkMessages ayrıca çıkarıp weatherRef'e yazar.
  WIND_COV: 231,
});

// Bir DroneState/uçak art arda kaç ms görünmezse ilgili kalıcı Map'ten
// (DroneStateManager VE telemetryReconciler#mergeFrame'in KENDİ wide-object
// Map'i, ikisi de bağımsız olarak bu eşiği kullanır) düşürülür — paket kaybı/
// jitter toleransı için kısa süreli yoklukta son bilinen konum korunur.
// Value now owned by proxyConfig.js; re-exported here for backward
// compatibility (existing consumers import STALE_TIMEOUT_MS from this file).
export { STALE_TIMEOUT_MS };

/**
 * @typedef {Object} DroneState
 * @property {number} sysid - MAVLink kaynak sistem id'si (mission-lokal, 1-tabanlı — mission'lar arası ÇAKIŞABİLİR, bkz. DroneStateManager'ın Map anahtarı notu).
 * @property {string|number} aircraftId - Uygulama genelinde benzersiz gerçek uçak id'si (sysidToAircraftId ile çözülür — DroneStateManager Map'inin GERÇEK anahtarı budur).
 * @property {string|number|null} missionSwarmId - Bu telemetriyi üreten mission DISPATCH'inin kendi (useBackendTelemetryEngine.js#MISSION_SWARM_ID_BASE tabanlı, dispatch başına YENİDEN üretilen) senkron/bookkeeping id'si — operatörün Fleet'te kurduğu GERÇEK sürü (`ac.swarmId`, bkz. engine/fleetReconciliation.js#applyFleetOverlay) İLE AYNI ŞEY DEĞİLDİR ve mergeFrame tarafından ac.swarmId'ye ASLA yazılmaz (bkz. telemetryReconciler.js'in ilgili yorumu — bu ikisinin karıştırılması sürü grubunun sağ panelde açılıp kapanması gibi bir regresyona yol açmıştı).
 * @property {number} [latitude] - Derece.
 * @property {number} [longitude] - Derece.
 * @property {number} [altitude] - Metre (MSL).
 * @property {number} [speed] - km/h.
 * @property {number} [heading] - Derece (0=Kuzey, saat yönünde) — GLOBAL_POSITION_INT.hdg'den.
 * @property {number} [roll] - Derece — ATTITUDE.roll (radyan) buraya derece dönüştürülerek yazılır (heading ile aynı birim konvansiyonu için).
 * @property {number} [pitch] - Derece — ATTITUDE.pitch'ten.
 * @property {number} [yaw] - Derece — ATTITUDE.yaw'dan (heading'den bağımsız, ham attitude verisi).
 * @property {number} [battery] - Yüzde (0-100) — SYS_STATUS.batteryRemaining'den, -1 (bilinmiyor sentinel'i) ise undefined bırakılır.
 * @property {number} [fuel] - Yüzde (0-100) — BATTERY_STATUS.batteryRemaining'den ("yakıt tankı" anlamında), aynı sentinel kuralı.
 * @property {string[]} alarms - SADECE çağıran taraf (backend'in /alarms/{mission_id} sonucundan) doldurabilir — DroneStateManager BU ALANA ASLA YAZMAZ (alarm üretimi tamamen backend'de yapılır, bkz. CHANGELOG.md).
 * @property {number} lastSeen - `Date.now()` — bu DroneState'in en son GÜNCELLENDİĞİ an (herhangi bir mesaj tipiyle). Sadece stale-eviction (cache hijyeni) için, alarm üretimi İÇİN DEĞİL.
 */

/**
 * @typedef {Object} RawMavlinkMessage
 * Tanınan (CRC'si geçerli, mavlink-mappings'in magic-number tablosunda VAR)
 * ama bu decoder'ın DECODABLE haritasında YER ALMAYAN mesajlar için — sessizce
 * atılmak yerine ham payload'ıyla döndürülür.
 * @property {number} sysid
 * @property {number} compid
 * @property {number} msgid
 * @property {Uint8Array} payload - Ham (henüz alan-tipi ayrıştırması yapılmamış) mesaj payload'ı.
 */

/**
 * @typedef {Object} DecodedMavlinkMessage
 * @property {number} sysid
 * @property {number} msgid - mavlink-mappings sınıfının MSG_ID'si (bkz. MAVLINK_MSG_ID) — downstream `instanceof` yerine bunu kullanır.
 * @property {import("mavlink-mappings").MavLinkData} message - Alan-tipi ayrıştırması tamamlanmış mesaj örneği (GlobalPositionInt/Attitude/SysStatus/BatteryStatus).
 */

/**
 * @typedef {Object} ParserError
 * @property {number} offset - Hatanın bulunduğu buffer ofseti.
 * @property {'crc_mismatch'|'unknown_magic'} reason
 * @property {number} timestamp - `Date.now()`.
 */

/**
 * @typedef {Object} ParseResult
 * @property {DecodedMavlinkMessage[]} messages - Bilinen (DECODABLE) mesajlar.
 * @property {RawMavlinkMessage[]} raw - Tanınmayan ama CRC'si geçerli mesajlar.
 * @property {ParserError[]} errors - Bozuk/senkronizasyon hataları — `console.warn` YERİNE bu dizi doldurulur, çağıran taraf isterse loglar.
 */
