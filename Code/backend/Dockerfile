# Code/backend/Dockerfile
# Runs the kinematik FastAPI backend (mission planning + 50Hz swarm physics
# simulation) in a container, so several independent instances can be
# started for process isolation between fleets (see docker-compose.yml at
# the repo root) without each one needing its own Windows dev.ps1 window.
#
# What this image does NOT contain, deliberately:
#   - Code/backend/database/graph_db.db (the routing store) — it's
#     git-ignored (see .gitignore) and can be 300MB+, so it's always
#     bind-mounted at run time (see docker-compose.yml), never baked into
#     the image. `docker run` WITHOUT that mount will start, but every
#     /plan call will fail (STORE_PATH won't exist) — this is expected,
#     not a bug to work around here.
#   - Code/backend/uav_turkey_lazy.db / COP90_hh_subset_.../artifacts/ — the
#     lazy-DEM and resident-mmap paths' optional inputs. Their absence is
#     already a supported fallback (see kinematik/.env.example) — the
#     precomputed graph_db.db is sufficient for /plan to work.
FROM python:3.14-slim

# rasterio/shapely/pyproj pull in native GDAL/GEOS/PROJ bindings. Recent
# manylinux wheels normally avoid needing a full toolchain, but build-essential
# is kept as a fallback in case a wheel isn't available for this exact
# Python/arch combination — VERIFY this actually isn't needed (or is) with a
# real `docker build` before treating this as final; do not assume either way.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copied separately from the rest of the source so `pip install` is cached
# across rebuilds that only change application code, not dependencies.
COPY kinematik/requirements.txt kinematik/requirements.txt
RUN pip install --no-cache-dir -r kinematik/requirements.txt

# uav/ is the routing engine kinematik/uav_adapter.py wraps — both are
# required; kinematik/ alone will fail to import.
COPY uav/ uav/
COPY kinematik/ kinematik/

# database/ is intentionally NOT copied — see header comment. main.py's own
# os.environ.setdefault("UAV_STORE", PROJECT_ROOT/"database"/"graph_db.db")
# means the expected mount point is exactly /app/database/graph_db.db.
RUN mkdir -p database

WORKDIR /app/kinematik

# PORT is read at container-start, not build time, so one image serves every
# instance in docker-compose.yml — each just sets a different PORT/host
# mapping. No --reload here (that's a dev.ps1/local-only convenience); a
# container restart already covers the "pick up new code" case in Docker.
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "python -m uvicorn main:app --host 0.0.0.0 --port ${PORT}"]
