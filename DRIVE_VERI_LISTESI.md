# Drive global runtime veri listesi

Asagidaki dosya/dizinler GitHub'a yuklenmez. Aynen paket kokune indirilmelidir.
Tum bolgelerde resident graph + canonical terrain + ALT tablosu vardir; bunlar
hizli rota hesaplama icin gereklidir.

## Global bolgeler

- `artifacts/turkey-01/`
- `artifacts/balkans-01/`
- `artifacts/europe-central-01/`
- `artifacts/europe-west-01/`
- `artifacts/eastmed-01/`
- `artifacts/middle-east-01/`
- `artifacts/west-asia-lite-01/`

Her bolge dizininde su dosyalar bulunmalidir:
`region.manifest.json`, `store_v2.db`, `resident.bin`, `resident.manifest.json`,
`resident_c_shaped.json`, `canonical_terrain.bin`,
`canonical_terrain.manifest.json`, `alt_landmarks.npy`,
`alt_landmarks.manifest.json`.

## Turkiye makro hizlandiricisi

- `artifacts/turkey_macro_profiles_10km_v1.json`

Bu veri seti yaklasik 95 GB'tir. Benchmark, results, ham Copernicus DEM ve
eski/staging veritabanlari teslim icin gerekli degildir.
