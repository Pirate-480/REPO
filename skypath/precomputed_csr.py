"""Offline uretilmis corridor CSR artifact'i icin dar spike yardimcilari.

Bu modul katalog/secici degildir. Amaci, resident bridge ile uretilen bir
CSR'in request aninda tekrar merge edilmeden memory-map'ten acilip mevcut
PlannerService zincirinde kullanilabildigini olcmektir.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Iterable
from collections import OrderedDict

import numpy as np

from .gridgraph import GridGraph


SCHEMA = "skypath-precomputed-csr-v1"
_ARRAYS = ("keys", "xyz", "indptr", "indices", "weights")


def _append_aligned(handle, array: np.ndarray, alignment: int = 64) -> dict[str, Any]:
    """Diziyi 64-byte hizali yaz; manifest mmap icin yeterli bilgiyi tasir."""
    array = np.ascontiguousarray(array)
    padding = (-handle.tell()) % alignment
    if padding:
        handle.write(b"\0" * padding)
    offset = handle.tell()
    handle.write(array.tobytes(order="C"))
    return {
        "offset": offset,
        "dtype": array.dtype.str,
        "shape": list(array.shape),
        "bytes": int(array.nbytes),
    }


def _sha256(path: Path, block_bytes: int = 8 * 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while block := handle.read(block_bytes):
            digest.update(block)
    return digest.hexdigest()


def _normalise_tiles(tile_coords: Iterable[tuple[int, int]]) -> list[list[int]]:
    return [[int(tx), int(ty)] for tx, ty in sorted(set(tile_coords))]


def write_precomputed_csr(
    graph: GridGraph,
    binary_path: str | Path,
    manifest_path: str | Path,
    *,
    tile_coords: Iterable[tuple[int, int]],
    source: dict[str, Any],
    overwrite: bool = False,
) -> dict[str, Any]:
    """Bir merged ``GridGraph``i lossless, memory-map acilabilir artifact'e yazar.

    ``tile_coords`` artifact'in kapsama sozlesmesidir. Katalog secimi bu
    modulun disindadir; bir request'in birden fazla artifact'i tekrar merge
    etmesine izin verilmez.
    """
    binary_path = Path(binary_path)
    manifest_path = Path(manifest_path)
    if graph.keys is None:
        raise ValueError("precomputed CSR icin global lattice keys gerekli")
    if not overwrite and (binary_path.exists() or manifest_path.exists()):
        raise FileExistsError("artifact zaten var; bilincli olarak overwrite iste")
    if graph.n_nodes != len(graph.keys) or len(graph.indptr) != graph.n_nodes + 1:
        raise ValueError("gecersiz CSR boyutlari")
    if int(graph.indptr[-1]) != graph.n_edges:
        raise ValueError("indptr sonu edge sayisiyla uyusmuyor")

    arrays = {
        "keys": np.asarray(graph.keys, dtype=np.int32),
        "xyz": np.asarray(graph.xyz, dtype=np.float64),
        "indptr": np.asarray(graph.indptr, dtype=np.int64),
        "indices": np.asarray(graph.indices, dtype=np.int64),
        "weights": np.asarray(graph.weights, dtype=np.float64),
    }
    binary_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    with binary_path.open("wb") as handle:
        specs = {name: _append_aligned(handle, arrays[name]) for name in _ARRAYS}

    try:
        graph_meta = json.loads(json.dumps(graph.meta, ensure_ascii=False))
        source_copy = json.loads(json.dumps(source, ensure_ascii=False))
    except (TypeError, ValueError) as err:
        raise ValueError("artifact metadata JSON-uyumlu olmali") from err
    manifest: dict[str, Any] = {
        "schema": SCHEMA,
        "binary_bytes": int(binary_path.stat().st_size),
        "binary_sha256": _sha256(binary_path),
        "arrays": specs,
        "nodes": int(graph.n_nodes),
        "edges": int(graph.n_edges),
        "tile_coords": _normalise_tiles(tile_coords),
        "graph_meta": graph_meta,
        "c_shaped_cost_per_m": getattr(graph, "_min_shaped_cost_per_m", None),
        "source": source_copy,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def _array(mapped: np.ndarray, spec: dict[str, Any]) -> np.ndarray:
    return np.ndarray(
        shape=tuple(spec["shape"]),
        dtype=np.dtype(spec["dtype"]),
        buffer=mapped,
        offset=int(spec["offset"]),
    )


def load_precomputed_csr(
    binary_path: str | Path,
    manifest_path: str | Path,
    *,
    verify_sha256: bool = False,
) -> GridGraph:
    """Artifact'i kopyasiz acar; array'ler binary memory-map goruntuleridir."""
    binary_path = Path(binary_path)
    manifest_path = Path(manifest_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema") != SCHEMA:
        raise ValueError("bilinmeyen precomputed CSR schema")
    if int(manifest.get("binary_bytes", -1)) != binary_path.stat().st_size:
        raise ValueError("precomputed CSR binary boyutu manifestle uyusmuyor")
    if verify_sha256 and _sha256(binary_path) != manifest.get("binary_sha256"):
        raise ValueError("precomputed CSR binary SHA-256 uyusmuyor")
    specs = manifest.get("arrays", {})
    if set(specs) != set(_ARRAYS):
        raise ValueError("precomputed CSR array manifesti eksik/fazla")
    mapped = np.memmap(binary_path, mode="r", dtype=np.uint8)
    arrays = {name: _array(mapped, specs[name]) for name in _ARRAYS}
    n_nodes = int(manifest["nodes"])
    n_edges = int(manifest["edges"])
    if len(arrays["xyz"]) != n_nodes or len(arrays["keys"]) != n_nodes:
        raise ValueError("precomputed CSR node boyutu uyusmuyor")
    if len(arrays["indptr"]) != n_nodes + 1 or int(arrays["indptr"][-1]) != n_edges:
        raise ValueError("precomputed CSR indptr uyusmuyor")
    if len(arrays["indices"]) != n_edges or len(arrays["weights"]) != n_edges:
        raise ValueError("precomputed CSR edge boyutu uyusmuyor")
    graph = GridGraph(
        xyz=arrays["xyz"], indptr=arrays["indptr"], indices=arrays["indices"],
        weights=arrays["weights"], keys=arrays["keys"],
        meta=dict(manifest.get("graph_meta", {})),
    )
    graph.meta["precomputed_csr"] = True
    graph.meta["precomputed_tile_coords"] = manifest.get("tile_coords", [])
    graph.meta["precomputed_bbox"] = list(graph.meta.get("bbox", []))
    shaped = manifest.get("c_shaped_cost_per_m")
    if shaped is not None:
        graph._min_shaped_cost_per_m = float(shaped)
    # Memmap'in omru graph array'lerinin buffer zinciriyle zaten korunur; bu
    # referans ayni zamanda test/diagnostik icin acik bir sahiplik verir.
    graph._precomputed_mmap = mapped
    return graph


class PrecomputedCSRCatalog:
    """Manifest katalogundan tek-artifact kapsama secimi yapan LRU loader.

    Bir istek iki artifact'e bolunerek tekrar merge edilmez. Bu bilincli sinir,
    3.0 spike'inin test ettigi maliyet kazaniminin korunmasi icindir.
    """

    def __init__(self, directory: str | Path, max_open_artifacts: int = 2):
        self.directory = Path(directory)
        if max_open_artifacts <= 0:
            raise ValueError("max_open_artifacts pozitif olmali")
        self.max_open_artifacts = int(max_open_artifacts)
        self.entries: list[tuple[Path, Path, frozenset[tuple[int, int]]]] = []
        self._cache: OrderedDict[Path, GridGraph] = OrderedDict()
        for manifest_path in sorted(self.directory.glob("*.manifest.json")):
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if manifest.get("schema") != SCHEMA:
                continue
            binary_path = manifest_path.with_suffix("").with_suffix(".bin")
            if not binary_path.exists():
                raise FileNotFoundError(f"precomputed binary eksik: {binary_path}")
            tiles = frozenset((int(tx), int(ty)) for tx, ty in manifest.get("tile_coords", []))
            self.entries.append((manifest_path, binary_path, tiles))

    def select(self, coords: Iterable[tuple[int, int]]) -> tuple[Path, Path, frozenset[tuple[int, int]]] | None:
        """Istenen tile setini TAMAMEN kapsayan en kucuk artifact'i secer (yoksa `None`).

        "En kucuk" secimi, gereksiz genis bir artifact'i mmap'lemekten
        kacinip cache/RAM ayak izini kucuk tutmak icindir.
        """
        requested = frozenset((int(tx), int(ty)) for tx, ty in coords)
        choices = [entry for entry in self.entries if requested <= entry[2]]
        return min(choices, key=lambda entry: (len(entry[2]), str(entry[0]))) if choices else None

    def graph_for(self, coords: Iterable[tuple[int, int]]) -> GridGraph | None:
        """Istenen tile'lari kapsayan artifact'i (LRU cache'ten veya diskten) yukleyip doner; yoksa `None`."""
        selected = self.select(coords)
        if selected is None:
            return None
        manifest_path, binary_path, _ = selected
        graph = self._cache.get(manifest_path)
        if graph is None:
            graph = load_precomputed_csr(binary_path, manifest_path)
            self._cache[manifest_path] = graph
            while len(self._cache) > self.max_open_artifacts:
                self._cache.popitem(last=False)
        else:
            self._cache.move_to_end(manifest_path)
        graph.meta["tile_cache"] = {"precomputed": True, "manifest": manifest_path.name}
        return graph


class PrecomputedCSRProvider:
    """Katalog-hit'te precomputed graph, miss'te dogrulanmis fallback provider."""

    def __init__(self, catalog: PrecomputedCSRCatalog, fallback):
        self.catalog = catalog
        self.fallback = fallback
        self.meta = fallback.meta

    def get_tiles(self, bbox):
        """Dogrudan fallback provider'a devreder (bbox sorgusu icin katalog kisayolu yok)."""
        return self.fallback.get_tiles(bbox)

    def corridor_tile_coords(self, points_xy, half_width_m):
        return self.fallback.corridor_tile_coords(points_xy, half_width_m)

    def get_tiles_for_corridor(self, points_xy, half_width_m):
        """Once precomputed katalogda tam kapsayan bir artifact arar; yoksa fallback'e (yeniden merge) duser."""
        coords = self.corridor_tile_coords(points_xy, half_width_m)
        graph = self.catalog.graph_for(coords)
        return graph if graph is not None else self.fallback.get_tiles_for_corridor(points_xy, half_width_m)

    def get_tiles_for_coords(self, coords, bbox):
        """Once precomputed katalogda tam kapsayan bir artifact arar; yoksa fallback'e (yeniden merge) duser."""
        graph = self.catalog.graph_for(coords)
        return graph if graph is not None else self.fallback.get_tiles_for_coords(coords, bbox)
