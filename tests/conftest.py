import numpy as np
import pytest

from route_core.config import PlannerConfig
from route_core.terrain import TerrainGrid


@pytest.fixture
def cfg():
    return PlannerConfig()


@pytest.fixture
def flat_terrain():
    """20x20 km, 100 m cozunurluk, duz 500 m arazi."""
    n = 201
    return TerrainGrid(0.0, 0.0, 100.0, np.full((n, n), 500.0, np.float32))


@pytest.fixture
def hill_terrain():
    """20x20 km; merkezde (10k,10k) 2500 m'ye cikan Gauss tepe, taban 500 m."""
    n = 201
    res = 100.0
    xs = np.arange(n) * res
    X, Y = np.meshgrid(xs, xs)
    z = 500.0 + 2000.0 * np.exp(-(((X - 10_000) ** 2 + (Y - 10_000) ** 2) / (2 * 3000.0**2)))
    return TerrainGrid(0.0, 0.0, res, z.astype(np.float32))
