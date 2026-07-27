"""Yönlü graf için admissible ALT landmark alt sınırı.

ONEMLI ISIMLENDIRME NOTU: Buradaki "ALT" irtifa (altitude) ile ilgisizdir;
A* aramasini hizlandirmak icin kullanilan klasik "ALT" teknigidir —
A* + Landmarks + Triangle-inequality. Bu modul (RAM-ici, tum graph icin)
o teknigin landmark tablosunu insa edip sorgular; ulke olcegi/disk-mmap'li
karsiligi icin `alt_disk.py`'ye bakin.

Tablolar float32 saklanır; sorguda bir ULP aşağı/yukarı yuvarlama ile
Landmark-Triangle eşitsizliği muhafazakar uygulanır. Böylece bellek yarıya
inerken A* optimalitesi korunur.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

from .gridgraph import GridGraph


def _select_extremal_landmarks(graph: GridGraph, count: int) -> np.ndarray:
    if count <= 0 or graph.n_nodes == 0:
        raise ValueError("pozitif landmark sayisi ve bos olmayan graph gerekli")
    xyz = graph.xyz
    extremes = [
        int(np.argmin(xyz[:, 0])), int(np.argmax(xyz[:, 0])),
        int(np.argmin(xyz[:, 1])), int(np.argmax(xyz[:, 1])),
        int(np.argmin(xyz[:, 2])), int(np.argmax(xyz[:, 2])),
    ]
    chosen: list[int] = []
    for index in extremes:
        if index not in chosen:
            chosen.append(index)
        if len(chosen) == count:
            return np.asarray(chosen, dtype=np.int64)
    # Geri kalan landmark'lari secili sete en uzak uzamsal node olarak ekle.
    while len(chosen) < count:
        points = xyz[np.asarray(chosen)]
        nearest_sq = np.min(np.sum((xyz[:, None, :] - points[None, :, :]) ** 2, axis=2), axis=1)
        next_id = int(np.argmax(nearest_sq))
        if next_id in chosen:
            break
        chosen.append(next_id)
    return np.asarray(chosen, dtype=np.int64)


def _lower(values: np.ndarray) -> np.ndarray:
    return np.nextafter(values, np.float32(-np.inf)).astype(np.float64)


def _upper(values: np.ndarray) -> np.ndarray:
    return np.nextafter(values, np.float32(np.inf)).astype(np.float64)


@dataclass(frozen=True)
class LandmarkALT:
    """Bir `GridGraph` icin onceden hesaplanmis ALT landmark mesafe tablolari.

    `from_landmark`/`to_landmark`, her landmark'tan/landmark'a tum node'lara
    tam Dijkstra mesafesini tutar (yonlu graf oldugu icin ikisi de gerekli).
    Sorgu sirasinda ucgen esitsizligi ile admissible bir alt sinir
    (`heuristic_to`) turetilir — bu, saf Oklid/enerji heuristiginden daha
    siki oldugu icin A*'in acilan dugum sayisini azaltir.
    """

    landmarks: np.ndarray
    from_landmark: np.ndarray  # (L,N): d(L, v), float32
    to_landmark: np.ndarray    # (L,N): d(v, L), float32

    @classmethod
    def build(cls, graph: GridGraph, count: int = 4) -> "LandmarkALT":
        """Verilen graph icin `count` landmark secip iki yonlu Dijkstra ile tabloyu insa eder.

        Landmark secimi rastgele degil, once eksen-ucu (extremal) node'lar
        alinir, kalanlar mevcut sete en uzak node'lar secilerek doldurulur —
        bu, landmark'larin grafin genelinde iyi bir kapsama saglamasini ve
        dolayisiyla heuristic'in daha az konservatif olmasini saglar.
        """
        landmarks = _select_extremal_landmarks(graph, count)
        csr = csr_matrix((graph.weights, graph.indices, graph.indptr), shape=(graph.n_nodes, graph.n_nodes))
        forward = dijkstra(csr, directed=True, indices=landmarks)
        reverse = csr.transpose().tocsr()
        backward = dijkstra(reverse, directed=True, indices=landmarks)
        return cls(
            landmarks=landmarks,
            from_landmark=np.asarray(forward, dtype=np.float32),
            to_landmark=np.asarray(backward, dtype=np.float32),
        )

    @property
    def memory_bytes(self) -> int:
        """Tablonun RAM ayak izi (byte); RAM butcesi kararlari icin kullanilir."""
        return int(self.from_landmark.nbytes + self.to_landmark.nbytes + self.landmarks.nbytes)

    def heuristic_to(self, goal: int) -> np.ndarray:
        """Her node icin ALT alt siniri; float32 quantization'a karsi safe."""
        # Landmark sayisiyla N'i carpip dev gecici matris olusturma: tam
        # Turkiye tablosunda sorgu heap'ini gereksiz GB'larca sisirtirdi.
        out = np.zeros(self.from_landmark.shape[1], dtype=np.float64)
        for index in range(len(self.landmarks)):
            # d(L,g) - d(L,u): ilk terim asagi, ikinci terim yukari yuvarlanir.
            forward = _lower(self.from_landmark[index, goal]) - _upper(self.from_landmark[index])
            # d(u,L) - d(g,L): yine alt-sinir yonunde yuvarlanir.
            backward = _lower(self.to_landmark[index]) - _upper(self.to_landmark[index, goal])
            forward[~np.isfinite(forward)] = -np.inf
            backward[~np.isfinite(backward)] = -np.inf
            np.maximum(out, forward, out=out)
            np.maximum(out, backward, out=out)
        return out
