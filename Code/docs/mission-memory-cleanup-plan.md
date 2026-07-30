# Mission Bellek Sızıntısı — Temizlik Planı

## Durum

Uygulanmamış bir plan dokümanıdır. Aşağıdaki değişiklikler henüz `Code/backend/kinematik/main.py`'ye
yazılmadı; bu dosya neyin, neden ve nasıl değişeceğini kaydeder.

## 1. Problem — şu an ne oluyor

Backend'de mission'a özel dört global sözlük var (`main.py:224, 234-235, 233`):

```python
active_missions: dict[str, 'SwarmEngine'] = {}          # main.py:224
mission_route_packets: dict[str, bytes] = {}            # main.py:234
mission_followed_route_packets: dict[str, bytes] = {}   # main.py:235
mission_statuses: dict[str, str] = {}                   # main.py:233
```

Her "Go to Target" / rota komutu bu dört sözlüğe birer `mission_id` anahtarıyla kayıt ekliyor
(`active_missions[mission_id] = SwarmEngine(...)`, `main.py:1873`). `SwarmEngine` nesnesinin kendisi
mission süresince büyüyen bir `flight_profile_samples` listesi tutuyor (`main.py:1322`, her 0,5
simülasyon saniyesinde bir örnek ekleniyor).

Simülasyon döngüsü (`simulation_loop`, `main.py:2913-2921`) her tick'te hangi mission'ların bittiğini
zaten biliyor:

```python
for mission_id, swarm in list(active_missions.items()):
    ...
    if swarm.is_finished():                                    # main.py:2920 — is_finished(): main.py:1328
        _export_flight_profile_if_ready(mission_id, swarm)      # main.py:2921 — sadece PNG'yi dışa aktarır
```

`is_finished()` true olduğunda tek yapılan iş, uçuş profilini bir PNG olarak diske yazmak. Dört
sözlükten hiçbirinde mission_id'ye ait kayıt **hiçbir zaman silinmiyor** (kod tabanında bu dört
sözlük için `del`/`.pop()` çağrısı yok). Sunucu süreci ne kadar uzun ayakta kalırsa, o kadar çok
bitmiş mission'ın tam durumu bellekte birikiyor.

### Somut ölçüm (bu oturumda yapıldı)

Tek bir kısa test mission'ı (5 uçak, ~15 km rota) için:

| Kalem | Ölçülen boyut |
| --- | ---: |
| `mission_route_packets` (planlanan rota) | 7,1 KB |
| `mission_followed_route_packets` (izlenen rota tahmini) | 11,3 KB |
| `active_missions` girdisi (SwarmEngine + `flight_profile_samples`) | ölçülmedi, mission süresiyle orantılı büyür |

200 test dispatch'i olan bir günde bu ~200 × 18+ KB rota verisi + 200 tam `SwarmEngine` nesnesi
demektir — sunucu yeniden başlatılana kadar hiç düşmeden birikir.

## 2. Neden önemli

- **Bellek büyümesi sınırsız**: uzun süre açık kalan bir sunuç süreci (demo günü, çok sayıda test
  dispatch'i, üretim ortamı) er ya da geç belleği tüketir.
- **Bu aynı zamanda mevcut performans sorununun bir parçası**: `active_missions` üzerindeki
  `for mission_id, swarm in ...` döngüsü (`main.py:2913`) HER tick, bitmiş olsa bile hâlâ listede duran
  mission'lar için de çalışıyor olabilir (bitmiş bir mission `is_finished()` kontrolünden sonra da
  döngüde kalmaya devam ediyor, sadece `update()` çağrısı muhtemelen no-op oluyor — yine de listeye
  dahil edilip her tick taranıyor). Liste küçülmediği sürece bu tarama maliyeti de zamanla artar.
- **Tehlike büyüklüğü şu anda gizli**: `/health` gibi uçlar `active_missions` boyutunu rapor etmiyor,
  bu yüzden sorun sunucu çökene/yavaşlayana kadar fark edilmeyebilir.

## 3. Ne değişecek

Üç parçalı bir temizlik mekanizması eklenecek:

### 3.1 Mühletli (grace period) silme

`is_finished()` true olduğu anda mission'ı **hemen silmeyeceğiz** — bir istemci hâlâ
`/plan/status/{id}`'yi sorguluyor veya `/ws/telemetry/{id}` bağlantısı hâlâ açık olabilir; anında
silme bu istemcilere "mission bulunamadı" hatası döndürür. Bunun yerine:

- Mission ilk kez `is_finished()` olduğunda bir `finished_at = time.time()` zaman damgası kaydedilecek.
- `simulation_loop`'un her turunda, `finished_at`'i olan ve üzerinden `MISSION_RETENTION_S` (öneri:
  300 saniye) geçmiş mission'lar temizlik kuyruğuna alınacak.

### 3.2 Tek noktadan, dört sözlüğü birden temizleyen fonksiyon

```python
def _evict_mission(mission_id: str) -> None:
    active_missions.pop(mission_id, None)
    mission_route_packets.pop(mission_id, None)
    mission_followed_route_packets.pop(mission_id, None)
    mission_statuses.pop(mission_id, None)
    mission_packet_log.pop(mission_id, None)
    mission_swarm_ids.pop(mission_id, None)
```

Tek bir fonksiyon olması önemli: mission_id'ye bağlı yeni bir global sözlük eklenirse (ileride
olabilir), unutulmaması gereken TEK yer burası olur.

### 3.3 Bağımsız güvenlik tavanı

Yukarıdaki mekanizma bir sebeple çalışmazsa (mission hiç `is_finished()` olmuyorsa — sonsuz orbit,
donmuş bir uçak, vb.) yine de büyümeyi durdurmak için: `active_missions` boyutu sabit bir üst sınırı
(öneri: 500) geçerse, `finished_at`'i EN ESKİ olan (bitmiş ama henüz mühlet dolmamış) mission'lar
zorla `_evict_mission`'a gönderilecek. Bu, 3.1'in mantık hatasından bağımsız çalışan son bir emniyet
kemeri.

## 4. Nasıl uygulanacak — adımlar

1. `SwarmEngine`'e `finished_at: float | None = None` alanı eklenir; `is_finished()` ilk kez `True`
   döndüğünde (`_export_flight_profile_if_ready` çağrısıyla aynı yerde) bu alan doldurulur.
2. `_evict_mission(mission_id)` fonksiyonu main.py'nin "GLOBAL DURUM" bölümüne (`active_missions`'ın
   tanımlandığı yere yakın, ~satır 230 civarı) eklenir.
3. `simulation_loop`'un tick sonunda (mevcut `for mission_id, swarm in list(active_missions.items())`
   döngüsünün ardından, `_record_performance_metric("sim_update_ms", ...)`'den hemen sonra) yeni bir
   temizlik geçişi eklenir: `finished_at` + `MISSION_RETENTION_S` geçmiş olanları topla, `_evict_mission`
   ile sil.
4. Aynı geçişte `len(active_missions) > MISSION_MAX_RETAINED` kontrolü yapılır; aşılmışsa en eski
   bitmiş mission'lar (mühlet dolmamış olsa da) zorla silinir.
5. `/health` çıktısına `active_missions_count` ve `evicted_missions_total` (sayaç) alanları eklenir —
   böylece bu mekanizmanın gerçekten çalıştığı, uzun süre çalışan bir sunucuda dışarıdan doğrulanabilir.
6. Testler: (a) bir mission bitirilip 300 sn+ beklenip `active_missions`'tan düştüğünün doğrulanması,
   (b) mühlet dolmadan `/plan/status/{id}` sorgusunun hâlâ doğru cevap verdiğinin doğrulanması,
   (c) `MISSION_MAX_RETAINED` aşıldığında zorla tahliyenin çalıştığının doğrulanması.

## 5. Riskler / dikkat edilecekler

- **Mühlet çok kısa olursa**: yavaş bir istemci (kötü ağ, arka planda kalmış bir sekme) mission
  silindikten sonra tekrar sorgulayıp 404 alabilir. 300 sn başlangıç değeri temkinli seçildi, gerçek
  kullanım gözlemlenip ayarlanmalı.
- **Mühlet çok uzun olursa**: bellek birikimi tamamen durmaz, sadece yavaşlar. Bu yüzden 3.3'teki
  sabit üst sınır (mühletten bağımsız) gerekli — sadece mühlete güvenmek yeterli değil.
- **`is_finished()` hiç true olmayan mission'lar** (sonsuz orbit görevleri gibi) mühlet mekanizmasına
  hiç girmez — bunlar SADECE 3.3'teki zorla tahliye ile temizlenir; bu yüzden 3.3 opsiyonel değil,
  zorunlu bir parça.
- Kalıcı geçmiş (uzun vadeli analiz/denetim) isteniyorsa bu plan onu **sağlamıyor** — sadece belleği
  sınırlıyor. Kalıcı kayıt ayrı bir iş (disk/DB'ye özet yazma) olarak ele alınmalı.

## 6. Sonucunda ne iyileşecek

| Önce | Sonra |
| --- | --- |
| `active_missions` sunucu açık kaldığı sürece sınırsız büyür | Sabit bir üst sınırda (`MISSION_MAX_RETAINED`) tavanlanır |
| Bitmiş mission'lar süresiz RAM'de kalır | Bitişten ~5 dakika sonra otomatik temizlenir |
| `simulation_loop`'un her tick'i, artık ilgisi kalmamış mission'ları da tarar | Döngü boyu, gerçekten aktif + yakın zamanda bitmiş mission sayısıyla sınırlı kalır |
| Bellek/döngü yükü büyüklüğü dışarıdan görünmüyor | `/health`'te `active_missions_count` ile izlenebilir hale gelir |
| Sunucuyu uzun süre açık tutmak (demo günü, üretim) yavaş bellek tükenmesine yol açar | Sunucu, üzerinden geçen mission sayısından bağımsız olarak sabit bellek tavanında kalır |

Bu değişiklik başlı başına render/FPS performansını artırmaz (bkz. ayrı
`realtime-performance-bottleneck-analysis.md`) — asıl kazancı **uzun süre çalışan bir sunucunun
kararlılığı** ve `simulation_loop`'un zamanla gereksiz yere büyüyen tarama maliyetinin önlenmesidir.
