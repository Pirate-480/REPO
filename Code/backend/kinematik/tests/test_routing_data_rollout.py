import json
from pathlib import Path

import pytest

from config import PROJECT_ROOT, load_backend_config
from uav_adapter import print_routing_database_report
from uav.region_catalog import RegionCatalog
from uav.region_pool import missing_bundle_artifacts
from uav.store import CSRStore


EXPECTED_REGION_IDS = {
    "balkans-01",
    "eastmed-01",
    "europe-central-01",
    "europe-west-01",
    "middle-east-01",
    "turkey-01",
    "west-asia-lite-01",
}
DEPLOYMENT_DATASET_ROOT = PROJECT_ROOT / "database" / "skypath_data"


def test_stabil_merge_uses_regional_dataset_by_default():
    config = load_backend_config({})

    assert config.uav_paths.profile == "global"
    assert Path(config.uav_paths.artifact_dir) == DEPLOYMENT_DATASET_ROOT
    assert config.uav_paths.region_pool_max_open == 1


def test_legacy_turkey_store_requires_explicit_profile_selection():
    config = load_backend_config(
        {
            "UAV_PROFILE": "turkey",
            "UAV_STORE": "D:/legacy/graph.db",
        }
    )

    assert config.uav_paths.profile == "turkey"
    assert config.uav_paths.store_path == "D:/legacy/graph.db"


@pytest.mark.skipif(
    not DEPLOYMENT_DATASET_ROOT.is_dir(),
    reason="git-ignored regional deployment dataset is not installed",
)
def test_installed_regional_dataset_has_every_runtime_bundle():
    catalog = RegionCatalog(DEPLOYMENT_DATASET_ROOT)

    assert {region.region_id for region in catalog.all_regions()} == EXPECTED_REGION_IDS
    assert catalog.load_errors() == {}
    assert {
        region.region_id: missing
        for region in catalog.all_regions()
        if (missing := missing_bundle_artifacts(region))
    } == {}


@pytest.mark.skipif(
    not DEPLOYMENT_DATASET_ROOT.is_dir(),
    reason="git-ignored regional deployment dataset is not installed",
)
def test_startup_report_identifies_active_regional_and_inactive_legacy_databases(
    capsys,
):
    print_routing_database_report()

    console_output = capsys.readouterr().out
    assert " | backend | database | routing_profile.active | " in console_output
    assert 'active_profile="global"' in console_output
    assert "configured_region_count=7" in console_output
    for region_id in EXPECTED_REGION_IDS:
        expected_database = DEPLOYMENT_DATASET_ROOT / region_id / "store_v2.db"
        assert f'region_id="{region_id}"' in console_output
        assert f"path={json.dumps(str(expected_database))}" in console_output
    assert " | backend | database | planner_database.inactive | " in console_output
    assert 'status="LEGACY_INACTIVE"' in console_output
    assert 'profile="turkey"' in console_output
    legacy_database_path = PROJECT_ROOT / "database" / "graph_db.db"
    assert f"path={json.dumps(str(legacy_database_path))}" in console_output


def test_planner_database_connection_reports_its_real_lifecycle(tmp_path, capsys):
    database_path = tmp_path / "planner.db"

    planner_store = CSRStore(database_path)
    open_output = capsys.readouterr().out
    planner_store.close()
    close_output = capsys.readouterr().out

    assert " | INFO     | backend | database | connection.opened | " in open_output
    assert 'role="planner_tile_store"' in open_output
    assert f"path={json.dumps(str(database_path))}" in open_output
    assert " | INFO     | backend | database | connection.closed | " in close_output
    assert f"path={json.dumps(str(database_path))}" in close_output
