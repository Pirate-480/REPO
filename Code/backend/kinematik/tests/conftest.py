# kinematik/tests/conftest.py
# kinematik/ gerçek bir Python paketi değil (__init__.py yok, main.py'nin
# kendisi sys.path.append ile bunu çözüyor) — pytest'in main.py/state.py gibi
# düz-import modülleri bulabilmesi için kinematik/'i sys.path'e ekler.
import sys
from pathlib import Path

KINEMATIK_ROOT = Path(__file__).resolve().parent.parent
if str(KINEMATIK_ROOT) not in sys.path:
    sys.path.insert(0, str(KINEMATIK_ROOT))

# test_main_smoke.py `from main import app`'TEN (main.py'nin KENDİ sys.path
# bootstrap'ı) ÖNCE, doğrudan `import uav_adapter` ile import ediyor — main.py
# henüz hiç çalışmamışken bu satır olmadan ModuleNotFoundError alınırdı.
# uav_adapter.py'nin import ettiği `uav` paketi (repo kökünde, kinematik/'in
# KARDEŞİ) repo kökünün sys.path'te olmasını gerektiriyor. (Eskiden burada
# `uav/store.py`'nin `from compression import zstd`'si için repo kökünde
# yerel bir geri-taşıma paketi de gerekiyordu — o paket 3.12 varsayımıyla
# yazılmıştı; bu repo artık Python 3.14'te ve stdlib'in kendi
# `compression.zstd`'si zaten aynı compress/decompress arayüzünü sağlıyor,
# üstelik httpx2/pip'in de kullandığı ZstdCompressor/ZstdDecompressor/
# ZstdError'ı da veriyor — geri-taşıma paketi kaldırıldı, artık gereksizdi
# VE stdlib'i gölgeleyip gzip gibi ondan geçen her şeyi bozuyordu.)
PROJECT_ROOT = KINEMATIK_ROOT.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import pytest  # noqa: E402 — sys.path bootstrap yukarida ONCE calismali

import state  # noqa: E402


# flight_state_by_aircraft_id (state.py) MISSION_ID SINIRLARINI ASAN, KASITLI
# olarak cross-test/cross-mission bir dict — active_missions/mission_command_
# log/mission_client_aircraft_ids'in aksine (her biri zaten dosya-basina bir
# local autouse fixture'la izole edilir, bkz. test_join_swarm.py#
# _clean_active_missions), bircok test client_aircraft_ids'i ACIKCA
# VERMEDIGI icin AYNI fallback id'lerde ("1", "2", ...) çakışır. Burada
# temizlenmezse, bir testin TAKEOFF/DIVE/TAXI'si o id'yi "meşgul" birakir ve
# SIRADAKI, ilgisiz bir testin gecerli komutu 409 ile reddedilir. Tek bir
# autouse fixture burada, HER test dosyasini (mevcut + gelecekteki) kapsar.
@pytest.fixture(autouse=True)
def _clean_flight_state():
    saved = dict(state.flight_state_by_aircraft_id)
    state.flight_state_by_aircraft_id.clear()
    yield
    state.flight_state_by_aircraft_id.clear()
    state.flight_state_by_aircraft_id.update(saved)
