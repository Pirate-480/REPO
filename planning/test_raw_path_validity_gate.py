from fast_create_path import NoSafeRawPathError, _classify_raw_path_failure


def run():
    clean_zone = {"intersects": False}
    assert _classify_raw_path_failure({"counts": {"point": 1}}, clean_zone) == "terrain_collision"
    assert _classify_raw_path_failure({"counts": {"gamma": 2}}, clean_zone) == "climb_angle_violation"
    assert _classify_raw_path_failure({"counts": {"ceiling_breach": 1}}, clean_zone) == "altitude_ceiling_violation"
    assert _classify_raw_path_failure({"counts": {}}, {"intersects": True}) == "restricted_zone_intersection"
    error = NoSafeRawPathError("terrain_collision", {"raw": {"examples": [("point", 2, [1, 2, 3])]}})
    assert error.reason == "terrain_collision"
    assert "no-safe-raw-path" in str(error)
    print("[RAW PATH GATE TEST] classification and error contract ok")


if __name__ == "__main__":
    run()
