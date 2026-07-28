"""Planlanan gorevin 2D yukselti haritasi + rota cizimi (PNG).

main.py, bir gorev READY oldugunda render_route_map'i AYRI bir daemon
thread'de cagirir — cizim planning_lock'u ve bir sonraki gorevi BLOKLAMAZ,
hata olursa gorev akisi etkilenmez (best-effort gorsellestirme).

Cikti: <repo koku>/artifacts/route_maps/route_<mission_id>.png
Arka plan: DEM'den orneklenen yukselti (matplotlib 'terrain' colormap),
uzerine rota (yukseltiye gore renklendirilmis cizgi), start/goal isaretleri.
"""
from __future__ import annotations

import threading
from pathlib import Path

import numpy as np

import matplotlib
matplotlib.use("Agg")  # sunucu/thread — GUI backend'i yok
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection

import skypath_adapter
from skypath.offline import make_dem_terrain_fn

OUT_DIR = Path(__file__).resolve().parents[2] / "artifacts" / "route_maps"
_MARGIN_FRAC = 0.15       # rota bbox'ina eklenen pay (her kenar)
_MIN_MARGIN_M = 5_000.0
_MAX_RASTER_PX = 900      # uzun kenar hedef cozunurlugu (ornekleme grid'i)


def _load_route_xyz(csv_path: str | Path) -> np.ndarray:
    return np.loadtxt(csv_path, delimiter=",", skiprows=1, dtype=np.float64)


def render_route_map(mission_id: str, csv_path: str | Path) -> Path:
    """Senkron cizim — testler ve elle kullanim icin. PNG yolunu dondurur."""
    arr = np.atleast_2d(_load_route_xyz(csv_path))
    xs, ys, zs = arr[:, 0], arr[:, 1], arr[:, 2]

    mx = max(_MIN_MARGIN_M, _MARGIN_FRAC * max(float(np.ptp(xs)), 1.0))
    my = max(_MIN_MARGIN_M, _MARGIN_FRAC * max(float(np.ptp(ys)), 1.0))
    bbox = (xs.min() - mx, ys.min() - my, xs.max() + mx, ys.max() + my)

    terrain = make_dem_terrain_fn(skypath_adapter.DEM_DIR, skypath_adapter.CFG)(bbox)
    # Heightmap'i dogrudan degil, hedef cozunurlukte yeniden ornekleyerek ciz —
    # cok buyuk bolgelerde (300 km+) ham 90 m grid'i figure basmak gereksiz agir.
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    scale = _MAX_RASTER_PX / max(w, h)
    nx, ny = max(2, int(w * scale)), max(2, int(h * scale))
    gx = np.linspace(bbox[0], bbox[2], nx)
    gy = np.linspace(bbox[1], bbox[3], ny)
    gxx, gyy = np.meshgrid(gx, gy)
    elev = terrain.sample(gxx.ravel(), gyy.ravel()).reshape(ny, nx)

    fig, ax = plt.subplots(figsize=(11, 11 * h / w if w >= h else 11), dpi=110)
    im = ax.imshow(
        elev, origin="lower", cmap="terrain",
        extent=[bbox[0] / 1000, bbox[2] / 1000, bbox[1] / 1000, bbox[3] / 1000],
        aspect="equal",
    )
    fig.colorbar(im, ax=ax, shrink=0.75, label="Arazi yuksekligi (m, MSL)")

    # Rota: segmentleri UCUS irtifasina gore renklendir (viridis) — arazi
    # colormap'inden ayri bir skala, ikisi karismasin diye ayri colorbar.
    pts = np.column_stack([xs, ys]) / 1000.0
    segs = np.stack([pts[:-1], pts[1:]], axis=1)
    seg_alt = (zs[:-1] + zs[1:]) / 2.0
    lc = LineCollection(segs, cmap="plasma", linewidths=3.0, zorder=3)
    lc.set_array(seg_alt)
    ax.add_collection(lc)
    fig.colorbar(lc, ax=ax, shrink=0.75, label="Rota irtifasi (m, MSL)")

    ax.plot(*pts[0], "o", ms=11, mfc="#00e676", mec="black", zorder=4, label="Start")
    ax.plot(*pts[-1], "*", ms=17, mfc="#ff1744", mec="black", zorder=4, label="Goal")
    ax.legend(loc="upper right")
    ax.set_xlabel("x (km, LCC)")
    ax.set_ylabel("y (km, LCC)")
    lon0, lat0 = skypath_adapter._TO_WGS84.transform(xs[0], ys[0])
    lon1, lat1 = skypath_adapter._TO_WGS84.transform(xs[-1], ys[-1])
    ax.set_title(
        f"Gorev {mission_id} — {len(arr)} waypoint\n"
        f"start {lat0:.4f}N {lon0:.4f}E  →  goal {lat1:.4f}N {lon1:.4f}E"
    )

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / f"route_{mission_id}.png"
    fig.savefig(out, bbox_inches="tight")
    plt.close(fig)
    return out


def render_route_map_async(mission_id: str, csv_path: str | Path) -> None:
    """READY sonrasi ates-et-unut cizim; hata gorev akisini asla etkilemez."""

    def _worker():
        try:
            out = render_route_map(mission_id, csv_path)
            print(f"[HARITA] Gorev {mission_id} rota haritasi yazildi: {out}")
        except Exception as e:  # best-effort: gorsellestirme hatasi kritik degil
            print(f"[HARITA] Gorev {mission_id} rota haritasi cizilemedi: {e}")

    threading.Thread(target=_worker, name=f"route-map-{mission_id}", daemon=True).start()
