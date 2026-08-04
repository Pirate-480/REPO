"""Disk-mmap, forward-only ALT landmark siniri (v4/v5).

ONEMLI ISIMLENDIRME NOTU: "ALT" burada irtifa (altitude) DEGIL, A* arama
hizlandirmasi icin klasik "A*, Landmarks, Triangle-inequality" teknigidir
(bkz. `landmark_alt.py`). Bu modul ayni teknigin RAM-ici degil, ulke
olcegindeki disk-mmap'li karsiligidir: tum landmark tablosunu belege
yuklemek yerine sadece dokunulan dugumlerin sayfalarini mmap ile RAM'e
getirir.

Tablo dugum-major ``(N, K)`` olur. Eski artifact ``float32`` olarak asagi
yuvarlanmis degerleri tasir; v5 artifact'i ise olcekli ``uint16`` ve her sonlu
degeri yukari yuvarlanmistir. uint16 icin ``65535`` ulasilamaz (+inf) sentinel'i,
``0..65534`` ise ``code * scale``'dir.

v5 admissibility kaniti: ``q(u)`` decode edilmis yukari-yuvarlanmis mesafe ve
``eps`` quantization hata tavani olsun. Legacy float32 kaynak once iki float32
ULP yukari kaldirilir; sonra kodlama
``d(u) <= q(u) <= d(u) + eps`` saglar. Bu nedenle
``min_i(q(c_i)+w_i) - eps <= min_i(d(c_i)+w_i)`` ve ``q(u) >= d(u)``.
Dolayisiyla ``A_L - q(u) <= d(u,t*)``; ALT siniri admissible kalir. ``eps``
manifestte saklanir ve decode aritmetiginin float64 yukari yuvarlamasini da
kapsar.

mmap ile sorguda yalniz dokunulan dugumlerin sayfalari RAM'e girer.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import numpy as np


UINT16_INF = np.uint16(65535)
UINT16_MAX_FINITE = 65534


def encode_uint16_upper(values: np.ndarray, scale: float) -> np.ndarray:
    """Sonlu mesafeleri ``ceil(d / scale)`` ile uint16'ya kodlar.

    Negatif float32 subnormal (eski ``nextafter(0, -inf)`` kalintisi) sifira
    kirpilir. Fonksiyon artifact ureticisinden ayri test edilir.
    """
    if not np.isfinite(scale) or scale <= 0.0:
        raise ValueError("uint16 ALT scale pozitif ve sonlu olmali")
    source = np.asarray(values, dtype=np.float64)
    out = np.full(source.shape, UINT16_INF, dtype=np.uint16)
    finite = np.isfinite(source)
    if np.any(finite):
        codes = np.ceil(np.maximum(source[finite], 0.0) / scale)
        if np.any(codes > UINT16_MAX_FINITE):
            raise ValueError("uint16 ALT scale tabloyu tasirmaya yetmiyor")
        out[finite] = codes.astype(np.uint16)
    return out


def upper_bound_from_float32_down(values: np.ndarray) -> np.ndarray:
    """``nextafter(float32(d), -inf)`` tablosunu kesin mesafe ustune kaldirir.

    Legacy uretici once float32'ye yuvarlayip sonra bir ULP asagi indirdi.
    Orijinal float64 mesafe float32 yuvarlamasinin hangi tarafinda olursa olsun,
    iki float32 ULP yukari cikmak ``>= d`` icin yeterlidir.
    """
    source = np.asarray(values, dtype=np.float32)
    return np.nextafter(
        np.nextafter(source, np.float32(np.inf)), np.float32(np.inf),
    )


def uint16_scale_for(values: np.ndarray) -> float:
    """Bir tabloyu uint16 sonlu araligina sigdiran en kucuk global olcek."""
    source = np.asarray(values)
    finite = source[np.isfinite(source)]
    if finite.size == 0:
        return 1.0
    return float(np.max(np.maximum(finite, 0.0))) / float(UINT16_MAX_FINITE)


def alt_paths(default_table: str | Path, default_manifest: str | Path) -> tuple[Path, Path]:
    """ALT artifact secimi; ``SkyPath_ALT_TABLE`` tek satirlik rollback anahtaridir.

    Ortam degiskeni yeni tabloya ayarlanirsa yanindaki
    ``<tablo-koku>.manifest.json`` kullanilir. Eski tabloya donmek icin
    degiskeni kaldirmak yeterlidir. Ozel manifest gerekirse
    ``SkyPath_ALT_MANIFEST`` onceliklidir.
    """
    table_env = os.environ.get("SkyPath_ALT_TABLE")
    manifest_env = os.environ.get("SkyPath_ALT_MANIFEST")
    if not table_env:
        return Path(default_table), Path(manifest_env) if manifest_env else Path(default_manifest)
    table = Path(table_env)
    manifest = Path(manifest_env) if manifest_env else table.with_suffix(".manifest.json")
    return table, manifest


class DiskALT:
    """mmap ALT tablosu + sorgu basina A_L hazirlama."""

    def __init__(self, table_path: str | Path, manifest_path: str | Path, verify_sha: bool = False):
        self.table_path = Path(table_path)
        self.manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        if verify_sha:  # deploy-butunluk isi; request yolunda degil
            sha = hashlib.sha256(self.table_path.read_bytes()).hexdigest()
            if sha != self.manifest["table_sha256"]:
                raise ValueError("ALT tablo SHA uyusmuyor - bayat/bozuk artifact")
        self.table = np.load(self.table_path, mmap_mode="r")
        if self.table.ndim != 2 or self.table.shape[1] != self.manifest["n_landmarks"]:
            raise ValueError("ALT tablo bicimi manifest ile uyusmuyor (dugum-major (N,K) beklenir)")
        self.encoding = self.manifest.get("encoding", "float32_down")
        if self.encoding == "uint16_upper":
            if self.table.dtype != np.uint16:
                raise ValueError("uint16 ALT manifesti uint16 .npy bekliyor")
            self.scale = float(self.manifest["scale"])
            self.quantization_error = float(self.manifest["quantization_error"])
            if not (np.isfinite(self.scale) and self.scale > 0.0 and
                    np.isfinite(self.quantization_error) and self.quantization_error >= self.scale):
                raise ValueError("uint16 ALT scale/quantization_error gecersiz")
        elif self.encoding == "float32_down":
            if self.table.dtype != np.float32:
                raise ValueError("float32 ALT manifesti float32 .npy bekliyor")
            self.scale = None
            self.quantization_error = 0.0
        else:
            raise ValueError(f"bilinmeyen ALT encoding: {self.encoding}")

    @property
    def n_nodes(self) -> int:
        """Tablodaki toplam dugum (satir) sayisi."""
        return int(self.table.shape[0])

    def close(self) -> None:
        table = getattr(self, "table", None)
        mmap_handle = getattr(table, "_mmap", None)
        if mmap_handle is not None:
            mmap_handle.close()
        if hasattr(self, "table"):
            del self.table

    def distances(self, gids: np.ndarray) -> np.ndarray:
        """Global dugum id'leri icin float64, conservatively decoded mesafeler."""
        rows = self.table[gids, :]
        if self.encoding == "float32_down":
            return rows.astype(np.float64)
        decoded = np.nextafter(rows.astype(np.float64) * self.scale, np.inf)
        decoded[rows == UINT16_INF] = np.inf
        return decoded

    def goal_bounds(self, candidate_gids: np.ndarray, candidate_costs: np.ndarray) -> np.ndarray:
        """A_L vektoru (K,): sanal goal'un attach adaylarindan turetilir."""
        if len(candidate_gids) == 0:
            return np.full(self.table.shape[1], -np.inf, np.float64)
        rows = self.distances(candidate_gids)
        a = np.min(rows + candidate_costs[:, None], axis=0)
        if self.encoding == "uint16_upper":
            # q(c)-eps <= d(c), q(u) >= d(u): modul docstring'indeki kanit.
            return np.nextafter(a - self.quantization_error, -np.inf)
        # Eski float32 artifactinin v4 davranisini bit-esdeger koru.
        return np.nextafter(a, -np.inf)
