# alarms/config.py
# Alarm esikleri TEK bu dosyada — kod icinde hicbir yerde "magic number" olarak
# tekrarlanmaz, degistirilmesi gerektiginde tek nokta.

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

# En yakin iki UAV arasi 3B mesafe (metre) bu esigin ALTINA duserse
# SEPARATION_BREACH. Normal formasyon ucusunda slot araligi SwarmEngine'e
# d=15.0m ile kuruluyor (bkz. mission_tasks.py#plan_mission_task) — esik bunun
# BELIRGIN altinda tutulur, aksi halde normal/beklenen formasyon gecisleri
# "cok yakin" diye YANLIS alarm uretir (bkz. DEFAULT_MAX_SPEED_MPS'in AYNI
# ruhtaki yorumu).
SEPARATION_MIN_M = 8.0
