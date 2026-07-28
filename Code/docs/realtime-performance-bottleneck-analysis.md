# Gerçek Zamanlı Performans ve Darboğaz Analizi

## Amaç ve kapsam

Bu rapor, 27 Temmuz 2026 tarihinde çalışan yerel sistem üzerinde, kodu veya çalışma ayarlarını değiştirmeden yapılan ilk canlı ölçüme dayanır. Hedef; planlama gecikmesi ile gerçek zamanlı telemetri akışındaki darboğazları ayırmak ve sonraki profil alma çalışmasının ölçüm planını belirlemektir.

Ölçüm kapsamı:

- Backend: FastAPI/Uvicorn, 127.0.0.1:8000
- Frontend: Vite/React, 127.0.0.1:5180
- Aktif yük: 4 mission ve toplam 23 aircraft
- Telemetri taşıması: MAVLink v2 binary WebSocket
- Planlama altyapısı: SkyPath, canonical SQLite veri deposu

## Yönetici özeti

İlk canlı örnek, o tarihte 50 Hz hedefle çalışan telemetri kanalının yaklaşık 30.45 Hz ürettiğini gösterdi. Bu ölçümden sonra ürün kararıyla simülasyon 50 Hz bırakılmış, arayüz telemetrisi 10 Hz olarak sınırlandırılmıştır. Yeni ayarın canlı hızı ayrıca doğrulanmalıdır.

Planlama tarafında iki ayrı maliyet var: ilk veri/terrain ısınması pahalı; ayrıca planlama tek işçi ve global kilit ile seri çalışıyor. Uzun rotalarda üretilen rota verisinin yüzlerce KB seviyesine çıkması hesaplama, serileştirme, WebSocket gönderimi ve frontend çizim maliyetini de büyütüyor.

Canlı örnekte backend ana sürecinin CPU kullanımı yaklaşık yüzde 10.6, çalışma seti yaklaşık 144.6 MiB idi. Bu örnekte makine genel CPU doygunluğu kanıtlanmadı. Birincil şüphe; tek işçili kritik yol, veri ısınması ve olay döngüsü içindeki zamanlama maliyetidir.

## Canlı ölçüm sonuçları

### Telemetri WebSocket örneği

5.025 saniyelik gerçek WebSocket örneği, aktif bir mission üzerinden alındı:

| Metrik | Sonuç | Hedef / yorum |
| --- | ---: | --- |
| Alınan frame | 154 | 5.025 sn örnek |
| Etkin yayın hızı | 30.45 Hz | Eski 50 Hz hedefi; yeni UI hedefi 10 Hz |
| Ortalama frame boyutu | 524 bayt | Bu yükte ılımlı |
| p50 frame aralığı | 33.274 ms | Eski 20 ms hedefi; yeni UI hedefi yaklaşık 100 ms |
| p95 frame aralığı | 35.028 ms | Kararlı fakat yavaş |
| En yüksek frame aralığı | 38.441 ms | Kısa örnekte büyük sıçrama yok |

Sonuç: Akış düzensiz bir patlama şeklinde değil, yaklaşık 33 ms periyotta kararlı biçimde çalışıyor. Nominal 20 ms uyku, gerçek gönderim çevrimine dönüşmüyor.

### Backend işlem anlık görüntüsü

| İşlem | CPU | Working set | Yorum |
| --- | ---: | ---: | --- |
| Ana backend süreci | yaklaşık %10.6 | yaklaşık 144.6 MiB | Ölçüm anında CPU doygunluğu yok |
| Planner child process | yaklaşık %0 | yaklaşık 8.4 MiB | Örnek sırasında aktif hesap yok |

Makinede kullanılabilir RAM yaklaşık 2.49 GiB idi. Büyük raster/veri sayfası açılışları ve aynı anda çalışan araçlar, özellikle soğuk başlangıçta gecikmeyi artırabilir.

### Planlama süresi örnekleri

| Mission türü | Aircraft | Planlama süresi | Rota çıktısı | Yorum |
| --- | ---: | ---: | ---: | --- |
| Kısa/orta örnek | 9 | 43.004 sn | yaklaşık 6.4 KB | Soğuk başlangıç veya sıra beklemesi olası |
| Kısa örnek | 2 | 0.653 sn | yaklaşık 5.6 KB | Sıcak veri ile kabul edilebilir |
| Uzun örnek | 8 | 21.575 sn | yaklaşık 380 KB | Hesaplama ve çıktı yoğun |
| Uzun örnek | 4 | 24.385 sn | yaklaşık 383 KB | Hesaplama ve çıktı yoğun |

Backend health ölçümünde 80 terrain tile için yaklaşık 36.02 sn sıcaklık/başlangıç maliyeti görüldü. Bu, arkadaş bilgisayarındaki 10 sn altı sonuç ile bu makinedeki yaklaşık 1 dakika hissi arasındaki farkı açıklayabilecek güçlü bir adaydır.

## Tespit edilen darboğazlar

### B1 - Eski 50 Hz arayüz telemetrisi hedefi sürdürülebilir değildi

Kanıt seviyesi: yüksek.

Önceki yapılandırmada simülasyon tick değeri ve WebSocket yayın döngüsü 20 ms idi; canlı akışın p50 değeri ise 33.27 ms oldu. Bu nedenle WebSocket UI yayını 100 ms veya 10 Hz olarak ayrıldı. Simülasyon ana döngüsü 20 ms veya 50 Hz kalır.

Etkisi:

- Haritadaki uçak hareketi hedeflenenden daha az akıcı görünür.
- Yük arttıkça gecikme birikir ve komut geri bildirimi geç görünür.
- Frontend her frame için ağır state veya render işi yapıyorsa uçtan uca deneyim daha da kötüleşir.

Doğrulama:

- Her tick için tick_start, simulation_update, mavlink_encode, websocket_send ve sleep sonrası uyanma sürelerini ölçün.
- Her bağlantı için mesaj sayısı, byte/s, send süresi ve geciken tick sayısını yayınlayın.
- 1, 5, 10, 25 ve 50 aircraft yüklerinde en az 60 sn p50, p95, p99 jitter ölçün.

### B2 - Soğuk veri/terrain başlangıcı

Kanıt seviyesi: yüksek.

80 tile için 36.02 sn görülen başlangıç maliyeti, ilk planlamanın 43 sn sürmesi ile uyumludur. Canonical SQLite deposu, terrain tile erişimi, disk önbelleği ve olası raster dönüşümleri ilk istekte pahalıdır.

Etkisi:

- İlk komut kullanıcıya sistem bozulmuş gibi görünebilir.
- Aynı rotanın ikinci çalıştırması çok daha hızlı olabilir; karşılaştırmalar bu yüzden yanıltıcıdır.

Doğrulama:

- Backend başlatıldıktan sonra health, warmup ve ilk üç planlama süresini ayrı kaydedin.
- Windows Resource Monitor ile disk active time, disk queue length, page faults ve working set'i kaydedin.
- Canonical DB ve terrain klasörünün yerel NVMe üzerinde olduğunu doğrulayın.

### B3 - Planlamanın tek işçi ve global kilit ile serileşmesi

Kanıt seviyesi: yüksek.

Planlama kodu ProcessPoolExecutor max_workers=1 kullanıyor ve global planning_lock içeriyor. Aynı anda iki rota komutu gelse bile ikincisi bekler; bu bilinçli seri çalışma toplam kullanıcı süresini artırır.

Etkisi:

- Bir uzun planlama sırasında kısa planlama da kuyruğa girer.
- Çoklu aircraft veya çoklu mission senaryolarında kuyruk gecikmesi hesap süresinden büyük hale gelebilir.

Doğrulama:

- Her planlama isteğine queue_enter, execution_start, execution_end zaman damgaları ekleyin.
- Response içine queue_wait_ms, planning_compute_ms, serialization_ms alanlarını ekleyin.
- Aynı anda 1, 2, 4 ve 8 plan isteği göndererek kuyruk gecikmesi grafiği üretin.

Not: İşçi sayısını artırmak doğrudan uygulanmamalıdır. SkyPath veri erişimi, RAM tüketimi, SQLite eşzamanlılığı ve süreç başına terrain belleği önce ölçülmelidir.

### B4 - Uzun rotalarda büyük çıktı ve yoğun geometri

Kanıt seviyesi: orta-yüksek.

Uzun rotalarda yaklaşık 380 KB rota çıktısı gözlendi. Bu yalnızca planner CPU maliyeti değildir; serileştirme, socket aktarımı, frontend belleği ve Cesium polyline güncellemesi de maliyete eklenir.

Doğrulama:

- Ham nokta sayısını, sadeleştirme sonrası nokta sayısını ve paket byte sayısını ayrı ölçün.
- Frontend'de rota alınması ile Cesium çiziminin tamamlanması arasındaki süreyi performance.mark ile ölçün.
- Toleranslı polyline sadeleştirme veya sabit maksimum nokta sayısını A/B test edin.

### B5 - Uçtan uca gözlemlenebilirlik eksikliği

Kanıt seviyesi: kesin.

Kullanıcı komutunun frontend zamanı, backend kuyruğu, planner hesaplaması, WebSocket yayını ve Cesium render zamanı aynı trace üzerinde ilişkilendirilmiyor. Bu nedenle gecikmenin hangi katmanda hissedildiği tek bakışta görülemiyor.

## Henüz kanıtlanmamış noktalar

- Frontend React render maliyeti ve Cesium frame rate.
- WebSocket send çağrılarının backpressure üretip üretmediği.
- SQLite sorgu süresi ile terrain/raster disk okuma süresinin payı.
- Python garbage collection duraklamaları.
- Antivirüs taraması, güç planı veya başka süreçlerin disk ve RAM baskısı.
- Çoklu WebSocket istemcisinin telemetri hızına etkisi.

Bu maddeler için doğrudan metrik eklenmeden kök neden ilan edilmemelidir.

## Önerilen enstrümantasyon

Backend tarafında her komut için benzersiz trace_id üretin ve şu aşamaları aynı trace ile loglayın:

~~~text
command_received
command_validated
queue_enter
planning_started
terrain_loaded
planning_finished
route_serialized
response_sent
telemetry_first_frame
~~~

Her aşamada monotonic clock kullanın. Log alanları en az trace_id, mission_id, aircraft_count, route_distance_m, waypoint_count, queue_wait_ms, compute_ms, db_ms, terrain_ms, serialize_ms, response_bytes ve error_code içermelidir.

Telemetri için saniyelik aggregate metrikler:

- telemetry_target_hz, telemetry_actual_hz
- telemetry_interval_ms_p50, p95, p99
- telemetry_frame_bytes_avg ve bytes_per_second
- websocket_client_count
- websocket_send_ms_p50, p95
- late_tick_count ve max_tick_lag_ms

Frontend için performance.mark ile command click, HTTP request start/end, route accepted, first telemetry received, Cesium route rendered ve Cesium aircraft rendered zamanlarını ölçün.

## Test matrisi

| Senaryo | Amaç | Başarı kriteri |
| --- | --- | --- |
| Soğuk başlangıç, ilk kısa rota | Başlangıç maliyetini ayırmak | İlk planlama ve tile yükü ayrı raporlanır |
| Sıcak başlangıç, aynı kısa rota | Cache etkisini görmek | Hesap süresi tekrarlanabilir olur |
| 1, 5, 10, 25, 50 aircraft | Telemetri ölçeklenmesi | p95 frame aralığı hedefe yakın kalır |
| 1, 2, 4, 8 eşzamanlı plan | Kuyruk etkisi | queue_wait_ms görünür ve kabul edilir |
| Kısa, orta, uzun rota | Geometri/çıktı etkisi | Nokta sayısı ve byte maliyeti bilinir |
| Tek ve çoklu browser client | WebSocket fan-out etkisi | Her istemci için jitter ölçülür |
| 30 dakikalık soak test | Bellek sızıntısı ve drift | RSS, p99 jitter ve hata sayısı stabil kalır |

Her senaryoyu en az üç kez çalıştırın; ilk çalışma soğuk, diğerleri sıcak olarak etiketlensin. Ortalama yanında p95 ve p99 raporlanmalıdır.

## Önceliklendirilmiş aksiyon planı

1. Telemetri tick ve WebSocket gönderim süresi metriklerini ekleyin. Yeni 10 Hz UI hedefinin p95 değerini ve 50 Hz simülasyon tick gecikmesini ayrı doğrulayın.
2. Başlangıçta kontrollü terrain/cache warmup uygulayın ve kullanıcıya warmup durumunu gösterin.
3. Planlama kuyruğunu görünür hale getirin; bekleme ile gerçek hesaplama süresini ayırın.
4. Uzun rota çıktılarında sadeleştirme/örnekleme politikasını ölçümlü olarak değerlendirin.
5. CPU, RAM, disk ve frontend render metriklerini tek trace veya dashboard üzerinde birleştirin.
6. Bu ölçümlerden sonra worker sayısı, batch planlama veya mimari değişiklik kararını verin.

## Başarı eşikleri

- UI telemetrisi: tek mission altında 10 Hz etrafında, p95 frame aralığı 130 ms veya daha düşük; simülasyon ticki ayrı olarak 50 Hz hedefini korur.
- Planlama: sıcak kısa rota için p95 10 sn altı; uzun rota için mesafe ve nokta sayısına göre açık SLA.
- Kuyruk: kullanıcıya queue_wait_ms görünür; kısa iş, uzun iş arkasında belirsiz şekilde beklemez.
- Stabilite: 30 dk soak testinde artan RSS, sürekli büyüyen gecikme veya WebSocket kopması yok.

## Sonuç

En güçlü ilk bulgu, eski 50 Hz arayüz telemetrisi hedefinin yaklaşık 30 Hzde kaldığıydı. Bu nedenle simülasyon 50 Hz korunurken UI telemetrisi 10 Hze ayrıldı. Planlama gecikmesinde soğuk terrain/veri yükü ve tek işçi/global kilit belirleyici görünmektedir. Yeni ayar canlı ölçülmeli; ardından bu rapordaki test matrisiyle her iyileştirme değerlendirilmelidir.

## Uygulanan ayrıştırma ve canlı doğrulama

27 Temmuz 2026 tarihinde performans bulgusuna göre aşağıdaki ayrıştırma uygulandı:

- Simülasyon ve fizik ana döngüsü: 20 ms veya 50 Hz olarak korundu.
- MAVLink WebSocket UI telemetrisi: 100 ms veya 10 Hz olarak sınırlandırıldı.
- JSON debug telemetrisi: 100 ms veya 10 Hz olarak sınırlandırıldı.

Yeni ayar, tek aircraft içeren kısa bir test mission üzerinde doğrudan MAVLink WebSocket ile ölçüldü:

| Metrik | Sonuç |
| --- | ---: |
| Alınan frame | 25 |
| Örnek süresi | 2.491 sn |
| Etkin yayın hızı | 9.64 Hz |
| p50 frame aralığı | 100.976 ms |
| p95 frame aralığı | 123.284 ms |
| En yüksek frame aralığı | 125.589 ms |
| Ortalama frame boyutu | 131 bayt |

Bu ölçüm, UI telemetrisinin 10 Hz hedefinde çalıştığını doğrular. Simülasyonun 50 Hz gerçek çevrim süresi, sim_loop tick metriği eklenerek çoklu aircraft yükünde ayrıca izlenmelidir.
## Aksiyon 1 — Zamanlama metrikleri: uygulama ve sonuç

Backend'e kalıcı depolama veya log yükü oluşturmayan, son 3.000 örneği bellekte tutan `GET /debug/performance` endpoint'i eklendi. Endpoint aşağıdaki ölçümleri p50, p95, p99, ortalama, min ve max olarak döner:

- sim_tick_wall_ms ve sim_tick_lag_ms
- sim_update_ms
- telemetry_encode_ms, telemetry_send_ms ve telemetry_cycle_ms
- telemetry_interval_ms ve telemetry_frame_bytes

Tek aircraft test mission'ında 120 MAVLink frame üzerinden canlı sonuç:

| Metrik | Sonuç | Değerlendirme |
| --- | ---: | --- |
| UI telemetri hızı | 10.47 Hz | 10 Hz hedefi karşılanıyor |
| UI telemetri aralığı p95 | 123.358 ms | 130 ms kabul eşiği içinde |
| MAVLink kodlama p95 | 0.149 ms | Darboğaz değil |
| WebSocket gönderim p95 | 0.239 ms | Darboğaz değil |
| Telemetri çevrimi p95 | 0.365 ms | Darboğaz değil |
| Simülasyon tick p50 | 31.172 ms | 20 ms veya 50 Hz hedefini karşılamıyor |
| Simülasyon tick p95 | 32.287 ms | Gerçek çevrim yaklaşık 32 Hz |
| Simülasyon güncelleme p95 | 0.102 ms | Fizik hesabı değil, zamanlayıcı beklemesi baskın |

Önemli çıkarım: Bu yükte planlama, MAVLink kodlama veya WebSocket gönderimi simülasyon tick gecikmesinin kök nedeni değildir. `asyncio.sleep(0.02)` çağrısının Windows zamanlayıcısındaki gerçek uyanma davranışı yaklaşık 31–32 ms'dir. 50 Hz fizik gereksinimi gerçek ise, yüksek çözünürlüklü zamanlayıcı veya farklı bir zamanlama stratejisi kontrollü olarak değerlendirilmelidir.
## Aksiyon 2 ve 3 — Sıralı warmup ve planlama kuyruğu

### Sıralı warmup

Ana backend ve planner worker ayrı process'lerdir; her birinin cache/JIT ısınması bağımsızdır. Önceki yapı worker'ı ilk gerçek plan isteği ile başlattığı için bu başlangıç maliyeti kullanıcı komutuna yansıyordu. Yeni akış şudur:

1. Backend açılışında ana SkyPath cache warmup başlar.
2. Ana warmup terminal duruma gelince tek planner worker probe işiyle başlatılır ve worker initializer kendi cache/JIT ısınmasını tamamlar.
3. `GET /health` içinde `global_planner.warm` ve `global_planner.worker_warm` ayrı raporlanır.
4. İki durum da `READY` olmadan gönderilen plan kabul edilir fakat worker kuyruğunda bekleyebilir; frontend bu durumu health/status ile gösterebilir.

Canlı doğrulama: ana warmup 15.49 sn, worker warmup 26.75 sn sonunda READY oldu. Bundan sonra kısa plan 1.123 sn yerine sonraki kontrol testinde 0.59 sn civarı toplam hesaplama süresine indi. Bu değişiklik ilk komutu hızlandırmaktan çok, soğuk başlangıç maliyetini görünür ve kontrollü hale getirir.

### Kuyruk ve hesaplama ayrımı

`GET /plan/status/{mission_id}` ve `GET /debug/missions/data` artık aşağıdaki zaman alanlarını içerir:

- `queue_wait_ms`: API'nin kabul ettiği andan planning lock elde edilene kadar geçen süre.
- `lock_wait_ms`: background task başladıktan sonra lock için geçen süre.
- `planner_worker_ms`: process-pool worker içindeki SkyPath çağrısı için geçen süre.
- `planning_compute_ms`: lock elde edildikten READY/FAILED durumuna kadar geçen süre.
- `total_elapsed_ms`: API kabulünden terminal planlama sonucuna kadar geçen süre.

İki eşzamanlı kısa plan ile doğrulama:

| Mission | queue_wait_ms | planner_worker_ms | planning_compute_ms | total_elapsed_ms |
| --- | ---: | ---: | ---: | ---: |
| İlk | 22.858 | 524.465 | 586.594 | 609.453 |
| İkinci | 603.279 | 185.927 | 211.156 | 814.435 |

Bu sonuç, ikinci isteğin yavaşlığının hesaplama değil, ilk isteğin arkasındaki planlama kuyruğu olduğunu açıkça gösterir.