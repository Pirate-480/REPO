# SkyPath Teknik Rapor — LaTeX kaynağı

`rapor.tex` — Giriş / Mimari / Konfigürasyon / Matematiksel Model /
Algoritmalar / Veri Hattı / Deneysel Sonuçlar / Tartışma / Sonuç yapısında,
formül ve konfigürasyon tablolarıyla birlikte tam teknik rapor.

## Derleme

Bu makinede LaTeX kurulu değil. Kurulum sonrası:

```bash
cd docs/rapor
pdflatex rapor.tex
pdflatex rapor.tex     # referans/içindekiler numaraları için ikinci geçiş
```

Windows'ta MiKTeX (<https://miktex.org>) veya TeX Live kurulabilir;
alternatif olarak `rapor.tex` + `gorseller/` klasörü Overleaf'e yüklenip
orada derlenebilir (ek kurulum gerekmez).

## Gereken paketler

`babel(turkish)`, `amsmath`, `amssymb`, `booktabs`, `longtable`,
`graphicx`, `siunitx`, `xcolor`, `listings`, `tikz` (`arrows.meta`,
`positioning`, `fit`, `backgrounds`), `hyperref`, `geometry`.

Hepsi standart TeX Live / MiKTeX dağıtımlarında bulunur.

## Görseller

`gorseller/` altındaki 5 PNG, raporun yazıldığı gün (2026-07-25)
çalıştırılan ölçümlerden üretilmiştir:

| Dosya | Kaynak |
|---|---|
| `latency_vs_distance.png` | `scripts/report_latency_bench.py --n 15` |
| `latency_cold_breakdown.png` | aynı çalıştırma (merged-mod faz kırılımı) |
| `failure_reasons.png` | `scripts/report_success_safety_bench.py --n 20` |
| `istanbul_konya_route_map.png` | `manual_pipeline/run_pipeline.py` (İstanbul→Konya) |
| `istanbul_konya_flight_profile.png` | aynı çalıştırma |

Bu dosyalar `results/plots/` ve `docs/gorseller/` altındaki kopyalarla
aynıdır; rapor Overleaf'e taşınabilsin diye burada kendi kopyası tutulur.

## Markdown sürümü

Aynı içeriğin daha kısa, formülsüz Markdown özeti için
[`../RAPOR.md`](../RAPOR.md).
