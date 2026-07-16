# Taktik Sürü GCS (GCS v4.0)

CesiumJS tabanlı, 2.5D (eğik kamera) bir İHA sürü simülasyonu / Yer Kontrol İstasyonu (GCS) arayüzü. React 19 + Vite üzerine kurulu, istemci taraflı bir uygulama.

## Hızlı başlangıç

```bash
npm install
npm run dev
```

`.env.local` dosyasında şu değişkenler tanımlı olmalı:

```
VITE_CESIUM_ION_TOKEN=...          # Cesium Ion erişim token'ı
VITE_TELEMETRY_WS_URL=ws://localhost:8765   # Canlı (WS) veri kaynağı adresi
```

## Veri kaynakları

Uygulama iki veri kaynağı arasında geçiş yapabilir (SidePanel → Bilgiler → Veri Kaynağı):

- **Simülasyon (SIM)** — yerel, `Math.random()` tabanlı sahte uçuş motoru (`hooks/useSimulationEngine.js`). Komut kanalı (RTB/rota/hedef gönderimi) tam çalışır.
- **Canlı (WS)** — bir WebSocket sunucusundan gelen ikili (binary) telemetri akışı (`hooks/useTelemetrySocket.js`). Şu an SADECE telemetri yönü var (sunucu→istemci); komut kanalı henüz yok, WS modunda RTB/rota/sürü-dağıt eylemleri no-op'tur.

Wire protokolü MAVLink v2 çerçeve yapısını taklit eden özel bir binary format — tam spesifikasyon: `src/services/binaryTelemetryProtocol.js`.

Geliştirme için gerçek bir backend yerine basit bir mock sunucu kullanılabilir:

```bash
npm run mock-ws -- --count=25 --port=8765
```

## Komutlar

| Komut | Açıklama |
|---|---|
| `npm run dev` | Geliştirme sunucusu |
| `npm run build` | Üretim derlemesi |
| `npm test` | Vitest test paketi (tek çalıştırma) |
| `npm run test:watch` | Vitest izleme modu |
| `npm run lint` | Oxlint statik analiz |
| `npm run mock-ws` | Mock WebSocket telemetri sunucusu |

## Mimari — kısa özet

- **`engine/`** — React/Cesium'dan bağımsız saf mantık: simülasyon adımı, geometri (yasak bölge kaçınma, ölçüm), uzamsal grid (çarpışma tespiti), ikon/renk üretimi.
- **`services/`** — telemetri verisi/sabitleri, rota optimizasyonu, WebSocket istemcisi + binary protokol, WS telemetrisini uygulama şemasına uzlaştıran katman.
- **`store/`** — çizimlerin (bölge/rota/hedef/ölçüm/işaret) tek gerçek kaynağı; React'tan bağımsız, kaydet/yükle (JSON) destekli.
- **`hooks/`** — motor(lar)ı, seçimi, çizim araçlarını (her araç kendi hook'unda: `useZoneTool`, `useRouteTool`, `useTargetTool`, `useMeasureTool`) ve Cesium viewer yaşam döngüsünü React'a bağlayan ince katman.
- **`components/`** — `MapWindow.jsx` orkestratör; harita katmanları, detay panelleri, komut çubukları kendi bileşenlerinde.

Her `engine/`/`services/`/`store/` modülünün ve Cesium'a dokunmayan hook'ların (`useSelection`, `useThrottledSnapshot`, `useSimulationEngine`, `useTelemetrySocket`) yanında aynı isimli bir `*.test.js` dosyası bulunur.

## Test

```bash
npm test
```

Kapsam: saf mantık katmanı (geometri, rota optimizasyonu, simülasyon adımı, telemetri uzlaştırma, drawing store, binary protokol) + Cesium'a bağımlı olmayan React hook'ları. Cesium'a doğrudan dokunan hook'lar/bileşenler (viewer kurulumu, çizim katmanları) otomatik test kapsamı dışıdır — bunlar için `npm run dev` ile manuel/görsel doğrulama gerekir.
