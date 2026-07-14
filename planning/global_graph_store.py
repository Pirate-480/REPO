from __future__ import annotations

import json
import math
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
from pyproj import Transformer

from global_tile_index import RasterTileMetadata


SCHEMA_VERSION = 1


def _tiles_are_route_adjacent(a: dict, b: dict, eps: float = 1e-6) -> bool:
    horizontal_touch = (
        abs(float(a["east"]) - float(b["west"])) <= eps
        or abs(float(b["east"]) - float(a["west"])) <= eps
    ) and float(a["south"]) < float(b["north"]) - eps and float(a["north"]) > float(b["south"]) + eps
    vertical_touch = (
        abs(float(a["north"]) - float(b["south"])) <= eps
        or abs(float(b["north"]) - float(a["south"])) <= eps
    ) and float(a["west"]) < float(b["east"]) - eps and float(a["east"]) > float(b["west"]) + eps
    overlap_touch = (
        float(a["west"]) < float(b["east"]) - eps
        and float(a["east"]) > float(b["west"]) + eps
        and float(a["south"]) < float(b["north"]) - eps
        and float(a["north"]) > float(b["south"]) + eps
    )
    return horizontal_touch or vertical_touch or overlap_touch


def update_tile_adjacency(path: str | Path) -> None:
    """Precompute tile adjacency based on geographic bounding boxes."""
    with closing(sqlite3.connect(path)) as conn:
        rows = conn.execute(
            """
            SELECT t1.tile_id, t1.west, t1.south, t1.east, t1.north,
                   t2.tile_id, t2.west, t2.south, t2.east, t2.north,
                   (t1.west + t1.east)/2.0, (t1.south + t1.north)/2.0,
                   (t2.west + t2.east)/2.0, (t2.south + t2.north)/2.0
            FROM raster_tiles t1
            JOIN raster_tiles t2 ON t1.tile_id != t2.tile_id
            WHERE t2.west <= t1.east + 1e-5 AND t2.east >= t1.west - 1e-5
              AND t2.south <= t1.north + 1e-5 AND t2.north >= t1.south - 1e-5
            """
        ).fetchall()
        
        adj_rows = []
        for tile_a, aw, as_, ae, an, tile_b, bw, bs, be, bn, x1, y1, x2, y2 in rows:
            a = {"west": aw, "south": as_, "east": ae, "north": an}
            b = {"west": bw, "south": bs, "east": be, "north": bn}
            if not _tiles_are_route_adjacent(a, b):
                continue
            weight = math.hypot(x2 - x1, y2 - y1)
            adj_rows.append((tile_a, tile_b, weight))
            
        conn.execute("DELETE FROM tile_adjacency")
        conn.executemany(
            "INSERT INTO tile_adjacency (tile_a, tile_b, weight) VALUES (?, ?, ?)",
            adj_rows
        )
        conn.commit()


def init_global_graph_store(path: str | Path) -> None:
    """Create the persistent graph store used by the global offline pipeline."""

    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS raster_tiles (
                tile_id TEXT PRIMARY KEY,
                path TEXT NOT NULL,
                west REAL NOT NULL,
                south REAL NOT NULL,
                east REAL NOT NULL,
                north REAL NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                crs TEXT NOT NULL,
                resolution_x REAL NOT NULL,
                resolution_y REAL NOT NULL,
                size_bytes INTEGER NOT NULL,
                mtime_ns INTEGER NOT NULL,
                metric_crs TEXT,
                node_count INTEGER NOT NULL DEFAULT 0,
                edge_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'pending'
            )
            """
        )
        _ensure_column(conn, "raster_tiles", "metric_crs", "TEXT")
        _ensure_column(conn, "raster_tiles", "node_count", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "raster_tiles", "edge_count", "INTEGER NOT NULL DEFAULT 0")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS nodes (
                node_id INTEGER PRIMARY KEY,
                tile_id TEXT NOT NULL,
                x REAL NOT NULL,
                y REAL NOT NULL,
                z REAL NOT NULL,
                lon REAL,
                lat REAL,
                flags INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS edges (
                edge_id INTEGER PRIMARY KEY,
                u INTEGER NOT NULL,
                v INTEGER NOT NULL,
                weight REAL NOT NULL,
                length_m REAL,
                tile_id TEXT,
                edge_type TEXT NOT NULL DEFAULT 'local',
                disabled_static INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS macro_edges (
                macro_edge_id INTEGER PRIMARY KEY,
                cell_a TEXT NOT NULL,
                cell_b TEXT NOT NULL,
                weight REAL NOT NULL,
                support_edge_count INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_nodes_tile ON nodes(tile_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_edges_u ON edges(u)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_edges_v ON edges(v)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_edges_tile ON edges(tile_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_raster_bounds ON raster_tiles(west, south, east, north)")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tile_adjacency (
                tile_a TEXT NOT NULL,
                tile_b TEXT NOT NULL,
                weight REAL NOT NULL,
                PRIMARY KEY (tile_a, tile_b)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tile_graphs (
                tile_id TEXT PRIMARY KEY,
                tile_graph BLOB NOT NULL
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tile_adj_a ON tile_adjacency(tile_a)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tile_adj_b ON tile_adjacency(tile_b)")
        conn.execute(
            "INSERT OR REPLACE INTO metadata(key, value) VALUES ('schema_version', ?)",
            (str(SCHEMA_VERSION),),
        )
        conn.commit()

    # Auto-populate if empty and raster_tiles table has tiles
    with closing(sqlite3.connect(path)) as conn:
        has_tiles = conn.execute("SELECT 1 FROM raster_tiles LIMIT 1").fetchone()
        has_adj = conn.execute("SELECT 1 FROM tile_adjacency LIMIT 1").fetchone()
    if has_tiles and not has_adj:
        update_tile_adjacency(path)


def _ensure_column(conn, table: str, column: str, declaration: str) -> None:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    if column not in {row[1] for row in rows}:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")


def upsert_raster_tiles(path: str | Path, tiles: list[RasterTileMetadata]) -> None:
    init_global_graph_store(path)
    rows = [
        (
            tile.tile_id,
            tile.path,
            tile.west,
            tile.south,
            tile.east,
            tile.north,
            tile.width,
            tile.height,
            tile.crs,
            tile.resolution_x,
            tile.resolution_y,
            tile.size_bytes,
            tile.mtime_ns,
        )
        for tile in tiles
    ]
    with closing(sqlite3.connect(path)) as conn:
        conn.executemany(
            """
            INSERT INTO raster_tiles(
                tile_id, path, west, south, east, north, width, height, crs,
                resolution_x, resolution_y, size_bytes, mtime_ns
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(tile_id) DO UPDATE SET
                path=excluded.path,
                west=excluded.west,
                south=excluded.south,
                east=excluded.east,
                north=excluded.north,
                width=excluded.width,
                height=excluded.height,
                crs=excluded.crs,
                resolution_x=excluded.resolution_x,
                resolution_y=excluded.resolution_y,
                size_bytes=excluded.size_bytes,
                mtime_ns=excluded.mtime_ns
            """,
            rows,
        )
        conn.commit()
    update_tile_adjacency(path)


def set_metadata(path: str | Path, **items) -> None:
    init_global_graph_store(path)
    with closing(sqlite3.connect(path)) as conn:
        conn.executemany(
            "INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)",
            [(key, json.dumps(value)) for key, value in items.items()],
        )
        conn.commit()


def set_tile_status(
    path: str | Path,
    tile_id: str,
    status: str,
    node_count: int | None = None,
    edge_count: int | None = None,
    metric_crs: str | None = None,
) -> None:
    init_global_graph_store(path)
    assignments = ["status = ?"]
    params: list = [status]
    if node_count is not None:
        assignments.append("node_count = ?")
        params.append(int(node_count))
    if edge_count is not None:
        assignments.append("edge_count = ?")
        params.append(int(edge_count))
    if metric_crs is not None:
        assignments.append("metric_crs = ?")
        params.append(metric_crs)
    params.append(tile_id)
    with closing(sqlite3.connect(path)) as conn:
        conn.execute(
            f"UPDATE raster_tiles SET {', '.join(assignments)} WHERE tile_id = ?",
            params,
        )
        conn.commit()


def clear_tile_graph(path: str | Path, tile_id: str) -> None:
    init_global_graph_store(path)
    with closing(sqlite3.connect(path)) as conn:
        conn.execute("DELETE FROM tile_graphs WHERE tile_id = ?", (tile_id,))
        conn.execute(
            """
            DELETE FROM edges 
            WHERE u IN (SELECT node_id FROM nodes WHERE tile_id = ?) 
               OR v IN (SELECT node_id FROM nodes WHERE tile_id = ?)
            """,
            (tile_id, tile_id),
        )
        conn.execute("DELETE FROM nodes WHERE tile_id = ?", (tile_id,))
        conn.execute(
            "UPDATE raster_tiles SET status = 'pending', node_count = 0, edge_count = 0 WHERE tile_id = ?",
            (tile_id,),
        )
        conn.commit()


def _global_metric_transformer(conn) -> Transformer:
    bounds = conn.execute("SELECT MIN(west), MIN(south), MAX(east), MAX(north) FROM raster_tiles").fetchone()
    if bounds is None or bounds[0] is None:
        raise ValueError("Global metric CRS icin raster_tiles bounds bulunamadi.")
    west, south, east, north = (float(v) for v in bounds)
    proj4 = (
        f"+proj=aeqd +lat_0={(south + north) / 2.0} "
        f"+lon_0={(west + east) / 2.0} +datum=WGS84 +units=m +no_defs"
    )
    return Transformer.from_crs("EPSG:4326", proj4, always_xy=True)


def _pack_csr(
    node_ids,
    node_coords,
    node_lons,
    node_lats,
    csr_offsets,
    csr_targets,
    csr_weights,
    border_u=None,
    border_v=None,
    border_w=None,
) -> bytes:
    border_u = np.asarray([] if border_u is None else border_u, dtype=np.int32)
    border_v = np.asarray([] if border_v is None else border_v, dtype=np.int32)
    border_w = np.asarray([] if border_w is None else border_w, dtype=np.float32)
    node_ids = np.asarray(node_ids, dtype=np.int32)
    node_coords = np.asarray(node_coords, dtype=np.float32)
    node_lons = np.asarray(node_lons, dtype=np.float64)
    node_lats = np.asarray(node_lats, dtype=np.float64)
    csr_offsets = np.asarray(csr_offsets, dtype=np.int32)
    csr_targets = np.asarray(csr_targets, dtype=np.int32)
    csr_weights = np.asarray(csr_weights, dtype=np.float32)
    header = np.array([len(node_ids), len(csr_targets), len(border_u)], dtype=np.int32)
    return b"".join(
        [
            header.tobytes(),
            node_ids.tobytes(),
            node_coords.tobytes(),
            node_lons.tobytes(),
            node_lats.tobytes(),
            csr_offsets.tobytes(),
            csr_targets.tobytes(),
            csr_weights.tobytes(),
            border_u.tobytes(),
            border_v.tobytes(),
            border_w.tobytes(),
        ]
    )


def _build_tile_csr_blob(
    conn,
    tile_id: str,
    nodes,
    graph,
    local_to_global: dict[int, int],
    lonlat_by_local_id: dict[int, tuple[float, float]],
) -> bytes:
    local_ids = sorted(local_to_global)
    node_ids = np.asarray([local_to_global[local_id] for local_id in local_ids], dtype=np.int32)
    node_lons = np.asarray([lonlat_by_local_id[int(local_id)][0] for local_id in local_ids], dtype=np.float64)
    node_lats = np.asarray([lonlat_by_local_id[int(local_id)][1] for local_id in local_ids], dtype=np.float64)
    node_alts = np.asarray([float(nodes[int(local_id)][2]) for local_id in local_ids], dtype=np.float32)

    transformer = _global_metric_transformer(conn)
    xs, ys = transformer.transform(node_lons, node_lats)
    node_coords = np.column_stack((xs, ys, node_alts)).astype(np.float32)

    local_index = {local_id: idx for idx, local_id in enumerate(local_ids)}
    edge_u = []
    edge_v = []
    edge_w = []
    for u, v, data in graph.edges(data=True):
        u = int(u)
        v = int(v)
        if u not in local_index or v not in local_index:
            continue
        lu = local_index[u]
        lv = local_index[v]
        weight = float(data.get("weight", 1.0))
        edge_u.extend([lu, lv])
        edge_v.extend([lv, lu])
        edge_w.extend([weight, weight])

    if edge_u:
        edge_u = np.asarray(edge_u, dtype=np.int32)
        edge_v = np.asarray(edge_v, dtype=np.int32)
        edge_w = np.asarray(edge_w, dtype=np.float32)
        order = np.lexsort((edge_v, edge_u))
        edge_u = edge_u[order]
        edge_v = edge_v[order]
        edge_w = edge_w[order]
        csr_offsets = np.zeros(len(node_ids) + 1, dtype=np.int32)
        csr_offsets[1:] = np.cumsum(np.bincount(edge_u, minlength=len(node_ids)))
        csr_targets = edge_v
        csr_weights = edge_w
    else:
        csr_offsets = np.zeros(len(node_ids) + 1, dtype=np.int32)
        csr_targets = np.asarray([], dtype=np.int32)
        csr_weights = np.asarray([], dtype=np.float32)

    return _pack_csr(node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights)


def clear_inter_tile_edges(path: str | Path, tile_ids: set[str] | None = None) -> None:
    init_global_graph_store(path)
    with closing(sqlite3.connect(path)) as conn:
        if tile_ids is None:
            conn.execute("DELETE FROM edges WHERE edge_type = 'inter_tile'")
        else:
            keys = sorted(str(tile_id) for tile_id in tile_ids)
            if keys:
                placeholders = ",".join("?" for _ in keys)
                conn.execute(
                    f"DELETE FROM edges WHERE edge_type = 'inter_tile' AND tile_id IN ({placeholders})",
                    keys,
                )
        conn.commit()


def insert_tile_graph(
    path: str | Path,
    tile_id: str,
    nodes,
    graph,
    lonlat_by_local_id: dict[int, tuple[float, float]] | None = None,
    metric_crs: str | None = None,
) -> dict:
    """Persist one tile-local roadmap and return insert counts.

    The graph can use local integer node ids. They are remapped to store-wide
    autoincrement ids while preserving local edges.
    """

    init_global_graph_store(path)
    lonlat_by_local_id = lonlat_by_local_id or {}
    node_rows = []
    local_ids = []
    for local_id, coord in enumerate(nodes):
        lon, lat = lonlat_by_local_id.get(int(local_id), (None, None))
        node_rows.append((
            str(tile_id),
            float(coord[0]),
            float(coord[1]),
            float(coord[2]),
            None if lon is None else float(lon),
            None if lat is None else float(lat),
            0,
        ))
        local_ids.append(int(local_id))

    with closing(sqlite3.connect(path)) as conn:
        cur = conn.cursor()
        local_to_global = {}
        for local_id, row in zip(local_ids, node_rows):
            cur.execute(
                "INSERT INTO nodes(tile_id, x, y, z, lon, lat, flags) VALUES (?, ?, ?, ?, ?, ?, ?)",
                row,
            )
            local_to_global[local_id] = int(cur.lastrowid)

        edge_rows = []
        for u, v, data in graph.edges(data=True):
            if int(u) not in local_to_global or int(v) not in local_to_global:
                continue
            p_u = nodes[int(u)]
            p_v = nodes[int(v)]
            length_m = math.sqrt(
                (float(p_v[0]) - float(p_u[0])) ** 2
                + (float(p_v[1]) - float(p_u[1])) ** 2
                + (float(p_v[2]) - float(p_u[2])) ** 2
            )
            edge_rows.append((
                local_to_global[int(u)],
                local_to_global[int(v)],
                float(data.get("weight", length_m)),
                float(length_m),
                str(tile_id),
                "local",
                0,
            ))
        cur.executemany(
            """
            INSERT INTO edges(u, v, weight, length_m, tile_id, edge_type, disabled_static)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            edge_rows,
        )
        if len(lonlat_by_local_id) >= len(local_ids):
            csr_blob = _build_tile_csr_blob(
                conn,
                str(tile_id),
                nodes,
                graph,
                local_to_global,
                lonlat_by_local_id,
            )
            cur.execute(
                """
                INSERT INTO tile_graphs(tile_id, tile_graph)
                VALUES (?, ?)
                ON CONFLICT(tile_id) DO UPDATE SET tile_graph = excluded.tile_graph
                """,
                (str(tile_id), csr_blob),
            )
        cur.execute(
            """
            UPDATE raster_tiles
            SET status = 'built', node_count = ?, edge_count = ?, metric_crs = ?
            WHERE tile_id = ?
            """,
            (len(node_rows), len(edge_rows), metric_crs, str(tile_id)),
        )
        conn.commit()

    return {"node_count": len(node_rows), "edge_count": len(edge_rows)}


def load_built_tile_rows(path: str | Path) -> list[dict]:
    init_global_graph_store(path)
    with closing(sqlite3.connect(path)) as conn:
        rows = conn.execute(
            """
            SELECT tile_id, path, west, south, east, north, metric_crs, node_count, edge_count, status
            FROM raster_tiles
            WHERE status = 'built' AND node_count > 0
            ORDER BY tile_id
            """
        ).fetchall()
    return [
        {
            "tile_id": row[0],
            "path": row[1],
            "west": float(row[2]),
            "south": float(row[3]),
            "east": float(row[4]),
            "north": float(row[5]),
            "metric_crs": row[6],
            "node_count": int(row[7]),
            "edge_count": int(row[8]),
            "status": row[9],
        }
        for row in rows
    ]


def load_tile_nodes(path: str | Path, tile_id: str) -> list[dict]:
    init_global_graph_store(path)
    with closing(sqlite3.connect(path)) as conn:
        rows = conn.execute(
            """
            SELECT node_id, x, y, z, lon, lat
            FROM nodes
            WHERE tile_id = ?
            ORDER BY node_id
            """,
            (str(tile_id),),
        ).fetchall()
    return [
        {
            "node_id": int(row[0]),
            "x": float(row[1]),
            "y": float(row[2]),
            "z": float(row[3]),
            "lon": None if row[4] is None else float(row[4]),
            "lat": None if row[5] is None else float(row[5]),
        }
        for row in rows
    ]


def insert_inter_tile_edges(path: str | Path, rows: list[tuple]) -> int:
    if not rows:
        return 0
    init_global_graph_store(path)
    with closing(sqlite3.connect(path)) as conn:
        conn.executemany(
            """
            INSERT INTO edges(u, v, weight, length_m, tile_id, edge_type, disabled_static)
            VALUES (?, ?, ?, ?, ?, 'inter_tile', 0)
            """,
            rows,
        )
        conn.commit()
    return len(rows)


def store_summary(path: str | Path) -> dict:
    with closing(sqlite3.connect(path)) as conn:
        tile_count = conn.execute("SELECT COUNT(*) FROM raster_tiles").fetchone()[0]
        node_count = conn.execute("SELECT COUNT(*) FROM nodes").fetchone()[0]
        edge_count = conn.execute("SELECT COUNT(*) FROM edges").fetchone()[0]
        bounds = conn.execute(
            "SELECT MIN(west), MIN(south), MAX(east), MAX(north) FROM raster_tiles"
        ).fetchone()
    return {
        "tile_count": int(tile_count),
        "node_count": int(node_count),
        "edge_count": int(edge_count),
        "coverage_bounds": None if bounds is None or bounds[0] is None else tuple(float(v) for v in bounds),
    }
