import json
from dataclasses import replace

import numpy as np
from pyproj import Transformer

from global_route import GlobalRegionCoordinator
from skypath.config import PlannerConfig
from skypath.gridgraph import build_grid
from skypath.region_catalog import RegionCatalog
from skypath.region_pool import RegionRuntime
from skypath.service import PlannerService
from skypath.terrain import TerrainGrid


class _StaticGraphProvider:
    def __init__(self, graph):
        self.graph = graph

    def get_tiles(self, _bbox):
        return self.graph


class _RuntimePool:
    def __init__(self, runtimes):
        self.runtimes = runtimes
        self.acquired = []

    def acquire(self, region_id):
        self.acquired.append(region_id)
        return self.runtimes[region_id]

    def release(self, region_id):
        self.acquired.remove(region_id)


def _manifest(root, region_id, bbox):
    directory = root / region_id
    directory.mkdir()
    path = directory / "region.manifest.json"
    path.write_text(
        json.dumps(
            {
                "schema": "skypath-region-v1",
                "region_id": region_id,
                "bbox_wgs84": bbox,
                "metric_crs": "EPSG:3857",
                "grid_spacing_m": 1_000,
                "tile_size_m": 50_000,
                "alt_layers_m": [100, 200],
            }
        ),
        encoding="utf-8",
    )


def _runtime(manifest, terrain, graph, cfg):
    return RegionRuntime(
        manifest=manifest,
        cfg=cfg,
        to_metric=Transformer.from_crs("EPSG:4326", cfg.metric_crs, always_xy=True),
        to_wgs84=Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True),
        provider=_StaticGraphProvider(graph),
        service=PlannerService(
            _StaticGraphProvider(graph), lambda _bbox: terrain, cfg
        ),
    )


def test_two_region_route_uses_real_planners_and_releases_both_runtimes(tmp_path):
    _manifest(tmp_path, "west", [0.0, 0.0, 0.3, 0.2])
    _manifest(tmp_path, "east", [0.1, 0.0, 0.4, 0.2])
    catalog = RegionCatalog(tmp_path)
    terrain = TerrainGrid(
        -2_000.0, -2_000.0, 500.0, np.zeros((60, 105), dtype=np.float32)
    )
    cfg = replace(
        PlannerConfig(),
        metric_crs="EPSG:3857",
        grid_spacing_m=1_000.0,
        alt_layers_m=(100.0, 200.0),
        ceiling_m=250.0,
        vertical_clearance_m=10.0,
        load_margin_m=0.0,
        corridor_half_width_m=5_000.0,
        corridor_max_expansions=0,
        attach_k=8,
        attach_min_edges=1,
    )
    graph = build_grid(terrain, cfg, (-1_000.0, -1_000.0, 46_000.0, 24_000.0))
    runtimes = {
        region_id: _runtime(catalog.get(region_id), terrain, graph, cfg)
        for region_id in ("west", "east")
    }
    pool = _RuntimePool(runtimes)
    output = tmp_path / "global-route.csv"

    result = GlobalRegionCoordinator(catalog, pool).plan(
        "cross-region-test",
        {"lon": 0.05, "lat": 0.1, "alt": 100.0},
        {"lon": 0.35, "lat": 0.1, "alt": 100.0},
        str(output),
        mission_ceiling_msl=150.0,
        formation_offsets=np.array([[0.0, 0.0, 0.0]]),
        line_offsets=np.array([[0.0, 0.0, 0.0]]),
    )

    assert result["state"] == "READY"
    assert result["global"]["regions"] == ["west", "east"]
    assert result["global"]["hops"] == 1
    assert result["mission_ceiling_msl"] == 150.0
    assert output.read_text(encoding="utf-8").startswith("x,y,z\n")
    assert pool.acquired == []
