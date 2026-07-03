# PROJE-İHA
## Ürün Gereksinimleri Belgesi (ÜGB) — v1.0
### Sürü Operasyonları Komuta ve Kontrol Arayüzü

---

| Alan | Değer |
|---|---|
| Belge Türü | Ürün Gereksinimleri Belgesi (ÜGB) |
| Sürüm | 1.0 |
| Durum | İnceleme İçin Taslak |
| Kaynak Belgeler | Project-UAV_Expanded_Requirements_EN (v1.0); Project-UAV_Original_Notes_Edited_EN |
| Teslimat Hedefi | Proje başlangıcından 6 hafta — Son: 07–08 Ağustos |
| Dil | Türkçe |

---

## İçindekiler

1. [Yönetici Özeti](#1-yönetici-özeti)
2. [Ürün Vizyonu ve Stratejik Hedefler](#2-ürün-vizyonu-ve-stratejik-hedefler)
3. [Başarı Metrikleri ve Kabul Kriterleri](#3-başarı-metrikleri-ve-kabul-kriterleri)
4. [Kapsam Tanımı](#4-kapsam-tanımı)
5. [Terimler Sözlüğü](#5-terimler-sözlüğü)
6. [Paydaşlar ve Kullanıcı Profilleri](#6-paydaşlar-ve-kullanıcı-profilleri)
7. [Kullanıcı Hikayeleri](#7-kullanıcı-hikayeleri)
8. [Sistem Düzeyinde Gereksinimler](#8-sistem-düzeyinde-gereksinimler)
9. [İşlevsel Gereksinimler](#9-i̇şlevsel-gereksinimler)
10. [İşlevsel Olmayan Gereksinimler](#10-i̇şlevsel-olmayan-gereksinimler)
11. [Mimari ve Teknik Tasarım](#11-mimari-ve-teknik-tasarım)
12. [Veri Modelleri ve Entegrasyon Sözleşmeleri](#12-veri-modelleri-ve-entegrasyon-sözleşmeleri)
13. [Altı Haftalık Teslimat Planı](#13-altı-haftalık-teslimat-planı)
14. [Test ve Kabul Yaklaşımı](#14-test-ve-kabul-yaklaşımı)
15. [Risk Kaydı](#15-risk-kaydı)
16. [Açık Sorular ve Bağımlılıklar](#16-açık-sorular-ve-bağımlılıklar)
17. [Teslimat Kontrol Listesi](#17-teslimat-kontrol-listesi)
18. [Onaylar](#18-onaylar)

---

## 1. Yönetici Özeti

Proje-İHA, sürü operasyonlarını gerçek zamanlı olarak planlamak, komuta etmek, izlemek ve yürütmek amacıyla tasarlanmış web tabanlı bir Komuta ve Kontrol (K&K) arayüzüdür. UAV konumlarını, canlı telemetri akışlarını, operasyonel çizimleri, görev görevlerini ve kronolojik bir yürütme zaman çizelgesini; istemci tarafında herhangi bir kurulum gerektirmeksizin modern bir web tarayıcısı aracılığıyla erişilebilen tek bir 2,5B harita merkezli çalışma alanında birleştirir.

Arayüz, yaklaşık 30 Hz'de telemetri ileten yüksek frekanslı bir WebSocket kanalı üzerinden harici bir simülasyon motoruna bağlanır. Harita etkileşimi, komut iletimi veya operatör için görsel netlikten ödün vermeksizin, birden fazla bağımsız sürü genelinde en az 250 UAV'ın verisini eş zamanlı olarak görüntülerken tam operasyonel kullanılabilirliği sürdürmelidir.

Temel etkileşim paradigması **harita odaklıdır**: operatörler, amaca yönelik bir araç çubuğu kullanarak doğrudan harita üzerinde rota planlar, hedef tanımlar, komut verir ve görev ilerlemesini izler. Sürü gruplama, UAV seçimi, formasyon komutları, sürüler arası manevra ve zaman çizelgesi tabanlı görev planlamasının tümüne birincil çalışma alanı terk edilmeden ulaşılabilir.

Sistem **React + Vite + CesiumJS** üzerine inşa edilmiştir. Yüksek frekanslı telemetri verileri React'ın render döngüsü dışında tutulur; UAV konum güncellemeleri gereksiz bileşen yeniden render'larına yol açmadan 30 Hz'de düzgün harita render'ı sağlamak amacıyla doğrudan CesiumJS entity'lerine uygulanır. Proje altı hafta içinde teslim edilmekte olup her haftanın sonunda doğrulanmış özelliklere sahip gösterilebilir bir yapı üretilir.

---

## 2. Ürün Vizyonu ve Stratejik Hedefler

### 2.1 Vizyon Bildirisi

UAV sürü operatörlerine, araçlar arasında bağlam değiştirmeyi ortadan kaldıran, komut gecikmesini en aza indiren ve operatörü ön görev planlamasından gerçek zamanlı yürütmeye kadar karmaşık çok sürü görevleri üzerinde tam kontrolde tutan; tek, operasyonel açıdan net, tarayıcı üzerinden erişilebilen bir arayüz sunmak.

### 2.2 Birincil Hedefler

| KİMLİK | Hedef | Gerekçe |
|---|---|---|
| H-01 | Birleşik Operasyonel Tablo | Tüm görev verilerini tek bir 2,5B çalışma alanında sunar — operatörler ekran değiştirmez. |
| H-02 | Çok Sürü Komutası | Birden fazla sürü, her biri farklı görsel kimliğiyle bağımsız olarak tanımlanabilir ve komuta edilebilir. |
| H-03 | Yüksek UAV Sayısı Performansı | Sistem 250 aktif UAV'da operasyonel olarak kullanılabilir kalır. Performans UAV sayısı için feda edilmez. |
| H-04 | Hızlı Görev Planlaması | Rota, hedef, alan ve görev oluşturma normal akışta doğrudan harita üzerinde gerçekleştirilir. |
| H-05 | Kararlı Simülatör Entegrasyonu | WebSocket arayüzü resmi olarak tanımlanır ve 3. Hafta sonuna kadar ortak oturumda doğrulanır. |
| H-06 | Güvenilir Kademeli Teslimat | Her hafta doğrulanmış özelliklerle gösterilebilir bir yapı üretilir. Hiçbir büyük risk son haftaya ertelenmez. |

### 2.3 Tasarım İlkeleri

> **İlkeler:** Bu altı ilke, gereksinimler birbiriyle çakıştığında nasıl çözüme kavuşturulacağını belirler.

1. **Harita önceliği** — Harita çalışma alanıdır. Araçlar ve katmanlar harita operasyonlarına hizmet eder. Harita her zaman kısmen görünür olmalıdır.
2. **Veri yoğunluğu yerine karar hızı** — İlk bakışta görünen bilgi operatörün sonraki kararını desteklemelidir. Dekoratif öğeler zararlıdır.
3. **Kaza ile büyük ölçekli komut önlenmeli** — Bağlam, hedef ve etki, herhangi bir sonuç doğurucu işlem onaylanmadan görünür olmalıdır.
4. **Araç bağlamlı, küresel tutarlı etkileşimler** — Sağ tıklama her zaman güvenle iptal eder ve herhangi bir derinlikte Seçim'e döner.
5. **Render ve veri döngülerinin ayrılması** — Konum render'ı (30 Hz, doğrudan Cesium) panel metin yenileme işleminden (5 Hz, kısıtlı React) ayrılır.
6. **Varsayılan olarak kurtarılabilir** — Operatör her zaman yıkıcı sonuçlar olmaksızın iptal edebilmeli veya güvenli bir duruma dönebilmelidir.

---

## 3. Başarı Metrikleri ve Kabul Kriterleri

### 3.1 Performans Kriterleri

| Metrik | Hedef | Ölçüm Yöntemi |
|---|---|---|
| Maksimum eş zamanlı UAV sayısı | ≥ 250 | 250 UAV yük testi senaryosu |
| Telemetri alım hızı | UAV başına ≈ 30 Hz | WebSocket mesaj frekansı ölçümü |
| UAV konum güncelleme yöntemi | Doğrudan Cesium entity (React render yok) | React DevTools profilleme |
| Panel metin yenileme sıklığı | ≈ 5 Hz (her 200 ms) | setInterval ölçümü |
| Yük altında harita etkileşim gecikmesi | 250 UAV'da algılanabilir gecikme yok | Yük senaryosunda manuel test |
| Komut görünürlük gecikmesi | İletimden itibaren < 500 ms | Zaman tutulmuş manuel test |
| Sağ tıklama iptal tepkisi | < 100 ms, tüm araç durumlarında | Araçlar arası manuel test |
| WebSocket bağlantı kesilme tespiti | Düşüşten itibaren ≤ 2 saniye | Zorunlu ağ bağlantı kesimi testi |

### 3.2 İşlevsel Kabul Kriterleri

| KİMLİK | Kriter | Test |
|---|---|---|
| KK-01 | Ana ekrana istemci tarafı kurulum olmaksızın tarayıcıdan erişilebilir. | URL aç; kurulum istemi olmadığını doğrula. |
| KK-02 | En az iki sürü eş zamanlı olarak görünür, ayırt edilebilir ve bağımsız komuta edilebilir. | İki sürü operasyonel senaryosu. |
| KK-03 | 250 UAV, görünür performans düşüşü olmaksızın canlı konum ve telemetri görüntüler. | 250 UAV yük testi. |
| KK-04 | Beş harita aracının tümü (Seçim, Cetvel, Hedef, Çizim, Genişletici) gereksinimlerine göre çalışır. | Araç bazlı işlevsel inceleme. |
| KK-05 | Rotalar, hedefler, işaretçiler ve alanlar tüm nitelikleriyle kaydedilip yeniden yüklenir. | Kayıt/yükleme döngü testi. |
| KK-06 | On görev komutu türünün tümü atanabilir ve zaman çizelgesinde görünür. | Uçtan uca görev senaryosu. |
| KK-07 | Simülatör telemetrisi alınır ve komutlar doğru formatta iletilir. | Simülasyon sahibiyle entegrasyon testi. |
| KK-08 | Sağ tıklama, beş araç için her etkileşim derinliğinde aktif aracı iptal edip Seçim'e döner. | Sağ tıklama iptal matrisi testi. |
| KK-09 | Anlık Dalış komutu doğru açılır pencereyi tetikler ve haritada yörüngeyi görüntüler. | Dalış komutu test senaryosu. |
| KK-10 | UAV takası renk vurgulama ve onay diyaloğuyla gerçekleşir. | Takas iş akışı testi. |
| KK-11 | WebSocket bağlantı kesilmesi ≤ 2 saniyede kullanıcıya iletilir; yeniden bağlanma telemetriyi otomatik sürdürür. | Ağ kes/bağla simülasyonu. |
| KK-12 | Toplu görev iptali, UI donması veya veri bozulması olmaksızın tamamlanır. | 250 UAV'da toplu iptal dayanıklılık testi. |

---

## 4. Kapsam Tanımı

### 4.1 Kapsam Dahilinde

- Web tabanlı tarayıcı arayüzü: tam birincil operasyon ekranı ve içindeki tüm araçlar, paneller ve katmanlar
- CesiumJS tarafından desteklenen 2,5B harita çalışma alanı — UAV entity render'ı, rota/hedef/alan katmanları, dalış yörüngesi
- Beş araç çubuğu aracının tümü: **Seçim, Cetvel, Hedef, Çizim, Genişletici / Zaman Çizelgesi**
- Sürü oluşturma, gruplama, renk atama, formasyon komutları, kütle merkezi görüntüleme, sürüler arası UAV takası
- UAV seçimi (harita, liste, sürü paneli), özet paneli, gerçek zamanlı telemetri görüntüleme, tüm komut akışları
- On görev komutu türünün tümü: Taksi, Kalkış, Tırmanma, Rota Takibi, Sürüye Katıl, Sürüden Ayrıl, Noktaya Git, Hedefe Git, Anlık Dalış, Piste Dön
- Zaman çizelgesi görünümü: görev atama, sürükle-bırak sıralama, komut geçmişi, sürüye göre akordiyon
- Kamera paneli: görüntüleme alanı, büyütme ve harita-kamera yer değiştirme özelliği
- Dalış yörüngesi görselleştirmesi: komut sonrası yörünge ve isteğe bağlı gerçek zamanlı önizleme
- WebSocket simülatör entegrasyonu: telemetri alımı, harici durum yönetimi, komut çıkışı
- Tüm planlama nesnelerinin kaydedilmesi ve yeniden yüklenmesi: rotalar, hedefler, işaretçiler ve alanlar
- 250 UAV ve birden fazla sürüyle performans doğrulaması; toplu görev iptali dahil
- Simülasyon motoru sahibiyle entegrasyon sözleşmesi tanımı ve onayı

### 4.2 Kapsam Dışında

- Simülasyon motoru iç yapısı, fizik modelleri ve uçuş dinamiği
- Kullanıcı kimlik doğrulama, yetkilendirme, rol tabanlı erişim kontrolü ve oturum belirteçleri
- Kalıcı sunucu taraflı veri depolama, veritabanı şema tasarımı ve arka uç API geliştirme
- Birden fazla istemci arasında çok kullanıcılı eş zamanlı oturum yönetimi
- Mobil veya tablet'e özel duyarlı düzenler
- Çevrimdışı veya bağlantısız çalışma modları
- Yerelleştirme, uluslararasılaştırma ve çok dil desteği
- Otomatik CI/CD boru hattı yapılandırması ve dağıtım altyapısı
- WCAG 2.1 veya eşdeğer standarda göre erişilebilirlik uyumu
- Geçmiş görev oturumlarının tekrar oynatma veya kaydı
- Raporlama, veri dışa aktarma veya görev değerlendirme özellikleri

---

## 5. Terimler Sözlüğü

| Terim | Tanım |
|---|---|
| **UAV (İHA)** | İnsansız Hava Aracı. Arayüzde yönetilen birincil hava aracı varlığı. Kaynak notlarda "HA" olarak anılmaktadır. |
| **Sürü** | Ortak bir komut bağlamı, formasyon veya görevi paylaşan birden fazla UAV'dan oluşan yönetilen grup. |
| **Hedef** | Bir öncelik düzeyi (Düşük, Önemli, Kritik) atanmış operasyonel harita noktası. |
| **İşaretçi** | UAV özet panelinde mesafe görüntülemek için açılır listeden seçilebilen kaydedilmiş referans noktası. |
| **Rota** | Adlandırılmış köşe noktalarından oluşan çizgi tabanlı görev yolu; UAV'a veya sürüye komuta edilebilir. |
| **Alan** | Haritada çokgen veya daire olarak tanımlanan operasyonel bölge. |
| **Zaman Çizelgesi** | Sürüler ve bireysel UAV'lar için planlanan ve geçmişteki görevleri gösteren kronolojik görev takvimi. |
| **Formasyon** | Sürü içindeki UAV'lar için geometrik diziliş deseni; sürü formasyon arayüzü üzerinden komuta edilebilir. |
| **DTED** | Dijital Arazi Yükseklik Verisi — mevcut olduğunda imleç konumunda gösterilen yükseklik verisi. |
| **WGS84** | Dünya Jeodezik Sistemi 1984. Tüm enlem/boylam değerleri için standart yatay koordinat referans sistemi. |
| **EGM96** | Yeryuvarı Yerçekimi Modeli 1996. WGS84 ile birlikte irtifa referansları için kullanılan dikey referans sistemi. |
| **Anlık Dalış** | Bir UAV'ı hemen dalış manevrasına yönlendiren yüksek öncelikli komut. Onay açılır penceresi ve yörünge görselleştirmesi tetikler. |
| **Kütle Merkezi** | Bir sürünün UAV konumlarının hesaplanmış geometrik merkezi — haritada uyum göstergesi olarak görüntülenir. |
| **Kümeleme** | Uzak yakınlaştırma seviyelerinde, üst üste gelen UAV işaretçileri UAV sayısını gösteren tek bir simgeye birleştirilir. |
| **Kuyruk Numarası** | "UAV 01", "UAV 02" vb. biçiminde görüntülenen benzersiz UAV tanımlayıcısı. |
| **Planlanan Rota** | Rota veya navigasyon komutu verildikten sonra haritada render edilen beklenen yol. |
| **uavStore** | UAV kimliğine göre anahtarlanmış React-harici telemetri deposu (düz JS nesnesi veya tek `useRef` konteyneri). |
| **Kısıtlama** | Bir işlevin ne sıklıkla çağrılabileceğini sınırlayan mekanizma — 5 Hz panel metin yenileme döngüsünde kullanılır. |

---

## 6. Paydaşlar ve Kullanıcı Profilleri

### 6.1 Paydaş Haritası

| Rol | İlgi Alanı ve Etki | Birincil Arayüz Alanları |
|---|---|---|
| Görev Komutanı | Üst düzey durumsal farkındalık; yüksek düzey kararları onaylar. | Genel harita görünümü, sürü özet panelleri, onay diyalogları. |
| UAV Operatörü / Kontrolörü | Bireysel UAV'ları veya belirli sürüleri tüm görev aşamaları boyunca komuta eder. | UAV özet paneli, görev komutları, harita komut hareketleri. |
| Görev Planlayıcısı | Görevden önce ve sırasında rota, hedef, alan ve görev takvimini tanımlar. | Çizim, Hedef, Cetvel araçları; Zaman Çizelgesi. |
| Simülasyon Motoru Sahibi | Telemetri akışı sağlar; arayüzden komutları alır ve yürütür. | Entegrasyon ortağı; WebSocket protokol sözleşmesini tanımlar. |
| Geliştirme Ekibi | Arayüzü bu ÜGB'ye göre oluşturur, test eder ve sürdürür. | Belgenin tamamı. |
| Proje Değerlendiricisi / Onaylayıcı | Her haftalık gösterimde ve son teslimatta tamamlanmayı doğrular. | Bölüm 3.2, 13, 14, 17. |

### 6.2 Profil: Görev Komutanı

**Rol:** Tüm aktif sürüler genelinde operasyonel tabloyu yönetir. Yüksek düzey kararlar alır ve sonuç doğurucu komutları onaylar.

**Temel gereksinimler:**
- Her zaman tıklama gerektirmeksizin görünür renk kodlu sürü özeti
- Haritada formasyon uyumunu gösteren sürü başına kütle merkezi göstergesi
- Dalış, Takas ve Toplu İptal için alıcıyı adlandıran zorunlu onay diyalogları
- Harita bağlamı terk edilmeksizin erişilebilen kamera beslemeleri

### 6.3 Profil: UAV Operatörü

**Rol:** Bir veya iki belirli sürüyü ya da bireysel UAV'ları tüm görev aşamaları boyunca yönetir.

**Temel gereksinimler:**
- Tıkla-komuta et iş akışı: haritada UAV seç → komut ver → onayı gör
- Haritadan ayrılmaksızın görünür telemetri paneli (hız, irtifa, yakıt)
- İlgili her komut sonrasında haritada görünür planlanan rota ve dalış yörüngesi
- Sağ tıklama her zaman iptal eder ve Seçim'e döner — yanlış araç etkinleştirmesinden anında kurtarma

### 6.4 Profil: Görev Planlayıcısı

**Rol:** Operasyonel planı tanımlar — rotalar, hedefler, alanlar, görev takvimleri.

**Temel gereksinimler:**
- Ek navigasyon gerektirmeden haritada doğal hissettiren Çizim, Hedef ve Cetvel araçları
- Tüm planlama nesneleri sil-ve-yeniden-çiz gerektirmeden satır içi düzenlenebilir
- Oturumlar arasında çalışmanın kalıcı olması için tüm nesnelerin kaydedilmesi/yüklenmesi
- Çakışma tespiti bulunan zaman çizelgesi sürükle-bırak görev yeniden sıralama

---

## 7. Kullanıcı Hikayeleri

> **Öncelik:** 🔴 `[Z]` Zorunlu &nbsp; 🟡 `[İ]` İstenen &nbsp; 🟢 `[T]` Tercihli

### 7.1 Görev Komutanı Hikayeleri

| KİMLİK | Hikaye | Öncelik |
|---|---|---|
| KH-GK-01 | Bir Komutan olarak, etiket okumadan sürü konumlarını tanımlayabilmek için tüm sürülerin haritada renk kodlu gruplar olarak gösterilmesini istiyorum. | 🔴 [Z] |
| KH-GK-02 | Bir Komutan olarak, tek bakışta operasyonel sağlığı değerlendirmek için etiket, UAV sayısı ve durumu gösteren kalıcı sürü özeti istiyorum. | 🔴 [Z] |
| KH-GK-03 | Bir Komutan olarak, bireysel UAV konumlarına bakmadan uyumu değerlendirmek için her sürünün kütle merkezini haritada görmek istiyorum. | 🔴 [Z] |
| KH-GK-04 | Bir Komutan olarak, kazara yeniden atamayı önlemek için takas yürütülmeden önce her iki UAV'ın farklı renklerde vurgulanmasını istiyorum. | 🔴 [Z] |
| KH-GK-05 | Bir Komutan olarak, eksiksiz durumsal farkındalık için kamera beslemelerini haritayla aynı ekranda görmek istiyorum. | 🟡 [İ] |
| KH-GK-06 | Bir Komutan olarak, doğru varlığın komutu aldığını doğrulamak için dalış komutu verildiğinde alıcıyı adlandıran açılır pencere istiyorum. | 🔴 [Z] |

### 7.2 UAV Operatörü Hikayeleri

| KİMLİK | Hikaye | Öncelik |
|---|---|---|
| KH-OP-01 | Bir Operatör olarak, bilgilendirilmiş komut kararları almak için haritada bir UAV'a tıkladığımda özet panelinde anında hız, irtifa, yakıt ve uyarıları görmek istiyorum. | 🔴 [Z] |
| KH-OP-02 | Bir Operatör olarak, form açmadan navigasyon komutları vermek için UAV seçiliyken harita konumunu orta tıklamayla o UAV'ı yönlendirmek istiyorum. | 🔴 [Z] |
| KH-OP-03 | Bir Operatör olarak, bağlamsal menüye erişmek için harita konumunu orta çift tıklamayla Noktaya Git, Hedef Tanımla, İşaretçi Tanımla seçeneklerinden yararlanmak istiyorum. | 🔴 [Z] |
| KH-OP-04 | Bir Operatör olarak, grup komutları uygulamak için sol tuşu basılı tutarak dairesel seçim alanı sürükleyerek birden fazla UAV seçmek istiyorum. | 🔴 [Z] |
| KH-OP-05 | Bir Operatör olarak, yanlış araç etkinleştirmesinden anında kurtarmak için sağ tıklamanın her zaman aracı iptal etmesini ve Seçim'e dönmesini istiyorum. | 🔴 [Z] |
| KH-OP-06 | Bir Operatör olarak, yoğun ekranda UAV'ın izini kaybetmemek için seçili UAV'ı tek bir tıklamayla haritanın merkezine almak istiyorum. | 🔴 [Z] |
| KH-OP-07 | Bir Operatör olarak, tahmini uç noktayı doğrulamak için dalış komutu sonrasında haritada render edilen dalış yörüngesini görmek istiyorum. | 🔴 [Z] |
| KH-OP-08 | Bir Operatör olarak, metnin titrememesi için telemetri değerlerinin saniyede yaklaşık 5 kez güncellenmesini istiyorum. | 🔴 [Z] |

### 7.3 Görev Planlayıcısı Hikayeleri

| KİMLİK | Hikaye | Öncelik |
|---|---|---|
| KH-GP-01 | Bir Planlayıcı olarak, görev atama için çizgi rota çizmek, adlandırmak, toplam uzunluğu görmek ve kaydetmek istiyorum. | 🔴 [Z] |
| KH-GP-02 | Bir Planlayıcı olarak, dönüş bacağı için rotayı yeniden çizmeden tek bir işlemle tersine çevirmek istiyorum. | 🔴 [Z] |
| KH-GP-03 | Bir Planlayıcı olarak, görsel olarak belirgin üç öncelik düzeyiyle (Düşük, Önemli, Kritik) adlandırılmış hedefler tanımlamak istiyorum. | 🔴 [Z] |
| KH-GP-04 | Bir Planlayıcı olarak, çokgen ve dairesel alan çizmek, m² cinsinden boyutlarını görmek ve yeniden çizmeden nitelikleri düzenlemek istiyorum. | 🔴 [Z] |
| KH-GP-05 | Bir Planlayıcı olarak, Cetvel aracını kullanarak mesafeleri metre, alanları m² cinsinden ölçmek istiyorum. | 🔴 [Z] |
| KH-GP-06 | Bir Planlayıcı olarak, oturumlar arasında çalışmanın kalıcı olması için tüm planlama nesnelerini kaydetmek ve yeniden yüklemek istiyorum. | 🔴 [Z] |
| KH-GP-07 | Bir Planlayıcı olarak, görevleri silip yeniden oluşturmadan yeniden sıralamak için zaman çizelgesinde sürükle-bırak kullanmak istiyorum. | 🔴 [Z] |
| KH-GP-08 | Bir Planlayıcı olarak, zaman çizelgesinde sağ tıklayarak bağlamsal olarak yeni görevler eklemek istiyorum. | 🔴 [Z] |

---

## 8. Sistem Düzeyinde Gereksinimler

> **Öncelik:** 🔴 `[Z]` Zorunlu &nbsp; 🟡 `[İ]` İstenen &nbsp; 🟢 `[T]` Tercihli

| KİMLİK | Gereksinim | Öncelik | Doğrulama |
|---|---|---|---|
| SYS-001 | Sistem tamamen web tabanlı olacaktır. Ana operasyon ekranı, istemci tarafı kurulum gerektirmeksizin modern web tarayıcısıyla erişilebilir olacaktır. | 🔴 [Z] | URL aç; kurulum istemi olmadığını doğrula. |
| SYS-002 | Sistem, birden fazla sürünün eş zamanlı operasyonunu destekleyecektir. Her sürünün benzersiz etiketi, farklı rengi ve kalıcı özet görünümü olacaktır. | 🔴 [Z] | İki sürü operasyonel senaryosu. |
| SYS-003 | Sistem, harita etkileşimi, komut iletimi veya telemetri okunabilirliğini bozmaksızın en az 250 UAV için eş zamanlı canlı konum ve telemetri görüntüleyecektir. | 🔴 [Z] | 250 UAV yük testi. |
| SYS-004 | Rotalar, hedefler, işaretçiler ve alanlar gibi planlama nesneleri kalıcı olarak kaydedilebilir ve sonraki oturumda yeniden yüklenebilir olacaktır. | 🔴 [Z] | Kayıt-yükleme döngü testi. |
| SYS-005 | Harita çalışma alanı, irtifa gösterimi, dalış yörüngesi görüntüleme ve arazi yüksekliği bağlamını destekleyen 2,5B görünüm olarak render edilecektir. | 🔴 [Z] | 2,5B harita görsel inceleme ve yörünge testi. |
| SYS-006 | Herhangi bir araç etkileşimi sırasında, kullanıcı aktif etkileşimi iptal edip harita çalışma alanından çıkmaksızın Seçim aracına güvenle dönmek için sağ tıklayabilecektir. | 🔴 [Z] | Tüm araç durumlarında sağ tıklama iptal testi. |
| SYS-007 | Sistem, harici simülatörle WebSocket üzerinden iletişim kuracaktır. Telemetri alımı ve komut iletimi belgelenmiş entegrasyon sözleşmesinde resmi olarak tanımlanacaktır. | 🔴 [Z] | Simülasyon sahibiyle entegrasyon testi. |
| SYS-008 | WebSocket bağlantı kaybı, 2 saniye içinde kullanıcıya görünür durum bilgisi olarak iletilecektir. Arayüz, düşürülen bağlantı durumunda sessizce başarısız olmayacaktır. | 🔴 [Z] | Zorunlu ağ bağlantı kesimi testi. |
| SYS-009 | Sistem, harita render motoru olarak CesiumJS ile React + Vite kullanılarak Tek Sayfalı Uygulama (TSU) olarak uygulanacaktır. | 🔴 [Z] | Mimari inceleme ve başarılı tarayıcı yapısı. |

---

## 9. İşlevsel Gereksinimler

> **Öncelik:** 🔴 `[Z]` Zorunlu &nbsp; 🟡 `[İ]` İstenen &nbsp; 🟢 `[T]` Tercihli

---

### 9.1 Temel Sistem ve Düzen

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| AG-001 | Ana ekran, her zaman ekran alanının büyük çoğunluğunu kaplayan 2,5B CesiumJS haritasını baskın çalışma alanı olarak sunacaktır. | 🔴 [Z] |
| AG-002 | Harita araçları katlanabilir bir yan panelde veya kompakt araç çubuğunda bulunacaktır. | 🔴 [Z] |
| AG-003 | Her sürünün etiketi, rengi, UAV sayısı ve genel durum göstergesini içeren kalıcı sürü özet alanı görünür olacaktır. | 🔴 [Z] |
| AG-004 | İmlecin anlık enlemi, boylamı ve DTED yüksekliği ekranın sağ alt köşesinde okunabilir biçimde gösterilecektir. | 🔴 [Z] |
| AG-005 | Uzak yakınlaştırma seviyelerinde üst üste gelen UAV işaretçileri otomatik olarak UAV sayısını gösteren tek simgeye kümelenecektir. | 🔴 [Z] |
| AG-006 | Arayüz, UAV kamera beslemelerini görüntülemek için bir kamera paneli alanı içerecektir. | 🟡 [İ] |
| AG-007 | Kullanıcı, kamera panelini büyütebilecek ve ana haritayla yer değiştirebilecek; geri değiştirebilecektir. | 🟡 [İ] |
| AG-008 | Aktif araç göstergesi, seçili UAV kimliği ve WebSocket bağlantı durumu her zaman panel etkileşimi gerektirmeksizin görünür olacaktır. | 🔴 [Z] |
| AG-009 | Ayrıntı panelleri haritayı tamamen kapatmayacaktır. Herhangi bir panel açıkken harita alanının en az %40'ı görünür kalacaktır. | 🟡 [İ] |

---

### 9.2 Fare Etkileşim Modeli

| Fare Eylemi | Davranış | Geçerli Olduğu Yer |
|---|---|---|
| Sol tıklama | Standart seçim; UAV/nesne seçimi; aktif çizim aracı için köşe noktası yerleştirme. | Tüm araçlar |
| Sağ tıklama | Aktif aracı iptal eder; devam eden nokta dizisini iptal eder; Seçim'e döner. | Tüm araçlar, tüm durumlar |
| Orta tıklama | Seçili UAV'ı tıklanan hedef, işaretçi veya rota noktasına yönlendirir. | Seçim aracı, UAV seçili |
| Orta çift tıklama | Konum bağlamsal menüsü açar: Noktaya Git, Hedef Tanımla, İşaretçi Tanımla, Alan Tanımla, İptal. | Seçim aracı |
| Orta tuş sürükleme | Haritayı tüm yönlerde kaydırır. Araç mantığı tarafından hiçbir zaman yakalanmaz. | Tüm araçlar |
| Fare tekerleği | Haritayı imleç konumu etrafında yakınlaştırır veya uzaklaştırır. | Tüm araçlar |

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| ETK-001 | Yukarıda tanımlanan tüm fare etkileşim davranışları tüm araç modlarında tutarlı biçimde uygulanacaktır. | 🔴 [Z] |
| ETK-002 | Sağ tıklama, aktif etkileşim dizisi derinliğinden bağımsız olarak her zaman aktif aracı iptal edip Seçim'e dönecektir. | 🔴 [Z] |
| ETK-003 | Orta tuş sürükleme her zaman haritayı kaydıracak ve araç seçim veya çizim mantığı tarafından hiçbir zaman yakalanmayacaktır. | 🔴 [Z] |
| ETK-004 | Orta tıklama, yalnızca bir UAV açıkça seçiliyken UAV'ı yönlendirmelidir. Boş seçim bağlamında komut verilemeyecektir. | 🔴 [Z] |
| ETK-005 | Aktif araç durumu her zaman görsel olarak belirtilecektir — vurgulanmış düğme, imleç şekli değişimi veya harita üzeri etiket. | 🔴 [Z] |
| ETK-006 | Devam eden çizim etkileşimleri, kullanıcı fareyi hareket ettirirken haritada canlı önizleme olarak render edilecektir. | 🔴 [Z] |
| ETK-007 | Sağ tıklama iptali sonrasında, devam eden tüm çizim köşe noktaları silinecek ve haritada kısmi nesne kalmayacaktır. | 🔴 [Z] |

---

### 9.3 Seçim Aracı

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| SEÇ-001 | Seçim aracı etkinken haritadaki UAV, hedef, rota, alan veya başka bir nesneye sol tıklamak, o nesneyi seçip ilgili ayrıntı bağlamını veya özet panelini açacaktır. | 🔴 [Z] |
| SEÇ-002 | Seçilen UAV, seçim kaynağından bağımsız olarak haritada görsel olarak vurgulanacaktır (farklı renk, çerçeve veya simge değişimi). | 🔴 [Z] |
| SEÇ-003 | Kullanıcı, sol tuşu basılı tutup sürükleyerek dairesel bir bölge tanımlayabilecek ve içindeki tüm UAV'ları seçebilecektir. | 🔴 [Z] |
| SEÇ-004 | Birden fazla seçili UAV, seçilmemiş UAV'lardan açıkça ayırt eden ortak bir "seçili" görsel işlem paylaşacaktır. | 🔴 [Z] |
| SEÇ-005 | Dairesel sürükleme seçimi sonrasında, kullanıcı grubu uygun komut akışı aracılığıyla harita konumuna yönlendirebilecektir. | 🔴 [Z] |
| SEÇ-006 | Orta tuş sürükleme, Seçim aracı etkinken haritayı kaydıracak ve dairesel sürükleme seçimiyle çakışmayacaktır. | 🔴 [Z] |
| SEÇ-007 | Sürüme ait bir UAV seçmek, o UAV'ı eş zamanlı olarak sürü panelinde de vurgulayacaktır. | 🔴 [Z] |

---

### 9.4 Cetvel Aracı

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| CET-001 | Cetvel aracı üç ölçüm modunu destekleyecektir: doğrusal (m), dairesel alan (m²) ve çokgen alan (m²). | 🔴 [Z] |
| CET-002 | Doğrusal ölçümler metre (m) cinsinden görüntülenecektir. | 🔴 [Z] |
| CET-003 | Dairesel ve çokgen alan ölçümleri metrekare (m²) cinsinden görüntülenecektir. | 🔴 [Z] |
| CET-004 | Ölçüm sonuçları haritada okunabilir bir etiket olarak, yakınındaki operasyonel nesneleri kapatmadan görüntülenecektir. | 🔴 [Z] |
| CET-005 | Haritadaki mevcut bir cetvel ölçümüne sağ tıklama, en az bir Sil eylemi içeren bağlamsal menü açacaktır. | 🔴 [Z] |
| CET-006 | Ölçüm etiketleri, kullanıcı nokta yerleştirirken fareyi hareket ettirdiğinde gerçek zamanlı olarak güncellenecektir. | 🟡 [İ] |
| CET-007 | Oturum içinde eş zamanlı olarak birden fazla cetvel ölçümü depolanabilecektir (kalıcı değil; oturum sonunda silinir). | 🟡 [İ] |

---

### 9.5 Hedef Aracı

**Öncelik Düzeyi Görsel Referansı:**

| Öncelik Düzeyi | Amaç | Önerilen Görsel İşlem |
|---|---|---|
| Düşük | Bilgilendirici veya düşük öncelikli hedef. | Nötr renk (gri/mavi); standart simge ağırlığı. |
| Önemli | Aktif operasyonel planla ilgili hedef. | Yükseltilmiş renk (sarı/kehribar); orta simge belirginliği. |
| Kritik | Acil dikkat gerektiren yüksek öncelikli hedef. | Yüksek kontrastlı renk (kırmızı); en büyük veya en belirgin simge. |

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| HDF-001 | Hedef aracı etkinken harita konumuna sol tıklama, o konum için Hedef Ayrıntıları panelini açacaktır. | 🔴 [Z] |
| HDF-002 | Hedefler üç öncelik düzeyini destekleyecektir — Düşük, Önemli ve Kritik — her biri görsel olarak farklı bir temsile sahip olacaktır. | 🔴 [Z] |
| HDF-003 | Hedef Ayrıntıları paneli şu alanları içerecektir: hedef adı, görüntüleme rengi, konum (WGS84/EGM96'da enlem/boylam/irtifa) ve öncelik düzeyi. | 🔴 [Z] |
| HDF-004 | Hedef Ayrıntıları paneli Kaydet ve Sil eylemlerini içerecektir. | 🔴 [Z] |
| HDF-005 | Kaydedilen bir hedef, açıkça silinene kadar haritada kalıcı etiketli işaretçi olarak görünür kalacaktır. | 🔴 [Z] |
| HDF-006 | Haritadaki mevcut bir hedef işaretçisine sağ tıklama, o hedef için Hedef Ayrıntıları panelini açacak ve düzenlemeye olanak sağlayacaktır. | 🔴 [Z] |
| HDF-007 | Hedefin harita konumu, yalnızca ilk oluşturma sırasında değil, ayrıntılar paneli üzerinden de düzenlenebilir olacaktır. | 🔴 [Z] |
| HDF-008 | Tanımlanan hedefler, "Hedefe Git" görev komutuyla UAV'lara komuta edilebilir olacaktır. | 🔴 [Z] |

---

### 9.6 Çizim Aracı — Rotalar, Alanlar ve Çizimler

#### 9.6.1 Çizgi — Rota Çizimi

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| ÇİZ-001 | Kullanıcı, ardışık harita konumlarını tıklayarak çizgi rota çizebilecektir. Her tıklama bir köşe noktası yerleştirir. | 🔴 [Z] |
| ÇİZ-002 | Rota Ayrıntıları paneli, rota adını ve her köşe noktasının koordinatlarını (WGS84/EGM96'da enlem/boylam/irtifa) görüntüleyecektir. | 🔴 [Z] |
| ÇİZ-003 | Kullanıcı, panelde rota adını ve her köşe noktasının koordinat değerlerini yeniden çizmeden düzenleyebilecektir. | 🔴 [Z] |
| ÇİZ-004 | Rota tek bir "Rotayı Tersine Çevir" eylemiyle tersine çevrilebilir olacaktır. 1→2→3 rotası 3→2→1 olarak komuta edilebilecektir. | 🔴 [Z] |
| ÇİZ-005 | Rota Ayrıntıları paneli, tüm köşe noktaları arasında hesaplanan toplam rota uzunluğunu metre cinsinden görüntüleyecektir. | 🔴 [Z] |
| ÇİZ-006 | Rota Ayrıntıları paneli Kaydet ve Sil eylemlerini içerecektir. | 🔴 [Z] |
| ÇİZ-007 | Kaydedilen rotalar, bireysel UAV'lara veya sürülere "Rota Takibi" görev komutu olarak komuta edilebilir olacaktır. | 🔴 [Z] |
| ÇİZ-008 | Rota Takibi komutu verildiğinde, UAV'ın izlemesi beklenen planlanan rota haritada anında görünecek ve komut aktifken kalıcı olacaktır. | 🔴 [Z] |

#### 9.6.2 Çokgen ve Daire — Alan Çizimi

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| ÇİZ-009 | Kullanıcı, ardışık köşe noktaları tıklayarak ve şekli kapatarak çokgen alan çizebilecektir. | 🔴 [Z] |
| ÇİZ-010 | Alan Ayrıntıları paneli şunları görüntüleyecektir: alan adı, görüntüleme rengi, simge, tarama görüntüleme geçişi ve m² cinsinden alan boyutu. | 🔴 [Z] |
| ÇİZ-011 | Alan Ayrıntıları panelindeki tüm değerler, alanı silip yeniden çizmeden düzenlenebilir olacaktır. | 🔴 [Z] |
| ÇİZ-012 | Alan boyutu (m²) çokgen geometrisi değiştiğinde otomatik olarak yeniden hesaplanacaktır. | 🔴 [Z] |
| ÇİZ-013 | Alanlar, tüm geometrik ve görsel nitelikleriyle oturumlar arasında kaydedilebilir ve yeniden yüklenebilir olacaktır. | 🔴 [Z] |
| ÇİZ-014 | Kullanıcı, bir merkez noktasını tıklayıp yarıçapı belirlemek için sürükleyerek haritaya daire çizebilecektir. | 🔴 [Z] |
| ÇİZ-015 | Dairesel çizimler, çokgen alanlarla aynı ad, renk, simge ve görüntüleme niteliklerini destekleyecektir. | 🔴 [Z] |
| ÇİZ-016 | Belirli bir çizilmiş daireye başvurarak bir UAV'a "Daire" komutu verilebilecektir. | 🔴 [Z] |
| ÇİZ-017 | Herhangi bir çizim nesnesinin (çizgi, çokgen, daire) rengi, boyutu ve konumu ayrıntılar paneli üzerinden yeniden çizmeden ayarlanabilecektir. | 🔴 [Z] |

---

### 9.7 Genişletici / Zaman Çizelgesi Aracı

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| ZÇ-001 | Genişletici aracını etkinleştirmek zaman çizelgesi görünümünü açacaktır. Operasyonel bağlam kaybolmaksızın kapatılabilir olacaktır. | 🔴 [Z] |
| ZÇ-002 | Zaman çizelgesi, seçili sürü veya bireysel UAV için planlanan görev takvimini görüntüleyecektir. | 🔴 [Z] |
| ZÇ-003 | Zaman çizelgesindeki sürü satırları, kuyruk numarasına göre bireysel UAV alt satırlarını ortaya çıkarmak için akordiyon biçiminde genişleyecektir. | 🔴 [Z] |
| ZÇ-004 | Geçmiş komutlar (zaten uygulanmış), planlanan görevlerden anında ve okunabilir biçimde görsel olarak ayırt edilecektir. | 🔴 [Z] |
| ZÇ-005 | Kullanıcı, zaman çizelgesi alanında sağ tıklayarak veya açık bir "Görev Ekle" eylemiyle zaman çizelgesine yeni görev ekleyebilecektir. | 🔴 [Z] |
| ZÇ-006 | Görevler zaman çizelgesinde sürükle-bırak ile yeniden sıralanabilecektir. | 🔴 [Z] |
| ZÇ-007 | Sürükle-bırak yeniden sıralama, yürütülmekte olan veya zaten uygulanmış bir görevle çakışacaksa kullanıcı bilgilendirilecektir. | 🟡 [İ] |
| ZÇ-008 | Şu anda görüntülenen varlık bağlamı zaman çizelgesi başlığında her zaman açıkça belirtilecektir. | 🔴 [Z] |
| ZÇ-009 | Zaman çizelgesi görünümü harita referansını engellemeyecektir; zaman çizelgesi açıkken harita kısmen görünür kalacaktır. | 🟡 [İ] |

---

### 9.8 Sürü Yönetimi

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| SRÜ-001 | UAV'lar adlandırılmış, renk kodlu sürüler olarak gruplandırılabilecektir. İlk yapı, geçerli sürü yapısıyla örnek beş UAV sürüsü uçuşu içerecektir. | 🔴 [Z] |
| SRÜ-002 | Her sürünün benzersiz etiketi, farklı görüntüleme rengi ve en az sürü adı, UAV sayısı ve genel durumu gösteren özet alanı olacaktır. | 🔴 [Z] |
| SRÜ-003 | Seçili sürü için formasyon seçenekleri mevcut olacaktır. Kullanıcı tür seçebilecek ve sürüye formasyon komutu verebilecektir. | 🔴 [Z] |
| SRÜ-004 | Haritada sürüye ait bir UAV seçildiğinde, o UAV eş zamanlı olarak sürü panelinde de vurgulanacaktır. | 🔴 [Z] |
| SRÜ-005 | Sürüler arası UAV takası: (a) açılır menülerle seçim; (b) her iki UAV farklı renklerde vurgulanır; (c) onay diyaloğu; (d) onay üzerine yürütülür. | 🔴 [Z] |
| SRÜ-006 | Her sürünün kütle merkezi (UAV konumlarının geometrik merkezi) haritada ayrı bir gösterge olarak görüntülenecektir. | 🔴 [Z] |
| SRÜ-007 | Tek bir "UAV'ı Ortala" eylemi, harita görünümünü seçili UAV üzerinde yeniden konumlandıracaktır. | 🔴 [Z] |
| SRÜ-008 | Sürüye verilen komutlar, içindeki tüm UAV'lara uygulanacaktır. Etkilenen sürü tüm bildirim ve onay diyaloglarında belirtilecektir. | 🔴 [Z] |
| SRÜ-009 | Birden fazla sürü eş zamanlı olarak haritada, panelde ve zaman çizelgesinde görünür ve net biçimde ayırt edilebilir olacaktır. | 🔴 [Z] |

---

### 9.9 UAV Yönetimi ve Özet Paneli

| KİMLİK | Bilgi Grubu | İçerik | Öncelik |
|---|---|---|---|
| UAV-001 | Panel açılışı | UAV haritadan, sürü panelinden veya liste görünümünden seçildiğinde özet paneli açılacaktır. | 🔴 [Z] |
| UAV-002 | Tutarlılık | Seçim kaynağından bağımsız olarak aynı panel düzeni ve veri modeli kullanılacaktır. | 🔴 [Z] |
| UAV-003a | Kimlik | Kuyruk numarası (ör. UAV 01), bağlı sürü adı. | 🔴 [Z] |
| UAV-003b | Canlı telemetri | Hız, irtifa, anlık konum (enlem/boylam), yön ve diğer temel uçuş verileri. | 🔴 [Z] |
| UAV-003c | Yakıt ve menzil | Anlık yakıt miktarı ve mevcut yakıt/hız durumunda tahmini menzil. | 🔴 [Z] |
| UAV-003d | Görev durumu | Bir hedef komuta edilmişse mesafe ve tahmini varış süresi; kalkış pistine mesafe. | 🔴 [Z] |
| UAV-003e | Referans mesafeleri | Herhangi bir işaretçi veya hedefi seçmek için açılır liste; panel seçilen referansa olan mesafeyi görüntüler. | 🔴 [Z] |
| UAV-003f | Uyarılar | Aktif alarm ve arıza koşullarının özlü, okunabilir listesi. | 🔴 [Z] |
| UAV-003g | Çevresel veriler | Derece cinsinden rüzgar yönü ve rüzgar hızı. | 🔴 [Z] |
| UAV-004 | Yenileme hızı | Panel metin değerleri, gelen 30 Hz telemetri hızından bağımsız olarak ≈ 5 Hz (her 200 ms) hızında yenilenecektir. | 🔴 [Z] |
| UAV-005 | Özlülük | Bilgiler sade ve özlü biçimde sunulacaktır. Hiçbir dekoratif öğe kritik bir değeri okuma süresini uzatmayacaktır. | 🔴 [Z] |

---

### 9.10 Görev Komutları

| Komut | Açıklama |
|---|---|
| Taksi | UAV için yer hareketi / taksi iş akışını başlatır. |
| Kalkış | UAV'ı kalkış aşamasına geçirir; zaman çizelgesinde görünür bir kayıt oluşturur. |
| Tırmanma | UAV'ı tanımlanan tırmanma profiline geçirir. |
| Rota Takibi | UAV'ı seçili rotayı takip etmek üzere komuta eder. Planlanan rota haritada anında render edilir. |
| Sürüye Katıl | UAV'ı belirtilen sürü yapısına ekler. |
| Sürüden Ayrıl | UAV'ı mevcut sürü bağlamından çıkarır. |
| Noktaya Git | UAV'ı kullanıcı tarafından belirtilen harita koordinatına yönlendirir. |
| Hedefe Git | UAV'ı önceden tanımlanmış adlandırılmış hedefe yönlendirir. |
| Anlık Dalış | Anlık dalış komutu verir. Zorunlu onay açılır penceresi; haritada yörünge render edilir. |
| Piste Dön | UAV'ın belirlenen kalkış veya iniş pistine dönüşünü başlatır. |

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| GRV-001 | On görev komutu türünün tümü uygulanacak ve bireysel UAV'lara veya sürülere atanabilir olacaktır. | 🔴 [Z] |
| GRV-002 | Komutlar zaman çizelgesi paneli, UAV özet paneli veya harita tabanlı komut hareketleri aracılığıyla atanabilecektir. | 🔴 [Z] |
| GRV-003 | Geçmiş komutlar zaman çizelgesinde görünür ve planlanan görevlerden görsel olarak ayırt edilebilir olacaktır. | 🔴 [Z] |
| GRV-004 | Zaman çizelgesindeki sıralı komutların sırası sürükle-bırak ile değiştirilebilecektir. | 🔴 [Z] |
| GRV-005 | Sürükle-bırak yeniden sıralama, yürütülmekte olan veya zaten uygulanmış bir görevle çakışacaksa kullanıcı uyarılacaktır. | 🟡 [İ] |
| GRV-006 | Rota Takibi komutu verildiğinde, planlanan rota haritada anında görünecek ve komut aktifken kalıcı olacaktır. | 🔴 [Z] |
| GRV-007 | Noktaya Git veya Hedefe Git komutu verildiğinde, amaçlanan varış noktası haritada görsel olarak işaretlenecektir. | 🔴 [Z] |
| GRV-008 | Daire komutu belirli bir çizilmiş daireye başvuracak; komut ve haritadaki daire arasındaki ilişki görsel olarak net olacaktır. | 🔴 [Z] |
| GRV-009 | Bireysel ve toplu görev iptali desteklenecektir; sistem 250 UAV için toplu iptal sırasında kararlı ve duyarlı kalacaktır. | 🔴 [Z] |
| GRV-010 | Her komut; hedef UAV/Sürü kimliği, komut türü, parametreler ve veriliş zaman damgasını içeren bir komut kaydı oluşturacaktır. | 🔴 [Z] |

---

### 9.11 Dalış Yörüngesi ve Bildirimler

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| DAL-001 | Anlık Dalış komutu verildiğinde, komutu alan belirli sürü veya UAV'ı adlandıran bilgilendirici bir açılır pencere anında görünecektir. | 🔴 [Z] |
| DAL-002 | Dalış komutu sonrasında, tahmini dalış yörüngesi şu verileri kullanarak haritada render edilecektir: UAV'ın anlık hızı, anlık irtifası ve belirtilen dalış açısı (varsayılan: 25°). | 🔴 [Z] |
| DAL-003 | Seçili UAV'ın anlık hız ve irtifasına göre sürekli güncellenen isteğe bağlı gerçek zamanlı dalış yörüngesi önizlemesi mevcut olacaktır. | 🟡 [İ] |
| DAL-004 | Gerçek zamanlı dalış yörüngesi önizlemesi kullanıcı tarafından açılıp kapatılabilecektir. Varsayılan durum: kapalı. | 🟡 [İ] |
| DAL-005 | Dalış yörüngesi görselleştirmeleri, irtifa ve arazi bağlamını dikkate alarak 2,5B harita düzleminde render edilecektir. | 🔴 [Z] |

---

### 9.12 Telemetri Görüntüleme ve Canlı Veriler

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| TEL-001 | UAV konumu ve yönelimi, React durumunu tamamen atlayarak CesiumJS entity yöntemleri doğrudan çağrılarak 250 UAV için ≈ 30 Hz hızında güncellenecektir. | 🔴 [Z] |
| TEL-002 | Gelen tüm telemetri verileri, UAV kimliğine göre anahtarlanmış React-harici depoda (düz JS nesnesi veya tek `useRef`) saklanacaktır. | 🔴 [Z] |
| TEL-003 | Panel metin verileri, `setInterval` mekanizması aracılığıyla ≈ 5 Hz (her 200 ms) hızında görüntüye aktarılacaktır. | 🔴 [Z] |
| TEL-004 | UAV başına minimum gerekli telemetri alanları: UAV kimliği, Sürü kimliği, enlem, boylam, irtifa, yön, hız. | 🔴 [Z] |
| TEL-005 | Eksik veya bozuk paketler günlüğe kaydedilecek ve sessizce atılacaktır — kilitlenme, görsel bozulma veya yanlış komut oluşmayacaktır. | 🔴 [Z] |
| TEL-006 | WebSocket bağlantı durumu (bağlı, yeniden bağlanıyor, bağlantı kesildi) her zaman kalıcı durum rozeti olarak gösterilecektir. | 🔴 [Z] |
| TEL-007 | WebSocket mesajları, telemetri çerçeveleri ve komut yanıt çerçevelerinin açıkça ayırt edilmesi için tür ön eki taşıyacaktır. | 🔴 [Z] |

---

### 9.13 Kamera Paneli

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| KAM-001 | UAV kamera beslemelerini görüntülemek için operasyon ekranı düzeninde bir kamera paneli alanı ayrılacaktır. | 🟡 [İ] |
| KAM-002 | Kamera paneli, ana operasyon ekranından ayrılmaksızın kullanıcı tarafından büyütülebilecektir. | 🟡 [İ] |
| KAM-003 | Kullanıcı, kamera paneli ile ana haritanın yerini değiştirebilecektir ve geri değiştirebilecektir. | 🟡 [İ] |
| KAM-004 | Kamera görünümü birincil olduğunda, sürü özeti, araç paneli ve WebSocket durum göstergesi erişilebilir kalacaktır. | 🟡 [İ] |

---

### 9.14 Kayıt, Yükleme ve Kalıcılık

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| KYT-001 | Rotalar, tüm köşe noktaları, adları ve nitelikleriyle birlikte kaydedilebilir ve yeniden yüklenebilir olacaktır. | 🔴 [Z] |
| KYT-002 | Hedefler, ad, harita konumu, renk ve öncelik düzeyi korunarak kaydedilebilir ve yeniden yüklenebilir olacaktır. | 🔴 [Z] |
| KYT-003 | İşaretçiler, adları ve harita konumlarıyla kaydedilebilir ve yeniden yüklenebilir olacaktır. | 🔴 [Z] |
| KYT-004 | Alanlar (çokgen ve daire), tüm görsel ve geometrik nitelikleriyle kaydedilebilir ve yeniden yüklenebilir olacaktır. | 🔴 [Z] |
| KYT-005 | Kaydetme eylemi açıkça başarı geri bildirimi verecektir. Başarısız kayıt, kullanıcıya hata mesajı gösterecektir. | 🔴 [Z] |
| KYT-006 | Yükleme eylemi, kaydedilen nesnelerin tam harita durumunu geri yükleyecektir; nesneler anında görünür, seçilebilir ve düzenlenebilir olacaktır. | 🔴 [Z] |
| KYT-007 | Kaydedilen nesneler bağımsız olarak silinebilecektir. Bir nesnenin silinmesi diğer kaydedilmiş nesneleri etkilemeyecektir. | 🔴 [Z] |

---

## 10. İşlevsel Olmayan Gereksinimler

### 10.1 Performans

| KİMLİK | Gereksinim | Hedef |
|---|---|---|
| PERF-001 | 250 eş zamanlı aktif UAV ile düzgün harita etkileşimi (kaydırma, yakınlaştırma, seçim, çizim). | < 100 ms algılanan yanıt gecikmesi |
| PERF-002 | UAV konum ve yönelim güncellemeleri 250 UAV için tam gelen telemetri hızında uygulanacaktır. | ≈ 30 Hz sürdürülmesi |
| PERF-003 | Panel metin yenilemesi okunabilirliği korumak ve DOM güncelleme maliyetini sınırlamak için 5 Hz ile sınırlandırılacaktır. | 5 Hz / her 200 ms |
| PERF-004 | UI, tüm sürüler genelinde tüm aktif görevlerin toplu iptali sırasında tam duyarlı kalacaktır. | Görünür UI donması yok |
| PERF-005 | WebSocket mesaj işleme tarayıcının ana UI iş parçacığını bloke etmeyecektir. | Çerçeve başına < 5 ms |
| PERF-006 | React bileşen yeniden render'ları gelen telemetri verileri tarafından tetiklenmeyecektir. | Telemetriden sıfır yeniden render |
| PERF-007 | İlk sayfa yükleme süresi (CesiumJS paketi dahil) standart geliştirme iş istasyonunda kabul edilebilir olacaktır. | Hedef: < 10 saniye |

### 10.2 Kullanılabilirlik

| KİMLİK | Gereksinim |
|---|---|
| KUL-001 | Aktif araç her zaman açıkça belirtilecektir — vurgulanmış düğme, imleç şekli değişimi veya harita üzeri etiket. |
| KUL-002 | Herhangi bir panel açıkken harita alanının en az %40'ı görünür kalacaktır. |
| KUL-003 | Anlık Dalış, sürüler arası UAV takası ve toplu iptal, alıcı varlığı adlandıran açık onay gerektirecektir. |
| KUL-004 | Sürü görüntüleme renkleri; birbirinden, seçili durum renklerinden, hedef öncelik renklerinden ve alarm gösterge renklerinden algısal olarak ayırt edilebilir olacaktır. |
| KUL-005 | Zaman çizelgesi, kamera ve harita görünümleri arasında geçiş, kullanıcının operasyonel bağlamını sıfırlamayacaktır. |
| KUL-006 | Tüm paneller, katmanlar ve diyaloglar yalnızca fare kullanılarak kapatılabilecektir. |
| KUL-007 | Sonuç doğurucu komutlar için onay diyalogları, hedef varlığın adını ve gerçekleşecek eylemin açıklamasını içerecektir. |

### 10.3 Güvenilirlik ve Hata Yönetimi

| KİMLİK | Gereksinim |
|---|---|
| GVN-001 | WebSocket bağlantı kesintisi, bağlantı düşüşünden itibaren 2 saniye içinde tespit edilecek ve kullanıcı bilgilendirilecektir. |
| GVN-002 | WebSocket yeniden bağlanma üzerine, sistem sayfa yenilemesi gerektirmeksizin telemetri işlemeyi otomatik olarak sürdürecektir. |
| GVN-003 | Başarısız kayıt işlemi kullanıcıya görünür hata mesajı gösterecektir. Sistem hiçbir zaman sessizce planlama nesnelerini atacaktır. |
| GVN-004 | Bozuk telemetri paketleri günlüğe kaydedilip atılacaktır. Uygulama kilitlenmesine, harita hatalarına veya yanlış komutlara yol açmayacaktır. |
| GVN-005 | Sağ tıklama iptali tüm koşullar altında doğru çalışacaktır — WebSocket kesintisi, kısmi yükleme durumları ve herhangi bir araç hata durumu. |
| GVN-006 | Hiçbir geri alınamaz komut (Dalış, toplu iptal, takas), alıcı varlığını adlandıran açık kullanıcı onayı olmaksızın yürütülmeyecektir. |

### 10.4 Sürdürülebilirlik

| KİMLİK | Gereksinim |
|---|---|
| SRD-001 | Kod tabanı, React ve Vite proje kurallarıyla tutarlı modüler, bileşen tabanlı bir yapıyı izleyecektir. |
| SRD-002 | Entegrasyon sözleşmesi (WebSocket mesaj şeması, alan tanımları, komut formatı, yanıt formatı) proje deposunda bağımsız bir belge olarak tutulacaktır. |
| SRD-003 | Her harita aracının mantığı (Seçim, Cetvel, Hedef, Çizim, Zaman Çizelgesi) ayrı, bağımsız test edilebilir bir modülde kapsüllenecektir. |
| SRD-004 | Telemetri deposu, render güncelleme döngüsü ve panel yenileme kısıtlaması, performans gerekçesini açıklayan satır içi yorumlarla kodda açıkça ayrılacaktır. |
| SRD-005 | Kaynak kod teslim paketi; bağımlılık kurulumu, geliştirme sunucusu, üretim yapısı ve WebSocket uç noktası yapılandırmasını tanımlayan bir README içerecektir. |

---

## 11. Mimari ve Teknik Tasarım

> **Not:** Burada açıklanan mimari, kaynak notlardaki öneriyi yapılandırılmış biçimde ifade etmektedir. Nihai teknoloji seçimleri proje ekibi tarafından doğrulanacaktır.

### 11.1 Katman Mimarisi Genel Bakış

| Katman | Teknoloji | Sorumluluk |
|---|---|---|
| 1. Temel (UI) | React + Vite + CesiumJS (WebGL) | Tek sayfalı web uygulaması; 2,5B/3B coğrafi görselleştirme; 250+ UAV için GPU destekli entity render. |
| 2. İletişim | WebSocket + dizi serileştirilmiş protokol | Kalıcı çift yönlü gerçek zamanlı kanal: simülatörden UI'ya telemetri; UI'dan simülatöre komutlar. |
| 3. Durum Yönetimi | React-harici depo (`window.uavStore` veya `useRef`) | UAV kimliğine göre anahtarlanmış yüksek frekanslı telemetriyi tutar. React'ın bileşen ağacını 30 Hz'de yeniden render etmesini önler. |
| 4. Render | Doğrudan CesiumJS entity güncelleme + kısıtlı panel yenileme | `entity.position.setValue()` ile 30 Hz'de konum güncellemeleri; `setInterval` ile 5 Hz'de panel metni yenilemesi. |

### 11.2 İletişim Katmanı — WebSocket Protokolü

Önerilen telemetri çerçeve formatı *(3. Hafta sonu simülasyon sahibiyle onaylanması zorunludur)*:

```
[ [UAV_KİMLİK, Sürü_KİMLİK, Enlem, Boylam, İrtifa, Yön, Hız], [...], ... ]
```

| KİMLİK | Gereksinim | Öncelik |
|---|---|---|
| İLT-001 | Entegrasyon sözleşmesi 3. Hafta sonuna kadar resmi olarak onaylanacaktır. | 🔴 [Z] |
| İLT-002 | WebSocket mesajları, telemetri ve komut yanıt çerçevelerinin açıkça ayırt edilmesi için tür ön eki taşıyacaktır. | 🔴 [Z] |
| İLT-003 | Hedef telemetri alım hızı: 30 Hz. Sistem hız dalgalanmalarını çökmeden sorunsuz işleyecektir. | 🔴 [Z] |
| İLT-004 | Her komut: hedef UAV/Sürü kimliği, komut türü, parametreler ve zaman damgası içerecektir. | 🔴 [Z] |
| İLT-005 | Simülatörden gelen komut yanıt mesajları zaman çizelgesi ve harita durumuna yansıtılacaktır. | 🔴 [Z] |
| İLT-006 | Bağlantı kesilmesi 2 saniye içinde görünür gösterge tetikleyecektir. Yeniden bağlanmada telemetri işleme otomatik sürdürülecektir. | 🔴 [Z] |

### 11.3 Durum Yönetimi Stratejisi

- Gelen telemetri çerçeveleri hiçbir zaman `useState` veya Redux'a yazılmayacak; yalnızca `window.uavStore` veya tek React `useRef` konteynerine yazılacaktır.
- Depo, UAV başına en son telemetri paketini tutacak şekilde UAV kimliğine göre anahtarlanacaktır.
- Bir panel bileşeni seçili UAV için veri görüntülediğinde, bunu 5 Hz kısıtlı yenileme aracılığıyla depodan okuyacaktır.
- Sürü üyeliği, rota atamaları ve komut kayıtları uygun durumlarda React state kullanabilir.

### 11.4 Render Stratejisi

**UAV konum güncellemeleri (30 Hz):**
- Bir telemetri paketi geldiğinde, karşılık gelen CesiumJS entity'nin konumu `entity.position.setValue()` ile doğrudan güncellenecektir.
- Bu güncelleme yolu React'ı tamamen atlayarak 250 UAV'da harita render'ının düzgün kalmasını sağlar.

**Panel metin güncellemeleri (5 Hz):**
- 200 ms aralığında çalışan bir `setInterval`, seçili UAV için `uavStore`'dan en son telemetriyi okur.
- Yeni değerleri kapsamlı, izole edilmiş bir React state güncellemesi aracılığıyla özet panel bileşenlerine aktarır.
- Her döngü tick'inde yalnızca seçili UAV panel bileşenleri yeniden render işlemine katılır.

### 11.5 Komut ve Durum Akışı

| Adım | Akış Açıklaması |
|---|---|
| 1 | Simülatör WebSocket üzerinden telemetri çerçevesi (UAV durumları dizisi) gönderir. |
| 2 | WebSocket işleyicisi mesajı telemetri olarak tanımlar ve her UAV kaydını `uavStore[UAV_KİMLİK]`'e yazar. |
| 3 | Her UAV kaydı için, karşılık gelen CesiumJS entity'nin konumu ve yönelimi 30 Hz'de doğrudan güncellenir. |
| 4 | `setInterval` (5 Hz), seçili UAV için `uavStore`'dan en son veriyi okur ve kapsamlı React state güncellemesiyle paneli yeniler. |
| 5 | Operatör harita hareketi, zaman çizelgesi paneli veya UAV özet paneli eylemi aracılığıyla komut oluşturur. |
| 6 | Komut, hedef bağlamı, komut türü, parametreler ve zaman damgasıyla paketlenir. |
| 7 | Komut WebSocket üzerinden simülatöre iletilir ve UI tarafı komut geçmişine kaydedilir. |
| 8 | Zaman çizelgesi yeni komutu "planlanan" olarak anında yansıtır; onaylanan yürütme sonrasında "geçmiş"e geçer. |
| 9 | Komut Dalış ise, haritada yörünge render edilir ve alıcıyı adlandıran açılır pencere gösterilir. |

---

## 12. Veri Modelleri ve Entegrasyon Sözleşmeleri

### 12.1 Telemetri Çerçeve Şeması *(Önerilen — Onay Gerektirir)*

| Dizin | Alan Adı | Tür | Birim | Notlar |
|---|---|---|---|---|
| 0 | UAV_KİMLİK | integer | — | Oturum içinde benzersiz ve kararlı UAV tanımlayıcısı. |
| 1 | Sürü_KİMLİK | integer | — | Sürü üyeliği. Herhangi bir sürüde değilse 0 veya null. |
| 2 | Enlem | float64 | derece | WGS84 enlemi. |
| 3 | Boylam | float64 | derece | WGS84 boylamı. |
| 4 | İrtifa | float64 | metre | EGM96 geoide üzerindeki irtifa. |
| 5 | Yön | float32 | derece | Gerçek yön, 0,0–359,9°. |
| 6 | Hız | float32 | m/s | Anlık yer hızı. |
| 7+ | Genişletilmiş alanlar | TBD | TBD | Yakıt seviyesi, rüzgar yönü, rüzgar hızı, alarm kodları. Entegrasyon sözleşmesinde tanımlanacaktır. |

### 12.2 Komut Mesajı Şeması *(Önerilen)*

```json
{
  "tür":            "komut",
  "komut_id":       "<uuid>",
  "verilis_zamani": "<ISO 8601 zaman damgası>",
  "hedef_türü":     "uav | sürü",
  "hedef_id":       <integer>,
  "komut":          "<komut_adı>",
  "parametreler":   { }
}
```

| Komut Adı | Gerekli Parametreler |
|---|---|
| `noktaya_git` | `{ "enlem": float, "boylam": float, "irtifa": float }` |
| `hedefe_git` | `{ "hedef_id": string }` |
| `rota_takibi` | `{ "rota_id": string, "ters": boolean }` |
| `daire` | `{ "daire_id": string }` |
| `anlık_dalış` | `{ "açı": float }` (varsayılan: 25,0) |
| `sürüye_katıl` | `{ "sürü_id": integer }` |
| `sürüden_ayrıl / taksi / kalkış / tırmanma / piste_dön` | `{}` |
| `görevi_iptal_et` | `{ "kapsam": "bireysel | tümü" }` |
| `formasyon` | `{ "formasyon_türü": string }` |

---

## 13. Altı Haftalık Teslimat Planı

> Her haftanın sonunda gösterilebilir, kademeli olarak doğrulanmış bir yapı üretilir. Hiçbir büyük entegrasyon riski son haftaya ertelenmez.

### Hafta 1 — Temel, Çekirdek Düzen ve Temel Araç Seti
*Hedef: Sonraki tüm özelliklerin üzerine inşa edileceği tam operasyonel iskeleti oluşturmak.*

| # | Teslim Edilecek | Açıklama |
|---|---|---|
| 1.1 | Ana 2,5B operasyon ekranı | CesiumJS haritası merkezi çalışma alanı olarak tarayıcıdan erişilebilir TSU. |
| 1.2 | Katlanabilir araç paneli | Beş araç düğmesini içeren kenar çubuğu. |
| 1.3 | Seçim aracı | Tıklama ile seçim; dairesel sürükleme seçimi; seçili durum vurgusu. |
| 1.4 | Cetvel aracı | m / m² gösterimiyle doğrusal, dairesel ve çokgen ölçüm modları. |
| 1.5 | Hedef aracı | Tıkla-oluştur; Hedef Ayrıntıları paneli; öncelik düzeyleri; kaydet; sil. |
| 1.6 | Çizim aracı | Çizgi ve çokgen çizimi; Rota Ayrıntıları ve Alan Ayrıntıları panelleri. |
| 1.7 | Genişletici / Zaman Çizelgesi (iskelet) | Zaman çizelgesi paneli; sürü akordiyon yapısı; temel görev satırı görünümü. |
| 1.8 | Örnek beş UAV sürüsü | Renkler, etiketler ve özet panelle önceden yapılandırılmış sürü. |
| 1.9 | UAV kümeleme | Uzak yakınlaştırmada işaretçi kümeleme; küme başına UAV sayısı görünümü. |
| 1.10 | Kamera paneli | Panel alanı; büyütme; harita-kamera yer değiştirme özelliği. |
| 1.11 | Sağ tıklama iptali | Sağ tıklama tüm araç etkileşimlerini iptal edip Seçim'e doğru şekilde döner. |
| **1.12** | **Haftalık Demo** | **Ana ekranda beş araç ve örnek sürünün gösterimi.** |

### Hafta 2 — UAV Özeti, Sürü Operasyonları ve Telemetri Katmanı
*Hedef: UAV veri sunum katmanını ve tüm sürü yönetimi özelliklerini tamamlamak.*

| # | Teslim Edilecek | Açıklama |
|---|---|---|
| 2.1 | Formasyon komutları | Seçili sürü için formasyon tipi seçici; komut verme. |
| 2.2 | İmleç koordinat görüntüleme | Sağ alt köşede gerçek zamanlı enlem/boylam ve DTED. |
| 2.3 | Dalış yörüngesi önizleme | Hız/irtifa/25° tabanlı gerçek zamanlı ark; açılıp kapatılabilir. |
| 2.4 | Tam UAV özet paneli | 7 bilgi grubunun tamamı; 5 Hz metin yenilemesi. |
| 2.5 | Seçili UAV vurgulama | Harita ve sürü panelinde tutarlı seçili UAV vurgulaması. |
| 2.6 | Sürüler arası UAV takası | Açılır seçim → renk vurgulama → onay → yürütme. |
| 2.7 | UAV'ı Ortala eylemi | Tek eylemle seçili UAV üzerinde harita yeniden konumlandırma. |
| 2.8 | Kütle merkezi görüntüleme | Sürü başına haritada kütle merkezi render edilmesi. |
| 2.9 | Orta tıklama / çift tıklama | Orta tıklamayla noktaya git; orta çift tıklamayla bağlamsal menü. |
| **2.10** | **Haftalık Demo** | **UAV özet paneli; tüm sürü komutları; takas iş akışı; dalış önizleme.** |

### Hafta 3 — Simülatör Entegrasyonu ve Rota / Daire Komutları
*Hedef: Gerçek zamanlı veri ardışık düzenini ve çift yönlü komut kanalını kurmak.*

| # | Teslim Edilecek | Açıklama |
|---|---|---|
| 3.1 | Simülatör entegrasyon başlangıcı | Simülasyon sahibiyle ortak oturum; entegrasyon sözleşmesi onaylandı. |
| 3.2 | WebSocket uygulaması | Bağlantı yaşam döngüsü, telemetri alımı, komut iletimi, durum göstergesi. |
| 3.3 | uavStore (harici durum) | Telemetri React dışında depolanır; 30 Hz konum güncellemeleri CesiumJS'ye doğrudan uygulanır. |
| 3.4 | Panel yenileme kısıtlaması | Yalnızca seçili UAV özet panelini güncelleyen 200 ms `setInterval`. |
| 3.5 | Rota Takibi komutu | Komut verilir; planlanan rota haritada render edilir. |
| 3.6 | Daire ve çizgi çizimi | Dairesel ve çizgisel çizimler; renk, boyut ve konum düzenleme. |
| 3.7 | Daire komutu | Çizilmiş bir daireye başvurarak UAV'a "Daire" görevi verilebilir. |
| 3.8 | Zaman çizelgesi — tam görev görünümleri | İşlevsel akordiyon; sürü ve bireysel UAV görünümleri; görev geçmişi. |
| 3.9 | Entegrasyon sözleşmesi onaylandı | Alan bazlı şema simülasyon sahibiyle onaylandı ve belgelendi. |
| **3.10** | **Haftalık Demo** | **Haritada canlı telemetri alındı; simülatöre temel komutlar gönderildi ve onaylandı.** |

### Hafta 4 — Tam Görev Komut Seti ve Zaman Çizelgesinin Tamamlanması
*Hedef: Uçtan uca görev planlama ve yürütme iş akışlarını etkinleştirmek.*

| # | Teslim Edilecek | Açıklama |
|---|---|---|
| 4.1 | On görev komutu türünün tümü | Taksi, Kalkış, Tırmanma, Rota Takibi, Sürüye Katıl, Sürüden Ayrıl, Noktaya Git, Hedefe Git, Anlık Dalış, Piste Dön. |
| 4.2 | Zaman çizelgesi aracılığıyla görev atama | Tüm görev türleri zaman çizelgesi paneli üzerinden atanabilir. |
| 4.3 | Sürükle-bırak görev yeniden sıralama | Çakışma uyarısıyla zaman çizelgesi sürükle-bırak işlevi. |
| 4.4 | Zaman çizelgesinde komut geçmişi | Geçmiş komutlar görüntülendi ve planlanan görevlerden ayırt edildi. |
| 4.5 | Haritada varış noktası göstergesi | Noktaya Git / Hedefe Git varış noktaları haritada işaretlendi. |
| 4.6 | Anlık Dalış açılır penceresi | Alıcıyı tanımlayan açılır pencere; onay gerektirir. |
| 4.7 | Komut sonrası dalış yörüngesi | Dalış komutu sonrasında haritada yörünge render edilir. |
| 4.8 | Toplu ve bireysel iptal | Bireysel ve tüm UAV kapsamında iptal; sistem kararlılığı doğrulandı. |
| **4.9** | **Haftalık Demo** | **Uçtan uca görev yaşam döngüsü; Anlık Dalış senaryosu.** |

### Hafta 5 — Entegrasyon Testi, Performans Doğrulama ve Kararlılık
*Hedef: Tam sistemi gerçekçi çok sürü yükü altında doğrulamak; önceki haftalardan kalan tüm hataları çözmek.*

| # | Teslim Edilecek | Açıklama |
|---|---|---|
| 5.1 | Çok sürü operasyonel senaryo | En az iki sürüyle sıfırdan tam görev. |
| 5.2 | 250 UAV performans testi | 30 Hz güncelleme hızı, harita kullanılabilirliği ve panel okunabilirliği doğrulandı. |
| 5.3 | Toplu iptal dayanıklılık testi | Tüm aktif görevler eş zamanlı iptal edildi; sistem kararlılığı doğrulandı. |
| 5.4 | Dalış bildirimi ve yörüngesi | Açılır pencere, alıcı kimliği ve yörünge test koşullarında doğrulandı. |
| 5.5 | Kaydet/yükle regresyon testi | Tüm planlama nesnesi türleri doğru şekilde kaydedilip yüklendi. |
| 5.6 | WebSocket kes/bağla testi | Zorunlu kesme; durum 2 saniyede iletildi; yeniden bağlanmada otomatik sürdürme onaylandı. |
| 5.7 | Hata çözümü | 1–4. Haftalardan tüm kritik ve yüksek öncelikli hatalar çözüldü. |
| 5.8 | Özellik regresyon taraması | Tam entegrasyon senaryosu sonrasında tüm özellikler yeniden doğrulandı. |
| **5.9** | **Haftalık Demo** | **Tam entegre sistem adayı; kabul testi başlayabilir.** |

### Hafta 6 — Son Teslimat (03 Ağu – 08 Ağu)
*Hedef: Projeyi temiz bir şekilde kapatmak ve tüm gerekli eserleri teslim etmek.*

| # | Teslim Edilecek | Açıklama |
|---|---|---|
| 6.1 | Son hata çözümü | Kalan tüm kritik ve yüksek öncelikli hatalar çözüldü. |
| 6.2 | Gereksinim tamamlama incelemesi | Bu ÜGB'deki her gereksinim incelendi ve tamamlanma durumu belgelendi. |
| 6.3 | Kaynak kod teslim paketi | README, yapı talimatları ve entegrasyon sözleşmesiyle temiz düzenlenmiş kod tabanı. |
| 6.4 | Proje sunumu | Slayt gösterisi ve canlı demo hazırlandı ve proje onaylayıcısına sunuldu. |
| **6.5** | **Son Teslim** | **Kaynak kodu + sunum + gereksinim onay belgesi.** |

---

## 14. Test ve Kabul Yaklaşımı

### 14.1 Test Stratejisi

| Test Türü | Sıklık | Sorumlu |
|---|---|---|
| Birim / bileşen testi | Her yeni özellik eklemesinde | Geliştirici |
| Haftalık entegrasyon senaryosu | Her haftanın sonunda (1–5. Haftalar) | Geliştirici + haftalık değerlendirici |
| Performans / yük testi | 5. Hafta (mimari değişikliklerde yeniden çalıştırılır) | Geliştirici |
| Tam kabul testi | 6. Hafta | Geliştirici + proje onaylayıcısı |

### 14.2 Test Alanları ve Kabul Kontrolleri

| Test Alanı | Ne Doğrulandığı |
|---|---|
| Araç işlevsel akışları | Seçim, Cetvel, Hedef, Çizim ve Genişletici — tümü uçtan uca test edilir. |
| Fare etkileşim modeli | Sol tıklama, sağ tıklama, orta tıklama, orta çift tıklama, orta tuş sürükleme ve fare tekerleği tüm araç durumlarında çapraz mod çakışması olmadan doğrulanır. |
| Çok sürü operasyonları | İki veya daha fazla sürü eş zamanlı olarak ayırt edilebilir; formasyon komutları, takas iş akışı (onay diyaloğu ve renk vurgulama), kütle merkezi görüntüleme ve seçim vurgulama doğru çalışır. |
| Telemetri ve render | 250 UAV senaryosu: konumlar sürekli güncellenir, harita duyarlı kalır, panel metni 5 Hz'de okunabilir, telemetri tarafından React yeniden render tetiklenmez. |
| Komut dayanıklılığı | Bireysel ve toplu görev atama, iptal ve sürükle-bırak yeniden sıralama tutarlı sistem durumunda doğru tamamlanır. |
| Dalış senaryosu | Açılır pencere görünür, doğru alıcıyı adlandırır ve kapatılır. Yörünge doğru hız/irtifa/açı parametreleriyle render edilir. |
| Kaydet ve yükle | Tüm planlama nesnesi türleri (rotalar, hedefler, işaretçiler, çokgen alanlar, dairesel alanlar) tüm nitelikleriyle kaydedilip yüklenir. |
| WebSocket güvenilirliği | Zorunlu bağlantı kesme: UI bağlantı kesildi durumunu 2 saniyede gösterir. Yeniden bağlanma: sayfa yenilemesi olmadan telemetri otomatik sürdürülür. |
| Sağ tıklama iptal matrisi | Her araç için her etkileşim adımında sağ tıklama test edilir. Tüm durumlarda: etkileşim iptal edilir, kısmi nesne kalmaz, Seçim aracı etkin hale gelir. |

### 14.3 Hata Önceliklendirme

| Önem | Tanım | Çözüm Hedefi |
|---|---|---|
| **Kritik** | Temel operasyonel iş akışını engeller; yanlış komut riski; uygulama çökmesi veya veri bozulması. | Bir sonraki haftalık gösterimden önce çözülmeli. |
| **Yüksek** | Önemli işlevsel eksiklik; operatör kullanılabilirliğini bozar; yanlış veri görüntülenir. | Tespit edildiği haftada çözülmeli. |
| **Orta** | Gereksinimlerle küçük davranışsal uyuşmazlık; operasyonel risk olmaksızın okunabilirliği etkileyen kozmetik sorun. | Takip edilir; son teslimattan önce çözülmeli. |
| **Düşük** | Kozmetik veya cilalama maddesi; operasyonel etki yok; işlevsel sapma yok. | En iyi çaba; çözümsüz kalırsa teslimat notlarına eklenir. |

---

## 15. Risk Kaydı

| KİMLİK | Risk | Olasılık | Etki | Azaltma Stratejisi |
|---|---|---|---|---|
| R-01 | Simülatör entegrasyon sözleşmesi tanımsız veya 3. Haftadan sonra değişiyor. | Orta | Yüksek | 3. Haftanın ilk günü simülasyon sahibiyle ortak oturum düzenlenir. Telemetriye bağlı herhangi bir çalışmaya başlamadan sözleşme onaylanır. |
| R-02 | 250 UAV performans hedefi React yeniden render yükü nedeniyle karşılanamıyor. | Orta | Yüksek | Mimari, 3. Haftadan itibaren harici telemetri deposu ve doğrudan CesiumJS güncellemelerini zorunlu kılar. 5. Haftada gerçek yük altında doğrulama; daha erken tespit edilirse yükseltilir. |
| R-03 | CesiumJS paket boyutu kabul edilemez ilk sayfa yükleme süresine neden oluyor. | Düşük | Orta | Vite kod bölme ve dinamik import kullanılır. 1. Haftada doğrulama. |
| R-04 | Altı veya daha fazla eş zamanlı sürü, algısal olarak belirgin renk paletini tüketiyor. | Orta | Orta | 1. Haftada en az 8–10 belirgin, erişilebilir renk paleti tanımlanır. 5. Haftada 6 sürülü senaryoda doğrulanır. |
| R-05 | Zaman çizelgesinde sürükle-bırak görev yeniden sıralama, aktif veya geçmiş komutlarla ince sıralama hataları oluşturuyor. | Orta | Orta | 4. Haftada sürükle-bırak uygulanırken çakışma algılama mantığı dahil edilir. Kenar durumları için hedefli test senaryoları yazılır. |
| R-06 | Dairesel sürükleme seçimi, orta tuş kaydırmayla çakışıyor. | Düşük | Orta | ETK-003 ve SEÇ-006, fare düğmesiyle kesin ayrım zorunlu kılar. Kod incelemesi paylaşılan olay işleyicisi olmadığını doğrular. |
| R-07 | Altı haftalık takvim sıkışık — 3. Haftada entegrasyon beklenenden uzun sürerse 4. Haftanın komut tamamlanması risk altında. | Orta | Yüksek | Entegrasyon sözleşmesi tartışması 2. Haftada başlatılır. Gerekirse 3. Haftada görüntüleme tamamlanmasından önce komut protokolü önceliklendirilir. |
| R-08 | Genişletilmiş telemetri alanları (yakıt, rüzgar, alarm) simülatör veri akışında mevcut değil. | Düşük | Orta | Tüm gerekli alanlar entegrasyon sözleşmesinde tanımlanır. Simülatör alan sağlayamazsa UI "N/A" görüntüler. |
| R-09 | WebSocket yeniden bağlanma mantığı belirli ağ bağlantı kesim senaryolarında sessizce başarısız oluyor. | Düşük | Yüksek | GVN-001: 2 saniyelik tespit penceresi. GVN-002: otomatik sürdürme. 5. Haftada birden fazla noktada zorunlu bağlantı kesimi ile test edilir. |
| R-10 | Anlık Dalış komutu yanlış sürüye veya UAV'a veriliyor. | Düşük | **Kritik** | DAL-001, komut kabul edilmeden önce alıcıyı adlandıran zorunlu açılır pencereyi şart koşar. GVN-006, tüm geri alınamaz komutlar için açık onay gerektirir. |
| R-11 | Gerçek zamanlı dalış yörüngesi önizlemesi 250 UAV performansını bozan 30 Hz hesaplama yükü getiriyor. | Düşük | Orta | Önizleme yalnızca seçili UAV için geçerlidir. Varsayılan olarak kapalı. Etki gözlemlenirse önizleme güncelleme hızı ana telemetri döngüsünden bağımsız olarak kısıtlanabilir. |

---

## 16. Açık Sorular ve Bağımlılıklar

| # | Soru | Sorumlu | Engelliyor | Çözüm |
|---|---|---|---|---|
| AS-01 | Alan sırası, türler, birimler ve değer aralıkları dahil genişletilmiş alanlar için telemetri dizisinin tam alan tanımı? | Simülasyon sahibi | TEL-004, UAV-003b–g | 3. Hafta sonu |
| AS-02 | Simülatörden gelen komut yanıt mesajı formatı: onay, yürütme durum geçişleri ve hata kodları? | Simülasyon sahibi | İLT-005, GRV-010 | 3. Hafta sonu |
| AS-03 | Kaydedilen planlama nesneleri için kalıcılık mekanizması: tarayıcı localStorage, IndexedDB veya sunucu taraflı REST API? | Geliştirme ekibi | KYT-001–007 | 1. Hafta sonu |
| AS-04 | Sürüler için hangi formasyon türleri mevcut ve her biri için komut parametre seti nedir? | Proje ekibi + Sim sahibi | SRÜ-003 | 2. Hafta |
| AS-05 | Dikey referans sistemi EGM96 mi olmalı? Kaynak notlar hem "E96" hem "EGM96" kullanıyor — koordinat işleme uygulanmadan önce netleştirilmeli. | Proje ekibi + Sim sahibi | HDF-003, ÇİZ-002 | 3. Hafta |
| AS-06 | Sistemin eş zamanlı olarak desteklemesi gereken maksimum sürü sayısı? Renk paleti tasarımını sonuçlandırmak için somut sayı gerekli. | Proje paydaşı | AG-003, SRÜ-002 | 1. Hafta |
| AS-07 | Gerçek zamanlı dalış yörüngesi önizlemesi (DAL-003) yalnızca seçili UAV için mi, yoksa tümü için mi görünür olacak? | Proje ekibi | DAL-003 | 2. Hafta |
| AS-08 | "UAV'ı Ortala" eylemi kameraya animasyonlu uçuş (flyTo) mu gerçekleştirmeli, yoksa anlık konumlandırma kabul edilebilir mi? | UX kararı / proje ekibi | SRÜ-007 | 2. Hafta |
| AS-09 | Desteklenmesi gereken tarayıcı sürümleri ve işletim sistemleri? (Chromium tabanlı tarayıcılar varsayılmakta — sürüm tabanının doğrulanması gerekli.) | Proje paydaşı | SYS-001 | 1. Hafta |
| AS-10 | WebSocket sunucu URL'si derleme zamanında sabit kodlanmış mı, ortam değişkeni aracılığıyla mı, yoksa kullanıcı tarafından mı girilecek? | Geliştirme ekibi | İLT-001, SYS-007 | 3. Hafta |
| AS-11 | Simülatör telemetri iletmeye başlamadan önce el sıkışma veya kimlik doğrulama adımı gerektiriyor mu? | Simülasyon sahibi | İLT-001 | 3. Hafta |
| AS-12 | Bir UAV'ın telemetri akışı kaybolduğunda sistem nasıl davranmalı? (Son bilinen konumu koru / simgeyi soluklaştır / zaman aşımından sonra haritadan kaldır) | Proje ekibi | TEL-005 | 3. Hafta |

---

## 17. Teslimat Kontrol Listesi

### Temel Sistem ve Harita
- [ ] Ana 2,5B CesiumJS harita çalışma alanı kurulum gerektirmeksizin tarayıcıdan erişilebilir.
- [ ] Beş araç düğmesinin tamamını içeren katlanabilir araç paneli çalışır durumda.
- [ ] Etiket, renk ve UAV sayısını içeren sürü özet paneli kalıcı olarak görünür.
- [ ] Sağ alt köşede imleç enlemi / boylamı / DTED görüntüsü mevcut.
- [ ] Uzak yakınlaştırmada UAV kümeleme sayımı görüntüler ve doğru çalışır.
- [ ] Kamera paneli besleme alanı görüntüler; büyütme ve harita-kamera yer değiştirme çalışır.

### Harita Araçları
- [ ] **Seçim aracı:** tıklama ile seçim; dairesel sürükleme seçimi; harita ve sürü panelinde seçili durum vurgulama.
- [ ] **Cetvel aracı:** doğrusal (m), dairesel alan (m²), çokgen alan (m²) modları; sağ tıklama sil.
- [ ] **Hedef aracı:** oluştur; görsel olarak belirgin üç öncelik düzeyi; Hedef Ayrıntıları paneli; kaydet; sil; sağ tıkla düzenle.
- [ ] **Çizim aracı — Çizgi:** çiz; Rota Ayrıntıları paneli (ad, köşe noktaları, toplam uzunluk); düzenle; tersine çevir; kaydet; sil.
- [ ] **Çizim aracı — Çokgen:** çiz; Alan Ayrıntıları paneli (ad, renk, simge, tarama, boyut); düzenle; kaydet; sil.
- [ ] **Çizim aracı — Daire:** çiz; daire komutu verilebilir; kaydet; sil.
- [ ] **Genişletici / Zaman Çizelgesi:** sürüye göre akordiyon; görev ekle; sürükle-bırak yeniden sıralama; geçmiş ve planlanan ayrımı.

### Sürü ve UAV Yönetimi
- [ ] Birden fazla sürü eş zamanlı olarak farklı renk ve etiketlerle görünür.
- [ ] Formasyon komutu seçilebilir ve seçili sürüye iletilebilir.
- [ ] Haritada seçilen UAV → sürü panelinde vurgulanır (ve tersi).
- [ ] Sürüler arası UAV takası: açılır → renk vurgulama → onay diyaloğu → yürütme.
- [ ] UAV'ı Ortala eylemi, haritayı seçili UAV üzerinde merkeze alır.
- [ ] Sürü kütle merkezi haritada sürü başına görünür.
- [ ] UAV özet paneli, yedi bilgi grubunun tamamını 5 Hz yenilemeyle görüntüler.

### Görev Komutları
- [ ] On görev komutu türünün tamamı uygulandı: Taksi, Kalkış, Tırmanma, Rota Takibi, Sürüye Katıl, Sürüden Ayrıl, Noktaya Git, Hedefe Git, Anlık Dalış, Piste Dön.
- [ ] Komutlar zaman çizelgesi ve diğer uygun akışlar aracılığıyla atanabilir.
- [ ] Rota Takibi komutu haritada planlanan rotayı render eder.
- [ ] Anlık Dalış açılır penceresi alıcı sürüyü/UAV'ı tanımlar.
- [ ] Komut sonrası dalış yörüngesi doğru parametrelerle haritada render edilir.
- [ ] Toplu ve bireysel görev iptali 250 UAV'da kararlı çalışır.

### Entegrasyon ve İletişim
- [ ] Simülatörle WebSocket bağlantısı kuruldu ve kararlı.
- [ ] Doğrudan CesiumJS entity güncellemeleriyle 30 Hz telemetri alımı (React yeniden render yok).
- [ ] Seçili UAV metin değerleri için `setInterval` aracılığıyla 5 Hz panel yenilemesi.
- [ ] Entegrasyon sözleşmesi belgesi tamamlandı ve teslimat paketine dahil edildi.
- [ ] Komutlar doğru hedef bağlamı, tür ve zaman damgasıyla iletildi.
- [ ] WebSocket durum göstergesi (bağlı / yeniden bağlanıyor / bağlantı kesildi) her zaman görünür.
- [ ] Bağlantı kesilmesi 2 saniye içinde tespit edilir; yeniden bağlanma telemetriyi otomatik sürdürür.

### Kalıcılık
- [ ] Rotalar, tüm köşe noktaları ve nitelikleriyle kaydedilip yüklendi.
- [ ] Hedefler, ad, konum, renk ve öncelikle kaydedilip yüklendi.
- [ ] İşaretçiler ad ve konumla kaydedilip yüklendi.
- [ ] Alanlar (çokgen ve daire), tüm nitelikleriyle kaydedilip yüklendi.

### Performans ve Kararlılık
- [ ] 250 UAV yük testi tamamlandı; harita etkileşimi kullanılabilir; telemetri okunabilir.
- [ ] Toplu görev iptali test edildi; sistem kararlı ve duyarlı kaldı.
- [ ] React yeniden render profilleme, gelen telemetri paketlerinin yeniden render tetiklemediğini doğruladı.

### Teslimat Eserleri
- [ ] Kaynak kod paketi düzenlendi ve tamamlandı.
- [ ] README; bağımlılık kurulumu, geliştirme sunucusu, derleme ve WebSocket uç noktası yapılandırmasını belgeledi.
- [ ] Entegrasyon sözleşmesi belgesi teslimat paketine dahil edildi.
- [ ] Proje sunumu hazırlandı ve teslim edildi.
- [ ] Gereksinim tamamlama incelemesi onaylayıcı tarafından imzalandı.
- [ ] Son hata listesi önem düzeyi ve çözüm durumuyla belgelendi.

---

## 18. Onaylar

| Rol | Ad / İmza | Tarih |
|---|---|---|
| Hazırlayan | | |
| Teknik İnceleyen | | |
| Onaylayan | | |

---

*Proje-İHA ÜGB — Sürüm 1.0 — Belge Sonu*
