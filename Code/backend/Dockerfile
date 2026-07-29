# Code/backend/Dockerfile
# Runs the kinematik FastAPI backend (mission planning + 50Hz swarm physics
# simulation) in a container, so several independent instances can be
# started for process isolation between fleets (see docker-compose.yml at
# the repo root) without each one needing its own Windows dev.ps1 window.
#
# What this image does NOT contain, deliberately:
#   - Code/backend/database/skypath_data (the active regional routing
#     bundles) — it is git-ignored and roughly 95 GiB in the current
#     deployment, so it is bind-mounted at run time (see docker-compose.yml),
#     never baked into the image. Startup fails fast when UAV_PROFILE=global
#     and that mount is missing or incomplete.
#   - Code/backend/database/graph_db.db — retained only for an explicit
#     UAV_PROFILE=turkey rollback.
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

# database/ is intentionally NOT copied — see the header comment. The
# compose deployment mounts it at /app/database and points global mode at
# /app/database/skypath_data.
RUN mkdir -p database

WORKDIR /app/kinematik

# PORT is read at container-start, not build time, so one image serves every
# instance in docker-compose.yml — each just sets a different PORT/host
# mapping. No --reload here (that's a dev.ps1/local-only convenience); a
# container restart already covers the "pick up new code" case in Docker.
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "python -m uvicorn main:app --host 0.0.0.0 --port ${PORT}"]
