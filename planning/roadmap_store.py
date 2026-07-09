import os
import pickle
import sqlite3
from contextlib import closing


DEFAULT_TILE_ID = (0, 0)


def tile_id_to_key(tile_id=DEFAULT_TILE_ID) -> str:
    lat_idx, lon_idx = tile_id
    return f"{int(lat_idx)},{int(lon_idx)}"


def tile_key_to_id(tile_key: str) -> tuple[int, int]:
    lat_idx, lon_idx = str(tile_key).split(",", maxsplit=1)
    return int(lat_idx), int(lon_idx)


def make_roadmap_payload(nodes, graph, metadata=None, macro_roadmap=None, version=4):
    return {
        "version": int(version),
        "metadata": metadata,
        "nodes": nodes,
        "graph": graph,
        "macro_roadmap": macro_roadmap,
    }


def unpack_roadmap_payload(payload):
    if isinstance(payload, dict):
        return (
            payload.get("nodes"),
            payload.get("graph"),
            payload.get("metadata"),
            payload.get("macro_roadmap"),
        )
    nodes, graph = payload
    return nodes, graph, None, None


def save_sqlite_roadmap(path, payload, tile_id=DEFAULT_TILE_ID):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    payload_blob = sqlite3.Binary(pickle.dumps(payload, protocol=pickle.HIGHEST_PROTOCOL))
    with closing(sqlite3.connect(path)) as conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS tiles (tile_id TEXT PRIMARY KEY, payload BLOB NOT NULL)"
        )
        conn.execute(
            "INSERT OR REPLACE INTO tiles(tile_id, payload) VALUES (?, ?)",
            (tile_id_to_key(tile_id), payload_blob),
        )
        conn.commit()


def load_roadmap_payload(path, tile_id=DEFAULT_TILE_ID):
    if is_sqlite_roadmap(path):
        return load_sqlite_roadmap(path, tile_id=tile_id)
    with open(path, "rb") as f:
        return pickle.load(f)


def load_sqlite_roadmap(path, tile_id=DEFAULT_TILE_ID):
    with closing(sqlite3.connect(path)) as conn:
        row = conn.execute(
            "SELECT payload FROM tiles WHERE tile_id = ?",
            (tile_id_to_key(tile_id),),
        ).fetchone()
    if row is None:
        raise KeyError(f"Roadmap tile not found: {tile_id_to_key(tile_id)}")
    return pickle.loads(row[0])


def list_sqlite_tiles(path) -> list[tuple[int, int]]:
    if not is_sqlite_roadmap(path):
        return []
    with closing(sqlite3.connect(path)) as conn:
        rows = conn.execute("SELECT tile_id FROM tiles ORDER BY tile_id").fetchall()
    return [tile_key_to_id(row[0]) for row in rows]


def is_sqlite_roadmap(path) -> bool:
    if not os.path.exists(path) or os.path.getsize(path) < 16:
        return False
    with open(path, "rb") as f:
        return f.read(16) == b"SQLite format 3\x00"
