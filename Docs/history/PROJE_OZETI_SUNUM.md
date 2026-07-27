# SkyPath — Sunumluk Proje Özeti

Bu not, Masaüstündeki doğrudan ilişkili proje sürümleri ve güncel `PROGRESS.md` üzerinden hazırlanmıştır. Amaç, hangi denemelerin yapıldığını ve güncel sistemin ne yaptığını kısa ve doğru anlatmaktır.

## Tek cümlelik özet

SkyPath; gerçek sayısal arazi verisi, yasak bölgeler ve uçuş fiziği kısıtları altında, bir İHA/sürü görevi için güvenli rota üretip bunu web tabanlı yer kontrol istasyonunda simüle eden bir sistemdir.

## Sürümler: ne denendi?

| Aşama / klasörler | Temel deneme | Sonuç / sonraki adıma katkı |
|---|---|---|
| `prototip` | GeoTIFF/DTED arazi üzerinde saf Python RRT*, Informed RRT*, PRM* ve BIT*-benzeri planlayıcıların benchmark'ı | Planlamanın gerçek arazi verisinde yapılabildiği gösterildi. BIT*-benzeri kodun tam BIT* olmadığı özellikle kayıt altına alındı. |
| `benchmark`, `eski-proje` | Birden fazla örneklemeli planlayıcı, yol yumuşatma (B-spline, clothoid, Dubins) ve karşılaştırma | Algoritma seçimi ile rota kalitesinin/hızının deneysel karşılaştırması yapıldı. |
| `pipeline` | Arazi yükleme, rota üretme, CSV/JSON dışa aktarma ve yumuşaklık incelemesi | Tek seferlik planner çıktısı, kullanılabilir rota dosyasına dönüştürüldü. |
| `kinematik`, `proje-eski-hali` | Hiyerarşik roadmap + IBIT*; arazi açıklığı, maksimum tırmanış açısı, irtifa tavanı, yasak alan ve dönüş yarıçapı | Noktasal planlamadan fiziksel olarak uçulabilir, emniyet kontrollü 3B rotaya geçildi. |
| `globalPlanning`, `backupp` | Türkiye ölçeğinde roadmap/tile tabanlı global planlama, benchmark ve performans deneyleri | Büyük coğrafyada tekrar kullanılabilir offline veri ve daha hızlı sorgu mimarisi geliştirildi. |
| `suru_cc`, `ronesans`, `fullstack` | React + Cesium tabanlı GCS, sürü simülasyonu, telemetri ve görev arayüzü | Planlayıcının operatörün rota çizebildiği, görevi gönderip izleyebildiği arayüzle birleşmesi sağlandı. |
| `newestPlan - Kopya` | Güncel sistemin önceki çalışma kopyası; resident-RAM, rota çizimi ve arayüz düzeltmeleri | Tam Türkiye verisini RAM'de sıcak tutmanın bellek maliyeti ölçüldü; bu yaklaşımın ~14.2 GiB çalışma seti istediği görüldü. |
| `newestPlan` | Güncel ana sürüm | Güvenlik, performans, rota kalitesi ve uçuş profili iyileştirmeleriyle sunuma uygun entegre sürüm. |

`backup`, `globe` ve tekil dosyalar destek/ara veri niteliğinde: kaydedilmiş rotalar, DEM indirme/veri hazırlama veya yedek içeriyor; bağımsız ürün sürümü değiller. `staj` ise telemetri anomali tespiti üzerine ayrı bir proje olduğundan SkyPath evrimine dahil edilmedi.

## Güncel sistem nasıl çalışıyor?

```text
Operatör (Cesium/React haritası)
  → rota, checkpoint ve yasak bölge çizer; İHA/oluşum seçer
  → backend plan isteği
  → arazi + yasak bölge + uçuş kısıtlarıyla tile-native A* araması
  → rota doğrulama ve yumuşatma
  → fiziksel uçuş/sürü simülasyonu
  → tahmini iz, telemetri, alarm ve uçuş profili arayüzde gösterilir
```

1. Arayüzde operatör rota ve checkpoint'leri çizer, İHA veya formasyon seçer. Gönderme, çizimden ayrı bir `Send Route` onayıyla yapılır.
2. Backend Türkiye için hazırlanmış tile/CSR grafiğini ve arazi yükseklik verisini kullanarak rota arar. Amaç yalnızca en kısa çizgiyi bulmak değil; arazi, NFZ, irtifa tavanı, açıklık ve tırmanış sınırlarına uymaktır.
3. Ham arama sonucu doğrulanır ve gereksiz zikzakları azaltmak için post-process uygulanır. Checkpoint dönüşleri, minimum dönüş yarıçapına uygun fillet/yaylarla yumuşatılır.
4. Koordineli dönüş, bank açısı, hız, tırmanış/alçalma ve terminale yaklaşma davranışını içeren uçuş motoru rotayı takip eder. Formasyon seçilmişse lider rota etrafında formasyon ofsetleri uygulanır.
5. Arayüz, planlanan çizgiyi değil modelin tahmin ettiği gerçek takip izini; ayrıca görev durumu, alarmlar, debug verisi ve uçuş profili grafiğini gösterir.

## Güncel mimari — sunumda söylemek için

- **Planlama çekirdeği (`skypath/`)**: arazi, yasak alan, tile/CSR grafiği, A* araması, ALT sezgiseli, rota doğrulama ve post-process.
- **Backend adaptörü**: GCS isteğini planlama çekirdeğine bağlar; rota ön-ısıtma, checkpoint yumuşatma ve görev/veri uçlarını sağlar.
- **GCS (`suru_cc-proto-1.1.0/`)**: React 19 + Vite + Cesium; rota çizme, görev gönderme, simülasyon/telemetri görünümü.
- **Offline veri**: Türkiye grafiği ve arazi verisi önceden işlenir. Böylece her istekte tüm ülke grafiği yeniden kurulmaz.

## `PROGRESS.md`'den son durum ve önemli iyileştirmeler

- Rota çizilir çizilmez, kullanıcı `Send Route` demeden rota koridoru arka planda ön-ısıtılıyor. Bu yalnızca I/O/cache hazırlığıdır; gönderilen rota yine gerçek istekle yeniden hesaplanır, yani doğruluktan ödün verilmez.
- Yeni hedefin yakında olması tek başına anlık cevap garantisi vermiyor. Ölçümlerde ana gecikmenin çoğu zaman tile yükleme değil, A*'ın ürettiği ham yolun zigzaglılığına bağlı doğrulama ve shortcut işlemleri olduğu görüldü. Rota kalitesi/güvenliği riskine girmemek için bu algoritmik değişim ertelendi.
- Tırmanış veya alçalış üzerindeki checkpoint dönüşlerinin gereksiz reddedilmesi giderildi: dönüş yayı boyunca irtifa enterpolasyonu yapılabiliyor, fakat nihai güvenlik doğrulaması hâlâ aktif.
- 90° dışındaki keskin checkpoint dönüşlerinde yanlış teğet mesafesi hesabı düzeltildi; örneğin yaklaşık 108.8° dönüş artık gereksiz `NoPathError` üretmiyor.
- Dönüşlerde hız limitinin gerçekten yavaşlatma yapması ve hedefte daire çizme sorunu ele alındı: araç terminale yaklaşırken durma zarfına göre yavaşlıyor.
- Harita, gönderilmiş rotanın eski taslak çizimini gizleyip simülasyonun daha gerçekçi takip izini gösteriyor. Arıza enjeksiyonu ekranında görev/İHA seçimi de daha güvenli hâle getirildi.
- Son commit, uçuş profili örnekleme ve görselleştirme işlevini ekliyor (`569971d`).

## Sunumda dürüstçe belirtilebilecek sınırlar

- Uzun veya belirli geometrilerde planlama süresi birkaç saniyeden onlarca saniyeye çıkabilir; darboğaz çoğu kez güvenli post-process'tir.
- WebSocket canlı modunda telemetri alınabiliyor; erken GCS sürümlerinde komut kanalının canlı tarafta sınırlı olduğu belirtilmişti. Sunumda aktif demo akışının backend simülasyonu olduğu net söylenmeli.
- Çalışan backend kaynak değişikliklerini görmek için yeniden başlatılmalıdır; `PROGRESS.md`, aktif görevleri kesmemek için bazı kaynak düzeltmelerinin henüz çalışan sürece alınmadığını not ediyor.

## 30 saniyelik konuşma metni

“Projeye farklı rota planlama algoritmalarını gerçek arazi üzerinde benchmark ederek başladık. Sonra bunu arazi açıklığı, yasak bölgeler, tırmanış limiti ve dönüş yarıçapı gibi gerçek uçuş kısıtlarıyla 3B güvenli planlamaya taşıdık. Güncel sürüm, Türkiye ölçeğinde ön işlenmiş veriyi kullanan planlayıcıyı React/Cesium tabanlı bir yer kontrol istasyonuna bağlıyor. Operatör rota çiziyor, sistem güvenli ve uçulabilir rotayı hesaplıyor, rota fizik motorunda takip edilip telemetri ve uçuş profiliyle görselleştiriliyor.”

## Kaynak notu

Bu özetin güncel davranış ve doğrulama bilgileri `PROGRESS.md` ile güncel Git geçmişinden; geçmiş aşama tanımları ise Masaüstündeki ilgili klasörlerin README'leri, dosya yapıları ve proje durum notlarından çıkarılmıştır. Buradaki test sayıları/ölçümler yeniden çalıştırılmamış, mevcut ilerleme kayıtlarındaki doğrulanmış sonuçlardır.

---

# Teknik Okuma Bölümü: Güncel Planlama ve Simülasyon

Bu bölüm, sistemi anlatmak yerine nasıl düşündüğünü açıklar. “Rota bulundu” ile “uçak bu rotayı gerçekten takip edebilir” aynı problem değildir; SkyPath bu ikisini iki ayrı katmanda ele alır.

## 1. İki ayrı problem

| Katman | Sorduğu soru | Çıktı |
|---|---|---|
| **Planlama** | Başlangıçtan hedefe, arazi/NFZ/uçuş zarfını ihlal etmeden hangi geometrik koridor kullanılabilir? | Doğrulanmış 3B çizgi ve yay parçalarından rota |
| **Simülasyon** | Bu rotayı bank, hızlanma, dönüş ve formasyon davranışı olan araçlar nasıl takip eder? | Zamana bağlı konum, hız, yön, telemetri ve tahmini takip izi |

Bu ayrım önemlidir. Planlama katmanı bir segmentin emniyetli olup olmadığını kanıtlamaya çalışır; simülasyon katmanı ise aracın segmenti ideal bir çizgi gibi anında takip edemeyeceğini kabul eder. Arayüzde gösterilen ana görev izi bu yüzden ham operatör taslağı değil, simülasyonun tahmin ettiği takip izidir.

## 2. Koordinat ve temel varsayımlar

- Operatör konumları enlem-boylam olarak girer; planlama metrik uzayda çalışmak için Türkiye'ye uygun Lambert Conformal Conic projeksiyonuna dönüştürür. Böylece mesafe, hız ve yarıçap metre cinsinden hesaplanır.
- Rota düğümü `x, y, z` üçlüsüdür. `z`, DEM ile aynı düşey referansta MSL irtifası olarak kullanılır; AGL/jeoit dönüşümü yapan ayrı bir katman yoktur.
- Varsayılan planlama zarfı: tavan **3048 m MSL**, maksimum tırmanış/alçalma açısı **20°**, seyir hızı **36.011 m/s (70 KTAS)**, minimum simülasyon hızı **20 m/s**, azami yatış **30°**.
- Arazi emniyeti yalnızca yüzeye temas etmemek değildir: rota, arazi yüksekliğinin en az **100 m** üstünde olmalıdır. Yatay araç/konum belirsizliği ve formasyon yarıçapı da yasak alanın etkin zarfına eklenir.

## 3. Offline hazırlık: neden rota her defasında sıfırdan kurulmaz?

Türkiye ölçeğinde tüm araziyi ve grafı her rota isteğinde kurmak pratik değildir. Bu nedenle pahalı, statik işler offline aşamada yapılır.

1. COP/DEM arazi verisi rasterdan okunur ve planlama koordinat sistemine bağlanır.
2. Arazi üzerinde, farklı irtifa katmanlarında geçerli düğümler ve bunların güvenli bağlantıları üretilir. Mevcut konfigürasyonda grid aralığı 500 m, irtifa katmanları 1500/2000/2500/3000 m'dir.
3. Bir bağlantı grafiğe yazılmadan önce aynı `Validator` ile kontrol edilir: tırmanış açısı, tavan ve arazi görüş hattı (LoS) geçmelidir.
4. Sonuç, ülkeyi 50 km'lik tile'lara bölen CSR (Compressed Sparse Row) biçimindeki disk deposudur. CSR, komşuluk listesini çok az ek yükle sakladığı için A*'ın ihtiyaç duyduğu “bu düğümden nereye gidebilirim?” sorusuna uygundur.
5. Arama hızını artırmak için bazı landmark/ALT alt sınırları da önceden hesaplanabilir. Bunlar rotayı değiştirmez; A*'ın umut vermeyen düğümleri daha erken elemesini sağlar.

Bu tasarımın ana fikri şudur: **arazi ve statik ulaşılabilirlik önceden hazırlanır; görev isteğinde yalnızca ilgili koridor okunur ve dinamik kısıtlar uygulanır.**

## 4. Planlama hattı, adım adım

Güncel ana akış `skypath/service.py` içindeki `PlannerService.plan()` metodudur.

### 4.1 Koridor seçimi ve bellek davranışı

Başlangıç ve hedef birleştirilir; bu doğru etrafında başlangıçta iki yana **25 km** yarı genişlikte bir koridor alınır. Yol bulunamazsa bu genişlik sırasıyla 2x, 4x ve 8x büyütülebilir. Bunun iki faydası vardır:

- Tüm Türkiye grafını aramak yerine, olası rota çevresindeki tile'lar okunur.
- Dar ve doğrudan görevlerde A*'ın düğüm sayısı gereksiz büyümez.

Tile önbelleği 8 GiB olarak ayarlanmıştır. Aynı veya örtüşen koridor yeniden istenirse tile'lar sıcak kalabilir. Ancak bu **doğruluk önbelleği değildir**: daha önceki bir rotayı döndürmez; yalnızca statik veriyi tekrar diskten açma maliyetini düşürür.

İki arama biçimi bulunur:

- **`tile_native` (güncel hızlı yol):** seçilen tile'ları tek dev bir graf içinde birleştirmeden, tile-yerel CSR dizilerinde arar. Dinamik NFZ kenar maskeleri bu yolda da uygulanır.
- **`merged` (güvenli geri dönüş):** seçilen tile'ları geçici bir `GridGraph` içinde birleştirir, KD-tree kurar ve klasik A* çalıştırır.

Tile-native yol hata verirse sistem bunu sessizce gizlemez; loglayıp merged yola düşer. Böylece performans optimizasyonu, rota üretme güvenilirliğinin önüne geçmez.

### 4.2 Yasak bölgeler (NFZ)

Operatörün çizdiği yasak bölge ham poligon olarak kullanılmaz. Araç yarıçapı, yatay güvenlik payı, konum belirsizliği ve gerekiyorsa formasyon zarfıyla şişirilir. Bu iki amaçla sisteme girer:

- Bölgenin içi **hard block**tur: düğüm veya kenar geçilemez.
- Bölgenin dışındaki bir koridor **soft guard** maliyeti alabilir: bu bölüm geçilmez değildir ama A* mümkünse NFZ'ye çok yakın seyretmemeyi tercih eder.

Planlamadan önce NFZ çevresinde bir detour guide oluşturulabilir. Bu bir zorunlu rota değildir; aramaya yararlı bir başlangıç koridoru önerir. Nihai geçerlilik her hâlükârda kenar maskesi ve validator ile belirlenir.

### 4.3 Başlangıç ve hedefi grafa bağlama (attachment)

Operatörün tıkladığı noktanın tam olarak offline graf düğümü olmasını beklemek doğru değildir. Sistem bu yüzden başlangıç ve hedef çevresindeki aday düğümleri KD-tree ile arar, güvenli bağlantıları test eder ve bunları geçici “sanal düğüm” olarak grafa ekler.

Çok bacaklı/checkpoint'li görevde yeni bacağın başlangıcı, önceki bacağın gerçek varış yönünü de alabilir. Böylece yeni bacak, NFZ yüzünden önceki geliş yönüne neredeyse 180° ters dönerek fiziksel açıdan anlamsız bir dönüş yapmaya teşvik edilmez.

### 4.4 A* neyi en aza indiriyor?

A* sadece “metre olarak en kısa yol” aramaz; kenar maliyeti sabit kanat enerji modeline dayanır. Modelin bileşenleri şunlardır:

```text
Seviye uçuş gücü = parazit sürükleme gücü + indüklenmiş sürükleme gücü
Tırmanış maliyeti = ağırlık × pozitif irtifa değişimi
Alçalma = sınırlı enerji kredisi
```

Bu nedenle gereksiz tırmanış, sadece mesafeyi değil maliyeti de artırır. A* önceliği klasik biçimdedir:

```text
f(n) = g(n) + h(n)
```

- `g(n)`: başlangıçtan düğüme kadar biriken enerji maliyeti.
- `h(n)`: hedefe kalan maliyetin **aşırı iyimser olmayan** (admissible) alt sınırı. Düz uçuşun metre başına fiziksel alt sınırı ve zorunlu tırmanış enerjisi kullanılır; ALT landmark bilgisi varsa bu sınır güçlendirilir.

Admissible olmanın anlamı: sezgisel fonksiyon gerçek kalan maliyeti olduğundan büyük söylemez. Bu, A*'ın “hızlı olacağım” derken optimaliteyi keyfî biçimde bozmamasını sağlar.

### 4.5 Her kenar için güvenlik denetimi

`skypath/validate.py` tek doğruluk kaynağıdır; offline graf üretiminde, runtime aramada, smoothing öncesinde ve final doğrulamada aynı semantik kullanılır.

Bir 3B segment için sırasıyla:

1. **Tırmanış/alçalma açısı:** Segment vektöründen hesaplanan `gamma`, limitin altında olmalı.
2. **İrtifa tavanı:** Segmentin iki ucu tavanın üstüne çıkmamalı. Segment doğrusal olduğundan ara `z` değerleri bu iki değer arasında kalır.
3. **Arazi görüş hattı:** Segment yaklaşık her 100 metrede örneklenir. Her örnekte `z >= terrain + 100 m` koşulu aranır.
4. **Şişirilmiş NFZ:** Nokta ya da segment, aktif yasak bölge geometrisini kesmemeli.

Bu kontroller, “A* bir kenar buldu” sonucunun tek başına yeterli görülmemesini sağlar.

### 4.6 Ham yol, shortcut ve fillet

A* çıktısı güvenli olsa bile grid komşulukları yüzünden çok noktalı/zikzaklı olabilir. Post-process dört bilinçli adımdan oluşur:

1. **Raw-path gate:** Ham yol validator'dan bir kez daha geçirilir. Smoothing, güvenli olmayan bir yolu daha güzel göstererek gizleyemez.
2. **Çok geçişli shortcut:** Aradaki bir nokta çıkarıldığında iki komşu arasında doğrudan LoS, gamma ve NFZ kontrolü geçiyorsa o nokta silinir. Bu tek greedy geçiş değil, değişiklik kalmayana veya 32 geçişe kadar tekrar edilir.
3. **Fillet:** Kalan yatay köşelerde, minimum dönüş yarıçapı ile teğet bir yay oluşturulmaya çalışılır. Yay, yalnızca komşu bacaklara sığıyorsa ve yayın kendi örnekleri güvenliyse kabul edilir. Başarısız tek köşe diğer yayları silmez.
4. **Final validation:** Ortaya çıkan her doğru parçası ve her yay tekrar denetlenir. Yayın kirişi değil, yayın kendisi örneklenir; bu önemli ayrıntı köşeden arazi/NFZ kesmeyi engeller.

Fillet için temel geometri şöyledir. Dönüş açısı `θ`, seçilen yarıçap `r` ise bacak üzerindeki teğet geriye çekme mesafesi yaklaşık:

```text
d = r × tan(θ / 2)
```

`d` iki komşu bacağın yarısından büyükse yay fiziksel olarak sığmaz ve o köşe için yeniden planlama gerekebilir. Tırmanışlı checkpoint dönüşlerinde backend'e özel fillet akışı yatay yayı kurup irtifayı yay boyunca enterpole eder; son güvenlik kararı yine validator'ındır.

### 4.7 Plan sonucunda ne döner?

Backend; çizgi/yay segmentlerini, toplam uzunluğu, enerji tahminini, doğrudan mesafeye oranı, genişletme sayısını, kullanılan arama modunu ve her aşamanın süresini döndürür. Aşama süreleri (`cold_load_s`, `attach_s`, `astar_s`, `gate_s`, `shortcut_s`, `fillet_s`, `final_validation_s`) performans sorununu tahminle değil ölçümle ayırmak içindir.

## 5. Simülasyon: planlanan rota nasıl uçuşa dönüşüyor?

Simülasyon kodu `suru_cc-proto-1.1.0/kinematik/main.py` içindedir. Bir görev başlatıldığında rota CSV'si ile `SwarmEngine` yaratılır. Motorun bir lider rotası (`center_uav`) ve her fiziksel İHA için ayrı durum nesnesi vardır.

### 5.1 Liderin durumu

Her `CoordinatedUAVEngine` şu temel durumları taşır:

- Konum: `x, y, z`
- Tutum/kinematik: yaw, pitch, roll, yaw rate, hız ve dikey hız
- Rota durumu: mevcut kesit indeksi, rotada kalan mesafe, bakış mesafesi
- Kaynaklar: ayrı batarya yüzdesi ve yakıt yüzdesi
- Sağlık sinyalleri: motor devri, GPS durumu, en yakın İHA ayrışması, son başarılı güncelleme zamanı

Bu model, altı serbestlik dereceli aerodinamik bir uçak çözücüsü değildir. Ama anlık yön kırılması yerine yatışa bağlı dönüş, hızlanma sınırı, tırmanış ve terminal yaklaşım davranışı uygular. Sunumda doğru ifade: **“kinematik ve enerji farkındalıklı uçuş simülasyonu”**; “tam sertifikasyon seviyesinde aerodinamik model” değil.

### 5.2 Rota takibi: neden yalnızca sonraki waypoint hedeflenmiyor?

Sadece bir sonraki waypoint'e yönelmek, özellikle uzun rota bacaklarında aracın hatta paralel kaçmasına ve keskin köşelerde hedef atlamasına neden olur. Lider bunun yerine:

1. Kendi konumunu ileri yakın rota kesitlerine projekte eder.
2. Bu projeksiyondan itibaren hızına bağlı bir bakış mesafesi seçer: yaklaşık `12 + 1.5 × hız`, fakat 12–70 m aralığında sınırlar.
3. Bu mesafe ilerideki rota üzerinde interpolasyonla gerçek bir hedef noktasına dönüştürülür.
4. Araç bu look-ahead hedefine yönelir; rota indeksi ve kalan rota mesafesi de bu projeksiyondan güncellenir.

Böylece hedef “havada sabit bir waypoint” değil, rota üzerinde ilerleyen rehber noktadır.

### 5.3 Dönüş fiziği ve dönüş öncesi yavaşlama

Lider azami 30° yatışla döner. Koordineli dönüş ilişkisi:

```text
R = V² / (g × tan(φ))
```

Burada `R` dönüş yarıçapı, `V` hız, `φ` bank/yatış açısıdır. Rota önündeki birikimli yön değişimi mesafeye bölünerek eğrilik `κ` hesaplanır. Eğrilik yüksekse güvenli hız:

```text
V_safe = sqrt(g × tan(φ_max) / κ)
```

olarak düşürülür. Bu kritik olarak aracın önceki yaw rate'inden değil, **planlanan rotanın geometrisinden** türetilir. Böylece araç keskin dönüşe gelmeden yavaşlar.

Hız hedefe aniden sıçramaz; liderde en fazla **4 m/s²** ivmelenme/yavaşlama uygulanır. Yaw da tek tick'te istenen açıya dönmez; maksimum yaw rate `g × tan(φ_max) / hız` ile sınırlanır. Böylece havadayken verilen yeni bir hedef ilk karede gerçek dışı keskin yön değişimi oluşturmaz.

### 5.4 Hedefte neden artık daire çizmemeli?

Normal görevlerde araç son noktaya seyir hızıyla girerse, bank sınırlı dönüş yüzünden küçük yakalama küresini ıskalayıp hedef çevresinde dönmeye devam edebilir. Bu yüzden terminal hız zarfı kullanılır:

```text
V_terminal <= sqrt(2 × a_max × kalan_mesafe)
```

Kalan mesafe azaldıkça hedef hız düşer; araç durabilecek şekilde yaklaşır. Bu kural **orbit görevi** için uygulanmaz: orbit rotasında son dairesel bölümün başlangıcına sarılır ve görev bilinçli olarak devam eder.

### 5.5 Formasyon modeli

Sistem `LINE`, `V`, `WALL`, `RIGHT_ECHELON` ve `TURAN` formasyonlarını yerel ofsetler olarak tanımlar. Ofsetler liderin yaw'ı ile dünya koordinatlarına her tick yeniden döndürülür.

Bir takipçinin hedef slotu:

```text
p_slot = p_lider + R(yaw_lider) × offset
```

Sadece bu slot konumuna orantısal olarak gitmek yetersizdir; slot liderle birlikte hareket eder. Bu nedenle takipçi hızı iki parçadan oluşur:

```text
v_istenen = v_lider + ω × offset + k_pos × (p_slot - p_takipçi)
```

- `v_lider`: liderin doğrusal hareketinin feedforward bileşeni,
- `ω × offset`: lider dönerken ofsetin taşıdığı teğetsel hız,
- son terim: konum hatasını kapatan geri besleme (`k_pos = 1.5 s⁻¹`).

Bu ikinci feedforward terimi özellikle büyük V/eşkiyat/hilal formasyonlarında önemlidir: merkezden uzak uçakların dönüşte sürekli geride kalmasını engeller. Takipçi hızının üst sınırı liderdeki gibi 25 m/s, ivme sınırı ise **6 m/s²**'dir.

Başlangıçta geniş sürü, kalkış emniyeti için `LINE` formasyonunda tutulabilir; yeterli rota mesafesi kat edilince seçili seyir formasyonuna geçer. Normal görevin terminal yaklaşımında tekrar `LINE`'a geçilir. Bu geçişte uçaklar yeni slotlarına ışınlanmaz; `reposition=False` sayesinde aynı takip denetleyicisiyle yumuşakça toplanır.

Planlama formasyonun yalnızca görsel bir detay olmadığını da bilir: formasyon zarfı için yan yarıçap, boyuna yarıçap ve dönüş yarıçapı çıkarılır; bunlar rota/NFZ güvenlik mesafesini etkileyebilir.

### 5.6 Formasyon dönüşte neden lideri de yavaşlatıyor?

Lider dönüş yaparken uzak takipçiler daha büyük yay çizmek zorundadır. Lider aynı hızda kalırsa onların gerekli dönüş yarıçapı/hızı gerçekçi olmayabilir. Bu nedenle `SwarmEngine`, liderin dönüş yarıçapını ve formasyondaki en uzak ofseti kullanarak liderin geçici üst hızını azaltır. Amaç, liderin “tek araç için mümkün” manevrayı sürü için imkânsız kılmamasıdır.

### 5.7 Enerji, yakıt ve batarya

Batarya ile yakıt ayrı kaynaklardır:

- **Yakıt**, anlık itki gücünden türetilir. Güç hesabı parazit sürükleme, indüklenmiş sürükleme, yatışın artırdığı yük faktörü ve pozitif dikey hızı içerir. Bu yüzden tırmanış veya sert yatış daha fazla tüketim üretir.
- **Batarya**, aviyonik yükü temsil eden ayrı bir zaman tabanlı drain ile azalır.
- **Motor devri**, uçuşta güç oranından türetilir; motor arızasında veya uçmayan araçta sıfırdır.

Bu verilerden backend, istemci tahmini yerine gerçek simülasyon durumundan risk skoru, batarya eşiğine kalan dakika, tahmini yakıt menzili, görev ilerlemesi ve ETA üretir.

### 5.8 Arıza enjeksiyonu ve alarm ayrımı

Demo/debug arıza enjeksiyonu dört kontrollü davranış sunar:

| Arıza | Simülasyondaki fiziksel/telemetrik etki |
|---|---|
| `MOTOR_FAILURE` | İtki ve slot/rota takibi kesilir; araç mevcut başıyla 18 m/s civarı, 5° süzülüşle alçalır. Yakıt akışı durur, batarya sürer, motor devri 0 olur. |
| `GPS_LOSS` | Araç fiziği çalışmaya devam eder; GCS'e son sağlıklı GPS fix'i gönderilir. Bu, konumun fiziksel olarak durduğu değil telemetrinin donduğu senaryodur. |
| `BATTERY_DROP` | Batarya verilen seviyeye (varsayılan %12) indirilir; yalnızca düşürür, yapay şarj yapmaz. |
| `CLEAR` | Motor/GPS arızasını kaldırır; tüketilmiş batarya/yakıtı geri yüklemez. |

Alarm sistemi simülasyondan ayrıdır. Her İHA'nın kendi `AlarmManager`'ı vardır; simülasyon durumu `TelemetrySnapshot` adaptörüyle kurallara verilir. Böylece düşük batarya, GPS kaybı, motor arızası, bağlantı problemi, geofence ihlali ve en yakın komşu ayrışması gibi alarmlar gerçek simülasyon sinyallerinden türetilir. Aynı alarm aktifken ikinci kez kayıt oluşturulmaz; koşul kalkınca pasifleştirilir, tekrar oluşursa yeni olay olur.

Önemli sınır: GPS kaybında geofence ve uçuş fiziği gerçek `x,y` konumuyla çalışmayı sürdürür; sadece GCS'e gösterilen GPS konumu son fixte kalır. Bu, “ekranda donan uçak aslında hâlâ uçuyor” durumunu kasıtlı biçimde temsil eder.

### 5.9 Telemetri, WebSocket ve görsel takip izi

Backend her araç için konum, irtifa, heading, hız, yakıt/batarya gibi telemetriyi üretir ve görev telemetrisi WebSocket üzerinden arayüze akar. Alarmlar ve ek türetilmiş metrikler HTTP uçlarıyla da alınır.

Görev gönderilmeden önce/sonra, lider motoru rota üzerinde ileri simüle ederek “tahmini takip izi” paketi oluşturabilir. Bu iz, fiziksel dönüş ve hız davranışını içerdiği için düz operatör taslağından daha gerçekçidir. Uçuş profili de liderin hız ve roll değerleri her 0.5 simülasyon saniyesinde hafifçe örneklenerek kaydedilir; ağır grafik üretimi uçuş sonunda ya da bağlantı kapanınca ayrı işte yapılır. Bu tasarım, telemetri tick'ini matplotlib gibi pahalı çizim işlemleriyle yavaşlatmaz.

## 6. Sunumda doğru teknik iddia

> “Sistem, offline hazırlanmış Türkiye ölçekli tile/CSR grafında enerji farkındalıklı A* çalıştırıyor. Her rota arazi açıklığı, tırmanış açısı, irtifa tavanı ve şişirilmiş yasak bölgeler için hem arama sırasında hem de post-process sonrasında doğrulanıyor. Çıkan rota, bank ve hız limitleri olan lider-takipçi sürü motorunda simüle edilerek ham çizgiden ayrı, fiziksel olarak daha anlamlı bir takip izi ve telemetri üretiyor.”

## 7. Bilinçli sınırlar — soru gelirse

- Planner, raster örnekleme ve ön işlenmiş graf çözünürlüğü kadar hassastır; 500 m grid/100 m LoS örneklemesi mikrometre seviyesinde sürekli uzay kanıtı değildir.
- Simülasyon kinematik/enerji farkındalıklıdır fakat rüzgâr, türbülans, detaylı kontrol yüzeyleri, tam aerodinamik katsayı kalibrasyonu veya gerçek otopilotun kapalı çevrim modeli yoktur.
- Formasyon takipçileri liderin yerel slotlarını takip eder; her takipçi için bağımsız küresel path planning yapılmaz. Bu, sürü koordinasyonunu hafifletir fakat aşırı karmaşık engel ortamında daha gelişmiş çoklu-ajan çakışma çözümüne ihtiyaç doğurabilir.
- Alarm altyapısı gerçek veriye bağlanmaya hazırdır; ancak demo modunda sinyaller simülasyondan gelir. Canlı telemetri entegrasyonunda sadece adaptörün gerçek MAVLink/telemetri alanlarıyla beslenmesi gerekir.
