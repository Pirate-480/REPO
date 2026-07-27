"""SkyPath hata tipleri."""


class SkyPathError(Exception):
    """Tum SkyPath hatalarinin tabani."""


class NoPathError(SkyPathError):
    """Start/goal baglanamadi ya da arama hedefe ulasamadi."""


class NoSafeRawPathError(SkyPathError):
    """A* sonucu raw path guvenlik denetiminden gecemedi.

    Smoothing bu hatayi asla maskeleyemez (invariant 3).
    """


class UnvalidatedStoreError(SkyPathError):
    """CSR store'da validated_static / csr_static_validated bayraklari yok."""


class RegionTooLargeError(SkyPathError):
    """Istenen bbox RAM butcesini asiyor (gelecek global TileProvider icin)."""
