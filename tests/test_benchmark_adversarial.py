import numpy as np

from route_core.config import PlannerConfig
from route_core.gridgraph import GridGraph
from scripts.benchmark_adversarial import _plan_summary, grid_transition_validation, route_metrics, route_polyline


def test_route_polyline_expands_line_and_arc():
    route = [
        {"type": "line", "from": [0, 0, 1000], "to": [100, 0, 1000]},
        {"type": "arc", "center": [100, 100], "radius": 100, "start_angle": -np.pi / 2,
         "end_angle": 0, "z": 1000},
    ]
    points = route_polyline(route)
    assert np.allclose(points[0], [0, 0, 1000])
    assert np.allclose(points[-1], [200, 100, 1000])
    assert len(points) > 3


def test_route_metrics_reports_turn_endpoint_and_vertical_data():
    result = {
        "state": "READY",
        "route": [
            {"type": "line", "from": [0, 0, 1000], "to": [100, 0, 1000]},
            {"type": "line", "from": [100, 0, 1000], "to": [100, 100, 1100]},
        ],
    }
    metrics = route_metrics(result)
    assert metrics["state"] == "READY"
    assert metrics["min_turn_radius_m"] is None
    assert metrics["max_turn_angle_deg"] == 90.0
    assert metrics["vertical_profile"]["ramp_segment_count"] == 1
    assert metrics["corridor_widening_count"] == 0


def test_grid_transition_validation_requires_about_three_columns_for_500m_layers():
    graph = GridGraph(
        xyz=np.array([[0, 0, 1500], [1500, 0, 2000]], dtype=float),
        indptr=np.array([0, 1, 2]),
        indices=np.array([1, 0]),
        weights=np.ones(2),
    )
    data = grid_transition_validation(graph, PlannerConfig())
    assert data["valid"]
    assert data["shortest_configured_offset_columns"] == 3.162
    assert data["generated_transition_edge_count"] == 2


def test_plan_summary_keeps_cost_regression_fields():
    summary = _plan_summary({
        "state": "READY", "total_length_m": 123.4, "total_energy": 567.8,
        "route_direct_ratio": 1.02,
    })
    assert summary == {"state": "READY", "total_length_m": 123.4, "total_energy": 567.8, "route_direct_ratio": 1.02}
