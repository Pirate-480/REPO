from __future__ import annotations

import argparse
import sqlite3
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Print planning SQLite store schema and graph row counts.")
    parser.add_argument("store")
    args = parser.parse_args()
    store = Path(args.store)
    with sqlite3.connect(store) as conn:
        tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        print(f"store={store}")
        print(f"tables={tables}")
        for table in ("nodes", "edges", "tile_graphs", "raster_tiles"):
            if table in tables:
                print(f"{table}={conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]}")
                if table in {"nodes", "edges"}:
                    columns = [row[1] for row in conn.execute(f"PRAGMA table_info({table})")]
                    print(f"{table}_columns={columns}")


if __name__ == "__main__":
    main()
