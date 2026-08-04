import json
from collections import OrderedDict

import numpy as np

from skypath.alt_disk import DiskALT
from skypath.resident import ResidentTileProvider


def _provider_with_budget(byte_budget: int) -> ResidentTileProvider:
    provider = object.__new__(ResidentTileProvider)
    provider._derived_cache = OrderedDict()
    provider.derived_cache_budget_bytes = byte_budget
    provider._derived_cache_bytes = 0
    provider._derived_hits = 0
    provider._derived_misses = 0
    provider._derived_evictions = 0
    return provider


def _tile(edge_count: int) -> dict[str, np.ndarray]:
    return {
        "target_local": np.zeros(edge_count, dtype=np.int32),
        "indptr": np.arange(edge_count + 1, dtype=np.int64),
        "target_tile_code_packed": np.zeros((edge_count + 1) // 2, dtype=np.uint8),
    }


def test_derived_cache_evicts_by_exact_numpy_bytes():
    one_entry_bytes = 9 * 10
    provider = _provider_with_budget(one_entry_bytes)

    first = provider._derived((1, 1), _tile(10))
    provider._derived((2, 2), _tile(10))

    assert (1, 1) not in provider._derived_cache
    assert (2, 2) in provider._derived_cache
    assert provider._derived_cache_bytes == one_entry_bytes
    assert provider.derived_cache_stats()["evictions_total"] == 1
    assert first["codes"].nbytes + first["src_local"].nbytes == one_entry_bytes


def test_oversized_derived_tile_is_returned_but_not_retained():
    provider = _provider_with_budget(16)

    derived = provider._derived((1, 1), _tile(10))

    assert len(derived["codes"]) == 10
    assert provider._derived_cache == {}
    assert provider._derived_cache_bytes == 0


def test_derived_cache_hit_updates_stats_without_reallocating():
    provider = _provider_with_budget(1_000)
    tile = _tile(10)

    first = provider._derived((1, 1), tile)
    second = provider._derived((1, 1), tile)

    assert second is first
    assert provider.derived_cache_stats() == {
        "entries": 1,
        "bytes": 90,
        "budget_bytes": 1_000,
        "hits_total": 1,
        "misses_total": 1,
        "evictions_total": 0,
    }


def test_close_releases_resident_and_alt_memory_maps(tmp_path):
    resident_path = tmp_path / "resident.bin"
    resident_path.write_bytes(b"\x00" * 16)
    alt_path = tmp_path / "alt.npy"
    np.save(alt_path, np.zeros((4, 2), dtype=np.float32))
    alt_manifest_path = tmp_path / "alt.manifest.json"
    alt_manifest_path.write_text(
        json.dumps({"n_landmarks": 2, "encoding": "float32_down"}),
        encoding="utf-8",
    )

    provider = _provider_with_budget(1_000)
    provider._tile_cache = {}
    provider._mapped_file = np.memmap(resident_path, mode="r", dtype=np.uint8)
    provider.disk_alt = DiskALT(alt_path, alt_manifest_path)

    provider.close()

    resident_path.unlink()
    alt_path.unlink()
    assert not resident_path.exists()
    assert not alt_path.exists()
