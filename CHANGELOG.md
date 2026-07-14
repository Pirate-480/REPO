# Changelog

Bu proje için yapılan her değişiklik burada, en yeni en üstte olacak şekilde
kaydedilir. Her giriş: tarih, ne değişti, neden, hangi dosyalar.

## 2026-07-14 — SIM motorunun kaldırılması, statik roster'a geçiş

**Neden:** Sistem artık gerçek backend'e (kinematik + planning) bağlı çalışıyor;
istemci tarafında üretilen sahte fizik/pil/yakıt/rüzgar verisine (eski "SIM"
motoru) artık ihtiyaç kalmadı. Hedef: frontend + kinematik + planning'den
oluşan kompakt bir sistem, hiçbir uydurma veri olmadan.

**Neler değişti:**
- Silindi: `src/hooks/useSimulationEngine.js` (+test), `src/engine/simulationEngine.js`
  (+test), `src/services/TelemetrySocket.js` (+test), `src/services/binaryTelemetryProtocol.js`
  (+test), `scripts/mockWsServer.mjs`.
- `package.json`: `mock-ws` script'i ve `ws` bağımlılığı kaldırıldı.
- Yeni: `src/engine/telemetryConstants.js` (TICK_MS, TRAIL_MAX, BATTERY/FUEL_DRAIN_PER_TICK,
  summarizeMissions — hâlâ gerçek tüketicileri olan sabitler buraya taşındı),
  `src/services/wsStatus.js` (WS_STATUS enum, mock dosyasından taşındı).
- `src/hooks/useHybridEngine.js`: artık içeride ayrı bir `useSimulationEngine`
  örneği çalıştırmıyor — bekleyen/idle filo, kendi sahip olduğu STATİK bir
  roster (tick yok, fizik yok). `resetFleet`/`adjustFleetSize`/`formSwarm`/
  `disbandSwarm`/`swapSwarmMembership`/RTB artık düz dizi güncellemeleri.
  `weatherRef` kalıcı olarak `null`.
- `src/services/TelemetryData.js`: `generateInitialAircraftData`/`makeAdditionalAircraft`
  artık rastgele değerler yerine sabit "parkta" değerleri üretiyor
  (speed/altitude/pitch/roll=0, battery/fuel/signal=100).
- `src/components/MapWindow.jsx` / `SidePanel.jsx`: SIM/WS veri kaynağı toggle'ı
  tamamen kaldırıldı — tek veri kaynağı backend, bağlantı durumu göstergesi
  her zaman görünür.
- Test dosyaları güncellendi: `useHybridEngine.test.js` (statik roster'a göre
  yorum/açıklama güncellemesi), `telemetryReconciler.test.js` (import yolu),
  yeni `telemetryConstants.test.js` (summarizeMissions testleri taşındı).

**Doğrulama:** `vitest run` (165/165 geçti), `oxlint` (temiz), `vite build`
(başarılı), backend+frontend dev sunucuları yeniden başlatılıp elle doğrulandı.

**Kapsam dışı bırakılan (bilinçli):** `kinematik/main.py`'deki legacy/yerel
fallback planlayıcı dalı ve `planning/`'deki dev-only script'ler — bunlar
"uydurma veri" değil, gerçek (şu an kullanılmasa da) backend kodu.
