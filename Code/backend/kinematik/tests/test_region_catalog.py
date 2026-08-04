import json

import pytest

from skypath.region_catalog import RegionCatalog, RegionDataUnavailableError


def _write_manifest(root, region_id, bbox):
    directory = root / region_id
    directory.mkdir()
    (directory / "region.manifest.json").write_text(
        json.dumps(
            {
                "schema": "skypath-region-v1",
                "region_id": region_id,
                "bbox_wgs84": bbox,
                "metric_crs": "EPSG:32635",
                "grid_spacing_m": 500,
                "tile_size_m": 50_000,
                "alt_layers_m": [1500, 2000, 2500],
            }
        ),
        encoding="utf-8",
    )


def test_catalog_selects_deepest_overlap_and_builds_shortest_chain(tmp_path):
    _write_manifest(tmp_path, "west", [0.0, 0.0, 2.0, 2.0])
    _write_manifest(tmp_path, "middle", [1.0, 0.0, 3.0, 2.0])
    _write_manifest(tmp_path, "east", [2.0, 0.0, 4.0, 2.0])
    catalog = RegionCatalog(tmp_path)

    assert catalog.best_region_for_point(0.5, 1.0).region_id == "west"
    assert catalog.shortest_region_path("west", "east") == [
        "west",
        "middle",
        "east",
    ]
    assert catalog.shortest_region_path("west", "east", max_hops=1) is None


def test_catalog_reports_invalid_manifest_and_uncovered_point(tmp_path):
    invalid = tmp_path / "invalid"
    invalid.mkdir()
    (invalid / "region.manifest.json").write_text(
        '{"schema":"wrong"}', encoding="utf-8"
    )
    catalog = RegionCatalog(tmp_path)

    assert "invalid" in catalog.load_errors()
    with pytest.raises(RegionDataUnavailableError):
        catalog.best_region_for_point(29.0, 41.0)
