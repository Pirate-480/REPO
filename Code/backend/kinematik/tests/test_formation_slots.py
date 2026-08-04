import sys
import unittest
from types import SimpleNamespace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import numpy as np

from skypath_adapter import _formation_offsets_from_request, _formation_slot_paths, _validate_formation_sweep


class FormationSlotShapeTests(unittest.TestCase):
    path = np.array([[0.0, 0.0, 100.0], [100.0, 0.0, 100.0]])

    def test_single_slot_vector_is_normalized_to_one_by_three(self):
        _, slots = _formation_slot_paths(self.path, [0.0, 0.0, 0.0])

        self.assertEqual(slots.shape, (2, 3))
        np.testing.assert_allclose(slots[:, 2], [100.0, 100.0])

    def test_request_accepts_single_slot_vector(self):
        cruise, line, _ = _formation_offsets_from_request({
            "formation_envelope": {"active_offsets_m": [0.0, 0.0, 0.0]},
        })

        self.assertEqual(cruise.shape, (1, 3))
        self.assertEqual(line.shape, (1, 3))

    def test_invalid_slot_shape_reports_received_shape(self):
        with self.assertRaisesRegex(ValueError, r"alinan sekil=\(2, 2\)"):
            _formation_slot_paths(self.path, [[0.0, 0.0], [1.0, 1.0]])

    def test_sweep_checks_long_routes_in_bounded_segment_batches(self):
        class Terrain:
            @staticmethod
            def sample(xs, ys):
                return np.zeros(len(xs))

        class Validator:
            cfg = SimpleNamespace(max_gamma_rad=np.pi / 4, vertical_clearance_m=0.0, ceiling_m=float("inf"))

            def __init__(self):
                self.batch_sizes = []

            def segments_ok(self, p0, p1):
                self.batch_sizes.append(len(p0))
                return np.ones(len(p0), dtype=bool)

        validator = Validator()
        service = SimpleNamespace(terrain=Terrain(), validator=validator)
        long_path = np.column_stack((np.arange(300, dtype=float) * 20.0, np.zeros(300), np.full(300, 100.0)))

        _validate_formation_sweep(long_path, [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]], service, [])

        self.assertGreater(len(validator.batch_sizes), 1)
        self.assertLessEqual(max(validator.batch_sizes), 128)
        self.assertEqual(sum(validator.batch_sizes), 2 * (len(long_path) - 1))


if __name__ == "__main__":
    unittest.main()