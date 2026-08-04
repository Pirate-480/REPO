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
# bootstrap'ı) ÖNCE, doğrudan `import skypath_adapter` ile import ediyor —
# main.py henüz hiç çalışmamışken bu satır olmadan ModuleNotFoundError
# alınırdı. skypath_adapter.py'nin import ettiği `skypath` paketi (repo
# kökünde, kinematik/'in KARDEŞİ) repo kökünün sys.path'te olmasını
# gerektiriyor. (Eskiden burada `skypath/store.py`'nin `from compression
# import zstd`'si için repo kökünde
# yerel bir geri-taşıma paketi de gerekiyordu — o paket 3.12 varsayımıyla
# yazılmıştı; bu repo artık Python 3.14'te ve stdlib'in kendi
# `compression.zstd`'si zaten aynı compress/decompress arayüzünü sağlıyor,
# üstelik httpx2/pip'in de kullandığı ZstdCompressor/ZstdDecompressor/
# ZstdError'ı da veriyor — geri-taşıma paketi kaldırıldı, artık gereksizdi
# VE stdlib'i gölgeleyip gzip gibi ondan geçen her şeyi bozuyordu.)
PROJECT_ROOT = KINEMATIK_ROOT.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
