"""Alarm eşikleri — TEK bu dosyada tanımlıdır. Kod içinde hiçbir yerde
"magic number" olarak tekrarlanmaz; bir eşiğin değiştirilmesi gerektiğinde
tek değişim noktası burasıdır (bkz. `rules.py`'nin bu sabitleri kullanan
kuralları)."""

# Battery (%) esikleri.
LOW_BATTERY_THRESHOLD_PCT = 20.0
CRITICAL_BATTERY_THRESHOLD_PCT = 10.0

# Son telemetriden bu yana gecen sure (saniye) bu esigi asarsa CONNECTION_LOST.
CONNECTION_LOST_TIMEOUT_S = 3.0

# Varsayilan irtifa/hiz limitleri — SwarmEngine bunlari mission'a ozel
# override edebilir (bkz. rules.py'nin AltitudeLimitRule/OverSpeedRule'u,
# constructor'da varsayilan olarak bu degerleri alir).
#
# DEFAULT_MAX_SPEED_MPS: takipci UAV'lar formasyon yakalarken normal/beklenen
# sekilde liderin V_max'inin (main.py#CoordinatedUAVEngine, tipik 25 m/s)
# UZERINDE bir hiz payina (main.py#SwarmEngine.__init__'teki 1.35x carpani,
# ~33.75 m/s) cikabilir — esik bunun ALTINDA olursa NORMAL/beklenen formasyon
# yakalama manevrasi "asiri hiz" diye YANLIS alarm uretir. Esik bu payin
# BELIRGIN sekilde uzerinde tutulur.
DEFAULT_MAX_ALTITUDE_M = 3000.0
DEFAULT_MAX_SPEED_MPS = 45.0

# Iki İHA arasindaki 3B mesafe bu esigin altina inerse SEPARATION_BREACH.
# Formasyon slot araligi (main.py#SwarmEngine, d=15 m) esigin UZERINDE —
# nominal formasyon ucusu ve formasyonlar arasi gecis manevrasi (slotlar
# gecici olarak yaklasabilir) yanlis alarm uretmesin diye esik d/2 civarinda.
SEPARATION_MIN_M = 8.0
