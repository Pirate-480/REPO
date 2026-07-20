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
# KARDEŞİ) VE `uav/store.py`'nin `from compression import zstd`'si (repo
# kökündeki yerel geri-taşıma paketi) İKİSİ DE repo kökünün sys.path'te
# olmasını gerektiriyor.
PROJECT_ROOT = KINEMATIK_ROOT.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
