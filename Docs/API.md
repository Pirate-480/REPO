# SkyPath / Sürü GCS — API Referansı

`suru_cc-proto-1.1.0/kinematik/main.py` (FastAPI, "UAV Swarm Orchestrator")
üzerinden sunulan REST + WebSocket API'nin ve `skypath/` çekirdek motoruyla
entegrasyon sınırının açıklaması. Backend'i nasıl çalıştıracağınız için
[`KURULUM.md`](KURULUM.md#2-backendi-çalıştırma).

## 1. Uç nokta tablosu

| Method | Path | Amaç |
|---|---|---|
| POST | `/plan` | `MissionPayload` alır, `{mission_id, status:"ACCEPTED"}` döner; asıl planlama arka planda (`BackgroundTasks` → `plan_mission_task`) çalışır. |
| POST | `/plan/reform/{mission_id}` | Bölünmüş bir alt grubu yeniden formasyona sokar (`ReformPayload`: `aircraft_ids`, `formation`). |
| POST | `/plan/prefetch-zones` | Çizilen no-fly-zone'lar için terrain/CSR tile'larını gerçek `/plan` çağrısından önce ısıtır. |
| GET/POST | `/sim/time` | Global simülasyon saatini okur/ayarlar (`scale` 0.1–50x, `paused`). |
| POST | `/debug/inject/{mission_id}` | Belirli bir İHA'ya arıza enjekte eder: `MOTOR_FAILURE` / `GPS_LOSS` / `BATTERY_DROP` / `CLEAR`. |
| GET | `/health` | Build tag'i, aktif mission sayısı, SkyPath planlayıcısının ısınma/profil/store durumu. |
| GET | `/plan/status/{mission_id}` | Mission durumu: `ACCEPTED` → `BUILDING_ENVIRONMENT` → `PLANNING_GLOBAL_PATH` → `READY` / `FAILED:...` / `REJECTED:...`. |
| GET | `/alarms/{mission_id}` | O mission için aktif alarmlar (`SwarmEngine.get_active_alarms`). |
| GET | `/plan/telemetry-extra/{mission_id}` | Risk skoru, batarya/yakıt ETA, mission ilerleme/ETA (`SwarmEngine.get_derived_metrics`). |
| GET | `/debug/missions/{mission_id}/packets` | Son N MAVLink-batch anlık görüntüsü (debug paket görüntüleyici için). |
| GET | `/debug/missions/{mission_id}/physics` | Lider + tüm İHA'ların ara fizik durumu: hız, irtifa, vz, roll/pitch/gamma/alpha, yaw, eğrilik, itki gücü, yakıt akışı, motor rpm, batarya/yakıt. |
| GET | `/debug/missions/data` | Tüm ham mission isteklerinin JSON listesi (tanı amaçlı). |
| GET | `/debug/missions` | Tam HTML debug paneli (paket görüntüleyici, fizik görüntüleyici, arıza-enjeksiyon butonları). |
| GET | `/plan/path-bytes/{mission_id}` | İkili GPLN v1 planlanmış-rota paketi. |
| GET | `/plan/followed-path-bytes/{mission_id}` | Öngörülen takipçi-rota paketi (gözlemlenen telemetri değil, tahmin). |
| WS | `/ws/telemetry/{mission_id}` | 50Hz MAVLink v2 ikili akış (İHA başına GLOBAL_POSITION_INT + SYS_STATUS + BATTERY_STATUS). |
| WS | `/ws/telemetry-json/{mission_id}` | 20Hz JSON telemetri akışı. |

### Ana istek/yanıt modelleri (Pydantic)

- `GeoPoint { lat, lon, alt }`
- `MissionPayload { start, goal, formation, N, restricted_areas, waypoints, checkpoint_mode, checkpoint_capture_radius_m, orbit_center, orbit_radius_m, initial_heading_deg, initial_speed_mps, hold_altitude_msl, mission_ceiling_msl, center_formation_on_route }`
- `ReformPayload { aircraft_ids, formation }`

Doğrulama `validate_mission_payload` içinde: formasyon üyeliği, `N∈[1,50]`,
lat/lon sınırları, orbit yarıçapı, `checkpoint_mode` şu an sabit
`PASS_THROUGH`.

## 2. `skypath_adapter.py` — entegrasyon sınırı

`main.py`, `skypath/` çekirdek kütüphanesine **hiçbir zaman doğrudan**
dokunmaz; tek temas noktası `skypath_adapter.py`'dir:

- `plan_skypath_mission_auto(mission_id, request_dict, csv_path)` — ana
  giriş noktası. Ortam değişkeni `SkyPath_PROFILE=global` ise ve
  başlangıç/hedef farklı bölgelerdeyse `global_route.GlobalRegionCoordinator`'a
  (çok-bölgeli, sınır-ötesi zincirleme rota) devreder; aksi halde tek-bölge
  `plan_skypath_mission` → `skypath.service.PlannerService.plan()`'ı çağırır.
- `warm_region(...)` — bir bölgenin resident/terrain/ALT verisini önceden
  ısıtır (soğuk-başlangıç gecikmesini azaltmak için).
- `prefetch_restricted_areas(...)` — `/plan/prefetch-zones` uç noktasının
  arkasındaki fonksiyon.

Adapter, `PlannerService.plan()`'ın JSON sonucunu bir metadata dict'ine
sarar (`dst_crs`, `orbit_loop_start_idx`, `restricted_geometry`,
`latlon_rows` vb.) ve mission artifact'larını
`kinematik/missions/<mission_id>/` altına yazar (`request.json`,
`restricted.geojson`, `path_latlon.csv`, `path_meta.json`).
`global_route.py` da çok-bölgeli birleştirme için aynı adapter/
`PlannerService` sözleşmesi üzerine kuruludur.

## 3. Alarm kuralları

`kinematik/alarms/` — her İHA için bir `AlarmManager`, `rules.py` içindeki
`DEFAULT_RULES`'tan 9 kuralı değerlendirir (eşikler `config.py`'de
merkezi):

| Kural | Tetikleyici |
|---|---|
| LowBattery / CriticalBattery | Batarya <%20 / <%10 |
| GpsLost | GPS sinyali kayıp |
| ConnectionLost | >3sn güncel olmayan telemetri |
| AltitudeLimit | >3000m (mission'a özel `mission_ceiling_msl` ile override edilebilir) |
| OverSpeed | >45 m/s |
| MotorFailure | Uçuş sırasında rpm==0 |
| GeofenceBreach | `restricted_geometry` tümleyeninin dışına çıkma |
| SeparationBreach | İki İHA arası <8m |

Mission yaşam döngüsü (`ACCEPTED→BUILDING_ENVIRONMENT→PLANNING_GLOBAL_PATH→
READY/FAILED`) `main.py` içindeki `mission_statuses`/`active_missions`
dict'leri ve `plan_mission_task` ile yönetilir; `kinematik/missions/` bir
Python paketi değil, mission başına üretilen artifact çıktı dizinidir.

## 4. Görselleştirme çıktıları

- `route_map.py` → `artifacts/route_maps/route_<mission_id>.png`: DEM
  yükseklik haritası üzerine irtifaya göre renklendirilmiş rota, mission
  READY olunca arka planda (daemon thread, non-blocking) üretilir.
- `flight_profile.py` → `artifacts/flight_profiles/profile_<mission_id>.png`:
  liderin hız/roll değerlerinin 0.5 sim-saniyede bir örneklenmesiyle
  oluşan grafik, mission bitince üretilir.

Fizik modelinin (gamma/alpha/pitch, güç modeli) detayları için
[`ALGORITMALAR.md`](ALGORITMALAR.md#kinematik-fizik-modeli).
