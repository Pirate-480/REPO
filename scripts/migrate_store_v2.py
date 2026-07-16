"""Bir v1 CSR store'u bagimsiz, sikistirilmis v2 dosyasina tasir.

Kullanim:
    py -3.14 scripts/migrate_store_v2.py kaynak.db cikti_v2.db
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from route_core.store import CSRStore


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if not args.source.is_file():
        parser.error(f"kaynak store bulunamadi: {args.source}")
    if args.output.exists():
        parser.error(f"cikti zaten var: {args.output}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(args.source, args.output)
    store = CSRStore(args.output)
    try:
        before = args.output.stat().st_size
        store.migrate_v1_to_v2(progress=print)
        after = args.output.stat().st_size
        print(f"TAMAM: {args.output}  {before / 1e6:.1f} MB -> {after / 1e6:.1f} MB")
    finally:
        store.close()


if __name__ == "__main__":
    main()
