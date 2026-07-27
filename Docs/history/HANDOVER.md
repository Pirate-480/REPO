# SkyPath / Sürü GCS — Devir Notu (Mentör Geri Bildirimine Cevap)

Bu doküman, bitirme sunumu sonrası mentörden gelen teknik itirazlara verilen
somut cevapları ve projeyi devralacak ekip için pratik bilgileri toplar.
Genel mimari ve deneme geçmişi için `PROJE_OZETI_SUNUM.md`; kronolojik
oturum kayıtları için `PROGRESS.md` (özellikle bugünün — 2026-07-23 — en üst
girdisi) okunmalı. Bu dosya onların YERİNE değil, ÜSTÜNE bir "önce bunu oku"
notudur.

## 1. Mentör itirazları — madde madde

### 1.1 "Numba makine koduna çeviriyor, bozuyor olmasın / çarpıyor mu emin değilim"

**Durum:** Haklı bir endişeydi — üretim hızlı-yolu (`skypath/resident.py`
içindeki `_tile_native_kernel`, S3-Lite) hiçbir testte referansla
karşılaştırılmamıştı. Sadece `skypath/search.py`'nin (eski/merged A*) JIT
çekirdeği için böyle bir test vardı.

**Yapılan:** `tests/test_resident_tile_native.py` — production resident
binary'sini (`artifacts/demo_erciyes_resident.bin`) yükleyip AYNI algoritmanın
`resident.py` içinde zaten var olan ama hiç kullanılmamış bağımsız saf-Python
yeniden yazımıyla (`TileNativeAStar`) karşılaştırıyor. JIT çıktısı ile
saf-Python referans arasında maliyet/yol birebir eşleşiyor (test edildi, geçti).
Ayrıca `skypath/search.py` için zaten var olan
`tests/test_store_search.py::test_numba_kernel_matches_python_fallback` da aynı
mantıkla (numba açık/kapalı) doğrulama yapıyor.

Çalıştırmak için:
```
py -3.14 -m pytest tests/test_resident_tile_native.py tests/test_store_search.py -v
```
JIT flag'leri (`fastmath`, `parallel=True`, `boundscheck` kapatma) hiçbir
yerde kullanılmıyor — numba varsayılan (güvenli) modda derliyor.

### 1.2 "Debug eksik"

**Yapılan:**
- `kinematik/main.py`'de artık gerçek `logging.Logger` var (önceden SADECE
  `print(f"[ETIKET] ...")`). Seviye `SkyPath_LOG_LEVEL` env değişkeniyle
  ayarlanır (varsayılan `INFO`), format zaman damgası + seviye + modül taşır.
- Yeni **`GET /debug/missions/{mission_id}/physics`** — o anki lider + tüm
  İHA'ların ARA fizik durumunu döner: roll/pitch/flight_path_angle/
  angle_of_attack/yaw_rate/path_curvature_ahead, itki gücü (W), yakıt oranı,
  motor rpm. Önceden `/debug/missions/{id}/packets` sadece MAVLink-eşdeğeri
  NİHAİ telemetriyi (konum/hız/pil) gösteriyordu — kararı YÖNETEN ara
  değişkenler hiçbir yerde görünmüyordu.

### 1.3 "Neye göre yükseliyor?"

Tırmanma/alçalma (`vz`) bağımsız bir irtifa/itki kontrolcüsü DEĞİL — lider,
rota üzerindeki bir sonraki bakış noktasına (`_route_lookahead_target`) olan
açıyı (`gamma`, uçuş yolu açısı) hesaplayıp `vz = speed * sin(gamma)` ile
izliyor, `gamma` da `±gamma_max=15°` ile kırpılıyor
(`CoordinatedUAVEngine.update()`, `kinematik/main.py`). Bu davranış
DEĞİŞTİRİLMEDİ (kapsam dışıydı) ama artık kod içinde açıkça yorumlanmış
durumda ve `/debug/.../physics` üzerinden `flight_path_angle_deg` alanıyla
canlı gözlemlenebiliyor.

### 1.4 "Mission'dan önce de irtifa sınırı koyabilmeliyiz"

**Durum:** Bu oturumdan ÖNCE başlamış (commit edilmemiş) bir çalışma vardı —
`MissionPayload.mission_ceiling_msl` alanı ve `PlannerService.plan(
mission_ceiling_m=...)` zaten eklenmişti, ama SADECE "merged" (yavaş) arama
yolu için çalışıyordu; üretimde asıl kullanılan hızlı yol (S3-Lite/
`tile_native`) bir tavan istendiğinde otomatik olarak yavaş yola düşüyordu.

**Bu oturumda tamamlanan:**
- `skypath/resident.py#tile_native_search_compiled`: `cfg.ceiling_m`
  aircraft tavanının ALTINDAYSA, o katmanın üzerindeki gerçek düğümler
  `node_blocked` maskesiyle bu sorgudan elenir — artık merged yola düşmeye
  GEREK YOK, hızlı yol kendi maskesini uyguluyor
  (bkz. `tests/test_resident_tile_native.py`'deki 3 test).
- `kinematik/main.py`: `SwarmEngine(max_altitude_m=...)` — mission'a özel
  tavan verilirse, `alarms.AltitudeLimitRule` bu değerle DEĞİŞTİRİLİYOR
  (diğer tüm alarm kuralları — battery/gps/separation — aynen kalıyor).
  `plan_mission_task`, `payload.mission_ceiling_msl`'i hem planlamaya
  (`skypath_adapter`) hem SwarmEngine'e geçiriyor — yani tavan artık HEM
  rota üretimini HEM uçuş-sırası alarmını aynı anda kısıtlıyor.

**Kullanımı** (API): `POST /plan` payload'una `"mission_ceiling_msl": 2200.0`
eklemek yeterli. Araç servis tavanının (`skypath/config.py#ceiling_m`,
varsayılan 3048 m / 10.000 ft) ÜSTÜNE çıkamaz — üstüne çıkarsa `NoPathError`
ile açıkça reddedilir.

**Canlı doğrulama** (bu oturumda, resident_demo profiliyle gerçek backend
üzerinde yapıldı): tavan gerçek rota irtifasının altındaysa mission
`FAILED: ... irtifa tavaninin ustunde`; makul bir tavanla `READY` ve rota
tavanın altında kalıyor; sınırsız istekle de normal davranış korunuyor.

### 1.5 "Kinematikte neden dikilme açısı (pitch) yok?"

**Durum:** Aslında bir `self.pitch` alanı VARDI ama gerçek pitch değildi —
uçuş yolu açısının (`gamma`) bire bir kopyasıydı; bağımsız bir hücum açısı
(angle of attack, α) hiç modellenmiyordu.

**Yapılan:** `angle_of_attack_rad()` (`kinematik/main.py`) — mevcut
drag-polar enerji modelindeki (`propulsion_power_w`) AYNI dinamik basınç/yük
faktörü terimlerinden denge kaldırma katsayısını (CL = n·W / (q·S)) türetip
ince-kanat teorisiyle (CL = CL_α·α) α'ya çözüyor, stall öncesi 14°'de
kırpıyor. Artık **theta (pitch) = gamma (flight_path_angle) + alpha
(angle_of_attack)** — ikisi ayrı ayrı da saklanıyor
(`uav.flight_path_angle`, `uav.angle_of_attack`) ve `/debug/.../physics`
üzerinden görülebiliyor. Lider, takipçi ve itkisiz süzülüş (glide) yollarının
ÜÇÜ de aynı kuralı kullanıyor. Testler: `kinematik/test_pitch_aoa.py` (8 test).

**Bilinçli sınırlama:** Bu yarı-durağan (quasi-steady) bir model — gerçek
pitch-rate/atalet dinamiği (geçiş sırasında α'nın ANINDA kurulduğu
varsayılıyor) ve gövde kesitine özgü CL₀/CL_α değerleri modellenmiyor.
Sunumda "basitleştirilmiş ama artık gerçekten bağımsız bir sinyal" diye
sunulabilir.

## 2. Değiştirilmeyen (kapsam dışı bırakılan)

- Mentörün "500 ms'de ABD'nin bir ucundan öbürüne" kıyaslaması doğrudan
  ele alınmadı — farklı ölçek/veri seti/donanım karşılaştırması olduğundan
  anlamlı bir apples-to-apples ölçüm değil. Bunun yerine PROGRESS.md'de
  kayıtlı, kendi üretim çekirdeğimiz üzerinde ÖLÇÜLMÜŞ gerçek kazanımlar var:
  weighted A* (epsilon) ile İstanbul→Hakkari `astar_s` 4.84 sn → 0.06 sn
  (86x), corpus p50 1.31 sn → 0.24 sn (5.5x) — bkz. PROGRESS.md
  "2026-07-21 — Perf: weighted A*" girdisi. Sunumda bunlar somut, kanıtlı
  sayılar olarak kullanılabilir.
- Angle-of-attack modeli tam bir aerodinamik simülasyon değil (bkz. 1.5).
- `pitch`/`angle_of_attack` MAVLink batch'ine (`encode_swarm_mavlink_batch`)
  veya uçuş profili PNG'sine (şu an sadece hız+roll) eklenmedi — sadece yeni
  debug endpoint'inde. İstenirse küçük bir ek iş.

## 3. Commit edilmemiş durum — DİKKAT

`git status` şu an şu dosyalarda değişiklik gösteriyor (hiçbiri henüz
commit'lenmedi): `PROGRESS.md`, `skypath/service.py`, `skypath/resident.py`,
`suru_cc-proto-1.1.0/kinematik/main.py`,
`suru_cc-proto-1.1.0/kinematik/skypath_adapter.py`,
`suru_cc-proto-1.1.0/kinematik/alarms/__init__.py`, `tests/test_store_search.py`,
`tests/test_zones_service.py`, yeni dosyalar `tests/test_resident_tile_native.py`,
`suru_cc-proto-1.1.0/kinematik/test_pitch_aoa.py`, bu dosya (`HANDOVER.md`).

Ekibe devretmeden önce bunların commit'lenmesi (ve büyük binary
artifact'ların — `artifacts/*.bin`, `*.db` — git'e DEĞİL, ayrı bir paylaşım
yoluyla aktarılması, zaten `.git` içinde değiller) önerilir.

## 4. Nasıl çalıştırılır / test edilir

```bash
# Backend (varsayılan Türkiye profili)
suru_cc-proto-1.1.0/run_backend.bat
# Backend (küçük Erciyes demo bölgesi — hızlı, tüm yeni özellikler bunda denendi)
suru_cc-proto-1.1.0/run_backend_resident_demo.bat
# Frontend
suru_cc-proto-1.1.0/run_frontend.bat

# Testler
py -3.14 -m pytest tests -q                                  # skypath cekirdegi
py -3.14 -m pytest suru_cc-proto-1.1.0/kinematik -q           # kinematik/sim
```

## 5. Bilinen operasyonel not

Backend'i Task Manager'dan veya sinyal göndermeden zorla kapatırsanız
(`Stop-Process -Force` vb.), planlama iş havuzunun (`_get_planner_pool`,
CPU-ağır SkyPath aramasını ayrı bir process'te çalıştırır — bu oturumdan
önce eklenmiş bir performans değişikliği) worker process'i geride kalabilir;
normal `Ctrl+C`/uvicorn shutdown sinyali `@app.on_event("shutdown")` ile
bunu düzgün kapatıyor.
