"""Downloads Copernicus GLO-30 DEM tiles (public, no-auth AWS Open Data bucket)
covering Turkey's bounding box into simülasyon-backend/dem_turkey_raw/.

Source: https://registry.opendata.aws/copernicus-dem/ (copernicus-dem-30m bucket).
Tiles that don't exist (open sea / outside dataset coverage) are skipped with a
warning, not treated as fatal.
"""
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "simülasyon-backend" / "dem_turkey_raw"

# Turkey's extent (with margin): lon 25-45E, lat 35-43N covers the whole
# country plus a small buffer.
LON_MIN, LON_MAX = 25, 45
LAT_MIN, LAT_MAX = 35, 43

BUCKET = "https://copernicus-dem-30m.s3.amazonaws.com"


def tile_name(lat, lon):
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    return f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM"


def download_one(lat, lon, retries=3):
    name = tile_name(lat, lon)
    url = f"{BUCKET}/{name}/{name}.tif"
    out_path = OUT_DIR / f"{name}.tif"
    if out_path.exists() and out_path.stat().st_size > 0:
        return "cached"
    for attempt in range(1, retries + 1):
        try:
            with urllib.request.urlopen(url, timeout=30) as resp:
                data = resp.read()
            tmp_path = out_path.with_suffix(".tif.part")
            tmp_path.write_bytes(data)
            tmp_path.rename(out_path)
            return "downloaded"
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return "missing"
            if attempt == retries:
                return f"error: HTTP {e.code}"
            time.sleep(2)
        except Exception as e:
            if attempt == retries:
                return f"error: {e}"
            time.sleep(2)


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    lats = range(LAT_MIN, LAT_MAX)
    lons = range(LON_MIN, LON_MAX)
    total = len(list(lats)) * len(list(lons))
    counts = {"downloaded": 0, "cached": 0, "missing": 0, "error": 0}
    done = 0
    for lat in range(LAT_MIN, LAT_MAX):
        for lon in range(LON_MIN, LON_MAX):
            result = download_one(lat, lon)
            done += 1
            if result.startswith("error"):
                counts["error"] += 1
                print(f"[{done}/{total}] {tile_name(lat, lon)}: {result}", flush=True)
            else:
                counts[result] += 1
                print(f"[{done}/{total}] {tile_name(lat, lon)}: {result}", flush=True)
    print("\n--- summary ---")
    for k, v in counts.items():
        print(f"{k}: {v}")


if __name__ == "__main__":
    sys.exit(main())
