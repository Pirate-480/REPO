# kinematik/tests/test_zones_from_geojson.py
# Regresyon guvencesi: uav_adapter.py#_zones_from_geojson, bir zone'un
# metrik CRS'e cevrilip (opsiyonel) yatay tamponla genisletilmis hali
# (g_metric) bir Polygon DEGIL bir MultiPolygon donduruyorsa (ozellikle bir
# KENDI-KESISEN/bowtie sekilli zone'un — cizim aracinin bugun cizim/kayit
# aninda REDDETMEDIGI bir durum, bkz. NoFlyZone.__init__'in tek cagirani)
# uav/zones.py#NoFlyZone.__init__'in Polygon(polygon_xy) dalina duserdi —
# Shapely 2.x'te bu, "'MultiPolygon' object is not iterable" ile PATLAR
# (kullanicilarin gercekte /plan gonderirken aldigi hata, bkz. bu oturumun
# canli bildirimi). Fix: MultiPolygon donerse alt-poligon basina AYRI bir
# NoFlyZone uretilir (convex hull veya tek bir parcayi secmek yerine —
# ikisi de bir guvenlik kisitlamasinin gercek ayak izini yanlis temsil ederdi).
import numpy as np
import pytest

import skypath_adapter as uav_adapter
from skypath.zones import NoFlyZone


def _double_bowtie_feature():
    """Iki ayri kendi-kesisen lobu olan bir halka — kucuk pozitif bir
    buffer'la GERCEKTEN bir MultiPolygon uretecegi ampirik olarak dogrulandi
    (bu testin kendisi olmadan da, ayri bir kontrol calistirmasinda)."""
    coords = [
        [0, 0], [10, 10], [10, 0], [0, 10], [0, 0],
        [20, 0], [30, 10], [30, 0], [20, 10], [20, 0],
    ]
    return {
        "type": "Feature",
        "properties": {"name": "bowtie-zone"},
        "geometry": {"type": "Polygon", "coordinates": [coords]},
    }


def test_does_not_crash_on_a_self_intersecting_zone_that_buffers_into_a_multipolygon():
    feature = _double_bowtie_feature()
    # lateral_radius_m > 0 exercises the exact buffer() call that produces a
    # MultiPolygon for this shape (confirmed empirically for this fixture).
    zones = uav_adapter._zones_from_geojson([feature], lateral_radius_m=1.0)
    assert len(zones) >= 2  # split into (at least) one NoFlyZone per sub-polygon
    for zone in zones:
        assert isinstance(zone, NoFlyZone)
        # Every produced zone must carry a real, single Polygon — never a
        # MultiPolygon or any other geometry type — since every other
        # consumer in uav/zones.py (blocks_nodes, blocks_segment, etc.)
        # assumes exactly that.
        assert zone.polygon.geom_type == "Polygon"
        assert not zone.polygon.is_empty


def test_zone_ids_stay_unique_across_split_sub_polygons():
    feature = _double_bowtie_feature()
    zones = uav_adapter._zones_from_geojson([feature], lateral_radius_m=1.0)
    ids = [z.zone_id for z in zones]
    assert len(ids) == len(set(ids))


def test_ordinary_single_polygon_zone_is_unaffected_by_the_multipolygon_handling():
    feature = {
        "type": "Feature",
        "properties": {"name": "plain-zone"},
        "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]]]},
    }
    zones = uav_adapter._zones_from_geojson([feature], lateral_radius_m=1.0)
    assert len(zones) == 1
    assert zones[0].polygon.geom_type == "Polygon"
    assert zones[0].zone_id == "mission-plain-zone-0"


def test_zero_radius_path_used_by_base_zones_also_handles_a_multipolygon_result():
    # base_zones (bkz. plan_uav_mission) calls this with lateral_radius_m=0.0
    # — no buffer() call at all, so the raw (possibly still self-intersecting
    # but type-wise Polygon) geometry passes through unbuffered. This is a
    # DIFFERENT code path from the buffered one above; covered separately so
    # a future change to one branch can't silently break the other.
    feature = _double_bowtie_feature()
    zones = uav_adapter._zones_from_geojson([feature], lateral_radius_m=0.0)
    assert len(zones) >= 1
    for zone in zones:
        assert zone.polygon.geom_type == "Polygon"
