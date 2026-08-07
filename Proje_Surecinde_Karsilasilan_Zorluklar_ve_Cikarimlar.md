# Proje Sürecinde Karşılaşılan Zorluklar ve Çıkarımlar

## Genel değerlendirme

Bu projede karşılaştığım temel zorluk, proje başlangıcında sistemin mimarisini, nesnelerin sorumluluklarını ve bileşenler arası ilişkiyi yeterince netleştirmeden uygulama geliştirme aşamasına geçmem oldu. İlk aşamada hızlı biçimde kod yazmaya ve işlev üretmeye odaklandım. Ancak planlama sürecinin yeterince olgun olmaması, projenin ilerleyen aşamalarında tekrar eden mimari değişikliklerine ve zaman kaybına neden oldu.

Bu deneyim, yazılım geliştirme sürecinde kod yazmadan önce analiz, tasarım ve planlama aşamalarına yeterli zaman ayırmanın önemini gösterdi.

## 1. Planlama ve mimari tasarım eksikliği

Proje başlangıcında hangi nesnelerin hangi sorumlulukları üstleneceği, veri akışının nasıl işleyeceği ve sistem bileşenlerinin nasıl haberleşeceği yeterince ayrıntılı biçimde belirlenmeden geliştirmeye başlandı. Bu durum, yeni bir gereksinim ortaya çıktığında mevcut yapının değiştirilmesini zorunlu hale getirdi.

Özellikle uçak yönetimi, görev planlama, telemetri, harita katmanları, çizim araçları ve kullanıcı arayüzü bileşenleri arasındaki sorumluluk sınırları başlangıçta daha açık tanımlanmalıydı. Bu sınırlar net olmadığında, bir alandaki değişiklik başka alanları da etkileyerek mimarinin sürekli yeniden düzenlenmesine yol açtı.

Bu projeye yeniden başlayacak olsaydım ilk olarak aşağıdaki çalışmaları yapardım:

- Sistem bileşenlerini ve sorumluluklarını belirlerdim.
- Kullanıcı, frontend, backend ve telemetri arasındaki veri akışını diyagramlarla gösterirdim.
- Uçuş görevleri için durum diyagramları oluştururdum.
- Hangi verinin hangi katmanda tutulacağını önceden tanımlardım.
- Kritik kullanıcı senaryolarını kod yazmadan önce sıralardım.
- Yeni gereksinimlerin sisteme nasıl ekleneceğini değerlendiren bir mimari plan hazırlardım.

Bu yaklaşım, sonradan eklenen gereksinimlerin büyük mimari değişiklikler gerektirmesini önemli ölçüde azaltırdı.

## 2. Gereksiz kural ve karmaşıklık eklenmesi

Proje ilerledikçe çalışan sisteme bazı ek kurallar ve kontroller eklendi. Bu kuralların bir kısmı işlevsel olarak yararlı olsa da, bazıları sistemin temel ihtiyacını doğrudan karşılamadığı halde ek karmaşıklık oluşturdu.

Gereğinden fazla kural eklemek şu sonuçlara yol açtı:

- Frontend ve backend arasındaki iletişim karmaşıklaştı.
- Bir komutun hangi katmanda kontrol edildiğini takip etmek zorlaştı.
- Aynı durum için birden fazla doğrulama veya durum yönetimi oluştu.
- Hata ayıklama süresi uzadı.
- Performans ve bakım maliyeti arttı.

Bu nedenle yeniden geliştirme yapacak olsaydım, önce minimum uygulanabilir sistemi kurmayı tercih ederdim. Sistemin temel işlevleri kararlı hale gelmeden ek güvenlik, görünüm veya davranış kuralları eklemezdim.

İzleyeceğim yaklaşım şu olurdu:

1. Önce temel uçak, görev ve harita akışını çalıştırmak.
2. Her yeni gereksinimin gerçekten gerekli olup olmadığını değerlendirmek.
3. Kuralı yalnızca tek bir sorumluluk sahibi katmanda uygulamak.
4. Yeni kuralın performans ve bakım etkisini test etmek.
5. Kuralın kullanıcıya sağladığı fayda, getirdiği karmaşıklıktan düşükse eklememek.

## 3. Performans araştırmasının geç yapılması

Harita tabanlı ve gerçek zamanlı veri kullanan uygulamalarda performans, yalnızca kod tamamlandıktan sonra ele alınacak bir konu değildir. Bu projede çizimlerin nerede oluşturulacağı, ekranın ne sıklıkla güncelleneceği ve bileşen durumlarının ne kadar süre bellekte tutulacağı gibi soruların daha erken aşamada araştırılması gerekirdi.

Özellikle React bileşenleri ve Cesium harita motoru birlikte çalışırken dikkat edilmesi gereken noktalar vardır:

- React, kullanıcı arayüzü durumunu ve bileşen yaşam döngüsünü yönetir.
- Cesium, haritadaki uçak, çizgi, alan ve kamera gibi görsel nesneleri yönetir.
- Harita üzerindeki çok sayıdaki nesnenin React ile sürekli yeniden oluşturulması performans sorununa yol açabilir.
- Telemetri ve çizim verilerinin her güncellemede tüm ekranı yeniden çizdirmemesi gerekir.
- Geçici çizimler, kalıcı çizimler ve telemetri verileri farklı güncelleme hızlarıyla ele alınmalıdır.

Projeye yeniden başlasaydım performans açısından aşağıdaki soruları başlangıçta cevaplamaya çalışırdım:

- Haritadaki uçaklar Cesium entity mi, primitive mi veya billboard koleksiyonu ile mi gösterilecek?
- Telemetri kaç milisaniyede bir ekrana yansıtılacak?
- Hangi veriler React state içinde, hangileri ref veya harita motorunda tutulacak?
- Çizim önizlemeleri ile kalıcı geometri aynı güncelleme döngüsünü mü kullanacak?
- Çok sayıda uçak, rota veya bölge varken sistemin sınırları ne olacak?
- Kümelendirme, iz çizgileri ve etiketler hangi uzaklıkta veya yoğunlukta etkinleşecek?

Bu teknik araştırmaların erken yapılması, sonradan oluşabilecek performans problemlerini daha tasarım aşamasında önlemeye yardımcı olurdu.

## 4. Yapay zekâ kullanımında kontrol kaybı riski

Yapay zekâ kullanımı geliştirme sürecini hızlandırdı ve bazı karmaşık görevlerde yardımcı oldu. Ancak sistemin tamamını çok kısa sürede oluşturmaya çalışmak, anlaşılması zor bağımlılıklar ve karmaşık kod parçaları oluşmasına neden olabildi.

Yapay zekâ ile oluşturulan kodun her zaman projenin mevcut mimarisiyle tam uyumlu olduğu varsayılmamalıdır. Kodun ne yaptığını, hangi veriyi değiştirdiğini ve hangi bileşenleri etkilediğini incelemeden sisteme eklemek; ileride çözülmesi zor hatalara yol açabilir.

Bu nedenle gelecekte aşağıdaki yöntemi izlerdim:

- Büyük bir sistemi tek seferde kurmaya çalışmazdım.
- Her işlevi küçük ve test edilebilir parçalara ayırırdım.
- Yapay zekâdan alınan kodu doğrudan eklemek yerine önce incelerdim.
- Her değişiklikten sonra ilgili testi ve kullanıcı senaryosunu çalıştırırdım.
- Kodun sorumluluğunu, veri akışını ve yan etkilerini anlamadan bir sonraki adıma geçmezdim.
- Yapay zekâyı mimari karar verici yerine araştırma, taslak oluşturma ve hata ayıklama yardımcısı olarak kullanırdım.

## 5. Teknoloji seçimi ve sorumluluk paylaşımı

Projede React kullanıcı arayüzü bileşenlerini, Cesium ise harita ve coğrafi görselleştirme katmanını yönetmektedir. Bu ayrım doğru bir temel sağlamaktadır; ancak iki teknolojinin sorumluluk sınırlarının açık tutulması gerekir.

React'in temel sorumlulukları:

- Panel, buton, modal ve form gibi kullanıcı arayüzü bileşenlerini göstermek.
- Seçim, görünürlük ve kullanıcı tercihleri gibi arayüz durumlarını yönetmek.
- Kullanıcı eylemlerini iş akışına dönüştürmek.

Cesium'un temel sorumlulukları:

- Harita, arazi, kamera ve koordinat sistemini yönetmek.
- Uçak ikonları, rota çizgileri, bölgeler ve ölçüm geometrilerini çizmek.
- Coğrafi nesnelerin performanslı şekilde güncellenmesini sağlamak.

Backend'in temel sorumlulukları:

- Görev planlama ve komut doğrulama.
- Uçuş fazı ve görev durumunun otoriter kaynağı olmak.
- Simülasyon veya araç telemetrisi ile uçak durumunu güncellemek.

Bu üç katman arasında sorumluluklar karıştığında; örneğin frontend uçuş fazını tahmin etmeye, Cesium uygulama durumunu yönetmeye veya backend görünüm ayrıntılarına karar vermeye başladığında sistemin bakımı zorlaşır.

## Sonuç

Bu proje bana yalnızca teknik araçları değil, yazılım geliştirme sürecinin planlama ve mimari tasarım yönünü de öğretti. En önemli çıkarımım; hızlı başlamak yerine doğru kapsamla başlamak, küçük ve doğrulanabilir adımlarla ilerlemek ve her bileşenin sorumluluğunu net tutmaktır.

Benzer bir projeye yeniden başlarken daha fazla zamanı aşağıdaki aşamalara ayırırdım:

- Gereksinim analizi
- Sistem mimarisi
- Veri ve durum akışı diyagramları
- Performans araştırması
- Minimum uygulanabilir ürün tasarımı
- Küçük adımlarla geliştirme ve test

Bu yaklaşımın hem geliştirme süresini daha öngörülebilir hale getireceğine hem de ortaya çıkan sistemin daha sade, performanslı ve sürdürülebilir olacağına inanıyorum.