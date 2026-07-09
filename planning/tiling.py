import math


def tile_id(lat: float, lon: float, tile_size_deg: float) -> tuple[int, int]:
    """Return the integer tile row/column for geographic coordinates."""
    if tile_size_deg <= 0:
        raise ValueError("tile_size_deg must be positive")
    return (
        math.floor(float(lat) / float(tile_size_deg)),
        math.floor(float(lon) / float(tile_size_deg)),
    )


def tile_bounds_latlon(tile: tuple[int, int], tile_size_deg: float) -> tuple[float, float, float, float]:
    """Return (west_lon, south_lat, east_lon, north_lat) for a tile id."""
    if tile_size_deg <= 0:
        raise ValueError("tile_size_deg must be positive")
    lat_idx, lon_idx = tile
    south = float(lat_idx) * float(tile_size_deg)
    north = south + float(tile_size_deg)
    west = float(lon_idx) * float(tile_size_deg)
    east = west + float(tile_size_deg)
    return west, south, east, north


def neighbor_tile_ids(tile: tuple[int, int]) -> list[tuple[int, int]]:
    """Return the 8-neighborhood around a tile id."""
    lat_idx, lon_idx = tile
    return [
        (lat_idx + d_lat, lon_idx + d_lon)
        for d_lat in (-1, 0, 1)
        for d_lon in (-1, 0, 1)
        if d_lat != 0 or d_lon != 0
    ]


def tiles_for_bounds_latlon(
    west_lon: float,
    south_lat: float,
    east_lon: float,
    north_lat: float,
    tile_size_deg: float,
) -> list[tuple[int, int]]:
    """Return all tile ids intersecting a lon/lat bounding box."""
    if tile_size_deg <= 0:
        raise ValueError("tile_size_deg must be positive")
    if west_lon >= east_lon or south_lat >= north_lat:
        return []

    epsilon = max(abs(float(tile_size_deg)) * 1e-12, 1e-12)
    south_tile, west_tile = tile_id(south_lat, west_lon, tile_size_deg)
    north_tile, east_tile = tile_id(north_lat - epsilon, east_lon - epsilon, tile_size_deg)
    return [
        (lat_idx, lon_idx)
        for lat_idx in range(south_tile, north_tile + 1)
        for lon_idx in range(west_tile, east_tile + 1)
    ]
