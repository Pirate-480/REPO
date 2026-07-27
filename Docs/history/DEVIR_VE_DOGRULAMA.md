# SkyPath Devir ve Doğrulama Notu

Bu belge, performans iddiasının sınırlarını, görev kısıtlarının uygulandığı yeri ve temel debug akışını devralacak ekip için toplar.

## Performans: doğru ifade

“ABD'nin bir ucundan diğerine 500 ms” bu projenin ölçülmüş sonucu değildir. Doğrulanmış senaryo İstanbul-Hakkâri (1.346 km) ve ölçüm dosyası `artifacts/istanbul_hakkari_latency_bench_prod.json`dur.

| Senaryo | Uçtan uca | A* |
| --- | ---: | ---: |
| İlk çağrı (cold) | 3.114 s | 1.569 s |
| Aynı sorgu, sıcak bağlam | 454 ms | 45.6 ms |
| Yakın, yeni koridor | 853-873 ms | 33.9-53.9 ms |

Sunum cümlesi: **“İstanbul-Hakkâri örneğinde sıcak bağlamda uçtan uca 454 ms, bunun A* kısmı 46 ms ölçüldü; ilk istek cold-load ile yaklaşık 3.1 saniye.”** Donanım, veri sürümü, arama modu ve cold/warm durumu olmadan genel gecikme iddiası yapılmaz.

## Numba ve doğruluk

Numba, sıcak A* döngüsünü yerel makine koduna derler; algoritmayı, grafı, enerji maliyetini veya heuristic'i değiştirmez. İlk çağrıda JIT maliyeti vardır, bu yüzden cold ve warm ölçümleri ayrı tutulur.

`tests/test_store_search.py::test_numba_kernel_matches_python_fallback`, aynı graph/uç noktalar için derlenmiş A* ile Python fallback'in düğüm dizisi ve maliyetini eşitler. Ayrı A* testi sonucu SciPy Dijkstra ile de karşılaştırır. Böylece “hızlı ama başka cevap veriyor mu?” sorusu regresyon testinde cevaplanır.

## Planlama zinciri ve güvenlik

```text
Mission request -> payload doğrulama -> endpoint attachment -> A*
-> raw-path gate -> shortcut/fillet -> final validation -> rota + debug
```

Ortak `Validator`, her segmentte MSL tavanını, arazi üstü açıklığı, tırmanış/alçalma açısını, arazi LoS'u ve NFZ'yi kontrol eder. Kontrol graph üretilirken, endpoint eklenirken, ham rota ve fillet sonrasında yinelenir.

## Görevden önce irtifa tavanı

`POST /plan` için yeni alan `mission_ceiling_msl`dir (MSL metre).

```json
{"mission_ceiling_msl": 2200}
```

Pozitif/sonlu olmalı ve araç servis tavanını aşamaz. Bu yalnızca alarm değildir: başlangıç/hedef üstündeyse görev arama öncesi reddedilir; daha yüksek graph düğümleri A* maskesinde kapanır; attachment, ham rota kapısı ve final doğrulama aynı tavanı kullanır. Kısıt çağrı-yereldir ve sonraki göreve sızmaz. `test_mission_ceiling_is_enforced_before_search_and_does_not_leak` bunu denetler.

Ön-işlenmiş graph, araç servis tavanının altındaki katmanları içerir. Tavan düşürülebilir; tavanı yükseltmek yeniden offline build gerektirir ve reddedilir.

## Neye göre yükseliyor, pitch nerede?

Rota keyfi yükselmez: düğüm ancak `terrain_MSL + vertical_clearance <= z <= ceiling` ise doğar. Bir katman geçişi ancak `gamma = asin(dz / 3B_mesafe) <= max_gamma_deg` ise graf kenarı olur. Varsayılanlar 100 m arazi açıklığı, 20 derece azami tırmanış/alçalma, 3048 m MSL servis tavanı ve 1500/2000/2500/3000 m MSL katmanlarıdır. Pozitif irtifa değişimi enerji maliyetini artırdığı için gereksiz tırmanış tercih edilmez.

Planlayıcıdaki dikilme açısı `gamma`dır. Simülatördeki `pitch`, bu hedef gamma'dan türetilir; bağımsız 6-DOF aerodinamik kontrol modeli değildir. Doğru tanım: **kinematik ve enerji farkındalıklı simülasyon**. Rüzgâr, türbülans, kalibre polarlar ve kapalı çevrim otopilot kapsam dışıdır.

## Debug ve devir kontrolü

- İstekten `mission_id`, `mission_ceiling_msl`, uç noktalar, waypoint ve NFZ'leri kaydedin.
- Sonuçtan `state`, `error_details`, `expanded_nodes`, `raw_cost`, uzunluk ve enerjiyi alın.
- `stats.timings`: `cold_load_s`, `attach_s`, `astar_s`, `gate_s`, `shortcut_s`, `fillet_s`, `final_validation_s`.
- `stats.load_breakdown`: tile sayısı, cache/reuse ve tile-native profilidir.
- `NoPath` için sırasıyla endpoint arazi açıklığı/tavanı, aktif NFZ ve koridor genişletmesini kontrol edin.
- Regresyon: `py -3.14 -m pytest tests/test_store_search.py tests/test_zones_service.py -q`.

Temel kaynaklar: `skypath/service.py`, `skypath/validate.py`, `skypath/gridgraph.py`, `skypath/search.py`, `skypath/resident.py`, `suru_cc-proto-1.1.0/kinematik/main.py`, `suru_cc-proto-1.1.0/kinematik/skypath_adapter.py`.
