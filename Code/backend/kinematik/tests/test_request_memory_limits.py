import pytest
from pydantic import ValidationError

from models import GeoPoint, MissionPayload
from validation import validate_mission_payload


def _mission_payload(**overrides):
    point = GeoPoint(lat=41.0, lon=29.0, alt=100.0)
    values = {"start": point, "goal": point}
    values.update(overrides)
    return MissionPayload(**values)


def test_mission_payload_rejects_excessive_waypoints():
    waypoints = [GeoPoint(lat=41.0, lon=29.0, alt=100.0) for _ in range(501)]

    with pytest.raises(ValidationError):
        _mission_payload(waypoints=waypoints)


def test_validation_rejects_excessive_restricted_geometry_vertices():
    ring = [[29.0 + index * 0.000001, 41.0] for index in range(5_001)]
    payload = _mission_payload(
        restricted_areas=[
            {
                "type": "Feature",
                "properties": {"name": "oversized-zone"},
                "geometry": {"type": "Polygon", "coordinates": [ring]},
            }
        ]
    )

    with pytest.raises(ValueError, match="en fazla 5000 nokta"):
        validate_mission_payload(payload)


def test_validation_rejects_unsupported_restricted_geometry_type():
    payload = _mission_payload(
        restricted_areas=[
            {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[29.0, 41.0], [29.1, 41.1]],
                },
            }
        ]
    )

    with pytest.raises(ValueError, match="Polygon olmali"):
        validate_mission_payload(payload)
