# İHA Yer Kontrol Sistemi
## Kullanım, İş Akışı ve Teknik Mimari Kılavuzu

**Hazırlayan:** ........................................  
**Kurum / Staj:** ........................................  
**Tarih:** 7 Ağustos 2026  
**Sürüm:** 1.0  

---

## İçindekiler

1. [Doküman özeti](#1-doküman-özeti)  
2. [Hızlı başlangıç](#2-hızlı-başlangıç)  
3. [Sistem mimarisi](#3-sistem-mimarisi)  
4. [Klasör ve dosya rehberi](#4-klasör-ve-dosya-rehberi)  
5. [Arayüz kullanım kılavuzu](#5-arayüz-kullanım-kılavuzu)  
6. [Uçuş iş akışları](#6-uçuş-iş-akışları)  
7. [Uçuş fazları ve durumlar](#7-uçuş-fazları-ve-durumlar)  
8. [Çizim, harita ve kümeleme](#8-çizim-harita-ve-kümeleme)  
9. [Teknik fonksiyon rehberi](#9-teknik-fonksiyon-rehberi)  
10. [Sorun giderme](#10-sorun-giderme)  
11. [Geliştiriciye devir notları](#11-geliştiriciye-devir-notları)  
12. [Kontrol listeleri ve ekler](#12-kontrol-listeleri-ve-ekler)

---

# 1. Doküman özeti

Bu proje, İHA filosunun harita üzerinden izlenmesi, görev planlanması, çizim yapılması ve komutlandırılması için geliştirilmiş bir Yer Kontrol Sistemi (GCS) uygulamasıdır. Arayüz React 19 ve CesiumJS ile; görev planlama ve uçuş simülasyonu Python/FastAPI tabanlı kinematik backend ile çalışır. İsteğe bağlı MAVLink gateway yolu, gerçek araç veya SITL bağlantısını destekler.

**Hedef kullanıcılar:** operatör, görev planlayıcısı, test personeli ve projeyi devralacak geliştirici.

**Temel yetenekler:**

- Uçak/fleet tanımlama, GCS ve başlangıç bölgesi atama.
- Haritada tekli/çoklu uçak seçimi, görev gönderme, rota düzenleme ve RTB.
- Taksi, kalkış, tırmanış, rota, hedefe gitme, loiter, sürü ve acil dalış iş akışları.
- Yasak bölge, başlangıç bölgesi, rota ve ölçüm çizimi.
- Cesium 2.5D haritada arazi, havaalanı, katman, telemetri ve görev geçmişi görünümü.

> **Görsel 1 - Genel ekran**  
> **Eklenecek görüntü:** Uygulama açıkken sol panel, harita, seçili uçak komut çubuğu ve alt durum çubuğu aynı karede görünsün.  
> **İşaretlenecek alanlar:** Sol araç çubuğu, harita, seçili uçak, komut çubuğu, sağ detay paneli, alt durum çubuğu.  
> **Açıklama:** Operatörün ana çalışma alanını tanıtır.

# 2. Hızlı başlangıç

## 2.1 Gereksinimler

| Araç | Öneri | Doğrulama |
|---|---|---|
| Python | 3.11+ | `python --version` |
| Node.js | 20+ | `node --version` |
| npm | Node ile birlikte | `npm --version` |
| PowerShell | Windows PowerShell 5.1+ | Yerleşik |

## 2.2 İlk kurulum

```powershell
cd Code/backend
python -m venv .venv
.venv\Scripts\pip install -r kinematik\requirements.txt

cd ..\frontend
npm install
```

Geliştirme için `Code/frontend/.env.local` dosyasına aşağıdakileri ekleyin:

```dotenv
VITE_TELEMETRY_ENGINE=backend
VITE_BACKEND_API_URL=http://127.0.0.1:8000
VITE_BACKEND_WS_URL=ws://127.0.0.1:8000
```

## 2.3 Çalıştırma

Kök dizinden en kısa yöntem:

```powershell
powershell -ExecutionPolicy Bypass -File .\dev.ps1
```

Bu komut backend'i `http://127.0.0.1:8000`, frontend'i `http://localhost:5173` adresinde başlatır. Tarayıcıda frontend'i açın. Görev paketlerini incelemek için `http://127.0.0.1:8000/debug/missions` kullanılabilir.

## 2.4 İlk 10 dakikalık örnek görev

1. Fleet panelinden konumu tanımlı bir uçağı görünür hale getirin.
2. Bir GCS ve bir başlangıç bölgesi oluşturup uçağa atayın.
3. Uçağı seçin; komut çubuğunun açıldığını doğrulayın.
4. Gerekliyse **Taxi**, sonra **Takeoff** ile kalkış rotası tanımlayın.
5. Uçuş fazı `AIRBORNE` veya `CLIMBING` olduğunda **Route** ya da **Go to Point** ile hedef gönderin.
6. Uçak son noktaya ulaştığında **Hold Position** ile bekleme veya **RTB** ile atanmış GCS'ye dönüş isteyin.

> **Dikkat:** Backend, uçuş fazına göre bazı komutları reddeder. Yerdeki uçak için önce taksi/kalkış akışı izlenmelidir.

# 3. Sistem mimarisi

```mermaid
flowchart LR
  O[Operatör] --> UI[React / Cesium arayüzü]
  UI --> Hooks[React hooks: seçim, çizim, görev]
  Hooks --> API[FastAPI /plan API]
  API --> Planner[UAV rota planlayıcı]
  API --> Sim[50 Hz kinematik simülasyon]
  Sim --> WS[Mission WebSocket telemetrisi]
  WS --> Adapter[Proxy / DroneStateManager]
  Adapter --> Layer[Cesium uçak ve çizim katmanları]
  Layer --> UI
  UI -. isteğe bağlı .-> Gateway[MAVLink gateway]
  Gateway -.-> Vehicle[Gerçek İHA veya SITL]
```

## 3.1 Komut ve telemetri akışı

```mermaid
sequenceDiagram
  participant Op as Operatör
  participant UI as MapWindow / FormationBar
  participant FE as useBackendTelemetryEngine
  participant BE as FastAPI /plan
  participant Sim as SwarmEngine
  Op->>UI: Uçakları seçer ve komut verir
  UI->>FE: sendRoute / sendRTB / sendLoiter
  FE->>BE: POST /plan
  BE->>Sim: Planlanan görevi oluşturur
  Sim-->>FE: WebSocket telemetrisi
  FE-->>UI: Uçak konumu, görev ve durum güncellemesi
```

## 3.2 Uçuş fazı akışı

Backend'in kalıcı faz kaynağı `Code/backend/kinematik/flight_state.py` dosyasıdır. Faz, görev kimliğinden bağımsız olarak uçak kimliği üzerinde saklanır. Backend `GET /plan/telemetry-extra/{mission_id}` yanıtına `flightState` ve `activeCommandType` ekler; frontend bunları `useBackendTelemetryEngine.js` içinde uçak nesnesine işler.

```mermaid
stateDiagram-v2
  [*] --> GROUNDED
  GROUNDED --> TAXIING: TAXI
  TAXIING --> GROUNDED: taksi tamamlandı
  GROUNDED --> TAKING_OFF: TAKEOFF
  TAKING_OFF --> AIRBORNE: kalkış tamamlandı
  AIRBORNE --> CLIMBING: CLIMB
  CLIMBING --> AIRBORNE: tırmanış tamamlandı
  AIRBORNE --> LOITERING: LOITER / HOLD
  LOITERING --> AIRBORNE: rota veya hedef komutu
  AIRBORNE --> DIVING: IMMEDIATE_DIVE
```

# 4. Klasör ve dosya rehberi

```text
Code/
├─ frontend/                 React + Vite + Cesium uygulaması
│  └─ src/
│     ├─ components/         Ekranlar, paneller, Cesium katmanları
│     ├─ hooks/              UI ile iş mantığını bağlayan hook'lar
│     ├─ engine/             Saf alan/harita/geometri algoritmaları
│     ├─ services/           Telemetri, MAVLink ve depolama adaptörleri
│     ├─ store/              Fleet ve çizim durum depoları
│     └─ config/             Merkezi davranış ve limit ayarları
├─ backend/
│  └─ kinematik/             FastAPI, görev planlama, simülasyon
├─ proxy/                    Frontend'in backend/MAVLink adaptörleri
└─ gateway/                  İsteğe bağlı MAVLink byte relay
```

| Dosya / alan | Sorumluluk | Önemli yapı | Dikkat |
|---|---|---|---|
| `frontend/src/components/MapWindow.jsx` | Ana ekranın bileşimi | Harita, seçim, modallar, komut handler'ları | En büyük UI orkestratörüdür; bağımlılıkları bölmeden değiştirmeyin. |
| `components/FormationBar.jsx` | Seçili uçak komut çubuğu | Formasyon, RTB, Hold, Route, Dive | Butonların ön koşulları `commandCapabilities` ile tutarlı olmalıdır. |
| `components/AircraftLayer.jsx` | Cesium uçak ikonları ve kümeler | BillboardCollection, cluster rozetleri | React yerine imperatif Cesium kullanır; performans açısından kritiktir. |
| `components/ZoneDrawLayer.jsx` | Bölge dolgu/kenar çizimi | Yasak ve başlangıç bölgesi | Ground-clamped polygon/line zIndex ilişkisini bozmayın. |
| `components/RouteDrawLayer.jsx` | Görev ve rota çizimi | Preview, waypoint, hit target | Rota çizimi ile görev planı aynı şey değildir; backend yolu yeniden örnekleyebilir. |
| `components/MeasureLayer.jsx` | Mesafe/alan/çember ölçümü | Ölçüm çizimleri | Operasyonel bölge ile ölçümü karıştırmayın. |
| `hooks/useBackendTelemetryEngine.js` | Backend motor adaptörü | `dispatchToBackend`, `sendRTB`, WebSocket merge | Kimlik eşlemesi ve mission ownership hassastır. |
| `hooks/useSelection.js` | Tekli/çoklu seçim | `selectAircraft`, `toggleMany` | Seçim referansı hot-path'te kullanılır. |
| `engine/clustering.js` | Ekran uzayı kümeleme | `groupByScreenGrid` | Zincirleme birleşim büyük kümeler yaratabilir. |
| `engine/fleetReconciliation.js` | Fleet tanımı + canlı telemetri birleşimi | `isAirborneAircraft` | Bağlantı durumu ile uçuş fazı ayrı kavramlardır. |
| `services/telemetryReconciler.js` | MAVLink alanlarını uçak durumuna dönüştürür | Konum, hız, landed state | Birimler ve irtifa datumları korunmalıdır. |
| `config/index.js` | Ortak limit ve görünüm ayarları | Telemetri, cluster, UI limitleri | Davranış değişikliği test edilmeden yapılmamalıdır. |
| `backend/kinematik/routes.py` | REST/WS uç noktaları | `/plan`, telemetry-extra | Frontend/backend sözleşmesinin ana noktasıdır. |
| `backend/kinematik/flight_state.py` | Faz geçiş kuralları | `check_command_legal`, `transition` | Güvenlik ve komut ön koşulları burada bulunur. |
| `backend/kinematik/physics.py` | Uçuş fiziği | `SwarmEngine`, `is_finished` | Görev sonu/loiter/RTB davranışını etkiler. |

# 5. Arayüz kullanım kılavuzu

## 5.1 Sol menü ve araçlar

**Amaç:** Fleet, çizim, katman ve ayar araçlarına erişmek.

> **Görsel 2 - Sol menü**  
> **Eklenecek görüntü:** Sol panel açıkken araç kategorileri ve seçili araç görünsün.  
> **İşaretlenecek alanlar:** Seçim, çizim, ölçüm, fleet ve ayar düğmeleri.  
> **Açıklama:** Harita etkileşim modlarının giriş noktasıdır.

| Araç | Ne zaman kullanılır | Ön koşul | Sonuç / uyarı |
|---|---|---|---|
| Select | Uçak veya harita nesnesi seçmek | Harita açık | Tık tekli seçer; Ctrl/Shift ile seçime ekler; sürükleme kutu seçimi yapar. |
| Route | Uçuş rotası çizmek | Uçak seçili ve uygun fazda | Waypoint'ler girilir, onayla görev planına gönderilir. |
| Zone | Operasyon alanı çizmek | En az 3 köşe | No-Fly veya Staging Zone türü seçilir. |
| Measure | Mesafe/alan ölçmek | Yok | Operasyonel komut göndermez. |
| Layers | Katman görünürlüğünü değiştirmek | Yok | Uçak kümeleri, havaalanları, etiketler vb. açılıp kapanır. |

**Sık hata:** Çizim modundayken uçak seçmeye çalışmak. Önce aktif çizim aracını iptal edin veya **Select** aracına dönün.

## 5.2 Harita, seçim ve kamera

Harita Cesium 2.5D görünümünü kullanır. Sol tık seçim/çizim, orta tuş sürükleme pan, sağ tık araç iptali veya bağlam işlemleri için kullanılır. Haritadaki uçaklar `AircraftLayer.jsx`, seçim davranışı `useLeftClickTool.js` ve `useSelection.js` tarafından yönetilir.

| İşlem | Kullanım | Beklenen sonuç |
|---|---|---|
| Sol tık | Select modunda uçak ikonuna tıkla | Tek uçak seçilir, ayrıntı paneli açılır. |
| Ctrl/Shift + sol tık | Birden fazla uçak seçme | Uçak mevcut seçime eklenir/çıkarılır. |
| Sol tuş sürükleme | Select modunda kutu çizme | Kutunun değdiği uçaklar seçime eklenir. |
| Orta tuş sürükleme | Haritayı kaydırma | Kamera hareket eder; seçim değişmez. |
| Sağ tık | Aktif aracı iptal etme | Çizim veya seçim akışı kapanır. |

## 5.3 Uçak listesi ve ayrıntı paneli

**Amaç:** Uçağın konum, hız, irtifa, batarya, uçuş fazı, rota ve güvenlik verisini incelemek.

Uçak ayrıntı panelindeki durum sırası: geofence/collision alarmı > uçuş fazı > RTB > hareket/idle fallback. `flightState` biliniyorsa gerçek backend fazı gösterilir.

| Bilgi | Anlamı | Kontrol edilecek kaynak |
|---|---|---|
| Flight phase | Fiziksel operasyon durumu | `flight_state.py`, `routes.py` telemetry-extra |
| Active command | Yürütülen komut türü | `activeCommandType` |
| Battery / Fuel | Telemetri veya backend türetilmiş değer | `telemetryReconciler.js`, backend metrics |
| MSL / WGS84 / AGL | İrtifa referansları | `cesiumInteraction.js`, geoid/terrain kaynakları |
| RTB | Atanmış GCS'ye dönüş komutu | `sendRTB`, `assignedGcsId` |

> **Görsel 3 - Uçak detay paneli**  
> **Eklenecek görüntü:** Bir uçak seçiliyken Flight, Mission ve Systems sekmeleri.  
> **İşaretlenecek alanlar:** Flight phase, Active command, Battery, Altitude, Route Status.

## 5.4 Komut çubuğu

Komut çubuğu en az bir uçak seçiliyken görünür. Çoklu seçimde formasyon seçenekleri de çıkar.

| Buton | İşlev | Ön koşul | Beklenen sonuç |
|---|---|---|---|
| MSL Ceiling | Görev için isteğe bağlı irtifa tavanı | Sayısal/geçerli değer | Plan payload'ına görev kısıtı eklenir. |
| Create Swarm | Seçili uçakları sürü haline getirir | En az 2 uçak; fleet yönetim yetkisi | Sürü kaydı oluşturulur. |
| Dive Prediction | Muhtemel dalış etkisini gösterir | Seçim | Simülasyon katmanı açılır/kapanır. |
| Immediate Dive | Acil dik iniş/dalış komutu | Uygun uçuş fazı | Onay sonrası backend komutu gider. |
| Edit Route | Aktif görevin waypoint'lerini düzenler | Aynı aktif göreve ait seçim | Rota düzenleme paneli açılır. |
| Hold Position | Uçağı mevcut konumda loiter'a alır | Uçuşta uçak | Kalan rota iptal edilip bekleme planlanır. |
| RTB | Atanmış GCS'ye döndürür | `assignedGcsId` ve konumu | GCS hedefli `RTB` görevi planlanır. |
| Clear | Seçimi temizler | Seçim | Komut çubuğu kapanır. |

> **Görsel 4 - Komut çubuğu**  
> **Eklenecek görüntü:** Birden çok uçak seçiliyken tüm etiketli komutlar.  
> **İşaretlenecek alanlar:** Formasyon, RTB, Hold, Route, Dive Prediction ve Clear.

## 5.5 GCS ve üs yönetimi

GCS, RTB hedefinin kaynağıdır; uçak `assignedGcsId` ile bir GCS'ye bağlanır. GCS pozisyonu eksikse RTB isteği reddedilir. Başlangıç/staging bölgesi ise yerdeki filo için kapasite ve konum bağlamı sağlar.

**Örnek:** Önce GCS oluşturun, koordinatını kaydedin, uçağa GCS atayın; ardından RTB düğmesini kullanın. RTB'nin hangi üsse yöneldiğini uçak ayrıntısından doğrulayın.

# 6. Uçuş iş akışları

## 6.1 Taksi -> kalkış -> rota

```mermaid
sequenceDiagram
  participant O as Operatör
  participant UI as Arayüz
  participant B as Backend
  O->>UI: Uçağı ve Taxi aracını seçer
  UI->>B: TAXI planı
  B-->>UI: TAXIING telemetrisi
  O->>UI: Takeoff rotasını onaylar
  UI->>B: TAKEOFF planı
  B-->>UI: TAKING_OFF -> AIRBORNE
  O->>UI: Route waypoint'lerini onaylar
  UI->>B: FOLLOW_ROUTE planı
```

**Ön koşullar:** Uçak konumu tanımlı, GCS/başlangıç bilgisi operasyon politikasına uygun, backend bağlantısı açık olmalıdır.

**Başarısızlıklar:**

- Faz `GROUNDED` iken rota komutu reddedilirse kalkış akışını tamamlayın.
- Planlama hatasında, çizilen rota ile backend'in kabul ettiği rota farklı olabilir; görev geçmişi ve backend hata mesajını inceleyin.
- Tüm uçakların aynı görevin parçası olmadığı seçimlerde rota düzenleme kullanılmamalıdır.

## 6.2 Hedefe gitme ve loiter

1. Havadaki uçağı seçin.
2. Go To Point/Target aracını etkinleştirin veya hedef nesnesini seçin.
3. Hedefi haritada belirleyin.
4. Uçak hedefe ulaştığında beklemesi gerekiyorsa **Hold Position** veya dairesel **Loiter** kullanın.

Teknik olarak `sendToTarget`/`sendLoiter`, `useBackendTelemetryEngine.js` içinden `/plan` isteği oluşturur. Loiter komutu `LOITERING` fazına geçebilir.

## 6.3 RTB

1. Uçağın atanmış bir GCS'si olduğundan emin olun.
2. GCS'nin geçerli `[lat, lon]` konumu bulunduğunu doğrulayın.
3. Uçağı seçin ve **RTB** düğmesine basın.
4. Sistem uçakları GCS'ye göre gruplar ve her GCS için ayrı RTB görevi yollar.
5. Detay panelinde aktif komut türünün RTB olduğunu doğrulayın.

**Önemli:** Normal rota sonu otomatik RTB anlamına gelmez. RTB, açık bir komutla atanmış GCS konumuna planlanır.

## 6.4 Sürü ve formasyon

Birden çok uçak seçildiğinde Echelon Right, Column, V-Formation, Crescent ve Wall formasyonları görünür. Formasyon geometri mantığı `services/TelemetryData.js` içindeki `getFormationOffsets` ile tanımlanır. Sürü oluşturma/katılma/ayrılma işlemleri backend komut faz kurallarına bağlıdır.

# 7. Uçuş fazları ve durumlar

| Faz | Tanım | İzinli örnek komut | Sonraki durum |
|---|---|---|---|
| GROUNDED | Uçak yerde | Taxi, Takeoff | TAXIING, TAKING_OFF |
| TAXIING | Yer hareketi | Taksi akışına bağlı | GROUNDED |
| TAKING_OFF | Taahhüt edilmiş kalkış manevrası | Yeni uçuş komutu verilmemeli | AIRBORNE |
| AIRBORNE | Normal seyir/uçuş | Route, Goto, RTB, Loiter, Climb | CLIMBING, LOITERING, DIVING |
| CLIMBING | İrtifa değiştirme | Uçuş komutları | AIRBORNE/LOITERING |
| LOITERING | Bekleme/orbit | Rota, hedef, RTB | AIRBORNE |
| DIVING | Acil dalış | Tamamlanana kadar yeni komut verilmemeli | AIRBORNE veya terminal durum |
| RTB | Ayrı fiziksel faz değil, aktif komut türü | GCS'ye yönelim | AIRBORNE veya görev sonu |

**Tasarım notu:** `RTB`, faz değil komut bağlamıdır. Aynı `AIRBORNE` fazındaki normal rota ile RTB'yi ayırmak için `activeCommandType` kullanılır.

# 8. Çizim, harita ve kümeleme

## 8.1 Bölge ve rota çizimi

- `ZoneDrawLayer.jsx`: No-Fly Zone ve Staging Zone poligonlarını çizer.
- `RouteDrawLayer.jsx`: Açık rota yollarını, waypoint'leri ve canlı önizlemeyi çizer.
- `MeasureLayer.jsx`: Mesafe, alan ve çember ölçümlerini çizer.
- `drawingLineStyle.js`: Kenar kalınlığı, kesik çizgi ve z-index için ortak kaynaktır.

Bölge kenarları zemin üzerinde kalacak şekilde `clampToGround` kullanır. Dolgu ve kenar ayrı entity olarak çizilir; bu nedenle kenar okunurluğu polygon `outline` özelliğine değil polyline katmanına bağlıdır.

## 8.2 Bölge türleri

| Tür | Renk | Kullanım |
|---|---|---|
| No-Fly Zone | Kırmızı | Rota planlamada kaçınılması gereken alan |
| Staging Zone | Mavi / taralı | Uçakların kalkış öncesi veya iniş sonrası konum alanı |

> **Görsel 5 - Çizim katmanları**  
> **Eklenecek görüntü:** Aynı haritada kırmızı No-Fly Zone, mavi Staging Zone, rota ve ölçüm çizimi.  
> **İşaretlenecek alanlar:** Dolgu, opak kenar, vertex işaretleri, rota waypoint'leri.

## 8.3 Uçak kümeleme

`engine/clustering.js`, ekran piksel mesafesine göre yakın uçakları Union-Find ile gruplar. `AircraftLayer.jsx`, minimum üye sayısı ve histerezis ile tekil billboard'ları gizleyip rozet oluşturur.

**Operatör notu:** Küme, uçak sayısını sadeleştirir; tekil uçak seçimi/incelemesi gerekiyorsa daha fazla yakınlaşın veya kümeleri katman ayarlarından kapatın.

# 9. Teknik fonksiyon rehberi

| Fonksiyon / yapı | Dosya | Girdi -> çıktı | İş akışındaki rol |
|---|---|---|---|
| `dispatchToBackend` | `hooks/useBackendTelemetryEngine.js` | Noktalar, seçim, komut türü -> `/plan` sonucu | Tüm backend görevlerinin merkezi dağıtıcısıdır. |
| `sendRTB` | Aynı dosya | Seçili uçaklar -> GCS bazlı RTB görevleri | `assignedGcsId` çözümleyerek hedef belirler. |
| `groupByScreenGrid` | `engine/clustering.js` | Ekran noktaları -> grup dizileri | Gerçek piksel yakınlığına göre kümeler. |
| `isAirborneAircraft` | `engine/fleetReconciliation.js` | Uçak -> boolean | Faz biliniyorsa gerçek airborne fazlarını kullanır. |
| `aircraftDisplayHeight` | `engine/cesiumInteraction.js` | Uçak + viewer -> metre | Harita ve seçimde aynı görünür irtifayı sağlar. |
| `check_command_legal` | `backend/kinematik/flight_state.py` | Uçaklar + komut -> hata/yok | Faz geçişi yasal mı kontrol eder. |
| `transition` / `settle` | Aynı dosya | Komut/faz -> yeni kalıcı durum | Komut kabulü ve fizik tamamlanmasını ayırır. |
| `SwarmEngine.is_finished` | `backend/kinematik/physics.py` | İç durum -> boolean | Görev WebSocket kapanışı ve terminal durum için kullanılır. |

Örnek pseudo-code:

```text
seçili uçakları çözümle
her uçak için faz ve ön koşulu doğrula
hedef/waypoint'lerden plan isteği oluştur
backend planı kabul ederse mission ownership kaydet
WebSocket telemetrisini uçak nesneleriyle birleştir
harita billboard, rota ve durum panelini güncelle
```

# 10. Sorun giderme

| Belirti | Muhtemel neden | Kontrol / çözüm |
|---|---|---|
| Uçak görünmüyor | Uçak disabled, konum yok veya telemetri gelmiyor | `fleetReconciliation.js`, Fleet kaydı, backend WS bağlantısı. |
| Uçak seçilemiyor | Select modu kapalı veya küme altında | Select aracını açın; yakınlaşın; cluster katmanını kapatın. |
| Çizim kenarı saydam | Zemin çizgisi uzak ölçekte inceliyor | `drawingLineStyle.js` çizgi genişliği ve `ZoneDrawLayer.jsx` alt konturu kontrol edin. |
| RTB çalışmıyor | `assignedGcsId` veya GCS konumu eksik | Uçak ve GCS kaydını doğrulayın. |
| Uçak yanlış fazda | Poll gecikmesi veya motor farkı | `flightState`, `activeCommandType`, telemetry-extra yanıtını kontrol edin. |
| Rota gönderilemiyor | Faz komut için uygun değil | Önce kalkış/tırmanış akışını tamamlayın; backend 409 mesajını okuyun. |
| Harita/terrain yüklenmiyor | Sağlayıcı veya ağ sorunu | `cesiumProviders.js`, bölge filtresi ve tarayıcı ağ kayıtlarını inceleyin. |

# 11. Geliştiriciye devir notları

## Kritik sözleşmeler

1. Frontend koordinatı çoğunlukla `[lat, lon]`; Cesium dönüşümünde sıralama dikkatle korunmalıdır.
2. Cesium iç yüksekliği WGS84 ellipsoid, operatör MSL değeri EGM96 referanslıdır.
3. Backend uçak kimliği ile mission-içi sysid farklı olabilir; `client_aircraft_ids` eşlemesi korunmalıdır.
4. React hot-path'te uçak entity'leri yeniden oluşturulmamalı; `AircraftLayer.jsx` koleksiyonları imperatif günceller.
5. Uçuş fazı backend otoritesindedir; frontend faz uydurmamalı veya bağlantı durumunu faz yerine kullanmamalıdır.

## Test komutları

```powershell
cd Code/frontend
npm test
npm run lint
npm run build

cd ..\backend
.venv\Scripts\python -m pytest kinematik\tests
```

## Değişiklik öncesi kontrol

- Komut tipi eklendiyse backend validation, `flight_state.py`, frontend komut düğmesi ve timeline tanımını birlikte güncelleyin.
- Yeni çizim türünde zIndex, hit target, geometri doğrulama ve clamp-to-ground davranışını test edin.
- Telemetri alanı eklenirse proxy/adaptör, frontend merge ve UI fallback'lerini birlikte inceleyin.
- İlgisiz, kullanıcıya ait çalışma ağacı değişikliklerini geri almayın.

# 12. Kontrol listeleri ve ekler

## Yeni kullanıcı kontrol listesi

- [ ] Frontend ve backend adresleri açılıyor.
- [ ] Fleet'te en az bir uçak görünür.
- [ ] Uçak seçimi ve detay paneli çalışıyor.
- [ ] GCS ve başlangıç bölgesi tanımlı.
- [ ] Katman görünürlüğü kontrol edildi.

## Operatör görev öncesi kontrol listesi

- [ ] Doğru uçaklar seçili.
- [ ] Flight phase ve aktif komut doğrulandı.
- [ ] GCS ataması ve RTB hedefi doğrulandı.
- [ ] Yasak bölgeler/çizimler kontrol edildi.
- [ ] İrtifa tavanı ve görev rotası gözden geçirildi.
- [ ] Batarya, link, risk ve geofence uyarıları değerlendirildi.

## Geliştirici kod değişikliği kontrol listesi

- [ ] Birim testleri çalıştı.
- [ ] Lint ve build denendi.
- [ ] Cesium haritada görsel doğrulama yapıldı.
- [ ] Backend hata yanıtları kullanıcı mesajına dönüştürüldü.
- [ ] Faz, komut ve mission durumları birbirinden ayrıldı.
- [ ] Dosya yolları ve dokümantasyon güncellendi.

## Ekran görüntüsü çekim listesi

1. Genel ana ekran.
2. Sol araç menüsü.
3. Seçili uçak ayrıntı paneli.
4. Çoklu seçim komut çubuğu.
5. No-Fly Zone ve Staging Zone örneği.
6. Rota çizim önizlemesi ve onay ekranı.
7. GCS/fleet atama ekranı.
8. Flight phase `AIRBORNE` ve `RTB` örnekleri.
9. Görev geçmişi/zaman çizelgesi.
10. Katman görünürlük ayarları.

## Terimler

| Terim | Açıklama |
|---|---|
| GCS | Ground Control Station; RTB hedefi ve yer kontrol istasyonu. |
| RTB | Return To Base; atanmış GCS'ye dönüş komutu. |
| MAVLink | İHA telemetrisi ve komutlaşmasında kullanılan protokol. |
| Cesium | 3B/2.5B harita ve coğrafi görselleştirme kütüphanesi. |
| Loiter | Uçağın belirli konum/yörüngede beklemesi. |
| Staging Zone | Kalkış öncesi veya iniş sonrası uçak konum alanı. |

## Kısa yönetici özeti

Sistem, harita tabanlı İHA görev planlaması için React/Cesium arayüzünü FastAPI tabanlı rota planlama ve uçuş simülasyonu ile birleştirir. Operatör, uçakları seçip uçuş fazına uygun komutlar verir; backend planı üretir ve telemetriyi WebSocket üzerinden geri iletir. Güvenli kullanım için GCS ataması, uçuş fazı, yasak bölgeler, irtifa ve görev sonu davranışı her görevden önce doğrulanmalıdır.