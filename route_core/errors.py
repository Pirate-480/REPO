"""RouteCore hata tipleri."""


class RoutePlannerError(Exception):
    """Tum RouteCore hatalarinin tabani."""


class NoPathError(RoutePlannerError):
    """Start/goal baglanamadi ya da arama hedefe ulasamadi."""


class NoSafeRawPathError(RoutePlannerError):
    """A* sonucu raw path guvenlik denetiminden gecemedi.

    Smoothing bu hatayi asla maskeleyemez (invariant 3).
    """


class UnvalidatedStoreError(RoutePlannerError):
    """CSR store'da validated_static / csr_static_validated bayraklari yok."""


class RegionTooLargeError(RoutePlannerError):
    """Istenen bbox RAM butcesini asiyor (gelecek global TileProvider icin)."""
