# SkyPath / Sürü GCS — Dokümantasyon

Bu dizin, projenin teknik devir dokümantasyonunu içerir (frontend hariç —
`suru_cc-proto-1.1.0/src` bu dokümantasyonun kapsamında değildir).

| Doküman | İçerik |
|---|---|
| [`rapor/rapor.tex`](rapor/) | **Tam teknik rapor (LaTeX)** — formüller, konfigürasyon tabloları, matematiksel model, deneysel sonuçlar. Mühendislik incelemesi için asıl belge; derleme talimatları [`rapor/README.md`](rapor/README.md). |
| [`RAPOR.md`](RAPOR.md) | Aynı raporun kısa, formülsüz Markdown özeti — hızlı okuma için. |
| [`MIMARI.md`](MIMARI.md) | Sistemin üç katmanı (çekirdek motor / build pipeline / simülasyon-API), modül haritası, mimari kararların gerekçeleri. |
| [`KURULUM.md`](KURULUM.md) | Gereksinimler, backend/test/manual_pipeline çalıştırma, offline veri pipeline'ının adım adım komutları. |
| [`API.md`](API.md) | `kinematik/` FastAPI uç nokta tablosu, `skypath_adapter.py` entegrasyon sözleşmesi, alarm kuralları. |
| [`ALGORITMALAR.md`](ALGORITMALAR.md) | A*, ALT landmark heuristic, resident tile-native arama, CCH'nin neden terk edildiği, terrain/NFZ maskeleme, makro/portal hiyerarşisi, postprocess, kinematik fizik modeli. |

## `history/` alt dizini

`docs/history/` staj süresince üretilmiş planlama, mentör geri bildirimi ve
sunum dokümanlarını içerir (`HANDOVER.md`, `KURESEL_OLCEK_PLAN.md`,
`HIZLANDIRMA_HIYERARSI_PLANI.md` vb.) — kronolojik, tarihsel kayıtlardır;
yukarıdaki 4 doküman bunların yerine geçen, güncel/derlenmiş teknik
referanstır. Projenin gün gün ilerleme kaydı için kök dizindeki
`PROGRESS.md` güncel tutulmaya devam ediyor.
