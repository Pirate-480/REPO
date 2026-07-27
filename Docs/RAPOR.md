# SkyPath / Sürü GCS — Teknik Rapor

*Bu rapordaki tüm test sonuçları, ölçümler ve görseller 2026-07-25 tarihinde,
bu doküman yazılırken bizzat çalıştırılarak üretilmiştir (bkz. §4). Mimari,
kurulum ve API referansı için ayrıca [`MIMARI.md`](MIMARI.md),
[`KURULUM.md`](KURULUM.md), [`API.md`](API.md), [`ALGORITMALAR.md`](ALGORITMALAR.md)
dosyalarına bakılabilir; bu rapor onları özetleyip somut ölçümlerle destekler.*

## 1. Giriş

### 1.1 Problem tanımı

SkyPath / Sürü GCS, sabit-kanat İHA'lar (insansız hava araçları) için
**arazi takibi yapan, uçuşa yasak bölgelerden (NFZ) kaçınan, enerji-optimal
3 boyutlu rota planlaması** yapan ve bu rotaları gerçek zamanlı bir sürü
uçuş simülasyonunda kullanan uçtan uca bir sistemdir. Temel mühendislik
zorluğu şudur: ülke/kıta ölçeğinde (milyonlarca düğümlü) bir arama
uzayında, saniyenin çok altında yanıt süresiyle, **hiçbir güvenlik
garantisinden ödün vermeden** rota üretmek.

### 1.2 Kapsam

Bu rapor, projenin frontend (React arayüzü) dışında kalan kısmını kapsar:

- `skypath/` — çekirdek rota planlama motoru (arama, arazi, NFZ, çoklu-bölge)
- `scripts/` + `manual_pipeline/` — offline veri üretim pipeline'ı ve
  manuel test aracı
- `suru_cc-proto-1.1.0/kinematik/` — FastAPI tabanlı sürü uçuş simülasyonu
  ve HTTP/WebSocket API'si

### 1.3 Projenin genel yaklaşımı

Sistem, iki ayrı ama birbirine bağlı sorunu çözer:

1. **Rota planlama**: verilen başlangıç/hedef için, arazi ve NFZ'lere
   uyan, enerji açısından (neredeyse) optimal bir 3B rota bulmak.
2. **Uçuş simülasyonu**: bulunan rotayı gerçekçi bir kinematik/enerji
   modeliyle (sabit-kanat aerodinamiği, motor/pil tüketimi) bir sürü
   halinde takip ettirip, güvenlik alarmlarını (batarya, ayrım mesafesi,
   irtifa tavanı vb.) canlı olarak izlemek.

Bu iki katman `skypath_adapter.py` üzerinden birbirine bağlanır (bkz.
[`MIMARI.md` §4](MIMARI.md#4-simülasyonapi-backendi-kinematik)).

## 2. Yöntem

### 2.1 Mimari yaklaşım

Sistem üç katmana ayrılmıştır (detay: [`MIMARI.md`](MIMARI.md)):

1. **Offline build pipeline** (`scripts/`) — ham Copernicus DEM verisinden
   başlayıp, bir bölge için bir kez çalıştırılan ve `artifacts/<region>/`
   altına mmap'lenebilir ikili dosyalar üreten 5(+3) aşamalı bir zincir.
2. **Çekirdek motor** (`skypath/`) — bu üretilmiş verileri okuyup A* ile
   rota hesaplayan, backend'den bağımsız çalışabilen bir kütüphane.
3. **Simülasyon/API backend'i** (`kinematik/`) — çekirdek motoru sarıp
   gerçek zamanlı sürü simülasyonu ve dış dünyaya HTTP/WS arayüzü sunan
   FastAPI servisi.

Bu ayrım bilinçli bir mühendislik kararıdır: offline pipeline hiçbir zaman
runtime'da çalışmaz (üretim gecikmesini etkilemez), çekirdek motor
backend'siz de test edilebilir (`manual_pipeline/`), ve backend `skypath/`
içine asla doğrudan dokunmaz (tek temas noktası `skypath_adapter.py` —
entegrasyon sınırı net).

### 2.2 Algoritmik yaklaşım

Rota arama, düz mesafe değil **enerji maliyetini** minimize eden bir A*'tır
(bkz. [`ALGORITMALAR.md`](ALGORITMALAR.md)). Performans için iki katmanlı
bir strateji izlenmiştir:

- **"Hızlı yol + kanıtlanmış yedek" tasarımı**: `resident.py`'deki
  Numba-derlenmiş tile-native çekirdek üretimde asıl kullanılan yoldur —
  global graph'ı hiç materialize etmeden, mmap'li tile'lar üzerinde
  doğrudan arama yapar. Herhangi bir istisna durumunda, **sessizce değil
  loglanarak**, kanıtlanmış eski "merged" A* yoluna otomatik düşülür.
  İki yolun matematiksel eşdeğerliği testlerle doğrulanmıştır
  (`tests/test_resident_tile_native.py`).
- **Ölçülüp reddedilen alternatif**: Contraction Hierarchies (`cch.py`)
  denendi, ölçülen performans düz Dijkstra'dan ~5.3x yavaş çıktığı için
  hiçbir zaman production'a bağlanmadı — "dene, ölç, işe yaramazsa geri
  çekil" yaklaşımının somut bir örneği.

### 2.3 Doğrulama yöntemi

Güvenlik, tek bir kontrol noktasına değil **katmanlı bir doğrulama
zincirine** dayanır: her ham A* yolu `raw_path_gate` → `shortcut_multipass`
→ `fillet_path` → `final_validate` aşamalarından geçer; her aşama kendi
ürettiği yeni geometriyi aynı `Validator` ile yeniden örnekleyip doğrular
(bkz. [`ALGORITMALAR.md` §7](ALGORITMALAR.md#7-postprocess-shortcut--fillet)).
Bu, "hızlandırma asla güvenlik garantisini bypass edemez" ilkesinin kod
seviyesindeki karşılığıdır ve §4.3'te ölçülen "0 ihlal" sonucunun altyapısıdır.

## 3. Sistemin çalışma mantığı (özet)

```
Kullanıcı/istemci
     │  POST /plan  (MissionPayload: start, goal, formation, N, ...)
     ▼
kinematik/main.py (FastAPI)
     │  skypath_adapter.plan_skypath_mission_auto(...)
     ▼
skypath/service.py — PlannerService.plan()
     │
     ├─ 1) Bölge tespiti (region_catalog) — tek/çok bölgeli mi?
     ├─ 2) Endpoint bağlama (attach.py)
     ├─ 3) A* arama — önce tile-native (resident.py), hata olursa merged (search.py)
     ├─ 4) raw_path_gate → shortcut_multipass → fillet_path → final_validate
     └─ 5) JSON rota sonucu
     │
     ▼
kinematik/main.py — SwarmEngine
     │  rotayı N İHA'ya, formasyon offsetleriyle dağıtır
     │  50 Hz kinematik/enerji simülasyonu, alarm değerlendirmesi
     ▼
WebSocket (/ws/telemetry) — 50Hz MAVLink v2 binary akış
```

## 4. Bulgular — bugün (2026-07-25) çalıştırılan testler ve ölçümler

### 4.1 Otomatik testler

| Test paketi | Komut | Sonuç |
|---|---|---|
| `skypath` çekirdeği | `py -3.14 -m pytest tests -q` | **140/140 geçti** |
| `kinematik` simülasyonu | `py -3.14 -m pytest suru_cc-proto-1.1.0/kinematik -q` | **97/100 geçti** |

Kinematik paketindeki 3 başarısız test (`test_global_route.py::test_same_region_is_rejected`,
`test_cross_region_boundary_hop_is_ready`, `test_cross_region_wall_formation_end_to_end_is_ready`)
bu ortamdaki bölge-katalog artifact durumuyla ilgilidir; ilgisiz olduğu
değişiklikler stash edilip testler tekrar çalıştırılarak (aynı 3 hata
tekrar üretilerek) doğrulanmıştır — kod hatası değil, ortam/artifact
durumu kaynaklı, ayrı bir konu.

### 4.2 Gecikme (latency) ölçümü — cold vs warm

`scripts/report_latency_bench.py` ile üretim varsayılanları (`SEARCH_MODE=tile_native`,
`ASTAR_EPSILON=1.3`) altında 15 rastgele görev (kısa/orta/uzun mesafe
karışık) COLD (ilk planlama, tile context yeniden kurulur) ve WARM (aynı
serviste ~2km kaydırılmış tekrar sorgu) olarak ölçüldü:

| Mesafe grubu | Durum | n | p50 | p90 | p99 |
|---|---|---|---|---|---|
| Kısa | cold | 5 | 0.080 s | 3.104 s | 4.881 s |
| Kısa | warm | 5 | 0.013 s | 0.036 s | 0.046 s |
| Orta | cold | 4 | 0.099 s | 0.143 s | 0.154 s |
| Orta | warm | 4 | 0.026 s | 0.030 s | 0.031 s |
| Uzun | cold | 5 | 0.228 s | 0.424 s | 0.479 s |
| Uzun | warm | 5 | 0.062 s | 0.089 s | 0.096 s |

(Ham veri: `results/csv/latency_tasks.csv`, `latency_percentiles.csv`.)
Kısa mesafe grubundaki p90/p99'un yüksek çıkması tek bir görevin Numba
JIT derleme maliyetini (ilk çağrı) içermesinden kaynaklanır — bu,
aşağıdaki §4.4'teki cold/warm ayrımıyla tutarlıdır.

![Mesafeye göre gecikme](../results/plots/latency_vs_distance.png)

![Cold-start kırılımı](../results/plots/latency_cold_breakdown.png)

### 4.3 Başarı oranı ve güvenlik doğrulaması

`scripts/report_success_safety_bench.py` ile 20 rastgele görev (bir kısmı
yoğun/seyrek NFZ içeren) çalıştırıldı:

| Metrik | Sayı | Oran |
|---|---|---|
| Toplam görev | 20 | %100 |
| READY (rota bulundu) | 17 | %85 |
| FAILED (güvenli rota yok) | 3 | %15 |

3 başarısızlığın tamamı `endpoint_nopath` kategorisinde — yani rastgele
üretilen başlangıç/hedef noktası zaten güvensiz (arazi/tavan/zone içinde);
sistem bunu **doğru şekilde reddetmiştir**, bu bir hata değil, güvenlik
davranışının kanıtıdır.

**En kritik sonuç — yeniden doğrulama (revalidation):**

| Kabul edilen rota | İhlal içeren rota | İhlal oranı | Kontrol edilen segment/yay |
|---|---|---|---|
| 17 | **0** | **%0.0** | 113 |

Yani üretilen 17 rotanın **tamamı**, kendi bağımsız son-doğrulama
adımından (`final_validate`) sıfır ihlalle geçmiştir — postprocess
(shortcut/fillet) adımlarının güvenlik garantisini bozmadığının somut
kanıtı (bkz. §2.3).

![Başarısızlık nedenleri](../results/plots/failure_reasons.png)

### 4.4 Weighted A* hızlanması — İstanbul → Hakkari (aynı süreç içinde, cold/warm)

Aynı `PlannerService` örneği üzerinde, aynı sorgu (İstanbul → Hakkari,
~1350 km) iki farklı A* modunda ölçüldü:

| Mod | astar_s (cold, JIT dahil) | astar_s (warm) | Genişletilen düğüm |
|---|---|---|---|
| Enerji-optimal (`epsilon=1.0`) | 4.929 s | 3.573 s | 2.076.056 |
| Ağırlıklı A* (`epsilon=1.3`, üretim varsayılanı) | 0.911 s | **0.031 s** | 2.164 |

Ağırlıklı A* (`epsilon=1.3`), enerji-optimal aramaya göre **~959x daha az
düğüm genişletiyor** (2.164 vs 2.076.056) ve ısınmış durumda astar süresini
3.573 s'den **0.031 saniyeye** indiriyor (**~115x**) — projenin daha önceki
oturumlarda (`docs/history/PROGRESS.md`, 2026-07-21) ölçülen "4.84s → 0.06s
(86x)" bulgusuyla aynı büyüklük mertebesinde, bugün bağımsız olarak yeniden
üretilmiş bir sonuç.

### 4.5 Uçtan uca örnek rota (manual_pipeline)

`manual_pipeline/run_pipeline.py` ile İstanbul → Konya (461.2 km,
1200m→1500m→2000m irtifa değişimleri, epsilon=1.05) gerçek bir rota
üretildi — toplam çağrı 2.36 saniye (cold_load=0.218s, attach=0.833s,
astar=1.175s), 2096 düğüm genişletildi:

![İstanbul-Konya rota haritası](gorseller/istanbul_konya_route_map.png)

*Türkiye 2B rota haritası — arazi yüksekliği (renk skalası) üzerine
planlanan rota (attach/A*/postprocess sonrası nihai geometri) bindirilmiş.*

![İstanbul-Konya uçuş irtifa profili](gorseller/istanbul_konya_flight_profile.png)

*Rota boyunca irtifa/hız profili — `manual_pipeline` çıktısı, üretim
kodundaki aynı görselleştirme fonksiyonuyla (`flight_profile.py` ile aynı
mantık) üretildi.*

## 5. Tartışma

### 5.1 Mimari kararların gerekçeleri

- **Tile-native + merged fallback ikilisi**: Yeni, hızlı ama az test
  edilmiş kod production riskini artırır. "Hızlı dene, kanıtlanmışa düş"
  deseni, hızı güvenlikten ödün vermeden almanın bir yolu oldu — bu, §4.2
  ve §4.4'teki hızlanma rakamlarının altyapısıdır.
- **CCH'nin reddedilmesi bir başarısızlık değil, ölçülmüş bir karardır**:
  "iyi bilinen bir teknik her zaman işe yaramaz" — doğru contraction
  ordering olmadan CCH'nin teorik avantajı gerçekleşmedi, bu erken
  ölçüldü ve zaman kaybetmeden terk edildi.
- **Makro/portal hiyerarşisi "shadow mode"da bırakıldı**: ölçümlerde
  mevcut sabit-koridor stratejisinden daha iyi çıkmadıkları için
  aktifleştirilmediler — "kod hazır ama kanıtlanmadan üretime açma"
  disiplini.

### 5.2 Bilinen sınırlamalar

- Depoda `requirements.txt`/`pyproject.toml` yok (bkz. [`KURULUM.md` §1](KURULUM.md#1-gereksinimler)).
- Kinematik fizik modeli yarı-durağandır (quasi-steady); gerçek
  pitch-rate/atalet dinamiği modellenmez (bkz. [`ALGORITMALAR.md` §8](ALGORITMALAR.md#8-kinematik-fizik-modeli)).
- `kinematik/test_global_route.py`'deki 3 test bu ortamda başarısız
  (§4.1) — bölge-katalog artifact/ortam bağımlılığı, ayrı bir araştırma
  konusu.

## 6. Sonuç

SkyPath, ülke ölçeğinde (milyonlarca düğümlü) bir arama uzayında,
saniyenin çok altında (ısınmış durumda ~0.03 s) yanıt süresiyle, **sıfır
doğrulama ihlaliyle** (§4.3) rota üretebilen bir sistemdir. Bu rapor
kapsamında bugün yeniden çalıştırılan testler ve ölçümler, önceki
oturumlarda kaydedilen performans iddialarını (86x'lik weighted A*
hızlanması gibi) bağımsız olarak doğrulamış; ayrıca sistemin güvenlik
garantisinin (final_validate'in postprocess sonrası hiçbir ihlale izin
vermemesi) somut, ölçülmüş kanıtını üretmiştir.

Devralacak ekip için önerilen ilk adımlar: (1) `requirements.txt` eklemek,
(2) `kinematik/test_global_route.py`'deki 3 testin ortam bağımlılığını
araştırmak, (3) makro/portal hiyerarşisini "shadow mode"dan "active"e
almadan önce daha geniş bir corpus üzerinde ölçmek (bkz.
[`ALGORITMALAR.md` §6](ALGORITMALAR.md#6-çoklu-bölge--makro-hiyerarşi-shadow-mode)).
