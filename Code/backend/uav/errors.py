"""UAV hata tipleri."""


class UAVError(Exception):
    """Tum UAV hatalarinin tabani."""


class NoPathError(UAVError):
    """Start/goal baglanamadi ya da arama hedefe ulasamadi."""


class NoSafeRawPathError(UAVError):
    """A* sonucu raw path guvenlik denetiminden gecemedi.

    Smoothing bu hatayi asla maskeleyemez (invariant 3).
    """


class UnvalidatedStoreError(UAVError):
    """CSR store'da validated_static / csr_static_validated bayraklari yok."""


class RegionTooLargeError(UAVError):
    """Istenen bbox RAM butcesini asiyor (gelecek global TileProvider icin)."""
