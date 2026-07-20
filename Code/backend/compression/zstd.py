# compression/zstd.py
# Python 3.14 stdlib'ine eklenen compression.zstd modulunun kucuk bir
# polyfill'i — bu repo Python 3.12 kullaniyor (kinematik/venv), o modul
# stdlib'te yok. route_core/store.py (vendor edilmis, upstream kod)
# `from compression import zstd; zstd.compress(data, level=...)` /
# `zstd.decompress(data)` bekliyor; ayni imzayi PyPI'daki `zstandard`
# paketiyle karsiliyoruz ki vendor edilen dosyaya DOKUNULMASIN.
import zstandard


def compress(data: bytes, level: int = 3) -> bytes:
    return zstandard.ZstdCompressor(level=level).compress(data)


def decompress(data: bytes) -> bytes:
    return zstandard.ZstdDecompressor().decompress(data)
