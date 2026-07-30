# Mission Retention Uygulama Kayd?

## Ama? ve kapsam

Bu de?i?iklik, tamamlanm?? veya planlama a?amas?nda sonlanm?? mission'lar?n backend
belle?inde s?resiz kalmas?n? ?nler. Aktif g?revler otomatik silinmez; policy yaln?zca
terminal durumdaki g?revlerin RAM'deki ge?ici verisini y?netir.

## Ba?lang??taki davran??

- `active_missions`, rota paketleri, telemetri paket g?nl??? ve planlama te?his
  kay?tlar? mission tamamland?ktan sonra tutuluyordu.
- Sim?lasyon d?ng?s? bitmi? `SwarmEngine` ?rneklerini her tick'te yeniden
  de?erlendiriyordu.
- Telemetri WebSocket'i a??kken mission verisini kimlerin kulland??? izlenmiyordu.
- Takip-izi ?retim thread'i, mission silindikten sonra paketi yeniden yazabilecek
  ba??ms?z bir yar?? noktas?yd?.

## Uygulanan de?i?iklikler

### Merkezi lifecycle ve tahliye

`main.py` i?inde retention bilgisi `SwarmEngine` i?ine eklenmeden, ayr? kay?tlarla
tutulur:

- `mission_terminal_states`: terminal neden, durum ve monotonic biti? zaman?.
- `mission_ws_connections`: mission baz?nda a??k telemetri ba?lant? say?s?.
- `mission_expired_tombstones`: s?n?rl? say?da `EXPIRED` durum kayd?.
- `mission_eviction_stats`: toplam ve neden baz?nda tahliye saya?lar?.

`_mark_mission_terminal()` bir g?revi yaln?zca bir kez terminale ge?irir.
`_evict_mission()` b?t?n mission-scope RAM kay?tlar?n? idempotent olarak temizler:
engine, rota paketleri, takip paketi, telemetri g?nl???, durum, planlama metrikleri,
istek/ar?za te?hisleri ve swarm ba?lant?s? ayn? yerde ele al?n?r.

### Retention ve bellek b?t?esi

`_cleanup_retained_missions()` her sim?lasyon turunda ?a?r?l?r ancak varsay?lan
olarak saniyede en fazla bir kez ?al???r. ?nce retention s?resi ge?mi? terminal
mission'lar temizlenir. Ard?ndan, yaln?zca terminal cache'in paket/debug verisi
bellek b?t?esini a??yorsa en eski ve ba?lant?s?z terminal mission'lar erken
tahliye edilir.

Bu mekanizma aktif mission'lar i?in say? limiti koymaz ve ?al??an orbit g?revlerini
silmez.

### WebSocket ve arka plan g?venli?i

?kili ve JSON telemetri WebSocket'leri a??ld???nda mission'? referans sayac?yla
sabitler, `finally` blo?unda sayac? serbest b?rak?r. Terminal mission'?n retention
s?resi ba?lant? a??kken dolarsa socket 1001 ile kontroll? kapan?r; bir sonraki
cleanup ge?i?i veriyi tahliye eder.

Takip-izi thread'i olu?turdu?u paketi yaln?zca mission h?l? `active_missions`
i?indeyse saklar. B?ylece tahliye edilmi? bir mission'?n paket kayd? yeniden
olu?maz.

### U?u? profili belle?i

Profil export'u art?k ?rnek listesinin snapshot'?yla ?al???r. Mission tamamland???
anda renderer'a g?venli kopya verilir ve `flight_profile_samples` temizlenir.
Bu, retention s?resi boyunca a??r u?u? ge?mi?inin engine i?inde tutulmas?n? ?nler.

## Yap?land?rma

T?m de?erler ortam de?i?keniyle de?i?tirilebilir:

| De?i?ken | Varsay?lan | Etki |
| --- | ---: | --- |
| `SKYPATH_MISSION_RETENTION_S` | `300` | Terminal mission'?n sorgulanabilir tutuldu?u saniye |
| `SKYPATH_MISSION_TERMINAL_MEMORY_BUDGET_BYTES` | `67108864` | Terminal paket/debug cache b?t?esi; `0` erken tahliyeyi kapat?r |
| `SKYPATH_MISSION_CLEANUP_INTERVAL_S` | `1` | Cleanup taramas?n?n azami s?kl??? |
| `SKYPATH_MISSION_EXPIRED_TOMBSTONE_MAX` | `200` | `EXPIRED` durumunun tutuldu?u s?n?rl? kay?t say?s? |

Bu de?erler aktif g?rev kapasitesini s?n?rlamaz. Operasyonel kapasite i?in ileride
ayr? kuyruk/back-pressure politikas? de?erlendirilebilir; ?al??an g?revlerin
sessizce silinmesi bilin?li olarak uygulanmam??t?r.

## API etkileri

- `/health` art?k `mission_retention` alt?nda terminal mission say?s?, WebSocket
  ba?lant? da??l?m?, terminal cache byte tahmini, retention/b?t?e ayarlar?,
  tahliye saya?lar? ve tombstone say?s?n? d?nd?r?r.
- `/plan/status/{mission_id}`, retention sonras? s?n?rl? tombstone d?neminde
  `EXPIRED` d?nd?r?r; bilinmeyen kimlikler `NOT_FOUND` olarak kal?r.
- Terminale ula?an ba?ar?l? mission'?n durumu `FINISHED` olur.

## Beklenen etkiler

| Alan | ?nce | Sonra |
| --- | --- | --- |
| Uzun s?reli RAM | Bitmi? mission say?s?yla art?yordu | Retention ve terminal cache b?t?esiyle s?n?rland? |
| Sim?lasyon taramas? | Bitmi? engine'ler kal?c?yd? | Retention sonras? loop'tan ??kar |
| A??k telemetri socket'i | Tahliye ile ili?kisi yoktu | Mission referans say?m? ve kontroll? s?re sonu var |
| Profil ?rnekleri | Export sonras? da engine'de kalabiliyordu | Tamamlanan mission'da snapshot sonras? serbest |
| Status g?zlemlenebilirli?i | Tahliye g?r?nm?yordu | Health saya?lar? ve `EXPIRED` tombstone mevcut |

## S?n?rlar ve sonraki i?

Bu de?i?iklik RAM'deki mission durumunu y?netir. Rota CSV'leri, u?u? profili PNG'leri
ve rota haritas? artefaktlar? i?in disk retention politikas? ayr? bir ?al??mad?r.
Sonsuz orbit g?revleri aktif kald?klar? s?rece kas?tl? olarak tutulur; bunlar i?in
operat?r?n durdurma komutu veya ayr? bir operasyonel timeout politikas? gerekir.

## Do?rulama

- `main.py` Python s?zdizimi `py_compile` ile do?ruland?.
- Retention yard?mc?lar? i?in birim testleri, s?re dolumu, a??k WebSocket korumas?
  ve terminal bellek b?t?esi tahliyesini kapsar.
