from simulation_twin import SimulationTwin


def twin_with_two():
    twin = SimulationTwin()
    twin.register([
        {"aircraft_id": "u1", "position": {"lat": 40.0, "lon": 29.0, "alt": 1200}},
        {"aircraft_id": "u2", "position": {"lat": 40.001, "lon": 29.001, "alt": 1200}},
    ])
    return twin


def test_follow_route_and_target_are_backend_state():
    twin = twin_with_two()
    outcome = twin.apply("c1", "FOLLOW_ROUTE", ["u1"], {
        "waypoints": [{"lat": 40.0, "lon": 29.0, "alt": 1200}, {"lat": 40.002, "lon": 29.002, "alt": 1300}],
    })
    assert outcome == {"u1": "APPLIED"}
    state = twin.snapshot()["aircraft"][0]
    assert state["state"] == "FOLLOWING_ROUTE"
    assert len(state["route"]) == 2


def test_join_leave_and_fault_outcome_are_per_aircraft():
    twin = twin_with_two()
    joined = []
    outcome = twin.apply("c2", "JOIN_SWARM", ["u1"], {
        "target_swarm_id": "s1", "target_mission_id": "m1",
    }, join=lambda aircraft_id, swarm_id: joined.append((aircraft_id, swarm_id)))
    assert outcome == {"u1": "APPLIED"}
    assert joined == [("u1", "s1")]
    twin.set_fault("u2", "MOTOR_FAILURE")
    failed = twin.apply("c3", "GO_TO_POINT", ["u1", "u2"], {
        "point": {"lat": 40.01, "lon": 29.01, "alt": 1200},
    })
    assert failed["u1"] == "APPLIED"
    assert failed["u2"] == "MOTOR_FAILURE_ACTIVE"
    twin.apply("c4", "LEAVE_SWARM", ["u1"], {"exit_direction": "RIGHT", "separation_distance_m": 100, "next_action": "LOITER"}, leave=lambda *_: None)
    assert next(row for row in twin.snapshot()["aircraft"] if row["aircraft_id"] == "u1")["state"] == "LOITERING"


def test_dive_and_rtb_safety_and_reset():
    twin = twin_with_two()
    twin.apply("dive", "DIVE_NOW", ["u1"], {
        "target": {"lat": 40.01, "lon": 29.01, "alt": 10}, "min_agl_m": 20,
        "max_descent_rate_mps": 10, "pullout_altitude_msl": 50, "post_dive_action": "CLIMB",
    })
    route = twin.snapshot()["aircraft"][0]["route"]
    assert route[1]["alt"] >= twin.MIN_DIVE_ALTITUDE_M
    assert route[2]["alt"] >= twin.MIN_DIVE_ALTITUDE_M
    twin.reset()
    assert twin.snapshot()["aircraft"] == []


def test_loitering_vehicle_route_starts_from_backend_pose_without_loiter_leg():
    twin = SimulationTwin()
    current = {"lat": 40.0, "lon": 29.0, "alt": 1400}
    twin.register([{"aircraft_id": "u1", "position": current, "state": "LOITERING"}])
    outcome = twin.apply("target", "GO_TO_TARGET", ["u1"], {
        "target": {"lat": 40.004, "lon": 29.005, "alt": 1500},
    })
    assert outcome == {"u1": "APPLIED"}
    state = twin.snapshot()["aircraft"][0]
    assert state["route"][0] == current
    assert len(state["route"]) == 2
    for _ in range(20):
        twin.tick(10)
    completed = twin.snapshot()["aircraft"][0]
    assert completed["state"] == "LOITERING"
    assert completed["route"] == []


def test_follow_route_connects_current_pose_and_swarm_has_one_leader_route():
    twin = twin_with_two()
    leader_start = next(row for row in twin.snapshot()["aircraft"] if row["aircraft_id"] == "u1")["position"]
    outcomes = twin.apply("swarm-route", "FOLLOW_ROUTE", ["u1", "u2"], {
        "waypoints": [
            {"lat": 40.01, "lon": 29.01, "alt": 1300},
            {"lat": 40.02, "lon": 29.02, "alt": 1300},
        ],
    }, swarm_id="s1", swarm_context={
        "leader_id": "u1", "member_ids": ["u1", "u2"],
        "formation_type": "V", "formation_spacing_m": 20,
    })
    assert outcomes == {"u1": "APPLIED", "u2": "APPLIED_OFFSET_FOLLOWER"}
    rows = {row["aircraft_id"]: row for row in twin.snapshot()["aircraft"]}
    assert rows["u1"]["route"][0] == leader_start
    assert len(rows["u1"]["route"]) == 3
    assert rows["u2"]["route"] == []
    assert rows["u2"]["is_route_leader"] is False


def test_safe_replace_clears_previous_backend_route_geometry():
    twin = twin_with_two()
    twin.apply("old-route", "GO_TO_POINT", ["u1"], {
        "point": {"lat": 40.02, "lon": 29.02, "alt": 1200},
    })
    twin.tick(1)
    affected = twin.cancel_command("old-route")
    state = next(row for row in twin.snapshot()["aircraft"] if row["aircraft_id"] == "u1")
    assert affected == ["u1"]
    assert state["route"] == []
    assert state["active_command_id"] is None
    assert state["state"] == "LOITERING"
