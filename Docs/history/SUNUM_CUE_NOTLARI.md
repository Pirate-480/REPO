# K2 Otonom - Çok Kısa Sunum Cue Kartı

Slaytta yazanı okuma. Yalnız aşağıdaki ekstra cümle fikrini kullan.

## 1-3. Açılış ve hedef

- “Mesele rota bulmak değil; o rotanın gerçekten uçulabilir olması.”
- Planlama koridoru bulur, simülasyon aracın koridoru nasıl takip ettiğini gösterir.

## 4. Araştırma

- Tekrarlayan Türkiye görevleri için ön işlenmiş graf + A* daha deterministikti.

## 5. Veri

- DEM görsel için değil; rotanın arazi açıklığını gerçekten kontrol etmek için var.

## 6. Ön işleme

- Güvenliği sonradan eklemiyoruz: edge daha oluşurken eliyoruz.

## 7. Depolama ve bellek

- “Tüm Türkiye grafını açmıyoruz; yalnız rotanın koridorundaki tile’ları kullanıyoruz.”
-      1y map: dosyayı komple RAM’e kopyalamadan gereken sayfalara erişim.
- Numba ön ısıtma: ilk gerçek görevde JIT beklemesi olmasın diye.

## 8. A* ve heuristic

- En kısa yol değil, enerji açısından daha mantıklı yol aranıyor.
- Epsilon 1.3: küçük kalite bedeliyle çok daha az düğüm inceliyoruz.

## 9. Attachment / shortcut / fillet

- Haritadaki tıklama graf düğümü değildir; güvenli düğümlere bağlanır.
- Ham rota güvenli olabilir ama uçulabilir görünmeyebilir; shortcut ve fillet bunun için.

## 10. Koridor

- Önce dar arıyoruz; başarısızsa kontrollü genişliyoruz. Hızın ana sebeplerinden biri bu.

## 11. Kinematik

- Haritadaki plan ile aracın gerçek takip izi aynı olmak zorunda değil.
- Pitch bağımsız 6-DOF kontrol değil; tırmanış açısından türetilen basitleştirme.

## 12. Sürü

- Lider için güvenli rota, geniş formasyon için her zaman güvenli değildir.

## 13. Alarm

- Alarmlar ML tahmini değil; telemetri eşiklerine dayalı, açıklanabilir kurallar.
- Örnek: telemetri kesilirse bağlantı, RPM sıfırsa motor, mesafe düşerse separation alarmı.

## 14. Merged - tile-native

- Merged grafı her seferinde kuruyor; tile-native doğrudan tile-yerel CSR’da arıyor.
- Farkın kaynağı güvenliği atlamak değil, merge ve gereksiz genişlemeyi azaltmak.

## 15. Gecikme / weighted A*

- Warm: eski rota dönmüyor; statik bağlam yeniden kullanılıyor.
- Weighted A*’da bilinçli tercih: yaklaşık %3 enerji bedeline karşı hız kazancı.

## 16-17. Görseller

- Bu rota, düz çizgi yerine arazi ve NFZ’yi hesaba alan 3B koridor.
- Performans grafiği: tile-native mimari ve sıcak bağlamın etkisi.

## 18. Eksikler

- Gerçek uçak parametreleriyle kalibrasyon ve uçuş testi sonraki aşama.
- Uç örnekte rota yoksa sistemin güvenli alternatif endpoint önermesi gerekir.

---

# Arayüz Bölümü

## 19-21. GCS hedefi / mimari

- Planlayıcıyı operatörün rota çizip görevi izleyebildiği bir yer kontrol istasyonuna bağladık.

## 22. Cesium

- 3B arazi ve irtifayı, düz haritaya göre daha anlaşılır görev yüzeyinde gösteriyor.

## 23. Yükseklik referansı

- GPS/elipsoid yüksekliği ile deniz seviyesi yüksekliğini karıştırmamak kritik.

## 24-29. Görev akışı

- Sürü seç -> hedef/NFZ/waypoint belirle -> backend planlar -> telemetri geri akar.
- Checkpoint’ler bacak bacak çözülür; geliş yönü sonraki bacağa taşınır.

## 30. Arayüz performansı

- Her şeyi her an çizmek yerine görünür ve güncel veriyi önceliklendiriyoruz.

## 31. Arayüz geliştirmeleri

- Timeline/replay, bağlantı kopması ve daha zengin görev düzenleme sonraki iş.

## 32. Kapanış

- “Arazi, uçuş fiziği, NFZ, sürü ve arayüzü aynı görev zincirinde birleştirdik.”

---

## Zor Soru - Tek Cümle

- **CCH?** Dinamik NFZ ve görev bazlı edge kapanmaları için tile-native maske daha doğal.
- **Landmark?** Türkiye’ye yayılmış 8 landmark; sorguda en güçlü 3’ü.
- **NFZ?** Şişir, ilgili tile’ı bul, kesen edge’i kapat, finalde tekrar doğrula.
- **Gerçek uçuş?** Planlama ve simülasyon doğrulandı; gerçek platform kalibrasyonu sonraki aşama.
