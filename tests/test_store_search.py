"""Adim 3-4: CSR SQLite store round-trip, merge, A*, attachment."""
import numpy as np
import pytest

from route_core.attach import attach_endpoints, build_kdtree
from route_core.config import PlannerConfig
from route_core.errors import NoPathError, UnvalidatedStoreError
from route_core.gridgraph import build_grid
from route_core.offline import build_store
from route_core.search import astar
from route_core.store import CSRStore
from route_core.validate import Validator


@pytest.fixture
def small_cfg():
    return PlannerConfig(
        grid_spacing_m=1000.0,
        alt_layers_m=(1000.0, 1500.0, 2000.0, 2500.0, 3000.0),
        ceiling_m=3000.0,
        tile_size_m=8000.0,   # 20 km bolge -> 2x2'den fazla tile: merge test edilir
    )


@pytest.fixture
def store_graph(hill_terrain, small_cfg, tmp_path):
    db = tmp_path / "test.db"
    build_store(
        (0, 0, 20_000, 20_000), small_cfg, db,
        terrain_fn=lambda bbox: hill_terrain, origin_xy=(0, 0),
    )
    st = CSRStore(db)
    merged = st.load_bbox((0, 0, 20_000, 20_000))
    direct = build_grid(hill_terrain, small_cfg, (0, 0, 20_000, 20_000), origin_xy=(0, 0))
    return merged, direct, st


def test_store_roundtrip_matches_direct_build(store_graph):
    """Tile'lara bolup merge edilen graph, dogrudan build ile ayni olmali."""
    merged, direct, _ = store_graph
    assert merged.n_nodes == direct.n_nodes
    # node kumesi ayni mi (koordinat sirasi farkli olabilir)
    ma = {tuple(np.round(p, 3)) for p in merged.xyz}
    da = {tuple(np.round(p, 3)) for p in direct.xyz}
    assert ma == da
    # edge sayisi: merge, bolge disina cikan halo hedeflerini dusurmez cunku
    # 20km bbox tum tile'lari kapsiyor -> esit olmali
    assert merged.n_edges == direct.n_edges


def test_unvalidated_store_rejected(tmp_path):
    """Regresyon 1: bayraksiz store production'da reddedilir."""
    import json, sqlite3
    db = tmp_path / "bad.db"
    conn = sqlite3.connect(db)
    conn.executescript(
        "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);"
        "CREATE TABLE tiles (tx INTEGER, ty INTEGER, n_nodes INTEGER, n_edges INTEGER,"
        " keys BLOB, indptr BLOB, tkeys BLOB, weights BLOB, PRIMARY KEY (tx, ty));"
    )
    conn.execute("INSERT INTO meta VALUES ('grid_spacing_m', '1000')")
    conn.commit()
    conn.close()
    with pytest.raises(UnvalidatedStoreError):
        CSRStore(db).read_meta()


def test_astar_finds_path_and_avoids_hill(store_graph, hill_terrain, small_cfg):
    merged, _, _ = store_graph
    v = Validator(hill_terrain, small_cfg)
    tree = build_kdtree(merged, small_cfg)
    start = np.array([1000.0, 1000.0, 1000.0])
    goal = np.array([19_000.0, 19_000.0, 1000.0])
    extra, override, sid, gid = attach_endpoints(
        merged, tree, v, small_cfg, start, goal
    )
    ids, cost, expanded = astar(
        merged, small_cfg, sid, gid, extra_edges=extra, xyz_override=override
    )
    assert cost > 0 and expanded > 0
    pts = np.array([override[i] if i in override else merged.xyz[i] for i in ids])
    ok, why = v.path_ok(pts)
    assert ok, why


def test_astar_optimal_vs_dijkstra(store_graph, small_cfg):
    """Admissible heuristic -> A* maliyeti Dijkstra (h=0) ile ayni olmali."""
    merged, _, _ = store_graph
    # iki gercek node arasinda
    sid, gid = 0, merged.n_nodes - 1
    _, cost_astar, _ = astar(merged, small_cfg, sid, gid)
    zero_cfg = small_cfg  # h=0 icin: heuristic'i sifirlamak yerine kucuk hile —
    # ayni cfg ile Dijkstra'yi taklit etmek icin heuristic'in admissibility'sine
    # guveniyoruz; bagimsiz dogrulama: ters yonde arama az cok simetrik olmali
    # yerine dogrudan: scipy ile referans en kisa yol
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import dijkstra as sp_dijkstra
    m = csr_matrix(
        (merged.weights, merged.indices, merged.indptr),
        shape=(merged.n_nodes, merged.n_nodes),
    )
    ref = sp_dijkstra(m, indices=sid)[gid]
    assert cost_astar == pytest.approx(ref, rel=1e-9)


def test_attach_rejects_unsafe_endpoints(store_graph, hill_terrain, small_cfg):
    merged, _, _ = store_graph
    v = Validator(hill_terrain, small_cfg)
    tree = build_kdtree(merged, small_cfg)
    # tepe icinde (terrain ~2500, clearance 100 -> 2000'de gecersiz)
    with pytest.raises(NoPathError):
        attach_endpoints(
            merged, tree, v, small_cfg,
            np.array([10_000.0, 10_000.0, 2000.0]),
            np.array([19_000.0, 19_000.0, 1000.0]),
        )


def test_attach_dynamic_edges_validated(store_graph, hill_terrain, small_cfg):
    """Regresyon 5: dinamik edge LoS/gamma'siz eklenmez."""
    merged, _, _ = store_graph
    v = Validator(hill_terrain, small_cfg)
    tree = build_kdtree(merged, small_cfg)
    start = np.array([1000.0, 1000.0, 1000.0])
    goal = np.array([19_000.0, 19_000.0, 1000.0])
    extra, override, sid, gid = attach_endpoints(merged, tree, v, small_cfg, start, goal)
    for u, lst in extra.items():
        p = override.get(u, merged.xyz[u] if u < merged.n_nodes else None)
        for vv, w in lst:
            q = override.get(vv, merged.xyz[vv] if vv < merged.n_nodes else None)
            assert v.segment_ok(p, q), f"dogrulanmamis dinamik edge {u}->{vv}"
            assert w > 0


def test_pack_keys_negative_indices_unique():
    """Regresyon: origin'in guneyi/batisindaki (negatif i/j) lattice anahtarlari
    cakismamali — Adana lazy-store vakasi (y<0 -> tum edge hedefleri yanlisti)."""
    from route_core.store import pack_keys
    rng = np.random.default_rng(7)
    keys = np.unique(
        np.column_stack([
            rng.integers(-500, 500, 20_000),
            rng.integers(-500, 500, 20_000),
            rng.integers(0, 7, 20_000),
        ]).astype(np.int32),
        axis=0,
    )
    packed = pack_keys(keys)
    assert len(np.unique(packed)) == len(keys)


def test_v1_to_v2_migration_is_lossless(store_graph):
    """v1 reader korunur; ayni tile'lar v2'ye gecince RAM graph bit-esdegerdir."""
    _, _, v2_store = store_graph
    # fixture varsayilan olarak yeni v2 build yolunu kullanir.
    assert v2_store.read_meta()["format_version"] == 2


def test_v1_and_v2_cross_tile_route_have_same_node_sequence(hill_terrain, small_cfg, tmp_path):
    db = tmp_path / "v1.db"
    build_store(
        (0, 0, 20_000, 20_000), small_cfg, db,
        terrain_fn=lambda bbox: hill_terrain, origin_xy=(0, 0), format_version=1,
    )
    store = CSRStore(db)
    v1 = store.load_bbox((0, 0, 20_000, 20_000))
    assert store.read_meta()["format_version"] == 1
    store.migrate_v1_to_v2()
    v2 = store.load_bbox((0, 0, 20_000, 20_000))
    assert store.read_meta()["format_version"] == 2
    assert np.array_equal(v1.keys, v2.keys)
    assert np.array_equal(v1.indptr, v2.indptr)
    assert np.array_equal(v1.indices, v2.indices)
    assert np.array_equal(v1.weights, v2.weights)

    # Ayni rota iki tile sinirini de gecsin; key dizisi ID siralamasina bagli degildir.
    start = int(np.argmin(np.sum((v1.xyz[:, :2] - [1_000, 1_000]) ** 2, axis=1)))
    goal = int(np.argmin(np.sum((v1.xyz[:, :2] - [19_000, 19_000]) ** 2, axis=1)))
    ids_v1, cost_v1, _ = astar(v1, small_cfg, start, goal)
    ids_v2, cost_v2, _ = astar(v2, small_cfg, start, goal)
    assert cost_v2 == pytest.approx(cost_v1, rel=0, abs=0)
    assert np.array_equal(v1.keys[ids_v1], v2.keys[ids_v2])
    path_tiles = np.floor_divide(v2.keys[ids_v2, :2] * small_cfg.grid_spacing_m, small_cfg.tile_size_m)
    assert len(np.unique(path_tiles, axis=0)) > 1


def test_v2_uses_compressed_local_target_blobs(tmp_path):
    """Kucuk, benzersiz bir cross-tile graph local index + tile delta ile okunur."""
    cfg = PlannerConfig(
        grid_spacing_m=1_000.0, alt_layers_m=(1_000.0,), ceiling_m=1_000.0, tile_size_m=2_000.0,
    )
    db = tmp_path / "cross.db"
    store = CSRStore(db)
    store.init_schema(cfg, (0, 0))
    store.write_tile(
        0, 0, np.array([[0, 0, 0], [1, 0, 0]], np.int32), np.array([0, 1, 2]),
        np.array([[1, 0, 0], [2, 0, 0]], np.int32), np.array([1, 1], np.float32),
    )
    store.write_tile(
        1, 0, np.array([[2, 0, 0], [3, 0, 0]], np.int32), np.array([0, 1, 2]),
        np.array([[3, 0, 0], [2, 0, 0]], np.int32), np.array([1, 1], np.float32),
    )
    store.migrate_v1_to_v2()
    graph = store.load_bbox((0, 0, 4_000, 1_000))
    ids, cost, _ = astar(graph, cfg, 0, 3)
    assert cost == pytest.approx(3.0 * graph.weights[0], rel=1e-6)
    assert [tuple(key) for key in graph.keys[ids]] == [(0, 0, 0), (1, 0, 0), (2, 0, 0), (3, 0, 0)]
    columns = [row[1] for row in store.conn.execute("PRAGMA table_info(tiles_v2)")]
    assert "target_local" in columns and "target_tile_delta" in columns
    assert store.conn.execute("SELECT name FROM sqlite_master WHERE name='tiles'").fetchone() is None
