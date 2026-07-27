# SkyPath global kaynak kod paketi

Bu paket GitHub'a yuklenmek icin hazirlanmistir. Benchmark/rapor sonuclari,
test ciktilari, veritabanlari, DEM rasterlari, resident graph'lar ve arazi
binary'leri bilerek dahil edilmemistir.

## Kurulum

1. Python 3.14 ve Node.js 20+ kurun.
2. Kok dizinde `py -3.14 -m pip install -r requirements.txt` calistirin.
3. `suru_cc-proto-1.1.0` dizininde `npm install` calistirin.
4. Drive'daki `artifacts/` klasorunu ve gereken global veri dosyalarini,
   `DRIVE_VERI_LISTESI.md` dosyasindaki dizin yapisini bozmadan paket kokune
   kopyalayin.
5. `START_BACKEND_GLOBAL.bat`, ardindan `START_FRONTEND.bat` calistirin.

Backend: http://127.0.0.1:8000  |  Arayuz: http://localhost:5173

## Kapsam

Global backend; Turkiye ici hizli resident/ALT/makro rota planlamasini ve
Avrupa dahil bolgeler arasi rota zincirini destekler. Veri olmadan kaynak kod
acilir ancak rota planlama yapmaz; bu nedenle Drive veri paketi zorunludur.
