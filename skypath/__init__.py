"""SkyPath 3B IHA rota planlayici — cekirdek paket.

Bu paket, IHA/drone rota planlama motorunun tamamini icerir: 3B (yatay
grid x irtifa katmani) arama grafigi insasi (`gridgraph`), A* arama
(`search`, `resident`), arazi/DEM ve ucusa yasak bolge (NFZ) modelleme
(`terrain`, `zones`, `zonemask`), coklu-bolge/makro koridor hiyerarsisi
(`region_catalog`, `macro_profile_graph`, `portal_graph`) ve tum bunlari
tek bir `PlannerService.plan()` giris noktasinda birlestiren orkestrasyon
katmani (`service`).

`skypath/` kendi basina (backend'siz) kullanilabilen saf bir kutuphanedir;
offline build pipeline'i (`scripts/`, `manual_pipeline/`) tarafindan
uretilen artifact'lari (mmap/SQLite) okuyarak calisir, runtime'da hicbir
onisleme yapmaz. Daha detayli mimari icin repo kokundeki
`docs/MIMARI.md` ve `docs/ALGORITMALAR.md` dosyalarina bakin.
"""
