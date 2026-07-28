# Komut Görünürlüğü ve Zamanlama Raporu

Tarih: 27 Temmuz 2026

## Amaç

Operatörün timeline üzerinden gönderdiği komutun backend'e ulaşıp ulaşmadığını, hangi kimlikle kabul edildiğini ve komut yaşam döngüsünde hangi aşamada olduğunu görünür kılmak.

## Uygulanan değişiklikler

### Frontend

- Timeline (`ExpanderPanel`) başlığına backend kabul durumunu gösteren bir durum satırı eklendi.
- Başarılı gönderimde `BACKEND: <DURUM> · <command_id>` görünür. Örnek: `BACKEND: ACCEPTED · cmd_ab12cd34ef56`.
- Backend isteği reddederse veya gönderim adaptörü hata döndürürse durum satırı hata rengiyle gösterilir.
- Timeline'da seçilen zaman artık backend'e `execute_at` alanı olarak gönderilir. Böylece komut sadece arayüzde çizilmiş olmaz; backend zamanlama kuyruğuna da girer.

### Backend

- Komut olayları backend günlüğüne yazılır: komut kimliği, olay türü, durum ve hedef uçak kimlikleri.
- Başarısız çalışma durumu `FAILED` olarak ayrıştırıldı. Bu durum, henüz kabul edilmemiş bir komutu temsil eden `REJECTED` ile karıştırılmaz.
- Gelecek zamanlı planlama komutları, planlamayı hemen tamamlamak yerine yürütme zamanına kadar bekler. İptal edilen komutlar bekleme sırasında sonlandırılır.
- Mevcut `GET /commands/{command_id}` ucu, frontend veya operatör araçlarının belirli bir komutun otoriter backend durumunu sorgulamasını sağlar.

## Operatörün göreceği durumlar

| Görünen durum | Anlamı |
| --- | --- |
| `ACCEPTED` | Backend komut isteğini aldı ve kabul etti. |
| `SCHEDULED` | Komut gelecekteki yürütme zamanı için kuyrukta. |
| `EXECUTING` | Komut yürütme aşamasına geçti. |
| `COMPLETED` | Komutun bağlı işlem akışı başarıyla tamamlandı. |
| `FAILED` | Kabul edilmiş komut yürütme veya planlama sırasında başarısız oldu. |
| `CANCELLED` | Komut iptal edildi. |
| `REJECTED` | Komut kabul öncesi doğrulama aşamasında reddedildi. |

## Doğrulama

- Komut servisinin zamanlama, iptal ve hata yaşam döngüsü Python ile kontrol edildi.
- Frontend üretim derlemesi `npm run build` ile başarıyla tamamlandı.
- Backend `GET /health` kontrolü `200` döndürdü.
- Frontend geliştirme sunucusu `http://127.0.0.1:5173`, backend ise `http://127.0.0.1:8000` üzerinde çalıştırıldı.

## İlgili dosyalar

- `Code/backend/kinematik/command_service.py`
- `Code/backend/kinematik/main.py`
- `Code/frontend/src/components/ExpanderPanel.jsx`
- `Code/frontend/src/components/MapWindow.jsx`
- `Code/proxy/backendAdapter/backendMissionClient.js`

