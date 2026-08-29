// backendAdapter/DroneStateManager.js
// Ham (backend-doğal birimlerden dönüştürülmüş ama zenginleştirilmemiş)
// telemetri için kalıcı önbellek — MavlinkStreamParser'ın çözdüğü mesajları
// alır, msgid'e göre (instanceof DEĞİL) ilgili DroneState alanlarını KISMİ
// olarak günceller. telemetryReconciler.js#mergeFrame'in ALTINA yerleşir:
// bu sınıfın çıktısı mergeFrame'e girdi olur, mergeFrame geniş `ac` UI
// nesnesini üretmeye devam eder (AircraftLayer/UnitDetailsPanel/SidePanel
// gibi 14+ tüketici dosyaya HİÇ dokunulmadı, bkz. CHANGELOG.md).
//
// ÖNEMLİ (alarm üretimi YOK): bu sınıf HİÇBİR eşik/alarm hesabı yapmaz —
// ne LOW_BATTERY ne CONNECTION_LOST. Backend (kinematik/alarms/rules.py)
// ZATEN ikisini de hesaplayıp /alarms/{mission_id} ile gönderiyor —
// istemci tarafında bunları TEKRAR hesaplamak eşik-farkı/çifte-otorite
// riski taşır (bkz. CHANGELOG.md'deki "Alarm üretimi TAMAMEN backend'de
// yapılır" kararı). `alarms` alanı SADECE çağıran taraf backend'in
// sonucundan doldurmak isterse vardır — bu sınıf ona ASLA yazmaz.
//
// Map anahtarı `sysid` DEĞİL `aircraftId`: sysid mission-lokal (1-tabanlı)
// bir indeks, mission'lar arası ÇAKIŞIR — aircraftId ise uygulama genelinde
// benzersiz. Bu, useHybridEngine.js'in TÜM eş zamanlı mission'lar arasında
// PAYLAŞILAN tek bir Map kullanma deseniyle (missionByIdRef) güvenli
// şekilde tutarlı.
import { MAVLINK_MSG_ID, STALE_TIMEOUT_MS } from "./telemetryTypes.js";

const RAD_TO_DEG = 180 / Math.PI;

export class DroneStateManager {
  constructor() {
    /** @type {Map<string|number, import("./telemetryTypes.js").DroneState>} */
    this.drones = new Map();
  }

  /**
   * @param {number} aircraftId
   * @returns {import("./telemetryTypes.js").DroneState}
   */
  _getOrCreate(aircraftId, sysid, missionSwarmId, now) {
    let drone = this.drones.get(aircraftId);
    if (!drone) {
      // Nesne SADECE BİR KEZ kurulur — mevcut telemetryReconciler.js'nin
      // "yerinde mutasyon, spread yok" GC-baskısı optimizasyonu AYNEN
      // uygulanıyor (500 İHA × 50Hz'de her tick'te yeni nesne tahsisi
      // ana GC baskısı kaynağı olurdu).
      drone = { sysid, aircraftId, missionSwarmId, alarms: [], lastSeen: now };
      this.drones.set(aircraftId, drone);
    }
    return drone;
  }

  /**
   * @param {import("./telemetryTypes.js").DecodedMavlinkMessage[]} decodedMessages
   * @param {{ sysidToAircraftId: Map<number, string|number>, missionSwarmId: string|number|null, now?: number }} ctx
   * @returns {import("./telemetryTypes.js").DroneState[]} bu çağrıda GERÇEKTEN güncellenen DroneState'ler (dokunulmayanlar dahil edilmez).
   */
  ingest(decodedMessages, { sysidToAircraftId, missionSwarmId = null, now = Date.now() }) {
    const touched = new Map(); // aircraftId -> drone (bu tick'te dokunulanlar, tekrar eklemeyi önler)

    for (const { sysid, msgid, message } of decodedMessages) {
      const aircraftId = sysidToAircraftId.get(sysid);
      if (aircraftId == null) continue; // bilinmeyen sysid — mevcut mavlinkMessagesToWireRows deseniyle aynı

      const drone = this._getOrCreate(aircraftId, sysid, missionSwarmId, now);
      drone.missionSwarmId = missionSwarmId;
      drone.lastSeen = now;

      // msgid tabanlı dispatch — instanceof YOK (500 İHA × 50Hz'de her
      // mesaj için tip zinciri kontrolü yerine tek bir switch/jump).
      switch (msgid) {
        case MAVLINK_MSG_ID.GLOBAL_POSITION_INT:
          drone.latitude = message.lat / 1e7;
          drone.longitude = message.lon / 1e7;
          drone.altitude = message.alt / 1000;
          drone.heading = message.hdg / 100;
          drone.speed = (Math.hypot(message.vx, message.vy) / 100) * 3.6; // cm/s -> km/h
          break;
        case MAVLINK_MSG_ID.ATTITUDE:
          // roll/pitch/yaw MAVLink'te radyan — heading (derece) ile aynı
          // birim konvansiyonu için dereceye çevrilir (YENİ — eskiden
          // Attitude çözülüp TAMAMEN atılıyordu, bkz. CHANGELOG.md).
          drone.roll = message.roll * RAD_TO_DEG;
          drone.pitch = message.pitch * RAD_TO_DEG;
          drone.yaw = message.yaw * RAD_TO_DEG;
          break;
        case MAVLINK_MSG_ID.SYS_STATUS:
          // -1 = "bilinmiyor" (MAVLink sentinel'i) — bu durumda alan
          // DOKUNULMADAN bırakılır (son bilinen değer korunur), undefined'a
          // DÜŞÜRÜLMEZ; mevcut telemetryReconciler.js'nin "hasFuel/hasBattery"
          // koruma deseniyle aynı.
          if (message.batteryRemaining >= 0) drone.battery = message.batteryRemaining;
          break;
        case MAVLINK_MSG_ID.BATTERY_STATUS:
          if (message.batteryRemaining >= 0) drone.fuel = message.batteryRemaining;
          break;
        default:
          continue; // bilinen ama bu sınıfın ilgilenmediği msgid (yok, DECODABLE zaten bu 4'üyle sınırlı) — savunmacı
      }

      touched.set(aircraftId, drone);
    }

    this._pruneStale(now);
    return Array.from(touched.values());
  }

  /** Cache hijyeni — bu bir ALARM ÜRETİMİ DEĞİL, sadece görünmez olmuş kayıtları önbellekten düşürür. */
  _pruneStale(now, timeoutMs = STALE_TIMEOUT_MS) {
    for (const [aircraftId, drone] of this.drones) {
      if (now - drone.lastSeen > timeoutMs) this.drones.delete(aircraftId);
    }
  }

  /** @returns {IterableIterator<import("./telemetryTypes.js").DroneState>} */
  getSnapshot() {
    return this.drones.values();
  }

  /** @param {string|number} aircraftId */
  get(aircraftId) {
    return this.drones.get(aircraftId);
  }

  clear() {
    this.drones.clear();
  }
}
