// backendAdapter/TelemetryPublisher.js
// React'tan, useHybridEngine'den ve DroneStateManager'dan TAMAMEN habersiz,
// genel amaçlı bir "N Hz'de en son durumu yayınla" sınıfı — İHA'lar 50Hz
// veri gönderse bile tüketicilere en fazla ~10-20Hz'de yayın yapar, ara
// çağrılar DÜŞÜRÜLÜR (her drone için sadece SON durum gönderilir).
//
// Mevcut src/hooks/useThrottledSnapshot.js (200ms/5Hz) ile AYNI "pending-flag
// + trailing-edge debounce" algoritmasını kullanır — kanıtlanmış bir desen,
// burada bağımsız bir kopya olarak uygulanıyor (dosyalar arası import
// bağımlılığı KURULMADI, useThrottledSnapshot'a DOKUNULMADI — bkz.
// CHANGELOG.md'deki entegrasyon kararı). Bu sınıf, AircraftLayer.jsx'in
// zaten engine.acRef'i throttle'sız/doğrudan okuduğu (Cesium render yolu)
// göz önüne alınarak, İLERİDE 10-20Hz'e gerçekten ihtiyaç duyan bir React
// tüketicisi (veya useThrottledSnapshot'ın bu sınıfı kullanacak şekilde
// refactor edilmesi) ortaya çıkarsa kullanılmaya hazır, bağımsız altyapı
// olarak sağlanıyor — bugün hiçbir çağrı zincirine ZORUNLU bağlanmadı.
import { TELEMETRY_PUBLISHER_FLUSH_INTERVAL_MS } from "./proxyConfig.js";

export class TelemetryPublisher {
  /** @param {number} intervalMs - Varsayılan ~13Hz (10-20Hz aralığında). */
  constructor(intervalMs = TELEMETRY_PUBLISHER_FLUSH_INTERVAL_MS) {
    this.intervalMs = intervalMs;
    this.subscribers = new Set();
    this.pendingTimer = null;
    this.latestPayloadFn = null;
  }

  /**
   * Yeni bir durum hazır olduğunda çağrılır. `getPayloadFn` HEMEN
   * çalıştırılmaz — sadece "en son" olarak saklanır; zaten bekleyen bir
   * timer yoksa `intervalMs` sonra çalıştırılıp abonelere yayınlanır. Ara
   * `publish()` çağrıları arasındaki tüm ara durumlar DÜŞÜRÜLÜR.
   * @param {() => any} getPayloadFn
   */
  publish(getPayloadFn) {
    this.latestPayloadFn = getPayloadFn;
    if (this.pendingTimer != null) return; // zaten bir yayın bekliyor — bu çağrı onun "en son" değerini günceller, yeni timer AÇILMAZ
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      const fn = this.latestPayloadFn;
      this.latestPayloadFn = null;
      if (!fn) return;
      const payload = fn();
      for (const subscriber of this.subscribers) subscriber(payload);
    }, this.intervalMs);
  }

  /** @param {(payload: any) => void} fn */
  subscribe(fn) {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  /** @param {(payload: any) => void} fn */
  unsubscribe(fn) {
    this.subscribers.delete(fn);
  }

  /** Bekleyen timer'ı temizler, tüm aboneleri kaldırır — mission bitince/component unmount'ta çağrılmalı. */
  dispose() {
    if (this.pendingTimer != null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.latestPayloadFn = null;
    this.subscribers.clear();
  }
}
