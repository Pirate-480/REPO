import pytest

from models import GeoPoint, MissionPayload
from validation import validate_mission_payload


def payload(**overrides):
    values = {
        "start": GeoPoint(lat=41, lon=29, alt=100),
        "goal": GeoPoint(lat=41.1, lon=29.1, alt=100),
        "N": 2,
        "client_aircraft_ids": ["aircraft-7", "aircraft-9"],
    }
    values.update(overrides)
    return MissionPayload(**values)


def test_client_aircraft_ids_must_match_mission_size_and_be_unique():
    validate_mission_payload(payload())

    with pytest.raises(ValueError, match="N ile ayni"):
        validate_mission_payload(payload(client_aircraft_ids=["aircraft-7"]))
    with pytest.raises(ValueError, match="benzersiz"):
        validate_mission_payload(payload(
            client_aircraft_ids=["aircraft-7", "aircraft-7"],
        ))


def test_legacy_plan_without_client_ids_remains_valid():
    validate_mission_payload(payload(client_aircraft_ids=None))
